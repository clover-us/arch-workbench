// ============================================================================
// Arch Workbench Architecture-Synchronized Data & Sequence View Tree (v0.15)
// Pure TypeScript — ZERO React, Zustand, DOM, or Node.js dependencies.
// Computes transient virtual placeholders for unmodeled data containers
// (Database / Cache / Queue) and service-scoped sequence hierarchies
// (Service / Gateway -> Endpoints & Bound Flows) without writing empty files.
// ============================================================================

import type {
  DataModelKind,
  Entity,
  Flow,
  SemanticModel,
  ViewDocument,
} from '../schema/types';
import { compareCodePoints } from './deterministicSort';

export interface ResolvedEntityDomain {
  domainId: string;
  domainName: string;
}

/**
 * 沿 entity.parentId 向上查找最近的业务域（kind === 'domain'）祖先。
 * 严格维护 visited 防环保护，绝不出现无限递归。
 */
export function resolveEntityDomain(
  model: SemanticModel,
  entityId: string,
): ResolvedEntityDomain | null {
  const visited = new Set<string>();
  let currId: string | undefined = model.entities[entityId]?.parentId;
  while (currId !== undefined && !visited.has(currId)) {
    visited.add(currId);
    const ent = model.entities[currId];
    if (ent === undefined) return null;
    if (ent.kind === 'domain') {
      return { domainId: ent.id, domainName: ent.name };
    }
    currId = ent.parentId;
  }
  return null;
}

export interface VirtualDataViewPlaceholder {
  entityId: string;
  entityKind: 'database' | 'cache' | 'queue';
  entityName: string;
  suggestedViewName: string;
  dataModelKind: Exclude<DataModelKind, 'lineage'>;
  badgeLabel: 'ER' | 'CACHE' | 'EVENT';
  /** 模型中已挂在该存储容器下的子实体数量（表 / 键 / 事件契约） */
  childCount: number;
  domainId?: string;
  domainName?: string;
  hasNameCollision?: boolean;
}

export interface DataViewSyncResult {
  materializedViews: ViewDocument[];
  placeholders: VirtualDataViewPlaceholder[];
}

export interface ServiceSequenceItem {
  key: string;
  entityId: string;
  memberId?: string;
  label: string;
  flowId?: string;
  viewId?: string;
  stepCount: number;
}

export interface UnmodeledEndpointItem {
  entityId: string;
  memberId: string;
  name: string;
}

export interface ServiceSequenceGroup {
  entityId: string;
  entityKind: 'service' | 'gateway';
  entityName: string;
  domainId?: string;
  domainName?: string;
  hasNameCollision?: boolean;
  items: ServiceSequenceItem[];
  unmodeledEndpoints: UnmodeledEndpointItem[];
}

export interface SequenceDomainBucket {
  /** 公共/未分域为 '__shared__'，业务域为 domain 实体 ID */
  key: string;
  domainId?: string;
  domainName: string;
  isShared: boolean;
  groups: ServiceSequenceGroup[];
}

export interface SequenceViewSyncResult {
  serviceGroups: ServiceSequenceGroup[];
  /** 按「公共未分域置顶 → 各业务域名称升序」组织的二级分组桶 */
  domainBuckets: SequenceDomainBucket[];
  /** 当前是否存在至少 1 个归属于业务域的服务/网关 */
  hasDomains: boolean;
  globalViews: ViewDocument[];
  globalFlows: Flow[];
}

function compareAscii(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function dataHostKindOrder(kind: 'database' | 'cache' | 'queue'): number {
  switch (kind) {
    case 'database':
      return 0;
    case 'cache':
      return 1;
    case 'queue':
      return 2;
  }
}

/**
 * 同步架构层存储容器（database / cache / queue）到「数据」视图分组：
 * - 已有对应 rootEntityId 的 ER/Cache/Event 视图归入 materializedViews；
 * - 尚未建模数据视图的存储容器以纯瞬态占位项返回（点击时再按需创建 views/*.view.yaml，0 空文件污染）。
 */
export function buildDataViewSyncList(
  model: SemanticModel,
  views: Record<string, ViewDocument>,
): DataViewSyncResult {
  const materializedViews = Object.values(views)
    .filter((v) => v.kind === 'er')
    .sort((a, b) => compareCodePoints(a.name, b.name) || compareAscii(a.id, b.id));

  const coveredRootIds = new Set<string>();
  for (const v of materializedViews) {
    if (v.rootEntityId !== undefined) {
      coveredRootIds.add(v.rootEntityId);
    }
  }

  const childCountByParent = new Map<string, number>();
  for (const ent of Object.values(model.entities)) {
    if (ent.parentId !== undefined) {
      childCountByParent.set(ent.parentId, (childCountByParent.get(ent.parentId) ?? 0) + 1);
    }
  }

  const dataHosts = Object.values(model.entities)
    .filter(
      (e): e is Entity & { kind: 'database' | 'cache' | 'queue' } =>
        e.kind === 'database' || e.kind === 'cache' || e.kind === 'queue',
    )
    .sort(
      (a, b) =>
        dataHostKindOrder(a.kind) - dataHostKindOrder(b.kind) ||
        compareCodePoints(a.name, b.name) ||
        compareAscii(a.id, b.id),
    );

  const dataHostNameCounts = new Map<string, number>();
  for (const host of dataHosts) {
    const key = host.name.trim().toLowerCase();
    dataHostNameCounts.set(key, (dataHostNameCounts.get(key) ?? 0) + 1);
  }

  const placeholders: VirtualDataViewPlaceholder[] = [];
  for (const host of dataHosts) {
    if (coveredRootIds.has(host.id)) continue;
    const meta: {
      suffix: string;
      dataModelKind: Exclude<DataModelKind, 'lineage'>;
      badgeLabel: 'ER' | 'CACHE' | 'EVENT';
    } =
      host.kind === 'database'
        ? { suffix: 'ER 模型', dataModelKind: 'relational', badgeLabel: 'ER' }
        : host.kind === 'cache'
          ? { suffix: 'Cache Key-Space', dataModelKind: 'cache', badgeLabel: 'CACHE' }
          : { suffix: 'Event 契约', dataModelKind: 'event', badgeLabel: 'EVENT' };

    const domain = resolveEntityDomain(model, host.id);
    const hasNameCollision = (dataHostNameCounts.get(host.name.trim().toLowerCase()) ?? 0) > 1;
    const suggestedPrefix =
      hasNameCollision && domain !== null ? `${domain.domainName} / ${host.name}` : host.name;

    const placeholder: VirtualDataViewPlaceholder = {
      entityId: host.id,
      entityKind: host.kind,
      entityName: host.name,
      suggestedViewName: `${suggestedPrefix} · ${meta.suffix}`,
      dataModelKind: meta.dataModelKind,
      badgeLabel: meta.badgeLabel,
      childCount: childCountByParent.get(host.id) ?? 0,
    };
    if (domain !== null) {
      placeholder.domainId = domain.domainId;
      placeholder.domainName = domain.domainName;
    }
    if (hasNameCollision) {
      placeholder.hasNameCollision = true;
    }
    placeholders.push(placeholder);
  }

  return { materializedViews, placeholders };
}

/**
 * 同步架构层服务与网关（service / gateway）及其接口到「时序」分组：
 * - 每个服务自动作为一级树节点展示，其下聚合归属该服务的独立时序视图与已绑定接口链路；
 * - 该服务已声明但尚未建立时序图的接口作为轻量待建模项呈现（点击自动生成草稿并打开时序图）；
 * - 未绑定特定服务的独立时序视图与全局业务链路归入 globalViews / globalFlows，100% 兼容旧数据。
 */
export function buildSequenceViewSyncTree(
  model: SemanticModel,
  views: Record<string, ViewDocument>,
): SequenceViewSyncResult {
  const serviceHosts = Object.values(model.entities)
    .filter(
      (e): e is Entity & { kind: 'service' | 'gateway' } =>
        e.kind === 'service' || e.kind === 'gateway',
    )
    .sort(
      (a, b) =>
        (a.kind === 'gateway' ? 0 : 1) - (b.kind === 'gateway' ? 0 : 1) ||
        compareCodePoints(a.name, b.name) ||
        compareAscii(a.id, b.id),
    );

  const serviceHostIds = new Set<string>(serviceHosts.map((s) => s.id));
  const allFlowViews = Object.values(views)
    .filter((v) => v.kind === 'flow')
    .sort((a, b) => compareCodePoints(a.name, b.name) || compareAscii(a.id, b.id));
  const allFlows = Object.values(model.flows).sort(
    (a, b) => compareCodePoints(a.name, b.name) || compareAscii(a.id, b.id),
  );

  // 将每个独立 flow 视图归属到对应服务（优先 rootEntityId，其次 defaultFlowId.entryPoint.entityId）
  const viewsByService = new Map<string, ViewDocument[]>();
  const globalViews: ViewDocument[] = [];
  const coveredFlowIdsByView = new Set<string>();

  for (const fv of allFlowViews) {
    const boundFlow =
      fv.defaultFlowId !== undefined ? model.flows[fv.defaultFlowId] : undefined;
    const ownerId =
      fv.rootEntityId !== undefined && serviceHostIds.has(fv.rootEntityId)
        ? fv.rootEntityId
        : boundFlow?.entryPoint !== undefined && serviceHostIds.has(boundFlow.entryPoint.entityId)
          ? boundFlow.entryPoint.entityId
          : null;

    if (ownerId !== null) {
      const list = viewsByService.get(ownerId) ?? [];
      list.push(fv);
      viewsByService.set(ownerId, list);
      if (boundFlow !== undefined) {
        coveredFlowIdsByView.add(boundFlow.id);
      }
    } else {
      globalViews.push(fv);
      if (boundFlow !== undefined) {
        coveredFlowIdsByView.add(boundFlow.id);
      }
    }
  }

  // 将绑定到某服务 entryPoint 的链路归入对应服务，其余归入全局链路
  const flowsByService = new Map<string, Flow[]>();
  const globalFlows: Flow[] = [];
  for (const flow of allFlows) {
    const ep = flow.entryPoint;
    if (ep !== undefined && serviceHostIds.has(ep.entityId)) {
      const list = flowsByService.get(ep.entityId) ?? [];
      list.push(flow);
      flowsByService.set(ep.entityId, list);
    } else if (!coveredFlowIdsByView.has(flow.id)) {
      globalFlows.push(flow);
    }
  }

  const serviceNameCounts = new Map<string, number>();
  for (const svc of serviceHosts) {
    const key = svc.name.trim().toLowerCase();
    serviceNameCounts.set(key, (serviceNameCounts.get(key) ?? 0) + 1);
  }

  const serviceGroups: ServiceSequenceGroup[] = serviceHosts.map((svc) => {
    const items: ServiceSequenceItem[] = [];
    const coveredMemberIds = new Set<string>();

    const svcViews = viewsByService.get(svc.id) ?? [];
    for (const fv of svcViews) {
      const boundFlow =
        fv.defaultFlowId !== undefined ? model.flows[fv.defaultFlowId] : undefined;
      if (boundFlow?.entryPoint?.memberId !== undefined) {
        coveredMemberIds.add(boundFlow.entryPoint.memberId);
      }
      const item: ServiceSequenceItem = {
        key: `view:${fv.id}`,
        entityId: svc.id,
        label: fv.name,
        viewId: fv.id,
        stepCount: boundFlow?.steps.length ?? 0,
      };
      if (boundFlow !== undefined) {
        item.flowId = boundFlow.id;
        if (boundFlow.entryPoint?.memberId !== undefined) {
          item.memberId = boundFlow.entryPoint.memberId;
        }
      }
      items.push(item);
    }

    const svcFlows = flowsByService.get(svc.id) ?? [];
    for (const fl of svcFlows) {
      if (fl.entryPoint?.memberId !== undefined) {
        coveredMemberIds.add(fl.entryPoint.memberId);
      }
      if (coveredFlowIdsByView.has(fl.id)) continue;
      const member =
        fl.entryPoint?.memberId !== undefined
          ? (svc.members ?? []).find((m) => m.id === fl.entryPoint?.memberId)
          : undefined;
      const item: ServiceSequenceItem = {
        key: `flow:${fl.id}`,
        entityId: svc.id,
        label: member !== undefined ? member.name : fl.name,
        flowId: fl.id,
        stepCount: fl.steps.length,
      };
      if (fl.entryPoint?.memberId !== undefined) {
        item.memberId = fl.entryPoint.memberId;
      }
      items.push(item);
    }

    const unmodeledEndpoints: UnmodeledEndpointItem[] = (svc.members ?? [])
      .filter((m) => m.kind === 'endpoint' && !coveredMemberIds.has(m.id))
      .map((m) => ({
        entityId: svc.id,
        memberId: m.id,
        name: m.name,
      }));

    const domain = resolveEntityDomain(model, svc.id);
    const hasNameCollision = (serviceNameCounts.get(svc.name.trim().toLowerCase()) ?? 0) > 1;

    const group: ServiceSequenceGroup = {
      entityId: svc.id,
      entityKind: svc.kind,
      entityName: svc.name,
      items,
      unmodeledEndpoints,
    };
    if (domain !== null) {
      group.domainId = domain.domainId;
      group.domainName = domain.domainName;
    }
    if (hasNameCollision) {
      group.hasNameCollision = true;
    }
    return group;
  });

  // 按「未归属任何域的公共服务置顶 → 各业务域按名称升序」组装确定性域桶
  const sharedGroups: ServiceSequenceGroup[] = [];
  const groupsByDomain = new Map<string, { domainId: string; domainName: string; groups: ServiceSequenceGroup[] }>();

  for (const grp of serviceGroups) {
    if (grp.domainId === undefined || grp.domainName === undefined) {
      sharedGroups.push(grp);
    } else {
      const existing = groupsByDomain.get(grp.domainId);
      if (existing === undefined) {
        groupsByDomain.set(grp.domainId, {
          domainId: grp.domainId,
          domainName: grp.domainName,
          groups: [grp],
        });
      } else {
        existing.groups.push(grp);
      }
    }
  }

  const domainBuckets: SequenceDomainBucket[] = [];
  if (sharedGroups.length > 0) {
    domainBuckets.push({
      key: '__shared__',
      domainName: '公共 / 顶层',
      isShared: true,
      groups: sharedGroups,
    });
  }

  const sortedDomains = Array.from(groupsByDomain.values()).sort(
    (a, b) => compareCodePoints(a.domainName, b.domainName) || compareAscii(a.domainId, b.domainId),
  );
  for (const d of sortedDomains) {
    domainBuckets.push({
      key: d.domainId,
      domainId: d.domainId,
      domainName: d.domainName,
      isShared: false,
      groups: d.groups,
    });
  }

  return {
    serviceGroups,
    domainBuckets,
    hasDomains: sortedDomains.length > 0,
    globalViews,
    globalFlows,
  };
}
