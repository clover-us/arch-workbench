import { useState } from 'react';
import {
  Cpu,
  Database,
  FolderSearch,
  LayoutTemplate,
  Loader2,
  Plus,
  Sparkles,
  X,
} from 'lucide-react';
import { useWorkspaceStore } from '../../store/useWorkspaceStore';
import { useI18n } from '../../utils/i18n';
import { isTauriDesktopRuntime } from '../../utils/tauriBridge';

interface EmptyCanvasOnboardingProps {
  visible: boolean;
}

/**
 * 空白画布 3 步快速 Onboarding 浮层：
 * - 仅在当前视图 0 节点且非 Zen 模式下显示，可一键关闭，绝不遮挡或挤压已有架构图。
 */
export function EmptyCanvasOnboarding({ visible }: EmptyCanvasOnboardingProps) {
  const theme = useWorkspaceStore((s) => s.theme);
  const storageMode = useWorkspaceStore((s) => s.storageMode);
  const nativeRootDir = useWorkspaceStore((s) => s.nativeRootDir);
  const activeViewId = useWorkspaceStore((s) => s.activeViewId);
  const openDrawer = useWorkspaceStore((s) => s.openDrawer);
  const openSettings = useWorkspaceStore((s) => s.openSettings);
  const goHome = useWorkspaceStore((s) => s.goHome);
  const createEntityAtPosition = useWorkspaceStore((s) => s.createEntityAtPosition);
  const scanMountedLocalRepoToStaging = useWorkspaceStore((s) => s.scanMountedLocalRepoToStaging);
  const showExportToast = useWorkspaceStore((s) => s.showExportToast);
  const { t, tr } = useI18n();

  const [dismissedViewId, setDismissedViewId] = useState<string | null>(null);
  const [scanning, setScanning] = useState(false);

  if (!visible || dismissedViewId === activeViewId) return null;

  const isDark = theme === 'dark';
  const isDesktopNative =
    isTauriDesktopRuntime() && storageMode === 'native' && nativeRootDir !== null;

  const handleStep1 = async (): Promise<void> => {
    openDrawer('assets');
    if (!isDesktopNative) return;
    setScanning(true);
    try {
      const res = await scanMountedLocalRepoToStaging();
      showExportToast({
        type: 'ok',
        message: tr(
          `整仓扫描完成：命中 ${res.scannedAssetCount} 份工程资产，产出 ${res.summary.pendingCount} 条待审候选`,
          `Repo scan complete: ${res.scannedAssetCount} assets found, ${res.summary.pendingCount} candidates staged`,
        ),
      });
    } catch (err) {
      showExportToast({
        type: 'err',
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setScanning(false);
    }
  };

  const cardSurface = isDark
    ? 'border-white/[0.1] bg-[#10121E]/92 text-slate-100 shadow-2xl shadow-black/70'
    : 'border-slate-200 bg-white/95 text-slate-900 shadow-2xl shadow-slate-900/12';
  const stepSurface = isDark
    ? 'border-white/[0.08] bg-white/[0.03] hover:border-violet-500/40'
    : 'border-slate-200/90 bg-slate-50/80 hover:border-violet-400';
  const muted = isDark ? 'text-slate-400' : 'text-slate-500';

  return (
    <div
      data-testid="empty-canvas-onboarding"
      className="pointer-events-none fixed inset-0 z-20 flex items-center justify-center p-6"
    >
      <div
        className={`pointer-events-auto relative w-full max-w-2xl rounded-2xl border p-6 backdrop-blur-xl ${cardSurface}`}
        onPointerDown={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          onClick={() => setDismissedViewId(activeViewId)}
          className={`absolute right-4 top-4 inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] transition ${muted} ${
            isDark ? 'hover:bg-white/[0.07] hover:text-slate-100' : 'hover:bg-slate-100 hover:text-slate-900'
          }`}
        >
          <span>{t('onboarding.dismiss')}</span>
          <X className="h-3.5 w-3.5" />
        </button>

        <div className="inline-flex items-center gap-1.5 rounded-full border border-violet-500/30 bg-violet-500/12 px-2.5 py-0.5 text-[10.5px] font-semibold text-violet-400">
          <Sparkles className="h-3 w-3" />
          <span>{t('onboarding.badge')}</span>
        </div>

        <h2 className="mt-2.5 text-base font-bold tracking-tight">
          {t('onboarding.title')}
        </h2>
        <p className={`mt-1 text-xs leading-relaxed ${muted}`}>
          {t('onboarding.subtitle')}
        </p>

        <div className="mt-5 grid grid-cols-1 gap-3 sm:grid-cols-3">
          {/* Step 1: 一键扫描本地仓库 */}
          <div className={`flex flex-col justify-between rounded-xl border p-3.5 transition ${stepSurface}`}>
            <div>
              <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-violet-500/15 text-violet-400">
                <FolderSearch className="h-4 w-4" />
              </div>
              <div className="mt-2.5 text-xs font-semibold">{t('onboarding.step1.title')}</div>
              <p className={`mt-1 text-[11px] leading-relaxed ${muted}`}>
                {t('onboarding.step1.desc')}
              </p>
            </div>
            <button
              type="button"
              disabled={scanning}
              onClick={() => void handleStep1()}
              className="mt-3.5 inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-gradient-to-r from-violet-600 to-indigo-500 px-3 py-1.5 text-[11px] font-semibold text-white shadow-sm transition hover:brightness-110 disabled:opacity-50"
            >
              {scanning && <Loader2 className="h-3 w-3 animate-spin" />}
              <span>
                {scanning
                  ? t('onboarding.step1.scanning')
                  : isDesktopNative
                    ? t('onboarding.step1.ctaLocal')
                    : t('onboarding.step1.ctaPaste')}
              </span>
            </button>
          </div>

          {/* Step 2: 接入 MCP Server */}
          <div className={`flex flex-col justify-between rounded-xl border p-3.5 transition ${stepSurface}`}>
            <div>
              <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-sky-500/15 text-sky-400">
                <Cpu className="h-4 w-4" />
              </div>
              <div className="mt-2.5 text-xs font-semibold">{t('onboarding.step2.title')}</div>
              <p className={`mt-1 text-[11px] leading-relaxed ${muted}`}>
                {t('onboarding.step2.desc')}
              </p>
            </div>
            <button
              type="button"
              onClick={() => openSettings('mcp')}
              className="mt-3.5 inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-sky-500/40 bg-sky-500/15 px-3 py-1.5 text-[11px] font-semibold text-sky-400 transition hover:bg-sky-500/25"
            >
              <span>{t('onboarding.step2.cta')}</span>
            </button>
          </div>

          {/* Step 3: 放上首个节点或套用模板 */}
          <div className={`flex flex-col justify-between rounded-xl border p-3.5 transition ${stepSurface}`}>
            <div>
              <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-emerald-500/15 text-emerald-400">
                <LayoutTemplate className="h-4 w-4" />
              </div>
              <div className="mt-2.5 text-xs font-semibold">{t('onboarding.step3.title')}</div>
              <p className={`mt-1 text-[11px] leading-relaxed ${muted}`}>
                {t('onboarding.step3.desc')}
              </p>
            </div>
            <div className="mt-3.5 flex flex-col gap-1.5">
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  onClick={() => createEntityAtPosition('service', 260, 200)}
                  className={`inline-flex items-center justify-center gap-1 rounded-lg border px-2 py-1 text-[10.5px] font-medium transition ${
                    isDark
                      ? 'border-white/[0.1] bg-white/[0.04] hover:bg-white/[0.08]'
                      : 'border-slate-200 bg-white hover:bg-slate-100'
                  }`}
                >
                  <Plus className="h-3 w-3 text-emerald-400" />
                  <span>Service</span>
                </button>
                <button
                  type="button"
                  onClick={() => createEntityAtPosition('database', 260, 200)}
                  className={`inline-flex items-center justify-center gap-1 rounded-lg border px-2 py-1 text-[10.5px] font-medium transition ${
                    isDark
                      ? 'border-white/[0.1] bg-white/[0.04] hover:bg-white/[0.08]'
                      : 'border-slate-200 bg-white hover:bg-slate-100'
                  }`}
                >
                  <Database className="h-3 w-3 text-amber-400" />
                  <span>DB</span>
                </button>
              </div>
              <button
                type="button"
                onClick={goHome}
                className={`inline-flex w-full items-center justify-center gap-1 rounded-lg border px-2 py-1 text-[10.5px] font-medium transition ${
                  isDark
                    ? 'border-white/[0.08] text-slate-300 hover:bg-white/[0.06]'
                    : 'border-slate-200 text-slate-600 hover:bg-white'
                }`}
              >
                <span>{t('onboarding.step3.loadDemo')}</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
