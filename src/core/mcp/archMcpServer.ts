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
import { computeAutoLayout, type LayoutDirection, type LayoutStrategy } from '../engine/autoLayout';
import { lintWorkspaceCanvas } from '../engine/canvasLint';
import {
  analyzeArchitectureCompleteness,
  type ArchitectureModelingDepth,
} from '../engine/completenessHints';
import { resolveViewLayoutLod } from '../engine/router';
import {
  BUILTIN_ARCHITECTURE_RULE_PRESETS,
  evaluateArchitectureRules,
  formatFitnessReportMarkdown,
  parseArchitectureRulesYaml,
  serializeArchitectureRulesYaml,
} from '../engine/fitnessRules';
import {
  analyzeEntityImpact,
  formatImpactReportMarkdown,
  type ImpactDirection,
} from '../engine/impactAnalysis';
import { generateSequenceMermaid, generateViewMermaid } from '../engine/mermaidExporter';
import { applyEnvironmentOverlayToModel } from '../engine/overlays';
import { buildPreChangeBrief } from '../engine/preChangeBrief';
import {
  generateArchitectureRfcBundle,
  type RfcFlowAssetNaming,
  type RfcSvgMode,
} from '../engine/rfcExporter';
import {
  computeSemanticDiff,
  formatSemanticDiffMarkdown,
} from '../engine/semanticDiff';
import {
  applyCandidateDecisions,
  collectRepoAssets,
  mergeIncrementalStaging,
  parseStagingDocument,
  scanAssetsToStaging,
  serializeStagingDocument,
  type CandidateDecisionInput,
} from '../engine/staging';
import { generateSequenceSvg, generateStandaloneSvg } from '../engine/svgExporter';
import { checkWorkspaceTextHealth } from '../engine/textHealth';
import { syncSqlDdlToWorkspace } from '../engine/ddlSync';
import {
  computeLineDiff,
  deserializeWorkspaceWithDiagnostics,
  serializeWorkspace,
  type SerializedWorkspaceFiles,
} from '../engine/serializer';
import { healWorkspace, validateWorkspace } from '../engine/validator';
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
  ArchitectureRule,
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
  DiagnosticItem,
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
  buildMcpServerInstructions,
  isPlainObject,
  makeErrorResponse,
  makeSuccessResponse,
  makeToolJsonResult,
  type JsonRpcRequest,
  type JsonRpcResponse,
  type McpProjectDescriptor,
  type McpResourceContent,
  type McpResourceDefinition,
  type McpToolCallResult,
  type McpToolDefinition,
  type McpWorkspaceHost,
} from './protocol';
import {
  createDefaultMcpPolicy,
  evaluateToolAccess,
  formatPermissionLabel,
  resolveEffectiveProjectAccess,
  type EffectiveProjectAccess,
  type McpAuditEntry,
  type McpPolicyConfig,
} from './policyEngine';
import {
  MCP_PROMPTS_DEFINITIONS,
  getToolMeta,
  renderBuiltinPrompt,
  type McpPermissionLevel,
} from './toolCatalog';
import {
  RESOURCE_DEFINITIONS,
  buildPolicyFilteredToolDefinitions,
  buildToolDefinitions,
} from './toolDefinitions';

export interface ArchMcpServerOptions {
  readOnly?: boolean;
  policy?: McpPolicyConfig;
  policyProvider?: () => McpPolicyConfig;
  transport?: 'stdio' | 'http';
  onAudit?: (entry: McpAuditEntry) => void;
  suppressAudit?: boolean;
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
  'specRemovals',
  'meta',
  'members',
  'replace',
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
  specRemovals?: readonly string[],
  replaceSpec = false,
): { error?: string } {
  if (rawSpec === undefined && (specRemovals === undefined || specRemovals.length === 0)) {
    if (replaceSpec) {
      delete target.spec;
    }
    return {};
  }
  if (rawSpec !== undefined && !isPlainObject(rawSpec)) {
    return { error: 'Argument "spec" must be an object' };
  }
  const specObj: Record<string, unknown> = rawSpec !== undefined ? rawSpec : {};
  const removalSet = new Set(specRemovals ?? []);

  const checkAllowed = (allowed: readonly string[]): string | undefined => {
    const allowedSet = new Set(allowed);
    const unknown = findUnknownKeys(specObj, allowedSet);
    if (unknown.length > 0) {
      return `spec for kind "${target.kind}" has unknown field(s): ${unknown.join(', ')}. Allowed: ${allowed.join(', ')}`;
    }
    const unknownRemovals = Array.from(removalSet)
      .filter((k) => !allowedSet.has(k))
      .sort(compareAscii);
    if (unknownRemovals.length > 0) {
      return `specRemovals for kind "${target.kind}" has unknown field(s): ${unknownRemovals.join(', ')}. Allowed: ${allowed.join(', ')}`;
    }
    return undefined;
  };

  const applyRemovals = (obj: Record<string, unknown>): void => {
    for (const key of removalSet) {
      delete obj[key];
    }
  };

  switch (target.kind) {
    case 'domain': {
      const err = checkAllowed(['boundaryType', 'owner', 'securityZone']);
      if (err !== undefined) return { error: err };
      const next: Partial<DomainSpec> = replaceSpec ? {} : { ...(target.spec ?? {}) };
      applyRemovals(next as Record<string, unknown>);
      if (specObj['boundaryType'] !== undefined) {
        const v = specObj['boundaryType'];
        if (v === null || v === '') {
          delete next.boundaryType;
        } else if (v !== 'business_domain' && v !== 'vpc' && v !== 'k8s_namespace') {
          return { error: `spec.boundaryType "${String(v)}" is invalid; expected business_domain | vpc | k8s_namespace` };
        } else {
          next.boundaryType = v;
        }
      }
      if (specObj['owner'] !== undefined) {
        if (specObj['owner'] === null) delete next.owner;
        else if (typeof specObj['owner'] !== 'string') return { error: 'spec.owner must be a string' };
        else if (specObj['owner'].trim() === '') delete next.owner;
        else next.owner = specObj['owner'].trim();
      }
      if (specObj['securityZone'] !== undefined) {
        const v = specObj['securityZone'];
        if (v === null || v === '') {
          delete next.securityZone;
        } else if (v !== 'public' && v !== 'dmz' && v !== 'internal' && v !== 'restricted') {
          return { error: `spec.securityZone "${String(v)}" is invalid; expected public | dmz | internal | restricted` };
        } else {
          next.securityZone = v;
        }
      }
      if (Object.keys(next).length > 0) target.spec = next;
      else delete target.spec;
      return {};
    }
    case 'gateway': {
      const err = checkAllowed(['runtime', 'authMode', 'rateLimit', 'sla']);
      if (err !== undefined) return { error: err };
      const next: Partial<GatewaySpec> = replaceSpec ? {} : { ...(target.spec ?? {}) };
      applyRemovals(next as Record<string, unknown>);
      for (const k of ['runtime', 'rateLimit', 'sla'] as const) {
        if (specObj[k] !== undefined) {
          if (specObj[k] === null) delete next[k];
          else if (typeof specObj[k] !== 'string') return { error: `spec.${k} must be a string` };
          else if (specObj[k].trim() === '') delete next[k];
          else next[k] = specObj[k].trim();
        }
      }
      if (specObj['authMode'] !== undefined) {
        const v = specObj['authMode'];
        if (v === null || v === '') {
          delete next.authMode;
        } else if (v !== 'JWT' && v !== 'mTLS' && v !== 'API_Key' && v !== 'OAuth2' && v !== 'None') {
          return { error: `spec.authMode "${String(v)}" is invalid; expected JWT | mTLS | API_Key | OAuth2 | None` };
        } else {
          next.authMode = v;
        }
      }
      if (Object.keys(next).length > 0) target.spec = next;
      else delete target.spec;
      return {};
    }
    case 'service': {
      const err = checkAllowed(['runtime', 'deployKind', 'tier', 'sla', 'owner']);
      if (err !== undefined) return { error: err };
      const next: Partial<ServiceSpec> = replaceSpec ? {} : { ...(target.spec ?? {}) };
      applyRemovals(next as Record<string, unknown>);
      for (const k of ['runtime', 'sla', 'owner'] as const) {
        if (specObj[k] !== undefined) {
          if (specObj[k] === null) delete next[k];
          else if (typeof specObj[k] !== 'string') return { error: `spec.${k} must be a string` };
          else if (specObj[k].trim() === '') delete next[k];
          else next[k] = specObj[k].trim();
        }
      }
      if (specObj['deployKind'] !== undefined) {
        const v = specObj['deployKind'];
        if (v === null || v === '') {
          delete next.deployKind;
        } else if (v !== 'Stateless' && v !== 'Worker' && v !== 'CronJob' && v !== 'Daemon') {
          return { error: `spec.deployKind "${String(v)}" is invalid; expected Stateless | Worker | CronJob | Daemon` };
        } else {
          next.deployKind = v;
        }
      }
      if (specObj['tier'] !== undefined) {
        const v = specObj['tier'];
        if (v === null || v === '') {
          delete next.tier;
        } else if (v !== 'P0' && v !== 'P1' && v !== 'P2') {
          return { error: `spec.tier "${String(v)}" is invalid; expected P0 | P1 | P2` };
        } else {
          next.tier = v;
        }
      }
      if (Object.keys(next).length > 0) target.spec = next;
      else delete target.spec;
      return {};
    }
    case 'component': {
      const err = checkAllowed(['modulePath', 'responsibility']);
      if (err !== undefined) return { error: err };
      const next: Partial<ComponentSpec> = replaceSpec ? {} : { ...(target.spec ?? {}) };
      applyRemovals(next as Record<string, unknown>);
      for (const k of ['modulePath', 'responsibility'] as const) {
        if (specObj[k] !== undefined) {
          if (specObj[k] === null) delete next[k];
          else if (typeof specObj[k] !== 'string') return { error: `spec.${k} must be a string` };
          else if (specObj[k].trim() === '') delete next[k];
          else next[k] = specObj[k].trim();
        }
      }
      if (Object.keys(next).length > 0) target.spec = next;
      else delete target.spec;
      return {};
    }
    case 'database': {
      const err = checkAllowed(['engine', 'topology', 'backupPolicy', 'owner']);
      if (err !== undefined) return { error: err };
      const next: Partial<DatabaseSpec> = replaceSpec ? {} : { ...(target.spec ?? {}) };
      applyRemovals(next as Record<string, unknown>);
      for (const k of ['engine', 'backupPolicy', 'owner'] as const) {
        if (specObj[k] !== undefined) {
          if (specObj[k] === null) delete next[k];
          else if (typeof specObj[k] !== 'string') return { error: `spec.${k} must be a string` };
          else if (specObj[k].trim() === '') delete next[k];
          else next[k] = specObj[k].trim();
        }
      }
      if (specObj['topology'] !== undefined) {
        const v = specObj['topology'];
        if (v === null || v === '') {
          delete next.topology;
        } else if (v !== 'Single' && v !== 'Primary-Replica' && v !== 'Multi-AZ' && v !== 'Sharded') {
          return { error: `spec.topology "${String(v)}" is invalid; expected Single | Primary-Replica | Multi-AZ | Sharded` };
        } else {
          next.topology = v;
        }
      }
      if (Object.keys(next).length > 0) target.spec = next;
      else delete target.spec;
      return {};
    }
    case 'cache': {
      const err = checkAllowed(['engine', 'topology', 'evictionPolicy']);
      if (err !== undefined) return { error: err };
      const next: Partial<CacheSpec> = replaceSpec ? {} : { ...(target.spec ?? {}) };
      applyRemovals(next as Record<string, unknown>);
      for (const k of ['engine', 'evictionPolicy'] as const) {
        if (specObj[k] !== undefined) {
          if (specObj[k] === null) delete next[k];
          else if (typeof specObj[k] !== 'string') return { error: `spec.${k} must be a string` };
          else if (specObj[k].trim() === '') delete next[k];
          else next[k] = specObj[k].trim();
        }
      }
      if (specObj['topology'] !== undefined) {
        const v = specObj['topology'];
        if (v === null || v === '') {
          delete next.topology;
        } else if (v !== 'Standalone' && v !== 'Sentinel' && v !== 'Cluster') {
          return { error: `spec.topology "${String(v)}" is invalid; expected Standalone | Sentinel | Cluster` };
        } else {
          next.topology = v;
        }
      }
      if (Object.keys(next).length > 0) target.spec = next;
      else delete target.spec;
      return {};
    }
    case 'queue': {
      const err = checkAllowed(['engine', 'deliverySemantics', 'retention']);
      if (err !== undefined) return { error: err };
      const next: Partial<QueueSpec> = replaceSpec ? {} : { ...(target.spec ?? {}) };
      applyRemovals(next as Record<string, unknown>);
      for (const k of ['engine', 'retention'] as const) {
        if (specObj[k] !== undefined) {
          if (specObj[k] === null) delete next[k];
          else if (typeof specObj[k] !== 'string') return { error: `spec.${k} must be a string` };
          else if (specObj[k].trim() === '') delete next[k];
          else next[k] = specObj[k].trim();
        }
      }
      if (specObj['deliverySemantics'] !== undefined) {
        const v = specObj['deliverySemantics'];
        if (v === null || v === '') {
          delete next.deliverySemantics;
        } else if (v !== 'At-least-once' && v !== 'At-most-once' && v !== 'Exactly-once') {
          return { error: `spec.deliverySemantics "${String(v)}" is invalid; expected At-least-once | At-most-once | Exactly-once` };
        } else {
          next.deliverySemantics = v;
        }
      }
      if (Object.keys(next).length > 0) target.spec = next;
      else delete target.spec;
      return {};
    }
    case 'table': {
      const err = checkAllowed(['schemaName', 'tableKind', 'compositeIndexes']);
      if (err !== undefined) return { error: err };
      const next: Partial<TableSpec> = replaceSpec ? {} : { ...(target.spec ?? {}) };
      applyRemovals(next as Record<string, unknown>);
      if (specObj['schemaName'] !== undefined) {
        if (specObj['schemaName'] === null) delete next.schemaName;
        else if (typeof specObj['schemaName'] !== 'string') return { error: 'spec.schemaName must be a string' };
        else if (specObj['schemaName'].trim() === '') delete next.schemaName;
        else next.schemaName = specObj['schemaName'].trim();
      }
      if (specObj['tableKind'] !== undefined) {
        const v = specObj['tableKind'];
        if (v === null || v === '') {
          delete next.tableKind;
        } else if (v !== 'entity' && v !== 'junction' && v !== 'log' && v !== 'partitioned') {
          return { error: `spec.tableKind "${String(v)}" is invalid; expected entity | junction | log | partitioned` };
        } else {
          next.tableKind = v;
        }
      }
      if (specObj['compositeIndexes'] !== undefined) {
        if (specObj['compositeIndexes'] === null) {
          delete next.compositeIndexes;
        } else if (!Array.isArray(specObj['compositeIndexes'])) {
          return { error: 'spec.compositeIndexes must be string[][]' };
        } else {
          const indexes: string[][] = [];
          for (const row of specObj['compositeIndexes']) {
            if (!Array.isArray(row) || !row.every((c) => typeof c === 'string')) {
              return { error: 'spec.compositeIndexes entries must be string[]' };
            }
            if (row.length > 0) indexes.push([...row]);
          }
          if (indexes.length > 0) next.compositeIndexes = indexes;
          else delete next.compositeIndexes;
        }
      }
      if (Object.keys(next).length > 0) target.spec = next;
      else delete target.spec;
      return {};
    }
    case 'cache_key': {
      const err = checkAllowed(['keyPattern', 'dataStructure', 'ttl', 'cachePattern', 'evictionSafe']);
      if (err !== undefined) return { error: err };
      const next: Partial<CacheKeySpec> = replaceSpec ? {} : { ...(target.spec ?? {}) };
      applyRemovals(next as Record<string, unknown>);
      for (const k of ['keyPattern', 'ttl'] as const) {
        if (specObj[k] !== undefined) {
          if (specObj[k] === null) delete next[k];
          else if (typeof specObj[k] !== 'string') return { error: `spec.${k} must be a string` };
          else if (specObj[k].trim() === '') delete next[k];
          else next[k] = specObj[k].trim();
        }
      }
      if (specObj['dataStructure'] !== undefined) {
        const v = specObj['dataStructure'];
        if (v === null || v === '') {
          delete next.dataStructure;
        } else if (typeof v === 'string' && VALID_CACHE_DATA_STRUCTURES.has(v)) {
          next.dataStructure = v as CacheDataStructure;
        } else {
          return {
            error: `spec.dataStructure "${String(v)}" is invalid; expected string | hash | zset | list | set | stream | bitmap`,
          };
        }
      }
      if (specObj['cachePattern'] !== undefined) {
        const v = specObj['cachePattern'];
        if (v === null || v === '') {
          delete next.cachePattern;
        } else if (typeof v === 'string' && VALID_CACHE_PATTERNS.has(v)) {
          next.cachePattern = v as CachePattern;
        } else {
          return {
            error: `spec.cachePattern "${String(v)}" is invalid; expected cache_aside | write_through | write_behind | distributed_lock | rate_limit`,
          };
        }
      }
      if (specObj['evictionSafe'] !== undefined) {
        if (specObj['evictionSafe'] === null) {
          delete next.evictionSafe;
        } else if (typeof specObj['evictionSafe'] !== 'boolean') {
          return { error: 'spec.evictionSafe must be a boolean' };
        } else {
          next.evictionSafe = specObj['evictionSafe'];
        }
      }
      if (Object.keys(next).length > 0) target.spec = next;
      else delete target.spec;
      return {};
    }
    case 'event_schema': {
      const err = checkAllowed(['topicName', 'format', 'partitionKey', 'idempotencyKey', 'dlqTopic', 'retention']);
      if (err !== undefined) return { error: err };
      const next: Partial<EventSchemaSpec> = replaceSpec ? {} : { ...(target.spec ?? {}) };
      applyRemovals(next as Record<string, unknown>);
      for (const k of ['topicName', 'partitionKey', 'idempotencyKey', 'dlqTopic', 'retention'] as const) {
        if (specObj[k] !== undefined) {
          if (specObj[k] === null) delete next[k];
          else if (typeof specObj[k] !== 'string') return { error: `spec.${k} must be a string` };
          else if (specObj[k].trim() === '') delete next[k];
          else next[k] = specObj[k].trim();
        }
      }
      if (specObj['format'] !== undefined) {
        const v = specObj['format'];
        if (v === null || v === '') {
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
      const next: Partial<ExternalSpec> = replaceSpec ? {} : { ...(target.spec ?? {}) };
      applyRemovals(next as Record<string, unknown>);
      for (const k of ['vendor', 'rateLimit'] as const) {
        if (specObj[k] !== undefined) {
          if (specObj[k] === null) delete next[k];
          else if (typeof specObj[k] !== 'string') return { error: `spec.${k} must be a string` };
          else if (specObj[k].trim() === '') delete next[k];
          else next[k] = specObj[k].trim();
        }
      }
      if (specObj['degradable'] !== undefined) {
        if (specObj['degradable'] === null) {
          delete next.degradable;
        } else if (typeof specObj['degradable'] !== 'boolean') {
          return { error: 'spec.degradable must be a boolean' };
        } else {
          next.degradable = specObj['degradable'];
        }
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
  if (id.startsWith('cand_ent_') || id.startsWith('cand_rel_') || id.startsWith('cand_mem_')) {
    const suggested = id.replace(/^cand_(?:ent|rel|mem)_/, '');
    return {
      action: 'created',
      entityId: id,
      error: `Entity.id "${id}" looks like a staging candidate ID; use canonical entity ID "${suggested}" (or call arch_review_candidates to accept the candidate).`,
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
  const replace = readOptionalBoolean(args, 'replace') ?? false;
  const replaceMembers = (readOptionalBoolean(args, 'replaceMembers') ?? false) || replace;
  const specRemovalsRaw = args['specRemovals'];
  if (
    specRemovalsRaw !== undefined &&
    (!Array.isArray(specRemovalsRaw) || !specRemovalsRaw.every((v) => typeof v === 'string'))
  ) {
    return { action, entityId: id, error: 'Argument "specRemovals" must be string[]' };
  }
  const specRemovals = Array.isArray(specRemovalsRaw)
    ? (specRemovalsRaw as string[]).map((s) => s.trim()).filter((s) => s !== '')
    : undefined;

  const parsedMembers = parseMembersInputStrict(args['members']);
  if (parsedMembers.error !== undefined) {
    return { action, entityId: id, error: parsedMembers.error };
  }

  const merged: Entity =
    !replace && existing !== undefined && existing.kind === kindRaw
      ? { ...structuredClone(existing), name }
      : createEmptyEntity(id, kindRaw, name);

  // 非 replace 模式下若切换了 kind，保留通用字段（parentId / summary / tech / tags / members / meta）避免静默丢失
  if (!replace && existing !== undefined && existing.kind !== kindRaw) {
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
    if (tech.length > 0) merged.tech = tech;
    else delete merged.tech;
  }
  if (tags !== undefined) {
    if (tags.length > 0) merged.tags = tags;
    else delete merged.tags;
  }
  if (parsedMembers.members !== undefined) {
    const nextMembers = mergeMembersById(merged.members, parsedMembers.members, replaceMembers);
    if (nextMembers.length > 0) merged.members = nextMembers;
    else delete merged.members;
  }

  const metaRes = parseMetaInputStrict(args['meta'], replace ? undefined : merged.meta);
  if (metaRes.error !== undefined) {
    return { action, entityId: id, error: metaRes.error };
  }
  if (metaRes.meta !== undefined) {
    if (Object.keys(metaRes.meta).length > 0) merged.meta = metaRes.meta;
    else delete merged.meta;
  }

  const specRes = applySpecToEntityStrict(merged, args['spec'], specRemovals, replace);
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
  if (args['category'] !== undefined) {
    if (category !== undefined && category !== '') flow.category = category;
  } else if (existing?.category !== undefined) {
    flow.category = existing.category;
  }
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
  } else if (existing?.criticality !== undefined) {
    flow.criticality = existing.criticality;
  }
  const trigger = readOptionalString(args, 'trigger')?.trim();
  if (args['trigger'] !== undefined) {
    if (trigger !== undefined && trigger !== '') flow.trigger = trigger;
  } else if (existing?.trigger !== undefined) {
    flow.trigger = existing.trigger;
  }
  const description = readOptionalString(args, 'description')?.trim();
  if (args['description'] !== undefined) {
    if (description !== undefined && description !== '') flow.description = description;
  } else if (existing?.description !== undefined) {
    flow.description = existing.description;
  }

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

function createUnrestrictedLegacyPolicy(readOnly: boolean): McpPolicyConfig {
  const base = createDefaultMcpPolicy();
  return {
    ...base,
    globalPermission: readOnly ? 'read_only' : 'full_access',
    runtime: {
      ...base.runtime,
      maskSensitiveFields: false,
      preferDryRunHint: false,
    },
  };
}

function maskMembersForPii(
  members: readonly EntityMember[] | undefined,
  shouldMask: boolean,
): EntityMember[] {
  if (members === undefined) return [];
  if (!shouldMask) return [...members];
  return members.map((m) => {
    if (m.sensitive !== true) return m;
    const masked: EntityMember = { ...m };
    if (masked.defaultValue !== undefined) {
      masked.defaultValue = '[REDACTED_PII]';
    }
    return masked;
  });
}

function maskEntityForPii(entity: Entity, shouldMask: boolean): Entity {
  if (!shouldMask || entity.members === undefined || entity.members.length === 0) {
    return entity;
  }
  const hasSensitive = entity.members.some((m) => m.sensitive === true);
  if (!hasSensitive) return entity;
  return {
    ...entity,
    members: maskMembersForPii(entity.members, true),
  };
}

function pickHighestPermission(levels: readonly McpPermissionLevel[]): McpPermissionLevel {
  const rank: Record<McpPermissionLevel, number> = {
    deny: 0,
    read_only: 1,
    safe_write: 2,
    full_access: 3,
  };
  let best: McpPermissionLevel = 'deny';
  for (const level of levels) {
    if (rank[level] > rank[best]) best = level;
  }
  return best;
}

export class ArchMcpServer {
  private readonly host: McpWorkspaceHost;
  private readonly readOnly: boolean;
  private readonly policyProvider: () => McpPolicyConfig;
  private readonly hasExplicitPolicy: boolean;
  private readonly transport: 'stdio' | 'http';
  private readonly onAudit: ((entry: McpAuditEntry) => void) | undefined;
  private readonly suppressAudit: boolean;

  constructor(host: McpWorkspaceHost, options: ArchMcpServerOptions = {}) {
    this.host = host;
    this.readOnly = options.readOnly === true;
    this.transport = options.transport ?? 'stdio';
    this.onAudit = options.onAudit;
    this.suppressAudit = options.suppressAudit === true;
    if (options.policyProvider !== undefined) {
      this.policyProvider = options.policyProvider;
      this.hasExplicitPolicy = true;
    } else if (options.policy !== undefined) {
      const staticPolicy = options.policy;
      this.policyProvider = () => staticPolicy;
      this.hasExplicitPolicy = true;
    } else {
      const legacy = createUnrestrictedLegacyPolicy(this.readOnly);
      this.policyProvider = () => legacy;
      this.hasExplicitPolicy = false;
    }
  }

  private getPolicy(): McpPolicyConfig {
    return this.policyProvider();
  }

  private getDefaultEffectiveAccess(policy: McpPolicyConfig): EffectiveProjectAccess {
    const desc = this.host.getCurrentProjectDescriptor?.() ?? null;
    if (desc !== null) {
      return resolveEffectiveProjectAccess(
        policy,
        { projectId: desc.id, rootDir: desc.rootDir },
        this.readOnly,
      );
    }
    // 多项目 Hub 模式（未绑定单工作区）：tools/list 按可见项目中最高可用权限放行，实际调用时按目标项目精确裁决
    const ruleLevels: McpPermissionLevel[] = [];
    for (const rule of Object.values(policy.projects)) {
      const eff = resolveEffectiveProjectAccess(
        policy,
        { projectId: rule.id, rootDir: rule.rootDir },
        this.readOnly,
      );
      if (eff.visible) ruleLevels.push(eff.permission);
    }
    if (policy.unknownProjectPolicy === 'inherit_global') {
      const fallback = resolveEffectiveProjectAccess(policy, {}, this.readOnly);
      if (fallback.visible) ruleLevels.push(fallback.permission);
    }
    if (ruleLevels.length === 0) {
      return resolveEffectiveProjectAccess(policy, {}, this.readOnly);
    }
    const highest = pickHighestPermission(ruleLevels);
    return {
      visible: highest !== 'deny',
      permission: highest,
      source: this.readOnly ? 'cli_readonly' : 'global_default',
    };
  }

  public getTools(): McpToolDefinition[] {
    if (!this.hasExplicitPolicy) {
      return buildToolDefinitions(this.readOnly);
    }
    const policy = this.getPolicy();
    const access = this.getDefaultEffectiveAccess(policy);
    return buildPolicyFilteredToolDefinitions(policy, access);
  }

  public getResources(): McpResourceDefinition[] {
    const policy = this.getPolicy();
    if (!policy.runtime.resourcesEnabled) return [];
    return RESOURCE_DEFINITIONS;
  }

  private emitAudit(entry: McpAuditEntry): void {
    if (this.suppressAudit || this.onAudit === undefined) return;
    try {
      this.onAudit(entry);
    } catch {
      // 审计写入失败绝不阻断 MCP 正常响应
    }
  }

  private enforceResponseSizeLimit(
    result: McpToolCallResult,
    maxChars: number,
  ): McpToolCallResult {
    if (maxChars <= 0) return result;
    const first = result.content[0];
    if (first === undefined || first.text.length <= maxChars) return result;
    const truncated = `${first.text.slice(0, maxChars)}\n\n... [Truncated by MCP runtime.maxResponseChars=${maxChars}. Use narrower filters or specific entityId/viewId.]`;
    return {
      ...result,
      content: [{ type: 'text', text: truncated }],
    };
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

    const policy = this.getPolicy();

    try {
      switch (req.method) {
        case 'initialize': {
          if (isNotification) return null;
          const capabilities: Record<string, unknown> = {
            tools: {},
          };
          if (policy.runtime.resourcesEnabled) {
            capabilities['resources'] = {};
          }
          if (policy.runtime.promptsEnabled) {
            capabilities['prompts'] = {};
          }
          return makeSuccessResponse(responseId, {
            protocolVersion: MCP_PROTOCOL_VERSION,
            capabilities,
            serverInfo: {
              name: MCP_SERVER_NAME,
              version: MCP_SERVER_VERSION,
            },
            instructions: buildMcpServerInstructions(policy.runtime.defaultModelingDepth),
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
          if (!policy.runtime.resourcesEnabled) {
            return makeSuccessResponse(responseId, { resources: [] });
          }
          const access = this.getDefaultEffectiveAccess(policy);
          if (!access.visible || access.permission === 'deny') {
            return makeSuccessResponse(responseId, { resources: [] });
          }
          const resources = await this.listDynamicResources();
          return makeSuccessResponse(responseId, {
            resources,
          });
        }

        case 'resources/read': {
          if (isNotification) return null;
          if (!policy.runtime.resourcesEnabled) {
            return makeErrorResponse(
              responseId,
              JSON_RPC_ERROR.INVALID_REQUEST,
              'MCP resources are disabled in runtime configuration.',
            );
          }
          const access = this.getDefaultEffectiveAccess(policy);
          if (!access.visible || access.permission === 'deny') {
            return makeErrorResponse(
              responseId,
              JSON_RPC_ERROR.INVALID_REQUEST,
              'Access to workspace resources is denied by MCP Permission Management.',
            );
          }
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

        case 'prompts/list': {
          if (isNotification) return null;
          if (!policy.runtime.promptsEnabled) {
            return makeSuccessResponse(responseId, { prompts: [] });
          }
          return makeSuccessResponse(responseId, {
            prompts: MCP_PROMPTS_DEFINITIONS,
          });
        }

        case 'prompts/get': {
          if (isNotification) return null;
          if (!policy.runtime.promptsEnabled) {
            return makeErrorResponse(
              responseId,
              JSON_RPC_ERROR.INVALID_REQUEST,
              'MCP prompts are disabled in runtime configuration.',
            );
          }
          const params = req.params ?? {};
          const promptName = typeof params['name'] === 'string' ? params['name'] : '';
          if (promptName === '') {
            return makeErrorResponse(
              responseId,
              JSON_RPC_ERROR.INVALID_PARAMS,
              'Missing required parameter: name',
            );
          }
          const rawPromptArgs = isPlainObject(params['arguments']) ? params['arguments'] : {};
          const stringArgs: Record<string, string> = {};
          for (const [k, v] of Object.entries(rawPromptArgs)) {
            if (typeof v === 'string') stringArgs[k] = v;
          }
          const rendered = renderBuiltinPrompt(promptName, stringArgs, {
            defaultDepth: policy.runtime.defaultModelingDepth,
          });
          if (rendered === null) {
            return makeErrorResponse(
              responseId,
              JSON_RPC_ERROR.INVALID_PARAMS,
              `Unknown prompt: ${promptName}`,
            );
          }
          return makeSuccessResponse(responseId, rendered);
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

  private buildSummaryObject(
    ctx: LoadedWorkspaceContext,
    depthOverride?: ArchitectureModelingDepth,
  ): Record<string, unknown> {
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

    const ruleReport = evaluateArchitectureRules(ctx.workspace);
    const activeDepth = depthOverride ?? this.getPolicy().runtime.defaultModelingDepth;
    const completeness = analyzeArchitectureCompleteness(ctx.workspace, { depth: activeDepth });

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
        rules: ruleReport.ruleCount,
        views: views.length,
        byEntityKind: entityCountsByKind,
      },
      completeness,
      overlays: Object.keys(ctx.workspace.model.overlays ?? {}).sort(compareAscii),
      views,
      flows,
      rules: {
        ruleCount: ruleReport.ruleCount,
        enabledRuleCount: ruleReport.enabledRuleCount,
        errorCount: ruleReport.errorCount,
        warningCount: ruleReport.warningCount,
        passed: ruleReport.passed,
      },
      lint: {
        errorCount: ctx.report.errors.length,
        warningCount: ctx.report.warnings.length,
        errors: ctx.report.errors,
        warnings: ctx.report.warnings,
      },
    };
  }

  private async listDynamicResources(): Promise<McpResourceDefinition[]> {
    const base = [...RESOURCE_DEFINITIONS];
    try {
      const ctx = await this.loadContext();
      for (const envId of Object.keys(ctx.workspace.model.overlays ?? {}).sort(compareAscii)) {
        const overlay = ctx.workspace.model.overlays?.[envId];
        base.push({
          uri: `arch://model/overlays/${envId}.yaml`,
          name: `Environment Overlay: ${overlay?.name ?? envId} (model/overlays/${envId}.yaml)`,
          description: overlay?.description ?? `Environment/deployment overlay "${envId}".`,
          mimeType: 'text/yaml',
        });
      }
      for (const viewId of Object.keys(ctx.workspace.views).sort(compareAscii)) {
        const view = ctx.workspace.views[viewId];
        base.push({
          uri: `arch://views/${viewId}.view.yaml`,
          name: `Canvas View: ${view?.name ?? viewId} (views/${viewId}.view.yaml)`,
          description: `Pure projection layout document (${view?.kind ?? 'architecture'}) for view "${viewId}".`,
          mimeType: 'text/yaml',
        });
      }
    } catch {
      // fallback to static resource catalog if workspace fails to load
    }
    return base;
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
      'arch://rules.yaml': WORKSPACE_FILE_PATHS.RULES,
      'arch://staging/candidates.yaml': WORKSPACE_FILE_PATHS.STAGING_CANDIDATES,
    };

    let relPath = uriToPath[uri];
    if (relPath === undefined) {
      const overlayMatch = /^arch:\/\/model\/overlays\/([a-z][a-z0-9_-]{1,63})\.yaml$/.exec(uri);
      if (overlayMatch !== null && overlayMatch[1] !== undefined) {
        const envId = overlayMatch[1];
        if (ctx.workspace.model.overlays?.[envId] === undefined && ctx.rawFiles[WORKSPACE_FILE_PATHS.overlayPath(envId)] === undefined) {
          return null;
        }
        relPath = WORKSPACE_FILE_PATHS.overlayPath(envId);
      }
    }
    if (relPath === undefined) {
      const viewMatch = /^arch:\/\/views\/([a-z][a-z0-9_-]{1,63})\.view\.yaml$/.exec(uri);
      if (viewMatch !== null && viewMatch[1] !== undefined) {
        const viewId = viewMatch[1];
        if (ctx.workspace.views[viewId] === undefined && ctx.rawFiles[WORKSPACE_FILE_PATHS.viewPath(viewId)] === undefined) {
          return null;
        }
        relPath = WORKSPACE_FILE_PATHS.viewPath(viewId);
      }
    }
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
    const startedAt = Date.now();
    const policy = this.getPolicy();
    const toolMeta = getToolMeta(toolName);
    const allToolDefs = buildToolDefinitions(false);
    const toolDef = allToolDefs.find((t) => t.name === toolName);

    let projectDesc: McpProjectDescriptor | null =
      this.host.getCurrentProjectDescriptor?.() ?? null;
    let targetHost: McpWorkspaceHost = this.host;

    const recordAudit = (
      status: 'ok' | 'error' | 'denied',
      detail?: { summary?: string; error?: string },
    ): void => {
      const entry: McpAuditEntry = {
        ts: Date.now(),
        transport: this.transport,
        projectId: projectDesc?.id ?? null,
        projectName: projectDesc?.name ?? null,
        tool: toolName,
        risk: toolMeta?.risk ?? 'unknown',
        status,
        durationMs: Math.max(0, Date.now() - startedAt),
      };
      if (detail?.summary !== undefined) entry.summary = detail.summary;
      if (detail?.error !== undefined) entry.error = detail.error;
      this.emitAudit(entry);
    };

    if (toolDef === undefined) {
      const errMsg = `Unknown tool: ${toolName}`;
      recordAudit('error', { error: errMsg });
      return makeToolJsonResult({ error: errMsg }, true);
    }

    // 统一运行时入参白名单校验：凡传入工具未声明的未知字段立即报错，绝不静默丢弃
    if (toolDef.inputSchema.additionalProperties === false) {
      const allowed = new Set(Object.keys(toolDef.inputSchema.properties));
      const unknown = findUnknownKeys(args, allowed);
      if (unknown.length > 0) {
        const errMsg = `Unknown argument(s) for ${toolName}: ${unknown.join(', ')}. Allowed: ${Array.from(allowed).sort(compareAscii).join(', ')}`;
        recordAudit('error', { error: errMsg });
        return makeToolJsonResult({ error: errMsg }, true);
      }
    }

    // 解析多项目 Hub 模式下的可选 `project` 参数
    const projectSelector = readOptionalString(args, 'project')?.trim();
    if (
      projectSelector !== undefined &&
      projectSelector !== '' &&
      toolMeta?.globalScope !== true
    ) {
      if (this.host.resolveProjectHost === undefined) {
        const errMsg = `Multi-project selector "project=${projectSelector}" is not supported by this single-workspace host.`;
        recordAudit('error', { error: errMsg });
        return makeToolJsonResult({ error: errMsg }, true);
      }
      const resolved = await this.host.resolveProjectHost(projectSelector);
      if (resolved === null) {
        const errMsg = `Project not found or unavailable: "${projectSelector}". Call arch_list_projects to inspect authorized projects.`;
        recordAudit('denied', { error: errMsg });
        return makeToolJsonResult({ error: errMsg }, true);
      }
      projectDesc = resolved.project;
      targetHost = resolved.host;
    }

    // 统一策略与权限裁决（同时兼容传统 --readonly 标志）
    const effectiveAccess =
      toolMeta?.globalScope === true
        ? this.getDefaultEffectiveAccess(policy)
        : resolveEffectiveProjectAccess(
            policy,
            {
              projectId: projectDesc?.id ?? null,
              rootDir: projectDesc?.rootDir ?? null,
            },
            this.readOnly,
          );

    const decision = evaluateToolAccess(policy, toolName, effectiveAccess);
    if (!decision.allowed) {
      const reason =
        decision.reason ??
        (this.readOnly
          ? `Tool "${toolName}" is disabled in --readonly mode.`
          : `Tool "${toolName}" is denied by MCP policy.`);
      recordAudit('denied', { error: reason });
      return makeToolJsonResult(
        {
          error: reason,
          code: 'MCP_POLICY_DENIED',
          blockedBy: decision.blockedBy ?? 'permission_level',
          effectivePermission: effectiveAccess.permission,
        },
        true,
      );
    }

    // 剥离公共路由参数 `project`，避免干扰内部严格参数白名单检查
    const cleanArgs: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(args)) {
      if (k === 'project') continue;
      cleanArgs[k] = v;
    }

    let result: McpToolCallResult;
    try {
      if (targetHost !== this.host) {
        const scopedServer = new ArchMcpServer(targetHost, {
          readOnly: effectiveAccess.permission === 'read_only' || this.readOnly,
          policy,
          transport: this.transport,
          suppressAudit: true,
        });
        result = await scopedServer.dispatchToolDirect(toolName, cleanArgs);
      } else {
        result = await this.dispatchToolDirect(toolName, cleanArgs);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      recordAudit('error', { error: msg });
      return makeToolJsonResult({ error: msg }, true);
    }

    const bounded = this.enforceResponseSizeLimit(
      result,
      policy.runtime.maxResponseChars,
    );
    if (bounded.isError === true) {
      let errSummary = 'Tool returned error';
      try {
        const parsed = JSON.parse(bounded.content[0]?.text ?? '{}') as Record<string, unknown>;
        if (typeof parsed['error'] === 'string') errSummary = parsed['error'].slice(0, 200);
      } catch {
        // ignore
      }
      recordAudit('error', { error: errSummary });
    } else {
      recordAudit('ok', {
        summary:
          projectDesc !== null
            ? `${toolName} @ ${projectDesc.name}`
            : toolName,
      });
    }
    return bounded;
  }

  private async dispatchToolDirect(
    toolName: string,
    args: Record<string, unknown>,
  ): Promise<McpToolCallResult> {
    switch (toolName) {
      case 'arch_list_projects':
        return this.toolListProjects(args);
      case 'arch_init':
        return this.toolInitWorkspace(args);
      case 'arch_list_views':
        return this.toolListViews(args);
      case 'arch_get_summary':
        return this.toolGetSummary(args);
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
      case 'arch_export_diagram':
        return this.toolExportDiagram(args);
      case 'arch_pre_change_brief':
        return this.toolPreChangeBrief(args);
      case 'arch_check_rules':
        return this.toolCheckRules(args);
      case 'arch_get_semantic_diff':
        return this.toolGetSemanticDiff(args);
      case 'arch_upsert_entity':
        return this.toolUpsertEntity(args);
      case 'arch_upsert_relation':
        return this.toolUpsertRelation(args);
      case 'arch_upsert_flow':
        return this.toolUpsertFlow(args);
      case 'arch_upsert_adr':
        return this.toolUpsertAdr(args);
      case 'arch_upsert_rule':
        return this.toolUpsertRule(args);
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
      case 'arch_delete_entity':
        return this.toolDeleteEntity(args);
      case 'arch_delete_relation':
        return this.toolDeleteRelation(args);
      case 'arch_heal_workspace':
        return this.toolHealWorkspace(args);
      default:
        return makeToolJsonResult(
          { error: `Unknown tool: ${toolName}` },
          true,
        );
    }
  }

  private async toolGetSummary(args: Record<string, unknown>): Promise<McpToolCallResult> {
    const depthRaw = readOptionalString(args, 'depth')?.trim();
    if (
      depthRaw !== undefined &&
      depthRaw !== '' &&
      depthRaw !== 'compact' &&
      depthRaw !== 'standard' &&
      depthRaw !== 'detailed'
    ) {
      return makeToolJsonResult(
        { error: `Invalid depth "${depthRaw}"; expected compact | standard | detailed` },
        true,
      );
    }
    const ctx = await this.loadContext();
    const depth =
      depthRaw === 'compact' || depthRaw === 'standard' || depthRaw === 'detailed'
        ? depthRaw
        : undefined;
    return makeToolJsonResult(this.buildSummaryObject(ctx, depth));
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
          record['members'] = maskMembersForPii(
            ent.members,
            this.getPolicy().runtime.maskSensitiveFields,
          );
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

    const shouldMaskPii = this.getPolicy().runtime.maskSensitiveFields;
    return makeToolJsonResult({
      entity: maskEntityForPii(entity, shouldMaskPii),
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
      svgModeRaw !== 'mermaid' &&
      svgModeRaw !== 'none'
    ) {
      return makeToolJsonResult(
        { error: `Invalid svgMode "${svgModeRaw}"; expected files | inline_data_uri | mermaid | none` },
        true,
      );
    }
    const flowAssetNamingRaw = readOptionalString(args, 'flowAssetNaming')?.trim();
    if (
      flowAssetNamingRaw !== undefined &&
      flowAssetNamingRaw !== '' &&
      flowAssetNamingRaw !== 'flow' &&
      flowAssetNamingRaw !== 'seq_view'
    ) {
      return makeToolJsonResult(
        { error: `Invalid flowAssetNaming "${flowAssetNamingRaw}"; expected flow | seq_view` },
        true,
      );
    }
    const title = readOptionalString(args, 'title')?.trim();
    const envRaw = readOptionalString(args, 'env')?.trim();
    const outDirRaw = readOptionalString(args, 'outDir')?.trim();
    const svgDirRaw = readOptionalString(args, 'svgDir')?.trim();
    const includeHtml = readOptionalBoolean(args, 'includeHtml') ?? false;
    const includeSvgAssets = readOptionalBoolean(args, 'includeSvgAssets') ?? false;
    const includeMarkdown = readOptionalBoolean(args, 'includeMarkdown') ?? (outDirRaw === undefined || outDirRaw === '');

    if (outDirRaw !== undefined && outDirRaw !== '') {
      if (this.readOnly) {
        return makeToolJsonResult(
          { error: 'MCP server is running in --readonly mode; writing exported RFC files to outDir is disabled.' },
          true,
        );
      }
      if (this.host.writeRepoFile === undefined) {
        return makeToolJsonResult(
          { error: 'Current MCP host does not support writing exported files to outDir.' },
          true,
        );
      }
    }

    const ctx = await this.loadContext();
    let targetWs = ctx.workspace;
    if (envRaw !== undefined && envRaw !== '') {
      if (ctx.workspace.model.overlays?.[envRaw] === undefined) {
        return makeToolJsonResult(
          {
            error: `Environment overlay not found: ${envRaw}`,
            availableOverlays: Object.keys(ctx.workspace.model.overlays ?? {}).sort(compareAscii),
          },
          true,
        );
      }
      targetWs = {
        ...ctx.workspace,
        model: applyEnvironmentOverlayToModel(ctx.workspace.model, envRaw),
      };
    }

    const effectiveTheme: 'light' | 'dark' = (themeRaw as 'light' | 'dark' | undefined) ?? 'light';
    const effectiveSvgMode: RfcSvgMode = (svgModeRaw as RfcSvgMode | undefined) ?? 'files';
    const effectiveSvgDir = (svgDirRaw?.replace(/^\/+|\/+$/g, '') || 'assets');
    const effectiveFlowNaming: RfcFlowAssetNaming =
      (flowAssetNamingRaw as RfcFlowAssetNaming | undefined) ?? 'flow';

    const bundle = generateArchitectureRfcBundle(targetWs, {
      theme: effectiveTheme,
      svgMode: effectiveSvgMode,
      svgDir: effectiveSvgDir,
      flowAssetNaming: effectiveFlowNaming,
      ...(title !== undefined && title !== '' ? { title } : {}),
    });

    const writtenFiles: Array<{ path: string; kind: 'markdown' | 'html' | 'asset'; bytes: number }> = [];
    if (outDirRaw !== undefined && outDirRaw !== '' && this.host.writeRepoFile !== undefined) {
      const cleanOutDir = outDirRaw.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
      const mdRes = await this.host.writeRepoFile(`${cleanOutDir}/ARCHITECTURE.md`, bundle.markdown);
      writtenFiles.push({ path: mdRes.relativePath, kind: 'markdown', bytes: mdRes.bytes });
      if (includeHtml) {
        const htmlRes = await this.host.writeRepoFile(`${cleanOutDir}/ARCHITECTURE.html`, bundle.html);
        writtenFiles.push({ path: htmlRes.relativePath, kind: 'html', bytes: htmlRes.bytes });
      }
      if (effectiveSvgMode === 'files') {
        for (const relAssetPath of Object.keys(bundle.assets).sort(compareAscii)) {
          const svgContent = bundle.assets[relAssetPath];
          if (svgContent === undefined) continue;
          const assetRes = await this.host.writeRepoFile(`${cleanOutDir}/${relAssetPath}`, svgContent);
          writtenFiles.push({ path: assetRes.relativePath, kind: 'asset', bytes: assetRes.bytes });
        }
      }
    }

    const assetsMaterialized =
      effectiveSvgMode !== 'files' ||
      includeSvgAssets ||
      (outDirRaw !== undefined && outDirRaw !== '');

    const missingAssets = assetsMaterialized
      ? []
      : bundle.assetManifest.map((item) => ({
          assetPath: item.assetPath,
          sourceKind: item.sourceKind,
          sourceId: item.sourceId,
          ...(item.viewId !== undefined ? { viewId: item.viewId } : {}),
          suggestedToolCall: {
            tool: 'arch_export_diagram',
            arguments: {
              ...(item.sourceKind === 'view' ? { viewId: item.sourceId } : { flowId: item.sourceId }),
              format: 'svg',
              theme: item.theme,
              outDir: effectiveSvgDir,
            },
          },
        }));

    return makeToolJsonResult({
      envOverlayId: envRaw !== undefined && envRaw !== '' ? envRaw : null,
      svgMode: effectiveSvgMode,
      flowAssetNaming: effectiveFlowNaming,
      stats: bundle.stats,
      assetPaths: Object.keys(bundle.assets).sort(compareAscii),
      missingAssets,
      ...(writtenFiles.length > 0 ? { outDir: outDirRaw, writtenFiles } : {}),
      ...(includeMarkdown ? { markdown: bundle.markdown } : {}),
      ...(includeHtml && (outDirRaw === undefined || outDirRaw === '') ? { html: bundle.html } : {}),
      ...(includeSvgAssets ? { assets: bundle.assets } : {}),
    });
  }

  private async toolPreChangeBrief(args: Record<string, unknown>): Promise<McpToolCallResult> {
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
    const envRaw = readOptionalString(args, 'env')?.trim();
    const includeMarkdown = readOptionalBoolean(args, 'includeMarkdown') ?? true;

    const ctx = await this.loadContext();
    if (
      envRaw !== undefined &&
      envRaw !== '' &&
      ctx.workspace.model.overlays?.[envRaw] === undefined
    ) {
      return makeToolJsonResult(
        {
          error: `Environment overlay not found: ${envRaw}`,
          availableOverlays: Object.keys(ctx.workspace.model.overlays ?? {}).sort(compareAscii),
        },
        true,
      );
    }

    const brief = buildPreChangeBrief(ctx.workspace, entityId, {
      ...(maxDepthRaw !== undefined ? { maxDepth: maxDepthRaw } : {}),
      ...(dirRaw !== undefined ? { direction: dirRaw as ImpactDirection } : {}),
      ...(envRaw !== undefined && envRaw !== '' ? { envOverlayId: envRaw } : {}),
    });
    if (brief === null) {
      return makeToolJsonResult(
        {
          error: `Entity not found: ${entityId}`,
          availableEntityIds: Object.keys(ctx.workspace.model.entities).sort(compareAscii),
        },
        true,
      );
    }

    const { briefMarkdown, ...structured } = brief;
    return makeToolJsonResult({
      ...structured,
      ...(includeMarkdown ? { markdown: briefMarkdown } : {}),
    });
  }

  private async toolCheckRules(args: Record<string, unknown>): Promise<McpToolCallResult> {
    const envRaw = readOptionalString(args, 'env')?.trim();
    const includePresets = readOptionalBoolean(args, 'includePresets') ?? false;
    const includeMarkdown = readOptionalBoolean(args, 'includeMarkdown') ?? false;

    const ctx = await this.loadContext();
    if (
      envRaw !== undefined &&
      envRaw !== '' &&
      ctx.workspace.model.overlays?.[envRaw] === undefined
    ) {
      return makeToolJsonResult(
        {
          error: `Environment overlay not found: ${envRaw}`,
          availableOverlays: Object.keys(ctx.workspace.model.overlays ?? {}).sort(compareAscii),
        },
        true,
      );
    }

    const report = evaluateArchitectureRules(ctx.workspace, {
      ...(envRaw !== undefined && envRaw !== '' ? { envOverlayId: envRaw } : {}),
    });

    return makeToolJsonResult({
      envOverlayId: envRaw !== undefined && envRaw !== '' ? envRaw : null,
      rulesPath: WORKSPACE_FILE_PATHS.RULES,
      ...report,
      ...(includeMarkdown ? { markdown: formatFitnessReportMarkdown(report) } : {}),
      ...(includePresets ? { presets: BUILTIN_ARCHITECTURE_RULE_PRESETS } : {}),
    });
  }

  private async toolUpsertRule(args: Record<string, unknown>): Promise<McpToolCallResult> {
    if (this.readOnly) {
      return makeToolJsonResult(
        { error: 'MCP server is running in --readonly mode; write tools are disabled.' },
        true,
      );
    }

    const ctx = await this.loadContext();
    if (ctx.report.hasHardErrors) {
      return makeToolJsonResult(
        {
          error:
            'Write blocked: existing workspace contains Hard Validation Errors; fix corrupted files before editing rules.yaml.',
          lint: ctx.report,
        },
        true,
      );
    }

    const loadPresets = readOptionalBoolean(args, 'loadPresets') ?? false;
    const del = readOptionalBoolean(args, 'delete') ?? false;
    const dryRun = readOptionalBoolean(args, 'dryRun') ?? false;
    const id = readOptionalString(args, 'id')?.trim() ?? '';

    const currentRules: ArchitectureRule[] = structuredClone(ctx.workspace.rules ?? []);
    let action: 'created' | 'updated' | 'deleted' | 'presets_loaded' = 'created';
    let targetRuleId: string | null = id !== '' ? id : null;

    if (loadPresets) {
      const existingIds = new Set(currentRules.map((r) => r.id));
      let added = 0;
      for (const preset of BUILTIN_ARCHITECTURE_RULE_PRESETS) {
        if (!existingIds.has(preset.id)) {
          currentRules.push(structuredClone(preset));
          existingIds.add(preset.id);
          added += 1;
        }
      }
      action = 'presets_loaded';
      targetRuleId = added > 0 ? BUILTIN_ARCHITECTURE_RULE_PRESETS.map((p) => p.id).join(',') : null;
    } else if (del) {
      if (id === '') {
        return makeToolJsonResult({ error: 'id is required when delete: true' }, true);
      }
      const idx = currentRules.findIndex((r) => r.id === id);
      if (idx === -1) {
        return makeToolJsonResult({ error: `Rule not found: ${id}` }, true);
      }
      currentRules.splice(idx, 1);
      action = 'deleted';
    } else {
      if (!ID_PATTERN.test(id)) {
        return makeToolJsonResult(
          { error: `Invalid rule id "${id}": must match ^[a-z][a-z0-9_-]{1,63}$` },
          true,
        );
      }
      const name = readOptionalString(args, 'name')?.trim() ?? '';
      if (name === '') {
        return makeToolJsonResult({ error: 'name is required when creating or updating a rule' }, true);
      }
      const kind = readOptionalString(args, 'kind')?.trim() ?? '';
      const severity = readOptionalString(args, 'severity')?.trim() ?? 'warning';
      // 通过标准规则 YAML 解析器严格校验全部字段与枚举
      const candidateYaml = serializeArchitectureRulesYaml([
        {
          ...(args as unknown as ArchitectureRule),
          id,
          name,
          kind: kind as ArchitectureRule['kind'],
          severity: severity as ArchitectureRule['severity'],
        },
      ]);
      const parseDiags: DiagnosticItem[] = [];
      const validated = parseArchitectureRulesYaml(candidateYaml, parseDiags, WORKSPACE_FILE_PATHS.RULES);
      if (parseDiags.some((d) => d.severity === 'error') || validated.length !== 1 || validated[0] === undefined) {
        return makeToolJsonResult(
          {
            error:
              parseDiags.map((d) => d.message).join('; ') ||
              'Invalid architecture rule specification',
            diagnostics: parseDiags,
          },
          true,
        );
      }
      const normalizedRule = validated[0];
      const existingIdx = currentRules.findIndex((r) => r.id === id);
      if (existingIdx >= 0) {
        currentRules[existingIdx] = normalizedRule;
        action = 'updated';
      } else {
        currentRules.push(normalizedRule);
        action = 'created';
      }
    }

    const nextWorkspace: WorkspaceState = {
      ...ctx.workspace,
      ...(currentRules.length > 0 ? { rules: currentRules } : {}),
    };
    if (currentRules.length === 0) {
      delete nextWorkspace.rules;
    }

    const prevText = ctx.rawFiles[WORKSPACE_FILE_PATHS.RULES] ?? '';
    const nextText =
      currentRules.length > 0
        ? serializeArchitectureRulesYaml(currentRules, nextWorkspace.config.schemaVersion)
        : '';

    const writtenFiles: string[] = [];
    const deletedFiles: string[] = [];
    const diffs: Record<string, string[]> = {};
    if (nextText !== prevText) {
      diffs[WORKSPACE_FILE_PATHS.RULES] = buildUnifiedDiffSnippet(prevText, nextText);
      if (currentRules.length > 0) {
        writtenFiles.push(WORKSPACE_FILE_PATHS.RULES);
        if (!dryRun) {
          await this.host.writeWorkspaceFileAtomic(WORKSPACE_FILE_PATHS.RULES, nextText);
        }
      } else {
        deletedFiles.push(WORKSPACE_FILE_PATHS.RULES);
        if (!dryRun && this.host.deleteWorkspaceFile !== undefined) {
          await this.host.deleteWorkspaceFile(WORKSPACE_FILE_PATHS.RULES);
        }
      }
    }

    const evaluation = evaluateArchitectureRules(nextWorkspace);
    return makeToolJsonResult({
      action,
      ruleId: targetRuleId,
      dryRun,
      writtenFiles,
      deletedFiles,
      diffs,
      evaluation,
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

    const depthRaw = readOptionalString(args, 'depth')?.trim();
    if (
      depthRaw !== undefined &&
      depthRaw !== '' &&
      depthRaw !== 'compact' &&
      depthRaw !== 'standard' &&
      depthRaw !== 'detailed'
    ) {
      return makeToolJsonResult(
        { error: `Invalid depth "${depthRaw}"; expected compact | standard | detailed` },
        true,
      );
    }
    const activeDepth: ArchitectureModelingDepth =
      depthRaw === 'compact' || depthRaw === 'standard' || depthRaw === 'detailed'
        ? depthRaw
        : this.getPolicy().runtime.defaultModelingDepth;

    const completeness = analyzeArchitectureCompleteness(ctx.workspace, { depth: activeDepth });
    const maxLineLength = readOptionalNumber(args, 'maxLineLength');
    const textHealth = checkWorkspaceTextHealth(
      ctx.rawFiles,
      maxLineLength !== undefined ? { maxLineLength } : undefined,
    );
    const textHealthWarnings: DiagnosticItem[] = textHealth.issues.map((issue) => ({
      code: issue.code,
      severity: 'warning',
      message: issue.message,
      filePath: issue.filePath,
    }));
    const mergedWarnings = [...ctx.report.warnings, ...textHealthWarnings];

    return makeToolJsonResult({
      lint: {
        ok: ctx.report.errors.length === 0,
        errorCount: ctx.report.errors.length,
        warningCount: mergedWarnings.length,
        errors: ctx.report.errors,
        warnings: mergedWarnings,
      },
      textHealth,
      drift: driftReport,
      completeness,
    });
  }

  private async toolLintCanvas(args: Record<string, unknown>): Promise<McpToolCallResult> {
    const ctx = await this.loadContext();
    const viewId = readOptionalString(args, 'viewId')?.trim();
    const lodRaw = readOptionalString(args, 'lod')?.trim();
    const maxSeqLifelines = readOptionalNumber(args, 'maxSeqLifelines');
    const maxSeqWidth = readOptionalNumber(args, 'maxSeqWidth');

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

    const opts: {
      viewId?: string;
      lod?: 'macro' | 'standard' | 'detail';
      maxSeqLifelines?: number;
      maxSeqWidth?: number;
    } = {};
    if (viewId !== undefined && viewId !== '') opts.viewId = viewId;
    if (lodRaw === 'macro' || lodRaw === 'standard' || lodRaw === 'detail') opts.lod = lodRaw;
    if (maxSeqLifelines !== undefined && Number.isFinite(maxSeqLifelines) && maxSeqLifelines >= 2) {
      opts.maxSeqLifelines = Math.round(maxSeqLifelines);
    }
    if (maxSeqWidth !== undefined && Number.isFinite(maxSeqWidth) && maxSeqWidth >= 600) {
      opts.maxSeqWidth = Math.round(maxSeqWidth);
    }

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
    const strategyRaw = readOptionalString(args, 'strategy')?.trim();
    const lodRaw = readOptionalString(args, 'lod')?.trim();
    const populateMissing = readOptionalBoolean(args, 'populateMissing') ?? false;
    const keepPinned = readOptionalBoolean(args, 'keepPinned') ?? false;
    const resetWaypoints = readOptionalBoolean(args, 'resetWaypoints') ?? true;
    const autoFoldLifelines = readOptionalBoolean(args, 'autoFoldLifelines');
    const maxSeqLifelines = readOptionalNumber(args, 'maxSeqLifelines');
    const maxSeqWidth = readOptionalNumber(args, 'maxSeqWidth');
    const dryRun = readOptionalBoolean(args, 'dryRun') ?? false;

    if (dirRaw !== undefined && dirRaw !== 'LR' && dirRaw !== 'TB') {
      return makeToolJsonResult({ error: `Invalid direction "${dirRaw}"; expected LR | TB` }, true);
    }
    const validStrategies = new Set<LayoutStrategy>([
      'auto',
      'layered',
      'architectural',
      'semantic',
      'compact_bfs',
      'topo',
      'cluster',
      'compact',
    ]);
    if (
      strategyRaw !== undefined &&
      strategyRaw !== '' &&
      !validStrategies.has(strategyRaw as LayoutStrategy)
    ) {
      return makeToolJsonResult(
        {
          error: `Invalid strategy "${strategyRaw}"; expected auto | layered | architectural | semantic | compact_bfs | topo | cluster | compact`,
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
    const strategy: LayoutStrategy =
      strategyRaw !== undefined && strategyRaw !== ''
        ? (strategyRaw as LayoutStrategy)
        : 'auto';
    const effectiveMaxSeqLifelines =
      maxSeqLifelines !== undefined && Number.isFinite(maxSeqLifelines) && maxSeqLifelines >= 2
        ? Math.round(maxSeqLifelines)
        : ctx.workspace.config.preferences.maxSeqLifelines;
    const effectiveMaxSeqWidth =
      maxSeqWidth !== undefined && Number.isFinite(maxSeqWidth) && maxSeqWidth >= 600
        ? Math.round(maxSeqWidth)
        : ctx.workspace.config.preferences.maxSeqWidth;

    const nextWorkspace = structuredClone(ctx.workspace);
    const summaries: Array<{
      viewId: string;
      viewKind: string;
      strategy: LayoutStrategy;
      movedCount: number;
      addedCount: number;
      layerCount: number;
      clusterCount?: number;
      beforeWarnings: number;
      afterWarnings: number;
      beforeOverlaps: number;
      afterOverlaps: number;
      beforePenetrations: number;
      afterPenetrations: number;
      lifelineOrder?: string[];
      foldedLifelineGroups?: Array<{ id: string; label: string; entityIds: string[] }>;
      beforeBackwardMessages?: number;
      afterBackwardMessages?: number;
      beforeFragmentedDomains?: number;
      afterFragmentedDomains?: number;
    }> = [];

    for (const vid of targetViewIds) {
      const prevView = nextWorkspace.views[vid];
      if (prevView === undefined) continue;
      const effectiveLod =
        lodRaw === 'macro' || lodRaw === 'standard' || lodRaw === 'detail'
          ? lodRaw
          : prevView.displayMode !== undefined
            ? resolveViewLayoutLod(prevView)
            : prevView.kind === 'er'
              ? 'detail'
              : 'standard';

      const lintOpts = {
        viewId: vid,
        lod: effectiveLod,
        ...(effectiveMaxSeqLifelines !== undefined ? { maxSeqLifelines: effectiveMaxSeqLifelines } : {}),
        ...(effectiveMaxSeqWidth !== undefined ? { maxSeqWidth: effectiveMaxSeqWidth } : {}),
      };
      const beforeLint = lintWorkspaceCanvas(nextWorkspace, lintOpts);
      const laidOut = computeAutoLayout(nextWorkspace.model, prevView, {
        direction,
        strategy,
        lod: effectiveLod,
        gridSize: nextWorkspace.config.preferences.gridSize,
        populateMissing,
        keepPinned,
        resetWaypoints,
        ...(effectiveMaxSeqLifelines !== undefined ? { maxSeqLifelines: effectiveMaxSeqLifelines } : {}),
        ...(autoFoldLifelines !== undefined ? { autoFoldLifelines } : {}),
      });
      nextWorkspace.views[vid] = laidOut.view;
      const afterLint = lintWorkspaceCanvas(nextWorkspace, lintOpts);

      const bView = beforeLint.views[0];
      const aView = afterLint.views[0];
      const summaryEntry: (typeof summaries)[number] = {
        viewId: vid,
        viewKind: prevView.kind,
        strategy,
        movedCount: laidOut.movedCount,
        addedCount: laidOut.addedCount,
        layerCount: laidOut.layerCount,
        ...(laidOut.clusterCount !== undefined ? { clusterCount: laidOut.clusterCount } : {}),
        beforeWarnings: beforeLint.totalWarnings,
        afterWarnings: afterLint.totalWarnings,
        beforeOverlaps: bView?.overlapCount ?? 0,
        afterOverlaps: aView?.overlapCount ?? 0,
        beforePenetrations: bView?.cardPenetrationCount ?? 0,
        afterPenetrations: aView?.cardPenetrationCount ?? 0,
      };
      if (prevView.kind === 'flow') {
        if (laidOut.view.lifelineOrder !== undefined) {
          summaryEntry.lifelineOrder = laidOut.view.lifelineOrder;
        }
        if (laidOut.view.foldedLifelineGroups !== undefined && laidOut.view.foldedLifelineGroups.length > 0) {
          summaryEntry.foldedLifelineGroups = laidOut.view.foldedLifelineGroups;
        }
        if (bView?.sequenceMetrics !== undefined) {
          summaryEntry.beforeBackwardMessages = bView.sequenceMetrics.backwardMessageCount;
          summaryEntry.beforeFragmentedDomains = bView.sequenceMetrics.fragmentedDomains.length;
        }
        if (aView?.sequenceMetrics !== undefined) {
          summaryEntry.afterBackwardMessages = aView.sequenceMetrics.backwardMessageCount;
          summaryEntry.afterFragmentedDomains = aView.sequenceMetrics.fragmentedDomains.length;
        }
      }
      summaries.push(summaryEntry);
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
    // 阻断源工作区解析硬错误（如 E_YAML_SYNTAX / E_SCHEMA_VERSION / E_DUPLICATE_ID）：
    // 防止因某 YAML 文件存在语法错误被解析为空对象后，写盘直接覆写清空原文件！
    const sourceParseErrors = ctx.report.errors.filter(
      (d) =>
        d.code === 'E_YAML_SYNTAX' ||
        d.code === 'E_SCHEMA_VERSION' ||
        d.code === 'E_DUPLICATE_ID',
    );
    if (sourceParseErrors.length > 0) {
      return {
        ok: false,
        dryRun: options.dryRun,
        writtenFiles: [],
        diffs: {},
        lint: {
          errorCount: sourceParseErrors.length,
          warningCount: ctx.report.warnings.length,
          errors: sourceParseErrors,
          warnings: ctx.report.warnings,
        },
      };
    }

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
    const pendingWrites: Array<{ relPath: string; content: string }> = [];
    const pendingDeletes: string[] = [];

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
      pendingWrites.push({ relPath, content: nextContent });
    }

    // 清理受管已消失文件（例如删除最后一条 ADR 后移除 model/adrs.yaml，或删除视图后移除 views/*.view.yaml）
    for (const relPath of Object.keys(prevCanonical).sort(compareAscii)) {
      if (nextCanonical[relPath] !== undefined) continue;
      if (options.modelOnly && !relPath.startsWith('model/')) continue;
      if (options.viewsOnly === true && !relPath.startsWith('views/')) continue;
      if (ctx.rawFiles[relPath] === undefined) continue;
      diffs[relPath] = buildUnifiedDiffSnippet(ctx.rawFiles[relPath] ?? '', '');
      writtenFiles.push(relPath);
      pendingDeletes.push(relPath);
    }

    if (!options.dryRun) {
      if (this.host.commitWorkspaceChanges !== undefined) {
        await this.host.commitWorkspaceChanges(
          pendingWrites.map((item) => ({ relativePath: item.relPath, content: item.content })),
          pendingDeletes,
        );
      } else {
        // 多文件原子提交保护：任一写入/删除失败均尽力回滚先前已修改文件，防止 .arch/ 落入半提交态
        const committedWrites: string[] = [];
        const committedDeletes: string[] = [];
        try {
          for (const item of pendingWrites) {
            await this.host.writeWorkspaceFileAtomic(item.relPath, item.content);
            committedWrites.push(item.relPath);
          }
          for (const relPath of pendingDeletes) {
            if (this.host.deleteWorkspaceFile !== undefined) {
              await this.host.deleteWorkspaceFile(relPath);
              committedDeletes.push(relPath);
            }
          }
        } catch (err) {
          for (const relPath of committedWrites.reverse()) {
            const prevRaw = ctx.rawFiles[relPath];
            try {
              if (prevRaw !== undefined) {
                await this.host.writeWorkspaceFileAtomic(relPath, prevRaw);
              } else if (this.host.deleteWorkspaceFile !== undefined) {
                await this.host.deleteWorkspaceFile(relPath);
              }
            } catch {
              // best-effort rollback
            }
          }
          for (const relPath of committedDeletes.reverse()) {
            const prevRaw = ctx.rawFiles[relPath];
            if (prevRaw !== undefined) {
              try {
                await this.host.writeWorkspaceFileAtomic(relPath, prevRaw);
              } catch {
                // best-effort rollback
              }
            }
          }
          throw err;
        }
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
    const batchErrors: Array<{
      section: 'entities' | 'relations' | 'flows' | 'adrs';
      index: number;
      id?: string;
      error: string;
    }> = [];

    for (let i = 0; i < entityItems.length; i += 1) {
      const item = entityItems[i];
      if (!isPlainObject(item)) {
        batchErrors.push({ section: 'entities', index: i, error: 'must be an object' });
        continue;
      }
      const itemId = typeof item['id'] === 'string' && item['id'].trim() !== '' ? item['id'].trim() : undefined;
      const res = applyEntityUpsertToWorkspace(nextWorkspace, item);
      if (res.error !== undefined) {
        batchErrors.push({
          section: 'entities',
          index: i,
          ...(itemId !== undefined ? { id: itemId } : {}),
          error: res.error,
        });
        continue;
      }
      appliedEntities.push({ id: res.entityId, action: res.action });
    }

    for (let i = 0; i < relationItems.length; i += 1) {
      const item = relationItems[i];
      if (!isPlainObject(item)) {
        batchErrors.push({ section: 'relations', index: i, error: 'must be an object' });
        continue;
      }
      const itemId = typeof item['id'] === 'string' && item['id'].trim() !== '' ? item['id'].trim() : undefined;
      const res = applyRelationUpsertToWorkspace(nextWorkspace, item);
      if (res.error !== undefined) {
        batchErrors.push({
          section: 'relations',
          index: i,
          ...(itemId !== undefined ? { id: itemId } : {}),
          error: res.error,
        });
        continue;
      }
      appliedRelations.push({ id: res.relationId, action: res.action });
    }

    for (let i = 0; i < flowItems.length; i += 1) {
      const item = flowItems[i];
      if (!isPlainObject(item)) {
        batchErrors.push({ section: 'flows', index: i, error: 'must be an object' });
        continue;
      }
      const itemId = typeof item['id'] === 'string' && item['id'].trim() !== '' ? item['id'].trim() : undefined;
      const res = applyFlowUpsertToWorkspace(nextWorkspace, item);
      if (res.error !== undefined) {
        batchErrors.push({
          section: 'flows',
          index: i,
          ...(itemId !== undefined ? { id: itemId } : {}),
          error: res.error,
        });
        continue;
      }
      const savedFlow = nextWorkspace.model.flows[res.flowId];
      let flowStepFailed = false;
      if (savedFlow !== undefined) {
        for (const step of savedFlow.steps) {
          if (nextWorkspace.model.relations[step.relationId] === undefined) {
            flowStepFailed = true;
            batchErrors.push({
              section: 'flows',
              index: i,
              id: res.flowId,
              error: `step #${step.order} references unknown relationId "${step.relationId}"`,
            });
          }
        }
      }
      if (!flowStepFailed) {
        appliedFlows.push({ id: res.flowId, action: res.action });
      }
    }

    for (let i = 0; i < adrItems.length; i += 1) {
      const item = adrItems[i];
      if (!isPlainObject(item)) {
        batchErrors.push({ section: 'adrs', index: i, error: 'must be an object' });
        continue;
      }
      const itemId = typeof item['id'] === 'string' && item['id'].trim() !== '' ? item['id'].trim() : undefined;
      const res = applyAdrUpsertToWorkspace(nextWorkspace, item);
      if (res.error !== undefined) {
        batchErrors.push({
          section: 'adrs',
          index: i,
          ...(itemId !== undefined ? { id: itemId } : {}),
          error: res.error,
        });
        continue;
      }
      appliedAdrs.push({ id: res.adrId, action: res.action });
    }

    if (batchErrors.length > 0) {
      const summaryLines = batchErrors.map(
        (e) => `${e.section}[${e.index}]${e.id !== undefined ? ` ("${e.id}")` : ''} -> ${e.error}`,
      );
      return makeToolJsonResult(
        {
          error: `Batch aborted with ${batchErrors.length} validation error(s) (zero files modified): ${summaryLines.join('; ')}`,
          errorCount: batchErrors.length,
          errors: batchErrors,
        },
        true,
      );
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
    const pathsFilter = readOptionalStringArray(args, 'paths');
    const listRepoFiles = this.host.listRepoFiles.bind(this.host);
    const readRepoFile = this.host.readRepoFile.bind(this.host);
    const assets = await collectRepoAssets(
      { listRepoFiles, readRepoFile },
      ctx.rawFiles[WORKSPACE_FILE_PATHS.SOURCES],
      pathsFilter !== undefined && pathsFilter.length > 0 ? { paths: pathsFilter } : undefined,
    );

    const existingStagingRaw = ctx.rawFiles[WORKSPACE_FILE_PATHS.STAGING_CANDIDATES];
    const existingStaging =
      existingStagingRaw !== undefined ? parseStagingDocument(existingStagingRaw) : null;

    const scanRes = scanAssetsToStaging(ctx.workspace, assets, existingStaging);
    const shouldWrite = !this.readOnly && (readOptionalBoolean(args, 'writeStaging') ?? true);
    const summaryOnly = readOptionalBoolean(args, 'summaryOnly') ?? false;
    const rawLimit = readOptionalNumber(args, 'limit');
    const rawOffset = readOptionalNumber(args, 'offset');
    const confidenceFilter = readOptionalString(args, 'confidence')?.trim();
    const itemKindFilter = readOptionalString(args, 'itemKind')?.trim();

    if (
      confidenceFilter !== undefined &&
      confidenceFilter !== '' &&
      confidenceFilter !== 'high' &&
      confidenceFilter !== 'medium' &&
      confidenceFilter !== 'low'
    ) {
      return makeToolJsonResult(
        { error: `Invalid confidence "${confidenceFilter}"; expected high | medium | low` },
        true,
      );
    }
    if (
      itemKindFilter !== undefined &&
      itemKindFilter !== '' &&
      itemKindFilter !== 'entity' &&
      itemKindFilter !== 'relation' &&
      itemKindFilter !== 'member'
    ) {
      return makeToolJsonResult(
        { error: `Invalid itemKind "${itemKindFilter}"; expected entity | relation | member` },
        true,
      );
    }

    if (shouldWrite) {
      const stagingToWrite =
        pathsFilter !== undefined && pathsFilter.length > 0
          ? mergeIncrementalStaging(existingStaging, scanRes.staging, pathsFilter)
          : scanRes.staging;
      await this.host.writeWorkspaceFileAtomic(
        WORKSPACE_FILE_PATHS.STAGING_CANDIDATES,
        serializeStagingDocument(stagingToWrite),
      );
    }

    const countsByKind: Record<string, number> = { entity: 0, relation: 0, member: 0 };
    const countsBySource: Record<string, number> = {};
    for (const c of scanRes.staging.candidates) {
      countsByKind[c.itemKind] = (countsByKind[c.itemKind] ?? 0) + 1;
      countsBySource[c.evidence.sourceKind] = (countsBySource[c.evidence.sourceKind] ?? 0) + 1;
    }

    if (summaryOnly) {
      return makeToolJsonResult({
        writtenStaging: shouldWrite,
        stagingPath: WORKSPACE_FILE_PATHS.STAGING_CANDIDATES,
        summaryOnly: true,
        summary: scanRes.summary,
        tableCoverage: scanRes.tableCoverage,
        countsByKind,
        countsBySource,
        scannedFiles: scanRes.staging.scannedFiles,
      });
    }

    const filteredCandidates = scanRes.staging.candidates.filter((c) => {
      if (confidenceFilter !== undefined && confidenceFilter !== '' && c.confidence !== confidenceFilter) {
        return false;
      }
      if (itemKindFilter !== undefined && itemKindFilter !== '' && c.itemKind !== itemKindFilter) {
        return false;
      }
      return true;
    });

    const offset = rawOffset !== undefined && Number.isFinite(rawOffset) ? Math.max(0, Math.floor(rawOffset)) : 0;
    const limit =
      rawLimit !== undefined && Number.isFinite(rawLimit)
        ? Math.max(1, Math.min(500, Math.floor(rawLimit)))
        : undefined;

    const pagedCandidates =
      limit !== undefined
        ? filteredCandidates.slice(offset, offset + limit)
        : offset > 0
          ? filteredCandidates.slice(offset)
          : filteredCandidates;
    const pagedDriftItems =
      limit !== undefined
        ? scanRes.driftItems.slice(offset, offset + limit)
        : offset > 0
          ? scanRes.driftItems.slice(offset)
          : scanRes.driftItems;

    return makeToolJsonResult({
      writtenStaging: shouldWrite,
      stagingPath: WORKSPACE_FILE_PATHS.STAGING_CANDIDATES,
      summary: scanRes.summary,
      tableCoverage: scanRes.tableCoverage,
      countsByKind,
      countsBySource,
      scannedFiles: scanRes.staging.scannedFiles,
      pagination: {
        offset,
        limit: limit ?? null,
        totalCandidates: filteredCandidates.length,
        returnedCandidates: pagedCandidates.length,
        totalDriftItems: scanRes.driftItems.length,
        returnedDriftItems: pagedDriftItems.length,
        hasMore:
          offset + pagedCandidates.length < filteredCandidates.length ||
          offset + pagedDriftItems.length < scanRes.driftItems.length,
      },
      driftItems: pagedDriftItems,
      candidates: pagedCandidates,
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

  private async toolListProjects(args: Record<string, unknown>): Promise<McpToolCallResult> {
    const policy = this.getPolicy();
    const queryRaw = readOptionalString(args, 'query')?.trim().toLowerCase();

    const candidates: McpProjectDescriptor[] = [];
    if (this.host.listProjects !== undefined) {
      candidates.push(...(await this.host.listProjects()));
    } else {
      const current = this.host.getCurrentProjectDescriptor?.() ?? null;
      if (current !== null) {
        candidates.push(current);
      } else {
        try {
          const loaded = await this.host.loadWorkspaceFiles();
          const { workspace } = deserializeWorkspaceWithDiagnostics(loaded.files);
          candidates.push({
            id: 'current_workspace',
            name: workspace.config.name,
            rootDir: loaded.rootDir,
            entityCount: Object.keys(workspace.model.entities).length,
            relationCount: Object.keys(workspace.model.relations).length,
            viewCount: Object.keys(workspace.views).length,
          });
        } catch {
          // Hub 无默认绑定工作区时返回空列表
        }
      }
    }

    const visibleProjects = candidates
      .map((proj) => {
        const access = resolveEffectiveProjectAccess(
          policy,
          { projectId: proj.id, rootDir: proj.rootDir },
          this.readOnly,
        );
        return { proj, access };
      })
      .filter(({ proj, access }) => {
        if (!access.visible || access.permission === 'deny') return false;
        if (queryRaw !== undefined && queryRaw !== '') {
          const hay = `${proj.id} ${proj.name} ${proj.rootDir}`.toLowerCase();
          if (!hay.includes(queryRaw)) return false;
        }
        return true;
      })
      .sort((a, b) => compareAscii(a.proj.name, b.proj.name))
      .map(({ proj, access }) => ({
        id: proj.id,
        name: proj.name,
        rootDir: proj.rootDir,
        effectivePermission: access.permission,
        effectivePermissionLabel: formatPermissionLabel(access.permission),
        permissionSource: access.source,
        entityCount: proj.entityCount ?? null,
        relationCount: proj.relationCount ?? null,
        viewCount: proj.viewCount ?? null,
      }));

    return makeToolJsonResult({
      count: visibleProjects.length,
      globalPermission: policy.globalPermission,
      projects: visibleProjects,
      ...(visibleProjects.length === 0
        ? {
            hint: 'No authorized .arch/ workspaces detected yet. Call arch_init({ directory: "<repo-path>" }) to initialize a new repository directly via MCP, or authorize existing projects in ArchWeft Settings → MCP Server → Permissions.',
          }
        : {}),
    });
  }

  private async toolInitWorkspace(args: Record<string, unknown>): Promise<McpToolCallResult> {
    if (this.readOnly) {
      return makeToolJsonResult(
        { error: 'MCP server is running in --readonly mode; arch_init is disabled.' },
        true,
      );
    }
    if (this.host.initWorkspace === undefined) {
      return makeToolJsonResult(
        { error: 'Current MCP host does not support workspace initialization (arch_init).' },
        true,
      );
    }
    const directory = readOptionalString(args, 'directory')?.trim();
    const name = readOptionalString(args, 'name')?.trim();
    const id = readOptionalString(args, 'id')?.trim();
    const force = readOptionalBoolean(args, 'force') ?? false;
    const dryRun = readOptionalBoolean(args, 'dryRun') ?? false;

    if (id !== undefined && id !== '' && !ID_PATTERN.test(id)) {
      return makeToolJsonResult(
        { error: `Invalid workspace id "${id}": must match ^[a-z][a-z0-9_]{1,63}$` },
        true,
      );
    }

    const res = await this.host.initWorkspace({
      ...(directory !== undefined && directory !== '' ? { directory } : {}),
      ...(name !== undefined && name !== '' ? { name } : {}),
      ...(id !== undefined && id !== '' ? { id } : {}),
      force,
      dryRun,
    });

    return makeToolJsonResult({
      ok: true,
      dryRun: res.dryRun,
      rootDir: res.rootDir,
      archDir: res.archDir,
      workspaceId: res.workspaceId,
      name: res.name,
      writtenFiles: res.writtenFiles,
      nextSteps: [
        `Call arch_scan_repo({ project: "${res.rootDir}" }) to discover Compose/K8s/OpenAPI/Protobuf/SQL assets into staging.`,
        `Call arch_review_candidates({ project: "${res.rootDir}", acceptIds: ["high"] }) to promote high-confidence candidates into model/*.yaml.`,
      ],
    });
  }

  private async toolListViews(args: Record<string, unknown>): Promise<McpToolCallResult> {
    const ctx = await this.loadContext();
    const kindFilter = readOptionalString(args, 'kind')?.trim();
    const includeNodes = readOptionalBoolean(args, 'includeNodes') ?? false;

    const views = Object.values(ctx.workspace.views)
      .filter((v) => kindFilter === undefined || kindFilter === '' || v.kind === kindFilter)
      .sort((a, b) => compareAscii(a.id, b.id))
      .map((v) => {
        const item: Record<string, unknown> = {
          id: v.id,
          name: v.name,
          kind: v.kind,
          contextKind: resolveViewContextKind(ctx.workspace.model, v),
          dataModelKind: v.kind === 'er' ? resolveDataModelKind(ctx.workspace.model, v) : null,
          displayMode: v.displayMode ?? 'standard',
          rootEntityId: v.rootEntityId ?? null,
          defaultFlowId: v.defaultFlowId ?? null,
          nodeCount: Object.keys(v.nodes).length,
          groupCount: v.visualGroups?.length ?? 0,
        };
        if (includeNodes) {
          item['nodes'] = Object.entries(v.nodes)
            .sort(([a], [b]) => compareAscii(a, b))
            .map(([entityId, pos]) => ({
              entityId,
              entityName: ctx.workspace.model.entities[entityId]?.name ?? null,
              entityKind: ctx.workspace.model.entities[entityId]?.kind ?? null,
              x: pos.x,
              y: pos.y,
              pinned: pos.pinned === true,
              collapsed: pos.collapsed === true,
            }));
        }
        return item;
      });

    return makeToolJsonResult({
      count: views.length,
      views,
    });
  }

  private async toolGetSemanticDiff(args: Record<string, unknown>): Promise<McpToolCallResult> {
    const baseRef = readOptionalString(args, 'baseRef')?.trim() || 'HEAD';
    const includeMarkdown = readOptionalBoolean(args, 'includeMarkdown') ?? true;

    if (this.host.loadGitRefFiles === undefined) {
      return makeToolJsonResult(
        { error: 'Current MCP host does not support Git baseline loading for semantic diff.' },
        true,
      );
    }

    const baseFiles = await this.host.loadGitRefFiles(baseRef);
    if (baseFiles === null) {
      return makeToolJsonResult(
        { error: `Failed to load .arch/ files at Git ref "${baseRef}" (not a Git repo or ref not found).` },
        true,
      );
    }

    const ctx = await this.loadContext();
    const { workspace: baseWorkspace } = deserializeWorkspaceWithDiagnostics(baseFiles);
    const report = computeSemanticDiff(baseWorkspace, ctx.workspace);

    return makeToolJsonResult({
      baseRef,
      hasChanges: report.hasChanges,
      summary: report.summary,
      diff: report,
      markdown: includeMarkdown ? formatSemanticDiffMarkdown(report, baseRef) : undefined,
    });
  }

  private async toolExportDiagram(args: Record<string, unknown>): Promise<McpToolCallResult> {
    const viewId = readOptionalString(args, 'viewId')?.trim() ?? '';
    const flowId = readOptionalString(args, 'flowId')?.trim() ?? '';
    const viewIdsArg = readOptionalStringArray(args, 'viewIds') ?? [];
    const flowIdsArg = readOptionalStringArray(args, 'flowIds') ?? [];
    const exportAll = readOptionalBoolean(args, 'all') ?? false;
    const outDirRaw = readOptionalString(args, 'outDir')?.trim();
    const includeContent =
      readOptionalBoolean(args, 'includeContent') ?? (outDirRaw === undefined || outDirRaw === '');

    const format = readOptionalString(args, 'format')?.trim() || 'mermaid';
    if (format !== 'mermaid' && format !== 'svg' && format !== 'png') {
      return makeToolJsonResult({ error: 'format must be "mermaid", "svg", or "png"' }, true);
    }
    const themeRaw = readOptionalString(args, 'theme')?.trim() || 'light';
    if (themeRaw !== 'light' && themeRaw !== 'dark') {
      return makeToolJsonResult({ error: 'theme must be "light" or "dark"' }, true);
    }
    const directionRaw = readOptionalString(args, 'direction')?.trim() || 'LR';
    if (directionRaw !== 'LR' && directionRaw !== 'TD') {
      return makeToolJsonResult({ error: 'direction must be "LR" or "TD"' }, true);
    }
    const envId = readOptionalString(args, 'env')?.trim();

    if (outDirRaw !== undefined && outDirRaw !== '') {
      if (this.readOnly) {
        return makeToolJsonResult(
          { error: 'MCP server is running in --readonly mode; writing exported diagrams to outDir is disabled.' },
          true,
        );
      }
      if (this.host.writeRepoFile === undefined) {
        return makeToolJsonResult(
          { error: 'Current MCP host does not support writing exported files to outDir.' },
          true,
        );
      }
    }

    if (format === 'png' && this.host.rasterizeSvgToPng === undefined) {
      return makeToolJsonResult(
        {
          error:
            'PNG rasterization is not available in this zero-dependency headless MCP host. Use format: "svg" with outDir (deterministic vector output), or export PNG from ArchWeft Desktop / Playwright.',
        },
        true,
      );
    }

    const ctx = await this.loadContext();
    let targetWs = ctx.workspace;
    if (envId !== undefined && envId !== '') {
      if (ctx.workspace.model.overlays?.[envId] === undefined) {
        return makeToolJsonResult(
          {
            error: `Environment overlay not found: ${envId}`,
            availableOverlays: Object.keys(ctx.workspace.model.overlays ?? {}).sort(compareAscii),
          },
          true,
        );
      }
      targetWs = {
        ...ctx.workspace,
        model: applyEnvironmentOverlayToModel(ctx.workspace.model, envId),
      };
    }

    const targetViewIds = new Set<string>();
    const targetFlowIds = new Set<string>();
    if (exportAll) {
      for (const vid of Object.keys(targetWs.views).sort(compareAscii)) targetViewIds.add(vid);
      for (const fid of Object.keys(targetWs.model.flows).sort(compareAscii)) targetFlowIds.add(fid);
    } else {
      if (viewId !== '') targetViewIds.add(viewId);
      if (flowId !== '') targetFlowIds.add(flowId);
      for (const vid of viewIdsArg) {
        if (vid.trim() !== '') targetViewIds.add(vid.trim());
      }
      for (const fid of flowIdsArg) {
        if (fid.trim() !== '') targetFlowIds.add(fid.trim());
      }
    }

    if (targetViewIds.size === 0 && targetFlowIds.size === 0) {
      return makeToolJsonResult(
        {
          error: 'At least one of viewId, flowId, viewIds, flowIds, or all: true is required',
          availableViews: Object.keys(targetWs.views).sort(compareAscii),
          availableFlows: Object.keys(targetWs.model.flows).sort(compareAscii),
        },
        true,
      );
    }

    for (const vid of targetViewIds) {
      if (targetWs.views[vid] === undefined) {
        return makeToolJsonResult(
          {
            error: `Unknown viewId "${vid}". Available: ${Object.keys(targetWs.views).sort(compareAscii).join(', ')}`,
          },
          true,
        );
      }
    }
    for (const fid of targetFlowIds) {
      if (targetWs.model.flows[fid] === undefined) {
        return makeToolJsonResult(
          {
            error: `Unknown flowId "${fid}". Available: ${Object.keys(targetWs.model.flows).sort(compareAscii).join(', ')}`,
          },
          true,
        );
      }
    }

    const seqViews = Object.values(targetWs.views).filter((v) => v.kind === 'flow');
    const cleanOutDir = outDirRaw?.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '') ?? '';
    const isSingleTarget =
      !exportAll &&
      viewIdsArg.length === 0 &&
      flowIdsArg.length === 0 &&
      targetViewIds.size + targetFlowIds.size === 1;

    interface ExportedArtifactEntry {
      sourceKind: 'view' | 'flow';
      id: string;
      name: string;
      format: 'mermaid' | 'svg' | 'png';
      theme?: 'light' | 'dark';
      diagramType?: string;
      width?: number;
      height?: number;
      filePath?: string;
      bytes?: number;
      code?: string;
      svg?: string;
      pngBase64?: string;
    }

    const items: ExportedArtifactEntry[] = [];

    const writeArtifactIfNeeded = async (
      fileName: string,
      content: string | Uint8Array,
    ): Promise<{ filePath: string; bytes: number } | null> => {
      if (cleanOutDir === '' || this.host.writeRepoFile === undefined) return null;
      const res = await this.host.writeRepoFile(`${cleanOutDir}/${fileName}`, content);
      return { filePath: res.relativePath, bytes: res.bytes };
    };

    for (const vid of Array.from(targetViewIds).sort(compareAscii)) {
      const view = targetWs.views[vid]!;
      if (format === 'mermaid') {
        const exported = generateViewMermaid(targetWs, vid, {
          direction: directionRaw,
          ...(envId !== undefined && envId !== '' ? { activeEnvOverlayId: envId } : {}),
        });
        const written = await writeArtifactIfNeeded(`${vid}.mmd`, exported.code);
        items.push({
          sourceKind: 'view',
          id: vid,
          name: view.name,
          format: 'mermaid',
          diagramType: exported.diagramType,
          ...(written !== null ? { filePath: written.filePath, bytes: written.bytes } : {}),
          ...(includeContent ? { code: exported.code } : {}),
        });
      } else {
        const exportedSvg = generateStandaloneSvg(targetWs, vid, themeRaw, {
          ...(envId !== undefined && envId !== '' ? { activeEnvOverlayId: envId } : {}),
        });
        if (format === 'png') {
          const pngBytes = await this.host.rasterizeSvgToPng!(exportedSvg.svg, {
            width: exportedSvg.width,
            height: exportedSvg.height,
          });
          if (pngBytes === null) {
            return makeToolJsonResult({ error: `Failed to rasterize view "${vid}" to PNG` }, true);
          }
          const written = await writeArtifactIfNeeded(`${vid}-${themeRaw}.png`, pngBytes);
          items.push({
            sourceKind: 'view',
            id: vid,
            name: view.name,
            format: 'png',
            theme: themeRaw,
            width: exportedSvg.width,
            height: exportedSvg.height,
            ...(written !== null ? { filePath: written.filePath, bytes: written.bytes } : {}),
          });
        } else {
          const written = await writeArtifactIfNeeded(`${vid}-${themeRaw}.svg`, exportedSvg.svg);
          items.push({
            sourceKind: 'view',
            id: vid,
            name: view.name,
            format: 'svg',
            theme: themeRaw,
            width: exportedSvg.width,
            height: exportedSvg.height,
            ...(written !== null ? { filePath: written.filePath, bytes: written.bytes } : {}),
            ...(includeContent ? { svg: exportedSvg.svg } : {}),
          });
        }
      }
    }

    for (const fid of Array.from(targetFlowIds).sort(compareAscii)) {
      const flow = targetWs.model.flows[fid]!;
      const matchingSeqView = seqViews.find((v) => v.defaultFlowId === fid);
      const participantOrder = matchingSeqView?.lifelineOrder;
      const foldedLifelineGroups = matchingSeqView?.foldedLifelineGroups;
      const seqSharedOpts = {
        ...(participantOrder !== undefined && participantOrder.length > 0
          ? { participantOrder }
          : {}),
        ...(foldedLifelineGroups !== undefined && foldedLifelineGroups.length > 0
          ? { foldedLifelineGroups }
          : {}),
      };
      if (format === 'mermaid') {
        const exported = generateSequenceMermaid(
          targetWs,
          fid,
          Object.keys(seqSharedOpts).length > 0 ? seqSharedOpts : undefined,
        );
        const written = await writeArtifactIfNeeded(`flow-${fid}.mmd`, exported.code);
        items.push({
          sourceKind: 'flow',
          id: fid,
          name: flow.name,
          format: 'mermaid',
          diagramType: exported.diagramType,
          ...(written !== null ? { filePath: written.filePath, bytes: written.bytes } : {}),
          ...(includeContent ? { code: exported.code } : {}),
        });
      } else {
        const exportedSvg = generateSequenceSvg(
          targetWs,
          fid,
          themeRaw,
          Object.keys(seqSharedOpts).length > 0 ? seqSharedOpts : undefined,
        );
        if (format === 'png') {
          const pngBytes = await this.host.rasterizeSvgToPng!(exportedSvg.svg, {
            width: exportedSvg.width,
            height: exportedSvg.height,
          });
          if (pngBytes === null) {
            return makeToolJsonResult({ error: `Failed to rasterize flow "${fid}" to PNG` }, true);
          }
          const written = await writeArtifactIfNeeded(`flow-${fid}-${themeRaw}.png`, pngBytes);
          items.push({
            sourceKind: 'flow',
            id: fid,
            name: flow.name,
            format: 'png',
            theme: themeRaw,
            width: exportedSvg.width,
            height: exportedSvg.height,
            ...(written !== null ? { filePath: written.filePath, bytes: written.bytes } : {}),
          });
        } else {
          const written = await writeArtifactIfNeeded(`flow-${fid}-${themeRaw}.svg`, exportedSvg.svg);
          items.push({
            sourceKind: 'flow',
            id: fid,
            name: flow.name,
            format: 'svg',
            theme: themeRaw,
            width: exportedSvg.width,
            height: exportedSvg.height,
            ...(written !== null ? { filePath: written.filePath, bytes: written.bytes } : {}),
            ...(includeContent ? { svg: exportedSvg.svg } : {}),
          });
        }
      }
    }

    // 单目标无 outDir 时保留 100% 向后兼容返回结构（同时支持 flowId）
    if (isSingleTarget && cleanOutDir === '' && items[0] !== undefined) {
      const single = items[0];
      return makeToolJsonResult({
        ...(single.sourceKind === 'view'
          ? { viewId: single.id, viewName: single.name }
          : { flowId: single.id, flowName: single.name }),
        sourceKind: single.sourceKind,
        format: single.format,
        ...(single.theme !== undefined ? { theme: single.theme } : {}),
        ...(single.diagramType !== undefined ? { diagramType: single.diagramType } : {}),
        ...(single.width !== undefined ? { width: single.width } : {}),
        ...(single.height !== undefined ? { height: single.height } : {}),
        ...(single.code !== undefined ? { code: single.code } : {}),
        ...(single.svg !== undefined ? { svg: single.svg } : {}),
      });
    }

    return makeToolJsonResult({
      format,
      ...(format !== 'mermaid' ? { theme: themeRaw } : {}),
      ...(cleanOutDir !== '' ? { outDir: cleanOutDir } : {}),
      exportedCount: items.length,
      files: items,
    });
  }

  private async toolDeleteEntity(args: Record<string, unknown>): Promise<McpToolCallResult> {
    const entityId = readOptionalString(args, 'entityId')?.trim() ?? '';
    if (entityId === '') {
      return makeToolJsonResult({ error: 'entityId is required' }, true);
    }
    const cascade = readOptionalBoolean(args, 'cascade') ?? false;
    const dryRun = readOptionalBoolean(args, 'dryRun') ?? false;

    const ctx = await this.loadContext();
    const target = ctx.workspace.model.entities[entityId];
    if (target === undefined) {
      return makeToolJsonResult({ error: `Entity not found: ${entityId}` }, true);
    }

    const childIds = Object.values(ctx.workspace.model.entities)
      .filter((e) => e.parentId === entityId)
      .map((e) => e.id)
      .sort(compareAscii);
    const incidentRelationIds = Object.values(ctx.workspace.model.relations)
      .filter((r) => r.source.entityId === entityId || r.target.entityId === entityId)
      .map((r) => r.id)
      .sort(compareAscii);
    const impactedFlowIds = Object.values(ctx.workspace.model.flows)
      .filter(
        (f) =>
          f.entryPoint?.entityId === entityId ||
          f.steps.some((s) => incidentRelationIds.includes(s.relationId)),
      )
      .map((f) => f.id)
      .sort(compareAscii);
    const impactedViewIds = Object.values(ctx.workspace.views)
      .filter(
        (v) =>
          v.nodes[entityId] !== undefined ||
          v.rootEntityId === entityId ||
          (v.lifelineOrder?.includes(entityId) ?? false),
      )
      .map((v) => v.id)
      .sort(compareAscii);

    if (
      !cascade &&
      (childIds.length > 0 || incidentRelationIds.length > 0 || impactedFlowIds.length > 0)
    ) {
      return makeToolJsonResult(
        {
          error: `Entity "${entityId}" still has dependent children/relations/flows. Inspect impact below and pass cascade: true (recommended with dryRun: true first) to confirm deletion.`,
          entityId,
          impact: {
            childIds,
            incidentRelationIds,
            impactedFlowIds,
            impactedViewIds,
          },
        },
        true,
      );
    }

    const nextWorkspace = structuredClone(ctx.workspace);
    delete nextWorkspace.model.entities[entityId];

    // 清理子实体 parentId
    for (const cid of childIds) {
      const child = nextWorkspace.model.entities[cid];
      if (child !== undefined) delete child.parentId;
    }

    // 清理关联关系
    const incidentSet = new Set(incidentRelationIds);
    for (const rid of incidentRelationIds) {
      delete nextWorkspace.model.relations[rid];
    }

    // 清理链路中引用已删关系的步骤与入口绑定
    for (const flow of Object.values(nextWorkspace.model.flows)) {
      if (flow.entryPoint?.entityId === entityId) {
        delete flow.entryPoint;
      }
      if (flow.steps.some((s) => incidentSet.has(s.relationId))) {
        flow.steps = flow.steps
          .filter((s) => !incidentSet.has(s.relationId))
          .map((s, idx) => ({ ...s, order: idx + 1 }));
      }
    }

    // 清理 ADR 关联
    if (nextWorkspace.model.adrs !== undefined) {
      for (const adr of Object.values(nextWorkspace.model.adrs)) {
        if (adr.entityIds !== undefined) {
          adr.entityIds = adr.entityIds.filter((id) => id !== entityId);
        }
        if (adr.relationIds !== undefined) {
          adr.relationIds = adr.relationIds.filter((id) => !incidentSet.has(id));
        }
      }
    }

    // 清理视图节点、边投影与钻取绑定
    for (const view of Object.values(nextWorkspace.views)) {
      delete view.nodes[entityId];
      if (view.rootEntityId === entityId) delete view.rootEntityId;
      if (view.lifelineOrder !== undefined) {
        view.lifelineOrder = view.lifelineOrder.filter((id) => id !== entityId);
      }
      if (view.edges !== undefined) {
        for (const rid of incidentRelationIds) {
          delete view.edges[rid];
        }
      }
      if (view.modeLayouts !== undefined) {
        for (const snap of Object.values(view.modeLayouts)) {
          if (snap === undefined) continue;
          delete snap.nodes[entityId];
          if (snap.edges !== undefined) {
            for (const rid of incidentRelationIds) {
              delete snap.edges[rid];
            }
          }
        }
      }
    }

    const commit = await this.commitWorkspaceMutation(ctx, nextWorkspace, {
      dryRun,
      modelOnly: false,
    });
    if (!commit.ok) {
      return makeToolJsonResult(
        {
          error: 'Delete blocked by Hard Validation Errors (zero files modified)',
          lint: commit.lint,
        },
        true,
      );
    }

    return makeToolJsonResult({
      deletedEntityId: entityId,
      cascade,
      dryRun: commit.dryRun,
      impact: {
        clearedChildParentIds: childIds,
        removedRelationIds: incidentRelationIds,
        updatedFlowIds: impactedFlowIds,
        updatedViewIds: impactedViewIds,
      },
      writtenFiles: commit.writtenFiles,
      diffs: commit.diffs,
      lint: commit.lint,
    });
  }

  private async toolDeleteRelation(args: Record<string, unknown>): Promise<McpToolCallResult> {
    const relationId = readOptionalString(args, 'relationId')?.trim() ?? '';
    if (relationId === '') {
      return makeToolJsonResult({ error: 'relationId is required' }, true);
    }
    const cascade = readOptionalBoolean(args, 'cascade') ?? false;
    const dryRun = readOptionalBoolean(args, 'dryRun') ?? false;

    const ctx = await this.loadContext();
    if (ctx.workspace.model.relations[relationId] === undefined) {
      return makeToolJsonResult({ error: `Relation not found: ${relationId}` }, true);
    }

    const impactedFlowIds = Object.values(ctx.workspace.model.flows)
      .filter((f) => f.steps.some((s) => s.relationId === relationId))
      .map((f) => f.id)
      .sort(compareAscii);

    if (!cascade && impactedFlowIds.length > 0) {
      return makeToolJsonResult(
        {
          error: `Relation "${relationId}" is referenced by business flow(s): ${impactedFlowIds.join(', ')}. Pass cascade: true to prune those flow steps.`,
          relationId,
          impactedFlowIds,
        },
        true,
      );
    }

    const nextWorkspace = structuredClone(ctx.workspace);
    delete nextWorkspace.model.relations[relationId];

    for (const flow of Object.values(nextWorkspace.model.flows)) {
      if (flow.steps.some((s) => s.relationId === relationId)) {
        flow.steps = flow.steps
          .filter((s) => s.relationId !== relationId)
          .map((s, idx) => ({ ...s, order: idx + 1 }));
      }
    }
    if (nextWorkspace.model.adrs !== undefined) {
      for (const adr of Object.values(nextWorkspace.model.adrs)) {
        if (adr.relationIds !== undefined) {
          adr.relationIds = adr.relationIds.filter((id) => id !== relationId);
        }
      }
    }
    let touchedViews = false;
    for (const view of Object.values(nextWorkspace.views)) {
      if (view.edges?.[relationId] !== undefined) {
        delete view.edges[relationId];
        touchedViews = true;
      }
    }

    const commit = await this.commitWorkspaceMutation(ctx, nextWorkspace, {
      dryRun,
      modelOnly: !touchedViews,
    });
    if (!commit.ok) {
      return makeToolJsonResult(
        {
          error: 'Delete blocked by Hard Validation Errors (zero files modified)',
          lint: commit.lint,
        },
        true,
      );
    }

    return makeToolJsonResult({
      deletedRelationId: relationId,
      cascade,
      dryRun: commit.dryRun,
      updatedFlowIds: impactedFlowIds,
      writtenFiles: commit.writtenFiles,
      diffs: commit.diffs,
      lint: commit.lint,
    });
  }

  private async toolHealWorkspace(args: Record<string, unknown>): Promise<McpToolCallResult> {
    // 默认 dryRun: true，防止 AI 未经预览直接大面积清理
    const dryRun = readOptionalBoolean(args, 'dryRun') ?? true;
    const ctx = await this.loadContext();
    const healed = healWorkspace(ctx.workspace, {
      rawEntityFileSource: ctx.rawEntityFileSource,
    });

    if (healed.fixedCount === 0) {
      return makeToolJsonResult({
        dryRun,
        fixedCount: 0,
        fixedSummary: [],
        writtenFiles: [],
        lint: {
          errorCount: ctx.report.errors.length,
          warningCount: ctx.report.warnings.length,
        },
      });
    }

    const commit = await this.commitWorkspaceMutation(ctx, healed.workspace, {
      dryRun,
      modelOnly: false,
    });
    if (!commit.ok) {
      return makeToolJsonResult(
        {
          error: 'Heal blocked by Hard Validation Errors (zero files modified)',
          lint: commit.lint,
        },
        true,
      );
    }

    return makeToolJsonResult({
      dryRun: commit.dryRun,
      fixedCount: healed.fixedCount,
      fixedSummary: healed.fixedSummary,
      writtenFiles: commit.writtenFiles,
      diffs: commit.diffs,
      lint: commit.lint,
    });
  }
}
