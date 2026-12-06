import { create } from 'zustand';
import {
  DEFAULT_ROUTER_OPTIONS,
  LOD_THRESHOLDS,
  WORKSPACE_FILE_PATHS,
} from '../core/schema/constants';
import {
  createWorkspaceFromTemplate,
  sortProjectSummaries,
  type ProjectTemplateId,
} from '../core/schema/projectTemplates';
import { createSeedWorkspace } from '../core/schema/seedWorkspace';
import { BUILTIN_ARCHITECTURE_RULE_PRESETS } from '../core/engine/fitnessRules';
import {
  getViewDisplayModeMeta,
  resolveViewLayoutLod,
} from '../core/engine/utils/cardMetrics';
import { serializeWorkspace } from '../core/engine/serializer';
import {
  findFlowForEndpoint,
  generateEndpointFlowDraft,
} from '../core/engine/sequenceLayout';
import { canPlaceEntityInView, evaluateRelationRule } from '../core/engine/viewRules';
import {
  loadAppPreferences,
  resolveEffectiveTheme,
  type AppPreferences,
  type ThemePreference,
} from '../utils/appPreferences';
import {
  createDefaultDemoProjectEntry,
  deleteSandboxWorkspaceFiles,
  extractWorkspaceMetrics,
  loadProjectRegistry,
  loadSandboxWorkspaceFiles,
  normalizeDirKey,
  saveProjectRegistry,
  saveSandboxWorkspaceFiles,
  type ProjectEntry,
} from '../utils/projectRegistry';
import type {
  ArchitectureDecisionRecord,
  ArchitectureRule,
  BaseEntity,
  CacheDataStructure,
  CachePattern,
  DataModelKind,
  EdgeProjection,
  EndpointRef,
  Entity,
  EntityKind,
  EnvironmentOverlay,
  EventFormat,
  Flow,
  FlowStep,
  LodLevel,
  NodeLodOverride,
  NodeProjection,
  Point,
  Relation,
  RelationKind,
  RouterOptions,
  ValidationReport,
  ViewDocument,
  ViewDisplayMode,
  ViewKind,
  ViewportState,
  VisualGroup,
  WorkspaceState,
} from '../core/schema/types';
import { resolveVisualGroupLinkedDomainId } from '../components/canvas/canvasHelpers';
import { ID_PATTERN, SUPPORTED_SCHEMA_VERSION } from '../core/schema/constants';
import type { UpdateCheckResult, UpdateDownloadProgress } from '../utils/updateChecker';
import {
  isTauriDesktopRuntime,
  TauriNativeFsTransport,
} from '../utils/tauriBridge';
import { measureCardBounds } from '../core/engine/router';
import {
  findNonOverlappingNodePosition,
  measureNodeRect,
} from '../core/engine/utils/cardMetrics';
import {
  applyCandidateDecisions,
  collectRepoAssets,
  parseStagingDocument,
  scanAssetsToStaging,
  serializeStagingDocument,
  type ApplyCandidateDecisionsResult,
  type CandidateDecisionInput,
  type RepoAssetInput,
  type RepoScanResult,
  type StagingDocument,
} from '../core/engine/staging';
import {
  computeSmartAutoLayout,
  switchViewDisplayMode,
  type LayoutDirection,
  type SmartLayoutDirection,
} from '../core/engine/autoLayout';
import {
  detectArchitectureDrift,
  importApiContractToEntity,
  importDockerComposeToWorkspace,
  type ApiContractImportResult,
  type ArchitectureDriftReport,
  type ComposeImportResult,
  type DriftCheckInput,
} from '../core/engine/assetImport';
import type { ImpactDirection } from '../core/engine/impactAnalysis';
import {
  syncSqlDdlToWorkspace,
  type DdlSyncResult,
} from '../core/engine/ddlSync';
import {
  healWorkspace,
  validateWorkspace,
  type HealResult,
  type ValidateOptions,
} from '../core/engine/validator';
import type { FileStatus } from '../core/storage/adapter';
import {
  NativeFsAdapter,
  type NativeFsTransport,
} from '../core/storage/nativeFs';
import { HardValidationError, VirtualFsAdapter } from '../core/storage/virtualFs';
import { deserializeWorkspaceWithDiagnostics } from '../core/engine/serializer';
import {
  CommandDispatcher,
  createEntityMutationCommand,
  createViewMutationCommand,
  nextCommandId,
  type CommandEnvelope,
  type CommandHistorySnapshot,
  type PatchOp,
} from './commandBus';
import { computeVisibleCanvasRect } from '../components/canvas/canvasHelpers';
import { createPreferencesActions } from './slices/preferencesSlice';
import {
  createVersioningActions,
  DEFAULT_VERSION_HISTORY_STATE,
  DEFAULT_VISUAL_DIFF_STATE,
  type ArchitectureVersionEntry,
  type VersionHistoryState,
  type VisualDiffState,
} from './slices/versioningSlice';

export type { ArchitectureVersionEntry, VersionHistoryState, VisualDiffState };

export type ThemeMode = 'dark' | 'light';
export type StyleMode = 'engineering' | 'sketch';
export type CanvasToolMode = 'select' | 'connect' | 'draw';
export interface FreehandStroke {
  id: string;
  color: string;
  width: number;
  points: Point[];
}
export type DrawerTab = 'yaml' | 'sql' | 'assets' | 'lint';
export type LeftNavTab = 'views' | 'palette' | 'entities' | 'flows' | 'adrs' | 'versions';
export type AlignMode =
  | 'left'
  | 'center_x'
  | 'right'
  | 'top'
  | 'center_y'
  | 'bottom'
  | 'distribute_h'
  | 'distribute_v';
export type AppRoute = 'home' | 'workspace';
export type SettingsTabId =
  | 'appearance'
  | 'canvas'
  | 'workspace'
  | 'ai'
  | 'mcp'
  | 'shortcuts'
  | 'about';
export type ExportModalTabId = 'image' | 'doc' | 'batch';

export interface ExportToastNotice {
  type: 'ok' | 'err';
  message: string;
  savedPath?: string;
}
export type UpdateCheckStatus =
  | 'idle'
  | 'checking'
  | 'up_to_date'
  | 'available'
  | 'downloading'
  | 'error';

export type WorkspaceOpenPromptState =
  | {
      kind: 'missing_arch';
      rootDir: string;
      detail: string;
      discoveredWorkspaces?: Array<{
        archDir: string;
        repoRoot: string;
        relativePath: string;
        name: string;
      }>;
    }
  | {
      kind: 'open_error';
      rootDir: string;
      detail: string;
    };

export interface ImpactFocusState {
  entityId: string;
  maxDepth: 1 | 2 | 3;
  direction: ImpactDirection;
}

export interface EntityCreationPreset {
  name?: string;
  responsibility?: string;
  tableKind?: 'entity' | 'junction' | 'log' | 'partitioned';
  keyPattern?: string;
  dataStructure?: CacheDataStructure;
  ttl?: string;
  cachePattern?: CachePattern;
  topicName?: string;
  format?: EventFormat;
  partitionKey?: string;
  dlqTopic?: string;
}

export interface DragTransientState {
  entityId: string;
  /** 多选整体拖拽时的全部移动实体 ID（缺省时退化为单节点 [entityId]） */
  entityIds?: string[];
  dx: number;
  dy: number;
}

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

let persistTimer: ReturnType<typeof setTimeout> | null = null;
let persistInFlight: Promise<PersistResult> | null = null;
let persistPendingFollowup = false;
let externalReloadTimer: ReturnType<typeof setTimeout> | null = null;
let externalReloadToken = 0;
/** 本地工作区挂载序号：后发起的挂载会作废先发起者，避免旧请求在 await 之后覆盖新状态 */
let mountRequestSeq = 0;
/** 打开项目序号：沙盒项目打开流程在 await 边界检查是否被更新的请求取代 */
let openProjectRequestSeq = 0;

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

export interface PersistResult {
  ok: boolean;
  error?: string;
}

export interface WorkspaceStoreState {
  // 导航与多项目管理（Projects Hub）
  appRoute: AppRoute;
  projects: ProjectEntry[];
  activeProjectId: string | null;

  // 核心状态
  workspace: WorkspaceState;
  activeViewId: string;
  storageMode: 'virtual' | 'native';
  nativeRootDir: string | null;
  vfs: VirtualFsAdapter;
  nativeFs: NativeFsAdapter | null;
  gitBranch: string | null;
  fileStatuses: FileStatus[];
  validationReport: ValidationReport;
  driftReport: ArchitectureDriftReport | null;
  stagingDoc: StagingDocument | null;
  rawEntityFileSource: Record<string, 'entities.yaml' | 'schemas.yaml'> | undefined;
  lastPersistError: string | null;
  history: CommandHistorySnapshot;

  // 瞬态视口（绝对不写入 views/*.view.yaml）
  viewports: Record<string, ViewportState>;
  dragTransient: DragTransientState | null;
  lockedEntityIds: string[];

  // 选中态（绝不触发路由重算；画布单击仅选中，双击或显式触发才展开右侧检查器）
  selectedEntityId: string | null;
  selectedEntityIds: string[];
  selectedEdgeId: string | null;
  inspectorOpen: boolean;
  /** 右侧详情抽屉宽度（纯瞬态 UI 偏好，可拖拽调整，绝不写盘） */
  inspectorWidth: number;

  // 降维控制
  enabledChannels: RelationKind[];
  consolidateEdgesOverride: boolean | null;
  activeFlowId: string | null;
  activeFlowStepOrder: number | null;
  activeEnvOverlayId: string | null;
  domainSummaryMode: boolean;
  minimapOpen: boolean;
  egoFocus: { entityId: string; hops: 1 | 2 } | null;
  impactFocus: ImpactFocusState | null;
  /** v0.15 画布内 Git / 基线可视化架构 Diff（纯瞬态审阅层，绝不写盘） */
  visualDiff: VisualDiffState;
  /** v0.15 内置架构版本管理（Git .arch/ 隔离提交 / 本地快照、版本回退与画布对比） */
  versionHistory: VersionHistoryState;

  // 底部“源码与同步”抽屉（默认收起，收起态仅 28px）
  drawerOpen: boolean;
  drawerTab: DrawerTab;
  drawerHeight: number;

  // 左侧常驻极窄导航栏（44px）对应的侧滑面板（默认收起，绝不写盘）
  leftNavOpen: boolean;
  leftNavTab: LeftNavTab;
  editingAdrId: string | null;
  pendingAdrLinkEntityId: string | null;
  activeAdrHighlightId: string | null;

  // Flow 业务链路编排悬浮面板、画布录制态与瞬态时序预览态（绝不写盘）
  flowEditorOpen: boolean;
  flowRecordingMode: boolean;
  sequencePreviewMode: boolean;
  /** 从架构/数据视图跳转至时序视图前的来源视图 ID（纯瞬态导航记忆，绝不写盘） */
  lastArchViewIdBeforeSequence: string | null;
  sequenceParticipantPickerOpen: boolean;
  sequenceQuickStepNonce: number;
  sequenceSaveViewNonce: number;
  /** 跨视图实体放置/连线规则阻断时的瞬态提示文案（绝不写盘） */
  lastRuleNotice: string | null;

  // 视觉外观与模式
  theme: ThemeMode;
  styleMode: StyleMode;
  zenMode: boolean;
  /** 画布交互模式与纯瞬态推演草图层（仅存内存，绝不写盘或污染 YAML） */
  canvasToolMode: CanvasToolMode;
  freehandColor: string;
  freehandStrokeWidth: number;
  freehandStrokesByView: Record<string, FreehandStroke[]>;
  routerOptions: RouterOptions;
  appPreferences: AppPreferences;
  /** 桌面端系统推荐的默认工作空间根目录（如 ~/Documents/ArchWorkbench） */
  recommendedWorkspaceRoot: string | null;
  commandPaletteOpen: boolean;
  /** 时序图是否展示业务域泳道（默认 false，纯瞬态画布状态，绝不写盘；供时序画布与导出所见即所得共享） */
  sequenceShowDomainLanes: boolean;
  mcpConfigOpen: boolean;
  settingsOpen: boolean;
  settingsTab: SettingsTabId;
  overlayManagerOpen: boolean;
  exportModalOpen: boolean;
  exportModalTab: ExportModalTabId;
  exportToast: ExportToastNotice | null;
  lastExternalReloadNotice: { at: number; message: string } | null;
  routingXRayEnabled: boolean;

  // 软件更新状态
  updateCheckStatus: UpdateCheckStatus;
  updateInfo: UpdateCheckResult | null;
  updateError: string | null;
  updateDownloadProgress: UpdateDownloadProgress | null;

  // 打开本地目录缺失 .arch/ 确认或解析失败弹窗（严禁静默覆盖或初始化）
  workspaceOpenPrompt: WorkspaceOpenPromptState | null;

  // Actions
  setActiveView: (viewId: string) => void;
  drillDownEntity: (entityId: string) => boolean;
  focusEntityInWorkspace: (entityId: string, zoomToDetail?: boolean) => boolean;
  focusCanvasTarget: (targetId: string) => boolean;
  addEntityToActiveView: (entityId: string, position?: { x: number; y: number }) => boolean;
  setViewport: (viewId: string, viewport: ViewportState) => void;
  setDragTransient: (drag: DragTransientState | null) => void;
  commitNodeMove: (entityId: string, nextX: number, nextY: number) => void;
  commitBatchNodeMove: (moves: Array<{ entityId: string; x: number; y: number }>) => void;
  toggleNodeLock: (entityId: string) => void;
  toggleNodeCollapsed: (entityId: string) => void;
  removeEntityFromActiveView: (entityId: string) => void;
  removeEntitiesFromActiveView: (entityIds: string[]) => number;
  showRuleNotice: (notice: string) => void;
  clearExternalReloadNotice: () => void;
  deleteEntityFromModel: (entityId: string) => void;
  createRelationBetween: (sourceEntityId: string, targetEntityId: string) => string | null;
  updateRelation: (
    relationId: string,
    updater: (prev: Relation) => Relation,
    label?: string,
  ) => void;
  reverseRelationDirection: (relationId: string) => void;
  deleteRelationsFromModel: (relationIds: string[]) => void;
  createFlow: (input: {
    name: string;
    entryPoint?: EndpointRef;
    category?: string;
    criticality?: 'P0' | 'P1' | 'P2';
    trigger?: string;
  }) => string;
  openOrCreateEndpointFlow: (entityId: string, memberId?: string) => string | null;
  /** 1:1 打开某业务链路对应的持久化时序视图（若已存在则直达，不存在则按需物化，消除重复视图与双轨预览） */
  openFlowSequenceView: (flowId: string) => string | null;
  /** 从时序视图一键返回来源架构/数据视图 */
  returnFromSequenceView: () => void;
  clearRuleNotice: () => void;
  deleteFlow: (flowId: string) => void;
  updateFlowMeta: (
    flowId: string,
    patch: Partial<Pick<Flow, 'name' | 'category' | 'criticality' | 'trigger' | 'description'>> & {
      entryPoint?: EndpointRef | null;
    },
  ) => void;
  addSequenceMessageBetween: (
    flowId: string,
    sourceEntityId: string,
    targetEntityId: string,
    options?: {
      label?: string;
      protocol?: string;
      insertAfterStepIndex?: number;
      parallelWithPrevious?: boolean;
    },
  ) => { relationId: string; stepIndex: number } | null;
  addStepToFlow: (flowId: string, step: FlowStep) => void;
  updateFlowStep: (flowId: string, stepIndex: number, updater: (prev: FlowStep) => FlowStep) => void;
  removeFlowStepAt: (flowId: string, stepIndex: number) => void;
  reorderFlowSteps: (flowId: string, fromIndex: number, toIndex: number) => void;
  removeStepFromFlow: (flowId: string, relationId: string, order?: number) => void;
  setFlowEditorOpen: (open: boolean) => void;
  setFlowRecordingMode: (recording: boolean) => void;
  setSequencePreviewMode: (enabled: boolean) => void;
  upsertAdr: (adr: ArchitectureDecisionRecord) => { ok: boolean; error?: string };
  deleteAdr: (adrId: string) => void;
  unlinkAdrFromEntity: (adrId: string, entityId: string) => void;
  toggleLeftNav: () => void;
  selectLeftNavTab: (tab: LeftNavTab) => void;
  closeLeftNav: () => void;
  setActiveAdrHighlight: (adrId: string | null) => void;
  openAdrEditor: (adrId: string | '__new__' | null, linkEntityId?: string | null) => void;
  createView: (input: {
    name: string;
    kind: ViewKind;
    dataModelKind?: DataModelKind;
    rootEntityId?: string;
    defaultFlowId?: string;
    /** 若为 true，自动按视图规则挂载模型中匹配实体并执行智能自动排版 */
    autoPopulate?: boolean;
  }) => string;
  /** 将已有模型实体以防重叠坐标静默挂载至指定视图（不切换当前激活视图） */
  addEntityToView: (viewId: string, entityId: string) => boolean;
  deleteView: (viewId: string) => boolean;
  renameView: (viewId: string, nextName: string) => boolean;
  toggleEdgeHidden: (edgeKey: string) => void;
  setEdgeWaypoints: (edgeId: string, waypoints: Point[]) => void;
  resetEdgeToAutoRoute: (edgeId: string) => void;
  resetAllManualRoutes: () => void;
  autoLayoutActiveView: (
    direction?: SmartLayoutDirection,
  ) => { movedCount: number; layerCount: number; direction: LayoutDirection };
  createEntityAtPosition: (
    kind: EntityKind,
    worldX: number,
    worldY: number,
    preset?: EntityCreationPreset,
  ) => string | null;
  /** 纯语义层新建模型实体（不落位于任何视图、零视图脏标；适用于时序图直接新建参与者等场景） */
  createModelEntity: (input: {
    kind: EntityKind;
    name?: string;
    parentId?: string;
  }) => string | null;
  createEntityAndConnectFrom: (
    sourceEntityId: string,
    kind: EntityKind,
    worldX: number,
    worldY: number,
    preset?: EntityCreationPreset,
  ) => string | null;
  duplicateEntities: (entityIds: string[]) => string[];
  alignSelectedEntities: (mode: AlignMode) => number;
  updateVisualGroup: (
    groupId: string,
    updater: (prev: VisualGroup) => VisualGroup,
    label?: string,
  ) => void;
  moveVisualGroup: (
    groupId: string,
    nextX: number,
    nextY: number,
    moveContainedNodes?: boolean,
  ) => void;
  deleteVisualGroup: (groupId: string) => void;
  openOrCreateDomainL2View: (groupId: string) => string | null;
  spawnDownstreamEntity: (sourceEntityId: string) => string | null;
  groupSelectedEntities: (mode: 'visual_group' | 'domain') => boolean;
  assignEntitiesToDomain: (entityIds: string[], targetDomainId: string | null) => number;
  dispatchCommand: (envelope: CommandEnvelope) => void;
  updateEntity: (entityId: string, updater: (prev: Entity) => Entity, label?: string) => void;
  batchUpdateEntities: (
    entityIds: string[],
    updater: (prev: Entity) => Entity | null,
    label: string,
  ) => number;
  updateActiveView: (updater: (prev: ViewDocument) => ViewDocument, label: string) => void;
  setActiveViewDisplayMode: (
    mode: ViewDisplayMode,
  ) => { changed: boolean; autoLaidOut: boolean; restored: boolean };
  setNodeLodOverride: (entityId: string, override: NodeLodOverride) => void;
  undo: () => void;
  redo: () => void;

  // Selection & Inspector
  selectEntity: (entityId: string | null, options?: { openInspector?: boolean }) => void;
  toggleEntitySelection: (entityId: string) => void;
  setSelectedEntityIds: (entityIds: string[]) => void;
  selectEdge: (edgeId: string | null, options?: { openInspector?: boolean }) => void;
  openInspector: () => void;
  closeInspector: () => void;
  clearSelection: () => void;

  // Filtering & Flow Lens
  toggleChannel: (channel: RelationKind) => void;
  toggleConsolidateEdges: () => void;
  setActiveFlow: (flowId: string | null) => void;
  setActiveEnvOverlay: (envId: string | null) => void;
  toggleDomainSummaryMode: () => void;
  toggleMinimap: () => void;
  setCanvasToolMode: (mode: CanvasToolMode) => void;
  setFreehandColor: (color: string) => void;
  setFreehandStrokeWidth: (width: number) => void;
  addFreehandStroke: (viewId: string, stroke: FreehandStroke) => void;
  undoFreehandStroke: (viewId: string) => void;
  clearFreehandStrokes: (viewId: string) => void;
  setSequenceParticipantPickerOpen: (open: boolean) => void;
  triggerSequenceQuickStep: () => void;
  triggerSequenceSaveView: () => void;
  setActiveFlowStepOrder: (order: number | null) => void;
  stepActiveFlow: (direction: 1 | -1) => void;
  setEgoFocus: (focus: { entityId: string; hops: 1 | 2 } | null) => void;
  setImpactFocus: (focus: ImpactFocusState | null) => void;

  // Drawer controls
  toggleDrawerTab: (tab: DrawerTab) => void;
  openDrawer: (tab?: DrawerTab) => void;
  closeDrawer: () => void;
  setDrawerHeight: (height: number) => void;
  setInspectorWidth: (width: number) => void;

  // DDL Sync, Asset Import & Drift / Self-Heal
  applySqlDdlSync: (
    databaseEntityId: string,
    erViewId: string,
    sql: string,
  ) => Promise<DdlSyncResult>;
  applyComposeImport: (
    targetViewId: string,
    composeYaml: string,
  ) => Promise<ComposeImportResult>;
  applyApiContractImport: (
    targetEntityId: string,
    rawContent: string,
  ) => Promise<ApiContractImportResult>;
  runArchitectureDriftCheck: (input: DriftCheckInput) => ArchitectureDriftReport;
  scanInlineAssetsToStaging: (assets: RepoAssetInput[]) => Promise<RepoScanResult>;
  scanMountedLocalRepoToStaging: () => Promise<
    RepoScanResult & {
      scannedAssetCount: number;
      scannedByKind: Record<string, number>;
    }
  >;
  reviewStagingCandidates: (
    decisions: CandidateDecisionInput[],
    targetViewId?: string,
  ) => Promise<ApplyCandidateDecisionsResult | null>;
  runHealWorkspace: () => Promise<HealResult>;
  injectSoftWarningTest: () => Promise<void>;
  injectCycleHardErrorTest: () => Promise<void>;
  recoverCycleHardErrorTest: () => Promise<void>;
  runDeterministicSanitizeTest: () => Promise<void>;

  // Appearance & Phase 5 Overlay
  toggleTheme: () => void;
  setThemePreference: (pref: ThemePreference) => void;
  syncSystemTheme: () => void;
  toggleStyleMode: () => void;
  toggleZenMode: () => void;
  setGridSize: (size: number) => void;
  updateAppPreferences: (patch: Partial<AppPreferences>) => void;
  resetAppPreferences: () => void;
  clearSandboxProjects: () => void;
  openMcpConfig: () => void;
  closeMcpConfig: () => void;
  openSettings: (tab?: SettingsTabId) => void;
  setSettingsTab: (tab: SettingsTabId) => void;
  closeSettings: () => void;
  openOverlayManager: () => void;
  closeOverlayManager: () => void;
  openExportModal: (tab?: ExportModalTabId) => void;
  setExportModalTab: (tab: ExportModalTabId) => void;
  closeExportModal: () => void;
  showExportToast: (toast: ExportToastNotice) => void;
  clearExportToast: () => void;
  setSequenceShowDomainLanes: (show: boolean) => void;
  checkForUpdates: (options?: { silent?: boolean }) => Promise<void>;
  installLatestUpdate: () => Promise<void>;
  openReleasesPage: () => Promise<void>;
  setZenMode: (value: boolean) => void;
  setRouterOptions: (patch: Partial<RouterOptions>) => void;
  resetRouterOptions: () => void;
  openCommandPalette: () => void;
  closeCommandPalette: () => void;
  toggleCommandPalette: () => void;
  toggleRoutingXRay: () => void;
  setRoutingXRay: (value: boolean) => void;

  // Persistence & Projects Hub helpers
  flushPersistNow: () => Promise<PersistResult>;
  flushPendingPersistIfNeeded: () => Promise<PersistResult>;
  resetVfsBaseline: () => Promise<void>;
  mountNativeWorkspace: (rootDir: string, transport: NativeFsTransport) => Promise<boolean>;
  pickAndOpenLocalWorkspace: () => Promise<{ ok: boolean; message: string }>;
  openDiscoveredWorkspace: (repoRoot: string) => Promise<{ ok: boolean; message: string }>;
  dismissWorkspaceOpenPrompt: () => void;
  confirmInitPendingWorkspace: () => Promise<{ ok: boolean; message: string }>;
  goHome: () => void;
  enterActiveWorkspace: () => void;
  enterWorkspaceWithDrawer: (tab: DrawerTab) => void;
  openProject: (projectId: string) => Promise<{ ok: boolean; message: string }>;
  createSandboxProject: (input: {
    name: string;
    description?: string;
    templateId: ProjectTemplateId;
    canvasKinds?: ViewKind[];
    tags?: string[];
  }) => Promise<ProjectEntry>;
  createLocalProjectFromTemplate: (input: {
    name: string;
    description?: string;
    templateId: ProjectTemplateId;
    canvasKinds?: ViewKind[];
    tags?: string[];
    targetMode?: 'default_workspace' | 'pick_directory';
    workspaceRootDir?: string;
  }) => Promise<{ ok: boolean; message: string }>;
  createProjectFromImportedWorkspace: (input: {
    name: string;
    description?: string;
    workspace: WorkspaceState;
    storageMode: 'local' | 'sandbox';
    tags?: string[];
    targetMode?: 'default_workspace' | 'pick_directory';
    workspaceRootDir?: string;
  }) => Promise<{ ok: boolean; message: string }>;
  resolveDefaultWorkspaceRoot: () => Promise<string | null>;
  scanWorkspaceRoot: (
    rootDir?: string,
  ) => Promise<{ ok: boolean; discovered: number; added: number; message: string }>;
  toggleProjectPinned: (projectId: string) => void;
  toggleProjectArchived: (projectId: string) => void;
  renameProject: (projectId: string, name: string, description?: string) => void;
  removeProjectFromList: (projectId: string) => void;
  discoverDefaultLocalProject: () => Promise<void>;
  /** v0.14 载入推荐内置架构契约治理规则至 .arch/rules.yaml（仅脏写 rules.yaml） */
  loadPresetArchitectureRules: () => number;
  /** 可视化规则编辑器：新增/更新、切换启停与删除 .arch/rules.yaml 规则（严格隔离 model/ 与 views/） */
  upsertArchitectureRule: (rule: ArchitectureRule) => void;
  deleteArchitectureRule: (ruleId: string) => void;
  toggleArchitectureRule: (ruleId: string) => void;
  /** 环境叠加层可视化管理：新增/更新与删除 model/overlays/<id>.yaml（绝不脏改 views/） */
  upsertEnvironmentOverlay: (overlay: EnvironmentOverlay) => void;
  deleteEnvironmentOverlay: (overlayId: string) => void;
  /** v0.15 开启/切换画布内 Git 或会话基线可视化架构 Diff（纯瞬态只读，绝不写盘） */
  openVisualDiff: (baseRef?: string) => Promise<void>;
  closeVisualDiff: () => void;
  setVisualDiffOptions: (
    patch: Partial<Pick<VisualDiffState, 'dimUnchanged' | 'showRemovedGhosts'>>,
  ) => void;
  /** v0.15 内置架构版本保存、历史时间线、画布对比与安全回退 */
  openVersionHistory: () => Promise<void>;
  closeVersionHistory: () => void;
  toggleVersionHistory: () => Promise<void>;
  refreshVersionHistory: () => Promise<void>;
  saveArchitectureVersion: (
    message: string,
  ) => Promise<{ ok: boolean; entry?: ArchitectureVersionEntry; error?: string }>;
  compareWithVersion: (versionId: string) => Promise<void>;
  rollbackToVersion: (versionId: string) => Promise<{ ok: boolean; error?: string }>;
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
      favicon.href = theme === 'dark' ? '/icon.png' : '/icon-light.png';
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
    visualDiff: { ...DEFAULT_VISUAL_DIFF_STATE },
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
        set({ lastRuleNotice: placement.reason ?? '当前视图规则不允许放入该实体' });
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
            `取消隐藏 ${entity.name}`,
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
          `显示 ${entity.name}`,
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
        `移动节点 ${entityName}`,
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
        `批量移动 ${changedCount} 个节点`,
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
            !isLocked ? `锁定位置 ${entityName}` : `解锁位置 ${entityName}`,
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
          nextCollapsed ? `折叠卡片 ${entityName}` : `展开卡片 ${entityName}`,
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
          `从视图隐藏 ${entityName}`,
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
      const label =
        uniqueIds.length === 1
          ? `从视图移除 ${state.workspace.model.entities[uniqueIds[0]!]?.name ?? uniqueIds[0]!}`
          : `从视图移除 ${uniqueIds.length} 个节点`;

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
        label: `永久删除实体 ${prevEntity.name}`,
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
        set({ lastRuleNotice: relRule.reason ?? '当前实体间不允许建立该类型连线' });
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
            ? '缓存回源'
            : '读写数据'
          : isAsync
            ? src.kind === 'table' && tgt.kind === 'event_schema'
              ? '变更事件'
              : src.kind === 'event_schema' && tgt.kind === 'cache_key'
                ? '失效/预热'
                : src.kind === 'event_schema' && tgt.kind === 'event_schema'
                  ? '事件路由'
                  : '异步事件'
            : '调用';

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
        label: `建立连线 ${src.name} -> ${tgt.name}`,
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
        label: label ?? `更新关系 ${relationId}`,
        doOps: [{ target: 'relation', action: 'upsert', id: relationId, value: next }],
        undoOps: [{ target: 'relation', action: 'upsert', id: relationId, value: structuredClone(prev) }],
      });
    },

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
        name: input.name.trim() || `业务链路 ${seq}`,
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
        label: `新建业务链路 ${newFlow.name}`,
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
        label: `生成接口时序 ${draft.name}`,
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

      const viewTitle = flow.name.endsWith('时序图') ? flow.name : `${flow.name} · 时序图`;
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
        label: `删除业务链路 ${prev.name}`,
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
        label: `更新链路信息 ${next.name}`,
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
          set({ lastRuleNotice: rule.reason ?? '当前实体间不允许建立该调用消息' });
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
          ? '内部处理'
          : isDataRw
            ? '读写数据'
            : isAsync
              ? '发布事件'
              : '调用';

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
        label: `时序图新增消息 ${src.name} -> ${tgt.name}`,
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
        label: `追加链路步骤 ${prev.name}`,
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
        label: `编辑链路步骤 ${prev.name}`,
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
        label: `删除链路步骤 ${prev.name}`,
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
        label: `调整链路步骤顺序 ${prev.name}`,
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
        label: `移除链路步骤 ${prev.name}`,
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
        return { ok: false, error: `非法 ADR ID "${id}"（须符合 ${ID_PATTERN.source}）` };
      }
      const title = rawAdr.title.trim();
      const decision = rawAdr.decision.trim();
      if (title === '') {
        return { ok: false, error: 'ADR 标题不能为空' };
      }
      if (decision === '') {
        return { ok: false, error: 'ADR 决策结论不能为空' };
      }
      const validStatuses: ReadonlySet<string> = new Set([
        'proposed',
        'accepted',
        'deprecated',
        'superseded',
      ]);
      if (!validStatuses.has(rawAdr.status)) {
        return { ok: false, error: `非法 ADR 状态 "${rawAdr.status}"` };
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
        label: prev !== undefined ? `更新 ADR ${id}` : `新建 ADR ${id}`,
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
        label: `删除 ADR ${adrId}`,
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
        label: `解除 ADR ${adrId} 与 ${entityId} 关联`,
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
        name: input.name.trim() || `新视图 ${seq}`,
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
        label: `新建视图 ${newView.name}`,
        doOps: [{ target: 'view', action: 'upsert', id: viewId, value: structuredClone(newView) }],
        undoOps: [{ target: 'view', action: 'delete', id: viewId }],
      });
      get().setActiveView(viewId);
      if (input.kind === 'flow' && input.defaultFlowId !== undefined) {
        set({ activeFlowId: input.defaultFlowId, activeFlowStepOrder: null });
      }
      return viewId;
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
          `将 ${entity.name} 自动挂载至视图 ${view.name}`,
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
        label: `删除视图 ${prev.name}`,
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
            `重命名 ${trimmed}`,
          );
          return true;
        }
      }

      if (view.name === trimmed) return false;
      const nextView: ViewDocument = { ...structuredClone(view), name: trimmed };
      get().dispatchCommand(
        createViewMutationCommand(view.id, `重命名视图 ${trimmed}`, view, nextView),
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
        label: `反转连线方向 ${relationId}`,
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
        label: `删除 ${targetSet.size} 条关系连线`,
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
          currentlyHidden ? `恢复边 ${edgeKey}` : `隐藏边 ${edgeKey}`,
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
          `手动调整边拐点 ${edgeId}`,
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
          `重置自动路由 ${edgeId}`,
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
          '重置视图全部手动拐点',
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
            `自动合理布局（${result.direction}）`,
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
        set({ lastRuleNotice: placement.reason ?? '当前视图规则不允许新建该类型实体' });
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
            ? `新建 ${newEntity.name}（归入 ${syncedL2ViewName}）`
            : `新建 ${newEntity.name}`,
        doOps,
        undoOps,
      });

      set({
        selectedEntityId: newId,
        selectedEntityIds: [newId],
        selectedEdgeId: null,
        ...(syncedL2ViewName !== undefined
          ? {
              lastRuleNotice: `已新建「${newEntity.name}」并自动归入业务域「${syncedL2ViewName}」（已同步至 L2 视图）`,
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
            spec: { responsibility: '核心处理模块' },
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
        label: `新建模型实体 ${finalName}`,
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
        label: `复制 ${createdIds.length} 个节点`,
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
        createViewMutationCommand(view.id, `对齐节点 (${mode})`, view, nextView),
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
          label ?? `更新视觉分组 ${nextGroup.title}`,
          view,
          nextView,
        ),
      );

      // 若用户显式修改了「绑定业务域的分组」标题，使用与渲染层完全一致的 resolveVisualGroupLinkedDomainId
      // 同步更新对应业务域实体的 name，彻底杜绝 L1 改名后被旧 domain.name 覆写弹回；
      // 纯视觉分组（非业务域）严格返回 undefined，保持 Model / View 物理隔离，绝不脏标 model/*.yaml
      const prevTitle = prevGroup.title.trim();
      const nextTitle = nextGroup.title.trim();
      const isRenameOp = nextTitle !== prevTitle || (label !== undefined && label.includes('重命名'));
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
              `同步重命名业务域 ${nextTitle}`,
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
        createViewMutationCommand(view.id, `移动分组 ${prevGroup.title}`, view, nextView),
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
        createViewMutationCommand(view.id, `删除分组 ${target.title}`, view, nextView),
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
          summary: `由分组「${domainName}」提升创建的业务域`,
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
        label: `创建 L2 域架构视图 ${l2View.name}`,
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
            summary: `由 ${sourceEntity.name} 通过 Tab 快速派生的下游服务`,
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
            label: '调用下游',
          };

      const nextNode: NodeProjection = { x: targetX, y: targetY, pinned: true };

      const envelope: CommandEnvelope = {
        commandId: nextCommandId('model'),
        timestamp: Date.now(),
        track: 'model',
        viewId: view.id,
        label: `Tab 派生下游 ${newEntity.name}`,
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
          lastRuleNotice: `所选节点已存在分组框「${existingDuplicate.title}」，无需重复创建`,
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
            `框选生成视觉分组 ${newGroup.title}`,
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
        summary: `由 ${ids.length} 个选中实体聚合创建的业务域`,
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
        label: `创建语义 Domain ${newDomain.name} 及 L2 视图`,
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
      const subject = uniqueIds.length === 1 ? `「${firstEntName}」` : `${uniqueIds.length} 个实体`;
      const label =
        targetDomName !== null
          ? `将 ${subject} 归入业务域「${targetDomName}」`
          : `将 ${subject} 移出业务域`;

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
              ? `已将 ${subject} 归入业务域「${targetDomName}」并同步至 L2 视图`
              : `已将 ${subject} 归入业务域「${targetDomName}」`
            : `已将 ${subject} 移出当前业务域`,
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
        label ?? `更新实体 ${prev.name}`,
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
        `切换视图显示模式为「${meta.label}」`,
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
          ? '单卡片展开为完整模式'
          : override === 'compact'
            ? '单卡片收起为精简模式'
            : '单卡片恢复跟随视图模式';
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

    applySqlDdlSync: async (databaseEntityId, erViewId, sql) => {
      const state = get();
      const result = syncSqlDdlToWorkspace(
        state.workspace,
        databaseEntityId,
        erViewId,
        sql,
      );
      const report = validateWorkspace(
        result.workspace,
        buildValidateOptions(state.rawEntityFileSource),
      );
      dispatcher.clear();
      set({
        workspace: result.workspace,
        validationReport: report,
        history: dispatcher.getSnapshot(state.activeViewId),
      });
      await get().flushPersistNow();
      return result;
    },

    applyComposeImport: async (targetViewId, composeYaml) => {
      const state = get();
      const result = importDockerComposeToWorkspace(
        state.workspace,
        targetViewId,
        composeYaml,
      );
      const report = validateWorkspace(
        result.workspace,
        buildValidateOptions(state.rawEntityFileSource),
      );
      dispatcher.clear();
      set({
        workspace: result.workspace,
        validationReport: report,
        history: dispatcher.getSnapshot(state.activeViewId),
      });
      await get().flushPersistNow();
      return result;
    },

    applyApiContractImport: async (targetEntityId, rawContent) => {
      const state = get();
      const result = importApiContractToEntity(
        state.workspace,
        targetEntityId,
        rawContent,
      );
      const report = validateWorkspace(
        result.workspace,
        buildValidateOptions(state.rawEntityFileSource),
      );
      dispatcher.clear();
      set({
        workspace: result.workspace,
        validationReport: report,
        history: dispatcher.getSnapshot(state.activeViewId),
      });
      await get().flushPersistNow();
      return result;
    },

    runArchitectureDriftCheck: (input) => {
      const report = detectArchitectureDrift(get().workspace, input);
      set({ driftReport: report });
      return report;
    },

    scanInlineAssetsToStaging: async (assets) => {
      const state = get();
      const result = scanAssetsToStaging(state.workspace, assets, state.stagingDoc);
      set({ stagingDoc: result.staging });
      const adapter =
        state.storageMode === 'native' && state.nativeFs !== null
          ? state.nativeFs
          : state.vfs;
      await adapter.writeFiles({
        [WORKSPACE_FILE_PATHS.STAGING_CANDIDATES]: serializeStagingDocument(result.staging),
      });
      const statuses = await adapter.getFileStatuses();
      set({ fileStatuses: statuses });
      return result;
    },

    scanMountedLocalRepoToStaging: async () => {
      const state = get();
      if (!isTauriDesktopRuntime()) {
        throw new Error('整仓一键扫描仅在桌面端原生环境可用；浏览器模式可在下方粘贴 YAML/Proto 体验扫描。');
      }
      if (state.storageMode !== 'native' || state.nativeFs === null) {
        throw new Error('当前为沙盒项目，请先在项目主页打开本地磁盘代码仓库后再执行整仓扫描。');
      }
      const transport = new TauriNativeFsTransport();
      const rawSourcesYaml = (await state.nativeFs.readFile(WORKSPACE_FILE_PATHS.SOURCES)) ?? undefined;
      const assets = await collectRepoAssets(
        {
          listRepoFiles: () => transport.listRepoFiles(),
          readRepoFile: (relPath) => transport.readRepoFile(relPath),
        },
        rawSourcesYaml,
      );
      const scannedByKind: Record<string, number> = {};
      for (const a of assets) {
        scannedByKind[a.kind] = (scannedByKind[a.kind] ?? 0) + 1;
      }
      const result = scanAssetsToStaging(state.workspace, assets, state.stagingDoc);
      set({ stagingDoc: result.staging });
      await state.nativeFs.writeFiles({
        [WORKSPACE_FILE_PATHS.STAGING_CANDIDATES]: serializeStagingDocument(result.staging),
      });
      const statuses = await state.nativeFs.getFileStatuses();
      set({ fileStatuses: statuses });
      return {
        ...result,
        scannedAssetCount: assets.length,
        scannedByKind,
      };
    },

    reviewStagingCandidates: async (decisions, targetViewId) => {
      const state = get();
      if (state.stagingDoc === null || decisions.length === 0) return null;
      const applied = applyCandidateDecisions(
        state.workspace,
        state.stagingDoc,
        decisions,
        targetViewId ?? state.activeViewId,
      );
      const report = validateWorkspace(
        applied.workspace,
        buildValidateOptions(state.rawEntityFileSource),
      );
      if (report.errors.length > 0) {
        set({
          validationReport: report,
          lastPersistError: `候选合入被 Hard Error 阻断：${report.errors[0]?.message ?? ''}`,
        });
        return null;
      }
      dispatcher.clear();
      set({
        workspace: applied.workspace,
        stagingDoc: applied.staging,
        validationReport: report,
        history: dispatcher.getSnapshot(state.activeViewId),
        lastPersistError: null,
      });
      await get().flushPersistNow();
      const adapter =
        state.storageMode === 'native' && state.nativeFs !== null
          ? state.nativeFs
          : state.vfs;
      await adapter.writeFiles({
        [WORKSPACE_FILE_PATHS.STAGING_CANDIDATES]: serializeStagingDocument(applied.staging),
      });
      const statuses = await adapter.getFileStatuses();
      set({ fileStatuses: statuses });
      return applied;
    },

    runHealWorkspace: async () => {
      const state = get();
      const healed = healWorkspace(
        state.workspace,
        buildValidateOptions(state.rawEntityFileSource),
      );
      const report = validateWorkspace(healed.workspace);
      dispatcher.clear();
      set({
        workspace: healed.workspace,
        rawEntityFileSource: undefined,
        validationReport: report,
        history: dispatcher.getSnapshot(state.activeViewId),
      });
      await get().flushPersistNow();
      return healed;
    },

    injectSoftWarningTest: async () => {
      const state = get();
      const next = structuredClone(state.workspace);
      const l1 = next.views['view_l1_system'];
      if (l1 !== undefined) {
        l1.nodes['svc_ghost_deleted'] = { x: 100, y: 100 };
      }
      const nextRawSource: Record<string, 'entities.yaml' | 'schemas.yaml'> = {
        tbl_orders: 'entities.yaml',
      };
      const report = validateWorkspace(next, { rawEntityFileSource: nextRawSource });
      set({
        workspace: next,
        rawEntityFileSource: nextRawSource,
        validationReport: report,
      });
      await get().flushPersistNow();
    },

    injectCycleHardErrorTest: async () => {
      const state = get();
      const next = structuredClone(state.workspace);
      const domTrade = next.model.entities['dom_trade'];
      if (domTrade !== undefined) {
        domTrade.parentId = 'svc_order';
      }
      const report = validateWorkspace(
        next,
        buildValidateOptions(state.rawEntityFileSource),
      );
      set({
        workspace: next,
        validationReport: report,
      });
      // 触发一次落盘以验证 VirtualFsAdapter 的 Hard Error 硬阻断
      await get().flushPersistNow();
    },

    recoverCycleHardErrorTest: async () => {
      const state = get();
      const next = structuredClone(state.workspace);
      const domTrade = next.model.entities['dom_trade'];
      if (domTrade !== undefined && domTrade.parentId === 'svc_order') {
        delete domTrade.parentId;
      }
      const report = validateWorkspace(
        next,
        buildValidateOptions(state.rawEntityFileSource),
      );
      set({
        workspace: next,
        validationReport: report,
        lastPersistError: null,
      });
      await get().flushPersistNow();
    },

    runDeterministicSanitizeTest: async () => {
      const state = get();
      const next = structuredClone(state.workspace);
      const l1 = next.views['view_l1_system'];
      if (l1?.nodes['svc_order'] !== undefined) {
        l1.nodes['svc_order'] = {
          x: 380.49,
          y: 199.8,
          pinned: false,
          collapsed: false,
          lodOverride: 'auto',
        };
      }
      set({
        workspace: next,
        validationReport: validateWorkspace(
          next,
          buildValidateOptions(state.rawEntityFileSource),
        ),
      });
      await get().flushPersistNow();
    },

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
                ? `外部同步：已热重载 ${changedList[0]}`
                : changedList.length > 1
                  ? `外部同步：已热重载 ${changedList[0]} 等 ${changedList.length} 个文件`
                  : '外部同步：已热重载工作区变更';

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
        visualDiff: { ...DEFAULT_VISUAL_DIFF_STATE },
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
          message: '当前为浏览器虚拟工作区模式；请使用桌面端打开本地 .arch/ 仓库目录。',
        };
      }
      const transport = new TauriNativeFsTransport();
      const pickedDir = await transport.pickDirectory();
      if (pickedDir === null) {
        return { ok: false, message: '已取消选择目录' };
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
                ? `根目录无 .arch/，在子目录中发现了 ${discoveredWorkspaces.length} 个工作区，请选择目标子工作区`
                : `未在所选目录找到 .arch/ 工作区：${pickedDir}`,
          };
        }
        set({
          workspaceOpenPrompt: {
            kind: 'open_error',
            rootDir: pickedDir,
            detail,
          },
        });
        return { ok: false, message: `打开本地工作区失败：${detail}` };
      }

      try {
        localStorage.setItem('arch_workbench_last_dir', pickedDir);
      } catch {
        // ignore storage quota errors
      }
      set({ appRoute: 'workspace', workspaceOpenPrompt: null });
      return { ok: true, message: `已挂载本地工作区：${pickedDir}` };
    },

    openDiscoveredWorkspace: async (repoRoot) => {
      if (!isTauriDesktopRuntime()) {
        return { ok: false, message: '仅桌面端支持打开本地工作区' };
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
        return { ok: false, message: `打开子工作区失败：${detail}` };
      }
      try {
        localStorage.setItem('arch_workbench_last_dir', repoRoot);
      } catch {
        // ignore storage quota errors
      }
      set({ appRoute: 'workspace', workspaceOpenPrompt: null });
      return { ok: true, message: `已挂载子工作区：${repoRoot}` };
    },

    dismissWorkspaceOpenPrompt: () => {
      set({ workspaceOpenPrompt: null });
    },

    confirmInitPendingWorkspace: async () => {
      const prompt = get().workspaceOpenPrompt;
      if (prompt === null || prompt.kind !== 'missing_arch') {
        return { ok: false, message: '当前没有待初始化的目录' };
      }
      if (!isTauriDesktopRuntime()) {
        set({ workspaceOpenPrompt: null });
        return { ok: false, message: '仅桌面端支持初始化本地 .arch/ 工作区' };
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
        return { ok: true, message: `已初始化并挂载工作区：${targetDir}` };
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        set({
          workspaceOpenPrompt: {
            kind: 'open_error',
            rootDir: targetDir,
            detail,
          },
        });
        return { ok: false, message: `初始化工作区失败：${detail}` };
      }
    },

    goHome: () => {
      if (persistTimer !== null) {
        void get().flushPersistNow();
      }
      const state = get();
      if (state.storageMode === 'virtual' && state.activeProjectId !== null) {
        saveSandboxWorkspaceFiles(
          state.activeProjectId,
          serializeWorkspace(state.workspace),
        );
      }
      const metrics = extractWorkspaceMetrics(state.workspace);
      const nextProjects =
        state.activeProjectId !== null
          ? sortProjectSummaries(
              state.projects.map((p) =>
                p.id === state.activeProjectId
                  ? { ...p, ...metrics, gitBranch: state.gitBranch }
                  : p,
              ),
            )
          : state.projects;
      if (state.activeProjectId !== null) {
        saveProjectRegistry(nextProjects);
      }
      set({
        appRoute: 'home',
        projects: nextProjects,
        commandPaletteOpen: false,
        visualDiff: { ...DEFAULT_VISUAL_DIFF_STATE },
        versionHistory: { ...DEFAULT_VERSION_HISTORY_STATE },
      });
    },

    enterActiveWorkspace: () => {
      set({ appRoute: 'workspace' });
    },

    enterWorkspaceWithDrawer: (tab) => {
      set({
        appRoute: 'workspace',
        drawerOpen: true,
        drawerTab: tab,
      });
    },

    openProject: async (projectId) => {
      const openSeq = ++openProjectRequestSeq;
      const isStaleOpen = (): boolean => openSeq !== openProjectRequestSeq;
      const state = get();
      const target = state.projects.find((p) => p.id === projectId);
      if (target === undefined) {
        return { ok: false, message: '未找到对应项目记录' };
      }

      if (target.kind === 'local') {
        if (target.rootDir === undefined) {
          return { ok: false, message: '该项目缺少本地目录路径' };
        }
        if (!isTauriDesktopRuntime()) {
          return {
            ok: false,
            message: '浏览器模式无法直接访问本地磁盘路径，请在桌面端打开本地仓库项目。',
          };
        }
        try {
          const transport = new TauriNativeFsTransport();
          const mounted = await get().mountNativeWorkspace(target.rootDir, transport);
          if (!mounted || isStaleOpen()) {
            return { ok: false, message: '该打开请求已被更新的打开操作取代' };
          }
          try {
            localStorage.setItem('arch_workbench_last_dir', target.rootDir);
          } catch {
            // ignore
          }
          set({ appRoute: 'workspace' });
          return { ok: true, message: `已打开本地项目：${target.name}` };
        } catch (err) {
          return {
            ok: false,
            message: `打开本地目录失败（目录可能已移动或删除）：${err instanceof Error ? err.message : String(err)}`,
          };
        }
      }

      // 沙盒项目：切出本地项目前先冲刷未落盘防抖队列，同时作废更早的本地挂载请求
      ++mountRequestSeq;
      if (persistTimer !== null) {
        await get().flushPersistNow();
      }
      if (isStaleOpen()) {
        return { ok: false, message: '该打开请求已被更新的打开操作取代' };
      }
      cancelPendingExternalReload();
      state.nativeFs?.dispose();
      const savedFiles = loadSandboxWorkspaceFiles(target.id);
      let ws: WorkspaceState;
      let rawSource: Record<string, 'entities.yaml' | 'schemas.yaml'> | undefined;
      if (savedFiles !== null) {
        const parsed = deserializeWorkspaceWithDiagnostics(savedFiles);
        ws = parsed.workspace;
        rawSource = parsed.rawEntityFileSource;
      } else {
        ws = createWorkspaceFromTemplate(
          target.templateId ?? 'commerce_microservices',
          target.name,
          target.description,
        );
        saveSandboxWorkspaceFiles(target.id, serializeWorkspace(ws));
      }

      const nextVfs = new VirtualFsAdapter(ws);
      const statuses = await nextVfs.getFileStatuses();
      if (isStaleOpen()) {
        return { ok: false, message: '该打开请求已被更新的打开操作取代' };
      }
      const report = validateWorkspace(ws, buildValidateOptions(rawSource));
      const defaultViewId =
        ws.views[ws.config.defaultViewId] !== undefined
          ? ws.config.defaultViewId
          : (Object.keys(ws.views)[0] ?? 'view_l1_system');

      const now = Date.now();
      const metrics = extractWorkspaceMetrics(ws);
      const nextProjects = sortProjectSummaries(
        state.projects.map((p) =>
          p.id === target.id
            ? { ...p, ...metrics, lastOpenedAt: now }
            : p,
        ),
      );
      saveProjectRegistry(nextProjects);
      dispatcher.clear();

      set({
        appRoute: 'workspace',
        storageMode: 'virtual',
        nativeRootDir: null,
        nativeFs: null,
        vfs: nextVfs,
        workspace: ws,
        activeViewId: defaultViewId,
        rawEntityFileSource: rawSource,
        validationReport: report,
        fileStatuses: statuses,
        gitBranch: null,
        history: dispatcher.getSnapshot(defaultViewId),
        projects: nextProjects,
        activeProjectId: target.id,
        selectedEntityId: null,
        selectedEntityIds: [],
        selectedEdgeId: null,
        activeFlowId: null,
        activeFlowStepOrder: null,
        egoFocus: null,
        impactFocus: null,
        visualDiff: { ...DEFAULT_VISUAL_DIFF_STATE },
        versionHistory: { ...DEFAULT_VERSION_HISTORY_STATE },
        driftReport: null,
        stagingDoc: null,
        lastPersistError: null,
        viewports: {
          [defaultViewId]: getDefaultViewport(defaultViewId),
        },
      });
      return { ok: true, message: `已打开沙盒项目：${target.name}` };
    },

    createSandboxProject: async (input) => {
      const name = input.name.trim() || 'Untitled Architecture';
      const ws = createWorkspaceFromTemplate(
        input.templateId,
        name,
        input.description,
        input.canvasKinds !== undefined ? { canvasKinds: input.canvasKinds } : undefined,
      );
      const now = Date.now();
      const projectId = `proj_sb_${now.toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
      const metrics = extractWorkspaceMetrics(ws);

      const entry: ProjectEntry = {
        id: projectId,
        name,
        kind: 'sandbox',
        templateId: input.templateId,
        pinned: false,
        archived: false,
        tags: input.tags !== undefined && input.tags.length > 0 ? input.tags : [input.templateId],
        ...metrics,
        lastOpenedAt: now,
        createdAt: now,
      };
      if (input.description !== undefined && input.description.trim() !== '') {
        entry.description = input.description.trim();
      }

      saveSandboxWorkspaceFiles(projectId, serializeWorkspace(ws));
      const nextProjects = sortProjectSummaries([entry, ...get().projects]);
      saveProjectRegistry(nextProjects);
      set({ projects: nextProjects });

      await get().openProject(projectId);
      return entry;
    },

    resolveDefaultWorkspaceRoot: async () => {
      const configured = get().appPreferences.defaultWorkspaceRoot.trim();
      if (configured !== '') return configured;
      const cached = get().recommendedWorkspaceRoot;
      if (cached !== null && cached.trim() !== '') return cached;
      if (!isTauriDesktopRuntime()) return null;
      try {
        const transport = new TauriNativeFsTransport();
        const rec = await transport.getRecommendedWorkspaceRoot();
        if (rec !== null && rec.trim() !== '') {
          set({ recommendedWorkspaceRoot: rec.trim() });
          return rec.trim();
        }
      } catch {
        // ignore
      }
      return null;
    },

    scanWorkspaceRoot: async (rootDir) => {
      if (!isTauriDesktopRuntime()) {
        return {
          ok: false,
          discovered: 0,
          added: 0,
          message: '当前为浏览器沙盒模式，请在桌面端扫描本地默认工作空间目录。',
        };
      }
      const effectiveRoot = (rootDir ?? '').trim() || (await get().resolveDefaultWorkspaceRoot()) || '';
      if (effectiveRoot === '') {
        return {
          ok: false,
          discovered: 0,
          added: 0,
          message: '尚未配置默认工作空间根目录，请先在设置中选择目录。',
        };
      }
      try {
        const transport = new TauriNativeFsTransport();
        const found = await transport.discoverWorkspaces(effectiveRoot);
        let projects = get().projects;
        let added = 0;
        const now = Date.now();

        for (const item of found) {
          const targetDir = item.repoRoot || item.archDir;
          const key = normalizeDirKey(targetDir);
          const archKey = normalizeDirKey(item.archDir);
          const exists = projects.some(
            (p) =>
              p.kind === 'local' &&
              p.rootDir !== undefined &&
              (normalizeDirKey(p.rootDir) === key || normalizeDirKey(p.rootDir) === archKey),
          );
          if (exists) continue;
          const entry: ProjectEntry = {
            id: `proj_ws_${now.toString(36)}_${added}_${Math.random().toString(36).slice(2, 5)}`,
            name: item.name || targetDir.split(/[\\/]/).pop() || 'Local Project',
            kind: 'local',
            rootDir: targetDir,
            pinned: false,
            archived: false,
            tags: ['local', 'workspace'],
            entityCount: 0,
            relationCount: 0,
            viewCount: 0,
            lastOpenedAt: now - added,
            createdAt: now - added,
          };
          projects = sortProjectSummaries([entry, ...projects]);
          added += 1;
        }

        if (added > 0) {
          saveProjectRegistry(projects);
          set({ projects });
        }

        return {
          ok: true,
          discovered: found.length,
          added,
          message:
            found.length === 0
              ? `工作空间目录中暂未发现 .arch/ 项目：${effectiveRoot}`
              : added > 0
                ? `已从默认工作空间发现 ${found.length} 个项目，新登记 ${added} 个。`
                : `工作空间内 ${found.length} 个项目均已在列表中。`,
        };
      } catch (err) {
        return {
          ok: false,
          discovered: 0,
          added: 0,
          message: `扫描工作空间失败：${err instanceof Error ? err.message : String(err)}`,
        };
      }
    },

    createLocalProjectFromTemplate: async (input) => {
      if (!isTauriDesktopRuntime()) {
        return {
          ok: false,
          message: '当前为浏览器模式，无法直接在本地磁盘创建目录项目；请改选「沙盒项目」或在桌面端操作。',
        };
      }
      const transport = new TauriNativeFsTransport();
      const name = input.name.trim() || 'New Architecture Project';
      let pickedDir: string | null = null;

      if (input.targetMode === 'default_workspace') {
        const wsRoot =
          (input.workspaceRootDir ?? '').trim() ||
          (await get().resolveDefaultWorkspaceRoot()) ||
          '';
        if (wsRoot === '') {
          return {
            ok: false,
            message: '尚未解析到默认工作空间根目录，请先在设置中指定或改用「手动选择目录」。',
          };
        }
        try {
          pickedDir = await transport.prepareProjectDir(wsRoot, name);
        } catch (err) {
          return {
            ok: false,
            message: err instanceof Error ? err.message : String(err),
          };
        }
      } else {
        pickedDir = await transport.pickDirectory();
        if (pickedDir === null) {
          return { ok: false, message: '已取消选择目录' };
        }
      }

      // 若目录已有 .arch/，直接无损挂载绝不覆盖既有文件
      let alreadyHasArch = false;
      try {
        await transport.openWorkspace(pickedDir);
        alreadyHasArch = true;
      } catch {
        alreadyHasArch = false;
      }

      if (!alreadyHasArch) {
        const ws = createWorkspaceFromTemplate(
          input.templateId,
          name,
          input.description,
          input.canvasKinds !== undefined ? { canvasKinds: input.canvasKinds } : undefined,
        );
        const initRes = await transport.initWorkspace(pickedDir, name);
        const templateFiles = serializeWorkspace(ws);

        // 清理 initWorkspace 默认生成的但模板不使用的视图文件
        for (const existingRel of Object.keys(initRes.files)) {
          if (existingRel.startsWith('views/') && templateFiles[existingRel] === undefined) {
            await transport.deleteFile(existingRel);
          }
        }
        for (const [relPath, content] of Object.entries(templateFiles)) {
          await transport.writeFileAtomic(relPath, content);
        }
      }

      await get().mountNativeWorkspace(pickedDir, transport);
      try {
        localStorage.setItem('arch_workbench_last_dir', pickedDir);
      } catch {
        // ignore
      }
      set({ appRoute: 'workspace' });
      return {
        ok: true,
        message: alreadyHasArch
          ? `检测到目录已存在 .arch/，已直接无损挂载：${pickedDir}`
          : `已在本地目录初始化项目：${pickedDir}`,
      };
    },

    createProjectFromImportedWorkspace: async (input) => {
      const name = input.name.trim() || 'Imported Architecture';
      const nextWs = structuredClone(input.workspace);
      nextWs.config.name = name;
      if (input.description !== undefined && input.description.trim() !== '') {
        nextWs.config.description = input.description.trim();
      }

      if (input.storageMode === 'local') {
        if (!isTauriDesktopRuntime()) {
          return {
            ok: false,
            message: '当前为浏览器模式，无法直接写入本地目录；请改选「工作台沙盒项目」。',
          };
        }
        const transport = new TauriNativeFsTransport();
        let pickedDir: string | null = null;

        if (input.targetMode === 'default_workspace') {
          const wsRoot =
            (input.workspaceRootDir ?? '').trim() ||
            (await get().resolveDefaultWorkspaceRoot()) ||
            '';
          if (wsRoot === '') {
            return {
              ok: false,
              message: '尚未解析到默认工作空间根目录，请先在设置中指定或改用「手动选择目录」。',
            };
          }
          try {
            pickedDir = await transport.prepareProjectDir(wsRoot, name);
          } catch (err) {
            return {
              ok: false,
              message: err instanceof Error ? err.message : String(err),
            };
          }
        } else {
          pickedDir = await transport.pickDirectory();
          if (pickedDir === null) {
            return { ok: false, message: '已取消选择目录' };
          }
        }

        let alreadyHasArch = false;
        try {
          await transport.openWorkspace(pickedDir);
          alreadyHasArch = true;
        } catch {
          alreadyHasArch = false;
        }
        if (alreadyHasArch) {
          return {
            ok: false,
            message: `目录 "${pickedDir}" 已存在 .arch/ 工作区；为避免覆盖既有架构，请选择空白目录或先打开该项目后再增量导入。`,
          };
        }

        const initRes = await transport.initWorkspace(pickedDir, name);
        const importedFiles = serializeWorkspace(nextWs);
        for (const existingRel of Object.keys(initRes.files)) {
          if (existingRel.startsWith('views/') && importedFiles[existingRel] === undefined) {
            await transport.deleteFile(existingRel);
          }
        }
        for (const [relPath, content] of Object.entries(importedFiles)) {
          await transport.writeFileAtomic(relPath, content);
        }

        await get().mountNativeWorkspace(pickedDir, transport);
        try {
          localStorage.setItem('arch_workbench_last_dir', pickedDir);
        } catch {
          // ignore
        }
        set({ appRoute: 'workspace' });
        return { ok: true, message: `已导入并落盘到本地目录：${pickedDir}` };
      }

      const now = Date.now();
      const projectId = `proj_imp_${now.toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
      const metrics = extractWorkspaceMetrics(nextWs);
      const entry: ProjectEntry = {
        id: projectId,
        name,
        kind: 'sandbox',
        pinned: false,
        archived: false,
        tags: input.tags !== undefined && input.tags.length > 0 ? input.tags : ['imported'],
        ...metrics,
        lastOpenedAt: now,
        createdAt: now,
      };
      if (input.description !== undefined && input.description.trim() !== '') {
        entry.description = input.description.trim();
      }

      saveSandboxWorkspaceFiles(projectId, serializeWorkspace(nextWs));
      const nextProjects = sortProjectSummaries([entry, ...get().projects]);
      saveProjectRegistry(nextProjects);
      set({ projects: nextProjects });

      await get().openProject(projectId);
      return { ok: true, message: `已成功导入项目：${name}` };
    },

    toggleProjectPinned: (projectId) => {
      const next = sortProjectSummaries(
        get().projects.map((p) =>
          p.id === projectId ? { ...p, pinned: !p.pinned } : p,
        ),
      );
      saveProjectRegistry(next);
      set({ projects: next });
    },

    toggleProjectArchived: (projectId) => {
      const next = sortProjectSummaries(
        get().projects.map((p) =>
          p.id === projectId
            ? { ...p, archived: !p.archived, pinned: !p.archived ? false : p.pinned }
            : p,
        ),
      );
      saveProjectRegistry(next);
      set({ projects: next });
    },

    renameProject: (projectId, name, description) => {
      const trimmed = name.trim();
      if (trimmed === '') return;
      const state = get();
      const next = sortProjectSummaries(
        state.projects.map((p) => {
          if (p.id !== projectId) return p;
          const updated: ProjectEntry = { ...p, name: trimmed };
          if (description !== undefined) {
            if (description.trim() === '') {
              delete updated.description;
            } else {
              updated.description = description.trim();
            }
          }
          return updated;
        }),
      );
      saveProjectRegistry(next);

      if (state.activeProjectId === projectId) {
        const nextWs = structuredClone(state.workspace);
        nextWs.config.name = trimmed;
        if (description !== undefined) {
          if (description.trim() === '') {
            delete nextWs.config.description;
          } else {
            nextWs.config.description = description.trim();
          }
        }
        set({ projects: next, workspace: nextWs });
        schedulePersist();
      } else {
        set({ projects: next });
      }
    },

    removeProjectFromList: (projectId) => {
      const state = get();
      const target = state.projects.find((p) => p.id === projectId);
      if (target === undefined) return;
      // 本地仓库项目仅移除主页列表记录，绝不删除磁盘文件；沙盒项目同步释放浏览器快照
      if (target.kind === 'sandbox') {
        deleteSandboxWorkspaceFiles(projectId);
      }
      const next = state.projects.filter((p) => p.id !== projectId);
      saveProjectRegistry(next);
      set({
        projects: next,
        activeProjectId: state.activeProjectId === projectId ? null : state.activeProjectId,
      });
    },

    discoverDefaultLocalProject: async () => {
      if (!isTauriDesktopRuntime()) return;
      const transport = new TauriNativeFsTransport();
      await get().resolveDefaultWorkspaceRoot();
      const candidates: string[] = [];
      try {
        const lastDir = localStorage.getItem('arch_workbench_last_dir');
        if (lastDir !== null && lastDir.trim() !== '') {
          candidates.push(lastDir.trim());
        }
      } catch {
        // ignore
      }
      try {
        const defDir = await transport.getDefaultWorkspaceDir();
        if (defDir !== null && defDir.trim() !== '') {
          candidates.push(defDir.trim());
        }
      } catch {
        // ignore
      }

      let projects = get().projects;
      let changed = false;

      for (const dir of candidates) {
        const key = normalizeDirKey(dir);
        if (
          projects.some(
            (p) => p.kind === 'local' && p.rootDir !== undefined && normalizeDirKey(p.rootDir) === key,
          )
        ) {
          continue;
        }
        try {
          const opened = await transport.openWorkspace(dir);
          const parsed = deserializeWorkspaceWithDiagnostics(opened.files);
          const git = await transport.getGitStatus();
          const metrics = extractWorkspaceMetrics(parsed.workspace);
          const now = Date.now();
          const entry: ProjectEntry = {
            id: `proj_local_${now.toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
            name: parsed.workspace.config.name || dir.split(/[\\/]/).pop() || 'Local Workspace',
            kind: 'local',
            rootDir: opened.rootDir,
            pinned: true,
            archived: false,
            tags: ['local'],
            ...metrics,
            gitBranch: git.branch,
            lastOpenedAt: now,
            createdAt: now,
          };
          if (parsed.workspace.config.description !== undefined) {
            entry.description = parsed.workspace.config.description;
          }
          projects = sortProjectSummaries([entry, ...projects]);
          changed = true;
        } catch {
          // 跳过不可访问的候选目录
        }
      }

      if (changed) {
        saveProjectRegistry(projects);
        set({ projects });
      }

      // 若默认工作空间根目录已存在，也静默同步其中的子项目到项目列表
      const wsRoot = await get().resolveDefaultWorkspaceRoot();
      if (wsRoot !== null && wsRoot.trim() !== '') {
        await get().scanWorkspaceRoot(wsRoot);
      }
    },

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
        label: `载入 ${toAdd.length} 条推荐架构治理规则`,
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
        label: prev !== undefined ? `更新架构规则 ${nextRule.name}` : `新建架构规则 ${nextRule.name}`,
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
        label: `删除架构规则 ${prev.name}`,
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
        label: `${nextEnabled ? '启用' : '停用'}架构规则 ${prev.name}`,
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
        label: prev !== undefined ? `更新环境叠加层 ${nextOverlay.name}` : `新建环境叠加层 ${nextOverlay.name}`,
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
        label: `删除环境叠加层 ${prev.name}`,
        doOps: [{ target: 'overlay', action: 'delete', id: overlayId }],
        undoOps: [{ target: 'overlay', action: 'upsert', id: prev.id, value: structuredClone(prev) }],
      });
    },

    ...createVersioningActions(set, get, dispatcher),
  };
});
