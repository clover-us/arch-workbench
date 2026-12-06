import { useEffect, useState } from 'react';
import {
  AlertCircle,
  Bot,
  Boxes,
  Check,
  CheckCircle2,
  Cpu,
  Download,
  ExternalLink,
  FolderOpen,
  Globe,
  Grid3X3,
  HardDrive,
  Info,
  Keyboard,
  Monitor,
  Moon,
  Palette,
  RefreshCw,
  RotateCcw,
  Sliders,
  Sparkles,
  Sun,
  Trash2,
  X,
} from 'lucide-react';
import { useWorkspaceStore, type SettingsTabId } from '../../store/useWorkspaceStore';
import type {
  PersistDebounceMs,
  ThemePreference,
  ZoomSensitivity,
} from '../../utils/appPreferences';
import {
  isTauriDesktopRuntime,
  tauriEnsureWorkspaceRoot,
  tauriPickWorkspaceDirectory,
  tauriRevealInExplorer,
} from '../../utils/tauriBridge';
import {
  APP_VERSION,
  formatBytes,
  formatDownloadSpeed,
} from '../../utils/updateChecker';
import { isImeComposing, parseBooleanFlag } from '../../utils/ime';
import { useI18n, type I18nKey } from '../../utils/i18n';
import { AiCollabTab } from '../settings/AiCollabTab';
import { McpServerTab } from '../settings/McpServerTab';

type SettingsTab = SettingsTabId;

const TAB_META: ReadonlyArray<{
  id: SettingsTab;
  labelKey: I18nKey;
  subtitleKey: I18nKey;
  icon: typeof Palette;
}> = [
  {
    id: 'appearance',
    labelKey: 'settings.tab.appearance',
    subtitleKey: 'settings.tab.appearance.sub',
    icon: Palette,
  },
  {
    id: 'canvas',
    labelKey: 'settings.tab.canvas',
    subtitleKey: 'settings.tab.canvas.sub',
    icon: Grid3X3,
  },
  {
    id: 'workspace',
    labelKey: 'settings.tab.workspace',
    subtitleKey: 'settings.tab.workspace.sub',
    icon: Sliders,
  },
  {
    id: 'ai',
    labelKey: 'settings.tab.ai',
    subtitleKey: 'settings.tab.ai.sub',
    icon: Bot,
  },
  {
    id: 'mcp',
    labelKey: 'settings.tab.mcp',
    subtitleKey: 'settings.tab.mcp.sub',
    icon: Cpu,
  },
  {
    id: 'shortcuts',
    labelKey: 'settings.tab.shortcuts',
    subtitleKey: 'settings.tab.shortcuts.sub',
    icon: Keyboard,
  },
  {
    id: 'about',
    labelKey: 'settings.tab.about',
    subtitleKey: 'settings.tab.about.sub',
    icon: Info,
  },
];

const SHORTCUT_GROUPS: ReadonlyArray<{
  title: string;
  items: ReadonlyArray<{ keys: string; desc: string }>;
}> = [
  {
    title: '画布导航与视图',
    items: [
      { keys: 'Cmd/Ctrl + K', desc: '打开全局命令面板（搜实体 / 字段 / 链路 / 指令）' },
      { keys: 'Space + Drag', desc: '任意工具模式下按住空格临时抓手平移画布' },
      { keys: '0', desc: '自适应缩放并居中当前视图全部节点（含时序画布）' },
      { keys: '[', desc: '展开 / 收起左侧导航抽屉面板' },
      { keys: 'M', desc: '显隐画布右下角迷你概览导航图' },
      { keys: 'Z', desc: '切换 Zen 全屏纯净阅读模式' },
      { keys: '← / →', desc: '在 Flow Lens 或时序画布中单步演进链路步骤' },
      { keys: 'Esc', desc: '分层退栈：依次关闭重命名 → 菜单 → 工具 → 面板 → 选中 → Zen' },
    ],
  },
  {
    title: '极速建模与编辑',
    items: [
      { keys: 'V / L / P', desc: '切换画布模式：选择 (V) / 推演连线 (L) / 自由落绘 (P)' },
      { keys: 'N', desc: '在画布中心快捷呼出新建节点菜单' },
      { keys: 'Tab', desc: '选中节点时快速派生下游节点并自动连线' },
      { keys: 'F2', desc: '原地内联重命名当前选中卡片' },
      { keys: 'Shift + Drag', desc: '空白处追加框选多节点；拖拽节点时轴向 + 网格锁定' },
      { keys: 'Cmd/Ctrl + A', desc: '全选当前视图全部可见节点' },
      { keys: 'Cmd/Ctrl + D', desc: '快速复制当前选中的节点' },
      { keys: 'Cmd/Ctrl + G', desc: '将多选节点一键生成视觉分组（VisualGroup）' },
      { keys: 'Delete / Backspace', desc: '安全从当前视图移除选中节点或隐藏连线（保留模型，可撤销）' },
      { keys: 'Cmd/Ctrl + Z', desc: '语义 / 视图双轨独立撤销（Shift+Z 或 Cmd/Ctrl+Y 重做）' },
    ],
  },
  {
    title: '高级诊断',
    items: [
      { keys: 'Shift + X', desc: '显隐隐藏路由透视层（Routing X-Ray）' },
    ],
  },
];

/**
 * 外层薄壳：未打开设置弹窗时零订阅 workspace/projects/routerOptions，彻底消除后台重渲染。
 */
export function SettingsModal() {
  const open = useWorkspaceStore((s) => s.settingsOpen);
  if (!open) return null;
  return <SettingsModalDialog />;
}

function SettingsModalDialog() {
  const activeTab = useWorkspaceStore((s) => s.settingsTab);
  const setActiveTab = useWorkspaceStore((s) => s.setSettingsTab);
  const closeSettings = useWorkspaceStore((s) => s.closeSettings);
  const theme = useWorkspaceStore((s) => s.theme);
  const styleMode = useWorkspaceStore((s) => s.styleMode);
  const routerOptions = useWorkspaceStore((s) => s.routerOptions);
  const workspace = useWorkspaceStore((s) => s.workspace);
  const projects = useWorkspaceStore((s) => s.projects);
  const appPreferences = useWorkspaceStore((s) => s.appPreferences);
  const recommendedWorkspaceRoot = useWorkspaceStore((s) => s.recommendedWorkspaceRoot);
  const updateCheckStatus = useWorkspaceStore((s) => s.updateCheckStatus);
  const updateInfo = useWorkspaceStore((s) => s.updateInfo);
  const updateError = useWorkspaceStore((s) => s.updateError);
  const updateDownloadProgress = useWorkspaceStore((s) => s.updateDownloadProgress);

  const setThemePreference = useWorkspaceStore((s) => s.setThemePreference);
  const toggleStyleMode = useWorkspaceStore((s) => s.toggleStyleMode);
  const setRouterOptions = useWorkspaceStore((s) => s.setRouterOptions);
  const setGridSize = useWorkspaceStore((s) => s.setGridSize);
  const updateAppPreferences = useWorkspaceStore((s) => s.updateAppPreferences);
  const resetAppPreferences = useWorkspaceStore((s) => s.resetAppPreferences);
  const clearSandboxProjects = useWorkspaceStore((s) => s.clearSandboxProjects);
  const resolveDefaultWorkspaceRoot = useWorkspaceStore((s) => s.resolveDefaultWorkspaceRoot);
  const scanWorkspaceRoot = useWorkspaceStore((s) => s.scanWorkspaceRoot);
  const checkForUpdates = useWorkspaceStore((s) => s.checkForUpdates);
  const installLatestUpdate = useWorkspaceStore((s) => s.installLatestUpdate);
  const openReleasesPage = useWorkspaceStore((s) => s.openReleasesPage);

  const [confirmClear, setConfirmClear] = useState(false);
  const [resetNotice, setResetNotice] = useState(false);
  const [wsRootStatus, setWsRootStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const [scanningWsRoot, setScanningWsRoot] = useState(false);
  const { locale, t, setLocale } = useI18n();

  useEffect(() => {
    if (isTauriDesktopRuntime()) {
      void resolveDefaultWorkspaceRoot();
    }
  }, [resolveDefaultWorkspaceRoot]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      // 输入法组词中的 Esc 用于取消候选词，不关闭设置弹窗
      if (isImeComposing(e)) return;
      if (e.key === 'Escape') {
        // 若存在嵌套子弹窗（如 MCP 调用记录），交由子弹窗优先退栈，不关闭外层设置弹窗
        if (document.querySelector('[data-nested-modal="true"]') !== null) {
          return;
        }
        e.preventDefault();
        // 捕获阶段拦截并阻止冒泡，避免同一次 Esc 穿透到画布清空选中态
        e.stopPropagation();
        closeSettings();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [closeSettings]);

  const isDark = theme === 'dark';
  const isDesktop = isTauriDesktopRuntime();
  const localCount = projects.filter((p) => p.kind === 'local').length;
  const sandboxCount = projects.filter((p) => p.kind === 'sandbox').length;
  const gridSize = workspace.config.preferences.gridSize;
  const currentTabMeta =
    TAB_META.find((t) => t.id === activeTab) ?? TAB_META[0]!;

  const modalClass = isDark
    ? 'border-white/[0.1] bg-[#11111B] text-slate-100 shadow-2xl shadow-black/80'
    : 'border-slate-200 bg-white text-slate-900 shadow-2xl shadow-slate-900/15';
  const sidebarClass = isDark
    ? 'border-white/[0.07] bg-[#0C0C14]/80'
    : 'border-slate-200/90 bg-slate-50/80';
  const borderClass = isDark ? 'border-white/[0.075]' : 'border-slate-200';
  const cardBg = isDark
    ? 'border-white/[0.075] bg-white/[0.024]'
    : 'border-slate-200/90 bg-slate-50/60';
  const mutedText = isDark ? 'text-slate-400' : 'text-slate-500';
  const segWrap = isDark
    ? 'border-white/[0.08] bg-[#0A0A11]'
    : 'border-slate-200 bg-slate-100/90';
  const segActive = isDark
    ? 'bg-gradient-to-r from-violet-600 to-indigo-500 text-white shadow-sm'
    : 'bg-white text-slate-900 shadow-sm ring-1 ring-slate-200/80';
  const segIdle = isDark
    ? 'text-slate-400 hover:text-slate-200'
    : 'text-slate-600 hover:text-slate-900';

  const handleExportProjectList = (): void => {
    const blob = new Blob([JSON.stringify(projects, null, 2)], {
      type: 'application/json;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `arch-workbench-projects-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const renderToggle = (checked: boolean, onToggle: () => void, label: string) => (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={onToggle}
      className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${
        checked
          ? 'bg-gradient-to-r from-violet-600 to-indigo-500'
          : isDark
            ? 'bg-slate-700/80'
            : 'bg-slate-300'
      }`}
    >
      <span
        className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition-transform ${
          checked ? 'translate-x-[18px]' : 'translate-x-[3px]'
        }`}
      />
    </button>
  );

  return (
    <div
      data-testid="settings-modal"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 px-4 backdrop-blur-sm"
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) {
          closeSettings();
        }
      }}
    >
      <div
        className={`flex h-[640px] max-h-[90vh] w-full max-w-4xl overflow-hidden rounded-2xl border font-sans ${modalClass}`}
      >
        {/* 左侧导航栏 */}
        <aside className={`flex w-52 shrink-0 flex-col justify-between border-r p-3.5 ${sidebarClass}`}>
          <div>
            {/* 顶部迷你品牌标识 */}
            <div className="mb-4 flex items-center gap-2.5 px-2 pt-0.5">
              <div
                className={`flex h-7 w-7 shrink-0 items-center justify-center overflow-hidden rounded-lg border ${
                  isDark
                    ? 'border-white/[0.1] bg-white/[0.04] p-0.5'
                    : 'border-sky-200/80 bg-white'
                }`}
              >
                <img
                  src={isDark ? '/icon.png' : '/icon-light.png'}
                  alt="Arch Workbench"
                  className={isDark ? 'h-full w-full rounded object-cover' : 'h-full w-full object-cover'}
                />
              </div>
              <div className="min-w-0">
                <div className="truncate text-xs font-semibold leading-tight">{t('settings.brandTitle')}</div>
                <div className={`font-mono text-[10px] leading-tight ${mutedText}`}>v{APP_VERSION}</div>
              </div>
            </div>

            <nav className="space-y-1 text-xs">
              {TAB_META.map(({ id, labelKey, icon: Icon }) => {
                const active = activeTab === id;
                return (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setActiveTab(id)}
                    className={`flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left font-medium transition ${
                      active
                        ? isDark
                          ? 'bg-violet-500/18 text-violet-200 ring-1 ring-violet-500/30'
                          : 'bg-white text-violet-700 shadow-sm ring-1 ring-slate-200/90'
                        : `${mutedText} ${
                            isDark
                              ? 'hover:bg-white/[0.045] hover:text-slate-200'
                              : 'hover:bg-slate-200/60 hover:text-slate-900'
                          }`
                    }`}
                  >
                    <Icon className="h-3.5 w-3.5 shrink-0" />
                    <span>{t(labelKey)}</span>
                  </button>
                );
              })}
            </nav>
          </div>

          <div className={`border-t pt-3 ${borderClass}`}>
            <button
              type="button"
              onClick={() => {
                resetAppPreferences();
                setResetNotice(true);
                window.setTimeout(() => setResetNotice(false), 1800);
              }}
              className={`flex w-full items-center justify-center gap-1.5 rounded-xl border px-2.5 py-1.5 text-[11px] font-medium transition ${borderClass} ${mutedText} ${
                isDark ? 'hover:bg-white/[0.05] hover:text-slate-200' : 'hover:bg-white hover:text-slate-900'
              }`}
            >
              {resetNotice ? (
                <>
                  <Check className="h-3 w-3 text-emerald-400" />
                  <span className="text-emerald-400">{t('settings.resetDone')}</span>
                </>
              ) : (
                <>
                  <RotateCcw className="h-3 w-3" />
                  <span>{t('settings.resetDefaults')}</span>
                </>
              )}
            </button>
          </div>
        </aside>

        {/* 右侧主配置区 */}
        <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
          {/* 顶部标题栏 */}
          <div className={`flex shrink-0 items-center justify-between border-b px-6 py-4 ${borderClass}`}>
            <div>
              <h2 className="text-sm font-semibold leading-tight">{t(currentTabMeta.labelKey)}</h2>
              <p className={`mt-1 text-[11.5px] leading-tight ${mutedText}`}>
                {t(currentTabMeta.subtitleKey)}
              </p>
            </div>
            <button
              type="button"
              onClick={closeSettings}
              className={`rounded-lg p-1.5 opacity-60 transition hover:opacity-100 ${
                isDark ? 'hover:bg-white/[0.08]' : 'hover:bg-slate-100'
              }`}
              title="关闭 (Esc)"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {/* 滚动表单内容 */}
          <div className="scroll-stable flex-1 overflow-y-auto py-5 pl-6 pr-4 text-xs">
            {/* 1. 外观与主题 */}
            {activeTab === 'appearance' && (
              <div className="space-y-4">
                {/* 界面语言切换（简体中文 / English） */}
                <div className={`flex flex-wrap items-center justify-between gap-3 rounded-2xl border p-4 ${cardBg}`}>
                  <div>
                    <div className="flex items-center gap-1.5 font-semibold">
                      <Globe className="h-3.5 w-3.5 text-sky-400" />
                      <span>{t('settings.language.title')}</span>
                    </div>
                    <div className={`mt-0.5 text-[11px] ${mutedText}`}>
                      {t('settings.language.desc')}
                    </div>
                  </div>
                  <div className={`inline-flex items-center gap-0.5 rounded-xl border p-0.5 ${segWrap}`}>
                    <button
                      type="button"
                      data-testid="locale-btn-zh"
                      onClick={() => setLocale('zh')}
                      className={`rounded-lg px-3 py-1.5 text-[11px] font-medium leading-none transition ${
                        locale === 'zh' ? segActive : segIdle
                      }`}
                    >
                      简体中文
                    </button>
                    <button
                      type="button"
                      data-testid="locale-btn-en"
                      onClick={() => setLocale('en')}
                      className={`rounded-lg px-3 py-1.5 text-[11px] font-medium leading-none transition ${
                        locale === 'en' ? segActive : segIdle
                      }`}
                    >
                      English
                    </button>
                  </div>
                </div>

                {/* 主题三态选择 */}
                <div className={`rounded-2xl border p-4 ${cardBg}`}>
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <div className="font-semibold">{t('settings.theme.title')}</div>
                      <div className={`mt-0.5 text-[11px] ${mutedText}`}>
                        {t('settings.theme.desc')}
                      </div>
                    </div>
                    <div className={`inline-flex items-center gap-0.5 rounded-xl border p-0.5 ${segWrap}`}>
                      {(
                        [
                          { id: 'system', label: t('settings.theme.system'), icon: Monitor },
                          { id: 'dark', label: t('settings.theme.dark'), icon: Moon },
                          { id: 'light', label: t('settings.theme.light'), icon: Sun },
                        ] as ReadonlyArray<{ id: ThemePreference; label: string; icon: typeof Sun }>
                      ).map(({ id, label, icon: Icon }) => (
                        <button
                          key={id}
                          type="button"
                          onClick={() => setThemePreference(id)}
                          className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-[11px] font-medium leading-none transition ${
                            appPreferences.themePreference === id ? segActive : segIdle
                          }`}
                        >
                          <Icon className="h-3 w-3 shrink-0" />
                          <span>{label}</span>
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* 明暗孪生图标实时预览 */}
                  <div className={`mt-3.5 flex items-center gap-3 border-t pt-3.5 ${borderClass}`}>
                    <div
                      className={`flex flex-1 items-center gap-2.5 rounded-xl border p-2.5 transition ${
                        isDark
                          ? 'border-violet-500/45 bg-[#0A0A12]'
                          : 'border-slate-200/80 bg-[#0E111B]/90 opacity-65'
                      }`}
                    >
                      <img src="/icon.png" alt="Dark icon" className="h-8 w-8 rounded-lg" />
                      <div>
                        <div className="text-[11px] font-medium text-slate-100">暗色主题图标</div>
                        <div className="font-mono text-[10px] text-slate-400">
                          {isDark ? '当前生效' : '暗色时自动启用'}
                        </div>
                      </div>
                    </div>
                    <div
                      className={`flex flex-1 items-center gap-2.5 rounded-xl border p-2.5 transition ${
                        !isDark
                          ? 'border-sky-400/70 bg-white shadow-sm'
                          : 'border-white/[0.08] bg-slate-100/95 opacity-65'
                      }`}
                    >
                      <img src="/icon-light.png" alt="Light icon" className="h-8 w-8 rounded-lg" />
                      <div>
                        <div className="text-[11px] font-medium text-slate-900">亮色主题图标</div>
                        <div className="font-mono text-[10px] text-slate-500">
                          {!isDark ? '当前生效' : '亮色时自动启用'}
                        </div>
                      </div>
                    </div>
                  </div>
                </div>

                {/* 渲染风格（带迷你矢量预览） */}
                <div className={`rounded-2xl border p-4 ${cardBg}`}>
                  <div className="mb-3">
                    <div className="font-semibold">画布渲染风格</div>
                    <div className={`mt-0.5 text-[11px] ${mutedText}`}>
                      无损切换 SVG 滤镜表现，不改动任何实体坐标与连线拐点
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <button
                      type="button"
                      onClick={() => {
                        if (styleMode !== 'engineering') toggleStyleMode();
                      }}
                      className={`flex flex-col rounded-xl border p-3 text-left transition ${
                        styleMode === 'engineering'
                          ? isDark
                            ? 'border-violet-500/60 bg-violet-500/12'
                            : 'border-violet-500 bg-violet-50/70'
                          : `${borderClass} hover:bg-white/[0.04]`
                      }`}
                    >
                      <svg viewBox="0 0 180 46" className="mb-2.5 h-11 w-full rounded-lg bg-[#0B0F17]/80">
                        <rect x="12" y="11" width="54" height="24" rx="5" fill="#111827" stroke="#38BDF8" strokeWidth="1.5" />
                        <rect x="114" y="11" width="54" height="24" rx="5" fill="#111827" stroke="#818CF8" strokeWidth="1.5" />
                        <path d="M66 23 H90 V23 H114" fill="none" stroke="#38BDF8" strokeWidth="1.5" />
                        <circle cx="114" cy="23" r="2.5" fill="#38BDF8" />
                      </svg>
                      <div className="font-semibold">精密工程风</div>
                      <div className={`mt-0.5 text-[10.5px] ${mutedText}`}>锐利矢量正交线条，适合评审与归档</div>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        if (styleMode !== 'sketch') toggleStyleMode();
                      }}
                      className={`flex flex-col rounded-xl border p-3 text-left transition ${
                        styleMode === 'sketch'
                          ? isDark
                            ? 'border-violet-500/60 bg-violet-500/12'
                            : 'border-violet-500 bg-violet-50/70'
                          : `${borderClass} hover:bg-white/[0.04]`
                      }`}
                    >
                      <svg viewBox="0 0 180 46" className="mb-2.5 h-11 w-full rounded-lg bg-[#0B0F17]/80">
                        <path d="M13 12 Q39 10 65 12 Q67 23 65 34 Q39 36 13 34 Q11 23 13 12 Z" fill="#111827" stroke="#34D399" strokeWidth="1.5" />
                        <path d="M115 12 Q141 11 167 13 Q168 23 166 34 Q140 35 114 33 Q113 23 115 12 Z" fill="#111827" stroke="#F59E0B" strokeWidth="1.5" />
                        <path d="M66 23 Q90 21 113 24" fill="none" stroke="#34D399" strokeWidth="1.5" strokeDasharray="4 2" />
                      </svg>
                      <div className="font-semibold">手绘草图风</div>
                      <div className={`mt-0.5 text-[10.5px] ${mutedText}`}>轻量白板草图质感，适合方案讨论</div>
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* 2. 画布与交互 */}
            {activeTab === 'canvas' && (
              <div className="space-y-3.5">
                {/* 点阵网格显隐 */}
                <div className={`flex items-center justify-between gap-4 rounded-2xl border p-4 ${cardBg}`}>
                  <div>
                    <div className="font-semibold">显示画布点阵网格</div>
                    <div className={`mt-0.5 text-[11px] ${mutedText}`}>
                      关闭后画布呈现纯色极简底面，适合大屏演示或截图
                    </div>
                  </div>
                  {renderToggle(
                    parseBooleanFlag(appPreferences.showGrid, true),
                    () =>
                      updateAppPreferences({
                        showGrid: !parseBooleanFlag(appPreferences.showGrid, true),
                      }),
                    '显示画布点阵网格',
                  )}
                </div>

                {/* 对齐网格步长 */}
                <div className={`flex flex-wrap items-center justify-between gap-3 rounded-2xl border p-4 ${cardBg}`}>
                  <div>
                    <div className="font-semibold">网格吸附步长</div>
                    <div className={`mt-0.5 text-[11px] ${mutedText}`}>
                      影响点阵密度与 Shift + 拖拽时的网格对齐粒度
                    </div>
                  </div>
                  <div className={`inline-flex items-center gap-0.5 rounded-xl border p-0.5 ${segWrap}`}>
                    {[10, 20, 40].map((size) => (
                      <button
                        key={size}
                        type="button"
                        onClick={() => setGridSize(size)}
                        className={`rounded-lg px-3 py-1.5 font-mono text-[11px] font-medium leading-none transition ${
                          gridSize === size ? segActive : segIdle
                        }`}
                      >
                        {size}px
                      </button>
                    ))}
                  </div>
                </div>

                {/* 滚轮缩放灵敏度 */}
                <div className={`flex flex-wrap items-center justify-between gap-3 rounded-2xl border p-4 ${cardBg}`}>
                  <div>
                    <div className="font-semibold">滚轮缩放灵敏度</div>
                    <div className={`mt-0.5 text-[11px] ${mutedText}`}>
                      控制每次滚轮缩放的步进幅度（触控板推荐「精细」）
                    </div>
                  </div>
                  <div className={`inline-flex items-center gap-0.5 rounded-xl border p-0.5 ${segWrap}`}>
                    {(
                      [
                        { id: 'fine', label: '精细 5%' },
                        { id: 'standard', label: '标准 10%' },
                        { id: 'fast', label: '快速 18%' },
                      ] as ReadonlyArray<{ id: ZoomSensitivity; label: string }>
                    ).map(({ id, label }) => (
                      <button
                        key={id}
                        type="button"
                        onClick={() => updateAppPreferences({ zoomSensitivity: id })}
                        className={`rounded-lg px-2.5 py-1.5 text-[11px] font-medium leading-none transition ${
                          appPreferences.zoomSensitivity === id ? segActive : segIdle
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* 连线交叉样式（带 SVG 直观示意） */}
                <div className={`rounded-2xl border p-4 ${cardBg}`}>
                  <div className="mb-3">
                    <div className="font-semibold">正交连线交叉样式</div>
                    <div className={`mt-0.5 text-[11px] ${mutedText}`}>
                      两条正交路由线段相交时的视觉区分方式
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <button
                      type="button"
                      onClick={() => {
                        setRouterOptions({ crossingStyle: 'arc' });
                        updateAppPreferences({ crossingStyle: 'arc' });
                      }}
                      className={`flex items-center gap-3 rounded-xl border p-3 text-left transition ${
                        routerOptions.crossingStyle === 'arc'
                          ? isDark
                            ? 'border-violet-500/60 bg-violet-500/12'
                            : 'border-violet-500 bg-violet-50/70'
                          : `${borderClass} hover:bg-white/[0.04]`
                      }`}
                    >
                      <svg viewBox="0 0 44 32" className="h-8 w-11 shrink-0 rounded-md bg-[#0B0F17]/80">
                        <line x1="22" y1="3" x2="22" y2="29" stroke="#64748B" strokeWidth="1.6" />
                        <path d="M4 16 H17 A5 5 0 0 1 27 16 H40" fill="none" stroke="#38BDF8" strokeWidth="1.6" />
                      </svg>
                      <div>
                        <div className="font-semibold">跨线小弧 (Arc)</div>
                        <div className={`text-[10.5px] ${mutedText}`}>工程桥接弧线</div>
                      </div>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setRouterOptions({ crossingStyle: 'gap' });
                        updateAppPreferences({ crossingStyle: 'gap' });
                      }}
                      className={`flex items-center gap-3 rounded-xl border p-3 text-left transition ${
                        routerOptions.crossingStyle === 'gap'
                          ? isDark
                            ? 'border-violet-500/60 bg-violet-500/12'
                            : 'border-violet-500 bg-violet-50/70'
                          : `${borderClass} hover:bg-white/[0.04]`
                      }`}
                    >
                      <svg viewBox="0 0 44 32" className="h-8 w-11 shrink-0 rounded-md bg-[#0B0F17]/80">
                        <line x1="22" y1="3" x2="22" y2="29" stroke="#64748B" strokeWidth="1.6" />
                        <line x1="4" y1="16" x2="17" y2="16" stroke="#38BDF8" strokeWidth="1.6" />
                        <line x1="27" y1="16" x2="40" y2="16" stroke="#38BDF8" strokeWidth="1.6" />
                      </svg>
                      <div>
                        <div className="font-semibold">断线留空 (Gap)</div>
                        <div className={`text-[10.5px] ${mutedText}`}>简洁无重叠留白</div>
                      </div>
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* 3. 工作区与存储 */}
            {activeTab === 'workspace' && (
              <div className="space-y-3.5">
                {/* 启动默认页 */}
                <div className={`flex flex-wrap items-center justify-between gap-3 rounded-2xl border p-4 ${cardBg}`}>
                  <div>
                    <div className="font-semibold">应用启动默认入口</div>
                    <div className={`mt-0.5 text-[11px] ${mutedText}`}>
                      选择启动时先进入项目主页，或直接恢复最近编辑的画布
                    </div>
                  </div>
                  <div className={`inline-flex items-center gap-0.5 rounded-xl border p-0.5 ${segWrap}`}>
                    <button
                      type="button"
                      onClick={() => updateAppPreferences({ startupRoute: 'home' })}
                      className={`rounded-lg px-2.5 py-1.5 text-[11px] font-medium leading-none transition ${
                        appPreferences.startupRoute === 'home' ? segActive : segIdle
                      }`}
                    >
                      项目主页
                    </button>
                    <button
                      type="button"
                      onClick={() => updateAppPreferences({ startupRoute: 'last_workspace' })}
                      className={`rounded-lg px-2.5 py-1.5 text-[11px] font-medium leading-none transition ${
                        appPreferences.startupRoute === 'last_workspace' ? segActive : segIdle
                      }`}
                    >
                      恢复上次画布
                    </button>
                  </div>
                </div>

                {/* 默认新建存储方式 */}
                <div className={`flex flex-wrap items-center justify-between gap-3 rounded-2xl border p-4 ${cardBg}`}>
                  <div>
                    <div className="font-semibold">新建项目默认存储</div>
                    <div className={`mt-0.5 text-[11px] ${mutedText}`}>
                      {isDesktop ? '桌面端推荐直接落盘到本地代码仓库 .arch/ 目录' : '当前为浏览器环境，仅支持沙盒模式'}
                    </div>
                  </div>
                  <div className={`inline-flex items-center gap-0.5 rounded-xl border p-0.5 ${segWrap}`}>
                    <button
                      type="button"
                      disabled={!isDesktop}
                      onClick={() => updateAppPreferences({ defaultStorageMode: 'local' })}
                      className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-[11px] font-medium leading-none transition disabled:opacity-40 ${
                        appPreferences.defaultStorageMode === 'local' ? segActive : segIdle
                      }`}
                    >
                      <HardDrive className="h-3 w-3" />
                      <span>本地目录</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => updateAppPreferences({ defaultStorageMode: 'sandbox' })}
                      className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-[11px] font-medium leading-none transition ${
                        appPreferences.defaultStorageMode === 'sandbox' ? segActive : segIdle
                      }`}
                    >
                      <Boxes className="h-3 w-3" />
                      <span>沙盒项目</span>
                    </button>
                  </div>
                </div>

                {/* 默认工作空间根目录 */}
                {(() => {
                  const configuredRoot = appPreferences.defaultWorkspaceRoot.trim();
                  const effectiveRoot = configuredRoot !== '' ? configuredRoot : (recommendedWorkspaceRoot ?? '');
                  const isCustomRoot = configuredRoot !== '';
                  return (
                    <div
                      data-testid="default-workspace-root-card"
                      className={`rounded-2xl border p-4 ${cardBg}`}
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div>
                          <div className="flex items-center gap-2 font-semibold">
                            <span>默认工作空间目录</span>
                            {isCustomRoot ? (
                              <span className="rounded-md bg-violet-500/15 px-1.5 py-0.5 font-mono text-[10px] text-violet-300">
                                已自定义
                              </span>
                            ) : isDesktop ? (
                              <span className="rounded-md bg-emerald-500/15 px-1.5 py-0.5 font-mono text-[10px] text-emerald-400">
                                系统默认
                              </span>
                            ) : null}
                          </div>
                          <div className={`mt-0.5 text-[11px] ${mutedText}`}>
                            {isDesktop
                              ? '纯新建或导入本地项目时，将自动在此目录下创建独立子文件夹与 .arch/ 工作区（仍可随时手动挂载已有代码仓）'
                              : '当前为浏览器预览环境，项目保存在浏览器 localStorage 沙盒；在桌面端将自动落盘到此目录'}
                          </div>
                        </div>
                      </div>

                      <div
                        className={`mt-3 flex flex-wrap items-center gap-2 rounded-xl border px-3 py-2 ${borderClass} ${
                          isDark ? 'bg-[#090A12]' : 'bg-white'
                        }`}
                      >
                        <FolderOpen className="h-3.5 w-3.5 shrink-0 text-amber-400" />
                        <span
                          data-testid="default-workspace-root-path"
                          className="min-w-0 flex-1 truncate font-mono text-[11px]"
                          title={effectiveRoot || '未解析（仅桌面端生效）'}
                        >
                          {effectiveRoot !== ''
                            ? effectiveRoot
                            : isDesktop
                              ? '正在解析系统默认目录…'
                              : '~/Documents/ArchWorkbench（桌面端生效）'}
                        </span>
                      </div>

                      <div className="mt-2.5 flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          disabled={!isDesktop}
                          onClick={() => {
                            void (async () => {
                              setWsRootStatus(null);
                              const picked = await tauriPickWorkspaceDirectory();
                              if (picked !== null && picked.trim() !== '') {
                                updateAppPreferences({ defaultWorkspaceRoot: picked.trim() });
                                setWsRootStatus({
                                  ok: true,
                                  text: `已将默认工作空间设为：${picked.trim()}`,
                                });
                              }
                            })();
                          }}
                          className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11px] font-medium transition disabled:cursor-not-allowed disabled:opacity-40 ${borderClass} ${
                            isDark ? 'hover:bg-white/[0.06]' : 'hover:bg-white'
                          }`}
                        >
                          <FolderOpen className="h-3 w-3 text-violet-400" />
                          <span>选择目录</span>
                        </button>

                        <button
                          type="button"
                          disabled={!isDesktop || effectiveRoot === ''}
                          onClick={() => {
                            void (async () => {
                              setWsRootStatus(null);
                              try {
                                const ensured = await tauriEnsureWorkspaceRoot(effectiveRoot);
                                await tauriRevealInExplorer(ensured);
                              } catch (err) {
                                setWsRootStatus({
                                  ok: false,
                                  text: err instanceof Error ? err.message : String(err),
                                });
                              }
                            })();
                          }}
                          className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11px] font-medium transition disabled:cursor-not-allowed disabled:opacity-40 ${borderClass} ${
                            isDark ? 'hover:bg-white/[0.06]' : 'hover:bg-white'
                          }`}
                        >
                          <ExternalLink className="h-3 w-3 text-sky-400" />
                          <span>打开目录</span>
                        </button>

                        <button
                          type="button"
                          disabled={!isDesktop || effectiveRoot === '' || scanningWsRoot}
                          onClick={() => {
                            void (async () => {
                              setScanningWsRoot(true);
                              setWsRootStatus(null);
                              try {
                                const res = await scanWorkspaceRoot(effectiveRoot);
                                setWsRootStatus({ ok: res.ok, text: res.message });
                              } finally {
                                setScanningWsRoot(false);
                              }
                            })();
                          }}
                          className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11px] font-medium transition disabled:cursor-not-allowed disabled:opacity-40 ${borderClass} ${
                            isDark ? 'hover:bg-white/[0.06]' : 'hover:bg-white'
                          }`}
                        >
                          <RefreshCw className={`h-3 w-3 text-emerald-400 ${scanningWsRoot ? 'animate-spin' : ''}`} />
                          <span>{scanningWsRoot ? '扫描中…' : '扫描工作空间项目'}</span>
                        </button>

                        {isCustomRoot && (
                          <button
                            type="button"
                            onClick={() => {
                              updateAppPreferences({ defaultWorkspaceRoot: '' });
                              setWsRootStatus({
                                ok: true,
                                text: '已恢复为系统推荐工作空间目录。',
                              });
                            }}
                            className={`inline-flex items-center gap-1 rounded-lg px-2 py-1.5 text-[11px] transition ${mutedText} hover:text-slate-200`}
                          >
                            <RotateCcw className="h-3 w-3" />
                            <span>恢复默认</span>
                          </button>
                        )}
                      </div>

                      {wsRootStatus !== null && (
                        <div
                          className={`mt-2.5 rounded-lg border px-2.5 py-1.5 text-[11px] ${
                            wsRootStatus.ok
                              ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-400'
                              : 'border-rose-500/30 bg-rose-500/10 text-rose-400'
                          }`}
                        >
                          {wsRootStatus.text}
                        </div>
                      )}
                    </div>
                  );
                })()}

                {/* 自动落盘防抖 */}
                <div className={`flex flex-wrap items-center justify-between gap-3 rounded-2xl border p-4 ${cardBg}`}>
                  <div>
                    <div className="font-semibold">自动落盘防抖间隔</div>
                    <div className={`mt-0.5 text-[11px] ${mutedText}`}>
                      连续编辑属性时合并写盘，减少无谓磁盘 IO 与文件监听抖动
                    </div>
                  </div>
                  <div className={`inline-flex items-center gap-0.5 rounded-xl border p-0.5 ${segWrap}`}>
                    {(
                      [
                        { ms: 150, label: '即时 150ms' },
                        { ms: 300, label: '标准 300ms' },
                        { ms: 800, label: '节能 800ms' },
                      ] as ReadonlyArray<{ ms: PersistDebounceMs; label: string }>
                    ).map(({ ms, label }) => (
                      <button
                        key={ms}
                        type="button"
                        onClick={() => updateAppPreferences({ persistDebounceMs: ms })}
                        className={`rounded-lg px-2.5 py-1.5 font-mono text-[10.5px] font-medium leading-none transition ${
                          appPreferences.persistDebounceMs === ms ? segActive : segIdle
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* 项目数据与备份 */}
                <div className={`rounded-2xl border p-4 ${cardBg}`}>
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <div className="font-semibold">项目清单与沙盒缓存</div>
                      <div className={`mt-1 font-mono text-[11px] tabular-nums ${mutedText}`}>
                        已登记：本地仓库 {localCount} 个 · 沙盒项目 {sandboxCount} 个
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={handleExportProjectList}
                        className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11px] font-medium transition ${borderClass} ${
                          isDark ? 'hover:bg-white/[0.06]' : 'hover:bg-white'
                        }`}
                      >
                        <Download className="h-3 w-3 text-sky-400" />
                        <span>备份清单 JSON</span>
                      </button>

                      {sandboxCount > 0 &&
                        (confirmClear ? (
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => setConfirmClear(false)}
                              className={`rounded-lg px-2 py-1 text-[11px] ${mutedText}`}
                            >
                              取消
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                clearSandboxProjects();
                                setConfirmClear(false);
                              }}
                              className="rounded-lg bg-rose-500 px-2.5 py-1.5 text-[11px] font-semibold text-white hover:bg-rose-400"
                            >
                              确认清空
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmClear(true)}
                            className="inline-flex items-center gap-1 rounded-lg border border-rose-500/35 bg-rose-500/10 px-2.5 py-1.5 text-[11px] font-medium text-rose-400 transition hover:bg-rose-500/20"
                            title="仅清空沙盒项目，绝不触碰本地磁盘 .arch/ 目录"
                          >
                            <Trash2 className="h-3 w-3" />
                            <span>清空沙盒</span>
                          </button>
                        ))}
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* 4. AI 协作 */}
            {activeTab === 'ai' && (
              <AiCollabTab
                isDark={isDark}
                cardBg={cardBg}
                borderClass={borderClass}
                mutedText={mutedText}
                segWrap={segWrap}
                segActive={segActive}
                segIdle={segIdle}
                renderToggle={renderToggle}
                onJumpToMcp={() => setActiveTab('mcp')}
              />
            )}

            {/* 5. MCP Server 独立控制中心 */}
            {activeTab === 'mcp' && (
              <McpServerTab
                isDark={isDark}
                cardBg={cardBg}
                borderClass={borderClass}
                mutedText={mutedText}
                segWrap={segWrap}
                segActive={segActive}
                segIdle={segIdle}
                renderToggle={renderToggle}
              />
            )}

            {/* 5. 快捷键 */}
            {activeTab === 'shortcuts' && (
              <div className="space-y-4">
                {SHORTCUT_GROUPS.map((group) => (
                  <div key={group.title}>
                    <div className={`mb-1.5 text-[11px] font-semibold uppercase tracking-wider ${mutedText}`}>
                      {group.title}
                    </div>
                    <div
                      className={`divide-y rounded-2xl border ${cardBg} ${
                        isDark ? 'divide-white/[0.06]' : 'divide-slate-200/80'
                      }`}
                    >
                      {group.items.map((item) => (
                        <div
                          key={item.keys}
                          className="flex items-center justify-between gap-4 px-3.5 py-2.5"
                        >
                          <span className={mutedText}>{item.desc}</span>
                          <kbd
                            className={`shrink-0 rounded-md border px-2 py-0.5 font-mono text-[10.5px] font-medium ${borderClass} ${
                              isDark ? 'bg-white/[0.04] text-slate-200' : 'bg-white text-slate-700'
                            }`}
                          >
                            {item.keys}
                          </kbd>
                        </div>
                      ))}
                    </div>
                  </div>
                ))}

                <div className={`rounded-xl border px-3.5 py-2.5 text-[11px] ${cardBg} ${mutedText}`}>
                  提示：当光标位于任意输入框或文本编辑区时，全局快捷键会自动静音，不会误触发画布操作。
                </div>
              </div>
            )}

            {/* 6. 关于 */}
            {activeTab === 'about' && (
              <div className="space-y-4">
                <div className={`flex items-center gap-4 rounded-2xl border p-5 ${cardBg}`}>
                  <div
                    className={`flex h-14 w-14 shrink-0 items-center justify-center overflow-hidden rounded-2xl border ${
                      isDark
                        ? 'border-white/[0.1] bg-white/[0.04] p-1 shadow-[0_0_24px_rgba(56,189,248,0.2)]'
                        : 'border-sky-200/80 bg-white shadow-sm'
                    }`}
                  >
                    <img
                      src={isDark ? '/icon.png' : '/icon-light.png'}
                      alt="Arch Workbench"
                      className={isDark ? 'h-full w-full rounded-xl object-cover' : 'h-full w-full object-cover'}
                    />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="text-base font-bold tracking-tight">Arch Workbench · 研构</span>
                      <span className="rounded-md bg-violet-500/15 px-2 py-0.5 font-mono text-[10.5px] font-semibold text-violet-400">
                        v{APP_VERSION}
                      </span>
                    </div>
                    <p className={`mt-1 font-mono text-[11px] italic ${isDark ? 'text-sky-400/90' : 'text-sky-600'}`}>
                      Structure first, clarity follows.
                    </p>
                    <p className={`mt-1 text-[11.5px] ${mutedText}`}>
                      研思成构，让复杂系统清晰可见。
                    </p>
                  </div>
                </div>

                {/* 版本更新与自动更新开关 */}
                <div className={`divide-y rounded-2xl border ${cardBg} ${isDark ? 'divide-white/[0.06]' : 'divide-slate-200/80'}`}>
                  <div className="flex flex-wrap items-center justify-between gap-3 p-4">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2 font-semibold">
                        <span>版本更新</span>
                        {updateCheckStatus === 'up_to_date' && (
                          <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10.5px] font-medium text-emerald-400">
                            <CheckCircle2 className="h-3 w-3" />
                            <span>已是最新</span>
                          </span>
                        )}
                        {updateCheckStatus === 'available' && updateInfo !== null && (
                          <span className="inline-flex items-center gap-1 rounded-full bg-sky-500/15 px-2 py-0.5 font-mono text-[10.5px] font-semibold text-sky-400">
                            <Sparkles className="h-3 w-3" />
                            <span>v{updateInfo.latestVersion}</span>
                          </span>
                        )}
                      </div>

                      <div className={`mt-1 text-[11px] leading-relaxed ${mutedText}`}>
                        {updateCheckStatus === 'idle' && (
                          <span>当前版本 v{APP_VERSION}，点击右侧按钮检查 GitHub Releases 最新版本</span>
                        )}
                        {updateCheckStatus === 'checking' && (
                          <span>正在连接 GitHub Releases 检查最新版本…</span>
                        )}
                        {updateCheckStatus === 'up_to_date' && (
                          <span>
                            当前已是最新版本（v{updateInfo?.latestVersion ?? APP_VERSION}）
                          </span>
                        )}
                        {updateCheckStatus === 'available' && updateInfo !== null && (
                          <span className="text-sky-400">
                            发现新版本 v{updateInfo.latestVersion}
                            {updateInfo.assetName !== null ? ` · ${updateInfo.assetName}` : ''}
                            {updateInfo.assetSize !== null
                              ? ` (${formatBytes(updateInfo.assetSize)})`
                              : ''}
                          </span>
                        )}
                        {updateCheckStatus === 'downloading' && (
                          <span className="text-sky-400">
                            {updateDownloadProgress?.phase === 'verifying'
                              ? '下载完成，正在校验安装包完整性与 SHA-256 摘要…'
                              : updateDownloadProgress?.phase === 'launching'
                                ? '校验通过，正在启动新版安装向导…'
                                : updateDownloadProgress?.phase === 'downloading'
                                  ? '正在后台下载官方安装包…'
                                  : (updateDownloadProgress?.message ??
                                    '正在连接 GitHub Releases 并准备下载…')}
                          </span>
                        )}
                        {updateCheckStatus === 'error' && (
                          <span className="inline-flex items-center gap-1 text-rose-400">
                            <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                            <span>{updateError ?? '检查更新失败，请稍后重试'}</span>
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-2">
                      {updateCheckStatus === 'available' && (
                        <button
                          type="button"
                          onClick={() => void installLatestUpdate()}
                          className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-violet-600 to-sky-500 px-3 py-1.5 text-[11px] font-semibold text-white shadow-sm transition hover:brightness-110"
                        >
                          <Download className="h-3.5 w-3.5" />
                          <span>{isDesktop ? '立即更新' : '下载新版'}</span>
                        </button>
                      )}

                      <button
                        type="button"
                        disabled={
                          updateCheckStatus === 'checking' ||
                          updateCheckStatus === 'downloading'
                        }
                        onClick={() => void checkForUpdates()}
                        className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-[11px] font-medium transition disabled:opacity-50 ${borderClass} ${
                          isDark ? 'hover:bg-white/[0.06]' : 'hover:bg-white'
                        }`}
                      >
                        <RefreshCw
                          className={`h-3.5 w-3.5 text-sky-400 ${
                            updateCheckStatus === 'checking' ? 'animate-spin' : ''
                          }`}
                        />
                        <span>
                          {updateCheckStatus === 'checking' ? '检查中…' : '获取最新版本'}
                        </span>
                      </button>

                      <button
                        type="button"
                        onClick={() => void openReleasesPage()}
                        className={`inline-flex h-7 w-7 items-center justify-center rounded-xl border transition ${borderClass} ${mutedText} ${
                          isDark ? 'hover:bg-white/[0.06] hover:text-slate-100' : 'hover:bg-white hover:text-slate-900'
                        }`}
                        title="在浏览器中打开 GitHub Releases"
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>

                  {/* 新版本下载实时进度条 */}
                  {updateCheckStatus === 'downloading' && (
                    <div
                      data-testid="settings-update-progress"
                      className={`px-4 py-3.5 ${isDark ? 'bg-sky-500/[0.04]' : 'bg-sky-50/70'}`}
                    >
                      {(() => {
                        const p = updateDownloadProgress;
                        const pct =
                          p?.phase === 'verifying' ||
                          p?.phase === 'launching' ||
                          p?.phase === 'done'
                            ? 100
                            : (p?.percent ?? null);
                        const phaseLabel =
                          p?.phase === 'verifying'
                            ? '校验 SHA-256 中'
                            : p?.phase === 'launching'
                              ? '正在启动安装程序'
                              : p?.phase === 'done'
                                ? '已完成'
                                : p?.phase === 'downloading'
                                  ? '下载安装包中'
                                  : '正在连接服务器';
                        const speedText = formatDownloadSpeed(p?.speedBps ?? null);
                        const downloadedText =
                          p !== null && p.downloadedBytes > 0
                            ? formatBytes(p.downloadedBytes)
                            : '0 B';
                        const totalText =
                          p?.totalBytes !== null && p?.totalBytes !== undefined
                            ? formatBytes(p.totalBytes)
                            : updateInfo?.assetSize !== null && updateInfo?.assetSize !== undefined
                              ? formatBytes(updateInfo.assetSize)
                              : null;

                        return (
                          <div className="space-y-2">
                            <div className="flex items-center justify-between gap-2 text-[11px]">
                              <div className="flex min-w-0 items-center gap-2">
                                <span className="h-2 w-2 shrink-0 animate-pulse rounded-full bg-sky-400" />
                                <span className="font-semibold text-sky-400">{phaseLabel}</span>
                                {p?.fileName && (
                                  <span className={`truncate font-mono text-[10.5px] ${mutedText}`}>
                                    {p.fileName}
                                  </span>
                                )}
                              </div>
                              <div className="flex shrink-0 items-center gap-2 font-mono text-[11px] tabular-nums">
                                <span className={mutedText}>
                                  {totalText !== null
                                    ? `${downloadedText} / ${totalText}`
                                    : downloadedText}
                                </span>
                                {speedText !== '' && (
                                  <span className="text-emerald-400">{speedText}</span>
                                )}
                                {pct !== null && (
                                  <span className="min-w-[34px] text-right font-semibold text-sky-400">
                                    {pct}%
                                  </span>
                                )}
                              </div>
                            </div>

                            <div
                              className={`h-2 w-full overflow-hidden rounded-full ${
                                isDark ? 'bg-slate-800/90' : 'bg-slate-200/90'
                              }`}
                            >
                              <div
                                className={`h-full rounded-full bg-gradient-to-r from-violet-500 via-sky-400 to-cyan-400 transition-[width] duration-200 ease-out ${
                                  pct === null ? 'w-1/3 animate-pulse' : ''
                                }`}
                                style={pct !== null ? { width: `${Math.max(2, Math.min(100, pct))}%` } : undefined}
                              />
                            </div>

                            {p?.message && (
                              <div className={`text-[10.5px] ${mutedText}`}>{p.message}</div>
                            )}
                          </div>
                        );
                      })()}
                    </div>
                  )}

                  {/* 新版本更新说明预览 */}
                  {updateCheckStatus === 'available' &&
                    updateInfo !== null &&
                    updateInfo.notes.trim() !== '' && (
                      <div className="px-4 py-3">
                        <div className={`mb-1.5 text-[11px] font-semibold tracking-wide ${mutedText}`}>
                          v{updateInfo.latestVersion} 更新说明
                        </div>
                        <div
                          className={`scroll-stable max-h-40 space-y-1.5 overflow-y-auto break-words rounded-xl border py-3 pl-3 pr-1 font-sans text-[11.5px] leading-relaxed ${borderClass} ${
                            isDark ? 'bg-black/20 text-slate-300' : 'bg-white/80 text-slate-700'
                          }`}
                        >
                          {updateInfo.notes
                            .trim()
                            .split('\n')
                            .map((rawLine, idx) => {
                              const line = rawLine.trim();
                              if (line === '') return null;
                              const cleanInline = (text: string) =>
                                text
                                  .replace(/\*\*([^*]+)\*\*/g, '$1')
                                  .replace(/`([^`]+)`/g, '$1')
                                  .replace(/^\*([^*]+)\*$/, '$1');
                              if (/^#{1,3}\s+/.test(line)) {
                                return (
                                  <div
                                    key={idx}
                                    className={`pt-0.5 text-[11.5px] font-semibold ${
                                      isDark ? 'text-slate-100' : 'text-slate-900'
                                    }`}
                                  >
                                    {cleanInline(line.replace(/^#{1,3}\s+/, ''))}
                                  </div>
                                );
                              }
                              if (line.startsWith('>')) {
                                return (
                                  <div
                                    key={idx}
                                    className={`border-l-2 pl-2 text-[11px] italic ${
                                      isDark
                                        ? 'border-indigo-500/40 text-slate-400'
                                        : 'border-indigo-400/50 text-slate-500'
                                    }`}
                                  >
                                    {cleanInline(line.replace(/^>\s*/, ''))}
                                  </div>
                                );
                              }
                              if (/^[-*]\s+/.test(line)) {
                                return (
                                  <div key={idx} className="flex items-start gap-2">
                                    <span className="mt-[6px] h-1 w-1 shrink-0 rounded-full bg-indigo-400" />
                                    <span className="min-w-0 flex-1">
                                      {cleanInline(line.replace(/^[-*]\s+/, ''))}
                                    </span>
                                  </div>
                                );
                              }
                              return (
                                <p key={idx} className="m-0">
                                  {cleanInline(line)}
                                </p>
                              );
                            })}
                        </div>
                      </div>
                    )}

                  <div className="flex items-center justify-between gap-4 p-4">
                    <div>
                      <div className="font-semibold">自动更新</div>
                      <div className={`mt-0.5 text-[11px] ${mutedText}`}>
                        启动应用时自动检测 GitHub Releases 新版本，并在主页轻提示一键升级
                      </div>
                    </div>
                    {renderToggle(
                      parseBooleanFlag(appPreferences.autoUpdate, true),
                      () =>
                        updateAppPreferences({
                          autoUpdate: !parseBooleanFlag(appPreferences.autoUpdate, true),
                        }),
                      '自动更新开关',
                    )}
                  </div>
                </div>

                <div className={`divide-y rounded-2xl border ${cardBg} ${isDark ? 'divide-white/[0.06]' : 'divide-slate-200/80'}`}>
                  <div className="flex items-center justify-between px-4 py-2.5">
                    <span className={mutedText}>当前运行环境</span>
                    <span className="font-mono text-[11px] font-medium">
                      {isDesktop ? 'Tauri 2.0 原生桌面端（Rust 文件引擎）' : 'Web 浏览器沙盒环境'}
                    </span>
                  </div>
                  <div className="flex items-center justify-between px-4 py-2.5">
                    <span className={mutedText}>存储协议</span>
                    <span className="font-mono text-[11px] font-medium">
                      Local-First .arch/ · Model / View 物理隔离
                    </span>
                  </div>
                  <div className="flex items-center justify-between px-4 py-2.5">
                    <span className={mutedText}>画布与路由引擎</span>
                    <span className="font-mono text-[11px] font-medium">
                      自研纯 SVG 画布 + 稀疏可见性网格 A* 混合路由
                    </span>
                  </div>
                  <div className="flex items-center justify-between px-4 py-2.5">
                    <span className={mutedText}>MCP 接入协议</span>
                    <span className="font-mono text-[11px] font-medium">
                      MCP (JSON-RPC 2.0 · stdio / Streamable HTTP · 31 Tools)
                    </span>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
