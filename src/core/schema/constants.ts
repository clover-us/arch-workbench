import type { EntityKind, RouterOptions, SchemaVersion } from './types';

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
  domain: '#64748B',
  gateway: '#06B6D4',
  service: '#6366F1',
  component: '#8B5CF6',
  database: '#F59E0B',
  cache: '#F43F5E',
  queue: '#10B981',
  table: '#F59E0B',
  cache_key: '#F43F5E',
  event_schema: '#10B981',
  external: '#94A3B8',
};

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
