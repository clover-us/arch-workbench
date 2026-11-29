// ============================================================================
// Arch Workbench Local MCP Server Core (v0.7)
// Pure TypeScript — ZERO React, Zustand, DOM, or Node.js imports.
// Exposes `.arch/` semantic topology, ER schema, flows, drift lint, and
// Hard-Error-guarded semantic writes to external AI coding agents.
// ============================================================================

import {
  detectArchitectureDrift,
  importDockerComposeToWorkspace,
  type ApiContractFormat,
  type DriftCheckInput,
} from '../engine/assetImport';
import { computeAutoLayout, type LayoutDirection } from '../engine/autoLayout';
import { lintWorkspaceCanvas } from '../engine/canvasLint';
import {
  analyzeEntityImpact,
  formatImpactReportMarkdown,
  type ImpactDirection,
} from '../engine/impactAnalysis';
import {
  generateArchitectureRfcBundle,
  type RfcSvgMode,
} from '../engine/rfcExporter';
import {
  applyCandidateDecisions,
  collectRepoAssets,
  parseStagingDocument,
  scanAssetsToStaging,
  serializeStagingDocument,
  type CandidateDecisionInput,
} from '../engine/staging';
import { syncSqlDdlToWorkspace } from '../engine/ddlSync';
import {
  computeLineDiff,
  deserializeWorkspaceWithDiagnostics,
  serializeWorkspace,
  type SerializedWorkspaceFiles,
} from '../engine/serializer';
import { validateWorkspace } from '../engine/validator';
import {
  canPlaceEntityInView,
  resolveDataModelKind,
  resolveViewContextKind,
} from '../engine/viewRules';
import {
  ID_PATTERN,
  SUPPORTED_SCHEMA_VERSION,
  WORKSPACE_FILE_PATHS,
  isDataSchemaEntityKind,
} from '../schema/constants';
import type {
  AdrStatus,
  ArchitectureDecisionRecord,
  CacheDataStructure,
  CacheKeySpec,
  CachePattern,
  CacheSpec,
  Cardinality,
  ColumnConstraint,
  ComponentSpec,
  ContractField,
  DataModelKind,
  DatabaseSpec,
  DomainSpec,
  EndpointRef,
  Entity,
  EntityKind,
  EntityMember,
  EventFormat,
  EventSchemaSpec,
  ExternalSpec,
  Flow,
  FlowLoopKind,
  FlowStep,
  FlowStepLoop,
  GatewaySpec,
  MemberKind,
  NodeProjection,
  QueueSpec,
  Relation,
  RelationKind,
  ServiceSpec,
  TableSpec,
  ValidationReport,
  ViewDocument,
  ViewKind,
  WorkspaceState,
} from '../schema/types';
import {
  JSON_RPC_ERROR,
  MCP_PROTOCOL_VERSION,
  MCP_SERVER_NAME,
  MCP_SERVER_VERSION,
  isPlainObject,
  makeErrorResponse,
  makeSuccessResponse,
  makeToolJsonResult,
  type JsonRpcRequest,
  type JsonRpcResponse,
  type McpResourceContent,
  type McpResourceDefinition,
  type McpToolCallResult,
  type McpToolDefinition,
  type McpWorkspaceHost,
} from './protocol';

export interface ArchMcpServerOptions {
  readOnly?: boolean;
}

interface LoadedWorkspaceContext {
  rootDir: string;
  rawFiles: Record<string, string>;
  workspace: WorkspaceState;
  rawEntityFileSource: Record<string, 'entities.yaml' | 'schemas.yaml'>;
  report: ValidationReport;
}

const VALID_ENTITY_KINDS: ReadonlySet<string> = new Set([
  'domain',
  'gateway',
  'service',
  'component',
  'database',
  'cache',
  'queue',
  'table',
  'cache_key',
  'event_schema',
  'external',
]);

const VALID_RELATION_KINDS: ReadonlySet<string> = new Set([
  'sync',
  'async',
  'data_rw',
  'foreign_key',
  'depends',
]);

const VALID_CARDINALITIES: ReadonlySet<string> = new Set([
  '1:1',
  '1:N',
  'N:1',
  'N:M',
]);

const VALID_MEMBER_KINDS: ReadonlySet<string> = new Set([
  'endpoint',
  'topic',
  'column',
]);

const VALID_COLUMN_CONSTRAINTS: ReadonlySet<string> = new Set([
  'PK',
  'FK',
  'NN',
  'UQ',
  'IDX',
]);

const VALID_CACHE_DATA_STRUCTURES: ReadonlySet<string> = new Set([
  'string',
  'hash',
  'zset',
  'list',
  'set',
  'stream',
  'bitmap',
]);

const VALID_CACHE_PATTERNS: ReadonlySet<string> = new Set([
  'cache_aside',
  'write_through',
  'write_behind',
  'distributed_lock',
  'rate_limit',
]);

const VALID_EVENT_FORMATS: ReadonlySet<string> = new Set([
  'json',
  'protobuf',
  'avro',
]);

const VALID_DATA_MODEL_KINDS: ReadonlySet<string> = new Set([
  'relational',
  'cache',
  'event',
  'lineage',
]);

function compareAscii(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function isEntityKind(value: unknown): value is EntityKind {
  return typeof value === 'string' && VALID_ENTITY_KINDS.has(value);
}

function isRelationKind(value: unknown): value is RelationKind {
  return typeof value === 'string' && VALID_RELATION_KINDS.has(value);
}

function isCardinality(value: unknown): value is Cardinality {
  return typeof value === 'string' && VALID_CARDINALITIES.has(value);
}

function isMemberKind(value: unknown): value is MemberKind {
  return typeof value === 'string' && VALID_MEMBER_KINDS.has(value);
}

function isColumnConstraint(value: unknown): value is ColumnConstraint {
  return typeof value === 'string' && VALID_COLUMN_CONSTRAINTS.has(value);
}

function createEmptyEntity(id: string, kind: EntityKind, name: string): Entity {
  switch (kind) {
    case 'domain':
      return { id, kind: 'domain', name };
    case 'gateway':
      return { id, kind: 'gateway', name };
    case 'service':
      return { id, kind: 'service', name };
    case 'component':
      return { id, kind: 'component', name };
    case 'database':
      return { id, kind: 'database', name };
    case 'cache':
      return { id, kind: 'cache', name };
    case 'queue':
      return { id, kind: 'queue', name };
    case 'table':
      return { id, kind: 'table', name };
    case 'cache_key':
      return { id, kind: 'cache_key', name };
    case 'event_schema':
      return { id, kind: 'event_schema', name };
    case 'external':
      return { id, kind: 'external', name };
  }
}

function readOptionalString(args: Record<string, unknown>, key: string): string | undefined {
  const v = args[key];
  return typeof v === 'string' ? v : undefined;
}

function readOptionalBoolean(args: Record<string, unknown>, key: string): boolean | undefined {
  const v = args[key];
  return typeof v === 'boolean' ? v : undefined;
}

function readOptionalStringArray(args: Record<string, unknown>, key: string): string[] | undefined {
  const v = args[key];
  if (!Array.isArray(v)) return undefined;
  const out: string[] = [];
  for (const item of v) {
    if (typeof item === 'string' && item.trim() !== '') {
      out.push(item.trim());
    }
  }
  return out;
}

function readOptionalNumber(args: Record<string, unknown>, key: string): number | undefined {
  const v = args[key];
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}

function findUnknownKeys(
  obj: Record<string, unknown>,
  allowed: ReadonlySet<string>,
): string[] {
  return Object.keys(obj)
    .filter((k) => !allowed.has(k))
    .sort(compareAscii);
}

const ENTITY_UPSERT_ALLOWED_KEYS = new Set([
  'id',
  'kind',
  'name',
  'parentId',
  'summary',
  'tech',
  'tags',
  'spec',
  'meta',
  'members',
  'replaceMembers',
  'dryRun',
]);

const RELATION_UPSERT_ALLOWED_KEYS = new Set([
  'id',
  'kind',
  'sourceEntityId',
  'sourceMemberId',
  'targetEntityId',
  'targetMemberId',
  'protocol',
  'label',
  'timeoutMs',
  'retryable',
  'bidirectional',
  'cardinality',
  'description',
  'replace',
  'dryRun',
]);

const FLOW_UPSERT_ALLOWED_KEYS = new Set([
  'id',
  'name',
  'entryPoint',
  'category',
  'criticality',
  'trigger',
  'description',
  'steps',
]);

const FLOW_STEP_ALLOWED_KEYS = new Set([
  'order',
  'relationId',
  'memberId',
  'branch',
  'loop',
  'condition',
  'payloadSummary',
  'note',
]);

const MEMBER_INPUT_ALLOWED_KEYS = new Set([
  'id',
  'name',
  'kind',
  'dataType',
  'constraints',
  'defaultValue',
  'sensitive',
  'idempotent',
  'partitions',
  'description',
  'contractRef',
  'requestFields',
  'responseFields',
]);

function parseContractFieldsStrict(
  raw: unknown,
  label: string,
): { fields?: ContractField[]; error?: string } {
  if (raw === undefined) return {};
  if (!Array.isArray(raw)) {
    return { error: `${label} must be an array of { name, type, required?, repeated?, description? }` };
  }
  const fields: ContractField[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    const item = raw[i];
    if (!isPlainObject(item)) {
      return { error: `${label}[${i}] must be an object` };
    }
    const name = typeof item['name'] === 'string' ? item['name'].trim() : '';
    const type = typeof item['type'] === 'string' ? item['type'].trim() : '';
    if (name === '' || type === '') {
      return { error: `${label}[${i}] requires non-empty string fields "name" and "type"` };
    }
    const f: ContractField = { name, type };
    if (item['required'] === true) f.required = true;
    if (item['repeated'] === true) f.repeated = true;
    if (typeof item['description'] === 'string' && item['description'].trim() !== '') {
      f.description = item['description'].trim();
    }
    fields.push(f);
  }
  return { fields };
}

function parseMembersInputStrict(
  raw: unknown,
): { members?: EntityMember[]; error?: string } {
  if (raw === undefined) return {};
  if (!Array.isArray(raw)) {
    return { error: 'Argument "members" must be an array of EntityMember objects' };
  }
  const members: EntityMember[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    const item = raw[i];
    if (!isPlainObject(item)) {
      return { error: `members[${i}] must be an object` };
    }
    const unknown = findUnknownKeys(item, MEMBER_INPUT_ALLOWED_KEYS);
    if (unknown.length > 0) {
      return { error: `members[${i}] has unknown field(s): ${unknown.join(', ')}` };
    }
    const id = typeof item['id'] === 'string' ? item['id'].trim() : '';
    const name = typeof item['name'] === 'string' ? item['name'].trim() : '';
    const kindRaw = item['kind'];
    if (id === '' || name === '') {
      return { error: `members[${i}] requires non-empty string fields "id" and "name"` };
    }
    if (!isMemberKind(kindRaw)) {
      return {
        error: `members[${i}].kind "${String(kindRaw)}" is invalid; expected endpoint | topic | column`,
      };
    }
    const member: EntityMember = { id, name, kind: kindRaw };
    if (typeof item['dataType'] === 'string' && item['dataType'].trim() !== '') {
      member.dataType = item['dataType'].trim();
    }
    if (typeof item['defaultValue'] === 'string' && item['defaultValue'].trim() !== '') {
      member.defaultValue = item['defaultValue'].trim();
    }
    if (typeof item['sensitive'] === 'boolean') {
      member.sensitive = item['sensitive'];
    }
    if (typeof item['idempotent'] === 'boolean') {
      member.idempotent = item['idempotent'];
    }
    if (typeof item['partitions'] === 'number' && Number.isFinite(item['partitions'])) {
      member.partitions = item['partitions'];
    }
    if (typeof item['description'] === 'string' && item['description'].trim() !== '') {
      member.description = item['description'].trim();
    }
    if (typeof item['contractRef'] === 'string' && item['contractRef'].trim() !== '') {
      member.contractRef = item['contractRef'].trim();
    }
    const reqFields = parseContractFieldsStrict(item['requestFields'], `members[${i}].requestFields`);
    if (reqFields.error !== undefined) return { error: reqFields.error };
    if (reqFields.fields !== undefined && reqFields.fields.length > 0) {
      member.requestFields = reqFields.fields;
    }
    const resFields = parseContractFieldsStrict(item['responseFields'], `members[${i}].responseFields`);
    if (resFields.error !== undefined) return { error: resFields.error };
    if (resFields.fields !== undefined && resFields.fields.length > 0) {
      member.responseFields = resFields.fields;
    }
    if (item['constraints'] !== undefined) {
      if (!Array.isArray(item['constraints'])) {
        return { error: `members[${i}].constraints must be an array` };
      }
      const cons: ColumnConstraint[] = [];
      for (const c of item['constraints']) {
        if (!isColumnConstraint(c)) {
          return {
            error: `members[${i}].constraints contains invalid value "${String(c)}"; expected PK | FK | NN | UQ | IDX`,
          };
        }
        if (!cons.includes(c)) cons.push(c);
      }
      if (cons.length > 0) member.constraints = cons;
    }
    members.push(member);
  }
  return { members };
}

function mergeMembersById(
  existing: readonly EntityMember[] | undefined,
  incoming: readonly EntityMember[],
  replace: boolean,
): EntityMember[] {
  if (replace || existing === undefined || existing.length === 0) {
    return [...incoming];
  }
  const result = existing.map((m) => ({ ...m }));
  const indexById = new Map<string, number>();
  result.forEach((m, idx) => indexById.set(m.id, idx));
  for (const nextMember of incoming) {
    const existingIdx = indexById.get(nextMember.id);
    if (existingIdx !== undefined) {
      result[existingIdx] = { ...result[existingIdx], ...nextMember };
    } else {
      indexById.set(nextMember.id, result.length);
      result.push({ ...nextMember });
    }
  }
  return result;
}

function parseMetaInputStrict(
  raw: unknown,
  existing: Record<string, string> | undefined,
): { meta?: Record<string, string>; error?: string } {
  if (raw === undefined) return {};
  if (!isPlainObject(raw)) {
    return { error: 'Argument "meta" must be a key-value object of strings' };
  }
  const merged: Record<string, string> = existing !== undefined ? { ...existing } : {};
  for (const [k, v] of Object.entries(raw)) {
    if (v === '' || v === null) {
      delete merged[k];
    } else if (typeof v === 'string') {
      merged[k] = v;
    } else if (typeof v === 'number' || typeof v === 'boolean') {
      merged[k] = String(v);
    } else {
      return { error: `meta["${k}"] must be a string, number, or boolean` };
    }
  }
  return { meta: merged };
}

function applySpecToEntityStrict(
  target: Entity,
  rawSpec: unknown,
): { error?: string } {
  if (rawSpec === undefined) return {};
  if (!isPlainObject(rawSpec)) {
    return { error: 'Argument "spec" must be an object' };
  }

  const checkAllowed = (allowed: readonly string[]): string | undefined => {
    const unknown = findUnknownKeys(rawSpec, new Set(allowed));
    if (unknown.length > 0) {
      return `spec for kind "${target.kind}" has unknown field(s): ${unknown.join(', ')}. Allowed: ${allowed.join(', ')}`;
    }
    return undefined;
  };

  switch (target.kind) {
    case 'domain': {
      const err = checkAllowed(['boundaryType', 'owner', 'securityZone']);
      if (err !== undefined) return { error: err };
      const next: Partial<DomainSpec> = { ...(target.spec ?? {}) };
      if (rawSpec['boundaryType'] !== undefined) {
        const v = rawSpec['boundaryType'];
        if (v !== 'business_domain' && v !== 'vpc' && v !== 'k8s_namespace') {
          return { error: `spec.boundaryType "${String(v)}" is invalid; expected business_domain | vpc | k8s_namespace` };
        }
        next.boundaryType = v;
      }
      if (rawSpec['owner'] !== undefined) {
        if (typeof rawSpec['owner'] !== 'string') return { error: 'spec.owner must be a string' };
        if (rawSpec['owner'].trim() === '') delete next.owner;
        else next.owner = rawSpec['owner'].trim();
      }
      if (rawSpec['securityZone'] !== undefined) {
        const v = rawSpec['securityZone'];
        if (v !== 'public' && v !== 'dmz' && v !== 'internal' && v !== 'restricted') {
          return { error: `spec.securityZone "${String(v)}" is invalid; expected public | dmz | internal | restricted` };
        }
        next.securityZone = v;
      }
      if (Object.keys(next).length > 0) target.spec = next;
      else delete target.spec;
      return {};
    }
    case 'gateway': {
      const err = checkAllowed(['runtime', 'authMode', 'rateLimit', 'sla']);
      if (err !== undefined) return { error: err };
      const next: Partial<GatewaySpec> = { ...(target.spec ?? {}) };
      for (const k of ['runtime', 'rateLimit', 'sla'] as const) {
        if (rawSpec[k] !== undefined) {
          if (typeof rawSpec[k] !== 'string') return { error: `spec.${k} must be a string` };
          if (rawSpec[k].trim() === '') delete next[k];
          else next[k] = rawSpec[k].trim();
        }
      }
      if (rawSpec['authMode'] !== undefined) {
        const v = rawSpec['authMode'];
        if (v !== 'JWT' && v !== 'mTLS' && v !== 'API_Key' && v !== 'OAuth2' && v !== 'None') {
          return { error: `spec.authMode "${String(v)}" is invalid; expected JWT | mTLS | API_Key | OAuth2 | None` };
        }
        next.authMode = v;
      }
      if (Object.keys(next).length > 0) target.spec = next;
      else delete target.spec;
      return {};
    }
    case 'service': {
      const err = checkAllowed(['runtime', 'deployKind', 'tier', 'sla', 'owner']);
      if (err !== undefined) return { error: err };
      const next: Partial<ServiceSpec> = { ...(target.spec ?? {}) };
      for (const k of ['runtime', 'sla', 'owner'] as const) {
        if (rawSpec[k] !== undefined) {
          if (typeof rawSpec[k] !== 'string') return { error: `spec.${k} must be a string` };
          if (rawSpec[k].trim() === '') delete next[k];
          else next[k] = rawSpec[k].trim();
        }
      }
      if (rawSpec['deployKind'] !== undefined) {
        const v = rawSpec['deployKind'];
        if (v !== 'Stateless' && v !== 'Worker' && v !== 'CronJob' && v !== 'Daemon') {
          return { error: `spec.deployKind "${String(v)}" is invalid; expected Stateless | Worker | CronJob | Daemon` };
        }
        next.deployKind = v;
      }
      if (rawSpec['tier'] !== undefined) {
        const v = rawSpec['tier'];
        if (v !== 'P0' && v !== 'P1' && v !== 'P2') {
          return { error: `spec.tier "${String(v)}" is invalid; expected P0 | P1 | P2` };
        }
        next.tier = v;
      }
      if (Object.keys(next).length > 0) target.spec = next;
      else delete target.spec;
      return {};
    }
    case 'component': {
      const err = checkAllowed(['modulePath', 'responsibility']);
      if (err !== undefined) return { error: err };
      const next: Partial<ComponentSpec> = { ...(target.spec ?? {}) };
      for (const k of ['modulePath', 'responsibility'] as const) {
        if (rawSpec[k] !== undefined) {
          if (typeof rawSpec[k] !== 'string') return { error: `spec.${k} must be a string` };
          if (rawSpec[k].trim() === '') delete next[k];
          else next[k] = rawSpec[k].trim();
        }
      }
      if (Object.keys(next).length > 0) target.spec = next;
      else delete target.spec;
      return {};
    }
    case 'database': {
      const err = checkAllowed(['engine', 'topology', 'backupPolicy', 'owner']);
      if (err !== undefined) return { error: err };
      const next: Partial<DatabaseSpec> = { ...(target.spec ?? {}) };
      for (const k of ['engine', 'backupPolicy', 'owner'] as const) {
        if (rawSpec[k] !== undefined) {
          if (typeof rawSpec[k] !== 'string') return { error: `spec.${k} must be a string` };
          if (rawSpec[k].trim() === '') delete next[k];
          else next[k] = rawSpec[k].trim();
        }
      }
      if (rawSpec['topology'] !== undefined) {
        const v = rawSpec['topology'];
        if (v !== 'Single' && v !== 'Primary-Replica' && v !== 'Multi-AZ' && v !== 'Sharded') {
          return { error: `spec.topology "${String(v)}" is invalid; expected Single | Primary-Replica | Multi-AZ | Sharded` };
        }
        next.topology = v;
      }
      if (Object.keys(next).length > 0) target.spec = next;
      else delete target.spec;
      return {};
    }
    case 'cache': {
      const err = checkAllowed(['engine', 'topology', 'evictionPolicy']);
      if (err !== undefined) return { error: err };
      const next: Partial<CacheSpec> = { ...(target.spec ?? {}) };
      for (const k of ['engine', 'evictionPolicy'] as const) {
        if (rawSpec[k] !== undefined) {
          if (typeof rawSpec[k] !== 'string') return { error: `spec.${k} must be a string` };
          if (rawSpec[k].trim() === '') delete next[k];
          else next[k] = rawSpec[k].trim();
        }
      }
      if (rawSpec['topology'] !== undefined) {
        const v = rawSpec['topology'];
        if (v !== 'Standalone' && v !== 'Sentinel' && v !== 'Cluster') {
          return { error: `spec.topology "${String(v)}" is invalid; expected Standalone | Sentinel | Cluster` };
        }
        next.topology = v;
      }
      if (Object.keys(next).length > 0) target.spec = next;
      else delete target.spec;
      return {};
    }
    case 'queue': {
      const err = checkAllowed(['engine', 'deliverySemantics', 'retention']);
      if (err !== undefined) return { error: err };
      const next: Partial<QueueSpec> = { ...(target.spec ?? {}) };
      for (const k of ['engine', 'retention'] as const) {
        if (rawSpec[k] !== undefined) {
          if (typeof rawSpec[k] !== 'string') return { error: `spec.${k} must be a string` };
          if (rawSpec[k].trim() === '') delete next[k];
          else next[k] = rawSpec[k].trim();
        }
      }
      if (rawSpec['deliverySemantics'] !== undefined) {
        const v = rawSpec['deliverySemantics'];
        if (v !== 'At-least-once' && v !== 'At-most-once' && v !== 'Exactly-once') {
          return { error: `spec.deliverySemantics "${String(v)}" is invalid; expected At-least-once | At-most-once | Exactly-once` };
        }
        next.deliverySemantics = v;
      }
      if (Object.keys(next).length > 0) target.spec = next;
      else delete target.spec;
      return {};
    }
    case 'table': {
      const err = checkAllowed(['schemaName', 'tableKind', 'compositeIndexes']);
      if (err !== undefined) return { error: err };
      const next: Partial<TableSpec> = { ...(target.spec ?? {}) };
      if (rawSpec['schemaName'] !== undefined) {
        if (typeof rawSpec['schemaName'] !== 'string') return { error: 'spec.schemaName must be a string' };
        if (rawSpec['schemaName'].trim() === '') delete next.schemaName;
        else next.schemaName = rawSpec['schemaName'].trim();
      }
      if (rawSpec['tableKind'] !== undefined) {
        const v = rawSpec['tableKind'];
        if (v !== 'entity' && v !== 'junction' && v !== 'log' && v !== 'partitioned') {
          return { error: `spec.tableKind "${String(v)}" is invalid; expected entity | junction | log | partitioned` };
        }
        next.tableKind = v;
      }
      if (rawSpec['compositeIndexes'] !== undefined) {
        if (!Array.isArray(rawSpec['compositeIndexes'])) {
          return { error: 'spec.compositeIndexes must be string[][]' };
        }
        const indexes: string[][] = [];
        for (const row of rawSpec['compositeIndexes']) {
          if (!Array.isArray(row) || !row.every((c) => typeof c === 'string')) {
            return { error: 'spec.compositeIndexes entries must be string[]' };
          }
          if (row.length > 0) indexes.push([...row]);
        }
        next.compositeIndexes = indexes;
      }
      if (Object.keys(next).length > 0) target.spec = next;
      else delete target.spec;
      return {};
    }
    case 'cache_key': {
      const err = checkAllowed(['keyPattern', 'dataStructure', 'ttl', 'cachePattern', 'evictionSafe']);
      if (err !== undefined) return { error: err };
      const next: Partial<CacheKeySpec> = { ...(target.spec ?? {}) };
      for (const k of ['keyPattern', 'ttl'] as const) {
        if (rawSpec[k] !== undefined) {
          if (typeof rawSpec[k] !== 'string') return { error: `spec.${k} must be a string` };
          if (rawSpec[k].trim() === '') delete next[k];
          else next[k] = rawSpec[k].trim();
        }
      }
      if (rawSpec['dataStructure'] !== undefined) {
        const v = rawSpec['dataStructure'];
        if (v === '') {
          delete next.dataStructure;
        } else if (typeof v === 'string' && VALID_CACHE_DATA_STRUCTURES.has(v)) {
          next.dataStructure = v as CacheDataStructure;
        } else {
          return {
            error: `spec.dataStructure "${String(v)}" is invalid; expected string | hash | zset | list | set | stream | bitmap`,
          };
        }
      }
      if (rawSpec['cachePattern'] !== undefined) {
        const v = rawSpec['cachePattern'];
        if (v === '') {
          delete next.cachePattern;
        } else if (typeof v === 'string' && VALID_CACHE_PATTERNS.has(v)) {
          next.cachePattern = v as CachePattern;
        } else {
          return {
            error: `spec.cachePattern "${String(v)}" is invalid; expected cache_aside | write_through | write_behind | distributed_lock | rate_limit`,
          };
        }
      }
      if (rawSpec['evictionSafe'] !== undefined) {
        if (typeof rawSpec['evictionSafe'] !== 'boolean') {
          return { error: 'spec.evictionSafe must be a boolean' };
        }
        next.evictionSafe = rawSpec['evictionSafe'];
      }
      if (Object.keys(next).length > 0) target.spec = next;
      else delete target.spec;
      return {};
    }
    case 'event_schema': {
      const err = checkAllowed(['topicName', 'format', 'partitionKey', 'idempotencyKey', 'dlqTopic', 'retention']);
      if (err !== undefined) return { error: err };
      const next: Partial<EventSchemaSpec> = { ...(target.spec ?? {}) };
      for (const k of ['topicName', 'partitionKey', 'idempotencyKey', 'dlqTopic', 'retention'] as const) {
        if (rawSpec[k] !== undefined) {
          if (typeof rawSpec[k] !== 'string') return { error: `spec.${k} must be a string` };
          if (rawSpec[k].trim() === '') delete next[k];
          else next[k] = rawSpec[k].trim();
        }
      }
      if (rawSpec['format'] !== undefined) {
        const v = rawSpec['format'];
        if (v === '') {
          delete next.format;
        } else if (typeof v === 'string' && VALID_EVENT_FORMATS.has(v)) {
          next.format = v as EventFormat;
        } else {
          return {
            error: `spec.format "${String(v)}" is invalid; expected json | protobuf | avro`,
          };
        }
      }
      if (Object.keys(next).length > 0) target.spec = next;
      else delete target.spec;
      return {};
    }
    case 'external': {
      const err = checkAllowed(['vendor', 'degradable', 'rateLimit']);
      if (err !== undefined) return { error: err };
      const next: Partial<ExternalSpec> = { ...(target.spec ?? {}) };
      for (const k of ['vendor', 'rateLimit'] as const) {
        if (rawSpec[k] !== undefined) {
          if (typeof rawSpec[k] !== 'string') return { error: `spec.${k} must be a string` };
          if (rawSpec[k].trim() === '') delete next[k];
          else next[k] = rawSpec[k].trim();
        }
      }
      if (rawSpec['degradable'] !== undefined) {
        if (typeof rawSpec['degradable'] !== 'boolean') return { error: 'spec.degradable must be a boolean' };
        next.degradable = rawSpec['degradable'];
      }
      if (Object.keys(next).length > 0) target.spec = next;
      else delete target.spec;
      return {};
    }
  }
}

function applyEntityUpsertToWorkspace(
  workspace: WorkspaceState,
  args: Record<string, unknown>,
): { action: 'created' | 'updated'; entityId: string; error?: string } {
  const unknownKeys = findUnknownKeys(args, ENTITY_UPSERT_ALLOWED_KEYS);
  if (unknownKeys.length > 0) {
    return {
      action: 'created',
      entityId: '',
      error: `Unknown argument(s) in entity upsert: ${unknownKeys.join(', ')}`,
    };
  }

  const id = readOptionalString(args, 'id')?.trim() ?? '';
  const name = readOptionalString(args, 'name')?.trim() ?? '';
  const kindRaw = args['kind'];

  if (!ID_PATTERN.test(id)) {
    return {
      action: 'created',
      entityId: id,
      error: `Invalid Entity.id "${id}": must match ^[a-z][a-z0-9_]{1,63}$`,
    };
  }
  if (!isEntityKind(kindRaw)) {
    return {
      action: 'created',
      entityId: id,
      error: `Invalid EntityKind: ${String(kindRaw)}`,
    };
  }
  if (name === '') {
    return {
      action: 'created',
      entityId: id,
      error: 'Entity name must be non-empty',
    };
  }

  const existing = workspace.model.entities[id];
  const action: 'created' | 'updated' = existing !== undefined ? 'updated' : 'created';

  const parentId = readOptionalString(args, 'parentId');
  const summary = readOptionalString(args, 'summary');
  const tech = readOptionalStringArray(args, 'tech');
  const tags = readOptionalStringArray(args, 'tags');
  const replaceMembers = readOptionalBoolean(args, 'replaceMembers') ?? false;

  const parsedMembers = parseMembersInputStrict(args['members']);
  if (parsedMembers.error !== undefined) {
    return { action, entityId: id, error: parsedMembers.error };
  }

  const merged: Entity =
    existing !== undefined && existing.kind === kindRaw
      ? { ...structuredClone(existing), name }
      : createEmptyEntity(id, kindRaw, name);

  // 若切换了 kind，保留通用字段（parentId / summary / tech / tags / members / meta）避免静默丢失
  if (existing !== undefined && existing.kind !== kindRaw) {
    if (existing.parentId !== undefined) merged.parentId = existing.parentId;
    if (existing.summary !== undefined) merged.summary = existing.summary;
    if (existing.tech !== undefined) merged.tech = [...existing.tech];
    if (existing.tags !== undefined) merged.tags = [...existing.tags];
    if (existing.members !== undefined) merged.members = structuredClone(existing.members);
    if (existing.meta !== undefined) merged.meta = { ...existing.meta };
  }

  if (parentId !== undefined) {
    if (parentId.trim() === '') delete merged.parentId;
    else merged.parentId = parentId.trim();
  }
  if (summary !== undefined) {
    if (summary.trim() === '') delete merged.summary;
    else merged.summary = summary.trim();
  }
  if (tech !== undefined) {
    merged.tech = tech;
  }
  if (tags !== undefined) {
    merged.tags = tags;
  }
  if (parsedMembers.members !== undefined) {
    const nextMembers = mergeMembersById(merged.members, parsedMembers.members, replaceMembers);
    if (nextMembers.length > 0) merged.members = nextMembers;
    else delete merged.members;
  }

  const metaRes = parseMetaInputStrict(args['meta'], merged.meta);
  if (metaRes.error !== undefined) {
    return { action, entityId: id, error: metaRes.error };
  }
  if (metaRes.meta !== undefined) {
    if (Object.keys(metaRes.meta).length > 0) merged.meta = metaRes.meta;
    else delete merged.meta;
  }

  const specRes = applySpecToEntityStrict(merged, args['spec']);
  if (specRes.error !== undefined) {
    return { action, entityId: id, error: specRes.error };
  }

  workspace.model.entities[id] = merged;
  return { action, entityId: id };
}

function applyRelationUpsertToWorkspace(
  workspace: WorkspaceState,
  args: Record<string, unknown>,
): { action: 'created' | 'updated'; relationId: string; error?: string } {
  const unknownKeys = findUnknownKeys(args, RELATION_UPSERT_ALLOWED_KEYS);
  if (unknownKeys.length > 0) {
    return {
      action: 'created',
      relationId: '',
      error: `Unknown argument(s) in relation upsert: ${unknownKeys.join(', ')}`,
    };
  }

  const id = readOptionalString(args, 'id')?.trim() ?? '';
  const kindRaw = args['kind'];
  const sourceEntityId = readOptionalString(args, 'sourceEntityId')?.trim() ?? '';
  const targetEntityId = readOptionalString(args, 'targetEntityId')?.trim() ?? '';
  const replace = readOptionalBoolean(args, 'replace') ?? false;

  if (!ID_PATTERN.test(id)) {
    return {
      action: 'created',
      relationId: id,
      error: `Invalid Relation.id "${id}": must match ^[a-z][a-z0-9_]{1,63}$`,
    };
  }
  if (!isRelationKind(kindRaw)) {
    return {
      action: 'created',
      relationId: id,
      error: `Invalid RelationKind: ${String(kindRaw)}`,
    };
  }
  if (sourceEntityId === '' || targetEntityId === '') {
    return {
      action: 'created',
      relationId: id,
      error: 'sourceEntityId and targetEntityId are required',
    };
  }

  if (workspace.model.entities[sourceEntityId] === undefined) {
    return {
      action: 'created',
      relationId: id,
      error: `Write blocked: sourceEntityId "${sourceEntityId}" does not exist in model`,
    };
  }
  if (workspace.model.entities[targetEntityId] === undefined) {
    return {
      action: 'created',
      relationId: id,
      error: `Write blocked: targetEntityId "${targetEntityId}" does not exist in model`,
    };
  }

  const existing = workspace.model.relations[id];
  const action: 'created' | 'updated' = existing !== undefined ? 'updated' : 'created';
  const preserveExisting = existing !== undefined && !replace;

  const hasSourceMember = args['sourceMemberId'] !== undefined;
  const hasTargetMember = args['targetMemberId'] !== undefined;
  const sourceMemberRaw = readOptionalString(args, 'sourceMemberId')?.trim();
  const targetMemberRaw = readOptionalString(args, 'targetMemberId')?.trim();

  const effectiveSourceMember = hasSourceMember
    ? sourceMemberRaw !== undefined && sourceMemberRaw !== ''
      ? sourceMemberRaw
      : undefined
    : preserveExisting && existing.source.entityId === sourceEntityId
      ? existing.source.memberId
      : undefined;

  const effectiveTargetMember = hasTargetMember
    ? targetMemberRaw !== undefined && targetMemberRaw !== ''
      ? targetMemberRaw
      : undefined
    : preserveExisting && existing.target.entityId === targetEntityId
      ? existing.target.memberId
      : undefined;

  const relation: Relation = {
    id,
    kind: kindRaw,
    source:
      effectiveSourceMember !== undefined
        ? { entityId: sourceEntityId, memberId: effectiveSourceMember }
        : { entityId: sourceEntityId },
    target:
      effectiveTargetMember !== undefined
        ? { entityId: targetEntityId, memberId: effectiveTargetMember }
        : { entityId: targetEntityId },
  };

  // 默认保留未传入的既有属性，仅在显式传参（或 replace: true）时覆盖或清空
  if (preserveExisting) {
    if (existing.protocol !== undefined) relation.protocol = existing.protocol;
    if (existing.label !== undefined) relation.label = existing.label;
    if (existing.description !== undefined) relation.description = existing.description;
    if (existing.timeoutMs !== undefined) relation.timeoutMs = existing.timeoutMs;
    if (existing.retryable !== undefined) relation.retryable = existing.retryable;
    if (existing.bidirectional !== undefined) relation.bidirectional = existing.bidirectional;
    if (existing.cardinality !== undefined) relation.cardinality = existing.cardinality;
  }

  if (args['protocol'] !== undefined) {
    const v = readOptionalString(args, 'protocol')?.trim() ?? '';
    if (v === '') delete relation.protocol;
    else relation.protocol = v;
  }
  if (args['label'] !== undefined) {
    const v = readOptionalString(args, 'label')?.trim() ?? '';
    if (v === '') delete relation.label;
    else relation.label = v;
  }
  if (args['description'] !== undefined) {
    const v = readOptionalString(args, 'description')?.trim() ?? '';
    if (v === '') delete relation.description;
    else relation.description = v;
  }
  if (args['timeoutMs'] !== undefined) {
    const v = readOptionalNumber(args, 'timeoutMs');
    if (v === undefined) {
      return { action, relationId: id, error: 'timeoutMs must be a finite number' };
    }
    relation.timeoutMs = v;
  }
  if (args['retryable'] !== undefined) {
    const v = readOptionalBoolean(args, 'retryable');
    if (v === undefined) {
      return { action, relationId: id, error: 'retryable must be a boolean' };
    }
    relation.retryable = v;
  }
  if (args['bidirectional'] !== undefined) {
    const v = readOptionalBoolean(args, 'bidirectional');
    if (v === undefined) {
      return { action, relationId: id, error: 'bidirectional must be a boolean' };
    }
    relation.bidirectional = v;
  }
  if (args['cardinality'] !== undefined) {
    const cRaw = args['cardinality'];
    if (cRaw === '') {
      delete relation.cardinality;
    } else if (isCardinality(cRaw)) {
      relation.cardinality = cRaw;
    } else {
      return {
        action,
        relationId: id,
        error: `Invalid cardinality "${String(cRaw)}"; expected 1:1 | 1:N | N:1 | N:M`,
      };
    }
  }

  workspace.model.relations[id] = relation;
  return { action, relationId: id };
}

function applyFlowUpsertToWorkspace(
  workspace: WorkspaceState,
  args: Record<string, unknown>,
): { action: 'created' | 'updated'; flowId: string; error?: string } {
  const unknownKeys = findUnknownKeys(args, FLOW_UPSERT_ALLOWED_KEYS);
  if (unknownKeys.length > 0) {
    return {
      action: 'created',
      flowId: '',
      error: `Unknown argument(s) in flow upsert: ${unknownKeys.join(', ')}`,
    };
  }
  const id = readOptionalString(args, 'id')?.trim() ?? '';
  const name = readOptionalString(args, 'name')?.trim() ?? '';
  if (!ID_PATTERN.test(id)) {
    return {
      action: 'created',
      flowId: id,
      error: `Invalid Flow.id "${id}": must match ^[a-z][a-z0-9_]{1,63}$`,
    };
  }
  if (name === '') {
    return { action: 'created', flowId: id, error: 'Flow name must be non-empty' };
  }
  const rawSteps = args['steps'];
  if (!Array.isArray(rawSteps)) {
    return { action: 'created', flowId: id, error: 'Flow steps must be an array' };
  }
  const steps: FlowStep[] = [];
  for (let i = 0; i < rawSteps.length; i += 1) {
    const item = rawSteps[i];
    if (!isPlainObject(item)) {
      return { action: 'created', flowId: id, error: `flow "${id}" steps[${i}] must be an object` };
    }
    const unknownStepKeys = findUnknownKeys(item, FLOW_STEP_ALLOWED_KEYS);
    if (unknownStepKeys.length > 0) {
      return {
        action: 'created',
        flowId: id,
        error: `flow "${id}" steps[${i}] has unknown field(s): ${unknownStepKeys.join(', ')}`,
      };
    }
    const order = readOptionalNumber(item, 'order');
    const relationId = readOptionalString(item, 'relationId')?.trim() ?? '';
    if (order === undefined || relationId === '') {
      return {
        action: 'created',
        flowId: id,
        error: `flow "${id}" steps[${i}] requires numeric "order" and non-empty "relationId"`,
      };
    }
    const step: FlowStep = { order, relationId };
    const memberId = readOptionalString(item, 'memberId')?.trim();
    if (memberId !== undefined && memberId !== '') step.memberId = memberId;
    if (item['branch'] !== undefined) {
      const b = item['branch'];
      if (b !== 'main' && b !== 'fallback' && b !== 'async') {
        return {
          action: 'created',
          flowId: id,
          error: `flow "${id}" steps[${i}].branch "${String(b)}" is invalid; expected main | fallback | async`,
        };
      }
      step.branch = b;
    }
    if (item['loop'] !== undefined) {
      if (!isPlainObject(item['loop'])) {
        return { action: 'created', flowId: id, error: `flow "${id}" steps[${i}].loop must be an object` };
      }
      const lk = item['loop']['kind'];
      if (lk !== 'for_each' && lk !== 'retry' && lk !== 'while') {
        return {
          action: 'created',
          flowId: id,
          error: `flow "${id}" steps[${i}].loop.kind "${String(lk)}" is invalid; expected for_each | retry | while`,
        };
      }
      const loop: FlowStepLoop = { kind: lk as FlowLoopKind };
      const over = readOptionalString(item['loop'], 'over')?.trim();
      if (over !== undefined && over !== '') loop.over = over;
      const maxAttempts = readOptionalNumber(item['loop'], 'maxAttempts');
      if (maxAttempts !== undefined) loop.maxAttempts = maxAttempts;
      step.loop = loop;
    }
    const condition = readOptionalString(item, 'condition')?.trim();
    if (condition !== undefined && condition !== '') step.condition = condition;
    const payloadSummary = readOptionalString(item, 'payloadSummary')?.trim();
    if (payloadSummary !== undefined && payloadSummary !== '') step.payloadSummary = payloadSummary;
    const note = readOptionalString(item, 'note')?.trim();
    if (note !== undefined && note !== '') step.note = note;
    steps.push(step);
  }

  const existing = workspace.model.flows[id];
  const action: 'created' | 'updated' = existing !== undefined ? 'updated' : 'created';
  const flow: Flow = { id, name, steps };

  if (args['entryPoint'] !== undefined) {
    const rawEp = args['entryPoint'];
    if (rawEp === null) {
      // explicitly cleared
    } else if (!isPlainObject(rawEp)) {
      return {
        action,
        flowId: id,
        error: `flow "${id}".entryPoint must be an object { entityId, memberId? } or null`,
      };
    } else {
      const unknownEp = findUnknownKeys(rawEp, new Set(['entityId', 'memberId']));
      if (unknownEp.length > 0) {
        return {
          action,
          flowId: id,
          error: `flow "${id}".entryPoint has unknown field(s): ${unknownEp.join(', ')}`,
        };
      }
      const epEntityId = readOptionalString(rawEp, 'entityId')?.trim() ?? '';
      if (epEntityId === '' || workspace.model.entities[epEntityId] === undefined) {
        return {
          action,
          flowId: id,
          error: `flow "${id}".entryPoint references unknown entityId "${epEntityId}"`,
        };
      }
      const ep: EndpointRef = { entityId: epEntityId };
      const epMemberId = readOptionalString(rawEp, 'memberId')?.trim();
      if (epMemberId !== undefined && epMemberId !== '') {
        const hostEnt = workspace.model.entities[epEntityId];
        const hasMember = hostEnt?.members?.some((m) => m.id === epMemberId) ?? false;
        if (!hasMember) {
          return {
            action,
            flowId: id,
            error: `flow "${id}".entryPoint.memberId "${epMemberId}" does not exist on entity "${epEntityId}"`,
          };
        }
        ep.memberId = epMemberId;
      }
      flow.entryPoint = ep;
    }
  } else if (existing?.entryPoint !== undefined) {
    flow.entryPoint = { ...existing.entryPoint };
  }

  const category = readOptionalString(args, 'category')?.trim();
  if (category !== undefined && category !== '') flow.category = category;
  if (args['criticality'] !== undefined) {
    const c = args['criticality'];
    if (c !== 'P0' && c !== 'P1' && c !== 'P2') {
      return {
        action,
        flowId: id,
        error: `flow "${id}".criticality "${String(c)}" is invalid; expected P0 | P1 | P2`,
      };
    }
    flow.criticality = c;
  }
  const trigger = readOptionalString(args, 'trigger')?.trim();
  if (trigger !== undefined && trigger !== '') flow.trigger = trigger;
  const description = readOptionalString(args, 'description')?.trim();
  if (description !== undefined && description !== '') flow.description = description;

  workspace.model.flows[id] = flow;
  return { action, flowId: id };
}

function readStringArray(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') return undefined;
    const trimmed = item.trim();
    if (trimmed !== '') out.push(trimmed);
  }
  return out;
}

const VALID_ADR_STATUSES: ReadonlySet<string> = new Set([
  'proposed',
  'accepted',
  'deprecated',
  'superseded',
]);

const ADR_ALLOWED_KEYS: ReadonlySet<string> = new Set([
  'id',
  'title',
  'status',
  'date',
  'deciders',
  'context',
  'decision',
  'consequences',
  'entityIds',
  'relationIds',
  'supersededBy',
  'delete',
  'dryRun',
]);

function applyAdrUpsertToWorkspace(
  workspace: WorkspaceState,
  args: Record<string, unknown>,
): { action: 'created' | 'updated' | 'deleted'; adrId: string; error?: string } {
  const unknownKeys = findUnknownKeys(args, ADR_ALLOWED_KEYS);
  if (unknownKeys.length > 0) {
    return {
      action: 'created',
      adrId: '',
      error: `ADR payload has unknown field(s): ${unknownKeys.join(', ')}`,
    };
  }
  const id = readOptionalString(args, 'id')?.trim() ?? '';
  if (!ID_PATTERN.test(id)) {
    return {
      action: 'created',
      adrId: id,
      error: `Invalid ADR id "${id}" (must match ${ID_PATTERN.source})`,
    };
  }

  const shouldDelete = readOptionalBoolean(args, 'delete') === true;
  if (shouldDelete) {
    if (workspace.model.adrs === undefined || workspace.model.adrs[id] === undefined) {
      return { action: 'deleted', adrId: id, error: `ADR not found: ${id}` };
    }
    delete workspace.model.adrs[id];
    if (Object.keys(workspace.model.adrs).length === 0) {
      delete workspace.model.adrs;
    }
    return { action: 'deleted', adrId: id };
  }

  const existing = workspace.model.adrs?.[id];
  const action: 'created' | 'updated' = existing !== undefined ? 'updated' : 'created';
  const title = readOptionalString(args, 'title')?.trim() ?? existing?.title ?? '';
  const decision = readOptionalString(args, 'decision')?.trim() ?? existing?.decision ?? '';
  const statusRaw = readOptionalString(args, 'status')?.trim() ?? existing?.status ?? 'proposed';
  if (title === '') {
    return { action, adrId: id, error: `ADR "${id}" requires non-empty "title"` };
  }
  if (decision === '') {
    return { action, adrId: id, error: `ADR "${id}" requires non-empty "decision"` };
  }
  if (!VALID_ADR_STATUSES.has(statusRaw)) {
    return {
      action,
      adrId: id,
      error: `ADR "${id}" has invalid status "${statusRaw}"; expected proposed | accepted | deprecated | superseded`,
    };
  }

  const date =
    readOptionalString(args, 'date')?.trim() ??
    existing?.date ??
    new Date().toISOString().slice(0, 10);
  const context = readOptionalString(args, 'context')?.trim() ?? existing?.context ?? '';

  const adr: ArchitectureDecisionRecord = {
    id,
    title,
    status: statusRaw as AdrStatus,
    date,
    context,
    decision,
  };

  if (args['consequences'] !== undefined) {
    const c = readOptionalString(args, 'consequences')?.trim();
    if (c !== undefined && c !== '') adr.consequences = c;
  } else if (existing?.consequences !== undefined) {
    adr.consequences = existing.consequences;
  }

  if (args['supersededBy'] !== undefined) {
    const s = readOptionalString(args, 'supersededBy')?.trim();
    if (s !== undefined && s !== '') adr.supersededBy = s;
  } else if (existing?.supersededBy !== undefined) {
    adr.supersededBy = existing.supersededBy;
  }

  if (args['deciders'] !== undefined) {
    const dec = readStringArray(args['deciders']);
    if (dec === undefined) {
      return { action, adrId: id, error: `ADR "${id}".deciders must be a string array` };
    }
    if (dec.length > 0) adr.deciders = Array.from(new Set(dec));
  } else if (existing?.deciders !== undefined && existing.deciders.length > 0) {
    adr.deciders = [...existing.deciders];
  }

  if (args['entityIds'] !== undefined) {
    const eids = readStringArray(args['entityIds']);
    if (eids === undefined) {
      return { action, adrId: id, error: `ADR "${id}".entityIds must be a string array` };
    }
    for (const eid of eids) {
      if (workspace.model.entities[eid] === undefined) {
        return {
          action,
          adrId: id,
          error: `ADR "${id}" references unknown entityId "${eid}"`,
        };
      }
    }
    if (eids.length > 0) adr.entityIds = Array.from(new Set(eids)).sort(compareAscii);
  } else if (existing?.entityIds !== undefined && existing.entityIds.length > 0) {
    adr.entityIds = [...existing.entityIds];
  }

  if (args['relationIds'] !== undefined) {
    const rids = readStringArray(args['relationIds']);
    if (rids === undefined) {
      return { action, adrId: id, error: `ADR "${id}".relationIds must be a string array` };
    }
    for (const rid of rids) {
      if (workspace.model.relations[rid] === undefined) {
        return {
          action,
          adrId: id,
          error: `ADR "${id}" references unknown relationId "${rid}"`,
        };
      }
    }
    if (rids.length > 0) adr.relationIds = Array.from(new Set(rids)).sort(compareAscii);
  } else if (existing?.relationIds !== undefined && existing.relationIds.length > 0) {
    adr.relationIds = [...existing.relationIds];
  }

  if (workspace.model.adrs === undefined) {
    workspace.model.adrs = {};
  }
  workspace.model.adrs[id] = adr;
  return { action, adrId: id };
}

const VALID_VIEW_KINDS: ReadonlySet<string> = new Set(['architecture', 'er', 'flow']);

const MANAGE_VIEW_ALLOWED_KEYS: ReadonlySet<string> = new Set([
  'viewId',
  'name',
  'kind',
  'dataModelKind',
  'rootEntityId',
  'defaultFlowId',
  'lifelineOrder',
  'autoRollupEdges',
  'consolidateEdges',
  'addNodeIds',
  'removeNodeIds',
  'nodePositions',
  'dryRun',
]);

function applyManageViewToWorkspace(
  workspace: WorkspaceState,
  args: Record<string, unknown>,
): {
  action: 'created' | 'updated';
  viewId: string;
  addedNodes: string[];
  removedNodes: string[];
  movedNodes: string[];
  error?: string;
} {
  const unknownKeys = findUnknownKeys(args, MANAGE_VIEW_ALLOWED_KEYS);
  if (unknownKeys.length > 0) {
    return {
      action: 'created',
      viewId: '',
      addedNodes: [],
      removedNodes: [],
      movedNodes: [],
      error: `arch_manage_view has unknown field(s): ${unknownKeys.join(', ')}`,
    };
  }
  const viewId = readOptionalString(args, 'viewId')?.trim() ?? '';
  if (!ID_PATTERN.test(viewId)) {
    return {
      action: 'created',
      viewId,
      addedNodes: [],
      removedNodes: [],
      movedNodes: [],
      error: `Invalid viewId "${viewId}" (must match ${ID_PATTERN.source})`,
    };
  }

  const existing = workspace.views[viewId];
  const action: 'created' | 'updated' = existing !== undefined ? 'updated' : 'created';

  const nameRaw = readOptionalString(args, 'name')?.trim();
  const kindRaw = readOptionalString(args, 'kind')?.trim();
  if (kindRaw !== undefined && !VALID_VIEW_KINDS.has(kindRaw)) {
    return {
      action,
      viewId,
      addedNodes: [],
      removedNodes: [],
      movedNodes: [],
      error: `Invalid view kind "${kindRaw}"; expected architecture | er | flow`,
    };
  }

  if (existing === undefined && (nameRaw === undefined || nameRaw === '')) {
    return {
      action,
      viewId,
      addedNodes: [],
      removedNodes: [],
      movedNodes: [],
      error: `Creating new view "${viewId}" requires non-empty "name"`,
    };
  }

  const view: ViewDocument =
    existing !== undefined
      ? structuredClone(existing)
      : {
          schemaVersion: SUPPORTED_SCHEMA_VERSION,
          id: viewId,
          name: nameRaw ?? viewId,
          kind: (kindRaw as ViewKind | undefined) ?? 'architecture',
          autoRollupEdges: kindRaw !== 'er',
          consolidateEdges: kindRaw !== 'er',
          nodes: {},
        };

  if (nameRaw !== undefined && nameRaw !== '') view.name = nameRaw;
  if (kindRaw !== undefined) view.kind = kindRaw as ViewKind;

  if (args['dataModelKind'] !== undefined) {
    const rawDmk = readOptionalString(args, 'dataModelKind')?.trim();
    if (rawDmk === undefined) {
      return {
        action,
        viewId,
        addedNodes: [],
        removedNodes: [],
        movedNodes: [],
        error: 'dataModelKind must be a string: relational | cache | event | lineage (or "" to clear)',
      };
    }
    if (rawDmk === '') {
      delete view.dataModelKind;
    } else if (!VALID_DATA_MODEL_KINDS.has(rawDmk)) {
      return {
        action,
        viewId,
        addedNodes: [],
        removedNodes: [],
        movedNodes: [],
        error: `Invalid dataModelKind "${rawDmk}"; expected relational | cache | event | lineage`,
      };
    } else if (view.kind !== 'er') {
      return {
        action,
        viewId,
        addedNodes: [],
        removedNodes: [],
        movedNodes: [],
        error: `dataModelKind "${rawDmk}" is only valid for views with kind "er" (got "${view.kind}")`,
      };
    } else {
      view.dataModelKind = rawDmk as DataModelKind;
    }
  } else if (view.kind !== 'er') {
    delete view.dataModelKind;
  }

  if (args['rootEntityId'] !== undefined) {
    const rootId = readOptionalString(args, 'rootEntityId')?.trim() ?? '';
    if (rootId === '') {
      delete view.rootEntityId;
    } else {
      if (workspace.model.entities[rootId] === undefined) {
        return {
          action,
          viewId,
          addedNodes: [],
          removedNodes: [],
          movedNodes: [],
          error: `Unknown rootEntityId "${rootId}"`,
        };
      }
      view.rootEntityId = rootId;
    }
  }

  if (args['defaultFlowId'] !== undefined) {
    const flowIdRaw = readOptionalString(args, 'defaultFlowId')?.trim();
    if (flowIdRaw === undefined) {
      return {
        action,
        viewId,
        addedNodes: [],
        removedNodes: [],
        movedNodes: [],
        error: 'defaultFlowId must be a string (or "" to clear)',
      };
    }
    if (flowIdRaw === '') {
      delete view.defaultFlowId;
    } else if (workspace.model.flows[flowIdRaw] === undefined) {
      return {
        action,
        viewId,
        addedNodes: [],
        removedNodes: [],
        movedNodes: [],
        error: `Unknown defaultFlowId "${flowIdRaw}"`,
      };
    } else {
      view.defaultFlowId = flowIdRaw;
    }
  }

  if (args['lifelineOrder'] !== undefined) {
    const rawOrder = readStringArray(args['lifelineOrder']);
    if (rawOrder === undefined) {
      return {
        action,
        viewId,
        addedNodes: [],
        removedNodes: [],
        movedNodes: [],
        error: 'lifelineOrder must be an array of Entity.id strings (pass [] to clear)',
      };
    }
    for (const eid of rawOrder) {
      if (workspace.model.entities[eid] === undefined) {
        return {
          action,
          viewId,
          addedNodes: [],
          removedNodes: [],
          movedNodes: [],
          error: `lifelineOrder references unknown entityId "${eid}"`,
        };
      }
    }
    if (rawOrder.length === 0) {
      delete view.lifelineOrder;
    } else {
      view.lifelineOrder = Array.from(new Set(rawOrder));
    }
  }

  const autoRollup = readOptionalBoolean(args, 'autoRollupEdges');
  if (autoRollup !== undefined) view.autoRollupEdges = autoRollup;
  const consolidate = readOptionalBoolean(args, 'consolidateEdges');
  if (consolidate !== undefined) view.consolidateEdges = consolidate;

  const addedNodes: string[] = [];
  const removedNodes: string[] = [];
  const movedNodes: string[] = [];

  if (args['removeNodeIds'] !== undefined) {
    const rids = readStringArray(args['removeNodeIds']);
    if (rids === undefined) {
      return {
        action,
        viewId,
        addedNodes,
        removedNodes,
        movedNodes,
        error: 'removeNodeIds must be a string array',
      };
    }
    for (const rid of rids) {
      if (view.nodes[rid] !== undefined) {
        delete view.nodes[rid];
        removedNodes.push(rid);
      }
    }
  }

  if (args['addNodeIds'] !== undefined) {
    const aids = readStringArray(args['addNodeIds']);
    if (aids === undefined) {
      return {
        action,
        viewId,
        addedNodes,
        removedNodes,
        movedNodes,
        error: 'addNodeIds must be a string array',
      };
    }
    let slotIdx = Object.keys(view.nodes).length;
    for (const aid of aids) {
      const entity = workspace.model.entities[aid];
      if (entity === undefined) {
        return {
          action,
          viewId,
          addedNodes,
          removedNodes,
          movedNodes,
          error: `Cannot add unknown entityId "${aid}" to view "${viewId}"`,
        };
      }
      const placement = canPlaceEntityInView(workspace.model, view, entity.kind, entity);
      if (!placement.allowed) {
        const hint = placement.suggestedAction !== undefined ? ` (${placement.suggestedAction})` : '';
        return {
          action,
          viewId,
          addedNodes,
          removedNodes,
          movedNodes,
          error: `View governance rule blocked placing "${aid}" (${entity.kind}) into view "${viewId}": ${placement.reason ?? 'disallowed entity kind'}${hint}`,
        };
      }
      if (view.nodes[aid] === undefined) {
        const col = slotIdx % 4;
        const row = Math.floor(slotIdx / 4);
        view.nodes[aid] = {
          x: 120 + col * 320,
          y: 120 + row * 200,
        };
        slotIdx += 1;
        addedNodes.push(aid);
      }
    }
  }

  if (args['nodePositions'] !== undefined) {
    if (!isPlainObject(args['nodePositions'])) {
      return {
        action,
        viewId,
        addedNodes,
        removedNodes,
        movedNodes,
        error: 'nodePositions must be an object mapping entityId -> { x, y, pinned?, collapsed? }',
      };
    }
    for (const [eid, rawPos] of Object.entries(args['nodePositions'])) {
      const entity = workspace.model.entities[eid];
      if (entity === undefined) {
        return {
          action,
          viewId,
          addedNodes,
          removedNodes,
          movedNodes,
          error: `nodePositions references unknown entityId "${eid}"`,
        };
      }
      const prevNode = view.nodes[eid];
      if (prevNode === undefined) {
        const placement = canPlaceEntityInView(workspace.model, view, entity.kind, entity);
        if (!placement.allowed) {
          const hint = placement.suggestedAction !== undefined ? ` (${placement.suggestedAction})` : '';
          return {
            action,
            viewId,
            addedNodes,
            removedNodes,
            movedNodes,
            error: `View governance rule blocked placing "${eid}" (${entity.kind}) into view "${viewId}": ${placement.reason ?? 'disallowed entity kind'}${hint}`,
          };
        }
      }
      if (!isPlainObject(rawPos)) {
        return {
          action,
          viewId,
          addedNodes,
          removedNodes,
          movedNodes,
          error: `nodePositions["${eid}"] must be an object`,
        };
      }
      const x = readOptionalNumber(rawPos, 'x');
      const y = readOptionalNumber(rawPos, 'y');
      if (x === undefined || y === undefined) {
        return {
          action,
          viewId,
          addedNodes,
          removedNodes,
          movedNodes,
          error: `nodePositions["${eid}"] requires numeric x and y`,
        };
      }
      const nextNode: NodeProjection = {
        ...(prevNode ?? {}),
        x: Math.round(x),
        y: Math.round(y),
      };
      const pinned = readOptionalBoolean(rawPos, 'pinned');
      if (pinned !== undefined) nextNode.pinned = pinned;
      const collapsed = readOptionalBoolean(rawPos, 'collapsed');
      if (collapsed !== undefined) nextNode.collapsed = collapsed;
      if (prevNode === undefined) addedNodes.push(eid);
      else movedNodes.push(eid);
      view.nodes[eid] = nextNode;
    }
  }

  workspace.views[viewId] = view;
  return { action, viewId, addedNodes, removedNodes, movedNodes };
}

/**
 * 沿 parentId 向上收集祖先链（严格维护 visited 防环保护）
 */
function collectAncestors(
  entityId: string,
  entities: Record<string, Entity>,
): Array<{ id: string; kind: EntityKind; name: string }> {
  const chain: Array<{ id: string; kind: EntityKind; name: string }> = [];
  const visited = new Set<string>([entityId]);
  let curr: string | undefined = entities[entityId]?.parentId;

  while (curr !== undefined) {
    if (visited.has(curr)) break;
    visited.add(curr);
    const parentEnt: Entity | undefined = entities[curr];
    if (parentEnt === undefined) break;
    chain.push({ id: parentEnt.id, kind: parentEnt.kind, name: parentEnt.name });
    curr = parentEnt.parentId;
  }

  return chain;
}

function buildUnifiedDiffSnippet(before: string, after: string, maxLines = 80): string[] {
  const diff = computeLineDiff(before, after);
  const changed = diff.filter((item) => item.type !== 'context');
  const lines = changed.slice(0, maxLines).map((item) => {
    const prefix = item.type === 'add' ? '+' : '-';
    return `${prefix}${item.line}`;
  });
  if (changed.length > maxLines) {
    lines.push(`... (${changed.length - maxLines} more changed lines)`);
  }
  return lines;
}

function buildToolDefinitions(readOnly: boolean): McpToolDefinition[] {
  const readTools: McpToolDefinition[] = [
    {
      name: 'arch_get_summary',
      description:
        'Read the high-level architecture topology summary of the local .arch/ workspace: metadata, entity counts by kind, views, business flows, and current contract lint health.',
      inputSchema: {
        type: 'object',
        properties: {},
        additionalProperties: false,
      },
    },
    {
      name: 'arch_query_entities',
      description:
        'Search and filter semantic entities (services, gateways, databases, caches, queues, tables, domains) in .arch/model/. Use before modifying code to understand system boundaries and APIs.',
      inputSchema: {
        type: 'object',
        properties: {
          kind: {
            type: 'string',
            enum: [
              'domain',
              'gateway',
              'service',
              'component',
              'database',
              'cache',
              'queue',
              'table',
              'cache_key',
              'event_schema',
              'external',
            ],
            description: 'Optional EntityKind filter.',
          },
          parentId: {
            type: 'string',
            description: 'Optional parentId filter (e.g. a domain or database entity id).',
          },
          query: {
            type: 'string',
            description: 'Optional case-insensitive substring matching id, name, tech, or summary.',
          },
          includeMembers: {
            type: 'boolean',
            description: 'Include endpoints, topics, and table columns (default: true).',
          },
          includeRelations: {
            type: 'boolean',
            description: 'Include incident relation summaries per matched entity (default: false).',
          },
        },
        additionalProperties: false,
      },
    },
    {
      name: 'arch_get_entity_context',
      description:
        'Inspect the complete 1-hop neighborhood of a specific entity: ancestors, children, endpoints/columns/topics, incoming & outgoing relations, and participating business flows.',
      inputSchema: {
        type: 'object',
        properties: {
          entityId: {
            type: 'string',
            description: 'Exact Entity.id (e.g. svc_order, db_order_pg, tbl_orders).',
          },
        },
        required: ['entityId'],
        additionalProperties: false,
      },
    },
    {
      name: 'arch_get_er_schema',
      description:
        'Read ER database tables, columns (dataType, PK/FK/NN/UQ/IDX constraints, defaultValue), and foreign-key relationships across .arch/model/schemas.yaml and relations.yaml.',
      inputSchema: {
        type: 'object',
        properties: {
          databaseId: {
            type: 'string',
            description: 'Optional database entity id (parentId of tables).',
          },
          tableName: {
            type: 'string',
            description: 'Optional case-insensitive substring filter on table name or id.',
          },
        },
        additionalProperties: false,
      },
    },
    {
      name: 'arch_get_data_models',
      description:
        'Read all multi-model data schemas in .arch/model/schemas.yaml (relational tables, Redis cache_key specs/TTLs, and MQ event_schema topic contracts) plus cross-storage data lineage relations (foreign_key, Redis cache-aside data_rw, CDC/Outbox async).',
      inputSchema: {
        type: 'object',
        properties: {
          kind: {
            type: 'string',
            enum: ['table', 'cache_key', 'event_schema'],
            description: 'Optional filter by data schema entity kind.',
          },
          parentId: {
            type: 'string',
            description: 'Optional parent storage Entity.id (database, cache, or queue).',
          },
          query: {
            type: 'string',
            description: 'Optional case-insensitive substring matching id, name, keyPattern, or topicName.',
          },
        },
        additionalProperties: false,
      },
    },
    {
      name: 'arch_get_flow_trace',
      description:
        'Read ordered end-to-end business flows (Flow Lens) with resolved source -> target entities, protocols, branches, and notes.',
      inputSchema: {
        type: 'object',
        properties: {
          flowId: {
            type: 'string',
            description: 'Optional Flow.id. Omit to list all flows with their ordered steps.',
          },
        },
        additionalProperties: false,
      },
    },
    {
      name: 'arch_validate_and_drift',
      description:
        'Run contract Lint validation (Hard Errors / Soft Warnings) and optional Architecture Drift Detection against Docker Compose and/or OpenAPI/Protobuf specs.',
      inputSchema: {
        type: 'object',
        properties: {
          composeYaml: {
            type: 'string',
            description: 'Optional inline docker-compose.yml content to compare against the model.',
          },
          composeFilePath: {
            type: 'string',
            description: 'Optional repo-relative path to a docker-compose.yml file (e.g. docker-compose.yml).',
          },
          apiContractEntityId: {
            type: 'string',
            description: 'Optional target Entity.id when checking OpenAPI/Protobuf contract drift.',
          },
          apiContractText: {
            type: 'string',
            description: 'Optional inline OpenAPI 3.x YAML/JSON or Protobuf contract text.',
          },
          apiContractFilePath: {
            type: 'string',
            description: 'Optional repo-relative path to an OpenAPI or .proto file.',
          },
          apiContractFormat: {
            type: 'string',
            enum: ['openapi', 'protobuf'],
            description: 'Optional explicit format override (openapi | protobuf).',
          },
        },
        additionalProperties: false,
      },
    },
    {
      name: 'arch_lint_canvas',
      description:
        'Run pre-render canvas readability lint across one or all views: detects overlapping cards (W_CANVAS_NODE_OVERLAP), edges penetrating third-party cards (W_CANVAS_EDGE_CROSSES_CARD), colliding edge labels (W_CANVAS_LABEL_OVERLAP), and coordinate outliers (W_CANVAS_NODE_OUTLIER) without needing to inspect rendered PNGs.',
      inputSchema: {
        type: 'object',
        properties: {
          viewId: {
            type: 'string',
            description: 'Optional single View.id to check (omit to check all views).',
          },
          lod: {
            type: 'string',
            enum: ['macro', 'standard', 'detail'],
            description: 'Optional target LOD level (defaults to standard for architecture, detail for ER).',
          },
        },
        additionalProperties: false,
      },
    },
    {
      name: 'arch_analyze_impact',
      description:
        'Analyze multi-hop change impact (Blast Radius) for any Entity.id (service, database, table, cache_key, event_schema, domain): computes directional upstream callers, downstream dependencies, impacted P0/P1/P2 business flows (sequence diagrams), impacted views, linked ADRs, PII exposure, and deterministic risk level.',
      inputSchema: {
        type: 'object',
        properties: {
          entityId: {
            type: 'string',
            description: 'Exact target Entity.id to analyze (e.g. tbl_orders, svc_order, ck_order_detail).',
          },
          maxDepth: {
            type: 'number',
            description: 'Maximum traversal hops (1..5, default: 3).',
          },
          direction: {
            type: 'string',
            enum: ['both', 'upstream', 'downstream'],
            description: 'Propagation direction (default: both).',
          },
          includeMarkdown: {
            type: 'boolean',
            description: 'Include formatted Markdown impact report ready for PR comments (default: true).',
          },
        },
        required: ['entityId'],
        additionalProperties: false,
      },
    },
    {
      name: 'arch_export_rfc',
      description:
        'Generate a complete, deterministic Architecture Design Document (RFC) covering L1/L2/L3 architecture views, API endpoints, multi-model data schemas (ER tables, Redis cache keys, MQ event topics, cross-storage lineage), sequence diagrams, and ADRs. Returns Markdown RFC, stats, and generated SVG asset manifest.',
      inputSchema: {
        type: 'object',
        properties: {
          theme: {
            type: 'string',
            enum: ['light', 'dark'],
            description: 'SVG theme for exported diagrams (default: light).',
          },
          svgMode: {
            type: 'string',
            enum: ['files', 'inline_data_uri', 'none'],
            description: 'How Markdown references SVGs: files (./assets/*.svg, default), inline_data_uri (single-file self-contained), or none.',
          },
          title: {
            type: 'string',
            description: 'Optional custom RFC title.',
          },
          includeHtml: {
            type: 'boolean',
            description: 'Include self-contained interactive HTML document in the response (default: false to keep payload concise).',
          },
          includeSvgAssets: {
            type: 'boolean',
            description: 'Include full SVG source texts map in the response (default: false; asset paths & counts are always returned).',
          },
        },
        additionalProperties: false,
      },
    },
  ];

  if (readOnly) {
    return readTools;
  }

  const writeTools: McpToolDefinition[] = [
    {
      name: 'arch_upsert_entity',
      description:
        'Create or update a semantic entity in .arch/model/ (entities.yaml or schemas.yaml). Preserves existing fields/members by default (merges members by id unless replaceMembers: true; merges spec/meta), rejects unknown arguments loudly, strictly preserves Model/View isolation, blocks writes on any Hard Error, and supports dryRun diff preview.',
      inputSchema: {
        type: 'object',
        properties: {
          id: {
            type: 'string',
            description: 'Stable snake_case id matching ^[a-z][a-z0-9_]{1,63}$ (e.g. svc_notification).',
          },
          kind: {
            type: 'string',
            enum: [
              'domain',
              'gateway',
              'service',
              'component',
              'database',
              'cache',
              'queue',
              'table',
              'cache_key',
              'event_schema',
              'external',
            ],
          },
          name: {
            type: 'string',
            description: 'Human-readable entity name.',
          },
          parentId: {
            type: 'string',
            description: 'Optional parent Entity.id (domain or database). Pass "" to clear.',
          },
          summary: {
            type: 'string',
            description: 'Short architectural summary. Pass "" to clear.',
          },
          tech: {
            type: 'array',
            items: { type: 'string' },
            description: 'Technology tags (e.g. ["Go 1.23", "gRPC"]).',
          },
          tags: {
            type: 'array',
            items: { type: 'string' },
          },
          spec: {
            type: 'object',
            description:
              'Optional kind-specific spec object (merged into existing spec; unknown keys or invalid enums return an error). For cache_key: { keyPattern?, dataStructure?: string|hash|zset|list|set|stream|bitmap, ttl?, cachePattern?: cache_aside|write_through|write_behind|distributed_lock|rate_limit, evictionSafe? }. For event_schema: { topicName?, format?: json|protobuf|avro, partitionKey?, idempotencyKey?, dlqTopic?, retention? }.',
          },
          meta: {
            type: 'object',
            description:
              'Optional arbitrary string metadata map (merged into existing meta; pass "" for a key to delete it).',
          },
          members: {
            type: 'array',
            description:
              'Optional EntityMember items (endpoint / topic / column). Merged by member.id by default; pass replaceMembers: true to replace the entire list.',
            items: {
              type: 'object',
              properties: {
                id: { type: 'string' },
                name: { type: 'string' },
                kind: { type: 'string', enum: ['endpoint', 'topic', 'column'] },
                dataType: { type: 'string' },
                constraints: {
                  type: 'array',
                  items: { type: 'string', enum: ['PK', 'FK', 'NN', 'UQ', 'IDX'] },
                },
                defaultValue: { type: 'string' },
                sensitive: { type: 'boolean' },
                idempotent: { type: 'boolean' },
                partitions: { type: 'number' },
                description: { type: 'string' },
                contractRef: { type: 'string' },
                requestFields: { type: 'array', items: { type: 'object' } },
                responseFields: { type: 'array', items: { type: 'object' } },
              },
              required: ['id', 'name', 'kind'],
            },
          },
          replaceMembers: {
            type: 'boolean',
            description: 'If true, replace existing members completely instead of merging by member.id (default: false).',
          },
          dryRun: {
            type: 'boolean',
            description: 'If true, validate and return YAML diff preview without writing to disk (default: false).',
          },
        },
        required: ['id', 'kind', 'name'],
        additionalProperties: false,
      },
    },
    {
      name: 'arch_upsert_relation',
      description:
        'Create or update a semantic relation in .arch/model/relations.yaml. Preserves omitted fields (sourceMemberId, targetMemberId, protocol, label, description, cardinality, timeoutMs, retryable, bidirectional) when updating an existing relation unless replace: true is passed. Strictly validates endpoints, rejects unknown arguments, never modifies views/*.view.yaml, and supports dryRun diff preview.',
      inputSchema: {
        type: 'object',
        properties: {
          id: {
            type: 'string',
            description: 'Stable snake_case relation id matching ^[a-z][a-z0-9_]{1,63}$ (e.g. rel_order_notify).',
          },
          kind: {
            type: 'string',
            enum: ['sync', 'async', 'data_rw', 'foreign_key', 'depends'],
          },
          sourceEntityId: {
            type: 'string',
            description: 'Source Entity.id.',
          },
          sourceMemberId: {
            type: 'string',
            description: 'Optional source EntityMember.id (pass "" to clear).',
          },
          targetEntityId: {
            type: 'string',
            description: 'Target Entity.id.',
          },
          targetMemberId: {
            type: 'string',
            description: 'Optional target EntityMember.id (pass "" to clear).',
          },
          protocol: {
            type: 'string',
            description: 'Optional protocol label (e.g. gRPC, REST, Kafka, SQL).',
          },
          label: {
            type: 'string',
            description: 'Short edge label.',
          },
          timeoutMs: {
            type: 'number',
          },
          retryable: {
            type: 'boolean',
          },
          bidirectional: {
            type: 'boolean',
          },
          cardinality: {
            type: 'string',
            enum: ['1:1', '1:N', 'N:1', 'N:M'],
          },
          description: {
            type: 'string',
          },
          replace: {
            type: 'boolean',
            description: 'If true, overwrite all optional fields instead of preserving omitted existing fields (default: false).',
          },
          dryRun: {
            type: 'boolean',
            description: 'If true, validate and return YAML diff preview without writing to disk (default: false).',
          },
        },
        required: ['id', 'kind', 'sourceEntityId', 'targetEntityId'],
        additionalProperties: false,
      },
    },
    {
      name: 'arch_apply_batch',
      description:
        'Atomically apply a batch of entity, relation, and flow upserts in one transaction (entities -> relations -> flows). Validates every item strictly (unknown keys, invalid enums such as invalid flow step branch, missing endpoints, Hard Errors) and aborts with ZERO files written if any item fails.',
      inputSchema: {
        type: 'object',
        properties: {
          entities: {
            type: 'array',
            items: { type: 'object' },
            description: 'Array of entity upsert payloads (same schema as arch_upsert_entity).',
          },
          relations: {
            type: 'array',
            items: { type: 'object' },
            description: 'Array of relation upsert payloads (same schema as arch_upsert_relation).',
          },
          flows: {
            type: 'array',
            items: { type: 'object' },
            description: 'Array of flow upsert payloads ({ id, name, entryPoint?: { entityId, memberId? } | null, category?, criticality?, trigger?, description?, steps: [{ order, relationId, memberId?, branch?: main|fallback|async, loop?, condition?, payloadSummary?, note? }] }).',
          },
          adrs: {
            type: 'array',
            items: { type: 'object' },
            description: 'Array of ADR upsert/delete payloads (same schema as arch_upsert_adr).',
          },
          dryRun: {
            type: 'boolean',
            description: 'If true, validate the entire batch and return YAML diff preview without writing to disk (default: false).',
          },
        },
        additionalProperties: false,
      },
    },
    {
      name: 'arch_upsert_flow',
      description:
        'Create, update, or delete a semantic business flow in .arch/model/flows.yaml without touching any views/*.view.yaml. Validates step order, relationId, branch enum, and loop structure strictly before writing.',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Canonical flow ID (e.g. flow_place_order).' },
          name: { type: 'string', description: 'Display name of the business flow.' },
          entryPoint: {
            type: ['object', 'null'],
            description: 'Optional entry endpoint binding ({ entityId, memberId? }) to associate this sequence flow with a specific service/gateway API endpoint. Pass null to clear.',
            properties: {
              entityId: { type: 'string' },
              memberId: { type: 'string' },
            },
            required: ['entityId'],
          },
          category: { type: 'string', description: 'Optional flow category grouping.' },
          criticality: { type: 'string', enum: ['P0', 'P1', 'P2'] },
          trigger: { type: 'string', description: 'Optional trigger entry point (e.g. POST /v1/orders).' },
          description: { type: 'string' },
          steps: {
            type: 'array',
            items: { type: 'object' },
            description: 'Ordered list of FlowStep items ({ order, relationId, memberId?, branch?, loop?, condition?, payloadSummary?, note? }).',
          },
          delete: {
            type: 'boolean',
            description: 'If true, delete the flow identified by id from model/flows.yaml.',
          },
          dryRun: {
            type: 'boolean',
            description: 'If true, return YAML diff preview without writing to disk (default: false).',
          },
        },
        required: ['id'],
        additionalProperties: false,
      },
    },
    {
      name: 'arch_upsert_adr',
      description:
        'Create, update, or delete an Architecture Decision Record (ADR) in .arch/model/adrs.yaml without touching any views/*.view.yaml. Validates status enum and linked entityIds/relationIds.',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Canonical ADR ID (e.g. adr_001).' },
          title: { type: 'string', description: 'Decision title.' },
          status: { type: 'string', enum: ['proposed', 'accepted', 'deprecated', 'superseded'] },
          date: { type: 'string', description: 'Decision date (YYYY-MM-DD).' },
          deciders: { type: 'array', items: { type: 'string' } },
          context: { type: 'string', description: 'Architectural background and constraints.' },
          decision: { type: 'string', description: 'Chosen decision and rules.' },
          consequences: { type: 'string', description: 'Trade-offs and downstream impact.' },
          entityIds: { type: 'array', items: { type: 'string' } },
          relationIds: { type: 'array', items: { type: 'string' } },
          supersededBy: { type: 'string' },
          delete: { type: 'boolean', description: 'If true, delete this ADR from model/adrs.yaml.' },
          dryRun: {
            type: 'boolean',
            description: 'If true, return YAML diff preview without writing to disk (default: false).',
          },
        },
        required: ['id'],
        additionalProperties: false,
      },
    },
    {
      name: 'arch_manage_view',
      description:
        'Create or update a canvas view document (.arch/views/<viewId>.view.yaml): manage metadata, dataModelKind (relational|cache|event|lineage for kind=er), rootEntityId drill-down binding, defaultFlowId/lifelineOrder (for kind=flow), and add/remove/position node projections. Enforces 7-context View-Entity Governance rules (viewRules) and strictly writes ONLY views/*.view.yaml without touching model/*.yaml.',
      inputSchema: {
        type: 'object',
        properties: {
          viewId: { type: 'string', description: 'Canonical view ID (e.g. view_l1_system, view_cache_redis, view_lineage_order, view_seq_checkout).' },
          name: { type: 'string', description: 'View display name (required when creating a new view).' },
          kind: { type: 'string', enum: ['architecture', 'er', 'flow'] },
          dataModelKind: {
            type: 'string',
            enum: ['relational', 'cache', 'event', 'lineage', ''],
            description: 'Optional data view subtype (valid when kind="er"): relational | cache | event | lineage. Pass "" to clear.',
          },
          rootEntityId: {
            type: 'string',
            description: 'Optional drill-down root entity ID (service/gateway for L3, database for ER, cache for Cache Key-Space, queue for Event Schema; pass "" to clear).',
          },
          defaultFlowId: {
            type: 'string',
            description: 'Optional Flow.id bound to a sequence view (kind="flow"). Pass "" to clear.',
          },
          lifelineOrder: {
            type: 'array',
            items: { type: 'string' },
            description: 'Optional custom left-to-right participant Entity.id order for a sequence view (kind="flow"). Pass [] to clear.',
          },
          autoRollupEdges: { type: 'boolean' },
          consolidateEdges: { type: 'boolean' },
          addNodeIds: {
            type: 'array',
            items: { type: 'string' },
            description: 'Entity IDs to project into this view at safe non-overlapping slots.',
          },
          removeNodeIds: {
            type: 'array',
            items: { type: 'string' },
            description: 'Entity IDs to remove from this view projection (model entities remain intact).',
          },
          nodePositions: {
            type: 'object',
            description: 'Optional map of entityId -> { x, y, pinned?, collapsed? } to place or move nodes.',
          },
          dryRun: {
            type: 'boolean',
            description: 'If true, preview YAML diff without writing to disk (default: false).',
          },
        },
        required: ['viewId'],
        additionalProperties: false,
      },
    },
    {
      name: 'arch_import_docker_compose',
      description:
        'Non-destructively import services and dependencies from docker-compose.yml into .arch/model/ (reusing existing Entity.id and coordinates). Defaults to modelOnly=true to avoid touching views/*.view.yaml.',
      inputSchema: {
        type: 'object',
        properties: {
          composeYaml: {
            type: 'string',
            description: 'Inline docker-compose.yml content.',
          },
          composeFilePath: {
            type: 'string',
            description: 'Repo-relative path to docker-compose.yml (used if composeYaml is omitted).',
          },
          targetViewId: {
            type: 'string',
            description: 'Optional architecture view id when modelOnly is false.',
          },
          modelOnly: {
            type: 'boolean',
            description: 'If true (default), only commit changes to model/*.yaml and keep views/*.view.yaml untouched.',
          },
          dryRun: {
            type: 'boolean',
            description: 'If true, return import summary & YAML diff without writing to disk.',
          },
        },
        additionalProperties: false,
      },
    },
    {
      name: 'arch_sync_sql_ddl',
      description:
        'Non-destructively sync PostgreSQL CREATE TABLE / CREATE INDEX DDL into .arch/model/schemas.yaml and relations.yaml under a target database entity, reusing existing table Entity.id.',
      inputSchema: {
        type: 'object',
        properties: {
          databaseEntityId: {
            type: 'string',
            description: 'Target database Entity.id (e.g. db_order_pg).',
          },
          sql: {
            type: 'string',
            description: 'Inline PostgreSQL DDL text.',
          },
          sqlFilePath: {
            type: 'string',
            description: 'Repo-relative path to a .sql file (used if sql is omitted).',
          },
          erViewId: {
            type: 'string',
            description: 'Optional ER view id when modelOnly is false.',
          },
          modelOnly: {
            type: 'boolean',
            description: 'If true (default), only write model/*.yaml and keep views/*.view.yaml untouched.',
          },
          dryRun: {
            type: 'boolean',
            description: 'If true, return sync summary & YAML diff without writing to disk.',
          },
        },
        required: ['databaseEntityId'],
        additionalProperties: false,
      },
    },
    {
      name: 'arch_review_candidates',
      description:
        'Accept or reject pending candidates from .arch/staging/candidates.yaml and merge accepted entities/members/relations into formal .arch/model/*.yaml (guarded by Hard Error validation).',
      inputSchema: {
        type: 'object',
        properties: {
          acceptIds: {
            type: 'array',
            items: { type: 'string' },
            description: 'Specific candidate IDs to accept (or pass ["all"] / ["high"]).',
          },
          rejectIds: {
            type: 'array',
            items: { type: 'string' },
            description: 'Specific candidate IDs to reject.',
          },
          modelOnly: {
            type: 'boolean',
            description: 'If true (default), only write model/*.yaml and staging/candidates.yaml without touching views/*.view.yaml.',
          },
          dryRun: {
            type: 'boolean',
            description: 'If true, preview changes without writing to disk.',
          },
        },
        additionalProperties: false,
      },
    },
    {
      name: 'arch_auto_layout',
      description:
        'Deterministically auto-layout one or all views using exact measureCardBounds() sizes and layered crossing minimization. Strictly preserves Model/View isolation (ONLY modifies views/*.view.yaml, NEVER touches model/*.yaml) and returns before/after canvas readability metrics.',
      inputSchema: {
        type: 'object',
        properties: {
          viewId: {
            type: 'string',
            description: 'Optional View.id to layout (omit or pass "all" to layout all views).',
          },
          direction: {
            type: 'string',
            enum: ['LR', 'TB'],
            description: 'Primary flow direction: LR (left-to-right, default) or TB (top-to-bottom).',
          },
          lod: {
            type: 'string',
            enum: ['macro', 'standard', 'detail'],
            description: 'Card size LOD used for collision avoidance.',
          },
          populateMissing: {
            type: 'boolean',
            description: 'If true, add eligible model entities not yet present in the view before laying out (default: false).',
          },
          keepPinned: {
            type: 'boolean',
            description: 'If true, preserve coordinates of pinned: true nodes (default: false).',
          },
          resetWaypoints: {
            type: 'boolean',
            description: 'If true (default), clear stale manual edge waypoints so A* routes cleanly on the new layout.',
          },
          dryRun: {
            type: 'boolean',
            description: 'If true, preview diff and readability metrics without writing to disk (default: false).',
          },
        },
        additionalProperties: false,
      },
    },
  ];

  const scanTool: McpToolDefinition = {
    name: 'arch_scan_repo',
    description:
      'Scan repository engineering assets (Kubernetes manifests, Docker Compose, OpenAPI, Protobuf, PostgreSQL DDL via .arch/sources.yaml or heuristic discovery), compute architecture drift, and stage confidence-scored candidates into .arch/staging/candidates.yaml without modifying formal model/*.yaml.',
    inputSchema: {
      type: 'object',
      properties: {
        writeStaging: {
          type: 'boolean',
          description: 'If true (default in read-write mode), write .arch/staging/candidates.yaml while leaving formal model/*.yaml clean.',
        },
      },
      additionalProperties: false,
    },
  };

  return [...readTools, scanTool, ...writeTools];
}

const RESOURCE_DEFINITIONS: McpResourceDefinition[] = [
  {
    uri: 'arch://workspace/summary',
    name: 'Workspace Architecture Summary',
    description: 'Structured JSON summary of entities, relations, flows, views, and lint status.',
    mimeType: 'application/json',
  },
  {
    uri: 'arch://model/entities.yaml',
    name: 'Canonical Semantic Entities (model/entities.yaml)',
    description: 'Non-table semantic entities (domains, gateways, services, databases, caches, queues, externals).',
    mimeType: 'text/yaml',
  },
  {
    uri: 'arch://model/schemas.yaml',
    name: 'Canonical Multi-Model Data Schemas (model/schemas.yaml)',
    description: 'Relational ER tables (table), Redis cache key-space specs (cache_key), and MQ event/topic payload contracts (event_schema).',
    mimeType: 'text/yaml',
  },
  {
    uri: 'arch://model/relations.yaml',
    name: 'Canonical Semantic Relations (model/relations.yaml)',
    description: 'Service dependencies, async message flows, data read/write links, and ER foreign keys.',
    mimeType: 'text/yaml',
  },
  {
    uri: 'arch://model/flows.yaml',
    name: 'Canonical Business Flows (model/flows.yaml)',
    description: 'Ordered end-to-end call chains (Flow Lens definitions).',
    mimeType: 'text/yaml',
  },
  {
    uri: 'arch://model/adrs.yaml',
    name: 'Architecture Decision Records (model/adrs.yaml)',
    description: 'First-class ADRs recording architectural rationale, status, and linked entities/relations.',
    mimeType: 'text/yaml',
  },
  {
    uri: 'arch://staging/candidates.yaml',
    name: 'Staging Candidate Proposals (staging/candidates.yaml)',
    description: 'Confidence-scored candidate entities, endpoints, and dependencies discovered from repo assets awaiting human review.',
    mimeType: 'text/yaml',
  },
];

export class ArchMcpServer {
  private readonly host: McpWorkspaceHost;
  private readonly readOnly: boolean;

  constructor(host: McpWorkspaceHost, options: ArchMcpServerOptions = {}) {
    this.host = host;
    this.readOnly = options.readOnly === true;
  }

  public getTools(): McpToolDefinition[] {
    return buildToolDefinitions(this.readOnly);
  }

  public getResources(): McpResourceDefinition[] {
    return RESOURCE_DEFINITIONS;
  }

  /**
   * 处理单条 JSON-RPC 2.0 请求。
   * 对无 `id` 的 JSON-RPC Notification 返回 `null`（协议要求不输出任何响应）。
   */
  public async handleRequest(req: JsonRpcRequest): Promise<JsonRpcResponse | null> {
    const isNotification = req.id === undefined;
    const responseId = req.id ?? null;

    if (req.method === 'notifications/initialized' || req.method === 'notifications/cancelled') {
      return null;
    }

    try {
      switch (req.method) {
        case 'initialize': {
          if (isNotification) return null;
          return makeSuccessResponse(responseId, {
            protocolVersion: MCP_PROTOCOL_VERSION,
            capabilities: {
              tools: {},
              resources: {},
            },
            serverInfo: {
              name: MCP_SERVER_NAME,
              version: MCP_SERVER_VERSION,
            },
          });
        }

        case 'ping': {
          if (isNotification) return null;
          return makeSuccessResponse(responseId, {});
        }

        case 'tools/list': {
          if (isNotification) return null;
          return makeSuccessResponse(responseId, {
            tools: this.getTools(),
          });
        }

        case 'tools/call': {
          if (isNotification) return null;
          const params = req.params ?? {};
          const toolName = typeof params['name'] === 'string' ? params['name'] : '';
          const rawArgs = params['arguments'];
          const args = isPlainObject(rawArgs) ? rawArgs : {};
          if (toolName === '') {
            return makeErrorResponse(
              responseId,
              JSON_RPC_ERROR.INVALID_PARAMS,
              'Missing required parameter: name',
            );
          }
          const result = await this.callTool(toolName, args);
          return makeSuccessResponse(responseId, result);
        }

        case 'resources/list': {
          if (isNotification) return null;
          return makeSuccessResponse(responseId, {
            resources: this.getResources(),
          });
        }

        case 'resources/read': {
          if (isNotification) return null;
          const params = req.params ?? {};
          const uri = typeof params['uri'] === 'string' ? params['uri'] : '';
          if (uri === '') {
            return makeErrorResponse(
              responseId,
              JSON_RPC_ERROR.INVALID_PARAMS,
              'Missing required parameter: uri',
            );
          }
          const content = await this.readResource(uri);
          if (content === null) {
            return makeErrorResponse(
              responseId,
              JSON_RPC_ERROR.INVALID_PARAMS,
              `Unknown resource URI: ${uri}`,
            );
          }
          return makeSuccessResponse(responseId, {
            contents: [content],
          });
        }

        default: {
          if (isNotification) return null;
          return makeErrorResponse(
            responseId,
            JSON_RPC_ERROR.METHOD_NOT_FOUND,
            `Method not found: ${req.method}`,
          );
        }
      }
    } catch (err) {
      if (isNotification) return null;
      const msg = err instanceof Error ? err.message : String(err);
      return makeErrorResponse(responseId, JSON_RPC_ERROR.INTERNAL_ERROR, msg);
    }
  }

  private async loadContext(): Promise<LoadedWorkspaceContext> {
    const loaded = await this.host.loadWorkspaceFiles();
    const { workspace, rawEntityFileSource, diagnostics } =
      deserializeWorkspaceWithDiagnostics(loaded.files);
    const report = validateWorkspace(workspace, {
      rawEntityFileSource,
      extraDiagnostics: diagnostics,
    });
    return {
      rootDir: loaded.rootDir,
      rawFiles: loaded.files,
      workspace,
      rawEntityFileSource,
      report,
    };
  }

  private buildSummaryObject(ctx: LoadedWorkspaceContext): Record<string, unknown> {
    const entityCountsByKind: Record<string, number> = {};
    for (const ent of Object.values(ctx.workspace.model.entities)) {
      entityCountsByKind[ent.kind] = (entityCountsByKind[ent.kind] ?? 0) + 1;
    }

    const views = Object.values(ctx.workspace.views)
      .sort((a, b) => compareAscii(a.id, b.id))
      .map((v) => ({
        id: v.id,
        name: v.name,
        kind: v.kind,
        contextKind: resolveViewContextKind(ctx.workspace.model, v),
        dataModelKind: v.kind === 'er' ? resolveDataModelKind(ctx.workspace.model, v) : null,
        rootEntityId: v.rootEntityId ?? null,
        defaultFlowId: v.defaultFlowId ?? null,
        nodeCount: Object.keys(v.nodes).length,
      }));

    const flows = Object.values(ctx.workspace.model.flows)
      .sort((a, b) => compareAscii(a.id, b.id))
      .map((f) => ({
        id: f.id,
        name: f.name,
        criticality: f.criticality ?? null,
        entryPoint: f.entryPoint ?? null,
        stepCount: f.steps.length,
      }));

    return {
      rootDir: ctx.rootDir,
      workspace: ctx.workspace.config,
      readOnly: this.readOnly,
      counts: {
        entities: Object.keys(ctx.workspace.model.entities).length,
        relations: Object.keys(ctx.workspace.model.relations).length,
        flows: flows.length,
        adrs: Object.keys(ctx.workspace.model.adrs ?? {}).length,
        overlays: Object.keys(ctx.workspace.model.overlays ?? {}).length,
        views: views.length,
        byEntityKind: entityCountsByKind,
      },
      overlays: Object.keys(ctx.workspace.model.overlays ?? {}).sort(compareAscii),
      views,
      flows,
      lint: {
        errorCount: ctx.report.errors.length,
        warningCount: ctx.report.warnings.length,
        errors: ctx.report.errors,
        warnings: ctx.report.warnings,
      },
    };
  }

  private async readResource(uri: string): Promise<McpResourceContent | null> {
    const ctx = await this.loadContext();
    if (uri === 'arch://workspace/summary') {
      return {
        uri,
        mimeType: 'application/json',
        text: JSON.stringify(this.buildSummaryObject(ctx), null, 2),
      };
    }

    const uriToPath: Record<string, string> = {
      'arch://model/entities.yaml': WORKSPACE_FILE_PATHS.ENTITIES,
      'arch://model/schemas.yaml': WORKSPACE_FILE_PATHS.SCHEMAS,
      'arch://model/relations.yaml': WORKSPACE_FILE_PATHS.RELATIONS,
      'arch://model/flows.yaml': WORKSPACE_FILE_PATHS.FLOWS,
      'arch://model/adrs.yaml': WORKSPACE_FILE_PATHS.ADRS,
      'arch://staging/candidates.yaml': WORKSPACE_FILE_PATHS.STAGING_CANDIDATES,
    };

    const relPath = uriToPath[uri];
    if (relPath === undefined) return null;

    const canonical = serializeWorkspace(ctx.workspace);
    const content = ctx.rawFiles[relPath] ?? canonical[relPath] ?? '';
    return {
      uri,
      mimeType: 'text/yaml',
      text: content,
    };
  }

  private async callTool(
    toolName: string,
    args: Record<string, unknown>,
  ): Promise<McpToolCallResult> {
    // 统一运行时入参白名单校验：凡传入工具未声明的未知字段立即报错，绝不静默丢弃
    const allToolDefs = buildToolDefinitions(false);
    const toolDef = allToolDefs.find((t) => t.name === toolName);
    if (toolDef !== undefined && toolDef.inputSchema.additionalProperties === false) {
      const allowed = new Set(Object.keys(toolDef.inputSchema.properties));
      const unknown = findUnknownKeys(args, allowed);
      if (unknown.length > 0) {
        return makeToolJsonResult(
          {
            error: `Unknown argument(s) for ${toolName}: ${unknown.join(', ')}. Allowed: ${Array.from(allowed).sort(compareAscii).join(', ')}`,
          },
          true,
        );
      }
    }

    switch (toolName) {
      case 'arch_get_summary':
        return this.toolGetSummary();
      case 'arch_query_entities':
        return this.toolQueryEntities(args);
      case 'arch_get_entity_context':
        return this.toolGetEntityContext(args);
      case 'arch_get_er_schema':
        return this.toolGetErSchema(args);
      case 'arch_get_data_models':
        return this.toolGetDataModels(args);
      case 'arch_get_flow_trace':
        return this.toolGetFlowTrace(args);
      case 'arch_validate_and_drift':
        return this.toolValidateAndDrift(args);
      case 'arch_lint_canvas':
        return this.toolLintCanvas(args);
      case 'arch_analyze_impact':
        return this.toolAnalyzeImpact(args);
      case 'arch_export_rfc':
        return this.toolExportRfc(args);
      case 'arch_upsert_entity':
        return this.toolUpsertEntity(args);
      case 'arch_upsert_relation':
        return this.toolUpsertRelation(args);
      case 'arch_upsert_flow':
        return this.toolUpsertFlow(args);
      case 'arch_upsert_adr':
        return this.toolUpsertAdr(args);
      case 'arch_manage_view':
        return this.toolManageView(args);
      case 'arch_apply_batch':
        return this.toolApplyBatch(args);
      case 'arch_import_docker_compose':
        return this.toolImportDockerCompose(args);
      case 'arch_sync_sql_ddl':
        return this.toolSyncSqlDdl(args);
      case 'arch_scan_repo':
        return this.toolScanRepo(args);
      case 'arch_review_candidates':
        return this.toolReviewCandidates(args);
      case 'arch_auto_layout':
        return this.toolAutoLayout(args);
      default:
        return makeToolJsonResult(
          { error: `Unknown tool: ${toolName}` },
          true,
        );
    }
  }

  private async toolGetSummary(): Promise<McpToolCallResult> {
    const ctx = await this.loadContext();
    return makeToolJsonResult(this.buildSummaryObject(ctx));
  }

  private async toolQueryEntities(args: Record<string, unknown>): Promise<McpToolCallResult> {
    const ctx = await this.loadContext();
    const kindFilter = args['kind'];
    const parentFilter = readOptionalString(args, 'parentId');
    const queryRaw = readOptionalString(args, 'query')?.trim().toLowerCase();
    const includeMembers = readOptionalBoolean(args, 'includeMembers') ?? true;
    const includeRelations = readOptionalBoolean(args, 'includeRelations') ?? false;

    const allRelations = Object.values(ctx.workspace.model.relations);
    const matched = Object.values(ctx.workspace.model.entities)
      .filter((ent) => {
        if (kindFilter !== undefined && (!isEntityKind(kindFilter) || ent.kind !== kindFilter)) {
          return false;
        }
        if (parentFilter !== undefined && ent.parentId !== parentFilter) {
          return false;
        }
        if (queryRaw !== undefined && queryRaw !== '') {
          const hay = [
            ent.id,
            ent.name,
            ent.summary ?? '',
            ...(ent.tech ?? []),
            ...(ent.tags ?? []),
          ]
            .join(' ')
            .toLowerCase();
          if (!hay.includes(queryRaw)) return false;
        }
        return true;
      })
      .sort((a, b) => compareAscii(a.id, b.id))
      .map((ent) => {
        const record: Record<string, unknown> = {
          id: ent.id,
          kind: ent.kind,
          name: ent.name,
          parentId: ent.parentId ?? null,
          summary: ent.summary ?? null,
          tech: ent.tech ?? [],
          tags: ent.tags ?? [],
        };
        if (includeMembers) {
          record['members'] = ent.members ?? [];
        }
        if (includeRelations) {
          record['outgoing'] = allRelations
            .filter((r) => r.source.entityId === ent.id)
            .map((r) => ({
              id: r.id,
              kind: r.kind,
              to: r.target.entityId,
              protocol: r.protocol ?? null,
              label: r.label ?? null,
            }));
          record['incoming'] = allRelations
            .filter((r) => r.target.entityId === ent.id)
            .map((r) => ({
              id: r.id,
              kind: r.kind,
              from: r.source.entityId,
              protocol: r.protocol ?? null,
              label: r.label ?? null,
            }));
        }
        return record;
      });

    return makeToolJsonResult({
      count: matched.length,
      entities: matched,
    });
  }

  private async toolGetEntityContext(args: Record<string, unknown>): Promise<McpToolCallResult> {
    const entityId = readOptionalString(args, 'entityId')?.trim() ?? '';
    if (entityId === '') {
      return makeToolJsonResult({ error: 'entityId is required' }, true);
    }

    const ctx = await this.loadContext();
    const entity = ctx.workspace.model.entities[entityId];
    if (entity === undefined) {
      return makeToolJsonResult(
        {
          error: `Entity not found: ${entityId}`,
          availableEntityIds: Object.keys(ctx.workspace.model.entities).sort(compareAscii),
        },
        true,
      );
    }

    const ancestors = collectAncestors(entity.id, ctx.workspace.model.entities);
    const children = Object.values(ctx.workspace.model.entities)
      .filter((e) => e.parentId === entity.id)
      .sort((a, b) => compareAscii(a.id, b.id))
      .map((e) => ({ id: e.id, kind: e.kind, name: e.name }));

    const outgoing = Object.values(ctx.workspace.model.relations)
      .filter((r) => r.source.entityId === entity.id)
      .sort((a, b) => compareAscii(a.id, b.id))
      .map((r) => ({
        ...r,
        targetName: ctx.workspace.model.entities[r.target.entityId]?.name ?? null,
      }));

    const incoming = Object.values(ctx.workspace.model.relations)
      .filter((r) => r.target.entityId === entity.id)
      .sort((a, b) => compareAscii(a.id, b.id))
      .map((r) => ({
        ...r,
        sourceName: ctx.workspace.model.entities[r.source.entityId]?.name ?? null,
      }));

    const incidentRelationIds = new Set<string>([
      ...outgoing.map((r) => r.id),
      ...incoming.map((r) => r.id),
    ]);

    const participatingFlows = Object.values(ctx.workspace.model.flows)
      .filter((f) => f.steps.some((s) => incidentRelationIds.has(s.relationId)))
      .sort((a, b) => compareAscii(a.id, b.id))
      .map((f) => ({
        id: f.id,
        name: f.name,
        criticality: f.criticality ?? null,
        matchingStepOrders: f.steps
          .filter((s) => incidentRelationIds.has(s.relationId))
          .map((s) => s.order),
      }));

    const linkedAdrs = Object.values(ctx.workspace.model.adrs ?? {})
      .filter(
        (adr) =>
          (adr.entityIds?.includes(entity.id) ?? false) ||
          (adr.relationIds?.some((rid) => incidentRelationIds.has(rid)) ?? false),
      )
      .sort((a, b) => compareAscii(a.id, b.id));

    return makeToolJsonResult({
      entity,
      ancestors,
      children,
      outgoingRelations: outgoing,
      incomingRelations: incoming,
      participatingFlows,
      adrs: linkedAdrs,
    });
  }

  private async toolGetErSchema(args: Record<string, unknown>): Promise<McpToolCallResult> {
    const ctx = await this.loadContext();
    const databaseId = readOptionalString(args, 'databaseId')?.trim();
    const tableNameFilter = readOptionalString(args, 'tableName')?.trim().toLowerCase();

    const tables = Object.values(ctx.workspace.model.entities)
      .filter((ent) => {
        if (ent.kind !== 'table') return false;
        if (databaseId !== undefined && databaseId !== '' && ent.parentId !== databaseId) {
          return false;
        }
        if (
          tableNameFilter !== undefined &&
          tableNameFilter !== '' &&
          !ent.name.toLowerCase().includes(tableNameFilter) &&
          !ent.id.toLowerCase().includes(tableNameFilter)
        ) {
          return false;
        }
        return true;
      })
      .sort((a, b) => compareAscii(a.id, b.id));

    const tableIdSet = new Set(tables.map((t) => t.id));
    const foreignKeys = Object.values(ctx.workspace.model.relations)
      .filter(
        (r) =>
          r.kind === 'foreign_key' &&
          (tableIdSet.has(r.source.entityId) || tableIdSet.has(r.target.entityId)),
      )
      .sort((a, b) => compareAscii(a.id, b.id))
      .map((r) => {
        const srcTbl = ctx.workspace.model.entities[r.source.entityId];
        const tgtTbl = ctx.workspace.model.entities[r.target.entityId];
        const srcCol = srcTbl?.members?.find((m) => m.id === r.source.memberId);
        const tgtCol = tgtTbl?.members?.find((m) => m.id === r.target.memberId);
        return {
          relationId: r.id,
          sourceTable: srcTbl?.name ?? r.source.entityId,
          sourceTableId: r.source.entityId,
          sourceColumn: srcCol?.name ?? r.source.memberId ?? null,
          targetTable: tgtTbl?.name ?? r.target.entityId,
          targetTableId: r.target.entityId,
          targetColumn: tgtCol?.name ?? r.target.memberId ?? null,
          cardinality: r.cardinality ?? null,
          label: r.label ?? null,
        };
      });

    return makeToolJsonResult({
      tableCount: tables.length,
      tables: tables.map((t) => ({
        id: t.id,
        name: t.name,
        databaseId: t.parentId ?? null,
        summary: t.summary ?? null,
        spec: t.spec ?? {},
        columns: (t.members ?? []).filter((m) => m.kind === 'column'),
      })),
      foreignKeys,
    });
  }

  private async toolGetDataModels(args: Record<string, unknown>): Promise<McpToolCallResult> {
    const ctx = await this.loadContext();
    const kindRaw = readOptionalString(args, 'kind')?.trim();
    if (
      kindRaw !== undefined &&
      kindRaw !== '' &&
      kindRaw !== 'table' &&
      kindRaw !== 'cache_key' &&
      kindRaw !== 'event_schema'
    ) {
      return makeToolJsonResult(
        { error: `Invalid kind "${kindRaw}"; expected table | cache_key | event_schema` },
        true,
      );
    }
    const parentIdFilter = readOptionalString(args, 'parentId')?.trim();
    const queryFilter = readOptionalString(args, 'query')?.trim().toLowerCase();

    const matched = Object.values(ctx.workspace.model.entities)
      .filter((ent) => {
        if (!isDataSchemaEntityKind(ent.kind)) return false;
        if (kindRaw !== undefined && kindRaw !== '' && ent.kind !== kindRaw) return false;
        if (parentIdFilter !== undefined && parentIdFilter !== '' && ent.parentId !== parentIdFilter) {
          return false;
        }
        if (queryFilter !== undefined && queryFilter !== '') {
          const extra =
            ent.kind === 'cache_key'
              ? (ent.spec?.keyPattern ?? '')
              : ent.kind === 'event_schema'
                ? (ent.spec?.topicName ?? '')
                : ent.kind === 'table'
                  ? (ent.spec?.schemaName ?? '')
                  : '';
          const hay = `${ent.id} ${ent.name} ${extra} ${ent.summary ?? ''}`.toLowerCase();
          if (!hay.includes(queryFilter)) return false;
        }
        return true;
      })
      .sort((a, b) => compareAscii(a.id, b.id));

    const matchedIds = new Set(matched.map((e) => e.id));
    const tables = matched
      .filter((e) => e.kind === 'table')
      .map((t) => ({
        id: t.id,
        name: t.name,
        parentId: t.parentId ?? null,
        summary: t.summary ?? null,
        spec: t.spec ?? {},
        columns: (t.members ?? []).filter((m) => m.kind === 'column'),
      }));
    const cacheKeys = matched
      .filter((e) => e.kind === 'cache_key')
      .map((c) => ({
        id: c.id,
        name: c.name,
        parentId: c.parentId ?? null,
        summary: c.summary ?? null,
        spec: c.spec ?? {},
        fields: (c.members ?? []).filter((m) => m.kind === 'column'),
      }));
    const eventSchemas = matched
      .filter((e) => e.kind === 'event_schema')
      .map((ev) => ({
        id: ev.id,
        name: ev.name,
        parentId: ev.parentId ?? null,
        summary: ev.summary ?? null,
        spec: ev.spec ?? {},
        fields: (ev.members ?? []).filter((m) => m.kind === 'column'),
      }));

    const lineageRelations = Object.values(ctx.workspace.model.relations)
      .filter((r) => {
        const src = ctx.workspace.model.entities[r.source.entityId];
        const tgt = ctx.workspace.model.entities[r.target.entityId];
        if (src === undefined || tgt === undefined) return false;
        if (!isDataSchemaEntityKind(src.kind) || !isDataSchemaEntityKind(tgt.kind)) return false;
        return matchedIds.has(src.id) || matchedIds.has(tgt.id);
      })
      .sort((a, b) => compareAscii(a.id, b.id))
      .map((r) => {
        const src = ctx.workspace.model.entities[r.source.entityId];
        const tgt = ctx.workspace.model.entities[r.target.entityId];
        return {
          relationId: r.id,
          kind: r.kind,
          sourceId: r.source.entityId,
          sourceKind: src?.kind ?? null,
          sourceName: src?.name ?? r.source.entityId,
          targetId: r.target.entityId,
          targetKind: tgt?.kind ?? null,
          targetName: tgt?.name ?? r.target.entityId,
          protocol: r.protocol ?? null,
          label: r.label ?? null,
          cardinality: r.cardinality ?? null,
        };
      });

    return makeToolJsonResult({
      counts: {
        tables: tables.length,
        cacheKeys: cacheKeys.length,
        eventSchemas: eventSchemas.length,
        lineageRelations: lineageRelations.length,
      },
      tables,
      cacheKeys,
      eventSchemas,
      lineageRelations,
    });
  }

  private async toolGetFlowTrace(args: Record<string, unknown>): Promise<McpToolCallResult> {
    const ctx = await this.loadContext();
    const flowId = readOptionalString(args, 'flowId')?.trim();

    const flows =
      flowId !== undefined && flowId !== ''
        ? ctx.workspace.model.flows[flowId] !== undefined
          ? [ctx.workspace.model.flows[flowId]]
          : []
        : Object.values(ctx.workspace.model.flows).sort((a, b) => compareAscii(a.id, b.id));

    if (flowId !== undefined && flowId !== '' && flows.length === 0) {
      return makeToolJsonResult(
        {
          error: `Flow not found: ${flowId}`,
          availableFlowIds: Object.keys(ctx.workspace.model.flows).sort(compareAscii),
        },
        true,
      );
    }

    const traces = flows.map((flow) => ({
      id: flow.id,
      name: flow.name,
      entryPoint: flow.entryPoint ?? null,
      category: flow.category ?? null,
      criticality: flow.criticality ?? null,
      trigger: flow.trigger ?? null,
      description: flow.description ?? null,
      steps: [...flow.steps]
        .sort((a, b) => a.order - b.order)
        .map((step) => {
          const rel = ctx.workspace.model.relations[step.relationId];
          const fromEnt = rel !== undefined ? ctx.workspace.model.entities[rel.source.entityId] : undefined;
          const toEnt = rel !== undefined ? ctx.workspace.model.entities[rel.target.entityId] : undefined;
          return {
            order: step.order,
            branch: step.branch ?? 'main',
            memberId: step.memberId ?? null,
            loop: step.loop ?? null,
            condition: step.condition ?? null,
            payloadSummary: step.payloadSummary ?? null,
            note: step.note ?? null,
            relationId: step.relationId,
            relationKind: rel?.kind ?? null,
            protocol: rel?.protocol ?? null,
            label: rel?.label ?? null,
            from: fromEnt !== undefined ? { id: fromEnt.id, name: fromEnt.name } : null,
            to: toEnt !== undefined ? { id: toEnt.id, name: toEnt.name } : null,
          };
        }),
    }));

    return makeToolJsonResult({
      count: traces.length,
      flows: traces,
    });
  }

  private async toolAnalyzeImpact(args: Record<string, unknown>): Promise<McpToolCallResult> {
    const entityId = readOptionalString(args, 'entityId')?.trim() ?? '';
    if (entityId === '') {
      return makeToolJsonResult({ error: 'entityId is required' }, true);
    }

    const dirRaw = readOptionalString(args, 'direction')?.trim();
    if (dirRaw !== undefined && dirRaw !== 'both' && dirRaw !== 'upstream' && dirRaw !== 'downstream') {
      return makeToolJsonResult(
        { error: `Invalid direction "${dirRaw}"; expected both | upstream | downstream` },
        true,
      );
    }

    const maxDepthRaw = readOptionalNumber(args, 'maxDepth');
    const includeMarkdown = readOptionalBoolean(args, 'includeMarkdown') ?? true;

    const ctx = await this.loadContext();
    const opts: { maxDepth?: number; direction?: ImpactDirection } = {};
    if (maxDepthRaw !== undefined) opts.maxDepth = maxDepthRaw;
    if (dirRaw !== undefined) opts.direction = dirRaw as ImpactDirection;

    const report = analyzeEntityImpact(ctx.workspace, entityId, opts);
    if (report === null) {
      return makeToolJsonResult(
        {
          error: `Entity not found: ${entityId}`,
          availableEntityIds: Object.keys(ctx.workspace.model.entities).sort(compareAscii),
        },
        true,
      );
    }

    return makeToolJsonResult({
      ...report,
      ...(includeMarkdown ? { markdown: formatImpactReportMarkdown(report) } : {}),
    });
  }

  private async toolExportRfc(args: Record<string, unknown>): Promise<McpToolCallResult> {
    const themeRaw = readOptionalString(args, 'theme')?.trim();
    if (themeRaw !== undefined && themeRaw !== 'light' && themeRaw !== 'dark') {
      return makeToolJsonResult({ error: `Invalid theme "${themeRaw}"; expected light | dark` }, true);
    }
    const svgModeRaw = readOptionalString(args, 'svgMode')?.trim();
    if (
      svgModeRaw !== undefined &&
      svgModeRaw !== 'files' &&
      svgModeRaw !== 'inline_data_uri' &&
      svgModeRaw !== 'none'
    ) {
      return makeToolJsonResult(
        { error: `Invalid svgMode "${svgModeRaw}"; expected files | inline_data_uri | none` },
        true,
      );
    }
    const title = readOptionalString(args, 'title')?.trim();
    const includeHtml = readOptionalBoolean(args, 'includeHtml') ?? false;
    const includeSvgAssets = readOptionalBoolean(args, 'includeSvgAssets') ?? false;

    const ctx = await this.loadContext();
    const bundle = generateArchitectureRfcBundle(ctx.workspace, {
      theme: (themeRaw as 'light' | 'dark' | undefined) ?? 'light',
      svgMode: (svgModeRaw as RfcSvgMode | undefined) ?? 'files',
      ...(title !== undefined && title !== '' ? { title } : {}),
    });

    return makeToolJsonResult({
      stats: bundle.stats,
      assetPaths: Object.keys(bundle.assets).sort(compareAscii),
      markdown: bundle.markdown,
      ...(includeHtml ? { html: bundle.html } : {}),
      ...(includeSvgAssets ? { assets: bundle.assets } : {}),
    });
  }

  private async resolveRepoText(
    inlineText: string | undefined,
    repoFilePath: string | undefined,
  ): Promise<{ text?: string; error?: string }> {
    if (inlineText !== undefined && inlineText.trim() !== '') {
      return { text: inlineText };
    }
    if (repoFilePath !== undefined && repoFilePath.trim() !== '') {
      if (this.host.readRepoFile === undefined) {
        return { error: 'Host does not support reading repository files by path' };
      }
      const content = await this.host.readRepoFile(repoFilePath.trim());
      if (content === null) {
        return { error: `Repository file not found or unreadable: ${repoFilePath}` };
      }
      return { text: content };
    }
    return {};
  }

  private async toolValidateAndDrift(args: Record<string, unknown>): Promise<McpToolCallResult> {
    const ctx = await this.loadContext();
    const composeRes = await this.resolveRepoText(
      readOptionalString(args, 'composeYaml'),
      readOptionalString(args, 'composeFilePath'),
    );
    if (composeRes.error !== undefined) {
      return makeToolJsonResult({ error: composeRes.error }, true);
    }

    const contractRes = await this.resolveRepoText(
      readOptionalString(args, 'apiContractText'),
      readOptionalString(args, 'apiContractFilePath'),
    );
    if (contractRes.error !== undefined) {
      return makeToolJsonResult({ error: contractRes.error }, true);
    }

    const driftInput: DriftCheckInput = {};
    if (composeRes.text !== undefined) {
      driftInput.composeYaml = composeRes.text;
    }
    const apiEntityId = readOptionalString(args, 'apiContractEntityId')?.trim();
    if (contractRes.text !== undefined && apiEntityId !== undefined && apiEntityId !== '') {
      const formatRaw = readOptionalString(args, 'apiContractFormat');
      const apiContract: {
        entityId: string;
        content: string;
        format?: ApiContractFormat;
      } = {
        entityId: apiEntityId,
        content: contractRes.text,
      };
      if (formatRaw === 'openapi' || formatRaw === 'protobuf') {
        apiContract.format = formatRaw;
      }
      driftInput.apiContract = apiContract;
    }

    const hasDriftInput =
      driftInput.composeYaml !== undefined || driftInput.apiContract !== undefined;
    const driftReport = hasDriftInput
      ? detectArchitectureDrift(ctx.workspace, driftInput)
      : null;

    return makeToolJsonResult({
      lint: {
        ok: ctx.report.errors.length === 0,
        errorCount: ctx.report.errors.length,
        warningCount: ctx.report.warnings.length,
        errors: ctx.report.errors,
        warnings: ctx.report.warnings,
      },
      drift: driftReport,
    });
  }

  private async toolLintCanvas(args: Record<string, unknown>): Promise<McpToolCallResult> {
    const ctx = await this.loadContext();
    const viewId = readOptionalString(args, 'viewId')?.trim();
    const lodRaw = readOptionalString(args, 'lod')?.trim();

    if (viewId !== undefined && viewId !== '' && ctx.workspace.views[viewId] === undefined) {
      return makeToolJsonResult(
        {
          error: `Unknown viewId "${viewId}". Available: ${Object.keys(ctx.workspace.views).sort(compareAscii).join(', ')}`,
        },
        true,
      );
    }

    if (lodRaw !== undefined && lodRaw !== 'macro' && lodRaw !== 'standard' && lodRaw !== 'detail') {
      return makeToolJsonResult(
        { error: `Invalid lod "${lodRaw}"; expected macro | standard | detail` },
        true,
      );
    }

    const opts: { viewId?: string; lod?: 'macro' | 'standard' | 'detail' } = {};
    if (viewId !== undefined && viewId !== '') opts.viewId = viewId;
    if (lodRaw === 'macro' || lodRaw === 'standard' || lodRaw === 'detail') opts.lod = lodRaw;

    const result = lintWorkspaceCanvas(ctx.workspace, opts);
    return makeToolJsonResult(result);
  }

  private async toolAutoLayout(args: Record<string, unknown>): Promise<McpToolCallResult> {
    if (this.readOnly) {
      return makeToolJsonResult(
        { error: 'MCP server is running in --readonly mode; write tools are disabled.' },
        true,
      );
    }

    const viewIdRaw = readOptionalString(args, 'viewId')?.trim();
    const dirRaw = readOptionalString(args, 'direction')?.trim();
    const lodRaw = readOptionalString(args, 'lod')?.trim();
    const populateMissing = readOptionalBoolean(args, 'populateMissing') ?? false;
    const keepPinned = readOptionalBoolean(args, 'keepPinned') ?? false;
    const resetWaypoints = readOptionalBoolean(args, 'resetWaypoints') ?? true;
    const dryRun = readOptionalBoolean(args, 'dryRun') ?? false;

    if (dirRaw !== undefined && dirRaw !== 'LR' && dirRaw !== 'TB') {
      return makeToolJsonResult({ error: `Invalid direction "${dirRaw}"; expected LR | TB` }, true);
    }
    if (lodRaw !== undefined && lodRaw !== 'macro' && lodRaw !== 'standard' && lodRaw !== 'detail') {
      return makeToolJsonResult(
        { error: `Invalid lod "${lodRaw}"; expected macro | standard | detail` },
        true,
      );
    }

    const ctx = await this.loadContext();
    const targetViewIds =
      viewIdRaw !== undefined && viewIdRaw !== '' && viewIdRaw !== 'all'
        ? [viewIdRaw]
        : Object.keys(ctx.workspace.views).sort(compareAscii);

    for (const vid of targetViewIds) {
      if (ctx.workspace.views[vid] === undefined) {
        return makeToolJsonResult(
          {
            error: `Unknown viewId "${vid}". Available: ${Object.keys(ctx.workspace.views).sort(compareAscii).join(', ')}`,
          },
          true,
        );
      }
    }

    const direction: LayoutDirection = dirRaw === 'TB' ? 'TB' : 'LR';
    const nextWorkspace = structuredClone(ctx.workspace);
    const summaries: Array<{
      viewId: string;
      movedCount: number;
      addedCount: number;
      layerCount: number;
      beforeWarnings: number;
      afterWarnings: number;
      beforeOverlaps: number;
      afterOverlaps: number;
      beforePenetrations: number;
      afterPenetrations: number;
    }> = [];

    for (const vid of targetViewIds) {
      const prevView = nextWorkspace.views[vid];
      if (prevView === undefined) continue;
      const effectiveLod =
        lodRaw === 'macro' || lodRaw === 'standard' || lodRaw === 'detail'
          ? lodRaw
          : prevView.kind === 'er'
            ? 'detail'
            : 'standard';

      const beforeLint = lintWorkspaceCanvas(nextWorkspace, { viewId: vid, lod: effectiveLod });
      const laidOut = computeAutoLayout(nextWorkspace.model, prevView, {
        direction,
        lod: effectiveLod,
        gridSize: nextWorkspace.config.preferences.gridSize,
        populateMissing,
        keepPinned,
        resetWaypoints,
      });
      nextWorkspace.views[vid] = laidOut.view;
      const afterLint = lintWorkspaceCanvas(nextWorkspace, { viewId: vid, lod: effectiveLod });

      const bView = beforeLint.views[0];
      const aView = afterLint.views[0];
      summaries.push({
        viewId: vid,
        movedCount: laidOut.movedCount,
        addedCount: laidOut.addedCount,
        layerCount: laidOut.layerCount,
        beforeWarnings: beforeLint.totalWarnings,
        afterWarnings: afterLint.totalWarnings,
        beforeOverlaps: bView?.overlapCount ?? 0,
        afterOverlaps: aView?.overlapCount ?? 0,
        beforePenetrations: bView?.cardPenetrationCount ?? 0,
        afterPenetrations: aView?.cardPenetrationCount ?? 0,
      });
    }

    // 严格 Model/View 物理隔离：自动排版只允许写入 views/*.view.yaml
    const commit = await this.commitWorkspaceMutation(ctx, nextWorkspace, {
      dryRun,
      modelOnly: false,
      viewsOnly: true,
    });

    if (!commit.ok) {
      return makeToolJsonResult(
        {
          error: 'Layout write blocked by Hard Validation Errors (zero files modified)',
          lint: commit.lint,
        },
        true,
      );
    }

    return makeToolJsonResult({
      ok: true,
      dryRun: commit.dryRun,
      direction,
      views: summaries,
      writtenFiles: commit.writtenFiles,
      diffs: commit.diffs,
    });
  }

  /**
   * 受控写盘核心：
   * 1. 先执行全量契约校验，存在任意 E_* Hard Error 立即硬阻断写盘。
   * 2. 计算确定性 YAML 序列化结果，仅针对有实际变更且允许写入的目标文件落盘。
   * 3. 严格执行 Model/View 物理隔离：modelOnly=true 时绝不写入任何 views/*.view.yaml。
   */
  private async commitWorkspaceMutation(
    ctx: LoadedWorkspaceContext,
    nextWorkspace: WorkspaceState,
    options: {
      dryRun: boolean;
      modelOnly: boolean;
      viewsOnly?: boolean;
    },
  ): Promise<{
    ok: boolean;
    dryRun: boolean;
    writtenFiles: string[];
    diffs: Record<string, string[]>;
    lint: {
      errorCount: number;
      warningCount: number;
      errors: ValidationReport['errors'];
      warnings: ValidationReport['warnings'];
    };
  }> {
    const nextReport = validateWorkspace(nextWorkspace);
    if (nextReport.errors.length > 0) {
      return {
        ok: false,
        dryRun: options.dryRun,
        writtenFiles: [],
        diffs: {},
        lint: {
          errorCount: nextReport.errors.length,
          warningCount: nextReport.warnings.length,
          errors: nextReport.errors,
          warnings: nextReport.warnings,
        },
      };
    }

    const prevCanonical: SerializedWorkspaceFiles = serializeWorkspace(ctx.workspace);
    const nextCanonical: SerializedWorkspaceFiles = serializeWorkspace(nextWorkspace);

    const writtenFiles: string[] = [];
    const diffs: Record<string, string[]> = {};

    for (const relPath of Object.keys(nextCanonical).sort(compareAscii)) {
      if (options.modelOnly && !relPath.startsWith('model/')) {
        continue;
      }
      if (options.viewsOnly === true && !relPath.startsWith('views/')) {
        continue;
      }
      const nextContent = nextCanonical[relPath];
      if (nextContent === undefined) continue;
      const prevCanonicalContent = prevCanonical[relPath];
      // 仅对语义内容真正变化的文件写入，避免改写未动文件的手工格式
      if (prevCanonicalContent === nextContent && ctx.rawFiles[relPath] !== undefined) {
        continue;
      }
      const beforeForDiff = ctx.rawFiles[relPath] ?? prevCanonicalContent ?? '';
      diffs[relPath] = buildUnifiedDiffSnippet(beforeForDiff, nextContent);
      writtenFiles.push(relPath);
      if (!options.dryRun) {
        await this.host.writeWorkspaceFileAtomic(relPath, nextContent);
      }
    }

    return {
      ok: true,
      dryRun: options.dryRun,
      writtenFiles,
      diffs,
      lint: {
        errorCount: nextReport.errors.length,
        warningCount: nextReport.warnings.length,
        errors: nextReport.errors,
        warnings: nextReport.warnings,
      },
    };
  }

  private async toolUpsertEntity(args: Record<string, unknown>): Promise<McpToolCallResult> {
    if (this.readOnly) {
      return makeToolJsonResult(
        { error: 'MCP server is running in --readonly mode; write tools are disabled.' },
        true,
      );
    }

    const dryRun = readOptionalBoolean(args, 'dryRun') ?? false;
    const ctx = await this.loadContext();
    const nextWorkspace = structuredClone(ctx.workspace);
    const applied = applyEntityUpsertToWorkspace(nextWorkspace, args);
    if (applied.error !== undefined) {
      return makeToolJsonResult({ error: applied.error }, true);
    }

    // 严格 Model/View 隔离：语义实体更新绝不写入任何 views/*.view.yaml
    const commit = await this.commitWorkspaceMutation(ctx, nextWorkspace, {
      dryRun,
      modelOnly: true,
    });

    if (!commit.ok) {
      return makeToolJsonResult(
        {
          error: 'Write blocked by Hard Validation Errors (zero files modified)',
          lint: commit.lint,
        },
        true,
      );
    }

    return makeToolJsonResult({
      action: applied.action,
      entityId: applied.entityId,
      dryRun: commit.dryRun,
      writtenFiles: commit.writtenFiles,
      diffs: commit.diffs,
      lint: commit.lint,
    });
  }

  private async toolUpsertRelation(args: Record<string, unknown>): Promise<McpToolCallResult> {
    if (this.readOnly) {
      return makeToolJsonResult(
        { error: 'MCP server is running in --readonly mode; write tools are disabled.' },
        true,
      );
    }

    const dryRun = readOptionalBoolean(args, 'dryRun') ?? false;
    const ctx = await this.loadContext();
    const nextWorkspace = structuredClone(ctx.workspace);
    const applied = applyRelationUpsertToWorkspace(nextWorkspace, args);
    if (applied.error !== undefined) {
      return makeToolJsonResult({ error: applied.error }, true);
    }

    const commit = await this.commitWorkspaceMutation(ctx, nextWorkspace, {
      dryRun,
      modelOnly: true,
    });

    if (!commit.ok) {
      return makeToolJsonResult(
        {
          error: 'Write blocked by Hard Validation Errors (zero files modified)',
          lint: commit.lint,
        },
        true,
      );
    }

    return makeToolJsonResult({
      action: applied.action,
      relationId: applied.relationId,
      dryRun: commit.dryRun,
      writtenFiles: commit.writtenFiles,
      diffs: commit.diffs,
      lint: commit.lint,
    });
  }

  private async toolUpsertFlow(args: Record<string, unknown>): Promise<McpToolCallResult> {
    if (this.readOnly) {
      return makeToolJsonResult(
        { error: 'MCP server is running in --readonly mode; write tools are disabled.' },
        true,
      );
    }

    const dryRun = readOptionalBoolean(args, 'dryRun') ?? false;
    const shouldDelete = readOptionalBoolean(args, 'delete') === true;
    const ctx = await this.loadContext();
    const nextWorkspace = structuredClone(ctx.workspace);

    let action: 'created' | 'updated' | 'deleted';
    let flowId: string;

    if (shouldDelete) {
      flowId = readOptionalString(args, 'id')?.trim() ?? '';
      if (!ID_PATTERN.test(flowId) || nextWorkspace.model.flows[flowId] === undefined) {
        return makeToolJsonResult({ error: `Flow not found: ${flowId}` }, true);
      }
      delete nextWorkspace.model.flows[flowId];
      action = 'deleted';
    } else {
      const payload: Record<string, unknown> = { ...args };
      delete payload['dryRun'];
      delete payload['delete'];
      const applied = applyFlowUpsertToWorkspace(nextWorkspace, payload);
      if (applied.error !== undefined) {
        return makeToolJsonResult({ error: applied.error }, true);
      }
      // 严格校验所有步骤引用的 relationId 均存在于模型中
      const savedFlow = nextWorkspace.model.flows[applied.flowId];
      if (savedFlow !== undefined) {
        for (let i = 0; i < savedFlow.steps.length; i += 1) {
          const st = savedFlow.steps[i];
          if (st !== undefined && nextWorkspace.model.relations[st.relationId] === undefined) {
            return makeToolJsonResult(
              {
                error: `Flow "${applied.flowId}" steps[${i}] references unknown relationId "${st.relationId}"`,
              },
              true,
            );
          }
        }
      }
      action = applied.action;
      flowId = applied.flowId;
    }

    const commit = await this.commitWorkspaceMutation(ctx, nextWorkspace, {
      dryRun,
      modelOnly: true,
    });
    if (!commit.ok) {
      return makeToolJsonResult(
        {
          error: 'Write blocked by Hard Validation Errors (zero files modified)',
          lint: commit.lint,
        },
        true,
      );
    }

    return makeToolJsonResult({
      action,
      flowId,
      dryRun: commit.dryRun,
      writtenFiles: commit.writtenFiles,
      diffs: commit.diffs,
      lint: commit.lint,
    });
  }

  private async toolUpsertAdr(args: Record<string, unknown>): Promise<McpToolCallResult> {
    if (this.readOnly) {
      return makeToolJsonResult(
        { error: 'MCP server is running in --readonly mode; write tools are disabled.' },
        true,
      );
    }

    const dryRun = readOptionalBoolean(args, 'dryRun') ?? false;
    const ctx = await this.loadContext();
    const nextWorkspace = structuredClone(ctx.workspace);
    const applied = applyAdrUpsertToWorkspace(nextWorkspace, args);
    if (applied.error !== undefined) {
      return makeToolJsonResult({ error: applied.error }, true);
    }

    const commit = await this.commitWorkspaceMutation(ctx, nextWorkspace, {
      dryRun,
      modelOnly: true,
    });
    if (!commit.ok) {
      return makeToolJsonResult(
        {
          error: 'Write blocked by Hard Validation Errors (zero files modified)',
          lint: commit.lint,
        },
        true,
      );
    }

    return makeToolJsonResult({
      action: applied.action,
      adrId: applied.adrId,
      dryRun: commit.dryRun,
      writtenFiles: commit.writtenFiles,
      diffs: commit.diffs,
      lint: commit.lint,
    });
  }

  private async toolManageView(args: Record<string, unknown>): Promise<McpToolCallResult> {
    if (this.readOnly) {
      return makeToolJsonResult(
        { error: 'MCP server is running in --readonly mode; write tools are disabled.' },
        true,
      );
    }

    const dryRun = readOptionalBoolean(args, 'dryRun') ?? false;
    const ctx = await this.loadContext();
    const nextWorkspace = structuredClone(ctx.workspace);
    const applied = applyManageViewToWorkspace(nextWorkspace, args);
    if (applied.error !== undefined) {
      return makeToolJsonResult({ error: applied.error }, true);
    }

    // 严格 Model/View 物理隔离：仅写入 views/*.view.yaml，绝不触碰 model/*.yaml
    const commit = await this.commitWorkspaceMutation(ctx, nextWorkspace, {
      dryRun,
      modelOnly: false,
      viewsOnly: true,
    });
    if (!commit.ok) {
      return makeToolJsonResult(
        {
          error: 'View write blocked by Hard Validation Errors (zero files modified)',
          lint: commit.lint,
        },
        true,
      );
    }

    return makeToolJsonResult({
      action: applied.action,
      viewId: applied.viewId,
      addedNodes: applied.addedNodes,
      removedNodes: applied.removedNodes,
      movedNodes: applied.movedNodes,
      dryRun: commit.dryRun,
      writtenFiles: commit.writtenFiles,
      diffs: commit.diffs,
      lint: commit.lint,
    });
  }

  private async toolApplyBatch(args: Record<string, unknown>): Promise<McpToolCallResult> {
    if (this.readOnly) {
      return makeToolJsonResult(
        { error: 'MCP server is running in --readonly mode; write tools are disabled.' },
        true,
      );
    }

    const dryRun = readOptionalBoolean(args, 'dryRun') ?? false;
    const rawEntities = args['entities'];
    const rawRelations = args['relations'];
    const rawFlows = args['flows'];
    const rawAdrs = args['adrs'];

    if (rawEntities !== undefined && !Array.isArray(rawEntities)) {
      return makeToolJsonResult({ error: 'Argument "entities" must be an array' }, true);
    }
    if (rawRelations !== undefined && !Array.isArray(rawRelations)) {
      return makeToolJsonResult({ error: 'Argument "relations" must be an array' }, true);
    }
    if (rawFlows !== undefined && !Array.isArray(rawFlows)) {
      return makeToolJsonResult({ error: 'Argument "flows" must be an array' }, true);
    }
    if (rawAdrs !== undefined && !Array.isArray(rawAdrs)) {
      return makeToolJsonResult({ error: 'Argument "adrs" must be an array' }, true);
    }

    const entityItems = rawEntities ?? [];
    const relationItems = rawRelations ?? [];
    const flowItems = rawFlows ?? [];
    const adrItems = rawAdrs ?? [];
    if (
      entityItems.length === 0 &&
      relationItems.length === 0 &&
      flowItems.length === 0 &&
      adrItems.length === 0
    ) {
      return makeToolJsonResult(
        { error: 'Batch is empty: provide at least one item in entities, relations, flows, or adrs' },
        true,
      );
    }

    const ctx = await this.loadContext();
    const nextWorkspace = structuredClone(ctx.workspace);
    const appliedEntities: Array<{ id: string; action: 'created' | 'updated' }> = [];
    const appliedRelations: Array<{ id: string; action: 'created' | 'updated' }> = [];
    const appliedFlows: Array<{ id: string; action: 'created' | 'updated' }> = [];
    const appliedAdrs: Array<{ id: string; action: 'created' | 'updated' | 'deleted' }> = [];

    for (let i = 0; i < entityItems.length; i += 1) {
      const item = entityItems[i];
      if (!isPlainObject(item)) {
        return makeToolJsonResult(
          { error: `Batch aborted (zero files modified): entities[${i}] must be an object` },
          true,
        );
      }
      const res = applyEntityUpsertToWorkspace(nextWorkspace, item);
      if (res.error !== undefined) {
        return makeToolJsonResult(
          { error: `Batch aborted (zero files modified): entities[${i}] -> ${res.error}` },
          true,
        );
      }
      appliedEntities.push({ id: res.entityId, action: res.action });
    }

    for (let i = 0; i < relationItems.length; i += 1) {
      const item = relationItems[i];
      if (!isPlainObject(item)) {
        return makeToolJsonResult(
          { error: `Batch aborted (zero files modified): relations[${i}] must be an object` },
          true,
        );
      }
      const res = applyRelationUpsertToWorkspace(nextWorkspace, item);
      if (res.error !== undefined) {
        return makeToolJsonResult(
          { error: `Batch aborted (zero files modified): relations[${i}] -> ${res.error}` },
          true,
        );
      }
      appliedRelations.push({ id: res.relationId, action: res.action });
    }

    for (let i = 0; i < flowItems.length; i += 1) {
      const item = flowItems[i];
      if (!isPlainObject(item)) {
        return makeToolJsonResult(
          { error: `Batch aborted (zero files modified): flows[${i}] must be an object` },
          true,
        );
      }
      const res = applyFlowUpsertToWorkspace(nextWorkspace, item);
      if (res.error !== undefined) {
        return makeToolJsonResult(
          { error: `Batch aborted (zero files modified): flows[${i}] -> ${res.error}` },
          true,
        );
      }
      appliedFlows.push({ id: res.flowId, action: res.action });
    }

    for (let i = 0; i < adrItems.length; i += 1) {
      const item = adrItems[i];
      if (!isPlainObject(item)) {
        return makeToolJsonResult(
          { error: `Batch aborted (zero files modified): adrs[${i}] must be an object` },
          true,
        );
      }
      const res = applyAdrUpsertToWorkspace(nextWorkspace, item);
      if (res.error !== undefined) {
        return makeToolJsonResult(
          { error: `Batch aborted (zero files modified): adrs[${i}] -> ${res.error}` },
          true,
        );
      }
      appliedAdrs.push({ id: res.adrId, action: res.action });
    }

    const commit = await this.commitWorkspaceMutation(ctx, nextWorkspace, {
      dryRun,
      modelOnly: true,
    });

    if (!commit.ok) {
      return makeToolJsonResult(
        {
          error: 'Batch aborted by Hard Validation Errors (zero files modified)',
          lint: commit.lint,
        },
        true,
      );
    }

    return makeToolJsonResult({
      dryRun: commit.dryRun,
      applied: {
        entities: appliedEntities,
        relations: appliedRelations,
        flows: appliedFlows,
        adrs: appliedAdrs,
      },
      writtenFiles: commit.writtenFiles,
      diffs: commit.diffs,
      lint: commit.lint,
    });
  }

  private async toolImportDockerCompose(
    args: Record<string, unknown>,
  ): Promise<McpToolCallResult> {
    if (this.readOnly) {
      return makeToolJsonResult(
        { error: 'MCP server is running in --readonly mode; write tools are disabled.' },
        true,
      );
    }

    const composeRes = await this.resolveRepoText(
      readOptionalString(args, 'composeYaml'),
      readOptionalString(args, 'composeFilePath'),
    );
    if (composeRes.error !== undefined) {
      return makeToolJsonResult({ error: composeRes.error }, true);
    }
    if (composeRes.text === undefined) {
      return makeToolJsonResult(
        { error: 'Provide either composeYaml or composeFilePath' },
        true,
      );
    }

    const ctx = await this.loadContext();
    const modelOnly = readOptionalBoolean(args, 'modelOnly') ?? true;
    const dryRun = readOptionalBoolean(args, 'dryRun') ?? false;
    const requestedViewId = readOptionalString(args, 'targetViewId')?.trim();
    const fallbackArchView =
      Object.values(ctx.workspace.views).find((v) => v.kind === 'architecture')?.id ??
      Object.keys(ctx.workspace.views)[0] ??
      'view_l1_context';
    const targetViewId =
      requestedViewId !== undefined && requestedViewId !== ''
        ? requestedViewId
        : fallbackArchView;

    const imported = importDockerComposeToWorkspace(
      ctx.workspace,
      targetViewId,
      composeRes.text,
    );

    const commit = await this.commitWorkspaceMutation(ctx, imported.workspace, {
      dryRun,
      modelOnly,
    });

    if (!commit.ok) {
      return makeToolJsonResult(
        {
          error: 'Write blocked by Hard Validation Errors (zero files modified)',
          lint: commit.lint,
        },
        true,
      );
    }

    return makeToolJsonResult({
      parsedServiceCount: imported.parsedServices.length,
      addedEntities: imported.addedEntities,
      updatedEntities: imported.updatedEntities,
      addedRelations: imported.addedRelations,
      modelOnly,
      dryRun: commit.dryRun,
      writtenFiles: commit.writtenFiles,
      diffs: commit.diffs,
      lint: commit.lint,
    });
  }

  private async toolSyncSqlDdl(args: Record<string, unknown>): Promise<McpToolCallResult> {
    if (this.readOnly) {
      return makeToolJsonResult(
        { error: 'MCP server is running in --readonly mode; write tools are disabled.' },
        true,
      );
    }

    const databaseEntityId = readOptionalString(args, 'databaseEntityId')?.trim() ?? '';
    if (databaseEntityId === '') {
      return makeToolJsonResult({ error: 'databaseEntityId is required' }, true);
    }

    const sqlRes = await this.resolveRepoText(
      readOptionalString(args, 'sql'),
      readOptionalString(args, 'sqlFilePath'),
    );
    if (sqlRes.error !== undefined) {
      return makeToolJsonResult({ error: sqlRes.error }, true);
    }
    if (sqlRes.text === undefined) {
      return makeToolJsonResult({ error: 'Provide either sql or sqlFilePath' }, true);
    }

    const ctx = await this.loadContext();
    if (ctx.workspace.model.entities[databaseEntityId] === undefined) {
      return makeToolJsonResult(
        { error: `Database entity not found: ${databaseEntityId}` },
        true,
      );
    }

    const modelOnly = readOptionalBoolean(args, 'modelOnly') ?? true;
    const dryRun = readOptionalBoolean(args, 'dryRun') ?? false;
    const requestedErViewId = readOptionalString(args, 'erViewId')?.trim();
    const fallbackErView =
      Object.values(ctx.workspace.views).find((v) => v.kind === 'er')?.id ??
      Object.keys(ctx.workspace.views)[0] ??
      'view_l3_er_order';
    const erViewId =
      requestedErViewId !== undefined && requestedErViewId !== ''
        ? requestedErViewId
        : fallbackErView;

    const synced = syncSqlDdlToWorkspace(
      ctx.workspace,
      databaseEntityId,
      erViewId,
      sqlRes.text,
    );

    const commit = await this.commitWorkspaceMutation(ctx, synced.workspace, {
      dryRun,
      modelOnly,
    });

    if (!commit.ok) {
      return makeToolJsonResult(
        {
          error: 'Write blocked by Hard Validation Errors (zero files modified)',
          lint: commit.lint,
        },
        true,
      );
    }

    return makeToolJsonResult({
      databaseEntityId,
      addedTables: synced.addedTables,
      updatedTables: synced.updatedTables,
      addedForeignKeys: synced.addedForeignKeys,
      modelOnly,
      dryRun: commit.dryRun,
      writtenFiles: commit.writtenFiles,
      diffs: commit.diffs,
      lint: commit.lint,
    });
  }

  private async toolScanRepo(args: Record<string, unknown>): Promise<McpToolCallResult> {
    if (this.host.listRepoFiles === undefined || this.host.readRepoFile === undefined) {
      return makeToolJsonResult(
        { error: 'Current MCP host does not support repository file enumeration.' },
        true,
      );
    }

    const ctx = await this.loadContext();
    const listRepoFiles = this.host.listRepoFiles.bind(this.host);
    const readRepoFile = this.host.readRepoFile.bind(this.host);
    const assets = await collectRepoAssets(
      { listRepoFiles, readRepoFile },
      ctx.rawFiles[WORKSPACE_FILE_PATHS.SOURCES],
    );

    const existingStagingRaw = ctx.rawFiles[WORKSPACE_FILE_PATHS.STAGING_CANDIDATES];
    const existingStaging =
      existingStagingRaw !== undefined ? parseStagingDocument(existingStagingRaw) : null;

    const scanRes = scanAssetsToStaging(ctx.workspace, assets, existingStaging);
    const shouldWrite = !this.readOnly && (readOptionalBoolean(args, 'writeStaging') ?? true);

    if (shouldWrite) {
      await this.host.writeWorkspaceFileAtomic(
        WORKSPACE_FILE_PATHS.STAGING_CANDIDATES,
        serializeStagingDocument(scanRes.staging),
      );
    }

    return makeToolJsonResult({
      writtenStaging: shouldWrite,
      stagingPath: WORKSPACE_FILE_PATHS.STAGING_CANDIDATES,
      summary: scanRes.summary,
      scannedFiles: scanRes.staging.scannedFiles,
      driftItems: scanRes.driftItems,
      candidates: scanRes.staging.candidates,
    });
  }

  private async toolReviewCandidates(args: Record<string, unknown>): Promise<McpToolCallResult> {
    if (this.readOnly) {
      return makeToolJsonResult(
        { error: 'MCP server is running in --readonly mode; write tools are disabled.' },
        true,
      );
    }

    const ctx = await this.loadContext();
    const rawStaging = ctx.rawFiles[WORKSPACE_FILE_PATHS.STAGING_CANDIDATES];
    const staging = rawStaging !== undefined ? parseStagingDocument(rawStaging) : null;
    if (staging === null) {
      return makeToolJsonResult(
        { error: 'No staging candidates found (.arch/staging/candidates.yaml). Run arch_scan_repo first.' },
        true,
      );
    }

    const acceptIds = readOptionalStringArray(args, 'acceptIds') ?? [];
    const rejectIds = readOptionalStringArray(args, 'rejectIds') ?? [];
    const decisions: CandidateDecisionInput[] = [];

    if (acceptIds.includes('all')) {
      for (const c of staging.candidates) {
        if (c.status === 'pending') decisions.push({ candidateId: c.id, decision: 'accept' });
      }
    } else if (acceptIds.includes('high')) {
      for (const c of staging.candidates) {
        if (c.status === 'pending' && c.confidence === 'high') {
          decisions.push({ candidateId: c.id, decision: 'accept' });
        }
      }
    } else {
      for (const id of acceptIds) {
        decisions.push({ candidateId: id, decision: 'accept' });
      }
    }
    for (const id of rejectIds) {
      decisions.push({ candidateId: id, decision: 'reject' });
    }

    if (decisions.length === 0) {
      return makeToolJsonResult({ error: 'Provide acceptIds or rejectIds' }, true);
    }

    const modelOnly = readOptionalBoolean(args, 'modelOnly') ?? true;
    const dryRun = readOptionalBoolean(args, 'dryRun') ?? false;
    const applied = applyCandidateDecisions(ctx.workspace, staging, decisions);

    const commit = await this.commitWorkspaceMutation(ctx, applied.workspace, {
      dryRun,
      modelOnly,
    });
    if (!commit.ok) {
      return makeToolJsonResult(
        {
          error: 'Write blocked by Hard Validation Errors (zero files modified)',
          lint: commit.lint,
        },
        true,
      );
    }

    if (!dryRun) {
      await this.host.writeWorkspaceFileAtomic(
        WORKSPACE_FILE_PATHS.STAGING_CANDIDATES,
        serializeStagingDocument(applied.staging),
      );
    }

    return makeToolJsonResult({
      acceptedCount: applied.acceptedCount,
      rejectedCount: applied.rejectedCount,
      appliedEntityIds: applied.appliedEntityIds,
      appliedRelationIds: applied.appliedRelationIds,
      modelOnly,
      dryRun: commit.dryRun,
      writtenFiles: commit.writtenFiles,
      lint: commit.lint,
    });
  }
}
