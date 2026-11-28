// ============================================================================
// Arch Workbench View-Entity Governance & Cross-View Association Rules (v0.11)
// Pure TypeScript — ZERO React, Zustand, DOM, or Node.js dependencies.
// Defines which entity kinds belong to each view type (L1/L2 System Arch,
// L3 Service Internal Component, ER Schema, Sequence Flow) and enforces
// parent ownership & cross-entity relation rules cleanly.
// ============================================================================

import type {
  Entity,
  EntityKind,
  RelationKind,
  SemanticModel,
  ViewDocument,
} from '../schema/types';

export type ViewContextKind = 'system_arch' | 'service_l3' | 'er_schema' | 'flow_sequence';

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
const FLOW_SEQUENCE_ENTITY_KINDS: readonly EntityKind[] = [];

const ENTITY_KIND_CN: Record<EntityKind, string> = {
  domain: '业务域 (Domain)',
  gateway: '接入网关 (Gateway)',
  service: '业务服务 (Service)',
  component: '服务内部组件 (Component)',
  database: '数据库 (Database)',
  cache: '分布式缓存 (Cache)',
  queue: '消息队列 (Queue)',
  table: '数据表 (Table)',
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

/** 解析当前视图所属的语义上下文类型 */
export function resolveViewContextKind(
  model: SemanticModel,
  view: ViewDocument,
): ViewContextKind {
  if (view.kind === 'flow') return 'flow_sequence';
  if (view.kind === 'er') return 'er_schema';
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
      if (rootEntity !== undefined) {
        profile.autoParentId = rootEntity.id;
      }
      return profile;
    }
    case 'er_schema': {
      const dbName = rootEntity?.name ?? '数据库';
      const profile: ViewRuleProfile = {
        contextKind: 'er_schema',
        badge: 'ER 数据模型',
        title: rootEntity !== undefined ? `${dbName} · ER 数据表视图` : 'ER 数据模型视图',
        ruleSummary:
          rootEntity !== undefined
            ? `仅限建模「${dbName}」下属数据表 (Table) 与外键关联，新建表自动归属该库。`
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
    case 'flow_sequence':
      return {
        contextKind: 'flow_sequence',
        badge: 'Sequence 时序图',
        title: '业务/接口时序视图',
        ruleSummary:
          '生命线由模型中的业务链路步骤（Flow.steps）自动派生，无需手动拖放实体；请通过接口编排或子时序展开进行建模。',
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
          '建模服务、网关、数据库、缓存、消息队列、业务域与外部依赖；服务内部组件请下钻 L3 视图，数据表请进入 ER 视图。',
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
      suggestedAction: '请在「业务链路」中编排步骤，或从服务检查器的接口列表生成时序图',
    };
  }

  if (!profile.allowedEntityKinds.includes(entityKind)) {
    if (profile.contextKind === 'system_arch') {
      if (entityKind === 'table') {
        return {
          allowed: false,
          reason: `${ENTITY_KIND_CN[entityKind]} 属于 ER 数据模型视图，不可直接放入系统架构图`,
          suggestedAction: '请选中对应数据库并进入其 ER 视图建模数据表',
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
        suggestedAction: '外部服务/数据库/MQ 依赖会自动投影为左右边界桩，内部组件可直接关联外部桩',
      };
    }
    if (profile.contextKind === 'er_schema') {
      return {
        allowed: false,
        reason: `ER 数据视图仅允许放置「数据表 (Table)」，不可混入 ${ENTITY_KIND_CN[entityKind]}`,
        suggestedAction: '请切换回系统架构视图维护服务与基础设施组件',
      };
    }
  }

  // 对已有模型实体执行跨作用域归属约束检查（防止不同服务的内部组件或不同库的表串层混放）
  if (existingEntity !== undefined && view.rootEntityId !== undefined) {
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

    if (profile.contextKind === 'er_schema') {
      const rootEnt = model.entities[view.rootEntityId];
      if (
        rootEnt?.kind === 'database' &&
        existingEntity.parentId !== undefined &&
        existingEntity.parentId !== rootEnt.id
      ) {
        const ownerDbName =
          model.entities[existingEntity.parentId]?.name ?? existingEntity.parentId;
        return {
          allowed: false,
          reason: `数据表「${existingEntity.name}」归属于「${ownerDbName}」，不可混入「${rootEnt.name}」的 ER 视图`,
          suggestedAction: `请切换至「${ownerDbName}」的 ER 视图查看该表`,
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
        reason: '两张数据表之间应使用外键关联 (foreign_key)，不支持同步/异步 RPC 调用',
      };
    }
    return { allowed: true, defaultKind: explicitKind ?? 'foreign_key' };
  }

  // 2. 数据表不可作为主动调用方调用服务/网关/消息队列/外部系统
  if (
    source.kind === 'table' &&
    (target.kind === 'service' ||
      target.kind === 'gateway' ||
      target.kind === 'component' ||
      target.kind === 'queue' ||
      target.kind === 'external' ||
      target.kind === 'domain')
  ) {
    return {
      allowed: false,
      defaultKind: 'data_rw',
      reason: `数据表「${source.name}」不可主动调用「${target.name}」，请从服务/组件指向数据表建立 data_rw 关系`,
    };
  }

  // 3. 任何服务/网关/组件 -> 数据库/缓存/数据表：默认 data_rw，禁止 foreign_key
  if (target.kind === 'database' || target.kind === 'cache' || target.kind === 'table') {
    if (explicitKind === 'foreign_key') {
      return {
        allowed: false,
        defaultKind: 'data_rw',
        reason: '外键关联 (foreign_key) 仅适用于两张数据表之间，服务访问存储请使用 data_rw',
      };
    }
    return { allowed: true, defaultKind: explicitKind ?? 'data_rw' };
  }

  // 4. 涉及消息队列：默认 async
  if (source.kind === 'queue' || target.kind === 'queue') {
    if (explicitKind === 'foreign_key') {
      return {
        allowed: false,
        defaultKind: 'async',
        reason: '消息队列关系请使用异步事件 (async)',
      };
    }
    return { allowed: true, defaultKind: explicitKind ?? 'async' };
  }

  // 5. 其余服务/网关/组件/外部系统间调用：默认 sync
  if (explicitKind === 'foreign_key') {
    return {
      allowed: false,
      defaultKind: 'sync',
      reason: '外键关联 (foreign_key) 仅适用于数据表之间',
    };
  }
  return { allowed: true, defaultKind: explicitKind ?? 'sync' };
}
