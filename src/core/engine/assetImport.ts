import yaml from 'js-yaml';
import { ID_PATTERN } from '../schema/constants';
import type {
  BaseEntity,
  ContractField,
  Entity,
  EntityKind,
  EntityMember,
  Rect,
  Relation,
  RelationKind,
  ViewDocument,
  WorkspaceState,
} from '../schema/types';
import { measureCardBounds } from './router';

export interface ParsedComposeService {
  serviceName: string;
  inferredKind: EntityKind;
  image?: string;
  ports: string[];
  dependencies: string[];
}

export interface ComposeImportResult {
  workspace: WorkspaceState;
  addedEntities: string[];
  updatedEntities: string[];
  addedRelations: number;
  parsedServices: ParsedComposeService[];
}

export type ApiContractFormat = 'openapi' | 'protobuf';

export interface ApiContractImportResult {
  workspace: WorkspaceState;
  format: ApiContractFormat;
  entityId: string;
  addedMembers: string[];
  updatedMembers: string[];
}

export type DriftItemKind =
  | 'DRIFT_MISSING_ENTITY'
  | 'DRIFT_STALE_ENTITY'
  | 'DRIFT_UNDOCUMENTED_DEPENDENCY'
  | 'DRIFT_STALE_DEPENDENCY'
  | 'DRIFT_MISSING_ENDPOINT'
  | 'DRIFT_STALE_ENDPOINT'
  | 'DRIFT_CONTRACT_FIELD_MISMATCH';

export interface DriftItem {
  kind: DriftItemKind;
  severity: 'warning' | 'info';
  title: string;
  detail: string;
  sourceAsset: 'compose' | 'openapi' | 'protobuf';
  entityId?: string;
}

export interface ArchitectureDriftReport {
  checkedAt: number;
  driftCount: number;
  inSyncCount: number;
  items: DriftItem[];
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function sanitizeSlug(raw: string): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '');
  if (cleaned === '') return 'item';
  return /^[a-z]/.test(cleaned) ? cleaned : `n_${cleaned}`;
}

/**
 * 匹配键归一化：保留 Unicode 字母/数字，仅把标点、空白与符号折叠为单个空格。
 * 注意：纯符号名称（或纯 emoji）归一化后仍可能为空串，因此调用方必须使用
 * buildMatchKey 提供的稳定回退键，严禁把空串直接用于实体匹配。
 */
function normalizeMatchTokens(raw: string): string {
  return raw
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/**
 * 构建稳定且不会碰撞的实体匹配键：
 * - 归一化结果非空时使用 Unicode token；
 * - 归一化结果为空时回退到原始名称串（再退化为实体 id），
 *   从而保证「订单服务」与「用户服务」不会因为都归一化为空串而被当成同一实体。
 */
function buildMatchKey(raw: string, fallback: string): string {
  const tokens = normalizeMatchTokens(raw);
  if (tokens !== '') return `tokens:${tokens}`;
  const trimmed = raw.trim();
  return `raw:${trimmed !== '' ? trimmed : fallback}`;
}

function toDisplayName(serviceName: string): string {
  return serviceName
    .split(/[-_]+/)
    .filter((p) => p !== '')
    .map((p) => {
      const upper = p.toUpperCase();
      if (upper === 'API' || upper === 'DB' || upper === 'MQ' || upper === 'UI' || upper === 'RPC') {
        return upper;
      }
      return `${p.charAt(0).toUpperCase()}${p.slice(1)}`;
    })
    .join(' ');
}

function makeUniqueValidId(
  prefix: string,
  slug: string,
  usedIds: ReadonlySet<string>,
): string {
  const raw = `${prefix}${slug}`.slice(0, 60);
  const base = ID_PATTERN.test(raw) ? raw : `${prefix}item`;
  if (!usedIds.has(base)) return base;
  let seq = 2;
  while (seq < 10000) {
    const candidate = `${base.slice(0, 58)}_${seq}`;
    if (!usedIds.has(candidate) && ID_PATTERN.test(candidate)) {
      return candidate;
    }
    seq += 1;
  }
  return `${prefix}id_${Date.now() % 100000}`;
}

function inferEntityKindFromCompose(serviceName: string, image?: string): EntityKind {
  const haystack = `${serviceName} ${image ?? ''}`.toLowerCase();
  if (/(postgres|mysql|mariadb|mongo|clickhouse|tidb|cockroach|oracle|mssql|\bdb\b|-db$|_db$)/.test(haystack)) {
    return 'database';
  }
  if (/(redis|valkey|memcached|dragonfly|cache)/.test(haystack)) {
    return 'cache';
  }
  if (/(kafka|redpanda|rabbitmq|nats|pulsar|rocketmq|event[-_]?bus|\bmq\b)/.test(haystack)) {
    return 'queue';
  }
  if (/(envoy|nginx|traefik|kong|apisix|haproxy|gateway|\bgw\b)/.test(haystack)) {
    return 'gateway';
  }
  return 'service';
}

function inferEngineLabel(image: string | undefined, kind: EntityKind): string {
  if (image !== undefined && image.trim() !== '') {
    // 先剥离 @sha256:... digest，避免把 64 位哈希误当成版本标签
    const withoutDigest = image.split('@')[0] ?? image;
    const base = withoutDigest.split('/').pop() ?? withoutDigest;
    const [repo, tag] = base.split(':');
    const cleanRepo = repo ?? base;
    const prettyRepo = cleanRepo.charAt(0).toUpperCase() + cleanRepo.slice(1);
    return tag !== undefined && tag !== '' && tag !== 'latest'
      ? `${prettyRepo} ${tag}`
      : prettyRepo;
  }
  switch (kind) {
    case 'database':
      return 'PostgreSQL';
    case 'cache':
      return 'Redis';
    case 'queue':
      return 'Kafka';
    case 'gateway':
      return 'Envoy';
    default:
      return 'Container';
  }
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

function extractEnvStrings(rawEnv: unknown): string[] {
  if (Array.isArray(rawEnv)) {
    return rawEnv.filter((item): item is string => typeof item === 'string');
  }
  if (isPlainRecord(rawEnv)) {
    const out: string[] = [];
    for (const [k, v] of Object.entries(rawEnv)) {
      out.push(`${k}=${String(v ?? '')}`);
    }
    return out;
  }
  return [];
}

function extractDependsOn(rawDeps: unknown): string[] {
  if (Array.isArray(rawDeps)) {
    return rawDeps.filter((d): d is string => typeof d === 'string' && d.trim() !== '');
  }
  if (isPlainRecord(rawDeps)) {
    return Object.keys(rawDeps);
  }
  return [];
}

function extractPorts(rawPorts: unknown): string[] {
  if (!Array.isArray(rawPorts)) return [];
  const out: string[] = [];
  for (const item of rawPorts) {
    if (typeof item === 'string' || typeof item === 'number') {
      out.push(String(item));
    } else if (isPlainRecord(item) && item['target'] !== undefined) {
      const pub = item['published'] !== undefined ? `${String(item['published'])}:` : '';
      out.push(`${pub}${String(item['target'])}`);
    }
  }
  return out;
}

/**
 * 解析 Docker Compose YAML 中的全部服务与依赖拓扑
 */
export function parseDockerComposeServices(composeYaml: string): ParsedComposeService[] {
  let loaded: unknown;
  try {
    loaded = yaml.load(composeYaml);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`Docker Compose YAML 解析失败：${msg}`);
  }
  if (!isPlainRecord(loaded) || !isPlainRecord(loaded['services'])) {
    throw new Error('未在 Docker Compose 文件中找到有效的 services 定义');
  }

  const servicesMap = loaded['services'];
  const allServiceNames = Object.keys(servicesMap);
  const parsed: ParsedComposeService[] = [];

  for (const serviceName of allServiceNames) {
    const rawSvc = servicesMap[serviceName];
    const svcObj = isPlainRecord(rawSvc) ? rawSvc : {};
    const image = typeof svcObj['image'] === 'string' ? svcObj['image'] : undefined;
    const inferredKind = inferEntityKindFromCompose(serviceName, image);
    const ports = extractPorts(svcObj['ports']);

    const depSet = new Set<string>(
      extractDependsOn(svcObj['depends_on']).filter((d) => d !== serviceName),
    );

    // 从 environment 环境变量值中识别对其他 Compose 服务的隐式依赖
    const envLines = extractEnvStrings(svcObj['environment']);
    for (const line of envLines) {
      const eqIdx = line.indexOf('=');
      const val = (eqIdx >= 0 ? line.slice(eqIdx + 1) : line).toLowerCase();
      for (const candidate of allServiceNames) {
        if (candidate === serviceName) continue;
        const lowerCand = candidate.toLowerCase();
        // 完整主机名边界匹配，避免短词误命中
        const escaped = lowerCand.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const re = new RegExp(`(^|[^a-z0-9_-])${escaped}([^a-z0-9_-]|$)`);
        if (re.test(val)) {
          depSet.add(candidate);
        }
      }
    }

    const entry: ParsedComposeService = {
      serviceName,
      inferredKind,
      ports,
      dependencies: Array.from(depSet).sort(),
    };
    if (image !== undefined) {
      entry.image = image;
    }
    parsed.push(entry);
  }

  return parsed;
}

function isAsciiServiceName(raw: string): boolean {
  return /^[\x20-\x7e]+$/.test(raw);
}

/**
 * 将 Compose 服务名非破坏性地匹配到模型中已有实体（复用原 Entity.id）
 */
function findMatchingEntity(
  service: ParsedComposeService,
  entities: Record<string, Entity>,
): Entity | undefined {
  const targetSlug = sanitizeSlug(service.serviceName);
  const targetTokens = normalizeMatchTokens(service.serviceName);
  const targetMatchKey = buildMatchKey(service.serviceName, service.serviceName);
  // 非 ASCII 服务名（如「订单服务」）不能参与 slug/id 匹配：
  // sanitizeSlug 会把它们统一折叠成 'item'，否则不同中文服务会互相误配。
  const canMatchBySlug = isAsciiServiceName(service.serviceName) && targetTokens !== '';

  for (const ent of Object.values(entities)) {
    if (
      ent.kind === 'table' ||
      ent.kind === 'cache_key' ||
      ent.kind === 'event_schema' ||
      ent.kind === 'domain'
    ) {
      continue;
    }
    if (ent.meta?.['composeService']?.toLowerCase() === service.serviceName.toLowerCase()) {
      return ent;
    }
    if (
      canMatchBySlug &&
      (ent.id === `${prefixForKind(ent.kind)}${targetSlug}` || ent.id === targetSlug)
    ) {
      return ent;
    }
    if (buildMatchKey(ent.name, ent.id) === targetMatchKey) {
      return ent;
    }
    // 兼容简称匹配（如 order-db <-> Order DB、kafka <-> Event Bus 若 image 含 kafka）
    if (
      service.inferredKind === 'queue' &&
      ent.kind === 'queue' &&
      (targetTokens.includes('kafka') || targetTokens.includes('event')) &&
      (ent.tech?.some((t) => t.toLowerCase().includes('kafka')) ?? false)
    ) {
      return ent;
    }
  }
  return undefined;
}

function rectsOverlap(a: Rect, b: Rect, pad: number): boolean {
  return (
    a.x < b.x + b.width + pad &&
    a.x + a.width + pad > b.x &&
    a.y < b.y + b.height + pad &&
    a.y + a.height + pad > b.y
  );
}

function allocateGridSlot(
  view: ViewDocument,
  entities: Record<string, Entity>,
  entity: Entity,
): { x: number; y: number } {
  const occupied: Rect[] = [];
  for (const [id, node] of Object.entries(view.nodes)) {
    const ent = entities[id];
    if (ent === undefined) continue;
    const b = measureCardBounds(ent, node.x, node.y, 'standard', node.collapsed === true);
    occupied.push({
      x: node.x,
      y: node.y,
      width: node.width ?? b.width,
      height: node.height ?? b.height,
    });
  }

  const probe = measureCardBounds(entity, 0, 0, 'standard', false);
  for (let row = 0; row < 40; row += 1) {
    for (let col = 0; col < 4; col += 1) {
      const x = 80 + col * 320;
      const y = 120 + row * 160;
      const cand: Rect = { x, y, width: probe.width, height: probe.height };
      if (!occupied.some((r) => rectsOverlap(cand, r, 32))) {
        return { x, y };
      }
    }
  }
  return { x: 80, y: 120 + occupied.length * 140 };
}

function createEntityFromCompose(
  id: string,
  svc: ParsedComposeService,
): Entity {
  const displayName = toDisplayName(svc.serviceName);
  const engineLabel = inferEngineLabel(svc.image, svc.inferredKind);
  const meta: Record<string, string> = { composeService: svc.serviceName };
  if (svc.ports.length > 0) {
    meta['ports'] = svc.ports.join(', ');
  }

  switch (svc.inferredKind) {
    case 'database':
      return {
        id,
        kind: 'database',
        name: displayName,
        tech: [engineLabel],
        spec: { engine: engineLabel, topology: 'Single' },
        meta,
      } satisfies BaseEntity<'database'>;
    case 'cache':
      return {
        id,
        kind: 'cache',
        name: displayName,
        tech: [engineLabel],
        spec: { engine: engineLabel, topology: 'Standalone' },
        meta,
      } satisfies BaseEntity<'cache'>;
    case 'queue':
      return {
        id,
        kind: 'queue',
        name: displayName,
        tech: [engineLabel],
        spec: { engine: engineLabel, deliverySemantics: 'At-least-once' },
        meta,
      } satisfies BaseEntity<'queue'>;
    case 'gateway':
      return {
        id,
        kind: 'gateway',
        name: displayName,
        tech: [engineLabel],
        spec: { runtime: engineLabel },
        meta,
      } satisfies BaseEntity<'gateway'>;
    default:
      return {
        id,
        kind: 'service',
        name: displayName,
        tech: [engineLabel],
        spec: { runtime: engineLabel, deployKind: 'Stateless', tier: 'P1' },
        meta,
      } satisfies BaseEntity<'service'>;
  }
}

function inferRelationFromCompose(
  src: Entity,
  tgt: Entity,
): { kind: RelationKind; protocol: string; label: string } {
  if (tgt.kind === 'database') {
    return { kind: 'data_rw', protocol: 'SQL', label: '数据读写' };
  }
  if (tgt.kind === 'cache') {
    return { kind: 'data_rw', protocol: 'Redis', label: '缓存读写' };
  }
  if (tgt.kind === 'queue' || src.kind === 'queue') {
    return { kind: 'async', protocol: 'Kafka', label: '异步事件' };
  }
  if (src.kind === 'gateway') {
    return { kind: 'sync', protocol: 'HTTP/2', label: '流量路由' };
  }
  return { kind: 'sync', protocol: 'gRPC', label: '服务调用' };
}

/**
 * Docker Compose 非破坏性增量导入：
 * - 命中已有实体时复用原 Entity.id 与视图坐标
 * - 新增服务/中间件自动按镜像推断 kind 并分配不重叠槽位
 * - 自动从 depends_on 与 environment 推导关系连线
 */
export function importDockerComposeToWorkspace(
  workspace: WorkspaceState,
  targetViewId: string,
  composeYaml: string,
): ComposeImportResult {
  const next = structuredClone(workspace);
  const parsedServices = parseDockerComposeServices(composeYaml);
  const targetView = next.views[targetViewId];

  const usedIds = new Set<string>([
    next.config.id,
    ...Object.keys(next.model.entities),
    ...Object.keys(next.model.relations),
    ...Object.keys(next.model.flows),
    ...Object.keys(next.model.adrs ?? {}),
    ...Object.keys(next.model.overlays ?? {}),
    ...Object.keys(next.views),
  ]);

  const serviceToEntityId = new Map<string, string>();
  const addedEntities: string[] = [];
  const updatedEntities: string[] = [];

  for (const svc of parsedServices) {
    const existing = findMatchingEntity(svc, next.model.entities);
    if (existing !== undefined) {
      serviceToEntityId.set(svc.serviceName, existing.id);
      const nextMeta: Record<string, string> = {
        ...(existing.meta ?? {}),
        composeService: svc.serviceName,
      };
      if (svc.ports.length > 0) {
        nextMeta['ports'] = svc.ports.join(', ');
      }
      existing.meta = nextMeta;
      updatedEntities.push(existing.name);

      if (targetView !== undefined && targetView.nodes[existing.id] === undefined) {
        const slot = allocateGridSlot(targetView, next.model.entities, existing);
        targetView.nodes[existing.id] = { x: slot.x, y: slot.y, pinned: true };
      }
      continue;
    }

    const newId = makeUniqueValidId(
      prefixForKind(svc.inferredKind),
      sanitizeSlug(svc.serviceName),
      usedIds,
    );
    usedIds.add(newId);
    const created = createEntityFromCompose(newId, svc);
    next.model.entities[newId] = created;
    serviceToEntityId.set(svc.serviceName, newId);
    addedEntities.push(created.name);

    if (targetView !== undefined) {
      const slot = allocateGridSlot(targetView, next.model.entities, created);
      targetView.nodes[newId] = { x: slot.x, y: slot.y, pinned: true };
    }
  }

  let addedRelations = 0;
  for (const svc of parsedServices) {
    const srcId = serviceToEntityId.get(svc.serviceName);
    const srcEntity = srcId !== undefined ? next.model.entities[srcId] : undefined;
    if (srcId === undefined || srcEntity === undefined) continue;

    for (const depName of svc.dependencies) {
      const tgtId = serviceToEntityId.get(depName);
      const tgtEntity = tgtId !== undefined ? next.model.entities[tgtId] : undefined;
      if (tgtId === undefined || tgtEntity === undefined || tgtId === srcId) continue;

      // 若模型中已存在同方向直接关系或指向目标子表的关系，则不重复创建
      const alreadyConnected = Object.values(next.model.relations).some((rel) => {
        if (rel.source.entityId !== srcId) return false;
        if (rel.target.entityId === tgtId) return true;
        const tgtParent = next.model.entities[rel.target.entityId]?.parentId;
        return tgtParent === tgtId;
      });
      if (alreadyConnected) continue;

      const inferred = inferRelationFromCompose(srcEntity, tgtEntity);
      const relSlug = `${sanitizeSlug(svc.serviceName).slice(0, 18)}_${sanitizeSlug(depName).slice(0, 18)}`;
      const relId = makeUniqueValidId('rel_cmp_', relSlug, usedIds);
      usedIds.add(relId);

      const newRel: Relation = {
        id: relId,
        kind: inferred.kind,
        source: { entityId: srcId },
        target: { entityId: tgtId },
        protocol: inferred.protocol,
        label: inferred.label,
      };
      next.model.relations[relId] = newRel;
      addedRelations += 1;
    }
  }

  return {
    workspace: next,
    addedEntities,
    updatedEntities,
    addedRelations,
    parsedServices,
  };
}

// ----------------------------------------------------------------------------
// OpenAPI 3.x & Protobuf Endpoint Parser
// ----------------------------------------------------------------------------

export interface ParsedEndpointSpec {
  name: string;
  dataType?: string;
  idempotent?: boolean;
  description?: string;
  /** 可选：所属 Protobuf service 名称（用于单 .proto 含多 service 块时精确路由到对应实体） */
  serviceName?: string;
  contractRef?: string;
  requestFields?: ContractField[];
  responseFields?: ContractField[];
}

/**
 * 使用括号深度扫描解析 Protobuf message 块（正确兼容嵌套 message / enum / oneof，不再在首个 '}' 截断）
 */
function parseProtoMessages(cleanedProto: string): Map<string, ContractField[]> {
  const messages = new Map<string, ContractField[]>();
  const headerRegex = /\bmessage\s+([A-Za-z_][A-Za-z0-9_]*)\s*\{/g;
  let match = headerRegex.exec(cleanedProto);
  while (match !== null) {
    const msgName = match[1] ?? '';
    const openBraceIdx = match.index + match[0].length - 1;
    let depth = 0;
    let closeIdx = -1;
    for (let i = openBraceIdx; i < cleanedProto.length; i += 1) {
      const ch = cleanedProto[i];
      if (ch === '{') depth += 1;
      else if (ch === '}') {
        depth -= 1;
        if (depth === 0) {
          closeIdx = i;
          break;
        }
      }
    }
    if (closeIdx < 0) break;

    // 提取仅属于本 message 顶层（含 oneof 内字段、排除嵌套 message/enum 子块）的声明体
    const rawBody = cleanedProto.slice(openBraceIdx + 1, closeIdx);
    let topLevelBody = '';
    let subDepth = 0;
    let inOneOf = false;
    for (let i = 0; i < rawBody.length; i += 1) {
      const ch = rawBody[i] ?? '';
      if (subDepth === 0 && ch === '{') {
        const prefix = rawBody.slice(Math.max(0, i - 48), i);
        inOneOf = /\boneof\s+[A-Za-z_][A-Za-z0-9_]*\s*$/.test(prefix);
        subDepth = 1;
        topLevelBody += inOneOf ? '\n' : ' ';
        continue;
      }
      if (subDepth > 0) {
        if (ch === '{') subDepth += 1;
        else if (ch === '}') {
          subDepth -= 1;
          if (subDepth === 0) {
            inOneOf = false;
            topLevelBody += '\n';
          }
        } else if (inOneOf && subDepth === 1) {
          topLevelBody += ch;
        }
        continue;
      }
      topLevelBody += ch;
    }

    const fields: ContractField[] = [];
    const fieldRegex =
      /(?:^|[;\n])\s*(repeated|optional|required)?\s*(map\s*<[^>]+>|[A-Za-z0-9_.]+)\s+([A-Za-z_][A-Za-z0-9_]*)\s*=\s*\d+/g;
    let fMatch = fieldRegex.exec(topLevelBody);
    while (fMatch !== null) {
      const qualifier = (fMatch[1] ?? '').trim();
      const fieldType = (fMatch[2] ?? '').replace(/\s+/g, '');
      const fieldName = (fMatch[3] ?? '').trim();
      if (
        fieldName !== '' &&
        fieldType !== '' &&
        fieldType !== 'reserved' &&
        fieldType !== 'option' &&
        fieldType !== 'oneof'
      ) {
        const cf: ContractField = { name: fieldName, type: fieldType };
        if (qualifier === 'repeated') cf.repeated = true;
        if (qualifier === 'required') cf.required = true;
        fields.push(cf);
      }
      fMatch = fieldRegex.exec(topLevelBody);
    }
    if (msgName !== '' && fields.length > 0 && !messages.has(msgName)) {
      messages.set(msgName, fields);
    }
    // 继续扫描（允许同时解析内部嵌套 message）
    headerRegex.lastIndex = openBraceIdx + 1;
    match = headerRegex.exec(cleanedProto);
  }
  return messages;
}

const HTTP_METHODS = new Set(['get', 'post', 'put', 'delete', 'patch', 'head', 'options']);

export function detectApiContractFormat(raw: string): ApiContractFormat {
  const trimmed = raw.trim();
  if (
    /\bsyntax\s*=\s*["']proto[23]["']/i.test(trimmed) ||
    /\bservice\s+[A-Za-z_][A-Za-z0-9_]*\s*\{[\s\S]*\brpc\s+/m.test(trimmed)
  ) {
    return 'protobuf';
  }
  return 'openapi';
}

/**
 * 词法安全地剥离 Protobuf 注释，完整保护字符串字面量内的 `//` 与 `/*`（例如 https:// URL option）
 */
function stripProtoComments(src: string): string {
  let out = '';
  let i = 0;
  let quote: '"' | "'" | null = null;
  while (i < src.length) {
    const ch = src[i] ?? '';
    const next = src[i + 1] ?? '';
    if (quote !== null) {
      out += ch;
      if (ch === '\\' && i + 1 < src.length) {
        out += next;
        i += 2;
        continue;
      }
      if (ch === quote) quote = null;
      i += 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      out += ch;
      i += 1;
      continue;
    }
    if (ch === '/' && next === '/') {
      while (i < src.length && src[i] !== '\n') i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) i += 1;
      i += 2;
      out += ' ';
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

function extractProtoServiceBlocks(
  cleanedProto: string,
): Array<{ serviceName: string; body: string }> {
  const blocks: Array<{ serviceName: string; body: string }> = [];
  const headerRegex = /\bservice\s+([A-Za-z_][A-Za-z0-9_]*)\s*\{/g;
  let match = headerRegex.exec(cleanedProto);
  while (match !== null) {
    const serviceName = match[1] ?? '';
    const openBraceIdx = match.index + match[0].length - 1;
    let depth = 0;
    let closeIdx = -1;
    for (let i = openBraceIdx; i < cleanedProto.length; i += 1) {
      const ch = cleanedProto[i];
      if (ch === '{') depth += 1;
      else if (ch === '}') {
        depth -= 1;
        if (depth === 0) {
          closeIdx = i;
          break;
        }
      }
    }
    if (serviceName !== '' && closeIdx > openBraceIdx) {
      blocks.push({
        serviceName,
        body: cleanedProto.slice(openBraceIdx + 1, closeIdx),
      });
      headerRegex.lastIndex = closeIdx + 1;
    }
    match = headerRegex.exec(cleanedProto);
  }
  return blocks;
}

export function parseProtobufEndpoints(protoSource: string): ParsedEndpointSpec[] {
  const cleaned = stripProtoComments(protoSource);
  const messageMap = parseProtoMessages(cleaned);
  const endpoints: ParsedEndpointSpec[] = [];
  const rpcPattern =
    /\brpc\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(\s*(?:stream\s+)?([A-Za-z0-9_.]+)\s*\)\s*returns\s*\(\s*(?:stream\s+)?([A-Za-z0-9_.]+)\s*\)/g;

  const parseBlock = (source: string, serviceName?: string): void => {
    const rpcRegex = new RegExp(rpcPattern.source, 'g');
    let match = rpcRegex.exec(source);
    while (match !== null) {
      const methodName = match[1] ?? '';
      const reqType = match[2] ?? '';
      const respType = match[3] ?? '';
      if (methodName !== '') {
        const ep: ParsedEndpointSpec = {
          name: methodName,
          idempotent: /^(get|list|query|find|check|describe)/i.test(methodName),
        };
        if (serviceName !== undefined && serviceName !== '') {
          ep.serviceName = serviceName;
        }
        if (reqType !== '') {
          ep.dataType = reqType;
          ep.contractRef = `#${reqType}`;
          const reqSimple = reqType.split('.').pop() ?? reqType;
          const reqFields = messageMap.get(reqSimple);
          if (reqFields !== undefined) ep.requestFields = reqFields;
        }
        if (respType !== '') {
          ep.description = `returns ${respType}`;
          const respSimple = respType.split('.').pop() ?? respType;
          const respFields = messageMap.get(respSimple);
          if (respFields !== undefined) ep.responseFields = respFields;
        }
        endpoints.push(ep);
      }
      match = rpcRegex.exec(source);
    }
  };

  const serviceBlocks = extractProtoServiceBlocks(cleaned);
  if (serviceBlocks.length > 0) {
    for (const block of serviceBlocks) {
      parseBlock(block.body, block.serviceName);
    }
  } else {
    parseBlock(cleaned);
  }
  return endpoints;
}

export function parseOpenApiEndpoints(rawSpec: string): ParsedEndpointSpec[] {
  let loaded: unknown;
  try {
    loaded = yaml.load(rawSpec);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`OpenAPI 解析失败：${msg}`);
  }
  if (!isPlainRecord(loaded) || !isPlainRecord(loaded['paths'])) {
    throw new Error('未在 OpenAPI 文档中找到有效的 paths 字段');
  }

  const endpoints: ParsedEndpointSpec[] = [];
  const paths = loaded['paths'];

  for (const [routePath, pathItem] of Object.entries(paths)) {
    if (!isPlainRecord(pathItem)) continue;
    for (const [method, opObj] of Object.entries(pathItem)) {
      const lowerMethod = method.toLowerCase();
      if (!HTTP_METHODS.has(lowerMethod) || !isPlainRecord(opObj)) continue;

      const normalizedPath = routePath.replace(/\{([^}]+)\}/g, ':$1');
      const name = `${lowerMethod.toUpperCase()} ${normalizedPath}`;
      const summary = typeof opObj['summary'] === 'string' ? opObj['summary'] : undefined;
      const opId = typeof opObj['operationId'] === 'string' ? opObj['operationId'] : undefined;

      // 提取 requestBody schema $ref 作为 dataType
      let dataType: string | undefined;
      if (isPlainRecord(opObj['requestBody']) && isPlainRecord(opObj['requestBody']['content'])) {
        const jsonContent = opObj['requestBody']['content']['application/json'];
        if (isPlainRecord(jsonContent) && isPlainRecord(jsonContent['schema'])) {
          const ref = jsonContent['schema']['$ref'];
          if (typeof ref === 'string') {
            dataType = ref.split('/').pop();
          }
        }
      }
      if (dataType === undefined && opId !== undefined) {
        dataType = opId;
      }

      const ep: ParsedEndpointSpec = {
        name,
        idempotent: lowerMethod === 'get' || lowerMethod === 'put' || lowerMethod === 'delete',
      };
      if (dataType !== undefined) ep.dataType = dataType;
      if (summary !== undefined) ep.description = summary;
      endpoints.push(ep);
    }
  }

  return endpoints;
}

/**
 * 判断某个 Protobuf `service` 块名称是否归属于目标语义实体（用于单 `.proto` 含多 `service` 块时精准过滤）。
 * 例如 `CheckoutService` -> `svc_checkout` / `Checkout` / `checkout` / `checkoutservice`。
 */
export function doesProtoServiceMatchEntity(
  protoServiceName: string,
  entity: Entity,
): boolean {
  const compactProto = protoServiceName.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (compactProto === '') return false;
  const strippedProto = compactProto.replace(/service$/, '');

  const candidates = new Set<string>();
  const addVariants = (raw: string | undefined): void => {
    if (raw === undefined || raw.trim() === '') return;
    const compact = raw.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (compact !== '') {
      candidates.add(compact);
      const stripped = compact.replace(/service$/, '');
      if (stripped.length >= 2) candidates.add(stripped);
    }
  };

  addVariants(entity.id.replace(/^(svc_|gw_)/, ''));
  addVariants(entity.name);
  addVariants(entity.meta?.['protoService']);
  addVariants(entity.meta?.['composeService']);
  addVariants(entity.meta?.['k8sName']);

  if (candidates.has(compactProto)) return true;
  if (strippedProto.length >= 2 && candidates.has(strippedProto)) return true;
  if (strippedProto.length >= 2 && candidates.has(`${strippedProto}service`)) return true;
  return false;
}

/**
 * 单 `.proto` 文件包含多个 `service` 块（如 opentelemetry-demo 的 `demo.proto` 含 9 个 service）时，
 * 仅保留与 `targetEntity` 匹配的 `service` 块下属 RPC，避免把无关服务的 RPC 误报为当前实体的漂移或误导入。
 * 若 `.proto` 仅含 0 或 1 个 `service` 块，则保持全量兼容返回。
 */
export function filterProtobufEndpointsForEntity(
  endpoints: readonly ParsedEndpointSpec[],
  targetEntity: Entity,
): ParsedEndpointSpec[] {
  const distinctServices = new Set<string>();
  for (const ep of endpoints) {
    if (ep.serviceName !== undefined && ep.serviceName.trim() !== '') {
      distinctServices.add(ep.serviceName.trim());
    }
  }
  if (distinctServices.size <= 1) {
    return [...endpoints];
  }
  return endpoints.filter(
    (ep) => ep.serviceName !== undefined && doesProtoServiceMatchEntity(ep.serviceName, targetEntity),
  );
}

/**
 * 将 OpenAPI 3.x 或 Protobuf 契约增量合并至指定实体的 members（endpoint）列表
 */
export function importApiContractToEntity(
  workspace: WorkspaceState,
  targetEntityId: string,
  rawContent: string,
  explicitFormat?: ApiContractFormat,
): ApiContractImportResult {
  const next = structuredClone(workspace);
  const entity = next.model.entities[targetEntityId];
  if (entity === undefined) {
    throw new Error(`未找到目标实体：${targetEntityId}`);
  }

  const format = explicitFormat ?? detectApiContractFormat(rawContent);
  const rawEndpoints =
    format === 'protobuf'
      ? parseProtobufEndpoints(rawContent)
      : parseOpenApiEndpoints(rawContent);
  const parsedEndpoints =
    format === 'protobuf'
      ? filterProtobufEndpointsForEntity(rawEndpoints, entity)
      : rawEndpoints;

  const existingMembers = entity.members ?? [];
  const usedMemberIds = new Set<string>(existingMembers.map((m) => m.id));
  const nextMembers: EntityMember[] = existingMembers.map((m) => structuredClone(m));

  const addedMembers: string[] = [];
  const updatedMembers: string[] = [];

  for (const ep of parsedEndpoints) {
    const existingIdx = nextMembers.findIndex(
      (m) => m.kind === 'endpoint' && m.name.toLowerCase() === ep.name.toLowerCase(),
    );

    if (existingIdx >= 0) {
      const target = nextMembers[existingIdx];
      if (target !== undefined) {
        if (ep.dataType !== undefined) target.dataType = ep.dataType;
        if (ep.description !== undefined) target.description = ep.description;
        if (ep.idempotent === true) target.idempotent = true;
        if (ep.contractRef !== undefined) target.contractRef = ep.contractRef;
        if (ep.requestFields !== undefined) target.requestFields = ep.requestFields;
        if (ep.responseFields !== undefined) target.responseFields = ep.responseFields;
        updatedMembers.push(ep.name);
      }
      continue;
    }

    const memberId = makeUniqueValidId('ep_', sanitizeSlug(ep.name), usedMemberIds);
    usedMemberIds.add(memberId);
    const created: EntityMember = {
      id: memberId,
      name: ep.name,
      kind: 'endpoint',
    };
    if (ep.dataType !== undefined) created.dataType = ep.dataType;
    if (ep.idempotent === true) created.idempotent = true;
    if (ep.description !== undefined) created.description = ep.description;
    if (ep.contractRef !== undefined) created.contractRef = ep.contractRef;
    if (ep.requestFields !== undefined) created.requestFields = ep.requestFields;
    if (ep.responseFields !== undefined) created.responseFields = ep.responseFields;
    nextMembers.push(created);
    addedMembers.push(ep.name);
  }

  entity.members = nextMembers;

  return {
    workspace: next,
    format,
    entityId: targetEntityId,
    addedMembers,
    updatedMembers,
  };
}

// ----------------------------------------------------------------------------
// Architecture Drift Detection (ADR-005: Drift Lint, not heavy Round-Trip)
// ----------------------------------------------------------------------------

export interface DriftCheckInput {
  composeYaml?: string;
  apiContract?: {
    entityId: string;
    content: string;
    format?: ApiContractFormat;
  };
}

export function detectArchitectureDrift(
  workspace: WorkspaceState,
  input: DriftCheckInput,
): ArchitectureDriftReport {
  const items: DriftItem[] = [];
  let inSyncCount = 0;

  // 1. Docker Compose 拓扑漂移检测
  if (input.composeYaml !== undefined && input.composeYaml.trim() !== '') {
    const parsedServices = parseDockerComposeServices(input.composeYaml);
    const matchedEntityIds = new Set<string>();
    const svcToEntity = new Map<string, Entity>();

    for (const svc of parsedServices) {
      const matched = findMatchingEntity(svc, workspace.model.entities);
      if (matched === undefined) {
        items.push({
          kind: 'DRIFT_MISSING_ENTITY',
          severity: 'warning',
          title: `未登记组件：${svc.serviceName}`,
          detail: `Docker Compose 中存在服务 "${svc.serviceName}"（推断类型：${svc.inferredKind}），但 .arch/model/entities.yaml 中尚未建模。`,
          sourceAsset: 'compose',
        });
      } else {
        inSyncCount += 1;
        matchedEntityIds.add(matched.id);
        svcToEntity.set(svc.serviceName, matched);
      }
    }

    // 检查模型中有但 Compose 中已移除的服务/中间件（排除逻辑域、外部系统、内部组件与多形态数据模型）
    for (const ent of Object.values(workspace.model.entities)) {
      if (
        ent.kind === 'domain' ||
        ent.kind === 'table' ||
        ent.kind === 'cache_key' ||
        ent.kind === 'event_schema' ||
        ent.kind === 'external' ||
        ent.kind === 'component'
      ) {
        continue;
      }
      if (!matchedEntityIds.has(ent.id)) {
        items.push({
          kind: 'DRIFT_STALE_ENTITY',
          severity: 'info',
          title: `图上疑似残留：${ent.name}`,
          detail: `模型实体 "${ent.id}"（${ent.name}）在当前 Docker Compose 配置中未找到对应容器服务。`,
          sourceAsset: 'compose',
          entityId: ent.id,
        });
      }
    }

    // 检查依赖边漂移（新增未登记依赖 + 图上残留旧依赖）
    const composeEdgePairs = new Set<string>();
    for (const svc of parsedServices) {
      const src = svcToEntity.get(svc.serviceName);
      if (src === undefined) continue;

      for (const depName of svc.dependencies) {
        const tgt = svcToEntity.get(depName);
        if (tgt === undefined || tgt.id === src.id) continue;
        composeEdgePairs.add(`${src.id}->${tgt.id}`);

        const documented = Object.values(workspace.model.relations).some((rel) => {
          if (rel.source.entityId !== src.id) return false;
          if (rel.target.entityId === tgt.id) return true;
          const targetParent = workspace.model.entities[rel.target.entityId]?.parentId;
          return targetParent === tgt.id;
        });

        if (documented) {
          inSyncCount += 1;
        } else {
          items.push({
            kind: 'DRIFT_UNDOCUMENTED_DEPENDENCY',
            severity: 'warning',
            title: `新增未登记依赖：${src.name} → ${tgt.name}`,
            detail: `Compose 中 "${svc.serviceName}" 依赖 "${depName}"，但 .arch/model/relations.yaml 中缺少对应关系。`,
            sourceAsset: 'compose',
            entityId: src.id,
          });
        }
      }
    }

    // 模型中在两个 Compose 纳管实体之间声明了直接依赖，但 Compose 中已不存在
    const seenModelPairs = new Set<string>();
    for (const rel of Object.values(workspace.model.relations)) {
      if (rel.kind === 'foreign_key') continue;
      const srcId = rel.source.entityId;
      let tgtId = rel.target.entityId;
      if (!matchedEntityIds.has(tgtId)) {
        const parentId = workspace.model.entities[tgtId]?.parentId;
        if (parentId !== undefined && matchedEntityIds.has(parentId)) {
          tgtId = parentId;
        }
      }
      if (!matchedEntityIds.has(srcId) || !matchedEntityIds.has(tgtId) || srcId === tgtId) {
        continue;
      }
      const pairKey = `${srcId}->${tgtId}`;
      if (seenModelPairs.has(pairKey)) continue;
      seenModelPairs.add(pairKey);

      // 注意 Kafka 消费方向（mq -> svc）在 Compose 中体现为 svc depends_on mq，双向检查避免误报
      const reverseKey = `${tgtId}->${srcId}`;
      const isQueueConsume = workspace.model.entities[srcId]?.kind === 'queue' && composeEdgePairs.has(reverseKey);
      if (!composeEdgePairs.has(pairKey) && !isQueueConsume) {
        const srcName = workspace.model.entities[srcId]?.name ?? srcId;
        const tgtName = workspace.model.entities[tgtId]?.name ?? tgtId;
        items.push({
          kind: 'DRIFT_STALE_DEPENDENCY',
          severity: 'info',
          title: `依赖已从配置移除：${srcName} → ${tgtName}`,
          detail: `模型声明了 ${srcName} → ${tgtName}，但当前 Compose 配置中未检测到此依赖。`,
          sourceAsset: 'compose',
          entityId: srcId,
        });
      }
    }
  }

  // 2. OpenAPI / Protobuf 接口契约漂移检测
  if (
    input.apiContract !== undefined &&
    input.apiContract.content.trim() !== ''
  ) {
    const targetEntity = workspace.model.entities[input.apiContract.entityId];
    if (targetEntity !== undefined) {
      const format =
        input.apiContract.format ?? detectApiContractFormat(input.apiContract.content);
      const rawSpecEndpoints =
        format === 'protobuf'
          ? parseProtobufEndpoints(input.apiContract.content)
          : parseOpenApiEndpoints(input.apiContract.content);
      const specEndpoints =
        format === 'protobuf'
          ? filterProtobufEndpointsForEntity(rawSpecEndpoints, targetEntity)
          : rawSpecEndpoints;

      const modelEndpointByName = new Map<string, EntityMember>();
      for (const m of targetEntity.members ?? []) {
        if (m.kind === 'endpoint') {
          modelEndpointByName.set(m.name.toLowerCase(), m);
        }
      }
      const specEndpointNames = new Set(specEndpoints.map((e) => e.name.toLowerCase()));

      const formatFieldSig = (fields: ContractField[] | undefined): string =>
        (fields ?? [])
          .map((f) => `${f.name}:${f.repeated ? '[]' : ''}${f.type}`)
          .sort()
          .join(',');

      for (const ep of specEndpoints) {
        const existingMember = modelEndpointByName.get(ep.name.toLowerCase());
        if (existingMember !== undefined) {
          // 若模型与最新契约均带字段定义，则执行字段级契约漂移校验
          const hasSpecReq = (ep.requestFields?.length ?? 0) > 0;
          const hasModelReq = (existingMember.requestFields?.length ?? 0) > 0;
          const hasSpecResp = (ep.responseFields?.length ?? 0) > 0;
          const hasModelResp = (existingMember.responseFields?.length ?? 0) > 0;
          const reqDiff =
            hasSpecReq &&
            hasModelReq &&
            formatFieldSig(ep.requestFields) !== formatFieldSig(existingMember.requestFields);
          const respDiff =
            hasSpecResp &&
            hasModelResp &&
            formatFieldSig(ep.responseFields) !== formatFieldSig(existingMember.responseFields);

          if (reqDiff || respDiff) {
            items.push({
              kind: 'DRIFT_CONTRACT_FIELD_MISMATCH',
              severity: 'warning',
              title: `接口载荷字段漂移：${targetEntity.name}.${ep.name}`,
              detail: `${format.toUpperCase()} 契约的${reqDiff ? '请求' : ''}${reqDiff && respDiff ? '/' : ''}${respDiff ? '响应' : ''}字段签名与模型中登记的 requestFields/responseFields 不一致。`,
              sourceAsset: format,
              entityId: targetEntity.id,
            });
          } else {
            inSyncCount += 1;
          }
        } else {
          items.push({
            kind: 'DRIFT_MISSING_ENDPOINT',
            severity: 'warning',
            title: `新增未登记接口：${targetEntity.name}.${ep.name}`,
            detail: `${format.toUpperCase()} 契约定义了接口 "${ep.name}"，但实体 ${targetEntity.id} 的 members 中尚未登记。`,
            sourceAsset: format,
            entityId: targetEntity.id,
          });
        }
      }

      for (const m of targetEntity.members ?? []) {
        if (m.kind !== 'endpoint') continue;
        if (!specEndpointNames.has(m.name.toLowerCase())) {
          items.push({
            kind: 'DRIFT_STALE_ENDPOINT',
            severity: 'info',
            title: `契约已移除接口：${targetEntity.name}.${m.name}`,
            detail: `模型中仍记录接口 "${m.name}"，但最新 ${format.toUpperCase()} 契约中已不存在。`,
            sourceAsset: format,
            entityId: targetEntity.id,
          });
        }
      }
    }
  }

  return {
    checkedAt: Date.now(),
    driftCount: items.length,
    inSyncCount,
    items,
  };
}
