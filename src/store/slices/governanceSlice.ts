import type { StoreApi } from 'zustand';
import { BUILTIN_ARCHITECTURE_RULE_PRESETS } from '../../core/engine/fitnessRules';
import type { ArchitectureRule } from '../../core/schema/types';
import { trNow } from '../../utils/localeRuntime';
import { nextCommandId, type PatchOp } from '../commandBus';
import type { WorkspaceStoreState } from '../workspaceStoreTypes';

export type GovernanceActions = Pick<
  WorkspaceStoreState,
  | 'loadPresetArchitectureRules'
  | 'upsertArchitectureRule'
  | 'deleteArchitectureRule'
  | 'toggleArchitectureRule'
  | 'upsertEnvironmentOverlay'
  | 'deleteEnvironmentOverlay'
>;

export function createGovernanceActions(
  set: StoreApi<WorkspaceStoreState>['setState'],
  get: StoreApi<WorkspaceStoreState>['getState'],
): GovernanceActions {
  return {
    loadPresetArchitectureRules: () => {
      const state = get();
      const existingIds = new Set((state.workspace.rules ?? []).map((r) => r.id));
      const toAdd = BUILTIN_ARCHITECTURE_RULE_PRESETS.filter((p) => !existingIds.has(p.id));
      if (toAdd.length === 0) return 0;

      const doOps: PatchOp[] = toAdd.map((rule) => ({
        target: 'rule',
        action: 'upsert',
        id: rule.id,
        value: structuredClone(rule),
      }));
      const undoOps: PatchOp[] = toAdd.map((rule) => ({
        target: 'rule',
        action: 'delete',
        id: rule.id,
      }));

      get().dispatchCommand({
        commandId: nextCommandId('model'),
        timestamp: Date.now(),
        track: 'model',
        label: trNow(
          `载入 ${toAdd.length} 条推荐架构治理规则`,
          `Load ${toAdd.length} recommended architecture rules`,
        ),
        doOps,
        undoOps,
      });
      return toAdd.length;
    },

    upsertArchitectureRule: (rule) => {
      const state = get();
      const prev = (state.workspace.rules ?? []).find((r) => r.id === rule.id);
      const nextRule = structuredClone(rule);
      const doOps: PatchOp[] = [
        { target: 'rule', action: 'upsert', id: nextRule.id, value: nextRule },
      ];
      const undoOps: PatchOp[] =
        prev !== undefined
          ? [{ target: 'rule', action: 'upsert', id: prev.id, value: structuredClone(prev) }]
          : [{ target: 'rule', action: 'delete', id: nextRule.id }];
      get().dispatchCommand({
        commandId: nextCommandId('model'),
        timestamp: Date.now(),
        track: 'model',
        label:
          prev !== undefined
            ? trNow(`更新架构规则 ${nextRule.name}`, `Update architecture rule ${nextRule.name}`)
            : trNow(`新建架构规则 ${nextRule.name}`, `Create architecture rule ${nextRule.name}`),
        doOps,
        undoOps,
      });
    },

    deleteArchitectureRule: (ruleId) => {
      const state = get();
      const prev = (state.workspace.rules ?? []).find((r) => r.id === ruleId);
      if (prev === undefined) return;
      get().dispatchCommand({
        commandId: nextCommandId('model'),
        timestamp: Date.now(),
        track: 'model',
        label: trNow(`删除架构规则 ${prev.name}`, `Delete architecture rule ${prev.name}`),
        doOps: [{ target: 'rule', action: 'delete', id: ruleId }],
        undoOps: [{ target: 'rule', action: 'upsert', id: prev.id, value: structuredClone(prev) }],
      });
    },

    toggleArchitectureRule: (ruleId) => {
      const state = get();
      const prev = (state.workspace.rules ?? []).find((r) => r.id === ruleId);
      if (prev === undefined) return;
      const nextEnabled = prev.enabled === false;
      const nextRule: ArchitectureRule = { ...structuredClone(prev) };
      if (nextEnabled) {
        delete nextRule.enabled;
      } else {
        nextRule.enabled = false;
      }
      get().dispatchCommand({
        commandId: nextCommandId('model'),
        timestamp: Date.now(),
        track: 'model',
        label: nextEnabled
          ? trNow(`启用架构规则 ${prev.name}`, `Enable architecture rule ${prev.name}`)
          : trNow(`停用架构规则 ${prev.name}`, `Disable architecture rule ${prev.name}`),
        doOps: [{ target: 'rule', action: 'upsert', id: ruleId, value: nextRule }],
        undoOps: [{ target: 'rule', action: 'upsert', id: prev.id, value: structuredClone(prev) }],
      });
    },

    upsertEnvironmentOverlay: (overlay) => {
      const state = get();
      const prev = state.workspace.model.overlays?.[overlay.id];
      const nextOverlay = structuredClone(overlay);
      get().dispatchCommand({
        commandId: nextCommandId('model'),
        timestamp: Date.now(),
        track: 'model',
        label:
          prev !== undefined
            ? trNow(`更新环境叠加层 ${nextOverlay.name}`, `Update environment overlay ${nextOverlay.name}`)
            : trNow(`新建环境叠加层 ${nextOverlay.name}`, `Create environment overlay ${nextOverlay.name}`),
        doOps: [{ target: 'overlay', action: 'upsert', id: nextOverlay.id, value: nextOverlay }],
        undoOps:
          prev !== undefined
            ? [{ target: 'overlay', action: 'upsert', id: prev.id, value: structuredClone(prev) }]
            : [{ target: 'overlay', action: 'delete', id: nextOverlay.id }],
      });
    },

    deleteEnvironmentOverlay: (overlayId) => {
      const state = get();
      const prev = state.workspace.model.overlays?.[overlayId];
      if (prev === undefined) return;
      if (state.activeEnvOverlayId === overlayId) {
        set({ activeEnvOverlayId: null });
      }
      get().dispatchCommand({
        commandId: nextCommandId('model'),
        timestamp: Date.now(),
        track: 'model',
        label: trNow(`删除环境叠加层 ${prev.name}`, `Delete environment overlay ${prev.name}`),
        doOps: [{ target: 'overlay', action: 'delete', id: overlayId }],
        undoOps: [{ target: 'overlay', action: 'upsert', id: prev.id, value: structuredClone(prev) }],
      });
    },
  };
}
