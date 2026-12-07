// ============================================================================
// Arch Workbench AI Pre-Change Architecture Brief Engine (v0.14)
// Pure TypeScript — ZERO React, Zustand, DOM, or Node.js dependencies.
// Aggregates everything an AI Coding Agent needs BEFORE editing code in ONE call:
//   - Target entity definition, ancestry, descendants & API/column contracts (incl. PII)
//   - Direct 1-hop neighborhood relations (protocol / timeoutMs / retryable / cardinality)
//   - Data schema constraints (ER tables/FKs, Redis cache_keys/TTL, MQ event_schemas/topics)
//   - Multi-hop Blast Radius & risk level
//   - Business flows (P0/P1/P2 critical paths & step orders)
//   - Linked Architecture Decision Records (ADRs)
//   - Applicable & violated Architecture Fitness Rules (`.arch/rules.yaml`)
//   - Deterministic actionable pre-change checklist
// ============================================================================

import { isDataSchemaEntityKind } from '../schema/constants';
import type {
  ArchitectureDecisionRecord,
  ArchitectureRuleKind,
  ArchitectureRuleSeverity,
  Entity,
  EntityKind,
  EntityMember,
  FitnessRuleViolation,
  Relation,
  RelationKind,
  WorkspaceState,
} from '../schema/types';
import {
  evaluateArchitectureRules,
  listApplicableRulesForEntity,
} from './fitnessRules';
import {
  analyzeEntityImpact,
  type ImpactAnalysisReport,
  type ImpactDirection,
} from './impactAnalysis';
import { applyEnvironmentOverlayToModel } from './overlays';
import { compareAscii } from './utils/common';

export interface PreChangeBriefOptions {
  /** 最大传播跳数（默认 2，上限 5） */
  maxDepth?: number;
  /** 影响面传播方向（默认 both） */
  direction?: ImpactDirection;
  /** 可选：叠加指定环境 Overlay（如 prod / staging） */
  envOverlayId?: string | null;
}

export interface BriefRelationItem {
  relationId: string;
  direction: 'incoming' | 'outgoing';
  kind: RelationKind;
  peerEntityId: string;
  peerEntityName: string;
  peerEntityKind: EntityKind;
  protocol?: string;
  label?: string;
  timeoutMs?: number;
  retryable?: boolean;
  cardinality?: string;
  sourceMemberId?: string;
  targetMemberId?: string;
}

export interface BriefDataConstraintItem {
  entityId: string;
  name: string;
  kind: 'table' | 'cache_key' | 'event_schema';
  parentStorageId?: string;
  relationKind?: RelationKind;
  summary?: string;
  piiColumns: string[];
  primaryKeys: string[];
  foreignKeys: string[];
  ttl?: string;
  keyPattern?: string;
  topicName?: string;
  dlqTopic?: string;
  idempotencyKey?: string;
}

export interface PreChangeBriefReport {
  envOverlayId: string | null;
  target: {
    id: string;
    name: string;
    kind: EntityKind;
    summary?: string;
    tech: string[];
    spec: Record<string, unknown>;
    ancestors: Array<{ id: string; name: string; kind: EntityKind }>;
    children: Array<{ id: string; name: string; kind: EntityKind }>;
    members: EntityMember[];
    piiMembers: string[];
  };
  neighborhood: {
    incoming: BriefRelationItem[];
    outgoing: BriefRelationItem[];
  };
  dataConstraints: BriefDataConstraintItem[];
  blastRadius: ImpactAnalysisReport;
  flows: ImpactAnalysisReport['impactedFlows'];
  adrs: ArchitectureDecisionRecord[];
  governance: {
    ruleCount: number;
    violatedRules: FitnessRuleViolation[];
    applicableRules: Array<{
      id: string;
      name: string;
      kind: ArchitectureRuleKind;
      severity: ArchitectureRuleSeverity;
      summary: string;
    }>;
  };
  checklist: string[];
  briefMarkdown: string;
}

function collectAncestorsSafe(
  entity: Entity,
  entities: Record<string, Entity>,
): Array<{ id: string; name: string; kind: EntityKind }> {
  const result: Array<{ id: string; name: string; kind: EntityKind }> = [];
  const visited = new Set<string>([entity.id]);
  let curr: string | undefined = entity.parentId;
  while (curr !== undefined) {
    if (visited.has(curr)) break;
    visited.add(curr);
    const parent = entities[curr];
    if (parent === undefined) break;
    result.push({ id: parent.id, name: parent.name, kind: parent.kind });
    curr = parent.parentId;
  }
  return result;
}

function summarizeDataEntity(
  ent: Entity,
  relations: Record<string, Relation>,
  entities: Record<string, Entity>,
  relationKind?: RelationKind,
): BriefDataConstraintItem | null {
  if (!isDataSchemaEntityKind(ent.kind)) return null;
  const members = ent.members ?? [];
  const piiColumns = members.filter((m) => m.sensitive === true).map((m) => m.name);
  const primaryKeys = members
    .filter((m) => m.constraints?.includes('PK') === true)
    .map((m) => m.name);

  const foreignKeys: string[] = [];
  for (const relId of Object.keys(relations).sort(compareAscii)) {
    const rel = relations[relId];
    if (rel === undefined || rel.kind !== 'foreign_key') continue;
    if (rel.source.entityId === ent.id) {
      const tgt = entities[rel.target.entityId];
      foreignKeys.push(
        `${rel.source.memberId ?? ent.id} -> ${tgt?.name ?? rel.target.entityId}.${rel.target.memberId ?? 'id'}`,
      );
    } else if (rel.target.entityId === ent.id) {
      const src = entities[rel.source.entityId];
      foreignKeys.push(
        `${src?.name ?? rel.source.entityId}.${rel.source.memberId ?? 'fk'} -> ${rel.target.memberId ?? 'id'} (incoming FK)`,
      );
    }
  }

  const item: BriefDataConstraintItem = {
    entityId: ent.id,
    name: ent.name,
    kind: ent.kind as 'table' | 'cache_key' | 'event_schema',
    piiColumns,
    primaryKeys,
    foreignKeys,
  };
  if (ent.parentId !== undefined) item.parentStorageId = ent.parentId;
  if (relationKind !== undefined) item.relationKind = relationKind;
  if (ent.summary !== undefined) item.summary = ent.summary;
  if (ent.kind === 'cache_key') {
    if (ent.spec?.ttl !== undefined) item.ttl = ent.spec.ttl;
    if (ent.spec?.keyPattern !== undefined) item.keyPattern = ent.spec.keyPattern;
  } else if (ent.kind === 'event_schema') {
    if (ent.spec?.topicName !== undefined) item.topicName = ent.spec.topicName;
    if (ent.spec?.dlqTopic !== undefined) item.dlqTopic = ent.spec.dlqTopic;
    if (ent.spec?.idempotencyKey !== undefined) item.idempotencyKey = ent.spec.idempotencyKey;
  }
  return item;
}

/**
 * 面向 AI 编程代理的「变更前架构简报（Pre-change Architecture Brief）」单次聚合引擎。
 * 一次调用即完整返回目标实体的拓扑、数据约束、PII 字段、影响面、关键链路、ADR、规则红线与自检清单。
 */
export function buildPreChangeBrief(
  workspace: WorkspaceState,
  entityId: string,
  options: PreChangeBriefOptions = {},
): PreChangeBriefReport | null {
  const envId =
    options.envOverlayId !== undefined && options.envOverlayId !== null && options.envOverlayId.trim() !== ''
      ? options.envOverlayId.trim()
      : null;

  const effectiveWorkspace: WorkspaceState =
    envId !== null
      ? {
          ...workspace,
          model: applyEnvironmentOverlayToModel(workspace.model, envId),
        }
      : workspace;

  const entities = effectiveWorkspace.model.entities;
  const relations = effectiveWorkspace.model.relations;
  const target = entities[entityId];
  if (target === undefined) return null;

  const impactOpts: { maxDepth?: number; direction?: ImpactDirection } = {
    maxDepth: Math.max(1, Math.min(5, Math.round(options.maxDepth ?? 2))),
    direction: options.direction ?? 'both',
  };
  const blastRadius = analyzeEntityImpact(effectiveWorkspace, entityId, impactOpts);
  if (blastRadius === null) return null;

  const ancestors = collectAncestorsSafe(target, entities);
  const children = Object.values(entities)
    .filter((e) => e.parentId === target.id)
    .sort((a, b) => compareAscii(a.id, b.id))
    .map((e) => ({ id: e.id, name: e.name, kind: e.kind }));

  const members = [...(target.members ?? [])];
  const piiMembers = members.filter((m) => m.sensitive === true).map((m) => m.name);

  // 1-hop 邻域边
  const incoming: BriefRelationItem[] = [];
  const outgoing: BriefRelationItem[] = [];
  const incidentRelIds = new Set<string>();
  const touchStorageIds = new Map<string, RelationKind>();

  for (const relId of Object.keys(relations).sort(compareAscii)) {
    const rel = relations[relId];
    if (rel === undefined) continue;
    if (rel.target.entityId === target.id) {
      const peer = entities[rel.source.entityId];
      if (peer !== undefined) {
        incidentRelIds.add(rel.id);
        incoming.push({
          relationId: rel.id,
          direction: 'incoming',
          kind: rel.kind,
          peerEntityId: peer.id,
          peerEntityName: peer.name,
          peerEntityKind: peer.kind,
          ...(rel.protocol !== undefined ? { protocol: rel.protocol } : {}),
          ...(rel.label !== undefined ? { label: rel.label } : {}),
          ...(rel.timeoutMs !== undefined ? { timeoutMs: rel.timeoutMs } : {}),
          ...(rel.retryable !== undefined ? { retryable: rel.retryable } : {}),
          ...(rel.cardinality !== undefined ? { cardinality: rel.cardinality } : {}),
          ...(rel.source.memberId !== undefined ? { sourceMemberId: rel.source.memberId } : {}),
          ...(rel.target.memberId !== undefined ? { targetMemberId: rel.target.memberId } : {}),
        });
        if (peer.kind === 'database' || peer.kind === 'cache' || peer.kind === 'queue' || isDataSchemaEntityKind(peer.kind)) {
          touchStorageIds.set(peer.id, rel.kind);
        }
      }
    }
    if (rel.source.entityId === target.id) {
      const peer = entities[rel.target.entityId];
      if (peer !== undefined) {
        incidentRelIds.add(rel.id);
        outgoing.push({
          relationId: rel.id,
          direction: 'outgoing',
          kind: rel.kind,
          peerEntityId: peer.id,
          peerEntityName: peer.name,
          peerEntityKind: peer.kind,
          ...(rel.protocol !== undefined ? { protocol: rel.protocol } : {}),
          ...(rel.label !== undefined ? { label: rel.label } : {}),
          ...(rel.timeoutMs !== undefined ? { timeoutMs: rel.timeoutMs } : {}),
          ...(rel.retryable !== undefined ? { retryable: rel.retryable } : {}),
          ...(rel.cardinality !== undefined ? { cardinality: rel.cardinality } : {}),
          ...(rel.source.memberId !== undefined ? { sourceMemberId: rel.source.memberId } : {}),
          ...(rel.target.memberId !== undefined ? { targetMemberId: rel.target.memberId } : {}),
        });
        if (peer.kind === 'database' || peer.kind === 'cache' || peer.kind === 'queue' || isDataSchemaEntityKind(peer.kind)) {
          touchStorageIds.set(peer.id, rel.kind);
        }
      }
    }
  }

  // 收集关联数据契约（表 / Redis 键 / MQ 事件）：自身、直接后代、以及通过边触达的存储下属数据模型
  const dataConstraintMap = new Map<string, BriefDataConstraintItem>();
  const tryAddDataEntity = (ent: Entity, relKind?: RelationKind): void => {
    if (dataConstraintMap.has(ent.id)) return;
    const item = summarizeDataEntity(ent, relations, entities, relKind);
    if (item !== null) dataConstraintMap.set(ent.id, item);
  };

  if (isDataSchemaEntityKind(target.kind)) {
    tryAddDataEntity(target);
  }
  for (const descId of blastRadius.target.descendantIds) {
    const desc = entities[descId];
    if (desc !== undefined && isDataSchemaEntityKind(desc.kind)) {
      tryAddDataEntity(desc);
    }
  }
  for (const [storageId, relKind] of touchStorageIds.entries()) {
    const storageEnt = entities[storageId];
    if (storageEnt === undefined) continue;
    if (isDataSchemaEntityKind(storageEnt.kind)) {
      tryAddDataEntity(storageEnt, relKind);
    } else {
      for (const candidate of Object.values(entities)) {
        if (candidate.parentId === storageId && isDataSchemaEntityKind(candidate.kind)) {
          tryAddDataEntity(candidate, relKind);
        }
      }
    }
  }

  const dataConstraints = Array.from(dataConstraintMap.values()).sort((a, b) =>
    compareAscii(a.entityId, b.entityId),
  );

  // 架构规则治理状态：筛选影响当前实体/后代/关联边的违规 + 适用于当前实体的红线规则
  const fullRulesReport = evaluateArchitectureRules(effectiveWorkspace);
  const scopeIds = new Set<string>([
    target.id,
    ...blastRadius.target.descendantIds,
    ...Array.from(incidentRelIds),
  ]);
  const violatedRules = fullRulesReport.violations.filter(
    (v) =>
      (v.targetId !== undefined && scopeIds.has(v.targetId)) ||
      (v.relatedIds !== undefined && v.relatedIds.some((rid) => scopeIds.has(rid))),
  );
  const applicableRules = listApplicableRulesForEntity(effectiveWorkspace, target.id);

  // 生成确定性可执行变更前检查清单
  const checklist: string[] = [];
  if (blastRadius.riskLevel === 'critical' || blastRadius.riskLevel === 'high') {
    checklist.push(
      `高风险变更（${blastRadius.riskLevel.toUpperCase()}）：${blastRadius.riskReasons.join('；')}，修改前请确认兼容策略与灰度方案。`,
    );
  }
  const p0Flows = blastRadius.impactedFlows.filter((f) => f.criticality === 'P0');
  if (p0Flows.length > 0) {
    checklist.push(
      `涉及 ${p0Flows.length} 条 P0 核心链路（${p0Flows.map((f) => `${f.name}[${f.flowId}]`).join(', ')}），需回归端到端主流程与降级分支。`,
    );
  }
  const allPii = [
    ...piiMembers.map((m) => `${target.name}.${m}`),
    ...dataConstraints.flatMap((d) => d.piiColumns.map((c) => `${d.name}.${c}`)),
  ];
  if (allPii.length > 0) {
    checklist.push(`触达 PII/敏感字段（${Array.from(new Set(allPii)).join(', ')}）：禁止明文打日志或越权暴露。`);
  }
  const incomingFks = dataConstraints.flatMap((d) =>
    d.foreignKeys.filter((fk) => fk.includes('(incoming FK)')),
  );
  if (incomingFks.length > 0) {
    checklist.push(
      `存在 ${incomingFks.length} 条被引用外键约束，变更主键/字段类型或删除记录前须同步迁移子表。`,
    );
  }
  const acceptedAdrs = blastRadius.impactedAdrs.filter((a) => a.status === 'accepted');
  if (acceptedAdrs.length > 0) {
    checklist.push(
      `受 ${acceptedAdrs.length} 份已生效 ADR 约束（${acceptedAdrs.map((a) => a.id).join(', ')}），如需突破原决策请先提交新 ADR 替代。`,
    );
  }
  if (violatedRules.length > 0) {
    const uniqueRuleIds = Array.from(new Set(violatedRules.map((v) => v.ruleId)));
    checklist.push(
      `当前已存在 ${violatedRules.length} 条架构契约规则违规（${uniqueRuleIds.join(', ')}），建议借本次变更一并修复。`,
    );
  } else if (applicableRules.length > 0) {
    checklist.push(
      `受 ${applicableRules.length} 条架构规则监管（${applicableRules.map((r) => r.id).join(', ')}），新增调用边或修改元数据后请运行 \`arch validate\` 验证。`,
    );
  }
  if (checklist.length === 0) {
    checklist.push('低风险独立变更：完成代码修改后建议运行 `arch validate` 确认模型与契约一致。');
  }

  const reportBase: Omit<PreChangeBriefReport, 'briefMarkdown'> = {
    envOverlayId: envId,
    target: {
      id: target.id,
      name: target.name,
      kind: target.kind,
      ...(target.summary !== undefined ? { summary: target.summary } : {}),
      tech: [...(target.tech ?? [])],
      spec: target.spec !== undefined ? { ...(target.spec as Record<string, unknown>) } : {},
      ancestors,
      children,
      members,
      piiMembers,
    },
    neighborhood: { incoming, outgoing },
    dataConstraints,
    blastRadius,
    flows: blastRadius.impactedFlows,
    adrs: blastRadius.impactedAdrs,
    governance: {
      ruleCount: fullRulesReport.enabledRuleCount,
      violatedRules,
      applicableRules,
    },
    checklist,
  };

  return {
    ...reportBase,
    briefMarkdown: formatPreChangeBriefMarkdown(reportBase),
  };
}

export function formatPreChangeBriefMarkdown(
  brief: Omit<PreChangeBriefReport, 'briefMarkdown'>,
): string {
  const lines: string[] = [
    `# Pre-Change Architecture Brief: ${brief.target.name} (\`${brief.target.id}\`)`,
    '',
    `- **Kind**: \`${brief.target.kind}\`${brief.envOverlayId !== null ? ` · **Env Overlay**: \`${brief.envOverlayId}\`` : ''}`,
    `- **Risk Level**: **${brief.blastRadius.riskLevel.toUpperCase()}**${brief.blastRadius.riskReasons.length > 0 ? ` (${brief.blastRadius.riskReasons.join('；')})` : ''}`,
    `- **Tech Stack**: ${brief.target.tech.length > 0 ? brief.target.tech.map((t) => `\`${t}\``).join(', ') : '-'}`,
  ];
  if (brief.target.summary !== undefined) {
    lines.push(`- **Summary**: ${brief.target.summary}`);
  }
  if (brief.target.ancestors.length > 0) {
    lines.push(
      `- **Ancestors**: ${brief.target.ancestors.map((a) => `${a.name} (\`${a.id}\`)`).join(' < ')}`,
    );
  }

  lines.push('', '## Actionable Pre-Change Checklist');
  for (const item of brief.checklist) {
    lines.push(`- [ ] ${item}`);
  }

  if (brief.neighborhood.incoming.length > 0 || brief.neighborhood.outgoing.length > 0) {
    lines.push('', '## 1-Hop Topology Neighborhood');
    for (const rel of brief.neighborhood.incoming) {
      const meta = [rel.protocol, rel.timeoutMs !== undefined ? `${rel.timeoutMs}ms` : undefined, rel.label]
        .filter((x): x is string => x !== undefined && x !== '')
        .join(' · ');
      lines.push(
        `- **IN** \`${rel.peerEntityId}\` (${rel.peerEntityName}) --\`${rel.kind}\`--> **target**${meta !== '' ? ` (${meta})` : ''}`,
      );
    }
    for (const rel of brief.neighborhood.outgoing) {
      const meta = [rel.protocol, rel.timeoutMs !== undefined ? `${rel.timeoutMs}ms` : undefined, rel.label]
        .filter((x): x is string => x !== undefined && x !== '')
        .join(' · ');
      lines.push(
        `- **OUT** **target** --\`${rel.kind}\`--> \`${rel.peerEntityId}\` (${rel.peerEntityName})${meta !== '' ? ` (${meta})` : ''}`,
      );
    }
  }

  if (brief.dataConstraints.length > 0) {
    lines.push('', '## Data Schema & Storage Constraints');
    for (const dc of brief.dataConstraints) {
      const details: string[] = [];
      if (dc.primaryKeys.length > 0) details.push(`PK: ${dc.primaryKeys.join(', ')}`);
      if (dc.piiColumns.length > 0) details.push(`PII: ${dc.piiColumns.join(', ')}`);
      if (dc.ttl !== undefined) details.push(`TTL: ${dc.ttl}`);
      if (dc.topicName !== undefined) details.push(`Topic: ${dc.topicName}`);
      if (dc.dlqTopic !== undefined) details.push(`DLQ: ${dc.dlqTopic}`);
      if (dc.foreignKeys.length > 0) details.push(`FK: ${dc.foreignKeys.join('; ')}`);
      lines.push(
        `- \`${dc.entityId}\` (${dc.kind}: **${dc.name}**)${details.length > 0 ? ` — ${details.join(' | ')}` : ''}`,
      );
    }
  }

  if (brief.flows.length > 0) {
    lines.push('', '## Impacted Business Flows');
    for (const f of brief.flows) {
      const stepLabel =
        f.matchedStepOrders.length === 0
          ? '#1（未命名步骤）'
          : f.matchedStepOrders.map((order) => `#${order}`).join(', ');
      lines.push(
        `- \`${f.flowId}\` **${f.name}** [${f.criticality ?? 'P1'}] — steps ${stepLabel}${f.touchesEntryPoint ? ' (entryPoint)' : ''}`,
      );
    }
  }

  if (brief.adrs.length > 0) {
    lines.push('', '## Linked ADRs');
    for (const adr of brief.adrs) {
      lines.push(`- \`${adr.id}\` [${adr.status}] **${adr.title}**: ${adr.decision}`);
    }
  }

  if (brief.governance.violatedRules.length > 0 || brief.governance.applicableRules.length > 0) {
    lines.push('', '## Architecture Governance Rules');
    for (const v of brief.governance.violatedRules) {
      lines.push(`- **[VIOLATION ${v.severity.toUpperCase()} \`${v.ruleId}\`]** ${v.message}`);
    }
    for (const r of brief.governance.applicableRules) {
      lines.push(`- **[GUARD \`${r.id}\` (${r.severity})]** ${r.name}: ${r.summary}`);
    }
  }

  return `${lines.join('\n')}\n`;
}
