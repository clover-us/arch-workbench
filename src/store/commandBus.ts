import type {
  ArchitectureDecisionRecord,
  Entity,
  EnvironmentOverlay,
  Flow,
  Relation,
  SemanticModel,
  ViewDocument,
  WorkspaceConfig,
  WorkspaceState,
} from '../core/schema/types';

export type CommandTrack = 'model' | 'view';

export interface PatchOp {
  target: 'workspace' | 'entity' | 'relation' | 'flow' | 'adr' | 'overlay' | 'view';
  action: 'upsert' | 'delete';
  id: string;
  value?:
    | WorkspaceConfig
    | Entity
    | Relation
    | Flow
    | ArchitectureDecisionRecord
    | EnvironmentOverlay
    | ViewDocument;
}

export interface CommandEnvelope {
  commandId: string;
  timestamp: number;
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

/**
 * 不可变地将一组 PatchOp 应用到 WorkspaceState
 * 完整保留 model.adrs 与 model.overlays，严禁在普通模型编辑时静默丢失。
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

  let entitiesCloned = false;
  let relationsCloned = false;
  let flowsCloned = false;
  let adrsCloned = false;
  let overlaysCloned = false;
  let viewsCloned = false;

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

  return {
    config: nextConfig,
    model: nextModel,
    views: nextViews,
  };
}

interface TrackStack {
  undo: CommandEnvelope[];
  redo: CommandEnvelope[];
}

const MAX_HISTORY_DEPTH = 100;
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
export class CommandDispatcher {
  private readonly modelStack: TrackStack = { undo: [], redo: [] };
  private readonly viewStacks = new Map<string, TrackStack>();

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

    const stack =
      envelope.track === 'view' && envelope.viewId !== undefined
        ? this.getViewStack(envelope.viewId)
        : this.modelStack;

    stack.undo.push(envelope);
    if (stack.undo.length > MAX_HISTORY_DEPTH) {
      stack.undo.shift();
    }
    stack.redo.length = 0;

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
      targetStack = viewTop.timestamp >= modelTop.timestamp ? (viewStack ?? null) : this.modelStack;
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
      targetStack = viewTop.timestamp >= modelTop.timestamp ? (viewStack ?? null) : this.modelStack;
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
        ? viewUndo.timestamp >= modelUndo.timestamp
          ? viewUndo
          : modelUndo
        : (viewUndo ?? modelUndo);

    const viewRedo = viewStack?.redo[viewStack.redo.length - 1];
    const modelRedo = this.modelStack.redo[this.modelStack.redo.length - 1];
    const nextRedo =
      viewRedo !== undefined && modelRedo !== undefined
        ? viewRedo.timestamp >= modelRedo.timestamp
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
