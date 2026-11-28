import { useCallback, useEffect, useRef, useState } from 'react';
import { ArchCanvas, type ArchCanvasStats } from './components/canvas/ArchCanvas';
import { LeftNavRail } from './components/canvas/LeftNavRail';
import { SequenceViewCanvas } from './components/canvas/SequenceViewCanvas';
import { SourceSyncDrawer } from './components/drawer/SourceSyncDrawer';
import { ProjectsHome } from './components/home/ProjectsHome';
import { FloatingInspector } from './components/inspector/FloatingInspector';
import { FlowEditorPanel } from './components/inspector/FlowEditorPanel';
import { CommandPalette } from './components/topbar/CommandPalette';
import { McpConfigModal } from './components/topbar/McpConfigModal';
import { SettingsModal } from './components/topbar/SettingsModal';
import { TopFloatingBar } from './components/topbar/TopFloatingBar';
import { WorkspaceOpenPromptModal } from './components/topbar/WorkspaceOpenPromptModal';
import { useWorkspaceStore } from './store/useWorkspaceStore';
import { isTauriDesktopRuntime } from './utils/tauriBridge';

export default function App() {
  const fitViewRef = useRef<(() => void) | null>(null);
  const [stats, setStats] = useState<ArchCanvasStats>({
    entityCount: 0,
    visibleEdgeCount: 0,
    rawEdgeCount: 0,
  });

  const appRoute = useWorkspaceStore((s) => s.appRoute);
  const workspace = useWorkspaceStore((s) => s.workspace);
  const activeViewId = useWorkspaceStore((s) => s.activeViewId);
  const activeFlowId = useWorkspaceStore((s) => s.activeFlowId);
  const sequencePreviewMode = useWorkspaceStore((s) => s.sequencePreviewMode);
  const lastRuleNotice = useWorkspaceStore((s) => s.lastRuleNotice);
  const clearRuleNotice = useWorkspaceStore((s) => s.clearRuleNotice);
  const theme = useWorkspaceStore((s) => s.theme);
  const appPreferences = useWorkspaceStore((s) => s.appPreferences);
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
    if (!appPreferences.autoUpdate) return;
    const timer = window.setTimeout(() => {
      void checkForUpdates({ silent: true });
    }, 1800);
    return () => window.clearTimeout(timer);
  }, [appPreferences.autoUpdate, checkForUpdates]);

  // 跟随系统主题时监听操作系统深浅色切换
  useEffect(() => {
    if (
      appPreferences.themePreference !== 'system' ||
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
  }, [appPreferences.themePreference, syncSystemTheme]);

  // 启动时：桌面端自动探测并登记当前仓库 `.arch/`；若用户设置为「自动恢复上次画布」则直接进入最近项目
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      if (isTauriDesktopRuntime()) {
        await discoverDefaultLocalProject();
      }
      if (cancelled) return;
      if (appPreferences.startupRoute === 'last_workspace') {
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
  }, [appPreferences.startupRoute, discoverDefaultLocalProject, openProject]);

  const handleFitView = useCallback(() => {
    fitViewRef.current?.();
  }, []);

  if (appRoute === 'home') {
    return (
      <main className="relative h-screen w-screen overflow-hidden">
        <ProjectsHome />
        <McpConfigModal />
        <SettingsModal />
        <WorkspaceOpenPromptModal />
      </main>
    );
  }

  const activeView = workspace.views[activeViewId];
  const isSequenceView = activeView?.kind === 'flow';
  const showSequenceCanvas = isSequenceView || (sequencePreviewMode && activeFlowId !== null);

  return (
    <main className="relative h-screen w-screen overflow-hidden">
      {showSequenceCanvas ? (
        <SequenceViewCanvas
          onFitViewRef={fitViewRef}
          isTransientPreview={!isSequenceView}
        />
      ) : (
        <ArchCanvas onFitViewRef={fitViewRef} onStatsChange={setStats} />
      )}
      <LeftNavRail />
      <TopFloatingBar stats={stats} onFitView={handleFitView} />
      <FloatingInspector />
      <FlowEditorPanel />
      <SourceSyncDrawer stats={stats} />
      <CommandPalette onFitView={handleFitView} />
      <McpConfigModal />
      <SettingsModal />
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
