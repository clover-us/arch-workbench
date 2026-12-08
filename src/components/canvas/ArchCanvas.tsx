import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlignCenterHorizontal,
  AlignCenterVertical,
  AlignEndHorizontal,
  AlignEndVertical,
  AlignHorizontalSpaceAround,
  AlignStartHorizontal,
  AlignStartVertical,
  AlignVerticalSpaceAround,
  Boxes,
  Check,
  Copy,
  EyeOff,
  FolderInput,
  FolderPlus,
  Radar,
  Tag,
  X,
} from 'lucide-react';
import { computeServiceBoundaryContext } from '../../core/engine/boundaryContext';
import {
  applyAxisGridLock,
  computeDraggedSegmentWaypoints,
  computeSnapGuides,
  normalizeOrthogonalPoints,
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
import {
  collectViewRelatedMemberIds,
  resolveViewLayoutLod,
  resolveViewLod,
  routeViewEdges,
} from '../../core/engine/router';
import { getViewDisplayModeMeta } from '../../core/engine/utils/cardMetrics';
import { resolveViewContextKind } from '../../core/engine/viewRules';
import { isDataSchemaEntityKind } from '../../core/schema/constants';
import { CanvasContextMenus } from './CanvasContextMenus';
import {
  buildSmoothFreehandPath,
  isEditableEventTarget,
  MAX_ZOOM,
  MIN_ZOOM,
  type ArchCanvasStats,
  type CanvasContextMenuState,
  type DragSession,
  type EdgeContextMenuState,
  type EdgeSegmentDragSession,
  type EntityContextMenuState,
  type FreehandDrawSession,
  type MarqueeSession,
  type PanSession,
} from './archCanvasGeometry';
import { ArchCanvasRecentRelationPicker } from './ArchCanvasRecentRelationPicker';
import {
  computeVisualDiffOverlay,
  resolveRenderedEdgeDiffStatus,
} from '../../core/engine/visualDiff';
import {
  computeGroupL2BadgeMap,
  computeWheelViewportUpdate,
  getCanvasLeftInsetPx,
  getCanvasSafeAreaCenterOffsetPx,
  measureNodeCardRect,
  resolveCanvasEscapeLayer,
} from './canvasHelpers';
import type {
  EntityKind,
  Point,
  ProjectionFilterOptions,
  Rect,
  ViewDisplayMode,
  ViewportState,
  VisualGroup,
} from '../../core/schema/types';
import {
  useWorkspaceStore,
  type CanvasToolMode,
  type EntityCreationPreset,
  type FreehandStroke,
} from '../../store/useWorkspaceStore';
import { getZoomFactorForSensitivity } from '../../utils/appPreferences';
import { useI18n } from '../../utils/i18n';
import { trNow } from '../../utils/localeRuntime';
import { isImeComposing } from '../../utils/ime';
import { CanvasMinimap } from './CanvasMinimap';
import { EdgeLayer, type EdgeDragPreview } from './EdgeLayer';
import { EmptyCanvasOnboarding } from './EmptyCanvasOnboarding';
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

export type { ArchCanvasStats };

interface ArchCanvasProps {
  onFitViewRef?: React.MutableRefObject<(() => void) | null>;
  onStatsChange?: (stats: ArchCanvasStats) => void;
}

export function ArchCanvas({ onFitViewRef, onStatsChange }: ArchCanvasProps) {
  const { tr, locale } = useI18n();
  const workspace = useWorkspaceStore((s) => s.workspace);
  const activeViewId = useWorkspaceStore((s) => s.activeViewId);
  const viewports = useWorkspaceStore((s) => s.viewports);
  const dragTransient = useWorkspaceStore((s) => s.dragTransient);
  const lockedEntityIds = useWorkspaceStore((s) => s.lockedEntityIds);
  const selectedEntityId = useWorkspaceStore((s) => s.selectedEntityId);
  const selectedEntityIds = useWorkspaceStore((s) => s.selectedEntityIds);
  const selectedEdgeId = useWorkspaceStore((s) => s.selectedEdgeId);
  const inspectorOpen = useWorkspaceStore((s) => s.inspectorOpen);

  const enabledChannels = useWorkspaceStore((s) => s.enabledChannels);
  const consolidateEdgesOverride = useWorkspaceStore((s) => s.consolidateEdgesOverride);
  const activeFlowId = useWorkspaceStore((s) => s.activeFlowId);
  const activeFlowStepOrder = useWorkspaceStore((s) => s.activeFlowStepOrder);
  const flowRecordingMode = useWorkspaceStore((s) => s.flowRecordingMode);
  const activeAdrHighlightId = useWorkspaceStore((s) => s.activeAdrHighlightId);
  const activeEnvOverlayId = useWorkspaceStore((s) => s.activeEnvOverlayId);
  const domainSummaryMode = useWorkspaceStore((s) => s.domainSummaryMode);
  const minimapOpen = useWorkspaceStore((s) => s.minimapOpen);
  const leftNavOpen = useWorkspaceStore((s) => s.leftNavOpen);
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
  const [quickHintDismissed, setQuickHintDismissed] = useState(false);
  const fittedViewIdsRef = useRef<Set<string>>(new Set());
  const fittedWorkspaceIdRef = useRef<string>(workspace.config.id);
  const [recentRelationPicker, setRecentRelationPicker] = useState<{
    relationId: string;
    sourceEntityId: string;
    sourceName: string;
    targetEntityId: string;
    targetName: string;
    clientX: number;
    clientY: number;
  } | null>(null);
  const [multiSelectPopover, setMultiSelectPopover] = useState<'domain' | 'tech' | null>(null);
  const [batchTechDraft, setBatchTechDraft] = useState('');
  useEffect(() => {
    if (selectedEntityIds.length < 2) {
      setMultiSelectPopover(null);
      setBatchTechDraft('');
    }
  }, [selectedEntityIds.length]);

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
    hasMoved: boolean;
  } | null>(null);

  const theme = useWorkspaceStore((s) => s.theme);
  const styleMode = useWorkspaceStore((s) => s.styleMode);
  const toolMode = useWorkspaceStore((s) => s.canvasToolMode);
  const drawColor = useWorkspaceStore((s) => s.freehandColor);
  const drawStrokeWidth = useWorkspaceStore((s) => s.freehandStrokeWidth);
  const freehandStrokesByView = useWorkspaceStore((s) => s.freehandStrokesByView);
  const setCanvasToolMode = useWorkspaceStore((s) => s.setCanvasToolMode);
  const addFreehandStroke = useWorkspaceStore((s) => s.addFreehandStroke);
  const routerOptions = useWorkspaceStore((s) => s.routerOptions);
  const appPreferences = useWorkspaceStore((s) => s.appPreferences);
  const routingXRayEnabled = useWorkspaceStore((s) => s.routingXRayEnabled);

  const setViewport = useWorkspaceStore((s) => s.setViewport);
  const setDragTransient = useWorkspaceStore((s) => s.setDragTransient);
  const commitNodeMove = useWorkspaceStore((s) => s.commitNodeMove);
  const commitBatchNodeMove = useWorkspaceStore((s) => s.commitBatchNodeMove);
  const removeEntitiesFromActiveView = useWorkspaceStore((s) => s.removeEntitiesFromActiveView);
  const toggleEdgeHidden = useWorkspaceStore((s) => s.toggleEdgeHidden);
  const showRuleNotice = useWorkspaceStore((s) => s.showRuleNotice);
  const selectEntity = useWorkspaceStore((s) => s.selectEntity);
  const focusEntityInWorkspace = useWorkspaceStore((s) => s.focusEntityInWorkspace);
  const toggleEntitySelection = useWorkspaceStore((s) => s.toggleEntitySelection);
  const setSelectedEntityIds = useWorkspaceStore((s) => s.setSelectedEntityIds);
  const selectEdge = useWorkspaceStore((s) => s.selectEdge);
  const closeInspector = useWorkspaceStore((s) => s.closeInspector);
  const setEgoFocus = useWorkspaceStore((s) => s.setEgoFocus);
  const clearSelection = useWorkspaceStore((s) => s.clearSelection);
  const drillDownEntity = useWorkspaceStore((s) => s.drillDownEntity);
  const toggleZenMode = useWorkspaceStore((s) => s.toggleZenMode);
  const setZenMode = useWorkspaceStore((s) => s.setZenMode);
  const toggleRoutingXRay = useWorkspaceStore((s) => s.toggleRoutingXRay);
  const stepActiveFlow = useWorkspaceStore((s) => s.stepActiveFlow);
  const setEdgeWaypoints = useWorkspaceStore((s) => s.setEdgeWaypoints);
  const createRelationBetween = useWorkspaceStore((s) => s.createRelationBetween);
  const setImpactFocus = useWorkspaceStore((s) => s.setImpactFocus);
  const visualDiff = useWorkspaceStore((s) => s.visualDiff);
  const openVisualDiff = useWorkspaceStore((s) => s.openVisualDiff);
  const closeVisualDiff = useWorkspaceStore((s) => s.closeVisualDiff);
  const setVisualDiffOptions = useWorkspaceStore((s) => s.setVisualDiffOptions);
  const setActiveView = useWorkspaceStore((s) => s.setActiveView);
  const createEntityAtPosition = useWorkspaceStore((s) => s.createEntityAtPosition);
  const addEntityToActiveView = useWorkspaceStore((s) => s.addEntityToActiveView);
  const duplicateEntities = useWorkspaceStore((s) => s.duplicateEntities);
  const alignSelectedEntities = useWorkspaceStore((s) => s.alignSelectedEntities);
  const updateEntity = useWorkspaceStore((s) => s.updateEntity);
  const batchUpdateEntities = useWorkspaceStore((s) => s.batchUpdateEntities);
  const assignEntitiesToDomain = useWorkspaceStore((s) => s.assignEntitiesToDomain);
  const updateVisualGroup = useWorkspaceStore((s) => s.updateVisualGroup);
  const moveVisualGroup = useWorkspaceStore((s) => s.moveVisualGroup);
  const openOrCreateDomainL2View = useWorkspaceStore((s) => s.openOrCreateDomainL2View);
  const spawnDownstreamEntity = useWorkspaceStore((s) => s.spawnDownstreamEntity);
  const groupSelectedEntities = useWorkspaceStore((s) => s.groupSelectedEntities);
  const undo = useWorkspaceStore((s) => s.undo);
  const redo = useWorkspaceStore((s) => s.redo);

  const activeView = workspace.views[activeViewId];
  const viewport: ViewportState = viewports[activeViewId] ?? { x: 100, y: 80, zoom: 1 };
  // 视图级显示模式（compact/standard/detail 锁定，缩放纯光学不变形；仅当显式选择 auto 时随缩放切换）
  const lod = resolveViewLod(activeView?.displayMode, viewport.zoom);
  const gridSize = workspace.config.preferences.gridSize || 20;

  const panSessionRef = useRef<PanSession | null>(null);
  const marqueeSessionRef = useRef<MarqueeSession | null>(null);
  const dragSessionRef = useRef<DragSession | null>(null);
  const edgeDragRef = useRef<EdgeSegmentDragSession | null>(null);
  const freehandDrawRef = useRef<FreehandDrawSession | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);

  const [activeFreehandStroke, setActiveFreehandStroke] = useState<FreehandStroke | null>(null);
  const [connectCursorWorld, setConnectCursorWorld] = useState<Point | null>(null);

  const [snapGuides, setSnapGuides] = useState<SnapGuideLine[]>([]);
  const [marqueeBox, setMarqueeBox] = useState<Rect | null>(null);
  const [edgeDragPreview, setEdgeDragPreview] = useState<EdgeDragPreview | null>(null);
  const [edgeContextMenu, setEdgeContextMenu] = useState<EdgeContextMenuState | null>(null);
  const [entityContextMenu, setEntityContextMenu] = useState<EntityContextMenuState | null>(null);
  const [canvasContextMenu, setCanvasContextMenu] = useState<CanvasContextMenuState | null>(null);
  const [connectSourceId, setConnectSourceId] = useState<string | null>(null);
  const [impactBannerCopied, setImpactBannerCopied] = useState(false);
  const [displayModeToast, setDisplayModeToast] = useState<{
    mode: ViewDisplayMode;
    label: string;
    detail: string;
  } | null>(null);
  const displayModeToastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [spacePanActive, setSpacePanActive] = useState(false);
  const spacePanRef = useRef(false);

  const lockedEntitySet = useMemo(() => new Set(lockedEntityIds), [lockedEntityIds]);

  // 供全局 Escape 分层退栈实时读取当前画布瞬态浮层状态（避免频繁重绑 window keydown）
  const escapeOverlayRef = useRef({
    hasInlineRename: false,
    hasOpenMenuOrPicker: false,
    hasConnectSource: false,
  });
  escapeOverlayRef.current = {
    hasInlineRename: renamingEntityId !== null || renamingGroupId !== null,
    hasOpenMenuOrPicker:
      edgeContextMenu !== null ||
      entityContextMenu !== null ||
      canvasContextMenu !== null ||
      groupContextMenu !== null ||
      quickSpawnMenu !== null ||
      recordEdgePicker !== null ||
      recentRelationPicker !== null,
    hasConnectSource: connectSourceId !== null,
  };

  // 切换视图时自动清理所有残留的上下文菜单、重命名态、拉线起点与选择器，杜绝跨视图幽灵弹窗
  useEffect(() => {
    setEdgeContextMenu(null);
    setEntityContextMenu(null);
    setCanvasContextMenu(null);
    setGroupContextMenu(null);
    setQuickSpawnMenu(null);
    setRenamingEntityId(null);
    setRenamingGroupId(null);
    setConnectSourceId(null);
    setConnectCursorWorld(null);
    setRecordEdgePicker(null);
    setRecentRelationPicker(null);
    freehandDrawRef.current = null;
    setActiveFreehandStroke(null);
  }, [activeViewId]);

  // Space 按住抓手平移模式（任何工具模式下均可随时按住空格拖动画布；输入框焦点与弹窗下严格静音）
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.code !== 'Space' || e.metaKey || e.ctrlKey || e.altKey) return;
      if (isEditableEventTarget(e.target)) return;
      if (isImeComposing(e)) return;
      const snap = useWorkspaceStore.getState();
      if (
        snap.commandPaletteOpen ||
        snap.settingsOpen ||
        snap.mcpConfigOpen ||
        snap.workspaceOpenPrompt !== null
      ) {
        return;
      }
      e.preventDefault();
      if (!spacePanRef.current) {
        spacePanRef.current = true;
        setSpacePanActive(true);
      }
    };
    const releaseSpace = (): void => {
      if (spacePanRef.current) {
        spacePanRef.current = false;
        setSpacePanActive(false);
      }
    };
    const onKeyUp = (e: KeyboardEvent): void => {
      if (e.code === 'Space') {
        releaseSpace();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', releaseSpace);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', releaseSpace);
    };
  }, []);

  const activeViewFreehandStrokes = useMemo(
    () => freehandStrokesByView[activeViewId] ?? [],
    [activeViewId, freehandStrokesByView],
  );

  // 顶栏切换模式时自动清理残留的连线起点或半途笔触
  useEffect(() => {
    if (toolMode !== 'connect') {
      setConnectSourceId(null);
      setConnectCursorWorld(null);
    }
    if (toolMode !== 'draw') {
      freehandDrawRef.current = null;
      setActiveFreehandStroke(null);
    }
  }, [toolMode]);

  const handleChangeToolMode = useCallback(
    (nextMode: CanvasToolMode) => {
      setCanvasToolMode(nextMode);
    },
    [setCanvasToolMode],
  );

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

  // 当前视图参与关系连线的字段集合（供 ER「关联字段」模式精准筛选并对齐端口；平移/缩放期间引用稳定）
  const relatedMemberIds = useMemo(
    () => collectViewRelatedMemberIds(effectiveModel, activeView),
    [effectiveModel, activeView],
  );

  useEffect(() => {
    setDisplayModeToast(null);
    if (displayModeToastTimerRef.current !== null) {
      clearTimeout(displayModeToastTimerRef.current);
      displayModeToastTimerRef.current = null;
    }
  }, [activeViewId]);

  const handleDisplayModeChanged = useCallback(
    (info: { mode: ViewDisplayMode; autoLaidOut: boolean; restored: boolean }): void => {
      if (activeView === undefined) return;
      const meta = getViewDisplayModeMeta(activeView.kind, info.mode);
      const enLabels: Record<ViewDisplayMode, string> =
        activeView.kind === 'er'
          ? { compact: 'Table Names', standard: 'Key Columns', detail: 'All Columns', auto: 'Auto (by Zoom)' }
          : activeView.kind === 'flow'
            ? { compact: 'Compact Flow', standard: 'Standard Flow', detail: 'Full Contract', auto: 'Auto (by Zoom)' }
            : { compact: 'Compact', standard: 'Standard', detail: 'Detailed Spec', auto: 'Auto (by Zoom)' };
      const label = tr(meta.label, enLabels[info.mode]);
      const detail = info.autoLaidOut
        ? tr('已自动适配布局（原模式布局已独立保存）', 'Auto-adjusted layout (previous layout saved)')
        : info.restored
          ? tr('已恢复该模式保存的布局', 'Restored saved layout for this mode')
          : tr('已切换显示模式', 'Display mode switched');
      setDisplayModeToast({ mode: info.mode, label, detail });
      if (displayModeToastTimerRef.current !== null) {
        clearTimeout(displayModeToastTimerRef.current);
      }
      displayModeToastTimerRef.current = setTimeout(() => {
        displayModeToastTimerRef.current = null;
        setDisplayModeToast(null);
      }, 6000);
    },
    [activeView, tr],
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

  // 拖拽实体或域/视觉分组期间的瞬态位移（严格遵守 AGENTS.md 2.4）：
  // 只作为“受影响边预览”的输入，绝不进入 routeViewEdges 的依赖，也不重建全量路径。
  // - 内部连线 O(1) 整体平移（零 A*）
  // - 跨边界连线使用 O(1) 轻量 3 段正交橡皮筋预览（杜绝 pointermove 逐帧重建稀疏网格跑 A*，确保稳定 60fps），
  //   pointerup 落位后自动触发精确避障路由
  const transientMove = useMemo<{
    ids: readonly string[];
    movedSet: ReadonlySet<string>;
    dx: number;
    dy: number;
  } | null>(() => {
    if (activeView === undefined) return null;

    let movedIds: readonly string[] = [];
    let moveDx = 0;
    let moveDy = 0;

    if (dragTransient !== null && (dragTransient.dx !== 0 || dragTransient.dy !== 0)) {
      const candidateIds =
        dragTransient.entityIds !== undefined && dragTransient.entityIds.length > 0
          ? dragTransient.entityIds
          : [dragTransient.entityId];
      const validIds = candidateIds.filter((id) => activeView.nodes[id] !== undefined);
      if (validIds.length > 0) {
        movedIds = validIds;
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

    if (movedIds.length === 0) return null;
    return { ids: movedIds, movedSet: new Set<string>(movedIds), dx: moveDx, dy: moveDy };
  }, [activeView, dragTransient, groupDragTransient]);

  // 仅收集“有一个端点正在移动”的边 ID。这里只做 Set 命中，不构造任何路径点。
  const transientEdgeIds = useMemo<readonly string[]>(() => {
    if (transientMove === null) return [];
    const ids: string[] = [];
    for (const edge of projection.edges) {
      if (edge.hidden) continue;
      if (baseRouting.paths[edge.id] === undefined) continue;
      if (
        transientMove.movedSet.has(edge.sourceEntityId) ||
        transientMove.movedSet.has(edge.targetEntityId)
      ) {
        ids.push(edge.id);
      }
    }
    return ids;
  }, [baseRouting, projection.edges, transientMove]);

  // 受影响边集合在整段拖拽中保持不变；用字符串键锁定，避免每帧生成新的 RoutingResult 对象击穿 EdgeLayer 的 React.memo。
  const transientEdgeKey = transientEdgeIds.join('\u0001');

  // 主 EdgeLayer 使用“移除受影响边”的稳定 routing：拖拽期间引用不变 → 未受影响的全量边零重渲。
  const stableRouting = useMemo(() => {
    if (transientEdgeKey === '') return baseRouting;
    const paths: typeof baseRouting.paths = { ...baseRouting.paths };
    for (const id of transientEdgeKey.split('\u0001')) {
      delete paths[id];
    }
    return { paths, crossings: baseRouting.crossings, debug: baseRouting.debug };
  }, [baseRouting, transientEdgeKey]);

  // 覆盖层 routing：每帧只重建受影响边（O(k)），松手后自动消失，结果与原先全量预览完全一致。
  const transientRouting = useMemo(() => {
    if (transientMove === null || transientEdgeIds.length === 0) return null;
    const { movedSet, dx: moveDx, dy: moveDy } = transientMove;
    const updatedPaths: typeof baseRouting.paths = {};
    const edgeById = new Map(projection.edges.map((edge) => [edge.id, edge] as const));

    for (const edgeId of transientEdgeIds) {
      const prevPath = baseRouting.paths[edgeId];
      if (prevPath === undefined) continue;
      const edge = edgeById.get(edgeId);
      if (edge === undefined) continue;
      const srcMoved = movedSet.has(edge.sourceEntityId);
      const tgtMoved = movedSet.has(edge.targetEntityId);
      if (srcMoved && tgtMoved) {
        // 域/分组内部连线：直接随内部卡片整体平移（零 A* 开销，60fps 且完全保形）
        updatedPaths[edgeId] = {
          ...prevPath,
          sourcePort: { x: prevPath.sourcePort.x + moveDx, y: prevPath.sourcePort.y + moveDy },
          targetPort: { x: prevPath.targetPort.x + moveDx, y: prevPath.targetPort.y + moveDy },
          sourceStub: { x: prevPath.sourceStub.x + moveDx, y: prevPath.sourceStub.y + moveDy },
          targetStub: { x: prevPath.targetStub.x + moveDx, y: prevPath.targetStub.y + moveDy },
          labelPoint: { x: prevPath.labelPoint.x + moveDx, y: prevPath.labelPoint.y + moveDy },
          points: prevPath.points.map((pt) => ({ x: pt.x + moveDx, y: pt.y + moveDy })),
        };
      } else {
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
        const rawPreviewPoints = horizontalBias
          ? [sPort, sStub, { x: midX, y: sStub.y }, { x: midX, y: tStub.y }, tStub, tPort]
          : [sPort, sStub, { x: sStub.x, y: midY }, { x: tStub.x, y: midY }, tStub, tPort];
        const previewPoints = normalizeOrthogonalPoints(rawPreviewPoints);
        updatedPaths[edgeId] = {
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

    if (Object.keys(updatedPaths).length === 0) return null;
    return {
      paths: updatedPaths,
      crossings: baseRouting.crossings,
      debug: baseRouting.debug,
    };
  }, [baseRouting, projection.edges, transientEdgeIds, transientMove]);

  // 覆盖层只渲染受影响的边；每帧重建的是小数组，主 EdgeLayer 与其它边完全不受影响。
  const transientEdges = useMemo(() => {
    if (transientEdgeIds.length === 0) return [];
    const halfSet = new Set(transientEdgeIds);
    return displayEdges.filter((edge) => halfSet.has(edge.id));
  }, [displayEdges, transientEdgeIds]);

  // 动态 Z-order 抬升（零 .arch/ 污染，且用稳定 ID 键锁定，拖拽 pointermove 期间零重排）：
  // 绘制层次：容器/域实体 (0) < 普通实体 (1) < 选中实体 (2) < 拖拽中实体 (3，永远浮于最顶层)
  const draggingNodeKey = useMemo(() => {
    const ids: string[] = [];
    if (dragTransient !== null) {
      ids.push(dragTransient.entityId);
      if (dragTransient.entityIds !== undefined) {
        for (const id of dragTransient.entityIds) ids.push(id);
      }
    }
    if (groupDragTransient?.mode === 'move' && groupDragTransient.containedNodeIds !== undefined) {
      for (const id of groupDragTransient.containedNodeIds) ids.push(id);
    }
    return ids.length === 0 ? '' : Array.from(new Set(ids)).sort().join('\u0001');
  }, [
    dragTransient?.entityId,
    dragTransient?.entityIds,
    groupDragTransient?.mode,
    groupDragTransient?.containedNodeIds,
  ]);

  const orderedVisibleNodeIds = useMemo(() => {
    const dragSet = draggingNodeKey === '' ? null : new Set(draggingNodeKey.split('\u0001'));
    const parentIdSet = new Set<string>();
    for (const id of projection.visibleNodeIds) {
      const pId = effectiveModel.entities[id]?.parentId;
      if (pId !== undefined) parentIdSet.add(pId);
    }
    const zRank = (id: string): number => {
      if (dragSet !== null && dragSet.has(id)) return 3;
      if (selectedEntityId === id || selectedEntitySet.has(id)) return 2;
      const ent = effectiveModel.entities[id];
      if (ent?.kind === 'domain' || parentIdSet.has(id)) return 0;
      return 1;
    };
    return [...projection.visibleNodeIds].sort((a, b) => zRank(a) - zRank(b));
  }, [
    projection.visibleNodeIds,
    effectiveModel.entities,
    selectedEntityId,
    selectedEntitySet,
    draggingNodeKey,
  ]);

  // 选中边独立置顶层（未拖拽节点时，让当前关注的连线、拐点与协议徽章清晰浮于非选中卡片之上）
  const selectedEdgeOverlayList = useMemo(() => {
    if (selectedEdgeId === null || transientMove !== null) return [];
    const hit = displayEdges.find((e) => e.id === selectedEdgeId);
    return hit !== undefined ? [hit] : [];
  }, [displayEdges, selectedEdgeId, transientMove]);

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
    // 始终直接从 Zustand Store 读取最新视图与模型状态，彻底杜绝自动布局后 rAF 回调命中过期闭包的问题
    const uiSnap = useWorkspaceStore.getState();
    const latestView = uiSnap.workspace.views[uiSnap.activeViewId];
    if (latestView === undefined) return;
    const latestModel = uiSnap.workspace.model;
    const fitLod = resolveViewLayoutLod(latestView);
    const fitRelatedMembers = collectViewRelatedMemberIds(latestModel, latestView);

    let minX = Number.POSITIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;

    for (const [entityId, node] of Object.entries(latestView.nodes)) {
      const entity = latestModel.entities[entityId];
      if (entity === undefined) continue;
      const bounds = measureNodeCardRect(entity, node, fitLod, fitRelatedMembers);
      const w = bounds.width;
      const h = bounds.height;
      if (node.x < minX) minX = node.x;
      if (node.y < minY) minY = node.y;
      if (node.x + w > maxX) maxX = node.x + w;
      if (node.y + h > maxY) maxY = node.y + h;
    }

    if (latestView.visualGroups !== undefined) {
      for (const g of latestView.visualGroups) {
        if (g.x < minX) minX = g.x;
        if (g.y < minY) minY = g.y;
        if (g.x + g.width > maxX) maxX = g.x + g.width;
        if (g.y + g.height > maxY) maxY = g.y + g.height;
      }
    }

    const latestBoundary = computeServiceBoundaryContext(latestModel, latestView, fitLod);
    if (latestBoundary !== null) {
      const sr = latestBoundary.scopeRect;
      if (sr.x < minX) minX = sr.x;
      if (sr.y - 20 < minY) minY = sr.y - 20;
      if (sr.x + sr.width > maxX) maxX = sr.x + sr.width;
      if (sr.y + sr.height > maxY) maxY = sr.y + sr.height;
      for (const stub of [...latestBoundary.upstreamStubs, ...latestBoundary.downstreamStubs]) {
        const r = stub.rect;
        if (r.x < minX) minX = r.x;
        if (r.y < minY) minY = r.y;
        if (r.x + r.width > maxX) maxX = r.x + r.width;
        if (r.y + r.height > maxY) maxY = r.y + r.height;
      }
    }

    if (!Number.isFinite(minX) || !Number.isFinite(maxX)) return;

    const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
    const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
    const leftInset = getCanvasLeftInsetPx({
      leftNavOpen: uiSnap.leftNavOpen,
      zenMode: uiSnap.zenMode,
    });
    const rightInset =
      !uiSnap.zenMode &&
      ((uiSnap.flowEditorOpen && uiSnap.activeFlowId !== null) ||
        (uiSnap.inspectorOpen &&
          (uiSnap.selectedEntityId !== null || uiSnap.selectedEdgeId !== null)))
        ? uiSnap.inspectorWidth
        : 0;
    const topInset = uiSnap.zenMode ? 32 : 84;
    const bottomInset = uiSnap.zenMode ? 32 : uiSnap.drawerOpen ? uiSnap.drawerHeight + 48 : 84;

    const contentW = Math.max(200, maxX - minX);
    const contentH = Math.max(160, maxY - minY);
    const padX = 36;
    const padY = 36;
    const availW = Math.max(280, vw - leftInset - rightInset - padX * 2);
    const availH = Math.max(220, vh - topInset - bottomInset - padY * 2);

    const scaleX = availW / contentW;
    const scaleY = availH / contentH;
    const nextZoom = Math.max(0.4, Math.min(1.15, Math.min(scaleX, scaleY)));

    const centerX = (minX + maxX) / 2;
    const centerY = (minY + maxY) / 2;
    const viewCenterX = leftInset + Math.max(140, vw - leftInset - rightInset) / 2;
    const viewCenterY = topInset + Math.max(120, vh - topInset - bottomInset) / 2;
    const nextX = Math.round(viewCenterX - centerX * nextZoom);
    const nextY = Math.round(viewCenterY - centerY * nextZoom);

    setViewport(latestView.id, {
      x: nextX,
      y: nextY,
      zoom: Math.round(nextZoom * 100) / 100,
    });
  }, [setViewport]);

  useEffect(() => {
    if (onFitViewRef !== undefined) {
      onFitViewRef.current = fitToView;
    }
  }, [onFitViewRef, fitToView]);

  // 首次进入某个视图时自动执行一次自适应居中（自动避让已展开的左侧导航栏，绝不写盘、不覆盖用户后续手动缩放）
  useEffect(() => {
    if (fittedWorkspaceIdRef.current !== workspace.config.id) {
      fittedWorkspaceIdRef.current = workspace.config.id;
      fittedViewIdsRef.current.clear();
    }
    if (activeView === undefined || projection.visibleNodeIds.length === 0) return;
    if (fittedViewIdsRef.current.has(activeView.id)) return;
    fittedViewIdsRef.current.add(activeView.id);
    fitToView();
  }, [workspace.config.id, activeView, projection.visibleNodeIds.length, fitToView]);

  // 全局快捷键（含 v0.4 Tab 派生下游节点 & Cmd/Ctrl+G 框选分组，严格遵守输入框焦点与全弹窗静音）
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent): void => {
      if (isEditableEventTarget(e.target)) return;
      // 输入法组词中的 Enter / Escape / 方向键属于候选词确认与取消，不得触发画布命令
      if (isImeComposing(e)) return;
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

      // Cmd/Ctrl + A：全选当前视图全部可见节点
      if (isMod && e.key.toLowerCase() === 'a' && !e.altKey) {
        e.preventDefault();
        if (projection.visibleNodeIds.length > 0) {
          setSelectedEntityIds(projection.visibleNodeIds);
        }
        return;
      }

      // Delete / Backspace：安全从当前视图移除选中节点或隐藏选中连线（保留模型、可 Cmd/Ctrl+Z 撤销）
      if ((e.key === 'Delete' || e.key === 'Backspace') && !isMod && !e.altKey) {
        if (e.repeat) return;
        const selIds =
          storeSnap.selectedEntityIds.length > 0
            ? storeSnap.selectedEntityIds
            : storeSnap.selectedEntityId !== null
              ? [storeSnap.selectedEntityId]
              : [];
        if (selIds.length > 0) {
          e.preventDefault();
          const removedCount = removeEntitiesFromActiveView(selIds);
          if (removedCount > 0) {
            showRuleNotice(
              trNow(
                `已从当前视图移除 ${removedCount} 个节点（模型仍保留，Cmd/Ctrl+Z 可撤销；永久删除请用右键菜单）`,
                `Removed ${removedCount} node(s) from this view (kept in model; Cmd/Ctrl+Z to undo, right-click to delete permanently)`,
              ),
            );
          }
          return;
        }
        if (storeSnap.selectedEdgeId !== null) {
          e.preventDefault();
          toggleEdgeHidden(storeSnap.selectedEdgeId);
          clearSelection();
          showRuleNotice(
            trNow(
              '已在当前视图隐藏选中连线（Cmd/Ctrl+Z 可撤销；从模型删除请用右键菜单）',
              'Hid selected edge in this view (Cmd/Ctrl+Z to undo; right-click to delete from model)',
            ),
          );
          return;
        }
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

      // N：在画布可视区中心快捷呼出新建节点菜单（自动避让左侧已展开面板）
      if ((e.key === 'n' || e.key === 'N') && !isMod && !e.altKey && !e.shiftKey) {
        if (e.repeat) return;
        e.preventDefault();
        const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
        const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
        const vp = storeSnap.viewports[storeSnap.activeViewId] ?? { x: 100, y: 80, zoom: 1 };
        const leftInset = getCanvasLeftInsetPx({
          leftNavOpen: storeSnap.leftNavOpen,
          zenMode: storeSnap.zenMode,
        });
        const centerX = Math.round(leftInset + Math.max(200, vw - leftInset) / 2);
        const centerY = Math.round(vh / 2);
        setQuickSpawnMenu({
          clientX: centerX,
          clientY: centerY,
          worldX: (centerX - vp.x) / vp.zoom - 112,
          worldY: (centerY - vp.y) / vp.zoom - 42,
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
        if (e.defaultPrevented) return;
        const overlay = escapeOverlayRef.current;
        const layer = resolveCanvasEscapeLayer({
          hasInlineRename: overlay.hasInlineRename,
          hasOpenMenuOrPicker: overlay.hasOpenMenuOrPicker,
          hasActiveGestureOrTool:
            freehandDrawRef.current !== null ||
            overlay.hasConnectSource ||
            storeSnap.canvasToolMode !== 'select' ||
            storeSnap.flowRecordingMode,
          hasOpenPanelOrLens:
            storeSnap.flowEditorOpen ||
            storeSnap.impactFocus !== null ||
            storeSnap.activeAdrHighlightId !== null ||
            storeSnap.egoFocus !== null ||
            storeSnap.inspectorOpen,
          hasSelection:
            storeSnap.selectedEntityId !== null ||
            storeSnap.selectedEntityIds.length > 0 ||
            storeSnap.selectedEdgeId !== null,
          isZenMode: storeSnap.zenMode,
        });

        switch (layer) {
          case 'rename':
            setRenamingEntityId(null);
            setRenamingGroupId(null);
            break;
          case 'menus':
            setEdgeContextMenu(null);
            setEntityContextMenu(null);
            setCanvasContextMenu(null);
            setGroupContextMenu(null);
            setQuickSpawnMenu(null);
            setRecordEdgePicker(null);
            setRecentRelationPicker(null);
            break;
          case 'gesture_or_tool':
            setConnectSourceId(null);
            setConnectCursorWorld(null);
            freehandDrawRef.current = null;
            setActiveFreehandStroke(null);
            setCanvasToolMode('select');
            setFlowRecordingMode(false);
            break;
          case 'panels_or_lens':
            setFlowEditorOpen(false);
            setActiveAdrHighlight(null);
            setImpactFocus(null);
            setEgoFocus(null);
            closeInspector();
            break;
          case 'selection':
            clearSelection();
            break;
          case 'zen':
            setZenMode(false);
            break;
          case 'none':
            break;
        }
        return;
      }

      // V / L / P：画布交互模式切换（选择 / 推演连线 / 自由落绘）
      if (!isMod && !e.altKey && !e.shiftKey) {
        const lower = e.key.toLowerCase();
        if (lower === 'v') {
          e.preventDefault();
          handleChangeToolMode('select');
          return;
        }
        if (lower === 'l') {
          e.preventDefault();
          handleChangeToolMode('connect');
          return;
        }
        if (lower === 'p') {
          e.preventDefault();
          handleChangeToolMode('draw');
          return;
        }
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
    handleChangeToolMode,
    clearSelection,
    setZenMode,
    setFlowEditorOpen,
    setFlowRecordingMode,
    setActiveAdrHighlight,
    setImpactFocus,
    setEgoFocus,
    closeInspector,
    setCanvasToolMode,
    removeEntitiesFromActiveView,
    toggleEdgeHidden,
    showRuleNotice,
    setSelectedEntityIds,
    projection.visibleNodeIds,
    stepActiveFlow,
    fitToView,
  ]);

  // 空白画布交互：按住 Space 始终抓手平移；自由落绘模式左键起笔；默认平移；按住 Shift 拖拽启动框选（Marquee）
  const handleCanvasPointerDown = useCallback(
    (e: React.PointerEvent<SVGSVGElement>) => {
      setEdgeContextMenu(null);
      setEntityContextMenu(null);
      setCanvasContextMenu(null);
      setGroupContextMenu(null);
      setQuickSpawnMenu(null);
      setRecordEdgePicker(null);
      setRecentRelationPicker(null);
      if (connectSourceId !== null && !spacePanRef.current) {
        setConnectSourceId(null);
        setConnectCursorWorld(null);
      }
      if (e.button !== 0 && e.button !== 1) return;
      if (dragSessionRef.current !== null || edgeDragRef.current !== null) return;

      e.currentTarget.setPointerCapture(e.pointerId);

      // Space 按住时，任何模式（含自由落绘 / 连线）均优先抓手平移画布
      if (spacePanRef.current && e.button === 0) {
        panSessionRef.current = {
          pointerId: e.pointerId,
          startClientX: e.clientX,
          startClientY: e.clientY,
          originX: viewport.x,
          originY: viewport.y,
          moved: true,
        };
        return;
      }

      // 自由落绘模式：左键直接起笔（纯瞬态，零写盘零入栈；中键或按住 Space 支持平移画布）
      if (toolMode === 'draw' && e.button === 0) {
        const worldX = (e.clientX - viewport.x) / viewport.zoom;
        const worldY = (e.clientY - viewport.y) / viewport.zoom;
        const strokeId = `fh_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
        const strokeWidth = Math.max(1.2, Math.min(18, drawStrokeWidth / Math.sqrt(viewport.zoom)));
        const session: FreehandDrawSession = {
          pointerId: e.pointerId,
          strokeId,
          color: drawColor,
          width: strokeWidth,
          points: [{ x: worldX, y: worldY }],
        };
        freehandDrawRef.current = session;
        setActiveFreehandStroke({
          id: strokeId,
          color: drawColor,
          width: strokeWidth,
          points: session.points,
        });
        return;
      }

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
    [connectSourceId, drawColor, drawStrokeWidth, toolMode, viewport.x, viewport.y, viewport.zoom],
  );

  // 实体卡片拖拽（支持 Shift+Click 多选、多选整体拖拽、Shift+Drag 轴向网格锁、智能磁吸对齐、推演连线与自由落绘/Space 平移放行）
  const handleEntityPointerDown = useCallback(
    (e: React.PointerEvent<SVGGElement>, entityId: string) => {
      // 自由落绘模式或按住 Space 平移时，放行事件冒泡至画布
      if (toolMode === 'draw' || spacePanRef.current) return;

      setEdgeContextMenu(null);
      setEntityContextMenu(null);
      setCanvasContextMenu(null);
      setRecordEdgePicker(null);
      setRecentRelationPicker(null);
      if (e.button !== 0) return;
      e.stopPropagation();

      if (connectSourceId !== null) {
        if (connectSourceId !== entityId) {
          const relId = createRelationBetween(connectSourceId, entityId);
          if (relId !== null) {
            const tgtEnt = effectiveModel.entities[entityId];
            const srcEnt = effectiveModel.entities[connectSourceId];
            if (tgtEnt !== undefined) {
              setRecentRelationPicker({
                relationId: relId,
                sourceEntityId: connectSourceId,
                sourceName: srcEnt?.name ?? connectSourceId,
                targetEntityId: tgtEnt.id,
                targetName: tgtEnt.name,
                clientX: e.clientX,
                clientY: e.clientY,
              });
            }
          }
        }
        setConnectSourceId(null);
        setConnectCursorWorld(null);
        selectEntity(entityId);
        return;
      }

      // 瞬时读取最新 viewport（Zustand getState）而非把 viewport 放进 useCallback 依赖：
      // 这样平移/缩放期间卡片收到的 onPointerDown 引用保持稳定，EntityCard 的 memo 才能整卡跳过重渲。
      const stateAtPointerDown = useWorkspaceStore.getState();
      const pageViewport =
        stateAtPointerDown.viewports[stateAtPointerDown.activeViewId] ?? {
          x: 100,
          y: 80,
          zoom: 1,
        };

      // 推演连线模式：点击首个节点设为连线起点并开启实时跟手预览
      if (toolMode === 'connect') {
        setConnectSourceId(entityId);
        setConnectCursorWorld({
          x: (e.clientX - pageViewport.x) / pageViewport.zoom,
          y: (e.clientY - pageViewport.y) / pageViewport.zoom,
        });
        selectEntity(entityId);
        return;
      }

      if (e.shiftKey) {
        toggleEntitySelection(entityId);
        return;
      }

      const alreadyInMultiSelect =
        selectedEntityIds.length > 1 && selectedEntityIds.includes(entityId);

      if (!alreadyInMultiSelect) {
        selectEntity(entityId);
      }

      const node = activeView?.nodes[entityId];
      const entity = workspace.model.entities[entityId];
      if (node === undefined || entity === undefined || activeView === undefined) return;

      const candidateMoveIds = alreadyInMultiSelect ? selectedEntityIds : [entityId];
      const movingEntities: Array<{ entityId: string; originX: number; originY: number }> = [];
      for (const mid of candidateMoveIds) {
        if (lockedEntitySet.has(mid)) continue;
        const mNode = activeView.nodes[mid];
        if (mNode === undefined) continue;
        movingEntities.push({ entityId: mid, originX: mNode.x, originY: mNode.y });
      }

      if (movingEntities.length === 0 || (!alreadyInMultiSelect && lockedEntitySet.has(entityId))) {
        showRuleNotice(
          trNow(
            '节点位置已锁定，右键菜单或右侧检查器中可解锁',
            'Node position is locked. Unlock via right-click menu or inspector.',
          ),
        );
        return;
      }

      const movingIdSet = new Set(movingEntities.map((m) => m.entityId));
      const dragBounds = measureNodeCardRect(entity, node, lod, relatedMemberIds);
      const dragWidth = dragBounds.width;
      const dragHeight = dragBounds.height;

      // 预计算其他可见节点的包围盒供磁吸对齐使用（排除本次整体移动的全部节点，pointermove 零重算）
      const otherRects: Rect[] = [];
      for (const otherId of projection.visibleNodeIds) {
        if (movingIdSet.has(otherId)) continue;
        const otherEnt = workspace.model.entities[otherId];
        const otherNode = activeView.nodes[otherId];
        if (otherEnt === undefined || otherNode === undefined) continue;
        const ob = measureNodeCardRect(otherEnt, otherNode, lod, relatedMemberIds);
        otherRects.push({
          x: otherNode.x,
          y: otherNode.y,
          width: ob.width,
          height: ob.height,
        });
      }

      // 延迟至 pointermove 超过 3px 阈值后再捕获指针，确保浏览器原生 click / dblclick 完整命中实体卡片
      dragSessionRef.current = {
        pointerId: e.pointerId,
        entityId,
        movingEntities,
        wasMultiSelection: alreadyInMultiSelect,
        startClientX: e.clientX,
        startClientY: e.clientY,
        originNodeX: node.x,
        originNodeY: node.y,
        dragWidth,
        dragHeight,
        otherRects,
        zoomAtStart: pageViewport.zoom,
        lastDx: 0,
        lastDy: 0,
      };
    },
    [
      activeView,
      connectSourceId,
      createRelationBetween,
      effectiveModel.entities,
      lod,
      lockedEntitySet,
      projection.visibleNodeIds,
      relatedMemberIds,
      selectEntity,
      selectedEntityIds,
      showRuleNotice,
      toggleEntitySelection,
      toolMode,
      workspace.model.entities,
    ],
  );

  // 边折线段拖拽启动（Segment Dragging；绘制/连线/Space 平移模式放行）
  const handleSegmentPointerDown = useCallback(
    (
      e: React.PointerEvent<SVGLineElement>,
      edgeId: string,
      segIndex: number,
      points: Point[],
    ) => {
      if (toolMode === 'draw' || toolMode === 'connect' || spacePanRef.current) return;
      setEdgeContextMenu(null);
      if (e.button !== 0) return;
      e.stopPropagation();
      selectEdge(edgeId);

      // 延迟至真实拖动线段时再捕获指针，确保双击连线可正常弹出右侧边详情抽屉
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
    [selectEdge, toolMode, viewport.zoom],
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

  // 实体卡片右键上下文菜单（若右键节点已在多选集合中，保留多选以支持批量归入业务域）
  const handleEntityContextMenu = useCallback(
    (e: React.MouseEvent<SVGGElement>, entityId: string) => {
      e.preventDefault();
      e.stopPropagation();
      setEdgeContextMenu(null);
      setCanvasContextMenu(null);
      if (!(selectedEntityIds.length > 1 && selectedEntityIds.includes(entityId))) {
        selectEntity(entityId);
      }
      setEntityContextMenu({
        entityId,
        clientX: e.clientX,
        clientY: e.clientY,
      });
    },
    [selectEntity, selectedEntityIds],
  );

  // 画布空白处右键上下文菜单
  const handleCanvasContextMenu = useCallback(
    (e: React.MouseEvent<SVGSVGElement>) => {
      e.preventDefault();
      setEdgeContextMenu(null);
      setEntityContextMenu(null);
      // 仅在点击空白背景时弹出（避免覆盖实体或边菜单）
      const targetEl = e.target instanceof Element ? e.target : null;
      // 显式判空：`undefined !== null` 为 true，旧写法会把“目标不是 Element”误判成命中卡片/边而吞掉菜单
      if (targetEl !== null && targetEl.closest('[data-entity-id], [data-edge-id]') !== null) {
        return;
      }
      const ctxViewport =
        useWorkspaceStore.getState().viewports[useWorkspaceStore.getState().activeViewId] ?? {
          x: 100,
          y: 80,
          zoom: 1,
        };
      const worldX = (e.clientX - ctxViewport.x) / ctxViewport.zoom;
      const worldY = (e.clientY - ctxViewport.y) / ctxViewport.zoom;
      setCanvasContextMenu({
        clientX: e.clientX,
        clientY: e.clientY,
        worldX,
        worldY,
      });
    },
    [],
  );

  // 从卡片四边悬浮句柄拖拽拉线（Drag-to-Connect；绘制/Space 平移模式放行）
  const handlePortPointerDown = useCallback(
    (
      e: React.PointerEvent<SVGCircleElement>,
      sourceEntityId: string,
      side: CardPortSide,
      worldX: number,
      worldY: number,
    ) => {
      if (e.button !== 0 || toolMode === 'draw' || spacePanRef.current) return;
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
    [toolMode],
  );

  // VisualGroup / 业务域框标题栏拖拽移动（瞬态 60fps 联动内部节点与连线，仅 pointerup 落单条 ViewCommand）
  const handleGroupMovePointerDown = useCallback(
    (e: React.PointerEvent<SVGGElement>, group: VisualGroup) => {
      if (toolMode !== 'select' || spacePanRef.current) return;
      setGroupContextMenu(null);
      setCanvasContextMenu(null);
      // 双击直接进入原地重命名，不启动拖拽也不截获指针
      if (e.detail >= 2) return;

      // 预计算落在当前分组框内的可见节点，与 store.moveVisualGroup 判定口径完全一致（零 getBoundingClientRect）
      const containedNodeIds: string[] = [];
      if (activeView !== undefined) {
        for (const nid of projection.visibleNodeIds) {
          const node = activeView.nodes[nid];
          const ent = workspace.model.entities[nid];
          if (node === undefined) continue;
          const bounds =
            ent !== undefined
              ? measureNodeCardRect(ent, node, lod, relatedMemberIds)
              : { x: node.x, y: node.y, width: node.width ?? 230, height: node.height ?? 100 };
          const cx = node.x + bounds.width / 2;
          const cy = node.y + bounds.height / 2;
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

      // 延迟捕获指针（直到拖拽位移 >= 4px），避免吞掉标题胶囊上的双击原地改名事件
      groupDragRef.current = {
        pointerId: e.pointerId,
        mode: 'move',
        groupId: group.id,
        startClientX: e.clientX,
        startClientY: e.clientY,
        zoomAtStart:
          (useWorkspaceStore.getState().viewports[useWorkspaceStore.getState().activeViewId]?.zoom ??
            1),
        origX: group.x,
        origY: group.y,
        origW: group.width,
        origH: group.height,
        lastX: group.x,
        lastY: group.y,
        lastW: group.width,
        lastH: group.height,
        containedNodeIds,
        hasMoved: false,
      };
    },
    [activeView, lod, projection.visibleNodeIds, relatedMemberIds, toolMode, workspace.model.entities],
  );

  // VisualGroup 四角缩放（瞬态 60fps，仅 pointerup 落单条 ViewCommand）
  const handleGroupResizePointerDown = useCallback(
    (
      e: React.PointerEvent<SVGRectElement>,
      group: VisualGroup,
      corner: GroupResizeCorner,
    ) => {
      if (toolMode !== 'select' || spacePanRef.current) return;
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
        zoomAtStart:
          (useWorkspaceStore.getState().viewports[useWorkspaceStore.getState().activeViewId]?.zoom ??
            1),
        origX: group.x,
        origY: group.y,
        origW: group.width,
        origH: group.height,
        lastX: group.x,
        lastY: group.y,
        lastW: group.width,
        lastH: group.height,
        containedNodeIds: [],
        hasMoved: true,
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
    [toolMode],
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
      // 00. 瞬态自由落绘采样（距离阈值过滤，60fps 零重算零写盘）
      const drawSession = freehandDrawRef.current;
      if (drawSession !== null && drawSession.pointerId === e.pointerId) {
        const wx = (e.clientX - viewport.x) / viewport.zoom;
        const wy = (e.clientY - viewport.y) / viewport.zoom;
        const lastPt = drawSession.points[drawSession.points.length - 1];
        const minDist = 2.5 / Math.max(0.4, viewport.zoom);
        if (lastPt === undefined || Math.hypot(wx - lastPt.x, wy - lastPt.y) >= minDist) {
          drawSession.points = [...drawSession.points, { x: wx, y: wy }];
          setActiveFreehandStroke({
            id: drawSession.strokeId,
            color: drawSession.color,
            width: drawSession.width,
            points: drawSession.points,
          });
        }
        return;
      }

      // 00B. 推演连线跟手虚线实时预览
      if (connectSourceId !== null && portDragRef.current === null && dragSessionRef.current === null) {
        setConnectCursorWorld({
          x: (e.clientX - viewport.x) / viewport.zoom,
          y: (e.clientY - viewport.y) / viewport.zoom,
        });
      }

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
          const bounds = measureNodeCardRect(ent, node, lod, relatedMemberIds);
          const w = bounds.width;
          const h = bounds.height;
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
        if (!gDrag.hasMoved) {
          if (Math.hypot(e.clientX - gDrag.startClientX, e.clientY - gDrag.startClientY) < 4) {
            return;
          }
          gDrag.hasMoved = true;
          svgRef.current?.setPointerCapture(e.pointerId);
        }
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
        if (!edgeDrag.moved && Math.abs(dx) <= 2 && Math.abs(dy) <= 2) {
          return;
        }
        if (!edgeDrag.moved) {
          edgeDrag.moved = true;
          if (svgRef.current !== null && !svgRef.current.hasPointerCapture(e.pointerId)) {
            svgRef.current.setPointerCapture(e.pointerId);
          }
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
        if (
          drag.lastDx === 0 &&
          drag.lastDy === 0 &&
          Math.hypot(e.clientX - drag.startClientX, e.clientY - drag.startClientY) < 3
        ) {
          return;
        }
        if (svgRef.current !== null && !svgRef.current.hasPointerCapture(e.pointerId)) {
          svgRef.current.setPointerCapture(e.pointerId);
        }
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
        setDragTransient({
          entityId: drag.entityId,
          entityIds: drag.movingEntities.map((m) => m.entityId),
          dx,
          dy,
        });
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
      connectSourceId,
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
      // 00. 结束自由落绘单笔（仅存当前视图内存瞬态层，绝不触发写盘或 Git Diff）
      const drawSession = freehandDrawRef.current;
      if (drawSession !== null && drawSession.pointerId === e.pointerId) {
        freehandDrawRef.current = null;
        setActiveFreehandStroke(null);
        if (e.currentTarget.hasPointerCapture(e.pointerId)) {
          e.currentTarget.releasePointerCapture(e.pointerId);
        }
        if (drawSession.points.length >= 2) {
          addFreehandStroke(activeViewId, {
            id: drawSession.strokeId,
            color: drawSession.color,
            width: drawSession.width,
            points: drawSession.points,
          });
        }
        return;
      }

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
            if (tgtEnt !== undefined) {
              setRecentRelationPicker({
                relationId: relId,
                sourceEntityId: portDrag.sourceEntityId,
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
          if (gDrag.hasMoved && (gDrag.lastX !== gDrag.origX || gDrag.lastY !== gDrag.origY)) {
            moveVisualGroup(gDrag.groupId, gDrag.lastX, gDrag.lastY, !e.altKey);
          }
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
            trNow('调整视觉分组尺寸', 'Resize visual group'),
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

      // 2. 提交节点拖拽（单节点或多选整体拖拽，仅 pointerup 派发单条 ViewCommand）
      const drag = dragSessionRef.current;
      if (drag !== null && drag.pointerId === e.pointerId) {
        dragSessionRef.current = null;
        setSnapGuides([]);
        if (e.currentTarget.hasPointerCapture(e.pointerId)) {
          e.currentTarget.releasePointerCapture(e.pointerId);
        }
        const didMove = drag.lastDx !== 0 || drag.lastDy !== 0;
        if (!didMove) {
          setDragTransient(null);
          if (drag.wasMultiSelection) {
            selectEntity(drag.entityId);
          }
          return;
        }
        if (drag.movingEntities.length > 1) {
          commitBatchNodeMove(
            drag.movingEntities.map((m) => ({
              entityId: m.entityId,
              x: m.originX + drag.lastDx,
              y: m.originY + drag.lastDy,
            })),
          );
        } else {
          commitNodeMove(
            drag.entityId,
            drag.originNodeX + drag.lastDx,
            drag.originNodeY + drag.lastDy,
          );
        }
        return;
      }

      // 3. 完成框选（Shift+Drag 追加合并不丢弃已有选中态）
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
            const b = measureNodeCardRect(ent, node, lod, relatedMemberIds);
            const w = b.width;
            const h = b.height;
            const intersects =
              node.x < rect.x + rect.width &&
              node.x + w > rect.x &&
              node.y < rect.y + rect.height &&
              node.y + h > rect.y;
            if (intersects) hits.push(entityId);
          }
          if (hits.length > 0) {
            const existing = useWorkspaceStore.getState().selectedEntityIds;
            const merged = Array.from(new Set([...existing, ...hits]));
            setSelectedEntityIds(merged);
          }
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
      activeViewId,
      addFreehandStroke,
      clearSelection,
      commitBatchNodeMove,
      commitNodeMove,
      createRelationBetween,
      lod,
      moveVisualGroup,
      projection.visibleNodeIds,
      relatedMemberIds,
      selectEntity,
      setDragTransient,
      setEdgeWaypoints,
      setSelectedEntityIds,
      updateVisualGroup,
      effectiveModel.entities,
    ],
  );

  // 系统中断拖拽（pointercancel）：直接取消并回滚全部瞬态 ref 与预览，绝不误提交半途位移
  const handleCanvasPointerCancel = useCallback(() => {
    freehandDrawRef.current = null;
    setActiveFreehandStroke(null);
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
      const next = computeWheelViewportUpdate(vp, e, {
        stepFactor: getZoomFactorForSensitivity(zoomSensitivity),
        minZoom: MIN_ZOOM,
        maxZoom: MAX_ZOOM,
      });
      if (next === null) return;
      setViewport(vid, next);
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

  const handleSelectHostEntity = useCallback(
    (eid: string) => {
      selectEntity(eid, { openInspector: true });
    },
    [selectEntity],
  );

  const handleRenameHostEntity = useCallback(
    (eid: string, nextName: string) => {
      updateEntity(eid, (prev) => ({ ...prev, name: nextName }), trNow(`重命名 ${nextName}`, `Rename ${nextName}`));
    },
    [updateEntity],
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
      updateVisualGroup(
        gid,
        (prev) => ({ ...prev, title: nextTitle }),
        trNow(`重命名分组 ${nextTitle}`, `Rename group ${nextTitle}`),
      );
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

  const handleDoubleClickEdgeStable = useCallback(
    (edgeId: string) => {
      selectEdge(edgeId, { openInspector: true });
    },
    [selectEdge],
  );

  const handleCommitRenameEntity = useCallback(
    (eid: string, nextName: string) => {
      updateEntity(
        eid,
        (prev) => {
          if (prev.kind === 'cache_key') {
            return {
              ...prev,
              name: nextName,
              spec: { ...(prev.spec ?? {}), keyPattern: nextName },
            };
          }
          if (prev.kind === 'event_schema') {
            return {
              ...prev,
              name: nextName,
              spec: { ...(prev.spec ?? {}), topicName: nextName },
            };
          }
          return { ...prev, name: nextName };
        },
        trNow(`重命名 ${nextName}`, `Rename ${nextName}`),
      );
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
      selectEntity(entityId, { openInspector: true });
    },
    [selectEntity],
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

  const effectiveStyleMode = activeView?.style?.preset ?? styleMode;
  const isSketch = effectiveStyleMode === 'sketch';
  const isEditorial = effectiveStyleMode === 'editorial';
  const showColumnBands =
    activeView?.kind === 'architecture' &&
    (activeView.style?.showColumnBands === true ||
      (isEditorial && activeView.style?.showColumnBands !== false));

  // 自动按可见节点 X 列聚簇生成极简交替列泳道背景（纯视图渲染，绝不污染 model）
  const columnSwimlaneBands = useMemo(() => {
    if (!showColumnBands || activeView === undefined) return [];
    const rects: Array<{ x: number; y: number; width: number; height: number }> = [];
    for (const entityId of orderedVisibleNodeIds) {
      const entity = effectiveModel.entities[entityId];
      const node = activeView.nodes[entityId];
      if (entity === undefined || node === undefined) continue;
      const m = measureNodeCardRect(entity, node, lod, relatedMemberIds);
      rects.push({ x: node.x, y: node.y, width: m.width, height: m.height });
    }
    if (rects.length < 2) return [];
    rects.sort((a, b) => a.x + a.width / 2 - (b.x + b.width / 2));

    interface ColCluster {
      minX: number;
      maxX: number;
      centerSum: number;
      count: number;
    }
    const clusters: ColCluster[] = [];
    for (const r of rects) {
      const cx = r.x + r.width / 2;
      const last = clusters[clusters.length - 1];
      if (last !== undefined) {
        const lastCenter = last.centerSum / last.count;
        const overlapsX = r.x <= last.maxX - 12 && r.x + r.width >= last.minX + 12;
        if (overlapsX || Math.abs(cx - lastCenter) <= 95) {
          last.minX = Math.min(last.minX, r.x);
          last.maxX = Math.max(last.maxX, r.x + r.width);
          last.centerSum += cx;
          last.count += 1;
          continue;
        }
      }
      clusters.push({ minX: r.x, maxX: r.x + r.width, centerSum: cx, count: 1 });
    }
    if (clusters.length < 2) return [];

    let minY = Number.POSITIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;
    for (const r of rects) {
      if (r.y < minY) minY = r.y;
      if (r.y + r.height > maxY) maxY = r.y + r.height;
    }
    const topY = Math.round(minY - 34);
    const height = Math.round(maxY - minY + 68);
    const padX = 22;

    return clusters.map((col, idx) => ({
      index: idx,
      x: Math.round(col.minX - padX),
      y: topY,
      width: Math.round(col.maxX - col.minX + padX * 2),
      height,
      shaded: idx % 2 === 0,
    }));
  }, [showColumnBands, activeView, orderedVisibleNodeIds, effectiveModel.entities, lod, relatedMemberIds]);

  const canvasBg = isSketch
    ? theme === 'dark'
      ? '#15161B'
      : '#FBF8F1'
    : isEditorial
      ? theme === 'dark'
        ? '#0B0F17'
        : '#FAFAFA'
      : theme === 'dark'
        ? '#0B0F17'
        : '#F8FAFC';
  const dotColor = isSketch
    ? theme === 'dark'
      ? '#2E313D'
      : '#D8CFC0'
    : isEditorial
      ? theme === 'dark'
        ? '#161F30'
        : '#E6EAEF'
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
        {tr(`未找到当前视图：${activeViewId}`, `View not found: ${activeViewId}`)}
      </div>
    );
  }

  const canvasInteractionMode: 'select' | 'connect' | 'draw' | 'pan' = spacePanActive
    ? 'pan'
    : toolMode;
  // 统一顶部上下文横幅纵排偏移：避让 TopFloatingBar 下方的自由落绘色板条与 Flow Lens 步进条，杜绝多条横幅重叠
  const topSubBarRows =
    (toolMode === 'draw' || activeViewFreehandStrokes.length > 0 ? 1 : 0) +
    (activeFlowId !== null ? 1 : 0);
  const topBannerTopPx = zenMode ? 16 : 52 + topSubBarRows * 40;
  const secondaryBannerTopPx =
    topBannerTopPx + (visualDiff.active && !zenMode ? 44 : 0);

  return (
    <>
      <svg
        ref={svgRef}
        data-testid="arch-canvas"
        data-style-mode={effectiveStyleMode}
        className="h-full w-full select-none touch-none"
        style={{
          backgroundColor: canvasBg,
          cursor:
            dragTransient !== null
              ? 'grabbing'
              : spacePanActive
                ? 'grab'
                : toolMode === 'draw' || toolMode === 'connect'
                  ? 'crosshair'
                  : 'default',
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

        {appPreferences.showGrid && !isEditorial && (
          <rect x={0} y={0} width="100%" height="100%" fill="url(#arch-dot-grid)" />
        )}

        <g
          data-layer="viewport-root"
          transform={`translate(${viewport.x}, ${viewport.y}) scale(${viewport.zoom})`}
        >
          {/* 极简蓝图交替纵列泳道背景 */}
          {columnSwimlaneBands.length > 0 && (
            <g data-layer="column-swimlane-bands" pointerEvents="none">
              {columnSwimlaneBands.map((band) =>
                band.shaded ? (
                  <rect
                    key={`col-band-${band.index}`}
                    x={band.x}
                    y={band.y}
                    width={band.width}
                    height={band.height}
                    rx={18}
                    ry={18}
                    fill={isDark ? '#111827' : '#F3F4F6'}
                    fillOpacity={isDark ? 0.42 : 0.72}
                  />
                ) : null,
              )}
            </g>
          )}

          {serviceBoundary !== null && (
            <ServiceBoundaryLayer
              context={serviceBoundary}
              nodes={activeView.nodes}
              theme={theme}
              styleMode={effectiveStyleMode}
              hoveredConnectStubId={portDragPreview?.hoveredTargetId ?? null}
              onSelectStub={handleSelectStub}
              onDoubleClickStub={handleDoubleClickStub}
              onSelectHostEntity={handleSelectHostEntity}
              onRenameHostEntity={handleRenameHostEntity}
              onStartStubConnect={handleStartStubConnect}
            />
          )}

          <VisualGroupLayer
            groups={activeView.visualGroups ?? []}
            theme={theme}
            styleMode={effectiveStyleMode}
            dragTransient={groupDragTransient}
            renamingGroupId={renamingGroupId}
            groupL2BadgeMap={groupL2BadgeMap}
            interactionBlocked={canvasInteractionMode !== 'select'}
            onGroupMovePointerDown={handleGroupMovePointerDown}
            onGroupResizePointerDown={handleGroupResizePointerDown}
            onGroupContextMenu={handleGroupContextMenu}
            onOpenGroupL2={handleOpenGroupL2}
            onStartRenameGroup={handleStartRenameGroup}
            onCommitRenameGroup={handleCommitRenameGroup}
            onCancelRenameGroup={handleCancelRenameGroup}
          />

          {routingXRayEnabled && <RoutingXRayLayer routing={baseRouting} />}

          <EdgeLayer
            model={effectiveModel}
            edges={displayEdges}
            routing={stableRouting}
            lod={lod}
            theme={theme}
            styleMode={effectiveStyleMode}
            {...(activeView.style !== undefined ? { viewStyle: activeView.style } : {})}
            {...(activeView.edges !== undefined ? { viewEdges: activeView.edges } : {})}
            crossingStyle={routerOptions.crossingStyle}
            selectedEdgeId={selectedEdgeId}
            flowLensActive={activeFlowId !== null}
            edgeDragPreview={edgeDragPreview}
            manualWaypointEdgeIds={manualWaypointEdgeIds}
            canvasInteractionMode={canvasInteractionMode}
            {...(edgeDiffStatusMap !== undefined ? { edgeDiffStatusMap } : {})}
            onSelectEdge={handleSelectEdgeStable}
            onDoubleClickEdge={handleDoubleClickEdgeStable}
            onSegmentPointerDown={handleSegmentPointerDown}
            onEdgeContextMenu={handleEdgeContextMenu}
          />

          {/* 拖拽瞬态预览层：只包含受影响边，主 EdgeLayer 的 routing 在拖拽期间保持稳定引用，未受影响边零重渲 */}
          {transientRouting !== null && transientEdges.length > 0 && (
            <EdgeLayer
              model={effectiveModel}
              edges={transientEdges}
              routing={transientRouting}
              lod={lod}
              theme={theme}
              styleMode={effectiveStyleMode}
              {...(activeView.style !== undefined ? { viewStyle: activeView.style } : {})}
              {...(activeView.edges !== undefined ? { viewEdges: activeView.edges } : {})}
              crossingStyle={routerOptions.crossingStyle}
              selectedEdgeId={selectedEdgeId}
              flowLensActive={activeFlowId !== null}
              edgeDragPreview={edgeDragPreview}
              manualWaypointEdgeIds={manualWaypointEdgeIds}
              canvasInteractionMode={canvasInteractionMode}
              {...(edgeDiffStatusMap !== undefined ? { edgeDiffStatusMap } : {})}
              onSelectEdge={handleSelectEdgeStable}
              onDoubleClickEdge={handleDoubleClickEdgeStable}
              onSegmentPointerDown={handleSegmentPointerDown}
              onEdgeContextMenu={handleEdgeContextMenu}
            />
          )}

          <g data-layer="entities">
            {orderedVisibleNodeIds.map((entityId) => {
              const entity = effectiveModel.entities[entityId];
              const node = activeView.nodes[entityId];
              if (entity === undefined || node === undefined) return null;

              const isDraggingThis =
                dragTransient !== null &&
                (dragTransient.entityId === entityId ||
                  (dragTransient.entityIds?.includes(entityId) ?? false));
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
                  relatedMemberIds={relatedMemberIds}
                  theme={theme}
                  styleMode={effectiveStyleMode}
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
                  isLocked={lockedEntitySet.has(entityId)}
                  canvasInteractionMode={canvasInteractionMode}
                  isConnectTarget={portDragPreview?.hoveredTargetId === entityId}
                  isRenaming={renamingEntityId === entityId}
                  dragDx={cardDragDx}
                  dragDy={cardDragDy}
                  onPointerDown={handleEntityPointerDown}
                  onDoubleClick={handleEntityDoubleClick}
                  onDrillDown={drillDownEntity}
                  onContextMenu={handleEntityContextMenu}
                  onPortPointerDown={handlePortPointerDown}
                  onCommitRename={handleCommitRenameEntity}
                  onCancelRename={handleCancelRenameEntity}
                />
              );
            })}
          </g>

          {selectedEdgeOverlayList.length > 0 && (
            <EdgeLayer
              model={effectiveModel}
              edges={selectedEdgeOverlayList}
              routing={baseRouting}
              lod={lod}
              theme={theme}
              styleMode={effectiveStyleMode}
              {...(activeView.style !== undefined ? { viewStyle: activeView.style } : {})}
              {...(activeView.edges !== undefined ? { viewEdges: activeView.edges } : {})}
              crossingStyle={routerOptions.crossingStyle}
              selectedEdgeId={selectedEdgeId}
              flowLensActive={activeFlowId !== null}
              edgeDragPreview={edgeDragPreview}
              manualWaypointEdgeIds={manualWaypointEdgeIds}
              canvasInteractionMode={canvasInteractionMode}
              {...(edgeDiffStatusMap !== undefined ? { edgeDiffStatusMap } : {})}
              onSelectEdge={handleSelectEdgeStable}
              onDoubleClickEdge={handleDoubleClickEdgeStable}
              onSegmentPointerDown={handleSegmentPointerDown}
              onEdgeContextMenu={handleEdgeContextMenu}
            />
          )}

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
                {tr('松手放置到此处', 'Drop here to place')}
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

          {/* 推演连线模式：源节点到鼠标的实时跟手虚线预览 */}
          {connectSourceId !== null && connectCursorWorld !== null && (() => {
            const srcNode = activeView.nodes[connectSourceId];
            const srcEnt = effectiveModel.entities[connectSourceId];
            if (srcNode === undefined || srcEnt === undefined) return null;
            const bounds = measureNodeCardRect(srcEnt, srcNode, lod, relatedMemberIds);
            const sx = srcNode.x + bounds.width / 2;
            const sy = srcNode.y + bounds.height / 2;
            return (
              <g data-layer="connect-mode-preview" pointerEvents="none">
                <line
                  x1={sx}
                  y1={sy}
                  x2={connectCursorWorld.x}
                  y2={connectCursorWorld.y}
                  stroke="#8B5CF6"
                  strokeWidth={2}
                  strokeDasharray="6 4"
                  strokeLinecap="round"
                />
                <circle cx={sx} cy={sy} r={4} fill="#8B5CF6" />
                <circle
                  cx={connectCursorWorld.x}
                  cy={connectCursorWorld.y}
                  r={4.5}
                  fill="#8B5CF6"
                  fillOpacity={0.35}
                  stroke="#8B5CF6"
                  strokeWidth={1.5}
                />
              </g>
            );
          })()}

          {/* 纯瞬态自由落绘草图层（世界坐标绑定，随画布 60fps 平移缩放，零写盘零污染模型） */}
          {(activeViewFreehandStrokes.length > 0 || activeFreehandStroke !== null) && (
            <g data-layer="freehand-sketches" pointerEvents="none">
              {activeViewFreehandStrokes.map((stroke) => (
                <path
                  key={stroke.id}
                  d={buildSmoothFreehandPath(stroke.points)}
                  fill="none"
                  stroke={stroke.color}
                  strokeWidth={stroke.width}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeOpacity={0.88}
                />
              ))}
              {activeFreehandStroke !== null && (
                <path
                  d={buildSmoothFreehandPath(activeFreehandStroke.points)}
                  fill="none"
                  stroke={activeFreehandStroke.color}
                  strokeWidth={activeFreehandStroke.width}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeOpacity={0.92}
                />
              )}
            </g>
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
          topOffsetPx={topBannerTopPx}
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

      {/* 空画布零摩擦起草引导卡（当前视图 0 节点时浮现，添加首个节点后自动消失；自动避让左侧已展开面板） */}
      {projection.visibleNodeIds.length === 0 && !zenMode && (
        <div
          data-testid="empty-canvas-starter"
          style={{
            // 语义确认：旧值 132px 是“展开面板宽 264 / 2”（面板中心），并非安全区中心；
            // 空态卡需在扣除 44px 导轨后的整块安全区内居中，偏移应为 (44 + 264) / 2 = 154px。
            left: leftNavOpen
              ? `calc(50% + ${getCanvasSafeAreaCenterOffsetPx({ leftNavOpen, zenMode })}px)`
              : '50%',
          }}
          className={`fixed top-1/2 z-20 w-[440px] max-w-[90vw] -translate-x-1/2 -translate-y-1/2 rounded-2xl border p-5 text-center backdrop-blur-xl shadow-2xl transition-[left] ${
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
                ? tr(
                    '当前 ER 视图尚无数据表，点击下方立即起草',
                    'No tables in this ER view yet. Click below to start modeling.',
                  )
                : ctxKind === 'cache_schema'
                  ? tr(
                      '当前 Cache Key-Space 视图尚无缓存键，点击下方立即定义',
                      'No cache keys in this Key-Space view yet. Click below to define one.',
                    )
                  : ctxKind === 'event_schema'
                    ? tr(
                        '当前 Event 视图尚无事件契约，点击下方立即起草',
                        'No event schemas in this view yet. Click below to draft one.',
                      )
                    : ctxKind === 'data_lineage'
                      ? tr(
                          '当前跨存储数据流视图为空，点击下方组合表 / 缓存键 / 事件契约',
                          'This data lineage view is empty. Add tables, cache keys, or event schemas below.',
                        )
                      : ctxKind === 'service_l3'
                        ? tr(
                            '当前 L3 服务内部视图尚无模块，点击下方拆分内部组件',
                            'No internal modules in this L3 service view yet. Click below to decompose.',
                          )
                        : tr(
                            '当前画布为空，点击下方放置首个架构节点',
                            'Canvas is empty. Click below to place your first node.',
                          );
            const quickButtons: Array<{ kind: EntityKind; label: string; cls: string }> =
              ctxKind === 'er_schema'
                ? [{ kind: 'table', label: tr('+ 数据表 (Table)', '+ Table'), cls: 'border-amber-500/40 bg-amber-500/15 text-amber-400' }]
                : ctxKind === 'cache_schema'
                  ? [{ kind: 'cache_key', label: tr('+ 缓存键 (Cache Key)', '+ Cache Key'), cls: 'border-rose-500/40 bg-rose-500/15 text-rose-400' }]
                  : ctxKind === 'event_schema'
                    ? [{ kind: 'event_schema', label: tr('+ 事件契约 (Event Schema)', '+ Event Schema'), cls: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-400' }]
                    : ctxKind === 'data_lineage'
                      ? [
                          { kind: 'table', label: tr('+ 关系表 (Table)', '+ Table'), cls: 'border-amber-500/40 bg-amber-500/15 text-amber-400' },
                          { kind: 'cache_key', label: tr('+ 缓存键 (Cache Key)', '+ Cache Key'), cls: 'border-rose-500/40 bg-rose-500/15 text-rose-400' },
                          { kind: 'event_schema', label: tr('+ 事件契约 (Event)', '+ Event Schema'), cls: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-400' },
                        ]
                      : ctxKind === 'service_l3'
                        ? [{ kind: 'component', label: tr('+ 内部组件 (Component)', '+ Component'), cls: 'border-indigo-500/40 bg-indigo-500/15 text-indigo-400' }]
                        : [
                            { kind: 'gateway', label: tr('+ 网关', '+ Gateway'), cls: 'border-cyan-500/40 bg-cyan-500/15 text-cyan-400' },
                            { kind: 'service', label: tr('+ 服务', '+ Service'), cls: 'border-indigo-500/40 bg-indigo-500/15 text-indigo-400' },
                            { kind: 'database', label: tr('+ 数据库', '+ Database'), cls: 'border-amber-500/40 bg-amber-500/15 text-amber-400' },
                            { kind: 'queue', label: tr('+ 消息队列', '+ Queue'), cls: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-400' },
                            { kind: 'cache', label: tr('+ 缓存', '+ Cache'), cls: 'border-rose-500/40 bg-rose-500/15 text-rose-400' },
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
            {tr(
              '按 N 随时新建 · 拖拽卡片四边圆点拉线 · Tab 派生下游 · 双击看详情 · F2 改名 · ⌘D 复制',
              'Press N to create · Drag ports to connect · Tab to spawn downstream · Dbl-click to inspect · F2 to rename · ⌘D to duplicate',
            )}
          </div>
        </div>
      )}

      {/* 新项目/起步阶段轻引导微条（仅有 1~2 个初始节点且 0 连线时出现，切换工具/开始连线或点击关闭后自动隐藏） */}
      {projection.visibleNodeIds.length > 0 &&
        projection.visibleNodeIds.length <= 2 &&
        Object.keys(workspace.model.relations).length === 0 &&
        toolMode === 'select' &&
        activeViewFreehandStrokes.length === 0 &&
        activeFlowId === null &&
        !visualDiff.active &&
        connectSourceId === null &&
        !zenMode &&
        !quickHintDismissed &&
        impactReport === null &&
        selectedEntityIds.length < 2 && (
          <div
            data-testid="starter-drafting-hint"
            style={{ top: `${secondaryBannerTopPx}px` }}
            className={`fixed left-1/2 z-20 flex max-w-[90vw] -translate-x-1/2 items-center gap-2 rounded-full border px-3.5 py-1.5 font-mono text-[11px] backdrop-blur-xl shadow-lg ${
              isDark
                ? 'border-sky-500/25 bg-[#111827]/90 text-slate-300'
                : 'border-sky-200 bg-white/95 text-slate-600'
            }`}
          >
            <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-sky-400" />
            <span className="truncate">
              {tr('快速起草：按', 'Quick draft: Press')}{' '}
              <strong className="text-sky-400">N</strong>{' '}
              {tr('新建节点 · 选中按', 'to add node · Select & press')}{' '}
              <strong className="text-sky-400">Tab</strong>{' '}
              {tr('派生下游并连线 · 按', 'to spawn downstream · Press')}{' '}
              <strong className="text-sky-400">F2</strong>{' '}
              {tr('原地改名 · 拖卡片四边圆点拉线', 'to rename · Drag edge ports to connect')}
            </span>
            <button
              type="button"
              onClick={() => setQuickHintDismissed(true)}
              className="ml-0.5 rounded-full p-0.5 opacity-55 transition hover:bg-slate-500/20 hover:opacity-100"
              title={tr('关闭起草提示', 'Dismiss drafting hint')}
              aria-label={tr('关闭起草提示', 'Dismiss drafting hint')}
            >
              <X className="h-3 w-3" />
            </button>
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
          { value: 'both', label: tr('双向', 'Both') },
          { value: 'upstream', label: tr('上游', 'Upstream') },
          { value: 'downstream', label: tr('下游', 'Downstream') },
        ];
        const depthButtons: Array<1 | 2 | 3> = [1, 2, 3];
        const hasRightInspector =
          (useWorkspaceStore.getState().flowEditorOpen && activeFlowId !== null) ||
          (inspectorOpen && (selectedEntityId !== null || selectedEdgeId !== null));
        const inspectorW = useWorkspaceStore.getState().inspectorWidth;
        // 影响面横幅与空态卡同口径：按左侧导航安全区（44 / 308）居中，而非只扣除导轨宽度
        const bannerLeftInset = getCanvasLeftInsetPx({ leftNavOpen, zenMode });
        return (
          <div
            data-testid="impact-lens-banner"
            style={{
              top: `${secondaryBannerTopPx}px`,
              ...(hasRightInspector
                ? {
                    left: `calc(${bannerLeftInset}px + (100vw - ${inspectorW + bannerLeftInset}px) / 2)`,
                    maxWidth: `calc(100vw - ${inspectorW + bannerLeftInset + 32}px)`,
                  }
                : {
                    left: `calc(50% + ${bannerLeftInset / 2}px)`,
                    maxWidth: `calc(100vw - ${bannerLeftInset + 32}px)`,
                  }),
            }}
            className={`fixed z-30 flex -translate-x-1/2 flex-wrap items-center gap-1.5 rounded-full border px-3 py-1.5 font-mono text-[11px] backdrop-blur-xl shadow-xl ${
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
              {tr('上游', 'Up')} {impactReport.upstream.length} · {tr('下游', 'Down')}{' '}
              {impactReport.downstream.length} · {tr('链路', 'Flows')}{' '}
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
                  {tr(`${d}跳`, `${d}-hop`)}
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
              title={tr('复制 Markdown 影响面报告', 'Copy Markdown blast radius report')}
            >
              {impactBannerCopied ? (
                <Check className="h-3 w-3 text-emerald-400" />
              ) : (
                <Copy className="h-3 w-3" />
              )}
              <span>{impactBannerCopied ? tr('已复制', 'Copied') : 'MD'}</span>
            </button>

            <button
              type="button"
              onClick={() => setImpactFocus(null)}
              className="rounded-full p-0.5 opacity-60 hover:bg-slate-500/20 hover:opacity-100"
              title={tr('退出影响面分析 (Esc)', 'Exit Blast Radius Analysis (Esc)')}
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        );
      })()}

      {/* 多选悬浮微条（Shift+Click 或框选 ≥2 节点时浮现：对齐 + 均分 + 复制 + 归入域 + 批量标签 + 分组 + 隐藏） */}
      {selectedEntityIds.length >= 2 && (() => {
        const allDomains = Object.values(workspace.model.entities)
          .filter((e) => e.kind === 'domain')
          .sort((a, b) => a.name.localeCompare(b.name));
        const hasDomainAssignable = selectedEntityIds.some((id) => {
          const ent = workspace.model.entities[id];
          return ent !== undefined && ent.kind !== 'domain' && !isDataSchemaEntityKind(ent.kind);
        });
        const hasTechAssignable = selectedEntityIds.some((id) => {
          const ent = workspace.model.entities[id];
          return ent !== undefined && !isDataSchemaEntityKind(ent.kind);
        });
        const quickBatchTags = ['Go', 'Java', 'Node.js', 'TypeScript', 'Python', 'gRPC', 'HTTP/2', 'PostgreSQL', 'Redis', 'Kafka'];

        const applyBatchTechTag = (rawTag: string): void => {
          const tag = rawTag.trim();
          if (tag === '') return;
          batchUpdateEntities(
            selectedEntityIds,
            (prev) => {
              if (isDataSchemaEntityKind(prev.kind)) return null;
              const existing = prev.tech ?? [];
              if (existing.some((t) => t.toLowerCase() === tag.toLowerCase())) return null;
              return { ...prev, tech: [...existing, tag] };
            },
            tr(`批量添加技术栈标签 ${tag}`, `Batch add tech tag ${tag}`),
          );
          setBatchTechDraft('');
          setMultiSelectPopover(null);
        };

        return (
          <div
            data-testid="multi-select-toolbar"
            style={{ top: `${secondaryBannerTopPx}px` }}
            className={`fixed left-1/2 z-30 flex -translate-x-1/2 items-center gap-1 whitespace-nowrap rounded-full border px-2.5 py-1 font-mono text-[11px] backdrop-blur-xl shadow-xl ${
              isDark
                ? 'border-sky-500/40 bg-[#111827]/95 text-slate-100'
                : 'border-sky-500/40 bg-white/95 text-slate-900'
            }`}
          >
            <span className="mr-0.5 shrink-0 whitespace-nowrap font-semibold text-sky-400">
              {tr(`已选 ${selectedEntityIds.length}`, `${selectedEntityIds.length} selected`)}
            </span>

            {/* 对齐与均分按钮组 */}
            <div className={`flex items-center gap-0.5 border-x px-1.5 ${isDark ? 'border-slate-700' : 'border-slate-200'}`}>
              <button
                type="button"
                onClick={() => alignSelectedEntities('left')}
                className="rounded p-1 opacity-75 hover:bg-sky-500/20 hover:text-sky-400 hover:opacity-100"
                title={tr('左对齐', 'Align Left')}
              >
                <AlignStartVertical className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => alignSelectedEntities('center_x')}
                className="rounded p-1 opacity-75 hover:bg-sky-500/20 hover:text-sky-400 hover:opacity-100"
                title={tr('水平居中对齐', 'Align Horizontal Center')}
              >
                <AlignCenterVertical className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => alignSelectedEntities('right')}
                className="rounded p-1 opacity-75 hover:bg-sky-500/20 hover:text-sky-400 hover:opacity-100"
                title={tr('右对齐', 'Align Right')}
              >
                <AlignEndVertical className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => alignSelectedEntities('top')}
                className="rounded p-1 opacity-75 hover:bg-sky-500/20 hover:text-sky-400 hover:opacity-100"
                title={tr('顶对齐', 'Align Top')}
              >
                <AlignStartHorizontal className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => alignSelectedEntities('center_y')}
                className="rounded p-1 opacity-75 hover:bg-sky-500/20 hover:text-sky-400 hover:opacity-100"
                title={tr('垂直居中对齐', 'Align Vertical Center')}
              >
                <AlignCenterHorizontal className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => alignSelectedEntities('bottom')}
                className="rounded p-1 opacity-75 hover:bg-sky-500/20 hover:text-sky-400 hover:opacity-100"
                title={tr('底对齐', 'Align Bottom')}
              >
                <AlignEndHorizontal className="h-3.5 w-3.5" />
              </button>
              {selectedEntityIds.length >= 3 && (
                <>
                  <button
                    type="button"
                    onClick={() => alignSelectedEntities('distribute_h')}
                    className="rounded p-1 opacity-75 hover:bg-sky-500/20 hover:text-sky-400 hover:opacity-100"
                    title={tr('水平等距分布', 'Distribute Horizontally')}
                  >
                    <AlignHorizontalSpaceAround className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => alignSelectedEntities('distribute_v')}
                    className="rounded p-1 opacity-75 hover:bg-sky-500/20 hover:text-sky-400 hover:opacity-100"
                    title={tr('垂直等距分布', 'Distribute Vertically')}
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
              title={tr('复制选中节点 (Cmd/Ctrl+D)', 'Duplicate selected nodes (Cmd/Ctrl+D)')}
            >
              <Copy className="h-3 w-3" />
              <span>{tr('复制', 'Duplicate')}</span>
            </button>

            {/* 批量归入已有业务域 */}
            {hasDomainAssignable && allDomains.length > 0 && (
              <div className="relative">
                <button
                  type="button"
                  data-testid="multi-select-assign-domain-btn"
                  onClick={() =>
                    setMultiSelectPopover((prev) => (prev === 'domain' ? null : 'domain'))
                  }
                  className={`flex items-center gap-1 rounded-full px-2 py-0.5 transition ${
                    multiSelectPopover === 'domain'
                      ? 'bg-violet-500/25 text-violet-300'
                      : 'opacity-80 hover:bg-violet-500/15 hover:text-violet-300 hover:opacity-100'
                  }`}
                  title={tr('将选中实体批量归入已有业务域', 'Assign selected entities to an existing domain')}
                >
                  <FolderInput className="h-3 w-3" />
                  <span>{tr('归入域', 'Domain')}</span>
                </button>
                {multiSelectPopover === 'domain' && (
                  <div
                    data-testid="multi-select-domain-popover"
                    className={`absolute left-1/2 top-full mt-2 w-48 -translate-x-1/2 rounded-xl border p-1.5 font-sans text-xs shadow-2xl backdrop-blur-xl ${
                      isDark
                        ? 'border-white/10 bg-[#0F1623]/95 text-slate-100'
                        : 'border-slate-200 bg-white/95 text-slate-800'
                    }`}
                  >
                    <div className="px-2 py-1 text-[10px] font-medium text-slate-400">
                      {tr('选择归属业务域', 'Select Target Domain')}
                    </div>
                    <div className="scroll-stable max-h-44 space-y-0.5 overflow-y-auto">
                      {allDomains.map((dom) => (
                        <button
                          key={dom.id}
                          type="button"
                          onClick={() => {
                            assignEntitiesToDomain(selectedEntityIds, dom.id);
                            setMultiSelectPopover(null);
                          }}
                          className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[11.5px] transition hover:bg-violet-500/15 hover:text-violet-300"
                        >
                          <span className="h-2 w-2 shrink-0 rounded-sm bg-violet-400" />
                          <span className="truncate">{dom.name}</span>
                        </button>
                      ))}
                      <button
                        type="button"
                        onClick={() => {
                          assignEntitiesToDomain(selectedEntityIds, null);
                          setMultiSelectPopover(null);
                        }}
                        className="mt-1 flex w-full items-center gap-2 border-t border-white/10 px-2 py-1.5 text-left text-[11px] text-slate-400 transition hover:bg-slate-500/15 hover:text-slate-200"
                      >
                        <span>{tr('移出业务域（取消归属）', 'Remove from Domain')}</span>
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* 批量添加技术栈标签 */}
            {hasTechAssignable && (
              <div className="relative">
                <button
                  type="button"
                  data-testid="multi-select-batch-tech-btn"
                  onClick={() =>
                    setMultiSelectPopover((prev) => (prev === 'tech' ? null : 'tech'))
                  }
                  className={`flex items-center gap-1 rounded-full px-2 py-0.5 transition ${
                    multiSelectPopover === 'tech'
                      ? 'bg-sky-500/25 text-sky-300'
                      : 'opacity-80 hover:bg-sky-500/15 hover:text-sky-300 hover:opacity-100'
                  }`}
                  title={tr('为所有选中实体批量添加技术栈标签', 'Batch add tech tags to selected entities')}
                >
                  <Tag className="h-3 w-3" />
                  <span>{tr('标签', 'Tags')}</span>
                </button>
                {multiSelectPopover === 'tech' && (
                  <div
                    data-testid="multi-select-tech-popover"
                    className={`absolute left-1/2 top-full mt-2 w-60 -translate-x-1/2 space-y-2 rounded-xl border p-2.5 font-sans text-xs shadow-2xl backdrop-blur-xl ${
                      isDark
                        ? 'border-white/10 bg-[#0F1623]/95 text-slate-100'
                        : 'border-slate-200 bg-white/95 text-slate-800'
                    }`}
                  >
                    <div className="text-[10.5px] font-medium text-slate-400">
                      {tr('批量添加技术栈标签', 'Batch Add Tech Tags')}
                    </div>
                    <div className="flex gap-1">
                      <input
                        type="text"
                        autoFocus
                        maxLength={40}
                        value={batchTechDraft}
                        onChange={(e) => setBatchTechDraft(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && batchTechDraft.trim() !== '') {
                            e.preventDefault();
                            applyBatchTechTag(batchTechDraft);
                          } else if (e.key === 'Escape') {
                            e.preventDefault();
                            setMultiSelectPopover(null);
                          }
                        }}
                        placeholder={tr('输入标签后回车…', 'Type tag & press Enter…')}
                        className={`min-w-0 flex-1 rounded-lg border px-2 py-1 font-mono text-[11px] outline-none ${
                          isDark
                            ? 'border-white/10 bg-[#090E18] text-slate-100 focus:border-sky-500/70'
                            : 'border-slate-200 bg-slate-50 text-slate-900 focus:border-sky-500'
                        }`}
                      />
                      <button
                        type="button"
                        disabled={batchTechDraft.trim() === ''}
                        onClick={() => applyBatchTechTag(batchTechDraft)}
                        className="shrink-0 rounded-lg bg-sky-500/20 px-2 text-[11px] font-medium text-sky-400 hover:bg-sky-500/30 disabled:opacity-40"
                      >
                        {tr('添加', 'Add')}
                      </button>
                    </div>
                    <div className="flex flex-wrap gap-1">
                      {quickBatchTags.map((t) => (
                        <button
                          key={t}
                          type="button"
                          onClick={() => applyBatchTechTag(t)}
                          className={`rounded-md border border-dashed px-1.5 py-0.5 font-mono text-[10px] transition ${
                            isDark
                              ? 'border-white/15 bg-white/5 text-slate-300 hover:border-sky-500/50 hover:text-sky-300'
                              : 'border-slate-300 bg-slate-50 text-slate-600 hover:border-sky-500/50 hover:text-sky-600'
                          }`}
                        >
                          + {t}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}

            <button
              type="button"
              onClick={() => {
                setMultiSelectPopover(null);
                groupSelectedEntities('visual_group');
              }}
              className="flex items-center gap-1 rounded-full bg-sky-500/20 px-2.5 py-0.5 text-sky-400 hover:bg-sky-500/30"
            >
              <Boxes className="h-3 w-3" />
              <span>{tr('分组 (⌘G)', 'Group (⌘G)')}</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setMultiSelectPopover(null);
                groupSelectedEntities('domain');
              }}
              className="flex items-center gap-1 rounded-full bg-violet-500/20 px-2.5 py-0.5 text-violet-400 hover:bg-violet-500/30"
              title={tr('将选中节点打包为一个新的业务域', 'Wrap selected nodes into a new business domain')}
            >
              <FolderPlus className="h-3 w-3" />
              <span>{tr('新建域', 'New Domain')}</span>
            </button>
            <button
              type="button"
              data-testid="multi-select-hide-btn"
              onClick={() => {
                setMultiSelectPopover(null);
                removeEntitiesFromActiveView(selectedEntityIds);
                clearSelection();
              }}
              className="rounded-full p-1 opacity-70 transition hover:bg-slate-500/20 hover:text-amber-400 hover:opacity-100"
              title={tr('从当前视图隐藏选中节点（可在实体列表原位恢复）', 'Hide selected nodes from this view (restore from entity list)')}
            >
              <EyeOff className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => {
                setMultiSelectPopover(null);
                clearSelection();
              }}
              className="rounded-full p-0.5 opacity-60 hover:bg-slate-500/20 hover:opacity-100"
              title={tr('清除多选', 'Clear selection')}
            >
              <X className="h-3 w-3" />
            </button>
          </div>
        );
      })()}

      <CanvasContextMenus
        activeView={activeView}
        isDark={isDark}
        projectedEdges={projection.edges}
        manualWaypointEdgeIds={manualWaypointEdgeIds}
        drillableEntityIds={drillableEntityIds}
        quickSpawnMenu={quickSpawnMenu}
        setQuickSpawnMenu={setQuickSpawnMenu}
        groupContextMenu={groupContextMenu}
        setGroupContextMenu={setGroupContextMenu}
        setRenamingGroupId={setRenamingGroupId}
        canvasContextMenu={canvasContextMenu}
        setCanvasContextMenu={setCanvasContextMenu}
        connectSourceId={connectSourceId}
        setConnectSourceId={setConnectSourceId}
        entityContextMenu={entityContextMenu}
        setEntityContextMenu={setEntityContextMenu}
        edgeContextMenu={edgeContextMenu}
        setEdgeContextMenu={setEdgeContextMenu}
        topBannerOffsetPx={secondaryBannerTopPx}
        onFitToView={fitToView}
        onDisplayModeChanged={handleDisplayModeChanged}
      />

      {/* 切换视图显示模式后的轻提示：一键按当前模式卡片尺寸整理布局，避免大片留白或拥挤重叠 */}
      {displayModeToast !== null && !zenMode && (
        <div
          data-testid="display-mode-layout-toast"
          style={{
            bottom: `${drawerOpen ? drawerHeight + 46 : 46}px`,
            left: `calc(50% + ${getCanvasSafeAreaCenterOffsetPx({ leftNavOpen, zenMode })}px)`,
          }}
          className={`fixed z-30 flex -translate-x-1/2 items-center gap-2 rounded-full border px-3 py-1.5 font-mono text-[11px] backdrop-blur-xl shadow-xl ${
            isDark
              ? 'border-sky-500/35 bg-[#111827]/95 text-slate-200'
              : 'border-sky-300 bg-white/95 text-slate-800'
          }`}
        >
          <span>
            {locale === 'en' ? (
              <>
                <strong className="text-sky-400">{displayModeToast.label}</strong> —{' '}
                {displayModeToast.detail}
              </>
            ) : (
              <>
                「<strong className="text-sky-400">{displayModeToast.label}</strong>」
                {displayModeToast.detail}
              </>
            )}
          </span>
          <button
            type="button"
            data-testid="display-mode-toast-relayout"
            onClick={() => {
              useWorkspaceStore.getState().autoLayoutActiveView('auto');
              requestAnimationFrame(() => fitToView());
              setDisplayModeToast(null);
            }}
            className="rounded-full bg-sky-500/20 px-2.5 py-0.5 text-[10.5px] font-semibold text-sky-400 transition hover:bg-sky-500/30"
          >
            {tr('重新整理布局', 'Re-layout')}
          </button>
          <button
            type="button"
            onClick={() => setDisplayModeToast(null)}
            className="rounded-full p-0.5 opacity-60 transition hover:opacity-100"
            title={tr('关闭提示', 'Dismiss')}
          >
            <X className="h-3 w-3" />
          </button>
        </div>
      )}

      {/* 按需唤出的画布迷你概览图（默认隐藏，M 键或左下角按钮切换，零挤压画布） */}
      {minimapOpen && !zenMode && activeView !== undefined && (
        <CanvasMinimap
          model={effectiveModel}
          view={activeView}
          visibleNodeIds={projection.visibleNodeIds}
          lod={lod}
          relatedMemberIds={relatedMemberIds}
          viewport={viewport}
          theme={theme}
          bottomOffset={drawerOpen ? drawerHeight + 40 : 40}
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
              {tr(
                `选择要录制到链路的关系 (${recordEdgePicker.relationIds.length})`,
                `Select Relation to Record (${recordEdgePicker.relationIds.length})`,
              )}
            </span>
            <button
              type="button"
              onClick={() => setRecordEdgePicker(null)}
              className="rounded px-1 text-[10px] opacity-65 hover:bg-slate-500/20 hover:opacity-100"
            >
              {tr('取消', 'Cancel')}
            </button>
          </div>
          <div className="scroll-stable max-h-48 space-y-1 overflow-y-auto">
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

      {/* 连线后即时快选浮层：常用协议快选 + 动作说明 + 目标接口/主题绑定 */}
      <ArchCanvasRecentRelationPicker
        picker={recentRelationPicker}
        model={workspace.model}
        projectedEdges={projection.edges}
        isDark={isDark}
        onUpdateRelation={updateRelation}
        onSelectEdge={selectEdge}
        onClose={() => setRecentRelationPicker(null)}
      />

      {/* 空白项目 3 步快速 Onboarding 引导（仅当整个工作区尚未建模且非 L3 边界下钻视图时呈现） */}
      <EmptyCanvasOnboarding
        visible={
          projection.visibleNodeIds.length === 0 &&
          Object.keys(workspace.model.entities).length === 0 &&
          activeView.rootEntityId === undefined &&
          !zenMode &&
          !visualDiff.active
        }
      />

      {/* Routing X-Ray 开启时左下角浮现的实时调参微卡 */}
      <RoutingXRayTunerCard
        gridCols={baseRouting.debug.gridX.length}
        gridRows={baseRouting.debug.gridY.length}
        crossingCount={baseRouting.crossings.length}
      />
    </>
  );
}
