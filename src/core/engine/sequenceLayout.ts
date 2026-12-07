// ============================================================================
// Arch Workbench Deterministic Sequence Diagram Layout Engine (v0.11)
// Pure TypeScript — ZERO React, Zustand, DOM, or Node.js dependencies.
// Derives lifelines, activation bars, messages, composable REF sub-flows,
// and control-flow frames (PAR / LOOP / ALT / FALLBACK / REF) from SSOT.
// ============================================================================

import type {
  Entity,
  EntityKind,
  Flow,
  FlowStep,
  FlowStepLoop,
  LodLevel,
  Rect,
  Relation,
  RelationKind,
  SemanticModel,
  SequenceFoldedLifelineGroup,
} from '../schema/types';
import { collectDescendantIds } from './boundaryContext';
import { compareCodePoints } from './deterministicSort';
import { resolveEntityDomain } from './viewSyncTree';

/**
 * 纯函数：按时序视图显示粒度返回确定性的版面间距配置（供 SequenceViewCanvas 与 svgExporter 共用）
 */
export function getSequenceLayoutOptionsForLod(
  lod: LodLevel,
): Pick<
  SequenceLayoutOptions,
  'lifelineSpacing' | 'headerWidth' | 'headerHeight' | 'rowHeight'
> {
  if (lod === 'macro') {
    return {
      lifelineSpacing: 224,
      headerWidth: 156,
      headerHeight: 40,
      rowHeight: 58,
    };
  }
  if (lod === 'detail') {
    return {
      lifelineSpacing: 308,
      headerWidth: 200,
      headerHeight: 68,
      rowHeight: 94,
    };
  }
  return {
    lifelineSpacing: 270,
    headerWidth: 176,
    headerHeight: 56,
    rowHeight: 78,
  };
}

export interface SequenceLayoutOptions {
  /** 相邻生命线中心水平间距（像素，默认 270） */
  lifelineSpacing?: number;
  /** 生命线顶部卡片宽度（像素，默认 176） */
  headerWidth?: number;
  /** 生命线顶部卡片高度（像素，默认 56） */
  headerHeight?: number;
  /** 每条消息行的垂直步距（像素，默认 78） */
  rowHeight?: number;
  /** 顶部起始留白（像素，默认 52） */
  topMargin?: number;
  /** 左侧起始留白（像素，默认 72） */
  leftMargin?: number;
  /** 瞬态展开的子时序节点键集合（绝不落盘，支持递归组合展开） */
  expandedSubFlowKeys?: ReadonlySet<string>;
  /** 递归展开最大深度（默认 4，严格防环） */
  maxSubFlowDepth?: number;
  /** 画布瞬态暂存的额外参与者实体 ID（供「+ 添加参与者」直接拖线起草，绝不落盘） */
  extraParticipantIds?: readonly string[];
  /** 可选生命线列顺序（视图层视觉排序，未列出的参与者按首次出场顺序追加在后） */
  participantOrder?: readonly string[];
  /** 可选折叠参与者分组（将超出阈值的下游参与者折叠为单个 REF 生命线） */
  foldedLifelineGroups?: readonly SequenceFoldedLifelineGroup[];
  /** 是否计算并展示顶部跨业务域泳道与纵向域分区底带（默认 true 保持引擎兼容；画布 UI 默认 false 按需右键开启） */
  includeDomainLanes?: boolean;
}

export interface SequenceLifeline {
  entityId: string;
  entityKind: EntityKind;
  name: string;
  techSummary: string;
  domainId?: string;
  domainName?: string;
  hasNameCollision?: boolean;
  columnIndex: number;
  centerX: number;
  headerRect: Rect;
  lineStartY: number;
  lineEndY: number;
  footerRect: Rect;
}

export interface SequenceDomainLane {
  key: string;
  domainId?: string;
  domainName: string;
  isShared: boolean;
  startColumn: number;
  endColumn: number;
  x: number;
  y: number;
  width: number;
  height: number;
  bandY: number;
  bandHeight: number;
  colorIndex: number;
}

export interface SequenceActivationBar {
  id: string;
  entityId: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface SequenceMessage {
  stepIndex: number;
  order: number;
  /** 渲染展示序号（主链路为 "2"，展开子时序内为 "2.1"） */
  displayOrder: string;
  /** 在组合树中的确定性展开键（用于瞬态展开/折叠子时序） */
  expandKey: string;
  ownerFlowId: string;
  depth: number;
  relationId: string;
  relationKind: RelationKind;
  fromEntityId: string;
  toEntityId: string;
  fromX: number;
  toX: number;
  y: number;
  isSelfCall: boolean;
  isAsync: boolean;
  branch: 'main' | 'fallback' | 'async';
  protocol: string;
  label: string;
  memberName?: string;
  timeoutMs?: number;
  condition?: string;
  payloadSummary?: string;
  note?: string;
  loop?: FlowStepLoop;
  /** 自动发现或显式引用的下游接口子时序图信息 */
  subFlowId?: string;
  subFlowName?: string;
  subFlowStepCount?: number;
  isExpandedSubFlow?: boolean;
}

export type SequenceFrameKind = 'par' | 'loop' | 'alt' | 'fallback' | 'ref';

export interface SequenceControlFrame {
  id: string;
  kind: SequenceFrameKind;
  badge: string;
  label: string;
  x: number;
  y: number;
  width: number;
  height: number;
  orders: number[];
  /** REF 框关联的子时序 ID */
  refFlowId?: string;
  /** 语义归属消息的最小必包矩形（用于限制前端框体微调时绝不脱离所归属的消息步骤） */
  contentBounds?: {
    minX: number;
    maxX: number;
    minY: number;
    maxY: number;
  };
}

export interface SequenceDiagramLayout {
  flowId: string;
  flowName: string;
  category?: string;
  criticality?: 'P0' | 'P1' | 'P2';
  trigger?: string;
  width: number;
  height: number;
  lifelines: SequenceLifeline[];
  domainLanes: SequenceDomainLane[];
  activations: SequenceActivationBar[];
  messages: SequenceMessage[];
  frames: SequenceControlFrame[];
  skippedStepCount: number;
}

export interface EndpointCallStats {
  upstreamRelations: Relation[];
  downstreamRelations: Relation[];
  upstreamFlowIds: string[];
  boundFlow?: Flow;
}

interface ResolvedStepEntry {
  stepIndex: number;
  order: number;
  displayOrder: string;
  expandKey: string;
  ownerFlowId: string;
  depth: number;
  step: FlowStep;
  fromEntityId: string;
  toEntityId: string;
  relationKind: RelationKind;
  protocol: string;
  label: string;
  memberName?: string;
  timeoutMs?: number;
  subFlowId?: string;
  subFlowName?: string;
  subFlowStepCount?: number;
  isExpandedSubFlow?: boolean;
  /** 若本行属于某个展开的 REF 子时序块，记录其所属块标识 */
  refGroupIds: string[];
}

interface RefGroupMeta {
  groupId: string;
  refFlowId: string;
  refFlowName: string;
  parentOrder: number;
  depth: number;
}

function compareAscii(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function resolveMemberName(
  model: SemanticModel,
  fromId: string,
  toId: string,
  memberId: string | undefined,
): string | undefined {
  if (memberId === undefined || memberId === '') return undefined;
  const toEnt = model.entities[toId];
  const hitTo = toEnt?.members?.find((m) => m.id === memberId);
  if (hitTo !== undefined) return hitTo.name;
  const fromEnt = model.entities[fromId];
  const hitFrom = fromEnt?.members?.find((m) => m.id === memberId);
  return hitFrom?.name;
}

function formatTechSummary(entity: Entity | undefined): string {
  if (entity === undefined) return '';
  if (entity.tech !== undefined && entity.tech.length > 0) {
    return entity.tech.slice(0, 2).join(' · ');
  }
  return entity.kind.toUpperCase();
}

function formatLoopLabel(loop: FlowStepLoop): string {
  if (loop.kind === 'retry') {
    return loop.maxAttempts !== undefined ? `retry ×${loop.maxAttempts}` : 'retry';
  }
  if (loop.kind === 'for_each') {
    return loop.over !== undefined && loop.over !== '' ? `for each ${loop.over}` : 'for each';
  }
  return loop.over !== undefined && loop.over !== '' ? `while ${loop.over}` : 'while';
}

/**
 * 查找绑定到特定「服务/网关 + 接口成员」的专属接口时序图（按 ID ASCII 升序确定性命中）
 */
export function findFlowForEndpoint(
  model: SemanticModel,
  entityId: string,
  memberId?: string,
  excludeFlowId?: string,
): Flow | undefined {
  const flowIds = Object.keys(model.flows).sort(compareAscii);
  // 1. 优先精确匹配 entityId + memberId
  if (memberId !== undefined && memberId !== '') {
    for (const fid of flowIds) {
      if (fid === excludeFlowId) continue;
      const fl = model.flows[fid];
      if (
        fl?.entryPoint !== undefined &&
        fl.entryPoint.entityId === entityId &&
        fl.entryPoint.memberId === memberId
      ) {
        return fl;
      }
    }
  }
  // 2. 无 memberId 时匹配仅绑定 entityId 的服务级默认时序
  if (memberId === undefined || memberId === '') {
    for (const fid of flowIds) {
      if (fid === excludeFlowId) continue;
      const fl = model.flows[fid];
      if (
        fl?.entryPoint !== undefined &&
        fl.entryPoint.entityId === entityId &&
        fl.entryPoint.memberId === undefined
      ) {
        return fl;
      }
    }
  }
  return undefined;
}

/**
 * 解析某条步骤指向的下游接口子时序（优先 step.subFlowId，其次按目标 entityId + memberId 自动发现）
 */
export function resolveStepSubFlow(
  model: SemanticModel,
  ownerFlowId: string,
  step: FlowStep,
  rel: Relation,
): Flow | undefined {
  if (step.subFlowId !== undefined && step.subFlowId !== '' && step.subFlowId !== ownerFlowId) {
    const explicit = model.flows[step.subFlowId];
    if (explicit !== undefined) return explicit;
  }
  const targetMemberId = step.memberId ?? rel.target.memberId;
  return findFlowForEndpoint(model, rel.target.entityId, targetMemberId, ownerFlowId);
}

/**
 * 计算某个服务/网关具体接口（Endpoint / Topic）的双向调用统计与绑定时序图
 */
export function computeEndpointCallStats(
  model: SemanticModel,
  entityId: string,
  memberId: string,
): EndpointCallStats {
  const upstreamRelations: Relation[] = [];
  const downstreamRelations: Relation[] = [];
  const upstreamRelIds = new Set<string>();

  for (const relId of Object.keys(model.relations).sort(compareAscii)) {
    const rel = model.relations[relId];
    if (rel === undefined) continue;
    if (rel.target.entityId === entityId && rel.target.memberId === memberId) {
      upstreamRelations.push(rel);
      upstreamRelIds.add(rel.id);
    } else if (rel.source.entityId === entityId && rel.source.memberId === memberId) {
      downstreamRelations.push(rel);
    }
  }

  // 若该接口未精细标注 source.memberId，回退统计该实体出发的下游调用供参考
  const upstreamFlowIds: string[] = [];
  for (const fid of Object.keys(model.flows).sort(compareAscii)) {
    const fl = model.flows[fid];
    if (fl === undefined) continue;
    const touches = fl.steps.some(
      (s) =>
        upstreamRelIds.has(s.relationId) ||
        (s.memberId === memberId && model.relations[s.relationId]?.target.entityId === entityId),
    );
    if (touches) upstreamFlowIds.push(fl.id);
  }

  const boundFlow = findFlowForEndpoint(model, entityId, memberId);
  const stats: EndpointCallStats = {
    upstreamRelations,
    downstreamRelations,
    upstreamFlowIds,
  };
  if (boundFlow !== undefined) stats.boundFlow = boundFlow;
  return stats;
}

/**
 * 根据当前模型拓扑关系，一键为指定服务的具体接口生成初始 1 跳局部时序草稿
 */
export function generateEndpointFlowDraft(
  model: SemanticModel,
  entityId: string,
  memberId?: string,
): Flow | null {
  const entity = model.entities[entityId];
  if (entity === undefined) return null;
  const member =
    memberId !== undefined ? entity.members?.find((m) => m.id === memberId) : undefined;

  const familyIds = collectDescendantIds(entityId, model.entities);
  const allRels = Object.keys(model.relations)
    .sort(compareAscii)
    .map((id) => model.relations[id]!)
    .filter((r) => r !== undefined);

  // 1. 优先挑选 source.memberId 精确匹配该接口的关系
  const exactOutbound =
    memberId !== undefined
      ? allRels.filter((r) => r.source.entityId === entityId && r.source.memberId === memberId)
      : [];

  // 2. 其次收集该服务及其 L3 内部组件出发的直接调用关系（避免重复）
  const seenRelIds = new Set<string>(exactOutbound.map((r) => r.id));
  const serviceOutbound = allRels.filter((r) => {
    if (seenRelIds.has(r.id)) return false;
    return familyIds.has(r.source.entityId) && !familyIds.has(r.target.entityId);
  });

  // 3. 按合理调用次序排布：sync RPC -> data_rw 落库 -> async 事件发布
  const kindRank = (k: RelationKind): number => {
    switch (k) {
      case 'sync':
        return 0;
      case 'data_rw':
        return 1;
      case 'async':
        return 2;
      case 'depends':
        return 3;
      case 'foreign_key':
        return 4;
    }
  };
  const chosen = [...exactOutbound, ...serviceOutbound]
    .sort((a, b) => kindRank(a.kind) - kindRank(b.kind) || compareAscii(a.id, b.id))
    .slice(0, 8);

  // 生成唯一确定性 flowId
  const slugBase = `${entityId}_${member?.id ?? 'default'}`
    .replace(/[^a-zA-Z0-9_]/g, '_')
    .toLowerCase()
    .slice(0, 48);
  let flowId = `flow_${slugBase}`;
  let suffix = 2;
  while (model.flows[flowId] !== undefined) {
    flowId = `flow_${slugBase.slice(0, 42)}_${suffix}`;
    suffix += 1;
  }

  const steps: FlowStep[] = chosen.map((rel, idx) => {
    const step: FlowStep = {
      order: idx + 1,
      relationId: rel.id,
    };
    if (rel.target.memberId !== undefined) {
      step.memberId = rel.target.memberId;
    }
    if (rel.kind === 'async') {
      step.branch = 'async';
    }
    return step;
  });

  const entryPoint =
    member !== undefined ? { entityId: entity.id, memberId: member.id } : { entityId: entity.id };
  const flowName = member !== undefined ? `${entity.name} · ${member.name}` : `${entity.name} 主调用时序`;

  return {
    id: flowId,
    name: flowName,
    entryPoint,
    category: entity.name,
    criticality: 'P1',
    trigger: member !== undefined ? member.name : entity.name,
    steps,
  };
}

/**
 * 确定性计算业务链路的时序图布局（生命线、激活条、消息箭头、组合式 REF 子时序展开与控制流片段框）
 */
export function computeSequenceLayout(
  model: SemanticModel,
  flow: Flow,
  options: SequenceLayoutOptions = {},
): SequenceDiagramLayout {
  const lifelineSpacing = options.lifelineSpacing ?? 270;
  const headerWidth = options.headerWidth ?? 176;
  const headerHeight = options.headerHeight ?? 56;
  const rowHeight = options.rowHeight ?? 78;
  const topMargin = options.topMargin ?? 52;
  const leftMargin = options.leftMargin ?? 72;
  const expandedKeys = options.expandedSubFlowKeys ?? new Set<string>();
  const maxSubFlowDepth = options.maxSubFlowDepth ?? 4;

  const resolved: ResolvedStepEntry[] = [];
  const participantIds: string[] = [];
  const participantSet = new Set<string>();
  const refGroups = new Map<string, RefGroupMeta>();
  let skippedStepCount = 0;

  const ensureParticipant = (entityId: string): void => {
    if (!participantSet.has(entityId)) {
      participantSet.add(entityId);
      participantIds.push(entityId);
    }
  };

  // 若绑定了 entryPoint，优先将宿主服务放至最左侧作为第一条生命线
  if (flow.entryPoint !== undefined && model.entities[flow.entryPoint.entityId] !== undefined) {
    ensureParticipant(flow.entryPoint.entityId);
  }

  // 1. 递归收集有效步骤与已展开的子时序（严格维护 visitedFlowIds 防环保护）
  const collectFlowSteps = (
    currentFlow: Flow,
    depth: number,
    keyPrefix: string,
    orderPrefix: string,
    parentRootOrder: number | null,
    activeRefGroupIds: string[],
    visitedFlowIds: Set<string>,
  ): void => {
    const indexedSteps = currentFlow.steps
      .map((step, originalIndex) => ({ step, originalIndex }))
      .sort((a, b) => a.step.order - b.step.order || a.originalIndex - b.originalIndex);

    for (const { step, originalIndex } of indexedSteps) {
      const rel = model.relations[step.relationId];
      if (rel === undefined) {
        skippedStepCount += 1;
        continue;
      }
      const fromId = rel.source.entityId;
      const toId = rel.target.entityId;
      if (model.entities[fromId] === undefined || model.entities[toId] === undefined) {
        skippedStepCount += 1;
        continue;
      }

      ensureParticipant(fromId);
      ensureParticipant(toId);

      const memberId = step.memberId ?? rel.target.memberId ?? rel.source.memberId;
      const memberName = resolveMemberName(model, fromId, toId, memberId);
      const expandKey = `${keyPrefix}${currentFlow.id}:${originalIndex}`;
      const displayOrder = orderPrefix === '' ? `${step.order}` : `${orderPrefix}.${step.order}`;
      const rootOrder = parentRootOrder ?? step.order;

      const subFlow = resolveStepSubFlow(model, currentFlow.id, step, rel);
      const canExpandSubFlow =
        subFlow !== undefined &&
        subFlow.steps.length > 0 &&
        depth < maxSubFlowDepth &&
        !visitedFlowIds.has(subFlow.id);
      const isExpanded = canExpandSubFlow && expandedKeys.has(expandKey);

      const entry: ResolvedStepEntry = {
        stepIndex: originalIndex,
        order: rootOrder,
        displayOrder,
        expandKey,
        ownerFlowId: currentFlow.id,
        depth,
        step,
        fromEntityId: fromId,
        toEntityId: toId,
        relationKind: rel.kind,
        protocol: rel.protocol ?? rel.kind.toUpperCase(),
        label: rel.label ?? memberName ?? rel.protocol ?? rel.kind,
        refGroupIds: [...activeRefGroupIds],
      };
      if (memberName !== undefined) entry.memberName = memberName;
      if (rel.timeoutMs !== undefined) entry.timeoutMs = rel.timeoutMs;
      if (subFlow !== undefined && subFlow.steps.length > 0 && !visitedFlowIds.has(subFlow.id)) {
        entry.subFlowId = subFlow.id;
        entry.subFlowName = subFlow.name;
        entry.subFlowStepCount = subFlow.steps.length;
        if (isExpanded) entry.isExpandedSubFlow = true;
      }
      resolved.push(entry);

      if (isExpanded && subFlow !== undefined) {
        const refGroupId = `ref_${expandKey}`;
        refGroups.set(refGroupId, {
          groupId: refGroupId,
          refFlowId: subFlow.id,
          refFlowName: subFlow.name,
          parentOrder: rootOrder,
          depth: depth + 1,
        });
        const nextVisited = new Set(visitedFlowIds);
        nextVisited.add(subFlow.id);
        collectFlowSteps(
          subFlow,
          depth + 1,
          `${expandKey}/`,
          displayOrder,
          rootOrder,
          [...activeRefGroupIds, refGroupId],
          nextVisited,
        );
      }
    }
  };

  collectFlowSteps(flow, 0, '', '', null, [], new Set<string>([flow.id]));

  // 可选：应用视图层折叠分组（foldedLifelineGroups），将多条下游参与者生命线收敛为单个 REF 生命线
  const foldedGroupById = new Map<string, SequenceFoldedLifelineGroup>();
  const foldTargetOf = new Map<string, SequenceFoldedLifelineGroup>();
  if (options.foldedLifelineGroups !== undefined && options.foldedLifelineGroups.length > 0) {
    for (const grp of options.foldedLifelineGroups) {
      if (grp.id.trim() === '' || grp.entityIds.length < 2) continue;
      foldedGroupById.set(grp.id, grp);
      for (const eid of grp.entityIds) {
        if (!foldTargetOf.has(eid)) {
          foldTargetOf.set(eid, grp);
        }
      }
    }
  }

  if (foldTargetOf.size > 0) {
    const collapsedResolved: ResolvedStepEntry[] = [];
    for (const item of resolved) {
      const fromGrp = foldTargetOf.get(item.fromEntityId);
      const toGrp = foldTargetOf.get(item.toEntityId);
      const mappedFrom = fromGrp !== undefined ? fromGrp.id : item.fromEntityId;
      const mappedTo = toGrp !== undefined ? toGrp.id : item.toEntityId;

      // 同一折叠组内部的连续消息合并为单条 REF 内部调用摘要，避免多余噪声
      if (fromGrp !== undefined && toGrp !== undefined && fromGrp.id === toGrp.id) {
        const refId = `ref_fold_${fromGrp.id}`;
        if (!refGroups.has(refId)) {
          refGroups.set(refId, {
            groupId: refId,
            refFlowId: fromGrp.id,
            refFlowName: fromGrp.label,
            parentOrder: item.order,
            depth: item.depth,
          });
        }
        const prev = collapsedResolved[collapsedResolved.length - 1];
        if (
          prev !== undefined &&
          prev.fromEntityId === fromGrp.id &&
          prev.toEntityId === fromGrp.id &&
          prev.refGroupIds.includes(refId)
        ) {
          continue;
        }
        collapsedResolved.push({
          ...item,
          fromEntityId: mappedFrom,
          toEntityId: mappedTo,
          label: `REF · ${fromGrp.label}`,
          refGroupIds: item.refGroupIds.includes(refId)
            ? item.refGroupIds
            : [...item.refGroupIds, refId],
        });
        continue;
      }

      collapsedResolved.push({
        ...item,
        fromEntityId: mappedFrom,
        toEntityId: mappedTo,
      });
    }
    resolved.length = 0;
    resolved.push(...collapsedResolved);

    const mappedParticipants: string[] = [];
    const seenMapped = new Set<string>();
    for (const eid of participantIds) {
      const mapped = foldTargetOf.get(eid)?.id ?? eid;
      if (!seenMapped.has(mapped)) {
        seenMapped.add(mapped);
        mappedParticipants.push(mapped);
      }
    }
    participantIds.length = 0;
    participantIds.push(...mappedParticipants);
    participantSet.clear();
    for (const pid of participantIds) participantSet.add(pid);
  }

  // 追加瞬态暂存的额外参与者生命线（仅在实体存在时展示，不污染模型）
  if (options.extraParticipantIds !== undefined) {
    for (const eid of options.extraParticipantIds) {
      if (model.entities[eid] !== undefined) {
        ensureParticipant(foldTargetOf.get(eid)?.id ?? eid);
      }
    }
  }

  // 若视图层指定了生命线列顺序（participantOrder），按该顺序重排生命线列
  const orderedParticipantIds =
    options.participantOrder !== undefined && options.participantOrder.length > 0
      ? (() => {
          const present = new Set(participantIds);
          const placed = new Set<string>();
          const out: string[] = [];
          for (const eid of options.participantOrder) {
            if (present.has(eid) && !placed.has(eid)) {
              placed.add(eid);
              out.push(eid);
            }
          }
          for (const eid of participantIds) {
            if (!placed.has(eid)) {
              placed.add(eid);
              out.push(eid);
            }
          }
          return out;
        })()
      : participantIds;

  // 2. 解析各参与者的所属业务域与同名冲突，按需为顶部跨城泳道横条预留高度
  const domainByParticipant = new Map<string, { domainId: string; domainName: string } | null>();
  const participantNameCounts = new Map<string, number>();
  const distinctDomainIds = new Set<string>();
  const distinctLaneKeys = new Set<string>();
  for (const eid of orderedParticipantIds) {
    const foldedGrp = foldedGroupById.get(eid);
    const ent = foldedGrp === undefined ? model.entities[eid] : undefined;
    const dom =
      foldedGrp !== undefined
        ? null
        : resolveEntityDomain(model, eid);
    domainByParticipant.set(eid, dom);
    if (dom !== null) {
      distinctDomainIds.add(dom.domainId);
      distinctLaneKeys.add(dom.domainId);
    } else {
      distinctLaneKeys.add('__shared__');
    }
    const nameKey = (foldedGrp !== undefined ? `REF · ${foldedGrp.label}` : (ent?.name ?? eid))
      .trim()
      .toLowerCase();
    participantNameCounts.set(nameKey, (participantNameCounts.get(nameKey) ?? 0) + 1);
  }
  const showDomainLanes =
    options.includeDomainLanes !== false &&
    distinctDomainIds.size >= 1 &&
    (distinctLaneKeys.size >= 2 || orderedParticipantIds.length >= 2);
  const headerTopY = showDomainLanes ? topMargin + 38 : topMargin;

  // 分配每条生命线的 X 坐标与头部矩形
  const lifelineById = new Map<string, SequenceLifeline>();
  const lifelines: SequenceLifeline[] = [];
  const firstRowY = headerTopY + headerHeight + 66;

  // 按 (ownerFlowId + depth + step.order) 统计并发组（PAR）
  const parGroupKey = (item: ResolvedStepEntry): string =>
    `${item.ownerFlowId}#${item.depth}#${item.step.order}#${item.refGroupIds.join(',')}`;
  const parCounts = new Map<string, number>();
  for (const item of resolved) {
    const k = parGroupKey(item);
    parCounts.set(k, (parCounts.get(k) ?? 0) + 1);
  }

  // 3. 逐行计算消息 Y 坐标，并为 PAR / LOOP / ALT / FALLBACK / REF 框留足上下呼吸空间
  const rowYs: number[] = [];
  let cursorY = firstRowY;
  let prevParKey: string | null = null;
  const seenRefStarts = new Set<string>();

  for (let i = 0; i < resolved.length; i += 1) {
    const item = resolved[i]!;
    const pk = parGroupKey(item);
    const isParallelStart = (parCounts.get(pk) ?? 0) >= 2 && prevParKey !== pk;
    const hasOwnFrame =
      item.step.loop !== undefined ||
      item.step.branch === 'fallback' ||
      (item.step.condition !== undefined && item.step.condition.trim() !== '');

    let newRefCount = 0;
    for (const gid of item.refGroupIds) {
      if (!seenRefStarts.has(gid)) {
        seenRefStarts.add(gid);
        newRefCount += 1;
      }
    }

    if (i > 0) {
      cursorY += rowHeight;
      if (newRefCount > 0) cursorY += newRefCount * 36;
      if (isParallelStart) cursorY += 38;
      if (hasOwnFrame) cursorY += 32;
    } else {
      if (newRefCount > 0) cursorY += newRefCount * 32;
      if (isParallelStart) cursorY += 32;
      if (hasOwnFrame) cursorY += 30;
    }

    rowYs.push(cursorY);
    if (item.fromEntityId === item.toEntityId) {
      cursorY += 22;
    }
    prevParKey = pk;
  }

  const lastRowY = rowYs.length > 0 ? (rowYs[rowYs.length - 1] ?? firstRowY) : firstRowY + 80;
  const lineStartY = headerTopY + headerHeight;
  const lineEndY = lastRowY + 64;
  const footerY = lineEndY;

  orderedParticipantIds.forEach((eid, idx) => {
    const foldedGrp = foldedGroupById.get(eid);
    const ent = foldedGrp === undefined ? model.entities[eid] : undefined;
    const dom = domainByParticipant.get(eid) ?? null;
    const name = foldedGrp !== undefined ? `REF · ${foldedGrp.label}` : (ent?.name ?? eid);
    const hasCollision = (participantNameCounts.get(name.trim().toLowerCase()) ?? 0) > 1;
    const centerX = Math.round(leftMargin + headerWidth / 2 + idx * lifelineSpacing);
    const x = Math.round(centerX - headerWidth / 2);
    const lifeline: SequenceLifeline = {
      entityId: eid,
      entityKind: foldedGrp !== undefined ? 'domain' : (ent?.kind ?? 'service'),
      name,
      techSummary:
        foldedGrp !== undefined
          ? `REF (${foldedGrp.entityIds.length} folded)`
          : formatTechSummary(ent),
      columnIndex: idx,
      centerX,
      headerRect: { x, y: headerTopY, width: headerWidth, height: headerHeight },
      lineStartY,
      lineEndY,
      footerRect: { x, y: footerY, width: headerWidth, height: 34 },
    };
    if (dom !== null) {
      lifeline.domainId = dom.domainId;
      lifeline.domainName = dom.domainName;
    }
    if (hasCollision) {
      lifeline.hasNameCollision = true;
    }
    lifelines.push(lifeline);
    lifelineById.set(eid, lifeline);
  });

  // 4. 生成消息箭头与同步激活条
  const messages: SequenceMessage[] = [];
  const activations: SequenceActivationBar[] = [];

  for (let i = 0; i < resolved.length; i += 1) {
    const item = resolved[i]!;
    const fromL = lifelineById.get(item.fromEntityId);
    const toL = lifelineById.get(item.toEntityId);
    if (fromL === undefined || toL === undefined) continue;

    const y = rowYs[i] ?? firstRowY;
    const isSelfCall = item.fromEntityId === item.toEntityId;
    const branch = item.step.branch ?? (item.relationKind === 'async' ? 'async' : 'main');
    const isAsync = item.relationKind === 'async' || branch === 'async';

    const msg: SequenceMessage = {
      stepIndex: item.stepIndex,
      order: item.order,
      displayOrder: item.displayOrder,
      expandKey: item.expandKey,
      ownerFlowId: item.ownerFlowId,
      depth: item.depth,
      relationId: item.step.relationId,
      relationKind: item.relationKind,
      fromEntityId: item.fromEntityId,
      toEntityId: item.toEntityId,
      fromX: fromL.centerX,
      toX: toL.centerX,
      y,
      isSelfCall,
      isAsync,
      branch,
      protocol: item.protocol,
      label: item.label,
    };
    if (item.memberName !== undefined) msg.memberName = item.memberName;
    if (item.timeoutMs !== undefined) msg.timeoutMs = item.timeoutMs;
    if (item.step.condition !== undefined && item.step.condition.trim() !== '') {
      msg.condition = item.step.condition.trim();
    }
    if (item.step.payloadSummary !== undefined && item.step.payloadSummary.trim() !== '') {
      msg.payloadSummary = item.step.payloadSummary.trim();
    }
    if (item.step.note !== undefined && item.step.note.trim() !== '') {
      msg.note = item.step.note.trim();
    }
    if (item.step.loop !== undefined) {
      msg.loop = item.step.loop;
    }
    if (item.subFlowId !== undefined) msg.subFlowId = item.subFlowId;
    if (item.subFlowName !== undefined) msg.subFlowName = item.subFlowName;
    if (item.subFlowStepCount !== undefined) msg.subFlowStepCount = item.subFlowStepCount;
    if (item.isExpandedSubFlow === true) msg.isExpandedSubFlow = true;

    messages.push(msg);

    activations.push({
      id: `act_${i}_${item.toEntityId}`,
      entityId: item.toEntityId,
      x: toL.centerX - 5,
      y: y - 4,
      width: 10,
      height: isSelfCall ? 38 : isAsync ? 20 : 32,
    });
  }

  // 5. 生成控制流组合片段框（先由内向外计算精确嵌套几何：单步 LOOP/FALLBACK/ALT -> PAR -> REF，确保嵌套标题与边框零重叠；渲染顺序保持外层在前、内层在后）
  const framePadX = 48;
  const NEST_HEADER_GAP = 28; // 外层标题栏高 18px + 10px 视觉呼吸间距
  const NEST_SIDE_PAD = 16;
  const NEST_BOTTOM_PAD = 12;

  // 5a. 先计算最内层单步 LOOP / FALLBACK / ALT 框（并记录每条消息索引对应的内层框）
  const innerFrames: SequenceControlFrame[] = [];
  const innerFrameByMsgIdx = new Map<number, SequenceControlFrame>();
  for (let i = 0; i < messages.length; i += 1) {
    const m = messages[i]!;
    const minX = Math.min(m.fromX, m.toX) - (m.isSelfCall ? 32 : 36);
    const maxX = Math.max(m.fromX, m.toX) + (m.isSelfCall ? 128 : 36);
    const boxX = Math.max(24, Math.round(minX));
    const boxW = Math.max(180, Math.round(maxX - boxX));

    const contentBounds = {
      minX: Math.round(Math.min(m.fromX, m.toX) - 14),
      maxX: Math.round(Math.max(m.fromX, m.toX) + (m.isSelfCall ? 96 : 14)),
      minY: Math.round(m.y - 38),
      maxY: Math.round(m.y + (m.isSelfCall ? 42 : 22)),
    };

    let created: SequenceControlFrame | null = null;
    if (m.loop !== undefined) {
      created = {
        id: `frame_loop_${i}`,
        kind: 'loop',
        badge: 'LOOP',
        label: formatLoopLabel(m.loop),
        x: boxX,
        y: Math.round(m.y - 46),
        width: boxW,
        height: m.isSelfCall ? 96 : 76,
        orders: [m.order],
        contentBounds,
      };
    } else if (m.branch === 'fallback') {
      created = {
        id: `frame_fallback_${i}`,
        kind: 'fallback',
        badge: 'FALLBACK',
        label: m.condition ?? '降级回退分支',
        x: boxX,
        y: Math.round(m.y - 46),
        width: boxW,
        height: m.isSelfCall ? 96 : 76,
        orders: [m.order],
        contentBounds,
      };
    } else if (m.condition !== undefined) {
      created = {
        id: `frame_alt_${i}`,
        kind: 'alt',
        badge: 'ALT',
        label: `[${m.condition}]`,
        x: boxX,
        y: Math.round(m.y - 46),
        width: boxW,
        height: m.isSelfCall ? 96 : 76,
        orders: [m.order],
        contentBounds,
      };
    }
    if (created !== null) {
      innerFrames.push(created);
      innerFrameByMsgIdx.set(i, created);
    }
  }

  // 5b. 计算 PAR 并发框：自动外包组内所有消息及其内层 LOOP/FALLBACK/ALT 框，标题栏严格上移 >= 28px 杜绝重叠
  const parFrames: SequenceControlFrame[] = [];
  const parFrameByMsgIdx = new Map<number, SequenceControlFrame>();
  const seenParKeys = new Set<string>();
  for (let i = 0; i < resolved.length; i += 1) {
    const item = resolved[i]!;
    const pk = parGroupKey(item);
    if ((parCounts.get(pk) ?? 0) < 2 || seenParKeys.has(pk)) continue;
    seenParKeys.add(pk);

    const groupIndices: number[] = [];
    const groupMsgs: SequenceMessage[] = [];
    for (let j = 0; j < resolved.length; j += 1) {
      if (parGroupKey(resolved[j]!) === pk && messages[j] !== undefined) {
        groupIndices.push(j);
        groupMsgs.push(messages[j]!);
      }
    }
    if (groupMsgs.length < 2) continue;

    const containedInner = groupIndices
      .map((idx) => innerFrameByMsgIdx.get(idx))
      .filter((f): f is SequenceControlFrame => f !== undefined);

    let minX = Math.min(...groupMsgs.map((m) => Math.min(m.fromX, m.toX))) - framePadX;
    let maxX = Math.max(...groupMsgs.map((m) => Math.max(m.fromX, m.toX))) + framePadX;
    let minY = Math.min(...groupMsgs.map((m) => m.y)) - 50;
    let maxY = Math.max(...groupMsgs.map((m) => m.y)) + 34;

    for (const inf of containedInner) {
      minX = Math.min(minX, inf.x - NEST_SIDE_PAD);
      maxX = Math.max(maxX, inf.x + inf.width + NEST_SIDE_PAD);
      minY = Math.min(minY, inf.y - NEST_HEADER_GAP);
      maxY = Math.max(maxY, inf.y + inf.height + NEST_BOTTOM_PAD);
    }

    const parContentBounds = {
      minX: Math.round(
        Math.min(
          ...groupMsgs.map((m) => Math.min(m.fromX, m.toX) - 16),
          ...containedInner.map((inf) => inf.x - 8),
        ),
      ),
      maxX: Math.round(
        Math.max(
          ...groupMsgs.map((m) => Math.max(m.fromX, m.toX) + (m.isSelfCall ? 96 : 16)),
          ...containedInner.map((inf) => inf.x + inf.width + 8),
        ),
      ),
      minY: Math.round(
        Math.min(
          ...groupMsgs.map((m) => m.y - 40),
          ...containedInner.map((inf) => inf.y - 24),
        ),
      ),
      maxY: Math.round(
        Math.max(
          ...groupMsgs.map((m) => m.y + 24),
          ...containedInner.map((inf) => inf.y + inf.height + 8),
        ),
      ),
    };

    const x = Math.max(16, Math.round(minX));
    const y = Math.round(minY);
    const parFrame: SequenceControlFrame = {
      id: `frame_par_${pk}`,
      kind: 'par',
      badge: 'PAR',
      label: `并发步骤 #${item.displayOrder} (${groupMsgs.length} 路)`,
      x,
      y,
      width: Math.max(200, Math.round(maxX - x)),
      height: Math.round(maxY - y),
      orders: [item.order],
      contentBounds: parContentBounds,
    };
    parFrames.push(parFrame);
    for (const idx of groupIndices) {
      parFrameByMsgIdx.set(idx, parFrame);
    }
  }

  // 5c. 计算最外层 REF 展开子时序外框（按深度由内向外计算，确保多层 REF 嵌套同样零重叠）
  const refFrames: SequenceControlFrame[] = [];
  const refEntries = Array.from(refGroups.entries()).sort((a, b) => b[1].depth - a[1].depth);
  const refFrameByGroupId = new Map<string, SequenceControlFrame>();
  for (const [groupId, meta] of refEntries) {
    const memberIndices: number[] = [];
    for (let i = 0; i < resolved.length; i += 1) {
      if (resolved[i]!.refGroupIds.includes(groupId)) {
        memberIndices.push(i);
      }
    }
    if (memberIndices.length === 0) continue;
    const subMsgs = memberIndices
      .map((idx) => messages[idx])
      .filter((m): m is SequenceMessage => m !== undefined);
    if (subMsgs.length === 0) continue;

    const containedChildren: SequenceControlFrame[] = [];
    const seenChildIds = new Set<string>();
    for (const idx of memberIndices) {
      const pf = parFrameByMsgIdx.get(idx);
      if (pf !== undefined && !seenChildIds.has(pf.id)) {
        seenChildIds.add(pf.id);
        containedChildren.push(pf);
      }
      const inf = innerFrameByMsgIdx.get(idx);
      if (inf !== undefined && !seenChildIds.has(inf.id)) {
        seenChildIds.add(inf.id);
        containedChildren.push(inf);
      }
      for (const gid of resolved[idx]!.refGroupIds) {
        if (gid === groupId) continue;
        const childRef = refFrameByGroupId.get(gid);
        if (childRef !== undefined && !seenChildIds.has(childRef.id)) {
          seenChildIds.add(childRef.id);
          containedChildren.push(childRef);
        }
      }
    }

    const padX = framePadX + Math.max(0, 2 - meta.depth) * 14;
    let minX = Math.min(...subMsgs.map((m) => Math.min(m.fromX, m.toX))) - padX;
    let maxX = Math.max(...subMsgs.map((m) => Math.max(m.fromX, m.toX))) + padX;
    let minY = Math.min(...subMsgs.map((m) => m.y)) - 54;
    let maxY = Math.max(...subMsgs.map((m) => m.y)) + 34;

    for (const child of containedChildren) {
      minX = Math.min(minX, child.x - NEST_SIDE_PAD);
      maxX = Math.max(maxX, child.x + child.width + NEST_SIDE_PAD);
      minY = Math.min(minY, child.y - NEST_HEADER_GAP);
      maxY = Math.max(maxY, child.y + child.height + NEST_BOTTOM_PAD);
    }

    const refContentBounds = {
      minX: Math.round(
        Math.min(
          ...subMsgs.map((m) => Math.min(m.fromX, m.toX) - 16),
          ...containedChildren.map((c) => c.x - 8),
        ),
      ),
      maxX: Math.round(
        Math.max(
          ...subMsgs.map((m) => Math.max(m.fromX, m.toX) + (m.isSelfCall ? 96 : 16)),
          ...containedChildren.map((c) => c.x + c.width + 8),
        ),
      ),
      minY: Math.round(
        Math.min(
          ...subMsgs.map((m) => m.y - 42),
          ...containedChildren.map((c) => c.y - 24),
        ),
      ),
      maxY: Math.round(
        Math.max(
          ...subMsgs.map((m) => m.y + 24),
          ...containedChildren.map((c) => c.y + c.height + 8),
        ),
      ),
    };

    const x = Math.max(12, Math.round(minX));
    const y = Math.round(minY);
    const rf: SequenceControlFrame = {
      id: `frame_${groupId}`,
      kind: 'ref',
      badge: 'REF',
      label: `${meta.refFlowName} (${subMsgs.length} 步)`,
      x,
      y,
      width: Math.max(220, Math.round(maxX - x)),
      height: Math.round(maxY - y),
      orders: [meta.parentOrder],
      refFlowId: meta.refFlowId,
      contentBounds: refContentBounds,
    };
    refFrameByGroupId.set(groupId, rf);
    refFrames.push(rf);
  }
  // 外层 REF 在前、中层 PAR 次之、内层 LOOP/FALLBACK/ALT 在后（符合 SVG Z-order 绘制）
  refFrames.reverse();
  const frames: SequenceControlFrame[] = [...refFrames, ...parFrames, ...innerFrames];

  // 确保底部生命线收口框始终位于所有组合片段框下方，绝不碰撞
  const maxFrameBottom = frames.reduce((acc, f) => Math.max(acc, f.y + f.height), 0);
  const effectiveFooterY = Math.max(footerY, maxFrameBottom + 24);
  if (effectiveFooterY > footerY) {
    for (const lf of lifelines) {
      lf.lineEndY = effectiveFooterY;
      lf.footerRect.y = effectiveFooterY;
    }
  }

  // 5. 生成顶部跨城泳道横条（合并相邻同域生命线，按域名排序分配稳定色序）
  const domainLanes: SequenceDomainLane[] = [];
  if (showDomainLanes && lifelines.length > 0) {
    const sortedDomainIds = Array.from(distinctDomainIds).sort((a, b) => {
      const na = model.entities[a]?.name ?? a;
      const nb = model.entities[b]?.name ?? b;
      return compareCodePoints(na, nb) || compareAscii(a, b);
    });
    const colorIndexByDomain = new Map<string, number>();
    sortedDomainIds.forEach((did, idx) => colorIndexByDomain.set(did, idx));

    const LANE_PAD_X = 14;
    const laneHeaderY = topMargin;
    const laneHeaderHeight = 26;
    const bandY = laneHeaderY;
    const bandHeight = effectiveFooterY + 34 + 12 - bandY;

    let runStart = 0;
    while (runStart < lifelines.length) {
      const firstLf = lifelines[runStart]!;
      const runDomainId = firstLf.domainId;
      let runEnd = runStart;
      while (
        runEnd + 1 < lifelines.length &&
        lifelines[runEnd + 1]!.domainId === runDomainId
      ) {
        runEnd += 1;
      }
      const lastLf = lifelines[runEnd]!;
      const x = Math.round(firstLf.headerRect.x - LANE_PAD_X);
      const rightEdge = Math.round(lastLf.headerRect.x + lastLf.headerRect.width + LANE_PAD_X);
      const lane: SequenceDomainLane = {
        key: `${runDomainId ?? '__shared__'}_${runStart}`,
        domainName: firstLf.domainName ?? '公共 / 域外',
        isShared: runDomainId === undefined,
        startColumn: runStart,
        endColumn: runEnd,
        x,
        y: laneHeaderY,
        width: Math.max(headerWidth + LANE_PAD_X * 2, rightEdge - x),
        height: laneHeaderHeight,
        bandY,
        bandHeight,
        colorIndex: runDomainId !== undefined ? (colorIndexByDomain.get(runDomainId) ?? 0) : -1,
      };
      if (runDomainId !== undefined) {
        lane.domainId = runDomainId;
      }
      domainLanes.push(lane);
      runStart = runEnd + 1;
    }
  }

  const totalWidth =
    lifelines.length > 0
      ? Math.max(
          720,
          (lifelines[lifelines.length - 1]?.headerRect.x ?? 0) + headerWidth + leftMargin,
          ...frames.map((f) => f.x + f.width + 32),
        )
      : 720;
  const totalHeight = Math.max(420, effectiveFooterY + 34 + topMargin);

  const result: SequenceDiagramLayout = {
    flowId: flow.id,
    flowName: flow.name,
    width: totalWidth,
    height: totalHeight,
    lifelines,
    domainLanes,
    activations,
    messages,
    frames,
    skippedStepCount,
  };
  if (flow.category !== undefined) result.category = flow.category;
  if (flow.criticality !== undefined) result.criticality = flow.criticality;
  if (flow.trigger !== undefined) result.trigger = flow.trigger;
  return result;
}
