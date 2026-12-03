import type { Entity, EntityKind, RouterOptions, SchemaVersion } from './types';

export const SUPPORTED_SCHEMA_VERSION: SchemaVersion = '0.2';

export const ID_PATTERN = /^[a-z][a-z0-9_-]{1,63}$/;

export const LOD_THRESHOLDS = {
  MACRO_MAX: 0.5,
  DETAIL_MIN: 1.25,
} as const;

export const DEFAULT_ROUTER_OPTIONS: RouterOptions = {
  clearance: 20,
  stubLength: 20,
  bendPenalty: 60,
  portSpacing: 16,
  crossingStyle: 'arc',
  trunkBundling: true,
};

export const ENTITY_ACCENT_COLORS: Record<EntityKind, string> = {
  domain: '#A855F7',
  gateway: '#06B6D4',
  service: '#6366F1',
  component: '#8B5CF6',
  database: '#F59E0B',
  cache: '#F43F5E',
  queue: '#10B981',
  table: '#F97316',
  cache_key: '#F43F5E',
  event_schema: '#10B981',
  external: '#94A3B8',
};

/**
 * 纯语义视觉色派生（绝不在 model/*.yaml 存储颜色）：
 * 让数据表（Entity/Junction/Log/Partitioned）、缓存键（String/Hash/ZSet/Lock）、
 * 事件契约（Domain/Command/DLQ）与 L3 模块在画布与检查器中与左侧原语组件库视觉严格一致。
 */
export function resolveEntityVisualAccent(entity: Entity): string {
  if (entity.kind === 'table') {
    switch (entity.spec?.tableKind) {
      case 'junction':
        return '#A78BFA';
      case 'log':
        return '#F59E0B';
      case 'partitioned':
        return '#06B6D4';
      default:
        return '#F97316';
    }
  }
  if (entity.kind === 'cache_key') {
    if (
      entity.spec?.cachePattern === 'distributed_lock' ||
      entity.spec?.cachePattern === 'rate_limit'
    ) {
      return '#38BDF8';
    }
    if (entity.spec?.dataStructure === 'hash') return '#F59E0B';
    if (entity.spec?.dataStructure === 'zset') return '#A78BFA';
    return '#F43F5E';
  }
  if (entity.kind === 'event_schema') {
    const probe = `${entity.name} ${entity.spec?.topicName ?? ''}`;
    if (/dlq|dead[_-]?letter/i.test(probe)) return '#F43F5E';
    if (/\.cmd\b|command|指令|命令/i.test(probe)) return '#38BDF8';
    return '#10B981';
  }
  if (entity.kind === 'component') {
    const probe = `${entity.name} ${entity.spec?.responsibility ?? ''}`;
    if (/handler|controller|接入|路由|入口|grpc|http|endpoint/i.test(probe)) return '#38BDF8';
    if (/worker|consumer|async|job|cron|异步|消费|任务/i.test(probe)) return '#F59E0B';
    if (/repo|repository|dao|store|仓储|持久|数据库/i.test(probe)) return '#10B981';
    if (/domain|领域|编排|规则/i.test(probe)) return '#818CF8';
  }
  return ENTITY_ACCENT_COLORS[entity.kind];
}

/** 判定某实体类型是否归属于数据模型分区（model/schemas.yaml） */
export function isDataSchemaEntityKind(kind: EntityKind): boolean {
  return kind === 'table' || kind === 'cache_key' || kind === 'event_schema';
}

export const WORKSPACE_FILE_PATHS = {
  WORKSPACE: 'workspace.yaml',
  ENTITIES: 'model/entities.yaml',
  SCHEMAS: 'model/schemas.yaml',
  RELATIONS: 'model/relations.yaml',
  FLOWS: 'model/flows.yaml',
  ADRS: 'model/adrs.yaml',
  RULES: 'rules.yaml',
  SOURCES: 'sources.yaml',
  STAGING_CANDIDATES: 'staging/candidates.yaml',
  overlayPath: (envId: string): string => `model/overlays/${envId}.yaml`,
  viewPath: (viewId: string): string => `views/${viewId}.view.yaml`,
} as const;
