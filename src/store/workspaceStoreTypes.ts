import type {
  ArchitectureDecisionRecord,
  ArchitectureRule,
  CacheDataStructure,
  CachePattern,
  DataModelKind,
  EdgeVisualStyle,
  EndpointRef,
  Entity,
  EntityKind,
  EnvironmentOverlay,
  EventFormat,
  Flow,
  FlowStep,
  NodeLodOverride,
  NodeVisualStyle,
  Point,
  Relation,
  RelationKind,
  RouterOptions,
  ValidationReport,
  ViewDisplayMode,
  ViewDocument,
  ViewKind,
  ViewStylePreset,
  ViewVisualStyle,
  ViewportState,
  VisualGroup,
  WorkspaceState,
} from '../core/schema/types';
import type {
  CloudCommentStatus,
  CloudCommentTargetType,
  CloudOrgInvite,
  CloudOrgRole,
  CloudOrganizationSummary,
  CloudReviewComment,
  CloudShareLink,
  EmailOtpPurpose,
} from '../core/storage/cloudContract';
import type { CloudState } from './slices/cloudSlice';
import type { ProjectTemplateId } from '../core/schema/projectTemplates';
import type { LayoutDirection, SmartLayoutDirection } from '../core/engine/autoLayout';
import type {
  ApiContractImportResult,
  ArchitectureDriftReport,
  ComposeImportResult,
  DriftCheckInput,
} from '../core/engine/assetImport';
import type { DdlSyncResult } from '../core/engine/ddlSync';
import type { MermaidImportResult } from '../core/engine/mermaidImport';
import type { PrismaImportResult } from '../core/engine/prismaImport';
import type { ImpactDirection } from '../core/engine/impactAnalysis';
import type {
  ApplyCandidateDecisionsResult,
  CandidateDecisionInput,
  RepoAssetInput,
  RepoScanResult,
  StagingDocument,
} from '../core/engine/staging';
import type { HealResult } from '../core/engine/validator';
import type { FileStatus } from '../core/storage/adapter';
import type { NativeFsAdapter, NativeFsTransport } from '../core/storage/nativeFs';
import type { VirtualFsAdapter } from '../core/storage/virtualFs';
import type { AppPreferences, ThemePreference } from '../utils/appPreferences';
import type { ProjectEntry } from '../utils/projectRegistry';
import type { UpdateCheckResult, UpdateDownloadProgress } from '../utils/updateChecker';
import type { CommandEnvelope, CommandHistorySnapshot } from './commandBus';
import type {
  ArchitectureVersionEntry,
  VersionHistoryState,
  VisualDiffState,
} from './slices/versioningSlice';

export type { ArchitectureVersionEntry, VersionHistoryState, VisualDiffState };

export type ThemeMode = 'dark' | 'light';
export type StyleMode = ViewStylePreset;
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

  // M1 云账号认证、个人云同步与只读分享状态（未配置或未登录时零网络请求）
  cloud: CloudState;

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
  /** 一键为指定业务域生成并切入 L2 域内架构视图（严格仅写 views/*.view.yaml，支持撤销） */
  createL2DomainView: (domainId: string) => { viewId: string; existed: boolean } | null;
  /** 一键为指定业务链路生成并切入预优化生命线的独立时序视图（严格仅写 views/*.view.yaml，支持撤销） */
  createFlowSequenceView: (flowId: string) => { viewId: string; existed: boolean } | null;
  /** 一键为指定存储实体（database/cache/queue）生成并切入专属数据视图（严格仅写 views/*.view.yaml，支持撤销） */
  createStorageDataView: (storageId: string) => { viewId: string; existed: boolean } | null;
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
  updateViewStyle: (
    patch: { [K in keyof ViewVisualStyle]?: ViewVisualStyle[K] | undefined } | null,
  ) => void;
  updateNodeStyle: (
    entityIds: string[],
    patch: { [K in keyof NodeVisualStyle]?: NodeVisualStyle[K] | undefined } | null,
  ) => void;
  updateEdgeStyle: (
    edgeId: string,
    patch: { [K in keyof EdgeVisualStyle]?: EdgeVisualStyle[K] | undefined } | null,
  ) => void;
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
  applyPrismaImport: (
    rawPrisma: string,
    options?: { databaseEntityId?: string; erViewId?: string },
  ) => Promise<PrismaImportResult>;
  applyMermaidImport: (
    rawMermaid: string,
    options?: { targetViewId?: string; flowName?: string },
  ) => Promise<MermaidImportResult>;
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
  setStyleMode: (mode: StyleMode) => void;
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

  // M1 云账号认证、个人云同步与只读分享 Actions
  setCloudSourceConfig: (input: {
    sourceMode: 'official' | 'custom';
    customServerUrl?: string;
    customSyncToken?: string;
  }) => void;
  setCloudServerUrl: (url: string) => void;
  openAuthModal: () => void;
  closeAuthModal: () => void;
  openShareModal: () => void;
  closeShareModal: () => void;
  hydrateCloudSession: () => Promise<void>;
  sendCloudEmailOtp: (email: string, purpose: EmailOtpPurpose) => Promise<void>;
  registerCloudEmail: (input: {
    email: string;
    code: string;
    password: string;
    displayName?: string;
  }) => Promise<void>;
  loginCloudEmail: (input: { email: string; password?: string; code?: string }) => Promise<void>;
  loginCloudGitHub: () => Promise<void>;
  completeWebGitHubLogin: (authCode: string) => Promise<void>;
  logoutCloud: () => Promise<void>;
  refreshCloudProjects: () => Promise<void>;
  uploadCurrentWorkspaceToCloud: (
    name?: string,
    description?: string,
    orgId?: string | null,
  ) => Promise<string | null>;
  openCloudProject: (projectId: string) => Promise<void>;
  pushActiveCloudProject: (options?: { force?: boolean; message?: string }) => Promise<boolean>;
  resolveCloudConflictUseServer: () => void;
  deleteCloudProject: (projectId: string) => Promise<void>;
  loadActiveProjectShares: () => Promise<void>;
  createActiveProjectShare: (input: {
    title?: string;
    pinCurrentRevision?: boolean;
    expiresInDays?: number | null;
  }) => Promise<{ share: CloudShareLink; shareUrl: string } | null>;
  revokeActiveProjectShare: (projectId: string, shareId: string) => Promise<void>;
  openPublicShareLink: (slug: string, serverUrlOverride?: string) => Promise<void>;
  cloneSharedWorkspaceToLocal: () => void;
  exitSharedView: () => void;
  clearShareLoadError: () => void;
  restoreCloudBindingForProject: (projectId: string) => void;
  unlinkActiveCloudProject: () => void;
  compareCloudConflictVisualDiff: () => Promise<void>;

  // M2 团队空间、RBAC、云端历史版本回滚与异步评审评论 Actions
  refreshCloudOrgs: () => Promise<void>;
  setActiveOrgFilter: (filter: 'all' | 'personal' | string) => Promise<void>;
  openTeamModal: (orgId?: string | null) => Promise<void>;
  closeTeamModal: () => void;
  selectTeamOrg: (orgId: string | null) => Promise<void>;
  createCloudOrg: (name: string) => Promise<CloudOrganizationSummary | null>;
  createCloudOrgInvite: (input: {
    orgId: string;
    role: Exclude<CloudOrgRole, 'owner'>;
    email?: string | null;
    maxUses?: number;
    expiresInDays?: number;
  }) => Promise<CloudOrgInvite | null>;
  revokeCloudOrgInvite: (orgId: string, inviteId: string) => Promise<void>;
  acceptCloudOrgInvite: (code: string) => Promise<CloudOrganizationSummary | null>;
  updateCloudOrgMemberRole: (orgId: string, userId: string, role: CloudOrgRole) => Promise<void>;
  removeCloudOrgMember: (orgId: string, userId: string) => Promise<void>;
  openCloudRevisionsPanel: () => Promise<void>;
  closeCloudRevisionsPanel: () => void;
  loadActiveCloudRevisions: () => Promise<void>;
  compareCloudRevisionVisualDiff: (revision: number) => Promise<void>;
  rollbackActiveCloudProject: (targetRevision: number, message?: string) => Promise<boolean>;
  openCloudCommentsPanel: () => Promise<void>;
  closeCloudCommentsPanel: () => void;
  loadActiveCloudComments: () => Promise<void>;
  createCloudComment: (input: {
    targetType: CloudCommentTargetType;
    targetId: string;
    targetLabel?: string;
    parentCommentId?: string | null;
    body: string;
  }) => Promise<CloudReviewComment | null>;
  toggleCloudCommentStatus: (commentId: string, nextStatus: CloudCommentStatus) => Promise<void>;
  deleteCloudComment: (commentId: string) => Promise<void>;
}
