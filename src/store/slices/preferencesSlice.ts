import type { StoreApi } from 'zustand';
import { DEFAULT_ROUTER_OPTIONS } from '../../core/schema/constants';
import {
  DEFAULT_APP_PREFERENCES,
  resolveEffectiveTheme,
  saveAppPreferences,
  type AppPreferences,
} from '../../utils/appPreferences';
import {
  deleteSandboxWorkspaceFiles,
  saveProjectRegistry,
} from '../../utils/projectRegistry';
import { isTauriDesktopRuntime, TauriNativeFsTransport } from '../../utils/tauriBridge';
import {
  APP_VERSION,
  checkLatestRelease,
  GITHUB_RELEASES_URL,
} from '../../utils/updateChecker';
import { setActiveLocale, trNow } from '../../utils/localeRuntime';
import type { StyleMode, ThemeMode, WorkspaceStoreState } from '../useWorkspaceStore';
import { nextCommandId } from '../commandBus';

export type PreferencesActions = Pick<
  WorkspaceStoreState,
  | 'toggleTheme'
  | 'setThemePreference'
  | 'syncSystemTheme'
  | 'toggleStyleMode'
  | 'setStyleMode'
  | 'toggleZenMode'
  | 'setZenMode'
  | 'setGridSize'
  | 'updateAppPreferences'
  | 'resetAppPreferences'
  | 'clearSandboxProjects'
  | 'setRouterOptions'
  | 'resetRouterOptions'
  | 'openCommandPalette'
  | 'closeCommandPalette'
  | 'toggleCommandPalette'
  | 'openMcpConfig'
  | 'closeMcpConfig'
  | 'openSettings'
  | 'setSettingsTab'
  | 'closeSettings'
  | 'openExportModal'
  | 'setExportModalTab'
  | 'closeExportModal'
  | 'showExportToast'
  | 'clearExportToast'
  | 'setSequenceShowDomainLanes'
  | 'checkForUpdates'
  | 'installLatestUpdate'
  | 'openReleasesPage'
  | 'toggleRoutingXRay'
  | 'setRoutingXRay'
>;

export function createPreferencesActions(
  set: StoreApi<WorkspaceStoreState>['setState'],
  get: StoreApi<WorkspaceStoreState>['getState'],
  deps: {
    syncDocumentTheme: (theme: ThemeMode) => void;
    schedulePersist: () => void;
  },
): PreferencesActions {
  const { syncDocumentTheme, schedulePersist } = deps;

  return {
    toggleTheme: () => {
      const next: ThemeMode = get().theme === 'dark' ? 'light' : 'dark';
      syncDocumentTheme(next);
      const nextPrefs: AppPreferences = {
        ...get().appPreferences,
        themePreference: next,
      };
      saveAppPreferences(nextPrefs);
      set({ theme: next, appPreferences: nextPrefs });
    },

    setThemePreference: (pref) => {
      const effective = resolveEffectiveTheme(pref);
      syncDocumentTheme(effective);
      const nextPrefs: AppPreferences = {
        ...get().appPreferences,
        themePreference: pref,
      };
      saveAppPreferences(nextPrefs);
      set({ theme: effective, appPreferences: nextPrefs });
    },

    syncSystemTheme: () => {
      const pref = get().appPreferences.themePreference;
      if (pref !== 'system') return;
      const effective = resolveEffectiveTheme('system');
      if (effective !== get().theme) {
        syncDocumentTheme(effective);
        set({ theme: effective });
      }
    },

    toggleStyleMode: () => {
      const current = get().styleMode;
      const next: StyleMode =
        current === 'engineering'
          ? 'editorial'
          : current === 'editorial'
            ? 'sketch'
            : 'engineering';
      const nextPrefs: AppPreferences = { ...get().appPreferences, styleMode: next };
      saveAppPreferences(nextPrefs);
      set({ styleMode: next, appPreferences: nextPrefs });
    },

    setStyleMode: (next) => {
      if (get().styleMode === next) return;
      const nextPrefs: AppPreferences = { ...get().appPreferences, styleMode: next };
      saveAppPreferences(nextPrefs);
      set({ styleMode: next, appPreferences: nextPrefs });
    },

    toggleZenMode: () => {
      set((state) => ({ zenMode: !state.zenMode }));
    },

    setGridSize: (size) => {
      const clamped = Math.max(8, Math.min(80, Math.round(size)));
      const state = get();
      const prevConfig = state.workspace.config;
      if (prevConfig.preferences.gridSize === clamped) return;
      const nextConfig = {
        ...structuredClone(prevConfig),
        preferences: { ...prevConfig.preferences, gridSize: clamped },
      };
      // 走命令总线：网格间距属于工作区语义配置，必须可撤销且与写盘/校验报告保持一致。
      get().dispatchCommand({
        commandId: nextCommandId('model'),
        timestamp: Date.now(),
        mergeKey: 'cfg:grid-size',
        track: 'model',
        viewId: state.activeViewId,
        label: trNow(`调整网格间距为 ${clamped}px`, `Set grid size to ${clamped}px`),
        doOps: [{ target: 'workspace', action: 'upsert', id: prevConfig.id, value: nextConfig }],
        undoOps: [
          { target: 'workspace', action: 'upsert', id: prevConfig.id, value: prevConfig },
        ],
      });
    },

    updateAppPreferences: (patch) => {
      const nextPrefs: AppPreferences = { ...get().appPreferences, ...patch };
      if (patch.locale !== undefined) {
        setActiveLocale(nextPrefs.locale);
      }
      saveAppPreferences(nextPrefs);
      set({ appPreferences: nextPrefs });
    },

    resetAppPreferences: () => {
      const defaults: AppPreferences = { ...DEFAULT_APP_PREFERENCES };
      setActiveLocale(defaults.locale);
      const effective = resolveEffectiveTheme(defaults.themePreference);
      syncDocumentTheme(effective);
      saveAppPreferences(defaults);
      const nextWs = structuredClone(get().workspace);
      nextWs.config.preferences.gridSize = 20;
      set({
        theme: effective,
        styleMode: defaults.styleMode,
        routerOptions: {
          ...DEFAULT_ROUTER_OPTIONS,
          crossingStyle: defaults.crossingStyle,
        },
        appPreferences: defaults,
        workspace: nextWs,
      });
      schedulePersist();
    },

    clearSandboxProjects: () => {
      const state = get();
      for (const proj of state.projects) {
        if (proj.kind === 'sandbox') {
          deleteSandboxWorkspaceFiles(proj.id);
        }
      }
      const remaining = state.projects.filter((p) => p.kind !== 'sandbox');
      saveProjectRegistry(remaining);
      const activeStillExists = remaining.some((p) => p.id === state.activeProjectId);
      const activeWasDeleted = !activeStillExists && state.activeProjectId !== null;
      set({
        projects: remaining,
        // 当前打开的项目被删除时不能把 activeProjectId 指向别的项目，
        // 否则后续自动保存会把已删除项目的内容写进另一个项目。
        activeProjectId: activeStillExists ? state.activeProjectId : null,
        ...(activeWasDeleted
          ? {
              appRoute: 'home' as const,
              commandPaletteOpen: false,
              drawerOpen: false,
            }
          : {}),
      });
    },

    setZenMode: (value) => {
      set({ zenMode: value });
    },

    setRouterOptions: (patch) => {
      set((state) => ({
        routerOptions: {
          ...state.routerOptions,
          ...patch,
        },
      }));
    },

    resetRouterOptions: () => {
      set({ routerOptions: { ...DEFAULT_ROUTER_OPTIONS } });
    },

    openCommandPalette: () => {
      set({ commandPaletteOpen: true });
    },

    closeCommandPalette: () => {
      set({ commandPaletteOpen: false });
    },

    openMcpConfig: () => {
      // 统一收拢至设置弹窗的「AI 协作与 MCP」页签（持久化只读开关 + 完整工具目录），消除双入口分裂
      set({
        mcpConfigOpen: false,
        settingsOpen: true,
        settingsTab: 'mcp',
      });
    },

    closeMcpConfig: () => {
      set({ mcpConfigOpen: false });
    },

    openSettings: (tab) => {
      set((state) => ({
        settingsOpen: true,
        settingsTab: tab ?? state.settingsTab,
      }));
    },

    setSettingsTab: (tab) => {
      set({ settingsTab: tab });
    },

    closeSettings: () => {
      set({ settingsOpen: false });
    },

    openExportModal: (tab) => {
      set((state) => ({
        exportModalOpen: true,
        exportModalTab: tab ?? state.exportModalTab,
      }));
    },

    setExportModalTab: (tab) => {
      set({ exportModalTab: tab });
    },

    closeExportModal: () => {
      set({ exportModalOpen: false });
    },

    showExportToast: (toast) => {
      set({ exportToast: toast });
    },

    clearExportToast: () => {
      set({ exportToast: null });
    },

    setSequenceShowDomainLanes: (show) => {
      set({ sequenceShowDomainLanes: show });
    },

    checkForUpdates: async (options) => {
      if (get().updateCheckStatus === 'checking' || get().updateCheckStatus === 'downloading') {
        return;
      }
      if (options?.silent !== true) {
        set({
          updateCheckStatus: 'checking',
          updateError: null,
          updateDownloadProgress: null,
        });
      }
      try {
        const info = await checkLatestRelease();
        set({
          updateInfo: info,
          updateError: null,
          updateCheckStatus: info.hasUpdate ? 'available' : 'up_to_date',
        });
      } catch (err) {
        if (options?.silent === true) {
          return;
        }
        set({
          updateCheckStatus: 'error',
          updateError: err instanceof Error ? err.message : String(err),
        });
      }
    },

    installLatestUpdate: async () => {
      const info = get().updateInfo;
      const targetUrl = info?.downloadUrl ?? info?.releaseUrl ?? GITHUB_RELEASES_URL;
      const assetName =
        info?.assetName ?? `ArchWeft_${info?.latestVersion ?? APP_VERSION}_x64-setup.exe`;

      if (isTauriDesktopRuntime()) {
        const transport = new TauriNativeFsTransport();
        if (info?.downloadUrl !== null && info?.downloadUrl !== undefined) {
          if (info.expectedSha256 === null) {
            set({
              updateCheckStatus: 'error',
              updateError: trNow(
                '该版本发布未提供 SHA-256 校验值，为安全起见已阻止自动安装；请在 Releases 页面手动下载并校验。',
                'This release does not provide a SHA-256 checksum; automatic installation was blocked for security. Please download and verify it manually from the Releases page.',
              ),
              updateDownloadProgress: null,
            });
            void transport.openExternalUrl(targetUrl);
            return;
          }
          set({
            updateCheckStatus: 'downloading',
            updateError: null,
            updateDownloadProgress: {
              phase: 'connecting',
              downloadedBytes: 0,
              totalBytes: info.assetSize,
              percent: 0,
              speedBps: null,
              fileName: assetName,
              message: trNow('正在连接 GitHub Releases…', 'Connecting to GitHub Releases…'),
            },
          });
          const unsubscribe = transport.subscribeUpdateDownloadProgress((progress) => {
            set({ updateDownloadProgress: progress });
          });
          try {
            await get().flushPersistNow();
            await transport.downloadAndRunInstaller(
              info.downloadUrl,
              assetName,
              info.expectedSha256,
              info.assetSize,
            );
            return;
          } catch (err) {
            set({
              updateCheckStatus: 'error',
              updateError: err instanceof Error ? err.message : String(err),
              updateDownloadProgress: null,
            });
            return;
          } finally {
            unsubscribe();
          }
        }
        try {
          await transport.openExternalUrl(targetUrl);
        } catch (err) {
          set({
            updateCheckStatus: 'error',
            updateError: err instanceof Error ? err.message : String(err),
          });
        }
        return;
      }

      if (typeof window !== 'undefined') {
        window.open(targetUrl, '_blank', 'noopener,noreferrer');
      }
    },

    openReleasesPage: async () => {
      const url = get().updateInfo?.releaseUrl ?? GITHUB_RELEASES_URL;
      if (isTauriDesktopRuntime()) {
        try {
          const transport = new TauriNativeFsTransport();
          await transport.openExternalUrl(url);
          return;
        } catch {
          // fallback to window.open
        }
      }
      if (typeof window !== 'undefined') {
        window.open(url, '_blank', 'noopener,noreferrer');
      }
    },

    toggleCommandPalette: () => {
      set((state) => ({ commandPaletteOpen: !state.commandPaletteOpen }));
    },

    toggleRoutingXRay: () => {
      set((state) => ({ routingXRayEnabled: !state.routingXRayEnabled }));
    },

    setRoutingXRay: (value) => {
      set({ routingXRayEnabled: value });
    },
  };
}
