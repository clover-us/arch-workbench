import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Box,
  Columns3,
  CornerDownLeft,
  Layers,
  Route,
  Search,
  Sparkles,
  X,
} from 'lucide-react';
import {
  buildCommandPaletteItems,
  searchCommandPalette,
  type CommandItemCategory,
  type CommandPaletteItem,
} from '../../store/commandSearch';
import { useWorkspaceStore } from '../../store/useWorkspaceStore';
import {
  copyViewPngToClipboard,
  downloadDualThemePng,
  downloadDualThemeSvg,
} from '../../utils/exportDownload';
import { useI18n } from '../../utils/i18n';
import { isImeComposing } from '../../utils/ime';

interface CommandPaletteProps {
  onFitView: () => void;
}

/**
 * 外层薄壳：仅挂全局 Cmd/Ctrl+K 监听，关闭态不订阅 workspace、不构建全量命令列表。
 */
export function CommandPalette({ onFitView }: CommandPaletteProps) {
  const open = useWorkspaceStore((s) => s.commandPaletteOpen);
  const toggleCommandPalette = useWorkspaceStore((s) => s.toggleCommandPalette);

  // 全局监听 Cmd/Ctrl + K 唤起或关闭命令面板（避免叠加穿透 Settings / MCP 弹窗）
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      const isMod = e.metaKey || e.ctrlKey;
      if (isMod && e.key.toLowerCase() === 'k') {
        const snap = useWorkspaceStore.getState();
        if (
          !snap.commandPaletteOpen &&
          (snap.settingsOpen || snap.mcpConfigOpen || snap.workspaceOpenPrompt !== null)
        ) {
          return;
        }
        e.preventDefault();
        toggleCommandPalette();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [toggleCommandPalette]);

  if (!open) return null;
  return <CommandPaletteDialog onFitView={onFitView} />;
}

function CommandPaletteDialog({ onFitView }: CommandPaletteProps) {
  const workspace = useWorkspaceStore((s) => s.workspace);
  const activeViewId = useWorkspaceStore((s) => s.activeViewId);
  const activeFlowId = useWorkspaceStore((s) => s.activeFlowId);
  const routingXRayEnabled = useWorkspaceStore((s) => s.routingXRayEnabled);
  const theme = useWorkspaceStore((s) => s.theme);

  const closeCommandPalette = useWorkspaceStore((s) => s.closeCommandPalette);
  const focusEntityInWorkspace = useWorkspaceStore((s) => s.focusEntityInWorkspace);
  const setActiveView = useWorkspaceStore((s) => s.setActiveView);
  const setActiveFlow = useWorkspaceStore((s) => s.setActiveFlow);
  const toggleRoutingXRay = useWorkspaceStore((s) => s.toggleRoutingXRay);
  const toggleTheme = useWorkspaceStore((s) => s.toggleTheme);
  const toggleStyleMode = useWorkspaceStore((s) => s.toggleStyleMode);
  const toggleZenMode = useWorkspaceStore((s) => s.toggleZenMode);
  const openDrawer = useWorkspaceStore((s) => s.openDrawer);
  const openMcpConfig = useWorkspaceStore((s) => s.openMcpConfig);
  const openSettings = useWorkspaceStore((s) => s.openSettings);
  const toggleLeftNav = useWorkspaceStore((s) => s.toggleLeftNav);
  const selectLeftNavTab = useWorkspaceStore((s) => s.selectLeftNavTab);
  const goHome = useWorkspaceStore((s) => s.goHome);
  const resetAllManualRoutes = useWorkspaceStore((s) => s.resetAllManualRoutes);
  const autoLayoutActiveView = useWorkspaceStore((s) => s.autoLayoutActiveView);
  const pickAndOpenLocalWorkspace = useWorkspaceStore((s) => s.pickAndOpenLocalWorkspace);
  const routerOptions = useWorkspaceStore((s) => s.routerOptions);
  const { tr, locale } = useI18n();

  const categoryLabels = useMemo<Record<CommandItemCategory, string>>(
    () => ({
      action: tr('动作指令', 'Action'),
      flow: tr('业务链路', 'Flow'),
      view: tr('画布视图', 'View'),
      entity: tr('架构实体', 'Entity'),
      member: tr('字段 / 成员', 'Member'),
    }),
    [tr],
  );

  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const resultListRef = useRef<HTMLDivElement | null>(null);

  // 挂载即自动聚焦
  useEffect(() => {
    const raf = requestAnimationFrame(() => {
      inputRef.current?.focus();
    });
    return () => cancelAnimationFrame(raf);
  }, []);

  const allItems = useMemo(
    () => buildCommandPaletteItems(workspace, activeFlowId, routingXRayEnabled, locale),
    [workspace, activeFlowId, routingXRayEnabled, locale],
  );

  const results = useMemo(
    () => searchCommandPalette(allItems, query, 24),
    [allItems, query],
  );

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  useEffect(() => {
    const listEl = resultListRef.current;
    if (listEl === null) return;
    const activeEl = listEl.querySelector<HTMLElement>(`[data-cmd-index="${activeIndex}"]`);
    activeEl?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex, results.length]);

  const executeItem = useCallback(
    (item: CommandPaletteItem) => {
      closeCommandPalette();

      if (item.category === 'entity' && item.entityId !== undefined) {
        focusEntityInWorkspace(item.entityId, false);
        return;
      }

      if (item.category === 'member' && item.entityId !== undefined) {
        // 搜索命中表字段或成员时直接聚焦并放大至深潜细节档位
        focusEntityInWorkspace(item.entityId, true);
        return;
      }

      if (item.category === 'view' && item.viewId !== undefined) {
        setActiveView(item.viewId);
        return;
      }

      if (item.category === 'flow' && item.flowId !== undefined) {
        const currentView = workspace.views[activeViewId];
        if (currentView?.kind === 'er') {
          const archView = Object.values(workspace.views).find(
            (v) => v.kind === 'architecture',
          );
          if (archView !== undefined) {
            setActiveView(archView.id);
          }
        }
        setActiveFlow(item.flowId);
        return;
      }

      switch (item.actionId) {
        case 'toggle_xray':
          toggleRoutingXRay();
          break;
        case 'toggle_visual_diff': {
          const st = useWorkspaceStore.getState();
          if (st.visualDiff.active) {
            st.closeVisualDiff();
          } else {
            void st.openVisualDiff();
          }
          break;
        }
        case 'toggle_version_history': {
          void useWorkspaceStore.getState().toggleVersionHistory();
          break;
        }
        case 'fit_view':
          onFitView();
          break;
        case 'toggle_theme':
          toggleTheme();
          break;
        case 'toggle_style':
          toggleStyleMode();
          break;
        case 'toggle_zen':
          toggleZenMode();
          break;
        case 'open_yaml':
          openDrawer('yaml');
          break;
        case 'open_sql':
          openDrawer('sql');
          break;
        case 'open_assets':
          openDrawer('assets');
          break;
        case 'open_lint':
          openDrawer('lint');
          break;
        case 'clear_flow':
          setActiveFlow(null);
          break;
        case 'open_export_modal':
          useWorkspaceStore.getState().openExportModal('image');
          break;
        case 'copy_png_clipboard': {
          const snap = useWorkspaceStore.getState();
          void copyViewPngToClipboard(workspace, activeViewId, snap.theme, 2, {
            routerOptions,
            includeGrid: false,
            includeFooter: false,
            styleMode: snap.styleMode,
            includeDomainLanes: snap.sequenceShowDomainLanes,
          }).then((res) => {
            if (res.cancelled !== true) {
              snap.showExportToast({
                type: res.ok ? 'ok' : 'err',
                message: res.message,
              });
            }
          });
          break;
        }
        case 'export_dual_svg':
          void downloadDualThemeSvg(workspace, activeViewId, { routerOptions });
          break;
        case 'export_dual_png':
          void downloadDualThemePng(workspace, activeViewId, { routerOptions });
          break;
        case 'reset_all_routes':
          resetAllManualRoutes();
          break;
        case 'auto_layout_smart':
          autoLayoutActiveView('auto');
          requestAnimationFrame(() => onFitView());
          break;
        case 'auto_layout_lr':
          autoLayoutActiveView('LR');
          requestAnimationFrame(() => onFitView());
          break;
        case 'auto_layout_tb':
          autoLayoutActiveView('TB');
          requestAnimationFrame(() => onFitView());
          break;
        case 'open_local_workspace':
          void pickAndOpenLocalWorkspace();
          break;
        case 'scan_local_repo': {
          openDrawer('assets');
          const st = useWorkspaceStore.getState();
          void st
            .scanMountedLocalRepoToStaging()
            .then((res) => {
              st.showExportToast({
                type: 'ok',
                message: tr(
                  `整仓扫描完成：命中 ${res.scannedAssetCount} 份资产，生成 ${res.summary.pendingCount} 条待审候选`,
                  `Repository scan complete: ${res.scannedAssetCount} assets found, ${res.summary.pendingCount} staging candidates generated`,
                ),
              });
            })
            .catch((err: unknown) => {
              st.showExportToast({
                type: 'err',
                message: err instanceof Error ? err.message : String(err),
              });
            });
          break;
        }
        case 'open_ai_collab':
          openSettings('ai');
          break;
        case 'open_overlay_manager':
          useWorkspaceStore.getState().openOverlayManager();
          break;
        case 'open_mcp_config':
          openMcpConfig();
          break;
        case 'open_settings':
          openSettings();
          break;
        case 'toggle_left_nav':
          toggleLeftNav();
          break;
        case 'open_adr_manager':
          selectLeftNavTab('adrs');
          break;
        case 'go_home':
          goHome();
          break;
        default:
          break;
      }
    },
    [
      activeViewId,
      autoLayoutActiveView,
      closeCommandPalette,
      focusEntityInWorkspace,
      goHome,
      onFitView,
      openDrawer,
      openMcpConfig,
      openSettings,
      pickAndOpenLocalWorkspace,
      resetAllManualRoutes,
      routerOptions,
      selectLeftNavTab,
      setActiveFlow,
      setActiveView,
      toggleLeftNav,
      toggleRoutingXRay,
      toggleStyleMode,
      toggleTheme,
      toggleZenMode,
      tr,
      workspace,
    ],
  );

  const isDark = theme === 'dark';
  const modalClass = isDark
    ? 'bg-[#111827]/95 border-[#1F2937] text-slate-100 shadow-2xl shadow-black/70'
    : 'bg-white/95 border-slate-200 text-slate-900 shadow-2xl shadow-slate-900/15';
  const borderClass = isDark ? 'border-slate-800' : 'border-slate-200';
  const mutedText = isDark ? 'text-slate-400' : 'text-slate-500';

  const renderIcon = (cat: CommandItemCategory): React.ReactNode => {
    switch (cat) {
      case 'action':
        return <Sparkles className="h-3.5 w-3.5 text-sky-400" />;
      case 'flow':
        return <Route className="h-3.5 w-3.5 text-emerald-400" />;
      case 'view':
        return <Layers className="h-3.5 w-3.5 text-indigo-400" />;
      case 'entity':
        return <Box className="h-3.5 w-3.5 text-amber-400" />;
      case 'member':
        return <Columns3 className="h-3.5 w-3.5 text-rose-400" />;
    }
  };

  return (
    <div
      data-testid="command-palette"
      role="dialog"
      aria-modal="true"
      aria-label={tr('全局命令面板', 'Command Palette')}
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/50 px-4 pt-[12vh] backdrop-blur-sm"
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) {
          closeCommandPalette();
        }
      }}
    >
      <div
        className={`flex w-full max-w-xl flex-col overflow-hidden rounded-2xl border backdrop-blur-xl ${modalClass}`}
      >
        {/* 搜索框 */}
        <div className={`flex items-center gap-2.5 border-b px-4 py-3 ${borderClass}`}>
          <Search className={`h-4 w-4 shrink-0 ${mutedText}`} />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              // 输入法组词中的 Enter 用于确认候选词，绝不能执行命令（命令含删除/重排）
              if (isImeComposing(e)) return;
              if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                closeCommandPalette();
                return;
              }
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                e.stopPropagation();
                setActiveIndex((idx) =>
                  results.length === 0 ? 0 : (idx + 1) % results.length,
                );
                return;
              }
              if (e.key === 'ArrowUp') {
                e.preventDefault();
                e.stopPropagation();
                setActiveIndex((idx) =>
                  results.length === 0
                    ? 0
                    : (idx - 1 + results.length) % results.length,
                );
                return;
              }
              if (e.key === 'Enter') {
                e.preventDefault();
                e.stopPropagation();
                const picked = results[activeIndex];
                if (picked !== undefined) {
                  executeItem(picked);
                }
              }
            }}
            placeholder={tr(
              '搜索实体、字段、业务链路、视图或指令（如「X-Ray」「导出」「设置」）...',
              'Search entities, members, flows, views, or commands (e.g. "X-Ray", "Export", "Settings")...',
            )}
            className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-slate-500"
          />
          <button
            type="button"
            onClick={closeCommandPalette}
            className="rounded p-1 opacity-55 hover:bg-slate-500/20 hover:opacity-100"
            title={tr('关闭 (Esc)', 'Close (Esc)')}
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* 结果列表 */}
        <div ref={resultListRef} className="scroll-stable max-h-[380px] overflow-y-auto py-2 pl-2.5 pr-0.5">
          {results.length === 0 ? (
            <div className={`px-4 py-8 text-center text-xs ${mutedText}`}>
              {tr(
                `未找到匹配「${query}」的实体、字段或指令`,
                `No entities, members, or commands matching "${query}"`,
              )}
            </div>
          ) : (
            results.map((item, idx) => {
              const selected = idx === activeIndex;
              return (
                <button
                  key={item.id}
                  data-cmd-index={idx}
                  type="button"
                  onMouseEnter={() => setActiveIndex(idx)}
                  onClick={() => executeItem(item)}
                  className={`flex w-full items-center justify-between gap-3 rounded-lg px-3 py-2 text-left transition ${
                    selected
                      ? isDark
                        ? 'bg-sky-500/20 text-sky-300'
                        : 'bg-sky-500/15 text-sky-800'
                      : isDark
                        ? 'hover:bg-slate-800/70'
                        : 'hover:bg-slate-100'
                  }`}
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <span className="shrink-0">{renderIcon(item.category)}</span>
                    <div className="min-w-0">
                      <div className="truncate text-xs font-medium">{item.title}</div>
                      <div className={`truncate font-mono text-[10.5px] ${mutedText}`}>
                        {item.subtitle}
                      </div>
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <span className={`font-mono text-[9.5px] ${mutedText}`}>
                      {categoryLabels[item.category]}
                    </span>
                    {item.badge !== undefined && (
                      <span className="rounded bg-slate-500/20 px-1.5 py-0.5 font-mono text-[10px] font-semibold">
                        {item.badge}
                      </span>
                    )}
                  </div>
                </button>
              );
            })
          )}
        </div>

        {/* 底部快捷键提示 */}
        <div
          className={`flex items-center justify-between border-t px-4 py-2 font-mono text-[10px] ${borderClass} ${mutedText}`}
        >
          <div className="flex items-center gap-3">
            <span>{tr('↑↓ 选择', '↑↓ Navigate')}</span>
            <span className="flex items-center gap-1">
              <CornerDownLeft className="h-3 w-3" /> {tr('执行 / 聚焦', 'Run / Focus')}
            </span>
            <span>{tr('Esc 关闭', 'Esc Close')}</span>
          </div>
          <span>{tr('Shift+X 快速切换 Routing X-Ray', 'Shift+X Toggle Routing X-Ray')}</span>
        </div>
      </div>
    </div>
  );
}
