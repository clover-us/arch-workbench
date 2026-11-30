import type {
  ArchitectureDecisionRecord,
  ArchitectureRule,
  EdgeProjection,
  Entity,
  EnvironmentOverlay,
  Flow,
  NodeProjection,
  Relation,
  SemanticModel,
  ViewDocument,
  VisualGroup,
  WorkspaceConfig,
  WorkspaceState,
} from '../core/schema/types';

export type CommandTrack = 'model' | 'view';

export interface PatchOp {
  target:
    | 'workspace'
    | 'entity'
    | 'relation'
    | 'flow'
    | 'adr'
    | 'overlay'
    | 'rule'
    | 'view'
    | 'view_node'
    | 'view_edge'
    | 'view_group';
  action: 'upsert' | 'delete';
  id: string;
  /** 当 target 为 view_node / view_edge / view_group 时指定所属视图 ID，避免整份覆盖 ViewDocument */
  viewId?: string;
  value?:
    | WorkspaceConfig
    | Entity
    | Relation
    | Flow
    | ArchitectureDecisionRecord
    | EnvironmentOverlay
    | ArchitectureRule
    | ViewDocument
    | NodeProjection
    | EdgeProjection
    | VisualGroup;
}

export interface CommandEnvelope {
  commandId: string;
  timestamp: number;
  /** 单调递增全局序列号，确保同毫秒内跨轨 Undo/Redo 顺序严格确定 */
  seq?: number;
  /** 同 mergeKey 且 600ms 内的连续命令自动合并为单条历史记录，防止文本输入逐键冲刷 Undo 栈 */
  mergeKey?: string;
  track: CommandTrack;
  label: string;
  viewId?: string;
  doOps: PatchOp[];
  undoOps: PatchOp[];
}

export interface CommandHistorySnapshot {
  canUndo: boolean;
  canRedo: boolean;
  lastUndoLabel?: string;
  lastRedoLabel?: string;
}

function isWorkspaceConfig(value: PatchOp['value']): value is WorkspaceConfig {
  return (
    value !== undefined &&
    'defaultViewId' in value &&
    'preferences' in value
  );
}

function isEntity(value: PatchOp['value']): value is Entity {
  return (
    value !== undefined &&
    'kind' in value &&
    'name' in value &&
    !('nodes' in value) &&
    !('source' in value)
  );
}

function isRelation(value: PatchOp['value']): value is Relation {
  return value !== undefined && 'source' in value && 'target' in value;
}

function isFlow(value: PatchOp['value']): value is Flow {
  return value !== undefined && 'steps' in value && Array.isArray(value.steps);
}

function isAdr(value: PatchOp['value']): value is ArchitectureDecisionRecord {
  return value !== undefined && 'title' in value && 'decision' in value && 'status' in value;
}

function isOverlay(value: PatchOp['value']): value is EnvironmentOverlay {
  return value !== undefined && 'entityOverrides' in value;
}

function isViewDocument(value: PatchOp['value']): value is ViewDocument {
  return value !== undefined && 'nodes' in value;
}

function isNodeProjection(value: PatchOp['value']): value is NodeProjection {
  return value !== undefined && 'x' in value && 'y' in value && !('nodes' in value) && !('title' in value);
}

function isVisualGroup(value: PatchOp['value']): value is VisualGroup {
  return value !== undefined && 'x' in value && 'y' in value && 'width' in value && 'title' in value;
}

function isEdgeProjection(value: PatchOp['value']): value is EdgeProjection {
  return (
    value !== undefined &&
    !('nodes' in value) &&
    !('x' in value) &&
    !('kind' in value) &&
    !('source' in value)
  );
}

function isRule(value: PatchOp['value']): value is ArchitectureRule {
  return (
    value !== undefined &&
    'severity' in value &&
    'kind' in value &&
    'name' in value &&
    'id' in value
  );
}

/**
 * 不可变地将一组 PatchOp 应用到 WorkspaceState
 * 完整保留 model.adrs、model.overlays 与 workspace.rules，严禁在普通模型编辑时静默丢失。
 */
export function applyPatchOps(
  workspace: WorkspaceState,
  ops: PatchOp[],
): WorkspaceState {
  if (ops.length === 0) return workspace;

  let nextConfig = workspace.config;
  let nextEntities = workspace.model.entities;
  let nextRelations = workspace.model.relations;
  let nextFlows = workspace.model.flows;
  let nextAdrs = workspace.model.adrs;
  let nextOverlays = workspace.model.overlays;
  let nextViews = workspace.views;
  let nextRules = workspace.rules;

  let entitiesCloned = false;
  let relationsCloned = false;
  let flowsCloned = false;
  let adrsCloned = false;
  let overlaysCloned = false;
  let viewsCloned = false;
  let rulesCloned = false;

  for (const op of ops) {
    switch (op.target) {
      case 'workspace': {
        if (op.action === 'upsert' && isWorkspaceConfig(op.value)) {
          nextConfig = structuredClone(op.value);
        }
        break;
      }
      case 'entity': {
        if (!entitiesCloned) {
          nextEntities = { ...nextEntities };
          entitiesCloned = true;
        }
        if (op.action === 'upsert' && isEntity(op.value)) {
          nextEntities[op.id] = structuredClone(op.value);
        } else if (op.action === 'delete') {
          delete nextEntities[op.id];
        }
        break;
      }
      case 'relation': {
        if (!relationsCloned) {
          nextRelations = { ...nextRelations };
          relationsCloned = true;
        }
        if (op.action === 'upsert' && isRelation(op.value)) {
          nextRelations[op.id] = structuredClone(op.value);
        } else if (op.action === 'delete') {
          delete nextRelations[op.id];
        }
        break;
      }
      case 'flow': {
        if (!flowsCloned) {
          nextFlows = { ...nextFlows };
          flowsCloned = true;
        }
        if (op.action === 'upsert' && isFlow(op.value)) {
          nextFlows[op.id] = structuredClone(op.value);
        } else if (op.action === 'delete') {
          delete nextFlows[op.id];
        }
        break;
      }
      case 'adr': {
        if (!adrsCloned) {
          nextAdrs = { ...(nextAdrs ?? {}) };
          adrsCloned = true;
        }
        if (op.action === 'upsert' && isAdr(op.value)) {
          nextAdrs![op.id] = structuredClone(op.value);
        } else if (op.action === 'delete' && nextAdrs !== undefined) {
          delete nextAdrs[op.id];
        }
        break;
      }
      case 'overlay': {
        if (!overlaysCloned) {
          nextOverlays = { ...(nextOverlays ?? {}) };
          overlaysCloned = true;
        }
        if (op.action === 'upsert' && isOverlay(op.value)) {
          nextOverlays![op.id] = structuredClone(op.value);
        } else if (op.action === 'delete' && nextOverlays !== undefined) {
          delete nextOverlays[op.id];
        }
        break;
      }
      case 'rule': {
        if (!rulesCloned) {
          nextRules = [...(nextRules ?? [])];
          rulesCloned = true;
        }
        if (op.action === 'upsert' && isRule(op.value)) {
          const nextRule = structuredClone(op.value);
          const idx = nextRules!.findIndex((r) => r.id === op.id);
          if (idx >= 0) {
            nextRules![idx] = nextRule;
          } else {
            nextRules!.push(nextRule);
          }
        } else if (op.action === 'delete' && nextRules !== undefined) {
          nextRules = nextRules.filter((r) => r.id !== op.id);
        }
        break;
      }
      case 'view': {
        if (!viewsCloned) {
          nextViews = { ...nextViews };
          viewsCloned = true;
        }
        if (op.action === 'upsert' && isViewDocument(op.value)) {
          nextViews[op.id] = structuredClone(op.value);
        } else if (op.action === 'delete') {
          delete nextViews[op.id];
        }
        break;
      }
      case 'view_node': {
        if (op.viewId === undefined) break;
        const baseView = nextViews[op.viewId];
        if (baseView === undefined) break;
        if (!viewsCloned) {
          nextViews = { ...nextViews };
          viewsCloned = true;
        }
        const clonedView =
          nextViews[op.viewId] === workspace.views[op.viewId]
            ? { ...baseView, nodes: { ...baseView.nodes } }
            : baseView;
        if (op.action === 'upsert' && isNodeProjection(op.value)) {
          clonedView.nodes[op.id] = structuredClone(op.value);
        } else if (op.action === 'delete') {
          delete clonedView.nodes[op.id];
        }
        nextViews[op.viewId] = clonedView;
        break;
      }
      case 'view_edge': {
        if (op.viewId === undefined) break;
        const baseView = nextViews[op.viewId];
        if (baseView === undefined) break;
        if (!viewsCloned) {
          nextViews = { ...nextViews };
          viewsCloned = true;
        }
        const clonedView =
          nextViews[op.viewId] === workspace.views[op.viewId]
            ? {
                ...baseView,
                ...(baseView.edges !== undefined ? { edges: { ...baseView.edges } } : {}),
              }
            : baseView;
        if (op.action === 'upsert' && isEdgeProjection(op.value)) {
          if (clonedView.edges === undefined) {
            clonedView.edges = {};
          }
          clonedView.edges[op.id] = structuredClone(op.value);
        } else if (op.action === 'delete' && clonedView.edges !== undefined) {
          delete clonedView.edges[op.id];
          if (Object.keys(clonedView.edges).length === 0) {
            delete clonedView.edges;
          }
        }
        nextViews[op.viewId] = clonedView;
        break;
      }
      case 'view_group': {
        if (op.viewId === undefined) break;
        const baseView = nextViews[op.viewId];
        if (baseView === undefined) break;
        if (!viewsCloned) {
          nextViews = { ...nextViews };
          viewsCloned = true;
        }
        const clonedView =
          nextViews[op.viewId] === workspace.views[op.viewId]
            ? {
                ...baseView,
                ...(baseView.visualGroups !== undefined
                  ? { visualGroups: [...baseView.visualGroups] }
                  : {}),
              }
            : baseView;
        const groups = clonedView.visualGroups ?? [];
        if (op.action === 'upsert' && isVisualGroup(op.value)) {
          const idx = groups.findIndex((g) => g.id === op.id);
          const nextGroup = structuredClone(op.value);
          if (idx >= 0) {
            groups[idx] = nextGroup;
          } else {
            groups.push(nextGroup);
          }
          clonedView.visualGroups = groups;
        } else if (op.action === 'delete') {
          const filtered = groups.filter((g) => g.id !== op.id);
          if (filtered.length > 0) {
            clonedView.visualGroups = filtered;
          } else {
            delete clonedView.visualGroups;
          }
        }
        nextViews[op.viewId] = clonedView;
        break;
      }
    }
  }

  const modelChanged =
    entitiesCloned || relationsCloned || flowsCloned || adrsCloned || overlaysCloned;
  let nextModel: SemanticModel = workspace.model;
  if (modelChanged) {
    nextModel = {
      schemaVersion: workspace.model.schemaVersion,
      entities: nextEntities,
      relations: nextRelations,
      flows: nextFlows,
    };
    if (nextAdrs !== undefined && Object.keys(nextAdrs).length > 0) {
      nextModel.adrs = nextAdrs;
    }
    if (nextOverlays !== undefined && Object.keys(nextOverlays).length > 0) {
      nextModel.overlays = nextOverlays;
    }
  }

  const nextWorkspace: WorkspaceState = {
    config: nextConfig,
    model: nextModel,
    views: nextViews,
  };
  if (nextRules !== undefined && nextRules.length > 0) {
    nextWorkspace.rules = nextRules;
  }
  return nextWorkspace;
}

interface TrackStack {
  undo: CommandEnvelope[];
  redo: CommandEnvelope[];
}

const MAX_HISTORY_DEPTH = 100;
const COMMAND_MERGE_WINDOW_MS = 600;
let commandSeq = 0;

export function nextCommandId(prefix: CommandTrack): string {
  commandSeq += 1;
  return `cmd_${prefix}_${Date.now()}_${commandSeq}`;
}

/**
 * 双轨指令调度器（ModelCommand / ViewCommand）：
 * - Model 轨维护全局语义历史栈
 * - View 轨按 viewId 严格隔离各视图的排版 Undo/Redo 栈
 * - 严禁 ViewCommand 携带 model target，严禁 ModelCommand 携带 view target（除非跨层显式批处理）
 */
function compareCommandOrder(a: CommandEnvelope, b: CommandEnvelope): number {
  if (a.seq !== undefined && b.seq !== undefined && a.seq !== b.seq) {
    return a.seq - b.seq;
  }
  return a.timestamp - b.timestamp;
}

export class CommandDispatcher {
  private readonly modelStack: TrackStack = { undo: [], redo: [] };
  private readonly viewStacks = new Map<string, TrackStack>();
  private dispatchSeq = 0;

  private getViewStack(viewId: string): TrackStack {
    let stack = this.viewStacks.get(viewId);
    if (stack === undefined) {
      stack = { undo: [], redo: [] };
      this.viewStacks.set(viewId, stack);
    }
    return stack;
  }

  public dispatch(
    workspace: WorkspaceState,
    envelope: CommandEnvelope,
  ): WorkspaceState {
    const nextWorkspace = applyPatchOps(workspace, envelope.doOps);
    this.dispatchSeq += 1;
    const stamped: CommandEnvelope = {
      ...envelope,
      seq: this.dispatchSeq,
    };

    const stack =
      stamped.track === 'view' && stamped.viewId !== undefined
        ? this.getViewStack(stamped.viewId)
        : this.modelStack;

    const top = stack.undo[stack.undo.length - 1];
    if (
      top !== undefined &&
      stamped.mergeKey !== undefined &&
      top.mergeKey === stamped.mergeKey &&
      stamped.timestamp - top.timestamp <= COMMAND_MERGE_WINDOW_MS
    ) {
      // 合并连续高频输入（保留最早的 undoOps，更新最新的 doOps / timestamp / seq / label）
      stack.undo[stack.undo.length - 1] = {
        ...top,
        commandId: stamped.commandId,
        timestamp: stamped.timestamp,
        seq: this.dispatchSeq,
        label: stamped.label,
        doOps: stamped.doOps,
      };
    } else {
      stack.undo.push(stamped);
      if (stack.undo.length > MAX_HISTORY_DEPTH) {
        stack.undo.shift();
      }
    }
    // 派发新命令后清空当前轨道与模型轨道的 redo 栈，防止跨轨重做分支冲突
    stack.redo.length = 0;
    if (stamped.track === 'model') {
      for (const vs of this.viewStacks.values()) {
        vs.redo.length = 0;
      }
    } else {
      this.modelStack.redo.length = 0;
    }

    return nextWorkspace;
  }

  public undo(
    workspace: WorkspaceState,
    activeViewId: string,
  ): { workspace: WorkspaceState; undone: CommandEnvelope | null } {
    const viewStack = this.viewStacks.get(activeViewId);
    const viewTop = viewStack?.undo[viewStack.undo.length - 1];
    const modelTop = this.modelStack.undo[this.modelStack.undo.length - 1];

    let targetStack: TrackStack | null = null;
    if (viewTop !== undefined && modelTop !== undefined) {
      // Undo 优先撤销较晚（seq 更大）执行的命令
      targetStack = compareCommandOrder(viewTop, modelTop) >= 0 ? (viewStack ?? null) : this.modelStack;
    } else if (viewTop !== undefined) {
      targetStack = viewStack ?? null;
    } else if (modelTop !== undefined) {
      targetStack = this.modelStack;
    }

    if (targetStack === null) {
      return { workspace, undone: null };
    }

    const envelope = targetStack.undo.pop();
    if (envelope === undefined) {
      return { workspace, undone: null };
    }

    targetStack.redo.push(envelope);
    const nextWorkspace = applyPatchOps(workspace, envelope.undoOps);
    return { workspace: nextWorkspace, undone: envelope };
  }

  public redo(
    workspace: WorkspaceState,
    activeViewId: string,
  ): { workspace: WorkspaceState; redone: CommandEnvelope | null } {
    const viewStack = this.viewStacks.get(activeViewId);
    const viewTop = viewStack?.redo[viewStack.redo.length - 1];
    const modelTop = this.modelStack.redo[this.modelStack.redo.length - 1];

    let targetStack: TrackStack | null = null;
    if (viewTop !== undefined && modelTop !== undefined) {
      // Redo 必须按原执行正序重做：优先重做较早（seq 更小，即最后被撤销）的命令！
      targetStack = compareCommandOrder(viewTop, modelTop) <= 0 ? (viewStack ?? null) : this.modelStack;
    } else if (viewTop !== undefined) {
      targetStack = viewStack ?? null;
    } else if (modelTop !== undefined) {
      targetStack = this.modelStack;
    }

    if (targetStack === null) {
      return { workspace, redone: null };
    }

    const envelope = targetStack.redo.pop();
    if (envelope === undefined) {
      return { workspace, redone: null };
    }

    targetStack.undo.push(envelope);
    const nextWorkspace = applyPatchOps(workspace, envelope.doOps);
    return { workspace: nextWorkspace, redone: envelope };
  }

  public getSnapshot(activeViewId: string): CommandHistorySnapshot {
    const viewStack = this.viewStacks.get(activeViewId);
    const viewUndo = viewStack?.undo[viewStack.undo.length - 1];
    const modelUndo = this.modelStack.undo[this.modelStack.undo.length - 1];
    const nextUndo =
      viewUndo !== undefined && modelUndo !== undefined
        ? compareCommandOrder(viewUndo, modelUndo) >= 0
          ? viewUndo
          : modelUndo
        : (viewUndo ?? modelUndo);

    const viewRedo = viewStack?.redo[viewStack.redo.length - 1];
    const modelRedo = this.modelStack.redo[this.modelStack.redo.length - 1];
    const nextRedo =
      viewRedo !== undefined && modelRedo !== undefined
        ? compareCommandOrder(viewRedo, modelRedo) <= 0
          ? viewRedo
          : modelRedo
        : (viewRedo ?? modelRedo);

    const snapshot: CommandHistorySnapshot = {
      canUndo: nextUndo !== undefined,
      canRedo: nextRedo !== undefined,
    };
    if (nextUndo !== undefined) {
      snapshot.lastUndoLabel = nextUndo.label;
    }
    if (nextRedo !== undefined) {
      snapshot.lastRedoLabel = nextRedo.label;
    }
    return snapshot;
  }

  public clearViewStack(viewId: string): void {
    this.viewStacks.delete(viewId);
  }

  public clear(): void {
    this.modelStack.undo.length = 0;
    this.modelStack.redo.length = 0;
    this.viewStacks.clear();
  }
}

export function createViewMutationCommand(
  viewId: string,
  label: string,
  prevView: ViewDocument,
  nextView: ViewDocument,
): CommandEnvelope {
  return {
    commandId: nextCommandId('view'),
    timestamp: Date.now(),
    track: 'view',
    viewId,
    label,
    doOps: [{ target: 'view', action: 'upsert', id: viewId, value: structuredClone(nextView) }],
    undoOps: [{ target: 'view', action: 'upsert', id: viewId, value: structuredClone(prevView) }],
  };
}

export function createEntityMutationCommand(
  entityId: string,
  label: string,
  prevEntity: Entity | undefined,
  nextEntity: Entity | undefined,
): CommandEnvelope {
  const doOps: PatchOp[] =
    nextEntity !== undefined
      ? [{ target: 'entity', action: 'upsert', id: entityId, value: structuredClone(nextEntity) }]
      : [{ target: 'entity', action: 'delete', id: entityId }];
  const undoOps: PatchOp[] =
    prevEntity !== undefined
      ? [{ target: 'entity', action: 'upsert', id: entityId, value: structuredClone(prevEntity) }]
      : [{ target: 'entity', action: 'delete', id: entityId }];

  return {
    commandId: nextCommandId('model'),
    timestamp: Date.now(),
    track: 'model',
    label,
    doOps,
    undoOps,
  };
}
