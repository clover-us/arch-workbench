import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  AlignCenterHorizontal,
  AlignCenterVertical,
  AlignEndHorizontal,
  AlignEndVertical,
  AlignHorizontalSpaceAround,
  AlignStartHorizontal,
  AlignStartVertical,
  AlignVerticalSpaceAround,
  ArrowDownRight,
  ArrowLeftRight,
  Boxes,
  Check,
  Cog,
  Command,
  Copy,
  Cpu,
  Crosshair,
  Database,
  Download,
  EyeOff,
  FoldVertical,
  FolderPlus,
  GitBranchPlus,
  Globe,
  HardDrive,
  Hash,
  KeyRound,
  LayoutGrid,
  Link2,
  ListOrdered,
  Lock,
  Maximize2,
  Pencil,
  Plug,
  Plus,
  Radar,
  Radio,
  Redo2,
  RotateCcw,
  Scan,
  ScrollText,
  Send,
  Server,
  Shield,
  Sliders,
  Table2,
  Trash2,
  Undo2,
  UnfoldVertical,
  Unlock,
  X,
} from 'lucide-react';
import { computeServiceBoundaryContext } from '../../core/engine/boundaryContext';
import {
  applyAxisGridLock,
  computeDraggedSegmentWaypoints,
  computeSnapGuides,
  type SnapGuideLine,
} from '../../core/engine/hybridRouting';
import {
  analyzeEntityImpact,
  formatImpactReportMarkdown,
  type ImpactDirection,
  type ImpactRiskLevel,
} from '../../core/engine/impactAnalysis';
import { applyEnvironmentOverlayToModel } from '../../core/engine/overlays';
import { projectView, resolveVisibleAncestor } from '../../core/engine/projection';
import { measureCardBounds, routeViewEdges } from '../../core/engine/router';
import { resolveViewContextKind, type ViewContextKind } from '../../core/engine/viewRules';
import {
  CACHE_KEY_PRESETS,
  ER_TABLE_PRESETS,
  EVENT_SCHEMA_PRESETS,
  SERVICE_COMPONENT_PRESETS,
  type ContextualPresetItem,
} from './palettePresets';
import {
  computeVisualDiffOverlay,
  resolveRenderedEdgeDiffStatus,
} from '../../core/engine/visualDiff';
import { computeGroupL2BadgeMap } from './canvasHelpers';
import type {
  EntityKind,
  GroupTone,
  Point,
  ProjectionFilterOptions,
  Rect,
  ViewportState,
  VisualGroup,
} from '../../core/schema/types';
import { shouldSilenceGlobalShortcut } from '../../store/commandSearch';
import {
  resolveLodFromZoom,
  useWorkspaceStore,
  type EntityCreationPreset,
} from '../../store/useWorkspaceStore';
import { getZoomFactorForSensitivity } from '../../utils/appPreferences';
import { downloadDualThemeSvg } from '../../utils/exportDownload';
import { CanvasMinimap } from './CanvasMinimap';
import { EdgeLayer, type EdgeDragPreview } from './EdgeLayer';
import { EntityCard, type CardPortSide } from './EntityCard';
import {
  DND_COMPONENT_PRESET_MIME,
  DND_ENTITY_KIND_MIME,
  DND_EXISTING_ENTITY_MIME,
} from './LeftNavRail';
import { RoutingXRayLayer, RoutingXRayTunerCard } from './RoutingXRayLayer';
import { ServiceBoundaryLayer } from './ServiceBoundaryLayer';
import {
  VisualDiffFloatingBar,
  VisualDiffGhostsSvg,
} from './VisualDiffLayer';
import {
  VisualGroupLayer,
  type GroupDragTransient,
  type GroupResizeCorner,
} from './VisualGroupLayer';

const MIN_ZOOM = 0.25;
const MAX_ZOOM = 2.5;

function isEditableEventTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return shouldSilenceGlobalShortcut({
    tagName: target.tagName,
    isContentEditable: target.isContentEditable,
    insideContentEditable: target.closest('[contenteditable="true"]') !== null,
  });
}

interface ContextualSpawnOption {
  key: string;
  kind: EntityKind;
  label: string;
  icon: React.ReactNode;
  preset?: EntityCreationPreset;
}

function toCreationPreset(item: ContextualPresetItem): EntityCreationPreset {
  const out: EntityCreationPreset = { name: item.name };
  if (item.responsibility !== undefined) out.responsibility = item.responsibility;
  if (item.tableKind !== undefined) out.tableKind = item.tableKind;
  if (item.keyPattern !== undefined) out.keyPattern = item.keyPattern;
  if (item.dataStructure !== undefined) out.dataStructure = item.dataStructure;
  if (item.ttl !== undefined) out.ttl = item.ttl;
  if (item.cachePattern !== undefined) out.cachePattern = item.cachePattern;
  if (item.topicName !== undefined) out.topicName = item.topicName;
  if (item.format !== undefined) out.format = item.format;
  if (item.partitionKey !== undefined) out.partitionKey = item.partitionKey;
  if (item.dlqTopic !== undefined) out.dlqTopic = item.dlqTopic;
  return out;
}

function renderContextualPresetMenuIcon(presetId: string): React.ReactNode {
  switch (presetId) {
    case 'preset_handler':
      return <Plug className="h-3.5 w-3.5 text-sky-400" />;
    case 'preset_domain':
      return <Cpu className="h-3.5 w-3.5 text-indigo-400" />;
    case 'preset_worker':
      return <Cog className="h-3.5 w-3.5 text-amber-400" />;
    case 'preset_repo':
      return <HardDrive className="h-3.5 w-3.5 text-emerald-400" />;
    case 'preset_er_entity':
      return <Table2 className="h-3.5 w-3.5 text-amber-400" />;
    case 'preset_er_junction':
      return <Link2 className="h-3.5 w-3.5 text-sky-400" />;
    case 'preset_er_log':
      return <ScrollText className="h-3.5 w-3.5 text-slate-400" />;
    case 'preset_cache_string':
      return <KeyRound className="h-3.5 w-3.5 text-rose-400" />;
    case 'preset_cache_hash':
      return <Hash className="h-3.5 w-3.5 text-pink-400" />;
    case 'preset_cache_zset':
      return <ListOrdered className="h-3.5 w-3.5 text-amber-400" />;
    case 'preset_cache_lock':
      return <Lock className="h-3.5 w-3.5 text-violet-400" />;
    case 'preset_event_domain':
      return <Radio className="h-3.5 w-3.5 text-emerald-400" />;
    case 'preset_event_command':
      return <Send className="h-3.5 w-3.5 text-sky-400" />;
    case 'preset_event_dlq':
      return <AlertTriangle className="h-3.5 w-3.5 text-rose-400" />;
    default:
      return <Boxes className="h-3.5 w-3.5 text-violet-400" />;
  }
}

/**
 * 与左侧组件库完全对齐的上下文新建菜单项（严格匹配当前视图层级与规则约束）
 */
function buildContextualSpawnOptions(ctxKind: ViewContextKind): ContextualSpawnOption[] {
  if (ctxKind === 'service_l3') {
    return [
      ...SERVICE_COMPONENT_PRESETS.map((p) => ({
        key: p.id,
        kind: p.kind,
        label: p.title,
        icon: renderContextualPresetMenuIcon(p.id),
        preset: toCreationPreset(p),
      })),
      {
        key: 'generic_component',
        kind: 'component',
        label: '内部核心组件 (Component)',
        icon: <Boxes className="h-3.5 w-3.5 text-violet-400" />,
      },
    ];
  }
  if (ctxKind === 'er_schema') {
    return ER_TABLE_PRESETS.map((p) => ({
      key: p.id,
      kind: p.kind,
      label: p.title,
      icon: renderContextualPresetMenuIcon(p.id),
      preset: toCreationPreset(p),
    }));
  }
  if (ctxKind === 'cache_schema') {
    return CACHE_KEY_PRESETS.map((p) => ({
      key: p.id,
      kind: p.kind,
      label: p.title,
      icon: renderContextualPresetMenuIcon(p.id),
      preset: toCreationPreset(p),
    }));
  }
  if (ctxKind === 'event_schema') {
    return EVENT_SCHEMA_PRESETS.map((p) => ({
      key: p.id,
      kind: p.kind,
      label: p.title,
      icon: renderContextualPresetMenuIcon(p.id),
      preset: toCreationPreset(p),
    }));
  }
  if (ctxKind === 'data_lineage') {
    return [
      { key: 'table', kind: 'table', label: '关系表 (Table)', icon: <Table2 className="h-3.5 w-3.5 text-amber-400" /> },
      { key: 'cache_key', kind: 'cache_key', label: '缓存键 (Cache Key)', icon: <KeyRound className="h-3.5 w-3.5 text-rose-400" /> },
      { key: 'event_schema', kind: 'event_schema', label: '事件契约 (Event Schema)', icon: <Send className="h-3.5 w-3.5 text-emerald-400" /> },
    ];
  }
  return [
    { key: 'service', kind: 'service', label: '服务 (Service)', icon: <Server className="h-3.5 w-3.5 text-indigo-400" /> },
    { key: 'database', kind: 'database', label: '数据库 (Database)', icon: <Database className="h-3.5 w-3.5 text-amber-400" /> },
    { key: 'queue', kind: 'queue', label: '消息队列 (Queue)', icon: <Radio className="h-3.5 w-3.5 text-emerald-400" /> },
    { key: 'cache', kind: 'cache', label: '缓存 (Cache)', icon: <HardDrive className="h-3.5 w-3.5 text-rose-400" /> },
    { key: 'gateway', kind: 'gateway', label: '网关 (Gateway)', icon: <Shield className="h-3.5 w-3.5 text-cyan-400" /> },
    { key: 'external', kind: 'external', label: '外部依赖 (External)', icon: <Globe className="h-3.5 w-3.5 text-slate-400" /> },
  ];
}

interface PanSession {
  pointerId: number;
  startClientX: number;
  startClientY: number;
  originX: number;
  originY: number;
  moved: boolean;
}

interface MarqueeSession {
  pointerId: number;
  startWorldX: number;
  startWorldY: number;
  currentWorldX: number;
  currentWorldY: number;
}

interface DragSession {
  pointerId: number;
  entityId: string;
  startClientX: number;
  startClientY: number;
  originNodeX: number;
  originNodeY: number;
  dragWidth: number;
  dragHeight: number;
  otherRects: Rect[];
  zoomAtStart: number;
  lastDx: number;
  lastDy: number;
}

interface EdgeSegmentDragSession {
  pointerId: number;
  edgeId: string;
  segIndex: number;
  originalPoints: Point[];
  startClientX: number;
  startClientY: number;
  zoomAtStart: number;
  latestWaypoints: Point[];
  moved: boolean;
}

interface EdgeContextMenuState {
  edgeId: string;
  clientX: number;
  clientY: number;
}

interface EntityContextMenuState {
  entityId: string;
  clientX: number;
  clientY: number;
}

interface CanvasContextMenuState {
  clientX: number;
  clientY: number;
  worldX: number;
  worldY: number;
}

export interface ArchCanvasStats {
  entityCount: number;
  visibleEdgeCount: number;
  rawEdgeCount: number;
}

interface ArchCanvasProps {
  onFitViewRef?: React.MutableRefObject<(() => void) | null>;
  onStatsChange?: (stats: ArchCanvasStats) => void;
}

export function ArchCanvas({ onFitViewRef, onStatsChange }: ArchCanvasProps) {
  const workspace = useWorkspaceStore((s) => s.workspace);
  const activeViewId = useWorkspaceStore((s) => s.activeViewId);
  const viewports = useWorkspaceStore((s) => s.viewports);
  const dragTransient = useWorkspaceStore((s) => s.dragTransient);
  const lockedEntityIds = useWorkspaceStore((s) => s.lockedEntityIds);
  const selectedEntityId = useWorkspaceStore((s) => s.selectedEntityId);
  const selectedEntityIds = useWorkspaceStore((s) => s.selectedEntityIds);
  const selectedEdgeId = useWorkspaceStore((s) => s.selectedEdgeId);

  const enabledChannels = useWorkspaceStore((s) => s.enabledChannels);
  const consolidateEdgesOverride = useWorkspaceStore((s) => s.consolidateEdgesOverride);
  const activeFlowId = useWorkspaceStore((s) => s.activeFlowId);
  const activeFlowStepOrder = useWorkspaceStore((s) => s.activeFlowStepOrder);
  const flowRecordingMode = useWorkspaceStore((s) => s.flowRecordingMode);
  const activeAdrHighlightId = useWorkspaceStore((s) => s.activeAdrHighlightId);
  const activeEnvOverlayId = useWorkspaceStore((s) => s.activeEnvOverlayId);
  const domainSummaryMode = useWorkspaceStore((s) => s.domainSummaryMode);
  const minimapOpen = useWorkspaceStore((s) => s.minimapOpen);
  const drawerOpen = useWorkspaceStore((s) => s.drawerOpen);
  const drawerHeight = useWorkspaceStore((s) => s.drawerHeight);
  const zenMode = useWorkspaceStore((s) => s.zenMode);
  const egoFocus = useWorkspaceStore((s) => s.egoFocus);
  const impactFocus = useWorkspaceStore((s) => s.impactFocus);
  const toggleMinimap = useWorkspaceStore((s) => s.toggleMinimap);
  const toggleLeftNav = useWorkspaceStore((s) => s.toggleLeftNav);
  const addStepToFlow = useWorkspaceStore((s) => s.addStepToFlow);
  const updateRelation = useWorkspaceStore((s) => s.updateRelation);
  const setFlowEditorOpen = useWorkspaceStore((s) => s.setFlowEditorOpen);
  const setFlowRecordingMode = useWorkspaceStore((s) => s.setFlowRecordingMode);
  const setActiveAdrHighlight = useWorkspaceStore((s) => s.setActiveAdrHighlight);

  const [recordEdgePicker, setRecordEdgePicker] = useState<{
    edgeId: string;
    relationIds: string[];
  } | null>(null);
  const [renamingEntityId, setRenamingEntityId] = useState<string | null>(null);
  const [renamingGroupId, setRenamingGroupId] = useState<string | null>(null);
  const [groupDragTransient, setGroupDragTransient] = useState<GroupDragTransient | null>(null);
  const [groupContextMenu, setGroupContextMenu] = useState<{
    groupId: string;
    clientX: number;
    clientY: number;
  } | null>(null);
  const [portDragPreview, setPortDragPreview] = useState<{
    sourceEntityId: string;
    startX: number;
    startY: number;
    currX: number;
    currY: number;
    hoveredTargetId: string | null;
  } | null>(null);
  const [quickSpawnMenu, setQuickSpawnMenu] = useState<{
    clientX: number;
    clientY: number;
    worldX: number;
    worldY: number;
    connectFromEntityId?: string;
  } | null>(null);
  const [dropGhostPos, setDropGhostPos] = useState<Point | null>(null);
  const [recentRelationPicker, setRecentRelationPicker] = useState<{
    relationId: string;
    sourceName: string;
    targetEntityId: string;
    targetName: string;
    clientX: number;
    clientY: number;
  } | null>(null);

  const portDragRef = useRef<{
    pointerId: number;
    sourceEntityId: string;
    side: CardPortSide;
    startX: number;
    startY: number;
    currX: number;
    currY: number;
    hoveredTargetId: string | null;
    moved: boolean;
  } | null>(null);

  const groupDragRef = useRef<{
    pointerId: number;
    mode: 'move' | 'resize';
    groupId: string;
    corner?: GroupResizeCorner;
    startClientX: number;
    startClientY: number;
    zoomAtStart: number;
    origX: number;
    origY: number;
    origW: number;
    origH: number;
    lastX: number;
    lastY: number;
    lastW: number;
    lastH: number;
    containedNodeIds: string[];
  } | null>(null);

  const theme = useWorkspaceStore((s) => s.theme);
  const styleMode = useWorkspaceStore((s) => s.styleMode);
  const routerOptions = useWorkspaceStore((s) => s.routerOptions);
  const appPreferences = useWorkspaceStore((s) => s.appPreferences);
  const routingXRayEnabled = useWorkspaceStore((s) => s.routingXRayEnabled);

  const setViewport = useWorkspaceStore((s) => s.setViewport);
  const setDragTransient = useWorkspaceStore((s) => s.setDragTransient);
  const commitNodeMove = useWorkspaceStore((s) => s.commitNodeMove);
  const selectEntity = useWorkspaceStore((s) => s.selectEntity);
  const focusEntityInWorkspace = useWorkspaceStore((s) => s.focusEntityInWorkspace);
  const toggleEntitySelection = useWorkspaceStore((s) => s.toggleEntitySelection);
  const setSelectedEntityIds = useWorkspaceStore((s) => s.setSelectedEntityIds);
  const selectEdge = useWorkspaceStore((s) => s.selectEdge);
  const clearSelection = useWorkspaceStore((s) => s.clearSelection);
  const drillDownEntity = useWorkspaceStore((s) => s.drillDownEntity);
  const toggleZenMode = useWorkspaceStore((s) => s.toggleZenMode);
  const setZenMode = useWorkspaceStore((s) => s.setZenMode);
  const toggleRoutingXRay = useWorkspaceStore((s) => s.toggleRoutingXRay);
  const stepActiveFlow = useWorkspaceStore((s) => s.stepActiveFlow);
  const setEdgeWaypoints = useWorkspaceStore((s) => s.setEdgeWaypoints);
  const resetEdgeToAutoRoute = useWorkspaceStore((s) => s.resetEdgeToAutoRoute);
  const resetAllManualRoutes = useWorkspaceStore((s) => s.resetAllManualRoutes);
  const autoLayoutActiveView = useWorkspaceStore((s) => s.autoLayoutActiveView);
  const toggleEdgeHidden = useWorkspaceStore((s) => s.toggleEdgeHidden);
  const toggleNodeLock = useWorkspaceStore((s) => s.toggleNodeLock);
  const toggleNodeCollapsed = useWorkspaceStore((s) => s.toggleNodeCollapsed);
  const removeEntityFromActiveView = useWorkspaceStore((s) => s.removeEntityFromActiveView);
  const deleteEntityFromModel = useWorkspaceStore((s) => s.deleteEntityFromModel);
  const createRelationBetween = useWorkspaceStore((s) => s.createRelationBetween);
  const reverseRelationDirection = useWorkspaceStore((s) => s.reverseRelationDirection);
  const deleteRelationsFromModel = useWorkspaceStore((s) => s.deleteRelationsFromModel);
  const setEgoFocus = useWorkspaceStore((s) => s.setEgoFocus);
  const setImpactFocus = useWorkspaceStore((s) => s.setImpactFocus);
  const visualDiff = useWorkspaceStore((s) => s.visualDiff);
  const openVisualDiff = useWorkspaceStore((s) => s.openVisualDiff);
  const closeVisualDiff = useWorkspaceStore((s) => s.closeVisualDiff);
  const setVisualDiffOptions = useWorkspaceStore((s) => s.setVisualDiffOptions);
  const setActiveView = useWorkspaceStore((s) => s.setActiveView);
  const createEntityAtPosition = useWorkspaceStore((s) => s.createEntityAtPosition);
  const addEntityToActiveView = useWorkspaceStore((s) => s.addEntityToActiveView);
  const createEntityAndConnectFrom = useWorkspaceStore((s) => s.createEntityAndConnectFrom);
  const duplicateEntities = useWorkspaceStore((s) => s.duplicateEntities);
  const alignSelectedEntities = useWorkspaceStore((s) => s.alignSelectedEntities);
  const updateEntity = useWorkspaceStore((s) => s.updateEntity);
  const updateVisualGroup = useWorkspaceStore((s) => s.updateVisualGroup);
  const moveVisualGroup = useWorkspaceStore((s) => s.moveVisualGroup);
  const deleteVisualGroup = useWorkspaceStore((s) => s.deleteVisualGroup);
  const openOrCreateDomainL2View = useWorkspaceStore((s) => s.openOrCreateDomainL2View);
  const spawnDownstreamEntity = useWorkspaceStore((s) => s.spawnDownstreamEntity);
  const groupSelectedEntities = useWorkspaceStore((s) => s.groupSelectedEntities);
  const openCommandPalette = useWorkspaceStore((s) => s.openCommandPalette);
  const history = useWorkspaceStore((s) => s.history);
  const undo = useWorkspaceStore((s) => s.undo);
  const redo = useWorkspaceStore((s) => s.redo);

  const activeView = workspace.views[activeViewId];
  const viewport: ViewportState = viewports[activeViewId] ?? { x: 100, y: 80, zoom: 1 };
  const lod = resolveLodFromZoom(viewport.zoom);
  const gridSize = workspace.config.preferences.gridSize || 20;

  const panSessionRef = useRef<PanSession | null>(null);
  const marqueeSessionRef = useRef<MarqueeSession | null>(null);
  const dragSessionRef = useRef<DragSession | null>(null);
  const edgeDragRef = useRef<EdgeSegmentDragSession | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);

  const [snapGuides, setSnapGuides] = useState<SnapGuideLine[]>([]);
  const [marqueeBox, setMarqueeBox] = useState<Rect | null>(null);
  const [edgeDragPreview, setEdgeDragPreview] = useState<EdgeDragPreview | null>(null);
  const [edgeContextMenu, setEdgeContextMenu] = useState<EdgeContextMenuState | null>(null);
  const [entityContextMenu, setEntityContextMenu] = useState<EntityContextMenuState | null>(null);
  const [canvasContextMenu, setCanvasContextMenu] = useState<CanvasContextMenuState | null>(null);
  const [connectSourceId, setConnectSourceId] = useState<string | null>(null);
  const [impactBannerCopied, setImpactBannerCopied] = useState(false);

  // 构建下钻目标索引（rootEntityId -> viewId）
  const drillableEntityIds = useMemo(() => {
    const set = new Set<string>();
    for (const view of Object.values(workspace.views)) {
      if (view.rootEntityId !== undefined) {
        set.add(view.rootEntityId);
      }
    }
    return set;
  }, [workspace.views]);

  const manualWaypointEdgeIds = useMemo(() => {
    const set = new Set<string>();
    if (activeView?.edges !== undefined) {
      for (const [edgeId, proj] of Object.entries(activeView.edges)) {
        if (proj.waypoints !== undefined && proj.waypoints.length > 0) {
          set.add(edgeId);
        }
      }
    }
    return set;
  }, [activeView]);

  const selectedEntitySet = useMemo(
    () => new Set<string>(selectedEntityIds),
    [selectedEntityIds],
  );

  // 构造投影过滤选项（严禁包含选中态）
  const filterOptions = useMemo<ProjectionFilterOptions>(() => {
    const opts: ProjectionFilterOptions = {
      enabledChannels,
    };
    if (consolidateEdgesOverride !== null) {
      opts.consolidateEdgesOverride = consolidateEdgesOverride;
    }
    if (activeFlowId !== null) {
      opts.activeFlowId = activeFlowId;
      if (activeFlowStepOrder !== null) {
        opts.activeFlowStepOrder = activeFlowStepOrder;
      }
    }
    if (domainSummaryMode) {
      opts.domainSummaryMode = true;
    }
    if (egoFocus !== null) {
      opts.egoFocus = egoFocus;
    }
    return opts;
  }, [enabledChannels, consolidateEdgesOverride, activeFlowId, activeFlowStepOrder, domainSummaryMode, egoFocus]);

  // 环境叠加层非破坏性投影（仅瞬态预览，绝不脏标基础 model/*.yaml）
  const effectiveModel = useMemo(
    () => applyEnvironmentOverlayToModel(workspace.model, activeEnvOverlayId),
    [workspace.model, activeEnvOverlayId],
  );

  // 服务 L3 内部组件边界与上下游外部桩（纯派生，绝不写盘；供渲染与拖线命中共用）
  const serviceBoundary = useMemo(() => {
    if (activeView === undefined) return null;
    return computeServiceBoundaryContext(effectiveModel, activeView, lod);
  }, [effectiveModel, activeView, lod]);

  const projection = useMemo(() => {
    if (activeView === undefined) {
      return {
        visibleNodeIds: [],
        rawVisibleRelationCount: 0,
        edges: [],
        dimmedNodeIds: new Set<string>(),
        highlightedNodeIds: new Set<string>(),
      };
    }
    return projectView(effectiveModel, activeView, filterOptions);
  }, [effectiveModel, activeView, filterOptions]);

  // 变更影响面分析（Blast Radius / Impact Lens）——纯派生叠加，绝不触发 routeViewEdges 重算
  const impactReport = useMemo(() => {
    if (impactFocus === null) return null;
    return analyzeEntityImpact(workspace, impactFocus.entityId, {
      maxDepth: impactFocus.maxDepth,
      direction: impactFocus.direction,
    });
  }, [workspace, impactFocus]);

  const impactVisual = useMemo(() => {
    if (impactReport === null || activeView === undefined) return null;
    const visibleSet = new Set(projection.visibleNodeIds);
    const highlightedVisibleNodeIds = new Set<string>();
    for (const eid of impactReport.allImpactedEntityIds) {
      const visibleId = resolveVisibleAncestor(eid, visibleSet, effectiveModel);
      if (visibleId !== null) {
        highlightedVisibleNodeIds.add(visibleId);
      }
    }
    const impactedRelIds = new Set(impactReport.allImpactedRelationIds);
    return {
      highlightedVisibleNodeIds,
      impactedRelIds,
    };
  }, [impactReport, activeView, projection.visibleNodeIds, effectiveModel.entities]);

  // v0.15 画布内可视化架构 Diff（纯派生叠加层，绝不修改 workspace 或重算 A* 路由）
  const visualDiffOverlay = useMemo(() => {
    if (!visualDiff.active || visualDiff.baseWorkspace === null || activeView === undefined) {
      return null;
    }
    return computeVisualDiffOverlay(visualDiff.baseWorkspace, workspace, activeView.id);
  }, [visualDiff.active, visualDiff.baseWorkspace, workspace, activeView]);

  const edgeDiffStatusMap = useMemo(() => {
    if (visualDiffOverlay === null) return undefined;
    const map = new Map<string, 'added' | 'modified'>();
    for (const edge of projection.edges) {
      const st = resolveRenderedEdgeDiffStatus(edge, visualDiffOverlay);
      if (st !== null) {
        map.set(edge.id, st);
      }
    }
    return map;
  }, [projection.edges, visualDiffOverlay]);

  const displayEdges = useMemo(() => {
    if (impactVisual !== null) {
      return projection.edges.map((edge) => {
        const hitByRel = edge.underlyingRelationIds.some((rid) => impactVisual.impactedRelIds.has(rid));
        const hitByEnds =
          impactVisual.highlightedVisibleNodeIds.has(edge.sourceEntityId) &&
          impactVisual.highlightedVisibleNodeIds.has(edge.targetEntityId);
        const isHit = hitByRel || hitByEnds;
        return {
          ...edge,
          highlighted: isHit,
          dimmed: !isHit,
        };
      });
    }
    if (visualDiffOverlay !== null && edgeDiffStatusMap !== undefined) {
      return projection.edges.map((edge) => {
        const diffSt = edgeDiffStatusMap.get(edge.id);
        const isChanged = diffSt !== undefined;
        return {
          ...edge,
          highlighted: isChanged,
          dimmed: visualDiff.dimUnchanged && !isChanged,
        };
      });
    }
    return projection.edges;
  }, [projection.edges, impactVisual, visualDiffOverlay, edgeDiffStatusMap, visualDiff.dimUnchanged]);

  // 稀疏可见性网格 A* 路由（选中绝不重跑；统一使用 effectiveModel 与 visibleNodeIds 避免环境叠加错位与域摘要隐形墙）
  const baseRouting = useMemo(() => {
    if (activeView === undefined) {
      return {
        paths: {},
        crossings: [],
        debug: { inflatedObstacles: [], gridX: [], gridY: [] },
      };
    }
    return routeViewEdges(
      effectiveModel,
      activeView,
      projection.edges,
      lod,
      routerOptions,
      projection.visibleNodeIds,
    );
  }, [effectiveModel, activeView, projection.edges, projection.visibleNodeIds, lod, routerOptions]);

  // 拖拽实体或域/视觉分组期间（严格遵守 AGENTS.md 2.4）：
  // - 内部连线 O(1) 整体平移（零 A*）
  // - 跨边界连线使用 O(1) 轻量 3 段正交橡皮筋预览（杜绝 pointermove 逐帧重建稀疏网格跑 A*，确保稳定 60fps），pointerup 落位后自动触发精确避障路由
  const routing = useMemo(() => {
    if (activeView === undefined) {
      return baseRouting;
    }

    let movedIds: readonly string[] = [];
    let moveDx = 0;
    let moveDy = 0;

    if (dragTransient !== null && (dragTransient.dx !== 0 || dragTransient.dy !== 0)) {
      if (activeView.nodes[dragTransient.entityId] !== undefined) {
        movedIds = [dragTransient.entityId];
        moveDx = dragTransient.dx;
        moveDy = dragTransient.dy;
      }
    } else if (
      groupDragTransient !== null &&
      groupDragTransient.mode === 'move' &&
      groupDragTransient.containedNodeIds !== undefined &&
      groupDragTransient.containedNodeIds.length > 0 &&
      ((groupDragTransient.dx ?? 0) !== 0 || (groupDragTransient.dy ?? 0) !== 0)
    ) {
      movedIds = groupDragTransient.containedNodeIds;
      moveDx = groupDragTransient.dx ?? 0;
      moveDy = groupDragTransient.dy ?? 0;
    }

    if (movedIds.length === 0) {
      return baseRouting;
    }

    const movedSet = new Set<string>(movedIds);
    const updatedPaths: typeof baseRouting.paths = {};

    for (const edge of projection.edges) {
      if (edge.hidden) continue;
      const prevPath = baseRouting.paths[edge.id];
      if (prevPath === undefined) continue;
      const srcMoved = movedSet.has(edge.sourceEntityId);
      const tgtMoved = movedSet.has(edge.targetEntityId);
      if (srcMoved && tgtMoved) {
        // 域/分组内部连线：直接随内部卡片整体平移（零 A* 开销，60fps 且完全保形）
        updatedPaths[edge.id] = {
          ...prevPath,
          sourcePort: { x: prevPath.sourcePort.x + moveDx, y: prevPath.sourcePort.y + moveDy },
          targetPort: { x: prevPath.targetPort.x + moveDx, y: prevPath.targetPort.y + moveDy },
          sourceStub: { x: prevPath.sourceStub.x + moveDx, y: prevPath.sourceStub.y + moveDy },
          targetStub: { x: prevPath.targetStub.x + moveDx, y: prevPath.targetStub.y + moveDy },
          labelPoint: { x: prevPath.labelPoint.x + moveDx, y: prevPath.labelPoint.y + moveDy },
          points: prevPath.points.map((pt) => ({
            x: pt.x + moveDx,
            y: pt.y + moveDy,
          })),
        };
      } else if (srcMoved || tgtMoved) {
        const sPort = srcMoved
          ? { x: prevPath.sourcePort.x + moveDx, y: prevPath.sourcePort.y + moveDy }
          : prevPath.sourcePort;
        const tPort = tgtMoved
          ? { x: prevPath.targetPort.x + moveDx, y: prevPath.targetPort.y + moveDy }
          : prevPath.targetPort;
        const sStub = srcMoved
          ? { x: prevPath.sourceStub.x + moveDx, y: prevPath.sourceStub.y + moveDy }
          : prevPath.sourceStub;
        const tStub = tgtMoved
          ? { x: prevPath.targetStub.x + moveDx, y: prevPath.targetStub.y + moveDy }
          : prevPath.targetStub;
        const horizontalBias = Math.abs(tStub.x - sStub.x) >= Math.abs(tStub.y - sStub.y);
        const midX = Math.round((sStub.x + tStub.x) / 2);
        const midY = Math.round((sStub.y + tStub.y) / 2);
        const previewPoints = horizontalBias
          ? [sPort, sStub, { x: midX, y: sStub.y }, { x: midX, y: tStub.y }, tStub, tPort]
          : [sPort, sStub, { x: sStub.x, y: midY }, { x: tStub.x, y: midY }, tStub, tPort];
        updatedPaths[edge.id] = {
          ...prevPath,
          sourcePort: sPort,
          targetPort: tPort,
          sourceStub: sStub,
          targetStub: tStub,
          points: previewPoints,
          labelPoint: { x: midX, y: midY },
        };
      }
    }

    if (Object.keys(updatedPaths).length === 0) return baseRouting;
    return {
      paths: {
        ...baseRouting.paths,
        ...updatedPaths,
      },
      crossings: baseRouting.crossings,
      debug: baseRouting.debug,
    };
  }, [
    activeView,
    baseRouting,
    dragTransient,
    groupDragTransient,
    projection.edges,
  ]);

  useEffect(() => {
    if (onStatsChange !== undefined) {
      onStatsChange({
        entityCount: projection.visibleNodeIds.length,
        visibleEdgeCount: projection.edges.filter((e) => !e.hidden).length,
        rawEdgeCount: projection.rawVisibleRelationCount,
      });
    }
  }, [
    onStatsChange,
    projection.visibleNodeIds.length,
    projection.edges,
    projection.rawVisibleRelationCount,
  ]);

  const fitToView = useCallback(() => {
    if (activeView === undefined) return;
    let minX = Number.POSITIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;

    for (const entityId of projection.visibleNodeIds) {
      const entity = workspace.model.entities[entityId];
      const node = activeView.nodes[entityId];
      if (entity === undefined || node === undefined) continue;
      const bounds = measureCardBounds(entity, node.x, node.y, 'standard', node.collapsed);
      const w = node.width ?? bounds.width;
      const h = node.height ?? bounds.height;
      if (node.x < minX) minX = node.x;
      if (node.y < minY) minY = node.y;
      if (node.x + w > maxX) maxX = node.x + w;
      if (node.y + h > maxY) maxY = node.y + h;
    }

    if (activeView.visualGroups !== undefined) {
      for (const g of activeView.visualGroups) {
        if (g.x < minX) minX = g.x;
        if (g.y < minY) minY = g.y;
        if (g.x + g.width > maxX) maxX = g.x + g.width;
        if (g.y + g.height > maxY) maxY = g.y + g.height;
      }
    }

    if (!Number.isFinite(minX) || !Number.isFinite(maxX)) return;

    const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
    const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
    const contentW = Math.max(200, maxX - minX);
    const contentH = Math.max(160, maxY - minY);
    const padX = 96;
    const padTop = 96;
    const padBottom = 80;

    const scaleX = (vw - padX * 2) / contentW;
    const scaleY = (vh - padTop - padBottom) / contentH;
    const nextZoom = Math.max(0.4, Math.min(1.15, Math.min(scaleX, scaleY)));

    const centerX = (minX + maxX) / 2;
    const centerY = (minY + maxY) / 2;
    const nextX = Math.round(vw / 2 - centerX * nextZoom);
    const nextY = Math.round((vh + padTop - padBottom) / 2 - centerY * nextZoom);

    setViewport(activeView.id, {
      x: nextX,
      y: nextY,
      zoom: Math.round(nextZoom * 100) / 100,
    });
  }, [activeView, projection.visibleNodeIds, workspace.model.entities, setViewport]);

  useEffect(() => {
    if (onFitViewRef !== undefined) {
      onFitViewRef.current = fitToView;
    }
  }, [onFitViewRef, fitToView]);

  // 全局快捷键（含 v0.4 Tab 派生下游节点 & Cmd/Ctrl+G 框选分组，严格遵守输入框焦点与全弹窗静音）
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent): void => {
      if (isEditableEventTarget(e.target)) return;
      const storeSnap = useWorkspaceStore.getState();
      if (
        storeSnap.commandPaletteOpen ||
        storeSnap.settingsOpen ||
        storeSnap.mcpConfigOpen ||
        storeSnap.workspaceOpenPrompt !== null
      ) {
        return;
      }

      const isMod = e.metaKey || e.ctrlKey;
      if (isMod && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) {
          redo();
        } else {
          undo();
        }
        return;
      }
      if (isMod && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        redo();
        return;
      }

      // Cmd/Ctrl + G：将多选节点一键生成 VisualGroup
      if (isMod && e.key.toLowerCase() === 'g') {
        if (e.repeat) return;
        const count = storeSnap.selectedEntityIds.length;
        if (count >= 2) {
          e.preventDefault();
          groupSelectedEntities('visual_group');
        }
        return;
      }

      // Cmd/Ctrl + D：快速复制当前选中节点（防长按连发）
      if (isMod && e.key.toLowerCase() === 'd') {
        if (e.repeat) return;
        const selIds = storeSnap.selectedEntityIds;
        if (selIds.length > 0) {
          e.preventDefault();
          duplicateEntities(selIds);
        }
        return;
      }

      // F2：原地重命名当前选中节点
      if (e.key === 'F2' && !isMod && !e.altKey) {
        const selId = storeSnap.selectedEntityId;
        if (selId !== null) {
          e.preventDefault();
          setRenamingEntityId(selId);
        }
        return;
      }

      // N：在画布视口中心快捷呼出新建节点菜单
      if ((e.key === 'n' || e.key === 'N') && !isMod && !e.altKey && !e.shiftKey) {
        if (e.repeat) return;
        e.preventDefault();
        const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
        const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
        const vp = storeSnap.viewports[storeSnap.activeViewId] ?? { x: 100, y: 80, zoom: 1 };
        setQuickSpawnMenu({
          clientX: Math.round(vw / 2),
          clientY: Math.round(vh / 2),
          worldX: (vw / 2 - vp.x) / vp.zoom - 110,
          worldY: (vh / 2 - vp.y) / vp.zoom - 45,
        });
        return;
      }

      // Tab：选中单节点时极速派生下游节点并自动连线（防长按连发）
      if (e.key === 'Tab' && !isMod && !e.altKey) {
        if (e.repeat) return;
        const selId = storeSnap.selectedEntityId;
        if (selId !== null) {
          e.preventDefault();
          spawnDownstreamEntity(selId);
        }
        return;
      }

      // Shift + X：显隐隐藏路由透视层（Routing X-Ray）
      if (e.shiftKey && !isMod && !e.altKey && e.key.toLowerCase() === 'x') {
        e.preventDefault();
        toggleRoutingXRay();
        return;
      }

      if (e.key === 'z' || e.key === 'Z') {
        if (!isMod && !e.altKey && !e.shiftKey) {
          e.preventDefault();
          toggleZenMode();
        }
        return;
      }

      if (e.key === 'Escape') {
        setEdgeContextMenu(null);
        setEntityContextMenu(null);
        setCanvasContextMenu(null);
        setGroupContextMenu(null);
        setQuickSpawnMenu(null);
        setRenamingEntityId(null);
        setRenamingGroupId(null);
        setConnectSourceId(null);
        setRecordEdgePicker(null);
        setFlowRecordingMode(false);
        setFlowEditorOpen(false);
        setActiveAdrHighlight(null);
        setImpactFocus(null);
        clearSelection();
        setZenMode(false);
        return;
      }

      if (e.key === '[' && !isMod && !e.altKey) {
        e.preventDefault();
        toggleLeftNav();
        return;
      }

      if (e.key === 'ArrowRight') {
        if (useWorkspaceStore.getState().activeFlowId !== null) {
          e.preventDefault();
          stepActiveFlow(1);
        }
        return;
      }

      if (e.key === 'ArrowLeft') {
        if (useWorkspaceStore.getState().activeFlowId !== null) {
          e.preventDefault();
          stepActiveFlow(-1);
        }
        return;
      }

      if (e.key === '0' && !isMod) {
        e.preventDefault();
        fitToView();
        return;
      }

      if ((e.key === 'm' || e.key === 'M') && !isMod && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        toggleMinimap();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    undo,
    redo,
    groupSelectedEntities,
    duplicateEntities,
    spawnDownstreamEntity,
    toggleRoutingXRay,
    toggleMinimap,
    toggleLeftNav,
    toggleZenMode,
    clearSelection,
    setZenMode,
    setFlowEditorOpen,
    setFlowRecordingMode,
    setActiveAdrHighlight,
    setImpactFocus,
    stepActiveFlow,
    fitToView,
  ]);

  // 空白画布交互：默认平移；按住 Shift 拖拽启动框选（Marquee）
  const handleCanvasPointerDown = useCallback(
    (e: React.PointerEvent<SVGSVGElement>) => {
      setEdgeContextMenu(null);
      setEntityContextMenu(null);
      setCanvasContextMenu(null);
      setGroupContextMenu(null);
      setQuickSpawnMenu(null);
      if (connectSourceId !== null) {
        setConnectSourceId(null);
      }
      if (e.button !== 0 && e.button !== 1) return;
      if (dragSessionRef.current !== null || edgeDragRef.current !== null) return;

      e.currentTarget.setPointerCapture(e.pointerId);

      if (e.shiftKey && e.button === 0) {
        const worldX = (e.clientX - viewport.x) / viewport.zoom;
        const worldY = (e.clientY - viewport.y) / viewport.zoom;
        marqueeSessionRef.current = {
          pointerId: e.pointerId,
          startWorldX: worldX,
          startWorldY: worldY,
          currentWorldX: worldX,
          currentWorldY: worldY,
        };
        setMarqueeBox({ x: worldX, y: worldY, width: 0, height: 0 });
        return;
      }

      panSessionRef.current = {
        pointerId: e.pointerId,
        startClientX: e.clientX,
        startClientY: e.clientY,
        originX: viewport.x,
        originY: viewport.y,
        moved: false,
      };
    },
    [connectSourceId, viewport.x, viewport.y, viewport.zoom],
  );

  // 实体卡片拖拽（支持 Shift+Click 多选、Shift+Drag 轴向网格锁、智能磁吸对齐）
  const handleEntityPointerDown = useCallback(
    (e: React.PointerEvent<SVGGElement>, entityId: string) => {
      setEdgeContextMenu(null);
      setEntityContextMenu(null);
      setCanvasContextMenu(null);
      if (e.button !== 0) return;
      e.stopPropagation();

      if (connectSourceId !== null) {
        if (connectSourceId !== entityId) {
          createRelationBetween(connectSourceId, entityId);
        }
        setConnectSourceId(null);
        selectEntity(entityId);
        return;
      }

      if (e.shiftKey) {
        toggleEntitySelection(entityId);
        return;
      }

      selectEntity(entityId);
      if (lockedEntityIds.includes(entityId)) return;

      const node = activeView?.nodes[entityId];
      const entity = workspace.model.entities[entityId];
      if (node === undefined || entity === undefined || activeView === undefined) return;

      const dragBounds = measureCardBounds(entity, node.x, node.y, lod, node.collapsed === true);
      const dragWidth = node.width ?? dragBounds.width;
      const dragHeight = node.height ?? dragBounds.height;

      // 预计算其他可见节点的包围盒供磁吸对齐使用（pointermove 零重算）
      const otherRects: Rect[] = [];
      for (const otherId of projection.visibleNodeIds) {
        if (otherId === entityId) continue;
        const otherEnt = workspace.model.entities[otherId];
        const otherNode = activeView.nodes[otherId];
        if (otherEnt === undefined || otherNode === undefined) continue;
        const ob = measureCardBounds(
          otherEnt,
          otherNode.x,
          otherNode.y,
          lod,
          otherNode.collapsed === true,
        );
        otherRects.push({
          x: otherNode.x,
          y: otherNode.y,
          width: otherNode.width ?? ob.width,
          height: otherNode.height ?? ob.height,
        });
      }

      svgRef.current?.setPointerCapture(e.pointerId);
      dragSessionRef.current = {
        pointerId: e.pointerId,
        entityId,
        startClientX: e.clientX,
        startClientY: e.clientY,
        originNodeX: node.x,
        originNodeY: node.y,
        dragWidth,
        dragHeight,
        otherRects,
        zoomAtStart: viewport.zoom,
        lastDx: 0,
        lastDy: 0,
      };
      setDragTransient({ entityId, dx: 0, dy: 0 });
    },
    [
      activeView,
      connectSourceId,
      createRelationBetween,
      lod,
      lockedEntityIds,
      projection.visibleNodeIds,
      selectEntity,
      setDragTransient,
      toggleEntitySelection,
      viewport.zoom,
      workspace.model.entities,
    ],
  );

  // 边折线段拖拽启动（Segment Dragging）
  const handleSegmentPointerDown = useCallback(
    (
      e: React.PointerEvent<SVGLineElement>,
      edgeId: string,
      segIndex: number,
      points: Point[],
    ) => {
      setEdgeContextMenu(null);
      if (e.button !== 0) return;
      e.stopPropagation();
      selectEdge(edgeId);

      svgRef.current?.setPointerCapture(e.pointerId);
      edgeDragRef.current = {
        pointerId: e.pointerId,
        edgeId,
        segIndex,
        originalPoints: points.map((p) => ({ x: p.x, y: p.y })),
        startClientX: e.clientX,
        startClientY: e.clientY,
        zoomAtStart: viewport.zoom,
        latestWaypoints: points.length > 2 ? points.slice(1, -1) : [],
        moved: false,
      };
    },
    [selectEdge, viewport.zoom],
  );

  const handleEdgeContextMenu = useCallback(
    (e: React.MouseEvent<SVGGElement>, edgeId: string) => {
      e.preventDefault();
      e.stopPropagation();
      setEntityContextMenu(null);
      setCanvasContextMenu(null);
      selectEdge(edgeId);
      setEdgeContextMenu({
        edgeId,
        clientX: e.clientX,
        clientY: e.clientY,
      });
    },
    [selectEdge],
  );

  // 实体卡片右键上下文菜单
  const handleEntityContextMenu = useCallback(
    (e: React.MouseEvent<SVGGElement>, entityId: string) => {
      e.preventDefault();
      e.stopPropagation();
      setEdgeContextMenu(null);
      setCanvasContextMenu(null);
      selectEntity(entityId);
      setEntityContextMenu({
        entityId,
        clientX: e.clientX,
        clientY: e.clientY,
      });
    },
    [selectEntity],
  );

  // 画布空白处右键上下文菜单
  const handleCanvasContextMenu = useCallback(
    (e: React.MouseEvent<SVGSVGElement>) => {
      e.preventDefault();
      setEdgeContextMenu(null);
      setEntityContextMenu(null);
      // 仅在点击空白背景时弹出（避免覆盖实体或边菜单）
      const targetEl = e.target instanceof Element ? e.target : null;
      if (targetEl?.closest('[data-entity-id], [data-edge-id]') !== null) {
        return;
      }
      const worldX = (e.clientX - viewport.x) / viewport.zoom;
      const worldY = (e.clientY - viewport.y) / viewport.zoom;
      setCanvasContextMenu({
        clientX: e.clientX,
        clientY: e.clientY,
        worldX,
        worldY,
      });
    },
    [viewport.x, viewport.y, viewport.zoom],
  );

  // 从卡片四边悬浮句柄拖拽拉线（Drag-to-Connect）
  const handlePortPointerDown = useCallback(
    (
      e: React.PointerEvent<SVGCircleElement>,
      sourceEntityId: string,
      side: CardPortSide,
      worldX: number,
      worldY: number,
    ) => {
      if (e.button !== 0) return;
      setEdgeContextMenu(null);
      setEntityContextMenu(null);
      setCanvasContextMenu(null);
      setGroupContextMenu(null);
      setQuickSpawnMenu(null);
      svgRef.current?.setPointerCapture(e.pointerId);
      portDragRef.current = {
        pointerId: e.pointerId,
        sourceEntityId,
        side,
        startX: worldX,
        startY: worldY,
        currX: worldX,
        currY: worldY,
        hoveredTargetId: null,
        moved: false,
      };
      setPortDragPreview({
        sourceEntityId,
        startX: worldX,
        startY: worldY,
        currX: worldX,
        currY: worldY,
        hoveredTargetId: null,
      });
    },
    [],
  );

  // VisualGroup / 业务域框标题栏拖拽移动（瞬态 60fps 联动内部节点与连线，仅 pointerup 落单条 ViewCommand）
  const handleGroupMovePointerDown = useCallback(
    (e: React.PointerEvent<SVGGElement>, group: VisualGroup) => {
      setGroupContextMenu(null);
      setCanvasContextMenu(null);
      svgRef.current?.setPointerCapture(e.pointerId);

      // 预计算落在当前分组框内的可见节点，与 store.moveVisualGroup 判定口径完全一致（零 getBoundingClientRect）
      const containedNodeIds: string[] = [];
      if (activeView !== undefined) {
        for (const nid of projection.visibleNodeIds) {
          const node = activeView.nodes[nid];
          const ent = workspace.model.entities[nid];
          if (node === undefined) continue;
          const bounds =
            ent !== undefined
              ? measureCardBounds(ent, node.x, node.y, lod, node.collapsed === true)
              : { x: node.x, y: node.y, width: node.width ?? 230, height: node.height ?? 100 };
          const cx = node.x + (node.width ?? bounds.width) / 2;
          const cy = node.y + (node.height ?? bounds.height) / 2;
          if (
            cx >= group.x &&
            cx <= group.x + group.width &&
            cy >= group.y &&
            cy <= group.y + group.height
          ) {
            containedNodeIds.push(nid);
          }
        }
      }

      groupDragRef.current = {
        pointerId: e.pointerId,
        mode: 'move',
        groupId: group.id,
        startClientX: e.clientX,
        startClientY: e.clientY,
        zoomAtStart: viewport.zoom,
        origX: group.x,
        origY: group.y,
        origW: group.width,
        origH: group.height,
        lastX: group.x,
        lastY: group.y,
        lastW: group.width,
        lastH: group.height,
        containedNodeIds,
      };
      setGroupDragTransient({
        groupId: group.id,
        x: group.x,
        y: group.y,
        width: group.width,
        height: group.height,
        mode: 'move',
        dx: 0,
        dy: 0,
        containedNodeIds: e.altKey ? [] : containedNodeIds,
      });
    },
    [activeView, lod, projection.visibleNodeIds, viewport.zoom, workspace.model.entities],
  );

  // VisualGroup 四角缩放（瞬态 60fps，仅 pointerup 落单条 ViewCommand）
  const handleGroupResizePointerDown = useCallback(
    (
      e: React.PointerEvent<SVGRectElement>,
      group: VisualGroup,
      corner: GroupResizeCorner,
    ) => {
      setGroupContextMenu(null);
      setCanvasContextMenu(null);
      svgRef.current?.setPointerCapture(e.pointerId);
      groupDragRef.current = {
        pointerId: e.pointerId,
        mode: 'resize',
        groupId: group.id,
        corner,
        startClientX: e.clientX,
        startClientY: e.clientY,
        zoomAtStart: viewport.zoom,
        origX: group.x,
        origY: group.y,
        origW: group.width,
        origH: group.height,
        lastX: group.x,
        lastY: group.y,
        lastW: group.width,
        lastH: group.height,
        containedNodeIds: [],
      };
      setGroupDragTransient({
        groupId: group.id,
        x: group.x,
        y: group.y,
        width: group.width,
        height: group.height,
        mode: 'resize',
      });
    },
    [viewport.zoom],
  );

  const handleGroupContextMenu = useCallback(
    (e: React.MouseEvent<SVGElement>, group: VisualGroup) => {
      setEdgeContextMenu(null);
      setEntityContextMenu(null);
      setCanvasContextMenu(null);
      setQuickSpawnMenu(null);
      setGroupContextMenu({
        groupId: group.id,
        clientX: e.clientX,
        clientY: e.clientY,
      });
    },
    [],
  );

  const handleCanvasPointerMove = useCallback(
    (e: React.PointerEvent<SVGSVGElement>) => {
      // 0A. 卡片端口拖拽拉线预览（60fps 瞬态，零 getBoundingClientRect）
      const portDrag = portDragRef.current;
      if (portDrag !== null && portDrag.pointerId === e.pointerId && activeView !== undefined) {
        const wx = (e.clientX - viewport.x) / viewport.zoom;
        const wy = (e.clientY - viewport.y) / viewport.zoom;
        if (Math.hypot(wx - portDrag.startX, wy - portDrag.startY) > 6) {
          portDrag.moved = true;
        }
        portDrag.currX = wx;
        portDrag.currY = wy;

        // 确定性包围盒命中检测（不触碰 DOM 布局），同时支持命中 L3 外部边界桩
        let hitTarget: string | null = null;
        for (const nid of projection.visibleNodeIds) {
          if (nid === portDrag.sourceEntityId) continue;
          const ent = effectiveModel.entities[nid];
          const node = activeView.nodes[nid];
          if (ent === undefined || node === undefined) continue;
          const bounds = measureCardBounds(ent, node.x, node.y, lod, node.collapsed === true);
          const w = node.width ?? bounds.width;
          const h = node.height ?? bounds.height;
          if (wx >= node.x - 10 && wx <= node.x + w + 10 && wy >= node.y - 10 && wy <= node.y + h + 10) {
            hitTarget = nid;
            break;
          }
        }
        if (hitTarget === null && serviceBoundary !== null) {
          const allStubs = [...serviceBoundary.upstreamStubs, ...serviceBoundary.downstreamStubs];
          for (const stub of allStubs) {
            if (stub.entityId === portDrag.sourceEntityId) continue;
            if (
              wx >= stub.rect.x - 10 &&
              wx <= stub.rect.x + stub.rect.width + 10 &&
              wy >= stub.rect.y - 10 &&
              wy <= stub.rect.y + stub.rect.height + 10
            ) {
              hitTarget = stub.entityId;
              break;
            }
          }
        }
        portDrag.hoveredTargetId = hitTarget;
        setPortDragPreview({
          sourceEntityId: portDrag.sourceEntityId,
          startX: portDrag.startX,
          startY: portDrag.startY,
          currX: wx,
          currY: wy,
          hoveredTargetId: hitTarget,
        });
        return;
      }

      // 0B. VisualGroup 拖拽移动 / 四角缩放瞬态更新
      const gDrag = groupDragRef.current;
      if (gDrag !== null && gDrag.pointerId === e.pointerId) {
        const dx = (e.clientX - gDrag.startClientX) / gDrag.zoomAtStart;
        const dy = (e.clientY - gDrag.startClientY) / gDrag.zoomAtStart;
        const snap = (v: number): number => Math.round(v / gridSize) * gridSize;
        if (gDrag.mode === 'move') {
          gDrag.lastX = snap(gDrag.origX + dx);
          gDrag.lastY = snap(gDrag.origY + dy);
        } else {
          const minW = 160;
          const minH = 110;
          let nx = gDrag.origX;
          let ny = gDrag.origY;
          let nw = gDrag.origW;
          let nh = gDrag.origH;
          if (gDrag.corner === 'se' || gDrag.corner === 'ne') {
            nw = Math.max(minW, snap(gDrag.origW + dx));
          }
          if (gDrag.corner === 'sw' || gDrag.corner === 'nw') {
            const clampedDx = Math.min(dx, gDrag.origW - minW);
            nx = snap(gDrag.origX + clampedDx);
            nw = Math.max(minW, gDrag.origX + gDrag.origW - nx);
          }
          if (gDrag.corner === 'se' || gDrag.corner === 'sw') {
            nh = Math.max(minH, snap(gDrag.origH + dy));
          }
          if (gDrag.corner === 'ne' || gDrag.corner === 'nw') {
            const clampedDy = Math.min(dy, gDrag.origH - minH);
            ny = snap(gDrag.origY + clampedDy);
            nh = Math.max(minH, gDrag.origY + gDrag.origH - ny);
          }
          gDrag.lastX = nx;
          gDrag.lastY = ny;
          gDrag.lastW = nw;
          gDrag.lastH = nh;
        }
        setGroupDragTransient({
          groupId: gDrag.groupId,
          x: gDrag.lastX,
          y: gDrag.lastY,
          width: gDrag.lastW,
          height: gDrag.lastH,
          mode: gDrag.mode,
          ...(gDrag.mode === 'move'
            ? {
                dx: gDrag.lastX - gDrag.origX,
                dy: gDrag.lastY - gDrag.origY,
                containedNodeIds: e.altKey ? [] : gDrag.containedNodeIds,
              }
            : {}),
        });
        return;
      }

      // 1. 折线段拖拽瞬态更新（60fps，零写盘零入栈）
      const edgeDrag = edgeDragRef.current;
      if (edgeDrag !== null && edgeDrag.pointerId === e.pointerId) {
        const dx = (e.clientX - edgeDrag.startClientX) / edgeDrag.zoomAtStart;
        const dy = (e.clientY - edgeDrag.startClientY) / edgeDrag.zoomAtStart;
        if (Math.abs(dx) > 2 || Math.abs(dy) > 2) {
          edgeDrag.moved = true;
        }
        const snapStep = e.shiftKey ? gridSize : 1;
        const computed = computeDraggedSegmentWaypoints(
          edgeDrag.originalPoints,
          edgeDrag.segIndex,
          dx,
          dy,
          snapStep,
        );
        edgeDrag.latestWaypoints = computed.waypoints;
        setEdgeDragPreview({
          edgeId: edgeDrag.edgeId,
          points: computed.previewPoints,
        });
        return;
      }

      // 2. 实体节点拖拽（Shift 轴向网格锁 + 智能磁吸对齐辅助线）
      const drag = dragSessionRef.current;
      if (drag !== null && drag.pointerId === e.pointerId) {
        const rawDx = (e.clientX - drag.startClientX) / drag.zoomAtStart;
        const rawDy = (e.clientY - drag.startClientY) / drag.zoomAtStart;

        let nextX: number;
        let nextY: number;
        let guides: SnapGuideLine[] = [];

        if (e.shiftKey) {
          const locked = applyAxisGridLock(
            drag.originNodeX,
            drag.originNodeY,
            rawDx,
            rawDy,
            gridSize,
          );
          nextX = locked.x;
          nextY = locked.y;
        } else {
          const snapped = computeSnapGuides(
            drag.originNodeX + rawDx,
            drag.originNodeY + rawDy,
            drag.dragWidth,
            drag.dragHeight,
            drag.otherRects,
            6,
          );
          nextX = snapped.x;
          nextY = snapped.y;
          guides = snapped.guides;
        }

        const dx = nextX - drag.originNodeX;
        const dy = nextY - drag.originNodeY;
        drag.lastDx = dx;
        drag.lastDy = dy;
        setSnapGuides(guides);
        setDragTransient({ entityId: drag.entityId, dx, dy });
        return;
      }

      // 3. Shift+Drag 框选区域更新
      const marquee = marqueeSessionRef.current;
      if (marquee !== null && marquee.pointerId === e.pointerId) {
        const wx = (e.clientX - viewport.x) / viewport.zoom;
        const wy = (e.clientY - viewport.y) / viewport.zoom;
        marquee.currentWorldX = wx;
        marquee.currentWorldY = wy;
        setMarqueeBox({
          x: Math.min(marquee.startWorldX, wx),
          y: Math.min(marquee.startWorldY, wy),
          width: Math.abs(wx - marquee.startWorldX),
          height: Math.abs(wy - marquee.startWorldY),
        });
        return;
      }

      // 4. 画布平移
      const pan = panSessionRef.current;
      if (pan !== null && pan.pointerId === e.pointerId) {
        const dx = e.clientX - pan.startClientX;
        const dy = e.clientY - pan.startClientY;
        if (Math.abs(dx) > 3 || Math.abs(dy) > 3) {
          pan.moved = true;
        }
        setViewport(activeViewId, {
          x: pan.originX + dx,
          y: pan.originY + dy,
          zoom: viewport.zoom,
        });
      }
    },
    [
      activeView,
      activeViewId,
      effectiveModel.entities,
      gridSize,
      lod,
      projection.visibleNodeIds,
      serviceBoundary,
      setDragTransient,
      setViewport,
      viewport.x,
      viewport.y,
      viewport.zoom,
    ],
  );

  const handleCanvasPointerUp = useCallback(
    (e: React.PointerEvent<SVGSVGElement>) => {
      // 0A. 提交卡片端口拖拽拉线（命中目标直连；拖至空白弹出极速新建并连接菜单）
      const portDrag = portDragRef.current;
      if (portDrag !== null && portDrag.pointerId === e.pointerId) {
        portDragRef.current = null;
        setPortDragPreview(null);
        if (e.currentTarget.hasPointerCapture(e.pointerId)) {
          e.currentTarget.releasePointerCapture(e.pointerId);
        }
        if (portDrag.hoveredTargetId !== null) {
          const relId = createRelationBetween(portDrag.sourceEntityId, portDrag.hoveredTargetId);
          if (relId !== null) {
            const tgtEnt = effectiveModel.entities[portDrag.hoveredTargetId];
            const srcEnt = effectiveModel.entities[portDrag.sourceEntityId];
            const callableMembers = (tgtEnt?.members ?? []).filter(
              (m) => m.kind === 'endpoint' || m.kind === 'topic',
            );
            if (tgtEnt !== undefined && callableMembers.length > 0) {
              setRecentRelationPicker({
                relationId: relId,
                sourceName: srcEnt?.name ?? portDrag.sourceEntityId,
                targetEntityId: tgtEnt.id,
                targetName: tgtEnt.name,
                clientX: e.clientX,
                clientY: e.clientY,
              });
            }
          }
        } else if (portDrag.moved) {
          setQuickSpawnMenu({
            clientX: e.clientX,
            clientY: e.clientY,
            worldX: portDrag.currX - 100,
            worldY: portDrag.currY - 40,
            connectFromEntityId: portDrag.sourceEntityId,
          });
        }
        return;
      }

      // 0B. 提交 VisualGroup 移动 / 缩放（单条 ViewCommand）
      const gDrag = groupDragRef.current;
      if (gDrag !== null && gDrag.pointerId === e.pointerId) {
        groupDragRef.current = null;
        setGroupDragTransient(null);
        if (e.currentTarget.hasPointerCapture(e.pointerId)) {
          e.currentTarget.releasePointerCapture(e.pointerId);
        }
        if (gDrag.mode === 'move') {
          moveVisualGroup(gDrag.groupId, gDrag.lastX, gDrag.lastY, !e.altKey);
        } else if (
          gDrag.lastX !== gDrag.origX ||
          gDrag.lastY !== gDrag.origY ||
          gDrag.lastW !== gDrag.origW ||
          gDrag.lastH !== gDrag.origH
        ) {
          updateVisualGroup(
            gDrag.groupId,
            (prev) => ({
              ...prev,
              x: gDrag.lastX,
              y: gDrag.lastY,
              width: gDrag.lastW,
              height: gDrag.lastH,
            }),
            '调整视觉分组尺寸',
          );
        }
        return;
      }

      // 1. 提交折线段拖拽（仅 pointerup 派发单条 ViewCommand）
      const edgeDrag = edgeDragRef.current;
      if (edgeDrag !== null && edgeDrag.pointerId === e.pointerId) {
        edgeDragRef.current = null;
        setEdgeDragPreview(null);
        if (e.currentTarget.hasPointerCapture(e.pointerId)) {
          e.currentTarget.releasePointerCapture(e.pointerId);
        }
        if (edgeDrag.moved && edgeDrag.latestWaypoints.length > 0) {
          setEdgeWaypoints(edgeDrag.edgeId, edgeDrag.latestWaypoints);
        }
        return;
      }

      // 2. 提交节点拖拽（仅 pointerup 派发单条 ViewCommand）
      const drag = dragSessionRef.current;
      if (drag !== null && drag.pointerId === e.pointerId) {
        dragSessionRef.current = null;
        setSnapGuides([]);
        if (e.currentTarget.hasPointerCapture(e.pointerId)) {
          e.currentTarget.releasePointerCapture(e.pointerId);
        }
        commitNodeMove(
          drag.entityId,
          drag.originNodeX + drag.lastDx,
          drag.originNodeY + drag.lastDy,
        );
        return;
      }

      // 3. 完成框选
      const marquee = marqueeSessionRef.current;
      if (marquee !== null && marquee.pointerId === e.pointerId) {
        marqueeSessionRef.current = null;
        if (e.currentTarget.hasPointerCapture(e.pointerId)) {
          e.currentTarget.releasePointerCapture(e.pointerId);
        }
        const rect: Rect = {
          x: Math.min(marquee.startWorldX, marquee.currentWorldX),
          y: Math.min(marquee.startWorldY, marquee.currentWorldY),
          width: Math.abs(marquee.currentWorldX - marquee.startWorldX),
          height: Math.abs(marquee.currentWorldY - marquee.startWorldY),
        };
        setMarqueeBox(null);

        if (activeView !== undefined && rect.width > 6 && rect.height > 6) {
          const hits: string[] = [];
          for (const entityId of projection.visibleNodeIds) {
            const ent = workspace.model.entities[entityId];
            const node = activeView.nodes[entityId];
            if (ent === undefined || node === undefined) continue;
            const b = measureCardBounds(ent, node.x, node.y, lod, node.collapsed === true);
            const w = node.width ?? b.width;
            const h = node.height ?? b.height;
            const intersects =
              node.x < rect.x + rect.width &&
              node.x + w > rect.x &&
              node.y < rect.y + rect.height &&
              node.y + h > rect.y;
            if (intersects) hits.push(entityId);
          }
          setSelectedEntityIds(hits);
        }
        return;
      }

      // 4. 结束画布平移
      const pan = panSessionRef.current;
      if (pan !== null && pan.pointerId === e.pointerId) {
        panSessionRef.current = null;
        if (e.currentTarget.hasPointerCapture(e.pointerId)) {
          e.currentTarget.releasePointerCapture(e.pointerId);
        }
        if (!pan.moved) {
          clearSelection();
        }
      }
    },
    [
      activeView,
      clearSelection,
      commitNodeMove,
      createRelationBetween,
      lod,
      moveVisualGroup,
      projection.visibleNodeIds,
      setEdgeWaypoints,
      setSelectedEntityIds,
      updateVisualGroup,
      effectiveModel.entities,
    ],
  );

  // 系统中断拖拽（pointercancel）：直接取消并回滚全部瞬态 ref 与预览，绝不误提交半途位移
  const handleCanvasPointerCancel = useCallback(() => {
    portDragRef.current = null;
    setPortDragPreview(null);
    groupDragRef.current = null;
    setGroupDragTransient(null);
    edgeDragRef.current = null;
    setEdgeDragPreview(null);
    marqueeSessionRef.current = null;
    setMarqueeBox(null);
    panSessionRef.current = null;
    dragSessionRef.current = null;
    setSnapGuides([]);
    setDragTransient(null);
  }, [setDragTransient]);

  // 原生 non-passive wheel 监听：避免 React 合成 onWheel 在 Chromium/WebView2 触发 passive listener 警告
  const wheelStateRef = useRef({
    activeViewId,
    zoomSensitivity: appPreferences.zoomSensitivity,
    viewport,
  });
  wheelStateRef.current = {
    activeViewId,
    zoomSensitivity: appPreferences.zoomSensitivity,
    viewport,
  };

  useEffect(() => {
    const svgEl = svgRef.current;
    if (svgEl === null) return;
    const onNativeWheel = (e: WheelEvent): void => {
      e.preventDefault();
      const { activeViewId: vid, zoomSensitivity, viewport: vp } = wheelStateRef.current;
      const stepFactor = getZoomFactorForSensitivity(zoomSensitivity);
      const factor = e.deltaY < 0 ? stepFactor : 1 / stepFactor;
      const nextZoom = Math.max(
        MIN_ZOOM,
        Math.min(MAX_ZOOM, Math.round(vp.zoom * factor * 100) / 100),
      );
      if (nextZoom === vp.zoom) return;

      const cursorX = e.clientX;
      const cursorY = e.clientY;
      const worldX = (cursorX - vp.x) / vp.zoom;
      const worldY = (cursorY - vp.y) / vp.zoom;
      const nextX = cursorX - worldX * nextZoom;
      const nextY = cursorY - worldY * nextZoom;

      setViewport(vid, {
        x: nextX,
        y: nextY,
        zoom: nextZoom,
      });
    };
    svgEl.addEventListener('wheel', onNativeWheel, { passive: false });
    return () => {
      svgEl.removeEventListener('wheel', onNativeWheel);
    };
  }, [setViewport]);

  // 稳定子层回调与 memo 化 L2 徽章映射，确保 VisualGroupLayer / EdgeLayer / EntityCard 的 React.memo 在 60fps 交互下完全生效
  const groupL2BadgeMap = useMemo(
    () => computeGroupL2BadgeMap(activeView, workspace.model.entities, workspace.views, lod),
    [activeView, workspace.model.entities, workspace.views, lod],
  );

  const handleSelectStub = useCallback(
    (eid: string) => {
      selectEntity(eid);
    },
    [selectEntity],
  );

  const handleDoubleClickStub = useCallback(
    (eid: string) => {
      if (!drillDownEntity(eid)) {
        focusEntityInWorkspace(eid, false);
      }
    },
    [drillDownEntity, focusEntityInWorkspace],
  );

  const handleStartStubConnect = useCallback(
    (ev: React.PointerEvent<SVGCircleElement>, stubEid: string, ax: number, ay: number) => {
      handlePortPointerDown(ev, stubEid, 'right', ax, ay);
    },
    [handlePortPointerDown],
  );

  const handleOpenGroupL2 = useCallback(
    (gid: string) => {
      openOrCreateDomainL2View(gid);
    },
    [openOrCreateDomainL2View],
  );

  const handleStartRenameGroup = useCallback((gid: string) => {
    setRenamingGroupId(gid);
  }, []);

  const handleCommitRenameGroup = useCallback(
    (gid: string, nextTitle: string) => {
      updateVisualGroup(gid, (prev) => ({ ...prev, title: nextTitle }), `重命名分组 ${nextTitle}`);
      setRenamingGroupId(null);
    },
    [updateVisualGroup],
  );

  const handleCancelRenameGroup = useCallback(() => {
    setRenamingGroupId(null);
  }, []);

  const handleSelectEdgeStable = useCallback(
    (edgeId: string) => {
      if (flowRecordingMode && activeFlowId !== null) {
        const targetEdge = projection.edges.find((ed) => ed.id === edgeId);
        const flow = workspace.model.flows[activeFlowId];
        if (targetEdge !== undefined && flow !== undefined) {
          const relIds = targetEdge.underlyingRelationIds;
          if (relIds.length === 1 && relIds[0] !== undefined) {
            const maxOrder = flow.steps.reduce((acc, st) => Math.max(acc, st.order), 0);
            addStepToFlow(activeFlowId, {
              order: maxOrder + 1,
              relationId: relIds[0],
              branch: 'main',
            });
            setRecordEdgePicker(null);
            return;
          }
          if (relIds.length > 1) {
            setRecordEdgePicker({ edgeId, relationIds: relIds });
            return;
          }
        }
      }
      selectEdge(edgeId);
    },
    [flowRecordingMode, activeFlowId, projection.edges, workspace.model.flows, addStepToFlow, selectEdge],
  );

  const handleCommitRenameEntity = useCallback(
    (eid: string, nextName: string) => {
      updateEntity(eid, (prev) => ({ ...prev, name: nextName }), `重命名 ${nextName}`);
      setRenamingEntityId(null);
    },
    [updateEntity],
  );

  const handleCancelRenameEntity = useCallback(() => {
    setRenamingEntityId(null);
  }, []);

  const handleEntityDoubleClick = useCallback(
    (e: React.MouseEvent<SVGGElement>, entityId: string) => {
      e.stopPropagation();
      const drilled = drillDownEntity(entityId);
      if (!drilled) {
        setRenamingEntityId(entityId);
      }
    },
    [drillDownEntity],
  );

  // 接收左侧导航栏（实体组件库 / 服务内部模块预设 / 已有实体池）拖入画布
  const handleCanvasDragOver = useCallback(
    (e: React.DragEvent<SVGSVGElement>) => {
      const types = Array.from(e.dataTransfer.types);
      if (
        !types.includes(DND_ENTITY_KIND_MIME) &&
        !types.includes(DND_EXISTING_ENTITY_MIME) &&
        !types.includes(DND_COMPONENT_PRESET_MIME)
      ) {
        return;
      }
      e.preventDefault();
      e.dataTransfer.dropEffect =
        types.includes(DND_ENTITY_KIND_MIME) || types.includes(DND_COMPONENT_PRESET_MIME)
          ? 'copy'
          : 'move';
      const worldX = (e.clientX - viewport.x) / viewport.zoom - 110;
      const worldY = (e.clientY - viewport.y) / viewport.zoom - 45;
      const snappedX = Math.round(worldX / gridSize) * gridSize;
      const snappedY = Math.round(worldY / gridSize) * gridSize;
      setDropGhostPos((prev) =>
        prev !== null && prev.x === snappedX && prev.y === snappedY
          ? prev
          : { x: snappedX, y: snappedY },
      );
    },
    [gridSize, viewport.x, viewport.y, viewport.zoom],
  );

  const handleCanvasDragLeave = useCallback(() => {
    setDropGhostPos(null);
  }, []);

  const handleCanvasDrop = useCallback(
    (e: React.DragEvent<SVGSVGElement>) => {
      e.preventDefault();
      setDropGhostPos(null);
      const worldX = (e.clientX - viewport.x) / viewport.zoom - 110;
      const worldY = (e.clientY - viewport.y) / viewport.zoom - 45;
      const snappedX = Math.round(worldX / gridSize) * gridSize;
      const snappedY = Math.round(worldY / gridSize) * gridSize;

      const rawPreset = e.dataTransfer.getData(DND_COMPONENT_PRESET_MIME).trim();
      if (rawPreset !== '') {
        try {
          const parsed = JSON.parse(rawPreset) as EntityCreationPreset & {
            kind?: EntityKind;
          };
          if (
            parsed.kind === 'component' ||
            parsed.kind === 'table' ||
            parsed.kind === 'cache_key' ||
            parsed.kind === 'event_schema'
          ) {
            createEntityAtPosition(parsed.kind, snappedX, snappedY, parsed);
            return;
          }
        } catch {
          // 忽略格式异常的预设数据
        }
      }

      const droppedKind = e.dataTransfer.getData(DND_ENTITY_KIND_MIME).trim();
      const validKinds: readonly EntityKind[] = [
        'domain',
        'gateway',
        'service',
        'component',
        'database',
        'cache',
        'queue',
        'table',
        'cache_key',
        'event_schema',
        'external',
      ];
      const matchedKind = validKinds.find((k) => k === droppedKind);
      if (matchedKind !== undefined) {
        createEntityAtPosition(matchedKind, snappedX, snappedY);
        return;
      }

      const existingId = e.dataTransfer.getData(DND_EXISTING_ENTITY_MIME).trim();
      if (existingId !== '') {
        addEntityToActiveView(existingId, { x: snappedX, y: snappedY });
      }
    },
    [
      addEntityToActiveView,
      createEntityAtPosition,
      gridSize,
      viewport.x,
      viewport.y,
      viewport.zoom,
    ],
  );

  const isSketch = styleMode === 'sketch';
  const canvasBg = isSketch
    ? theme === 'dark'
      ? '#15161B'
      : '#FBF8F1'
    : theme === 'dark'
      ? '#0B0F17'
      : '#F8FAFC';
  const dotColor = isSketch
    ? theme === 'dark'
      ? '#2E313D'
      : '#D8CFC0'
    : theme === 'dark'
      ? '#1E293B'
      : '#CBD5E1';
  const scaledGrid = gridSize * viewport.zoom;
  const patternOffsetX = ((viewport.x % scaledGrid) + scaledGrid) % scaledGrid;
  const patternOffsetY = ((viewport.y % scaledGrid) + scaledGrid) % scaledGrid;
  const isDark = theme === 'dark';

  if (activeView === undefined) {
    return (
      <div className="flex h-full w-full items-center justify-center bg-[#0B0F17] text-slate-400">
        未找到当前视图：{activeViewId}
      </div>
    );
  }

  return (
    <>
      <svg
        ref={svgRef}
        data-testid="arch-canvas"
        data-style-mode={styleMode}
        className="h-full w-full select-none touch-none"
        style={{
          backgroundColor: canvasBg,
          cursor: dragTransient !== null ? 'grabbing' : 'default',
        }}
        onPointerDown={handleCanvasPointerDown}
        onPointerMove={handleCanvasPointerMove}
        onPointerUp={handleCanvasPointerUp}
        onPointerCancel={handleCanvasPointerCancel}
        onContextMenu={handleCanvasContextMenu}
        onDragOver={handleCanvasDragOver}
        onDragLeave={handleCanvasDragLeave}
        onDrop={handleCanvasDrop}
      >
        <defs>
          <pattern
            id="arch-dot-grid"
            width={scaledGrid}
            height={scaledGrid}
            x={patternOffsetX}
            y={patternOffsetY}
            patternUnits="userSpaceOnUse"
          >
            <circle
              cx={1}
              cy={1}
              r={Math.max(0.8, Math.min(1.5, viewport.zoom * 1.1))}
              fill={dotColor}
            />
          </pattern>

          {/* 仅作用于几何描边/连线的手绘扰动滤镜（文字清晰锐利不发糊） */}
          <filter id="arch-sketch-stroke" x="-8%" y="-8%" width="116%" height="116%">
            <feTurbulence
              type="fractalNoise"
              baseFrequency="0.032"
              numOctaves="3"
              seed="7"
              result="noise"
            />
            <feDisplacementMap
              in="SourceGraphic"
              in2="noise"
              scale="3.4"
              xChannelSelector="R"
              yChannelSelector="G"
            />
          </filter>

          {/* 手绘草图风 45° 斜线阴影底纹 */}
          <pattern
            id="arch-sketch-hatch-dark"
            width="7"
            height="7"
            patternUnits="userSpaceOnUse"
            patternTransform="rotate(42)"
          >
            <line x1="0" y1="0" x2="0" y2="7" stroke="#475569" strokeWidth="1.2" strokeOpacity="0.45" />
          </pattern>
          <pattern
            id="arch-sketch-hatch-light"
            width="7"
            height="7"
            patternUnits="userSpaceOnUse"
            patternTransform="rotate(42)"
          >
            <line x1="0" y1="0" x2="0" y2="7" stroke="#94A3B8" strokeWidth="1.2" strokeOpacity="0.45" />
          </pattern>
        </defs>

        {appPreferences.showGrid && (
          <rect x={0} y={0} width="100%" height="100%" fill="url(#arch-dot-grid)" />
        )}

        <g
          data-layer="viewport-root"
          transform={`translate(${viewport.x}, ${viewport.y}) scale(${viewport.zoom})`}
        >
          {serviceBoundary !== null && (
            <ServiceBoundaryLayer
              context={serviceBoundary}
              nodes={activeView.nodes}
              theme={theme}
              styleMode={styleMode}
              hoveredConnectStubId={portDragPreview?.hoveredTargetId ?? null}
              onSelectStub={handleSelectStub}
              onDoubleClickStub={handleDoubleClickStub}
              onStartStubConnect={handleStartStubConnect}
            />
          )}

          <VisualGroupLayer
            groups={activeView.visualGroups ?? []}
            theme={theme}
            styleMode={styleMode}
            dragTransient={groupDragTransient}
            renamingGroupId={renamingGroupId}
            groupL2BadgeMap={groupL2BadgeMap}
            onGroupMovePointerDown={handleGroupMovePointerDown}
            onGroupResizePointerDown={handleGroupResizePointerDown}
            onGroupContextMenu={handleGroupContextMenu}
            onOpenGroupL2={handleOpenGroupL2}
            onStartRenameGroup={handleStartRenameGroup}
            onCommitRenameGroup={handleCommitRenameGroup}
            onCancelRenameGroup={handleCancelRenameGroup}
          />

          {routingXRayEnabled && <RoutingXRayLayer routing={routing} />}

          <EdgeLayer
            model={effectiveModel}
            edges={displayEdges}
            routing={routing}
            lod={lod}
            theme={theme}
            styleMode={styleMode}
            crossingStyle={routerOptions.crossingStyle}
            selectedEdgeId={selectedEdgeId}
            flowLensActive={activeFlowId !== null}
            edgeDragPreview={edgeDragPreview}
            manualWaypointEdgeIds={manualWaypointEdgeIds}
            {...(edgeDiffStatusMap !== undefined ? { edgeDiffStatusMap } : {})}
            onSelectEdge={handleSelectEdgeStable}
            onSegmentPointerDown={handleSegmentPointerDown}
            onEdgeContextMenu={handleEdgeContextMenu}
          />

          <g data-layer="entities">
            {projection.visibleNodeIds.map((entityId) => {
              const entity = effectiveModel.entities[entityId];
              const node = activeView.nodes[entityId];
              if (entity === undefined || node === undefined) return null;

              const isDraggingThis = dragTransient?.entityId === entityId;
              const isDraggingViaGroup =
                !isDraggingThis &&
                groupDragTransient?.mode === 'move' &&
                (groupDragTransient.containedNodeIds?.includes(entityId) ?? false);
              const cardDragDx = isDraggingThis
                ? dragTransient.dx
                : isDraggingViaGroup
                  ? (groupDragTransient?.dx ?? 0)
                  : 0;
              const cardDragDy = isDraggingThis
                ? dragTransient.dy
                : isDraggingViaGroup
                  ? (groupDragTransient?.dy ?? 0)
                  : 0;
              const adrHighlightedIds =
                activeAdrHighlightId !== null &&
                activeFlowId === null &&
                egoFocus === null &&
                impactVisual === null
                  ? workspace.model.adrs?.[activeAdrHighlightId]?.entityIds
                  : undefined;
              const hasAdrSpotlight =
                adrHighlightedIds !== undefined && adrHighlightedIds.length > 0;
              const adrHit = hasAdrSpotlight && adrHighlightedIds.includes(entityId);
              const impactHit =
                impactVisual !== null && impactVisual.highlightedVisibleNodeIds.has(entityId);
              const impactDimmed = impactVisual !== null && !impactHit;
              const diffStatus = visualDiffOverlay?.nodeStatusById.get(entityId);
              const visualDiffDimmed =
                visualDiffOverlay !== null &&
                visualDiff.dimUnchanged &&
                diffStatus === undefined;

              return (
                <EntityCard
                  key={entityId}
                  entity={entity}
                  node={node}
                  lod={lod}
                  theme={theme}
                  styleMode={styleMode}
                  selected={selectedEntityId === entityId || selectedEntitySet.has(entityId)}
                  highlighted={
                    projection.highlightedNodeIds.has(entityId) ||
                    adrHit ||
                    impactHit ||
                    diffStatus !== undefined
                  }
                  dimmed={
                    projection.dimmedNodeIds.has(entityId) ||
                    (hasAdrSpotlight && !adrHit) ||
                    impactDimmed ||
                    visualDiffDimmed
                  }
                  {...(diffStatus !== undefined ? { diffStatus } : {})}
                  hasDrillDown={drillableEntityIds.has(entityId)}
                  isConnectTarget={portDragPreview?.hoveredTargetId === entityId}
                  isRenaming={renamingEntityId === entityId}
                  dragDx={cardDragDx}
                  dragDy={cardDragDy}
                  onPointerDown={handleEntityPointerDown}
                  onDoubleClick={handleEntityDoubleClick}
                  onContextMenu={handleEntityContextMenu}
                  onPortPointerDown={handlePortPointerDown}
                  onCommitRename={handleCommitRenameEntity}
                  onCancelRename={handleCancelRenameEntity}
                />
              );
            })}
          </g>

          {visualDiffOverlay !== null && (
            <VisualDiffGhostsSvg
              overlay={visualDiffOverlay}
              theme={theme}
              showRemovedGhosts={visualDiff.showRemovedGhosts}
            />
          )}

          {/* 卡片端口拖拽拉线实时预览（Drag-to-Connect 橡皮筋曲线） */}
          {portDragPreview !== null && (() => {
            const dx = portDragPreview.currX - portDragPreview.startX;
            const ctrlOffset = Math.max(40, Math.abs(dx) * 0.45);
            const c1x = portDragPreview.startX + (dx >= 0 ? ctrlOffset : -ctrlOffset);
            const c2x = portDragPreview.currX - (dx >= 0 ? ctrlOffset : -ctrlOffset);
            const stroke = portDragPreview.hoveredTargetId !== null ? '#10B981' : '#38BDF8';
            return (
              <g data-layer="port-drag-preview" pointerEvents="none">
                <path
                  d={`M ${portDragPreview.startX} ${portDragPreview.startY} C ${c1x} ${portDragPreview.startY}, ${c2x} ${portDragPreview.currY}, ${portDragPreview.currX} ${portDragPreview.currY}`}
                  fill="none"
                  stroke={stroke}
                  strokeWidth={2}
                  strokeDasharray="6 4"
                />
                <circle
                  cx={portDragPreview.currX}
                  cy={portDragPreview.currY}
                  r={4.5}
                  fill={stroke}
                />
              </g>
            );
          })()}

          {/* 智能磁吸对齐辅助线（Snap Guides） */}
          {snapGuides.length > 0 && (
            <g data-layer="snap-guides" pointerEvents="none">
              {snapGuides.map((g, idx) =>
                g.axis === 'x' ? (
                  <line
                    key={`snap-x-${idx}`}
                    x1={g.coord}
                    y1={g.start}
                    x2={g.coord}
                    y2={g.end}
                    stroke="#38BDF8"
                    strokeWidth={1.1}
                    strokeDasharray="4 3"
                  />
                ) : (
                  <line
                    key={`snap-y-${idx}`}
                    x1={g.start}
                    y1={g.coord}
                    x2={g.end}
                    y2={g.coord}
                    stroke="#38BDF8"
                    strokeWidth={1.1}
                    strokeDasharray="4 3"
                  />
                ),
              )}
            </g>
          )}

          {/* 左侧组件库拖入画布时的网格对齐虚线落点预览 */}
          {dropGhostPos !== null && (
            <g data-layer="drop-ghost" pointerEvents="none">
              <rect
                x={dropGhostPos.x}
                y={dropGhostPos.y}
                width={220}
                height={90}
                rx={8}
                ry={8}
                fill="rgba(56, 189, 248, 0.12)"
                stroke="#38BDF8"
                strokeWidth={1.6}
                strokeDasharray="6 4"
              />
              <text
                x={dropGhostPos.x + 110}
                y={dropGhostPos.y + 49}
                textAnchor="middle"
                fill="#38BDF8"
                fontSize={11}
                fontWeight={600}
                className="font-mono"
              >
                松手放置到此处
              </text>
            </g>
          )}

          {/* Shift+Drag 框选虚线框 */}
          {marqueeBox !== null && marqueeBox.width > 2 && marqueeBox.height > 2 && (
            <rect
              x={marqueeBox.x}
              y={marqueeBox.y}
              width={marqueeBox.width}
              height={marqueeBox.height}
              rx={4}
              fill="rgba(56, 189, 248, 0.1)"
              stroke="#38BDF8"
              strokeWidth={1.2}
              strokeDasharray="5 3"
              pointerEvents="none"
            />
          )}
        </g>
      </svg>

      {/* v0.15 画布内 Git / 基线可视化架构 Diff 悬浮审阅胶囊（Zen 模式自动隐藏，绝不挤压画布） */}
      {visualDiff.active && !zenMode && (
        <VisualDiffFloatingBar
          visualDiff={visualDiff}
          overlay={visualDiffOverlay}
          selectedEntityId={selectedEntityId}
          selectedEdgeId={selectedEdgeId}
          theme={theme}
          onSwitchRef={(ref) => void openVisualDiff(ref)}
          onRefresh={() => void openVisualDiff(visualDiff.baseRef)}
          onToggleDimUnchanged={() =>
            setVisualDiffOptions({ dimUnchanged: !visualDiff.dimUnchanged })
          }
          onToggleRemovedGhosts={() =>
            setVisualDiffOptions({ showRemovedGhosts: !visualDiff.showRemovedGhosts })
          }
          onRollbackToBase={() => void useWorkspaceStore.getState().rollbackToVersion(visualDiff.baseRef)}
          onOpenVersionHistory={() => void useWorkspaceStore.getState().openVersionHistory()}
          onClose={closeVisualDiff}
          onFocusEntity={(eid) => {
            focusEntityInWorkspace(eid, false);
          }}
          onSwitchView={(vid) => setActiveView(vid)}
        />
      )}

      {/* 空画布零摩擦起草引导卡（当前视图 0 节点时浮现，添加首个节点后自动消失） */}
      {projection.visibleNodeIds.length === 0 && !zenMode && (
        <div
          data-testid="empty-canvas-starter"
          className={`fixed left-1/2 top-1/2 z-20 w-[440px] max-w-[90vw] -translate-x-1/2 -translate-y-1/2 rounded-2xl border p-5 text-center backdrop-blur-xl shadow-2xl ${
            isDark
              ? 'border-[#1F2937] bg-[#111827]/90 text-slate-200'
              : 'border-slate-200 bg-white/95 text-slate-800'
          }`}
        >
          <div className="font-mono text-[10.5px] uppercase tracking-widest text-sky-400">
            Quick Start · {activeView.name}
          </div>
          {(() => {
            const ctxKind = resolveViewContextKind(workspace.model, activeView);
            const emptyHeading =
              ctxKind === 'er_schema'
                ? '当前 ER 视图尚无数据表，点击下方立即起草'
                : ctxKind === 'cache_schema'
                  ? '当前 Cache Key-Space 视图尚无缓存键，点击下方立即定义'
                  : ctxKind === 'event_schema'
                    ? '当前 Event 视图尚无事件契约，点击下方立即起草'
                    : ctxKind === 'data_lineage'
                      ? '当前跨存储数据流视图为空，点击下方组合表 / 缓存键 / 事件契约'
                      : ctxKind === 'service_l3'
                        ? '当前 L3 服务内部视图尚无模块，点击下方拆分内部组件'
                        : '当前画布为空，点击下方放置首个架构节点';
            const quickButtons: Array<{ kind: EntityKind; label: string; cls: string }> =
              ctxKind === 'er_schema'
                ? [{ kind: 'table', label: '+ 数据表 (Table)', cls: 'border-amber-500/40 bg-amber-500/15 text-amber-400' }]
                : ctxKind === 'cache_schema'
                  ? [{ kind: 'cache_key', label: '+ 缓存键 (Cache Key)', cls: 'border-rose-500/40 bg-rose-500/15 text-rose-400' }]
                  : ctxKind === 'event_schema'
                    ? [{ kind: 'event_schema', label: '+ 事件契约 (Event Schema)', cls: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-400' }]
                    : ctxKind === 'data_lineage'
                      ? [
                          { kind: 'table', label: '+ 关系表 (Table)', cls: 'border-amber-500/40 bg-amber-500/15 text-amber-400' },
                          { kind: 'cache_key', label: '+ 缓存键 (Cache Key)', cls: 'border-rose-500/40 bg-rose-500/15 text-rose-400' },
                          { kind: 'event_schema', label: '+ 事件契约 (Event)', cls: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-400' },
                        ]
                      : ctxKind === 'service_l3'
                        ? [{ kind: 'component', label: '+ 内部组件 (Component)', cls: 'border-indigo-500/40 bg-indigo-500/15 text-indigo-400' }]
                        : [
                            { kind: 'gateway', label: '+ 网关', cls: 'border-cyan-500/40 bg-cyan-500/15 text-cyan-400' },
                            { kind: 'service', label: '+ 服务', cls: 'border-indigo-500/40 bg-indigo-500/15 text-indigo-400' },
                            { kind: 'database', label: '+ 数据库', cls: 'border-amber-500/40 bg-amber-500/15 text-amber-400' },
                            { kind: 'queue', label: '+ 消息队列', cls: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-400' },
                            { kind: 'cache', label: '+ 缓存', cls: 'border-rose-500/40 bg-rose-500/15 text-rose-400' },
                          ];
            return (
              <>
                <div className="mt-1.5 text-sm font-semibold">{emptyHeading}</div>
                <div className="mt-4 flex flex-wrap items-center justify-center gap-2 font-mono text-[11px]">
                  {quickButtons.map((btn) => (
                    <button
                      key={btn.kind}
                      type="button"
                      onClick={() => {
                        const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
                        const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
                        createEntityAtPosition(
                          btn.kind,
                          (vw / 2 - viewport.x) / viewport.zoom - 110,
                          (vh / 2 - viewport.y) / viewport.zoom - 45,
                        );
                      }}
                      className={`rounded-lg border px-3 py-1.5 font-semibold transition hover:brightness-110 ${btn.cls}`}
                    >
                      {btn.label}
                    </button>
                  ))}
                </div>
              </>
            );
          })()}
          <div className="mt-3.5 font-mono text-[10px] opacity-60">
            按 N 随时新建 · 拖拽卡片四边圆点拉线 · Tab 派生下游 · 双击/F2 改名 · ⌘D 复制
          </div>
        </div>
      )}

      {/* 变更影响面分析（Blast Radius / Impact Lens）悬浮洞察控制条 */}
      {impactReport !== null && impactFocus !== null && !zenMode && selectedEntityIds.length < 2 && (() => {
        const riskCls = (level: ImpactRiskLevel): string => {
          switch (level) {
            case 'critical':
              return 'bg-rose-500/20 text-rose-400 border-rose-500/40';
            case 'high':
              return 'bg-amber-500/20 text-amber-400 border-amber-500/40';
            case 'medium':
              return 'bg-sky-500/20 text-sky-400 border-sky-500/40';
            case 'low':
              return 'bg-emerald-500/20 text-emerald-400 border-emerald-500/40';
          }
        };
        const dirButtons: Array<{ value: ImpactDirection; label: string }> = [
          { value: 'both', label: '双向' },
          { value: 'upstream', label: '上游' },
          { value: 'downstream', label: '下游' },
        ];
        const depthButtons: Array<1 | 2 | 3> = [1, 2, 3];
        const inspectorOpen = selectedEntityId !== null || selectedEdgeId !== null;
        return (
          <div
            data-testid="impact-lens-banner"
            className={`fixed top-16 z-30 flex -translate-x-1/2 flex-wrap items-center gap-1.5 rounded-full border px-3 py-1.5 font-mono text-[11px] backdrop-blur-xl shadow-xl ${
              inspectorOpen
                ? 'left-[calc(22px+(100vw-300px)/2)] max-w-[calc(100vw-348px)] xl:left-1/2'
                : 'left-1/2 max-w-[92vw]'
            } ${
              isDark
                ? 'border-rose-500/40 bg-[#111827]/95 text-slate-100'
                : 'border-rose-400/50 bg-white/95 text-slate-900'
            }`}
          >
            <Radar className="h-3.5 w-3.5 shrink-0 text-rose-400" />
            <span className="max-w-[140px] truncate font-sans text-xs font-semibold">
              {impactReport.target.name}
            </span>
            <span
              className={`rounded-full border px-1.5 py-0.5 text-[9.5px] font-bold uppercase ${riskCls(impactReport.riskLevel)}`}
            >
              {impactReport.riskLevel}
            </span>
            <span className="text-[10px] opacity-75">
              上游 {impactReport.upstream.length} · 下游 {impactReport.downstream.length} · 链路{' '}
              {impactReport.impactedFlows.length}
            </span>

            <div className={`mx-0.5 flex items-center gap-0.5 border-x px-1.5 ${isDark ? 'border-slate-700' : 'border-slate-200'}`}>
              {depthButtons.map((d) => (
                <button
                  key={d}
                  type="button"
                  onClick={() => setImpactFocus({ ...impactFocus, maxDepth: d })}
                  className={`rounded px-1.5 py-0.5 text-[10px] transition ${
                    impactFocus.maxDepth === d
                      ? 'bg-rose-500/20 font-semibold text-rose-400'
                      : 'opacity-65 hover:bg-slate-500/15 hover:opacity-100'
                  }`}
                >
                  {d}跳
                </button>
              ))}
            </div>

            <div className="flex items-center gap-0.5">
              {dirButtons.map((b) => (
                <button
                  key={b.value}
                  type="button"
                  onClick={() => setImpactFocus({ ...impactFocus, direction: b.value })}
                  className={`rounded px-1.5 py-0.5 text-[10px] transition ${
                    impactFocus.direction === b.value
                      ? 'bg-sky-500/20 font-semibold text-sky-400'
                      : 'opacity-65 hover:bg-slate-500/15 hover:opacity-100'
                  }`}
                >
                  {b.label}
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={() => {
                const md = formatImpactReportMarkdown(impactReport);
                if (typeof navigator !== 'undefined' && navigator.clipboard !== undefined) {
                  void navigator.clipboard.writeText(md);
                  setImpactBannerCopied(true);
                  setTimeout(() => setImpactBannerCopied(false), 1600);
                }
              }}
              className="flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] opacity-80 hover:bg-slate-500/20 hover:opacity-100"
              title="复制 Markdown 影响面报告"
            >
              {impactBannerCopied ? (
                <Check className="h-3 w-3 text-emerald-400" />
              ) : (
                <Copy className="h-3 w-3" />
              )}
              <span>{impactBannerCopied ? '已复制' : 'MD'}</span>
            </button>

            <button
              type="button"
              onClick={() => setImpactFocus(null)}
              className="rounded-full p-0.5 opacity-60 hover:bg-slate-500/20 hover:opacity-100"
              title="退出影响面分析 (Esc)"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        );
      })()}

      {/* 多选悬浮微条（Shift+Click 或 Shift+Drag 框选 ≥2 节点时浮现：对齐 + 均分 + 复制 + 分组） */}
      {selectedEntityIds.length >= 2 && (
        <div
          data-testid="multi-select-toolbar"
          className={`fixed left-1/2 top-16 z-30 flex -translate-x-1/2 items-center gap-1 rounded-full border px-3 py-1.5 font-mono text-[11px] backdrop-blur-xl shadow-xl ${
            isDark
              ? 'border-sky-500/40 bg-[#111827]/95 text-slate-100'
              : 'border-sky-500/40 bg-white/95 text-slate-900'
          }`}
        >
          <span className="mr-1 font-semibold text-sky-400">
            已选 {selectedEntityIds.length}
          </span>

          {/* 对齐按钮组 */}
          <div className={`flex items-center gap-0.5 border-x px-1.5 ${isDark ? 'border-slate-700' : 'border-slate-200'}`}>
            <button
              type="button"
              onClick={() => alignSelectedEntities('left')}
              className="rounded p-1 opacity-75 hover:bg-sky-500/20 hover:text-sky-400 hover:opacity-100"
              title="左对齐"
            >
              <AlignStartVertical className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => alignSelectedEntities('center_x')}
              className="rounded p-1 opacity-75 hover:bg-sky-500/20 hover:text-sky-400 hover:opacity-100"
              title="水平居中对齐"
            >
              <AlignCenterVertical className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => alignSelectedEntities('right')}
              className="rounded p-1 opacity-75 hover:bg-sky-500/20 hover:text-sky-400 hover:opacity-100"
              title="右对齐"
            >
              <AlignEndVertical className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => alignSelectedEntities('top')}
              className="rounded p-1 opacity-75 hover:bg-sky-500/20 hover:text-sky-400 hover:opacity-100"
              title="顶对齐"
            >
              <AlignStartHorizontal className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => alignSelectedEntities('center_y')}
              className="rounded p-1 opacity-75 hover:bg-sky-500/20 hover:text-sky-400 hover:opacity-100"
              title="垂直居中对齐"
            >
              <AlignCenterHorizontal className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => alignSelectedEntities('bottom')}
              className="rounded p-1 opacity-75 hover:bg-sky-500/20 hover:text-sky-400 hover:opacity-100"
              title="底对齐"
            >
              <AlignEndHorizontal className="h-3.5 w-3.5" />
            </button>
            {selectedEntityIds.length >= 3 && (
              <>
                <button
                  type="button"
                  onClick={() => alignSelectedEntities('distribute_h')}
                  className="rounded p-1 opacity-75 hover:bg-sky-500/20 hover:text-sky-400 hover:opacity-100"
                  title="水平等距分布"
                >
                  <AlignHorizontalSpaceAround className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => alignSelectedEntities('distribute_v')}
                  className="rounded p-1 opacity-75 hover:bg-sky-500/20 hover:text-sky-400 hover:opacity-100"
                  title="垂直等距分布"
                >
                  <AlignVerticalSpaceAround className="h-3.5 w-3.5" />
                </button>
              </>
            )}
          </div>

          <button
            type="button"
            onClick={() => duplicateEntities(selectedEntityIds)}
            className="flex items-center gap-1 rounded-full px-2 py-0.5 opacity-80 hover:bg-slate-500/20 hover:opacity-100"
            title="复制选中节点 (Cmd/Ctrl+D)"
          >
            <Copy className="h-3 w-3" />
            <span>复制</span>
          </button>
          <button
            type="button"
            onClick={() => groupSelectedEntities('visual_group')}
            className="flex items-center gap-1 rounded-full bg-sky-500/20 px-2.5 py-0.5 text-sky-400 hover:bg-sky-500/30"
          >
            <Boxes className="h-3 w-3" />
            <span>视觉分组 (⌘G)</span>
          </button>
          <button
            type="button"
            onClick={() => groupSelectedEntities('domain')}
            className="flex items-center gap-1 rounded-full bg-violet-500/20 px-2.5 py-0.5 text-violet-400 hover:bg-violet-500/30"
          >
            <FolderPlus className="h-3 w-3" />
            <span>Domain</span>
          </button>
          <button
            type="button"
            onClick={clearSelection}
            className="rounded-full p-0.5 opacity-60 hover:bg-slate-500/20 hover:opacity-100"
            title="清除多选"
          >
            <X className="h-3 w-3" />
          </button>
        </div>
      )}

      {/* 按 N 键或从卡片端口拖至空白处松手时弹出的极速新建节点菜单 */}
      {quickSpawnMenu !== null && (() => {
        const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
        const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
        const menuW = 220;
        const menuH = 260;
        const left = Math.max(56, Math.min(quickSpawnMenu.clientX, vw - menuW - 12));
        const top = Math.max(64, Math.min(quickSpawnMenu.clientY, vh - menuH - 40));
        const ctxKind = resolveViewContextKind(workspace.model, activeView);
        const spawnOptions = buildContextualSpawnOptions(ctxKind);
        return (
          <div
            data-testid="quick-spawn-menu"
            style={{ left: `${left}px`, top: `${top}px`, width: `${menuW}px` }}
            className={`fixed z-50 rounded-xl border p-1.5 font-mono text-[11px] backdrop-blur-xl shadow-2xl ${
              isDark
                ? 'border-sky-500/40 bg-[#111827]/95 text-slate-200'
                : 'border-sky-500/40 bg-white/95 text-slate-800'
            }`}
          >
            <div className="flex items-center justify-between px-2 py-1 text-[10px] text-sky-400">
              <span>
                {quickSpawnMenu.connectFromEntityId !== undefined
                  ? '新建并连线至下游节点'
                  : '快捷新建节点 (N)'}
              </span>
              <button
                type="button"
                onClick={() => setQuickSpawnMenu(null)}
                className="rounded p-0.5 opacity-60 hover:opacity-100"
              >
                <X className="h-3 w-3" />
              </button>
            </div>
            {spawnOptions.map((opt) => (
              <button
                key={opt.key}
                type="button"
                onClick={() => {
                  if (quickSpawnMenu.connectFromEntityId !== undefined) {
                    createEntityAndConnectFrom(
                      quickSpawnMenu.connectFromEntityId,
                      opt.kind,
                      quickSpawnMenu.worldX,
                      quickSpawnMenu.worldY,
                      opt.preset,
                    );
                  } else {
                    createEntityAtPosition(
                      opt.kind,
                      quickSpawnMenu.worldX,
                      quickSpawnMenu.worldY,
                      opt.preset,
                    );
                  }
                  setQuickSpawnMenu(null);
                }}
                className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left transition ${
                  isDark ? 'hover:bg-slate-800/90' : 'hover:bg-slate-100'
                }`}
              >
                {opt.icon}
                <span>{opt.label}</span>
              </button>
            ))}
          </div>
        );
      })()}

      {/* VisualGroup 分组框右键菜单（改名 / 换色 / 删除，纯 ViewCommand） */}
      {groupContextMenu !== null && (() => {
        const grp = (activeView.visualGroups ?? []).find((g) => g.id === groupContextMenu.groupId);
        if (grp === undefined) return null;
        const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
        const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
        const left = Math.max(56, Math.min(groupContextMenu.clientX, vw - 220));
        const top = Math.max(64, Math.min(groupContextMenu.clientY, vh - 190));
        const tones: Array<{ id: GroupTone; swatch: string; label: string }> = [
          { id: 'neutral', swatch: '#94A3B8', label: '中性灰' },
          { id: 'blue', swatch: '#38BDF8', label: '天青' },
          { id: 'emerald', swatch: '#10B981', label: '翠绿' },
          { id: 'amber', swatch: '#F59E0B', label: '琥珀' },
          { id: 'rose', swatch: '#F43F5E', label: '玫瑰' },
          { id: 'violet', swatch: '#8B5CF6', label: '紫罗兰' },
        ];
        return (
          <div
            data-testid="visual-group-context-menu"
            style={{ left: `${left}px`, top: `${top}px`, width: '212px' }}
            className={`fixed z-50 rounded-xl border p-1.5 font-mono text-[11px] backdrop-blur-xl shadow-2xl ${
              isDark
                ? 'border-[#1F2937] bg-[#111827]/95 text-slate-200'
                : 'border-slate-200 bg-white/95 text-slate-800'
            }`}
          >
            <div className="truncate px-2 py-1 text-[10px] opacity-60">分组 · {grp.title}</div>
            <button
              type="button"
              onClick={() => {
                openOrCreateDomainL2View(grp.id);
                setGroupContextMenu(null);
              }}
              className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-violet-400 transition ${
                isDark ? 'hover:bg-violet-500/15' : 'hover:bg-violet-50'
              }`}
            >
              <ArrowDownRight className="h-3.5 w-3.5 text-violet-400" />
              <span>进入 / 创建 L2 域架构视图</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setRenamingGroupId(grp.id);
                setGroupContextMenu(null);
              }}
              className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left transition ${
                isDark ? 'hover:bg-slate-800/90' : 'hover:bg-slate-100'
              }`}
            >
              <Pencil className="h-3.5 w-3.5 text-sky-400" />
              <span>重命名分组</span>
            </button>
            <div className="px-2 py-1.5">
              <div className="mb-1 text-[9.5px] opacity-55">边界配色</div>
              <div className="flex items-center gap-1.5">
                {tones.map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => {
                      updateVisualGroup(grp.id, (prev) => ({ ...prev, tone: t.id }), `切换分组配色 ${t.label}`);
                      setGroupContextMenu(null);
                    }}
                    className={`h-5 w-5 rounded-full border-2 transition hover:scale-110 ${
                      (grp.tone ?? 'neutral') === t.id ? 'border-white shadow' : 'border-transparent'
                    }`}
                    style={{ backgroundColor: t.swatch }}
                    title={t.label}
                  />
                ))}
              </div>
            </div>
            <div className={`my-1 border-t ${isDark ? 'border-slate-800' : 'border-slate-200'}`} />
            <button
              type="button"
              onClick={() => {
                deleteVisualGroup(grp.id);
                setGroupContextMenu(null);
              }}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-rose-400 transition hover:bg-rose-500/15"
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span>删除分组框（保留节点）</span>
            </button>
          </div>
        );
      })()}

      {/* 画布空白处右键上下文菜单（支持在光标位置快速新建实体、视图与快捷操作） */}
      {canvasContextMenu !== null && (() => {
        const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
        const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
        const ctxKind = resolveViewContextKind(workspace.model, activeView);
        const createOptions = buildContextualSpawnOptions(ctxKind);
        const menuW = 244;
        const menuH = Math.min(460, 220 + createOptions.length * 32);
        const left = Math.max(8, Math.min(canvasContextMenu.clientX, vw - menuW - 8));
        const top = Math.max(8, Math.min(canvasContextMenu.clientY, vh - menuH - 8));

        const divider = isDark ? 'border-slate-800' : 'border-slate-200';
        const itemClass = isDark
          ? 'hover:bg-slate-800/90 text-slate-200'
          : 'hover:bg-slate-100 text-slate-800';

        return (
          <div
            data-testid="canvas-context-menu"
            style={{ left: `${left}px`, top: `${top}px`, width: `${menuW}px` }}
            className={`fixed z-50 rounded-xl border p-1.5 font-mono text-[11px] backdrop-blur-xl shadow-2xl ${
              isDark
                ? 'border-[#1F2937] bg-[#111827]/95 text-slate-200'
                : 'border-slate-200 bg-white/95 text-slate-800'
            }`}
          >
            <div className="flex items-center gap-1 px-2 py-1 text-[10px] uppercase tracking-wider opacity-50">
              <Plus className="h-3 w-3" />
              <span>在此处新建</span>
            </div>
            {createOptions.map((opt) => (
              <button
                key={opt.key}
                type="button"
                onClick={() => {
                  createEntityAtPosition(
                    opt.kind,
                    canvasContextMenu.worldX,
                    canvasContextMenu.worldY,
                    opt.preset,
                  );
                  setCanvasContextMenu(null);
                }}
                className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left transition ${itemClass}`}
              >
                <span className="shrink-0">{opt.icon}</span>
                <span className="truncate">{opt.label}</span>
              </button>
            ))}

            <div className={`my-1.5 border-t ${divider}`} />

            <button
              type="button"
              data-testid="ctx-auto-layout"
              onClick={() => {
                autoLayoutActiveView('auto');
                requestAnimationFrame(() => fitToView());
                setCanvasContextMenu(null);
              }}
              className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left transition ${itemClass}`}
            >
              <span className="flex items-center gap-2">
                <LayoutGrid className="h-3.5 w-3.5 text-sky-400" />
                <span>自动合理布局</span>
              </span>
              <span className="text-[9.5px] opacity-45">智能</span>
            </button>

            <div className="grid grid-cols-2 gap-1 px-1 pb-0.5">
              <button
                type="button"
                data-testid="ctx-auto-layout-lr"
                onClick={() => {
                  autoLayoutActiveView('LR');
                  requestAnimationFrame(() => fitToView());
                  setCanvasContextMenu(null);
                }}
                className={`rounded-md px-2 py-1 text-center text-[10px] opacity-80 transition hover:opacity-100 ${itemClass}`}
                title="按左→右分层自动排布"
              >
                左右分层 (LR)
              </button>
              <button
                type="button"
                data-testid="ctx-auto-layout-tb"
                onClick={() => {
                  autoLayoutActiveView('TB');
                  requestAnimationFrame(() => fitToView());
                  setCanvasContextMenu(null);
                }}
                className={`rounded-md px-2 py-1 text-center text-[10px] opacity-80 transition hover:opacity-100 ${itemClass}`}
                title="按上→下分层自动排布"
              >
                上下分层 (TB)
              </button>
            </div>

            <button
              type="button"
              onClick={() => {
                fitToView();
                setCanvasContextMenu(null);
              }}
              className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left transition ${itemClass}`}
            >
              <span className="flex items-center gap-2">
                <Scan className="h-3.5 w-3.5 opacity-75" />
                <span>自适应画布</span>
              </span>
              <span className="text-[10px] opacity-45">0</span>
            </button>

            <button
              type="button"
              disabled={manualWaypointEdgeIds.size === 0}
              onClick={() => {
                resetAllManualRoutes();
                setCanvasContextMenu(null);
              }}
              className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left transition disabled:opacity-35 ${itemClass}`}
            >
              <RotateCcw className="h-3.5 w-3.5 opacity-75" />
              <span>重置全部手动拐点</span>
            </button>

            <div className="grid grid-cols-2 gap-1 pt-0.5">
              <button
                type="button"
                disabled={!history.canUndo}
                onClick={() => {
                  undo();
                  setCanvasContextMenu(null);
                }}
                className={`flex items-center justify-center gap-1 rounded-lg px-2 py-1.5 transition disabled:opacity-35 ${itemClass}`}
              >
                <Undo2 className="h-3 w-3" />
                <span>撤销</span>
              </button>
              <button
                type="button"
                disabled={!history.canRedo}
                onClick={() => {
                  redo();
                  setCanvasContextMenu(null);
                }}
                className={`flex items-center justify-center gap-1 rounded-lg px-2 py-1.5 transition disabled:opacity-35 ${itemClass}`}
              >
                <Redo2 className="h-3 w-3" />
                <span>重做</span>
              </button>
            </div>

            <div className={`my-1.5 border-t ${divider}`} />

            <button
              type="button"
              onClick={() => {
                setCanvasContextMenu(null);
                openCommandPalette();
              }}
              className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left transition ${itemClass}`}
            >
              <span className="flex items-center gap-2">
                <Command className="h-3.5 w-3.5 text-sky-400" />
                <span>打开命令面板</span>
              </span>
              <span className="text-[10px] opacity-45">⌘K</span>
            </button>

            <button
              type="button"
              onClick={() => {
                downloadDualThemeSvg(workspace, activeViewId, { routerOptions });
                setCanvasContextMenu(null);
              }}
              className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left transition ${itemClass}`}
            >
              <Download className="h-3.5 w-3.5 opacity-75" />
              <span>导出双主题 SVG</span>
            </button>

            <button
              type="button"
              onClick={() => {
                toggleZenMode();
                setCanvasContextMenu(null);
              }}
              className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left transition ${itemClass}`}
            >
              <span className="flex items-center gap-2">
                <Maximize2 className="h-3.5 w-3.5 opacity-75" />
                <span>切换 Zen 模式</span>
              </span>
              <span className="text-[10px] opacity-45">Z</span>
            </button>
          </div>
        );
      })()}

      {/* 点击连线引导横幅（从实体右键菜单点击「连线至其他节点」时出现） */}
      {connectSourceId !== null && (
        <div
          className={`fixed left-1/2 top-16 z-40 flex -translate-x-1/2 items-center gap-2 rounded-full border px-3.5 py-1.5 font-mono text-[11px] backdrop-blur-xl shadow-xl ${
            isDark
              ? 'border-sky-500/60 bg-[#111827]/95 text-sky-300'
              : 'border-sky-600/60 bg-white/95 text-sky-700'
          }`}
        >
          <Link2 className="h-3.5 w-3.5" />
          <span>
            正在从 <strong>{workspace.model.entities[connectSourceId]?.name ?? connectSourceId}</strong> 建立连线 — 点击目标卡片完成连接
          </span>
          <button
            type="button"
            onClick={() => setConnectSourceId(null)}
            className="rounded-full px-1.5 py-0.5 text-[10px] hover:bg-slate-500/20"
          >
            取消 (Esc)
          </button>
        </div>
      )}

      {/* 实体右键上下文菜单 */}
      {entityContextMenu !== null && (() => {
        const entity = workspace.model.entities[entityContextMenu.entityId];
        const node = activeView.nodes[entityContextMenu.entityId];
        if (entity === undefined || node === undefined) return null;

        const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
        const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
        const menuW = 232;
        const menuH = 340;
        const left = Math.max(8, Math.min(entityContextMenu.clientX, vw - menuW - 8));
        const top = Math.max(8, Math.min(entityContextMenu.clientY, vh - menuH - 8));

        const isLocked = lockedEntityIds.includes(entity.id);
        const isCollapsed = node.collapsed === true;
        const isEgo = egoFocus?.entityId === entity.id;
        const isImpact = impactFocus?.entityId === entity.id;
        const canDrill = drillableEntityIds.has(entity.id);
        const divider = isDark ? 'border-slate-800' : 'border-slate-200';
        const itemClass = isDark
          ? 'hover:bg-slate-800/90 text-slate-200'
          : 'hover:bg-slate-100 text-slate-800';

        return (
          <div
            data-testid="entity-context-menu"
            style={{ left: `${left}px`, top: `${top}px`, width: `${menuW}px` }}
            className={`fixed z-50 rounded-xl border p-1.5 font-mono text-[11px] backdrop-blur-xl shadow-2xl ${
              isDark
                ? 'border-[#1F2937] bg-[#111827]/95 text-slate-200'
                : 'border-slate-200 bg-white/95 text-slate-800'
            }`}
          >
            <div className={`mb-1 border-b px-2 py-1.5 ${divider}`}>
              <div className="truncate font-sans text-xs font-semibold">{entity.name}</div>
              <div className="truncate text-[10px] opacity-55">
                {entity.kind.toUpperCase()} · {entity.id}
              </div>
            </div>

            <button
              type="button"
              onClick={() => {
                spawnDownstreamEntity(entity.id);
                setEntityContextMenu(null);
              }}
              className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left transition ${itemClass}`}
            >
              <span className="flex items-center gap-2">
                <GitBranchPlus className="h-3.5 w-3.5 text-sky-400" />
                <span>派生下游节点并连线</span>
              </span>
              <span className="text-[10px] opacity-45">Tab</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setConnectSourceId(entity.id);
                setEntityContextMenu(null);
              }}
              className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left transition ${itemClass}`}
            >
              <Link2 className="h-3.5 w-3.5 text-emerald-400" />
              <span>连线至其他节点…</span>
            </button>

            {canDrill && (
              <button
                type="button"
                onClick={() => {
                  drillDownEntity(entity.id);
                  setEntityContextMenu(null);
                }}
                className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-sky-400 transition hover:bg-sky-500/15`}
              >
                <ArrowDownRight className="h-3.5 w-3.5" />
                <span>进入下钻子视图</span>
              </button>
            )}

            <div className={`my-1.5 border-t ${divider}`} />

            <button
              type="button"
              onClick={() => {
                setEgoFocus(isEgo ? null : { entityId: entity.id, hops: 1 });
                setEntityContextMenu(null);
              }}
              className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left transition ${itemClass}`}
            >
              <Crosshair className="h-3.5 w-3.5 opacity-75" />
              <span>{isEgo ? '取消 1-Hop 聚焦' : '1-Hop 邻域聚焦'}</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setImpactFocus(
                  isImpact ? null : { entityId: entity.id, maxDepth: 3, direction: 'both' },
                );
                selectEntity(entity.id);
                setEntityContextMenu(null);
              }}
              className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left transition ${itemClass}`}
            >
              <Radar className="h-3.5 w-3.5 text-rose-400" />
              <span>{isImpact ? '退出变更影响面分析' : '变更影响面分析 (Blast Radius)'}</span>
            </button>

            <button
              type="button"
              onClick={() => {
                toggleNodeCollapsed(entity.id);
                setEntityContextMenu(null);
              }}
              className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left transition ${itemClass}`}
            >
              {isCollapsed ? (
                <UnfoldVertical className="h-3.5 w-3.5 opacity-75" />
              ) : (
                <FoldVertical className="h-3.5 w-3.5 opacity-75" />
              )}
              <span>{isCollapsed ? '展开卡片详情' : '折叠卡片'}</span>
            </button>

            <button
              type="button"
              onClick={() => {
                toggleNodeLock(entity.id);
                setEntityContextMenu(null);
              }}
              className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left transition ${itemClass}`}
            >
              {isLocked ? (
                <Unlock className="h-3.5 w-3.5 text-amber-400" />
              ) : (
                <Lock className="h-3.5 w-3.5 opacity-75" />
              )}
              <span>{isLocked ? '解锁节点位置' : '锁定节点位置'}</span>
            </button>

            <button
              type="button"
              onClick={() => {
                selectEntity(entity.id);
                setEntityContextMenu(null);
              }}
              className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left transition ${itemClass}`}
            >
              <Sliders className="h-3.5 w-3.5 opacity-75" />
              <span>打开属性检查器</span>
            </button>

            <div className={`my-1.5 border-t ${divider}`} />

            <button
              type="button"
              onClick={() => {
                removeEntityFromActiveView(entity.id);
                setEntityContextMenu(null);
              }}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-amber-400 transition hover:bg-amber-500/15"
            >
              <EyeOff className="h-3.5 w-3.5" />
              <span>仅从当前视图移除</span>
            </button>

            <button
              type="button"
              onClick={() => {
                deleteEntityFromModel(entity.id);
                setEntityContextMenu(null);
              }}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-rose-400 transition hover:bg-rose-500/15"
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span>从模型永久删除</span>
            </button>
          </div>
        );
      })()}

      {/* 边右键上下文菜单（支持自动路由重置、方向反转、视图隐藏与模型删除） */}
      {edgeContextMenu !== null && (() => {
        const edgeObj = projection.edges.find((e) => e.id === edgeContextMenu.edgeId);
        const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
        const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
        const menuW = 224;
        const menuH = 250;
        const left = Math.max(8, Math.min(edgeContextMenu.clientX, vw - menuW - 8));
        const top = Math.max(8, Math.min(edgeContextMenu.clientY, vh - menuH - 8));
        const divider = isDark ? 'border-slate-800' : 'border-slate-200';

        const singleDirectRelId =
          edgeObj !== undefined &&
          !edgeObj.isRolledUp &&
          edgeObj.underlyingRelationIds.length === 1
            ? (edgeObj.underlyingRelationIds[0] ?? null)
            : null;
        const srcName = edgeObj
          ? (workspace.model.entities[edgeObj.sourceEntityId]?.name ?? edgeObj.sourceEntityId)
          : '';
        const tgtName = edgeObj
          ? (workspace.model.entities[edgeObj.targetEntityId]?.name ?? edgeObj.targetEntityId)
          : '';

        return (
          <div
            data-testid="edge-context-menu"
            style={{ left: `${left}px`, top: `${top}px`, width: `${menuW}px` }}
            className={`fixed z-50 rounded-xl border p-1.5 font-mono text-[11px] backdrop-blur-xl shadow-2xl ${
              isDark
                ? 'border-[#1F2937] bg-[#111827]/95 text-slate-200'
                : 'border-slate-200 bg-white/95 text-slate-800'
            }`}
          >
            {edgeObj !== undefined && (
              <div className={`mb-1 border-b px-2 py-1.5 ${divider}`}>
                <div className="truncate font-sans text-xs font-semibold">
                  {srcName} → {tgtName}
                </div>
                <div className="truncate text-[10px] opacity-55">
                  {edgeObj.kind.toUpperCase()} · {edgeObj.badgeText}
                </div>
              </div>
            )}

            <button
              type="button"
              disabled={!manualWaypointEdgeIds.has(edgeContextMenu.edgeId)}
              onClick={() => {
                resetEdgeToAutoRoute(edgeContextMenu.edgeId);
                setEdgeContextMenu(null);
              }}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left transition hover:bg-sky-500/15 hover:text-sky-400 disabled:opacity-35"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>重置为自动路由</span>
            </button>

            {singleDirectRelId !== null && (
              <button
                type="button"
                onClick={() => {
                  reverseRelationDirection(singleDirectRelId);
                  setEdgeContextMenu(null);
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left transition hover:bg-slate-500/15"
              >
                <ArrowLeftRight className="h-3.5 w-3.5" />
                <span>反转连线方向</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => {
                selectEdge(edgeContextMenu.edgeId);
                setEdgeContextMenu(null);
              }}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left transition hover:bg-slate-500/15"
            >
              <Sliders className="h-3.5 w-3.5" />
              <span>打开边属性检查器</span>
            </button>

            <div className={`my-1.5 border-t ${divider}`} />

            <button
              type="button"
              onClick={() => {
                toggleEdgeHidden(edgeContextMenu.edgeId);
                setEdgeContextMenu(null);
              }}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-amber-400 transition hover:bg-amber-500/15"
            >
              <EyeOff className="h-3.5 w-3.5" />
              <span>仅在当前视图隐藏</span>
            </button>

            {edgeObj !== undefined && edgeObj.underlyingRelationIds.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  deleteRelationsFromModel(edgeObj.underlyingRelationIds);
                  setEdgeContextMenu(null);
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-rose-400 transition hover:bg-rose-500/15"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>
                  从模型删除连线
                  {edgeObj.underlyingRelationIds.length > 1
                    ? ` (${edgeObj.underlyingRelationIds.length} 条)`
                    : ''}
                </span>
              </button>
            )}
          </div>
        );
      })()}

      {/* 按需唤出的画布迷你概览图（默认隐藏，M 键或左下角按钮切换，零挤压画布） */}
      {minimapOpen && !zenMode && activeView !== undefined && (
        <CanvasMinimap
          model={effectiveModel}
          view={activeView}
          visibleNodeIds={projection.visibleNodeIds}
          viewport={viewport}
          theme={theme}
          bottomOffset={drawerOpen ? drawerHeight + 84 : 84}
          onPanTo={(nextVp) => setViewport(activeViewId, nextVp)}
          onClose={toggleMinimap}
        />
      )}

      {/* Flow 录制模式下点击折叠/上卷边时弹出的关系挑选浮层 */}
      {recordEdgePicker !== null && flowRecordingMode && activeFlowId !== null && (
        <div
          data-testid="flow-record-edge-picker"
          className={`fixed left-1/2 top-28 z-40 w-80 -translate-x-1/2 rounded-xl border p-2.5 text-xs backdrop-blur-xl ${
            theme === 'dark'
              ? 'border-[#1F2937] bg-[#111827]/95 text-slate-200 shadow-2xl shadow-black/50'
              : 'border-slate-200 bg-white/95 text-slate-800 shadow-xl shadow-slate-900/10'
          }`}
        >
          <div className="mb-1.5 flex items-center justify-between">
            <span className="font-mono text-[10.5px] font-semibold text-sky-400">
              选择要录制到链路的关系 ({recordEdgePicker.relationIds.length})
            </span>
            <button
              type="button"
              onClick={() => setRecordEdgePicker(null)}
              className="rounded px-1 text-[10px] opacity-65 hover:bg-slate-500/20 hover:opacity-100"
            >
              取消
            </button>
          </div>
          <div className="max-h-48 space-y-1 overflow-y-auto">
            {recordEdgePicker.relationIds.map((rid) => {
              const rel = workspace.model.relations[rid];
              if (rel === undefined) return null;
              const srcName = workspace.model.entities[rel.source.entityId]?.name ?? rel.source.entityId;
              const tgtName = workspace.model.entities[rel.target.entityId]?.name ?? rel.target.entityId;
              return (
                <button
                  key={rid}
                  type="button"
                  onClick={() => {
                    const flow = workspace.model.flows[activeFlowId];
                    if (flow !== undefined) {
                      const maxOrder = flow.steps.reduce((acc, st) => Math.max(acc, st.order), 0);
                      addStepToFlow(activeFlowId, {
                        order: maxOrder + 1,
                        relationId: rid,
                        branch: 'main',
                      });
                    }
                    setRecordEdgePicker(null);
                  }}
                  className="flex w-full items-center justify-between rounded-lg border border-transparent px-2 py-1.5 text-left transition hover:border-sky-500/40 hover:bg-sky-500/15"
                >
                  <span className="truncate font-medium">
                    {srcName} → {tgtName}
                  </span>
                  <span className="ml-2 shrink-0 font-mono text-[10px] opacity-70">
                    {rel.protocol ?? rel.kind}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* 连线后顺手绑定目标接口 (Endpoint / Topic) 浮层 */}
      {recentRelationPicker !== null && (() => {
        const tgtEnt = workspace.model.entities[recentRelationPicker.targetEntityId];
        const members = (tgtEnt?.members ?? []).filter(
          (m) => m.kind === 'endpoint' || m.kind === 'topic',
        );
        if (members.length === 0) return null;
        const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
        const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
        const left = Math.min(recentRelationPicker.clientX + 12, vw - 260);
        const top = Math.min(recentRelationPicker.clientY + 12, vh - 240);
        return (
          <div
            data-testid="arch-relation-endpoint-picker"
            style={{ left: `${Math.max(56, left)}px`, top: `${Math.max(56, top)}px` }}
            className={`fixed z-40 w-[248px] rounded-xl border p-2.5 text-xs shadow-2xl backdrop-blur-xl ${
              isDark
                ? 'border-sky-500/40 bg-[#111827]/96 text-slate-200'
                : 'border-sky-400/50 bg-white/96 text-slate-800'
            }`}
          >
            <div className="mb-1.5 flex items-center justify-between gap-1">
              <span className="truncate font-mono text-[10px] font-semibold text-sky-400">
                绑定目标接口 · {recentRelationPicker.targetName}
              </span>
              <button
                type="button"
                onClick={() => setRecentRelationPicker(null)}
                className="rounded px-1 text-[10px] opacity-60 hover:opacity-100"
              >
                跳过
              </button>
            </div>
            <div className="max-h-44 space-y-1 overflow-y-auto">
              {members.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  data-testid={`arch-bind-endpoint-${m.id}`}
                  onClick={() => {
                    updateRelation(
                      recentRelationPicker.relationId,
                      (prev) => ({
                        ...prev,
                        target: { ...prev.target, memberId: m.id },
                        label: m.name,
                      }),
                      `绑定调用接口 ${m.name}`,
                    );
                    setRecentRelationPicker(null);
                  }}
                  className={`flex w-full items-center justify-between rounded-lg px-2 py-1 text-left transition ${
                    isDark ? 'hover:bg-sky-500/20' : 'hover:bg-sky-50'
                  }`}
                >
                  <span className="truncate font-mono text-[11px] font-medium">{m.name}</span>
                  <span className="ml-1 shrink-0 rounded bg-slate-500/15 px-1 py-0.5 font-mono text-[9px] uppercase opacity-70">
                    {m.kind}
                  </span>
                </button>
              ))}
            </div>
          </div>
        );
      })()}

      {/* Routing X-Ray 开启时左下角浮现的实时调参微卡 */}
      <RoutingXRayTunerCard
        gridCols={routing.debug.gridX.length}
        gridRows={routing.debug.gridY.length}
        crossingCount={routing.crossings.length}
      />
    </>
  );
}
