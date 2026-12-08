import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { AlertCircle, CheckCircle2, FolderOpen, X } from 'lucide-react';
import { ArchCanvas, type ArchCanvasStats } from './components/canvas/ArchCanvas';
import { LeftNavRail } from './components/canvas/LeftNavRail';
import { CloudWorkbenchOverlay } from './components/cloud/CloudWorkbenchOverlay';
import { SourceSyncDrawer } from './components/drawer/SourceSyncDrawer';
import { ProjectsHome } from './components/home/ProjectsHome';
import { FloatingInspector } from './components/inspector/FloatingInspector';
import { FlowEditorPanel } from './components/inspector/FlowEditorPanel';
import { CommandPalette } from './components/topbar/CommandPalette';
import { TopFloatingBar } from './components/topbar/TopFloatingBar';
import { WorkspaceOpenPromptModal } from './components/topbar/WorkspaceOpenPromptModal';
import { useWorkspaceStore } from './store/useWorkspaceStore';
import { revealExportedPath } from './utils/exportDownload';
import { useI18n } from './utils/i18n';
import { loadMcpPolicySynced } from './utils/mcpPolicyStorage';
import { isTauriDesktopRuntime, TauriNativeFsTransport } from './utils/tauriBridge';

const SequenceViewCanvas = lazy(() =>
  import('./components/canvas/SequenceViewCanvas').then((m) => ({
    default: m.SequenceViewCanvas,
  })),
);
const SettingsModal = lazy(() =>
  import('./components/topbar/SettingsModal').then((m) => ({
    default: m.SettingsModal,
  })),
);
const OverlayManagerModal = lazy(() =>
  import('./components/topbar/OverlayManagerModal').then((m) => ({
    default: m.OverlayManagerModal,
  })),
);
const ExportModal = lazy(() =>
  import('./components/topbar/ExportModal').then((m) => ({
    default: m.ExportModal,
  })),
);
const AuthModal = lazy(() =>
  import('./components/cloud/AuthModal').then((m) => ({
    default: m.AuthModal,
  })),
);
const ShareLinkModal = lazy(() =>
  import('./components/cloud/ShareLinkModal').then((m) => ({
    default: m.ShareLinkModal,
  })),
);
const TeamWorkspaceModal = lazy(() =>
  import('./components/cloud/TeamWorkspaceModal').then((m) => ({
    default: m.TeamWorkspaceModal,
  })),
);
const CloudRevisionsDrawer = lazy(() =>
  import('./components/cloud/CloudRevisionsDrawer').then((m) => ({
    default: m.CloudRevisionsDrawer,
  })),
);
const CloudCommentsDrawer = lazy(() =>
  import('./components/cloud/CloudCommentsDrawer').then((m) => ({
    default: m.CloudCommentsDrawer,
  })),
);

export default function App() {
  const fitViewRef = useRef<(() => void) | null>(null);
  const [stats, setStats] = useState<ArchCanvasStats>({
    entityCount: 0,
    visibleEdgeCount: 0,
    rawEdgeCount: 0,
  });

  const appRoute = useWorkspaceStore((s) => s.appRoute);
  // 细粒度原子订阅：仅订阅当前激活视图是否为时序图，避免任意模型/节点编辑触发整个 App 重渲染
  const isSequenceView = useWorkspaceStore(
    (s) => s.workspace.views[s.activeViewId]?.kind === 'flow',
  );
  const activeFlowId = useWorkspaceStore((s) => s.activeFlowId);
  const sequencePreviewMode = useWorkspaceStore((s) => s.sequencePreviewMode);
  const settingsOpen = useWorkspaceStore((s) => s.settingsOpen);
  const overlayManagerOpen = useWorkspaceStore((s) => s.overlayManagerOpen);
  const exportModalOpen = useWorkspaceStore((s) => s.exportModalOpen);
  const authModalOpen = useWorkspaceStore((s) => s.cloud.authModalOpen);
  const shareModalOpen = useWorkspaceStore((s) => s.cloud.shareModalOpen);
  const teamModalOpen = useWorkspaceStore((s) => s.cloud.teamModalOpen);
  const revisionPanelOpen = useWorkspaceStore((s) => s.cloud.revisionPanelOpen);
  const commentsPanelOpen = useWorkspaceStore((s) => s.cloud.commentsPanelOpen);
  const shareLoading = useWorkspaceStore((s) => s.cloud.shareLoading);
  const shareLoadError = useWorkspaceStore((s) => s.cloud.shareLoadError);
  const clearShareLoadError = useWorkspaceStore((s) => s.clearShareLoadError);
  const exportToast = useWorkspaceStore((s) => s.exportToast);
  const clearExportToast = useWorkspaceStore((s) => s.clearExportToast);
  const lastExternalReloadNotice = useWorkspaceStore((s) => s.lastExternalReloadNotice);
  const clearExternalReloadNotice = useWorkspaceStore((s) => s.clearExternalReloadNotice);
  const lastRuleNotice = useWorkspaceStore((s) => s.lastRuleNotice);
  const clearRuleNotice = useWorkspaceStore((s) => s.clearRuleNotice);
  const lastPersistError = useWorkspaceStore((s) => s.lastPersistError);
  const openDrawer = useWorkspaceStore((s) => s.openDrawer);
  const [dismissedPersistError, setDismissedPersistError] = useState<string | null>(null);
  const theme = useWorkspaceStore((s) => s.theme);
  const autoUpdate = useWorkspaceStore((s) => s.appPreferences.autoUpdate);
  const themePreference = useWorkspaceStore((s) => s.appPreferences.themePreference);
  const discoverDefaultLocalProject = useWorkspaceStore(
    (s) => s.discoverDefaultLocalProject,
  );
  const openProject = useWorkspaceStore((s) => s.openProject);
  const syncSystemTheme = useWorkspaceStore((s) => s.syncSystemTheme);
  const checkForUpdates = useWorkspaceStore((s) => s.checkForUpdates);
  const { tr, locale } = useI18n();

  // 同步浏览器窗口标题与 <html lang>
  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.title = locale === 'en' ? 'ArchWeft' : 'ArchWeft · 织构';
      document.documentElement.lang = locale === 'en' ? 'en' : 'zh-CN';
    }
  }, [locale]);

  // 规则拦截提示条 4.5 秒后自动淡出
  useEffect(() => {
    if (lastRuleNotice === null) return;
    const timer = window.setTimeout(() => {
      clearRuleNotice();
    }, 4500);
    return () => window.clearTimeout(timer);
  }, [lastRuleNotice, clearRuleNotice]);

  // 导出反馈提示条 4.2 秒后自动淡出
  useEffect(() => {
    if (exportToast === null) return;
    const timer = window.setTimeout(() => {
      clearExportToast();
    }, 4200);
    return () => window.clearTimeout(timer);
  }, [exportToast, clearExportToast]);

  // 底部状态栏外部热重载徽章 6 秒后自动淡出
  useEffect(() => {
    if (lastExternalReloadNotice === null) return;
    const timer = window.setTimeout(() => {
      clearExternalReloadNotice();
    }, 6000);
    return () => window.clearTimeout(timer);
  }, [lastExternalReloadNotice, clearExternalReloadNotice]);

  // 写盘错误恢复或变化时，重置已关闭状态，保证新错误必定外显
  useEffect(() => {
    if (lastPersistError === null) {
      setDismissedPersistError(null);
    }
  }, [lastPersistError]);

  // 页面隐藏 / 关闭前仅在存在待落盘防抖队列时刷入磁盘，缩小“关窗即丢最后一次编辑”窗口且避免空切标签触发校验
  useEffect(() => {
    const flush = (): void => {
      void useWorkspaceStore.getState().flushPendingPersistIfNeeded();
    };
    const onVisibilityChange = (): void => {
      if (document.visibilityState === 'hidden') flush();
    };
    window.addEventListener('pagehide', flush);
    window.addEventListener('beforeunload', flush);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.removeEventListener('pagehide', flush);
      window.removeEventListener('beforeunload', flush);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, []);

  // 开启「自动更新」时，应用启动后延迟静默检查 GitHub Releases 最新版本
  useEffect(() => {
    if (!autoUpdate) return;
    const timer = window.setTimeout(() => {
      void checkForUpdates({ silent: true });
    }, 1800);
    return () => window.clearTimeout(timer);
  }, [autoUpdate, checkForUpdates]);

  // 桌面端启动时：若策略开启了 HTTP MCP 自动启动，则静默拉起本机回环 HTTP MCP 服务
  useEffect(() => {
    if (!isTauriDesktopRuntime()) return;
    let cancelled = false;
    void (async () => {
      try {
        const projects = useWorkspaceStore.getState().projects;
        const policy = await loadMcpPolicySynced(projects);
        if (cancelled || !policy.http.autoStart) return;
        const transport = new TauriNativeFsTransport();
        const status = await transport.getMcpHttpStatus();
        if (!cancelled && !status.running) {
          await transport.startMcpHttpServer({
            port: policy.http.port,
            token: policy.http.authToken.trim() || null,
            readOnly: policy.globalPermission === 'read_only',
          });
        }
      } catch {
        // 静默忽略自启失败（用户可在 MCP Server 页签查看状态或手动启动）
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // 跟随系统主题时监听操作系统深浅色切换
  useEffect(() => {
    if (
      themePreference !== 'system' ||
      typeof window === 'undefined' ||
      typeof window.matchMedia !== 'function'
    ) {
      return;
    }
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = (): void => {
      syncSystemTheme();
    };
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, [themePreference, syncSystemTheme]);

  // 仅在应用首次启动时执行一次（严禁依赖 startupRoute 导致修改设置项瞬间强制跳走当前工作区）
  const hasBootstrappedRef = useRef(false);
  useEffect(() => {
    if (hasBootstrappedRef.current) return;
    hasBootstrappedRef.current = true;
    let cancelled = false;
    void (async () => {
      if (isTauriDesktopRuntime()) {
        await discoverDefaultLocalProject();
      }
      if (cancelled) return;
      const params =
        typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : null;
      const queryLang = params?.get('lang');
      if (queryLang === 'en' || queryLang === 'zh') {
        useWorkspaceStore.getState().updateAppPreferences({ locale: queryLang });
      }
      const queryTheme = params?.get('theme');
      if (queryTheme === 'dark' || queryTheme === 'light') {
        useWorkspaceStore.getState().setThemePreference(queryTheme);
      }

      // M1 只读分享链接直达（?share=<slug>[&cloud=<serverUrl>]）
      const queryShare = params?.get('share')?.trim();
      if (queryShare !== undefined && queryShare !== '') {
        const queryCloud = params?.get('cloud')?.trim() ?? undefined;
        try {
          await useWorkspaceStore.getState().openPublicShareLink(queryShare, queryCloud);
        } catch {
          // 错误已写入 cloud.shareLoadError，由界面展示友好的失效/过期提示卡片
        }
        return;
      }

      // M1 Web GitHub OAuth 回调短码交换（?auth_code=<code>）
      const queryAuthCode = params?.get('auth_code')?.trim();
      if (queryAuthCode !== undefined && queryAuthCode !== '') {
        try {
          await useWorkspaceStore.getState().completeWebGitHubLogin(queryAuthCode);
          if (typeof window !== 'undefined') {
            const cleanUrl = new URL(window.location.href);
            cleanUrl.searchParams.delete('auth_code');
            window.history.replaceState({}, '', cleanUrl.toString());
          }
        } catch (err) {
          useWorkspaceStore
            .getState()
            .showRuleNotice(
              err instanceof Error ? err.message : String(err),
            );
        }
      } else {
        // 仅在本地存在已保存云会话时静默校验，未登录时零网络请求
        void useWorkspaceStore.getState().hydrateCloudSession();
      }

      const queryEntry = params?.get('entry');
      if (
        queryEntry === 'canvas' ||
        useWorkspaceStore.getState().appPreferences.startupRoute === 'last_workspace'
      ) {
        const projects = useWorkspaceStore.getState().projects;
        const latest =
          queryEntry === 'canvas'
            ? (projects.find((p) => p.id === 'proj_demo_commerce') ??
              projects.find((p) => !p.archived))
            : projects.find((p) => !p.archived);
        if (latest !== undefined) {
          await openProject(latest.id);
          const queryView = params?.get('view');
          if (!cancelled && (queryView === 'er' || queryView === 'flow')) {
            const views = Object.values(useWorkspaceStore.getState().workspace.views);
            const matched = views.find((v) => v.kind === queryView);
            if (matched !== undefined) {
              useWorkspaceStore.getState().setActiveView(matched.id);
            }
          }
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [discoverDefaultLocalProject, openProject]);

  const handleFitView = useCallback(() => {
    fitViewRef.current?.();
  }, []);

  const shareOverlays = (
    <>
      {shareLoading && (
        <div
          data-testid="share-loading-overlay"
          className="fixed inset-0 z-[95] flex items-center justify-center bg-black/55 backdrop-blur-sm"
        >
          <div
            className={`rounded-2xl border px-5 py-3.5 text-xs shadow-2xl ${
              theme === 'dark'
                ? 'border-white/[0.12] bg-[#0F1320] text-slate-200'
                : 'border-slate-200 bg-white text-slate-800'
            }`}
          >
            {tr('正在加载只读分享架构图…', 'Loading shared architecture…')}
          </div>
        </div>
      )}
      {shareLoadError !== null && (
        <div
          data-testid="share-load-error-card"
          className="fixed inset-0 z-[95] flex items-center justify-center bg-black/55 p-4 backdrop-blur-sm"
        >
          <div
            className={`w-full max-w-sm rounded-2xl border p-5 shadow-2xl ${
              theme === 'dark'
                ? 'border-white/[0.12] bg-[#0F1320] text-slate-100'
                : 'border-slate-200 bg-white text-slate-900'
            }`}
          >
            <div className="flex items-center gap-2 text-sm font-semibold text-rose-400">
              <AlertCircle className="h-4 w-4 shrink-0" />
              <span>{tr('无法打开只读分享链接', 'Unable to Open Shared Link')}</span>
            </div>
            <p className="mt-2 text-xs leading-relaxed opacity-80">{shareLoadError}</p>
            <p className="mt-1.5 text-[11px] opacity-60">
              {tr(
                '该链接可能已过期、被作者撤销，或对应的自有云同步源暂时不可达。',
                'This link may have expired, been revoked by its owner, or its sync server is unreachable.',
              )}
            </p>
            <div className="mt-4 flex justify-end">
              <button
                type="button"
                data-testid="share-error-back-home-btn"
                onClick={() => {
                  clearShareLoadError();
                  if (typeof window !== 'undefined') {
                    const clean = new URL(window.location.href);
                    clean.searchParams.delete('share');
                    clean.searchParams.delete('cloud');
                    window.history.replaceState({}, '', clean.toString());
                  }
                }}
                className="rounded-xl bg-sky-500 px-3.5 py-1.5 text-xs font-semibold text-slate-950 transition hover:bg-sky-400"
              >
                {tr('返回项目主页', 'Back to Home')}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );

  if (appRoute === 'home') {
    return (
      <main className="relative h-screen w-screen overflow-hidden">
        <ProjectsHome />
        <Suspense fallback={null}>
          {settingsOpen && <SettingsModal />}
          {authModalOpen && <AuthModal />}
          {teamModalOpen && <TeamWorkspaceModal />}
        </Suspense>
        {shareOverlays}
        <WorkspaceOpenPromptModal />
      </main>
    );
  }

  const showSequenceCanvas = isSequenceView || (sequencePreviewMode && activeFlowId !== null);

  return (
    <main className="relative h-screen w-screen overflow-hidden">
      {showSequenceCanvas ? (
        <Suspense fallback={null}>
          <SequenceViewCanvas
            onFitViewRef={fitViewRef}
            isTransientPreview={!isSequenceView}
          />
        </Suspense>
      ) : (
        <ArchCanvas onFitViewRef={fitViewRef} onStatsChange={setStats} />
      )}
      <LeftNavRail />
      <TopFloatingBar stats={stats} onFitView={handleFitView} />
      <FloatingInspector />
      <FlowEditorPanel />
      <SourceSyncDrawer stats={stats} />
      <CloudWorkbenchOverlay />
      <CommandPalette onFitView={handleFitView} />
      <Suspense fallback={null}>
        {settingsOpen && <SettingsModal />}
        {overlayManagerOpen && <OverlayManagerModal />}
        {exportModalOpen && <ExportModal />}
        {authModalOpen && <AuthModal />}
        {shareModalOpen && <ShareLinkModal />}
        {teamModalOpen && <TeamWorkspaceModal />}
        {revisionPanelOpen && <CloudRevisionsDrawer />}
        {commentsPanelOpen && <CloudCommentsDrawer />}
      </Suspense>
      {shareOverlays}
      <WorkspaceOpenPromptModal />
      {exportToast !== null && (
        <div
          data-testid="export-toast"
          role="status"
          className={`fixed bottom-12 left-1/2 z-[80] flex max-w-[440px] -translate-x-1/2 items-center gap-2.5 rounded-xl border px-3.5 py-2.5 text-xs shadow-2xl backdrop-blur-xl ${
            exportToast.type === 'err'
              ? theme === 'dark'
                ? 'border-rose-500/45 bg-[#1B1018]/95 text-rose-200'
                : 'border-rose-400/75 bg-rose-50/95 text-rose-900'
              : theme === 'dark'
                ? 'border-emerald-500/40 bg-[#0F1623]/95 text-slate-100'
                : 'border-emerald-400/60 bg-white/95 text-slate-800'
          }`}
        >
          {exportToast.type === 'err' ? (
            <AlertCircle className="h-4 w-4 shrink-0 text-rose-400" />
          ) : (
            <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
          )}
          <span className="min-w-0 flex-1 truncate" title={exportToast.savedPath ?? exportToast.message}>
            {exportToast.message}
          </span>
          {exportToast.savedPath !== undefined && isTauriDesktopRuntime() && (
            <button
              type="button"
              onClick={() => {
                if (exportToast.savedPath !== undefined) {
                  void revealExportedPath(exportToast.savedPath);
                }
              }}
              className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-sky-500/40 bg-sky-500/15 px-2 py-1 text-[10.5px] font-medium text-sky-400 transition hover:bg-sky-500/25"
            >
              <FolderOpen className="h-3 w-3" />
              <span>{tr('打开位置', 'Reveal in Folder')}</span>
            </button>
          )}
          <button
            type="button"
            aria-label={tr('关闭导出提示', 'Dismiss export notice')}
            onClick={clearExportToast}
            className="shrink-0 rounded p-0.5 opacity-60 transition hover:bg-slate-500/20 hover:opacity-100"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
      {lastPersistError !== null && dismissedPersistError !== lastPersistError && (
        <div
          data-testid="persist-error-banner"
          role="alert"
          className={`fixed bottom-12 left-1/2 z-50 flex max-w-xl -translate-x-1/2 items-center gap-2.5 rounded-xl border px-3.5 py-2 text-xs shadow-2xl backdrop-blur-xl ${
            theme === 'dark'
              ? 'border-rose-500/50 bg-[#1B1018]/95 text-rose-200'
              : 'border-rose-400/75 bg-rose-50/95 text-rose-900'
          }`}
        >
          <AlertCircle className="h-4 w-4 shrink-0 text-rose-400" />
          <span className="min-w-0 flex-1 truncate" title={lastPersistError}>
            {tr(
              `保存失败：${lastPersistError}`,
              `Save failed: ${lastPersistError
                .replace(/^写盘被阻断（存在 (\d+) 项 Hard Error）：/, 'Write blocked ($1 Hard Error): ')
                .replace(/检测到 parentId 层级成环：/, 'parentId hierarchy cycle detected: ')}`,
            )}
          </span>
          <button
            type="button"
            onClick={() => openDrawer('lint')}
            className="shrink-0 rounded-lg bg-rose-500/20 px-2 py-1 text-[11px] font-medium text-rose-300 transition hover:bg-rose-500/30"
          >
            {tr('查看诊断', 'View Diagnostics')}
          </button>
          <button
            type="button"
            aria-label={tr('关闭保存失败提示', 'Dismiss save error notice')}
            onClick={() => setDismissedPersistError(lastPersistError)}
            className="shrink-0 rounded p-0.5 opacity-65 transition hover:bg-rose-500/20 hover:opacity-100"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
      {lastRuleNotice !== null && (
        <div
          data-testid="rule-notice-toast"
          role="status"
          onClick={clearRuleNotice}
          className={`fixed ${
            lastPersistError !== null && dismissedPersistError !== lastPersistError
              ? 'bottom-24'
              : 'bottom-12'
          } left-1/2 z-50 flex max-w-lg -translate-x-1/2 cursor-pointer items-center gap-2 rounded-full border px-4 py-2 text-xs shadow-2xl backdrop-blur-xl ${
            theme === 'dark'
              ? 'border-amber-500/45 bg-[#111827]/95 text-amber-200'
              : 'border-amber-400/70 bg-amber-50/95 text-amber-900'
          }`}
        >
          <span className="h-2 w-2 shrink-0 rounded-full bg-amber-400" />
          <span className="leading-snug">{lastRuleNotice}</span>
        </div>
      )}
    </main>
  );
}
