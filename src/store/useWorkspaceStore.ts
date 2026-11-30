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
import { serializeWorkspace } from '../core/engine/serializer';
import {
  findFlowForEndpoint,
  generateEndpointFlowDraft,
} from '../core/engine/sequenceLayout';
import { canPlaceEntityInView, evaluateRelationRule } from '../core/engine/viewRules';
import {
  DEFAULT_APP_PREFERENCES,
  loadAppPreferences,
  resolveEffectiveTheme,
  saveAppPreferences,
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
  BaseEntity,
  CacheDataStructure,
  CachePattern,
  DataModelKind,
  EdgeProjection,
  EndpointRef,
  Entity,
  EntityKind,
  EventFormat,
  Flow,
  FlowStep,
  LodLevel,
  NodeProjection,
  Point,
  Relation,
  RelationKind,
  RouterOptions,
  ValidationReport,
  ViewDocument,
  ViewKind,
  ViewportState,
  VisualGroup,
  WorkspaceState,
} from '../core/schema/types';
import { ID_PATTERN, SUPPORTED_SCHEMA_VERSION } from '../core/schema/constants';
import {
  APP_VERSION,
  GITHUB_RELEASES_URL,
  checkLatestRelease,
  type UpdateCheckResult,
} from '../utils/updateChecker';
import {
  isTauriDesktopRuntime,
  TauriNativeFsTransport,
} from '../utils/tauriBridge';
import { measureCardBounds } from '../core/engine/router';
import {
  applyCandidateDecisions,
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
  type GitRefOption,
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

export type ThemeMode = 'dark' | 'light';
export type StyleMode = 'engineering' | 'sketch';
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
export type SettingsTabId = 'appearance' | 'canvas' | 'workspace' | 'mcp' | 'shortcuts' | 'about';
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
let persistInFlight: Promise<void> | null = null;
let persistPendingFollowup = false;
let externalReloadTimer: ReturnType<typeof setTimeout> | null = null;
let externalReloadToken = 0;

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

export interface VisualDiffState {
  active: boolean;
  /** '__baseline__' 表示当前会话/磁盘基线；'snap_*' 表示本地快照；其余值为 Git ref（HEAD / HEAD~1 / 分支 / 标签 / Commit） */
  baseRef: string;
  baseLabel: string;
  baseWorkspace: WorkspaceState | null;
  availableRefs: GitRefOption[];
  dimUnchanged: boolean;
  showRemovedGhosts: boolean;
  loading: boolean;
  error: string | null;
}

const DEFAULT_VISUAL_DIFF_STATE: VisualDiffState = {
  active: false,
  baseRef: '__baseline__',
  baseLabel: '会话基线',
  baseWorkspace: null,
  availableRefs: [],
  dimUnchanged: true,
  showRemovedGhosts: true,
  loading: false,
  error: null,
};

export interface ArchitectureVersionEntry {
  id: string;
  shortLabel: string;
  message: string;
  author: string;
  timestamp: string;
  source: 'git' | 'snapshot';
  /** 仅本地快照模式存储完整序列化 YAML 字典；Git 模式按需通过 git show 读取 */
  files?: Record<string, string>;
}

export interface VersionHistoryState {
  panelOpen: boolean;
  backend: 'git' | 'snapshot';
  entries: ArchitectureVersionEntry[];
  loading: boolean;
  busy: boolean;
  error: string | null;
  notice: string | null;
}

const DEFAULT_VERSION_HISTORY_STATE: VersionHistoryState = {
  panelOpen: false,
  backend: 'snapshot',
  entries: [],
  loading: false,
  busy: false,
  error: null,
  notice: null,
};

const MAX_LOCAL_SNAPSHOTS = 25;

function getLocalSnapshotStorageKey(state: {
  storageMode: 'virtual' | 'native';
  nativeRootDir: string | null;
  activeProjectId: string | null;
  workspace: WorkspaceState;
}): string {
  if (state.storageMode === 'native' && state.nativeRootDir !== null) {
    return `arch_workbench_snapshots_v1:native:${state.nativeRootDir}`;
  }
  if (state.activeProjectId !== null) {
    return `arch_workbench_snapshots_v1:project:${state.activeProjectId}`;
  }
  return `arch_workbench_snapshots_v1:ws:${state.workspace.config.id}`;
}

function loadPersistedLocalSnapshots(storageKey: string): ArchitectureVersionEntry[] {
  if (typeof localStorage === 'undefined') return [];
  try {
    const raw = localStorage.getItem(storageKey);
    if (raw === null || raw.trim() === '') return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: ArchitectureVersionEntry[] = [];
    for (const item of parsed) {
      if (typeof item !== 'object' || item === null) continue;
      const rec = item as Record<string, unknown>;
      if (
        typeof rec['id'] === 'string' &&
        typeof rec['shortLabel'] === 'string' &&
        typeof rec['message'] === 'string' &&
        typeof rec['timestamp'] === 'string' &&
        typeof rec['files'] === 'object' &&
        rec['files'] !== null
      ) {
        const filesObj: Record<string, string> = {};
        for (const [k, v] of Object.entries(rec['files'] as Record<string, unknown>)) {
          if (typeof v === 'string') filesObj[k] = v;
        }
        out.push({
          id: rec['id'],
          shortLabel: rec['shortLabel'],
          message: rec['message'],
          author: typeof rec['author'] === 'string' ? rec['author'] : '本地快照',
          timestamp: rec['timestamp'],
          source: 'snapshot',
          files: filesObj,
        });
      }
    }
    return out.slice(0, MAX_LOCAL_SNAPSHOTS);
  } catch {
    return [];
  }
}

function persistLocalSnapshots(storageKey: string, entries: ArchitectureVersionEntry[]): void {
  if (typeof localStorage === 'undefined') return;
  try {
    const snapshots = entries
      .filter((e) => e.source === 'snapshot' && e.files !== undefined)
      .slice(0, MAX_LOCAL_SNAPSHOTS);
    localStorage.setItem(storageKey, JSON.stringify(snapshots));
  } catch {
    // ignore storage quota errors gracefully
  }
}

function areWorkspaceFileMapsEqual(
  a: Record<string, string> | undefined,
  b: Record<string, string> | undefined,
): boolean {
  if (a === undefined || b === undefined) return false;
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  if (aKeys.length !== bKeys.length) return false;
  for (const key of aKeys) {
    if (a[key] !== b[key]) return false;
  }
  return true;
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

  // 选中态（绝不触发路由重算）
  selectedEntityId: string | null;
  selectedEntityIds: string[];
  selectedEdgeId: string | null;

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
  /** 跨视图实体放置/连线规则阻断时的瞬态提示文案（绝不写盘） */
  lastRuleNotice: string | null;

  // 视觉外观与模式
  theme: ThemeMode;
  styleMode: StyleMode;
  zenMode: boolean;
  routerOptions: RouterOptions;
  appPreferences: AppPreferences;
  commandPaletteOpen: boolean;
  mcpConfigOpen: boolean;
  settingsOpen: boolean;
  settingsTab: SettingsTabId;
  routingXRayEnabled: boolean;

  // 软件更新状态
  updateCheckStatus: UpdateCheckStatus;
  updateInfo: UpdateCheckResult | null;
  updateError: string | null;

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
  toggleNodeLock: (entityId: string) => void;
  toggleNodeCollapsed: (entityId: string) => void;
  removeEntityFromActiveView: (entityId: string) => void;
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
  }) => string;
  deleteView: (viewId: string) => boolean;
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
  dispatchCommand: (envelope: CommandEnvelope) => void;
  updateEntity: (entityId: string, updater: (prev: Entity) => Entity, label?: string) => void;
  updateActiveView: (updater: (prev: ViewDocument) => ViewDocument, label: string) => void;
  undo: () => void;
  redo: () => void;

  // Selection
  selectEntity: (entityId: string | null) => void;
  toggleEntitySelection: (entityId: string) => void;
  setSelectedEntityIds: (entityIds: string[]) => void;
  selectEdge: (edgeId: string | null) => void;
  clearSelection: () => void;

  // Filtering & Flow Lens
  toggleChannel: (channel: RelationKind) => void;
  toggleConsolidateEdges: () => void;
  setActiveFlow: (flowId: string | null) => void;
  setActiveEnvOverlay: (envId: string | null) => void;
  toggleDomainSummaryMode: () => void;
  toggleMinimap: () => void;
  setActiveFlowStepOrder: (order: number | null) => void;
  stepActiveFlow: (direction: 1 | -1) => void;
  setEgoFocus: (focus: { entityId: string; hops: 1 | 2 } | null) => void;
  setImpactFocus: (focus: ImpactFocusState | null) => void;

  // Drawer controls
  toggleDrawerTab: (tab: DrawerTab) => void;
  openDrawer: (tab?: DrawerTab) => void;
  closeDrawer: () => void;
  setDrawerHeight: (height: number) => void;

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
  flushPersistNow: () => Promise<void>;
  resetVfsBaseline: () => Promise<void>;
  mountNativeWorkspace: (rootDir: string, transport: NativeFsTransport) => Promise<void>;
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
    tags?: string[];
  }) => Promise<ProjectEntry>;
  createLocalProjectFromTemplate: (input: {
    name: string;
    description?: string;
    templateId: ProjectTemplateId;
    tags?: string[];
  }) => Promise<{ ok: boolean; message: string }>;
  createProjectFromImportedWorkspace: (input: {
    name: string;
    description?: string;
    workspace: WorkspaceState;
    storageMode: 'local' | 'sandbox';
    tags?: string[];
  }) => Promise<{ ok: boolean; message: string }>;
  toggleProjectPinned: (projectId: string) => void;
  toggleProjectArchived: (projectId: string) => void;
  renameProject: (projectId: string, name: string, description?: string) => void;
  removeProjectFromList: (projectId: string) => void;
  discoverDefaultLocalProject: () => Promise<void>;
  /** v0.14 载入推荐内置架构契约治理规则至 .arch/rules.yaml（仅脏写 rules.yaml） */
  loadPresetArchitectureRules: () => number;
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
    lastRuleNotice: null,

    theme: initialEffectiveTheme,
    styleMode: initialAppPrefs.styleMode,
    zenMode: false,
    routerOptions: {
      ...DEFAULT_ROUTER_OPTIONS,
      crossingStyle: initialAppPrefs.crossingStyle,
    },
    appPreferences: initialAppPrefs,
    commandPaletteOpen: false,
    mcpConfigOpen: false,
    settingsOpen: false,
    settingsTab: 'appearance',
    routingXRayEnabled: false,

    updateCheckStatus: 'idle',
    updateInfo: null,
    updateError: null,
    workspaceOpenPrompt: null,

    setActiveView: (viewId) => {
      const state = get();
      if (state.workspace.views[viewId] === undefined) return;
      const existingVp = state.viewports[viewId];
      set({
        activeViewId: viewId,
        selectedEntityId: null,
        selectedEntityIds: [],
        selectedEdgeId: null,
        dragTransient: null,
        egoFocus: null,
        consolidateEdgesOverride: null,
        sequencePreviewMode: false,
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
      const nextZoom = zoomToDetail ? 1.35 : 1.05;
      const centerX = node.x + (node.width ?? 230) / 2;
      const centerY = node.y + (node.height ?? 100) / 2;

      // 仅更新瞬态 viewport，绝不写盘
      get().setViewport(targetView.id, {
        x: Math.round(vw / 2 - centerX * nextZoom),
        y: Math.round(vh / 2 - centerY * nextZoom),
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
          const midX = (srcNode.x + (srcNode.width ?? 230) / 2 + tgtNode.x + (tgtNode.width ?? 230) / 2) / 2;
          const midY = (srcNode.y + (srcNode.height ?? 100) / 2 + tgtNode.y + (tgtNode.height ?? 100) / 2) / 2;
          const nextZoom = 1;
          get().setViewport(activeView.id, {
            x: Math.round(vw / 2 - midX * nextZoom),
            y: Math.round(vh / 2 - midY * nextZoom),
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

      const nextView = structuredClone(view);
      nextView.nodes[entityId] = { x: placedX, y: placedY, pinned: true };
      get().dispatchCommand(
        createViewMutationCommand(
          view.id,
          `将 ${entity.name} 放入当前视图`,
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

      const nextView = structuredClone(view);
      delete nextView.nodes[entityId];
      const entityName = state.workspace.model.entities[entityId]?.name ?? entityId;
      get().dispatchCommand(
        createViewMutationCommand(
          view.id,
          `从视图移除 ${entityName}`,
          view,
          nextView,
        ),
      );
      if (state.selectedEntityId === entityId) {
        get().clearSelection();
      }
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
            : 'view_l2_';
      let seq = 1;
      let viewId = `${prefix}custom_${seq}`;
      while (usedIds.has(viewId)) {
        seq += 1;
        viewId = `${prefix}custom_${seq}`;
      }

      // 若指定 rootEntityId，则自动将模型中 parentId === rootEntityId 的子实体排布进新视图
      const nodes: ViewDocument['nodes'] = {};
      if (input.rootEntityId !== undefined) {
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

      const newView: ViewDocument = {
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
      return viewId;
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
      const lod = view.kind === 'er' ? 'detail' : 'standard';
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
            tech: ['PostgreSQL 16'],
            spec: { engine: 'PostgreSQL 16', topology: 'Multi-AZ' },
          } satisfies BaseEntity<'database'>;
          break;
        case 'cache':
          newEntity = {
            id: newId,
            kind: 'cache',
            name: `${label} ${seq}`,
            tech: ['Redis 7.2'],
            spec: { engine: 'Redis 7.2', topology: 'Cluster', evictionPolicy: 'allkeys-lru' },
          } satisfies BaseEntity<'cache'>;
          break;
        case 'queue':
          newEntity = {
            id: newId,
            kind: 'queue',
            name: `${label} ${seq}`,
            tech: ['Kafka 3.7'],
            spec: { engine: 'Kafka 3.7', deliverySemantics: 'At-least-once', retention: '7d' },
          } satisfies BaseEntity<'queue'>;
          break;
        case 'gateway':
          newEntity = {
            id: newId,
            kind: 'gateway',
            name: `${label} ${seq}`,
            tech: ['Envoy 1.31', 'HTTP/2'],
            spec: { runtime: 'Envoy 1.31', authMode: 'JWT' },
          } satisfies BaseEntity<'gateway'>;
          break;
        case 'external':
          newEntity = {
            id: newId,
            kind: 'external',
            name: `${label} ${seq}`,
            spec: { vendor: 'Third-Party', degradable: true },
          } satisfies BaseEntity<'external'>;
          break;
        case 'component':
          newEntity = {
            id: newId,
            kind: 'component',
            name: preset?.name !== undefined && preset.name.trim() !== '' ? `${preset.name} ${seq}` : `${label} ${seq}`,
            ...(autoParentId !== undefined ? { parentId: autoParentId } : {}),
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
            tech: ['Go 1.23', 'gRPC'],
            spec: { runtime: 'Go 1.23', deployKind: 'Stateless', tier: 'P1' },
          } satisfies BaseEntity<'service'>;
          break;
      }

      const grid = state.workspace.config.preferences.gridSize || 20;
      const snappedX = Math.round(worldX / grid) * grid;
      const snappedY = Math.round(worldY / grid) * grid;

      const nodeProj: NodeProjection = { x: snappedX, y: snappedY, pinned: true };

      get().dispatchCommand({
        commandId: nextCommandId('model'),
        timestamp: Date.now(),
        track: 'model',
        viewId: view.id,
        label: `新建 ${newEntity.name}`,
        doOps: [
          { target: 'entity', action: 'upsert', id: newId, value: structuredClone(newEntity) },
          { target: 'view_node', action: 'upsert', viewId: view.id, id: newId, value: nodeProj },
        ],
        undoOps: [
          { target: 'view_node', action: 'delete', viewId: view.id, id: newId },
          { target: 'entity', action: 'delete', id: newId },
        ],
      });

      set({
        selectedEntityId: newId,
        selectedEntityIds: [newId],
        selectedEdgeId: null,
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

      const sourceBounds = measureCardBounds(sourceEntity, sourceNode.x, sourceNode.y, 'standard');
      const targetX = Math.round(sourceNode.x + (sourceNode.width ?? sourceBounds.width) + 140);
      let targetY = Math.round(sourceNode.y);
      // 避让已有同列重叠节点
      for (let tries = 0; tries < 20; tries += 1) {
        const collides = Object.values(view.nodes).some(
          (n) => Math.abs(n.x - targetX) < 160 && Math.abs(n.y - targetY) < 96,
        );
        if (!collides) break;
        targetY += 120;
      }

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
        x: Math.round(minX - pad),
        y: Math.round(minY - pad),
        width: Math.round(maxX - minX + pad * 2),
        height: Math.round(maxY - minY + pad * 2),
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
      return true;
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

    updateActiveView: (updater, label) => {
      const state = get();
      const prev = state.workspace.views[state.activeViewId];
      if (prev === undefined) return;
      const next = updater(structuredClone(prev));
      const envelope = createViewMutationCommand(prev.id, label, prev, next);
      get().dispatchCommand(envelope);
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

    selectEntity: (entityId) => {
      set((state) => ({
        selectedEntityId: entityId,
        selectedEntityIds: entityId !== null ? [entityId] : [],
        selectedEdgeId: null,
        flowEditorOpen: entityId !== null ? false : state.flowEditorOpen,
        flowRecordingMode: entityId !== null ? false : state.flowRecordingMode,
      }));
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
        };
      });
    },

    setSelectedEntityIds: (entityIds) => {
      set({
        selectedEntityIds: entityIds,
        selectedEntityId: entityIds.length === 1 ? (entityIds[0] ?? null) : null,
        selectedEdgeId: null,
      });
    },

    selectEdge: (edgeId) => {
      set((state) => ({
        selectedEdgeId: edgeId,
        selectedEntityId: null,
        selectedEntityIds: [],
        flowEditorOpen: edgeId !== null ? false : state.flowEditorOpen,
        flowRecordingMode: edgeId !== null ? false : state.flowRecordingMode,
      }));
    },

    clearSelection: () => {
      set({
        selectedEntityId: null,
        selectedEntityIds: [],
        selectedEdgeId: null,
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

    setActiveFlowStepOrder: (order) => {
      set({ activeFlowStepOrder: order });
    },

    stepActiveFlow: (direction) => {
      const state = get();
      if (state.activeFlowId === null) return;
      const flow = state.workspace.model.flows[state.activeFlowId];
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

    toggleTheme: () => {
      const next: ThemeMode = get().theme === 'dark' ? 'light' : 'dark';
      syncDocumentTheme(next);
      const nextPrefs: AppPreferences = {
        ...get().appPreferences,
        themePreference: next,
      };
      saveAppPreferences(nextPrefs);
      set({ theme: next, appPreferences: nextPrefs });
    },

    setThemePreference: (pref) => {
      const effective = resolveEffectiveTheme(pref);
      syncDocumentTheme(effective);
      const nextPrefs: AppPreferences = {
        ...get().appPreferences,
        themePreference: pref,
      };
      saveAppPreferences(nextPrefs);
      set({ theme: effective, appPreferences: nextPrefs });
    },

    syncSystemTheme: () => {
      const pref = get().appPreferences.themePreference;
      if (pref !== 'system') return;
      const effective = resolveEffectiveTheme('system');
      if (effective !== get().theme) {
        syncDocumentTheme(effective);
        set({ theme: effective });
      }
    },

    toggleStyleMode: () => {
      const next: StyleMode =
        get().styleMode === 'engineering' ? 'sketch' : 'engineering';
      const nextPrefs: AppPreferences = { ...get().appPreferences, styleMode: next };
      saveAppPreferences(nextPrefs);
      set({ styleMode: next, appPreferences: nextPrefs });
    },

    toggleZenMode: () => {
      set((state) => ({ zenMode: !state.zenMode }));
    },

    setGridSize: (size) => {
      const clamped = Math.max(8, Math.min(80, Math.round(size)));
      const nextWs = structuredClone(get().workspace);
      nextWs.config.preferences.gridSize = clamped;
      set({ workspace: nextWs });
      schedulePersist();
    },

    updateAppPreferences: (patch) => {
      const nextPrefs: AppPreferences = { ...get().appPreferences, ...patch };
      saveAppPreferences(nextPrefs);
      set({ appPreferences: nextPrefs });
    },

    resetAppPreferences: () => {
      const defaults: AppPreferences = { ...DEFAULT_APP_PREFERENCES };
      const effective = resolveEffectiveTheme(defaults.themePreference);
      syncDocumentTheme(effective);
      saveAppPreferences(defaults);
      const nextWs = structuredClone(get().workspace);
      nextWs.config.preferences.gridSize = 20;
      set({
        theme: effective,
        styleMode: defaults.styleMode,
        routerOptions: {
          ...DEFAULT_ROUTER_OPTIONS,
          crossingStyle: defaults.crossingStyle,
        },
        appPreferences: defaults,
        workspace: nextWs,
      });
      schedulePersist();
    },

    clearSandboxProjects: () => {
      const state = get();
      for (const proj of state.projects) {
        if (proj.kind === 'sandbox') {
          deleteSandboxWorkspaceFiles(proj.id);
        }
      }
      const remaining = state.projects.filter((p) => p.kind !== 'sandbox');
      saveProjectRegistry(remaining);
      const activeStillExists = remaining.some((p) => p.id === state.activeProjectId);
      set({
        projects: remaining,
        activeProjectId: activeStillExists ? state.activeProjectId : (remaining[0]?.id ?? null),
      });
    },

    setZenMode: (value) => {
      set({ zenMode: value });
    },

    setRouterOptions: (patch) => {
      set((state) => ({
        routerOptions: {
          ...state.routerOptions,
          ...patch,
        },
      }));
    },

    resetRouterOptions: () => {
      set({ routerOptions: { ...DEFAULT_ROUTER_OPTIONS } });
    },

    openCommandPalette: () => {
      set({ commandPaletteOpen: true });
    },

    closeCommandPalette: () => {
      set({ commandPaletteOpen: false });
    },

    openMcpConfig: () => {
      set({ mcpConfigOpen: true });
    },

    closeMcpConfig: () => {
      set({ mcpConfigOpen: false });
    },

    openSettings: (tab) => {
      set((state) => ({
        settingsOpen: true,
        settingsTab: tab ?? state.settingsTab,
      }));
    },

    setSettingsTab: (tab) => {
      set({ settingsTab: tab });
    },

    closeSettings: () => {
      set({ settingsOpen: false });
    },

    checkForUpdates: async (options) => {
      if (get().updateCheckStatus === 'checking' || get().updateCheckStatus === 'downloading') {
        return;
      }
      if (options?.silent !== true) {
        set({ updateCheckStatus: 'checking', updateError: null });
      }
      try {
        const info = await checkLatestRelease();
        set({
          updateInfo: info,
          updateError: null,
          updateCheckStatus: info.hasUpdate ? 'available' : 'up_to_date',
        });
      } catch (err) {
        if (options?.silent === true) {
          // 启动静默检查失败时不打扰用户
          return;
        }
        set({
          updateCheckStatus: 'error',
          updateError: err instanceof Error ? err.message : String(err),
        });
      }
    },

    installLatestUpdate: async () => {
      const info = get().updateInfo;
      const targetUrl = info?.downloadUrl ?? info?.releaseUrl ?? GITHUB_RELEASES_URL;
      const assetName =
        info?.assetName ?? `Arch Workbench_${info?.latestVersion ?? APP_VERSION}_x64-setup.exe`;

      if (isTauriDesktopRuntime()) {
        const transport = new TauriNativeFsTransport();
        if (info?.downloadUrl !== null && info?.downloadUrl !== undefined) {
          set({ updateCheckStatus: 'downloading', updateError: null });
          try {
            // 安装器拉起后宿主将立即 exit(0)，先刷盘防止 400ms 防抖内的编辑丢失
            await get().flushPersistNow();
            await transport.downloadAndRunInstaller(
              info.downloadUrl,
              assetName,
              info.expectedSha256,
            );
            return;
          } catch (err) {
            set({
              updateCheckStatus: 'error',
              updateError: err instanceof Error ? err.message : String(err),
            });
            return;
          }
        }
        try {
          await transport.openExternalUrl(targetUrl);
        } catch (err) {
          set({
            updateCheckStatus: 'error',
            updateError: err instanceof Error ? err.message : String(err),
          });
        }
        return;
      }

      if (typeof window !== 'undefined') {
        window.open(targetUrl, '_blank', 'noopener,noreferrer');
      }
    },

    openReleasesPage: async () => {
      const url = get().updateInfo?.releaseUrl ?? GITHUB_RELEASES_URL;
      if (isTauriDesktopRuntime()) {
        try {
          const transport = new TauriNativeFsTransport();
          await transport.openExternalUrl(url);
          return;
        } catch {
          // fallback to window.open
        }
      }
      if (typeof window !== 'undefined') {
        window.open(url, '_blank', 'noopener,noreferrer');
      }
    },

    toggleCommandPalette: () => {
      set((state) => ({ commandPaletteOpen: !state.commandPaletteOpen }));
    },

    toggleRoutingXRay: () => {
      set((state) => ({ routingXRayEnabled: !state.routingXRayEnabled }));
    },

    setRoutingXRay: (value) => {
      set({ routingXRayEnabled: value });
    },

    flushPersistNow: async () => {
      cancelScheduledPersist();
      // Single-flight 串行锁：避免并发 writeWorkspace 互相竞态覆盖
      if (persistInFlight !== null) {
        persistPendingFollowup = true;
        await persistInFlight;
        return;
      }

      const runOnce = async (): Promise<void> => {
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
              serializeWorkspace(snapshotWorkspace),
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
        } catch (err) {
          if (err instanceof HardValidationError) {
            set({
              validationReport: err.report,
              lastPersistError: err.message,
            });
          } else {
            set({
              lastPersistError: err instanceof Error ? err.message : String(err),
            });
          }
        }
      };

      const loop = (async () => {
        do {
          persistPendingFollowup = false;
          await runOnce();
        } while (persistPendingFollowup);
      })();

      persistInFlight = loop;
      try {
        await loop;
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
      // 切换工作区前先冲刷待持久化防抖队列，防止最后一次编辑静默丢失
      if (persistTimer !== null) {
        await get().flushPersistNow();
      }
      cancelPendingExternalReload();
      const prevNative = get().nativeFs;
      prevNative?.dispose();

      const adapter = new NativeFsAdapter(transport);
      const opened = await adapter.openWorkspace(rootDir);
      const statuses = await adapter.getFileStatuses();
      const initialStagingRaw = await adapter.readFile(WORKSPACE_FILE_PATHS.STAGING_CANDIDATES);
      const initialStaging =
        initialStagingRaw !== null ? parseStagingDocument(initialStagingRaw) : null;

      // 监听外部磁盘热重载：100ms 防抖 + 版本令牌防乱序 + 校验 adapter 归属 + 清空过期 Undo 栈 + 清理悬空选中态
      adapter.onExternalChange(() => {
        if (get().nativeFs !== adapter) return;
        cancelScheduledPersist();
        if (externalReloadTimer !== null) {
          clearTimeout(externalReloadTimer);
        }
        const token = ++externalReloadToken;
        externalReloadTimer = setTimeout(() => {
          externalReloadTimer = null;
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
            });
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
          await get().mountNativeWorkspace(target.rootDir, transport);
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

      // 沙盒项目：切出本地项目前先冲刷未落盘防抖队列，再断开本地监听
      if (persistTimer !== null) {
        await get().flushPersistNow();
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

    createLocalProjectFromTemplate: async (input) => {
      if (!isTauriDesktopRuntime()) {
        return {
          ok: false,
          message: '当前为浏览器模式，无法直接在本地磁盘创建目录项目；请改选「沙盒项目」或在桌面端操作。',
        };
      }
      const transport = new TauriNativeFsTransport();
      const pickedDir = await transport.pickDirectory();
      if (pickedDir === null) {
        return { ok: false, message: '已取消选择目录' };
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
        const name = input.name.trim() || 'New Architecture Project';
        const ws = createWorkspaceFromTemplate(
          input.templateId,
          name,
          input.description,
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
        const pickedDir = await transport.pickDirectory();
        if (pickedDir === null) {
          return { ok: false, message: '已取消选择目录' };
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

    openVisualDiff: async (requestedBaseRef) => {
      const state = get();
      const baselineOpt: GitRefOption = {
        refName: '__baseline__',
        label: state.storageMode === 'native' ? '工作区打开基线' : '会话基线',
        kind: 'baseline',
      };

      let gitRefs: GitRefOption[] = [];
      const isNativeGit =
        state.storageMode === 'native' &&
        state.nativeFs !== null &&
        state.nativeFs.getCachedGitStatus().isGitRepo;
      if (isNativeGit && state.nativeFs !== null) {
        try {
          gitRefs = await state.nativeFs.listGitRefs();
        } catch {
          gitRefs = [];
        }
      }

      // 本地快照模式下，把所有已保存快照也纳入对比基线列表
      const snapshotKey = getLocalSnapshotStorageKey(state);
      const localSnaps = isNativeGit
        ? []
        : state.versionHistory.entries.some((e) => e.source === 'snapshot')
          ? state.versionHistory.entries.filter((e) => e.source === 'snapshot')
          : loadPersistedLocalSnapshots(snapshotKey);
      const snapshotRefs: GitRefOption[] = localSnaps.map((snap) => ({
        refName: snap.id,
        label: `${snap.shortLabel} · ${snap.message.slice(0, 36)}`,
        kind: 'commit',
      }));

      const availableRefs: GitRefOption[] = [baselineOpt, ...gitRefs, ...snapshotRefs];
      const defaultRef = gitRefs.some((r) => r.refName === 'HEAD')
        ? 'HEAD'
        : snapshotRefs[0]?.refName ?? '__baseline__';
      const targetRef =
        requestedBaseRef !== undefined && requestedBaseRef.trim() !== ''
          ? requestedBaseRef.trim()
          : state.visualDiff.active
            ? state.visualDiff.baseRef
            : defaultRef;
      const targetLabel =
        availableRefs.find((r) => r.refName === targetRef)?.label ??
        state.versionHistory.entries.find((e) => e.id === targetRef)?.shortLabel ??
        targetRef;

      set((prev) => ({
        activeFlowId: null,
        activeFlowStepOrder: null,
        egoFocus: null,
        impactFocus: null,
        visualDiff: {
          ...prev.visualDiff,
          active: true,
          baseRef: targetRef,
          baseLabel: targetLabel,
          availableRefs,
          loading: true,
          error: null,
        },
      }));

      try {
        let baseFiles: Record<string, string>;
        if (targetRef === '__baseline__') {
          baseFiles =
            state.storageMode === 'native' && state.nativeFs !== null
              ? state.nativeFs.getBaselineFiles()
              : state.vfs.getBaselineFiles();
        } else if (targetRef.startsWith('snap_')) {
          const snap =
            localSnaps.find((e) => e.id === targetRef) ??
            get().versionHistory.entries.find((e) => e.id === targetRef);
          if (snap?.files === undefined) {
            throw new Error(`未找到本地快照 "${targetRef}"`);
          }
          baseFiles = snap.files;
        } else if (state.storageMode === 'native' && state.nativeFs !== null) {
          baseFiles = await state.nativeFs.loadWorkspaceFilesAtGitRef(targetRef);
        } else {
          throw new Error('浏览器沙盒模式支持对比「会话基线」与「本地快照」；请打开本地 Git 仓库使用 Git 分支/提交对比。');
        }

        const parsed = deserializeWorkspaceWithDiagnostics(baseFiles);
        set((prev) => ({
          visualDiff: {
            ...prev.visualDiff,
            active: true,
            baseRef: targetRef,
            baseLabel: targetLabel,
            baseWorkspace: parsed.workspace,
            availableRefs,
            loading: false,
            error: null,
          },
        }));
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        set((prev) => ({
          visualDiff: {
            ...prev.visualDiff,
            active: true,
            baseRef: targetRef,
            baseLabel: targetLabel,
            baseWorkspace: null,
            availableRefs,
            loading: false,
            error: msg,
          },
        }));
      }
    },

    closeVisualDiff: () => {
      set({ visualDiff: { ...DEFAULT_VISUAL_DIFF_STATE } });
    },

    setVisualDiffOptions: (patch) => {
      set((prev) => ({
        visualDiff: {
          ...prev.visualDiff,
          ...patch,
        },
      }));
    },

    refreshVersionHistory: async () => {
      const state = get();
      const isNativeGit =
        state.storageMode === 'native' &&
        state.nativeFs !== null &&
        state.nativeFs.getCachedGitStatus().isGitRepo;

      set((prev) => ({
        versionHistory: {
          ...prev.versionHistory,
          backend: isNativeGit ? 'git' : 'snapshot',
          loading: true,
          error: null,
        },
      }));

      if (isNativeGit && state.nativeFs !== null) {
        try {
          const commits = await state.nativeFs.listArchCommits(40);
          const entries: ArchitectureVersionEntry[] = commits.map((c) => ({
            id: c.hash,
            shortLabel: c.shortHash,
            message: c.message,
            author: c.author,
            timestamp: c.timestamp,
            source: 'git',
          }));
          set((prev) => ({
            versionHistory: {
              ...prev.versionHistory,
              backend: 'git',
              entries,
              loading: false,
              error: null,
            },
          }));
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          set((prev) => ({
            versionHistory: {
              ...prev.versionHistory,
              backend: 'git',
              loading: false,
              error: msg,
            },
          }));
        }
        return;
      }

      // 沙盒或非 Git 本地目录：使用本地不可变快照列表（首次打开自动记录初始基线 v0）
      const storageKey = getLocalSnapshotStorageKey(state);
      let entries = loadPersistedLocalSnapshots(storageKey);
      if (entries.length === 0) {
        const baselineFiles =
          state.storageMode === 'native' && state.nativeFs !== null
            ? state.nativeFs.getBaselineFiles()
            : state.vfs.getBaselineFiles();
        const initialSnap: ArchitectureVersionEntry = {
          id: `snap_base_${Date.now().toString(36)}`,
          shortLabel: 'v0',
          message: '初始基线快照',
          author: '本地快照',
          timestamp: new Date().toISOString(),
          source: 'snapshot',
          files:
            Object.keys(baselineFiles).length > 0
              ? baselineFiles
              : serializeWorkspace(state.workspace),
        };
        entries = [initialSnap];
        persistLocalSnapshots(storageKey, entries);
      }
      set((prev) => ({
        versionHistory: {
          ...prev.versionHistory,
          backend: 'snapshot',
          entries,
          loading: false,
          error: null,
        },
      }));
    },

    openVersionHistory: async () => {
      set((prev) => ({
        leftNavOpen: true,
        leftNavTab: 'versions',
        editingAdrId: null,
        versionHistory: {
          ...prev.versionHistory,
          panelOpen: true,
          error: null,
          notice: null,
        },
      }));
      await get().refreshVersionHistory();
    },

    closeVersionHistory: () => {
      set((prev) => ({
        leftNavOpen: prev.leftNavTab === 'versions' ? false : prev.leftNavOpen,
        versionHistory: {
          ...prev.versionHistory,
          panelOpen: false,
          error: null,
        },
      }));
    },

    toggleVersionHistory: async () => {
      const st = get();
      if (st.leftNavOpen && st.leftNavTab === 'versions') {
        st.closeVersionHistory();
      } else {
        await st.openVersionHistory();
      }
    },

    saveArchitectureVersion: async (rawMessage) => {
      const trimmed = rawMessage.trim();
      if (trimmed === '') {
        const error = '请输入版本说明（例如：feat(arch): 新增支付风控服务）';
        set((prev) => ({
          versionHistory: { ...prev.versionHistory, error, notice: null },
        }));
        return { ok: false, error };
      }

      set((prev) => ({
        versionHistory: { ...prev.versionHistory, busy: true, error: null, notice: null },
      }));

      try {
        await get().flushPersistNow();
        const latest = get();
        if (latest.validationReport.hasHardErrors) {
          const error = '当前存在契约硬错误（Hard Error），请先在底部「契约校验」中修复后再保存版本。';
          set((prev) => ({
            versionHistory: { ...prev.versionHistory, busy: false, error },
          }));
          return { ok: false, error };
        }

        const isNativeGit =
          latest.storageMode === 'native' &&
          latest.nativeFs !== null &&
          latest.nativeFs.getCachedGitStatus().isGitRepo;

        if (isNativeGit && latest.nativeFs !== null) {
          const created = await latest.nativeFs.commitArchVersion(trimmed);
          const nextStatuses = await latest.nativeFs.getFileStatuses();
          const nextBranch = latest.nativeFs.getCachedGitStatus().branch;
          const entry: ArchitectureVersionEntry = {
            id: created.hash,
            shortLabel: created.shortHash,
            message: created.message,
            author: created.author,
            timestamp: created.timestamp,
            source: 'git',
          };
          const notice = `已保存架构版本 ${entry.shortLabel}（仅提交 .arch/，未改动业务代码）`;
          set((prev) => ({
            fileStatuses: nextStatuses,
            gitBranch: nextBranch,
            lastRuleNotice: notice,
            versionHistory: {
              ...prev.versionHistory,
              backend: 'git',
              busy: false,
              error: null,
              notice,
            },
          }));
          await get().refreshVersionHistory();
          if (get().visualDiff.active) {
            await get().openVisualDiff(get().visualDiff.baseRef);
          }
          return { ok: true, entry };
        }

        // 沙盒或非 Git 目录：创建不可变本地版本快照并同步刷新基线
        const storageKey = getLocalSnapshotStorageKey(latest);
        let existing =
          latest.versionHistory.entries.some((e) => e.source === 'snapshot')
            ? latest.versionHistory.entries.filter((e) => e.source === 'snapshot')
            : loadPersistedLocalSnapshots(storageKey);

        const currentFiles = serializeWorkspace(latest.workspace);
        if (existing[0] !== undefined && areWorkspaceFileMapsEqual(existing[0].files, currentFiles)) {
          const error = `当前架构与最新快照 ${existing[0].shortLabel} 完全一致，暂无新增改动可保存。`;
          set((prev) => ({
            versionHistory: { ...prev.versionHistory, busy: false, error },
          }));
          return { ok: false, error };
        }

        const nextSeq = existing.reduce((max, item) => {
          const m = /^v(\d+)$/.exec(item.shortLabel);
          const n = m?.[1] !== undefined ? Number(m[1]) : 0;
          return Number.isFinite(n) && n > max ? n : max;
        }, 0) + 1;

        const entry: ArchitectureVersionEntry = {
          id: `snap_${Date.now().toString(36)}_${nextSeq}`,
          shortLabel: `v${nextSeq}`,
          message: trimmed,
          author: '本地快照',
          timestamp: new Date().toISOString(),
          source: 'snapshot',
          files: currentFiles,
        };
        existing = [entry, ...existing].slice(0, MAX_LOCAL_SNAPSHOTS);
        persistLocalSnapshots(storageKey, existing);

        if (latest.storageMode === 'native' && latest.nativeFs !== null) {
          await latest.nativeFs.resetBaseline();
        } else {
          await latest.vfs.resetBaseline();
        }
        const nextStatuses =
          latest.storageMode === 'native' && latest.nativeFs !== null
            ? await latest.nativeFs.getFileStatuses()
            : await latest.vfs.getFileStatuses();

        const notice = `已保存本地架构快照 ${entry.shortLabel}：${entry.message}`;
        set((prev) => ({
          fileStatuses: nextStatuses,
          lastRuleNotice: notice,
          versionHistory: {
            ...prev.versionHistory,
            backend: 'snapshot',
            entries: existing,
            busy: false,
            error: null,
            notice,
          },
        }));
        if (get().visualDiff.active) {
          await get().openVisualDiff(entry.id);
        }
        return { ok: true, entry };
      } catch (err) {
        const error = err instanceof Error ? err.message : String(err);
        set((prev) => ({
          versionHistory: { ...prev.versionHistory, busy: false, error, notice: null },
        }));
        return { ok: false, error };
      }
    },

    compareWithVersion: async (versionId) => {
      await get().openVisualDiff(versionId);
      set((prev) => ({
        versionHistory: { ...prev.versionHistory, panelOpen: false },
      }));
    },

    rollbackToVersion: async (versionId) => {
      set((prev) => ({
        versionHistory: { ...prev.versionHistory, busy: true, error: null, notice: null },
      }));

      try {
        await get().flushPersistNow();
        const state = get();
        const isNativeGit =
          state.storageMode === 'native' &&
          state.nativeFs !== null &&
          state.nativeFs.getCachedGitStatus().isGitRepo;

        let targetFiles: Record<string, string>;
        let targetLabel = versionId;

        if (versionId === '__baseline__') {
          targetFiles =
            state.storageMode === 'native' && state.nativeFs !== null
              ? state.nativeFs.getBaselineFiles()
              : state.vfs.getBaselineFiles();
          targetLabel = state.storageMode === 'native' ? '工作区基线' : '会话基线';
        } else if (versionId.startsWith('snap_')) {
          const storageKey = getLocalSnapshotStorageKey(state);
          const pool =
            state.versionHistory.entries.some((e) => e.id === versionId)
              ? state.versionHistory.entries
              : loadPersistedLocalSnapshots(storageKey);
          const found = pool.find((e) => e.id === versionId);
          if (found?.files === undefined) {
            throw new Error(`未找到可回退的本地快照 "${versionId}"`);
          }
          targetFiles = found.files;
          targetLabel = `${found.shortLabel} (${found.message})`;
        } else if (isNativeGit && state.nativeFs !== null) {
          targetFiles = await state.nativeFs.loadWorkspaceFilesAtGitRef(versionId);
          const match = state.versionHistory.entries.find((e) => e.id === versionId);
          targetLabel = match !== undefined ? `${match.shortLabel} (${match.message})` : versionId;
        } else {
          throw new Error('当前工作区不支持从该 Git 引用回退版本');
        }

        if (Object.keys(targetFiles).length === 0) {
          throw new Error(`目标版本 "${targetLabel}" 不包含有效的 .arch/ 文件`);
        }

        const parsed = deserializeWorkspaceWithDiagnostics(targetFiles);
        const report = validateWorkspace(parsed.workspace, {
          rawEntityFileSource: parsed.rawEntityFileSource,
          extraDiagnostics: parsed.diagnostics,
        });
        if (report.hasHardErrors) {
          throw new Error(
            `目标版本 "${targetLabel}" 存在契约硬错误（${report.errors[0]?.code ?? 'E_INVALID'}），已阻止回退以保护工作区。`,
          );
        }

        if (state.storageMode === 'native' && state.nativeFs !== null) {
          await state.nativeFs.writeWorkspace(parsed.workspace, {
            rawEntityFileSource: parsed.rawEntityFileSource,
            extraDiagnostics: parsed.diagnostics,
          });
        } else {
          await state.vfs.writeWorkspace(parsed.workspace, {
            rawEntityFileSource: parsed.rawEntityFileSource,
            extraDiagnostics: parsed.diagnostics,
          });
          if (state.activeProjectId !== null) {
            saveSandboxWorkspaceFiles(
              state.activeProjectId,
              serializeWorkspace(parsed.workspace),
            );
          }
        }

        const nextStatuses =
          state.storageMode === 'native' && state.nativeFs !== null
            ? await state.nativeFs.getFileStatuses()
            : await state.vfs.getFileStatuses();

        const stagingRaw = targetFiles[WORKSPACE_FILE_PATHS.STAGING_CANDIDATES];
        const curActiveViewId = state.activeViewId;
        const nextActiveViewId =
          parsed.workspace.views[curActiveViewId] !== undefined
            ? curActiveViewId
            : parsed.workspace.views[parsed.workspace.config.defaultViewId] !== undefined
              ? parsed.workspace.config.defaultViewId
              : (Object.keys(parsed.workspace.views)[0] ?? curActiveViewId);

        dispatcher.clear();
        const notice = `已安全回退架构至版本 ${targetLabel}（仅恢复 .arch/，可随时保存为新版本或对比差异）`;
        set((prev) => ({
          workspace: parsed.workspace,
          activeViewId: nextActiveViewId,
          rawEntityFileSource: parsed.rawEntityFileSource,
          validationReport: report,
          stagingDoc: stagingRaw !== undefined ? parseStagingDocument(stagingRaw) : null,
          fileStatuses: nextStatuses,
          history: dispatcher.getSnapshot(nextActiveViewId),
          selectedEntityId: null,
          selectedEntityIds: [],
          selectedEdgeId: null,
          activeFlowId: null,
          activeFlowStepOrder: null,
          egoFocus: null,
          impactFocus: null,
          lastPersistError: null,
          lastRuleNotice: notice,
          versionHistory: {
            ...prev.versionHistory,
            busy: false,
            error: null,
            notice,
          },
        }));

        if (get().visualDiff.active) {
          await get().openVisualDiff(get().visualDiff.baseRef);
        }
        return { ok: true };
      } catch (err) {
        const error = err instanceof Error ? err.message : String(err);
        set((prev) => ({
          versionHistory: { ...prev.versionHistory, busy: false, error, notice: null },
        }));
        return { ok: false, error };
      }
    },
  };
});
