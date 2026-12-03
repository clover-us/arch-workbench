// ============================================================================
// Arch Workbench Architecture Fitness Rules Engine (v0.14)
// Pure TypeScript — ZERO React, Zustand, DOM, or Node.js dependencies.
// Declarative `.arch/rules.yaml` parser, deterministic serializer, and evaluator
// shared across UI LintDiagnosticsTab, `arch validate` / `arch rules` CLI,
// and MCP Server (`arch_check_rules` / `arch_pre_change_brief` / `arch_upsert_rule`).
// ============================================================================

import yaml from 'js-yaml';
import {
  isDataSchemaEntityKind,
  SUPPORTED_SCHEMA_VERSION,
  WORKSPACE_FILE_PATHS,
} from '../schema/constants';
import type {
  ArchitectureRule,
  ArchitectureRuleKind,
  ArchitectureRuleSeverity,
  DiagnosticItem,
  Entity,
  EntityKind,
  EntityRuleSelector,
  FitnessRuleReport,
  FitnessRuleViolation,
  Relation,
  RelationKind,
  RuleDegreeDirection,
  SchemaVersion,
  SecurityZone,
  SemanticModel,
  WorkspaceState,
} from '../schema/types';
import { applyEnvironmentOverlayToModel } from './overlays';
import { compareAscii } from './utils/common';

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const VALID_RULE_KINDS: ReadonlySet<string> = new Set([
  'forbid_relation',
  'require_fields',
  'forbid_cycle',
  'max_degree',
  'require_relation_policy',
]);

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

const VALID_TIERS: ReadonlySet<string> = new Set(['P0', 'P1', 'P2']);
const VALID_ZONES: ReadonlySet<string> = new Set(['public', 'dmz', 'internal', 'restricted']);
const VALID_DIRECTIONS: ReadonlySet<string> = new Set(['in', 'out', 'total']);

/** 推荐内置架构治理规则模板包（供 UI 一键载入、CLI 初始化或 AI Agent 参考） */
export const BUILTIN_ARCHITECTURE_RULE_PRESETS: readonly ArchitectureRule[] = [
  {
    id: 'rule_no_external_to_db',
    name: '禁止外部系统或网关直连数据库',
    description: '外部流量或 API 网关必须经由业务服务层访问持久化存储，严禁越层直连数据库或数据表。',
    severity: 'error',
    kind: 'forbid_relation',
    from: { kinds: ['external', 'gateway'] },
    to: { kinds: ['database', 'table'] },
    relationKinds: ['sync', 'data_rw', 'depends'],
    suggestion: '请通过业务服务（service）封装数据访问边界，移除直连边。',
  },
  {
    id: 'rule_p0_require_owner_sla',
    name: 'P0 核心服务必须声明 owner 与 sla',
    description: '核心链路上的 P0 级服务必须明确责任人（spec.owner）与可用性目标（spec.sla）。',
    severity: 'error',
    kind: 'require_fields',
    target: { kinds: ['service'], tiers: ['P0'] },
    requiredFields: ['spec.owner', 'spec.sla'],
    suggestion: '请在实体检查器或 model/entities.yaml 中补齐 spec.owner 与 spec.sla。',
  },
  {
    id: 'rule_no_sync_cycle',
    name: '禁止服务层同步调用循环依赖',
    description: '服务之间的同步调用或强依赖成环会导致级联雪崩与发布死锁。',
    severity: 'warning',
    kind: 'forbid_cycle',
    scope: { kinds: ['service', 'gateway'] },
    relationKinds: ['sync', 'depends'],
    suggestion: '请引入异步事件（async / queue）或抽取共享下游能力以打破循环依赖。',
  },
  {
    id: 'rule_cache_key_require_ttl',
    name: '缓存键结构必须声明过期策略 (ttl)',
    description: '无 TTL 的 Redis 缓存键容易引发内存泄漏与脏数据长期驻留。',
    severity: 'warning',
    kind: 'require_fields',
    target: { kinds: ['cache_key'] },
    requiredFields: ['spec.ttl'],
    suggestion: '请在 model/schemas.yaml 中为该 cache_key 补充 spec.ttl（如 30m / 24h）。',
  },
];

function dedupeSorted(items: readonly string[]): string[] {
  return Array.from(new Set(items.map((s) => s.trim()).filter((s) => s !== ''))).sort(compareAscii);
}

function normalizeSelectorObject(
  selector: EntityRuleSelector | undefined,
): Record<string, unknown> | undefined {
  if (selector === undefined) return undefined;
  const out: Record<string, unknown> = {};
  if (selector.kinds !== undefined && selector.kinds.length > 0) {
    out['kinds'] = dedupeSorted(selector.kinds);
  }
  if (selector.ids !== undefined && selector.ids.length > 0) {
    out['ids'] = dedupeSorted(selector.ids);
  }
  if (selector.excludeIds !== undefined && selector.excludeIds.length > 0) {
    out['excludeIds'] = dedupeSorted(selector.excludeIds);
  }
  if (selector.parentIds !== undefined && selector.parentIds.length > 0) {
    out['parentIds'] = dedupeSorted(selector.parentIds);
  }
  if (selector.tiers !== undefined && selector.tiers.length > 0) {
    out['tiers'] = dedupeSorted(selector.tiers);
  }
  if (selector.securityZones !== undefined && selector.securityZones.length > 0) {
    out['securityZones'] = dedupeSorted(selector.securityZones);
  }
  if (selector.namePattern !== undefined && selector.namePattern.trim() !== '') {
    out['namePattern'] = selector.namePattern.trim();
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

export function normalizeArchitectureRuleObject(
  rule: ArchitectureRule,
): Record<string, unknown> {
  const out: Record<string, unknown> = {
    id: rule.id,
    name: rule.name,
  };
  if (rule.description !== undefined && rule.description.trim() !== '') {
    out['description'] = rule.description.trim();
  }
  out['severity'] = rule.severity;
  if (rule.enabled === false) {
    out['enabled'] = false;
  }
  out['kind'] = rule.kind;

  const from = normalizeSelectorObject(rule.from);
  if (from !== undefined) out['from'] = from;
  const to = normalizeSelectorObject(rule.to);
  if (to !== undefined) out['to'] = to;
  const target = normalizeSelectorObject(rule.target);
  if (target !== undefined) out['target'] = target;
  const scope = normalizeSelectorObject(rule.scope);
  if (scope !== undefined) out['scope'] = scope;

  if (rule.relationKinds !== undefined && rule.relationKinds.length > 0) {
    out['relationKinds'] = dedupeSorted(rule.relationKinds);
  }
  if (rule.crossDomainOnly === true) {
    out['crossDomainOnly'] = true;
  }
  if (rule.protocols !== undefined && rule.protocols.length > 0) {
    out['protocols'] = dedupeSorted(rule.protocols);
  }
  if (rule.requiredFields !== undefined && rule.requiredFields.length > 0) {
    out['requiredFields'] = dedupeSorted(rule.requiredFields);
  }
  if (rule.direction !== undefined) {
    out['direction'] = rule.direction;
  }
  if (rule.max !== undefined && Number.isFinite(rule.max)) {
    out['max'] = Math.max(0, Math.round(rule.max));
  }
  if (rule.allowedRelationKinds !== undefined && rule.allowedRelationKinds.length > 0) {
    out['allowedRelationKinds'] = dedupeSorted(rule.allowedRelationKinds);
  }
  if (rule.allowedProtocols !== undefined && rule.allowedProtocols.length > 0) {
    out['allowedProtocols'] = dedupeSorted(rule.allowedProtocols);
  }
  if (rule.requireTimeoutMs === true) {
    out['requireTimeoutMs'] = true;
  }
  if (rule.maxTimeoutMs !== undefined && Number.isFinite(rule.maxTimeoutMs)) {
    out['maxTimeoutMs'] = Math.max(0, Math.round(rule.maxTimeoutMs));
  }
  if (rule.requireLabel === true) {
    out['requireLabel'] = true;
  }
  if (rule.suggestion !== undefined && rule.suggestion.trim() !== '') {
    out['suggestion'] = rule.suggestion.trim();
  }
  return out;
}

/**
 * 确定性序列化 `.arch/rules.yaml`（严格满足 UTF-8 LF、2 空格缩进、ID ASCII 升序、默认值省略与幂等律）
 */
export function serializeArchitectureRulesYaml(
  rules: readonly ArchitectureRule[],
  schemaVersion: SchemaVersion = SUPPORTED_SCHEMA_VERSION,
): string {
  const sortedRules = [...rules]
    .sort((a, b) => compareAscii(a.id, b.id))
    .map((r) => normalizeArchitectureRuleObject(r));
  const raw = yaml.dump(
    {
      schemaVersion,
      rules: sortedRules,
    },
    {
      indent: 2,
      lineWidth: -1,
      noRefs: true,
      noCompatMode: true,
      quotingType: '"',
      forceQuotes: false,
      sortKeys: false,
    },
  );
  return `${raw.replace(/\r\n/g, '\n').trimEnd()}\n`;
}

function readStringArrayStrict(obj: Record<string, unknown>, key: string): string[] | undefined {
  const v = obj[key];
  if (!Array.isArray(v)) return undefined;
  return v.filter((item): item is string => typeof item === 'string' && item.trim() !== '');
}

function parseRuleSelector(
  raw: unknown,
  filePath: string,
  ruleId: string,
  fieldLabel: string,
  diagnostics: DiagnosticItem[],
): EntityRuleSelector | undefined {
  if (!isPlainRecord(raw)) return undefined;
  const selector: EntityRuleSelector = {};

  const rawKinds = readStringArrayStrict(raw, 'kinds');
  if (rawKinds !== undefined) {
    const valid: EntityKind[] = [];
    for (const k of rawKinds) {
      if (VALID_ENTITY_KINDS.has(k)) {
        valid.push(k as EntityKind);
      } else {
        diagnostics.push({
          code: 'E_INVALID_ENUM',
          severity: 'error',
          message: `规则 "${ruleId}" 的 ${fieldLabel}.kinds 包含非法实体类型 "${k}"`,
          filePath,
          targetId: ruleId,
        });
      }
    }
    if (valid.length > 0) selector.kinds = valid;
  }

  const ids = readStringArrayStrict(raw, 'ids');
  if (ids !== undefined && ids.length > 0) selector.ids = ids;

  const excludeIds = readStringArrayStrict(raw, 'excludeIds');
  if (excludeIds !== undefined && excludeIds.length > 0) selector.excludeIds = excludeIds;

  const parentIds = readStringArrayStrict(raw, 'parentIds');
  if (parentIds !== undefined && parentIds.length > 0) selector.parentIds = parentIds;

  const rawTiers = readStringArrayStrict(raw, 'tiers');
  if (rawTiers !== undefined) {
    const tiers: Array<'P0' | 'P1' | 'P2'> = [];
    for (const t of rawTiers) {
      if (VALID_TIERS.has(t)) tiers.push(t as 'P0' | 'P1' | 'P2');
      else {
        diagnostics.push({
          code: 'E_INVALID_ENUM',
          severity: 'error',
          message: `规则 "${ruleId}" 的 ${fieldLabel}.tiers 包含非法分级 "${t}"（仅支持 P0 / P1 / P2）`,
          filePath,
          targetId: ruleId,
        });
      }
    }
    if (tiers.length > 0) selector.tiers = tiers;
  }

  const rawZones = readStringArrayStrict(raw, 'securityZones');
  if (rawZones !== undefined) {
    const zones: SecurityZone[] = [];
    for (const z of rawZones) {
      if (VALID_ZONES.has(z)) zones.push(z as SecurityZone);
      else {
        diagnostics.push({
          code: 'E_INVALID_ENUM',
          severity: 'error',
          message: `规则 "${ruleId}" 的 ${fieldLabel}.securityZones 包含非法安全域 "${z}"`,
          filePath,
          targetId: ruleId,
        });
      }
    }
    if (zones.length > 0) selector.securityZones = zones;
  }

  if (typeof raw['namePattern'] === 'string' && raw['namePattern'].trim() !== '') {
    selector.namePattern = raw['namePattern'].trim();
  }

  return Object.keys(selector).length > 0 ? selector : undefined;
}

/**
 * 反序列化 `.arch/rules.yaml`（严格校验语法、schemaVersion 与枚举，绝不因配置畸形白屏）
 */
export function parseArchitectureRulesYaml(
  rawYaml: string,
  diagnostics: DiagnosticItem[] = [],
  filePath: string = WORKSPACE_FILE_PATHS.RULES,
): ArchitectureRule[] {
  let loaded: unknown;
  try {
    loaded = yaml.load(rawYaml);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    diagnostics.push({
      code: 'E_YAML_SYNTAX',
      severity: 'error',
      message: `文件 ${filePath} YAML 语法解析失败：${msg}`,
      filePath,
    });
    return [];
  }

  if (!isPlainRecord(loaded)) {
    return [];
  }

  if (loaded['schemaVersion'] !== SUPPORTED_SCHEMA_VERSION) {
    diagnostics.push({
      code: 'E_SCHEMA_VERSION',
      severity: 'error',
      message: `文件 ${filePath} 的 schemaVersion "${String(loaded['schemaVersion'])}" 不受支持，仅支持 "${SUPPORTED_SCHEMA_VERSION}"`,
      filePath,
    });
  }

  const rawRules = loaded['rules'];
  if (!Array.isArray(rawRules)) {
    return [];
  }

  const rules: ArchitectureRule[] = [];
  const seenRuleIds = new Set<string>();
  for (let i = 0; i < rawRules.length; i += 1) {
    const item = rawRules[i];
    if (!isPlainRecord(item)) continue;
    const id = typeof item['id'] === 'string' ? item['id'].trim() : '';
    const name = typeof item['name'] === 'string' ? item['name'].trim() : '';
    const severityRaw = typeof item['severity'] === 'string' ? item['severity'].trim() : 'warning';
    const kindRaw = typeof item['kind'] === 'string' ? item['kind'].trim() : '';

    if (id === '' || name === '') continue;

    // 同一 rules.yaml 内重复 ID 必须显式报硬错误，绝不静默覆盖（写盘入口据此硬阻断）。
    if (seenRuleIds.has(id)) {
      diagnostics.push({
        code: 'E_DUPLICATE_ID',
        severity: 'error',
        message: `文件 ${filePath} 中规则 ID "${id}" 重复（第 ${i + 1} 条），仅保留首次出现，本条已忽略`,
        filePath,
        targetId: id,
      });
      continue;
    }
    // 先登记再校验其余字段：即使首条定义本身非法，后续同 ID 也会被识别为重复而非静默补位。
    seenRuleIds.add(id);

    if (severityRaw !== 'error' && severityRaw !== 'warning') {
      diagnostics.push({
        code: 'E_INVALID_ENUM',
        severity: 'error',
        message: `规则 "${id}" 的 severity "${severityRaw}" 非法，仅支持 error / warning`,
        filePath,
        targetId: id,
      });
      continue;
    }

    if (!VALID_RULE_KINDS.has(kindRaw)) {
      diagnostics.push({
        code: 'E_INVALID_ENUM',
        severity: 'error',
        message: `规则 "${id}" 的 kind "${kindRaw}" 非法，仅支持 forbid_relation / require_fields / forbid_cycle / max_degree / require_relation_policy`,
        filePath,
        targetId: id,
      });
      continue;
    }

    const rule: ArchitectureRule = {
      id,
      name,
      severity: severityRaw as ArchitectureRuleSeverity,
      kind: kindRaw as ArchitectureRuleKind,
    };

    if (typeof item['description'] === 'string' && item['description'].trim() !== '') {
      rule.description = item['description'].trim();
    }
    if (typeof item['enabled'] === 'boolean' && item['enabled'] === false) {
      rule.enabled = false;
    }

    const from = parseRuleSelector(item['from'], filePath, id, 'from', diagnostics);
    if (from !== undefined) rule.from = from;
    const to = parseRuleSelector(item['to'], filePath, id, 'to', diagnostics);
    if (to !== undefined) rule.to = to;
    const target = parseRuleSelector(item['target'], filePath, id, 'target', diagnostics);
    if (target !== undefined) rule.target = target;
    const scope = parseRuleSelector(item['scope'], filePath, id, 'scope', diagnostics);
    if (scope !== undefined) rule.scope = scope;

    const rawRelKinds = readStringArrayStrict(item, 'relationKinds');
    if (rawRelKinds !== undefined) {
      const validRels: RelationKind[] = [];
      for (const rk of rawRelKinds) {
        if (VALID_RELATION_KINDS.has(rk)) validRels.push(rk as RelationKind);
        else {
          diagnostics.push({
            code: 'E_INVALID_ENUM',
            severity: 'error',
            message: `规则 "${id}" 的 relationKinds 包含非法关系类型 "${rk}"`,
            filePath,
            targetId: id,
          });
        }
      }
      if (validRels.length > 0) rule.relationKinds = validRels;
    }

    if (item['crossDomainOnly'] === true) rule.crossDomainOnly = true;

    const protocols = readStringArrayStrict(item, 'protocols');
    if (protocols !== undefined && protocols.length > 0) rule.protocols = protocols;

    const requiredFields = readStringArrayStrict(item, 'requiredFields');
    if (requiredFields !== undefined && requiredFields.length > 0) {
      rule.requiredFields = requiredFields;
    }

    if (typeof item['direction'] === 'string') {
      if (VALID_DIRECTIONS.has(item['direction'])) {
        rule.direction = item['direction'] as RuleDegreeDirection;
      } else {
        diagnostics.push({
          code: 'E_INVALID_ENUM',
          severity: 'error',
          message: `规则 "${id}" 的 direction "${item['direction']}" 非法，仅支持 in / out / total`,
          filePath,
          targetId: id,
        });
      }
    }

    if (typeof item['max'] === 'number' && Number.isFinite(item['max'])) {
      rule.max = Math.max(0, Math.round(item['max']));
    }

    const rawAllowedRelKinds = readStringArrayStrict(item, 'allowedRelationKinds');
    if (rawAllowedRelKinds !== undefined) {
      const validAllowed: RelationKind[] = [];
      for (const rk of rawAllowedRelKinds) {
        if (VALID_RELATION_KINDS.has(rk)) validAllowed.push(rk as RelationKind);
        else {
          diagnostics.push({
            code: 'E_INVALID_ENUM',
            severity: 'error',
            message: `规则 "${id}" 的 allowedRelationKinds 包含非法关系类型 "${rk}"`,
            filePath,
            targetId: id,
          });
        }
      }
      if (validAllowed.length > 0) rule.allowedRelationKinds = validAllowed;
    }

    const allowedProtocols = readStringArrayStrict(item, 'allowedProtocols');
    if (allowedProtocols !== undefined && allowedProtocols.length > 0) {
      rule.allowedProtocols = allowedProtocols;
    }

    if (item['requireTimeoutMs'] === true) rule.requireTimeoutMs = true;
    if (typeof item['maxTimeoutMs'] === 'number' && Number.isFinite(item['maxTimeoutMs'])) {
      rule.maxTimeoutMs = Math.max(0, Math.round(item['maxTimeoutMs']));
    }
    if (item['requireLabel'] === true) rule.requireLabel = true;
    if (typeof item['suggestion'] === 'string' && item['suggestion'].trim() !== '') {
      rule.suggestion = item['suggestion'].trim();
    }

    rules.push(rule);
  }

  return rules;
}

// ----------------------------------------------------------------------------
// Evaluation Helpers (Strict Cycle-Safe Ancestor Traversal)
// ----------------------------------------------------------------------------

function collectAncestorIdsSafe(
  entity: Entity,
  entities: Record<string, Entity>,
): string[] {
  const ancestors: string[] = [];
  const visited = new Set<string>([entity.id]);
  let curr: string | undefined = entity.parentId;
  while (curr !== undefined) {
    if (visited.has(curr)) break;
    visited.add(curr);
    ancestors.push(curr);
    curr = entities[curr]?.parentId;
  }
  return ancestors;
}

/** 解析实体归属的最顶层（或最近）业务域 ID（防环） */
function resolveTopDomainId(entity: Entity, entities: Record<string, Entity>): string | null {
  if (entity.kind === 'domain') return entity.id;
  let topDomain: string | null = null;
  const visited = new Set<string>([entity.id]);
  let curr: string | undefined = entity.parentId;
  while (curr !== undefined) {
    if (visited.has(curr)) break;
    visited.add(curr);
    const parent = entities[curr];
    if (parent === undefined) break;
    if (parent.kind === 'domain') {
      topDomain = parent.id;
    }
    curr = parent.parentId;
  }
  return topDomain;
}

/** 解析实体自身或其祖先 Domain 声明的安全域（防环） */
function resolveEntitySecurityZone(
  entity: Entity,
  entities: Record<string, Entity>,
): SecurityZone | undefined {
  if (entity.kind === 'domain' && entity.spec?.securityZone !== undefined) {
    return entity.spec.securityZone;
  }
  const visited = new Set<string>([entity.id]);
  let curr: string | undefined = entity.parentId;
  while (curr !== undefined) {
    if (visited.has(curr)) break;
    visited.add(curr);
    const parent = entities[curr];
    if (parent === undefined) break;
    if (parent.kind === 'domain' && parent.spec?.securityZone !== undefined) {
      return parent.spec.securityZone;
    }
    curr = parent.parentId;
  }
  return undefined;
}

function getEntityTier(entity: Entity): 'P0' | 'P1' | 'P2' | undefined {
  if (entity.kind === 'service') {
    return entity.spec?.tier;
  }
  return undefined;
}

function matchesNamePattern(entity: Entity, pattern: string): boolean {
  const trimmed = pattern.trim();
  if (trimmed === '') return true;
  // 限制正则长度防 ReDoS；若正则无效则回退大小写不敏感子串匹配
  if (trimmed.length <= 128) {
    try {
      const re = new RegExp(trimmed, 'i');
      return re.test(entity.id) || re.test(entity.name);
    } catch {
      // fallback to substring
    }
  }
  const lower = trimmed.toLowerCase();
  return entity.id.toLowerCase().includes(lower) || entity.name.toLowerCase().includes(lower);
}

export function matchesEntityRuleSelector(
  entity: Entity,
  selector: EntityRuleSelector | undefined,
  entities: Record<string, Entity>,
): boolean {
  if (selector === undefined) return true;
  if (selector.excludeIds !== undefined && selector.excludeIds.includes(entity.id)) {
    return false;
  }
  if (selector.kinds !== undefined && selector.kinds.length > 0) {
    if (!selector.kinds.includes(entity.kind)) return false;
  }
  if (selector.ids !== undefined && selector.ids.length > 0) {
    if (!selector.ids.includes(entity.id)) return false;
  }
  if (selector.parentIds !== undefined && selector.parentIds.length > 0) {
    const ancestors = collectAncestorIdsSafe(entity, entities);
    if (!selector.parentIds.some((pid) => ancestors.includes(pid))) return false;
  }
  if (selector.tiers !== undefined && selector.tiers.length > 0) {
    const tier = getEntityTier(entity);
    if (tier === undefined || !selector.tiers.includes(tier)) return false;
  }
  if (selector.securityZones !== undefined && selector.securityZones.length > 0) {
    const zone = resolveEntitySecurityZone(entity, entities);
    if (zone === undefined || !selector.securityZones.includes(zone)) return false;
  }
  if (selector.namePattern !== undefined && selector.namePattern.trim() !== '') {
    if (!matchesNamePattern(entity, selector.namePattern)) return false;
  }
  return true;
}

function readEntityFieldPath(entity: Entity, fieldPath: string): unknown {
  const segments = fieldPath.split('.').filter((s) => s !== '');
  if (segments.length === 0) return undefined;
  let curr: unknown = entity;
  for (const seg of segments) {
    if (!isPlainRecord(curr)) return undefined;
    curr = curr[seg];
  }
  return curr;
}

function isPresentFieldValue(val: unknown): boolean {
  if (val === undefined || val === null) return false;
  if (typeof val === 'string') return val.trim() !== '';
  if (Array.isArray(val)) return val.length > 0;
  if (typeof val === 'object') return Object.keys(val).length > 0;
  return true;
}

function entitySourceFilePath(entity: Entity): string {
  return isDataSchemaEntityKind(entity.kind)
    ? WORKSPACE_FILE_PATHS.SCHEMAS
    : WORKSPACE_FILE_PATHS.ENTITIES;
}

function isCrossDomainRelation(
  src: Entity,
  tgt: Entity,
  entities: Record<string, Entity>,
): boolean {
  const srcDom = resolveTopDomainId(src, entities);
  const tgtDom = resolveTopDomainId(tgt, entities);
  return srcDom !== null && tgtDom !== null && srcDom !== tgtDom;
}

/**
 * 依赖图 DFS 最大遍历深度。超深链路（如自动生成的超大依赖网）在此截断，
 * 由调用方降级为诊断，绝不因递归过深导致 RangeError: Maximum call stack size exceeded。
 * AGENTS.md §2.8：parentId / 图遍历必须维护 visited 防环保护。
 */
export const MAX_FITNESS_GRAPH_DEPTH = 2048;

interface CycleScanResult {
  cycles: string[][];
  /** 是否因超过 MAX_FITNESS_GRAPH_DEPTH 而截断深层遍历 */
  depthLimitExceeded: boolean;
}

function findCyclesInGraph(
  nodeIds: readonly string[],
  adj: ReadonlyMap<string, readonly string[]>,
): CycleScanResult {
  const sortedNodes = [...nodeIds].sort(compareAscii);
  const color = new Map<string, 0 | 1 | 2>(); // 0=unvisited, 1=visiting, 2=done
  const visited = new Set<string>();
  const stack: string[] = [];
  const stackIdx = new Map<string, number>();
  const frames: Array<{ node: string; neighbors: readonly string[]; next: number }> = [];
  const uniqueCycleKeys = new Set<string>();
  const cycles: string[][] = [];
  let depthLimitExceeded = false;

  const pushNode = (node: string): void => {
    color.set(node, 1);
    stackIdx.set(node, stack.length);
    stack.push(node);
    visited.add(node);
    frames.push({
      node,
      neighbors: [...(adj.get(node) ?? [])].sort(compareAscii),
      next: 0,
    });
  };

  for (const root of sortedNodes) {
    if (visited.has(root)) continue;
    pushNode(root);

    // 显式栈替代递归 DFS：既保证 visited 防环，又让超深链路不会撑爆调用栈。
    while (frames.length > 0) {
      const frame = frames[frames.length - 1];
      if (frame === undefined) break;

      if (frame.next >= frame.neighbors.length) {
        frames.pop();
        stack.pop();
        stackIdx.delete(frame.node);
        color.set(frame.node, 2);
        continue;
      }

      const neighbor = frame.neighbors[frame.next];
      frame.next += 1;
      if (neighbor === undefined) continue;

      const state = color.get(neighbor) ?? 0;
      if (state === 1) {
        const start = stackIdx.get(neighbor) ?? 0;
        const cycleBody = stack.slice(start);
        // 规范化循环起始点（最小字典序节点），避免同一环路被重复报告
        let minIdx = 0;
        for (let k = 1; k < cycleBody.length; k += 1) {
          if (compareAscii(cycleBody[k]!, cycleBody[minIdx]!) < 0) minIdx = k;
        }
        const canonical = [...cycleBody.slice(minIdx), ...cycleBody.slice(0, minIdx)];
        const key = canonical.join('->');
        if (!uniqueCycleKeys.has(key)) {
          uniqueCycleKeys.add(key);
          cycles.push([...canonical, canonical[0]!]);
        }
      } else if (!visited.has(neighbor)) {
        if (stack.length >= MAX_FITNESS_GRAPH_DEPTH) {
          depthLimitExceeded = true;
          continue;
        }
        pushNode(neighbor);
      }
    }
  }

  return { cycles, depthLimitExceeded };
}

export interface EvaluateFitnessRulesOptions {
  /** 可选：覆写待评估规则集合（用于 MCP dry-run 预演新规则而不落盘） */
  rulesOverride?: readonly ArchitectureRule[];
  /** 可选：叠加指定环境 Overlay 后评估规则 */
  envOverlayId?: string | null;
}

/**
 * 评估工作区架构契约规则（`.arch/rules.yaml`），返回确定性排序的违规报告。
 * 绝不阻塞工作区基础序列化写盘；在 CI `arch validate` / UI Lint / MCP 治理中枢中统一执行。
 */
export function evaluateArchitectureRules(
  workspace: WorkspaceState,
  options: EvaluateFitnessRulesOptions = {},
): FitnessRuleReport {
  const rules = options.rulesOverride ?? workspace.rules ?? [];
  const effectiveModel: SemanticModel =
    options.envOverlayId !== undefined && options.envOverlayId !== null && options.envOverlayId !== ''
      ? applyEnvironmentOverlayToModel(workspace.model, options.envOverlayId)
      : workspace.model;

  const entities = effectiveModel.entities;
  const relations = effectiveModel.relations;
  const sortedEntityIds = Object.keys(entities).sort(compareAscii);
  const sortedRelationIds = Object.keys(relations).sort(compareAscii);

  // 统计重名实体次数：重名实体（如不同业务域下同名的 gateway / authz-server）自动附带所属域标签，
  // 让规则告警消息始终清晰可读，不再只吐出 svc_new_1 这类机器 ID。
  const entityNameCounts = new Map<string, number>();
  for (const eid of sortedEntityIds) {
    const ent = entities[eid];
    if (ent === undefined) continue;
    const key = ent.name.trim().toLowerCase();
    entityNameCounts.set(key, (entityNameCounts.get(key) ?? 0) + 1);
  }
  const formatEntityLabel = (entityId: string): string => {
    const ent = entities[entityId];
    if (ent === undefined) return entityId;
    const name = ent.name.trim() || entityId;
    const isDuplicateName = (entityNameCounts.get(name.toLowerCase()) ?? 0) > 1;
    if (isDuplicateName && ent.parentId !== undefined) {
      const parent = entities[ent.parentId];
      if (parent !== undefined && parent.name.trim() !== '') {
        return `${name} [${parent.name.trim()}]`;
      }
    }
    return name;
  };

  const violations: FitnessRuleViolation[] = [];
  const sortedRules = [...rules].sort((a, b) => compareAscii(a.id, b.id));
  let enabledRuleCount = 0;

  for (const rule of sortedRules) {
    if (rule.enabled === false) continue;
    enabledRuleCount += 1;

    switch (rule.kind) {
      case 'forbid_relation': {
        const allowedKinds = rule.relationKinds;
        const forbiddenProtos =
          rule.protocols !== undefined && rule.protocols.length > 0
            ? new Set(rule.protocols.map((p) => p.toLowerCase()))
            : null;

        for (const relId of sortedRelationIds) {
          const rel: Relation | undefined = relations[relId];
          if (rel === undefined) continue;
          if (allowedKinds !== undefined && allowedKinds.length > 0 && !allowedKinds.includes(rel.kind)) {
            continue;
          }
          if (forbiddenProtos !== null) {
            const proto = (rel.protocol ?? '').trim().toLowerCase();
            if (!forbiddenProtos.has(proto)) continue;
          }
          const src = entities[rel.source.entityId];
          const tgt = entities[rel.target.entityId];
          if (src === undefined || tgt === undefined) continue;
          if (rule.crossDomainOnly === true && !isCrossDomainRelation(src, tgt, entities)) {
            continue;
          }
          if (
            matchesEntityRuleSelector(src, rule.from, entities) &&
            matchesEntityRuleSelector(tgt, rule.to, entities)
          ) {
            violations.push({
              ruleId: rule.id,
              ruleName: rule.name,
              ruleKind: rule.kind,
              severity: rule.severity,
              message: `违反规则「${rule.name}」：禁止连线 ${formatEntityLabel(src.id)} --${rel.protocol ?? rel.kind}--> ${formatEntityLabel(tgt.id)}（${rel.id}）`,
              ...(rule.suggestion !== undefined ? { suggestion: rule.suggestion } : {}),
              filePath: WORKSPACE_FILE_PATHS.RELATIONS,
              targetId: rel.id,
              relatedIds: [src.id, tgt.id],
            });
          }
        }
        break;
      }

      case 'require_fields': {
        const reqFields = rule.requiredFields ?? [];
        if (reqFields.length === 0) break;
        for (const eid of sortedEntityIds) {
          const ent = entities[eid];
          if (ent === undefined) continue;
          if (!matchesEntityRuleSelector(ent, rule.target, entities)) continue;

          const missing = reqFields.filter((fp) => !isPresentFieldValue(readEntityFieldPath(ent, fp)));
          if (missing.length > 0) {
            violations.push({
              ruleId: rule.id,
              ruleName: rule.name,
              ruleKind: rule.kind,
              severity: rule.severity,
              message: `违反规则「${rule.name}」：实体 ${formatEntityLabel(ent.id)} (${ent.id}) 缺少必填字段 ${missing.join(', ')}`,
              ...(rule.suggestion !== undefined ? { suggestion: rule.suggestion } : {}),
              filePath: entitySourceFilePath(ent),
              targetId: ent.id,
            });
          }
        }
        break;
      }

      case 'forbid_cycle': {
        const scopedIds = sortedEntityIds.filter((eid) => {
          const ent = entities[eid];
          return ent !== undefined && matchesEntityRuleSelector(ent, rule.scope, entities);
        });
        const scopedSet = new Set(scopedIds);
        const adj = new Map<string, string[]>();
        for (const id of scopedIds) adj.set(id, []);

        for (const relId of sortedRelationIds) {
          const rel = relations[relId];
          if (rel === undefined) continue;
          if (
            rule.relationKinds !== undefined &&
            rule.relationKinds.length > 0 &&
            !rule.relationKinds.includes(rel.kind)
          ) {
            continue;
          }
          const u = rel.source.entityId;
          const v = rel.target.entityId;
          // 自环（u === v）同样是成环，必须进入规则评估；不再静默跳过。
          // 五类规则对自环均有明确语义：forbid_cycle 立即成环、max_degree 同时计入出入度、
          // require_relation_policy / forbid_relation 按源与目标选择器校验、require_fields 与边无关，
          // 因此无需为任何规则单独声明“不适用自环”。
          if (scopedSet.has(u) && scopedSet.has(v)) {
            const list = adj.get(u);
            if (list !== undefined && !list.includes(v)) {
              list.push(v);
            }
          }
        }

        const cycleScan = findCyclesInGraph(scopedIds, adj);
        for (const cyclePath of cycleScan.cycles) {
          const readableCycle = cyclePath.map((id) => formatEntityLabel(id)).join(' → ');
          violations.push({
            ruleId: rule.id,
            ruleName: rule.name,
            ruleKind: rule.kind,
            severity: rule.severity,
            message: `违反规则「${rule.name}」：检测到同步调用成环 ${readableCycle}`,
            ...(rule.suggestion !== undefined ? { suggestion: rule.suggestion } : {}),
            filePath: WORKSPACE_FILE_PATHS.RELATIONS,
            ...(cyclePath[0] !== undefined ? { targetId: cyclePath[0] } : {}),
            relatedIds: cyclePath,
          });
        }
        if (cycleScan.depthLimitExceeded) {
          // 超深依赖图降级为 warning 诊断，不伪装成规则违规，也绝不让进程栈溢出。
          violations.push({
            ruleId: rule.id,
            ruleName: rule.name,
            ruleKind: rule.kind,
            severity: 'warning',
            message: `规则「${rule.name}」的依赖图深度超过 ${MAX_FITNESS_GRAPH_DEPTH} 跳，已截断深层遍历；成环检测结果可能不完整（降级为诊断，未栈溢出）`,
            ...(rule.suggestion !== undefined ? { suggestion: rule.suggestion } : {}),
            filePath: WORKSPACE_FILE_PATHS.RELATIONS,
          });
        }
        break;
      }

      case 'max_degree': {
        const maxAllowed = rule.max ?? 10;
        const direction: RuleDegreeDirection = rule.direction ?? 'out';
        const inCount = new Map<string, number>();
        const outCount = new Map<string, number>();

        for (const relId of sortedRelationIds) {
          const rel = relations[relId];
          if (rel === undefined) continue;
          if (
            rule.relationKinds !== undefined &&
            rule.relationKinds.length > 0 &&
            !rule.relationKinds.includes(rel.kind)
          ) {
            continue;
          }
          outCount.set(rel.source.entityId, (outCount.get(rel.source.entityId) ?? 0) + 1);
          inCount.set(rel.target.entityId, (inCount.get(rel.target.entityId) ?? 0) + 1);
        }

        for (const eid of sortedEntityIds) {
          const ent = entities[eid];
          if (ent === undefined) continue;
          if (!matchesEntityRuleSelector(ent, rule.target, entities)) continue;

          const degIn = inCount.get(eid) ?? 0;
          const degOut = outCount.get(eid) ?? 0;
          const degree =
            direction === 'in' ? degIn : direction === 'out' ? degOut : degIn + degOut;
          if (degree > maxAllowed) {
            const dirLabel = direction === 'in' ? '入度' : direction === 'out' ? '出度' : '总度数';
            violations.push({
              ruleId: rule.id,
              ruleName: rule.name,
              ruleKind: rule.kind,
              severity: rule.severity,
              message: `违反规则「${rule.name}」：实体 ${formatEntityLabel(ent.id)} (${ent.id}) ${dirLabel}为 ${degree}，超过上限 ${maxAllowed}`,
              ...(rule.suggestion !== undefined ? { suggestion: rule.suggestion } : {}),
              filePath: entitySourceFilePath(ent),
              targetId: ent.id,
            });
          }
        }
        break;
      }

      case 'require_relation_policy': {
        const allowedKindsSet =
          rule.allowedRelationKinds !== undefined && rule.allowedRelationKinds.length > 0
            ? new Set(rule.allowedRelationKinds)
            : null;
        const allowedProtosSet =
          rule.allowedProtocols !== undefined && rule.allowedProtocols.length > 0
            ? new Set(rule.allowedProtocols.map((p) => p.toLowerCase()))
            : null;

        for (const relId of sortedRelationIds) {
          const rel = relations[relId];
          if (rel === undefined) continue;
          if (
            rule.relationKinds !== undefined &&
            rule.relationKinds.length > 0 &&
            !rule.relationKinds.includes(rel.kind)
          ) {
            continue;
          }
          const src = entities[rel.source.entityId];
          const tgt = entities[rel.target.entityId];
          if (src === undefined || tgt === undefined) continue;
          if (rule.crossDomainOnly === true && !isCrossDomainRelation(src, tgt, entities)) {
            continue;
          }
          if (
            !matchesEntityRuleSelector(src, rule.from, entities) ||
            !matchesEntityRuleSelector(tgt, rule.to, entities)
          ) {
            continue;
          }

          const failures: string[] = [];
          if (allowedKindsSet !== null && !allowedKindsSet.has(rel.kind)) {
            failures.push(
              `关系类型 "${rel.kind}" 不在允许列表 [${Array.from(allowedKindsSet).join(', ')}] 内`,
            );
          }
          if (allowedProtosSet !== null) {
            const proto = (rel.protocol ?? '').trim().toLowerCase();
            if (proto === '' || !allowedProtosSet.has(proto)) {
              failures.push(
                `协议 "${rel.protocol ?? '(未声明)'}" 不在允许列表 [${(rule.allowedProtocols ?? []).join(', ')}] 内`,
              );
            }
          }
          if (rule.requireTimeoutMs === true && rel.timeoutMs === undefined) {
            failures.push('未声明超时预算 timeoutMs');
          }
          if (
            rule.maxTimeoutMs !== undefined &&
            rel.timeoutMs !== undefined &&
            rel.timeoutMs > rule.maxTimeoutMs
          ) {
            failures.push(`timeoutMs=${rel.timeoutMs}ms 超过上限 ${rule.maxTimeoutMs}ms`);
          }
          if (rule.requireLabel === true && (rel.label === undefined || rel.label.trim() === '')) {
            failures.push('未声明调用说明 label');
          }

          if (failures.length > 0) {
            violations.push({
              ruleId: rule.id,
              ruleName: rule.name,
              ruleKind: rule.kind,
              severity: rule.severity,
              message: `违反规则「${rule.name}」：连线 ${formatEntityLabel(src.id)} → ${formatEntityLabel(tgt.id)}（${rel.id}）${failures.join('；')}`,
              ...(rule.suggestion !== undefined ? { suggestion: rule.suggestion } : {}),
              filePath: WORKSPACE_FILE_PATHS.RELATIONS,
              targetId: rel.id,
              relatedIds: [src.id, tgt.id],
            });
          }
        }
        break;
      }
    }
  }

  let errorCount = 0;
  let warningCount = 0;
  for (const v of violations) {
    if (v.severity === 'error') errorCount += 1;
    else warningCount += 1;
  }

  return {
    ruleCount: sortedRules.length,
    enabledRuleCount,
    errorCount,
    warningCount,
    passed: errorCount === 0,
    violations,
  };
}

/** 查询所有适用于某实体的已启用规则（即使当前未违规，也提醒 AI 编程代理不要在改代码时触碰红线） */
export function listApplicableRulesForEntity(
  workspace: WorkspaceState,
  entityId: string,
): Array<{ id: string; name: string; kind: ArchitectureRuleKind; severity: ArchitectureRuleSeverity; summary: string }> {
  const ent = workspace.model.entities[entityId];
  if (ent === undefined) return [];
  const entities = workspace.model.entities;
  const rules = [...(workspace.rules ?? [])].sort((a, b) => compareAscii(a.id, b.id));
  const applicable: Array<{
    id: string;
    name: string;
    kind: ArchitectureRuleKind;
    severity: ArchitectureRuleSeverity;
    summary: string;
  }> = [];

  for (const rule of rules) {
    if (rule.enabled === false) continue;
    let matches = false;
    if (rule.kind === 'require_fields' || rule.kind === 'max_degree') {
      matches = matchesEntityRuleSelector(ent, rule.target, entities);
    } else if (rule.kind === 'forbid_cycle') {
      matches = matchesEntityRuleSelector(ent, rule.scope, entities);
    } else if (rule.kind === 'forbid_relation' || rule.kind === 'require_relation_policy') {
      matches =
        matchesEntityRuleSelector(ent, rule.from, entities) ||
        matchesEntityRuleSelector(ent, rule.to, entities);
    }
    if (matches) {
      applicable.push({
        id: rule.id,
        name: rule.name,
        kind: rule.kind,
        severity: rule.severity,
        summary: rule.description ?? rule.suggestion ?? rule.name,
      });
    }
  }
  return applicable;
}

export function formatFitnessReportText(report: FitnessRuleReport): string {
  const status = report.passed ? 'PASS' : 'FAIL';
  const lines: string[] = [
    `[${status}] Architecture Fitness Rules (${report.enabledRuleCount}/${report.ruleCount} enabled)`,
    `  Rule Errors: ${report.errorCount} | Rule Warnings: ${report.warningCount}`,
  ];
  for (const v of report.violations) {
    const tag = v.severity === 'error' ? 'RULE_ERR ' : 'RULE_WARN';
    lines.push(`  [${tag} ${v.ruleId}] ${v.message} (${v.filePath})`);
    if (v.suggestion !== undefined) {
      lines.push(`    ↳ 建议: ${v.suggestion}`);
    }
  }
  return `${lines.join('\n')}\n`;
}

export function formatFitnessReportMarkdown(report: FitnessRuleReport): string {
  const lines: string[] = [
    `## Architecture Fitness Rules (${report.passed ? 'PASS' : 'FAIL'})`,
    '',
    `- 启用规则：${report.enabledRuleCount} / ${report.ruleCount}`,
    `- 违规统计：**${report.errorCount} Error** / **${report.warningCount} Warning**`,
    '',
  ];
  if (report.violations.length === 0) {
    lines.push('> 所有架构契约规则均已通过。');
  } else {
    lines.push('| 级别 | 规则 ID | 说明 | 目标 | 建议 |');
    lines.push('| :--- | :--- | :--- | :--- | :--- |');
    for (const v of report.violations) {
      lines.push(
        `| ${v.severity.toUpperCase()} | \`${v.ruleId}\` | ${v.message.replace(/\|/g, '\\|')} | \`${v.targetId ?? '-'}\` | ${(v.suggestion ?? '-').replace(/\|/g, '\\|')} |`,
      );
    }
  }
  return `${lines.join('\n')}\n`;
}
