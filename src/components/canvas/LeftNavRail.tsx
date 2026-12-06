import { useMemo, useState } from 'react';
import {
  Boxes,
  ChevronsLeft,
  Cpu,
  History,
  Layers,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Route,
  Scale,
  Search,
  Settings,
  Shapes,
  X,
} from 'lucide-react';
import { getViewRuleProfile } from '../../core/engine/viewRules';
import type { EntityKind } from '../../core/schema/types';
import { useWorkspaceStore, type LeftNavTab } from '../../store/useWorkspaceStore';
import { useI18n } from '../../utils/i18n';
import { computeVisibleCanvasRect } from './canvasHelpers';
import {
  getCacheKeyPresets,
  getErTablePresets,
  getEventSchemaPresets,
  getPaletteTemplates,
  getServiceComponentPresets,
} from './palettePresets';
import { VersionHistorySidebarPane } from './VersionHistorySidebarPane';
import { AdrsTabPane } from './leftnav/AdrsTabPane';
import { EntitiesTabPane } from './leftnav/EntitiesTabPane';
import { FlowsTabPane } from './leftnav/FlowsTabPane';
import {
  DND_COMPONENT_PRESET_MIME,
  DND_ENTITY_KIND_MIME,
  DND_EXISTING_ENTITY_MIME,
} from './leftnav/navIcons';
import { PaletteTabPane } from './leftnav/PaletteTabPane';
import { ViewsTabPane } from './leftnav/ViewsTabPane';

export {
  DND_COMPONENT_PRESET_MIME,
  DND_ENTITY_KIND_MIME,
  DND_EXISTING_ENTITY_MIME,
};

export function LeftNavRail() {
  const workspace = useWorkspaceStore((s) => s.workspace);
  const activeViewId = useWorkspaceStore((s) => s.activeViewId);
  const sequencePreviewMode = useWorkspaceStore((s) => s.sequencePreviewMode);
  const leftNavOpen = useWorkspaceStore((s) => s.leftNavOpen);
  const leftNavTab = useWorkspaceStore((s) => s.leftNavTab);
  const editingAdrId = useWorkspaceStore((s) => s.editingAdrId);
  const drawerOpen = useWorkspaceStore((s) => s.drawerOpen);
  const drawerHeight = useWorkspaceStore((s) => s.drawerHeight);
  const hasDirtyFiles = useWorkspaceStore((s) => s.fileStatuses.some((f) => f.dirty));
  const versionHistoryCount = useWorkspaceStore((s) => s.versionHistory.entries.length);
  const theme = useWorkspaceStore((s) => s.theme);
  const zenMode = useWorkspaceStore((s) => s.zenMode);

  const toggleLeftNav = useWorkspaceStore((s) => s.toggleLeftNav);
  const selectLeftNavTab = useWorkspaceStore((s) => s.selectLeftNavTab);
  const closeLeftNav = useWorkspaceStore((s) => s.closeLeftNav);
  const openMcpConfig = useWorkspaceStore((s) => s.openMcpConfig);
  const openSettings = useWorkspaceStore((s) => s.openSettings);
  const createEntityAtPosition = useWorkspaceStore((s) => s.createEntityAtPosition);
  const setSequenceParticipantPickerOpen = useWorkspaceStore(
    (s) => s.setSequenceParticipantPickerOpen,
  );
  const openAdrEditor = useWorkspaceStore((s) => s.openAdrEditor);
  const { tr, locale } = useI18n();
  const serviceComponentPresets = useMemo(() => getServiceComponentPresets(locale), [locale]);
  const erTablePresets = useMemo(() => getErTablePresets(locale), [locale]);
  const cacheKeyPresets = useMemo(() => getCacheKeyPresets(locale), [locale]);
  const eventSchemaPresets = useMemo(() => getEventSchemaPresets(locale), [locale]);
  const paletteTemplates = useMemo(() => getPaletteTemplates(locale), [locale]);

  const [queryByTab, setQueryByTab] = useState<Partial<Record<LeftNavTab, string>>>({});
  const query = queryByTab[leftNavTab] ?? '';
  const setQuery = (next: string): void => {
    setQueryByTab((prev) => ({ ...prev, [leftNavTab]: next }));
  };

  const allAdrsCount = useMemo(
    () => Object.keys(workspace.model.adrs ?? {}).length,
    [workspace.model.adrs],
  );
  const hasProposedAdr = useMemo(
    () => Object.values(workspace.model.adrs ?? {}).some((a) => a.status === 'proposed'),
    [workspace.model.adrs],
  );

  if (zenMode) return null;

  const activeView = workspace.views[activeViewId];
  const activeRuleProfile =
    activeView !== undefined ? getViewRuleProfile(workspace.model, activeView) : null;

  const isDark = theme === 'dark';
  const railClass = isDark
    ? 'bg-[#0D131F]/95 border-[#1F2937] text-slate-400'
    : 'bg-slate-100/95 border-slate-200 text-slate-500';
  const panelClass = isDark
    ? 'bg-[#111827]/95 border-[#1F2937] text-slate-200 shadow-2xl shadow-black/45'
    : 'bg-white/95 border-slate-200 text-slate-800 shadow-xl shadow-slate-900/10';
  const borderClass = isDark ? 'border-[#1F2937]' : 'border-slate-200';
  const mutedText = isDark ? 'text-slate-400' : 'text-slate-500';
  const inputClass = isDark
    ? 'border-[#1F2937] bg-[#0B0F17] text-slate-100 placeholder:text-slate-500 focus:border-sky-500'
    : 'border-slate-300 bg-slate-50 text-slate-900 placeholder:text-slate-400 focus:border-sky-500';

  const navItems: Array<{
    id: LeftNavTab;
    label: string;
    icon: React.ReactNode;
    dot?: boolean;
  }> = [
    { id: 'views', label: tr('视图树 (Views)', 'Views'), icon: <Layers className="h-4 w-4" /> },
    { id: 'palette', label: tr('实体模型组件库 (拖入画布)', 'Component Palette (Drag to Canvas)'), icon: <Shapes className="h-4 w-4" /> },
    { id: 'entities', label: tr('已有模型实体 (Entities)', 'Entities'), icon: <Boxes className="h-4 w-4" /> },
    { id: 'flows', label: tr('业务链路 (Flows)', 'Business Flows'), icon: <Route className="h-4 w-4" /> },
    {
      id: 'adrs',
      label: tr('架构决策 (ADRs)', 'Architecture Decisions (ADRs)'),
      icon: <Scale className="h-4 w-4" />,
      dot: hasProposedAdr,
    },
    {
      id: 'versions',
      label: tr('版本与快照 (保存 / 对比 / 回退)', 'Versions & Snapshots (Save / Diff / Rollback)'),
      icon: <History className="h-4 w-4" />,
      dot: hasDirtyFiles,
    },
  ];

  const paletteHeaderTitle =
    sequencePreviewMode || activeRuleProfile?.contextKind === 'flow_sequence'
      ? tr('时序图组件', 'Sequence Components')
      : activeRuleProfile?.contextKind === 'service_l3'
        ? tr(
            `服务内部模块 (${serviceComponentPresets.length + 1})`,
            `Service Modules (${serviceComponentPresets.length + 1})`,
          )
        : activeRuleProfile?.contextKind === 'er_schema'
          ? tr(
              `ER 关系表原语 (${erTablePresets.length})`,
              `ER Table Primitives (${erTablePresets.length})`,
            )
          : activeRuleProfile?.contextKind === 'cache_schema'
            ? tr(
                `Cache 键空间原语 (${cacheKeyPresets.length})`,
                `Cache Key Primitives (${cacheKeyPresets.length})`,
              )
            : activeRuleProfile?.contextKind === 'event_schema'
              ? tr(
                  `Event 契约原语 (${eventSchemaPresets.length})`,
                  `Event Schema Primitives (${eventSchemaPresets.length})`,
                )
              : activeRuleProfile?.contextKind === 'data_lineage'
                ? tr(
                    `跨存储数据原语 (${erTablePresets.length + cacheKeyPresets.length + eventSchemaPresets.length})`,
                    `Cross-Store Primitives (${erTablePresets.length + cacheKeyPresets.length + eventSchemaPresets.length})`,
                  )
                : tr(
                    `系统架构实体 (${activeRuleProfile?.allowedEntityKinds.length ?? paletteTemplates.length})`,
                    `Architecture Entities (${activeRuleProfile?.allowedEntityKinds.length ?? paletteTemplates.length})`,
                  );

  const panelBottomPx = drawerOpen ? drawerHeight + 28 : 28;
  const tabHeaderLabel: Record<LeftNavTab, string> = {
    views: tr(
      `视图 (${Object.keys(workspace.views).length} 已存)`,
      `Views (${Object.keys(workspace.views).length} saved)`,
    ),
    palette: paletteHeaderTitle,
    entities: tr(
      `实体 (${Object.keys(workspace.model.entities).length})`,
      `Entities (${Object.keys(workspace.model.entities).length})`,
    ),
    flows: tr(
      `链路 (${Object.keys(workspace.model.flows).length})`,
      `Flows (${Object.keys(workspace.model.flows).length})`,
    ),
    adrs: tr(`决策 ADR (${allAdrsCount})`, `ADRs (${allAdrsCount})`),
    versions:
      versionHistoryCount > 0
        ? tr(`版本 (${versionHistoryCount})`, `Versions (${versionHistoryCount})`)
        : tr('版本与快照', 'Versions & Snapshots'),
  };

  const paneProps = { query, isDark, borderClass, mutedText, inputClass };

  return (
    <>
      {/* 左侧一列常驻极窄图标导航栏（44px Activity Rail，紧贴 40px 顶栏下沿至 28px 底部状态条） */}
      <nav
        data-testid="left-nav-rail"
        aria-label={tr('主导航栏', 'Primary Navigation')}
        className={`fixed bottom-[28px] left-0 top-[40px] z-[35] flex w-[44px] flex-col items-center justify-between border-r py-2 select-none backdrop-blur-md ${railClass}`}
      >
        <div className="flex w-full flex-col items-center gap-1">
          {navItems.map((item) => {
            const active = leftNavOpen && leftNavTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                data-testid={`left-nav-btn-${item.id}`}
                onClick={() => selectLeftNavTab(item.id)}
                className={`relative flex h-9 w-full items-center justify-center transition ${
                  active
                    ? 'text-sky-400'
                    : isDark
                      ? 'hover:bg-slate-800/70 hover:text-slate-100'
                      : 'hover:bg-slate-200/80 hover:text-slate-900'
                }`}
                title={item.label}
              >
                {active && (
                  <span className="absolute bottom-1.5 left-0 top-1.5 w-[2.5px] rounded-r bg-sky-400" />
                )}
                {item.icon}
                {item.dot === true && (
                  <span className="absolute right-2.5 top-2 h-1.5 w-1.5 rounded-full bg-amber-400" />
                )}
              </button>
            );
          })}
        </div>

        <div className="flex w-full flex-col items-center gap-1">
          <button
            type="button"
            onClick={openMcpConfig}
            className={`flex h-8 w-8 items-center justify-center rounded-lg transition ${
              isDark
                ? 'hover:bg-slate-800 hover:text-slate-100'
                : 'hover:bg-slate-200 hover:text-slate-900'
            }`}
            title={tr('本地 MCP Server 配置', 'Local MCP Server Config')}
          >
            <Cpu className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => openSettings('appearance')}
            className={`flex h-8 w-8 items-center justify-center rounded-lg transition ${
              isDark
                ? 'hover:bg-slate-800 hover:text-slate-100'
                : 'hover:bg-slate-200 hover:text-slate-900'
            }`}
            title={tr('设置中心', 'Settings')}
          >
            <Settings className="h-4 w-4" />
          </button>
          <div className={`my-0.5 h-px w-5 ${isDark ? 'bg-slate-800' : 'bg-slate-300'}`} />
          <button
            type="button"
            data-testid="left-nav-toggle"
            onClick={toggleLeftNav}
            className={`flex h-8 w-8 items-center justify-center rounded-lg transition ${
              leftNavOpen
                ? 'bg-sky-500/15 text-sky-400'
                : isDark
                  ? 'hover:bg-slate-800 hover:text-slate-100'
                  : 'hover:bg-slate-200 hover:text-slate-900'
            }`}
            title={
              leftNavOpen
                ? tr('收起导航面板 ([)', 'Collapse Navigation ([)')
                : tr('展开导航面板 ([)', 'Expand Navigation ([)')
            }
          >
            {leftNavOpen ? (
              <PanelLeftClose className="h-4 w-4" />
            ) : (
              <PanelLeftOpen className="h-4 w-4" />
            )}
          </button>
        </div>
      </nav>

      {/* 默认收起、点击展开的 264px 毛玻璃悬浮面板（贴合 40px 顶栏下沿，绝不挤压画布 flex 坐标） */}
      {leftNavOpen && (
        <aside
          data-testid="left-nav-panel"
          style={{ bottom: `${panelBottomPx}px` }}
          className={`fixed left-[44px] top-[40px] z-[34] flex w-[264px] flex-col border-r backdrop-blur-xl ${panelClass}`}
        >
          {/* 面板顶栏 */}
          <div className={`flex h-11 shrink-0 items-center justify-between border-b px-3 ${borderClass}`}>
            <div className="flex min-w-0 items-center gap-2">
              <span className="truncate font-sans text-[12.5px] font-semibold tracking-tight">
                {tabHeaderLabel[leftNavTab]}
              </span>
              {leftNavTab === 'palette' && (
                <span
                  className={`shrink-0 rounded px-1.5 py-0.5 font-mono text-[9.5px] font-medium ${
                    isDark
                      ? 'bg-violet-500/20 text-violet-300'
                      : 'bg-violet-100 text-violet-700'
                  }`}
                >
                  {tr('拖放', 'Drag')}
                </span>
              )}
            </div>
            <div className="flex items-center gap-1">
              {leftNavTab === 'entities' && (
                <button
                  type="button"
                  onClick={() => {
                    if (
                      sequencePreviewMode ||
                      activeRuleProfile?.contextKind === 'flow_sequence'
                    ) {
                      setSequenceParticipantPickerOpen(true);
                      return;
                    }
                    const snap = useWorkspaceStore.getState();
                    const vp = snap.viewports[activeViewId] ?? {
                      x: 100,
                      y: 80,
                      zoom: 1,
                    };
                    const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
                    const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
                    const visibleRect = computeVisibleCanvasRect(vw, vh, {
                      zenMode: snap.zenMode,
                      leftNavOpen: snap.leftNavOpen,
                      inspectorOpen:
                        snap.inspectorOpen &&
                        (snap.selectedEntityId !== null || snap.selectedEdgeId !== null),
                      inspectorWidth: snap.inspectorWidth,
                      flowEditorOpen: snap.flowEditorOpen && snap.activeFlowId !== null,
                      drawerOpen: snap.drawerOpen,
                      drawerHeight: snap.drawerHeight,
                    });
                    const wx = (visibleRect.centerX - vp.x) / vp.zoom - 110;
                    const wy = (visibleRect.centerY - vp.y) / vp.zoom - 45;
                    const quickKind: EntityKind =
                      activeRuleProfile?.contextKind === 'cache_schema'
                        ? 'cache_key'
                        : activeRuleProfile?.contextKind === 'event_schema'
                          ? 'event_schema'
                          : activeRuleProfile?.contextKind === 'er_schema' ||
                              activeRuleProfile?.contextKind === 'data_lineage'
                            ? 'table'
                            : activeRuleProfile?.contextKind === 'service_l3'
                              ? 'component'
                              : 'service';
                    createEntityAtPosition(quickKind, wx, wy);
                  }}
                  className="inline-flex items-center gap-1 rounded border border-sky-500/40 bg-sky-500/15 px-1.5 py-0.5 font-mono text-[10px] text-sky-400 hover:bg-sky-500/25"
                  title={
                    sequencePreviewMode || activeRuleProfile?.contextKind === 'flow_sequence'
                      ? tr(
                          '打开参与者选择器以新建服务 / DB / MQ 生命线',
                          'Open participant picker to add Service / DB / MQ lifeline',
                        )
                      : tr(
                          '在画布中心快速新建实体（也可按 N 选择类型）',
                          'Quickly create entity at canvas center (or press N to pick type)',
                        )
                  }
                >
                  <Plus className="h-3 w-3" />
                  <span>{tr('新建', 'New')}</span>
                </button>
              )}
              {leftNavTab === 'adrs' && editingAdrId === null && (
                <button
                  type="button"
                  onClick={() => openAdrEditor('__new__')}
                  className="inline-flex items-center gap-1 rounded border border-sky-500/40 bg-sky-500/15 px-1.5 py-0.5 font-mono text-[10px] text-sky-400 hover:bg-sky-500/25"
                  title={tr('新建架构决策记录 ADR', 'New Architecture Decision Record (ADR)')}
                >
                  <Plus className="h-3 w-3" />
                  <span>{tr('新建', 'New')}</span>
                </button>
              )}
              <button
                type="button"
                onClick={closeLeftNav}
                className="rounded p-1 opacity-60 hover:bg-slate-500/20 hover:opacity-100"
                title={tr('收起面板 ([)', 'Collapse Panel ([)')}
              >
                <ChevronsLeft className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          {/* 实时过滤输入（ADR 编辑态与版本管理页签隐藏） */}
          {!(leftNavTab === 'adrs' && editingAdrId !== null) && leftNavTab !== 'versions' && (
            <div className={`border-b px-2.5 py-2 ${borderClass}`}>
              <div className="relative flex items-center">
                <Search className={`pointer-events-none absolute left-2.5 h-3.5 w-3.5 ${mutedText}`} />
                <input
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder={
                    leftNavTab === 'palette'
                      ? tr('筛选实体原语…', 'Filter primitives…')
                      : tr('快速过滤名称 / ID…', 'Filter by name / ID…')
                  }
                  className={`w-full rounded-lg border py-1.5 pl-8 pr-6 text-[11.5px] outline-none ${inputClass}`}
                />
                {query !== '' && (
                  <button
                    type="button"
                    onClick={() => setQuery('')}
                    className="absolute right-1.5 rounded p-0.5 opacity-60 hover:opacity-100"
                  >
                    <X className="h-3 w-3" />
                  </button>
                )}
              </div>
            </div>
          )}

          {/* 主列表 / 编辑器内容区 */}
          <div className="scroll-stable min-h-0 flex-1 overflow-y-auto py-2 pl-2.5 pr-0.5 text-xs">
            {leftNavTab === 'views' && <ViewsTabPane {...paneProps} />}
            {leftNavTab === 'palette' && <PaletteTabPane {...paneProps} />}
            {leftNavTab === 'entities' && <EntitiesTabPane {...paneProps} />}
            {leftNavTab === 'flows' && <FlowsTabPane {...paneProps} />}
            {leftNavTab === 'adrs' && <AdrsTabPane {...paneProps} />}
            {leftNavTab === 'versions' && <VersionHistorySidebarPane />}
          </div>
        </aside>
      )}
    </>
  );
}
