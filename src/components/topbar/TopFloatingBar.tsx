import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Command,
  Download,
  FolderOpen,
  GitBranch,
  GitCompareArrows,
  Layers,
  Map as MapIcon,
  Maximize2,
  Minimize2,
  Moon,
  Pencil,
  PenTool,
  Plus,
  Redo2,
  Route,
  SlidersHorizontal,
  Sun,
  Trash2,
  Undo2,
  X,
} from 'lucide-react';
import {
  buildViewBreadcrumbs,
  resolveArchitectureViewLevel,
  resolveDataModelKind,
  resolveViewDisplayName,
} from '../../core/engine/viewRules';
import type { DataModelKind, Flow, RelationKind, ViewKind } from '../../core/schema/types';
import { resolveLodFromZoom, useWorkspaceStore } from '../../store/useWorkspaceStore';
import {
  downloadDualThemePng,
  downloadDualThemeSvg,
  downloadRfcHtml,
  downloadRfcMarkdown,
  downloadThemeSvg,
} from '../../utils/exportDownload';
import { isTauriDesktopRuntime } from '../../utils/tauriBridge';
import type { ArchCanvasStats } from '../canvas/ArchCanvas';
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
  const leftNavOpen = useWorkspaceStore((s) => s.leftNavOpen);
  const setFlowEditorOpen = useWorkspaceStore((s) => s.setFlowEditorOpen);
  const setSequencePreviewMode = useWorkspaceStore((s) => s.setSequencePreviewMode);
  const activeEnvOverlayId = useWorkspaceStore((s) => s.activeEnvOverlayId);
  const domainSummaryMode = useWorkspaceStore((s) => s.domainSummaryMode);
  const minimapOpen = useWorkspaceStore((s) => s.minimapOpen);
  const setActiveEnvOverlay = useWorkspaceStore((s) => s.setActiveEnvOverlay);
  const toggleDomainSummaryMode = useWorkspaceStore((s) => s.toggleDomainSummaryMode);
  const toggleMinimap = useWorkspaceStore((s) => s.toggleMinimap);
  const theme = useWorkspaceStore((s) => s.theme);
  const styleMode = useWorkspaceStore((s) => s.styleMode);
  const zenMode = useWorkspaceStore((s) => s.zenMode);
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
  const toggleZenMode = useWorkspaceStore((s) => s.toggleZenMode);
  const openCommandPalette = useWorkspaceStore((s) => s.openCommandPalette);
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
  const [newViewName, setNewViewName] = useState('');
  const [newViewTemplate, setNewViewTemplate] = useState<
    'architecture' | 'er_relational' | 'er_cache' | 'er_event' | 'er_lineage' | 'flow'
  >('architecture');
  const [newFlowName, setNewFlowName] = useState('');
  const [newFlowCrit, setNewFlowCrit] = useState<'P0' | 'P1' | 'P2'>('P1');
  const menuContainerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const onPointerDown = (e: PointerEvent): void => {
      if (
        menuContainerRef.current !== null &&
        e.target instanceof Node &&
        !menuContainerRef.current.contains(e.target)
      ) {
        setViewMenuOpen(false);
        setFlowMenuOpen(false);
        setExportMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        setViewMenuOpen(false);
        setFlowMenuOpen(false);
        setExportMenuOpen(false);
      }
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, []);

  const activeView = workspace.views[activeViewId];
  const currentLod = resolveLodFromZoom(activeViewportZoom);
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
      const cat = flow.category ?? '其他链路';
      const list = map.get(cat);
      if (list === undefined) {
        map.set(cat, [flow]);
      } else {
        list.push(flow);
      }
    }
    return Array.from(map.entries());
  }, [workspace.model.flows]);

  const isStandaloneSequenceView = activeView?.kind === 'flow';
  const isTransientSequencePreview =
    !isStandaloneSequenceView && sequencePreviewMode && activeFlowId !== null;
  const isSequenceMode = isStandaloneSequenceView || isTransientSequencePreview;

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
    ? 'bg-[#111827]/95 border-[#1F2937] text-slate-200 shadow-2xl shadow-black/50'
    : 'bg-white/95 border-slate-200 text-slate-800 shadow-xl shadow-slate-900/10';

  const applyZoomPreset = (targetZoom: number): void => {
    const store = useWorkspaceStore.getState();
    const vpKey =
      activeView?.kind !== 'flow' && sequencePreviewMode && activeFlowId !== null
        ? `__seq_${activeFlowId}`
        : activeViewId;
    const viewport = store.viewports[vpKey] ?? { x: 100, y: 80, zoom: 1 };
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
            title="退出 Zen 模式 (Z / Esc)"
          >
            <Minimize2 className="h-3.5 w-3.5" />
            <span>Zen · 按 Z 退出</span>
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

  return (
    <>
      {/* 桌面端顶部 12px 极简隐形拖拽条（零视觉占用，保证无边框画布随时可拖动窗口或双击最大化） */}
      {isDesktop && (
        <div
          data-tauri-drag-region
          onMouseDown={handleNativeWindowDragMouseDown}
          onDoubleClick={handleNativeWindowDragDoubleClick}
          className="fixed inset-x-0 top-0 z-20 h-3"
        />
      )}

      {/* 顶部 40px 极简悬浮胶囊（自动避让左侧 44px 常驻导航栏及 264px 展开面板；窄屏安全换行，绝不挤压重叠） */}
      <div
        ref={menuContainerRef}
        style={{ paddingLeft: `${leftNavOpen ? 320 : 56}px` }}
        className="pointer-events-none fixed inset-x-0 top-3 z-30 flex flex-col items-center gap-2 pr-3"
      >
        <div className="flex w-full min-w-0 flex-wrap items-center justify-between gap-x-2 gap-y-2">
          {/* 左上：工作区名 + 面包屑 + 视图切换（外层 relative 承载下拉菜单，内层胶囊 overflow-hidden + 最小可读宽度防挤压重叠） */}
          <div className="pointer-events-auto relative min-w-[132px] max-w-full shrink">
            <div
              data-testid="topbar-left-capsule"
              className={`flex h-10 min-w-0 items-center gap-1.5 overflow-hidden whitespace-nowrap rounded-full border px-3 backdrop-blur-md ${capsuleClass}`}
            >
              {isTransientSequencePreview && (
                <>
                  <button
                    type="button"
                    data-testid="exit-sequence-preview-btn"
                    onClick={() => setSequencePreviewMode(false)}
                    className="inline-flex h-7 shrink-0 items-center gap-1 rounded-full bg-sky-500/18 px-2.5 text-[11px] font-medium leading-none text-sky-400 transition hover:bg-sky-500/28"
                    title="退出时序预览并返回架构画布"
                  >
                    <ArrowLeft className="h-3.5 w-3.5 shrink-0" />
                    <span className="leading-none">返回架构图</span>
                  </button>
                  <span className={`mx-0.5 h-3.5 w-px shrink-0 ${dividerClass}`} />
                </>
              )}
              <Layers className="h-3.5 w-3.5 shrink-0 text-sky-400" />
              <span
                className={`hidden truncate text-xs font-semibold tracking-tight ${
                  leftNavOpen ? '2xl:inline max-w-[120px]' : 'lg:inline max-w-[160px]'
                }`}
                title={workspace.config.name}
              >
                {workspace.config.name}
              </span>
              {availableOverlays.length > 0 && (
                <>
                  <span
                    className={`mx-0.5 hidden h-3.5 w-px shrink-0 ${
                      leftNavOpen ? '2xl:inline-block' : 'lg:inline-block'
                    } ${dividerClass}`}
                  />
                  <select
                    value={activeEnvOverlayId ?? ''}
                    onChange={(e) =>
                      setActiveEnvOverlay(e.target.value === '' ? null : e.target.value)
                    }
                    className={`shrink-0 rounded-md border px-1.5 py-0.5 font-mono text-[10.5px] outline-none ${
                      activeEnvOverlayId !== null
                        ? 'border-violet-500/50 bg-violet-500/15 text-violet-300'
                        : isDark
                          ? 'border-slate-700 bg-slate-900/70 text-slate-300'
                          : 'border-slate-200 bg-white text-slate-700'
                    }`}
                    title="切换环境/部署叠加层（纯瞬态视图预览，绝不脏改基础模型）"
                  >
                    <option value="">Env: 基础模型</option>
                    {availableOverlays.map((ov) => (
                      <option key={ov.id} value={ov.id}>
                        Env: {ov.name}
                      </option>
                    ))}
                  </select>
                </>
              )}
              <span
                className={`mx-0.5 hidden h-3.5 w-px shrink-0 ${
                  leftNavOpen ? '2xl:inline-block' : 'lg:inline-block'
                } ${dividerClass}`}
              />

              <nav
                className="flex min-w-0 items-center gap-0.5 whitespace-nowrap text-xs"
                aria-label="Breadcrumb"
              >
                {breadcrumbs.map((crumb, idx) => {
                  const isLast = idx === breadcrumbs.length - 1;
                  return (
                    <div
                      key={crumb.id}
                      className={`min-w-0 items-center gap-0.5 ${
                        !isLast && leftNavOpen ? 'hidden xl:flex' : 'flex'
                      }`}
                    >
                      {idx > 0 && (
                        <ChevronRight
                          className={`h-3 w-3 shrink-0 opacity-45 ${
                            leftNavOpen && idx === breadcrumbs.length - 1 ? 'hidden xl:block' : ''
                          }`}
                        />
                      )}
                      {isLast ? (
                        <button
                          type="button"
                          onClick={() => {
                            setViewMenuOpen((v) => !v);
                            setFlowMenuOpen(false);
                          }}
                          title={crumb.name}
                          className={`flex min-w-0 items-center gap-1 whitespace-nowrap rounded-md px-1.5 py-1 font-medium transition ${subtleBtnClass}`}
                        >
                          <span
                            className={`truncate ${
                              leftNavOpen ? 'max-w-[120px] xl:max-w-[140px]' : 'max-w-[180px]'
                            }`}
                          >
                            {crumb.name}
                          </span>
                          <ChevronDown className="h-3 w-3 shrink-0 opacity-70" />
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setActiveView(crumb.id)}
                          title={crumb.name}
                          className={`truncate whitespace-nowrap rounded-md px-1.5 py-1 transition ${
                            leftNavOpen ? 'max-w-[76px]' : 'max-w-[120px]'
                          } ${subtleBtnClass}`}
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
                className={`absolute left-2 top-12 z-40 w-72 rounded-xl border p-2 backdrop-blur-xl ${dropdownClass}`}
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
                      <span>打开本地仓库目录 (.arch/)</span>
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
                          <button
                            type="button"
                            onClick={() => deleteView(v.id)}
                            className="ml-1 rounded p-1 opacity-45 hover:bg-rose-500/15 hover:text-rose-400 hover:opacity-100"
                            title={`删除视图 ${liveName}`}
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>

                {/* 内联新建视图 */}
                <div className={`mt-2 flex items-center gap-1 border-t pt-2 ${isDark ? 'border-slate-800' : 'border-slate-200'}`}>
                  <input
                    type="text"
                    value={newViewName}
                    onChange={(e) => setNewViewName(e.target.value)}
                    placeholder="新建视图名称…"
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
                    <option value="er_relational">ER 表</option>
                    <option value="er_cache">Cache</option>
                    <option value="er_event">Event</option>
                    <option value="er_lineage">Lineage</option>
                    <option value="flow">Seq</option>
                  </select>
                  <button
                    type="button"
                    onClick={() => {
                      if (newViewName.trim() === '') return;
                      const opts: {
                        name: string;
                        kind: ViewKind;
                        dataModelKind?: DataModelKind;
                      } = {
                        name: newViewName.trim(),
                        kind:
                          newViewTemplate === 'architecture'
                            ? 'architecture'
                            : newViewTemplate === 'flow'
                              ? 'flow'
                              : 'er',
                      };
                      if (newViewTemplate === 'er_relational') opts.dataModelKind = 'relational';
                      else if (newViewTemplate === 'er_cache') opts.dataModelKind = 'cache';
                      else if (newViewTemplate === 'er_event') opts.dataModelKind = 'event';
                      else if (newViewTemplate === 'er_lineage') opts.dataModelKind = 'lineage';
                      createView(opts);
                      setNewViewName('');
                      setViewMenuOpen(false);
                    }}
                    className="flex h-7 w-7 shrink-0 items-center justify-center rounded border border-sky-500/40 bg-sky-500/15 text-sky-400 hover:bg-sky-500/25"
                    title="创建新视图"
                  >
                    <Plus className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* 中上：架构模式为降维工具栏（Flow Lens/通道/折叠）；时序模式精简为单排「链路选择 + 步骤步进」；ER 数据视图自动隐藏以保持画布纯净 */}
          {(isSequenceMode || activeView?.kind !== 'er') && (
          <div
            data-testid="topbar-center-capsule"
            className={`pointer-events-auto relative flex h-10 shrink-0 items-center gap-1 whitespace-nowrap rounded-full border px-2 backdrop-blur-md ${capsuleClass}`}
          >
            {/* Flow Lens / 时序链路下拉触发器 */}
            <button
              type="button"
              data-testid={isSequenceMode ? 'seq-flow-select-btn' : 'topbar-flow-lens-btn'}
              onClick={() => {
                setFlowMenuOpen((v) => !v);
                setViewMenuOpen(false);
              }}
              className={`inline-flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 text-xs font-medium leading-none transition ${
                displayFlow !== undefined
                  ? 'bg-sky-500/20 text-sky-400 ring-1 ring-sky-500/40'
                  : subtleBtnClass
              }`}
              title={isSequenceMode ? '切换当前时序链路' : '链路切片器 (Flow Lens)'}
            >
              <Route className="h-3.5 w-3.5 shrink-0" />
              <span
                className={`truncate leading-none ${
                  leftNavOpen ? 'max-w-[96px]' : 'max-w-[150px]'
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
                  {displayFlow.steps.length}步
                </span>
              )}
              <ChevronDown
                className={`h-3 w-3 shrink-0 opacity-70 transition-transform ${
                  flowMenuOpen ? 'rotate-180' : ''
                }`}
              />
            </button>

            {!isSequenceMode && activeFlow !== undefined && (
              <button
                type="button"
                onClick={() => setActiveFlow(null)}
                className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full transition ${subtleBtnClass}`}
                title="关闭链路切片"
              >
                <X className="h-3 w-3" />
              </button>
            )}

            {isSequenceMode ? (
              activeFlowOrders.length > 0 && (
                <>
                  <span className={`mx-0.5 h-3.5 w-px shrink-0 ${dividerClass}`} />
                  <div className="flex shrink-0 items-center gap-0.5">
                    <button
                      type="button"
                      onClick={() => stepActiveFlow(-1)}
                      className={`flex h-7 w-6 items-center justify-center rounded-full transition ${subtleBtnClass}`}
                      title="上一步 (←)"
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
                      全链路
                    </button>
                    {activeFlowOrders.slice(0, 7).map((order) => {
                      const active = activeFlowStepOrder === order;
                      return (
                        <button
                          key={order}
                          type="button"
                          onClick={() => setActiveFlowStepOrder(active ? null : order)}
                          className={`inline-flex h-7 min-w-6 items-center justify-center rounded-full px-1.5 font-mono text-[11px] leading-none transition ${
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
                      title="下一步 (→)"
                    >
                      <ChevronRight className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </>
              )
            ) : (
              <>
                <span className={`mx-0.5 h-3.5 w-px shrink-0 ${dividerClass}`} />

                {/* 通道滤镜（仅架构视图生效） */}
                <div className="flex shrink-0 items-center gap-0.5">
                  {CHANNEL_BUTTONS.map(({ kind, label, dotClass }) => {
                    const active = enabledChannels.includes(kind);
                    return (
                      <button
                        key={kind}
                        type="button"
                        onClick={() => toggleChannel(kind)}
                        className={`flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-full font-mono text-[11px] transition ${
                          leftNavOpen ? 'px-1.5' : 'px-2'
                        } ${
                          active
                            ? isDark
                              ? 'bg-slate-800 text-slate-100'
                              : 'bg-slate-200/80 text-slate-900'
                            : 'opacity-40 hover:opacity-75'
                        }`}
                      >
                        <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${dotClass}`} />
                        <span>{label}</span>
                      </button>
                    );
                  })}
                </div>

                {activeView?.kind !== 'er' && (
                  <>
                    <span className={`mx-0.5 h-3.5 w-px shrink-0 ${dividerClass}`} />
                    <button
                      type="button"
                      onClick={toggleConsolidateEdges}
                      className={`flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2 font-mono text-[11px] transition ${
                        isConsolidated
                          ? 'bg-sky-500/15 text-sky-400'
                          : subtleBtnClass
                      }`}
                      title="切换同源多边自动折叠"
                    >
                      <GitBranch className="h-3 w-3 shrink-0" />
                      <span className={leftNavOpen ? 'hidden 2xl:inline' : ''}>折叠</span>
                      <span className="opacity-70">
                        {stats.visibleEdgeCount}/{stats.rawEdgeCount}
                      </span>
                    </button>
                  </>
                )}
              </>
            )}

            {/* Flow Lens / 时序链路下拉菜单 */}
            {flowMenuOpen && (
              <div
                data-testid={isSequenceMode ? 'seq-flow-dropdown-menu' : 'flow-lens-dropdown-menu'}
                className={`absolute left-0 top-12 z-40 w-72 rounded-xl border p-1.5 backdrop-blur-xl ${dropdownClass}`}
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
                      重置全图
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
                                    '切换时序视图默认链路',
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
                          <button
                            type="button"
                            onClick={() => deleteFlow(flow.id)}
                            className="ml-1 rounded p-1 opacity-45 hover:bg-rose-500/15 hover:text-rose-400 hover:opacity-100"
                            title={`删除链路 ${flow.name}`}
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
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
                    placeholder="新建业务链路名称…"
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
                    onClick={() => {
                      if (newFlowName.trim() === '') return;
                      createFlow({
                        name: newFlowName.trim(),
                        category: '自定义链路',
                        criticality: newFlowCrit,
                      });
                      setNewFlowName('');
                      setFlowMenuOpen(false);
                    }}
                    className="flex h-7 w-7 shrink-0 items-center justify-center rounded border border-sky-500/40 bg-sky-500/15 text-sky-400 hover:bg-sky-500/25"
                    title="新建业务链路"
                  >
                    <Plus className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            )}
          </div>
          )}

          {/* 右上：Undo/Redo · Cmd+K · 工程/草图 · 暗/亮 · Zen（窄屏换行时靠右对齐） */}
          <div
            data-testid="topbar-right-capsule"
            className={`pointer-events-auto ml-auto flex h-10 shrink-0 items-center gap-0.5 whitespace-nowrap rounded-full border px-2 backdrop-blur-md ${capsuleClass}`}
          >
            <button
              type="button"
              onClick={undo}
              disabled={!history.canUndo}
              className={`flex h-7 w-7 items-center justify-center rounded-full transition disabled:opacity-30 ${subtleBtnClass}`}
              title={history.lastUndoLabel !== undefined ? `撤销：${history.lastUndoLabel} (Ctrl+Z)` : '撤销 (Ctrl+Z)'}
            >
              <Undo2 className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={redo}
              disabled={!history.canRedo}
              className={`flex h-7 w-7 items-center justify-center rounded-full transition disabled:opacity-30 ${subtleBtnClass}`}
              title={history.lastRedoLabel !== undefined ? `重做：${history.lastRedoLabel} (Ctrl+Shift+Z)` : '重做 (Ctrl+Shift+Z)'}
            >
              <Redo2 className="h-3.5 w-3.5" />
            </button>

            <span className={`mx-1 h-3.5 w-px ${dividerClass}`} />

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
                className={`relative flex h-7 w-7 items-center justify-center rounded-full transition ${
                  visualDiffActive
                    ? 'bg-emerald-500/20 text-emerald-400 ring-1 ring-emerald-500/45'
                    : subtleBtnClass
                }`}
                title={
                  visualDiffActive
                    ? '关闭画布可视化架构 Diff'
                    : '开启画布可视化架构 Diff（对比 Git 分支/提交或会话基线）'
                }
              >
                <GitCompareArrows className="h-3.5 w-3.5" />
              </button>
            )}

            <button
              type="button"
              onClick={openCommandPalette}
              className={`hidden h-7 w-7 items-center justify-center rounded-full transition md:flex ${subtleBtnClass}`}
              title="打开全局命令面板 (Cmd/Ctrl + K)"
            >
              <Command className="h-3.5 w-3.5" />
            </button>

            <button
              type="button"
              onClick={toggleStyleMode}
              className={`flex h-7 w-7 items-center justify-center rounded-full transition ${subtleBtnClass}`}
              title={
                styleMode === 'engineering'
                  ? '当前：精密工程风（点击切换手绘草图风）'
                  : '当前：手绘草图风（点击切换精密工程风）'
              }
            >
              {styleMode === 'engineering' ? (
                <SlidersHorizontal className="h-3.5 w-3.5" />
              ) : (
                <PenTool className="h-3.5 w-3.5" />
              )}
            </button>

            {/* 双主题矢量/高清导出菜单 */}
            <div className="relative">
              <button
                type="button"
                onClick={() => {
                  setExportMenuOpen((v) => !v);
                  setViewMenuOpen(false);
                  setFlowMenuOpen(false);
                }}
                className={`flex h-7 w-7 items-center justify-center rounded-full transition ${subtleBtnClass}`}
                title="导出 SVG / PNG / 架构 RFC 文档包"
                data-testid="export-menu-trigger"
              >
                <Download className="h-3.5 w-3.5" />
              </button>
              {exportMenuOpen && (
                <div
                  className={`absolute right-0 top-10 z-40 w-64 rounded-xl border p-1.5 font-mono text-[11px] backdrop-blur-xl ${dropdownClass}`}
                >
                  <div className="px-2 py-1 text-[10px] uppercase tracking-wider opacity-50">
                    Vector &amp; Image Export
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      downloadDualThemeSvg(workspace, activeViewId, { routerOptions });
                      setExportMenuOpen(false);
                    }}
                    className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left transition ${subtleBtnClass}`}
                  >
                    <span>双主题 SVG (暗 + 亮)</span>
                    <span className="text-[9.5px] text-sky-400">×2</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      void downloadDualThemePng(workspace, activeViewId, { routerOptions });
                      setExportMenuOpen(false);
                    }}
                    className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left transition ${subtleBtnClass}`}
                  >
                    <span>双主题 PNG (2x)</span>
                    <span className="text-[9.5px] text-emerald-400">×2</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      downloadThemeSvg(workspace, activeViewId, theme, { routerOptions });
                      setExportMenuOpen(false);
                    }}
                    className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left transition ${subtleBtnClass}`}
                  >
                    <span>仅当前主题 SVG</span>
                    <span className="text-[9.5px] opacity-60">{theme}</span>
                  </button>

                  <div className={`my-1.5 border-t ${dividerClass}`} />
                  <div className="px-2 py-1 text-[10px] uppercase tracking-wider opacity-50">
                    Architecture RFC Bundle
                  </div>
                  <button
                    type="button"
                    data-testid="export-rfc-html-btn"
                    onClick={() => {
                      downloadRfcHtml(workspace, 'light', routerOptions);
                      setExportMenuOpen(false);
                    }}
                    className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left transition ${subtleBtnClass}`}
                  >
                    <span>架构评审文档 (全套图 HTML)</span>
                    <span className="text-[9.5px] text-violet-400">HTML</span>
                  </button>
                  <button
                    type="button"
                    data-testid="export-rfc-md-btn"
                    onClick={() => {
                      downloadRfcMarkdown(workspace, 'light', 'inline_data_uri', routerOptions);
                      setExportMenuOpen(false);
                    }}
                    className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left transition ${subtleBtnClass}`}
                  >
                    <span>架构 RFC 文档 (Markdown)</span>
                    <span className="text-[9.5px] text-amber-400">MD</span>
                  </button>
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={toggleTheme}
              className={`flex h-7 w-7 items-center justify-center rounded-full transition ${subtleBtnClass}`}
              title={isDark ? '切换亮色主题' : '切换暗色主题'}
            >
              {isDark ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
            </button>

            <button
              type="button"
              onClick={toggleZenMode}
              className={`flex h-7 items-center gap-1 rounded-full px-2 font-mono text-[11px] transition ${subtleBtnClass}`}
              title="Zen 纯净模式 (Z)"
            >
              <Maximize2 className="h-3 w-3" />
              <span className="hidden xl:inline">Zen</span>
            </button>

            <WindowControls theme={theme} variant="capsule" />
          </div>
        </div>

        {/* 架构画布激活 Flow Lens 后浮现的极简步进条（时序模式下已直接融入顶栏单排，彻底消除双排重叠感） */}
        {activeFlow !== undefined && !isSequenceMode && (
          <div
            className={`pointer-events-auto flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs backdrop-blur-md ${capsuleClass}`}
          >
            <button
              type="button"
              onClick={() => stepActiveFlow(-1)}
              className={`flex h-6 w-6 items-center justify-center rounded-full transition ${subtleBtnClass}`}
              title="上一步 (←)"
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
              全链路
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
              title="下一步 (→)"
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
              onClick={() => setSequencePreviewMode(!sequencePreviewMode)}
              className={`inline-flex h-6 items-center gap-1 rounded-full px-2 font-mono text-[10.5px] transition ${
                sequencePreviewMode || activeView?.kind === 'flow'
                  ? 'bg-violet-500/20 text-violet-300 font-semibold'
                  : subtleBtnClass
              }`}
              title="切换当前业务链路的交互式时序图视图（瞬态零写盘）"
            >
              <Route className="h-3 w-3" />
              <span>时序图</span>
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
              title="打开或收起业务链路步骤编排面板"
            >
              <Pencil className="h-3 w-3" />
              <span>{flowRecordingMode ? '录制中' : '编排'}</span>
            </button>
          </div>
        )}
      </div>

      {/* 左下悬浮微件：缩放百分比 +（架构视图下）三档 LOD / 自动布局 / 域摘要 / 地图 + 自适应画布 */}
      <div
        data-testid="bottom-zoom-bar"
        style={{
          bottom: `${drawerOpen ? drawerHeight + 40 : 40}px`,
          left: `${leftNavOpen ? 320 : 56}px`,
        }}
        className={`fixed z-30 flex h-10 items-center gap-1 rounded-full border px-2 font-sans text-[11px] leading-none backdrop-blur-md ${capsuleClass}`}
      >
            <span className="inline-flex h-7 w-11 items-center justify-center font-mono font-semibold tabular-nums leading-none">
              {zoomPercent}%
            </span>
            <span className={`h-3.5 w-px ${dividerClass}`} />

            {!isSequenceMode && (
              <>
                <button
                  type="button"
                  onClick={() => applyZoomPreset(0.4)}
                  className={`inline-flex h-7 items-center rounded-full px-2 leading-none transition ${
                    currentLod === 'macro'
                      ? 'bg-sky-500/20 text-sky-400 font-semibold'
                      : subtleBtnClass
                  }`}
                  title="远景鸟瞰 LOD (< 50%，点击缩至 40%)"
                >
                  鸟瞰
                </button>

                <button
                  type="button"
                  onClick={() => applyZoomPreset(1)}
                  className={`inline-flex h-7 items-center rounded-full px-2 leading-none transition ${
                    currentLod === 'standard'
                      ? 'bg-sky-500/20 text-sky-400 font-semibold'
                      : subtleBtnClass
                  }`}
                  title="中景常规 LOD (50% - 125%，点击恢复 100%)"
                >
                  常规
                </button>

                <button
                  type="button"
                  onClick={() => applyZoomPreset(1.4)}
                  className={`inline-flex h-7 items-center rounded-full px-2 leading-none transition ${
                    currentLod === 'detail'
                      ? 'bg-sky-500/20 text-sky-400 font-semibold'
                      : subtleBtnClass
                  }`}
                  title="近景深潜 LOD (> 125%，点击放大至 140%)"
                >
                  深潜
                </button>

                <span className={`h-3.5 w-px ${dividerClass}`} />
              </>
            )}

            <button
              type="button"
              onClick={onFitView}
              className={`inline-flex h-7 items-center rounded-full px-2 leading-none transition ${subtleBtnClass}`}
              title="自适应画布 (0)"
            >
              自适应
            </button>

            {!isSequenceMode && (
              <>
                <button
                  type="button"
                  data-testid="bottom-auto-layout-btn"
                  onClick={() => {
                    autoLayoutActiveView('auto');
                    requestAnimationFrame(() => onFitView());
                  }}
                  className={`inline-flex h-7 items-center rounded-full px-2 leading-none transition ${subtleBtnClass}`}
                  title="一键智能自动布局（语义分层 + 零重叠 + 居中对齐，支持 Cmd/Ctrl+Z 撤销）"
                >
                  自动布局
                </button>

                <span className={`h-3.5 w-px ${dividerClass}`} />

                {activeView?.kind !== 'er' && (
                  <button
                    type="button"
                    onClick={toggleDomainSummaryMode}
                    className={`inline-flex h-7 items-center rounded-full px-2 leading-none transition ${
                      domainSummaryMode
                        ? 'bg-violet-500/20 text-violet-300 font-semibold'
                        : subtleBtnClass
                    }`}
                    title="切换 Domain 域级摘要折叠（适用于 100+ 节点大规模架构图）"
                  >
                    域摘要
                  </button>
                )}

                <button
                  type="button"
                  onClick={toggleMinimap}
                  className={`flex h-7 w-7 items-center justify-center rounded-full transition ${
                    minimapOpen ? 'bg-sky-500/20 text-sky-400' : subtleBtnClass
                  }`}
                  title="按需显隐画布迷你概览图 (M)"
                >
                  <MapIcon className="h-3.5 w-3.5" />
                </button>
              </>
            )}
          </div>
    </>
  );
}
