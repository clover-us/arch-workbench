// ============================================================================
// ArchWeft Architecture Completeness Hints Engine (v0.20)
// Pure TypeScript — ZERO React, Zustand, DOM, or Node.js dependencies.
// Evaluates modeling depth across L1/L2/L3 architecture views, core services,
// multi-model data views, business flows, sequence views, and API endpoint
// coverage so AI agents never stop prematurely on a shallow skeleton.
// ============================================================================

import { isDataSchemaEntityKind } from '../schema/constants';
import type { Entity, WorkspaceState } from '../schema/types';
import { compareAscii } from './utils/common';
import { resolveArchitectureViewLevel } from './viewRules';

export type ArchitectureModelingDepth = 'compact' | 'standard' | 'detailed';

export function normalizeModelingDepth(
  raw: unknown,
  fallback: ArchitectureModelingDepth = 'standard',
): ArchitectureModelingDepth {
  if (raw === 'compact' || raw === 'standard' || raw === 'detailed') {
    return raw;
  }
  return fallback;
}

export type CompletenessHintCode =
  | 'HINT_L1_MIXED_OR_OVERCROWDED'
  | 'HINT_DOMAIN_MISSING_L2_VIEW'
  | 'HINT_CORE_SERVICE_MISSING_L3_VIEW'
  | 'HINT_NO_FLOWS_DEFINED'
  | 'HINT_FLOW_MISSING_SEQUENCE_VIEW'
  | 'HINT_ENDPOINTS_UNCOVERED_BY_FLOWS'
  | 'HINT_STORAGE_MISSING_DATA_VIEW'
  | 'HINT_FLOWS_MISSING_CONTROL_DETAIL'
  | 'HINT_NO_GOVERNANCE_RULES';

export interface CompletenessHint {
  code: CompletenessHintCode;
  severity: 'recommended' | 'info';
  title: string;
  detail: string;
  targetIds: string[];
  suggestedAction: string;
}

export interface ArchitectureCompletenessMetrics {
  domainCount: number;
  domainsWithL2View: number;
  coreServiceCount: number;
  coreServicesWithL3View: number;
  flowCount: number;
  flowsWithSequenceView: number;
  totalEndpoints: number;
  coveredEndpoints: number;
  l1MaxNodeCount: number;
  ruleCount: number;
}

export interface ArchitectureCompletenessReport {
  depth: ArchitectureModelingDepth;
  isComplete: boolean;
  hintCount: number;
  metrics: ArchitectureCompletenessMetrics;
  hints: CompletenessHint[];
}

export interface CompletenessOptions {
  /** 目标建模深度档位：compact（精简）| standard（完整，默认）| detailed（详细） */
  depth?: ArchitectureModelingDepth;
}

/** 沿 parentId 安全向上查找最近所属 Domain（带 visited 防环保护） */
function findEnclosingDomainIdSafe(
  entity: Entity,
  entities: Record<string, Entity>,
): string | undefined {
  const visited = new Set<string>([entity.id]);
  let curr: string | undefined = entity.parentId;
  while (curr !== undefined) {
    if (visited.has(curr)) return undefined;
    visited.add(curr);
    const parent = entities[curr];
    if (parent === undefined) return undefined;
    if (parent.kind === 'domain') return parent.id;
    curr = parent.parentId;
  }
  return undefined;
}

/**
 * 计算工作区的「架构完整度提示（Completeness Hints）」：
 * 仅提供非阻塞的结构化建模缺口引导（绝不产生 Hard Error），
 * 帮助 AI 代理在首次建模或架构巡检时自主发现 L1/L2/L3 缺层、缺失时序图与未覆盖核心接口。
 */
export function analyzeArchitectureCompleteness(
  workspace: WorkspaceState,
  options: CompletenessOptions = {},
): ArchitectureCompletenessReport {
  const depth: ArchitectureModelingDepth = options.depth ?? 'standard';
  const { model, views } = workspace;
  const entities = model.entities;
  const relations = model.relations;
  const flows = model.flows;

  const hints: CompletenessHint[] = [];
  const allEntities = Object.values(entities).sort((a, b) => compareAscii(a.id, b.id));
  const allViews = Object.values(views).sort((a, b) => compareAscii(a.id, b.id));
  const allFlows = Object.values(flows).sort((a, b) => compareAscii(a.id, b.id));

  // 1. L1 视图分层拥挤或混杂检测
  let l1MaxNodeCount = 0;
  const overcrowdedL1Views: Array<{
    viewId: string;
    nonDomainCount: number;
    mixedDomainCount: number;
  }> = [];

  for (const view of allViews) {
    if (view.kind !== 'architecture') continue;
    if (resolveArchitectureViewLevel(model, view) !== 'l1') continue;

    let visibleDomainCount = 0;
    let nonDomainCount = 0;
    const childDomainIds = new Set<string>();

    for (const nid of Object.keys(view.nodes)) {
      const ent = entities[nid];
      if (ent === undefined) continue;
      if (ent.kind === 'domain') {
        visibleDomainCount += 1;
      } else {
        nonDomainCount += 1;
        const domId = findEnclosingDomainIdSafe(ent, entities);
        if (domId !== undefined) {
          childDomainIds.add(domId);
        }
      }
    }

    if (nonDomainCount > l1MaxNodeCount) {
      l1MaxNodeCount = nonDomainCount;
    }

    const mixesMultipleDomains =
      (visibleDomainCount >= 2 && childDomainIds.size >= 2) ||
      (childDomainIds.size >= 2 && nonDomainCount > 12);
    if (nonDomainCount > 14 || mixesMultipleDomains) {
      overcrowdedL1Views.push({
        viewId: view.id,
        nonDomainCount,
        mixedDomainCount: childDomainIds.size,
      });
    }
  }

  if (overcrowdedL1Views.length > 0) {
    const desc = overcrowdedL1Views
      .map(
        (v) =>
          `"${v.viewId}" (${v.nonDomainCount} non-domain nodes${v.mixedDomainCount >= 2 ? `, mixing children across ${v.mixedDomainCount} domains` : ''})`,
      )
      .join('; ');
    hints.push({
      code: 'HINT_L1_MIXED_OR_OVERCROWDED',
      severity: 'recommended',
      title: 'L1 全局视图过密或混入了域内服务',
      detail: `L1 architecture view(s) ${desc}. Keep L1 focused on domain boundaries, top-level entrypoints, and shared infrastructure, and move domain-internal services into dedicated L2 domain views.`,
      targetIds: overcrowdedL1Views.map((v) => v.viewId),
      suggestedAction:
        'Create L2 views via arch_manage_view({ viewId: "view_l2_<domain>", kind: "architecture", rootEntityId: "dom_<domain>", addNodeIds: [...] }) and prune domain-internal nodes from L1.',
    });
  }

  // 2. Domain 缺失 L2 视图检测
  const domains = allEntities.filter((e) => e.kind === 'domain');
  const l2RootIds = new Set<string>();
  for (const view of allViews) {
    if (view.kind === 'architecture' && view.rootEntityId !== undefined) {
      const root = entities[view.rootEntityId];
      if (root?.kind === 'domain') {
        l2RootIds.add(root.id);
      }
    }
  }
  const domainsWithChildren = domains.filter((dom) =>
    allEntities.some((e) => e.id !== dom.id && e.parentId === dom.id),
  );
  const domainsMissingL2 = domainsWithChildren.filter((dom) => !l2RootIds.has(dom.id));
  const domainsWithL2View = domains.filter((dom) => l2RootIds.has(dom.id)).length;

  if (depth !== 'compact' && domainsMissingL2.length > 0) {
    hints.push({
      code: 'HINT_DOMAIN_MISSING_L2_VIEW',
      severity: 'recommended',
      title: `${domainsMissingL2.length} 个业务域缺少 L2 视图`,
      detail: `Domain(s) with child entities but no L2 architecture view (rootEntityId="dom_*"): ${domainsMissingL2.map((d) => `${d.id} (${d.name})`).join(', ')}.`,
      targetIds: domainsMissingL2.map((d) => d.id),
      suggestedAction:
        'For each domain, call arch_manage_view({ viewId: "view_l2_<slug>", name: "L2 <Domain>", kind: "architecture", rootEntityId: "<dom_id>", addNodeIds: [...] }) and run arch_auto_layout.',
    });
  }

  // 3. 核心服务缺失 L3 服务内部组件视图检测（compact 跳过；standard 检查 P0/核心服务；detailed 覆盖 P0+P1 及有接口/多关联服务）
  const l3RootIds = new Set<string>();
  for (const view of allViews) {
    if (view.kind === 'architecture' && view.rootEntityId !== undefined) {
      const root = entities[view.rootEntityId];
      if (root?.kind === 'service' || root?.kind === 'gateway') {
        l3RootIds.add(root.id);
      }
    }
  }

  const incidentDegree = new Map<string, number>();
  for (const rel of Object.values(relations)) {
    incidentDegree.set(rel.source.entityId, (incidentDegree.get(rel.source.entityId) ?? 0) + 1);
    incidentDegree.set(rel.target.entityId, (incidentDegree.get(rel.target.entityId) ?? 0) + 1);
  }

  const serviceLike = allEntities.filter((e) => e.kind === 'service' || e.kind === 'gateway');
  const explicitP0 = serviceLike.filter(
    (e) => e.kind === 'service' && e.spec?.tier === 'P0',
  );
  const explicitP0OrP1 = serviceLike.filter(
    (e) => e.kind === 'service' && (e.spec?.tier === 'P0' || e.spec?.tier === 'P1'),
  );
  const coreServices =
    depth === 'detailed'
      ? explicitP0OrP1.length > 0
        ? explicitP0OrP1
        : serviceLike.filter(
            (e) =>
              (e.members?.filter((m) => m.kind === 'endpoint').length ?? 0) >= 1 ||
              (incidentDegree.get(e.id) ?? 0) >= 2,
          )
      : explicitP0.length > 0
        ? explicitP0
        : serviceLike.length >= 3
          ? serviceLike.filter(
              (e) =>
                (e.members?.filter((m) => m.kind === 'endpoint').length ?? 0) >= 2 ||
                (incidentDegree.get(e.id) ?? 0) >= 3,
            )
          : [];

  const coreServicesMissingL3 = coreServices.filter((s) => !l3RootIds.has(s.id));
  const coreServicesWithL3View = coreServices.filter((s) => l3RootIds.has(s.id)).length;

  if (depth !== 'compact' && coreServicesMissingL3.length > 0) {
    hints.push({
      code: 'HINT_CORE_SERVICE_MISSING_L3_VIEW',
      severity: 'recommended',
      title: `${coreServicesMissingL3.length} 个核心服务缺少 L3 内部组件视图`,
      detail: `Core service(s) without an L3 component view (rootEntityId="svc_*"|"gw_*"): ${coreServicesMissingL3.map((s) => `${s.id} (${s.name})`).join(', ')}. Config scans cannot see internal modules; inspect their source code to extract Handler/Domain/Worker/Repository components.`,
      targetIds: coreServicesMissingL3.map((s) => s.id),
      suggestedAction:
        'Read core service source code, create internal component entities with parentId="<svc_id>", then create L3 views via arch_manage_view({ viewId: "view_l3_<slug>", kind: "architecture", rootEntityId: "<svc_id>", addNodeIds: [...] }).',
    });
  }

  // 4. 业务链路（Flow）与时序视图（kind: "flow"）覆盖检测
  const boundFlowIds = new Set<string>();
  for (const view of allViews) {
    if (view.kind === 'flow' && view.defaultFlowId !== undefined && view.defaultFlowId.trim() !== '') {
      boundFlowIds.add(view.defaultFlowId.trim());
    }
  }
  const flowsMissingSeqView = allFlows.filter((f) => !boundFlowIds.has(f.id));
  const flowsWithSequenceView = allFlows.filter((f) => boundFlowIds.has(f.id)).length;

  const nonDataEntityCount = allEntities.filter(
    (e) => e.kind !== 'domain' && !isDataSchemaEntityKind(e.kind),
  ).length;

  if (allFlows.length === 0 && nonDataEntityCount >= 3) {
    hints.push({
      code: 'HINT_NO_FLOWS_DEFINED',
      severity: 'recommended',
      title: '尚未建模任何端到端业务时序链路',
      detail: `Model has ${nonDataEntityCount} services/storages but 0 business flows in model/flows.yaml. Read main request handlers to model critical call chains with loop/condition/branch/payloadSummary.`,
      targetIds: serviceLike.slice(0, 6).map((s) => s.id),
      suggestedAction:
        'Call arch_upsert_flow({ id, name, criticality, entryPoint, steps: [...] }) and bind a sequence view via arch_manage_view({ viewId: "view_seq_<slug>", kind: "flow", defaultFlowId: "<flow_id>" }).',
    });
  } else if (flowsMissingSeqView.length > 0) {
    hints.push({
      code: 'HINT_FLOW_MISSING_SEQUENCE_VIEW',
      severity: 'recommended',
      title: `${flowsMissingSeqView.length} 条业务链路尚未绑定时序视图`,
      detail: `Business flow(s) exist in model/flows.yaml without a dedicated kind="flow" view: ${flowsMissingSeqView.map((f) => `${f.id} (${f.name})`).join(', ')}.`,
      targetIds: flowsMissingSeqView.map((f) => f.id),
      suggestedAction:
        'Create a dedicated sequence view for each flow via arch_manage_view({ viewId: "view_seq_<slug>", name: "<Flow Name>", kind: "flow", defaultFlowId: "<flow_id>", lifelineOrder: [...] }) and verify with arch_lint_canvas.',
    });
  }

  // 5. 核心 API 端点（endpoint）在业务时序中的覆盖度检测
  const coveredEndpointKeys = new Set<string>();
  for (const flow of allFlows) {
    if (flow.entryPoint?.memberId !== undefined) {
      coveredEndpointKeys.add(`${flow.entryPoint.entityId}:${flow.entryPoint.memberId}`);
    }
    for (const step of flow.steps) {
      const rel = relations[step.relationId];
      if (rel === undefined) continue;
      if (step.memberId !== undefined) {
        coveredEndpointKeys.add(`${rel.target.entityId}:${step.memberId}`);
        coveredEndpointKeys.add(`${rel.source.entityId}:${step.memberId}`);
      }
      if (rel.target.memberId !== undefined) {
        coveredEndpointKeys.add(`${rel.target.entityId}:${rel.target.memberId}`);
      }
      if (rel.source.memberId !== undefined) {
        coveredEndpointKeys.add(`${rel.source.entityId}:${rel.source.memberId}`);
      }
    }
  }

  const allEndpoints: Array<{ entityId: string; memberId: string; label: string }> = [];
  for (const ent of serviceLike) {
    for (const m of ent.members ?? []) {
      if (m.kind !== 'endpoint') continue;
      allEndpoints.push({
        entityId: ent.id,
        memberId: m.id,
        label: `${ent.id}.${m.name}`,
      });
    }
  }

  const uncoveredEndpoints = allEndpoints.filter(
    (ep) => !coveredEndpointKeys.has(`${ep.entityId}:${ep.memberId}`),
  );
  const coveredEndpoints = allEndpoints.length - uncoveredEndpoints.length;

  if (depth !== 'compact' && allEndpoints.length > 0 && uncoveredEndpoints.length > 0) {
    const sample = uncoveredEndpoints.slice(0, 12).map((e) => e.label);
    const suffix =
      uncoveredEndpoints.length > sample.length
        ? ` (+${uncoveredEndpoints.length - sample.length} more)`
        : '';
    hints.push({
      code: 'HINT_ENDPOINTS_UNCOVERED_BY_FLOWS',
      severity: depth === 'detailed' ? 'recommended' : 'info',
      title: `${uncoveredEndpoints.length}/${allEndpoints.length} 个 API 端点尚未被业务时序覆盖`,
      detail: `Endpoint(s) not referenced by any Flow entryPoint or step memberId: ${sample.join(', ')}${suffix}.`,
      targetIds: uncoveredEndpoints.slice(0, 12).map((e) => `${e.entityId}:${e.memberId}`),
      suggestedAction:
        'Check whether key user/API entrypoints (e.g. cart/checkout/auth/search handlers) need additional flows via arch_upsert_flow or explicit memberId bindings on existing flow steps.',
    });
  }

  // 6. 已有细粒度数据模型的存储实体缺失数据视图检测
  const storageKinds = new Set(['database', 'cache', 'queue']);
  const storagesWithDataChildren = allEntities.filter(
    (ent) =>
      storageKinds.has(ent.kind) &&
      allEntities.some(
        (child) => isDataSchemaEntityKind(child.kind) && child.parentId === ent.id,
      ),
  );
  const erViews = allViews.filter((v) => v.kind === 'er');
  const storagesMissingDataView = storagesWithDataChildren.filter((storage) => {
    const hasRootView = erViews.some((v) => v.rootEntityId === storage.id);
    if (hasRootView) return false;
    const childIds = allEntities
      .filter((child) => isDataSchemaEntityKind(child.kind) && child.parentId === storage.id)
      .map((c) => c.id);
    const projectedInAnyEr = erViews.some((v) => childIds.some((cid) => v.nodes[cid] !== undefined));
    return !projectedInAnyEr;
  });

  if (storagesMissingDataView.length > 0) {
    hints.push({
      code: 'HINT_STORAGE_MISSING_DATA_VIEW',
      severity: 'recommended',
      title: `${storagesMissingDataView.length} 个存储实体已有数据模型但缺少数据视图`,
      detail: `Storage(s) with child tables/cache_keys/event_schemas not shown in any ER/Cache/Event view: ${storagesMissingDataView.map((s) => `${s.id} (${s.name})`).join(', ')}.`,
      targetIds: storagesMissingDataView.map((s) => s.id),
      suggestedAction:
        'Create data views via arch_manage_view({ kind: "er", dataModelKind: "relational"|"cache"|"event", rootEntityId: "<storage_id>", addNodeIds: [...] }).',
    });
  }

  // 7. detailed 详细模式专属：时序控制流/载荷细节检查 + 架构治理规则检查
  const ruleCount = (workspace.rules ?? []).length;
  if (depth === 'detailed') {
    const totalFlowSteps = allFlows.reduce((sum, f) => sum + f.steps.length, 0);
    const hasControlOrPayloadDetail = allFlows.some((f) =>
      f.steps.some(
        (s) =>
          s.loop !== undefined ||
          (s.condition !== undefined && s.condition.trim() !== '') ||
          s.branch === 'fallback' ||
          (s.payloadSummary !== undefined && s.payloadSummary.trim() !== ''),
      ),
    );
    if (allFlows.length > 0 && totalFlowSteps >= 3 && !hasControlOrPayloadDetail) {
      hints.push({
        code: 'HINT_FLOWS_MISSING_CONTROL_DETAIL',
        severity: 'recommended',
        title: '详细模式：业务链路缺少 loop / condition / fallback / payloadSummary 细节',
        detail: `Found ${allFlows.length} flow(s) (${totalFlowSteps} steps) with no loop, condition, fallback branch, or payloadSummary annotations. Inspect handler source code to document retries, loops, fallback paths, and payloads.`,
        targetIds: allFlows.map((f) => f.id),
        suggestedAction:
          'Update flows via arch_upsert_flow adding loop ({ kind: "for_each"|"retry"|"while", over?, maxAttempts? }), condition, branch: "fallback", and payloadSummary.',
      });
    }

    if (ruleCount === 0 && nonDataEntityCount >= 3) {
      hints.push({
        code: 'HINT_NO_GOVERNANCE_RULES',
        severity: 'recommended',
        title: '详细模式：尚未配置 .arch/rules.yaml 架构治理规则',
        detail: 'No declarative architecture fitness rules are configured in .arch/rules.yaml yet.',
        targetIds: [],
        suggestedAction:
          'Call arch_upsert_rule({ loadPresets: true }) to install starter governance rules (layered isolation, sync timeout, no cycles, cache TTL) and run arch_check_rules.',
      });
    }
  }

  return {
    depth,
    isComplete: hints.filter((h) => h.severity === 'recommended').length === 0,
    hintCount: hints.length,
    metrics: {
      domainCount: domains.length,
      domainsWithL2View,
      coreServiceCount: coreServices.length,
      coreServicesWithL3View,
      flowCount: allFlows.length,
      flowsWithSequenceView,
      totalEndpoints: allEndpoints.length,
      coveredEndpoints,
      l1MaxNodeCount,
      ruleCount,
    },
    hints,
  };
}
