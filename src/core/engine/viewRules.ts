// ============================================================================
// Arch Workbench View-Entity Governance & Cross-View Association Rules (v0.12)
// Pure TypeScript — ZERO React, Zustand, DOM, or Node.js dependencies.
// Governs allowed entity kinds, automatic parent ownership, and cross-storage
// data-flow relation rules across:
//   - L1/L2 System Architecture (`system_arch`)
//   - L3 Service Internal Components (`service_l3`)
//   - ER Relational Tables (`er_schema`)
//   - Redis Cache Key-Space (`cache_schema`)
//   - MQ Event / Topic Schemas (`event_schema`)
//   - Cross-Storage Data Lineage (`data_lineage`)
//   - Sequence Diagrams (`flow_sequence`)
// ============================================================================

import { isDataSchemaEntityKind } from '../schema/constants';
import { compareCodePoints } from './deterministicSort';
import type {
  DataModelKind,
  Entity,
  EntityKind,
  RelationKind,
  SemanticModel,
  ViewDocument,
} from '../schema/types';

export type ViewContextKind =
  | 'system_arch'
  | 'service_l3'
  | 'er_schema'
  | 'cache_schema'
  | 'event_schema'
  | 'data_lineage'
  | 'flow_sequence';

export interface ViewRuleProfile {
  contextKind: ViewContextKind;
  badge: string;
  title: string;
  ruleSummary: string;
  allowedEntityKinds: readonly EntityKind[];
  recommendedRelationKinds: readonly RelationKind[];
  autoParentId?: string;
  rootEntityName?: string;
}

export interface ViewPlacementDecision {
  allowed: boolean;
  reason?: string;
  suggestedAction?: string;
  autoParentId?: string;
}

export interface RelationRuleDecision {
  allowed: boolean;
  defaultKind: RelationKind;
  reason?: string;
}

const SYSTEM_ARCH_ENTITY_KINDS: readonly EntityKind[] = [
  'domain',
  'gateway',
  'service',
  'database',
  'cache',
  'queue',
  'external',
];

const SERVICE_L3_ENTITY_KINDS: readonly EntityKind[] = ['component'];
const ER_SCHEMA_ENTITY_KINDS: readonly EntityKind[] = ['table'];
const CACHE_SCHEMA_ENTITY_KINDS: readonly EntityKind[] = ['cache_key'];
const EVENT_SCHEMA_ENTITY_KINDS: readonly EntityKind[] = ['event_schema'];
const DATA_LINEAGE_ENTITY_KINDS: readonly EntityKind[] = ['table', 'cache_key', 'event_schema'];
const FLOW_SEQUENCE_ENTITY_KINDS: readonly EntityKind[] = [];

const ENTITY_KIND_CN: Record<EntityKind, string> = {
  domain: '业务域 (Domain)',
  gateway: '接入网关 (Gateway)',
  service: '业务服务 (Service)',
  component: '服务内部组件 (Component)',
  database: '数据库 (Database)',
  cache: '分布式缓存 (Cache)',
  queue: '消息队列 (Queue)',
  table: '关系数据表 (Table)',
  cache_key: '缓存键结构 (Cache Key)',
  event_schema: '事件/Topic 契约 (Event Schema)',
  external: '外部系统 (External)',
};

/** 沿 parentId 向上查找指定祖先（严格带 visited 防环保护） */
function hasAncestor(
  entity: Entity,
  targetAncestorId: string,
  entities: Record<string, Entity>,
): boolean {
  const visited = new Set<string>([entity.id]);
  let curr: string | undefined = entity.parentId;
  while (curr !== undefined) {
    if (curr === targetAncestorId) return true;
    if (visited.has(curr)) return false;
    visited.add(curr);
    curr = entities[curr]?.parentId;
  }
  return false;
}

export type ArchitectureViewLevel = 'l1' | 'l2' | 'l3';

export interface ArchitectureViewTreeRow {
  view: ViewDocument;
  depth: number;
  level: ArchitectureViewLevel;
}

/** 判定架构视图的层级（L1 全局/专题架构、L2 业务域架构、L3 服务内部组件） */
export function resolveArchitectureViewLevel(
  model: SemanticModel,
  view: ViewDocument,
): ArchitectureViewLevel {
  if (view.rootEntityId !== undefined) {
    const root = model.entities[view.rootEntityId];
    if (root?.kind === 'service' || root?.kind === 'gateway') return 'l3';
    if (root?.kind === 'domain') return 'l2';
  }
  return 'l1';
}

/** 推导视图在层级树 / 面包屑中的直接父视图 ID（带 visited 防环保护） */
export function resolveParentViewId(
  model: SemanticModel,
  views: Record<string, ViewDocument>,
  targetView: ViewDocument,
): string | null {
  if (targetView.rootEntityId === undefined) return null;

  const archViews = Object.values(views)
    .filter((v) => v.kind === 'architecture' && v.id !== targetView.id)
    .sort((a, b) => compareCodePoints(a.name, b.name) || compareCodePoints(a.id, b.id));
  if (archViews.length === 0) return null;

  const l1Views = archViews.filter((v) => resolveArchitectureViewLevel(model, v) === 'l1');
  const l2Views = archViews.filter((v) => resolveArchitectureViewLevel(model, v) === 'l2');

  const rootEnt = model.entities[targetView.rootEntityId];

  // 辅助：沿实体 parentId 向上查找所有祖先 ID（严格维护 visited 防环）
  const ancestorIds: string[] = [];
  if (rootEnt !== undefined) {
    const visited = new Set<string>([rootEnt.id]);
    let curr: string | undefined = rootEnt.parentId;
    while (curr !== undefined) {
      if (visited.has(curr)) break;
      visited.add(curr);
      ancestorIds.push(curr);
      curr = model.entities[curr]?.parentId;
    }
  }

  // 1. L2 业务域视图：优先挂在祖先域 L2 下，其次挂在包含该域或其子节点的 L1 下，否则挂在主 L1 下
  if (targetView.kind === 'architecture' && rootEnt?.kind === 'domain') {
    for (const ancId of ancestorIds) {
      const parentL2 = l2Views.find((v) => v.rootEntityId === ancId);
      if (parentL2 !== undefined) return parentL2.id;
    }
    const domainChildIds = new Set(
      Object.values(model.entities)
        .filter((e) => e.parentId === rootEnt.id)
        .map((e) => e.id),
    );
    const hostL1 = l1Views.find(
      (v) =>
        v.nodes[rootEnt.id] !== undefined ||
        Object.keys(v.nodes).some((nid) => domainChildIds.has(nid)),
    );
    return hostL1?.id ?? l1Views[0]?.id ?? null;
  }

  // 2. L3 服务内部视图或下钻数据视图：优先挂在所属业务域的 L2 视图下（实现 L1 -> L2 -> L3 语义三级树）
  for (const ancId of ancestorIds) {
    const ownerL2 = l2Views.find((v) => v.rootEntityId === ancId);
    if (ownerL2 !== undefined) return ownerL2.id;
  }
  const containingL2 = l2Views.find((v) => v.nodes[targetView.rootEntityId ?? ''] !== undefined);
  if (containingL2 !== undefined) return containingL2.id;

  // 3. 否则挂在包含该 rootEntityId 的 L1 架构视图下（或主 L1 视图）
  const containingL1 = l1Views.find((v) => v.nodes[targetView.rootEntityId ?? ''] !== undefined);
  return containingL1?.id ?? l1Views[0]?.id ?? null;
}

/**
 * 构建语义化的架构视图三级树（L1 -> L2 -> L3）：
 * - 归属于某 Domain 的 L3 视图自动缩进挂在该 Domain 的 L2 视图下；
 * - 同级子节点严格保证 L2 排在 L3 之前，绝不出现 L3 倒挂在 L2 上方；
 * - 全程带 visited 防环保护。
 */
export function buildArchitectureViewTree(
  model: SemanticModel,
  views: Record<string, ViewDocument>,
): ArchitectureViewTreeRow[] {
  const archViews = Object.values(views).filter((v) => v.kind === 'architecture');
  const archById = new Map<string, ViewDocument>();
  for (const v of archViews) archById.set(v.id, v);

  const levelRank: Record<ArchitectureViewLevel, number> = { l1: 0, l2: 1, l3: 2 };
  const compareViews = (a: ViewDocument, b: ViewDocument): number => {
    const la = levelRank[resolveArchitectureViewLevel(model, a)];
    const lb = levelRank[resolveArchitectureViewLevel(model, b)];
    if (la !== lb) return la - lb;
    const cmp = compareCodePoints(a.name, b.name);
    if (cmp !== 0) return cmp;
    return compareCodePoints(a.id, b.id);
  };

  const childrenMap = new Map<string, ViewDocument[]>();
  const roots: ViewDocument[] = [];

  for (const v of archViews) {
    const parentId = resolveParentViewId(model, views, v);
    if (parentId !== null && archById.has(parentId) && parentId !== v.id) {
      const list = childrenMap.get(parentId) ?? [];
      list.push(v);
      childrenMap.set(parentId, list);
    } else {
      roots.push(v);
    }
  }

  const visited = new Set<string>();
  const rows: ArchitectureViewTreeRow[] = [];

  const visit = (v: ViewDocument, depth: number): void => {
    if (visited.has(v.id)) return;
    visited.add(v.id);
    rows.push({
      view: v,
      depth,
      level: resolveArchitectureViewLevel(model, v),
    });
    const kids = (childrenMap.get(v.id) ?? []).sort(compareViews);
    for (const child of kids) {
      visit(child, depth + 1);
    }
  };

  for (const r of roots.sort(compareViews)) {
    visit(r, 0);
  }
  // 防环兜底：若有成环孤岛视图，按层级顺序平铺呈现
  for (const v of archViews.sort(compareViews)) {
    if (!visited.has(v.id)) {
      visit(v, 0);
    }
  }

  return rows;
}

/**
 * 解析视图的实时展示名称：
 * 对于绑定了领域（L2）或服务/网关（L3）根实体的架构视图，直接读取根实体最新 `name`（单源真理，修改实体名零脏标视图文件）。
 */
export function resolveViewDisplayName(
  model: SemanticModel,
  view: ViewDocument,
): string {
  if (view.kind === 'architecture' && view.rootEntityId !== undefined) {
    const root = model.entities[view.rootEntityId];
    if (
      root !== undefined &&
      (root.kind === 'domain' || root.kind === 'service' || root.kind === 'gateway')
    ) {
      return root.name;
    }
  }
  return view.name;
}

/** 构建当前视图的完整层级面包屑（如 L1 系统上下文 > SAAS > Order Service），带 visited 防环 */
export function buildViewBreadcrumbs(
  model: SemanticModel,
  views: Record<string, ViewDocument>,
  activeView: ViewDocument | undefined,
): Array<{ id: string; name: string }> {
  if (activeView === undefined) return [];
  const chain: Array<{ id: string; name: string }> = [];
  const visited = new Set<string>();
  let curr: ViewDocument | undefined = activeView;

  while (curr !== undefined && !visited.has(curr.id)) {
    visited.add(curr.id);
    chain.unshift({ id: curr.id, name: resolveViewDisplayName(model, curr) });
    const parentId = resolveParentViewId(model, views, curr);
    curr = parentId !== null ? views[parentId] : undefined;
  }

  return chain;
}

/** 推导数据视图（kind === 'er'）的具体子模式 */
export function resolveDataModelKind(
  model: SemanticModel,
  view: ViewDocument,
): DataModelKind {
  if (view.dataModelKind !== undefined) return view.dataModelKind;
  if (view.rootEntityId !== undefined) {
    const root = model.entities[view.rootEntityId];
    if (root?.kind === 'cache') return 'cache';
    if (root?.kind === 'queue') return 'event';
  }
  return 'relational';
}

/** 解析当前视图所属的语义上下文类型 */
export function resolveViewContextKind(
  model: SemanticModel,
  view: ViewDocument,
): ViewContextKind {
  if (view.kind === 'flow') return 'flow_sequence';
  if (view.kind === 'er') {
    const dataKind = resolveDataModelKind(model, view);
    switch (dataKind) {
      case 'cache':
        return 'cache_schema';
      case 'event':
        return 'event_schema';
      case 'lineage':
        return 'data_lineage';
      case 'relational':
        return 'er_schema';
    }
  }
  if (view.rootEntityId !== undefined) {
    const root = model.entities[view.rootEntityId];
    if (root !== undefined && (root.kind === 'service' || root.kind === 'gateway')) {
      return 'service_l3';
    }
  }
  return 'system_arch';
}

/** 获取当前视图的完整实体准入与归属规则描述 */
export function getViewRuleProfile(
  model: SemanticModel,
  view: ViewDocument,
): ViewRuleProfile {
  const contextKind = resolveViewContextKind(model, view);
  const rootEntity =
    view.rootEntityId !== undefined ? model.entities[view.rootEntityId] : undefined;

  switch (contextKind) {
    case 'service_l3': {
      const hostName = rootEntity?.name ?? view.rootEntityId ?? '当前服务';
      const profile: ViewRuleProfile = {
        contextKind: 'service_l3',
        badge: 'L3 服务内部',
        title: `${hostName} · 内部组件视图`,
        ruleSummary: `仅限建模「${hostName}」内部组件 (Component)，新建自动归属该服务；外部上下游依赖由边界桩自动投影。`,
        allowedEntityKinds: SERVICE_L3_ENTITY_KINDS,
        recommendedRelationKinds: ['sync', 'async', 'data_rw', 'depends'],
        rootEntityName: hostName,
      };
      if (rootEntity !== undefined) profile.autoParentId = rootEntity.id;
      return profile;
    }
    case 'er_schema': {
      const dbName = rootEntity?.name ?? '数据库';
      const profile: ViewRuleProfile = {
        contextKind: 'er_schema',
        badge: 'ER 关系表模型',
        title: rootEntity !== undefined ? `${dbName} · ER 数据表视图` : 'ER 数据模型视图',
        ruleSummary:
          rootEntity !== undefined
            ? `仅限建模「${dbName}」下属关系表 (Table) 与外键关联，新建表自动归属该库。`
            : '仅限建模关系型数据表 (Table) 与表间外键关联 (foreign_key)。',
        allowedEntityKinds: ER_SCHEMA_ENTITY_KINDS,
        recommendedRelationKinds: ['foreign_key'],
      };
      if (rootEntity !== undefined && rootEntity.kind === 'database') {
        profile.autoParentId = rootEntity.id;
        profile.rootEntityName = rootEntity.name;
      }
      return profile;
    }
    case 'cache_schema': {
      const cacheName = rootEntity?.name ?? 'Redis 缓存';
      const profile: ViewRuleProfile = {
        contextKind: 'cache_schema',
        badge: 'Cache Key-Space',
        title: rootEntity !== undefined ? `${cacheName} · 缓存键空间视图` : 'Cache Key-Space 视图',
        ruleSummary:
          rootEntity !== undefined
            ? `仅限建模「${cacheName}」下的缓存 Key 模板、数据结构（String/Hash/ZSet/Lock）与 TTL 策略。`
            : '仅限建模缓存 Key-Space 数据结构、TTL 与淘汰策略。',
        allowedEntityKinds: CACHE_SCHEMA_ENTITY_KINDS,
        recommendedRelationKinds: ['data_rw', 'depends'],
      };
      if (rootEntity !== undefined && rootEntity.kind === 'cache') {
        profile.autoParentId = rootEntity.id;
        profile.rootEntityName = rootEntity.name;
      }
      return profile;
    }
    case 'event_schema': {
      const mqName = rootEntity?.name ?? '消息总线';
      const profile: ViewRuleProfile = {
        contextKind: 'event_schema',
        badge: 'Event Topic 契约',
        title: rootEntity !== undefined ? `${mqName} · 事件契约视图` : 'Event Topic 契约视图',
        ruleSummary:
          rootEntity !== undefined
            ? `仅限建模「${mqName}」下的领域事件、命令消息与死信契约（Payload / Partition Key / DLQ）。`
            : '仅限建模异步事件与 Topic 消息契约，支持事件转发与死信链路关联。',
        allowedEntityKinds: EVENT_SCHEMA_ENTITY_KINDS,
        recommendedRelationKinds: ['async', 'depends'],
      };
      if (rootEntity !== undefined && rootEntity.kind === 'queue') {
        profile.autoParentId = rootEntity.id;
        profile.rootEntityName = rootEntity.name;
      }
      return profile;
    }
    case 'data_lineage': {
      return {
        contextKind: 'data_lineage',
        badge: '跨存储数据流',
        title: '跨存储数据血缘视图 (Data Lineage)',
        ruleSummary:
          '支持将关系表 (Table)、缓存键 (Cache Key) 与事件契约 (Event Schema) 同屏建模，表达 CDC / Outbox / 缓存回源等跨存储数据流转。',
        allowedEntityKinds: DATA_LINEAGE_ENTITY_KINDS,
        recommendedRelationKinds: ['async', 'data_rw', 'foreign_key'],
      };
    }
    case 'flow_sequence':
      return {
        contextKind: 'flow_sequence',
        badge: 'Sequence 时序图',
        title: '业务/接口时序视图',
        ruleSummary:
          '生命线由模型中的业务链路步骤（Flow.steps）自动派生，无需手动拖放实体；请通过接口编排或生命线拖拽进行建模。',
        allowedEntityKinds: FLOW_SEQUENCE_ENTITY_KINDS,
        recommendedRelationKinds: ['sync', 'async', 'data_rw'],
      };
    case 'system_arch': {
      const domainRoot = rootEntity?.kind === 'domain' ? rootEntity : undefined;
      const profile: ViewRuleProfile = {
        contextKind: 'system_arch',
        badge: domainRoot !== undefined ? 'L2 域架构' : 'L1 系统架构',
        title: domainRoot !== undefined ? `${domainRoot.name} · 域内架构视图` : 'L1 系统架构视图',
        ruleSummary:
          '建模服务、网关、数据库、缓存、消息队列、业务域与外部依赖；服务内部模块请下钻 L3，表/缓存键/事件契约请进入对应数据视图。',
        allowedEntityKinds: SYSTEM_ARCH_ENTITY_KINDS,
        recommendedRelationKinds: ['sync', 'async', 'data_rw', 'depends'],
      };
      if (domainRoot !== undefined) {
        profile.autoParentId = domainRoot.id;
        profile.rootEntityName = domainRoot.name;
      }
      return profile;
    }
  }
}

/**
 * 校验某实体类型（或已有模型实体）是否允许放置到目标视图，并返回自动 parentId 归属策略
 */
export function canPlaceEntityInView(
  model: SemanticModel,
  view: ViewDocument,
  entityKind: EntityKind,
  existingEntity?: Entity,
): ViewPlacementDecision {
  const profile = getViewRuleProfile(model, view);

  if (profile.contextKind === 'flow_sequence') {
    return {
      allowed: false,
      reason: '时序视图的生命线由链路步骤自动派生，不能直接拖放实体卡片',
      suggestedAction: '请在画布点击「+ 添加参与者」或从服务检查器的接口列表生成时序图',
    };
  }

  if (!profile.allowedEntityKinds.includes(entityKind)) {
    if (profile.contextKind === 'system_arch') {
      if (isDataSchemaEntityKind(entityKind)) {
        const viewLabel =
          entityKind === 'table'
            ? 'ER 数据模型视图'
            : entityKind === 'cache_key'
              ? 'Cache Key-Space 数据模型视图'
              : 'Event Topic 契约数据模型视图';
        return {
          allowed: false,
          reason: `${ENTITY_KIND_CN[entityKind]} 属于 ${viewLabel}，不可直接放入系统架构图`,
          suggestedAction: '请下钻对应的数据库 / 缓存 / 消息队列，或在跨存储数据流视图中建模',
        };
      }
      if (entityKind === 'component') {
        return {
          allowed: false,
          reason: `${ENTITY_KIND_CN[entityKind]} 属于服务内部 L3 组件视图，不可直接放入 L1 系统架构图`,
          suggestedAction: '请选中对应服务并进入「L3 内部组件视图」拆分内部模块',
        };
      }
    }

    if (profile.contextKind === 'service_l3') {
      return {
        allowed: false,
        reason: `服务内部 L3 视图仅允许放置「内部组件 (Component)」，不可直接放入 ${ENTITY_KIND_CN[entityKind]}`,
        suggestedAction: '外部服务/数据库/MQ 依赖会自动投影为左右边界桩，内部组件可直接拖线关联外部桩',
      };
    }
    if (profile.contextKind === 'er_schema') {
      return {
        allowed: false,
        reason: `ER 关系表视图仅允许放置「关系数据表 (Table)」，不可混入 ${ENTITY_KIND_CN[entityKind]}`,
        suggestedAction: '如需把表、缓存键和事件契约同屏连线，请创建「跨存储数据流 (Data Lineage)」视图',
      };
    }
    if (profile.contextKind === 'cache_schema') {
      return {
        allowed: false,
        reason: `Cache Key-Space 视图仅允许放置「缓存键结构 (Cache Key)」，不可混入 ${ENTITY_KIND_CN[entityKind]}`,
        suggestedAction: '如需表达缓存与 DB 表回源关系，请前往「跨存储数据流」视图',
      };
    }
    if (profile.contextKind === 'event_schema') {
      return {
        allowed: false,
        reason: `Event Topic 契约视图仅允许放置「事件契约 (Event Schema)」，不可混入 ${ENTITY_KIND_CN[entityKind]}`,
        suggestedAction: '如需表达表变更触发事件（CDC/Outbox），请前往「跨存储数据流」视图',
      };
    }
    if (profile.contextKind === 'data_lineage') {
      return {
        allowed: false,
        reason: `跨存储数据流视图仅允许放置数据模型（Table / Cache Key / Event Schema），不可混入 ${ENTITY_KIND_CN[entityKind]}`,
        suggestedAction: '请切回系统架构图维护服务与基础设施节点',
      };
    }
  }

  // 对已有模型实体执行跨作用域归属约束检查
  if (existingEntity !== undefined && view.rootEntityId !== undefined) {
    if (profile.contextKind === 'system_arch') {
      const rootEnt = model.entities[view.rootEntityId];
      if (rootEnt !== undefined && rootEnt.kind === 'domain') {
        const ownedByDomain =
          existingEntity.id === rootEnt.id ||
          existingEntity.parentId === undefined ||
          existingEntity.parentId === rootEnt.id ||
          hasAncestor(existingEntity, rootEnt.id, model.entities);
        if (!ownedByDomain && existingEntity.parentId !== undefined) {
          const ownerName =
            model.entities[existingEntity.parentId]?.name ?? existingEntity.parentId;
          return {
            allowed: false,
            reason: `实体「${existingEntity.name}」归属于「${ownerName}」，不可直接放入「${rootEnt.name}」L2 域视图`,
            suggestedAction: `请前往「${ownerName}」视图查看，或在 L1 系统全局视图维护跨域调用`,
          };
        }
      }
    }

    if (profile.contextKind === 'service_l3') {
      const parentId = existingEntity.parentId;
      const ownedByThisService =
        parentId === undefined ||
        parentId === view.rootEntityId ||
        hasAncestor(existingEntity, view.rootEntityId, model.entities);
      if (!ownedByThisService && parentId !== undefined) {
        const ownerName = model.entities[parentId]?.name ?? parentId;
        return {
          allowed: false,
          reason: `组件「${existingEntity.name}」归属于「${ownerName}」，不可放入「${profile.rootEntityName ?? view.rootEntityId}」的内部视图`,
          suggestedAction: `请前往「${ownerName}」的 L3 视图查看，或通过外部依赖关系调用`,
        };
      }
    }

    if (
      profile.contextKind === 'er_schema' ||
      profile.contextKind === 'cache_schema' ||
      profile.contextKind === 'event_schema'
    ) {
      const rootEnt = model.entities[view.rootEntityId];
      if (
        rootEnt !== undefined &&
        existingEntity.parentId !== undefined &&
        existingEntity.parentId !== rootEnt.id
      ) {
        const ownerHostName =
          model.entities[existingEntity.parentId]?.name ?? existingEntity.parentId;
        return {
          allowed: false,
          reason: `数据模型「${existingEntity.name}」归属于「${ownerHostName}」，不可混入「${rootEnt.name}」的数据视图`,
          suggestedAction: `请前往「${ownerHostName}」的数据视图，或使用「跨存储数据流」视图跨存储关联`,
        };
      }
    }
  }

  const decision: ViewPlacementDecision = { allowed: true };
  if (profile.autoParentId !== undefined) {
    decision.autoParentId = profile.autoParentId;
  }
  return decision;
}

/**
 * 校验实体间的语义连线规则，并推导默认合理的关系类型（RelationKind）
 */
export function evaluateRelationRule(
  source: Entity,
  target: Entity,
  explicitKind?: RelationKind,
): RelationRuleDecision {
  // 1. 表 <-> 表：仅允许外键关联
  if (source.kind === 'table' && target.kind === 'table') {
    if (explicitKind !== undefined && explicitKind !== 'foreign_key' && explicitKind !== 'depends') {
      return {
        allowed: false,
        defaultKind: 'foreign_key',
        reason: '两张关系表之间应使用外键关联 (foreign_key)，不支持同步/异步 RPC 调用',
      };
    }
    return { allowed: true, defaultKind: explicitKind ?? 'foreign_key' };
  }

  // 2. 数据模型（表 / 缓存键 / 事件契约）不可作为主动调用方调用微服务/网关/内部组件/业务域
  if (
    isDataSchemaEntityKind(source.kind) &&
    (target.kind === 'service' ||
      target.kind === 'gateway' ||
      target.kind === 'component' ||
      target.kind === 'external' ||
      target.kind === 'domain')
  ) {
    return {
      allowed: false,
      defaultKind: source.kind === 'event_schema' ? 'async' : 'data_rw',
      reason: `数据模型「${source.name}」不可主动调用「${target.name}」，请从服务/组件指向数据模型建立关系`,
    };
  }

  // 3. 跨存储数据流（Table / Cache Key / Event Schema 之间）：
  if (isDataSchemaEntityKind(source.kind) && isDataSchemaEntityKind(target.kind)) {
    if (source.kind === 'event_schema' || target.kind === 'event_schema') {
      if (explicitKind === 'foreign_key') {
        return {
          allowed: false,
          defaultKind: 'async',
          reason: '涉及事件契约的跨存储数据流（CDC / Outbox / 消费落表 / DLQ）请使用异步事件 (async)',
        };
      }
      return { allowed: true, defaultKind: explicitKind ?? 'async' };
    }
    // table <-> cache_key 或 cache_key <-> cache_key：默认 data_rw（回源/同步）
    if (explicitKind === 'foreign_key') {
      return {
        allowed: false,
        defaultKind: 'data_rw',
        reason: '缓存键与数据表之间的回源/同步关系请使用 data_rw',
      };
    }
    return { allowed: true, defaultKind: explicitKind ?? 'data_rw' };
  }

  // 4. 任何服务/网关/组件 -> 数据库/缓存/数据表/缓存键：默认 data_rw
  if (
    target.kind === 'database' ||
    target.kind === 'cache' ||
    target.kind === 'table' ||
    target.kind === 'cache_key'
  ) {
    if (explicitKind === 'foreign_key') {
      return {
        allowed: false,
        defaultKind: 'data_rw',
        reason: '外键关联 (foreign_key) 仅适用于两张关系表之间，访问存储/缓存请使用 data_rw',
      };
    }
    return { allowed: true, defaultKind: explicitKind ?? 'data_rw' };
  }

  // 5. 涉及消息队列或事件契约：默认 async
  if (
    source.kind === 'queue' ||
    target.kind === 'queue' ||
    source.kind === 'event_schema' ||
    target.kind === 'event_schema'
  ) {
    if (explicitKind === 'foreign_key') {
      return {
        allowed: false,
        defaultKind: 'async',
        reason: '消息队列/事件契约关系请使用异步事件 (async)',
      };
    }
    return { allowed: true, defaultKind: explicitKind ?? 'async' };
  }

  // 6. 其余服务/网关/组件/外部系统间调用：默认 sync
  if (explicitKind === 'foreign_key') {
    return {
      allowed: false,
      defaultKind: 'sync',
      reason: '外键关联 (foreign_key) 仅适用于关系表之间',
    };
  }
  return { allowed: true, defaultKind: explicitKind ?? 'sync' };
}
