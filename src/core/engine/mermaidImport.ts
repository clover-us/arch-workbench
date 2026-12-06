// ============================================================================
// Pure TypeScript Mermaid Importer (Flowchart / ER Diagram / Sequence Diagram)
// ZERO React, Zustand, DOM, or Node.js dependencies.
// Migrates legacy Mermaid diagrams into structured .arch/ Model + View graphs.
// ============================================================================

import { SUPPORTED_SCHEMA_VERSION } from '../schema/constants';
import type {
  Cardinality,
  ColumnConstraint,
  Entity,
  EntityKind,
  EntityMember,
  Flow,
  FlowStep,
  Relation,
  RelationKind,
  ViewDocument,
  WorkspaceState,
} from '../schema/types';
import { computeSmartAutoLayout } from './autoLayout';
import { findNonOverlappingNodePosition, measureNodeRect } from './utils/cardMetrics';

export type MermaidDiagramKind = 'flowchart' | 'er' | 'sequence' | 'unknown';

export interface MermaidImportResult {
  workspace: WorkspaceState;
  diagramKind: Exclude<MermaidDiagramKind, 'unknown'>;
  targetViewId: string;
  createdEntities: string[];
  createdRelations: string[];
  createdFlowId?: string;
}

export const SAMPLE_MERMAID_FLOWCHART = `flowchart LR
  Client([Web & Mobile Client]) -->|HTTPS| Gateway{{API Gateway}}

  subgraph CoreTrade [核心交易域]
    OrderSvc[Order Service]
    PaySvc[Payment Service]
    OrderDB[(Order PostgreSQL)]
  end

  Gateway -->|gRPC| OrderSvc
  OrderSvc -->|gRPC| PaySvc
  OrderSvc -->|SQL| OrderDB
  OrderSvc -.->|Kafka Event| EventBus((Kafka Event Bus))
  PaySvc -->|Cache| RedisCache[(Redis Cluster)]
`;

export const SAMPLE_MERMAID_ER = `erDiagram
  USERS {
    uuid id PK
    varchar email UK
    varchar role
  }
  ORDERS {
    uuid id PK
    uuid user_id FK
    bigint total_cents
    varchar status
  }
  ORDER_ITEMS {
    uuid id PK
    uuid order_id FK
    varchar sku
    int quantity
  }
  USERS ||--o{ ORDERS : "places"
  ORDERS ||--|{ ORDER_ITEMS : "contains"
`;

export const SAMPLE_MERMAID_SEQUENCE = `sequenceDiagram
  actor Client as Web Client
  participant Gateway as API Gateway
  participant OrderSvc as Order Service
  participant PaySvc as Payment Service
  participant Kafka as Kafka Bus

  Client->>Gateway: POST /v1/orders
  Gateway->>OrderSvc: CreateOrder (gRPC)
  OrderSvc->>PaySvc: ChargePayment (gRPC)
  PaySvc-->>OrderSvc: PaymentConfirmed
  OrderSvc-->>Kafka: OrderCreated Event
`;

function stripMermaidFences(raw: string): string {
  const trimmed = raw.trim();
  const fenceMatch = /```(?:mermaid)?\s*\r?\n([\s\S]*?)```/i.exec(trimmed);
  if (fenceMatch !== null && fenceMatch[1] !== undefined) {
    return fenceMatch[1].replace(/\r\n/g, '\n').trim();
  }
  return trimmed.replace(/\r\n/g, '\n');
}

function toIdSlug(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '');
  if (cleaned === '') return 'node';
  return /^[a-z]/.test(cleaned) ? cleaned : `n_${cleaned}`;
}

export function detectMermaidDiagramKind(raw: string): MermaidDiagramKind {
  const body = stripMermaidFences(raw);
  const firstMeaningful = body
    .split('\n')
    .map((l) => l.trim())
    .find((l) => l !== '' && !l.startsWith('%%'));
  if (firstMeaningful === undefined) return 'unknown';
  if (/^(flowchart|graph)\b/i.test(firstMeaningful)) return 'flowchart';
  if (/^erDiagram\b/i.test(firstMeaningful)) return 'er';
  if (/^sequenceDiagram\b/i.test(firstMeaningful)) return 'sequence';
  return 'unknown';
}

function inferEntityKindFromShapeAndName(
  name: string,
  shapeHint: 'rect' | 'cylinder' | 'circle' | 'hexagon' | 'stadium' | 'actor',
): EntityKind {
  const lower = name.toLowerCase();
  if (shapeHint === 'actor' || shapeHint === 'stadium') {
    if (/(redis|cache|valkey|memcache)/i.test(lower)) return 'cache';
    if (/(kafka|rabbit|mq|queue|bus|nats|pulsar|topic)/i.test(lower)) return 'queue';
    return 'external';
  }
  if (shapeHint === 'hexagon') return 'gateway';
  if (shapeHint === 'cylinder') {
    if (/(redis|cache|valkey|memcache)/i.test(lower)) return 'cache';
    return 'database';
  }
  if (shapeHint === 'circle') {
    if (/(redis|cache|valkey)/i.test(lower)) return 'cache';
    return 'queue';
  }
  if (/(redis|cache|valkey|memcached)/i.test(lower)) return 'cache';
  if (/(kafka|rabbitmq|rocketmq|pulsar|nats|sqs|queue|broker|event\s*bus)/i.test(lower)) return 'queue';
  if (/(postgres|mysql|mongo|tidb|clickhouse|database|db\b|mariadb|oracle|sqlite)/i.test(lower)) return 'database';
  if (/(gateway|ingress|nginx|envoy|kong|apisix|proxy|load\s*balancer)/i.test(lower)) return 'gateway';
  if (/(client|browser|mobile|app|user|actor|stripe|external|third[- ]?party|partner|saas)/i.test(lower)) {
    return 'external';
  }
  return 'service';
}

function inferRelationKind(
  isDashed: boolean,
  label: string,
  targetKind: EntityKind,
): { kind: RelationKind; protocol?: string } {
  const lower = label.toLowerCase();
  let protocol: string | undefined;
  if (/grpc/i.test(label)) protocol = 'gRPC';
  else if (/graphql/i.test(label)) protocol = 'GraphQL';
  else if (/https/i.test(label)) protocol = 'HTTPS';
  else if (/http|rest/i.test(label)) protocol = 'HTTP';
  else if (/kafka/i.test(label)) protocol = 'Kafka';
  else if (/amqp|rabbit/i.test(label)) protocol = 'AMQP';
  else if (/sql|jdbc|pg/i.test(label)) protocol = 'SQL';
  else if (/redis/i.test(label)) protocol = 'Redis';

  if (targetKind === 'database' || targetKind === 'cache' || /(sql|query|read|write|cache|redis)/i.test(lower)) {
    return protocol !== undefined ? { kind: 'data_rw', protocol } : { kind: 'data_rw' };
  }
  if (isDashed || targetKind === 'queue' || /(kafka|amqp|event|async|publish|subscribe|mq|queue)/i.test(lower)) {
    return protocol !== undefined ? { kind: 'async', protocol } : { kind: 'async' };
  }
  return protocol !== undefined ? { kind: 'sync', protocol } : { kind: 'sync' };
}

interface ParsedFlowNode {
  rawId: string;
  label: string;
  shapeHint: 'rect' | 'cylinder' | 'circle' | 'hexagon' | 'stadium' | 'actor';
  domainRawId?: string;
}

interface ParsedFlowEdge {
  sourceRawId: string;
  targetRawId: string;
  label: string;
  isDashed: boolean;
}

function parseNodeToken(token: string): {
  rawId: string;
  label?: string;
  shapeHint?: ParsedFlowNode['shapeHint'];
} | null {
  const trimmed = token.trim();
  if (trimmed === '') return null;

  // Match shapes in order of specificity (multi-char delimiters before single-char)
  const patterns: Array<{
    re: RegExp;
    shape: ParsedFlowNode['shapeHint'];
  }> = [
    { re: /^([A-Za-z0-9_-]+)\s*\[\((.+)\)\]$/, shape: 'cylinder' },
    { re: /^([A-Za-z0-9_-]+)\s*\(\((.+)\)\)$/, shape: 'circle' },
    { re: /^([A-Za-z0-9_-]+)\s*\{\{(.+)\}\}$/, shape: 'hexagon' },
    { re: /^([A-Za-z0-9_-]+)\s*\(\[(.+)\]\)$/, shape: 'stadium' },
    { re: /^([A-Za-z0-9_-]+)\s*\((.+)\)$/, shape: 'stadium' },
    { re: /^([A-Za-z0-9_-]+)\s*\[(.+)\]$/, shape: 'rect' },
    { re: /^([A-Za-z0-9_-]+)\s*\{(.+)\}$/, shape: 'hexagon' },
  ];

  for (const { re, shape } of patterns) {
    const m = re.exec(trimmed);
    if (m !== null && m[1] !== undefined && m[2] !== undefined) {
      const label = m[2].trim().replace(/^["']|["']$/g, '');
      return { rawId: m[1], label, shapeHint: shape };
    }
  }

  const bare = /^([A-Za-z0-9_-]+)$/.exec(trimmed);
  if (bare !== null && bare[1] !== undefined) {
    return { rawId: bare[1] };
  }
  return null;
}

function parseMermaidFlowchart(body: string): {
  direction: 'LR' | 'TB';
  subgraphs: Map<string, string>;
  nodes: Map<string, ParsedFlowNode>;
  edges: ParsedFlowEdge[];
} {
  const lines = body.split('\n');
  let direction: 'LR' | 'TB' = 'LR';
  const subgraphs = new Map<string, string>();
  const nodes = new Map<string, ParsedFlowNode>();
  const edges: ParsedFlowEdge[] = [];
  const subgraphStack: string[] = [];

  const upsertNode = (
    rawId: string,
    label?: string,
    shapeHint?: ParsedFlowNode['shapeHint'],
  ): void => {
    const existing = nodes.get(rawId);
    const currentDomain = subgraphStack[subgraphStack.length - 1];
    if (existing !== undefined) {
      if (label !== undefined && label !== '') existing.label = label;
      if (shapeHint !== undefined) existing.shapeHint = shapeHint;
      if (existing.domainRawId === undefined && currentDomain !== undefined) {
        existing.domainRawId = currentDomain;
      }
      return;
    }
    const created: ParsedFlowNode = {
      rawId,
      label: label !== undefined && label !== '' ? label : rawId,
      shapeHint: shapeHint ?? 'rect',
    };
    if (currentDomain !== undefined) {
      created.domainRawId = currentDomain;
    }
    nodes.set(rawId, created);
  };

  for (const rawLine of lines) {
    const line = rawLine.replace(/%%.*$/, '').trim();
    if (line === '') continue;
    if (/^(flowchart|graph)\s+([A-Za-z]+)/i.test(line)) {
      const dm = /^(?:flowchart|graph)\s+([A-Za-z]+)/i.exec(line);
      const dir = (dm?.[1] ?? 'LR').toUpperCase();
      direction = dir === 'TD' || dir === 'TB' || dir === 'BT' ? 'TB' : 'LR';
      continue;
    }
    if (/^(classDef|class|style|linkStyle|click)\b/i.test(line)) continue;

    // Subgraph start
    const subMatch = /^subgraph\s+([A-Za-z0-9_-]+)(?:\s*\[([^\]]+)\])?(.*)$/i.exec(line);
    if (subMatch !== null) {
      const subId = subMatch[1] ?? `dom_${subgraphs.size + 1}`;
      const subTitle = (subMatch[2] ?? subMatch[3] ?? subId)
        .trim()
        .replace(/^["']|["']$/g, '') || subId;
      subgraphs.set(subId, subTitle);
      subgraphStack.push(subId);
      continue;
    }
    if (/^end$/i.test(line)) {
      subgraphStack.pop();
      continue;
    }

    // Try edge pattern: LHS (arrow with optional |label| or -- label -->) RHS
    const edgeRe =
      /^(.+?)\s*(?:--\s*"?([^"-]+?)"?\s*(-->|==>|-.->)|(-->|==>|-.->|---)(?:\|([^|]+)\|)?)\s*(.+)$/;
    const em = edgeRe.exec(line);
    if (em !== null && em[1] !== undefined && em[6] !== undefined) {
      const leftToken = parseNodeToken(em[1]);
      const rightToken = parseNodeToken(em[6]);
      if (leftToken !== null && rightToken !== null) {
        upsertNode(leftToken.rawId, leftToken.label, leftToken.shapeHint);
        upsertNode(rightToken.rawId, rightToken.label, rightToken.shapeHint);
        const arrow = em[3] ?? em[4] ?? '-->';
        const label = (em[2] ?? em[5] ?? '').trim().replace(/^["']|["']$/g, '');
        edges.push({
          sourceRawId: leftToken.rawId,
          targetRawId: rightToken.rawId,
          label,
          isDashed: arrow.includes('-.'),
        });
        continue;
      }
    }

    // Standalone node declaration
    const single = parseNodeToken(line);
    if (single !== null) {
      upsertNode(single.rawId, single.label, single.shapeHint);
    }
  }

  return { direction, subgraphs, nodes, edges };
}

function parseMermaidErCardinality(rawOp: string): Cardinality {
  const leftMany = rawOp.startsWith('}') || rawOp.startsWith('{');
  const rightMany = rawOp.endsWith('{') || rawOp.endsWith('}');
  if (leftMany && rightMany) return 'N:M';
  if (!leftMany && rightMany) return '1:N';
  if (leftMany && !rightMany) return 'N:1';
  return '1:1';
}

function parseMermaidEr(body: string): {
  tables: Map<string, EntityMember[]>;
  relations: Array<{ source: string; target: string; cardinality: Cardinality; label: string }>;
} {
  const tables = new Map<string, EntityMember[]>();
  const relations: Array<{ source: string; target: string; cardinality: Cardinality; label: string }> = [];

  const ensureTable = (name: string): EntityMember[] => {
    const existing = tables.get(name);
    if (existing !== undefined) return existing;
    const list: EntityMember[] = [];
    tables.set(name, list);
    return list;
  };

  let currentTable: string | null = null;
  for (const rawLine of body.split('\n')) {
    const line = rawLine.replace(/%%.*$/, '').trim();
    if (line === '' || /^erDiagram\b/i.test(line)) continue;

    if (currentTable !== null) {
      if (line === '}') {
        currentTable = null;
        continue;
      }
      const colMatch = /^([A-Za-z0-9_()[\]]+)\s+([A-Za-z0-9_]+)(?:\s+([A-Za-z,\s]+?))?(?:\s+"([^"]*)")?$/.exec(
        line,
      );
      if (colMatch !== null && colMatch[1] !== undefined && colMatch[2] !== undefined) {
        const type = colMatch[1];
        const colName = colMatch[2];
        const rawFlags = (colMatch[3] ?? '').toUpperCase();
        const constraints: ColumnConstraint[] = [];
        if (/\bPK\b/.test(rawFlags)) constraints.push('PK');
        if (/\bFK\b/.test(rawFlags)) constraints.push('FK');
        if (/\bUK\b|\bUQ\b/.test(rawFlags)) constraints.push('UQ');
        const mem: EntityMember = {
          id: `col_${toIdSlug(colName)}`,
          kind: 'column',
          name: colName,
          dataType: type,
          ...(constraints.length > 0 ? { constraints } : {}),
        };
        ensureTable(currentTable).push(mem);
      }
      continue;
    }

    const blockStart = /^([A-Za-z0-9_-]+)\s*\{$/.exec(line);
    if (blockStart !== null && blockStart[1] !== undefined) {
      currentTable = blockStart[1];
      ensureTable(currentTable);
      continue;
    }

    const relMatch =
      /^([A-Za-z0-9_-]+)\s+([|o}{]{2}--[|o}{]{2}|[|o}{]{2}\.\.[|o}{]{2})\s+([A-Za-z0-9_-]+)\s*:\s*"?([^"]*)"?$/.exec(
        line,
      );
    if (relMatch !== null && relMatch[1] !== undefined && relMatch[2] !== undefined && relMatch[3] !== undefined) {
      ensureTable(relMatch[1]);
      ensureTable(relMatch[3]);
      relations.push({
        source: relMatch[1],
        target: relMatch[3],
        cardinality: parseMermaidErCardinality(relMatch[2]),
        label: (relMatch[4] ?? '').trim(),
      });
    }
  }

  return { tables, relations };
}

function parseMermaidSequence(body: string): {
  participants: Array<{ rawId: string; name: string; isActor: boolean }>;
  messages: Array<{ sourceRawId: string; targetRawId: string; label: string; isAsync: boolean }>;
} {
  const participantMap = new Map<string, { rawId: string; name: string; isActor: boolean }>();
  const messages: Array<{ sourceRawId: string; targetRawId: string; label: string; isAsync: boolean }> = [];

  const ensureParticipant = (rawId: string, name?: string, isActor = false): void => {
    const existing = participantMap.get(rawId);
    if (existing !== undefined) {
      if (name !== undefined && name !== '') existing.name = name;
      if (isActor) existing.isActor = true;
      return;
    }
    participantMap.set(rawId, { rawId, name: name && name !== '' ? name : rawId, isActor });
  };

  for (const rawLine of body.split('\n')) {
    const line = rawLine.replace(/%%.*$/, '').trim();
    if (
      line === '' ||
      /^sequenceDiagram\b/i.test(line) ||
      /^(autonumber|activate|deactivate|note|loop|alt|else|opt|par|and|end|rect)\b/i.test(line)
    ) {
      continue;
    }

    const declMatch = /^(participant|actor)\s+([A-Za-z0-9_-]+)(?:\s+as\s+(.+))?$/i.exec(line);
    if (declMatch !== null && declMatch[1] !== undefined && declMatch[2] !== undefined) {
      ensureParticipant(
        declMatch[2],
        declMatch[3]?.trim().replace(/^["']|["']$/g, ''),
        declMatch[1].toLowerCase() === 'actor',
      );
      continue;
    }

    const msgMatch =
      /^([A-Za-z0-9_]+(?:-[A-Za-z0-9_]+)*)\s*(-->>|->>|--x|-x|-->|->|--\)|-\))\s*[+-]?([A-Za-z0-9_]+(?:-[A-Za-z0-9_]+)*)\s*:\s*(.*)$/.exec(
        line,
      );
    if (msgMatch !== null && msgMatch[1] !== undefined && msgMatch[2] !== undefined && msgMatch[3] !== undefined) {
      ensureParticipant(msgMatch[1]);
      ensureParticipant(msgMatch[3]);
      messages.push({
        sourceRawId: msgMatch[1],
        targetRawId: msgMatch[3],
        label: (msgMatch[4] ?? '').trim(),
        isAsync: msgMatch[2].startsWith('--') || msgMatch[2].endsWith(')'),
      });
    }
  }

  return { participants: Array.from(participantMap.values()), messages };
}

/**
 * 将现有 Mermaid 图（flowchart / erDiagram / sequenceDiagram）解析并导入为结构化 .arch/ WorkspaceState。
 */
export function importMermaidToWorkspace(
  workspace: WorkspaceState,
  rawMermaid: string,
  options?: {
    targetViewId?: string;
    flowName?: string;
  },
): MermaidImportResult {
  const body = stripMermaidFences(rawMermaid);
  const diagramKind = detectMermaidDiagramKind(body);
  if (diagramKind === 'unknown') {
    throw new Error(
      '未识别到支持的 Mermaid 图类型；目前支持 flowchart / graph、erDiagram 与 sequenceDiagram。',
    );
  }

  const next = structuredClone(workspace);
  const createdEntities: string[] = [];
  const createdRelations: string[] = [];

  const allocEntityId = (prefix: string, rawKey: string): string => {
    const base = `${prefix}_${toIdSlug(rawKey)}`;
    let id = base;
    let seq = 2;
    while (next.model.entities[id] !== undefined) {
      id = `${base}_${seq}`;
      seq += 1;
    }
    return id;
  };

  const allocRelationId = (baseSlug: string): string => {
    const base = `rel_${toIdSlug(baseSlug)}`;
    let id = base;
    let seq = 2;
    while (next.model.relations[id] !== undefined) {
      id = `${base}_${seq}`;
      seq += 1;
    }
    return id;
  };

  const placeNodeInView = (view: ViewDocument, entityId: string, indexHint: number): void => {
    const ent = next.model.entities[entityId];
    if (ent === undefined || view.nodes[entityId] !== undefined) return;
    const existingRects = Object.entries(view.nodes)
      .map(([id, proj]) => {
        const e = next.model.entities[id];
        return e !== undefined ? measureNodeRect(e, proj, 'standard') : null;
      })
      .filter((r): r is NonNullable<typeof r> => r !== null);
    const bounds = measureNodeRect(ent, { x: 0, y: 0 }, 'standard');
    const pos = findNonOverlappingNodePosition({
      preferredX: 120 + (indexHint % 4) * 280,
      preferredY: 120 + Math.floor(indexHint / 4) * 200,
      width: bounds.width,
      height: bounds.height,
      existingRects,
    });
    view.nodes[entityId] = { x: Math.round(pos.x), y: Math.round(pos.y) };
  };

  if (diagramKind === 'flowchart') {
    const parsed = parseMermaidFlowchart(body);
    if (parsed.nodes.size === 0) {
      throw new Error('未在 Mermaid Flowchart 中解析到任何节点');
    }

    const viewId =
      options?.targetViewId !== undefined && next.views[options.targetViewId] !== undefined
        ? options.targetViewId
        : (Object.values(next.views).find((v) => v.kind === 'architecture')?.id ?? 'view_l1_system');

    if (next.views[viewId] === undefined) {
      next.views[viewId] = {
        schemaVersion: SUPPORTED_SCHEMA_VERSION,
        id: viewId,
        name: 'System Architecture',
        kind: 'architecture',
        nodes: {},
      };
    }
    const targetView = next.views[viewId]!;

    // Domains from subgraphs
    const domainIdMap = new Map<string, string>();
    for (const [subId, title] of parsed.subgraphs.entries()) {
      const domId = allocEntityId('dom', subId);
      domainIdMap.set(subId, domId);
      next.model.entities[domId] = {
        id: domId,
        kind: 'domain',
        name: title,
      };
      createdEntities.push(domId);
    }

    // Nodes
    const nodeIdMap = new Map<string, string>();
    for (const node of parsed.nodes.values()) {
      const kind = inferEntityKindFromShapeAndName(node.label, node.shapeHint);
      const prefix =
        kind === 'database'
          ? 'db'
          : kind === 'cache'
            ? 'cache'
            : kind === 'queue'
              ? 'mq'
              : kind === 'gateway'
                ? 'gw'
                : kind === 'external'
                  ? 'ext'
                  : 'svc';
      const existingByName = Object.values(next.model.entities).find(
        (e) => e.name.toLowerCase() === node.label.toLowerCase(),
      );
      if (existingByName !== undefined) {
        nodeIdMap.set(node.rawId, existingByName.id);
        if (targetView.nodes[existingByName.id] === undefined) {
          placeNodeInView(targetView, existingByName.id, nodeIdMap.size);
        }
        continue;
      }

      const entityId = allocEntityId(prefix, node.rawId);
      nodeIdMap.set(node.rawId, entityId);
      const parentId = node.domainRawId !== undefined ? domainIdMap.get(node.domainRawId) : undefined;
      const entity: Entity = {
        id: entityId,
        kind,
        name: node.label,
        ...(parentId !== undefined ? { parentId } : {}),
      };
      next.model.entities[entityId] = entity;
      createdEntities.push(entityId);

      placeNodeInView(targetView, entityId, nodeIdMap.size);
    }

    // Edges
    for (const edge of parsed.edges) {
      const srcId = nodeIdMap.get(edge.sourceRawId);
      const tgtId = nodeIdMap.get(edge.targetRawId);
      if (srcId === undefined || tgtId === undefined || srcId === tgtId) continue;
      const tgtKind = next.model.entities[tgtId]?.kind ?? 'service';
      const inferred = inferRelationKind(edge.isDashed, edge.label, tgtKind);
      const relId = allocRelationId(`${edge.sourceRawId}_${edge.targetRawId}`);
      const rel: Relation = {
        id: relId,
        kind: inferred.kind,
        source: { entityId: srcId },
        target: { entityId: tgtId },
        ...(inferred.protocol !== undefined ? { protocol: inferred.protocol } : {}),
        ...(edge.label !== '' ? { label: edge.label } : {}),
      };
      next.model.relations[relId] = rel;
      createdRelations.push(relId);
    }

    const layout = computeSmartAutoLayout(next.model, targetView, { direction: parsed.direction });
    next.views[viewId] = layout.view;

    return {
      workspace: next,
      diagramKind: 'flowchart',
      targetViewId: viewId,
      createdEntities,
      createdRelations,
    };
  }

  if (diagramKind === 'er') {
    const parsed = parseMermaidEr(body);
    if (parsed.tables.size === 0) {
      throw new Error('未在 Mermaid erDiagram 中解析到任何实体表定义');
    }

    let dbId = Object.values(next.model.entities).find((e) => e.kind === 'database')?.id;
    if (dbId === undefined) {
      dbId = allocEntityId('db', 'mermaid_er');
      next.model.entities[dbId] = {
        id: dbId,
        kind: 'database',
        name: 'ER Database',
        tech: ['PostgreSQL'],
      };
      createdEntities.push(dbId);
    }

    let erViewId =
      options?.targetViewId !== undefined && next.views[options.targetViewId]?.kind === 'er'
        ? options.targetViewId
        : Object.values(next.views).find((v) => v.kind === 'er')?.id;

    if (erViewId === undefined) {
      erViewId = 'view_er_mermaid';
      const erViewDoc: ViewDocument = {
        schemaVersion: SUPPORTED_SCHEMA_VERSION,
        id: erViewId,
        name: 'Mermaid ER Model',
        kind: 'er',
        dataModelKind: 'relational',
        rootEntityId: dbId,
        nodes: {},
      };
      next.views[erViewId] = erViewDoc;
    }
    const erView = next.views[erViewId]!;

    const tableIdMap = new Map<string, string>();
    for (const [rawName, members] of parsed.tables.entries()) {
      const tableName = rawName.toLowerCase();
      const existing = Object.values(next.model.entities).find(
        (e) => e.kind === 'table' && e.name.toLowerCase() === tableName,
      );
      if (existing !== undefined) {
        tableIdMap.set(rawName, existing.id);
        if (members.length > 0) {
          next.model.entities[existing.id] = { ...existing, members };
        }
        if (erView.nodes[existing.id] === undefined) {
          placeNodeInView(erView, existing.id, tableIdMap.size);
        }
        continue;
      }

      const entityId = allocEntityId('tbl', rawName);
      tableIdMap.set(rawName, entityId);
      next.model.entities[entityId] = {
        id: entityId,
        kind: 'table',
        name: tableName,
        parentId: dbId,
        ...(members.length > 0 ? { members } : {}),
      };
      createdEntities.push(entityId);

      placeNodeInView(erView, entityId, tableIdMap.size);
    }

    for (const rel of parsed.relations) {
      const srcId = tableIdMap.get(rel.source);
      const tgtId = tableIdMap.get(rel.target);
      if (srcId === undefined || tgtId === undefined) continue;
      const relId = allocRelationId(`fk_${rel.source}_${rel.target}`);
      next.model.relations[relId] = {
        id: relId,
        kind: 'foreign_key',
        source: { entityId: srcId },
        target: { entityId: tgtId },
        cardinality: rel.cardinality,
        ...(rel.label !== '' ? { label: rel.label } : {}),
      };
      createdRelations.push(relId);
    }

    const layout = computeSmartAutoLayout(next.model, erView, { direction: 'LR' });
    next.views[erViewId] = layout.view;

    return {
      workspace: next,
      diagramKind: 'er',
      targetViewId: erViewId,
      createdEntities,
      createdRelations,
    };
  }

  // sequenceDiagram
  const parsedSeq = parseMermaidSequence(body);
  if (parsedSeq.participants.length === 0 || parsedSeq.messages.length === 0) {
    throw new Error('未在 Mermaid sequenceDiagram 中解析到有效的参与者或交互消息');
  }

  const partIdMap = new Map<string, string>();
  const lifelineOrder: string[] = [];

  for (const p of parsedSeq.participants) {
    const existing = Object.values(next.model.entities).find(
      (e) => e.name.toLowerCase() === p.name.toLowerCase(),
    );
    if (existing !== undefined) {
      partIdMap.set(p.rawId, existing.id);
      lifelineOrder.push(existing.id);
      continue;
    }
    const kind = inferEntityKindFromShapeAndName(p.name, p.isActor ? 'actor' : 'rect');
    const prefix = kind === 'external' ? 'ext' : kind === 'gateway' ? 'gw' : kind === 'queue' ? 'mq' : 'svc';
    const entityId = allocEntityId(prefix, p.rawId);
    partIdMap.set(p.rawId, entityId);
    lifelineOrder.push(entityId);
    next.model.entities[entityId] = {
      id: entityId,
      kind,
      name: p.name,
    };
    createdEntities.push(entityId);
  }

  const steps: FlowStep[] = [];
  parsedSeq.messages.forEach((msg, idx) => {
    const srcId = partIdMap.get(msg.sourceRawId);
    const tgtId = partIdMap.get(msg.targetRawId);
    if (srcId === undefined || tgtId === undefined) return;
    const tgtKind = next.model.entities[tgtId]?.kind ?? 'service';
    const inferred = inferRelationKind(msg.isAsync, msg.label, tgtKind);
    const relId = allocRelationId(`seq_${idx + 1}_${msg.sourceRawId}_${msg.targetRawId}`);
    next.model.relations[relId] = {
      id: relId,
      kind: inferred.kind,
      source: { entityId: srcId },
      target: { entityId: tgtId },
      ...(inferred.protocol !== undefined ? { protocol: inferred.protocol } : {}),
      ...(msg.label !== '' ? { label: msg.label } : {}),
    };
    createdRelations.push(relId);

    steps.push({
      order: idx + 1,
      relationId: relId,
      branch: msg.isAsync ? 'async' : 'main',
      ...(msg.label !== '' ? { note: msg.label } : {}),
    });
  });

  let flowId = 'flow_mermaid_seq';
  let fSeq = 2;
  while (next.model.flows[flowId] !== undefined) {
    flowId = `flow_mermaid_seq_${fSeq}`;
    fSeq += 1;
  }
  const flowName = options?.flowName?.trim() || 'Mermaid Sequence Flow';
  const newFlow: Flow = {
    id: flowId,
    name: flowName,
    steps,
  };
  next.model.flows[flowId] = newFlow;

  let seqViewId = `view_flow_${toIdSlug(flowId)}`;
  let vSeq = 2;
  while (next.views[seqViewId] !== undefined) {
    seqViewId = `view_flow_${toIdSlug(flowId)}_${vSeq}`;
    vSeq += 1;
  }
  next.views[seqViewId] = {
    schemaVersion: SUPPORTED_SCHEMA_VERSION,
    id: seqViewId,
    name: flowName,
    kind: 'flow',
    defaultFlowId: flowId,
    lifelineOrder,
    nodes: {},
  };

  return {
    workspace: next,
    diagramKind: 'sequence',
    targetViewId: seqViewId,
    createdEntities,
    createdRelations,
    createdFlowId: flowId,
  };
}
