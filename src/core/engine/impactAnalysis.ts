// ============================================================================
// Arch Workbench Change Impact / Blast Radius Analysis Engine (v0.13)
// Pure TypeScript — ZERO React, Zustand, DOM, or Node.js dependencies.
// Computes directional multi-hop upstream/downstream blast radius across
// L1/L2/L3 architecture, multi-model data schemas (table/cache_key/event_schema),
// business flows (sequence diagrams), views, and ADRs with strict cycle guards.
// ============================================================================

import { isDataSchemaEntityKind } from '../schema/constants';
import type {
  ArchitectureDecisionRecord,
  Entity,
  EntityKind,
  RelationKind,
  SemanticModel,
  ViewDocument,
  WorkspaceState,
} from '../schema/types';
import {
  resolveArchitectureViewLevel,
  resolveDataModelKind,
} from './viewRules';

export type ImpactDirection = 'both' | 'upstream' | 'downstream';
export type ImpactRiskLevel = 'critical' | 'high' | 'medium' | 'low';

export interface ImpactAnalysisOptions {
  /** 最大传播跳数（默认 3，上限 5） */
  maxDepth?: number;
  /** 传播方向：upstream（谁依赖我）、downstream（我依赖谁）、both（双向） */
  direction?: ImpactDirection;
  /** 是否自动将目标实体的后代（如 DB 下属表、服务下属组件、域下属服务）纳入影响源集合（默认 true） */
  includeDescendants?: boolean;
}

export interface ImpactRelationEdge {
  relationId: string;
  kind: RelationKind;
  protocol?: string;
  label?: string;
}

export interface ImpactedEntityNode {
  entityId: string;
  name: string;
  kind: EntityKind;
  hop: number;
  direction: 'upstream' | 'downstream' | 'both';
  viaRelations: ImpactRelationEdge[];
  viewIds: string[];
  hasPii: boolean;
}

export interface ImpactedFlowItem {
  flowId: string;
  name: string;
  criticality?: 'P0' | 'P1' | 'P2';
  matchedStepOrders: number[];
  touchesEntryPoint: boolean;
}

export interface ImpactedViewItem {
  viewId: string;
  name: string;
  badge: string;
  hitEntityCount: number;
}

export interface ImpactAnalysisReport {
  target: {
    id: string;
    name: string;
    kind: EntityKind;
    descendantIds: string[];
    hasPii: boolean;
  };
  maxDepth: number;
  direction: ImpactDirection;
  riskLevel: ImpactRiskLevel;
  riskReasons: string[];
  upstream: ImpactedEntityNode[];
  downstream: ImpactedEntityNode[];
  allImpactedEntityIds: string[];
  allImpactedRelationIds: string[];
  impactedFlows: ImpactedFlowItem[];
  impactedViews: ImpactedViewItem[];
  impactedAdrs: ArchitectureDecisionRecord[];
  summaryText: string;
}

function compareAscii(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function collectDescendantsSafe(
  rootId: string,
  entities: Record<string, Entity>,
): string[] {
  const result: string[] = [];
  for (const candidate of Object.values(entities)) {
    if (candidate.id === rootId) continue;
    const visited = new Set<string>([candidate.id]);
    let curr: string | undefined = candidate.parentId;
    while (curr !== undefined) {
      if (curr === rootId) {
        result.push(candidate.id);
        break;
      }
      if (visited.has(curr)) break;
      visited.add(curr);
      curr = entities[curr]?.parentId;
    }
  }
  return result.sort(compareAscii);
}

function collectAncestorsSafe(
  entityId: string,
  entities: Record<string, Entity>,
): string[] {
  const chain: string[] = [];
  const visited = new Set<string>([entityId]);
  let curr: string | undefined = entities[entityId]?.parentId;
  while (curr !== undefined) {
    if (visited.has(curr)) break;
    visited.add(curr);
    chain.push(curr);
    curr = entities[curr]?.parentId;
  }
  return chain;
}

function entityHasSensitiveFields(entity: Entity): boolean {
  return (entity.members ?? []).some((m) => m.sensitive === true);
}

function resolveViewBadge(model: SemanticModel, view: ViewDocument): string {
  if (view.kind === 'flow') return 'SEQ';
  if (view.kind === 'er') {
    const dk = resolveDataModelKind(model, view);
    if (dk === 'cache') return 'CACHE';
    if (dk === 'event') return 'EVENT';
    if (dk === 'lineage') return 'LINEAGE';
    return 'ER';
  }
  return resolveArchitectureViewLevel(model, view).toUpperCase();
}

/**
 * 计算单实体变更的端到端影响面（Blast Radius）：
 * 1. 自动纳入目标实体的语义后代（如改 DB 含表、改 Service 含内部组件、改 Domain 含子服务）；
 * 2. 若目标为细粒度数据模型（table / cache_key / event_schema）或内部组件（component），
 *    同时把指向其父容器（database / cache / queue / service）的外部调用方纳入 1-hop 上游影响；
 * 3. 多跳有向 BFS 分别追踪上游调用方与下游依赖（含跨存储数据血缘）；
 * 4. 聚合受影响的业务链路（Flows）、视图（Views）、架构决策（ADRs）与风险分级。
 */
export function analyzeEntityImpact(
  workspace: WorkspaceState,
  targetEntityId: string,
  options: ImpactAnalysisOptions = {},
): ImpactAnalysisReport | null {
  const { model, views } = workspace;
  const target = model.entities[targetEntityId];
  if (target === undefined) return null;

  const maxDepth = Math.max(1, Math.min(5, Math.round(options.maxDepth ?? 3)));
  const direction: ImpactDirection = options.direction ?? 'both';
  const includeDescendants = options.includeDescendants !== false;

  const descendantIds = includeDescendants
    ? collectDescendantsSafe(target.id, model.entities)
    : [];
  const seedIds = new Set<string>([target.id, ...descendantIds]);

  // 预构建视图反查表（entityId -> viewIds）
  const entityToViews = new Map<string, string[]>();
  for (const view of Object.values(views).sort((a, b) => compareAscii(a.id, b.id))) {
    for (const nid of Object.keys(view.nodes)) {
      const list = entityToViews.get(nid) ?? [];
      list.push(view.id);
      entityToViews.set(nid, list);
    }
  }

  // 预构建有向邻接表（按关系 ID 升序确保完全确定性）
  interface AdjEntry {
    neighborId: string;
    edge: ImpactRelationEdge;
  }
  const outgoingAdj = new Map<string, AdjEntry[]>();
  const incomingAdj = new Map<string, AdjEntry[]>();

  const pushAdj = (map: Map<string, AdjEntry[]>, from: string, entry: AdjEntry): void => {
    const list = map.get(from) ?? [];
    list.push(entry);
    map.set(from, list);
  };

  for (const relId of Object.keys(model.relations).sort(compareAscii)) {
    const rel = model.relations[relId];
    if (rel === undefined) continue;
    const src = rel.source.entityId;
    const tgt = rel.target.entityId;
    if (model.entities[src] === undefined || model.entities[tgt] === undefined) continue;
    const edge: ImpactRelationEdge = { relationId: rel.id, kind: rel.kind };
    if (rel.protocol !== undefined) edge.protocol = rel.protocol;
    if (rel.label !== undefined) edge.label = rel.label;
    pushAdj(outgoingAdj, src, { neighborId: tgt, edge });
    pushAdj(incomingAdj, tgt, { neighborId: src, edge });
  }

  const impactedRelationIds = new Set<string>();

  // 预计算每个「调用方 -> 宿主存储」是否已声明细粒度数据模型级访问边（如 service --data_rw--> table/cache_key/event_schema）。
  // 当分析具体子表（如 tbl_shipping）的影响面时，若上游服务已精确声明对同库其他表（如 tbl_products）的 data_rw 边，
  // 则不再通过粗粒度父库边（svc -> db）将其误算为 tbl_shipping 的 1-hop 上游。
  const callersWithFineGrainedAccessByStorage = new Map<string, Set<string>>();
  for (const rel of Object.values(model.relations)) {
    if (rel.kind === 'foreign_key') continue;
    const tgtEnt = model.entities[rel.target.entityId];
    if (tgtEnt === undefined || !isDataSchemaEntityKind(tgtEnt.kind)) continue;
    const storageAncestors = collectAncestorsSafe(tgtEnt.id, model.entities);
    for (const storageId of storageAncestors) {
      const storageEnt = model.entities[storageId];
      if (
        storageEnt !== undefined &&
        (storageEnt.kind === 'database' ||
          storageEnt.kind === 'cache' ||
          storageEnt.kind === 'queue')
      ) {
        const callers = callersWithFineGrainedAccessByStorage.get(storageId) ?? new Set<string>();
        callers.add(rel.source.entityId);
        callersWithFineGrainedAccessByStorage.set(storageId, callers);
      }
    }
  }

  // 通用有向 BFS
  const runBfs = (
    adj: Map<string, AdjEntry[]>,
    extraStartIds: readonly string[],
  ): Map<string, { hop: number; viaRelations: ImpactRelationEdge[] }> => {
    const found = new Map<string, { hop: number; viaRelations: ImpactRelationEdge[] }>();
    const queue: Array<{ id: string; hop: number }> = [];
    const extraStartSet = new Set<string>(extraStartIds);
    const startSet = new Set<string>([...seedIds, ...extraStartIds]);
    for (const sid of Array.from(startSet).sort(compareAscii)) {
      queue.push({ id: sid, hop: 0 });
    }

    let head = 0;
    while (head < queue.length) {
      const curr = queue[head]!;
      head += 1;
      if (curr.hop >= maxDepth) continue;
      const isExpandedParentStorage =
        curr.hop === 0 && extraStartSet.has(curr.id) && !seedIds.has(curr.id);
      const fineGrainedCallers = isExpandedParentStorage
        ? callersWithFineGrainedAccessByStorage.get(curr.id)
        : undefined;
      const neighbors = adj.get(curr.id) ?? [];
      for (const { neighborId, edge } of neighbors) {
        if (fineGrainedCallers !== undefined && fineGrainedCallers.has(neighborId)) {
          // 该调用方已对本存储内部具体表/键/事件声明了精确边：若触及目标则由 seedIds 直接命中，不重复沿父库展开
          continue;
        }
        if (seedIds.has(neighborId) || startSet.has(neighborId)) {
          impactedRelationIds.add(edge.relationId);
          continue;
        }
        const nextHop = curr.hop + 1;
        impactedRelationIds.add(edge.relationId);
        const existing = found.get(neighborId);
        if (existing === undefined) {
          found.set(neighborId, { hop: nextHop, viaRelations: [edge] });
          queue.push({ id: neighborId, hop: nextHop });
        } else {
          if (
            nextHop <= existing.hop &&
            !existing.viaRelations.some((r) => r.relationId === edge.relationId)
          ) {
            existing.viaRelations.push(edge);
          }
        }
      }
    }
    return found;
  };

  // 若目标是数据模型叶子（table/cache_key/event_schema）或服务内部组件（component），
  // 上游访问其宿主存储/宿主服务的调用方同样可能受契约变更影响
  const extraUpstreamRoots: string[] = [];
  if (isDataSchemaEntityKind(target.kind) || target.kind === 'component') {
    const ancestors = collectAncestorsSafe(target.id, model.entities);
    for (const ancId of ancestors) {
      const anc = model.entities[ancId];
      if (anc !== undefined && anc.kind !== 'domain') {
        extraUpstreamRoots.push(ancId);
      }
    }
  }

  const upstreamMap =
    direction === 'both' || direction === 'upstream'
      ? runBfs(incomingAdj, extraUpstreamRoots)
      : new Map<string, { hop: number; viaRelations: ImpactRelationEdge[] }>();

  const downstreamMap =
    direction === 'both' || direction === 'downstream'
      ? runBfs(outgoingAdj, [])
      : new Map<string, { hop: number; viaRelations: ImpactRelationEdge[] }>();

  const buildNodeList = (
    map: Map<string, { hop: number; viaRelations: ImpactRelationEdge[] }>,
    otherMap: Map<string, { hop: number; viaRelations: ImpactRelationEdge[] }>,
    side: 'upstream' | 'downstream',
  ): ImpactedEntityNode[] => {
    const list: ImpactedEntityNode[] = [];
    for (const [eid, info] of map.entries()) {
      const ent = model.entities[eid];
      if (ent === undefined) continue;
      list.push({
        entityId: eid,
        name: ent.name,
        kind: ent.kind,
        hop: info.hop,
        direction: otherMap.has(eid) ? 'both' : side,
        viaRelations: info.viaRelations,
        viewIds: entityToViews.get(eid) ?? [],
        hasPii: entityHasSensitiveFields(ent),
      });
    }
    return list.sort((a, b) => a.hop - b.hop || compareAscii(a.entityId, b.entityId));
  };

  const upstream = buildNodeList(upstreamMap, downstreamMap, 'upstream');
  const downstream = buildNodeList(downstreamMap, upstreamMap, 'downstream');

  const allImpactedSet = new Set<string>([
    ...seedIds,
    ...upstream.map((u) => u.entityId),
    ...downstream.map((d) => d.entityId),
  ]);

  // 聚合内部关系（种子集合与受影响集合之间的直连边也纳入高亮）
  for (const rel of Object.values(model.relations)) {
    if (seedIds.has(rel.source.entityId) && allImpactedSet.has(rel.target.entityId)) {
      impactedRelationIds.add(rel.id);
    }
    if (seedIds.has(rel.target.entityId) && allImpactedSet.has(rel.source.entityId)) {
      impactedRelationIds.add(rel.id);
    }
  }

  // 统计受影响的业务链路（Flows）
  const impactedFlows: ImpactedFlowItem[] = [];
  for (const flowId of Object.keys(model.flows).sort(compareAscii)) {
    const flow = model.flows[flowId];
    if (flow === undefined) continue;
    const orders = new Set<number>();
    for (const step of flow.steps) {
      const rel = model.relations[step.relationId];
      if (rel === undefined) continue;
      if (
        impactedRelationIds.has(rel.id) ||
        seedIds.has(rel.source.entityId) ||
        seedIds.has(rel.target.entityId)
      ) {
        orders.add(step.order);
      }
    }
    // 仅当目标实体（或其后代）本身直接作为该业务链路的 entryPoint 时才标注 touchesEntryPoint，
    // 避免间接波及的下游链路也被误标为 (entryPoint)
    const touchesEntryPoint =
      flow.entryPoint !== undefined && seedIds.has(flow.entryPoint.entityId);
    if (orders.size > 0 || touchesEntryPoint) {
      const item: ImpactedFlowItem = {
        flowId: flow.id,
        name: flow.name,
        matchedStepOrders: Array.from(orders).sort((a, b) => a - b),
        touchesEntryPoint,
      };
      if (flow.criticality !== undefined) item.criticality = flow.criticality;
      impactedFlows.push(item);
    }
  }
  const critRank = (c?: 'P0' | 'P1' | 'P2'): number => (c === 'P0' ? 0 : c === 'P1' ? 1 : c === 'P2' ? 2 : 3);
  impactedFlows.sort((a, b) => critRank(a.criticality) - critRank(b.criticality) || compareAscii(a.flowId, b.flowId));

  // 统计受影响的视图（含时序视图）
  const impactedFlowIdSet = new Set(impactedFlows.map((f) => f.flowId));
  const impactedViews: ImpactedViewItem[] = [];
  for (const view of Object.values(views).sort((a, b) => compareAscii(a.id, b.id))) {
    if (view.kind === 'flow') {
      if (view.defaultFlowId !== undefined && impactedFlowIdSet.has(view.defaultFlowId)) {
        impactedViews.push({
          viewId: view.id,
          name: view.name,
          badge: 'SEQ',
          hitEntityCount: 1,
        });
      }
      continue;
    }
    let hitCount = 0;
    for (const nid of Object.keys(view.nodes)) {
      if (allImpactedSet.has(nid)) hitCount += 1;
    }
    if (hitCount > 0 || (view.rootEntityId !== undefined && allImpactedSet.has(view.rootEntityId))) {
      impactedViews.push({
        viewId: view.id,
        name: view.name,
        badge: resolveViewBadge(model, view),
        hitEntityCount: hitCount,
      });
    }
  }

  // 统计关联的架构决策记录（ADRs）
  const impactedAdrs: ArchitectureDecisionRecord[] = Object.values(model.adrs ?? {})
    .filter(
      (adr) =>
        (adr.entityIds?.some((eid) => allImpactedSet.has(eid)) ?? false) ||
        (adr.relationIds?.some((rid) => impactedRelationIds.has(rid)) ?? false),
    )
    .sort((a, b) => compareAscii(a.id, b.id));

  // 风险等级评估（确定性规则）
  const p0FlowCount = impactedFlows.filter((f) => f.criticality === 'P0').length;
  const targetHasPii =
    entityHasSensitiveFields(target) ||
    descendantIds.some((id) => {
      const e = model.entities[id];
      return e !== undefined && entityHasSensitiveFields(e);
    });
  const totalPeers = new Set([...upstream.map((u) => u.entityId), ...downstream.map((d) => d.entityId)]).size;
  const riskReasons: string[] = [];
  if (p0FlowCount > 0) riskReasons.push(`波及 ${p0FlowCount} 条 P0 核心业务链路`);
  if (targetHasPii) riskReasons.push('包含敏感/PII 字段契约');
  if (upstream.length >= 3) riskReasons.push(`存在 ${upstream.length} 个上游直接/间接调用方`);
  if (downstream.length >= 3) riskReasons.push(`级联影响 ${downstream.length} 个下游组件或存储`);
  if (impactedAdrs.length > 0) riskReasons.push(`涉及 ${impactedAdrs.length} 条已归档架构决策 (ADR)`);

  let riskLevel: ImpactRiskLevel = 'low';
  if (p0FlowCount > 0 && (upstream.length >= 2 || targetHasPii || totalPeers >= 4)) {
    riskLevel = 'critical';
  } else if (p0FlowCount > 0 || targetHasPii || totalPeers >= 4) {
    riskLevel = 'high';
  } else if (totalPeers >= 2 || impactedFlows.length > 0) {
    riskLevel = 'medium';
  }

  const summaryText = `变更「${target.name}」预计波及 ${upstream.length} 个上游调用方、${downstream.length} 个下游依赖、${impactedFlows.length} 条业务链路与 ${impactedViews.length} 个视图（风险等级：${riskLevel.toUpperCase()}）`;

  return {
    target: {
      id: target.id,
      name: target.name,
      kind: target.kind,
      descendantIds,
      hasPii: targetHasPii,
    },
    maxDepth,
    direction,
    riskLevel,
    riskReasons,
    upstream,
    downstream,
    allImpactedEntityIds: Array.from(allImpactedSet).sort(compareAscii),
    allImpactedRelationIds: Array.from(impactedRelationIds).sort(compareAscii),
    impactedFlows,
    impactedViews,
    impactedAdrs,
    summaryText,
  };
}

/** 将影响面分析报告格式化为可直接贴入 PR / 评审文档的 Markdown */
export function formatImpactReportMarkdown(report: ImpactAnalysisReport): string {
  const lines: string[] = [
    `## 变更影响面分析：${report.target.name} (\`${report.target.id}\`)`,
    '',
    `- **实体类型**：\`${report.target.kind}\`${report.target.hasPii ? ' · 🔒 包含 PII 敏感字段' : ''}`,
    `- **风险评级**：**${report.riskLevel.toUpperCase()}**${report.riskReasons.length > 0 ? `（${report.riskReasons.join('；')}）` : ''}`,
    `- **分析范围**：方向 \`${report.direction}\`，最大深度 \`${report.maxDepth}\` 跳`,
    `- **影响摘要**：上游 ${report.upstream.length} 个 / 下游 ${report.downstream.length} 个 / 链路 ${report.impactedFlows.length} 条 / 视图 ${report.impactedViews.length} 个 / ADR ${report.impactedAdrs.length} 条`,
    '',
  ];

  if (report.upstream.length > 0) {
    lines.push('### 上游调用方 / 生产者（Upstream）', '', '| 跳数 | 实体 | 类型 | 关联协议 / 标签 |', '| :---: | --- | --- | --- |');
    for (const u of report.upstream) {
      const relSummary = u.viaRelations
        .map((r) => [r.protocol ?? r.kind, r.label].filter(Boolean).join(' · '))
        .join('; ');
      lines.push(`| ${u.hop} | ${u.name} (\`${u.entityId}\`) | \`${u.kind}\` | ${relSummary || '-'} |`);
    }
    lines.push('');
  }

  if (report.downstream.length > 0) {
    lines.push('### 下游依赖 / 消费者（Downstream）', '', '| 跳数 | 实体 | 类型 | 关联协议 / 标签 |', '| :---: | --- | --- | --- |');
    for (const d of report.downstream) {
      const relSummary = d.viaRelations
        .map((r) => [r.protocol ?? r.kind, r.label].filter(Boolean).join(' · '))
        .join('; ');
      lines.push(`| ${d.hop} | ${d.name} (\`${d.entityId}\`) | \`${d.kind}\` | ${relSummary || '-'} |`);
    }
    lines.push('');
  }

  if (report.impactedFlows.length > 0) {
    lines.push('### 受影响业务链路（Flows / Sequence）', '', '| 链路 | 等级 | 涉及步骤 |', '| --- | :---: | --- |');
    for (const fl of report.impactedFlows) {
      const steps =
        fl.matchedStepOrders.length > 0
          ? fl.matchedStepOrders.map((o) => `#${o}`).join(', ')
          : fl.touchesEntryPoint
            ? '入口 Endpoint'
            : '-';
      lines.push(`| ${fl.name} (\`${fl.flowId}\`) | ${fl.criticality ?? '-'} | ${steps} |`);
    }
    lines.push('');
  }

  if (report.impactedAdrs.length > 0) {
    lines.push('### 关联架构决策提醒（ADRs）', '');
    for (const adr of report.impactedAdrs) {
      lines.push(`- **${adr.id}** [${adr.status}] ${adr.title} — ${adr.decision}`);
    }
    lines.push('');
  }

  return lines.join('\n');
}
