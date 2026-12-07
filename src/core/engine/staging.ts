// ============================================================================
// Arch Workbench Staging Candidate Layer, Sources Config & Repo Scanner (v0.8)
// Pure TypeScript — ZERO React, Zustand, DOM, or Node.js dependencies.
// Turns engineering assets (K8s / Compose / OpenAPI / Protobuf / SQL DDL)
// into reviewable, confidence-scored candidates in `.arch/staging/candidates.yaml`
// without polluting formal `.arch/model/*.yaml` until explicitly accepted.
// ============================================================================

import yaml from 'js-yaml';
import {
  ID_PATTERN,
  isDataSchemaEntityKind,
  SUPPORTED_SCHEMA_VERSION,
} from '../schema/constants';
import type {
  Entity,
  EntityKind,
  EntityMember,
  Rect,
  Relation,
  RelationKind,
  SemanticModel,
  ViewDocument,
  WorkspaceState,
} from '../schema/types';
import {
  detectApiContractFormat,
  parseDockerComposeServices,
  parseOpenApiEndpoints,
  parseProtobufEndpoints,
  type ParsedComposeService,
} from './assetImport';
import { syncSqlDdlToWorkspace } from './ddlSync';
import { parseK8sManifests } from './k8sImport';
import { parseAppManifest } from './manifestScanner';
import { importPrismaSchemaToWorkspace } from './prismaImport';
import { measureCardBounds } from './router';
import {
  hasSourceCodeArchitectureSignals,
  isScannableSourceFile,
  parseSourceCodeSignals,
} from './sourceCodeScanner';
import { canPlaceEntityInView } from './viewRules';

export type AssetSourceKind =
  | 'docker_compose'
  | 'kubernetes'
  | 'openapi'
  | 'protobuf'
  | 'sql_ddl'
  | 'prisma_schema'
  | 'app_manifest'
  | 'source_code';

export type CandidateConfidence = 'high' | 'medium' | 'low';
export type CandidateStatus = 'pending' | 'accepted' | 'rejected';
export type CandidateItemKind = 'entity' | 'relation' | 'member';

export interface WorkspaceSourceRule {
  id: string;
  kind: AssetSourceKind;
  paths: string[];
  targetEntityId?: string;
  targetDatabaseId?: string;
}

export interface SourcesConfig {
  schemaVersion: '0.2';
  sources: WorkspaceSourceRule[];
}

export interface CandidateEvidence {
  sourceKind: AssetSourceKind;
  filePath: string;
  rule: string;
  snippet?: string;
}

export interface CandidateItem {
  id: string;
  /** 规范化的正式模型目标 ID（如 cache_redis / tbl_orders / rel_...），避免将机械 cand_ent_* ID 误写入正式模型 */
  canonicalId?: string;
  itemKind: CandidateItemKind;
  action: 'create' | 'update';
  confidence: CandidateConfidence;
  status: CandidateStatus;
  title: string;
  summary: string;
  evidence: CandidateEvidence;
  entity?: Entity;
  relation?: Relation;
  memberTarget?: {
    entityId: string;
    member: EntityMember;
  };
}

export interface StagingDocument {
  schemaVersion: '0.2';
  generatedAt: string;
  scannedFiles: string[];
  candidates: CandidateItem[];
}

export interface RepoAssetInput {
  filePath: string;
  kind: AssetSourceKind;
  content: string;
  targetEntityId?: string;
  targetDatabaseId?: string;
}

export interface RepoDriftItem {
  code:
    | 'DRIFT_MISSING_ENTITY'
    | 'DRIFT_UNDOCUMENTED_DEPENDENCY'
    | 'DRIFT_MISSING_ENDPOINT'
    | 'DRIFT_MISSING_TABLE'
    | 'DRIFT_STALE_ENTITY';
  severity: 'warning' | 'info';
  title: string;
  detail: string;
  sourceKind: AssetSourceKind;
  filePath: string;
  candidateId?: string;
  entityId?: string;
}

export interface TableCoverageReport {
  discoveredTableCount: number;
  modeledTableCount: number;
  totalModeledTableCount: number;
  coveragePercent: number;
  coveredTables: Array<{
    tableName: string;
    entityId: string;
    filePath: string;
  }>;
  missingTables: Array<{
    tableName: string;
    canonicalId: string;
    candidateId?: string;
    filePath: string;
  }>;
  extraModeledTables: Array<{
    entityId: string;
    tableName: string;
  }>;
}

export interface RepoScanResult {
  staging: StagingDocument;
  driftItems: RepoDriftItem[];
  tableCoverage: TableCoverageReport;
  summary: {
    scannedFileCount: number;
    pendingCount: number;
    highConfidenceCount: number;
    mediumConfidenceCount: number;
    lowConfidenceCount: number;
    driftCount: number;
    discoveredTableCount: number;
    modeledTableCount: number;
    tableCoveragePercent: number;
  };
}

export interface CandidateDecisionInput {
  candidateId: string;
  decision: 'accept' | 'reject';
}

export interface ApplyCandidateDecisionsResult {
  workspace: WorkspaceState;
  staging: StagingDocument;
  acceptedCount: number;
  rejectedCount: number;
  appliedEntityIds: string[];
  appliedRelationIds: string[];
}

function isPlainRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function compareAscii(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function sanitizeSlug(raw: string): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '');
  if (cleaned === '') return 'item';
  return /^[a-z]/.test(cleaned) ? cleaned : `n_${cleaned}`;
}

function normalizeMatchTokens(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function toDisplayName(raw: string): string {
  return raw
    .split(/[-_]+/)
    .filter((p) => p !== '')
    .map((p) => {
      const up = p.toUpperCase();
      if (up === 'API' || up === 'DB' || up === 'MQ' || up === 'UI' || up === 'RPC') {
        return up;
      }
      return `${p.charAt(0).toUpperCase()}${p.slice(1)}`;
    })
    .join(' ');
}

function prefixForKind(kind: EntityKind): string {
  switch (kind) {
    case 'gateway':
      return 'gw_';
    case 'database':
      return 'db_';
    case 'cache':
      return 'cache_';
    case 'queue':
      return 'mq_';
    case 'table':
      return 'tbl_';
    case 'cache_key':
      return 'ck_';
    case 'event_schema':
      return 'evt_';
    case 'external':
      return 'ext_';
    case 'domain':
      return 'dom_';
    case 'component':
      return 'cmp_';
    default:
      return 'svc_';
  }
}

function shortStableHash(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0').slice(0, 6);
}

function makeBoundedId(rawId: string, maxLen: number, fallback: string): string {
  const candidate =
    rawId.length <= maxLen
      ? rawId
      : `${rawId.slice(0, Math.max(8, maxLen - 7))}_${shortStableHash(rawId)}`;
  return ID_PATTERN.test(candidate) ? candidate : fallback;
}

/**
 * 规范化候选实体的正式模型 ID：
 * - 自动剥离机械候选前缀（cand_ent_ / cand_rel_ / cand_mem_）；
 * - 去重重复类型前缀（如 cache-redis -> cache_redis 而非 cache_cache_redis，tbl_users -> tbl_users 而非 tbl_tbl_users）。
 */
export function normalizeCanonicalEntityId(kind: EntityKind, rawName: string): string {
  const prefix = prefixForKind(kind);
  let slug = sanitizeSlug(rawName.replace(/^cand_(?:ent|rel|mem)_/i, ''));
  while (slug.startsWith(prefix) && slug.length > prefix.length) {
    slug = slug.slice(prefix.length);
  }
  return makeBoundedId(`${prefix}${slug}`, 60, `${prefix}item`);
}

function makeEntityId(kind: EntityKind, rawName: string): string {
  return normalizeCanonicalEntityId(kind, rawName);
}

function findEntityByNameOrMeta(
  name: string,
  kind: EntityKind,
  entities: Record<string, Entity>,
  k8sKind?: string,
): Entity | undefined {
  const slug = sanitizeSlug(name);
  const tokens = normalizeMatchTokens(name);
  const nameLower = name.toLowerCase();

  // 1. 优先精确匹配 (k8sKind, k8sName)，避免 ConfigMap/ServiceAccount 与同名 Deployment 互撞或重复生成
  if (k8sKind !== undefined) {
    for (const ent of Object.values(entities)) {
      if (
        ent.meta?.['k8sName']?.toLowerCase() === nameLower &&
        ent.meta?.['k8sKind']?.toLowerCase() === k8sKind.toLowerCase()
      ) {
        return ent;
      }
    }
    if (k8sKind === 'ConfigMap') {
      const cmId = makeEntityId('component', `cm_${name}`);
      if (entities[cmId] !== undefined) return entities[cmId];
      return undefined;
    }
    if (k8sKind === 'ServiceAccount') {
      const saId = makeEntityId('component', `sa_${name}`);
      if (entities[saId] !== undefined) return entities[saId];
      return undefined;
    }
  }

  const expectedId = `${prefixForKind(kind)}${slug}`;
  if (entities[expectedId] !== undefined && entities[expectedId].kind === kind) {
    return entities[expectedId];
  }
  if (entities[slug] !== undefined && entities[slug].kind === kind) {
    return entities[slug];
  }

  for (const ent of Object.values(entities)) {
    if (ent.meta?.['composeService']?.toLowerCase() === nameLower) return ent;
    if (ent.meta?.['k8sName']?.toLowerCase() === nameLower && ent.kind === kind) return ent;
    if (ent.kind === kind && normalizeMatchTokens(ent.name) === tokens) return ent;
  }
  return undefined;
}

function makeStableK8sEntityId(k8sKind: string, inferredKind: EntityKind, rawName: string): string {
  if (k8sKind === 'ConfigMap') return makeEntityId('component', `cm_${rawName}`);
  if (k8sKind === 'ServiceAccount') return makeEntityId('component', `sa_${rawName}`);
  return makeEntityId(inferredKind, rawName);
}

function inferRelationKind(targetKind: EntityKind): RelationKind {
  switch (targetKind) {
    case 'database':
    case 'cache':
      return 'data_rw';
    case 'queue':
      return 'async';
    default:
      return 'sync';
  }
}

function buildEntityObject(
  id: string,
  kind: EntityKind,
  name: string,
  summary: string,
  tech: string[],
  meta: Record<string, string>,
  parentId?: string,
): Entity {
  const common = {
    id,
    name,
    summary,
    tech,
    meta,
    ...(parentId !== undefined ? { parentId } : {}),
  };
  switch (kind) {
    case 'domain':
      return { ...common, kind: 'domain', spec: { boundaryType: 'k8s_namespace' } };
    case 'gateway':
      return { ...common, kind: 'gateway', spec: { authMode: 'JWT' } };
    case 'service':
      return { ...common, kind: 'service', spec: { deployKind: 'Stateless' } };
    case 'component':
      return { ...common, kind: 'component' };
    case 'database':
      return { ...common, kind: 'database', spec: { engine: tech[0] ?? 'PostgreSQL' } };
    case 'cache':
      return { ...common, kind: 'cache', spec: { engine: tech[0] ?? 'Redis' } };
    case 'queue':
      return { ...common, kind: 'queue', spec: { engine: tech[0] ?? 'Kafka' } };
    case 'table':
      return { ...common, kind: 'table', spec: { tableKind: 'entity' } };
    case 'cache_key':
      return { ...common, kind: 'cache_key', spec: { dataStructure: 'string', ttl: '30m' } };
    case 'event_schema':
      return { ...common, kind: 'event_schema', spec: { format: 'json' } };
    case 'external':
      return { ...common, kind: 'external', spec: { vendor: name } };
  }
}

/**
 * 零依赖轻量 Glob 匹配器：支持 `*`、`**`、`?`（统一正斜杠路径）
 */
export function matchGlobPath(filePath: string, pattern: string): boolean {
  const normFile = filePath.replace(/\\/g, '/').replace(/^\.\//, '');
  const normPat = pattern.replace(/\\/g, '/').replace(/^\.\//, '');

  let reStr = '^';
  for (let i = 0; i < normPat.length; i += 1) {
    const ch = normPat[i];
    const next = normPat[i + 1];
    const next2 = normPat[i + 2];
    if (ch === '*' && next === '*' && next2 === '/') {
      reStr += '(?:.*/)?';
      i += 2;
    } else if (ch === '*' && next === '*') {
      reStr += '.*';
      i += 1;
    } else if (ch === '*') {
      reStr += '[^/]*';
    } else if (ch === '?') {
      reStr += '[^/]';
    } else if (ch !== undefined && /[.+^${}()|[\]\\]/.test(ch)) {
      reStr += `\\${ch}`;
    } else if (ch !== undefined) {
      reStr += ch;
    }
  }
  reStr += '$';
  return new RegExp(reStr, 'i').test(normFile);
}

/**
 * 在缺少 `.arch/sources.yaml` 时，根据文件名与内容特征自动识别可摄取的工程资产类型
 */
export function classifyRepoAssetFile(
  relPath: string,
  content: string,
): AssetSourceKind | null {
  const norm = relPath.replace(/\\/g, '/').toLowerCase();
  const base = norm.split('/').pop() ?? norm;

  if (base.endsWith('.proto')) {
    return /\bservice\s+[A-Za-z0-9_]+\s*\{/.test(content) ? 'protobuf' : null;
  }

  if (base.endsWith('.sql')) {
    return /create\s+table\b/i.test(content) ? 'sql_ddl' : null;
  }

  if (base.endsWith('.prisma')) {
    return /^\s*model\s+[A-Za-z_][A-Za-z0-9_]*\s*\{/m.test(content) ? 'prisma_schema' : null;
  }

  if (
    base === 'package.json' ||
    base === 'go.mod' ||
    base === 'pom.xml' ||
    base === 'pyproject.toml' ||
    base === 'requirements.txt'
  ) {
    return parseAppManifest(relPath, content) !== null ? 'app_manifest' : null;
  }

  if (
    /^docker-compose(\.[a-z0-9_-]+)?\.ya?ml$/.test(base) ||
    /^compose(\.[a-z0-9_-]+)?\.ya?ml$/.test(base)
  ) {
    return /\bservices\s*:/.test(content) ? 'docker_compose' : null;
  }

  if (base.endsWith('.yaml') || base.endsWith('.yml') || base.endsWith('.json')) {
    if (/(?:^|\n)\s*["']?openapi["']?\s*:/m.test(content) || /(?:^|\n)\s*["']?swagger["']?\s*:/m.test(content)) {
      return 'openapi';
    }
    if (
      (base.endsWith('.yaml') || base.endsWith('.yml')) &&
      /(?:^|\n)apiVersion\s*:/m.test(content) &&
      /(?:^|\n)kind\s*:\s*(Deployment|StatefulSet|DaemonSet|CronJob|Service|Ingress|Namespace|ConfigMap|ServiceAccount|List)\b/m.test(content)
    ) {
      return 'kubernetes';
    }
  }

  if (isScannableSourceFile(relPath) && hasSourceCodeArchitectureSignals(content)) {
    const sig = parseSourceCodeSignals(relPath, content);
    if (sig.endpoints.length + sig.mqTopics.length + sig.redisKeys.length > 0) {
      return 'source_code';
    }
  }

  return null;
}

export function parseSourcesConfig(rawYaml: string): SourcesConfig {
  let loaded: unknown;
  try {
    loaded = yaml.load(rawYaml);
  } catch {
    return { schemaVersion: SUPPORTED_SCHEMA_VERSION, sources: [] };
  }
  if (!isPlainRecord(loaded) || !Array.isArray(loaded['sources'])) {
    return { schemaVersion: SUPPORTED_SCHEMA_VERSION, sources: [] };
  }
  const validKinds = new Set<string>([
    'docker_compose',
    'kubernetes',
    'openapi',
    'protobuf',
    'sql_ddl',
    'prisma_schema',
    'app_manifest',
    'source_code',
  ]);
  const rules: WorkspaceSourceRule[] = [];
  for (const item of loaded['sources']) {
    if (!isPlainRecord(item)) continue;
    const id = typeof item['id'] === 'string' && item['id'].trim() !== '' ? item['id'].trim() : `src_${rules.length + 1}`;
    const kind = typeof item['kind'] === 'string' && validKinds.has(item['kind'])
      ? (item['kind'] as AssetSourceKind)
      : null;
    if (kind === null) continue;
    const paths = Array.isArray(item['paths'])
      ? item['paths'].filter((p): p is string => typeof p === 'string' && p.trim() !== '')
      : [];
    if (paths.length === 0) continue;
    const rule: WorkspaceSourceRule = { id, kind, paths };
    if (typeof item['targetEntityId'] === 'string' && item['targetEntityId'].trim() !== '') {
      rule.targetEntityId = item['targetEntityId'].trim();
    }
    if (typeof item['targetDatabaseId'] === 'string' && item['targetDatabaseId'].trim() !== '') {
      rule.targetDatabaseId = item['targetDatabaseId'].trim();
    }
    rules.push(rule);
  }
  return { schemaVersion: SUPPORTED_SCHEMA_VERSION, sources: rules };
}

export function serializeSourcesConfig(config: SourcesConfig): string {
  const raw = yaml.dump(config, {
    indent: 2,
    lineWidth: -1,
    noRefs: true,
    noCompatMode: true,
    quotingType: '"',
    forceQuotes: false,
  });
  return `${raw.replace(/\r\n/g, '\n').trimEnd()}\n`;
}

export function parseStagingDocument(rawYaml: string): StagingDocument | null {
  let loaded: unknown;
  try {
    loaded = yaml.load(rawYaml);
  } catch {
    return null;
  }
  if (!isPlainRecord(loaded) || !Array.isArray(loaded['candidates'])) {
    return null;
  }
  const scannedFiles = Array.isArray(loaded['scannedFiles'])
    ? loaded['scannedFiles'].filter((f): f is string => typeof f === 'string')
    : [];
  const rawGenAt = loaded['generatedAt'];
  const generatedAt =
    typeof rawGenAt === 'string'
      ? rawGenAt
      : rawGenAt instanceof Date && !Number.isNaN(rawGenAt.getTime())
        ? rawGenAt.toISOString()
        : new Date().toISOString();

  const validItemKinds = new Set<string>(['entity', 'relation', 'member']);
  const validActions = new Set<string>(['create', 'update']);
  const validConfidences = new Set<string>(['high', 'medium', 'low']);
  const validStatuses = new Set<string>(['pending', 'accepted', 'rejected']);

  const candidates: CandidateItem[] = [];
  for (const rawItem of loaded['candidates']) {
    if (!isPlainRecord(rawItem)) continue;
    if (
      typeof rawItem['id'] !== 'string' ||
      typeof rawItem['itemKind'] !== 'string' ||
      !validItemKinds.has(rawItem['itemKind']) ||
      typeof rawItem['action'] !== 'string' ||
      !validActions.has(rawItem['action']) ||
      typeof rawItem['confidence'] !== 'string' ||
      !validConfidences.has(rawItem['confidence']) ||
      typeof rawItem['status'] !== 'string' ||
      !validStatuses.has(rawItem['status']) ||
      typeof rawItem['title'] !== 'string' ||
      typeof rawItem['summary'] !== 'string' ||
      !isPlainRecord(rawItem['evidence'])
    ) {
      continue;
    }
    candidates.push(rawItem as unknown as CandidateItem);
  }
  return {
    schemaVersion: SUPPORTED_SCHEMA_VERSION,
    generatedAt,
    scannedFiles,
    candidates,
  };
}

export function serializeStagingDocument(doc: StagingDocument): string {
  const sorted: StagingDocument = {
    schemaVersion: doc.schemaVersion,
    generatedAt: doc.generatedAt,
    scannedFiles: [...doc.scannedFiles].sort(compareAscii),
    candidates: [...doc.candidates].sort((a, b) => compareAscii(a.id, b.id)),
  };
  const raw = yaml.dump(sorted, {
    indent: 2,
    lineWidth: -1,
    noRefs: true,
    noCompatMode: true,
    quotingType: '"',
    forceQuotes: false,
  });
  return `${raw.replace(/\r\n/g, '\n').trimEnd()}\n`;
}

/**
 * 增量扫描合并器：仅用本次局部扫描（--paths / --changed-only）的新候选替换被重扫文件的旧条目，
 * 完整保留仓库中其余未触及文件的既有待审/已忽略候选，杜绝增量扫描误清空 staging。
 */
export function mergeIncrementalStaging(
  prevStaging: StagingDocument | null,
  nextStaging: StagingDocument,
  rescannedFiles: readonly string[],
): StagingDocument {
  if (prevStaging === null) {
    return nextStaging;
  }
  const rescannedSet = new Set<string>(
    [...rescannedFiles, ...nextStaging.scannedFiles].map((f) =>
      f.replace(/\\/g, '/').replace(/^\.\//, ''),
    ),
  );
  const mergedMap = new Map<string, CandidateItem>();
  for (const prev of prevStaging.candidates) {
    const normPath = prev.evidence.filePath.replace(/\\/g, '/').replace(/^\.\//, '');
    if (!rescannedSet.has(normPath)) {
      mergedMap.set(prev.id, prev);
    }
  }
  for (const next of nextStaging.candidates) {
    mergedMap.set(next.id, next);
  }
  const mergedFiles = Array.from(
    new Set([...prevStaging.scannedFiles, ...nextStaging.scannedFiles]),
  ).sort(compareAscii);

  return {
    schemaVersion: nextStaging.schemaVersion,
    generatedAt: nextStaging.generatedAt,
    scannedFiles: mergedFiles,
    candidates: Array.from(mergedMap.values()).sort((a, b) => compareAscii(a.id, b.id)),
  };
}

export interface RepoFileProvider {
  listRepoFiles(): Promise<string[]>;
  readRepoFile(repoRelativePath: string): Promise<string | null>;
}

export interface CollectRepoAssetsOptions {
  /** 可选：仅扫描匹配的相对路径、目录前缀或 glob 列表（用于大型 Monorepo 增量/定向扫描） */
  paths?: readonly string[];
}

function matchesAnyPathFilter(relPath: string, filters: readonly string[]): boolean {
  const normFile = relPath.replace(/\\/g, '/').replace(/^\.\//, '');
  const lowerFile = normFile.toLowerCase();
  for (const rawFilter of filters) {
    const normFilter = rawFilter.trim().replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
    if (normFilter === '') continue;
    if (normFilter.includes('*') || normFilter.includes('?')) {
      if (matchGlobPath(normFile, normFilter)) return true;
    } else {
      const lowerFilter = normFilter.toLowerCase();
      if (lowerFile === lowerFilter || lowerFile.startsWith(`${lowerFilter}/`)) {
        return true;
      }
    }
  }
  return false;
}

/**
 * 结合 `.arch/sources.yaml`（若存在）或启发式文件识别，从代码仓库自动采集可解析的工程资产清单。
 */
export async function collectRepoAssets(
  provider: RepoFileProvider,
  rawSourcesYaml?: string,
  options?: CollectRepoAssetsOptions,
): Promise<RepoAssetInput[]> {
  const rawPaths = await provider.listRepoFiles();
  const pathFilters = (options?.paths ?? []).map((p) => p.trim()).filter((p) => p !== '');
  const allPaths =
    pathFilters.length > 0
      ? rawPaths.filter((relPath) => matchesAnyPathFilter(relPath, pathFilters))
      : rawPaths;
  const sourcesCfg =
    rawSourcesYaml !== undefined && rawSourcesYaml.trim() !== ''
      ? parseSourcesConfig(rawSourcesYaml)
      : null;

  const assets: RepoAssetInput[] = [];
  const seen = new Set<string>();

  if (sourcesCfg !== null && sourcesCfg.sources.length > 0) {
    for (const rule of sourcesCfg.sources) {
      for (const relPath of allPaths) {
        if (!rule.paths.some((pat) => matchGlobPath(relPath, pat))) continue;
        const key = `${rule.kind}:${relPath}`;
        if (seen.has(key)) continue;
        const content = await provider.readRepoFile(relPath);
        if (content === null || content.length > 512_000) continue;
        seen.add(key);
        const input: RepoAssetInput = {
          filePath: relPath,
          kind: rule.kind,
          content,
        };
        if (rule.targetEntityId !== undefined) input.targetEntityId = rule.targetEntityId;
        if (rule.targetDatabaseId !== undefined) input.targetDatabaseId = rule.targetDatabaseId;
        assets.push(input);
      }
    }
    return assets;
  }

  for (const relPath of allPaths) {
    const content = await provider.readRepoFile(relPath);
    if (content === null || content.length > 512_000) continue;
    const kind = classifyRepoAssetFile(relPath, content);
    if (kind === null) continue;
    const key = `${kind}:${relPath}`;
    if (seen.has(key)) continue;
    seen.add(key);
    assets.push({ filePath: relPath, kind, content });
  }

  return assets;
}

/**
 * 扫描一组真实工程资产，与当前正式 WorkspaceState 对比，产出：
 * 1. 带置信度与证据的 StagingDocument（不修改正式 model/*.yaml）
 * 2. 结构化持续漂移报告 RepoDriftItem[]
 */
export function scanAssetsToStaging(
  workspace: WorkspaceState,
  assets: readonly RepoAssetInput[],
  existingStaging?: StagingDocument | null,
): RepoScanResult {
  const priorStatusById = new Map<string, CandidateStatus>();
  for (const prev of existingStaging?.candidates ?? []) {
    priorStatusById.set(prev.id, prev.status);
  }

  const candidateMap = new Map<string, CandidateItem>();
  const driftItems: RepoDriftItem[] = [];
  const discoveredEntityIds = new Set<string>();
  const discoveredTables = new Map<
    string,
    { tableName: string; canonicalId: string; filePath: string; candidateId?: string }
  >();
  const scannedFiles = Array.from(new Set(assets.map((a) => a.filePath))).sort(compareAscii);

  const registerCandidate = (item: Omit<CandidateItem, 'status'>): CandidateItem => {
    const existing = candidateMap.get(item.id);
    if (existing !== undefined) {
      return existing;
    }
    const prevStatus = priorStatusById.get(item.id);
    const status: CandidateStatus = prevStatus === 'rejected' ? 'rejected' : 'pending';
    const derivedCanonicalId =
      item.canonicalId ??
      (item.entity !== undefined
        ? item.entity.id
        : item.relation !== undefined
          ? item.relation.id
          : item.memberTarget !== undefined
            ? `${item.memberTarget.entityId}.${item.memberTarget.member.id}`
            : undefined);
    const full: CandidateItem = {
      ...item,
      ...(derivedCanonicalId !== undefined ? { canonicalId: derivedCanonicalId } : {}),
      status,
    };
    candidateMap.set(item.id, full);
    return full;
  };

  const hasFormalRelation = (sourceId: string, targetId: string): boolean =>
    Object.values(workspace.model.relations).some(
      (r) => r.source.entityId === sourceId && r.target.entityId === targetId,
    );

  // 1. Docker Compose 资产扫描
  for (const asset of assets.filter((a) => a.kind === 'docker_compose')) {
    let services: ParsedComposeService[];
    try {
      services = parseDockerComposeServices(asset.content);
    } catch {
      continue;
    }

    const nameToEntityId = new Map<string, { id: string; kind: EntityKind }>();
    for (const svc of services) {
      const matched = findEntityByNameOrMeta(svc.serviceName, svc.inferredKind, workspace.model.entities);
      if (matched !== undefined) {
        nameToEntityId.set(svc.serviceName, { id: matched.id, kind: matched.kind });
        discoveredEntityIds.add(matched.id);
      } else {
        const newId = makeEntityId(svc.inferredKind, svc.serviceName);
        nameToEntityId.set(svc.serviceName, { id: newId, kind: svc.inferredKind });
        discoveredEntityIds.add(newId);

        const tech = svc.image !== undefined ? [svc.image] : ['Docker'];
        const entity = buildEntityObject(
          newId,
          svc.inferredKind,
          toDisplayName(svc.serviceName),
          `Discovered from Docker Compose (${asset.filePath})`,
          tech,
          { composeService: svc.serviceName, sourceFile: asset.filePath },
        );
        const candId = `cand_ent_${newId}`;
        registerCandidate({
          id: candId,
          itemKind: 'entity',
          action: 'create',
          confidence: 'high',
          title: `新增组件 ${entity.name} (${newId})`,
          summary: `Compose 服务 "${svc.serviceName}" 尚未登记在正式模型中`,
          evidence: {
            sourceKind: 'docker_compose',
            filePath: asset.filePath,
            rule: 'compose.service',
            ...(svc.image !== undefined ? { snippet: `image: ${svc.image}` } : {}),
          },
          entity,
        });
        driftItems.push({
          code: 'DRIFT_MISSING_ENTITY',
          severity: 'warning',
          title: `未登记 Compose 服务：${svc.serviceName}`,
          detail: `${asset.filePath} 中声明了服务 "${svc.serviceName}"，但正式 .arch/model/ 中未找到对应实体。`,
          sourceKind: 'docker_compose',
          filePath: asset.filePath,
          candidateId: candId,
        });
      }
    }

    for (const svc of services) {
      const srcInfo = nameToEntityId.get(svc.serviceName);
      if (srcInfo === undefined) continue;
      for (const depName of svc.dependencies) {
        const dstInfo = nameToEntityId.get(depName);
        if (dstInfo === undefined || srcInfo.id === dstInfo.id) continue;
        if (hasFormalRelation(srcInfo.id, dstInfo.id)) continue;

        const relId = makeBoundedId(
          `rel_${sanitizeSlug(srcInfo.id)}_${sanitizeSlug(dstInfo.id)}`,
          60,
          `rel_dep_${sanitizeSlug(depName)}`,
        );
        const relKind = inferRelationKind(dstInfo.kind);
        const relation: Relation = {
          id: relId,
          kind: relKind,
          source: { entityId: srcInfo.id },
          target: { entityId: dstInfo.id },
          protocol: relKind === 'data_rw' ? 'TCP/DB' : relKind === 'async' ? 'Async' : 'HTTP/gRPC',
          label: `${svc.serviceName} -> ${depName}`,
        };
        const candId = makeBoundedId(`cand_rel_${relation.id}`, 64, `cand_rel_${shortStableHash(relation.id)}`);
        registerCandidate({
          id: candId,
          itemKind: 'relation',
          action: 'create',
          confidence: 'high',
          title: `新增依赖 ${srcInfo.id} → ${dstInfo.id}`,
          summary: `Compose 声明 "${svc.serviceName}" 依赖 "${depName}"`,
          evidence: {
            sourceKind: 'docker_compose',
            filePath: asset.filePath,
            rule: 'compose.depends_on_or_env',
            snippet: `${svc.serviceName} -> ${depName}`,
          },
          relation,
        });
        driftItems.push({
          code: 'DRIFT_UNDOCUMENTED_DEPENDENCY',
          severity: 'warning',
          title: `隐性依赖未建边：${srcInfo.id} → ${dstInfo.id}`,
          detail: `${asset.filePath} 中检测到 ${svc.serviceName} 依赖 ${depName}，但 model/relations.yaml 中缺少对应关系。`,
          sourceKind: 'docker_compose',
          filePath: asset.filePath,
          candidateId: candId,
        });
      }
    }
  }

  // 2. Kubernetes Manifest 资产扫描（跨文件聚合，支持 Deployment -> 另一文件的 ConfigMap / ServiceAccount / Service 依赖）
  const k8sAssets = assets.filter((a) => a.kind === 'kubernetes');
  const k8sParsedEntries: Array<{ filePath: string; parsed: ReturnType<typeof parseK8sManifests> }> = [];
  for (const asset of k8sAssets) {
    try {
      k8sParsedEntries.push({ filePath: asset.filePath, parsed: parseK8sManifests(asset.content) });
    } catch {
      continue;
    }
  }

  const nsToDomainId = new Map<string, string>();
  const workloadToEntityId = new Map<string, { id: string; kind: EntityKind }>();
  const configMapToEntityId = new Map<string, { id: string; kind: EntityKind }>();
  const serviceAccountToEntityId = new Map<string, { id: string; kind: EntityKind }>();
  const workloadSourceFile = new Map<string, string>();

  // 优先收集单文件精确证据依赖，再补充跨文件联合解析发现的跨文件依赖，避免跨文件 fallback 路径覆盖单文件精确证据
  const combinedK8sDeps: Array<{
    filePath: string;
    dep: ReturnType<typeof parseK8sManifests>['dependencies'][number];
  }> = [];

  for (const { filePath, parsed: parsedK8s } of k8sParsedEntries) {
    for (const ns of parsedK8s.namespaces) {
      if (nsToDomainId.has(ns)) continue;
      const existingNs = findEntityByNameOrMeta(ns, 'domain', workspace.model.entities, 'Namespace');
      if (existingNs !== undefined) {
        nsToDomainId.set(ns, existingNs.id);
        discoveredEntityIds.add(existingNs.id);
      } else {
        const domId = makeEntityId('domain', ns);
        nsToDomainId.set(ns, domId);
        discoveredEntityIds.add(domId);
        const entity = buildEntityObject(
          domId,
          'domain',
          `${toDisplayName(ns)} Namespace`,
          `Kubernetes namespace "${ns}" (${filePath})`,
          ['Kubernetes'],
          { k8sName: ns, k8sKind: 'Namespace', sourceFile: filePath },
        );
        registerCandidate({
          id: `cand_ent_${domId}`,
          itemKind: 'entity',
          action: 'create',
          confidence: 'high',
          title: `新增 K8s 命名空间域 ${entity.name} (${domId})`,
          summary: `来自 ${filePath} 的 Kubernetes Namespace "${ns}"`,
          evidence: {
            sourceKind: 'kubernetes',
            filePath,
            rule: 'k8s.Namespace',
          },
          entity,
        });
      }
    }

    for (const w of parsedK8s.workloads) {
      if (w.k8sKind === 'Namespace') continue;
      const targetMap =
        w.k8sKind === 'ConfigMap'
          ? configMapToEntityId
          : w.k8sKind === 'ServiceAccount'
            ? serviceAccountToEntityId
            : workloadToEntityId;

      if (w.k8sKind !== 'ConfigMap' && w.k8sKind !== 'ServiceAccount' && !workloadSourceFile.has(w.name)) {
        workloadSourceFile.set(w.name, filePath);
      }

      if (targetMap.has(w.name)) continue;

      const matched = findEntityByNameOrMeta(
        w.name,
        w.inferredKind,
        workspace.model.entities,
        w.k8sKind,
      );
      if (matched !== undefined) {
        targetMap.set(w.name, { id: matched.id, kind: matched.kind });
        discoveredEntityIds.add(matched.id);
      } else {
        const newId = makeStableK8sEntityId(w.k8sKind, w.inferredKind, w.name);
        targetMap.set(w.name, { id: newId, kind: w.inferredKind });
        discoveredEntityIds.add(newId);
        const tech =
          w.k8sKind === 'ConfigMap'
            ? ['Kubernetes', 'ConfigMap']
            : w.k8sKind === 'ServiceAccount'
              ? ['Kubernetes', 'RBAC']
              : w.image !== undefined
                ? [w.image, 'Kubernetes']
                : ['Kubernetes'];
        const parentDom = nsToDomainId.get(w.namespace);
        const displayName =
          w.k8sKind === 'ConfigMap'
            ? `${toDisplayName(w.name)} (ConfigMap)`
            : w.k8sKind === 'ServiceAccount'
              ? `${toDisplayName(w.name)} (SA)`
              : toDisplayName(w.name);
        const entity = buildEntityObject(
          newId,
          w.inferredKind,
          displayName,
          `K8s ${w.k8sKind} (${w.namespace}) from ${filePath}`,
          tech,
          { k8sName: w.name, k8sKind: w.k8sKind, sourceFile: filePath },
          parentDom,
        );
        const candId = `cand_ent_${newId}`;
        registerCandidate({
          id: candId,
          itemKind: 'entity',
          action: 'create',
          confidence: w.confidence,
          title: `新增 K8s ${w.k8sKind} ${entity.name} (${newId})`,
          summary: `Manifest 声明了 ${w.k8sKind}/${w.name}（namespace: ${w.namespace}）`,
          evidence: {
            sourceKind: 'kubernetes',
            filePath,
            rule: w.rule,
            ...(w.image !== undefined ? { snippet: `image: ${w.image}` } : {}),
          },
          entity,
        });
        driftItems.push({
          code: 'DRIFT_MISSING_ENTITY',
          severity: 'warning',
          title: `未登记 K8s ${w.k8sKind}：${w.name}`,
          detail: `${filePath} 中声明了 ${w.k8sKind} "${w.name}"，尚未进入正式模型。`,
          sourceKind: 'kubernetes',
          filePath,
          candidateId: candId,
        });
      }
    }

    for (const dep of parsedK8s.dependencies) {
      combinedK8sDeps.push({ filePath, dep });
    }
  }

  // 合并全仓 K8s YAML 为一次联合解析，以捕获跨文件的环境变量/Service/Ingress 引用（追加在单文件之后）
  if (k8sAssets.length > 1) {
    try {
      const mergedK8s = parseK8sManifests(k8sAssets.map((a) => a.content).join('\n---\n'));
      const fallbackPath = k8sAssets[0]?.filePath ?? 'kubernetes';
      for (const dep of mergedK8s.dependencies) {
        combinedK8sDeps.push({
          filePath: workloadSourceFile.get(dep.sourceName) ?? fallbackPath,
          dep,
        });
      }
    } catch {
      // 单文件解析结果兜底
    }
  }

  const seenK8sRelPair = new Set<string>();
  for (const { filePath, dep } of combinedK8sDeps) {
    const src = workloadToEntityId.get(dep.sourceName);
    const dst =
      dep.targetK8sKind === 'ConfigMap'
        ? configMapToEntityId.get(dep.targetName)
        : dep.targetK8sKind === 'ServiceAccount'
          ? serviceAccountToEntityId.get(dep.targetName)
          : workloadToEntityId.get(dep.targetName);
    if (src === undefined || dst === undefined || src.id === dst.id) continue;
    const pairKey = `${src.id}->${dst.id}`;
    if (seenK8sRelPair.has(pairKey)) continue;
    seenK8sRelPair.add(pairKey);
    if (hasFormalRelation(src.id, dst.id)) continue;

    const relId = makeBoundedId(
      `rel_${sanitizeSlug(src.id)}_${sanitizeSlug(dst.id)}`,
      60,
      `rel_k8s_${sanitizeSlug(dep.targetName)}`,
    );
    const relKind: RelationKind =
      dep.targetK8sKind === 'ConfigMap' || dep.targetK8sKind === 'ServiceAccount'
        ? 'depends'
        : inferRelationKind(dst.kind);
    const relation: Relation = {
      id: relId,
      kind: relKind,
      source: { entityId: src.id },
      target: { entityId: dst.id },
      protocol: dep.protocol,
      label: dep.label,
    };
    const candId = makeBoundedId(`cand_rel_${relation.id}`, 64, `cand_rel_${shortStableHash(relation.id)}`);
    registerCandidate({
      id: candId,
      itemKind: 'relation',
      action: 'create',
      confidence: dep.confidence,
      title: `新增 K8s 调用边 ${src.id} → ${dst.id}`,
      summary: `通过 ${dep.rule} 推断 ${dep.sourceName} 依赖 ${dep.targetName}`,
      evidence: {
        sourceKind: 'kubernetes',
        filePath,
        rule: dep.rule,
        ...(dep.evidenceSnippet !== undefined ? { snippet: dep.evidenceSnippet } : {}),
      },
      relation,
    });
    driftItems.push({
      code: 'DRIFT_UNDOCUMENTED_DEPENDENCY',
      severity: 'warning',
      title: `未建边 K8s 依赖：${src.id} → ${dst.id}`,
      detail: `${filePath}（${dep.rule}）检测到依赖线索 ${dep.evidenceSnippet ?? `${dep.sourceName} -> ${dep.targetName}`}。`,
      sourceKind: 'kubernetes',
      filePath,
      candidateId: candId,
    });
  }

  // 3. OpenAPI / Protobuf 契约扫描 -> 匹配正式实体及本轮刚发现的 Compose/K8s 候选服务实体，单轮即可产出 Endpoint 候选
  const knownServiceEntities: Record<string, Entity> = { ...workspace.model.entities };
  for (const cand of candidateMap.values()) {
    if (
      cand.itemKind === 'entity' &&
      cand.entity !== undefined &&
      (cand.entity.kind === 'service' || cand.entity.kind === 'gateway') &&
      knownServiceEntities[cand.entity.id] === undefined
    ) {
      knownServiceEntities[cand.entity.id] = cand.entity;
    }
  }

  for (const asset of assets.filter((a) => a.kind === 'openapi' || a.kind === 'protobuf')) {
    let apiFormat: 'openapi' | 'protobuf';
    let endpoints: ReturnType<typeof parseProtobufEndpoints>;
    try {
      apiFormat =
        asset.kind === 'protobuf'
          ? 'protobuf'
          : asset.kind === 'openapi'
            ? 'openapi'
            : detectApiContractFormat(asset.content);
      endpoints =
        apiFormat === 'protobuf'
          ? parseProtobufEndpoints(asset.content)
          : parseOpenApiEndpoints(asset.content);
    } catch {
      continue;
    }
    const baseName = (asset.filePath.split('/').pop() ?? '').replace(/\.(proto|ya?ml|json)$/i, '');
    const matchServiceEntityByHint = (hint: string): Entity | undefined => {
      const direct =
        findEntityByNameOrMeta(hint, 'service', knownServiceEntities) ??
        findEntityByNameOrMeta(hint, 'gateway', knownServiceEntities);
      if (direct !== undefined) return direct;
      const compactHint = hint.toLowerCase().replace(/[^a-z0-9]/g, '');
      const strippedHint = compactHint.replace(/service$/, '');
      for (const ent of Object.values(knownServiceEntities)) {
        if (ent.kind !== 'service' && ent.kind !== 'gateway') continue;
        const compactId = ent.id.replace(/^(svc_|gw_)/, '').replace(/[^a-z0-9]/g, '');
        const strippedId = compactId.replace(/service$/, '');
        const compactName = ent.name.toLowerCase().replace(/[^a-z0-9]/g, '');
        const strippedName = compactName.replace(/service$/, '');
        const compactK8s = (ent.meta?.['k8sName'] ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
        const compactCompose = (ent.meta?.['composeService'] ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
        if (
          compactId === compactHint ||
          compactName === compactHint ||
          compactK8s === compactHint ||
          compactCompose === compactHint ||
          (strippedHint.length >= 2 &&
            (compactId === strippedHint ||
              strippedId === strippedHint ||
              compactId === `${strippedHint}service` ||
              strippedName === strippedHint ||
              compactK8s === strippedHint ||
              compactK8s === `${strippedHint}service` ||
              compactCompose === strippedHint ||
              compactCompose === `${strippedHint}service`))
        ) {
          return ent;
        }
      }
      return undefined;
    };

    const fileFallbackTarget =
      (asset.targetEntityId !== undefined ? knownServiceEntities[asset.targetEntityId] : undefined) ??
      matchServiceEntityByHint(baseName) ??
      Object.values(knownServiceEntities).find((e) => e.kind === 'service' || e.kind === 'gateway');

    for (const ep of endpoints) {
      let targetEnt: Entity | undefined;
      let matchedByServiceBlock = false;
      if (asset.targetEntityId !== undefined) {
        targetEnt = knownServiceEntities[asset.targetEntityId];
      } else if (apiFormat === 'protobuf' && ep.serviceName !== undefined) {
        // 单 .proto 包含多 service 块（如 demo.proto 内含 CartService/PaymentService/Health）：
        // 按每个 service 块名精确路由到对应实体，未命中任何实体（如 grpc.health.v1.Health）直接跳过避免误挂
        targetEnt = matchServiceEntityByHint(ep.serviceName);
        if (targetEnt === undefined) {
          // 若文件名本身匹配到了明确服务且 .proto 仅含 1 个 service 块，则仍允许归入该文件对应服务
          const distinctServices = new Set(endpoints.map((x) => x.serviceName).filter(Boolean));
          if (distinctServices.size === 1) {
            targetEnt = matchServiceEntityByHint(baseName);
          }
        } else {
          matchedByServiceBlock = true;
        }
      } else {
        targetEnt = fileFallbackTarget;
      }

      if (targetEnt === undefined) continue;
      const existingNames = new Set((targetEnt.members ?? []).map((m) => m.name.toLowerCase()));
      if (existingNames.has(ep.name.toLowerCase())) continue;
      const memberId = makeBoundedId(`ep_${sanitizeSlug(ep.name)}`, 60, 'ep_item');
      const member: EntityMember = {
        id: memberId,
        name: ep.name,
        kind: 'endpoint',
        ...(ep.dataType !== undefined ? { dataType: ep.dataType } : {}),
        ...(ep.description !== undefined ? { description: ep.description } : {}),
        ...(ep.contractRef !== undefined ? { contractRef: `${asset.filePath}${ep.contractRef}` } : {}),
        ...(ep.requestFields !== undefined ? { requestFields: ep.requestFields } : {}),
        ...(ep.responseFields !== undefined ? { responseFields: ep.responseFields } : {}),
      };
      const candId = makeBoundedId(
        `cand_mem_${targetEnt.id}_${member.id}`,
        64,
        `cand_mem_${shortStableHash(`${targetEnt.id}_${member.id}`)}`,
      );
      registerCandidate({
        id: candId,
        itemKind: 'member',
        action: 'create',
        confidence: asset.targetEntityId !== undefined || matchedByServiceBlock ? 'high' : 'medium',
        title: `新增接口 ${targetEnt.id}.${ep.name}`,
        summary: `从 ${asset.filePath}${ep.serviceName !== undefined ? `#${ep.serviceName}` : ''}（${apiFormat.toUpperCase()}）解析出的未登记端点`,
        evidence: {
          sourceKind: asset.kind,
          filePath: asset.filePath,
          rule: `${apiFormat}.endpoint`,
          snippet: ep.serviceName !== undefined ? `${ep.serviceName}.${ep.name}` : ep.name,
        },
        memberTarget: {
          entityId: targetEnt.id,
          member,
        },
      });
      driftItems.push({
        code: 'DRIFT_MISSING_ENDPOINT',
        severity: 'warning',
        title: `契约端点未登记：${ep.name}`,
        detail: `${asset.filePath} 定义了 ${ep.serviceName !== undefined ? `${ep.serviceName}.${ep.name}` : ep.name}，尚未同步至实体 ${targetEnt.name} (${targetEnt.id})。`,
        sourceKind: asset.kind,
        filePath: asset.filePath,
        candidateId: candId,
        entityId: targetEnt.id,
      });
    }
  }

  // 4. SQL DDL 扫描 -> 按目标库累积上下文以支持跨文件外键，同时保留单文件精确证据（不修改原 workspace）
  const sqlWsByDb = new Map<string, WorkspaceState>();
  for (const asset of assets.filter((a) => a.kind === 'sql_ddl')) {
    const dbEnt =
      (asset.targetDatabaseId !== undefined
        ? workspace.model.entities[asset.targetDatabaseId]
        : undefined) ??
      Object.values(workspace.model.entities).find((e) => e.kind === 'database');
    const erView = Object.values(workspace.views).find((v) => v.kind === 'er');
    // 若当前正式模型中尚无 database 实体，传空字符串以避免硬塞不存在的 db_main 制造 W_DANGLING_PARENT
    const dbId = dbEnt?.id ?? '';
    const erViewId = erView?.id ?? Object.keys(workspace.views)[0] ?? 'view_er';
    const baseSqlWs = sqlWsByDb.get(dbId) ?? workspace;
    const beforeEntityIds = new Set(Object.keys(baseSqlWs.model.entities));
    const beforeRelationIds = new Set(Object.keys(baseSqlWs.model.relations));

    let synced;
    try {
      synced = syncSqlDdlToWorkspace(baseSqlWs, dbId, erViewId, asset.content);
    } catch {
      continue;
    }
    sqlWsByDb.set(dbId, synced.workspace);

    // 记录本次 SQL DDL 发现的全部数据表（含已建模与未建模），用于精准计算表覆盖率
    for (const tableName of [...synced.addedTables, ...synced.updatedTables]) {
      const key = tableName.toLowerCase();
      if (!discoveredTables.has(key)) {
        discoveredTables.set(key, {
          tableName,
          canonicalId: normalizeCanonicalEntityId('table', tableName),
          filePath: asset.filePath,
        });
      }
    }

    for (const [tableId, tbl] of Object.entries(synced.workspace.model.entities)) {
      if (beforeEntityIds.has(tableId) || tbl.kind !== 'table') continue;
      const candId = makeBoundedId(`cand_ent_${tableId}`, 64, `cand_ent_${shortStableHash(tableId)}`);
      discoveredTables.set(tbl.name.toLowerCase(), {
        tableName: tbl.name,
        canonicalId: tableId,
        filePath: asset.filePath,
        candidateId: candId,
      });
      registerCandidate({
        id: candId,
        itemKind: 'entity',
        action: 'create',
        confidence: 'high',
        title: `新增数据表 ${tbl.name} (${tableId})`,
        summary: `从 PostgreSQL DDL (${asset.filePath}) 解析出 ${tbl.members?.length ?? 0} 个字段`,
        evidence: {
          sourceKind: 'sql_ddl',
          filePath: asset.filePath,
          rule: 'sql.create_table',
          snippet: `CREATE TABLE ${tbl.name}`,
        },
        entity: tbl,
      });
      driftItems.push({
        code: 'DRIFT_MISSING_TABLE',
        severity: 'warning',
        title: `未登记数据表：${tbl.name}`,
        detail: `${asset.filePath} 包含 CREATE TABLE ${tbl.name}，尚未同步至 model/schemas.yaml。`,
        sourceKind: 'sql_ddl',
        filePath: asset.filePath,
        candidateId: candId,
      });
    }

    for (const [relId, rel] of Object.entries(synced.workspace.model.relations)) {
      if (beforeRelationIds.has(relId)) continue;
      if (rel.kind !== 'foreign_key') continue;
      const candId = makeBoundedId(`cand_rel_${relId}`, 64, `cand_rel_${shortStableHash(relId)}`);
      registerCandidate({
        id: candId,
        itemKind: 'relation',
        action: 'create',
        confidence: 'high',
        title: `新增外键 ${rel.source.entityId} → ${rel.target.entityId}`,
        summary: `从 PostgreSQL DDL (${asset.filePath}) 解析出的外键约束`,
        evidence: {
          sourceKind: 'sql_ddl',
          filePath: asset.filePath,
          rule: 'sql.foreign_key',
        },
        relation: rel,
      });
    }
  }

  // 4b. Prisma Schema 扫描 -> 高置信生成数据表与外键候选（支持复用既有 database 实体）
  for (const asset of assets.filter((a) => a.kind === 'prisma_schema')) {
    const dbEnt =
      (asset.targetDatabaseId !== undefined
        ? workspace.model.entities[asset.targetDatabaseId]
        : undefined) ??
      Object.values(workspace.model.entities).find((e) => e.kind === 'database');
    const beforeEntityIds = new Set(Object.keys(workspace.model.entities));
    const beforeRelationIds = new Set(Object.keys(workspace.model.relations));

    let imported;
    try {
      imported = importPrismaSchemaToWorkspace(workspace, asset.content, {
        ...(dbEnt !== undefined ? { databaseEntityId: dbEnt.id } : {}),
        autoLayout: false,
      });
    } catch {
      continue;
    }

    // 记录 Prisma Schema 中发现的全部模型表（含已建模与未建模），用于表覆盖率统计
    for (const [entId, ent] of Object.entries(imported.workspace.model.entities)) {
      if (ent.kind !== 'table') continue;
      const key = ent.name.toLowerCase();
      if (!discoveredTables.has(key)) {
        discoveredTables.set(key, {
          tableName: ent.name,
          canonicalId: entId,
          filePath: asset.filePath,
        });
      }
    }

    for (const [entId, ent] of Object.entries(imported.workspace.model.entities)) {
      if (beforeEntityIds.has(entId)) continue;
      if (ent.kind !== 'table' && ent.kind !== 'database') continue;
      const candId = makeBoundedId(`cand_ent_${entId}`, 64, `cand_ent_${shortStableHash(entId)}`);
      if (ent.kind === 'table') {
        discoveredTables.set(ent.name.toLowerCase(), {
          tableName: ent.name,
          canonicalId: entId,
          filePath: asset.filePath,
          candidateId: candId,
        });
      }
      registerCandidate({
        id: candId,
        itemKind: 'entity',
        action: 'create',
        confidence: 'high',
        title:
          ent.kind === 'database'
            ? `新增数据库 ${ent.name} (${entId})`
            : `新增数据表 ${ent.name} (${entId})`,
        summary:
          ent.kind === 'database'
            ? `从 Prisma datasource (${asset.filePath}) 解析出的数据库实体`
            : `从 Prisma Schema (${asset.filePath}) 解析出 ${ent.members?.length ?? 0} 个字段`,
        evidence: {
          sourceKind: 'prisma_schema',
          filePath: asset.filePath,
          rule: ent.kind === 'database' ? 'prisma.datasource' : 'prisma.model',
          snippet: ent.name,
        },
        entity: ent,
      });
      if (ent.kind === 'table') {
        driftItems.push({
          code: 'DRIFT_MISSING_TABLE',
          severity: 'warning',
          title: `未登记 Prisma 模型表：${ent.name}`,
          detail: `${asset.filePath} 定义了 Prisma 模型 ${ent.name}，尚未同步至 model/schemas.yaml。`,
          sourceKind: 'prisma_schema',
          filePath: asset.filePath,
          candidateId: candId,
        });
      }
    }

    for (const [relId, rel] of Object.entries(imported.workspace.model.relations)) {
      if (beforeRelationIds.has(relId) || rel.kind !== 'foreign_key') continue;
      const candId = makeBoundedId(`cand_rel_${relId}`, 64, `cand_rel_${shortStableHash(relId)}`);
      registerCandidate({
        id: candId,
        itemKind: 'relation',
        action: 'create',
        confidence: 'high',
        title: `新增外键 ${rel.source.entityId} → ${rel.target.entityId}`,
        summary: `从 Prisma @relation (${asset.filePath}) 解析出的外键约束`,
        evidence: {
          sourceKind: 'prisma_schema',
          filePath: asset.filePath,
          rule: 'prisma.relation',
        },
        relation: rel,
      });
    }
  }

  // 4c. 主流后端应用清单扫描（package.json / go.mod / pom.xml / pyproject.toml / requirements.txt）
  for (const asset of assets.filter((a) => a.kind === 'app_manifest')) {
    const manifest = parseAppManifest(asset.filePath, asset.content);
    if (manifest === null) continue;

    const existingSvc =
      findEntityByNameOrMeta(manifest.serviceName, 'service', workspace.model.entities) ??
      findEntityByNameOrMeta(manifest.serviceName, 'gateway', workspace.model.entities);
    const svcId =
      existingSvc?.id ??
      makeBoundedId(`svc_${manifest.serviceSlug}`, 56, `svc_${shortStableHash(manifest.serviceName)}`);
    discoveredEntityIds.add(svcId);

    if (existingSvc === undefined) {
      const svcEntity: Entity = {
        id: svcId,
        kind: 'service',
        name: manifest.serviceName,
        tech: manifest.tech,
        summary: `Inferred from ${asset.filePath} (${manifest.ecosystem})`,
      };
      const candId = makeBoundedId(`cand_ent_${svcId}`, 64, `cand_ent_${shortStableHash(svcId)}`);
      registerCandidate({
        id: candId,
        itemKind: 'entity',
        action: 'create',
        confidence: manifest.frameworks.length > 0 ? 'high' : 'medium',
        title: `新增后端服务 ${manifest.serviceName} (${svcId})`,
        summary: `从 ${asset.filePath} 识别技术栈：${manifest.tech.join(', ')}`,
        evidence: {
          sourceKind: 'app_manifest',
          filePath: asset.filePath,
          rule: `manifest.${manifest.ecosystem}`,
          snippet: manifest.tech.join(', '),
        },
        entity: svcEntity,
      });
      driftItems.push({
        code: 'DRIFT_MISSING_ENTITY',
        severity: 'info',
        title: `应用清单服务未登记：${manifest.serviceName}`,
        detail: `${asset.filePath} 声明了后端服务 ${manifest.serviceName}（${manifest.tech.join(' / ')}），尚未登记至架构模型。`,
        sourceKind: 'app_manifest',
        filePath: asset.filePath,
        candidateId: candId,
      });
    }

    for (const dep of manifest.dependencies) {
      const existingInfra =
        Object.values(workspace.model.entities).find(
          (e) =>
            e.kind === dep.kind &&
            (e.id === dep.id ||
              e.name.toLowerCase().includes(dep.name.toLowerCase()) ||
              (e.tech ?? []).some((t) => t.toLowerCase() === dep.name.toLowerCase())),
        ) ?? Object.values(workspace.model.entities).find((e) => e.kind === dep.kind);

      const targetInfraId = existingInfra?.id ?? dep.id;
      if (existingInfra === undefined) {
        const infraEntity: Entity = {
          id: targetInfraId,
          kind: dep.kind,
          name: dep.name,
          tech: dep.tech,
          summary: `Inferred from ${asset.filePath} (${dep.matchedPackage})`,
        };
        const infraCandId = makeBoundedId(
          `cand_ent_${targetInfraId}`,
          64,
          `cand_ent_${shortStableHash(targetInfraId)}`,
        );
        registerCandidate({
          id: infraCandId,
          itemKind: 'entity',
          action: 'create',
          confidence: 'medium',
          title: `推断基础设施 ${dep.name} (${targetInfraId})`,
          summary: `根据 ${asset.filePath} 依赖包 "${dep.matchedPackage}" 推断`,
          evidence: {
            sourceKind: 'app_manifest',
            filePath: asset.filePath,
            rule: `manifest.infra.${dep.kind}`,
            snippet: dep.matchedPackage,
          },
          entity: infraEntity,
        });
      }

      const relExists = Object.values(workspace.model.relations).some(
        (r) => r.source.entityId === svcId && r.target.entityId === targetInfraId,
      );
      if (!relExists) {
        const relId = makeBoundedId(
          `rel_${sanitizeSlug(svcId)}_${sanitizeSlug(targetInfraId)}`,
          60,
          `rel_${shortStableHash(`${svcId}_${targetInfraId}`)}`,
        );
        const relCandId = makeBoundedId(`cand_rel_${relId}`, 64, `cand_rel_${shortStableHash(relId)}`);
        const rel: Relation = {
          id: relId,
          kind: dep.relationKind,
          source: { entityId: svcId },
          target: { entityId: targetInfraId },
          protocol: dep.protocol,
          label: dep.matchedPackage,
        };
        registerCandidate({
          id: relCandId,
          itemKind: 'relation',
          action: 'create',
          confidence: 'medium',
          title: `推断依赖 ${svcId} → ${targetInfraId} (${dep.protocol})`,
          summary: `根据 ${asset.filePath} 中的 "${dep.matchedPackage}" 推断连接`,
          evidence: {
            sourceKind: 'app_manifest',
            filePath: asset.filePath,
            rule: 'manifest.dependency',
            snippet: dep.matchedPackage,
          },
          relation: rel,
        });
        driftItems.push({
          code: 'DRIFT_UNDOCUMENTED_DEPENDENCY',
          severity: 'info',
          title: `未登记依赖：${manifest.serviceName} → ${dep.name}`,
          detail: `${asset.filePath} 引入了 ${dep.matchedPackage}，但模型中尚未记录 ${svcId} → ${targetInfraId} 的关联。`,
          sourceKind: 'app_manifest',
          filePath: asset.filePath,
          candidateId: relCandId,
          entityId: svcId,
        });
      }
    }
  }

  // 4.5 源码级轻量发现（Spring Boot / NestJS / FastAPI / Flask / Gin / Echo / Express + Kafka / RabbitMQ + Redis）
  const sourceAssets = assets.filter((a) => a.kind === 'source_code');
  if (sourceAssets.length > 0) {
    // 合并正式模型与本轮已发现的实体，使首轮单次 scan 即可挂接 HTTP 路由、MQ Topic 与 Redis Key
    const combinedEntities: Record<string, Entity> = { ...workspace.model.entities };
    for (const cand of candidateMap.values()) {
      if (cand.itemKind === 'entity' && cand.entity !== undefined && combinedEntities[cand.entity.id] === undefined) {
        combinedEntities[cand.entity.id] = cand.entity;
      }
    }

    const resolveOwnerServiceForSource = (asset: RepoAssetInput): Entity | undefined => {
      if (asset.targetEntityId !== undefined && combinedEntities[asset.targetEntityId] !== undefined) {
        return combinedEntities[asset.targetEntityId];
      }
      const normPath = asset.filePath.replace(/\\/g, '/').toLowerCase();
      const segments = normPath.split('/').filter((s) => s !== '');
      const servicePool = Object.values(combinedEntities).filter(
        (e) => e.kind === 'service' || e.kind === 'gateway',
      );
      if (servicePool.length === 1) {
        return servicePool[0];
      }
      const scored = servicePool
        .map((ent) => {
          const idCore = ent.id.replace(/^(svc|gw)_/i, '').toLowerCase();
          const nameTok = normalizeMatchTokens(ent.name);
          let score = 0;
          for (const seg of segments) {
            const segBase = seg.replace(/\.[^.]+$/, '');
            const segTok = normalizeMatchTokens(segBase);
            if (segBase === idCore || segTok === nameTok) {
              score = Math.max(score, 100);
            } else if (
              idCore.length >= 3 &&
              (segBase.includes(idCore) || idCore.includes(segBase))
            ) {
              score = Math.max(score, 60);
            } else if (
              nameTok.length >= 3 &&
              (segTok.includes(nameTok) || nameTok.includes(segTok))
            ) {
              score = Math.max(score, 50);
            }
          }
          return { ent, score };
        })
        .filter((x) => x.score > 0)
        .sort((a, b) => b.score - a.score || compareAscii(a.ent.id, b.ent.id));
      return scored[0]?.ent;
    };

    const queues = Object.values(combinedEntities)
      .filter((e) => e.kind === 'queue')
      .sort((a, b) => compareAscii(a.id, b.id));
    const caches = Object.values(combinedEntities)
      .filter((e) => e.kind === 'cache')
      .sort((a, b) => compareAscii(a.id, b.id));
    const defaultQueueId = queues.length === 1 ? queues[0]?.id : undefined;
    const defaultCacheId = caches.length === 1 ? caches[0]?.id : undefined;

    for (const asset of sourceAssets) {
      const signals = parseSourceCodeSignals(asset.filePath, asset.content);
      const ownerSvc = resolveOwnerServiceForSource(asset);

      // 4.5.1 HTTP 路由 → 挂接为所属服务的 endpoint 成员候选
      if (ownerSvc !== undefined) {
        const existingEndpoints = new Set(
          (ownerSvc.members ?? [])
            .filter((m) => m.kind === 'endpoint')
            .map((m) => `${m.name.toLowerCase()} ${(m.dataType ?? '').toLowerCase()}`),
        );
        for (const ep of signals.endpoints) {
          const signature = `${ep.method} ${ep.path}`;
          const alreadyHas =
            Array.from(existingEndpoints).some(
              (sig) => sig.includes(ep.path.toLowerCase()) && sig.includes(ep.method.toLowerCase()),
            );
          if (alreadyHas) continue;
          const memSlug = sanitizeSlug(`${ep.method}_${ep.path}`);
          const memId = makeBoundedId(
            `ep_${memSlug}`,
            56,
            `ep_${shortStableHash(`${ownerSvc.id}:${signature}`)}`,
          );
          const candId = makeBoundedId(
            `cand_ep_${sanitizeSlug(ownerSvc.id)}_${memSlug}`,
            64,
            `cand_ep_${shortStableHash(`${ownerSvc.id}:${signature}`)}`,
          );
          registerCandidate({
            id: candId,
            itemKind: 'member',
            action: 'create',
            confidence: 'medium',
            title: `源码路由 ${ownerSvc.name} · ${signature}`,
            summary: `从 ${asset.filePath} (${ep.framework}) 提取 HTTP 端点 ${signature}`,
            evidence: {
              sourceKind: 'source_code',
              filePath: asset.filePath,
              rule: `source.http.${sanitizeSlug(ep.framework)}`,
              snippet: ep.snippet,
            },
            memberTarget: {
              entityId: ownerSvc.id,
              member: {
                id: memId,
                name: signature,
                kind: 'endpoint',
                dataType: 'HTTP',
              },
            },
          });
        }
      }

      // 4.5.2 MQ Topic → event_schema 实体候选 + 异步关系候选
      for (const mq of signals.mqTopics) {
        const evtSlug = sanitizeSlug(mq.topic);
        const evtId = makeBoundedId(`evt_${evtSlug}`, 60, `evt_${shortStableHash(mq.topic)}`);
        const existingEvt =
          combinedEntities[evtId] ??
          Object.values(combinedEntities).find(
            (e) =>
              e.kind === 'event_schema' &&
              (e.spec?.topicName?.toLowerCase() === mq.topic.toLowerCase() ||
                e.name.toLowerCase() === mq.topic.toLowerCase()),
          );
        const resolvedEvtId = existingEvt?.id ?? evtId;
        if (existingEvt === undefined) {
          const evtEntity: Entity = {
            id: resolvedEvtId,
            kind: 'event_schema',
            name: mq.topic,
            summary: `${mq.brokerHint} topic discovered from ${asset.filePath}`,
            ...(defaultQueueId !== undefined ? { parentId: defaultQueueId } : {}),
            spec: {
              topicName: mq.topic,
              format: 'json',
            },
          };
          combinedEntities[resolvedEvtId] = evtEntity;
          const evtCandId = makeBoundedId(
            `cand_evt_${evtSlug}`,
            64,
            `cand_evt_${shortStableHash(resolvedEvtId)}`,
          );
          registerCandidate({
            id: evtCandId,
            itemKind: 'entity',
            action: 'create',
            confidence: 'medium',
            title: `源码发现事件契约 ${mq.topic} (${resolvedEvtId})`,
            summary: `从 ${asset.filePath} 提取 ${mq.brokerHint} Topic "${mq.topic}" (${mq.role})`,
            evidence: {
              sourceKind: 'source_code',
              filePath: asset.filePath,
              rule: `source.mq.${mq.role}`,
              snippet: mq.snippet,
            },
            entity: evtEntity,
          });
        }

        if (ownerSvc !== undefined) {
          const relSourceId = mq.role === 'produce' ? ownerSvc.id : resolvedEvtId;
          const relTargetId = mq.role === 'produce' ? resolvedEvtId : ownerSvc.id;
          if (!hasFormalRelation(relSourceId, relTargetId)) {
            const relId = makeBoundedId(
              `rel_${sanitizeSlug(relSourceId)}_${sanitizeSlug(relTargetId)}`,
              60,
              `rel_${shortStableHash(`${relSourceId}->${relTargetId}`)}`,
            );
            const relCandId = makeBoundedId(`cand_rel_${relId}`, 64, `cand_rel_${shortStableHash(relId)}`);
            registerCandidate({
              id: relCandId,
              itemKind: 'relation',
              action: 'create',
              confidence: 'medium',
              title: `源码异步链路 ${relSourceId} → ${relTargetId} (${mq.brokerHint})`,
              summary: `从 ${asset.filePath} 识别 ${mq.role} Topic "${mq.topic}"`,
              evidence: {
                sourceKind: 'source_code',
                filePath: asset.filePath,
                rule: `source.mq.relation.${mq.role}`,
                snippet: mq.snippet,
              },
              relation: {
                id: relId,
                kind: 'async',
                source: { entityId: relSourceId },
                target: { entityId: relTargetId },
                protocol: mq.brokerHint,
                label: mq.role === 'produce' ? `Publish ${mq.topic}` : `Consume ${mq.topic}`,
              },
            });
          }
        }
      }

      // 4.5.3 Redis Key Pattern → cache_key 实体候选 + data_rw 关系候选
      for (const rk of signals.redisKeys) {
        const ckSlug = sanitizeSlug(rk.keyPattern);
        const ckId = makeBoundedId(`ck_${ckSlug}`, 60, `ck_${shortStableHash(rk.keyPattern)}`);
        const existingCk =
          combinedEntities[ckId] ??
          Object.values(combinedEntities).find(
            (e) =>
              e.kind === 'cache_key' &&
              (e.spec?.keyPattern?.toLowerCase() === rk.keyPattern.toLowerCase() ||
                e.name.toLowerCase() === rk.keyPattern.toLowerCase()),
          );
        const resolvedCkId = existingCk?.id ?? ckId;
        if (existingCk === undefined) {
          const ckEntity: Entity = {
            id: resolvedCkId,
            kind: 'cache_key',
            name: rk.keyPattern,
            summary: `Redis key pattern discovered from ${asset.filePath}`,
            ...(defaultCacheId !== undefined ? { parentId: defaultCacheId } : {}),
            spec: {
              keyPattern: rk.keyPattern,
              dataStructure: rk.dataStructure,
              ttl: '30m',
            },
          };
          combinedEntities[resolvedCkId] = ckEntity;
          const ckCandId = makeBoundedId(
            `cand_ck_${ckSlug}`,
            64,
            `cand_ck_${shortStableHash(resolvedCkId)}`,
          );
          registerCandidate({
            id: ckCandId,
            itemKind: 'entity',
            action: 'create',
            confidence: 'medium',
            title: `源码发现缓存键 ${rk.keyPattern} (${resolvedCkId})`,
            summary: `从 ${asset.filePath} 提取 Redis Key 模式 "${rk.keyPattern}" (${rk.dataStructure})`,
            evidence: {
              sourceKind: 'source_code',
              filePath: asset.filePath,
              rule: 'source.redis.key',
              snippet: rk.snippet,
            },
            entity: ckEntity,
          });
        }

        if (ownerSvc !== undefined && !hasFormalRelation(ownerSvc.id, resolvedCkId)) {
          const relId = makeBoundedId(
            `rel_${sanitizeSlug(ownerSvc.id)}_${sanitizeSlug(resolvedCkId)}`,
            60,
            `rel_${shortStableHash(`${ownerSvc.id}->${resolvedCkId}`)}`,
          );
          const relCandId = makeBoundedId(`cand_rel_${relId}`, 64, `cand_rel_${shortStableHash(relId)}`);
          registerCandidate({
            id: relCandId,
            itemKind: 'relation',
            action: 'create',
            confidence: 'medium',
            title: `源码缓存访问 ${ownerSvc.id} → ${resolvedCkId} (Redis)`,
            summary: `从 ${asset.filePath} 识别读写缓存键 "${rk.keyPattern}"`,
            evidence: {
              sourceKind: 'source_code',
              filePath: asset.filePath,
              rule: 'source.redis.relation',
              snippet: rk.snippet,
            },
            relation: {
              id: relId,
              kind: 'data_rw',
              source: { entityId: ownerSvc.id },
              target: { entityId: resolvedCkId },
              protocol: 'Redis',
              label: rk.keyPattern,
            },
          });
        }
      }
    }
  }

  // 5. 若扫描了基础设施编排文件（Compose 或 K8s），检测正式模型里可能陈旧的 service/gateway
  const hasInfraAsset = assets.some((a) => a.kind === 'docker_compose' || a.kind === 'kubernetes');
  if (hasInfraAsset && discoveredEntityIds.size > 0) {
    for (const ent of Object.values(workspace.model.entities)) {
      if (ent.kind !== 'service' && ent.kind !== 'gateway') continue;
      if (discoveredEntityIds.has(ent.id)) continue;
      driftItems.push({
        code: 'DRIFT_STALE_ENTITY',
        severity: 'info',
        title: `潜在陈旧组件：${ent.name} (${ent.id})`,
        detail: `正式模型包含 "${ent.name}"，但本次扫描的 Compose/K8s 编排文件中未发现对应工作负载。`,
        sourceKind: assets.some((a) => a.kind === 'kubernetes') ? 'kubernetes' : 'docker_compose',
        filePath: scannedFiles[0] ?? 'sources.yaml',
        entityId: ent.id,
      });
    }
  }

  // 已明确 reject 的候选不再触发持续漂移告警（避免 --fail-on-drift 对人工确认忽略的项反复报警）
  const activeDriftItems = driftItems.filter(
    (d) => d.candidateId === undefined || candidateMap.get(d.candidateId)?.status !== 'rejected',
  );

  const candidates = Array.from(candidateMap.values()).sort((a, b) => compareAscii(a.id, b.id));
  const pending = candidates.filter((c) => c.status === 'pending');

  // 6. 计算数据表覆盖率报告（SQL DDL / Prisma 发现表 vs 正式模型 table 实体）
  const formalTables = Object.values(workspace.model.entities).filter((e) => e.kind === 'table');
  const formalTableByName = new Map<string, Entity>();
  const formalTableById = new Map<string, Entity>();
  for (const ft of formalTables) {
    formalTableByName.set(ft.name.toLowerCase(), ft);
    formalTableById.set(ft.id, ft);
  }
  const coveredTables: TableCoverageReport['coveredTables'] = [];
  const missingTables: TableCoverageReport['missingTables'] = [];
  const matchedFormalIds = new Set<string>();

  for (const [, info] of Array.from(discoveredTables.entries()).sort(([a], [b]) =>
    compareAscii(a, b),
  )) {
    const matched =
      formalTableByName.get(info.tableName.toLowerCase()) ??
      formalTableById.get(info.canonicalId);
    if (matched !== undefined) {
      matchedFormalIds.add(matched.id);
      coveredTables.push({
        tableName: info.tableName,
        entityId: matched.id,
        filePath: info.filePath,
      });
    } else {
      missingTables.push({
        tableName: info.tableName,
        canonicalId: info.canonicalId,
        ...(info.candidateId !== undefined ? { candidateId: info.candidateId } : {}),
        filePath: info.filePath,
      });
    }
  }

  const extraModeledTables = formalTables
    .filter((ft) => !matchedFormalIds.has(ft.id))
    .map((ft) => ({ entityId: ft.id, tableName: ft.name }))
    .sort((a, b) => compareAscii(a.entityId, b.entityId));

  const discoveredTableCount = discoveredTables.size;
  const modeledTableCount = coveredTables.length;
  const coveragePercent =
    discoveredTableCount === 0
      ? 100
      : Math.round((modeledTableCount / discoveredTableCount) * 1000) / 10;

  const tableCoverage: TableCoverageReport = {
    discoveredTableCount,
    modeledTableCount,
    totalModeledTableCount: formalTables.length,
    coveragePercent,
    coveredTables,
    missingTables,
    extraModeledTables,
  };

  const staging: StagingDocument = {
    schemaVersion: SUPPORTED_SCHEMA_VERSION,
    generatedAt: new Date().toISOString(),
    scannedFiles,
    candidates,
  };

  return {
    staging,
    driftItems: activeDriftItems,
    tableCoverage,
    summary: {
      scannedFileCount: scannedFiles.length,
      pendingCount: pending.length,
      highConfidenceCount: pending.filter((c) => c.confidence === 'high').length,
      mediumConfidenceCount: pending.filter((c) => c.confidence === 'medium').length,
      lowConfidenceCount: pending.filter((c) => c.confidence === 'low').length,
      driftCount: activeDriftItems.length,
      discoveredTableCount,
      modeledTableCount,
      tableCoveragePercent: coveragePercent,
    },
  };
}

function findNonOverlappingSlot(
  view: ViewDocument,
  entities: Record<string, Entity>,
  newEntity: Entity,
): { x: number; y: number } {
  const occupied: Rect[] = [];
  for (const [eid, node] of Object.entries(view.nodes)) {
    const ent = entities[eid];
    if (ent === undefined) continue;
    const b = measureCardBounds(ent, node.x, node.y, 'standard', node.collapsed ?? false);
    occupied.push({
      x: node.x,
      y: node.y,
      width: node.width ?? b.width,
      height: node.height ?? b.height,
    });
  }
  const size = measureCardBounds(newEntity, 0, 0, 'standard', false);
  const stepX = 280;
  const stepY = 160;
  for (let row = 0; row < 20; row += 1) {
    for (let col = 0; col < 6; col += 1) {
      const x = 120 + col * stepX;
      const y = 120 + row * stepY;
      const candidate: Rect = { x, y, width: size.width, height: size.height };
      const collides = occupied.some(
        (r) =>
          candidate.x < r.x + r.width + 24 &&
          candidate.x + candidate.width + 24 > r.x &&
          candidate.y < r.y + r.height + 24 &&
          candidate.y + candidate.height + 24 > r.y,
      );
      if (!collides) {
        return { x, y };
      }
    }
  }
  return { x: 120, y: 120 + occupied.length * 40 };
}

/**
 * 将人工或 CLI/MCP 审阅后的候选决策（accept / reject）无损合并进正式 WorkspaceState。
 * 严格按 entity -> member -> relation 顺序应用，保证依赖实体先行落位、零悬空引用。
 */
export function applyCandidateDecisions(
  workspace: WorkspaceState,
  staging: StagingDocument,
  decisions: readonly CandidateDecisionInput[],
  targetViewId?: string,
): ApplyCandidateDecisionsResult {
  const decisionMap = new Map<string, 'accept' | 'reject'>();
  for (const d of decisions) {
    decisionMap.set(d.candidateId, d.decision);
  }

  const nextEntities: Record<string, Entity> = { ...workspace.model.entities };
  const nextRelations: Record<string, Relation> = { ...workspace.model.relations };
  const nextViews: Record<string, ViewDocument> = {};
  for (const [vid, v] of Object.entries(workspace.views)) {
    nextViews[vid] = { ...v, nodes: { ...v.nodes } };
  }

  const appliedEntityIds: string[] = [];
  const appliedRelationIds: string[] = [];
  let acceptedCount = 0;
  let rejectedCount = 0;

  const updatedCandidates: CandidateItem[] = staging.candidates.map((c) => ({ ...c }));
  const orderWeight: Record<CandidateItemKind, number> = { entity: 0, member: 1, relation: 2 };
  const ordered = [...updatedCandidates].sort(
    (a, b) => orderWeight[a.itemKind] - orderWeight[b.itemKind] || compareAscii(a.id, b.id),
  );

  for (const cand of ordered) {
    const decision = decisionMap.get(cand.id);
    if (decision === undefined) continue;

    if (decision === 'reject') {
      cand.status = 'rejected';
      rejectedCount += 1;
      continue;
    }

    if (cand.itemKind === 'entity' && cand.entity !== undefined) {
      const ent = cand.entity;
      nextEntities[ent.id] = { ...ent };
      appliedEntityIds.push(ent.id);

      const nextModel: SemanticModel = {
        ...workspace.model,
        entities: nextEntities,
        relations: nextRelations,
      };

      // 若指定了目标视图且实体尚不在视图中，校验视图准入规则后再分配非重叠坐标（保持 Model/View 隔离）
      const resolvedViewId =
        targetViewId !== undefined && nextViews[targetViewId] !== undefined
          ? targetViewId
          : isDataSchemaEntityKind(ent.kind)
            ? Object.values(nextViews).find(
                (v) =>
                  v.kind === 'er' &&
                  canPlaceEntityInView(nextModel, v, ent.kind, ent).allowed,
              )?.id
            : Object.values(nextViews).find(
                (v) =>
                  v.kind === 'architecture' &&
                  canPlaceEntityInView(nextModel, v, ent.kind, ent).allowed,
              )?.id;
      if (resolvedViewId !== undefined) {
        const view = nextViews[resolvedViewId];
        if (
          view !== undefined &&
          view.nodes[ent.id] === undefined &&
          ent.kind !== 'domain' &&
          canPlaceEntityInView(nextModel, view, ent.kind, ent).allowed
        ) {
          const pos = findNonOverlappingSlot(view, nextEntities, ent);
          view.nodes[ent.id] = { x: pos.x, y: pos.y };
        }
      }

      cand.status = 'accepted';
      acceptedCount += 1;
    } else if (cand.itemKind === 'member' && cand.memberTarget !== undefined) {
      const target = nextEntities[cand.memberTarget.entityId];
      if (target !== undefined) {
        const existingMembers = [...(target.members ?? [])];
        if (!existingMembers.some((m) => m.id === cand.memberTarget?.member.id)) {
          existingMembers.push(cand.memberTarget.member);
        }
        nextEntities[target.id] = { ...target, members: existingMembers };
        appliedEntityIds.push(target.id);
        cand.status = 'accepted';
        acceptedCount += 1;
      }
    } else if (cand.itemKind === 'relation' && cand.relation !== undefined) {
      const rel = cand.relation;
      if (
        nextEntities[rel.source.entityId] !== undefined &&
        nextEntities[rel.target.entityId] !== undefined
      ) {
        nextRelations[rel.id] = { ...rel };
        appliedRelationIds.push(rel.id);
        cand.status = 'accepted';
        acceptedCount += 1;
      }
    }
  }

  return {
    workspace: {
      ...workspace,
      model: {
        ...workspace.model,
        entities: nextEntities,
        relations: nextRelations,
      },
      views: nextViews,
    },
    staging: {
      ...staging,
      candidates: updatedCandidates,
    },
    acceptedCount,
    rejectedCount,
    appliedEntityIds: Array.from(new Set(appliedEntityIds)),
    appliedRelationIds: Array.from(new Set(appliedRelationIds)),
  };
}
