import { useCallback, useEffect, useRef, useState } from 'react';
import { ArchCanvas, type ArchCanvasStats } from './components/canvas/ArchCanvas';
import { LeftNavRail } from './components/canvas/LeftNavRail';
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
  const appPreferences = useWorkspaceStore((s) => s.appPreferences);
  const discoverDefaultLocalProject = useWorkspaceStore(
    (s) => s.discoverDefaultLocalProject,
  );
  const openProject = useWorkspaceStore((s) => s.openProject);
  const syncSystemTheme = useWorkspaceStore((s) => s.syncSystemTheme);
  const checkForUpdates = useWorkspaceStore((s) => s.checkForUpdates);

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

  return (
    <main className="relative h-screen w-screen overflow-hidden">
      <ArchCanvas onFitViewRef={fitViewRef} onStatsChange={setStats} />
      <LeftNavRail />
      <TopFloatingBar stats={stats} onFitView={handleFitView} />
      <FloatingInspector />
      <FlowEditorPanel />
      <SourceSyncDrawer stats={stats} />
      <CommandPalette onFitView={handleFitView} />
      <McpConfigModal />
      <SettingsModal />
      <WorkspaceOpenPromptModal />
    </main>
  );
}
