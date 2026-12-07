// ============================================================================
// ArchWeft Completeness Quick-Fix Refactoring Engine (v0.21)
// Pure TypeScript — ZERO React, Zustand, DOM, or Node.js dependencies.
// Turns advisory Completeness Hints into deterministic, Model/View-isolated
// one-click view scaffolds (L2 domain view, flow sequence view, storage data view).
// ============================================================================

import { SUPPORTED_SCHEMA_VERSION } from '../schema/constants';
import type { DataModelKind, Entity, ViewDocument, WorkspaceState } from '../schema/types';
import { computeSmartAutoLayout, optimizeSequenceLifelineOrder } from './autoLayout';
import { compareAscii } from './utils/common';
import { canPlaceEntityInView } from './viewRules';

export interface QuickFixViewResult {
  view: ViewDocument;
  existed: boolean;
  placedEntityCount: number;
}

function collectUsedIds(workspace: WorkspaceState): Set<string> {
  return new Set<string>([
    workspace.config.id,
    ...Object.keys(workspace.model.entities),
    ...Object.keys(workspace.model.relations),
    ...Object.keys(workspace.model.flows),
    ...Object.keys(workspace.views),
  ]);
}

function allocateUniqueViewId(
  usedIds: Set<string>,
  prefix: string,
  sourceId: string,
): string {
  const cleaned = sourceId
    .replace(/^(dom|svc|gw|db|cache|mq|queue|flow|tbl)_/i, '')
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40);
  const baseSlug = cleaned !== '' ? cleaned : 'item';
  let candidate = `${prefix}${baseSlug}`;
  if (!usedIds.has(candidate)) {
    return candidate;
  }
  let seq = 2;
  while (usedIds.has(`${candidate}_${seq}`)) {
    seq += 1;
  }
  return `${candidate}_${seq}`;
}

/** 沿 parentId 安全向上判断实体是否归属于指定祖先（带 visited 防环保护） */
function isDescendantOfSafe(
  entity: Entity,
  ancestorId: string,
  entities: Record<string, Entity>,
): boolean {
  const visited = new Set<string>([entity.id]);
  let curr: string | undefined = entity.parentId;
  while (curr !== undefined) {
    if (curr === ancestorId) return true;
    if (visited.has(curr)) return false;
    visited.add(curr);
    curr = entities[curr]?.parentId;
  }
  return false;
}

/**
 * 为指定业务域一键生成 L2 域内架构视图（严格零模型污染，仅产出新 ViewDocument）：
 * - 自动纳入域内全部符合架构视图规则的实体（service / gateway / database / cache / queue / external）
 * - 自动附带与域内实体有直接关系的 1 跳跨域上下文节点，保证链路语义完整
 * - 自动执行 computeSmartAutoLayout 确保 0 重叠、合理分层
 */
export function buildL2ViewForDomain(
  workspace: WorkspaceState,
  domainId: string,
): QuickFixViewResult | null {
  const domain = workspace.model.entities[domainId];
  if (domain === undefined || domain.kind !== 'domain') {
    return null;
  }

  const existing = Object.values(workspace.views)
    .filter((v) => v.kind === 'architecture' && v.rootEntityId === domainId)
    .sort((a, b) => compareAscii(a.id, b.id))[0];
  if (existing !== undefined) {
    return {
      view: existing,
      existed: true,
      placedEntityCount: Object.keys(existing.nodes).length,
    };
  }

  const usedIds = collectUsedIds(workspace);
  const viewId = allocateUniqueViewId(usedIds, 'view_l2_', domainId);

  const draft: ViewDocument = {
    schemaVersion: SUPPORTED_SCHEMA_VERSION,
    id: viewId,
    name: `${domain.name} · L2`,
    kind: 'architecture',
    rootEntityId: domainId,
    autoRollupEdges: true,
    consolidateEdges: true,
    nodes: {},
  };

  const innerIds = new Set<string>();
  const allEntities = Object.values(workspace.model.entities).sort((a, b) =>
    compareAscii(a.id, b.id),
  );
  for (const ent of allEntities) {
    if (!isDescendantOfSafe(ent, domainId, workspace.model.entities)) continue;
    // L2 域内视图默认放置服务/网关/存储/缓存/队列/外部系统（不把服务内部 component 混入 L2）
    if (ent.kind === 'component' || ent.kind === 'domain') continue;
    if (!canPlaceEntityInView(workspace.model, draft, ent.kind, ent).allowed) continue;
    innerIds.add(ent.id);
  }

  // 补充与域内实体直接相连的 1 跳上下文节点（排除 domain 本身及数据子表/组件）
  const contextIds = new Set<string>(innerIds);
  for (const rel of Object.values(workspace.model.relations)) {
    const srcIn = innerIds.has(rel.source.entityId);
    const tgtIn = innerIds.has(rel.target.entityId);
    if (srcIn === tgtIn) continue;
    const neighborId = srcIn ? rel.target.entityId : rel.source.entityId;
    const neighbor = workspace.model.entities[neighborId];
    if (neighbor === undefined) continue;
    if (neighbor.kind === 'component' || neighbor.kind === 'domain') continue;
    if (!canPlaceEntityInView(workspace.model, draft, neighbor.kind, neighbor).allowed) continue;
    contextIds.add(neighbor.id);
  }

  const orderedIds = Array.from(contextIds).sort(compareAscii);
  orderedIds.forEach((id, idx) => {
    draft.nodes[id] = {
      x: 120 + (idx % 4) * 320,
      y: 120 + Math.floor(idx / 4) * 200,
    };
  });

  const finalView =
    orderedIds.length > 0
      ? computeSmartAutoLayout(workspace.model, draft, {
          direction: 'auto',
          lod: 'standard',
          gridSize: workspace.config.preferences.gridSize,
          resetWaypoints: true,
        }).view
      : draft;

  return {
    view: finalView,
    existed: false,
    placedEntityCount: Object.keys(finalView.nodes).length,
  };
}

/**
 * 为指定业务链路一键生成独立时序视图（kind: "flow"）并预优化 lifelineOrder：
 * - 自动消除碎片域泳道与起始倒序折返，开箱即读
 * - 严格仅产出新 ViewDocument，不触碰 model/*.yaml
 */
export function buildSequenceViewForFlow(
  workspace: WorkspaceState,
  flowId: string,
): QuickFixViewResult | null {
  const flow = workspace.model.flows[flowId];
  if (flow === undefined) {
    return null;
  }

  const existing = Object.values(workspace.views)
    .filter((v) => v.kind === 'flow' && v.defaultFlowId === flowId)
    .sort((a, b) => compareAscii(a.id, b.id))[0];
  if (existing !== undefined) {
    return {
      view: existing,
      existed: true,
      placedEntityCount: existing.lifelineOrder?.length ?? 0,
    };
  }

  const usedIds = collectUsedIds(workspace);
  const viewId = allocateUniqueViewId(usedIds, 'view_seq_', flowId);
  const optimized = optimizeSequenceLifelineOrder(workspace.model, flow);

  const entryEntity =
    flow.entryPoint !== undefined ? workspace.model.entities[flow.entryPoint.entityId] : undefined;

  const view: ViewDocument = {
    schemaVersion: SUPPORTED_SCHEMA_VERSION,
    id: viewId,
    name: flow.name,
    kind: 'flow',
    defaultFlowId: flowId,
    nodes: {},
  };
  if (entryEntity !== undefined && (entryEntity.kind === 'service' || entryEntity.kind === 'gateway')) {
    view.rootEntityId = entryEntity.id;
  }
  if (optimized.lifelineOrder.length > 0) {
    view.lifelineOrder = optimized.lifelineOrder;
  }

  return {
    view,
    existed: false,
    placedEntityCount: optimized.lifelineOrder.length,
  };
}

/**
 * 为指定存储实体（database / cache / queue）一键生成专属数据视图（ER / Cache / Event）并自动排版。
 */
export function buildDataViewForStorage(
  workspace: WorkspaceState,
  storageId: string,
): QuickFixViewResult | null {
  const host = workspace.model.entities[storageId];
  if (
    host === undefined ||
    (host.kind !== 'database' && host.kind !== 'cache' && host.kind !== 'queue')
  ) {
    return null;
  }

  const existing = Object.values(workspace.views)
    .filter((v) => v.kind === 'er' && v.rootEntityId === storageId)
    .sort((a, b) => compareAscii(a.id, b.id))[0];
  if (existing !== undefined) {
    return {
      view: existing,
      existed: true,
      placedEntityCount: Object.keys(existing.nodes).length,
    };
  }

  const meta: { prefix: string; suffix: string; dataModelKind: DataModelKind } =
    host.kind === 'database'
      ? { prefix: 'view_er_', suffix: 'ER', dataModelKind: 'relational' }
      : host.kind === 'cache'
        ? { prefix: 'view_cache_', suffix: 'Cache', dataModelKind: 'cache' }
        : { prefix: 'view_event_', suffix: 'Events', dataModelKind: 'event' };

  const usedIds = collectUsedIds(workspace);
  const viewId = allocateUniqueViewId(usedIds, meta.prefix, storageId);

  const draft: ViewDocument = {
    schemaVersion: SUPPORTED_SCHEMA_VERSION,
    id: viewId,
    name: `${host.name} · ${meta.suffix}`,
    kind: 'er',
    dataModelKind: meta.dataModelKind,
    rootEntityId: storageId,
    autoRollupEdges: false,
    consolidateEdges: false,
    nodes: {},
  };

  const laidOut = computeSmartAutoLayout(workspace.model, draft, {
    direction: 'auto',
    lod: 'detail',
    gridSize: workspace.config.preferences.gridSize,
    populateMissing: true,
    resetWaypoints: true,
  });

  return {
    view: laidOut.view,
    existed: false,
    placedEntityCount: Object.keys(laidOut.view.nodes).length,
  };
}
