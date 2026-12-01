import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { ArchCanvas, type ArchCanvasStats } from './components/canvas/ArchCanvas';
import { LeftNavRail } from './components/canvas/LeftNavRail';
import { SourceSyncDrawer } from './components/drawer/SourceSyncDrawer';
import { ProjectsHome } from './components/home/ProjectsHome';
import { FloatingInspector } from './components/inspector/FloatingInspector';
import { FlowEditorPanel } from './components/inspector/FlowEditorPanel';
import { CommandPalette } from './components/topbar/CommandPalette';
import { TopFloatingBar } from './components/topbar/TopFloatingBar';
import { WorkspaceOpenPromptModal } from './components/topbar/WorkspaceOpenPromptModal';
import { useWorkspaceStore } from './store/useWorkspaceStore';
import { isTauriDesktopRuntime } from './utils/tauriBridge';

const SequenceViewCanvas = lazy(() =>
  import('./components/canvas/SequenceViewCanvas').then((m) => ({
    default: m.SequenceViewCanvas,
  })),
);
const McpConfigModal = lazy(() =>
  import('./components/topbar/McpConfigModal').then((m) => ({
    default: m.McpConfigModal,
  })),
);
const SettingsModal = lazy(() =>
  import('./components/topbar/SettingsModal').then((m) => ({
    default: m.SettingsModal,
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
  const mcpConfigOpen = useWorkspaceStore((s) => s.mcpConfigOpen);
  const settingsOpen = useWorkspaceStore((s) => s.settingsOpen);
  const lastRuleNotice = useWorkspaceStore((s) => s.lastRuleNotice);
  const clearRuleNotice = useWorkspaceStore((s) => s.clearRuleNotice);
  const theme = useWorkspaceStore((s) => s.theme);
  const autoUpdate = useWorkspaceStore((s) => s.appPreferences.autoUpdate);
  const themePreference = useWorkspaceStore((s) => s.appPreferences.themePreference);
  const discoverDefaultLocalProject = useWorkspaceStore(
    (s) => s.discoverDefaultLocalProject,
  );
  const openProject = useWorkspaceStore((s) => s.openProject);
  const syncSystemTheme = useWorkspaceStore((s) => s.syncSystemTheme);
  const checkForUpdates = useWorkspaceStore((s) => s.checkForUpdates);

  // 规则拦截提示条 4.5 秒后自动淡出
  useEffect(() => {
    if (lastRuleNotice === null) return;
    const timer = window.setTimeout(() => {
      clearRuleNotice();
    }, 4500);
    return () => window.clearTimeout(timer);
  }, [lastRuleNotice, clearRuleNotice]);

  // 开启「自动更新」时，应用启动后延迟静默检查 GitHub Releases 最新版本
  useEffect(() => {
    if (!autoUpdate) return;
    const timer = window.setTimeout(() => {
      void checkForUpdates({ silent: true });
    }, 1800);
    return () => window.clearTimeout(timer);
  }, [autoUpdate, checkForUpdates]);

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
      if (useWorkspaceStore.getState().appPreferences.startupRoute === 'last_workspace') {
        const latest = useWorkspaceStore
          .getState()
          .projects.find((p) => !p.archived);
        if (latest !== undefined) {
          await openProject(latest.id);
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

  if (appRoute === 'home') {
    return (
      <main className="relative h-screen w-screen overflow-hidden">
        <ProjectsHome />
        <Suspense fallback={null}>
          {mcpConfigOpen && <McpConfigModal />}
          {settingsOpen && <SettingsModal />}
        </Suspense>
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
      <CommandPalette onFitView={handleFitView} />
      <Suspense fallback={null}>
        {mcpConfigOpen && <McpConfigModal />}
        {settingsOpen && <SettingsModal />}
      </Suspense>
      <WorkspaceOpenPromptModal />
      {lastRuleNotice !== null && (
        <div
          data-testid="rule-notice-toast"
          role="status"
          onClick={clearRuleNotice}
          className={`fixed bottom-12 left-1/2 z-50 flex max-w-lg -translate-x-1/2 cursor-pointer items-center gap-2 rounded-full border px-4 py-2 text-xs shadow-2xl backdrop-blur-xl ${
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
