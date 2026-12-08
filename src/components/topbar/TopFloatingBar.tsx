import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Code2,
  Command,
  Copy,
  Download,
  FileText,
  FolderOpen,
  GitBranch,
  GitCompareArrows,
  Home,
  Image as ImageIcon,
  Layers,
  LayoutGrid,
  Map as MapIcon,
  Maximize2,
  Minimize2,
  Minus,
  Moon,
  MoreHorizontal,
  Palette,
  Pencil,
  PenTool,
  Plus,
  Redo2,
  Route,
  Scan,
  SlidersHorizontal,
  Sun,
  Trash2,
  Undo2,
  UserPlus,
  X,
} from 'lucide-react';
import { generateViewMermaid } from '../../core/engine/mermaidExporter';
import type { SvgExportOptions } from '../../core/engine/svgExporter';
import {
  buildViewBreadcrumbs,
  resolveArchitectureViewLevel,
  resolveDataModelKind,
  resolveViewDisplayName,
} from '../../core/engine/viewRules';
import type {
  DataModelKind,
  EdgeLabelStyle,
  Flow,
  RelationKind,
  ViewKind,
  ViewStylePreset,
} from '../../core/schema/types';
import { shouldSilenceGlobalShortcut } from '../../store/commandSearch';
import { useWorkspaceStore } from '../../store/useWorkspaceStore';
import {
  copyTextToClipboard,
  copyViewPngToClipboard,
  exportViewImage,
  type ExportOperationResult,
} from '../../utils/exportDownload';
import { isTauriDesktopRuntime } from '../../utils/tauriBridge';
import { isImeComposing } from '../../utils/ime';
import { useI18n } from '../../utils/i18n';
import type { ArchCanvasStats } from '../canvas/ArchCanvas';
import {
  computeBottomFilterReservedPx,
  computeRightOverlayOffsetPx,
} from '../canvas/canvasHelpers';
import { FreehandPalettePill, TopbarToolSwitcher } from '../canvas/CanvasToolDock';
import {
  handleNativeWindowDragDoubleClick,
  handleNativeWindowDragMouseDown,
  WindowControls,
} from '../window/WindowControls';

interface TopFloatingBarProps {
  stats: ArchCanvasStats;
  onFitView: () => void;
}

const CHANNEL_BUTTONS: Array<{ kind: RelationKind; label: string; dotClass: string }> = [
  { kind: 'sync', label: 'Sync', dotClass: 'bg-sky-400' },
  { kind: 'async', label: 'Async', dotClass: 'bg-emerald-400' },
  { kind: 'data_rw', label: 'Data RW', dotClass: 'bg-amber-400' },
];

export function TopFloatingBar({ stats, onFitView }: TopFloatingBarProps) {
  const { tr } = useI18n();
  const workspace = useWorkspaceStore((s) => s.workspace);
  const activeViewId = useWorkspaceStore((s) => s.activeViewId);
  // 细粒度原子订阅 zoom 数值：画布 60fps 平移（Pan）不改变 zoom，顶栏实现零重渲染
  const activeViewportZoom = useWorkspaceStore((s) => {
    const view = s.workspace.views[s.activeViewId];
    const vpKey =
      view?.kind !== 'flow' && s.sequencePreviewMode && s.activeFlowId !== null
        ? `__seq_${s.activeFlowId}`
        : s.activeViewId;
    return s.viewports[vpKey]?.zoom ?? 1;
  });
  const enabledChannels = useWorkspaceStore((s) => s.enabledChannels);
  const consolidateEdgesOverride = useWorkspaceStore((s) => s.consolidateEdgesOverride);
  const activeFlowId = useWorkspaceStore((s) => s.activeFlowId);
  const activeFlowStepOrder = useWorkspaceStore((s) => s.activeFlowStepOrder);
  const flowEditorOpen = useWorkspaceStore((s) => s.flowEditorOpen);
  const flowRecordingMode = useWorkspaceStore((s) => s.flowRecordingMode);
  const sequencePreviewMode = useWorkspaceStore((s) => s.sequencePreviewMode);
  const lastArchViewIdBeforeSequence = useWorkspaceStore((s) => s.lastArchViewIdBeforeSequence);
  const leftNavOpen = useWorkspaceStore((s) => s.leftNavOpen);
  const setFlowEditorOpen = useWorkspaceStore((s) => s.setFlowEditorOpen);
  const openFlowSequenceView = useWorkspaceStore((s) => s.openFlowSequenceView);
  const returnFromSequenceView = useWorkspaceStore((s) => s.returnFromSequenceView);
  const activeEnvOverlayId = useWorkspaceStore((s) => s.activeEnvOverlayId);
  const domainSummaryMode = useWorkspaceStore((s) => s.domainSummaryMode);
  const minimapOpen = useWorkspaceStore((s) => s.minimapOpen);
  const flowEditorVisible = useWorkspaceStore(
    (s) => s.flowEditorOpen && s.activeFlowId !== null,
  );
  const inspectorVisible = useWorkspaceStore(
    (s) => s.inspectorOpen && (s.selectedEntityId !== null || s.selectedEdgeId !== null),
  );
  const inspectorWidth = useWorkspaceStore((s) => s.inspectorWidth);
  const rightOverlayPx = computeRightOverlayOffsetPx({
    flowEditorVisible,
    inspectorVisible,
    inspectorWidth,
  });
  const setActiveEnvOverlay = useWorkspaceStore((s) => s.setActiveEnvOverlay);
  const openOverlayManager = useWorkspaceStore((s) => s.openOverlayManager);
  const toggleDomainSummaryMode = useWorkspaceStore((s) => s.toggleDomainSummaryMode);
  const toggleMinimap = useWorkspaceStore((s) => s.toggleMinimap);
  const theme = useWorkspaceStore((s) => s.theme);
  const styleMode = useWorkspaceStore((s) => s.styleMode);
  const zenMode = useWorkspaceStore((s) => s.zenMode);
  const canvasToolMode = useWorkspaceStore((s) => s.canvasToolMode);
  const freehandColor = useWorkspaceStore((s) => s.freehandColor);
  const freehandStrokeWidth = useWorkspaceStore((s) => s.freehandStrokeWidth);
  const activeViewStrokeCount = useWorkspaceStore(
    (s) => s.freehandStrokesByView[s.activeViewId]?.length ?? 0,
  );
  const setCanvasToolMode = useWorkspaceStore((s) => s.setCanvasToolMode);
  const setFreehandColor = useWorkspaceStore((s) => s.setFreehandColor);
  const setFreehandStrokeWidth = useWorkspaceStore((s) => s.setFreehandStrokeWidth);
  const sequenceParticipantPickerOpen = useWorkspaceStore((s) => s.sequenceParticipantPickerOpen);
  const setSequenceParticipantPickerOpen = useWorkspaceStore(
    (s) => s.setSequenceParticipantPickerOpen,
  );
  const triggerSequenceQuickStep = useWorkspaceStore((s) => s.triggerSequenceQuickStep);
  const undoFreehandStroke = useWorkspaceStore((s) => s.undoFreehandStroke);
  const clearFreehandStrokes = useWorkspaceStore((s) => s.clearFreehandStrokes);
  const drawerOpen = useWorkspaceStore((s) => s.drawerOpen);
  const drawerHeight = useWorkspaceStore((s) => s.drawerHeight);
  const routerOptions = useWorkspaceStore((s) => s.routerOptions);
  const history = useWorkspaceStore((s) => s.history);

  const setActiveView = useWorkspaceStore((s) => s.setActiveView);
  const createView = useWorkspaceStore((s) => s.createView);
  const deleteView = useWorkspaceStore((s) => s.deleteView);
  const createFlow = useWorkspaceStore((s) => s.createFlow);
  const deleteFlow = useWorkspaceStore((s) => s.deleteFlow);
  const pickAndOpenLocalWorkspace = useWorkspaceStore((s) => s.pickAndOpenLocalWorkspace);
  const nativeRootDir = useWorkspaceStore((s) => s.nativeRootDir);
  const setViewport = useWorkspaceStore((s) => s.setViewport);
  const toggleChannel = useWorkspaceStore((s) => s.toggleChannel);
  const toggleConsolidateEdges = useWorkspaceStore((s) => s.toggleConsolidateEdges);
  const setActiveFlow = useWorkspaceStore((s) => s.setActiveFlow);
  const setActiveFlowStepOrder = useWorkspaceStore((s) => s.setActiveFlowStepOrder);
  const stepActiveFlow = useWorkspaceStore((s) => s.stepActiveFlow);
  const toggleTheme = useWorkspaceStore((s) => s.toggleTheme);
  const toggleStyleMode = useWorkspaceStore((s) => s.toggleStyleMode);
  const setStyleMode = useWorkspaceStore((s) => s.setStyleMode);
  const updateViewStyle = useWorkspaceStore((s) => s.updateViewStyle);
  const toggleZenMode = useWorkspaceStore((s) => s.toggleZenMode);
  const goHome = useWorkspaceStore((s) => s.goHome);
  const openCommandPalette = useWorkspaceStore((s) => s.openCommandPalette);
  const openExportModal = useWorkspaceStore((s) => s.openExportModal);
  const showExportToast = useWorkspaceStore((s) => s.showExportToast);
  const sequenceShowDomainLanes = useWorkspaceStore((s) => s.sequenceShowDomainLanes);
  const activeViewFreehandStrokesRaw = useWorkspaceStore(
    (s) => s.freehandStrokesByView[s.activeViewId],
  );
  const activeViewFreehandStrokes = useMemo(
    () => activeViewFreehandStrokesRaw ?? [],
    [activeViewFreehandStrokesRaw],
  );
  const visualDiffActive = useWorkspaceStore((s) => s.visualDiff.active);
  const openVisualDiff = useWorkspaceStore((s) => s.openVisualDiff);
  const closeVisualDiff = useWorkspaceStore((s) => s.closeVisualDiff);
  const undo = useWorkspaceStore((s) => s.undo);
  const redo = useWorkspaceStore((s) => s.redo);
  const updateActiveView = useWorkspaceStore((s) => s.updateActiveView);
  const autoLayoutActiveView = useWorkspaceStore((s) => s.autoLayoutActiveView);

  const [viewMenuOpen, setViewMenuOpen] = useState(false);
  const [flowMenuOpen, setFlowMenuOpen] = useState(false);
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const [styleMenuOpen, setStyleMenuOpen] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [newViewName, setNewViewName] = useState('');
  const [newViewTemplate, setNewViewTemplate] = useState<
    'architecture' | 'er_relational' | 'er_cache' | 'er_event' | 'er_lineage' | 'flow'
  >('architecture');
  const [newFlowName, setNewFlowName] = useState('');
  const [newFlowCrit, setNewFlowCrit] = useState<'P0' | 'P1' | 'P2'>('P1');
  const [pendingDeleteFlowId, setPendingDeleteFlowId] = useState<string | null>(null);
  const [pendingDeleteViewId, setPendingDeleteViewId] = useState<string | null>(null);
  const menuContainerRef = useRef<HTMLDivElement | null>(null);
  const filterDockRef = useRef<HTMLDivElement | null>(null);

  const dropdownOpenRef = useRef(false);
  dropdownOpenRef.current =
    viewMenuOpen || flowMenuOpen || exportMenuOpen || styleMenuOpen || moreMenuOpen;

  // 菜单收起后清除「待确认删除」状态，避免下次打开菜单时误触确认
  useEffect(() => {
    if (!viewMenuOpen) setPendingDeleteViewId(null);
    if (!flowMenuOpen) setPendingDeleteFlowId(null);
  }, [viewMenuOpen, flowMenuOpen]);

  useEffect(() => {
    const onPointerDown = (e: PointerEvent): void => {
      if (!(e.target instanceof Node)) return;
      const insideHeader =
        menuContainerRef.current !== null && menuContainerRef.current.contains(e.target);
      const insideFilterDock =
        filterDockRef.current !== null && filterDockRef.current.contains(e.target);
      if (!insideHeader && !insideFilterDock) {
        setViewMenuOpen(false);
        setFlowMenuOpen(false);
        setExportMenuOpen(false);
        setStyleMenuOpen(false);
        setMoreMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent): void => {
      // 组词中的 Esc 用于取消候选词，不能顺带收起菜单或清空画布选中态
      if (isImeComposing(e)) return;
      if (e.key === 'Escape' && dropdownOpenRef.current) {
        // 捕获阶段优先拦截：若顶栏/底栏菜单展开，仅收起当前菜单并阻止本次 Esc 穿透清空画布选中态或 Zen 模式
        e.preventDefault();
        e.stopPropagation();
        setViewMenuOpen(false);
        setFlowMenuOpen(false);
        setExportMenuOpen(false);
        setStyleMenuOpen(false);
        setMoreMenuOpen(false);
      }
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, []);

  const activeView = workspace.views[activeViewId];
  const zoomPercent = Math.round(activeViewportZoom * 100);

  const isConsolidated =
    consolidateEdgesOverride ?? (activeView?.consolidateEdges !== false);

  // 构建完整三级面包屑路径（如 L1 系统上下文 / Domain 3 / Order Service）
  const breadcrumbs = useMemo(
    () => buildViewBreadcrumbs(workspace.model, workspace.views, activeView),
    [activeView, workspace.model, workspace.views],
  );

  // 按 category 分组业务链路
  const groupedFlows = useMemo(() => {
    const map = new Map<string, Flow[]>();
    for (const flow of Object.values(workspace.model.flows)) {
      const cat = flow.category ?? tr('其他链路', 'Other Flows');
      const list = map.get(cat);
      if (list === undefined) {
        map.set(cat, [flow]);
      } else {
        list.push(flow);
      }
    }
    return Array.from(map.entries());
  }, [tr, workspace.model.flows]);

  const isStandaloneSequenceView = activeView?.kind === 'flow';
  const isTransientSequencePreview =
    !isStandaloneSequenceView && sequencePreviewMode && activeFlowId !== null;
  const isSequenceMode = isStandaloneSequenceView || isTransientSequencePreview;

  // 快捷导出共用的所见即所得参数（同步当前通道过滤、边折叠、Flow 高亮、环境覆写、手绘风与时序泳道）
  const buildQuickSvgOptions = useCallback((): SvgExportOptions => {
    const opts: SvgExportOptions = {
      routerOptions,
      background: 'solid',
      includeGrid: false,
      includeFooter: false,
      styleMode,
      includeDomainLanes: sequenceShowDomainLanes,
      filterOptions: {
        enabledChannels,
        ...(consolidateEdgesOverride !== null
          ? { consolidateEdgesOverride }
          : {}),
        ...(!isSequenceMode && activeFlowId !== null
          ? {
              activeFlowId,
              ...(activeFlowStepOrder !== null ? { activeFlowStepOrder } : {}),
            }
          : {}),
      },
    };
    if (activeEnvOverlayId !== null) {
      opts.activeEnvOverlayId = activeEnvOverlayId;
    }
    if (isTransientSequencePreview && activeFlowId !== null) {
      opts.sequenceFlowId = activeFlowId;
    }
    if (!isSequenceMode && activeViewFreehandStrokes.length > 0) {
      opts.freehandStrokes = activeViewFreehandStrokes;
    }
    return opts;
  }, [
    activeEnvOverlayId,
    activeFlowId,
    activeFlowStepOrder,
    activeViewFreehandStrokes,
    consolidateEdgesOverride,
    enabledChannels,
    isSequenceMode,
    isTransientSequencePreview,
    routerOptions,
    sequenceShowDomainLanes,
    styleMode,
  ]);

  const emitExportToast = useCallback(
    (result: ExportOperationResult) => {
      if (result.cancelled === true) return;
      showExportToast({
        type: result.ok ? 'ok' : 'err',
        message: result.message,
        ...(result.savedPath !== undefined ? { savedPath: result.savedPath } : {}),
      });
    },
    [showExportToast],
  );

  const handleQuickCopyPng = useCallback(async (): Promise<void> => {
    const res = await copyViewPngToClipboard(
      workspace,
      activeViewId,
      theme,
      2,
      buildQuickSvgOptions(),
    );
    emitExportToast(res);
  }, [activeViewId, buildQuickSvgOptions, emitExportToast, theme, workspace]);

  // 全局快捷复制当前画布高清 PNG（Ctrl/Cmd + Shift + C，输入框内自动静音）
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      const targetEl = e.target instanceof HTMLElement ? e.target : null;
      // 输入法组词中的组合键不触发全局快捷复制
      if (isImeComposing(e)) return;
      if (
        shouldSilenceGlobalShortcut(
          targetEl !== null
            ? {
                tagName: targetEl.tagName,
                isContentEditable: targetEl.isContentEditable,
                // 显式判空 + Element 检查，避免 undefined !== null 恒为 true
                insideContentEditable:
                  targetEl instanceof Element &&
                  targetEl.closest('[contenteditable="true"]') !== null,
              }
            : null,
        )
      ) {
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'c') {
        e.preventDefault();
        void handleQuickCopyPng();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleQuickCopyPng]);

  const activeFlow = activeFlowId !== null ? workspace.model.flows[activeFlowId] : undefined;
  const effectiveSequenceFlow =
    activeFlow ??
    (activeView?.defaultFlowId !== undefined
      ? workspace.model.flows[activeView.defaultFlowId]
      : undefined) ??
    Object.values(workspace.model.flows)[0];
  const displayFlow = isSequenceMode ? effectiveSequenceFlow : activeFlow;
  const activeFlowOrders = useMemo(() => {
    if (displayFlow === undefined) return [];
    return Array.from(new Set(displayFlow.steps.map((s) => s.order))).sort((a, b) => a - b);
  }, [displayFlow]);

  const activeStepNotes = useMemo(() => {
    if (activeFlow === undefined || activeFlowStepOrder === null) return [];
    return activeFlow.steps
      .filter((s) => s.order === activeFlowStepOrder)
      .map((s) => {
        const parts: string[] = [];
        if (s.loop !== undefined) {
          parts.push(
            `[${s.loop.kind}${s.loop.over !== undefined ? `: ${s.loop.over}` : ''}${s.loop.maxAttempts !== undefined ? ` ×${s.loop.maxAttempts}` : ''}]`,
          );
        }
        if (s.condition !== undefined && s.condition !== '') {
          parts.push(`if (${s.condition})`);
        }
        if (s.memberId !== undefined && s.memberId !== '') {
          parts.push(`@${s.memberId}`);
        }
        if (s.note !== undefined && s.note !== '') {
          parts.push(s.note);
        }
        if (s.payloadSummary !== undefined && s.payloadSummary !== '') {
          parts.push(`(${s.payloadSummary})`);
        }
        return parts.join(' ');
      })
      .filter((n) => n !== '');
  }, [activeFlow, activeFlowStepOrder]);

  const availableOverlays = useMemo(
    () =>
      Object.values(workspace.model.overlays ?? {}).sort((a, b) =>
        a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
      ),
    [workspace.model.overlays],
  );

  const isDark = theme === 'dark';
  const capsuleClass = isDark
    ? 'bg-[#111827]/85 border-[#1F2937] text-slate-200 shadow-lg shadow-black/30'
    : 'bg-white/90 border-slate-200 text-slate-800 shadow-md shadow-slate-900/5';
  const subtleBtnClass = isDark
    ? 'text-slate-400 hover:text-slate-100 hover:bg-slate-800/80'
    : 'text-slate-500 hover:text-slate-900 hover:bg-slate-100';
  const dividerClass = isDark ? 'bg-slate-800' : 'bg-slate-200';
  const dropdownClass = isDark
    ? 'bg-[#111827] border-[#1F2937] text-slate-200 shadow-2xl shadow-black/55'
    : 'bg-white border-slate-200 text-slate-800 shadow-[0_12px_32px_rgba(15,23,42,0.14)]';

  const stepZoom = (factor: number): void => {
    const store = useWorkspaceStore.getState();
    const vpKey =
      activeView?.kind !== 'flow' && sequencePreviewMode && activeFlowId !== null
        ? `__seq_${activeFlowId}`
        : activeViewId;
    const viewport = store.viewports[vpKey] ?? { x: 100, y: 80, zoom: 1 };
    const targetZoom = Math.max(
      0.25,
      Math.min(2.5, Math.round(viewport.zoom * factor * 100) / 100),
    );
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
    const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
    const cx = vw / 2;
    const cy = vh / 2;
    const worldX = (cx - viewport.x) / viewport.zoom;
    const worldY = (cy - viewport.y) / viewport.zoom;
    setViewport(vpKey, {
      x: Math.round(cx - worldX * targetZoom),
      y: Math.round(cy - worldY * targetZoom),
      zoom: targetZoom,
    });
  };

  const isDesktop = isTauriDesktopRuntime();

  if (zenMode) {
    return (
      <>
        {isDesktop && (
          <div
            data-tauri-drag-region
            onMouseDown={handleNativeWindowDragMouseDown}
            onDoubleClick={handleNativeWindowDragDoubleClick}
            className="fixed inset-x-0 top-0 z-20 h-3"
          />
        )}
        <div className="pointer-events-none fixed inset-x-0 top-3 z-30 flex items-center justify-end gap-1.5 px-4">
          <button
            type="button"
            onClick={toggleZenMode}
            className={`pointer-events-auto flex h-8 items-center gap-1.5 rounded-full border px-3 font-mono text-xs backdrop-blur-md transition opacity-45 hover:opacity-100 ${capsuleClass}`}
            title={tr('退出 Zen 模式 (Z / Esc)', 'Exit Zen Mode (Z / Esc)')}
          >
            <Minimize2 className="h-3.5 w-3.5" />
            <span>{tr('Zen · 按 Z 退出', 'Zen · Press Z to exit')}</span>
          </button>
          {isDesktop && (
            <div
              className={`pointer-events-auto flex h-8 items-center rounded-full border px-1 backdrop-blur-md transition opacity-45 hover:opacity-100 ${capsuleClass}`}
            >
              <WindowControls theme={theme} variant="capsule" withDivider={false} />
            </div>
          )}
        </div>
      </>
    );
  }

  const headerBarClass = isDark
    ? 'border-[#1F2937] bg-[#0D131F]/92 text-slate-200'
    : 'border-slate-200/90 bg-white/92 text-slate-800';
  const railEdgeBorder = isDark ? 'border-[#1F2937]' : 'border-slate-200/90';
  const segmentTrackClass = isDark
    ? 'border-white/[0.06] bg-white/[0.035]'
    : 'border-slate-200/80 bg-slate-100/80';

  const renderFlowDropdown = (direction: 'down' | 'up'): React.ReactNode => {
    if (!flowMenuOpen) return null;
    const posClass = direction === 'up' ? 'left-0 bottom-12' : 'left-0 top-[42px]';
    return (
      <div
        data-testid={isSequenceMode ? 'seq-flow-dropdown-menu' : 'flow-lens-dropdown-menu'}
        className={`absolute ${posClass} z-50 w-72 rounded-xl border p-1.5 ${dropdownClass}`}
      >
        <div className="flex items-center justify-between px-2 py-1">
          <span className="font-mono text-[10px] uppercase tracking-wider opacity-50">
            Business Flows
          </span>
          {activeFlow !== undefined && (
            <button
              type="button"
              onClick={() => {
                setActiveFlow(null);
                setFlowMenuOpen(false);
              }}
              className="font-mono text-[10px] text-sky-400 hover:underline"
            >
              {tr('重置全图', 'Reset View')}
            </button>
          )}
        </div>

        {groupedFlows.map(([category, flows]) => (
          <div key={category} className="mt-1">
            <div className="px-2 py-0.5 text-[10px] font-medium opacity-50">
              {category}
            </div>
            {flows.map((flow) => {
              const isActive = flow.id === displayFlow?.id;
              return (
                <div
                  key={flow.id}
                  className={`mt-0.5 flex items-center justify-between rounded-lg px-2 py-1 text-xs transition ${
                    isActive
                      ? 'bg-sky-500/15 text-sky-400 font-medium'
                      : subtleBtnClass
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => {
                      if (isSequenceMode) {
                        setActiveFlow(flow.id);
                        if (isStandaloneSequenceView) {
                          updateActiveView(
                            (prev) => ({ ...prev, defaultFlowId: flow.id }),
                            tr('切换时序视图默认链路', 'Switch default sequence flow'),
                          );
                        }
                      } else {
                        setActiveFlow(isActive ? null : flow.id);
                      }
                      setFlowMenuOpen(false);
                    }}
                    className="flex min-w-0 flex-1 items-center justify-between text-left"
                  >
                    <span className="truncate">{flow.name}</span>
                    {flow.criticality !== undefined && (
                      <span
                        className={`ml-2 shrink-0 rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold ${
                          flow.criticality === 'P0'
                            ? 'bg-rose-500/15 text-rose-400'
                            : 'bg-amber-500/15 text-amber-400'
                        }`}
                      >
                        {flow.criticality}
                      </span>
                    )}
                  </button>
                  {pendingDeleteFlowId === flow.id ? (
                    <div className="ml-1 flex shrink-0 items-center gap-1 rounded-md bg-rose-500/10 px-1 py-0.5">
                      <span className="text-[9px] font-medium text-rose-300">
                        {tr('删除后不可撤销', 'Irreversible')}
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          deleteFlow(flow.id);
                          setPendingDeleteFlowId(null);
                          setFlowMenuOpen(false);
                        }}
                        className="rounded bg-rose-500/25 px-1 py-0.5 text-[9px] font-semibold text-rose-200 hover:bg-rose-500/35"
                      >
                        {tr('确认删除', 'Delete')}
                      </button>
                      <button
                        type="button"
                        onClick={() => setPendingDeleteFlowId(null)}
                        className="rounded px-1 py-0.5 text-[9px] text-slate-400 hover:bg-white/10"
                      >
                        {tr('取消', 'Cancel')}
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setPendingDeleteFlowId(flow.id)}
                      className="ml-1 rounded p-1 opacity-45 hover:bg-rose-500/15 hover:text-rose-400 hover:opacity-100"
                      title={tr(
                        `删除链路 ${flow.name}（需二次确认，删除后不可撤销）`,
                        `Delete flow ${flow.name} (irreversible, confirmation required)`,
                      )}
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        ))}

        {/* 内联新建业务链路 */}
        <div className={`mt-2 flex items-center gap-1 border-t pt-2 ${isDark ? 'border-slate-800' : 'border-slate-200'}`}>
          <input
            type="text"
            value={newFlowName}
            onChange={(e) => setNewFlowName(e.target.value)}
            onKeyDown={(e) => {
              if (isImeComposing(e)) return;
              if (e.key === 'Enter' && newFlowName.trim() !== '') {
                e.preventDefault();
                createFlow({
                  name: newFlowName.trim(),
                  category: tr('自定义链路', 'Custom Flows'),
                  criticality: newFlowCrit,
                });
                setFlowEditorOpen(true);
                setNewFlowName('');
                setFlowMenuOpen(false);
              }
            }}
            placeholder={tr('新建业务链路名称…', 'New business flow name…')}
            className={`min-w-0 flex-1 rounded border px-2 py-1 text-[11px] outline-none ${
              isDark
                ? 'border-slate-700 bg-[#0B0F17] text-slate-100'
                : 'border-slate-300 bg-slate-50 text-slate-900'
            }`}
          />
          <select
            value={newFlowCrit}
            onChange={(e) => {
              const v = e.target.value;
              if (v === 'P0' || v === 'P1' || v === 'P2') setNewFlowCrit(v);
            }}
            className={`rounded border px-1.5 py-1 font-mono text-[10px] outline-none ${
              isDark
                ? 'border-slate-700 bg-[#0B0F17] text-slate-200'
                : 'border-slate-300 bg-slate-50 text-slate-800'
            }`}
          >
            <option value="P0">P0</option>
            <option value="P1">P1</option>
            <option value="P2">P2</option>
          </select>
          <button
            type="button"
            disabled={newFlowName.trim() === ''}
            onClick={() => {
              if (newFlowName.trim() === '') return;
              createFlow({
                name: newFlowName.trim(),
                category: tr('自定义链路', 'Custom Flows'),
                criticality: newFlowCrit,
              });
              setFlowEditorOpen(true);
              setNewFlowName('');
              setFlowMenuOpen(false);
            }}
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded border border-sky-500/40 bg-sky-500/15 text-sky-400 hover:bg-sky-500/25 disabled:cursor-not-allowed disabled:opacity-40"
            title={tr('新建业务链路并打开编排面板', 'Create flow & open step editor')}
          >
            <Plus className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
    );
  };

  return (
    <>
      {/* 顶部 40px 极薄统一顶栏（与主页顶栏及左侧 44px 导航栏几何对齐，桌面端空白区直接拖窗/双击最大化，Zen 模式自动隐藏） */}
      <header
        ref={menuContainerRef}
        data-testid="workspace-topbar"
        data-tauri-drag-region
        onMouseDown={handleNativeWindowDragMouseDown}
        onDoubleClick={handleNativeWindowDragDoubleClick}
        className={`fixed inset-x-0 top-0 z-40 grid h-10 select-none grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2 border-b backdrop-blur-md ${headerBarClass}`}
      >
        {/* 左侧：44px 主页槽位（竖线贯通下方左栏）+ 工作区名 + 环境 Overlay + 面包屑视图切换 */}
        <div className="flex h-full w-full min-w-0 items-center justify-self-start">
          <div
            className={`flex h-full w-[44px] shrink-0 items-center justify-center border-r ${railEdgeBorder}`}
          >
            <button
              type="button"
              onClick={goHome}
              className={`flex h-7 w-7 items-center justify-center rounded-md transition ${subtleBtnClass}`}
              title={tr('返回项目主页 (Projects Hub)', 'Back to Projects Hub')}
            >
              <Home className="h-4 w-4" />
            </button>
          </div>

          <div className="relative flex h-full min-w-0 flex-1 items-center pl-2.5 pr-1">
            <div
              data-testid="topbar-left-capsule"
              className="flex h-7 min-w-0 max-w-full items-center gap-1.5 overflow-hidden whitespace-nowrap"
            >
              {(() => {
                const returnTargetView =
                  isTransientSequencePreview
                    ? activeView
                    : lastArchViewIdBeforeSequence !== null
                      ? workspace.views[lastArchViewIdBeforeSequence]
                      : undefined;
                if (!isSequenceMode || returnTargetView === undefined || returnTargetView.kind === 'flow') {
                  return null;
                }
                return (
                  <>
                    <button
                      type="button"
                      data-testid="exit-sequence-preview-btn"
                      onClick={returnFromSequenceView}
                      className="inline-flex h-6 shrink-0 items-center gap-1 rounded-md bg-sky-500/15 px-2 text-[11px] font-medium leading-none text-sky-400 transition hover:bg-sky-500/25"
                      title={
                        returnTargetView.kind === 'er'
                          ? tr(`返回数据视图：${returnTargetView.name}`, `Back to Data View: ${returnTargetView.name}`)
                          : tr(`返回架构图：${returnTargetView.name}`, `Back to Diagram: ${returnTargetView.name}`)
                      }
                    >
                      <ArrowLeft className="h-3.5 w-3.5 shrink-0" />
                      <span className="leading-none">
                        {returnTargetView.kind === 'er'
                          ? tr('返回数据视图', 'Back to Data')
                          : tr('返回架构图', 'Back to Diagram')}
                      </span>
                    </button>
                    <span className={`mx-0.5 hidden h-3.5 w-px shrink-0 lg:inline-block ${dividerClass}`} />
                  </>
                );
              })()}
              <Layers
                className={`h-3.5 w-3.5 shrink-0 text-sky-400 ${
                  isTransientSequencePreview ? 'hidden lg:inline-block' : ''
                }`}
              />
              <span
                className="hidden max-w-[160px] truncate text-xs font-semibold tracking-tight lg:inline"
                title={workspace.config.name}
              >
                {workspace.config.name}
              </span>
              {availableOverlays.length > 0 && (
                <>
                  <span
                    className={`mx-0.5 hidden h-3.5 w-px shrink-0 lg:inline-block ${dividerClass}`}
                  />
                  <select
                    value={activeEnvOverlayId ?? ''}
                    onChange={(e) => {
                      if (e.target.value === '__manage__') {
                        openOverlayManager();
                        return;
                      }
                      setActiveEnvOverlay(e.target.value === '' ? null : e.target.value);
                    }}
                    className={`shrink-0 rounded-md border px-1.5 py-0.5 font-mono text-[10.5px] outline-none ${
                      activeEnvOverlayId !== null
                        ? 'border-violet-500/50 bg-violet-500/15 text-violet-300'
                        : isDark
                          ? 'border-slate-700 bg-slate-900/70 text-slate-300'
                          : 'border-slate-200 bg-white text-slate-700'
                    }`}
                    title={tr(
                      '切换环境/部署叠加层（纯瞬态视图预览，绝不脏改基础模型）',
                      'Switch environment overlay (transient preview, never mutates base model)',
                    )}
                  >
                    <option value="">{tr('Env: 基础模型', 'Env: Base')}</option>
                    {availableOverlays.map((ov) => (
                      <option key={ov.id} value={ov.id}>
                        Env: {ov.name}
                      </option>
                    ))}
                    <option value="__manage__">{tr('⚙ 管理叠加层…', '⚙ Manage Overlays…')}</option>
                  </select>
                </>
              )}
              <span
                className={`mx-0.5 hidden h-3.5 w-px shrink-0 lg:inline-block ${dividerClass}`}
              />

              <nav
                className={`min-w-0 items-center gap-0.5 whitespace-nowrap text-xs ${
                  isTransientSequencePreview ? 'hidden lg:flex' : 'flex'
                }`}
                aria-label="Breadcrumb"
              >
                {breadcrumbs.map((crumb, idx) => {
                  const isLast = idx === breadcrumbs.length - 1;
                  return (
                    <div
                      key={crumb.id}
                      className="flex min-w-0 items-center gap-0.5"
                    >
                      {idx > 0 && (
                        <ChevronRight className="h-3 w-3 shrink-0 opacity-45" />
                      )}
                      {isLast ? (
                        <button
                          type="button"
                          onClick={() => {
                            setViewMenuOpen((v) => !v);
                            setFlowMenuOpen(false);
                            setExportMenuOpen(false);
                          }}
                          title={crumb.name}
                          className={`flex h-7 min-w-0 items-center gap-1 whitespace-nowrap rounded-md px-1.5 font-medium transition ${subtleBtnClass}`}
                        >
                          <span className="max-w-[180px] truncate">
                            {crumb.name}
                          </span>
                          <ChevronDown className="h-3 w-3 shrink-0 opacity-70" />
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setActiveView(crumb.id)}
                          title={crumb.name}
                          className={`h-7 max-w-[120px] truncate whitespace-nowrap rounded-md px-1.5 transition ${subtleBtnClass}`}
                        >
                          {crumb.name}
                        </button>
                      )}
                    </div>
                  );
                })}
              </nav>
            </div>

            {viewMenuOpen && (
              <div
                className={`absolute left-2.5 top-[42px] z-50 w-72 rounded-xl border p-2 ${dropdownClass}`}
              >
                {isTauriDesktopRuntime() && (
                  <div className={`mb-2 border-b pb-2 ${isDark ? 'border-slate-800' : 'border-slate-200'}`}>
                    <button
                      type="button"
                      onClick={() => {
                        setViewMenuOpen(false);
                        void pickAndOpenLocalWorkspace();
                      }}
                      className="flex w-full items-center gap-2 rounded-lg bg-sky-500/15 px-2.5 py-1.5 text-left font-mono text-[11px] font-medium text-sky-400 transition hover:bg-sky-500/25"
                    >
                      <FolderOpen className="h-3.5 w-3.5 shrink-0" />
                      <span>{tr('打开本地仓库目录 (.arch/)', 'Open Local Repo (.arch/)')}</span>
                    </button>
                    {nativeRootDir !== null && (
                      <div className="mt-1 truncate px-1 font-mono text-[9.5px] opacity-55" title={nativeRootDir}>
                        {nativeRootDir}
                      </div>
                    )}
                  </div>
                )}

                <div className="px-2 py-1 font-mono text-[10px] uppercase tracking-wider opacity-50">
                  Views ({Object.keys(workspace.views).length})
                </div>
                <div className="space-y-0.5">
                  {Object.values(workspace.views).map((v) => {
                    const active = v.id === activeViewId;
                    const canDelete = Object.keys(workspace.views).length > 1;
                    const liveName = resolveViewDisplayName(workspace.model, v);
                    return (
                      <div
                        key={v.id}
                        className={`flex items-center justify-between rounded-lg px-2 py-1 text-xs transition ${
                          active
                            ? 'bg-sky-500/15 text-sky-400 font-medium'
                            : subtleBtnClass
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => {
                            setActiveView(v.id);
                            setViewMenuOpen(false);
                          }}
                          className="flex min-w-0 flex-1 items-center justify-between gap-2 text-left"
                        >
                          <span className="truncate">{liveName}</span>
                          <span className="shrink-0 rounded bg-slate-500/15 px-1.5 py-0.5 font-mono text-[9.5px] uppercase opacity-75">
                            {v.kind === 'er'
                              ? resolveDataModelKind(workspace.model, v) === 'cache'
                                ? 'CACHE'
                                : resolveDataModelKind(workspace.model, v) === 'event'
                                  ? 'EVENT'
                                  : resolveDataModelKind(workspace.model, v) === 'lineage'
                                    ? 'LINEAGE'
                                    : 'ER'
                              : v.kind === 'flow'
                                ? 'SEQ'
                                : resolveArchitectureViewLevel(workspace.model, v).toUpperCase()}
                          </span>
                        </button>
                        {canDelete && (
                          <>
                            {pendingDeleteViewId === v.id ? (
                              <div className="ml-1 flex shrink-0 items-center gap-1 rounded-md bg-rose-500/10 px-1 py-0.5">
                                <span className="text-[9px] font-medium text-rose-300">
                                  {tr('删除后不可撤销', 'Irreversible')}
                                </span>
                                <button
                                  type="button"
                                  onClick={() => {
                                    deleteView(v.id);
                                    setPendingDeleteViewId(null);
                                    setViewMenuOpen(false);
                                  }}
                                  className="rounded bg-rose-500/25 px-1 py-0.5 text-[9px] font-semibold text-rose-200 hover:bg-rose-500/35"
                                >
                                  {tr('确认删除', 'Delete')}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setPendingDeleteViewId(null)}
                                  className="rounded px-1 py-0.5 text-[9px] text-slate-400 hover:bg-white/10"
                                >
                                  {tr('取消', 'Cancel')}
                                </button>
                              </div>
                            ) : (
                              <button
                                type="button"
                                onClick={() => setPendingDeleteViewId(v.id)}
                                className="ml-1 rounded p-1 opacity-45 hover:bg-rose-500/15 hover:text-rose-400 hover:opacity-100"
                                title={tr(
                                  `删除视图 ${liveName}（需二次确认，删除后不可撤销）`,
                                  `Delete view ${liveName} (irreversible, confirmation required)`,
                                )}
                              >
                                <Trash2 className="h-3 w-3" />
                              </button>
                            )}
                          </>
                        )}
                      </div>
                    );
                  })}
                </div>

                {/* 内联新建视图（与左侧视图树对齐：支持 Enter 提交 + 自动挂载匹配实体） */}
                <div className={`mt-2 flex items-center gap-1 border-t pt-2 ${isDark ? 'border-slate-800' : 'border-slate-200'}`}>
                  <input
                    type="text"
                    value={newViewName}
                    onChange={(e) => setNewViewName(e.target.value)}
                    onKeyDown={(e) => {
                      if (isImeComposing(e)) return;
                      if (e.key === 'Enter' && newViewName.trim() !== '') {
                        e.preventDefault();
                        const opts: {
                          name: string;
                          kind: ViewKind;
                          dataModelKind?: DataModelKind;
                          autoPopulate?: boolean;
                        } = {
                          name: newViewName.trim(),
                          kind:
                            newViewTemplate === 'architecture'
                              ? 'architecture'
                              : newViewTemplate === 'flow'
                                ? 'flow'
                                : 'er',
                          autoPopulate: true,
                        };
                        if (newViewTemplate === 'er_relational') opts.dataModelKind = 'relational';
                        else if (newViewTemplate === 'er_cache') opts.dataModelKind = 'cache';
                        else if (newViewTemplate === 'er_event') opts.dataModelKind = 'event';
                        else if (newViewTemplate === 'er_lineage') opts.dataModelKind = 'lineage';
                        createView(opts);
                        setNewViewName('');
                        setViewMenuOpen(false);
                      }
                    }}
                    placeholder={tr('新建视图名称…', 'New view name…')}
                    className={`min-w-0 flex-1 rounded border px-2 py-1 text-[11px] outline-none ${
                      isDark
                        ? 'border-slate-700 bg-[#0B0F17] text-slate-100'
                        : 'border-slate-300 bg-slate-50 text-slate-900'
                    }`}
                  />
                  <select
                    value={newViewTemplate}
                    onChange={(e) => {
                      const k = e.target.value as
                        | 'architecture'
                        | 'er_relational'
                        | 'er_cache'
                        | 'er_event'
                        | 'er_lineage'
                        | 'flow';
                      setNewViewTemplate(k);
                    }}
                    className={`rounded border px-1.5 py-1 font-mono text-[10px] outline-none ${
                      isDark
                        ? 'border-slate-700 bg-[#0B0F17] text-slate-200'
                        : 'border-slate-300 bg-slate-50 text-slate-800'
                    }`}
                  >
                    <option value="architecture">Arch</option>
                    <option value="er_relational">{tr('ER 表', 'ER')}</option>
                    <option value="er_cache">Cache</option>
                    <option value="er_event">Event</option>
                    <option value="er_lineage">Lineage</option>
                    <option value="flow">Seq</option>
                  </select>
                  <button
                    type="button"
                    disabled={newViewName.trim() === ''}
                    onClick={() => {
                      if (newViewName.trim() === '') return;
                      const opts: {
                        name: string;
                        kind: ViewKind;
                        dataModelKind?: DataModelKind;
                        autoPopulate?: boolean;
                      } = {
                        name: newViewName.trim(),
                        kind:
                          newViewTemplate === 'architecture'
                            ? 'architecture'
                            : newViewTemplate === 'flow'
                              ? 'flow'
                              : 'er',
                        autoPopulate: true,
                      };
                      if (newViewTemplate === 'er_relational') opts.dataModelKind = 'relational';
                      else if (newViewTemplate === 'er_cache') opts.dataModelKind = 'cache';
                      else if (newViewTemplate === 'er_event') opts.dataModelKind = 'event';
                      else if (newViewTemplate === 'er_lineage') opts.dataModelKind = 'lineage';
                      createView(opts);
                      setNewViewName('');
                      setViewMenuOpen(false);
                    }}
                    className="flex h-7 w-7 shrink-0 items-center justify-center rounded border border-sky-500/40 bg-sky-500/15 text-sky-400 hover:bg-sky-500/25 disabled:cursor-not-allowed disabled:opacity-40"
                    title={tr('创建新视图', 'Create new view')}
                  >
                    <Plus className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* 中央：常规画布模式为「选择 · 推演连线 · 自由落绘」；时序模式为同款「参与者 · 消息 · 编排 · 保存」创作胶囊 */}
        <div
          data-testid="topbar-center-capsule"
          className="relative flex h-full shrink-0 items-center justify-self-center gap-1 whitespace-nowrap"
        >
          {isSequenceMode ? (
            <div
              data-testid="sequence-mode-bar"
              className={`inline-flex h-8 shrink-0 items-center gap-0.5 whitespace-nowrap rounded-full border p-0.5 font-sans text-[11.5px] ${
                isDark
                  ? 'border-white/[0.08] bg-white/[0.035] shadow-[inset_0_1px_0_rgba(255,255,255,0.04)]'
                  : 'border-slate-200/90 bg-slate-100/85 shadow-[inset_0_1px_2px_rgba(15,23,42,0.04)]'
              }`}
            >
              <button
                type="button"
                data-testid="seq-add-participant-btn"
                onClick={() =>
                  setSequenceParticipantPickerOpen(!sequenceParticipantPickerOpen)
                }
                className={`inline-flex h-[26px] shrink-0 items-center justify-center gap-1.5 rounded-full px-2.5 font-medium leading-none transition md:px-3 ${
                  sequenceParticipantPickerOpen
                    ? 'bg-violet-600 bg-gradient-to-r from-violet-600 to-indigo-500 text-white shadow-sm shadow-indigo-600/35'
                    : isDark
                      ? 'text-slate-300 hover:bg-white/[0.07] hover:text-slate-100'
                      : 'text-slate-700 hover:bg-white/80 hover:text-slate-900'
                }`}
                style={
                  sequenceParticipantPickerOpen
                    ? { backgroundImage: 'linear-gradient(90deg, #7C3AED 0%, #6366F1 100%)' }
                    : undefined
                }
                title={tr('向当前时序图添加参与者生命线', 'Add participant lifeline to sequence diagram')}
                aria-label={tr('添加参与者', 'Add Participant')}
              >
                <UserPlus
                  className={`h-3.5 w-3.5 shrink-0 ${
                    sequenceParticipantPickerOpen ? 'text-white' : 'text-sky-400'
                  }`}
                />
                <span className="hidden md:inline">{tr('参与者', 'Lifeline')}</span>
              </button>

              <button
                type="button"
                data-testid="seq-quick-add-step-btn"
                onClick={triggerSequenceQuickStep}
                className={`inline-flex h-[26px] shrink-0 items-center justify-center gap-1.5 rounded-full px-2.5 font-medium leading-none transition md:px-3 ${
                  isDark
                    ? 'text-slate-300 hover:bg-white/[0.07] hover:text-slate-100'
                    : 'text-slate-700 hover:bg-white/80 hover:text-slate-900'
                }`}
                title={tr('新增一条消息步骤（也可直接按住生命线拖拽连线）', 'Add a message step (or drag between lifelines)')}
                aria-label={tr('新增消息', 'Add Message')}
              >
                <Plus className="h-3.5 w-3.5 shrink-0 text-violet-400" />
                <span className="hidden md:inline">{tr('消息', 'Message')}</span>
              </button>

              {displayFlow !== undefined && (
                <button
                  type="button"
                  onClick={() => {
                    setActiveFlow(displayFlow.id);
                    setFlowEditorOpen(!flowEditorOpen);
                  }}
                  className={`inline-flex h-[26px] shrink-0 items-center justify-center gap-1.5 rounded-full px-2.5 font-medium leading-none transition md:px-3 ${
                    flowEditorOpen
                      ? 'bg-sky-500/20 text-sky-400'
                      : isDark
                        ? 'text-slate-300 hover:bg-white/[0.07] hover:text-slate-100'
                        : 'text-slate-700 hover:bg-white/80 hover:text-slate-900'
                  }`}
                  title={tr('打开或收起业务链路步骤编排面板', 'Toggle flow step editor panel')}
                  aria-label={tr('编排步骤', 'Edit Steps')}
                >
                  <Pencil className="h-3.5 w-3.5 shrink-0 opacity-80" />
                  <span className="hidden lg:inline">{tr('编排', 'Steps')}</span>
                </button>
              )}
            </div>
          ) : (
            <TopbarToolSwitcher
              mode={canvasToolMode}
              onChangeMode={setCanvasToolMode}
              theme={theme}
            />
          )}
        </div>

        {/* 右侧：Undo/Redo · Diff · Cmd+K · 工程/草图 · 导出 · 暗/亮 · Zen（< md 自动收折次要操作进 ··· 更多菜单，杜绝窄屏重叠） */}
        <div
          data-testid="topbar-right-capsule"
          className="flex h-full min-w-0 items-center justify-end justify-self-end gap-0.5 whitespace-nowrap pr-2.5"
        >
          {/* 窄屏（< 768px）溢出收折菜单：收纳 Undo/Redo、Diff、⌘K、风格与导出 */}
          <div className="relative md:hidden">
            <button
              type="button"
              data-testid="topbar-more-menu-btn"
              onClick={() => {
                setMoreMenuOpen((v) => !v);
                setViewMenuOpen(false);
                setFlowMenuOpen(false);
                setExportMenuOpen(false);
              }}
              className={`flex h-7 w-7 items-center justify-center rounded-md transition ${
                moreMenuOpen ? 'bg-sky-500/15 text-sky-400' : subtleBtnClass
              }`}
              title={tr('更多画布操作', 'More canvas actions')}
              aria-label={tr('更多画布操作', 'More canvas actions')}
            >
              <MoreHorizontal className="h-4 w-4" />
            </button>
            {moreMenuOpen && (
              <div
                className={`absolute right-0 top-[36px] z-50 w-52 rounded-xl border p-1.5 text-xs ${dropdownClass}`}
              >
                <button
                  type="button"
                  disabled={!history.canUndo}
                  onClick={() => {
                    undo();
                    setMoreMenuOpen(false);
                  }}
                  className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left transition disabled:opacity-35 ${subtleBtnClass}`}
                >
                  <Undo2 className="h-3.5 w-3.5 shrink-0" />
                  <span>{tr('撤销', 'Undo')}</span>
                </button>
                <button
                  type="button"
                  disabled={!history.canRedo}
                  onClick={() => {
                    redo();
                    setMoreMenuOpen(false);
                  }}
                  className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left transition disabled:opacity-35 ${subtleBtnClass}`}
                >
                  <Redo2 className="h-3.5 w-3.5 shrink-0" />
                  <span>{tr('重做', 'Redo')}</span>
                </button>
                <div className={`my-1 border-t ${dividerClass}`} />
                {!isSequenceMode && (
                  <button
                    type="button"
                    onClick={() => {
                      if (visualDiffActive) {
                        closeVisualDiff();
                      } else {
                        void openVisualDiff();
                      }
                      setMoreMenuOpen(false);
                    }}
                    className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left transition ${
                      visualDiffActive ? 'bg-emerald-500/15 text-emerald-400' : subtleBtnClass
                    }`}
                  >
                    <GitCompareArrows className="h-3.5 w-3.5 shrink-0" />
                    <span>
                      {visualDiffActive
                        ? tr('关闭架构 Diff', 'Close Diff')
                        : tr('可视化架构 Diff', 'Visual Diff')}
                    </span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    openCommandPalette();
                    setMoreMenuOpen(false);
                  }}
                  className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left transition ${subtleBtnClass}`}
                >
                  <Command className="h-3.5 w-3.5 shrink-0" />
                  <span>{tr('命令面板 (⌘K)', 'Command Palette (⌘K)')}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    toggleStyleMode();
                    setMoreMenuOpen(false);
                  }}
                  className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left transition ${subtleBtnClass}`}
                >
                  {styleMode === 'engineering' ? (
                    <Palette className="h-3.5 w-3.5 shrink-0" />
                  ) : styleMode === 'editorial' ? (
                    <PenTool className="h-3.5 w-3.5 shrink-0" />
                  ) : (
                    <SlidersHorizontal className="h-3.5 w-3.5 shrink-0" />
                  )}
                  <span>
                    {styleMode === 'engineering'
                      ? tr('切换极简蓝图风', 'Switch to Editorial Blueprint')
                      : styleMode === 'editorial'
                        ? tr('切换手绘草图风', 'Switch to Sketch Style')
                        : tr('切换精密工程风', 'Switch to Engineering Style')}
                  </span>
                </button>
                <div className={`my-1 border-t ${dividerClass}`} />
                <button
                  type="button"
                  onClick={() => {
                    setMoreMenuOpen(false);
                    void handleQuickCopyPng();
                  }}
                  className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left transition ${subtleBtnClass}`}
                >
                  <Copy className="h-3.5 w-3.5 shrink-0 text-sky-400" />
                  <span>{tr('复制高清 PNG', 'Copy HD PNG')}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMoreMenuOpen(false);
                    openExportModal('image');
                  }}
                  className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left transition ${subtleBtnClass}`}
                >
                  <Download className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                  <span>{tr('导出工作台…', 'Export Workbench…')}</span>
                </button>
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={undo}
            disabled={!history.canUndo}
            className={`hidden h-7 w-7 items-center justify-center rounded-md transition disabled:opacity-30 md:flex ${subtleBtnClass}`}
            title={
              history.lastUndoLabel !== undefined
                ? tr(`撤销：${history.lastUndoLabel} (Ctrl+Z)`, `Undo: ${history.lastUndoLabel} (Ctrl+Z)`)
                : tr('撤销 (Ctrl+Z)', 'Undo (Ctrl+Z)')
            }
          >
            <Undo2 className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={redo}
            disabled={!history.canRedo}
            className={`hidden h-7 w-7 items-center justify-center rounded-md transition disabled:opacity-30 md:flex ${subtleBtnClass}`}
            title={
              history.lastRedoLabel !== undefined
                ? tr(`重做：${history.lastRedoLabel} (Ctrl+Shift+Z)`, `Redo: ${history.lastRedoLabel} (Ctrl+Shift+Z)`)
                : tr('重做 (Ctrl+Shift+Z)', 'Redo (Ctrl+Shift+Z)')
            }
          >
            <Redo2 className="h-3.5 w-3.5" />
          </button>

          <span className={`mx-1 hidden h-3.5 w-px md:inline-block ${dividerClass}`} />

          {!isSequenceMode && (
            <button
              type="button"
              data-testid="topbar-visual-diff-btn"
              onClick={() => {
                if (visualDiffActive) {
                  closeVisualDiff();
                } else {
                  void openVisualDiff();
                }
              }}
              className={`relative hidden h-7 w-7 items-center justify-center rounded-md transition md:flex ${
                visualDiffActive
                  ? 'bg-emerald-500/20 text-emerald-400 ring-1 ring-emerald-500/45'
                  : subtleBtnClass
              }`}
              title={
                visualDiffActive
                  ? tr('关闭画布可视化架构 Diff', 'Close Visual Architecture Diff')
                  : tr(
                      '开启画布可视化架构 Diff（对比 Git 分支/提交或会话基线）',
                      'Open Visual Architecture Diff (compare Git branch/commit or session baseline)',
                    )
              }
            >
              <GitCompareArrows className="h-3.5 w-3.5" />
            </button>
          )}

          <button
            type="button"
            onClick={openCommandPalette}
            className={`hidden h-7 w-7 items-center justify-center rounded-md transition lg:flex ${subtleBtnClass}`}
            title={tr('打开全局命令面板 (Cmd/Ctrl + K)', 'Open Command Palette (Cmd/Ctrl + K)')}
          >
            <Command className="h-3.5 w-3.5" />
          </button>

          {/* 画布视觉风格与视图样式自定义弹窗（工程风 / 极简蓝图风 / 手绘草图风 + 标签与泳道设置） */}
          <div className="relative hidden md:block">
            {(() => {
              const effPreset: ViewStylePreset = activeView?.style?.preset ?? styleMode;
              const effLabelStyle: EdgeLabelStyle =
                activeView?.style?.edgeLabelStyle ??
                (effPreset === 'editorial' ? 'inline' : 'pill');
              const effShowBands =
                activeView?.style?.showColumnBands ?? effPreset === 'editorial';
              const effCorner =
                activeView?.style?.cornerRadius ?? (effPreset === 'editorial' ? 11 : 6);
              return (
                <>
                  <button
                    type="button"
                    data-testid="topbar-style-menu-btn"
                    onClick={() => {
                      setStyleMenuOpen((v) => !v);
                      setExportMenuOpen(false);
                      setViewMenuOpen(false);
                      setFlowMenuOpen(false);
                      setMoreMenuOpen(false);
                    }}
                    className={`flex h-7 w-7 items-center justify-center rounded-md transition ${
                      styleMenuOpen || effPreset === 'editorial'
                        ? 'bg-sky-500/15 text-sky-400'
                        : subtleBtnClass
                    }`}
                    title={tr(
                      '视觉风格与连线标签样式（工程风 / 极简蓝图 / 手绘草图）',
                      'Visual Style & Edge Labels (Engineering / Editorial / Sketch)',
                    )}
                  >
                    {effPreset === 'sketch' ? (
                      <PenTool className="h-3.5 w-3.5" />
                    ) : effPreset === 'editorial' ? (
                      <Palette className="h-3.5 w-3.5" />
                    ) : (
                      <SlidersHorizontal className="h-3.5 w-3.5" />
                    )}
                  </button>
                  {styleMenuOpen && (
                    <div
                      data-testid="topbar-style-menu-popover"
                      className={`absolute right-0 top-[36px] z-50 w-64 space-y-2.5 rounded-xl border p-2.5 text-[11px] ${dropdownClass}`}
                    >
                      <div>
                        <div className="mb-1.5 font-mono text-[10px] uppercase tracking-wider opacity-55">
                          {tr('画布视觉预设', 'Canvas Visual Preset')}
                        </div>
                        <div className="grid grid-cols-3 gap-1">
                          {(
                            [
                              { id: 'engineering', label: tr('精密工程', 'Eng') },
                              { id: 'editorial', label: tr('极简蓝图', 'Editorial') },
                              { id: 'sketch', label: tr('手绘草图', 'Sketch') },
                            ] as ReadonlyArray<{ id: ViewStylePreset; label: string }>
                          ).map((item) => {
                            const active = effPreset === item.id;
                            return (
                              <button
                                key={item.id}
                                type="button"
                                data-testid={`style-preset-${item.id}`}
                                onClick={() => {
                                  setStyleMode(item.id);
                                  if (activeView?.style?.preset !== undefined) {
                                    updateViewStyle({ preset: item.id });
                                  }
                                }}
                                className={`rounded-lg border px-2 py-1.5 text-center text-[10.5px] font-medium transition ${
                                  active
                                    ? 'border-sky-500/60 bg-sky-500/15 text-sky-400'
                                    : isDark
                                      ? 'border-slate-700/80 text-slate-300 hover:bg-slate-800'
                                      : 'border-slate-200 text-slate-700 hover:bg-slate-100'
                                }`}
                              >
                                {item.label}
                              </button>
                            );
                          })}
                        </div>
                      </div>

                      <div>
                        <div className="mb-1.5 font-mono text-[10px] uppercase tracking-wider opacity-55">
                          {tr('连线标签样式（当前视图）', 'Edge Labels (Active View)')}
                        </div>
                        <div className="grid grid-cols-3 gap-1">
                          {(
                            [
                              { id: 'inline', label: tr('无框文字', 'Inline') },
                              { id: 'pill', label: tr('胶囊徽章', 'Pill') },
                              { id: 'hidden', label: tr('隐藏', 'Hidden') },
                            ] as ReadonlyArray<{ id: EdgeLabelStyle; label: string }>
                          ).map((item) => {
                            const active = effLabelStyle === item.id;
                            return (
                              <button
                                key={item.id}
                                type="button"
                                data-testid={`view-edge-label-style-${item.id}`}
                                onClick={() => updateViewStyle({ edgeLabelStyle: item.id })}
                                className={`rounded-lg border px-2 py-1 text-center text-[10.5px] transition ${
                                  active
                                    ? 'border-sky-500/60 bg-sky-500/15 text-sky-400'
                                    : isDark
                                      ? 'border-slate-700/80 text-slate-300 hover:bg-slate-800'
                                      : 'border-slate-200 text-slate-700 hover:bg-slate-100'
                                }`}
                              >
                                {item.label}
                              </button>
                            );
                          })}
                        </div>
                      </div>

                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[10.5px] opacity-80">
                          {tr('纵列交替泳道背景', 'Column Swimlane Bands')}
                        </span>
                        <button
                          type="button"
                          data-testid="view-toggle-column-bands"
                          onClick={() => updateViewStyle({ showColumnBands: !effShowBands })}
                          className={`rounded-md border px-2 py-0.5 text-[10px] font-medium transition ${
                            effShowBands
                              ? 'border-sky-500/60 bg-sky-500/15 text-sky-400'
                              : isDark
                                ? 'border-slate-700 text-slate-400 hover:bg-slate-800'
                                : 'border-slate-200 text-slate-500 hover:bg-slate-100'
                          }`}
                        >
                          {effShowBands ? tr('已开启', 'On') : tr('已关闭', 'Off')}
                        </button>
                      </div>

                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[10.5px] opacity-80">
                          {tr('连线拐角圆角', 'Corner Radius')}
                        </span>
                        <div className="flex items-center gap-1">
                          {[6, 11, 16].map((r) => (
                            <button
                              key={r}
                              type="button"
                              onClick={() => updateViewStyle({ cornerRadius: r })}
                              className={`rounded border px-1.5 py-0.5 font-mono text-[10px] transition ${
                                effCorner === r
                                  ? 'border-sky-500/60 bg-sky-500/15 text-sky-400'
                                  : isDark
                                    ? 'border-slate-700 text-slate-400 hover:bg-slate-800'
                                    : 'border-slate-200 text-slate-500 hover:bg-slate-100'
                              }`}
                            >
                              {r}
                            </button>
                          ))}
                        </div>
                      </div>

                      {activeView?.style !== undefined && (
                        <button
                          type="button"
                          onClick={() => updateViewStyle(null)}
                          className={`w-full rounded-lg border px-2 py-1 text-center text-[10px] transition ${
                            isDark
                              ? 'border-slate-700/80 text-slate-400 hover:bg-slate-800 hover:text-slate-200'
                              : 'border-slate-200 text-slate-500 hover:bg-slate-100 hover:text-slate-800'
                          }`}
                        >
                          {tr('重置本视图样式覆写', 'Reset View Style Overrides')}
                        </button>
                      )}
                    </div>
                  )}
                </>
              );
            })()}
          </div>

          {/* 快捷导出 + 导出工作台入口 */}
          <div className="relative hidden md:block">
            <button
              type="button"
              onClick={() => {
                setExportMenuOpen((v) => !v);
                setStyleMenuOpen(false);
                setViewMenuOpen(false);
                setFlowMenuOpen(false);
                setMoreMenuOpen(false);
              }}
              className={`flex h-7 w-7 items-center justify-center rounded-md transition ${subtleBtnClass}`}
              title={tr('导出图片 / 矢量 / Mermaid / 架构文档', 'Export Image / SVG / Mermaid / Docs')}
              data-testid="export-menu-trigger"
            >
              <Download className="h-3.5 w-3.5" />
            </button>
            {exportMenuOpen && (
              <div
                className={`absolute right-0 top-[36px] z-50 w-64 rounded-xl border p-1.5 text-[11.5px] ${dropdownClass}`}
              >
                <div className="px-2.5 py-1 font-mono text-[10px] uppercase tracking-wider opacity-50">
                  {tr('快捷导出（当前画面）', 'Quick Export (Current View)')}
                </div>
                <button
                  type="button"
                  data-testid="export-quick-copy-png"
                  onClick={() => {
                    setExportMenuOpen(false);
                    void handleQuickCopyPng();
                  }}
                  className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left transition ${subtleBtnClass}`}
                >
                  <span className="inline-flex items-center gap-2">
                    <Copy className="h-3.5 w-3.5 text-sky-400" />
                    <span>{tr('复制高清 PNG', 'Copy HD PNG')}</span>
                  </span>
                  <span className="font-mono text-[9.5px] opacity-60">⇧⌘C</span>
                </button>
                <button
                  type="button"
                  data-testid="export-quick-png"
                  onClick={() => {
                    setExportMenuOpen(false);
                    void exportViewImage({
                      workspace,
                      viewId: activeViewId,
                      format: 'png',
                      themeChoice: theme,
                      scale: 2,
                      options: buildQuickSvgOptions(),
                    }).then(emitExportToast);
                  }}
                  className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left transition ${subtleBtnClass}`}
                >
                  <span className="inline-flex items-center gap-2">
                    <ImageIcon className="h-3.5 w-3.5 text-emerald-400" />
                    <span>{tr('导出当前图 PNG', 'Export PNG')}</span>
                  </span>
                  <span className="font-mono text-[9.5px] text-emerald-400">2x</span>
                </button>
                <button
                  type="button"
                  data-testid="export-quick-svg"
                  onClick={() => {
                    setExportMenuOpen(false);
                    void exportViewImage({
                      workspace,
                      viewId: activeViewId,
                      format: 'svg',
                      themeChoice: theme,
                      options: buildQuickSvgOptions(),
                    }).then(emitExportToast);
                  }}
                  className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left transition ${subtleBtnClass}`}
                >
                  <span className="inline-flex items-center gap-2">
                    <Download className="h-3.5 w-3.5 text-sky-400" />
                    <span>{tr('导出当前图 SVG', 'Export SVG')}</span>
                  </span>
                  <span className="font-mono text-[9.5px] opacity-60">{theme}</span>
                </button>
                <button
                  type="button"
                  data-testid="export-quick-copy-mermaid"
                  onClick={() => {
                    setExportMenuOpen(false);
                    const doc = generateViewMermaid(workspace, activeViewId, {
                      ...(isTransientSequencePreview && activeFlowId !== null
                        ? { sequenceFlowId: activeFlowId }
                        : {}),
                      ...(activeEnvOverlayId !== null ? { activeEnvOverlayId } : {}),
                      filterOptions: {
                        enabledChannels,
                        ...(consolidateEdgesOverride !== null
                          ? { consolidateEdgesOverride }
                          : {}),
                      },
                    });
                    void copyTextToClipboard(doc.code, `Mermaid (${doc.diagramType})`).then(
                      emitExportToast,
                    );
                  }}
                  className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left transition ${subtleBtnClass}`}
                >
                  <span className="inline-flex items-center gap-2">
                    <Code2 className="h-3.5 w-3.5 text-amber-400" />
                    <span>{tr('复制 Mermaid 代码', 'Copy Mermaid Code')}</span>
                  </span>
                  <span className="font-mono text-[9.5px] text-amber-400">MMD</span>
                </button>

                <div className={`my-1.5 border-t ${dividerClass}`} />
                <button
                  type="button"
                  data-testid="export-open-modal-image"
                  onClick={() => {
                    setExportMenuOpen(false);
                    openExportModal('image');
                  }}
                  className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left font-medium transition ${subtleBtnClass}`}
                >
                  <span className="inline-flex items-center gap-2">
                    <SlidersHorizontal className="h-3.5 w-3.5 text-sky-400" />
                    <span>{tr('导出设置与预览…', 'Export Settings & Preview…')}</span>
                  </span>
                  <span className="font-mono text-[9.5px] opacity-60">{tr('透明底/倍率', 'Alpha / Scale')}</span>
                </button>
                <button
                  type="button"
                  data-testid="export-open-modal-doc"
                  onClick={() => {
                    setExportMenuOpen(false);
                    openExportModal('doc');
                  }}
                  className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left transition ${subtleBtnClass}`}
                >
                  <span className="inline-flex items-center gap-2">
                    <FileText className="h-3.5 w-3.5 text-violet-400" />
                    <span>{tr('评审文档与批量切图…', 'RFC Docs & Batch Export…')}</span>
                  </span>
                  <span className="font-mono text-[9.5px] text-violet-400">RFC</span>
                </button>
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={toggleTheme}
            className={`flex h-7 w-7 items-center justify-center rounded-md transition ${subtleBtnClass}`}
            title={isDark ? tr('切换亮色主题', 'Switch to Light Theme') : tr('切换暗色主题', 'Switch to Dark Theme')}
          >
            {isDark ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
          </button>

          <button
            type="button"
            onClick={toggleZenMode}
            className={`flex h-7 items-center gap-1 rounded-md px-2 font-mono text-[11px] transition ${subtleBtnClass}`}
            title={tr('Zen 纯净模式 (Z)', 'Zen Mode (Z)')}
          >
            <Maximize2 className="h-3 w-3" />
            <span className="hidden xl:inline">Zen</span>
          </button>

          <WindowControls theme={theme} variant="header" />
        </div>
      </header>

      {/* 顶栏正中央下方上下文副条：自由落绘色板条 + Flow Lens 步进条（整齐纵排不重叠） */}
      {((!isSequenceMode && (canvasToolMode === 'draw' || activeViewStrokeCount > 0)) ||
        (activeFlow !== undefined && !isSequenceMode)) && (
        <div className="pointer-events-none fixed inset-x-0 top-[48px] z-30 flex flex-col items-center gap-1.5 px-14">
          {!isSequenceMode && (
            <FreehandPalettePill
              mode={canvasToolMode}
              drawColor={freehandColor}
              onChangeDrawColor={setFreehandColor}
              strokeWidth={freehandStrokeWidth}
              onChangeStrokeWidth={setFreehandStrokeWidth}
              strokeCount={activeViewStrokeCount}
              onUndoStroke={() => undoFreehandStroke(activeViewId)}
              onClearStrokes={() => clearFreehandStrokes(activeViewId)}
              theme={theme}
            />
          )}

          {activeFlow !== undefined && !isSequenceMode && (
            <div
              className={`pointer-events-auto flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs backdrop-blur-md ${capsuleClass}`}
            >
            <button
              type="button"
              onClick={() => stepActiveFlow(-1)}
              className={`flex h-6 w-6 items-center justify-center rounded-full transition ${subtleBtnClass}`}
              title={tr('上一步 (←)', 'Previous step (←)')}
            >
              <ChevronLeft className="h-3.5 w-3.5" />
            </button>

            <button
              type="button"
              onClick={() => setActiveFlowStepOrder(null)}
              className={`rounded-full px-2 py-0.5 font-mono text-[11px] transition ${
                activeFlowStepOrder === null
                  ? 'bg-sky-500 text-slate-950 font-semibold'
                  : subtleBtnClass
              }`}
            >
              {tr('全链路', 'All')}
            </button>

            {activeFlowOrders.map((order) => {
              const active = activeFlowStepOrder === order;
              return (
                <button
                  key={order}
                  type="button"
                  onClick={() => setActiveFlowStepOrder(active ? null : order)}
                  className={`flex h-6 min-w-6 items-center justify-center rounded-full px-1.5 font-mono text-[11px] transition ${
                    active
                      ? 'bg-sky-500 text-slate-950 font-semibold'
                      : subtleBtnClass
                  }`}
                >
                  #{order}
                </button>
              );
            })}

            <button
              type="button"
              onClick={() => stepActiveFlow(1)}
              className={`flex h-6 w-6 items-center justify-center rounded-full transition ${subtleBtnClass}`}
              title={tr('下一步 (→)', 'Next step (→)')}
            >
              <ChevronRight className="h-3.5 w-3.5" />
            </button>

            {activeStepNotes.length > 0 && (
              <>
                <span className={`mx-1 h-3.5 w-px ${dividerClass}`} />
                <span className="max-w-md truncate text-[11px] opacity-80">
                  {activeStepNotes.join(' · ')}
                </span>
              </>
            )}

            <span className={`mx-1 h-3.5 w-px ${dividerClass}`} />
            <button
              type="button"
              data-testid="toggle-sequence-preview-btn"
              onClick={() => openFlowSequenceView(activeFlow.id)}
              className={`inline-flex h-6 items-center gap-1 rounded-full px-2 font-mono text-[10.5px] transition ${
                sequencePreviewMode || activeView?.kind === 'flow'
                  ? 'bg-violet-500/20 text-violet-300 font-semibold'
                  : subtleBtnClass
              }`}
              title={tr('打开当前业务链路对应的交互式时序图视图', 'Open interactive sequence diagram for this flow')}
            >
              <Route className="h-3 w-3" />
              <span>{tr('时序图', 'Sequence')}</span>
            </button>
            <button
              type="button"
              onClick={() => setFlowEditorOpen(!flowEditorOpen)}
              className={`inline-flex h-6 items-center gap-1 rounded-full px-2 font-mono text-[10.5px] transition ${
                flowRecordingMode
                  ? 'bg-rose-500/20 text-rose-400 font-semibold'
                  : flowEditorOpen
                    ? 'bg-sky-500/20 text-sky-400 font-semibold'
                    : subtleBtnClass
              }`}
              title={tr('打开或收起业务链路步骤编排面板', 'Toggle flow step editor panel')}
            >
              <Pencil className="h-3 w-3" />
              <span>{flowRecordingMode ? tr('录制中', 'Recording') : tr('编排', 'Steps')}</span>
            </button>
            <span className={`mx-0.5 h-3.5 w-px ${dividerClass}`} />
            <button
              type="button"
              onClick={() => setActiveFlow(null)}
              className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full transition ${subtleBtnClass}`}
              title={tr('退出链路聚焦 (Esc)', 'Exit flow focus (Esc)')}
              aria-label={tr('退出链路聚焦', 'Exit flow focus')}
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          )}
        </div>
      )}

      {/* 左下悬浮链路与降维胶囊：架构视图为 Flow Lens / 通道 / 折叠 / 域摘要；时序视图为 链路切换 / 步骤步进（100% 统一位置与视觉） */}
      {(isSequenceMode || activeView?.kind !== 'er') && (
        <div
          ref={filterDockRef}
          data-testid="bottom-filter-bar"
          style={{
            bottom: `${drawerOpen ? drawerHeight + 40 : 40}px`,
            left: `${leftNavOpen ? 320 : 56}px`,
            maxWidth: `calc(100vw - ${computeBottomFilterReservedPx({
              leftNavOpen,
              rightOverlayPx,
              showMinimapOffset: !isSequenceMode && minimapOpen,
            })}px)`,
          }}
          className={`fixed z-30 flex h-10 items-center gap-1 whitespace-nowrap rounded-full border px-2 font-sans text-[11px] leading-none backdrop-blur-md ${capsuleClass}`}
        >
          <button
            type="button"
            data-testid={isSequenceMode ? 'seq-flow-select-btn' : 'topbar-flow-lens-btn'}
            onClick={() => {
              setFlowMenuOpen((v) => !v);
              setViewMenuOpen(false);
              setExportMenuOpen(false);
              setMoreMenuOpen(false);
            }}
            className={`inline-flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 text-xs font-medium leading-none transition ${
              displayFlow !== undefined
                ? 'bg-sky-500/20 text-sky-400 ring-1 ring-sky-500/40'
                : subtleBtnClass
            }`}
            title={isSequenceMode ? tr('切换当前时序链路', 'Switch active sequence flow') : tr('链路切片器 (Flow Lens)', 'Flow Lens')}
          >
            <Route className="h-3.5 w-3.5 shrink-0" />
            <span
              className={`truncate leading-none ${
                displayFlow !== undefined
                  ? 'max-w-[120px] lg:max-w-[150px]'
                  : 'hidden md:inline max-w-[140px]'
              }`}
            >
              {displayFlow !== undefined ? displayFlow.name : 'Flow Lens'}
            </span>
            {isSequenceMode && displayFlow !== undefined && (
              <span
                className={`shrink-0 rounded px-1 py-0.5 font-mono text-[9.5px] leading-none ${
                  isDark ? 'bg-sky-500/20 text-sky-300' : 'bg-sky-100 text-sky-700'
                }`}
              >
                {tr(`${displayFlow.steps.length}步`, `${displayFlow.steps.length} steps`)}
              </span>
            )}
            <ChevronDown
              className={`h-3 w-3 shrink-0 opacity-70 transition-transform ${
                flowMenuOpen ? 'rotate-180' : ''
              }`}
            />
          </button>

          {isSequenceMode ? (
            activeFlowOrders.length > 0 && (
              <>
                <span className={`mx-0.5 h-3.5 w-px shrink-0 ${dividerClass}`} />
                <div className="flex shrink-0 items-center gap-0.5">
                  <button
                    type="button"
                    onClick={() => stepActiveFlow(-1)}
                    className={`flex h-7 w-6 items-center justify-center rounded-full transition ${subtleBtnClass}`}
                    title={tr('上一步 (←)', 'Previous step (←)')}
                  >
                    <ChevronLeft className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveFlowStepOrder(null)}
                    className={`inline-flex h-7 items-center rounded-full px-2 text-[11px] leading-none transition ${
                      activeFlowStepOrder === null
                        ? 'bg-sky-500 font-semibold text-slate-950'
                        : subtleBtnClass
                    }`}
                  >
                    {tr('全链路', 'All')}
                  </button>
                  {activeFlowOrders.slice(0, 7).map((order) => {
                    const active = activeFlowStepOrder === order;
                    return (
                      <button
                        key={order}
                        type="button"
                        onClick={() => setActiveFlowStepOrder(active ? null : order)}
                        className={`hidden h-7 min-w-6 items-center justify-center rounded-full px-1.5 font-mono text-[11px] leading-none transition md:inline-flex ${
                          active
                            ? 'bg-sky-500 font-semibold text-slate-950'
                            : subtleBtnClass
                        }`}
                      >
                        #{order}
                      </button>
                    );
                  })}
                  <button
                    type="button"
                    onClick={() => stepActiveFlow(1)}
                    className={`flex h-7 w-6 items-center justify-center rounded-full transition ${subtleBtnClass}`}
                    title={tr('下一步 (→)', 'Next step (→)')}
                  >
                    <ChevronRight className="h-3.5 w-3.5" />
                  </button>
                </div>
              </>
            )
          ) : (
            <>
              <span className={`mx-0.5 h-3.5 w-px shrink-0 ${dividerClass}`} />

              <div
                className={`flex shrink-0 items-center gap-0.5 rounded-full border p-0.5 ${segmentTrackClass}`}
              >
                {CHANNEL_BUTTONS.map(({ kind, label, dotClass }) => {
                  const active = enabledChannels.includes(kind);
                  return (
                    <button
                      key={kind}
                      type="button"
                      onClick={() => toggleChannel(kind)}
                      className={`flex h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2 font-mono text-[10.5px] transition ${
                        active
                          ? isDark
                            ? 'bg-slate-800/95 text-slate-100 shadow-sm'
                            : 'bg-white text-slate-900 shadow-sm'
                          : 'opacity-45 hover:opacity-80'
                      }`}
                    >
                      <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${dotClass}`} />
                      <span>{label}</span>
                    </button>
                  );
                })}
              </div>

              <span className={`mx-0.5 h-3.5 w-px shrink-0 ${dividerClass}`} />

              <button
                type="button"
                onClick={toggleConsolidateEdges}
                className={`flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2 font-mono text-[11px] transition ${
                  isConsolidated
                    ? 'bg-sky-500/15 text-sky-400'
                    : subtleBtnClass
                }`}
                title={tr('切换同源多边自动折叠', 'Toggle parallel edge consolidation')}
              >
                <GitBranch className="h-3 w-3 shrink-0" />
                <span className="hidden xl:inline">{tr('折叠', 'Merge')}</span>
                <span className="opacity-70 tabular-nums">
                  {stats.visibleEdgeCount}/{stats.rawEdgeCount}
                </span>
              </button>

              <span className={`hidden h-3.5 w-px shrink-0 sm:inline-block ${dividerClass}`} />

              <button
                type="button"
                onClick={toggleDomainSummaryMode}
                className={`hidden h-7 shrink-0 items-center whitespace-nowrap rounded-full px-2 leading-none transition sm:inline-flex ${
                  domainSummaryMode
                    ? 'bg-violet-500/20 text-violet-300 font-semibold'
                    : subtleBtnClass
                }`}
                title={tr(
                  '切换 Domain 域级摘要折叠（适用于 100+ 节点大规模架构图）',
                  'Toggle domain summary collapse (for 100+ node diagrams)',
                )}
              >
                {tr('域摘要', 'Domains')}
              </button>
            </>
          )}

          {renderFlowDropdown('up')}
        </div>
      )}

      {/* 右下竖排极简导航控制条（全画布统一：+ / - / 自适应，架构与 ER 视图附加自动布局与小地图开合） */}
      <div
        data-testid="bottom-zoom-bar"
        style={{
          bottom: `${drawerOpen ? drawerHeight + 40 : 40}px`,
          right: `${rightOverlayPx + (!isSequenceMode && minimapOpen ? 214 : 0)}px`,
        }}
        className={`fixed z-30 flex w-9 flex-col items-center overflow-hidden rounded-full border py-0.5 backdrop-blur-xl ${
          isDark
            ? 'border-[#1F2937] bg-[#111827]/95 text-slate-300 shadow-[0_10px_28px_rgba(0,0,0,0.45)]'
            : 'border-slate-200/90 bg-white/95 text-slate-600 shadow-[0_8px_24px_rgba(15,23,42,0.10)]'
        }`}
      >
        <button
          type="button"
          onClick={() => stepZoom(1.2)}
          className={`flex h-7 w-full items-center justify-center transition ${subtleBtnClass}`}
          title={tr(`放大画布（当前 ${zoomPercent}%）`, `Zoom in (current ${zoomPercent}%)`)}
          aria-label={tr('放大画布', 'Zoom in')}
        >
          <Plus className="h-3.5 w-3.5" />
        </button>

        <span className={`h-px w-5 shrink-0 ${dividerClass}`} />

        <button
          type="button"
          onClick={() => stepZoom(1 / 1.2)}
          className={`flex h-7 w-full items-center justify-center transition ${subtleBtnClass}`}
          title={tr(`缩小画布（当前 ${zoomPercent}%）`, `Zoom out (current ${zoomPercent}%)`)}
          aria-label={tr('缩小画布', 'Zoom out')}
        >
          <Minus className="h-3.5 w-3.5" />
        </button>

        <span className={`h-px w-5 shrink-0 ${dividerClass}`} />

        <button
          type="button"
          onClick={onFitView}
          className={`flex h-7 w-full items-center justify-center transition ${subtleBtnClass}`}
          title={tr(`自适应画布 (0 · 当前 ${zoomPercent}%)`, `Fit to view (0 · current ${zoomPercent}%)`)}
          aria-label={tr('自适应画布', 'Fit to view')}
        >
          <Scan className="h-3.5 w-3.5" />
        </button>

        {!isSequenceMode && (
          <>
            <span className={`h-px w-5 shrink-0 ${dividerClass}`} />

            <button
              type="button"
              data-testid="bottom-auto-layout-btn"
              onClick={() => {
                autoLayoutActiveView('auto');
                requestAnimationFrame(() => onFitView());
              }}
              className={`flex h-7 w-full items-center justify-center transition ${subtleBtnClass}`}
              title={tr('一键智能自动布局（语义分层 + 零重叠 + 居中对齐）', 'Smart Auto Layout (layered + zero-overlap + centered)')}
              aria-label={tr('一键自动布局', 'Auto Layout')}
            >
              <LayoutGrid className="h-3.5 w-3.5" />
            </button>

            <span className={`h-px w-5 shrink-0 ${dividerClass}`} />

            <button
              type="button"
              onClick={toggleMinimap}
              className={`flex h-7 w-full items-center justify-center transition ${
                minimapOpen
                  ? isDark
                    ? 'text-violet-400 hover:text-violet-300'
                    : 'text-violet-600 hover:text-violet-700'
                  : subtleBtnClass
              }`}
              title={minimapOpen ? tr('收起迷你概览图 (M)', 'Hide minimap (M)') : tr('展开迷你概览图 (M)', 'Show minimap (M)')}
              aria-label={tr('切换迷你概览图', 'Toggle minimap')}
            >
              <MapIcon className="h-3.5 w-3.5" />
            </button>
          </>
        )}
      </div>
    </>
  );
}
