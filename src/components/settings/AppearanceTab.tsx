import { Globe, Monitor, Moon, Sun } from 'lucide-react';
import { useWorkspaceStore } from '../../store/useWorkspaceStore';
import type { ThemePreference } from '../../utils/appPreferences';
import { useI18n } from '../../utils/i18n';

interface AppearanceTabProps {
  isDark: boolean;
  cardBg: string;
  borderClass: string;
  mutedText: string;
  segWrap: string;
  segActive: string;
  segIdle: string;
}

export function AppearanceTab({
  isDark,
  cardBg,
  borderClass,
  mutedText,
  segWrap,
  segActive,
  segIdle,
}: AppearanceTabProps) {
  const styleMode = useWorkspaceStore((s) => s.styleMode);
  const appPreferences = useWorkspaceStore((s) => s.appPreferences);
  const setThemePreference = useWorkspaceStore((s) => s.setThemePreference);
  const toggleStyleMode = useWorkspaceStore((s) => s.toggleStyleMode);
  const { locale, t, tr, setLocale } = useI18n();

  return (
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
            {tr('简体中文', '简体中文')}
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
            <img src="./icon.png" alt="Dark icon" className="h-8 w-8 rounded-lg" />
            <div>
              <div className="text-[11px] font-medium text-slate-100">
                {tr('暗色主题图标', 'Dark Theme Icon')}
              </div>
              <div className="font-mono text-[10px] text-slate-400">
                {isDark
                  ? tr('当前生效', 'Active now')
                  : tr('暗色时自动启用', 'Auto-used in dark mode')}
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
            <img src="./icon-light.png" alt="Light icon" className="h-8 w-8 rounded-lg" />
            <div>
              <div className="text-[11px] font-medium text-slate-900">
                {tr('亮色主题图标', 'Light Theme Icon')}
              </div>
              <div className="font-mono text-[10px] text-slate-500">
                {!isDark
                  ? tr('当前生效', 'Active now')
                  : tr('亮色时自动启用', 'Auto-used in light mode')}
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* 渲染风格（带迷你矢量预览） */}
      <div className={`rounded-2xl border p-4 ${cardBg}`}>
        <div className="mb-3">
          <div className="font-semibold">{tr('画布渲染风格', 'Canvas Rendering Style')}</div>
          <div className={`mt-0.5 text-[11px] ${mutedText}`}>
            {tr(
              '无损切换 SVG 滤镜表现，不改动任何实体坐标与连线拐点',
              'Lossless SVG visual style switch without altering coordinates or waypoints',
            )}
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
            <div className="font-semibold">{tr('精密工程风', 'Precision Engineering')}</div>
            <div className={`mt-0.5 text-[10.5px] ${mutedText}`}>
              {tr('锐利矢量正交线条，适合评审与归档', 'Crisp vector orthogonals for reviews & docs')}
            </div>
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
            <div className="font-semibold">{tr('手绘草图风', 'Hand-Drawn Sketch')}</div>
            <div className={`mt-0.5 text-[10.5px] ${mutedText}`}>
              {tr('轻量白板草图质感，适合方案讨论', 'Lightweight whiteboard feel for brainstorming')}
            </div>
          </button>
        </div>
      </div>
    </div>
  );
}
