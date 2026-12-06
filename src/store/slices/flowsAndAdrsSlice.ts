import type { StoreApi } from 'zustand';
import {
  findFlowForEndpoint,
  generateEndpointFlowDraft,
} from '../../core/engine/sequenceLayout';
import { evaluateRelationRule } from '../../core/engine/viewRules';
import { ID_PATTERN } from '../../core/schema/constants';
import type {
  ArchitectureDecisionRecord,
  EndpointRef,
  Flow,
  FlowStep,
  Relation,
  RelationKind,
} from '../../core/schema/types';
import { trNow } from '../../utils/localeRuntime';
import { nextCommandId, type PatchOp } from '../commandBus';
import type { WorkspaceStoreState } from '../workspaceStoreTypes';

export type FlowsAndAdrsActions = Pick<
  WorkspaceStoreState,
  | 'createFlow'
  | 'openOrCreateEndpointFlow'
  | 'openFlowSequenceView'
  | 'returnFromSequenceView'
  | 'clearRuleNotice'
  | 'deleteFlow'
  | 'updateFlowMeta'
  | 'addSequenceMessageBetween'
  | 'addStepToFlow'
  | 'updateFlowStep'
  | 'removeFlowStepAt'
  | 'reorderFlowSteps'
  | 'removeStepFromFlow'
  | 'setFlowEditorOpen'
  | 'setFlowRecordingMode'
  | 'setSequencePreviewMode'
  | 'upsertAdr'
  | 'deleteAdr'
  | 'unlinkAdrFromEntity'
  | 'toggleLeftNav'
  | 'selectLeftNavTab'
  | 'closeLeftNav'
  | 'setActiveAdrHighlight'
  | 'openAdrEditor'
>;

export function createFlowsAndAdrsActions(
  set: StoreApi<WorkspaceStoreState>['setState'],
  get: StoreApi<WorkspaceStoreState>['getState'],
): FlowsAndAdrsActions {
  return {
    createFlow: (input) => {
      const state = get();
      const usedIds = new Set<string>([
        state.workspace.config.id,
        ...Object.keys(state.workspace.model.entities),
        ...Object.keys(state.workspace.model.relations),
        ...Object.keys(state.workspace.model.flows),
        ...Object.keys(state.workspace.views),
      ]);
      let seq = 1;
      let flowId = `flow_custom_${seq}`;
      while (usedIds.has(flowId)) {
        seq += 1;
        flowId = `flow_custom_${seq}`;
      }
      const newFlow: Flow = {
        id: flowId,
        name: input.name.trim() || trNow(`业务链路 ${seq}`, `Business Flow ${seq}`),
        steps: [],
      };
      if (input.entryPoint !== undefined) {
        newFlow.entryPoint = { ...input.entryPoint };
      }
      if (input.category !== undefined && input.category.trim() !== '') {
        newFlow.category = input.category.trim();
      }
      if (input.criticality !== undefined) {
        newFlow.criticality = input.criticality;
      }
      if (input.trigger !== undefined && input.trigger.trim() !== '') {
        newFlow.trigger = input.trigger.trim();
      }

      get().dispatchCommand({
        commandId: nextCommandId('model'),
        timestamp: Date.now(),
        track: 'model',
        label: trNow(`新建业务链路 ${newFlow.name}`, `Create business flow ${newFlow.name}`),
        doOps: [{ target: 'flow', action: 'upsert', id: flowId, value: structuredClone(newFlow) }],
        undoOps: [{ target: 'flow', action: 'delete', id: flowId }],
      });
      set({ activeFlowId: flowId, activeFlowStepOrder: null });
      return flowId;
    },

    openOrCreateEndpointFlow: (entityId, memberId) => {
      const state = get();
      const existing = findFlowForEndpoint(state.workspace.model, entityId, memberId);
      if (existing !== undefined) {
        // 已有绑定时序图：纯瞬态打开预览，0 脏盘
        set({
          activeFlowId: existing.id,
          activeFlowStepOrder: null,
          sequencePreviewMode: true,
        });
        return existing.id;
      }

      const draft = generateEndpointFlowDraft(state.workspace.model, entityId, memberId);
      if (draft === null) return null;

      get().dispatchCommand({
        commandId: nextCommandId('model'),
        timestamp: Date.now(),
        track: 'model',
        label: trNow(`生成接口时序 ${draft.name}`, `Generate endpoint sequence ${draft.name}`),
        doOps: [{ target: 'flow', action: 'upsert', id: draft.id, value: structuredClone(draft) }],
        undoOps: [{ target: 'flow', action: 'delete', id: draft.id }],
      });
      set({
        activeFlowId: draft.id,
        activeFlowStepOrder: null,
        sequencePreviewMode: true,
      });
      return draft.id;
    },

    openFlowSequenceView: (flowId) => {
      const state = get();
      const flow = state.workspace.model.flows[flowId];
      if (flow === undefined) return null;

      const currentView = state.workspace.views[state.activeViewId];
      const returnViewId =
        currentView !== undefined && currentView.kind !== 'flow'
          ? currentView.id
          : state.lastArchViewIdBeforeSequence;

      // 优先复用已存在的 1:1 时序视图，绝不重复创建
      const existingSeqView = Object.values(state.workspace.views).find(
        (v) => v.kind === 'flow' && v.defaultFlowId === flowId,
      );
      if (existingSeqView !== undefined) {
        set({
          activeViewId: existingSeqView.id,
          activeFlowId: flowId,
          activeFlowStepOrder: null,
          sequencePreviewMode: false,
          lastArchViewIdBeforeSequence: returnViewId,
        });
        return existingSeqView.id;
      }

      const seqSuffixRe = /(?:时序图|sequence)$/i;
      const viewTitle = seqSuffixRe.test(flow.name.trim())
        ? flow.name
        : trNow(`${flow.name} · 时序图`, `${flow.name} · Sequence`);
      const createdViewId = get().createView({
        name: viewTitle,
        kind: 'flow',
        defaultFlowId: flowId,
      });
      if (createdViewId === '') return null;
      set({
        activeFlowId: flowId,
        activeFlowStepOrder: null,
        sequencePreviewMode: false,
        lastArchViewIdBeforeSequence: returnViewId,
      });
      return createdViewId;
    },

    returnFromSequenceView: () => {
      const state = get();
      if (state.sequencePreviewMode) {
        set({ sequencePreviewMode: false });
        return;
      }
      const fallbackViewId =
        state.lastArchViewIdBeforeSequence !== null &&
        state.workspace.views[state.lastArchViewIdBeforeSequence] !== undefined &&
        state.workspace.views[state.lastArchViewIdBeforeSequence]?.kind !== 'flow'
          ? state.lastArchViewIdBeforeSequence
          : Object.values(state.workspace.views).find((v) => v.kind === 'architecture')?.id ??
            Object.values(state.workspace.views).find((v) => v.kind !== 'flow')?.id ??
            null;
      if (fallbackViewId !== null) {
        set({
          activeViewId: fallbackViewId,
          sequencePreviewMode: false,
          lastArchViewIdBeforeSequence: null,
        });
      }
    },

    clearRuleNotice: () => {
      set({ lastRuleNotice: null });
    },

    deleteFlow: (flowId) => {
      const state = get();
      const prev = state.workspace.model.flows[flowId];
      if (prev === undefined) return;
      get().dispatchCommand({
        commandId: nextCommandId('model'),
        timestamp: Date.now(),
        track: 'model',
        label: trNow(`删除业务链路 ${prev.name}`, `Delete business flow ${prev.name}`),
        doOps: [{ target: 'flow', action: 'delete', id: flowId }],
        undoOps: [{ target: 'flow', action: 'upsert', id: flowId, value: structuredClone(prev) }],
      });
      if (state.activeFlowId === flowId) {
        set({
          activeFlowId: null,
          activeFlowStepOrder: null,
          flowEditorOpen: false,
          flowRecordingMode: false,
        });
      }
    },

    updateFlowMeta: (flowId, patch) => {
      const state = get();
      const prev = state.workspace.model.flows[flowId];
      if (prev === undefined) return;
      const next = structuredClone(prev);
      if (patch.name !== undefined) {
        const trimmed = patch.name.trim();
        if (trimmed !== '') next.name = trimmed;
      }
      if (patch.category !== undefined) {
        const trimmed = patch.category.trim();
        if (trimmed === '') delete next.category;
        else next.category = trimmed;
      }
      if (patch.criticality !== undefined) {
        next.criticality = patch.criticality;
      }
      if (patch.trigger !== undefined) {
        const trimmed = patch.trigger.trim();
        if (trimmed === '') delete next.trigger;
        else next.trigger = trimmed;
      }
      if (patch.description !== undefined) {
        const trimmed = patch.description.trim();
        if (trimmed === '') delete next.description;
        else next.description = trimmed;
      }
      if (patch.entryPoint !== undefined) {
        if (patch.entryPoint === null) {
          delete next.entryPoint;
        } else {
          const ep: EndpointRef = { entityId: patch.entryPoint.entityId };
          if (patch.entryPoint.memberId !== undefined && patch.entryPoint.memberId !== '') {
            ep.memberId = patch.entryPoint.memberId;
          }
          next.entryPoint = ep;
        }
      }
      get().dispatchCommand({
        commandId: nextCommandId('model'),
        timestamp: Date.now(),
        mergeKey: `flow_meta:${flowId}`,
        track: 'model',
        label: trNow(`更新链路信息 ${next.name}`, `Update flow metadata ${next.name}`),
        doOps: [{ target: 'flow', action: 'upsert', id: flowId, value: next }],
        undoOps: [{ target: 'flow', action: 'upsert', id: flowId, value: structuredClone(prev) }],
      });
    },

    addSequenceMessageBetween: (flowId, sourceEntityId, targetEntityId, options) => {
      const state = get();
      const flow = state.workspace.model.flows[flowId];
      const src = state.workspace.model.entities[sourceEntityId];
      const tgt = state.workspace.model.entities[targetEntityId];
      if (flow === undefined || src === undefined || tgt === undefined) return null;

      const isSelfCall = sourceEntityId === targetEntityId;
      let relKind: RelationKind = 'sync';
      if (!isSelfCall) {
        const rule = evaluateRelationRule(src, tgt);
        if (!rule.allowed) {
          set({
            lastRuleNotice:
              rule.reason ??
              trNow(
                '当前实体间不允许建立该调用消息',
                'This call message is not allowed between these entities',
              ),
          });
          return null;
        }
        relKind = rule.defaultKind;
      }

      const customLabel = options?.label?.trim();
      const customProtocol = options?.protocol?.trim();

      // 若未指定自定义文案，优先复用模型中已存在的同方向关系，避免重复关系膨胀
      let targetRelation: Relation | undefined;
      if (customLabel === undefined || customLabel === '') {
        targetRelation = Object.values(state.workspace.model.relations).find(
          (r) =>
            r.source.entityId === sourceEntityId &&
            r.target.entityId === targetEntityId,
        );
      } else {
        targetRelation = Object.values(state.workspace.model.relations).find(
          (r) =>
            r.source.entityId === sourceEntityId &&
            r.target.entityId === targetEntityId &&
            (r.label ?? '') === customLabel,
        );
      }

      const doOps: PatchOp[] = [];
      const undoOps: PatchOp[] = [];
      let relationId: string;

      if (targetRelation !== undefined) {
        relationId = targetRelation.id;
      } else {
        const usedIds = new Set<string>([
          state.workspace.config.id,
          ...Object.keys(state.workspace.model.entities),
          ...Object.keys(state.workspace.model.relations),
          ...Object.keys(state.workspace.model.flows),
          ...Object.keys(state.workspace.views),
        ]);
        let seq = 1;
        relationId = `rel_seq_${seq}`;
        while (usedIds.has(relationId)) {
          seq += 1;
          relationId = `rel_seq_${seq}`;
        }

        const isFk = relKind === 'foreign_key';
        const isDataRw = relKind === 'data_rw';
        const isAsync = relKind === 'async';
        const defaultProto = isSelfCall
          ? 'Internal'
          : isDataRw
            ? 'SQL'
            : isAsync
              ? 'Kafka'
              : 'gRPC';
        const defaultLabel = isSelfCall
          ? trNow('内部处理', 'Internal')
          : isDataRw
            ? trNow('读写数据', 'Read/Write')
            : isAsync
              ? trNow('发布事件', 'Publish Event')
              : trNow('调用', 'Call');

        const createdRel: Relation = isFk
          ? {
              id: relationId,
              kind: 'foreign_key',
              source: {
                entityId: sourceEntityId,
                ...(src.members?.[0] !== undefined ? { memberId: src.members[0].id } : {}),
              },
              target: {
                entityId: targetEntityId,
                ...(tgt.members?.[0] !== undefined ? { memberId: tgt.members[0].id } : {}),
              },
              cardinality: 'N:1',
            }
          : {
              id: relationId,
              kind: relKind,
              source: { entityId: sourceEntityId },
              target: { entityId: targetEntityId },
              protocol: customProtocol !== undefined && customProtocol !== '' ? customProtocol : defaultProto,
              label: customLabel !== undefined && customLabel !== '' ? customLabel : defaultLabel,
            };

        targetRelation = createdRel;
        doOps.push({
          target: 'relation',
          action: 'upsert',
          id: relationId,
          value: structuredClone(createdRel),
        });
        undoOps.push({ target: 'relation', action: 'delete', id: relationId });
      }

      // 计算插入位置与步骤序号（支持追加、行间插入与并行同序号 PAR）
      const nextFlow = structuredClone(flow);
      const steps = nextFlow.steps;
      let insertIdx = steps.length;
      let nextOrder: number;

      if (
        options?.insertAfterStepIndex !== undefined &&
        options.insertAfterStepIndex >= -1 &&
        options.insertAfterStepIndex < steps.length
      ) {
        insertIdx = options.insertAfterStepIndex + 1;
        const prevStep = options.insertAfterStepIndex >= 0 ? steps[options.insertAfterStepIndex] : undefined;
        if (options.parallelWithPrevious === true && prevStep !== undefined) {
          nextOrder = prevStep.order;
        } else {
          nextOrder = prevStep !== undefined ? prevStep.order + 1 : 1;
          for (let i = insertIdx; i < steps.length; i += 1) {
            if (steps[i]!.order >= nextOrder) {
              steps[i]!.order += 1;
            }
          }
        }
      } else {
        const maxOrder = steps.reduce((acc, s) => Math.max(acc, s.order), 0);
        const lastStep = steps[steps.length - 1];
        nextOrder =
          options?.parallelWithPrevious === true && lastStep !== undefined
            ? lastStep.order
            : maxOrder + 1;
      }

      const newStep: FlowStep = {
        order: nextOrder,
        relationId,
        branch: targetRelation.kind === 'async' ? 'async' : 'main',
      };
      if (targetRelation.target.memberId !== undefined) {
        newStep.memberId = targetRelation.target.memberId;
      }
      steps.splice(insertIdx, 0, newStep);

      doOps.push({ target: 'flow', action: 'upsert', id: flowId, value: nextFlow });
      undoOps.unshift({ target: 'flow', action: 'upsert', id: flowId, value: structuredClone(flow) });

      get().dispatchCommand({
        commandId: nextCommandId('model'),
        timestamp: Date.now(),
        track: 'model',
        label: trNow(
          `时序图新增消息 ${src.name} -> ${tgt.name}`,
          `Add sequence message ${src.name} -> ${tgt.name}`,
        ),
        doOps,
        undoOps,
      });

      set({ activeFlowStepOrder: nextOrder });
      return { relationId, stepIndex: insertIdx };
    },

    addStepToFlow: (flowId, step) => {
      const state = get();
      const prev = state.workspace.model.flows[flowId];
      if (prev === undefined) return;
      const next = structuredClone(prev);
      next.steps = [...next.steps, structuredClone(step)].sort((a, b) => a.order - b.order);
      get().dispatchCommand({
        commandId: nextCommandId('model'),
        timestamp: Date.now(),
        track: 'model',
        label: trNow(`追加链路步骤 ${prev.name}`, `Append flow step ${prev.name}`),
        doOps: [{ target: 'flow', action: 'upsert', id: flowId, value: next }],
        undoOps: [{ target: 'flow', action: 'upsert', id: flowId, value: structuredClone(prev) }],
      });
    },

    updateFlowStep: (flowId, stepIndex, updater) => {
      const state = get();
      const prev = state.workspace.model.flows[flowId];
      if (prev === undefined) return;
      const targetStep = prev.steps[stepIndex];
      if (targetStep === undefined) return;
      const next = structuredClone(prev);
      const updated = updater(structuredClone(targetStep));
      next.steps[stepIndex] = updated;
      next.steps.sort((a, b) => a.order - b.order);
      get().dispatchCommand({
        commandId: nextCommandId('model'),
        timestamp: Date.now(),
        track: 'model',
        label: trNow(`编辑链路步骤 ${prev.name}`, `Edit flow step ${prev.name}`),
        doOps: [{ target: 'flow', action: 'upsert', id: flowId, value: next }],
        undoOps: [{ target: 'flow', action: 'upsert', id: flowId, value: structuredClone(prev) }],
      });
    },

    removeFlowStepAt: (flowId, stepIndex) => {
      const state = get();
      const prev = state.workspace.model.flows[flowId];
      if (prev === undefined || stepIndex < 0 || stepIndex >= prev.steps.length) return;
      const next = structuredClone(prev);
      next.steps.splice(stepIndex, 1);
      get().dispatchCommand({
        commandId: nextCommandId('model'),
        timestamp: Date.now(),
        track: 'model',
        label: trNow(`删除链路步骤 ${prev.name}`, `Delete flow step ${prev.name}`),
        doOps: [{ target: 'flow', action: 'upsert', id: flowId, value: next }],
        undoOps: [{ target: 'flow', action: 'upsert', id: flowId, value: structuredClone(prev) }],
      });
    },

    reorderFlowSteps: (flowId, fromIndex, toIndex) => {
      const state = get();
      const prev = state.workspace.model.flows[flowId];
      if (
        prev === undefined ||
        fromIndex === toIndex ||
        fromIndex < 0 ||
        toIndex < 0 ||
        fromIndex >= prev.steps.length ||
        toIndex >= prev.steps.length
      ) {
        return;
      }
      const next = structuredClone(prev);
      const [moved] = next.steps.splice(fromIndex, 1);
      if (moved === undefined) return;
      next.steps.splice(toIndex, 0, moved);
      // 重排后保持清晰顺序号（1..N）
      next.steps = next.steps.map((s, idx) => ({ ...s, order: idx + 1 }));
      get().dispatchCommand({
        commandId: nextCommandId('model'),
        timestamp: Date.now(),
        track: 'model',
        label: trNow(`调整链路步骤顺序 ${prev.name}`, `Reorder flow steps ${prev.name}`),
        doOps: [{ target: 'flow', action: 'upsert', id: flowId, value: next }],
        undoOps: [{ target: 'flow', action: 'upsert', id: flowId, value: structuredClone(prev) }],
      });
    },

    removeStepFromFlow: (flowId, relationId, order) => {
      const state = get();
      const prev = state.workspace.model.flows[flowId];
      if (prev === undefined) return;
      const next = structuredClone(prev);
      let removed = false;
      next.steps = next.steps.filter((s) => {
        if (!removed && s.relationId === relationId && (order === undefined || s.order === order)) {
          removed = true;
          return false;
        }
        return true;
      });
      if (!removed) return;
      get().dispatchCommand({
        commandId: nextCommandId('model'),
        timestamp: Date.now(),
        track: 'model',
        label: trNow(`移除链路步骤 ${prev.name}`, `Remove flow step ${prev.name}`),
        doOps: [{ target: 'flow', action: 'upsert', id: flowId, value: next }],
        undoOps: [{ target: 'flow', action: 'upsert', id: flowId, value: structuredClone(prev) }],
      });
    },

    setFlowEditorOpen: (open) => {
      set((state) => ({
        flowEditorOpen: open && state.activeFlowId !== null,
        flowRecordingMode: open ? state.flowRecordingMode : false,
        // 打开 Flow 编排面板时关闭实体/边检查器，避免右侧浮卡叠加
        selectedEntityId: open ? null : state.selectedEntityId,
        selectedEntityIds: open ? [] : state.selectedEntityIds,
        selectedEdgeId: open ? null : state.selectedEdgeId,
        inspectorOpen: open ? false : state.inspectorOpen,
      }));
    },

    setFlowRecordingMode: (recording) => {
      set((state) => ({
        flowRecordingMode: recording && state.activeFlowId !== null,
        flowEditorOpen: recording ? true : state.flowEditorOpen,
        sequencePreviewMode: recording ? false : state.sequencePreviewMode,
      }));
    },

    setSequencePreviewMode: (enabled) => {
      set((state) => ({
        sequencePreviewMode: enabled && state.activeFlowId !== null,
        flowRecordingMode: enabled ? false : state.flowRecordingMode,
      }));
    },

    upsertAdr: (rawAdr) => {
      const id = rawAdr.id.trim();
      if (!ID_PATTERN.test(id)) {
        return {
          ok: false,
          error: trNow(
            `非法 ADR ID "${id}"（须符合 ${ID_PATTERN.source}）`,
            `Invalid ADR ID "${id}" (must match ${ID_PATTERN.source})`,
          ),
        };
      }
      const title = rawAdr.title.trim();
      const decision = rawAdr.decision.trim();
      if (title === '') {
        return { ok: false, error: trNow('ADR 标题不能为空', 'ADR title cannot be empty') };
      }
      if (decision === '') {
        return { ok: false, error: trNow('ADR 决策结论不能为空', 'ADR decision cannot be empty') };
      }
      const validStatuses: ReadonlySet<string> = new Set([
        'proposed',
        'accepted',
        'deprecated',
        'superseded',
      ]);
      if (!validStatuses.has(rawAdr.status)) {
        return {
          ok: false,
          error: trNow(`非法 ADR 状态 "${rawAdr.status}"`, `Invalid ADR status "${rawAdr.status}"`),
        };
      }

      const normalized: ArchitectureDecisionRecord = {
        id,
        title,
        status: rawAdr.status,
        date: rawAdr.date.trim() || new Date().toISOString().slice(0, 10),
        context: rawAdr.context.trim(),
        decision,
      };
      if (rawAdr.consequences !== undefined && rawAdr.consequences.trim() !== '') {
        normalized.consequences = rawAdr.consequences.trim();
      }
      if (rawAdr.deciders !== undefined) {
        const cleaned = Array.from(
          new Set(rawAdr.deciders.map((d) => d.trim()).filter((d) => d !== '')),
        );
        if (cleaned.length > 0) normalized.deciders = cleaned;
      }
      if (rawAdr.entityIds !== undefined) {
        const cleaned = Array.from(new Set(rawAdr.entityIds.filter((e) => e.trim() !== ''))).sort();
        if (cleaned.length > 0) normalized.entityIds = cleaned;
      }
      if (rawAdr.relationIds !== undefined) {
        const cleaned = Array.from(new Set(rawAdr.relationIds.filter((r) => r.trim() !== ''))).sort();
        if (cleaned.length > 0) normalized.relationIds = cleaned;
      }
      if (rawAdr.supersededBy !== undefined && rawAdr.supersededBy.trim() !== '') {
        normalized.supersededBy = rawAdr.supersededBy.trim();
      }

      const state = get();
      const prev = state.workspace.model.adrs?.[id];
      get().dispatchCommand({
        commandId: nextCommandId('model'),
        timestamp: Date.now(),
        track: 'model',
        label:
          prev !== undefined
            ? trNow(`更新 ADR ${id}`, `Update ADR ${id}`)
            : trNow(`新建 ADR ${id}`, `Create ADR ${id}`),
        doOps: [{ target: 'adr', action: 'upsert', id, value: structuredClone(normalized) }],
        undoOps:
          prev !== undefined
            ? [{ target: 'adr', action: 'upsert', id, value: structuredClone(prev) }]
            : [{ target: 'adr', action: 'delete', id }],
      });
      return { ok: true };
    },

    deleteAdr: (adrId) => {
      const state = get();
      const prev = state.workspace.model.adrs?.[adrId];
      if (prev === undefined) return;
      get().dispatchCommand({
        commandId: nextCommandId('model'),
        timestamp: Date.now(),
        track: 'model',
        label: trNow(`删除 ADR ${adrId}`, `Delete ADR ${adrId}`),
        doOps: [{ target: 'adr', action: 'delete', id: adrId }],
        undoOps: [{ target: 'adr', action: 'upsert', id: adrId, value: structuredClone(prev) }],
      });
      if (state.editingAdrId === adrId) {
        set({ editingAdrId: null });
      }
      if (state.activeAdrHighlightId === adrId) {
        set({ activeAdrHighlightId: null });
      }
    },

    unlinkAdrFromEntity: (adrId, entityId) => {
      const state = get();
      const prev = state.workspace.model.adrs?.[adrId];
      if (prev === undefined || prev.entityIds === undefined) return;
      const next = structuredClone(prev);
      const filtered = (next.entityIds ?? []).filter((id) => id !== entityId);
      if (filtered.length > 0) {
        next.entityIds = filtered;
      } else {
        delete next.entityIds;
      }
      get().dispatchCommand({
        commandId: nextCommandId('model'),
        timestamp: Date.now(),
        track: 'model',
        label: trNow(
          `解除 ADR ${adrId} 与 ${entityId} 关联`,
          `Unlink ADR ${adrId} from ${entityId}`,
        ),
        doOps: [{ target: 'adr', action: 'upsert', id: adrId, value: next }],
        undoOps: [{ target: 'adr', action: 'upsert', id: adrId, value: structuredClone(prev) }],
      });
    },

    toggleLeftNav: () => {
      set((state) => ({
        leftNavOpen: !state.leftNavOpen,
        editingAdrId: state.leftNavOpen ? null : state.editingAdrId,
        pendingAdrLinkEntityId: state.leftNavOpen ? null : state.pendingAdrLinkEntityId,
      }));
    },

    selectLeftNavTab: (tab) => {
      const prev = get();
      const willOpen = !(prev.leftNavOpen && prev.leftNavTab === tab);
      set((state) => {
        if (state.leftNavOpen && state.leftNavTab === tab) {
          return {
            leftNavOpen: false,
            editingAdrId: null,
            pendingAdrLinkEntityId: null,
          };
        }
        return {
          leftNavOpen: true,
          leftNavTab: tab,
          editingAdrId: tab === 'adrs' ? state.editingAdrId : null,
        };
      });
      if (willOpen && tab === 'versions') {
        void get().refreshVersionHistory();
      }
    },

    closeLeftNav: () => {
      set({
        leftNavOpen: false,
        editingAdrId: null,
        pendingAdrLinkEntityId: null,
      });
    },

    setActiveAdrHighlight: (adrId) => {
      set({ activeAdrHighlightId: adrId });
    },

    openAdrEditor: (adrId, linkEntityId = null) => {
      if (adrId === null) {
        set({ editingAdrId: null, pendingAdrLinkEntityId: null });
        return;
      }
      set({
        leftNavOpen: true,
        leftNavTab: 'adrs',
        editingAdrId: adrId,
        pendingAdrLinkEntityId: linkEntityId,
      });
    },
  };
}
