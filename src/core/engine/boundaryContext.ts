// ============================================================================
// Arch Workbench Service Internal Component Boundary Context Engine (v0.11)
// Pure TypeScript — ZERO React, Zustand, DOM, or Node.js dependencies.
// When a view drills down into a `service` or `gateway` (`view.rootEntityId`),
// computes the service scope container and transient upstream/downstream
// external boundary stubs without mutating or duplicating model/view files.
// ============================================================================

import type {
  Entity,
  EntityKind,
  LodLevel,
  Rect,
  RelationKind,
  SemanticModel,
  ViewDocument,
} from '../schema/types';
import { measureCardBounds } from './router';

export interface BoundaryStubLink {
  relationId: string;
  kind: RelationKind;
  protocol: string;
  label: string;
  internalTargetId?: string;
}

export interface BoundaryStubNode {
  entityId: string;
  entityKind: EntityKind;
  name: string;
  techSummary: string;
  side: 'upstream' | 'downstream';
  rect: Rect;
  links: BoundaryStubLink[];
}

export type BoundaryContextLevel = 'l2_domain' | 'l3_service';

export interface ServiceBoundaryContext {
  boundaryLevel: BoundaryContextLevel;
  hostEntity: Entity;
  scopeRect: Rect;
  exposedEndpoints: Array<{ id: string; name: string }>;
  upstreamStubs: BoundaryStubNode[];
  downstreamStubs: BoundaryStubNode[];
}

const STUB_WIDTH = 176;
const STUB_HEIGHT = 64;
const STUB_GAP_Y = 24;
const STUB_OFFSET_X = 96;

function compareAscii(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

/**
 * 收集属于 rootEntityId 的所有后代实体 ID（含自身），严格维护 visited 防环保护
 */
export function collectDescendantIds(
  rootEntityId: string,
  entities: Record<string, Entity>,
): Set<string> {
  const family = new Set<string>([rootEntityId]);
  for (const candidate of Object.values(entities)) {
    const visited = new Set<string>();
    let curr: string | undefined = candidate.id;
    while (curr !== undefined) {
      if (curr === rootEntityId) {
        family.add(candidate.id);
        break;
      }
      if (visited.has(curr)) break;
      visited.add(curr);
      curr = entities[curr]?.parentId;
    }
  }
  return family;
}

/**
 * 为下钻至 domain（L2 业务域）或 service / gateway（L3 服务内部）的架构视图
 * 计算边界容器与上下游外部上下文桩（纯瞬态派生，绝不写盘）
 */
export function computeServiceBoundaryContext(
  model: SemanticModel,
  view: ViewDocument,
  lod: LodLevel = 'standard',
): ServiceBoundaryContext | null {
  if (view.kind !== 'architecture' || view.rootEntityId === undefined) {
    return null;
  }
  const hostEntity = model.entities[view.rootEntityId];
  if (
    hostEntity === undefined ||
    (hostEntity.kind !== 'domain' &&
      hostEntity.kind !== 'service' &&
      hostEntity.kind !== 'gateway')
  ) {
    return null;
  }

  const boundaryLevel: BoundaryContextLevel =
    hostEntity.kind === 'domain' ? 'l2_domain' : 'l3_service';

  const familyIds = collectDescendantIds(hostEntity.id, model.entities);
  const viewNodeIds = Object.keys(view.nodes).filter((id) => model.entities[id] !== undefined);
  const viewNodeSet = new Set(viewNodeIds);

  // 1. 计算内部组件容器边界框（有节点则贴合包围，空视图则给居中优雅起步区）
  let scopeRect: Rect;
  if (viewNodeIds.length > 0) {
    let minX = Number.POSITIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;
    for (const nid of viewNodeIds) {
      const ent = model.entities[nid]!;
      const np = view.nodes[nid]!;
      const bounds = measureCardBounds(ent, np.x, np.y, lod, np.collapsed === true);
      const w = np.width ?? bounds.width;
      const h = np.height ?? bounds.height;
      if (np.x < minX) minX = np.x;
      if (np.y < minY) minY = np.y;
      if (np.x + w > maxX) maxX = np.x + w;
      if (np.y + h > maxY) maxY = np.y + h;
    }
    scopeRect = {
      x: Math.round(minX - 56),
      y: Math.round(minY - 72),
      width: Math.max(420, Math.round(maxX - minX + 112)),
      height: Math.max(260, Math.round(maxY - minY + 124)),
    };
  } else {
    scopeRect = {
      x: 280,
      y: 120,
      width: 620,
      height: 360,
    };
  }

  // 2. 收集跨边界调用关系：区分上游调用方（外部 -> 内部）与下游依赖（内部 -> 外部）
  // 对外部实体做容器级向上归并（如 table -> database、外部 component -> service），
  // 严格维护 visited 防环保护，避免 L3 视图被外域细粒度子表刷屏。
  const resolveExternalStubId = (rawEntityId: string): string | null => {
    const start = model.entities[rawEntityId];
    if (start === undefined) return null;
    let curr: Entity = start;
    const visited = new Set<string>([curr.id]);
    while (
      (curr.kind === 'table' ||
        curr.kind === 'cache_key' ||
        curr.kind === 'event_schema' ||
        curr.kind === 'component') &&
      curr.parentId !== undefined
    ) {
      if (visited.has(curr.parentId)) break;
      const parent = model.entities[curr.parentId];
      if (parent === undefined || familyIds.has(parent.id) || parent.kind === 'domain') {
        break;
      }
      visited.add(parent.id);
      curr = parent;
    }
    return curr.id;
  };

  const upstreamMap = new Map<string, BoundaryStubLink[]>();
  const downstreamMap = new Map<string, BoundaryStubLink[]>();

  for (const relId of Object.keys(model.relations).sort(compareAscii)) {
    const rel = model.relations[relId];
    if (rel === undefined) continue;
    const srcInside = familyIds.has(rel.source.entityId) || viewNodeSet.has(rel.source.entityId);
    const tgtInside = familyIds.has(rel.target.entityId) || viewNodeSet.has(rel.target.entityId);

    if (srcInside === tgtInside) continue;

    if (!srcInside && tgtInside) {
      // 上游外部调用方 -> 本域/本服务或内部节点
      const extId = resolveExternalStubId(rel.source.entityId);
      if (extId === null || familyIds.has(extId) || viewNodeSet.has(extId)) continue;
      const list = upstreamMap.get(extId) ?? [];
      const link: BoundaryStubLink = {
        relationId: rel.id,
        kind: rel.kind,
        protocol: rel.protocol ?? rel.kind.toUpperCase(),
        label: rel.label ?? rel.protocol ?? rel.kind,
      };
      if (viewNodeSet.has(rel.target.entityId)) {
        link.internalTargetId = rel.target.entityId;
      }
      list.push(link);
      upstreamMap.set(extId, list);
    } else if (srcInside && !tgtInside) {
      // 本域/本服务或内部节点 -> 下游外部依赖
      const extId = resolveExternalStubId(rel.target.entityId);
      if (extId === null || familyIds.has(extId) || viewNodeSet.has(extId)) continue;
      const list = downstreamMap.get(extId) ?? [];
      const link: BoundaryStubLink = {
        relationId: rel.id,
        kind: rel.kind,
        protocol: rel.protocol ?? rel.kind.toUpperCase(),
        label: rel.label ?? rel.protocol ?? rel.kind,
      };
      if (viewNodeSet.has(rel.source.entityId)) {
        link.internalTargetId = rel.source.entityId;
      }
      list.push(link);
      downstreamMap.set(extId, list);
    }
  }

  const buildStubs = (
    entries: Array<[string, BoundaryStubLink[]]>,
    side: 'upstream' | 'downstream',
  ): BoundaryStubNode[] => {
    const sorted = entries.sort(([a], [b]) => compareAscii(a, b));
    const totalH =
      sorted.length > 0 ? sorted.length * STUB_HEIGHT + (sorted.length - 1) * STUB_GAP_Y : 0;
    const startY = Math.round(scopeRect.y + (scopeRect.height - totalH) / 2);
    const x =
      side === 'upstream'
        ? Math.round(scopeRect.x - STUB_OFFSET_X - STUB_WIDTH)
        : Math.round(scopeRect.x + scopeRect.width + STUB_OFFSET_X);

    return sorted.map(([extId, links], idx) => {
      const ent = model.entities[extId]!;
      return {
        entityId: extId,
        entityKind: ent.kind,
        name: ent.name,
        techSummary: ent.tech?.slice(0, 2).join(' · ') ?? ent.kind.toUpperCase(),
        side,
        rect: {
          x,
          y: startY + idx * (STUB_HEIGHT + STUB_GAP_Y),
          width: STUB_WIDTH,
          height: STUB_HEIGHT,
        },
        links,
      };
    });
  };

  const exposedEndpoints = (hostEntity.members ?? [])
    .filter((m) => m.kind === 'endpoint')
    .map((m) => ({ id: m.id, name: m.name }));

  return {
    boundaryLevel,
    hostEntity,
    scopeRect,
    exposedEndpoints,
    upstreamStubs: buildStubs(Array.from(upstreamMap.entries()), 'upstream'),
    downstreamStubs: buildStubs(Array.from(downstreamMap.entries()), 'downstream'),
  };
}
