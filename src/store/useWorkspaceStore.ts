import { create } from 'zustand';
import {
  DEFAULT_ROUTER_OPTIONS,
  LOD_THRESHOLDS,
  SUPPORTED_SCHEMA_VERSION,
  WORKSPACE_FILE_PATHS,
} from '../core/schema/constants';
import { sortProjectSummaries } from '../core/schema/projectTemplates';
import { createSeedWorkspace } from '../core/schema/seedWorkspace';
import {
  findNonOverlappingNodePosition,
  getViewDisplayModeMeta,
  measureNodeRect,
  resolveViewLayoutLod,
} from '../core/engine/utils/cardMetrics';
import {
  buildDataViewForStorage,
  buildL2ViewForDomain,
  buildSequenceViewForFlow,
} from '../core/engine/completenessQuickFix';
import {
  deserializeWorkspaceWithDiagnostics,
  serializeWorkspace,
} from '../core/engine/serializer';
import { canPlaceEntityInView, evaluateRelationRule } from '../core/engine/viewRules';
import { loadAppPreferences, resolveEffectiveTheme } from '../utils/appPreferences';
import { setActiveLocale, trNow } from '../utils/localeRuntime';
import {
  createDefaultDemoProjectEntry,
  extractWorkspaceMetrics,
  loadProjectRegistry,
  normalizeDirKey,
  saveProjectRegistry,
  saveSandboxWorkspaceFiles,
  type ProjectEntry,
} from '../utils/projectRegistry';
import type {
  BaseEntity,
  CacheDataStructure,
  CachePattern,
  EdgeProjection,
  EdgeVisualStyle,
  Entity,
  EntityKind,
  LodLevel,
  NodeLodOverride,
  NodeProjection,
  NodeVisualStyle,
  Relation,
  RelationKind,
  ViewDisplayMode,
  ViewDocument,
  ViewVisualStyle,
  ViewportState,
  VisualGroup,
} from '../core/schema/types';
import {
  computeVisibleCanvasRect,
  resolveVisualGroupLinkedDomainId,
} from '../components/canvas/canvasHelpers';
import { isTauriDesktopRuntime, TauriNativeFsTransport } from '../utils/tauriBridge';
import { measureCardBounds } from '../core/engine/router';
import { parseStagingDocument } from '../core/engine/staging';
import {
  computeSmartAutoLayout,
  switchViewDisplayMode,
} from '../core/engine/autoLayout';
import { validateWorkspace, type ValidateOptions } from '../core/engine/validator';
import { NativeFsAdapter } from '../core/storage/nativeFs';
import { HardValidationError, VirtualFsAdapter } from '../core/storage/virtualFs';
import {
  CommandDispatcher,
  createEntityMutationCommand,
  createViewMutationCommand,
  nextCommandId,
  type CommandEnvelope,
  type PatchOp,
} from './commandBus';
import { createCloudActions, createInitialCloudState } from './slices/cloudSlice';
import { createFlowsAndAdrsActions } from './slices/flowsAndAdrsSlice';
import { createGovernanceActions } from './slices/governanceSlice';
import { createImportAndStagingActions } from './slices/importAndStagingSlice';
import { createPreferencesActions } from './slices/preferencesSlice';
import { createProjectsHubActions } from './slices/projectsHubSlice';
import type {
  PersistResult,
  ThemeMode,
  WorkspaceStoreState,
} from './workspaceStoreTypes';
import {
  createDefaultVisualDiffState,
  createVersioningActions,
  DEFAULT_VERSION_HISTORY_STATE,
} from './slices/versioningSlice';

export * from './workspaceStoreTypes';

export function resolveLodFromZoom(zoom: number): LodLevel {
  if (zoom < LOD_THRESHOLDS.MACRO_MAX) return 'macro';
  if (zoom > LOD_THRESHOLDS.DETAIL_MIN) return 'detail';
  return 'standard';
}

const ALL_CHANNELS: RelationKind[] = ['sync', 'async', 'data_rw', 'depends', 'foreign_key'];

const initialWorkspace = createSeedWorkspace();
const initialVfs = new VirtualFsAdapter(initialWorkspace);
const dispatcher = new CommandDispatcher();

function loadInitialProjects(): ProjectEntry[] {
  const saved = loadProjectRegistry();
  if (saved.length > 0) return saved;
  const demo = createDefaultDemoProjectEntry(initialWorkspace);
  saveProjectRegistry([demo]);
  return [demo];
}

const initialProjects = loadInitialProjects();
const initialAppPrefs = loadAppPreferences();
setActiveLocale(initialAppPrefs.locale);

let persistTimer: ReturnType<typeof setTimeout> | null = null;
let persistInFlight: Promise<PersistResult> | null = null;
let persistPendingFollowup = false;
let externalReloadTimer: ReturnType<typeof setTimeout> | null = null;
let externalReloadToken = 0;
/** 本地工作区挂载序号：后发起的挂载会作废先发起者，避免旧请求在 await 之后覆盖新状态 */
let mountRequestSeq = 0;

function cancelScheduledPersist(): void {
  if (persistTimer !== null) {
    clearTimeout(persistTimer);
    persistTimer = null;
  }
}

function cancelPendingExternalReload(): void {
  if (externalReloadTimer !== null) {
    clearTimeout(externalReloadTimer);
    externalReloadTimer = null;
  }
  externalReloadToken += 1;
}

/**
 * 精确判定边投影键是否引用指定实体 ID（兼容 rollup:/consolidated: 合成键，杜绝 key.includes(entityId) 子串误删）
 */
function isEdgeKeyReferencingEntity(edgeKey: string, entityId: string): boolean {
  for (const prefix of ['rollup:', 'consolidated:']) {
    if (!edgeKey.startsWith(prefix)) continue;
    const rest = edgeKey.slice(prefix.length);
    const arrowIdx = rest.indexOf('->');
    if (arrowIdx <= 0) return false;
    const srcId = rest.slice(0, arrowIdx);
    const afterArrow = rest.slice(arrowIdx + 2);
    const colonIdx = afterArrow.indexOf(':');
    const tgtId = colonIdx >= 0 ? afterArrow.slice(0, colonIdx) : afterArrow;
    return srcId === entityId || tgtId === entityId;
  }
  return false;
}

function getDefaultViewport(viewId: string): ViewportState {
  if (viewId === 'view_er_order_db') {
    return { x: 140, y: 120, zoom: 1 };
  }
  return { x: 80, y: 70, zoom: 1 };
}

function syncDocumentTheme(theme: ThemeMode): void {
  if (typeof document !== 'undefined') {
    document.documentElement.classList.toggle('dark', theme === 'dark');
    const favicon = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
    if (favicon !== null) {
      favicon.href = theme === 'dark' ? './icon.png' : './icon-light.png';
    }
  }
}

function buildValidateOptions(
  rawSource: Record<string, 'entities.yaml' | 'schemas.yaml'> | undefined,
): ValidateOptions | undefined {
  return rawSource !== undefined ? { rawEntityFileSource: rawSource } : undefined;
}

const hiddenNodeMemory = new Map<string, NodeProjection>();

export const useWorkspaceStore = create<WorkspaceStoreState>((set, get) => {
  const schedulePersist = (): void => {
    if (persistTimer !== null) {
      clearTimeout(persistTimer);
    }
    const delay = get().appPreferences.persistDebounceMs;
    persistTimer = setTimeout(() => {
      persistTimer = null;
      void get().flushPersistNow();
    }, delay);
  };

  const initialEffectiveTheme = resolveEffectiveTheme(initialAppPrefs.themePreference);
  syncDocumentTheme(initialEffectiveTheme);
  void initialVfs.getFileStatuses().then((statuses) => {
    useWorkspaceStore.setState({ fileStatuses: statuses });
  });

  return {
    appRoute: 'home',
    projects: initialProjects,
    activeProjectId: initialProjects[0]?.id ?? null,

    workspace: initialWorkspace,
    activeViewId: initialWorkspace.config.defaultViewId,
    storageMode: 'virtual',
    nativeRootDir: null,
    vfs: initialVfs,
    nativeFs: null,
    gitBranch: null,
    fileStatuses: [],
    validationReport: validateWorkspace(initialWorkspace),
    driftReport: null,
    stagingDoc: null,
    rawEntityFileSource: undefined,
    lastPersistError: null,
    history: dispatcher.getSnapshot(initialWorkspace.config.defaultViewId),

    viewports: {
      view_l1_system: { x: 110, y: 85, zoom: 1 },
      view_er_order_db: { x: 180, y: 120, zoom: 1 },
    },
    dragTransient: null,
    lockedEntityIds: [],

    selectedEntityId: null,
    selectedEntityIds: [],
    selectedEdgeId: null,
    inspectorOpen: false,
    inspectorWidth: (() => {
      try {
        if (typeof window !== 'undefined') {
          const raw = window.localStorage.getItem('arch-workbench-inspector-width');
          const parsed = raw !== null ? Number(raw) : NaN;
          if (Number.isFinite(parsed) && parsed >= 320 && parsed <= 680) {
            return Math.round(parsed);
          }
        }
      } catch {
        // ignore storage errors
      }
      return 400;
    })(),

    enabledChannels: [...ALL_CHANNELS],
    consolidateEdgesOverride: null,
    activeFlowId: null,
    activeFlowStepOrder: null,
    activeEnvOverlayId: null,
    domainSummaryMode: false,
    minimapOpen: false,
    egoFocus: null,
    impactFocus: null,
    visualDiff: createDefaultVisualDiffState(),
    versionHistory: { ...DEFAULT_VERSION_HISTORY_STATE },

    drawerOpen: false,
    drawerTab: 'yaml',
    drawerHeight: 280,

    leftNavOpen: false,
    leftNavTab: 'views',
    editingAdrId: null,
    pendingAdrLinkEntityId: null,
    activeAdrHighlightId: null,

    flowEditorOpen: false,
    flowRecordingMode: false,
    sequencePreviewMode: false,
    lastArchViewIdBeforeSequence: null,
    sequenceParticipantPickerOpen: false,
    sequenceQuickStepNonce: 0,
    sequenceSaveViewNonce: 0,
    lastRuleNotice: null,

    theme: initialEffectiveTheme,
    styleMode: initialAppPrefs.styleMode,
    zenMode: false,
    canvasToolMode: 'select',
    freehandColor: '#10B981',
    freehandStrokeWidth: 3.2,
    freehandStrokesByView: {},
    routerOptions: {
      ...DEFAULT_ROUTER_OPTIONS,
      crossingStyle: initialAppPrefs.crossingStyle,
    },
    appPreferences: initialAppPrefs,
    recommendedWorkspaceRoot: null,
    commandPaletteOpen: false,
    sequenceShowDomainLanes: false,
    mcpConfigOpen: false,
    settingsOpen: false,
    settingsTab: 'appearance',
    overlayManagerOpen: false,
    exportModalOpen: false,
    exportModalTab: 'image',
    exportToast: null,
    lastExternalReloadNotice: null,
    routingXRayEnabled: false,

    updateCheckStatus: 'idle',
    updateInfo: null,
    updateError: null,
    updateDownloadProgress: null,
    workspaceOpenPrompt: null,
    cloud: createInitialCloudState(),

    setActiveView: (viewId) => {
      const state = get();
      const targetView = state.workspace.views[viewId];
      if (targetView === undefined) return;
      const existingVp = state.viewports[viewId];
      const shouldResetFlow = targetView.kind === 'er';
      set({
        activeViewId: viewId,
        selectedEntityId: null,
        selectedEntityIds: [],
        selectedEdgeId: null,
        inspectorOpen: false,
        dragTransient: null,
        egoFocus: null,
        impactFocus: null,
        activeAdrHighlightId: null,
        consolidateEdgesOverride: null,
        sequencePreviewMode: false,
    lastArchViewIdBeforeSequence: null,
        ...(shouldResetFlow
          ? {
              activeFlowId: null,
              activeFlowStepOrder: null,
              flowEditorOpen: false,
              flowRecordingMode: false,
            }
          : {}),
        history: dispatcher.getSnapshot(viewId),
        viewports:
          existingVp !== undefined
            ? state.viewports
            : { ...state.viewports, [viewId]: getDefaultViewport(viewId) },
      });
    },

    drillDownEntity: (entityId) => {
      const { workspace, setActiveView } = get();
      const targetView = Object.values(workspace.views).find(
        (v) => v.rootEntityId === entityId,
      );
      if (targetView === undefined) {
        return false;
      }
      setActiveView(targetView.id);
      return true;
    },

    focusEntityInWorkspace: (entityId, zoomToDetail = false) => {
      const state = get();
      const currentView = state.workspace.views[state.activeViewId];
      let targetView =
        currentView?.nodes[entityId] !== undefined ? currentView : undefined;

      if (targetView === undefined) {
        targetView = Object.values(state.workspace.views).find(
          (v) => v.nodes[entityId] !== undefined,
        );
      }
      if (targetView === undefined) {
        // 若实体本身不可见，尝试查找以其为 rootEntityId 的子视图
        const rootMatch = Object.values(state.workspace.views).find(
          (v) => v.rootEntityId === entityId,
        );
        if (rootMatch !== undefined) {
          state.setActiveView(rootMatch.id);
          return true;
        }
        // 即便实体尚未投影至任何视图（例如模型中的 Domain 实体），也打开右侧检查器以便一键创建 L2 下钻视图
        if (state.workspace.model.entities[entityId] !== undefined) {
          get().selectEntity(entityId);
          return true;
        }
        return false;
      }

      const node = targetView.nodes[entityId];
      if (node === undefined) return false;

      if (targetView.id !== state.activeViewId) {
        state.setActiveView(targetView.id);
      }

      const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
      const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
      const latest = get();
      const visibleRect = computeVisibleCanvasRect(vw, vh, {
        zenMode: latest.zenMode,
        leftNavOpen: latest.leftNavOpen,
        inspectorOpen: latest.inspectorOpen,
        inspectorWidth: latest.inspectorWidth,
        flowEditorOpen: latest.flowEditorOpen && latest.activeFlowId !== null,
        drawerOpen: latest.drawerOpen,
        drawerHeight: latest.drawerHeight,
      });
      const nextZoom = zoomToDetail ? 1.35 : 1.05;
      const centerX = node.x + (node.width ?? 230) / 2;
      const centerY = node.y + (node.height ?? 100) / 2;

      // 仅更新瞬态 viewport，居中于真实无遮挡画布区域，绝不写盘
      get().setViewport(targetView.id, {
        x: Math.round(visibleRect.centerX - centerX * nextZoom),
        y: Math.round(visibleRect.centerY - centerY * nextZoom),
        zoom: nextZoom,
      });
      get().selectEntity(entityId);
      return true;
    },

    focusCanvasTarget: (targetId) => {
      const state = get();
      // 1. 若命中实体 ID，直接聚焦并选中实体
      if (state.workspace.model.entities[targetId] !== undefined) {
        return state.focusEntityInWorkspace(targetId, false);
      }

      const activeView = state.workspace.views[state.activeViewId];
      if (activeView === undefined) return false;

      // 2. 若命中直接关系 ID，或 rollup:/consolidated: 合成边 ID，定位两端节点中点并选中边
      let srcId: string | null = null;
      let tgtId: string | null = null;
      const directRel = state.workspace.model.relations[targetId];
      if (directRel !== undefined) {
        srcId = directRel.source.entityId;
        tgtId = directRel.target.entityId;
      } else {
        const match = /^(?:rollup|consolidated):([^->]+)->([^:]+):/.exec(targetId);
        if (match !== null) {
          srcId = match[1] ?? null;
          tgtId = match[2] ?? null;
        }
      }

      if (srcId !== null && tgtId !== null) {
        const srcNode = activeView.nodes[srcId];
        const tgtNode = activeView.nodes[tgtId];
        if (srcNode !== undefined && tgtNode !== undefined) {
          const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
          const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
          const visibleRect = computeVisibleCanvasRect(vw, vh, {
            zenMode: state.zenMode,
            leftNavOpen: state.leftNavOpen,
            inspectorOpen: state.inspectorOpen,
            inspectorWidth: state.inspectorWidth,
            flowEditorOpen: state.flowEditorOpen && state.activeFlowId !== null,
            drawerOpen: state.drawerOpen,
            drawerHeight: state.drawerHeight,
          });
          const midX = (srcNode.x + (srcNode.width ?? 230) / 2 + tgtNode.x + (tgtNode.width ?? 230) / 2) / 2;
          const midY = (srcNode.y + (srcNode.height ?? 100) / 2 + tgtNode.y + (tgtNode.height ?? 100) / 2) / 2;
          const nextZoom = 1;
          get().setViewport(activeView.id, {
            x: Math.round(visibleRect.centerX - midX * nextZoom),
            y: Math.round(visibleRect.centerY - midY * nextZoom),
            zoom: nextZoom,
          });
          get().selectEdge(targetId);
          return true;
        }
        if (srcNode !== undefined) return state.focusEntityInWorkspace(srcId, false);
        if (tgtNode !== undefined) return state.focusEntityInWorkspace(tgtId, false);
      }

      return false;
    },

    addEntityToActiveView: (entityId, position) => {
      const state = get();
      const entity = state.workspace.model.entities[entityId];
      const view = state.workspace.views[state.activeViewId];
      if (entity === undefined || view === undefined) return false;

      const placement = canPlaceEntityInView(state.workspace.model, view, entity.kind, entity);
      if (!placement.allowed) {
        set({
          lastRuleNotice:
            placement.reason ??
            trNow('当前视图规则不允许放入该实体', 'Current view rules do not allow placing this entity'),
        });
        return false;
      }

      if (view.nodes[entityId] !== undefined) {
        if (position !== undefined) {
          const grid = Math.max(10, state.workspace.config.preferences.gridSize || 20);
          get().commitNodeMove(
            entityId,
            Math.round(position.x / grid) * grid,
            Math.round(position.y / grid) * grid,
          );
          get().selectEntity(entityId);
          return true;
        }
        return state.focusEntityInWorkspace(entityId, false);
      }

      const memKey = `${view.id}::${entityId}`;
      const remembered = position === undefined ? hiddenNodeMemory.get(memKey) : undefined;
      if (remembered !== undefined) {
        const nextView = structuredClone(view);
        nextView.nodes[entityId] = structuredClone(remembered);
        hiddenNodeMemory.delete(memKey);
        get().dispatchCommand(
          createViewMutationCommand(
            view.id,
            trNow(`取消隐藏 ${entity.name}`, `Unhide ${entity.name}`),
            view,
            nextView,
          ),
        );
        return true;
      }

      const grid = Math.max(10, state.workspace.config.preferences.gridSize || 20);
      const snap = (v: number): number => Math.round(v / grid) * grid;

      let placedX: number;
      let placedY: number;

      if (position !== undefined) {
        placedX = snap(position.x);
        placedY = snap(position.y);
      } else {
        const existingRects = Object.entries(view.nodes).map(([nid, proj]) => {
          const ent = state.workspace.model.entities[nid];
          const lod = view.kind === 'er' ? 'detail' : 'standard';
          const bounds =
            ent !== undefined
              ? measureCardBounds(ent, proj.x, proj.y, lod, proj.collapsed === true)
              : { x: proj.x, y: proj.y, width: proj.width ?? 230, height: proj.height ?? 100 };
          return {
            x: proj.x,
            y: proj.y,
            width: proj.width ?? bounds.width,
            height: proj.height ?? bounds.height,
          };
        });

        const lod = view.kind === 'er' ? 'detail' : 'standard';
        const newBounds = measureCardBounds(entity, 0, 0, lod, false);
        let baseX = 120;
        let baseY = 120;
        if (existingRects.length > 0) {
          baseX = Math.min(...existingRects.map((r) => r.x));
          baseY = Math.min(...existingRects.map((r) => r.y));
        }

        const overlapsAny = (x: number, y: number): boolean =>
          existingRects.some(
            (r) =>
              x < r.x + r.width + 32 &&
              x + newBounds.width + 32 > r.x &&
              y < r.y + r.height + 28 &&
              y + newBounds.height + 28 > r.y,
          );

        placedX = snap(baseX);
        placedY = snap(baseY);
        let found = false;
        for (let row = 0; row < 20 && !found; row += 1) {
          for (let col = 0; col < 8 && !found; col += 1) {
            const cx = snap(baseX + col * (newBounds.width + 60));
            const cy = snap(baseY + row * (newBounds.height + 50));
            if (!overlapsAny(cx, cy)) {
              placedX = cx;
              placedY = cy;
              found = true;
            }
          }
        }
      }

      hiddenNodeMemory.delete(memKey);
      const nextView = structuredClone(view);
      nextView.nodes[entityId] =
        position !== undefined
          ? { x: placedX, y: placedY, pinned: true }
          : { x: placedX, y: placedY };
      get().dispatchCommand(
        createViewMutationCommand(
          view.id,
          trNow(`显示 ${entity.name}`, `Show ${entity.name}`),
          view,
          nextView,
        ),
      );
      if (position !== undefined) {
        get().selectEntity(entityId);
      } else {
        get().focusEntityInWorkspace(entityId, false);
      }
      return true;
    },

    setViewport: (viewId, viewport) => {
      // 严禁触发任何写盘或 WorkspaceState 变更
      set((state) => ({
        viewports: {
          ...state.viewports,
          [viewId]: viewport,
        },
      }));
    },

    setDragTransient: (drag) => {
      set({ dragTransient: drag });
    },

    commitNodeMove: (entityId, nextX, nextY) => {
      const state = get();
      const view = state.workspace.views[state.activeViewId];
      if (view === undefined) {
        set({ dragTransient: null });
        return;
      }
      const prevNode = view.nodes[entityId];
      if (prevNode === undefined) {
        set({ dragTransient: null });
        return;
      }

      const roundedX = Math.round(nextX);
      const roundedY = Math.round(nextY);
      if (roundedX === Math.round(prevNode.x) && roundedY === Math.round(prevNode.y)) {
        set({ dragTransient: null });
        return;
      }

      const nextView: ViewDocument = {
        ...view,
        nodes: {
          ...view.nodes,
          [entityId]: {
            ...prevNode,
            x: roundedX,
            y: roundedY,
          },
        },
      };

      const entityName = state.workspace.model.entities[entityId]?.name ?? entityId;
      const envelope = createViewMutationCommand(
        view.id,
        trNow(`移动节点 ${entityName}`, `Move node ${entityName}`),
        view,
        nextView,
      );

      set({ dragTransient: null });
      get().dispatchCommand(envelope);
    },

    commitBatchNodeMove: (moves) => {
      const state = get();
      const view = state.workspace.views[state.activeViewId];
      if (view === undefined || moves.length === 0) {
        set({ dragTransient: null });
        return;
      }

      if (moves.length === 1) {
        const only = moves[0];
        if (only !== undefined) {
          get().commitNodeMove(only.entityId, only.x, only.y);
        } else {
          set({ dragTransient: null });
        }
        return;
      }

      let changedCount = 0;
      const nextNodes = { ...view.nodes };
      for (const move of moves) {
        const prevNode = view.nodes[move.entityId];
        if (prevNode === undefined) continue;
        const roundedX = Math.round(move.x);
        const roundedY = Math.round(move.y);
        if (roundedX === Math.round(prevNode.x) && roundedY === Math.round(prevNode.y)) {
          continue;
        }
        nextNodes[move.entityId] = {
          ...prevNode,
          x: roundedX,
          y: roundedY,
        };
        changedCount += 1;
      }

      set({ dragTransient: null });
      if (changedCount === 0) return;

      const nextView: ViewDocument = {
        ...view,
        nodes: nextNodes,
      };
      const envelope = createViewMutationCommand(
        view.id,
        trNow(`批量移动 ${changedCount} 个节点`, `Move ${changedCount} nodes`),
        view,
        nextView,
      );
      get().dispatchCommand(envelope);
    },

    toggleNodeLock: (entityId) => {
      const state = get();
      const isLocked = state.lockedEntityIds.includes(entityId);
      const nextLocked = isLocked
        ? state.lockedEntityIds.filter((id) => id !== entityId)
        : [...state.lockedEntityIds, entityId];
      set({ lockedEntityIds: nextLocked });

      const view = state.workspace.views[state.activeViewId];
      const node = view?.nodes[entityId];
      if (view !== undefined && node !== undefined) {
        const nextView = structuredClone(view);
        const nextNode = nextView.nodes[entityId];
        if (nextNode !== undefined) {
          if (!isLocked) {
            nextNode.pinned = true;
          } else {
            delete nextNode.pinned;
          }
        }
        const entityName = state.workspace.model.entities[entityId]?.name ?? entityId;
        get().dispatchCommand(
          createViewMutationCommand(
            view.id,
            !isLocked
              ? trNow(`锁定位置 ${entityName}`, `Lock position ${entityName}`)
              : trNow(`解锁位置 ${entityName}`, `Unlock position ${entityName}`),
            view,
            nextView,
          ),
        );
      }
    },

    toggleNodeCollapsed: (entityId) => {
      const state = get();
      const view = state.workspace.views[state.activeViewId];
      const node = view?.nodes[entityId];
      if (view === undefined || node === undefined) return;

      const nextView = structuredClone(view);
      const nextNode = nextView.nodes[entityId];
      if (nextNode === undefined) return;
      const nextCollapsed = nextNode.collapsed !== true;
      if (nextCollapsed) {
        nextNode.collapsed = true;
      } else {
        delete nextNode.collapsed;
      }
      const entityName = state.workspace.model.entities[entityId]?.name ?? entityId;
      get().dispatchCommand(
        createViewMutationCommand(
          view.id,
          nextCollapsed
            ? trNow(`折叠卡片 ${entityName}`, `Collapse card ${entityName}`)
            : trNow(`展开卡片 ${entityName}`, `Expand card ${entityName}`),
          view,
          nextView,
        ),
      );
    },

    removeEntityFromActiveView: (entityId) => {
      const state = get();
      const view = state.workspace.views[state.activeViewId];
      if (view === undefined || view.nodes[entityId] === undefined) return;

      const prevNode = view.nodes[entityId];
      if (prevNode !== undefined) {
        hiddenNodeMemory.set(`${view.id}::${entityId}`, structuredClone(prevNode));
      }
      const nextView = structuredClone(view);
      delete nextView.nodes[entityId];
      const entityName = state.workspace.model.entities[entityId]?.name ?? entityId;
      get().dispatchCommand(
        createViewMutationCommand(
          view.id,
          trNow(`从视图隐藏 ${entityName}`, `Hide ${entityName} from view`),
          view,
          nextView,
        ),
      );
      if (state.selectedEntityId === entityId) {
        get().clearSelection();
      }
    },

    removeEntitiesFromActiveView: (entityIds) => {
      const state = get();
      const view = state.workspace.views[state.activeViewId];
      if (view === undefined || entityIds.length === 0) return 0;

      const uniqueIds = Array.from(new Set(entityIds)).filter((id) => view.nodes[id] !== undefined);
      if (uniqueIds.length === 0) return 0;

      const nextView = structuredClone(view);
      for (const id of uniqueIds) {
        const prevNode = view.nodes[id];
        if (prevNode !== undefined) {
          hiddenNodeMemory.set(`${view.id}::${id}`, structuredClone(prevNode));
        }
        delete nextView.nodes[id];
      }
      const singleName = state.workspace.model.entities[uniqueIds[0]!]?.name ?? uniqueIds[0]!;
      const label =
        uniqueIds.length === 1
          ? trNow(`从视图移除 ${singleName}`, `Remove ${singleName} from view`)
          : trNow(`从视图移除 ${uniqueIds.length} 个节点`, `Remove ${uniqueIds.length} nodes from view`);

      get().dispatchCommand(createViewMutationCommand(view.id, label, view, nextView));
      get().clearSelection();
      return uniqueIds.length;
    },

    showRuleNotice: (notice) => {
      set({ lastRuleNotice: notice });
    },

    clearExternalReloadNotice: () => {
      set({ lastExternalReloadNotice: null });
    },

    openOverlayManager: () => {
      set({ overlayManagerOpen: true });
    },

    closeOverlayManager: () => {
      set({ overlayManagerOpen: false });
    },

    deleteEntityFromModel: (entityId) => {
      const state = get();
      const prevEntity = state.workspace.model.entities[entityId];
      if (prevEntity === undefined) return;

      const doOps: PatchOp[] = [{ target: 'entity', action: 'delete', id: entityId }];
      const undoOps: PatchOp[] = [
        { target: 'entity', action: 'upsert', id: entityId, value: structuredClone(prevEntity) },
      ];

      // 清理以该实体为 parentId 的子实体
      for (const ent of Object.values(state.workspace.model.entities)) {
        if (ent.id !== entityId && ent.parentId === entityId) {
          const nextChild = structuredClone(ent);
          delete nextChild.parentId;
          doOps.push({ target: 'entity', action: 'upsert', id: ent.id, value: nextChild });
          undoOps.push({ target: 'entity', action: 'upsert', id: ent.id, value: structuredClone(ent) });
        }
      }

      // 清理所有引用该实体的关系
      const deletedRelIds = new Set<string>();
      for (const rel of Object.values(state.workspace.model.relations)) {
        if (rel.source.entityId === entityId || rel.target.entityId === entityId) {
          deletedRelIds.add(rel.id);
          doOps.push({ target: 'relation', action: 'delete', id: rel.id });
          undoOps.push({ target: 'relation', action: 'upsert', id: rel.id, value: structuredClone(rel) });
        }
      }

      // 清理链路中引用到被删关系的步骤
      if (deletedRelIds.size > 0) {
        for (const flow of Object.values(state.workspace.model.flows)) {
          const filtered = flow.steps.filter((s) => !deletedRelIds.has(s.relationId));
          if (filtered.length !== flow.steps.length) {
            const nextFlow = structuredClone(flow);
            nextFlow.steps = filtered;
            doOps.push({ target: 'flow', action: 'upsert', id: flow.id, value: nextFlow });
            undoOps.push({ target: 'flow', action: 'upsert', id: flow.id, value: structuredClone(flow) });
          }
        }
      }

      // 清理链路入口点与 ADR / Overlay 中的引用
      for (const flow of Object.values(state.workspace.model.flows)) {
        if (flow.entryPoint?.entityId === entityId) {
          const existingOpIdx = doOps.findIndex(
            (op) => op.target === 'flow' && op.id === flow.id,
          );
          if (existingOpIdx >= 0) {
            const existingOp = doOps[existingOpIdx];
            if (existingOp?.value !== undefined && 'steps' in existingOp.value) {
              delete existingOp.value.entryPoint;
            }
          } else {
            const nextFlow = structuredClone(flow);
            delete nextFlow.entryPoint;
            doOps.push({ target: 'flow', action: 'upsert', id: flow.id, value: nextFlow });
            undoOps.push({
              target: 'flow',
              action: 'upsert',
              id: flow.id,
              value: structuredClone(flow),
            });
          }
        }
      }

      if (state.workspace.model.adrs !== undefined) {
        for (const adr of Object.values(state.workspace.model.adrs)) {
          const nextEids = adr.entityIds?.filter((id) => id !== entityId);
          const nextRids = adr.relationIds?.filter((id) => !deletedRelIds.has(id));
          const eidsChanged =
            adr.entityIds !== undefined && nextEids?.length !== adr.entityIds.length;
          const ridsChanged =
            adr.relationIds !== undefined && nextRids?.length !== adr.relationIds.length;
          if (eidsChanged || ridsChanged) {
            const nextAdr = structuredClone(adr);
            if (nextEids !== undefined && nextEids.length > 0) nextAdr.entityIds = nextEids;
            else delete nextAdr.entityIds;
            if (nextRids !== undefined && nextRids.length > 0) nextAdr.relationIds = nextRids;
            else delete nextAdr.relationIds;
            doOps.push({ target: 'adr', action: 'upsert', id: adr.id, value: nextAdr });
            undoOps.push({
              target: 'adr',
              action: 'upsert',
              id: adr.id,
              value: structuredClone(adr),
            });
          }
        }
      }

      if (state.workspace.model.overlays !== undefined) {
        for (const overlay of Object.values(state.workspace.model.overlays)) {
          if (overlay.entityOverrides[entityId] !== undefined) {
            const nextOverlay = structuredClone(overlay);
            delete nextOverlay.entityOverrides[entityId];
            doOps.push({
              target: 'overlay',
              action: 'upsert',
              id: overlay.id,
              value: nextOverlay,
            });
            undoOps.push({
              target: 'overlay',
              action: 'upsert',
              id: overlay.id,
              value: structuredClone(overlay),
            });
          }
        }
      }

      // 使用节点级/边级原子 PatchOp 清理视图投影，避免跨视图 Undo 用整份旧 ViewDocument 覆写后续排版
      for (const view of Object.values(state.workspace.views)) {
        const prevNode = view.nodes[entityId];
        if (prevNode !== undefined) {
          doOps.push({ target: 'view_node', action: 'delete', viewId: view.id, id: entityId });
          undoOps.push({
            target: 'view_node',
            action: 'upsert',
            viewId: view.id,
            id: entityId,
            value: structuredClone(prevNode),
          });
        }
        if (view.edges !== undefined) {
          for (const key of Object.keys(view.edges)) {
            if (deletedRelIds.has(key) || isEdgeKeyReferencingEntity(key, entityId)) {
              const prevEdgeProj = view.edges[key];
              doOps.push({ target: 'view_edge', action: 'delete', viewId: view.id, id: key });
              if (prevEdgeProj !== undefined) {
                undoOps.push({
                  target: 'view_edge',
                  action: 'upsert',
                  viewId: view.id,
                  id: key,
                  value: structuredClone(prevEdgeProj),
                });
              }
            }
          }
        }
        if (view.rootEntityId === entityId) {
          const nextView = structuredClone(view);
          delete nextView.rootEntityId;
          delete nextView.nodes[entityId];
          doOps.push({ target: 'view', action: 'upsert', id: view.id, value: nextView });
          undoOps.push({ target: 'view', action: 'upsert', id: view.id, value: structuredClone(view) });
        }
      }

      get().dispatchCommand({
        commandId: nextCommandId('model'),
        timestamp: Date.now(),
        track: 'model',
        viewId: state.activeViewId,
        label: trNow(`永久删除实体 ${prevEntity.name}`, `Delete entity ${prevEntity.name}`),
        doOps,
        undoOps,
      });

      get().clearSelection();
    },

    createRelationBetween: (sourceEntityId, targetEntityId) => {
      if (sourceEntityId === targetEntityId) return null;
      const state = get();
      const src = state.workspace.model.entities[sourceEntityId];
      const tgt = state.workspace.model.entities[targetEntityId];
      if (src === undefined || tgt === undefined) return null;

      const relRule = evaluateRelationRule(src, tgt);
      if (!relRule.allowed) {
        set({
          lastRuleNotice:
            relRule.reason ??
            trNow(
              '当前实体间不允许建立该类型连线',
              'This relation type is not allowed between these entities',
            ),
        });
        return null;
      }

      const usedIds = new Set<string>([
        state.workspace.config.id,
        ...Object.keys(state.workspace.model.entities),
        ...Object.keys(state.workspace.model.relations),
        ...Object.keys(state.workspace.model.flows),
        ...Object.keys(state.workspace.views),
      ]);

      const relKind: RelationKind = relRule.defaultKind;
      const isFk = relKind === 'foreign_key';
      const isDataRw = relKind === 'data_rw';
      const isAsync = relKind === 'async';

      let seq = 1;
      let newRelId = `rel_link_${seq}`;
      while (usedIds.has(newRelId)) {
        seq += 1;
        newRelId = `rel_link_${seq}`;
      }

      const defaultProtocol =
        isDataRw
          ? src.kind === 'cache_key' || tgt.kind === 'cache_key' || src.kind === 'cache' || tgt.kind === 'cache'
            ? 'Redis'
            : 'SQL'
          : isAsync
            ? src.kind === 'table' && tgt.kind === 'event_schema'
              ? 'CDC / Outbox'
              : 'Kafka'
            : 'gRPC';
      const defaultLabel =
        isDataRw
          ? src.kind === 'cache_key' || tgt.kind === 'cache_key'
            ? trNow('缓存回源', 'Cache Fallback')
            : trNow('读写数据', 'Read/Write')
          : isAsync
            ? src.kind === 'table' && tgt.kind === 'event_schema'
              ? trNow('变更事件', 'Change Event')
              : src.kind === 'event_schema' && tgt.kind === 'cache_key'
                ? trNow('失效/预热', 'Invalidate/Warm')
                : src.kind === 'event_schema' && tgt.kind === 'event_schema'
                  ? trNow('事件路由', 'Event Route')
                  : trNow('异步事件', 'Async Event')
            : trNow('调用', 'Call');

      const newRelation: Relation = isFk
        ? {
            id: newRelId,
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
            id: newRelId,
            kind: relKind,
            source: { entityId: sourceEntityId },
            target: { entityId: targetEntityId },
            protocol: defaultProtocol,
            label: defaultLabel,
          };

      get().dispatchCommand({
        commandId: nextCommandId('model'),
        timestamp: Date.now(),
        track: 'model',
        label: trNow(`建立连线 ${src.name} -> ${tgt.name}`, `Create relation ${src.name} -> ${tgt.name}`),
        doOps: [{ target: 'relation', action: 'upsert', id: newRelId, value: structuredClone(newRelation) }],
        undoOps: [{ target: 'relation', action: 'delete', id: newRelId }],
      });
      return newRelId;
    },

    updateRelation: (relationId, updater, label) => {
      const state = get();
      const prev = state.workspace.model.relations[relationId];
      if (prev === undefined) return;
      const next = updater(structuredClone(prev));
      get().dispatchCommand({
        commandId: nextCommandId('model'),
        timestamp: Date.now(),
        mergeKey: `rel:${relationId}`,
        track: 'model',
        label: label ?? trNow(`更新关系 ${relationId}`, `Update relation ${relationId}`),
        doOps: [{ target: 'relation', action: 'upsert', id: relationId, value: next }],
        undoOps: [{ target: 'relation', action: 'upsert', id: relationId, value: structuredClone(prev) }],
      });
    },

    ...createFlowsAndAdrsActions(set, get),
    ...createCloudActions(set, get, dispatcher),

    createView: (input) => {
      const state = get();
      const usedIds = new Set<string>([
        state.workspace.config.id,
        ...Object.keys(state.workspace.model.entities),
        ...Object.keys(state.workspace.model.relations),
        ...Object.keys(state.workspace.model.flows),
        ...Object.keys(state.workspace.views),
      ]);
      const prefix =
        input.kind === 'er'
          ? input.dataModelKind === 'cache'
            ? 'view_cache_'
            : input.dataModelKind === 'event'
              ? 'view_event_'
              : input.dataModelKind === 'lineage'
                ? 'view_lineage_'
                : 'view_er_'
          : input.kind === 'flow'
            ? 'view_seq_'
            : input.rootEntityId !== undefined
              ? 'view_l2_'
              : 'view_l1_';
      let seq = 1;
      let viewId = `${prefix}custom_${seq}`;
      while (usedIds.has(viewId)) {
        seq += 1;
        viewId = `${prefix}custom_${seq}`;
      }

      // 若指定 rootEntityId 且未启用 autoPopulate，保留原网格排布兼容逻辑
      const nodes: ViewDocument['nodes'] = {};
      if (input.rootEntityId !== undefined && input.autoPopulate !== true) {
        const children = Object.values(state.workspace.model.entities).filter(
          (e) => e.parentId === input.rootEntityId,
        );
        children.forEach((child, idx) => {
          const col = idx % 3;
          const row = Math.floor(idx / 3);
          nodes[child.id] = {
            x: 120 + col * 340,
            y: 140 + row * 220,
            pinned: true,
          };
        });
      }

      let newView: ViewDocument = {
        schemaVersion: SUPPORTED_SCHEMA_VERSION,
        id: viewId,
        name: input.name.trim() || trNow(`新视图 ${seq}`, `New View ${seq}`),
        kind: input.kind,
        autoRollupEdges: input.kind !== 'er',
        consolidateEdges: input.kind !== 'er',
        nodes,
      };
      if (input.kind === 'er' && input.dataModelKind !== undefined) {
        newView.dataModelKind = input.dataModelKind;
      }
      if (input.rootEntityId !== undefined) {
        newView.rootEntityId = input.rootEntityId;
      }
      if (input.defaultFlowId !== undefined) {
        newView.defaultFlowId = input.defaultFlowId;
      }

      // 启用 autoPopulate 时，自动按视图规则挂载模型中匹配实体（如 L1 自动挂载 DB/服务/网关、Data Lineage 自动挂载全部数据实体）并排版
      if (input.autoPopulate === true && newView.kind !== 'flow') {
        const laidOut = computeSmartAutoLayout(state.workspace.model, newView, {
          direction: 'auto',
          lod: newView.kind === 'er' ? 'detail' : 'standard',
          gridSize: state.workspace.config.preferences.gridSize,
          populateMissing: true,
          keepPinned: false,
          resetWaypoints: true,
        });
        newView = laidOut.view;
      }

      get().dispatchCommand({
        commandId: nextCommandId('view'),
        timestamp: Date.now(),
        track: 'view',
        viewId,
        label: trNow(`新建视图 ${newView.name}`, `Create view ${newView.name}`),
        doOps: [{ target: 'view', action: 'upsert', id: viewId, value: structuredClone(newView) }],
        undoOps: [{ target: 'view', action: 'delete', id: viewId }],
      });
      get().setActiveView(viewId);
      if (input.kind === 'flow' && input.defaultFlowId !== undefined) {
        set({ activeFlowId: input.defaultFlowId, activeFlowStepOrder: null });
      }
      return viewId;
    },

    createL2DomainView: (domainId) => {
      const state = get();
      const built = buildL2ViewForDomain(state.workspace, domainId);
      if (built === null) return null;
      if (!built.existed) {
        get().dispatchCommand({
          commandId: nextCommandId('view'),
          timestamp: Date.now(),
          track: 'view',
          viewId: built.view.id,
          label: trNow(`拆分 L2 域视图 ${built.view.name}`, `Split L2 domain view ${built.view.name}`),
          doOps: [{ target: 'view', action: 'upsert', id: built.view.id, value: structuredClone(built.view) }],
          undoOps: [{ target: 'view', action: 'delete', id: built.view.id }],
        });
      }
      get().setActiveView(built.view.id);
      return { viewId: built.view.id, existed: built.existed };
    },

    createFlowSequenceView: (flowId) => {
      const state = get();
      const built = buildSequenceViewForFlow(state.workspace, flowId);
      if (built === null) return null;
      if (!built.existed) {
        get().dispatchCommand({
          commandId: nextCommandId('view'),
          timestamp: Date.now(),
          track: 'view',
          viewId: built.view.id,
          label: trNow(`生成时序视图 ${built.view.name}`, `Create sequence view ${built.view.name}`),
          doOps: [{ target: 'view', action: 'upsert', id: built.view.id, value: structuredClone(built.view) }],
          undoOps: [{ target: 'view', action: 'delete', id: built.view.id }],
        });
      }
      get().setActiveView(built.view.id);
      set({ activeFlowId: flowId, activeFlowStepOrder: null });
      return { viewId: built.view.id, existed: built.existed };
    },

    createStorageDataView: (storageId) => {
      const state = get();
      const built = buildDataViewForStorage(state.workspace, storageId);
      if (built === null) return null;
      if (!built.existed) {
        get().dispatchCommand({
          commandId: nextCommandId('view'),
          timestamp: Date.now(),
          track: 'view',
          viewId: built.view.id,
          label: trNow(`生成数据视图 ${built.view.name}`, `Create data view ${built.view.name}`),
          doOps: [{ target: 'view', action: 'upsert', id: built.view.id, value: structuredClone(built.view) }],
          undoOps: [{ target: 'view', action: 'delete', id: built.view.id }],
        });
      }
      get().setActiveView(built.view.id);
      return { viewId: built.view.id, existed: built.existed };
    },

    addEntityToView: (viewId, entityId) => {
      const state = get();
      const entity = state.workspace.model.entities[entityId];
      const view = state.workspace.views[viewId];
      if (entity === undefined || view === undefined) return false;
      if (view.nodes[entityId] !== undefined) return true;

      const placement = canPlaceEntityInView(state.workspace.model, view, entity.kind, entity);
      if (!placement.allowed) return false;

      const grid = Math.max(10, state.workspace.config.preferences.gridSize || 20);
      const viewLod: LodLevel = view.kind === 'er' ? 'detail' : 'standard';
      const newBounds = measureCardBounds(entity, 0, 0, viewLod, false);
      const existingRects = Object.entries(view.nodes).map(([nid, proj]) => {
        const ent = state.workspace.model.entities[nid];
        return ent !== undefined
          ? measureNodeRect(ent, proj, viewLod)
          : { x: proj.x, y: proj.y, width: proj.width ?? 224, height: proj.height ?? 84 };
      });
      let preferredX = 160;
      let preferredY = 160;
      if (existingRects.length > 0) {
        const maxRight = Math.max(...existingRects.map((r) => r.x + r.width));
        const avgY =
          existingRects.reduce((acc, r) => acc + r.y, 0) / existingRects.length;
        preferredX = Math.round((maxRight + 80) / grid) * grid;
        preferredY = Math.round(avgY / grid) * grid;
      }
      const placedPos = findNonOverlappingNodePosition({
        preferredX,
        preferredY,
        width: newBounds.width,
        height: newBounds.height,
        existingRects,
        gridSize: grid,
      });

      const nextView: ViewDocument = {
        ...view,
        nodes: {
          ...view.nodes,
          [entityId]: { x: placedPos.x, y: placedPos.y },
        },
      };
      get().dispatchCommand(
        createViewMutationCommand(
          viewId,
          trNow(
            `将 ${entity.name} 自动挂载至视图 ${view.name}`,
            `Auto-place ${entity.name} into view ${view.name}`,
          ),
          view,
          nextView,
        ),
      );
      return true;
    },

    deleteView: (viewId) => {
      const state = get();
      const viewKeys = Object.keys(state.workspace.views);
      if (viewKeys.length <= 1) return false;
      const prev = state.workspace.views[viewId];
      if (prev === undefined) return false;

      const fallbackId =
        state.activeViewId !== viewId
          ? state.activeViewId
          : (viewKeys.find((id) => id !== viewId) ?? state.activeViewId);
      const doOps: PatchOp[] = [{ target: 'view', action: 'delete', id: viewId }];
      const undoOps: PatchOp[] = [
        { target: 'view', action: 'upsert', id: viewId, value: structuredClone(prev) },
      ];
      if (state.workspace.config.defaultViewId === viewId) {
        const nextConfig = { ...structuredClone(state.workspace.config), defaultViewId: fallbackId };
        doOps.push({ target: 'workspace', action: 'upsert', id: 'config', value: nextConfig });
        undoOps.push({
          target: 'workspace',
          action: 'upsert',
          id: 'config',
          value: structuredClone(state.workspace.config),
        });
      }
      dispatcher.clearViewStack(viewId);
      get().dispatchCommand({
        commandId: nextCommandId('view'),
        timestamp: Date.now(),
        track: 'view',
        viewId: fallbackId,
        label: trNow(`删除视图 ${prev.name}`, `Delete view ${prev.name}`),
        doOps,
        undoOps,
      });
      if (state.activeViewId === viewId) {
        get().setActiveView(fallbackId);
      }
      return true;
    },

    renameView: (viewId, nextName) => {
      const trimmed = nextName.trim();
      if (trimmed === '') return false;
      const state = get();
      const view = state.workspace.views[viewId];
      if (view === undefined) return false;

      // 绑定业务域/服务/网关的 L2/L3 架构视图：改名直接更新宿主语义实体，严格遵守 Model/View 物理隔离
      if (view.kind === 'architecture' && view.rootEntityId !== undefined) {
        const rootEntity = state.workspace.model.entities[view.rootEntityId];
        if (
          rootEntity !== undefined &&
          (rootEntity.kind === 'domain' ||
            rootEntity.kind === 'service' ||
            rootEntity.kind === 'gateway')
        ) {
          if (rootEntity.name === trimmed) return false;
          get().updateEntity(
            rootEntity.id,
            (prev) => ({ ...prev, name: trimmed }),
            trNow(`重命名 ${trimmed}`, `Rename to ${trimmed}`),
          );
          return true;
        }
      }

      if (view.name === trimmed) return false;
      const nextView: ViewDocument = { ...structuredClone(view), name: trimmed };
      get().dispatchCommand(
        createViewMutationCommand(
          view.id,
          trNow(`重命名视图 ${trimmed}`, `Rename view to ${trimmed}`),
          view,
          nextView,
        ),
      );
      return true;
    },

    reverseRelationDirection: (relationId) => {
      const state = get();
      const prevRel = state.workspace.model.relations[relationId];
      if (prevRel === undefined) return;
      const nextRel: Relation = {
        ...structuredClone(prevRel),
        source: structuredClone(prevRel.target),
        target: structuredClone(prevRel.source),
      };
      get().dispatchCommand({
        commandId: nextCommandId('model'),
        timestamp: Date.now(),
        track: 'model',
        label: trNow(`反转连线方向 ${relationId}`, `Reverse relation direction ${relationId}`),
        doOps: [{ target: 'relation', action: 'upsert', id: relationId, value: nextRel }],
        undoOps: [{ target: 'relation', action: 'upsert', id: relationId, value: structuredClone(prevRel) }],
      });
    },

    deleteRelationsFromModel: (relationIds) => {
      if (relationIds.length === 0) return;
      const state = get();
      const targetSet = new Set(relationIds);
      const doOps: PatchOp[] = [];
      const undoOps: PatchOp[] = [];

      for (const relId of targetSet) {
        const prevRel = state.workspace.model.relations[relId];
        if (prevRel === undefined) continue;
        doOps.push({ target: 'relation', action: 'delete', id: relId });
        undoOps.push({ target: 'relation', action: 'upsert', id: relId, value: structuredClone(prevRel) });
      }
      if (doOps.length === 0) return;

      for (const flow of Object.values(state.workspace.model.flows)) {
        const filtered = flow.steps.filter((s) => !targetSet.has(s.relationId));
        if (filtered.length !== flow.steps.length) {
          const nextFlow = structuredClone(flow);
          nextFlow.steps = filtered;
          doOps.push({ target: 'flow', action: 'upsert', id: flow.id, value: nextFlow });
          undoOps.push({ target: 'flow', action: 'upsert', id: flow.id, value: structuredClone(flow) });
        }
      }

      for (const view of Object.values(state.workspace.views)) {
        if (view.edges === undefined) continue;
        const nextView = structuredClone(view);
        let changed = false;
        if (nextView.edges !== undefined) {
          for (const relId of targetSet) {
            if (nextView.edges[relId] !== undefined) {
              delete nextView.edges[relId];
              changed = true;
            }
          }
          if (Object.keys(nextView.edges).length === 0) {
            delete nextView.edges;
          }
        }
        if (changed) {
          doOps.push({ target: 'view', action: 'upsert', id: view.id, value: nextView });
          undoOps.push({ target: 'view', action: 'upsert', id: view.id, value: structuredClone(view) });
        }
      }

      get().dispatchCommand({
        commandId: nextCommandId('model'),
        timestamp: Date.now(),
        track: 'model',
        label: trNow(`删除 ${targetSet.size} 条关系连线`, `Delete ${targetSet.size} relations`),
        doOps,
        undoOps,
      });
      get().clearSelection();
    },

    toggleEdgeHidden: (edgeKey) => {
      const state = get();
      const view = state.workspace.views[state.activeViewId];
      if (view === undefined) return;
      const nextView = structuredClone(view);
      const nextEdges: Record<string, EdgeProjection> = nextView.edges
        ? { ...nextView.edges }
        : {};
      const currentProj = nextEdges[edgeKey];
      const currentlyHidden = currentProj?.hidden === true;

      if (currentlyHidden) {
        if (currentProj !== undefined) {
          const updated: EdgeProjection = { ...currentProj };
          delete updated.hidden;
          if (Object.keys(updated).length === 0) {
            delete nextEdges[edgeKey];
          } else {
            nextEdges[edgeKey] = updated;
          }
        }
      } else {
        nextEdges[edgeKey] = { ...(currentProj ?? {}), hidden: true };
      }

      if (Object.keys(nextEdges).length === 0) {
        delete nextView.edges;
      } else {
        nextView.edges = nextEdges;
      }

      get().dispatchCommand(
        createViewMutationCommand(
          view.id,
          currentlyHidden
            ? trNow(`恢复边 ${edgeKey}`, `Restore edge ${edgeKey}`)
            : trNow(`隐藏边 ${edgeKey}`, `Hide edge ${edgeKey}`),
          view,
          nextView,
        ),
      );
    },

    setEdgeWaypoints: (edgeId, waypoints) => {
      const state = get();
      const view = state.workspace.views[state.activeViewId];
      if (view === undefined) return;
      const nextView = structuredClone(view);
      const nextEdges: Record<string, EdgeProjection> = nextView.edges
        ? { ...nextView.edges }
        : {};
      const cleanedPoints = waypoints.map((pt) => ({
        x: Math.round(pt.x),
        y: Math.round(pt.y),
      }));
      nextEdges[edgeId] = {
        ...(nextEdges[edgeId] ?? {}),
        waypoints: cleanedPoints,
      };
      nextView.edges = nextEdges;

      // 严格 ViewCommand 轨道，绝不脏标 model/*.yaml
      get().dispatchCommand(
        createViewMutationCommand(
          view.id,
          trNow(`手动调整边拐点 ${edgeId}`, `Adjust edge waypoints ${edgeId}`),
          view,
          nextView,
        ),
      );
    },

    resetEdgeToAutoRoute: (edgeId) => {
      const state = get();
      const view = state.workspace.views[state.activeViewId];
      if (view === undefined || view.edges?.[edgeId]?.waypoints === undefined) return;
      const nextView = structuredClone(view);
      if (nextView.edges !== undefined && nextView.edges[edgeId] !== undefined) {
        const updated: EdgeProjection = { ...nextView.edges[edgeId] };
        delete updated.waypoints;
        if (Object.keys(updated).length === 0) {
          delete nextView.edges[edgeId];
        } else {
          nextView.edges[edgeId] = updated;
        }
        if (Object.keys(nextView.edges).length === 0) {
          delete nextView.edges;
        }
      }
      get().dispatchCommand(
        createViewMutationCommand(
          view.id,
          trNow(`重置自动路由 ${edgeId}`, `Reset auto-route ${edgeId}`),
          view,
          nextView,
        ),
      );
    },

    resetAllManualRoutes: () => {
      const state = get();
      const view = state.workspace.views[state.activeViewId];
      if (view === undefined || view.edges === undefined) return;
      const nextView = structuredClone(view);
      if (nextView.edges === undefined) return;
      let changed = false;
      for (const [edgeKey, edgeProj] of Object.entries(nextView.edges)) {
        if (edgeProj.waypoints !== undefined) {
          changed = true;
          const updated: EdgeProjection = { ...edgeProj };
          delete updated.waypoints;
          if (Object.keys(updated).length === 0) {
            delete nextView.edges[edgeKey];
          } else {
            nextView.edges[edgeKey] = updated;
          }
        }
      }
      if (!changed) return;
      if (Object.keys(nextView.edges).length === 0) {
        delete nextView.edges;
      }
      get().dispatchCommand(
        createViewMutationCommand(
          view.id,
          trNow('重置视图全部手动拐点', 'Reset all manual edge waypoints'),
          view,
          nextView,
        ),
      );
    },

    autoLayoutActiveView: (direction = 'auto') => {
      const state = get();
      const view = state.workspace.views[state.activeViewId];
      if (view === undefined) return { movedCount: 0, layerCount: 0, direction: 'LR' };
      const lod = resolveViewLayoutLod(view);
      const result = computeSmartAutoLayout(state.workspace.model, view, {
        direction,
        lod,
        gridSize: state.workspace.config.preferences.gridSize,
        resetWaypoints: true,
      });
      if (result.movedCount > 0 || result.addedCount > 0) {
        // 仅派发 ViewCommand：严格保证只脏标当前 views/*.view.yaml，model/*.yaml 保持 Clean，且支持 Cmd/Ctrl+Z 撤销
        get().dispatchCommand(
          createViewMutationCommand(
            view.id,
            trNow(`自动合理布局（${result.direction}）`, `Auto-layout (${result.direction})`),
            view,
            result.view,
          ),
        );
      }
      return {
        movedCount: result.movedCount,
        layerCount: result.layerCount,
        direction: result.direction,
      };
    },

    createEntityAtPosition: (kind, worldX, worldY, preset) => {
      const state = get();
      const view = state.workspace.views[state.activeViewId];
      if (view === undefined) return null;

      const placement = canPlaceEntityInView(state.workspace.model, view, kind);
      if (!placement.allowed) {
        set({
          lastRuleNotice:
            placement.reason ??
            trNow(
              '当前视图规则不允许新建该类型实体',
              'Current view rules do not allow creating this entity type',
            ),
        });
        return null;
      }
      const autoParentId = placement.autoParentId;
      const grid = state.workspace.config.preferences.gridSize || 20;
      const snappedX = Math.round(worldX / grid) * grid;
      const snappedY = Math.round(worldY / grid) * grid;

      // 在 L1 架构图中：若新建落点位于某个业务域 VisualGroup 框内，自动把新实体归入该业务域并同步落位到其 L2 视图
      let dropDomainId: string | undefined;
      let dropDomainGroup: VisualGroup | undefined;
      if (
        autoParentId === undefined &&
        view.kind === 'architecture' &&
        view.rootEntityId === undefined &&
        kind !== 'domain' &&
        view.visualGroups !== undefined &&
        view.visualGroups.length > 0
      ) {
        const probeX = snappedX + 110;
        const probeY = snappedY + 48;
        let bestArea = Number.POSITIVE_INFINITY;
        for (const grp of view.visualGroups) {
          const hit =
            (snappedX >= grp.x &&
              snappedX <= grp.x + grp.width &&
              snappedY >= grp.y &&
              snappedY <= grp.y + grp.height) ||
            (probeX >= grp.x &&
              probeX <= grp.x + grp.width &&
              probeY >= grp.y &&
              probeY <= grp.y + grp.height);
          if (!hit) continue;
          const domId = resolveVisualGroupLinkedDomainId(
            view,
            grp,
            state.workspace.model.entities,
            state.workspace.views,
            'standard',
          );
          if (domId !== undefined) {
            const area = Math.max(1, grp.width * grp.height);
            if (area < bestArea) {
              bestArea = area;
              dropDomainId = domId;
              dropDomainGroup = grp;
            }
          }
        }
      }
      const effectiveParentId = autoParentId ?? dropDomainId;

      const usedIds = new Set<string>([
        state.workspace.config.id,
        ...Object.keys(state.workspace.model.entities),
        ...Object.keys(state.workspace.model.relations),
        ...Object.keys(state.workspace.model.flows),
        ...Object.keys(state.workspace.views),
      ]);

      const prefixMap: Record<EntityKind, { prefix: string; label: string }> = {
        domain: { prefix: 'dom_', label: 'Domain' },
        gateway: { prefix: 'gw_', label: 'API Gateway' },
        service: { prefix: 'svc_', label: 'Service' },
        component: { prefix: 'cmp_', label: 'Component' },
        database: { prefix: 'db_', label: 'Database' },
        cache: { prefix: 'cache_', label: 'Redis Cache' },
        queue: { prefix: 'mq_', label: 'Message Queue' },
        table: { prefix: 'tbl_', label: 'table' },
        cache_key: { prefix: 'ck_', label: 'Cache Key' },
        event_schema: { prefix: 'evt_', label: 'Event Schema' },
        external: { prefix: 'ext_', label: 'External API' },
      };

      const { prefix, label } = prefixMap[kind];
      let seq = 1;
      let newId = `${prefix}new_${seq}`;
      while (usedIds.has(newId)) {
        seq += 1;
        newId = `${prefix}new_${seq}`;
      }

      let newEntity: Entity;
      switch (kind) {
        case 'table': {
          const rootEnt =
            view.rootEntityId !== undefined
              ? state.workspace.model.entities[view.rootEntityId]
              : undefined;
          const tableParentId =
            autoParentId ?? (rootEnt?.kind === 'database' ? rootEnt.id : undefined);
          const tableName =
            preset?.name !== undefined && preset.name.trim() !== ''
              ? `${preset.name.trim()}_${seq}`
              : `new_table_${seq}`;
          newEntity = {
            id: newId,
            kind: 'table',
            name: tableName,
            ...(tableParentId !== undefined ? { parentId: tableParentId } : {}),
            spec: { schemaName: 'public', tableKind: preset?.tableKind ?? 'entity' },
            members: [
              { id: `col_n${seq}_id`, name: 'id', kind: 'column', dataType: 'uuid', constraints: ['PK'] },
              { id: `col_n${seq}_created_at`, name: 'created_at', kind: 'column', dataType: 'timestamptz', constraints: ['NN'], defaultValue: 'now()' },
            ],
          } satisfies BaseEntity<'table'>;
          break;
        }
        case 'cache_key': {
          const rootEnt =
            view.rootEntityId !== undefined
              ? state.workspace.model.entities[view.rootEntityId]
              : undefined;
          const cacheParentId =
            autoParentId ?? (rootEnt?.kind === 'cache' ? rootEnt.id : undefined);
          const dataStructure: CacheDataStructure = preset?.dataStructure ?? 'hash';
          const keyName =
            preset?.name !== undefined && preset.name.trim() !== ''
              ? `${preset.name.trim()} ${seq}`
              : `${label} ${seq}`;
          const keyPattern =
            preset?.keyPattern !== undefined && preset.keyPattern.trim() !== ''
              ? preset.keyPattern.trim()
              : `app:entity:{id}:${seq}`;
          const ttl = preset?.ttl ?? '30m';
          const cachePattern: CachePattern = preset?.cachePattern ?? 'cache_aside';
          const starterMembers: BaseEntity<'cache_key'>['members'] =
            cachePattern === 'distributed_lock'
              ? [
                  { id: `col_ck${seq}_owner`, name: 'owner_token', kind: 'column', dataType: 'string', constraints: ['PK'] },
                  { id: `col_ck${seq}_lease`, name: 'lease_ms', kind: 'column', dataType: 'int', constraints: ['NN'] },
                ]
              : dataStructure === 'zset'
                ? [
                    { id: `col_ck${seq}_member`, name: 'member_id', kind: 'column', dataType: 'string', constraints: ['PK'] },
                    { id: `col_ck${seq}_score`, name: 'score', kind: 'column', dataType: 'float64', constraints: ['IDX'] },
                  ]
                : dataStructure === 'string'
                  ? [
                      { id: `col_ck${seq}_val`, name: 'value', kind: 'column', dataType: 'json', constraints: ['NN'] },
                    ]
                  : [
                      { id: `col_ck${seq}_id`, name: 'id', kind: 'column', dataType: 'string', constraints: ['PK'] },
                      { id: `col_ck${seq}_status`, name: 'status', kind: 'column', dataType: 'string', constraints: ['NN'] },
                      { id: `col_ck${seq}_updated`, name: 'updated_at', kind: 'column', dataType: 'int64' },
                    ];
          newEntity = {
            id: newId,
            kind: 'cache_key',
            name: keyName,
            ...(cacheParentId !== undefined ? { parentId: cacheParentId } : {}),
            spec: {
              keyPattern,
              dataStructure,
              ttl,
              cachePattern,
              evictionSafe: cachePattern !== 'distributed_lock',
            },
            members: starterMembers,
          } satisfies BaseEntity<'cache_key'>;
          break;
        }
        case 'event_schema': {
          const rootEnt =
            view.rootEntityId !== undefined
              ? state.workspace.model.entities[view.rootEntityId]
              : undefined;
          const mqParentId =
            autoParentId ?? (rootEnt?.kind === 'queue' ? rootEnt.id : undefined);
          const evtName =
            preset?.name !== undefined && preset.name.trim() !== ''
              ? `${preset.name.trim()} ${seq}`
              : `${label} ${seq}`;
          const topicName =
            preset?.topicName !== undefined && preset.topicName.trim() !== ''
              ? preset.topicName.trim()
              : `domain.entity.event_${seq}`;
          const evtSpec: NonNullable<BaseEntity<'event_schema'>['spec']> = {
            topicName,
            format: preset?.format ?? 'json',
            partitionKey: preset?.partitionKey ?? 'aggregate_id',
            idempotencyKey: 'event_id',
            retention: '7d',
          };
          if (preset?.dlqTopic !== undefined && preset.dlqTopic.trim() !== '') {
            evtSpec.dlqTopic = preset.dlqTopic.trim();
          }
          newEntity = {
            id: newId,
            kind: 'event_schema',
            name: evtName,
            ...(mqParentId !== undefined ? { parentId: mqParentId } : {}),
            spec: evtSpec,
            members: [
              { id: `col_ev${seq}_id`, name: 'event_id', kind: 'column', dataType: 'uuid', constraints: ['PK'] },
              { id: `col_ev${seq}_agg`, name: 'aggregate_id', kind: 'column', dataType: 'string', constraints: ['NN', 'IDX'] },
              { id: `col_ev${seq}_ts`, name: 'occurred_at', kind: 'column', dataType: 'timestamptz', constraints: ['NN'] },
            ],
          } satisfies BaseEntity<'event_schema'>;
          break;
        }
        case 'database':
          newEntity = {
            id: newId,
            kind: 'database',
            name: `${label} ${seq}`,
            ...(effectiveParentId !== undefined ? { parentId: effectiveParentId } : {}),
            tech: ['PostgreSQL 16'],
            spec: { engine: 'PostgreSQL 16', topology: 'Multi-AZ' },
          } satisfies BaseEntity<'database'>;
          break;
        case 'cache':
          newEntity = {
            id: newId,
            kind: 'cache',
            name: `${label} ${seq}`,
            ...(effectiveParentId !== undefined ? { parentId: effectiveParentId } : {}),
            tech: ['Redis 7.2'],
            spec: { engine: 'Redis 7.2', topology: 'Cluster', evictionPolicy: 'allkeys-lru' },
          } satisfies BaseEntity<'cache'>;
          break;
        case 'queue':
          newEntity = {
            id: newId,
            kind: 'queue',
            name: `${label} ${seq}`,
            ...(effectiveParentId !== undefined ? { parentId: effectiveParentId } : {}),
            tech: ['Kafka 3.7'],
            spec: { engine: 'Kafka 3.7', deliverySemantics: 'At-least-once', retention: '7d' },
          } satisfies BaseEntity<'queue'>;
          break;
        case 'gateway':
          newEntity = {
            id: newId,
            kind: 'gateway',
            name: `${label} ${seq}`,
            ...(effectiveParentId !== undefined ? { parentId: effectiveParentId } : {}),
            tech: ['Envoy 1.31', 'HTTP/2'],
            spec: { runtime: 'Envoy 1.31', authMode: 'JWT' },
          } satisfies BaseEntity<'gateway'>;
          break;
        case 'external':
          newEntity = {
            id: newId,
            kind: 'external',
            name: `${label} ${seq}`,
            ...(effectiveParentId !== undefined ? { parentId: effectiveParentId } : {}),
            spec: { vendor: 'Third-Party', degradable: true },
          } satisfies BaseEntity<'external'>;
          break;
        case 'component':
          newEntity = {
            id: newId,
            kind: 'component',
            name: preset?.name !== undefined && preset.name.trim() !== '' ? `${preset.name} ${seq}` : `${label} ${seq}`,
            ...(effectiveParentId !== undefined ? { parentId: effectiveParentId } : {}),
            spec: { responsibility: preset?.responsibility ?? 'Core Module' },
          } satisfies BaseEntity<'component'>;
          break;
        case 'domain':
          newEntity = {
            id: newId,
            kind: 'domain',
            name: `${label} ${seq}`,
            spec: { boundaryType: 'business_domain', securityZone: 'internal' },
          } satisfies BaseEntity<'domain'>;
          break;
        case 'service':
        default:
          newEntity = {
            id: newId,
            kind: 'service',
            name: `${label} ${seq}`,
            ...(effectiveParentId !== undefined ? { parentId: effectiveParentId } : {}),
            tech: ['Go 1.23', 'gRPC'],
            spec: { runtime: 'Go 1.23', deployKind: 'Stateless', tier: 'P1' },
          } satisfies BaseEntity<'service'>;
          break;
      }

      const viewLod: LodLevel = view.kind === 'er' ? 'detail' : 'standard';
      const newBounds = measureCardBounds(newEntity, 0, 0, viewLod, false);
      const existingRects = Object.entries(view.nodes).map(([nid, proj]) => {
        const ent = state.workspace.model.entities[nid];
        return ent !== undefined
          ? measureNodeRect(ent, proj, viewLod)
          : { x: proj.x, y: proj.y, width: proj.width ?? 224, height: proj.height ?? 84 };
      });
      const placedPos = findNonOverlappingNodePosition({
        preferredX: snappedX,
        preferredY: snappedY,
        width: newBounds.width,
        height: newBounds.height,
        existingRects,
        gridSize: grid,
      });
      const finalX = placedPos.x;
      const finalY = placedPos.y;

      const nodeProj: NodeProjection = { x: finalX, y: finalY, pinned: true };
      const doOps: PatchOp[] = [
        { target: 'entity', action: 'upsert', id: newId, value: structuredClone(newEntity) },
        { target: 'view_node', action: 'upsert', viewId: view.id, id: newId, value: nodeProj },
      ];
      const undoOps: PatchOp[] = [
        { target: 'view_node', action: 'delete', viewId: view.id, id: newId },
        { target: 'entity', action: 'delete', id: newId },
      ];

      // 若新建于 L1 某个业务域框内，且该域已有 L2 视图，同步原子写入对应 L2 视图节点
      let syncedL2ViewName: string | undefined;
      if (dropDomainId !== undefined) {
        const l2View = Object.values(state.workspace.views).find(
          (v) => v.kind === 'architecture' && v.rootEntityId === dropDomainId,
        );
        if (l2View !== undefined && l2View.id !== view.id && l2View.nodes[newId] === undefined) {
          const existingCoords = Object.values(l2View.nodes);
          let l2X = 140;
          let l2Y = 140;
          if (dropDomainGroup !== undefined) {
            l2X = Math.max(80, Math.round((finalX - dropDomainGroup.x + 120) / grid) * grid);
            l2Y = Math.max(80, Math.round((finalY - dropDomainGroup.y + 120) / grid) * grid);
            // 若目标位置恰好与已有卡片重叠，自动向下微移避让
            while (
              existingCoords.some(
                (n) => Math.abs(n.x - l2X) < 180 && Math.abs(n.y - l2Y) < 88,
              )
            ) {
              l2Y += 120;
            }
          } else if (existingCoords.length > 0) {
            const maxY = Math.max(...existingCoords.map((n) => n.y));
            const minX = Math.min(...existingCoords.map((n) => n.x));
            l2X = Math.round(minX / grid) * grid;
            l2Y = Math.round((maxY + 140) / grid) * grid;
          }
          doOps.push({
            target: 'view_node',
            action: 'upsert',
            viewId: l2View.id,
            id: newId,
            value: { x: l2X, y: l2Y, pinned: true },
          });
          undoOps.unshift({ target: 'view_node', action: 'delete', viewId: l2View.id, id: newId });
          syncedL2ViewName = state.workspace.model.entities[dropDomainId]?.name ?? l2View.name;
        }
      }

      get().dispatchCommand({
        commandId: nextCommandId('model'),
        timestamp: Date.now(),
        track: 'model',
        viewId: view.id,
        label:
          syncedL2ViewName !== undefined
            ? trNow(
                `新建 ${newEntity.name}（归入 ${syncedL2ViewName}）`,
                `Create ${newEntity.name} (in ${syncedL2ViewName})`,
              )
            : trNow(`新建 ${newEntity.name}`, `Create ${newEntity.name}`),
        doOps,
        undoOps,
      });

      set({
        selectedEntityId: newId,
        selectedEntityIds: [newId],
        selectedEdgeId: null,
        ...(syncedL2ViewName !== undefined
          ? {
              lastRuleNotice: trNow(
                `已新建「${newEntity.name}」并自动归入业务域「${syncedL2ViewName}」（已同步至 L2 视图）`,
                `Created "${newEntity.name}" and assigned to domain "${syncedL2ViewName}" (synced to L2 view)`,
              ),
            }
          : {}),
      });
      return newId;
    },

    createModelEntity: (input) => {
      const state = get();
      const { kind } = input;
      const usedIds = new Set<string>([
        ...Object.keys(state.workspace.model.entities),
        ...Object.keys(state.workspace.model.relations),
        ...Object.keys(state.workspace.model.flows),
        ...Object.keys(state.workspace.views),
      ]);

      const prefixMap: Record<EntityKind, { prefix: string; label: string }> = {
        domain: { prefix: 'dom_', label: 'Domain' },
        gateway: { prefix: 'gw_', label: 'API Gateway' },
        service: { prefix: 'svc_', label: 'Service' },
        component: { prefix: 'cmp_', label: 'Component' },
        database: { prefix: 'db_', label: 'Database' },
        cache: { prefix: 'cache_', label: 'Redis Cache' },
        queue: { prefix: 'mq_', label: 'Message Queue' },
        table: { prefix: 'tbl_', label: 'table' },
        cache_key: { prefix: 'ck_', label: 'Cache Key' },
        event_schema: { prefix: 'evt_', label: 'Event Schema' },
        external: { prefix: 'ext_', label: 'External System' },
      };

      const { prefix, label } = prefixMap[kind];
      const trimmedName = input.name?.trim() ?? '';
      const rawSlug = trimmedName
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^_+|_+$/g, '')
        .slice(0, 28);

      let seq = 1;
      let newId = rawSlug !== '' ? `${prefix}${rawSlug}` : `${prefix}new_${seq}`;
      while (usedIds.has(newId)) {
        seq += 1;
        newId = rawSlug !== '' ? `${prefix}${rawSlug}_${seq}` : `${prefix}new_${seq}`;
      }

      const finalName = trimmedName !== '' ? trimmedName : `${label} ${seq}`;
      const validParentId =
        input.parentId !== undefined &&
        input.parentId !== '' &&
        state.workspace.model.entities[input.parentId] !== undefined
          ? input.parentId
          : undefined;

      let newEntity: Entity;
      switch (kind) {
        case 'database':
          newEntity = {
            id: newId,
            kind: 'database',
            name: finalName,
            ...(validParentId !== undefined ? { parentId: validParentId } : {}),
            tech: ['PostgreSQL 16'],
            spec: { engine: 'PostgreSQL 16', topology: 'Multi-AZ' },
          } satisfies BaseEntity<'database'>;
          break;
        case 'cache':
          newEntity = {
            id: newId,
            kind: 'cache',
            name: finalName,
            ...(validParentId !== undefined ? { parentId: validParentId } : {}),
            tech: ['Redis 7.2'],
            spec: { engine: 'Redis 7.2', topology: 'Cluster', evictionPolicy: 'allkeys-lru' },
          } satisfies BaseEntity<'cache'>;
          break;
        case 'queue':
          newEntity = {
            id: newId,
            kind: 'queue',
            name: finalName,
            ...(validParentId !== undefined ? { parentId: validParentId } : {}),
            tech: ['Kafka 3.7'],
            spec: { engine: 'Kafka 3.7', deliverySemantics: 'At-least-once', retention: '7d' },
          } satisfies BaseEntity<'queue'>;
          break;
        case 'gateway':
          newEntity = {
            id: newId,
            kind: 'gateway',
            name: finalName,
            ...(validParentId !== undefined ? { parentId: validParentId } : {}),
            tech: ['Envoy 1.31', 'HTTP/2'],
            spec: { runtime: 'Envoy 1.31', authMode: 'JWT' },
          } satisfies BaseEntity<'gateway'>;
          break;
        case 'external':
          newEntity = {
            id: newId,
            kind: 'external',
            name: finalName,
            ...(validParentId !== undefined ? { parentId: validParentId } : {}),
            tech: ['HTTPS'],
            spec: { vendor: 'Third-Party', degradable: true },
          } satisfies BaseEntity<'external'>;
          break;
        case 'domain':
          newEntity = {
            id: newId,
            kind: 'domain',
            name: finalName,
            spec: { boundaryType: 'business_domain', securityZone: 'internal' },
          } satisfies BaseEntity<'domain'>;
          break;
        case 'component':
          newEntity = {
            id: newId,
            kind: 'component',
            name: finalName,
            ...(validParentId !== undefined ? { parentId: validParentId } : {}),
            spec: { responsibility: trNow('核心处理模块', 'Core Module') },
          } satisfies BaseEntity<'component'>;
          break;
        case 'table':
          newEntity = {
            id: newId,
            kind: 'table',
            name: finalName,
            ...(validParentId !== undefined ? { parentId: validParentId } : {}),
            spec: { schemaName: 'public', tableKind: 'entity' },
            members: [
              { id: `col_${newId}_id`, name: 'id', kind: 'column', dataType: 'uuid', constraints: ['PK'] },
            ],
          } satisfies BaseEntity<'table'>;
          break;
        case 'cache_key':
          newEntity = {
            id: newId,
            kind: 'cache_key',
            name: finalName,
            ...(validParentId !== undefined ? { parentId: validParentId } : {}),
            spec: { keyPattern: `app:${rawSlug || 'key'}:{id}`, dataStructure: 'hash', ttl: '30m', cachePattern: 'cache_aside' },
          } satisfies BaseEntity<'cache_key'>;
          break;
        case 'event_schema':
          newEntity = {
            id: newId,
            kind: 'event_schema',
            name: finalName,
            ...(validParentId !== undefined ? { parentId: validParentId } : {}),
            spec: { topicName: `domain.${rawSlug || 'event'}.created`, format: 'json' },
          } satisfies BaseEntity<'event_schema'>;
          break;
        case 'service':
        default:
          newEntity = {
            id: newId,
            kind: 'service',
            name: finalName,
            ...(validParentId !== undefined ? { parentId: validParentId } : {}),
            tech: ['Go 1.23', 'gRPC'],
            spec: { runtime: 'Go 1.23', deployKind: 'Stateless', tier: 'P1' },
          } satisfies BaseEntity<'service'>;
          break;
      }

      state.dispatchCommand({
        commandId: nextCommandId('model'),
        timestamp: Date.now(),
        track: 'model',
        label: trNow(`新建模型实体 ${finalName}`, `Create model entity ${finalName}`),
        doOps: [{ target: 'entity', action: 'upsert', id: newId, value: structuredClone(newEntity) }],
        undoOps: [{ target: 'entity', action: 'delete', id: newId }],
      });
      return newId;
    },

    createEntityAndConnectFrom: (sourceEntityId, kind, worldX, worldY, preset) => {
      const state = get();
      const sourceEnt = state.workspace.model.entities[sourceEntityId];
      if (sourceEnt === undefined) return null;
      const newId = get().createEntityAtPosition(kind, worldX, worldY, preset);
      if (newId === null) return null;
      get().createRelationBetween(sourceEntityId, newId);
      set({
        selectedEntityId: newId,
        selectedEntityIds: [newId],
        selectedEdgeId: null,
      });
      return newId;
    },

    duplicateEntities: (entityIds) => {
      const state = get();
      const view = state.workspace.views[state.activeViewId];
      if (view === undefined || entityIds.length === 0) return [];

      const usedIds = new Set<string>([
        state.workspace.config.id,
        ...Object.keys(state.workspace.model.entities),
        ...Object.keys(state.workspace.model.relations),
        ...Object.keys(state.workspace.model.flows),
        ...Object.keys(state.workspace.views),
      ]);
      const grid = Math.max(10, state.workspace.config.preferences.gridSize || 20);
      const snap = (v: number): number => Math.round(v / grid) * grid;

      const doOps: PatchOp[] = [];
      const undoOps: PatchOp[] = [];
      const createdIds: string[] = [];

      for (const srcId of entityIds) {
        const srcEnt = state.workspace.model.entities[srcId];
        const srcNode = view.nodes[srcId];
        if (srcEnt === undefined || srcNode === undefined) continue;

        const baseSlug = srcEnt.id.replace(/_\d+$/, '');
        let seq = 2;
        let nextId = `${baseSlug}_${seq}`;
        while (usedIds.has(nextId)) {
          seq += 1;
          nextId = `${baseSlug}_${seq}`;
        }
        usedIds.add(nextId);

        const cloned = structuredClone(srcEnt);
        cloned.id = nextId;
        cloned.name = `${srcEnt.name} Copy`;
        // 避免表字段/成员 ID 与原实体完全冲突（仍保持表内唯一且合法）
        if (cloned.members !== undefined) {
          cloned.members = cloned.members.map((m, idx) => ({
            ...m,
            id: `${m.id}_c${seq}_${idx + 1}`.slice(0, 60),
          }));
        }

        const nextNode: NodeProjection = {
          ...structuredClone(srcNode),
          x: snap(srcNode.x + 40),
          y: snap(srcNode.y + 40),
        };
        doOps.push({ target: 'entity', action: 'upsert', id: nextId, value: cloned });
        doOps.push({ target: 'view_node', action: 'upsert', viewId: view.id, id: nextId, value: nextNode });
        undoOps.unshift({ target: 'view_node', action: 'delete', viewId: view.id, id: nextId });
        undoOps.push({ target: 'entity', action: 'delete', id: nextId });

        createdIds.push(nextId);
      }

      if (createdIds.length === 0) return [];

      get().dispatchCommand({
        commandId: nextCommandId('model'),
        timestamp: Date.now(),
        track: 'model',
        viewId: view.id,
        label: trNow(`复制 ${createdIds.length} 个节点`, `Duplicate ${createdIds.length} nodes`),
        doOps,
        undoOps,
      });

      set({
        selectedEntityIds: createdIds,
        selectedEntityId: createdIds.length === 1 ? (createdIds[0] ?? null) : null,
        selectedEdgeId: null,
      });
      return createdIds;
    },

    alignSelectedEntities: (mode) => {
      const state = get();
      const view = state.workspace.views[state.activeViewId];
      if (view === undefined) return 0;

      const ids = state.selectedEntityIds.filter(
        (id) => view.nodes[id] !== undefined && state.workspace.model.entities[id] !== undefined,
      );
      if (ids.length < 2) return 0;

      const lod: LodLevel = view.kind === 'er' ? 'detail' : 'standard';
      const grid = Math.max(10, state.workspace.config.preferences.gridSize || 20);
      const snap = (v: number): number => Math.round(v / grid) * grid;

      const boxes = ids.map((id) => {
        const node = view.nodes[id]!;
        const ent = state.workspace.model.entities[id]!;
        const measured = measureCardBounds(ent, node.x, node.y, lod, node.collapsed === true);
        const w = node.width ?? measured.width;
        const h = node.height ?? measured.height;
        return { id, x: node.x, y: node.y, width: w, height: h };
      });

      const nextView = structuredClone(view);
      let moved = 0;

      if (mode === 'left') {
        const minX = snap(Math.min(...boxes.map((b) => b.x)));
        for (const b of boxes) {
          if (b.x !== minX) {
            nextView.nodes[b.id]!.x = minX;
            moved += 1;
          }
        }
      } else if (mode === 'right') {
        const maxR = Math.max(...boxes.map((b) => b.x + b.width));
        for (const b of boxes) {
          const nx = snap(maxR - b.width);
          if (b.x !== nx) {
            nextView.nodes[b.id]!.x = nx;
            moved += 1;
          }
        }
      } else if (mode === 'center_x') {
        const minX = Math.min(...boxes.map((b) => b.x));
        const maxR = Math.max(...boxes.map((b) => b.x + b.width));
        const cx = (minX + maxR) / 2;
        for (const b of boxes) {
          const nx = snap(cx - b.width / 2);
          if (b.x !== nx) {
            nextView.nodes[b.id]!.x = nx;
            moved += 1;
          }
        }
      } else if (mode === 'top') {
        const minY = snap(Math.min(...boxes.map((b) => b.y)));
        for (const b of boxes) {
          if (b.y !== minY) {
            nextView.nodes[b.id]!.y = minY;
            moved += 1;
          }
        }
      } else if (mode === 'bottom') {
        const maxB = Math.max(...boxes.map((b) => b.y + b.height));
        for (const b of boxes) {
          const ny = snap(maxB - b.height);
          if (b.y !== ny) {
            nextView.nodes[b.id]!.y = ny;
            moved += 1;
          }
        }
      } else if (mode === 'center_y') {
        const minY = Math.min(...boxes.map((b) => b.y));
        const maxB = Math.max(...boxes.map((b) => b.y + b.height));
        const cy = (minY + maxB) / 2;
        for (const b of boxes) {
          const ny = snap(cy - b.height / 2);
          if (b.y !== ny) {
            nextView.nodes[b.id]!.y = ny;
            moved += 1;
          }
        }
      } else if (mode === 'distribute_h' && boxes.length >= 3) {
        const sorted = [...boxes].sort((a, b) => a.x - b.x);
        const first = sorted[0]!;
        const last = sorted[sorted.length - 1]!;
        const totalWidth = sorted.reduce((acc, b) => acc + b.width, 0);
        const span = last.x + last.width - first.x;
        const gap = Math.max(24, (span - totalWidth) / (sorted.length - 1));
        let cursor = first.x;
        for (const b of sorted) {
          const nx = snap(cursor);
          if (b.x !== nx) {
            nextView.nodes[b.id]!.x = nx;
            moved += 1;
          }
          cursor += b.width + gap;
        }
      } else if (mode === 'distribute_v' && boxes.length >= 3) {
        const sorted = [...boxes].sort((a, b) => a.y - b.y);
        const first = sorted[0]!;
        const last = sorted[sorted.length - 1]!;
        const totalHeight = sorted.reduce((acc, b) => acc + b.height, 0);
        const span = last.y + last.height - first.y;
        const gap = Math.max(24, (span - totalHeight) / (sorted.length - 1));
        let cursor = first.y;
        for (const b of sorted) {
          const ny = snap(cursor);
          if (b.y !== ny) {
            nextView.nodes[b.id]!.y = ny;
            moved += 1;
          }
          cursor += b.height + gap;
        }
      }

      if (moved === 0) return 0;

      // 严格仅派发 ViewCommand：绝不脏标 model/*.yaml
      get().dispatchCommand(
        createViewMutationCommand(
          view.id,
          trNow(`对齐节点 (${mode})`, `Align nodes (${mode})`),
          view,
          nextView,
        ),
      );
      return moved;
    },

    updateVisualGroup: (groupId, updater, label) => {
      const state = get();
      const view = state.workspace.views[state.activeViewId];
      if (view === undefined || view.visualGroups === undefined) return;
      const idx = view.visualGroups.findIndex((g) => g.id === groupId);
      if (idx === -1) return;
      const prevGroup = view.visualGroups[idx]!;
      const nextGroup = updater(structuredClone(prevGroup));
      const nextView = structuredClone(view);
      nextView.visualGroups![idx] = {
        ...nextGroup,
        x: Math.round(nextGroup.x),
        y: Math.round(nextGroup.y),
        width: Math.max(140, Math.round(nextGroup.width)),
        height: Math.max(100, Math.round(nextGroup.height)),
      };
      get().dispatchCommand(
        createViewMutationCommand(
          view.id,
          label ?? trNow(`更新视觉分组 ${nextGroup.title}`, `Update visual group ${nextGroup.title}`),
          view,
          nextView,
        ),
      );

      // 若用户显式修改了「绑定业务域的分组」标题，使用与渲染层完全一致的 resolveVisualGroupLinkedDomainId
      // 同步更新对应业务域实体的 name，彻底杜绝 L1 改名后被旧 domain.name 覆写弹回；
      // 纯视觉分组（非业务域）严格返回 undefined，保持 Model / View 物理隔离，绝不脏标 model/*.yaml
      const prevTitle = prevGroup.title.trim();
      const nextTitle = nextGroup.title.trim();
      const renameLabelRe = /重命名|rename/i;
      const isRenameOp = nextTitle !== prevTitle || (label !== undefined && renameLabelRe.test(label));
      if (nextTitle !== '' && isRenameOp) {
        const lod: LodLevel = view.kind === 'er' ? 'detail' : 'standard';
        const linkedDomainId = resolveVisualGroupLinkedDomainId(
          view,
          prevGroup,
          state.workspace.model.entities,
          state.workspace.views,
          lod,
        );
        if (linkedDomainId !== undefined) {
          const domEnt = get().workspace.model.entities[linkedDomainId];
          if (domEnt !== undefined && domEnt.name !== nextTitle) {
            get().updateEntity(
              linkedDomainId,
              (prev) => ({ ...prev, name: nextTitle }),
              trNow(`同步重命名业务域 ${nextTitle}`, `Sync rename domain ${nextTitle}`),
            );
          }
        }
      }
    },

    moveVisualGroup: (groupId, nextX, nextY, moveContainedNodes = true) => {
      const state = get();
      const view = state.workspace.views[state.activeViewId];
      if (view === undefined || view.visualGroups === undefined) return;
      const idx = view.visualGroups.findIndex((g) => g.id === groupId);
      if (idx === -1) return;
      const prevGroup = view.visualGroups[idx]!;
      const grid = Math.max(10, state.workspace.config.preferences.gridSize || 20);
      const dx = Math.round((nextX - prevGroup.x) / grid) * grid;
      const dy = Math.round((nextY - prevGroup.y) / grid) * grid;
      if (dx === 0 && dy === 0) return;

      const nextView = structuredClone(view);
      nextView.visualGroups![idx]!.x = Math.round(prevGroup.x + dx);
      nextView.visualGroups![idx]!.y = Math.round(prevGroup.y + dy);

      if (moveContainedNodes) {
        const lod: LodLevel = view.kind === 'er' ? 'detail' : 'standard';
        const movedNodeIds = new Set<string>();
        for (const [nid, node] of Object.entries(view.nodes)) {
          const ent = state.workspace.model.entities[nid];
          const bounds =
            ent !== undefined
              ? measureCardBounds(ent, node.x, node.y, lod, node.collapsed === true)
              : { x: node.x, y: node.y, width: node.width ?? 230, height: node.height ?? 100 };
          const cx = node.x + (node.width ?? bounds.width) / 2;
          const cy = node.y + (node.height ?? bounds.height) / 2;
          if (
            cx >= prevGroup.x &&
            cx <= prevGroup.x + prevGroup.width &&
            cy >= prevGroup.y &&
            cy <= prevGroup.y + prevGroup.height
          ) {
            nextView.nodes[nid]!.x = Math.round(node.x + dx);
            nextView.nodes[nid]!.y = Math.round(node.y + dy);
            movedNodeIds.add(nid);
          }
        }
        // 若分组内两端的连线有手动拐点，则同步平移拐点坐标，避免落点后内部折线错位
        if (movedNodeIds.size > 0 && nextView.edges !== undefined) {
          for (const [edgeKey, edgeProj] of Object.entries(nextView.edges)) {
            if (edgeProj.waypoints === undefined || edgeProj.waypoints.length === 0) continue;
            const rel = state.workspace.model.relations[edgeKey];
            let srcId: string | undefined = rel?.source.entityId;
            let tgtId: string | undefined = rel?.target.entityId;
            if (srcId === undefined || tgtId === undefined) {
              const m = /^(?:rollup|consolidated):([^->]+)->([^:]+):/.exec(edgeKey);
              if (m !== null) {
                srcId = m[1];
                tgtId = m[2];
              }
            }
            if (
              srcId !== undefined &&
              tgtId !== undefined &&
              movedNodeIds.has(srcId) &&
              movedNodeIds.has(tgtId)
            ) {
              edgeProj.waypoints = edgeProj.waypoints.map((pt) => ({
                x: Math.round(pt.x + dx),
                y: Math.round(pt.y + dy),
              }));
            }
          }
        }
      }

      get().dispatchCommand(
        createViewMutationCommand(
          view.id,
          trNow(`移动分组 ${prevGroup.title}`, `Move group ${prevGroup.title}`),
          view,
          nextView,
        ),
      );
    },

    deleteVisualGroup: (groupId) => {
      const state = get();
      const view = state.workspace.views[state.activeViewId];
      if (view === undefined || view.visualGroups === undefined) return;
      const target = view.visualGroups.find((g) => g.id === groupId);
      if (target === undefined) return;
      const nextView = structuredClone(view);
      const remaining = (nextView.visualGroups ?? []).filter((g) => g.id !== groupId);
      if (remaining.length > 0) {
        nextView.visualGroups = remaining;
      } else {
        delete nextView.visualGroups;
      }
      get().dispatchCommand(
        createViewMutationCommand(
          view.id,
          trNow(`删除分组 ${target.title}`, `Delete group ${target.title}`),
          view,
          nextView,
        ),
      );
    },

    openOrCreateDomainL2View: (groupId) => {
      const state = get();
      const view = state.workspace.views[state.activeViewId];
      if (view === undefined || view.visualGroups === undefined) return null;
      const grp = view.visualGroups.find((g) => g.id === groupId);
      if (grp === undefined) return null;

      const lod: LodLevel = view.kind === 'er' ? 'detail' : 'standard';
      const containedIds: string[] = [];
      for (const [nid, node] of Object.entries(view.nodes)) {
        const ent = state.workspace.model.entities[nid];
        if (ent === undefined) continue;
        const bounds = measureCardBounds(ent, node.x, node.y, lod, node.collapsed === true);
        const cx = node.x + (node.width ?? bounds.width) / 2;
        const cy = node.y + (node.height ?? bounds.height) / 2;
        if (
          cx >= grp.x &&
          cx <= grp.x + grp.width &&
          cy >= grp.y &&
          cy <= grp.y + grp.height
        ) {
          containedIds.push(nid);
        }
      }

      let domainId: string | undefined;
      for (const cid of containedIds) {
        const pId = state.workspace.model.entities[cid]?.parentId;
        if (pId !== undefined && state.workspace.model.entities[pId]?.kind === 'domain') {
          domainId = pId;
          break;
        }
      }
      if (domainId === undefined) {
        const lowerTitle = grp.title.trim().toLowerCase();
        const nameMatch = Object.values(state.workspace.model.entities).find(
          (e) => e.kind === 'domain' && e.name.trim().toLowerCase() === lowerTitle,
        );
        if (nameMatch !== undefined) {
          domainId = nameMatch.id;
        }
      }

      if (domainId !== undefined) {
        const existingL2 = Object.values(state.workspace.views).find(
          (v) => v.kind === 'architecture' && v.rootEntityId === domainId,
        );
        if (existingL2 !== undefined) {
          get().setActiveView(existingL2.id);
          return existingL2.id;
        }
      }

      const usedIds = new Set<string>([
        state.workspace.config.id,
        ...Object.keys(state.workspace.model.entities),
        ...Object.keys(state.workspace.model.relations),
        ...Object.keys(state.workspace.model.flows),
        ...Object.keys(state.workspace.views),
      ]);

      const doOps: PatchOp[] = [];
      const undoOps: PatchOp[] = [];
      let domainName = grp.title.trim() || 'Domain';

      if (domainId === undefined) {
        let dSeq = 1;
        let candidateDomId = `dom_group_${dSeq}`;
        while (usedIds.has(candidateDomId)) {
          dSeq += 1;
          candidateDomId = `dom_group_${dSeq}`;
        }
        domainId = candidateDomId;
        usedIds.add(domainId);
        const newDomain: BaseEntity<'domain'> = {
          id: domainId,
          kind: 'domain',
          name: domainName,
          summary: trNow(
            `由分组「${domainName}」提升创建的业务域`,
            `Domain promoted from visual group "${domainName}"`,
          ),
          spec: { boundaryType: 'business_domain', securityZone: 'internal' },
        };
        doOps.push({ target: 'entity', action: 'upsert', id: domainId, value: structuredClone(newDomain) });
        for (const cid of containedIds) {
          const prevEnt = state.workspace.model.entities[cid];
          if (prevEnt === undefined || prevEnt.kind === 'domain') continue;
          const nextEnt = structuredClone(prevEnt);
          nextEnt.parentId = domainId;
          doOps.push({ target: 'entity', action: 'upsert', id: cid, value: nextEnt });
          undoOps.push({ target: 'entity', action: 'upsert', id: cid, value: structuredClone(prevEnt) });
        }
        undoOps.push({ target: 'entity', action: 'delete', id: domainId });
      } else {
        domainName = state.workspace.model.entities[domainId]?.name ?? domainName;
      }

      let vSeq = 1;
      let newViewId = `view_l2_${domainId.replace(/^dom_/, '')}`;
      if (usedIds.has(newViewId)) {
        newViewId = `view_l2_custom_${vSeq}`;
        while (usedIds.has(newViewId)) {
          vSeq += 1;
          newViewId = `view_l2_custom_${vSeq}`;
        }
      }

      const l2Nodes: ViewDocument['nodes'] = {};
      const memberIds = Array.from(
        new Set<string>([
          ...containedIds,
          ...Object.values(state.workspace.model.entities)
            .filter((e) => e.parentId === domainId)
            .map((e) => e.id),
        ]),
      );
      memberIds.forEach((mid, idx) => {
        const srcNode = view.nodes[mid];
        if (srcNode !== undefined) {
          l2Nodes[mid] = {
            x: Math.max(100, Math.round(srcNode.x - grp.x + 120)),
            y: Math.max(100, Math.round(srcNode.y - grp.y + 120)),
            pinned: true,
          };
        } else {
          const col = idx % 3;
          const row = Math.floor(idx / 3);
          l2Nodes[mid] = { x: 140 + col * 320, y: 140 + row * 180, pinned: true };
        }
      });

      const l2View: ViewDocument = {
        schemaVersion: SUPPORTED_SCHEMA_VERSION,
        id: newViewId,
        name: domainName,
        kind: 'architecture',
        rootEntityId: domainId,
        autoRollupEdges: true,
        consolidateEdges: true,
        nodes: l2Nodes,
      };

      const hasModelOps = doOps.some((op) => op.target === 'entity');
      doOps.push({ target: 'view', action: 'upsert', id: newViewId, value: structuredClone(l2View) });
      undoOps.unshift({ target: 'view', action: 'delete', id: newViewId });

      get().dispatchCommand({
        commandId: nextCommandId(hasModelOps ? 'model' : 'view'),
        timestamp: Date.now(),
        track: hasModelOps ? 'model' : 'view',
        viewId: newViewId,
        label: trNow(`创建 L2 域架构视图 ${l2View.name}`, `Create L2 domain view ${l2View.name}`),
        doOps,
        undoOps,
      });
      get().setActiveView(newViewId);
      return newViewId;
    },

    spawnDownstreamEntity: (sourceEntityId) => {
      const state = get();
      const view = state.workspace.views[state.activeViewId];
      const sourceEntity = state.workspace.model.entities[sourceEntityId];
      const sourceNode = view?.nodes[sourceEntityId];
      if (view === undefined || sourceEntity === undefined || sourceNode === undefined) {
        return null;
      }

      const usedIds = new Set<string>([
        state.workspace.config.id,
        ...Object.keys(state.workspace.model.entities),
        ...Object.keys(state.workspace.model.relations),
        ...Object.keys(state.workspace.model.flows),
        ...Object.keys(state.workspace.views),
      ]);

      const isEr = view.kind === 'er' || sourceEntity.kind === 'table';
      const prefix = isEr ? 'tbl_draft_' : 'svc_draft_';
      let seq = 1;
      let newEntityId = `${prefix}${seq}`;
      while (usedIds.has(newEntityId)) {
        seq += 1;
        newEntityId = `${prefix}${seq}`;
      }
      usedIds.add(newEntityId);

      let relSeq = seq;
      let newRelId = isEr ? `rel_fk_draft_${relSeq}` : `rel_draft_${relSeq}`;
      while (usedIds.has(newRelId)) {
        relSeq += 1;
        newRelId = isEr ? `rel_fk_draft_${relSeq}` : `rel_draft_${relSeq}`;
      }

      const viewLod: LodLevel = isEr ? 'detail' : 'standard';
      const sourceBounds = measureCardBounds(sourceEntity, sourceNode.x, sourceNode.y, viewLod);
      const preferredX = Math.round(sourceNode.x + (sourceNode.width ?? sourceBounds.width) + 140);
      const preferredY = Math.round(sourceNode.y);
      const existingRects = Object.entries(view.nodes).map(([nid, proj]) => {
        const ent = state.workspace.model.entities[nid];
        return ent !== undefined
          ? measureNodeRect(ent, proj, viewLod)
          : { x: proj.x, y: proj.y, width: proj.width ?? 224, height: proj.height ?? 84 };
      });
      const spawnGrid = state.workspace.config.preferences.gridSize || 20;
      const placedPos = findNonOverlappingNodePosition({
        preferredX,
        preferredY,
        width: isEr ? 288 : 224,
        height: isEr ? 120 : 84,
        existingRects,
        gridSize: spawnGrid,
      });
      const targetX = placedPos.x;
      const targetY = placedPos.y;

      const newEntity: Entity = isEr
        ? ({
            id: newEntityId,
            kind: 'table',
            name: `draft_table_${seq}`,
            ...(sourceEntity.parentId !== undefined ? { parentId: sourceEntity.parentId } : {}),
            spec: { schemaName: 'public', tableKind: 'entity' },
            members: [
              { id: `col_d${seq}_id`, name: 'id', kind: 'column', dataType: 'uuid', constraints: ['PK'] },
              {
                id: `col_d${seq}_ref_id`,
                name: `${sourceEntity.name}_id`,
                kind: 'column',
                dataType: 'uuid',
                constraints: ['FK', 'NN'],
              },
            ],
          } satisfies BaseEntity<'table'>)
        : ({
            id: newEntityId,
            kind: 'service',
            name: `Draft Service ${seq}`,
            ...(sourceEntity.parentId !== undefined ? { parentId: sourceEntity.parentId } : {}),
            summary: trNow(
              `由 ${sourceEntity.name} 通过 Tab 快速派生的下游服务`,
              `Downstream service spawned via Tab from ${sourceEntity.name}`,
            ),
            tech: ['Go 1.23', 'gRPC'],
            spec: { runtime: 'Go 1.23', deployKind: 'Stateless', tier: 'P1' },
          } satisfies BaseEntity<'service'>);

      const newRelation: Relation = isEr
        ? {
            id: newRelId,
            kind: 'foreign_key',
            source: { entityId: newEntityId, memberId: `col_d${seq}_ref_id` },
            target: {
              entityId: sourceEntityId,
              ...(sourceEntity.members?.[0] !== undefined
                ? { memberId: sourceEntity.members[0].id }
                : {}),
            },
            cardinality: 'N:1',
          }
        : {
            id: newRelId,
            kind: 'sync',
            source: { entityId: sourceEntityId },
            target: { entityId: newEntityId },
            protocol: 'gRPC',
            label: trNow('调用下游', 'Call downstream'),
          };

      const nextNode: NodeProjection = { x: targetX, y: targetY, pinned: true };

      const envelope: CommandEnvelope = {
        commandId: nextCommandId('model'),
        timestamp: Date.now(),
        track: 'model',
        viewId: view.id,
        label: trNow(`Tab 派生下游 ${newEntity.name}`, `Spawn downstream ${newEntity.name}`),
        doOps: [
          { target: 'entity', action: 'upsert', id: newEntityId, value: structuredClone(newEntity) },
          { target: 'relation', action: 'upsert', id: newRelId, value: structuredClone(newRelation) },
          { target: 'view_node', action: 'upsert', viewId: view.id, id: newEntityId, value: nextNode },
        ],
        undoOps: [
          { target: 'view_node', action: 'delete', viewId: view.id, id: newEntityId },
          { target: 'relation', action: 'delete', id: newRelId },
          { target: 'entity', action: 'delete', id: newEntityId },
        ],
      };

      get().dispatchCommand(envelope);
      set({
        selectedEntityId: newEntityId,
        selectedEntityIds: [newEntityId],
        selectedEdgeId: null,
      });
      return newEntityId;
    },

    groupSelectedEntities: (mode) => {
      const state = get();
      const view = state.workspace.views[state.activeViewId];
      if (view === undefined) return false;
      const ids = state.selectedEntityIds.filter(
        (id) => view.nodes[id] !== undefined && state.workspace.model.entities[id] !== undefined,
      );
      if (ids.length < 2) return false;

      let minX = Number.POSITIVE_INFINITY;
      let minY = Number.POSITIVE_INFINITY;
      let maxX = Number.NEGATIVE_INFINITY;
      let maxY = Number.NEGATIVE_INFINITY;

      for (const id of ids) {
        const node = view.nodes[id];
        const ent = state.workspace.model.entities[id];
        if (node === undefined || ent === undefined) continue;
        const b = measureCardBounds(ent, node.x, node.y, 'standard', node.collapsed === true);
        const w = node.width ?? b.width;
        const h = node.height ?? b.height;
        if (node.x < minX) minX = node.x;
        if (node.y < minY) minY = node.y;
        if (node.x + w > maxX) maxX = node.x + w;
        if (node.y + h > maxY) maxY = node.y + h;
      }

      if (!Number.isFinite(minX)) return false;

      const pad = 32;
      const targetX = Math.round(minX - pad);
      const targetY = Math.round(minY - pad);
      const targetW = Math.round(maxX - minX + pad * 2);
      const targetH = Math.round(maxY - minY + pad * 2);

      // 防止对同一批选中节点重复叠放完全重合的分组框
      const existingDuplicate = (view.visualGroups ?? []).find(
        (g) =>
          Math.abs(g.x - targetX) <= 6 &&
          Math.abs(g.y - targetY) <= 6 &&
          Math.abs(g.width - targetW) <= 12 &&
          Math.abs(g.height - targetH) <= 12,
      );
      if (existingDuplicate !== undefined) {
        set({
          lastRuleNotice: trNow(
            `所选节点已存在分组框「${existingDuplicate.title}」，无需重复创建`,
            `Selected nodes already have group frame "${existingDuplicate.title}"`,
          ),
        });
        get().clearSelection();
        return false;
      }

      const existingGroupIds = new Set((view.visualGroups ?? []).map((g) => g.id));
      let gSeq = 1;
      let groupId = `vg_group_${gSeq}`;
      while (existingGroupIds.has(groupId)) {
        gSeq += 1;
        groupId = `vg_group_${gSeq}`;
      }

      const newGroup: VisualGroup = {
        id: groupId,
        title: mode === 'domain' ? `Domain ${gSeq}` : `Group ${gSeq}`,
        x: targetX,
        y: targetY,
        width: targetW,
        height: targetH,
        tone: mode === 'domain' ? 'violet' : 'emerald',
      };

      const nextView = structuredClone(view);
      nextView.visualGroups = [...(nextView.visualGroups ?? []), newGroup];

      if (mode === 'visual_group') {
        get().dispatchCommand(
          createViewMutationCommand(
            view.id,
            trNow(`框选生成视觉分组 ${newGroup.title}`, `Create visual group ${newGroup.title}`),
            view,
            nextView,
          ),
        );
        get().clearSelection();
        return true;
      }

      // 语义 Domain 模式：同时创建 domain 实体并设置选中实体的 parentId
      const usedIds = new Set<string>([
        state.workspace.config.id,
        ...Object.keys(state.workspace.model.entities),
        ...Object.keys(state.workspace.model.relations),
        ...Object.keys(state.workspace.model.flows),
        ...Object.keys(state.workspace.views),
      ]);
      let dSeq = 1;
      let domainId = `dom_group_${dSeq}`;
      while (usedIds.has(domainId)) {
        dSeq += 1;
        domainId = `dom_group_${dSeq}`;
      }

      const newDomain: BaseEntity<'domain'> = {
        id: domainId,
        kind: 'domain',
        name: `Domain ${dSeq}`,
        summary: trNow(
          `由 ${ids.length} 个选中实体聚合创建的业务域`,
          `Domain created from ${ids.length} selected entities`,
        ),
        spec: { boundaryType: 'business_domain', securityZone: 'internal' },
      };

      const doOps: PatchOp[] = [
        { target: 'entity', action: 'upsert', id: domainId, value: structuredClone(newDomain) },
      ];
      const undoOps: PatchOp[] = [];

      for (const id of ids) {
        const prevEnt = state.workspace.model.entities[id];
        if (prevEnt === undefined) continue;
        const nextEnt = structuredClone(prevEnt);
        nextEnt.parentId = domainId;
        doOps.push({ target: 'entity', action: 'upsert', id, value: nextEnt });
        undoOps.push({ target: 'entity', action: 'upsert', id, value: structuredClone(prevEnt) });
      }

      // 同步自动创建该业务域的 L2 下钻视图（保留所选实体相对排布，不强切当前画布，立即显示在视图树「架构」下）
      let l2ViewId = `view_l2_${domainId.replace(/^dom_/, '')}`;
      let l2Seq = 1;
      while (usedIds.has(l2ViewId)) {
        l2Seq += 1;
        l2ViewId = `view_l2_${domainId.replace(/^dom_/, '')}_${l2Seq}`;
      }
      const l2Nodes: ViewDocument['nodes'] = {};
      for (const id of ids) {
        const origNode = view.nodes[id];
        if (origNode !== undefined) {
          l2Nodes[id] = {
            x: Math.round(origNode.x - (minX - pad) + 120),
            y: Math.round(origNode.y - (minY - pad) + 120),
            pinned: true,
          };
        }
      }
      const l2View: ViewDocument = {
        schemaVersion: SUPPORTED_SCHEMA_VERSION,
        id: l2ViewId,
        name: newDomain.name,
        kind: 'architecture',
        rootEntityId: domainId,
        autoRollupEdges: true,
        consolidateEdges: true,
        nodes: l2Nodes,
      };

      doOps.push({
        target: 'view_group',
        action: 'upsert',
        viewId: view.id,
        id: newGroup.id,
        value: structuredClone(newGroup),
      });
      doOps.push({ target: 'view', action: 'upsert', id: l2ViewId, value: structuredClone(l2View) });
      undoOps.push({ target: 'view', action: 'delete', id: l2ViewId });
      undoOps.push({
        target: 'view_group',
        action: 'delete',
        viewId: view.id,
        id: newGroup.id,
      });
      undoOps.push({ target: 'entity', action: 'delete', id: domainId });

      get().dispatchCommand({
        commandId: nextCommandId('model'),
        timestamp: Date.now(),
        track: 'model',
        viewId: view.id,
        label: trNow(
          `创建语义 Domain ${newDomain.name} 及 L2 视图`,
          `Create semantic Domain ${newDomain.name} & L2 view`,
        ),
        doOps,
        undoOps,
      });
      get().clearSelection();
      return true;
    },

    assignEntitiesToDomain: (entityIds, targetDomainId) => {
      const state = get();
      if (targetDomainId !== null) {
        const targetDom = state.workspace.model.entities[targetDomainId];
        if (targetDom === undefined || targetDom.kind !== 'domain') return 0;
      }

      const uniqueIds = Array.from(new Set(entityIds)).filter((id) => {
        const ent = state.workspace.model.entities[id];
        if (ent === undefined || ent.kind === 'domain') return false;
        const nextParent = targetDomainId ?? undefined;
        return ent.parentId !== nextParent;
      });
      if (uniqueIds.length === 0) return 0;

      const allViews = Object.values(state.workspace.views);
      const findDomainL2View = (domId: string): ViewDocument | undefined =>
        allViews.find((v) => v.kind === 'architecture' && v.rootEntityId === domId);

      const targetL2View = targetDomainId !== null ? findDomainL2View(targetDomainId) : undefined;
      const grid = state.workspace.config.preferences.gridSize || 20;
      const placedCoords =
        targetL2View !== undefined ? Object.values(targetL2View.nodes).map((n) => ({ x: n.x, y: n.y })) : [];

      const doOps: PatchOp[] = [];
      const undoOps: PatchOp[] = [];

      for (const eid of uniqueIds) {
        const prevEnt = state.workspace.model.entities[eid]!;
        const prevParentId = prevEnt.parentId;
        const nextEnt = structuredClone(prevEnt);
        if (targetDomainId !== null) {
          nextEnt.parentId = targetDomainId;
        } else {
          delete nextEnt.parentId;
        }
        doOps.push({ target: 'entity', action: 'upsert', id: eid, value: nextEnt });
        undoOps.push({ target: 'entity', action: 'upsert', id: eid, value: structuredClone(prevEnt) });

        // 若此前属于其他业务域且存在该域的 L2 视图，同步从旧 L2 视图移除节点
        if (
          prevParentId !== undefined &&
          prevParentId !== targetDomainId &&
          state.workspace.model.entities[prevParentId]?.kind === 'domain'
        ) {
          const oldL2View = findDomainL2View(prevParentId);
          const oldNode = oldL2View?.nodes[eid];
          if (oldL2View !== undefined && oldNode !== undefined) {
            doOps.push({ target: 'view_node', action: 'delete', viewId: oldL2View.id, id: eid });
            undoOps.push({
              target: 'view_node',
              action: 'upsert',
              viewId: oldL2View.id,
              id: eid,
              value: structuredClone(oldNode),
            });
          }
        }

        // 若目标业务域已有 L2 视图且节点尚未入图，自动计算非重叠位置同步写入 L2 视图
        if (targetL2View !== undefined && targetL2View.nodes[eid] === undefined) {
          let nx = 140;
          let ny = 140;
          if (placedCoords.length > 0) {
            const minX = Math.min(...placedCoords.map((p) => p.x));
            const maxY = Math.max(...placedCoords.map((p) => p.y));
            nx = Math.round(minX / grid) * grid;
            ny = Math.round((maxY + 130) / grid) * grid;
          }
          placedCoords.push({ x: nx, y: ny });
          doOps.push({
            target: 'view_node',
            action: 'upsert',
            viewId: targetL2View.id,
            id: eid,
            value: { x: nx, y: ny, pinned: true },
          });
          undoOps.push({ target: 'view_node', action: 'delete', viewId: targetL2View.id, id: eid });
        }
      }

      const targetDomName =
        targetDomainId !== null
          ? (state.workspace.model.entities[targetDomainId]?.name ?? targetDomainId)
          : null;
      const firstEntName = state.workspace.model.entities[uniqueIds[0]!]?.name ?? uniqueIds[0]!;
      const subject =
        uniqueIds.length === 1
          ? trNow(`「${firstEntName}」`, `"${firstEntName}"`)
          : trNow(`${uniqueIds.length} 个实体`, `${uniqueIds.length} entities`);
      const label =
        targetDomName !== null
          ? trNow(
              `将 ${subject} 归入业务域「${targetDomName}」`,
              `Assign ${subject} to domain "${targetDomName}"`,
            )
          : trNow(`将 ${subject} 移出业务域`, `Remove ${subject} from domain`);

      get().dispatchCommand({
        commandId: nextCommandId('model'),
        timestamp: Date.now(),
        track: 'model',
        viewId: state.activeViewId,
        label,
        doOps,
        undoOps,
      });

      set({
        lastRuleNotice:
          targetDomName !== null
            ? targetL2View !== undefined
              ? trNow(
                  `已将 ${subject} 归入业务域「${targetDomName}」并同步至 L2 视图`,
                  `Assigned ${subject} to domain "${targetDomName}" and synced to L2 view`,
                )
              : trNow(
                  `已将 ${subject} 归入业务域「${targetDomName}」`,
                  `Assigned ${subject} to domain "${targetDomName}"`,
                )
            : trNow(
                `已将 ${subject} 移出当前业务域`,
                `Removed ${subject} from current domain`,
              ),
      });
      return uniqueIds.length;
    },

    dispatchCommand: (envelope) => {
      const state = get();
      const nextWorkspace = dispatcher.dispatch(state.workspace, envelope);
      const report = validateWorkspace(
        nextWorkspace,
        buildValidateOptions(state.rawEntityFileSource),
      );
      set({
        workspace: nextWorkspace,
        validationReport: report,
        history: dispatcher.getSnapshot(state.activeViewId),
      });
      schedulePersist();
    },

    updateEntity: (entityId, updater, label) => {
      const state = get();
      const prev = state.workspace.model.entities[entityId];
      if (prev === undefined) return;
      const next = updater(structuredClone(prev));
      const envelope = createEntityMutationCommand(
        entityId,
        label ?? trNow(`更新实体 ${prev.name}`, `Update entity ${prev.name}`),
        prev,
        next,
      );
      envelope.mergeKey = `ent:${entityId}`;
      get().dispatchCommand(envelope);
    },

    batchUpdateEntities: (entityIds, updater, label) => {
      const state = get();
      const uniqueIds = Array.from(new Set(entityIds));
      const doOps: PatchOp[] = [];
      const undoOps: PatchOp[] = [];

      for (const entityId of uniqueIds) {
        const prev = state.workspace.model.entities[entityId];
        if (prev === undefined) continue;
        const next = updater(structuredClone(prev));
        if (next === null) continue;
        doOps.push({ target: 'entity', action: 'upsert', id: entityId, value: next });
        undoOps.push({
          target: 'entity',
          action: 'upsert',
          id: entityId,
          value: structuredClone(prev),
        });
      }

      if (doOps.length === 0) return 0;
      get().dispatchCommand({
        commandId: nextCommandId('model'),
        timestamp: Date.now(),
        track: 'model',
        label,
        doOps,
        undoOps,
      });
      return doOps.length;
    },

    updateActiveView: (updater, label) => {
      const state = get();
      const prev = state.workspace.views[state.activeViewId];
      if (prev === undefined) return;
      const next = updater(structuredClone(prev));
      const envelope = createViewMutationCommand(prev.id, label, prev, next);
      get().dispatchCommand(envelope);
    },

    setActiveViewDisplayMode: (mode) => {
      const state = get();
      const prev = state.workspace.views[state.activeViewId];
      if (prev === undefined) {
        return { changed: false, autoLaidOut: false, restored: false };
      }
      const currentMode: ViewDisplayMode = prev.displayMode ?? 'standard';
      if (currentMode === mode) {
        return { changed: false, autoLaidOut: false, restored: false };
      }
      const meta = getViewDisplayModeMeta(prev.kind, mode);
      const switched = switchViewDisplayMode(state.workspace.model, prev, mode, {
        gridSize: state.workspace.config.preferences.gridSize,
      });
      const envelope = createViewMutationCommand(
        prev.id,
        trNow(
          `切换视图显示模式为「${meta.label}」`,
          `Switch view display mode to "${meta.label}"`,
        ),
        prev,
        switched.view,
      );
      get().dispatchCommand(envelope);
      return {
        changed: true,
        autoLaidOut: switched.autoLaidOut,
        restored: switched.restored,
      };
    },

    setNodeLodOverride: (entityId, override) => {
      const state = get();
      const prev = state.workspace.views[state.activeViewId];
      if (prev === undefined) return;
      const prevNode = prev.nodes[entityId];
      if (prevNode === undefined) return;
      const currentOverride: NodeLodOverride = prevNode.lodOverride ?? 'auto';
      if (currentOverride === override) return;
      const label =
        override === 'detail'
          ? trNow('单卡片展开为完整模式', 'Expand card to Detail mode')
          : override === 'compact'
            ? trNow('单卡片收起为精简模式', 'Collapse card to Compact mode')
            : trNow('单卡片恢复跟随视图模式', 'Reset card to follow view mode');
      get().updateActiveView((draft) => {
        const node = draft.nodes[entityId];
        if (node === undefined) return draft;
        if (override === 'auto') {
          delete node.lodOverride;
        } else {
          node.lodOverride = override;
        }
        return draft;
      }, label);
    },

    updateViewStyle: (patch) => {
      const label =
        patch === null
          ? trNow('重置当前视图外观样式', 'Reset active view visual style')
          : trNow('调整当前视图外观样式', 'Update active view visual style');
      get().updateActiveView((draft) => {
        if (patch === null) {
          delete draft.style;
          return draft;
        }
        const merged: ViewVisualStyle = { ...(draft.style ?? {}) };
        if ('preset' in patch) {
          if (patch.preset === undefined) delete merged.preset;
          else merged.preset = patch.preset;
        }
        if ('edgeLabelStyle' in patch) {
          if (patch.edgeLabelStyle === undefined) delete merged.edgeLabelStyle;
          else merged.edgeLabelStyle = patch.edgeLabelStyle;
        }
        if ('showColumnBands' in patch) {
          if (patch.showColumnBands === undefined) delete merged.showColumnBands;
          else merged.showColumnBands = patch.showColumnBands;
        }
        if ('cornerRadius' in patch) {
          if (patch.cornerRadius === undefined || !Number.isFinite(patch.cornerRadius)) {
            delete merged.cornerRadius;
          } else {
            merged.cornerRadius = Math.max(0, Math.min(24, Math.round(patch.cornerRadius)));
          }
        }
        if (Object.keys(merged).length === 0) {
          delete draft.style;
        } else {
          draft.style = merged;
        }
        return draft;
      }, label);
    },

    updateNodeStyle: (entityIds, patch) => {
      const uniqueIds = Array.from(new Set(entityIds));
      if (uniqueIds.length === 0) return;
      const label =
        patch === null
          ? trNow('重置节点自定义外观', 'Reset node custom appearance')
          : trNow('自定义节点外观样式', 'Customize node appearance');
      get().updateActiveView((draft) => {
        for (const id of uniqueIds) {
          const node = draft.nodes[id];
          if (node === undefined) continue;
          if (patch === null) {
            delete node.style;
            continue;
          }
          const merged: NodeVisualStyle = { ...(node.style ?? {}) };
          if ('tone' in patch) {
            if (patch.tone === undefined || patch.tone === 'default') delete merged.tone;
            else merged.tone = patch.tone;
          }
          if ('fillColor' in patch) {
            const v = patch.fillColor?.trim();
            if (v === undefined || v === '') delete merged.fillColor;
            else merged.fillColor = v;
          }
          if ('strokeColor' in patch) {
            const v = patch.strokeColor?.trim();
            if (v === undefined || v === '') delete merged.strokeColor;
            else merged.strokeColor = v;
          }
          if ('cornerRadius' in patch) {
            if (patch.cornerRadius === undefined || !Number.isFinite(patch.cornerRadius)) {
              delete merged.cornerRadius;
            } else {
              merged.cornerRadius = Math.max(0, Math.min(28, Math.round(patch.cornerRadius)));
            }
          }
          if (Object.keys(merged).length === 0) {
            delete node.style;
          } else {
            node.style = merged;
          }
        }
        return draft;
      }, label);
    },

    updateEdgeStyle: (edgeId, patch) => {
      const label =
        patch === null
          ? trNow('重置连线自定义外观', 'Reset edge custom appearance')
          : trNow('自定义连线外观样式', 'Customize edge appearance');
      get().updateActiveView((draft) => {
        const edges = draft.edges ?? {};
        const existing = edges[edgeId];
        if (patch === null) {
          if (existing === undefined) return draft;
          delete existing.style;
          if (
            (existing.waypoints === undefined || existing.waypoints.length === 0) &&
            existing.sourceAnchor === undefined &&
            existing.targetAnchor === undefined &&
            existing.labelRatio === undefined &&
            existing.hidden === undefined
          ) {
            delete edges[edgeId];
            if (Object.keys(edges).length === 0) {
              delete draft.edges;
            }
          }
          return draft;
        }
        const targetEdge: EdgeProjection = existing ?? {};
        const merged: EdgeVisualStyle = { ...(targetEdge.style ?? {}) };
        if ('labelStyle' in patch) {
          if (patch.labelStyle === undefined) delete merged.labelStyle;
          else merged.labelStyle = patch.labelStyle;
        }
        if ('strokeStyle' in patch) {
          if (patch.strokeStyle === undefined) delete merged.strokeStyle;
          else merged.strokeStyle = patch.strokeStyle;
        }
        if ('color' in patch) {
          const v = patch.color?.trim();
          if (v === undefined || v === '') delete merged.color;
          else merged.color = v;
        }
        if ('strokeWidth' in patch) {
          if (patch.strokeWidth === undefined || !Number.isFinite(patch.strokeWidth)) {
            delete merged.strokeWidth;
          } else {
            merged.strokeWidth = Math.max(1, Math.min(6, Math.round(patch.strokeWidth * 2) / 2));
          }
        }
        if (Object.keys(merged).length === 0) {
          delete targetEdge.style;
        } else {
          targetEdge.style = merged;
        }
        edges[edgeId] = targetEdge;
        draft.edges = edges;
        return draft;
      }, label);
    },

    undo: () => {
      const state = get();
      const { workspace: nextWorkspace, undone } = dispatcher.undo(
        state.workspace,
        state.activeViewId,
      );
      if (undone === null) return;
      set({
        workspace: nextWorkspace,
        validationReport: validateWorkspace(
          nextWorkspace,
          buildValidateOptions(state.rawEntityFileSource),
        ),
        history: dispatcher.getSnapshot(state.activeViewId),
      });
      schedulePersist();
    },

    redo: () => {
      const state = get();
      const { workspace: nextWorkspace, redone } = dispatcher.redo(
        state.workspace,
        state.activeViewId,
      );
      if (redone === null) return;
      set({
        workspace: nextWorkspace,
        validationReport: validateWorkspace(
          nextWorkspace,
          buildValidateOptions(state.rawEntityFileSource),
        ),
        history: dispatcher.getSnapshot(state.activeViewId),
      });
      schedulePersist();
    },

    selectEntity: (entityId, options) => {
      set((state) => {
        const nextInspectorOpen =
          entityId === null
            ? false
            : options?.openInspector !== undefined
              ? options.openInspector
              : state.inspectorOpen;
        return {
          selectedEntityId: entityId,
          selectedEntityIds: entityId !== null ? [entityId] : [],
          selectedEdgeId: null,
          inspectorOpen: nextInspectorOpen,
          flowEditorOpen: nextInspectorOpen ? false : state.flowEditorOpen,
          flowRecordingMode: nextInspectorOpen ? false : state.flowRecordingMode,
        };
      });
    },

    toggleEntitySelection: (entityId) => {
      set((state) => {
        const exists = state.selectedEntityIds.includes(entityId);
        const next = exists
          ? state.selectedEntityIds.filter((id) => id !== entityId)
          : [...state.selectedEntityIds, entityId];
        return {
          selectedEntityIds: next,
          selectedEntityId: next.length === 1 ? (next[0] ?? null) : null,
          selectedEdgeId: null,
          inspectorOpen: next.length === 1 ? state.inspectorOpen : false,
        };
      });
    },

    setSelectedEntityIds: (entityIds) => {
      set((state) => ({
        selectedEntityIds: entityIds,
        selectedEntityId: entityIds.length === 1 ? (entityIds[0] ?? null) : null,
        selectedEdgeId: null,
        inspectorOpen: entityIds.length === 1 ? state.inspectorOpen : false,
      }));
    },

    selectEdge: (edgeId, options) => {
      set((state) => {
        const nextInspectorOpen =
          edgeId === null
            ? false
            : options?.openInspector !== undefined
              ? options.openInspector
              : state.inspectorOpen;
        return {
          selectedEdgeId: edgeId,
          selectedEntityId: null,
          selectedEntityIds: [],
          inspectorOpen: nextInspectorOpen,
          flowEditorOpen: nextInspectorOpen ? false : state.flowEditorOpen,
          flowRecordingMode: nextInspectorOpen ? false : state.flowRecordingMode,
        };
      });
    },

    openInspector: () => {
      set((state) => {
        if (state.selectedEntityId === null && state.selectedEdgeId === null) {
          return {};
        }
        return {
          inspectorOpen: true,
          flowEditorOpen: false,
          flowRecordingMode: false,
        };
      });
    },

    closeInspector: () => {
      set({ inspectorOpen: false });
    },

    clearSelection: () => {
      set({
        selectedEntityId: null,
        selectedEntityIds: [],
        selectedEdgeId: null,
        inspectorOpen: false,
      });
    },

    toggleChannel: (channel) => {
      set((state) => {
        const exists = state.enabledChannels.includes(channel);
        const next = exists
          ? state.enabledChannels.filter((c) => c !== channel)
          : [...state.enabledChannels, channel];
        return { enabledChannels: next };
      });
    },

    toggleConsolidateEdges: () => {
      set((state) => {
        const activeView = state.workspace.views[state.activeViewId];
        const currentEffective =
          state.consolidateEdgesOverride ?? (activeView?.consolidateEdges !== false);
        return { consolidateEdgesOverride: !currentEffective };
      });
    },

    setActiveFlow: (flowId) => {
      set((state) => ({
        activeFlowId: flowId,
        activeFlowStepOrder: null,
        egoFocus: flowId !== null ? null : state.egoFocus,
        impactFocus: flowId !== null ? null : state.impactFocus,
        flowEditorOpen: flowId === null ? false : state.flowEditorOpen,
        flowRecordingMode: flowId === null ? false : state.flowRecordingMode,
        sequencePreviewMode: flowId === null ? false : state.sequencePreviewMode,
      }));
    },

    setActiveEnvOverlay: (envId) => {
      set({
        activeEnvOverlayId: envId,
      });
    },

    toggleDomainSummaryMode: () => {
      set((state) => ({ domainSummaryMode: !state.domainSummaryMode }));
    },

    toggleMinimap: () => {
      set((state) => ({ minimapOpen: !state.minimapOpen }));
    },

    setCanvasToolMode: (mode) => {
      set({ canvasToolMode: mode });
    },

    setFreehandColor: (color) => {
      set({ freehandColor: color });
    },

    setFreehandStrokeWidth: (width) => {
      const clamped = Math.max(1, Math.min(16, width));
      set({ freehandStrokeWidth: clamped });
    },

    addFreehandStroke: (viewId, stroke) => {
      set((state) => ({
        freehandStrokesByView: {
          ...state.freehandStrokesByView,
          [viewId]: [...(state.freehandStrokesByView[viewId] ?? []), stroke],
        },
      }));
    },

    undoFreehandStroke: (viewId) => {
      set((state) => {
        const list = state.freehandStrokesByView[viewId];
        if (list === undefined || list.length === 0) return state;
        return {
          freehandStrokesByView: {
            ...state.freehandStrokesByView,
            [viewId]: list.slice(0, -1),
          },
        };
      });
    },

    clearFreehandStrokes: (viewId) => {
      set((state) => {
        if ((state.freehandStrokesByView[viewId]?.length ?? 0) === 0) return state;
        const next = { ...state.freehandStrokesByView };
        delete next[viewId];
        return { freehandStrokesByView: next };
      });
    },

    setSequenceParticipantPickerOpen: (open) => {
      set({ sequenceParticipantPickerOpen: open });
    },

    triggerSequenceQuickStep: () => {
      set((state) => ({ sequenceQuickStepNonce: state.sequenceQuickStepNonce + 1 }));
    },

    triggerSequenceSaveView: () => {
      set((state) => ({ sequenceSaveViewNonce: state.sequenceSaveViewNonce + 1 }));
    },

    setActiveFlowStepOrder: (order) => {
      set({ activeFlowStepOrder: order });
    },

    stepActiveFlow: (direction) => {
      const state = get();
      let targetFlowId = state.activeFlowId;
      if (targetFlowId === null) {
        const activeView = state.workspace.views[state.activeViewId];
        if (activeView?.kind === 'flow') {
          if (
            activeView.defaultFlowId !== undefined &&
            state.workspace.model.flows[activeView.defaultFlowId] !== undefined
          ) {
            targetFlowId = activeView.defaultFlowId;
          } else {
            const firstFlow = Object.values(state.workspace.model.flows).sort((a, b) =>
              a.name.localeCompare(b.name),
            )[0];
            targetFlowId = firstFlow?.id ?? null;
          }
        }
      }
      if (targetFlowId === null) return;
      const flow = state.workspace.model.flows[targetFlowId];
      if (flow === undefined || flow.steps.length === 0) return;

      const uniqueOrders = Array.from(new Set(flow.steps.map((s) => s.order))).sort(
        (a, b) => a - b,
      );
      if (uniqueOrders.length === 0) return;

      const current = state.activeFlowStepOrder;
      if (current === null) {
        set({
          activeFlowStepOrder:
            direction === 1
              ? (uniqueOrders[0] ?? null)
              : (uniqueOrders[uniqueOrders.length - 1] ?? null),
        });
        return;
      }

      const idx = uniqueOrders.indexOf(current);
      if (idx < 0) {
        set({ activeFlowStepOrder: uniqueOrders[0] ?? null });
        return;
      }

      const nextIdx = idx + direction;
      if (nextIdx < 0 || nextIdx >= uniqueOrders.length) {
        set({ activeFlowStepOrder: null });
        return;
      }
      set({ activeFlowStepOrder: uniqueOrders[nextIdx] ?? null });
    },

    setEgoFocus: (focus) => {
      set({
        egoFocus: focus,
        impactFocus: focus !== null ? null : get().impactFocus,
        activeFlowId: focus !== null ? null : get().activeFlowId,
        activeFlowStepOrder: focus !== null ? null : get().activeFlowStepOrder,
      });
    },

    setImpactFocus: (focus) => {
      set({
        impactFocus: focus,
        egoFocus: focus !== null ? null : get().egoFocus,
        activeFlowId: focus !== null ? null : get().activeFlowId,
        activeFlowStepOrder: focus !== null ? null : get().activeFlowStepOrder,
        activeAdrHighlightId: focus !== null ? null : get().activeAdrHighlightId,
      });
    },

    toggleDrawerTab: (tab) => {
      set((state) => {
        if (state.drawerOpen && state.drawerTab === tab) {
          return { drawerOpen: false };
        }
        return { drawerOpen: true, drawerTab: tab };
      });
    },

    openDrawer: (tab) => {
      set((state) => ({
        drawerOpen: true,
        drawerTab: tab ?? state.drawerTab,
      }));
    },

    closeDrawer: () => {
      set({ drawerOpen: false });
    },

    setDrawerHeight: (height) => {
      const clamped = Math.max(180, Math.min(520, Math.round(height)));
      set({ drawerHeight: clamped });
    },

    setInspectorWidth: (width) => {
      const maxAllowed =
        typeof window !== 'undefined'
          ? Math.max(360, Math.min(680, Math.round(window.innerWidth * 0.56)))
          : 680;
      const clamped = Math.max(320, Math.min(maxAllowed, Math.round(width)));
      try {
        if (typeof window !== 'undefined') {
          window.localStorage.setItem('arch-workbench-inspector-width', String(clamped));
        }
      } catch {
        // ignore storage errors
      }
      set({ inspectorWidth: clamped });
    },

    ...createImportAndStagingActions(set, get, { dispatcher, buildValidateOptions }),

    ...createPreferencesActions(set, get, { syncDocumentTheme, schedulePersist }),

    flushPendingPersistIfNeeded: async () => {
      // 仅在存在尚未落盘的防抖队列时冲刷，避免页面失焦/隐藏或首页停留时无谓反序列化与校验
      if (persistTimer === null && persistInFlight === null) {
        return { ok: true };
      }
      if (persistTimer === null && persistInFlight !== null) {
        return await persistInFlight;
      }
      return await get().flushPersistNow();
    },

    flushPersistNow: async () => {
      cancelScheduledPersist();
      // Single-flight 串行锁：避免并发 writeWorkspace 互相竞态覆盖
      if (persistInFlight !== null) {
        persistPendingFollowup = true;
        return await persistInFlight;
      }

      const runOnce = async (): Promise<PersistResult> => {
        const state = get();
        const adapter =
          state.storageMode === 'native' && state.nativeFs !== null
            ? state.nativeFs
            : state.vfs;
        const snapshotWorkspace = state.workspace;
        const snapshotProjectId = state.activeProjectId;
        const snapshotStorageMode = state.storageMode;
        try {
          const result = await adapter.writeWorkspace(
            snapshotWorkspace,
            buildValidateOptions(state.rawEntityFileSource),
          );
          const statuses = await adapter.getFileStatuses();
          const gitBranch =
            snapshotStorageMode === 'native' && state.nativeFs !== null
              ? state.nativeFs.getCachedGitStatus().branch
              : null;
          if (snapshotStorageMode === 'virtual' && snapshotProjectId !== null) {
            saveSandboxWorkspaceFiles(
              snapshotProjectId,
              result.serialized ?? serializeWorkspace(snapshotWorkspace),
            );
          }
          const metrics = extractWorkspaceMetrics(snapshotWorkspace);
          // 在 await 之后重新读取最新 projects，避免覆盖并发发生的新建/重命名项目变更
          const latestProjects = get().projects;
          const updatedProjects =
            snapshotProjectId !== null
              ? sortProjectSummaries(
                  latestProjects.map((p) =>
                    p.id === snapshotProjectId
                      ? {
                          ...p,
                          ...metrics,
                          gitBranch,
                          lastOpenedAt: Date.now(),
                        }
                      : p,
                  ),
                )
              : latestProjects;
          if (snapshotProjectId !== null) {
            saveProjectRegistry(updatedProjects);
          }
          // 仅在仍处于同一挂载适配器时更新界面状态，避免切换项目后写脏新项目状态
          const cur = get();
          if (
            (snapshotStorageMode === 'native' && cur.nativeFs === adapter) ||
            (snapshotStorageMode === 'virtual' && cur.vfs === adapter)
          ) {
            set({
              fileStatuses: statuses,
              validationReport: result.report,
              gitBranch,
              projects: updatedProjects,
              lastPersistError: null,
            });
          } else {
            set({ projects: updatedProjects });
          }
          return { ok: true };
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          if (err instanceof HardValidationError) {
            set({
              validationReport: err.report,
              lastPersistError: message,
            });
          } else {
            set({
              lastPersistError: message,
            });
          }
          return { ok: false, error: message };
        }
      };

      const loop: Promise<PersistResult> = (async () => {
        let result: PersistResult = { ok: true };
        do {
          persistPendingFollowup = false;
          result = await runOnce();
        } while (persistPendingFollowup);
        return result;
      })();

      persistInFlight = loop;
      try {
        return await loop;
      } finally {
        if (persistInFlight === loop) {
          persistInFlight = null;
        }
      }
    },

    resetVfsBaseline: async () => {
      const state = get();
      const adapter = state.storageMode === 'native' && state.nativeFs !== null
        ? state.nativeFs
        : state.vfs;
      await adapter.resetBaseline();
      const statuses = await adapter.getFileStatuses();
      set({ fileStatuses: statuses });
    },

    mountNativeWorkspace: async (rootDir, transport) => {
      const mountId = ++mountRequestSeq;
      const isStale = (): boolean => mountId !== mountRequestSeq;
      // 切换工作区前先冲刷待持久化防抖队列，防止最后一次编辑静默丢失
      if (persistTimer !== null) {
        await get().flushPersistNow();
      }
      if (isStale()) return false;
      cancelPendingExternalReload();
      const prevNative = get().nativeFs;
      prevNative?.dispose();

      const adapter = new NativeFsAdapter(transport);
      let opened: Awaited<ReturnType<NativeFsAdapter['openWorkspace']>>;
      let statuses: Awaited<ReturnType<NativeFsAdapter['getFileStatuses']>>;
      let initialStagingRaw: string | null;
      try {
        opened = await adapter.openWorkspace(rootDir);
        if (isStale()) {
          adapter.dispose();
          return false;
        }
        statuses = await adapter.getFileStatuses();
        if (isStale()) {
          adapter.dispose();
          return false;
        }
        initialStagingRaw = await adapter.readFile(WORKSPACE_FILE_PATHS.STAGING_CANDIDATES);
        if (isStale()) {
          adapter.dispose();
          return false;
        }
      } catch (err) {
        adapter.dispose();
        throw err;
      }
      const initialStaging =
        initialStagingRaw !== null ? parseStagingDocument(initialStagingRaw) : null;

      // 监听外部磁盘热重载：100ms 防抖 + 版本令牌防乱序 + 校验 adapter 归属 + 清空过期 Undo 栈 + 清理悬空选中态
      let pendingExternalPaths = new Set<string>();
      adapter.onExternalChange((changedPath) => {
        if (get().nativeFs !== adapter) return;
        if (changedPath.trim() !== '') {
          pendingExternalPaths.add(changedPath.trim());
        }
        cancelScheduledPersist();
        if (externalReloadTimer !== null) {
          clearTimeout(externalReloadTimer);
        }
        const token = ++externalReloadToken;
        externalReloadTimer = setTimeout(() => {
          externalReloadTimer = null;
          const changedList = Array.from(pendingExternalPaths);
          pendingExternalPaths = new Set<string>();
          void (async () => {
            if (token !== externalReloadToken || get().nativeFs !== adapter) return;
            const paths = await adapter.listFiles();
            const files: Record<string, string> = {};
            for (const p of paths) {
              const content = await adapter.readFile(p);
              if (content !== null) {
                files[p] = content;
              }
            }
            if (token !== externalReloadToken || get().nativeFs !== adapter) return;
            const parsed = deserializeWorkspaceWithDiagnostics(files);
            const report = validateWorkspace(parsed.workspace, {
              rawEntityFileSource: parsed.rawEntityFileSource,
              extraDiagnostics: parsed.diagnostics,
            });
            const nextStatuses = await adapter.getFileStatuses();
            if (token !== externalReloadToken || get().nativeFs !== adapter) return;
            const stagingRaw = files[WORKSPACE_FILE_PATHS.STAGING_CANDIDATES];
            const cur = get();
            const curActiveViewId = cur.activeViewId;
            const nextActiveViewId =
              parsed.workspace.views[curActiveViewId] !== undefined
                ? curActiveViewId
                : parsed.workspace.views[parsed.workspace.config.defaultViewId] !== undefined
                  ? parsed.workspace.config.defaultViewId
                  : (Object.keys(parsed.workspace.views)[0] ?? curActiveViewId);

            // 外部磁盘已变更：清空旧 Undo/Redo 历史栈，防止按 Cmd+Z 用旧内存快照覆盖外部修改
            dispatcher.clear();
            const nextSelectedEntityId =
              cur.selectedEntityId !== null &&
              parsed.workspace.model.entities[cur.selectedEntityId] !== undefined
                ? cur.selectedEntityId
                : null;
            const nextSelectedEntityIds = cur.selectedEntityIds.filter(
              (id) => parsed.workspace.model.entities[id] !== undefined,
            );
            const nextActiveFlowId =
              cur.activeFlowId !== null &&
              parsed.workspace.model.flows[cur.activeFlowId] !== undefined
                ? cur.activeFlowId
                : null;

            const notifyMode = cur.appPreferences.aiExternalReloadNotify;
            const reloadMsg =
              changedList.length === 1 && changedList[0] !== undefined
                ? trNow(
                    `外部同步：已热重载 ${changedList[0]}`,
                    `External sync: hot-reloaded ${changedList[0]}`,
                  )
                : changedList.length > 1
                  ? trNow(
                      `外部同步：已热重载 ${changedList[0]} 等 ${changedList.length} 个文件`,
                      `External sync: hot-reloaded ${changedList[0]} and ${changedList.length - 1} more files`,
                    )
                  : trNow(
                      '外部同步：已热重载工作区变更',
                      'External sync: hot-reloaded workspace changes',
                    );

            set({
              workspace: parsed.workspace,
              activeViewId: nextActiveViewId,
              rawEntityFileSource: parsed.rawEntityFileSource,
              validationReport: report,
              stagingDoc: stagingRaw !== undefined ? parseStagingDocument(stagingRaw) : null,
              fileStatuses: nextStatuses,
              gitBranch: adapter.getCachedGitStatus().branch,
              history: dispatcher.getSnapshot(nextActiveViewId),
              selectedEntityId: nextSelectedEntityId,
              selectedEntityIds: nextSelectedEntityIds,
              selectedEdgeId: null,
              activeFlowId: nextActiveFlowId,
              ...(notifyMode !== 'silent'
                ? { lastExternalReloadNotice: { at: Date.now(), message: reloadMsg } }
                : {}),
            });
            if (notifyMode === 'toast') {
              get().showExportToast({ type: 'ok', message: reloadMsg });
            }
          })();
        }, 100);
      });

      const defaultViewId =
        opened.workspace.views[opened.workspace.config.defaultViewId] !== undefined
          ? opened.workspace.config.defaultViewId
          : (Object.keys(opened.workspace.views)[0] ?? get().activeViewId);

      const resolvedDir = adapter.getRootDir() ?? rootDir;
      const dirKey = normalizeDirKey(resolvedDir);
      const metrics = extractWorkspaceMetrics(opened.workspace);
      const now = Date.now();
      const prevProjects = get().projects;
      const existing = prevProjects.find(
        (p) => p.kind === 'local' && p.rootDir !== undefined && normalizeDirKey(p.rootDir) === dirKey,
      );
      const projectId =
        existing?.id ?? `proj_local_${now.toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
      const entry: ProjectEntry = existing !== undefined
        ? {
            ...existing,
            name: opened.workspace.config.name || existing.name,
            rootDir: resolvedDir,
            ...metrics,
            gitBranch: opened.gitStatus.branch,
            lastOpenedAt: now,
          }
        : {
            id: projectId,
            name: opened.workspace.config.name || resolvedDir.split(/[\\/]/).pop() || 'Local Workspace',
            kind: 'local',
            rootDir: resolvedDir,
            pinned: false,
            archived: false,
            tags: ['local'],
            ...metrics,
            gitBranch: opened.gitStatus.branch,
            lastOpenedAt: now,
            createdAt: now,
          };
      if (opened.workspace.config.description !== undefined && existing?.description === undefined) {
        entry.description = opened.workspace.config.description;
      }

      const nextProjects = sortProjectSummaries([
        entry,
        ...prevProjects.filter((p) => p.id !== projectId),
      ]);
      if (isStale()) {
        adapter.dispose();
        return false;
      }
      saveProjectRegistry(nextProjects);

      dispatcher.clear();
      set({
        storageMode: 'native',
        nativeRootDir: resolvedDir,
        nativeFs: adapter,
        workspace: opened.workspace,
        activeViewId: defaultViewId,
        rawEntityFileSource: opened.rawEntityFileSource,
        validationReport: opened.report,
        fileStatuses: statuses,
        gitBranch: opened.gitStatus.branch,
        history: dispatcher.getSnapshot(defaultViewId),
        projects: nextProjects,
        activeProjectId: projectId,
        selectedEntityId: null,
        selectedEntityIds: [],
        selectedEdgeId: null,
        activeFlowId: null,
        activeFlowStepOrder: null,
        egoFocus: null,
        impactFocus: null,
        visualDiff: createDefaultVisualDiffState(),
        versionHistory: { ...DEFAULT_VERSION_HISTORY_STATE },
        driftReport: null,
        stagingDoc: initialStaging,
        lastPersistError: null,
      });
      return true;
    },

    pickAndOpenLocalWorkspace: async () => {
      if (!isTauriDesktopRuntime()) {
        return {
          ok: false,
          message: trNow(
            '当前为浏览器虚拟工作区模式；请使用桌面端打开本地 .arch/ 仓库目录。',
            'Running in browser virtual workspace mode; use the desktop app to open local .arch/ repositories.',
          ),
        };
      }
      const transport = new TauriNativeFsTransport();
      const pickedDir = await transport.pickDirectory();
      if (pickedDir === null) {
        return { ok: false, message: trNow('已取消选择目录', 'Directory selection cancelled') };
      }

      try {
        await get().mountNativeWorkspace(pickedDir, transport);
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        if (detail.includes('ERR_NO_ARCH_WORKSPACE')) {
          let discoveredWorkspaces: Array<{
            archDir: string;
            repoRoot: string;
            relativePath: string;
            name: string;
          }> = [];
          try {
            discoveredWorkspaces = await transport.discoverWorkspaces(pickedDir);
          } catch {
            discoveredWorkspaces = [];
          }
          set({
            workspaceOpenPrompt: {
              kind: 'missing_arch',
              rootDir: pickedDir,
              detail: detail.replace(/^ERR_NO_ARCH_WORKSPACE:\s*/, ''),
              ...(discoveredWorkspaces.length > 0 ? { discoveredWorkspaces } : {}),
            },
          });
          return {
            ok: false,
            message:
              discoveredWorkspaces.length > 0
                ? trNow(
                    `根目录无 .arch/，在子目录中发现了 ${discoveredWorkspaces.length} 个工作区，请选择目标子工作区`,
                    `No .arch/ in root; found ${discoveredWorkspaces.length} workspaces in subdirectories. Please select one.`,
                  )
                : trNow(
                    `未在所选目录找到 .arch/ 工作区：${pickedDir}`,
                    `No .arch/ workspace found in selected directory: ${pickedDir}`,
                  ),
          };
        }
        set({
          workspaceOpenPrompt: {
            kind: 'open_error',
            rootDir: pickedDir,
            detail,
          },
        });
        return {
          ok: false,
          message: trNow(
            `打开本地工作区失败：${detail}`,
            `Failed to open local workspace: ${detail}`,
          ),
        };
      }

      try {
        localStorage.setItem('arch_workbench_last_dir', pickedDir);
      } catch {
        // ignore storage quota errors
      }
      set({ appRoute: 'workspace', workspaceOpenPrompt: null });
      return {
        ok: true,
        message: trNow(`已挂载本地工作区：${pickedDir}`, `Mounted local workspace: ${pickedDir}`),
      };
    },

    openDiscoveredWorkspace: async (repoRoot) => {
      if (!isTauriDesktopRuntime()) {
        return {
          ok: false,
          message: trNow(
            '仅桌面端支持打开本地工作区',
            'Opening local workspaces is only supported in the desktop app',
          ),
        };
      }
      const transport = new TauriNativeFsTransport();
      try {
        await get().mountNativeWorkspace(repoRoot, transport);
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        set({
          workspaceOpenPrompt: {
            kind: 'open_error',
            rootDir: repoRoot,
            detail,
          },
        });
        return {
          ok: false,
          message: trNow(
            `打开子工作区失败：${detail}`,
            `Failed to open sub-workspace: ${detail}`,
          ),
        };
      }
      try {
        localStorage.setItem('arch_workbench_last_dir', repoRoot);
      } catch {
        // ignore storage quota errors
      }
      set({ appRoute: 'workspace', workspaceOpenPrompt: null });
      return {
        ok: true,
        message: trNow(`已挂载子工作区：${repoRoot}`, `Mounted sub-workspace: ${repoRoot}`),
      };
    },

    dismissWorkspaceOpenPrompt: () => {
      set({ workspaceOpenPrompt: null });
    },

    confirmInitPendingWorkspace: async () => {
      const prompt = get().workspaceOpenPrompt;
      if (prompt === null || prompt.kind !== 'missing_arch') {
        return {
          ok: false,
          message: trNow('当前没有待初始化的目录', 'No directory pending initialization'),
        };
      }
      if (!isTauriDesktopRuntime()) {
        set({ workspaceOpenPrompt: null });
        return {
          ok: false,
          message: trNow(
            '仅桌面端支持初始化本地 .arch/ 工作区',
            'Initializing local .arch/ workspaces is only supported in the desktop app',
          ),
        };
      }
      const targetDir = prompt.rootDir;
      try {
        const transport = new TauriNativeFsTransport();
        await transport.initWorkspace(targetDir);
        await get().mountNativeWorkspace(targetDir, transport);
        try {
          localStorage.setItem('arch_workbench_last_dir', targetDir);
        } catch {
          // ignore storage quota errors
        }
        set({ appRoute: 'workspace', workspaceOpenPrompt: null });
        return {
          ok: true,
          message: trNow(
            `已初始化并挂载工作区：${targetDir}`,
            `Initialized and mounted workspace: ${targetDir}`,
          ),
        };
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        set({
          workspaceOpenPrompt: {
            kind: 'open_error',
            rootDir: targetDir,
            detail,
          },
        });
        return {
          ok: false,
          message: trNow(
            `初始化工作区失败：${detail}`,
            `Failed to initialize workspace: ${detail}`,
          ),
        };
      }
    },

    ...createProjectsHubActions(set, get, {
      dispatcher,
      hasPendingPersist: () => persistTimer !== null,
      bumpMountRequestSeq: () => {
        ++mountRequestSeq;
      },
      cancelPendingExternalReload,
      buildValidateOptions,
      getDefaultViewport,
      schedulePersist,
    }),

    ...createGovernanceActions(set, get),
    ...createVersioningActions(set, get, dispatcher),
  };
});
