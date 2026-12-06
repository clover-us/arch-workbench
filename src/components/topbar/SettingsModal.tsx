import { useEffect, useState } from 'react';
import {
  Bot,
  Check,
  Cpu,
  Grid3X3,
  Info,
  Keyboard,
  Palette,
  RotateCcw,
  Sliders,
  X,
} from 'lucide-react';
import { useWorkspaceStore, type SettingsTabId } from '../../store/useWorkspaceStore';
import { useI18n, type I18nKey } from '../../utils/i18n';
import { isImeComposing } from '../../utils/ime';
import { APP_VERSION } from '../../utils/updateChecker';
import { AboutTab } from '../settings/AboutTab';
import { AiCollabTab } from '../settings/AiCollabTab';
import { AppearanceTab } from '../settings/AppearanceTab';
import { CanvasPrefsTab } from '../settings/CanvasPrefsTab';
import { McpServerTab } from '../settings/McpServerTab';
import { ShortcutsTab } from '../settings/ShortcutsTab';
import { WorkspaceStorageTab } from '../settings/WorkspaceStorageTab';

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

/**
 * 外层薄壳：未打开设置弹窗时零订阅，彻底消除后台重渲染。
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
  const resetAppPreferences = useWorkspaceStore((s) => s.resetAppPreferences);

  const [resetNotice, setResetNotice] = useState(false);
  const { t, tr } = useI18n();

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      if (isImeComposing(e)) return;
      if (e.key === 'Escape') {
        if (document.querySelector('[data-nested-modal="true"]') !== null) {
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        closeSettings();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [closeSettings]);

  const isDark = theme === 'dark';
  const currentTabMeta = TAB_META.find((item) => item.id === activeTab) ?? TAB_META[0]!;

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
              title={tr('关闭 (Esc)', 'Close (Esc)')}
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="scroll-stable flex-1 overflow-y-auto py-5 pl-6 pr-4 text-xs">
            {activeTab === 'appearance' && (
              <AppearanceTab
                isDark={isDark}
                cardBg={cardBg}
                borderClass={borderClass}
                mutedText={mutedText}
                segWrap={segWrap}
                segActive={segActive}
                segIdle={segIdle}
              />
            )}

            {activeTab === 'canvas' && (
              <CanvasPrefsTab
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

            {activeTab === 'workspace' && (
              <WorkspaceStorageTab
                isDark={isDark}
                cardBg={cardBg}
                borderClass={borderClass}
                mutedText={mutedText}
                segWrap={segWrap}
                segActive={segActive}
                segIdle={segIdle}
              />
            )}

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

            {activeTab === 'shortcuts' && (
              <ShortcutsTab
                isDark={isDark}
                cardBg={cardBg}
                borderClass={borderClass}
                mutedText={mutedText}
              />
            )}

            {activeTab === 'about' && (
              <AboutTab
                isDark={isDark}
                cardBg={cardBg}
                borderClass={borderClass}
                mutedText={mutedText}
                renderToggle={renderToggle}
              />
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
