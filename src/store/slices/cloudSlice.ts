import type { StoreApi } from 'zustand';
import {
  deserializeWorkspaceWithDiagnostics,
  serializeWorkspace,
} from '../../core/engine/serializer';
import { validateWorkspace } from '../../core/engine/validator';
import type {
  CloudProjectSummary,
  CloudShareLink,
  CloudUser,
  EmailOtpPurpose,
} from '../../core/storage/cloudContract';
import { VirtualFsAdapter } from '../../core/storage/virtualFs';
import {
  CloudApiClient,
  createPkcePair,
  loadSavedCloudSession,
  loadSavedCloudSourceConfig,
  OFFICIAL_AUTH_API_URL,
  resolveEffectiveCloudServerUrl,
  saveCloudSourceConfig,
  type CloudSourceMode,
} from '../../utils/cloudClient';
import { trNow } from '../../utils/localeRuntime';
import {
  extractWorkspaceMetrics,
  saveProjectRegistry,
  saveSandboxWorkspaceFiles,
  type ProjectEntry,
} from '../../utils/projectRegistry';
import { isTauriDesktopRuntime, TauriNativeFsTransport } from '../../utils/tauriBridge';
import type { CommandDispatcher } from '../commandBus';
import type { WorkspaceStoreState } from '../workspaceStoreTypes';

export interface CloudSharedViewInfo {
  slug: string;
  title: string;
  projectName: string;
  revision: number;
  pinned: boolean;
  expiresAt: string | null;
}

export interface CloudSyncConflictState {
  serverRevision: number;
  serverFiles: Record<string, string>;
}

export interface CloudState {
  /** 官方统一账号认证后端（固定官方，不可运行时替换） */
  authServerUrl: string;
  /** 云同步资源平台模式（官方平台 / 自有源） */
  sourceMode: CloudSourceMode;
  customServerUrl: string;
  /** 当前生效的云同步资源平台地址 */
  serverUrl: string;
  user: CloudUser | null;
  githubOAuthEnabled: boolean;
  authModalOpen: boolean;
  shareModalOpen: boolean;
  projects: CloudProjectSummary[];
  loadingProjects: boolean;
  activeCloudProjectId: string | null;
  activeCloudRevision: number | null;
  syncStatus: 'idle' | 'syncing' | 'synced' | 'conflict' | 'error';
  syncError: string | null;
  syncConflict: CloudSyncConflictState | null;
  activeShares: CloudShareLink[];
  sharedView: CloudSharedViewInfo | null;
}

const initialCloudSource = loadSavedCloudSourceConfig();
const initialCloudServerUrl = resolveEffectiveCloudServerUrl(initialCloudSource);
const initialCloudSession = loadSavedCloudSession();
const sharedCloudClient = new CloudApiClient(initialCloudServerUrl, initialCloudSession);

export function createInitialCloudState(): CloudState {
  return {
    authServerUrl: OFFICIAL_AUTH_API_URL,
    sourceMode: initialCloudSource.sourceMode,
    customServerUrl: initialCloudSource.customServerUrl,
    serverUrl: initialCloudServerUrl,
    user: initialCloudSession?.user ?? null,
    githubOAuthEnabled: false,
    authModalOpen: false,
    shareModalOpen: false,
    projects: [],
    loadingProjects: false,
    activeCloudProjectId: null,
    activeCloudRevision: null,
    syncStatus: 'idle',
    syncError: null,
    syncConflict: null,
    activeShares: [],
    sharedView: null,
  };
}

export type CloudActions = Pick<
  WorkspaceStoreState,
  | 'setCloudSourceConfig'
  | 'setCloudServerUrl'
  | 'openAuthModal'
  | 'closeAuthModal'
  | 'openShareModal'
  | 'closeShareModal'
  | 'hydrateCloudSession'
  | 'sendCloudEmailOtp'
  | 'registerCloudEmail'
  | 'loginCloudEmail'
  | 'loginCloudGitHub'
  | 'completeWebGitHubLogin'
  | 'logoutCloud'
  | 'refreshCloudProjects'
  | 'uploadCurrentWorkspaceToCloud'
  | 'openCloudProject'
  | 'pushActiveCloudProject'
  | 'resolveCloudConflictUseServer'
  | 'deleteCloudProject'
  | 'loadActiveProjectShares'
  | 'createActiveProjectShare'
  | 'revokeActiveProjectShare'
  | 'openPublicShareLink'
  | 'cloneSharedWorkspaceToLocal'
  | 'exitSharedView'
>;

async function mountFilesInWorkbench(
  set: StoreApi<WorkspaceStoreState>['setState'],
  dispatcher: CommandDispatcher,
  files: Record<string, string>,
): Promise<{ workspaceId: string; defaultViewId: string }> {
  const parsed = deserializeWorkspaceWithDiagnostics(files);
  const vfs = new VirtualFsAdapter(parsed.workspace);
  const statuses = await vfs.getFileStatuses();
  const report = validateWorkspace(parsed.workspace, {
    rawEntityFileSource: parsed.rawEntityFileSource,
    extraDiagnostics: parsed.diagnostics,
  });
  dispatcher.clear();
  const defaultViewId =
    parsed.workspace.views[parsed.workspace.config.defaultViewId] !== undefined
      ? parsed.workspace.config.defaultViewId
      : Object.keys(parsed.workspace.views)[0] ?? 'view_l1_system';

  set({
    appRoute: 'workspace',
    storageMode: 'virtual',
    nativeFs: null,
    nativeRootDir: null,
    gitBranch: null,
    vfs,
    workspace: parsed.workspace,
    activeViewId: defaultViewId,
    activeFlowId: null,
    activeFlowStepOrder: null,
    activeEnvOverlayId: null,
    rawEntityFileSource: parsed.rawEntityFileSource,
    validationReport: report,
    fileStatuses: statuses,
    selectedEntityId: null,
    selectedEntityIds: [],
    selectedEdgeId: null,
    inspectorOpen: false,
    lastPersistError: null,
    history: dispatcher.getSnapshot(defaultViewId),
  });
  return { workspaceId: parsed.workspace.config.id, defaultViewId };
}

export function createCloudActions(
  set: StoreApi<WorkspaceStoreState>['setState'],
  get: StoreApi<WorkspaceStoreState>['getState'],
  dispatcher: CommandDispatcher,
): CloudActions {
  const patchCloud = (partial: Partial<CloudState>) => {
    set((prev) => ({ cloud: { ...prev.cloud, ...partial } }));
  };

  return {
    setCloudSourceConfig: (input) => {
      const prev = get().cloud;
      const saved = saveCloudSourceConfig({
        sourceMode: input.sourceMode,
        customServerUrl: input.customServerUrl ?? prev.customServerUrl,
      });
      const effectiveUrl = resolveEffectiveCloudServerUrl(saved);
      sharedCloudClient.setSyncServerUrl(effectiveUrl);
      const changed = effectiveUrl !== prev.serverUrl;
      patchCloud({
        sourceMode: saved.sourceMode,
        customServerUrl: saved.customServerUrl,
        serverUrl: effectiveUrl,
        syncError: null,
        ...(changed
          ? {
              projects: [],
              activeCloudProjectId: null,
              activeCloudRevision: null,
              activeShares: [],
              syncConflict: null,
              syncStatus: 'idle' as const,
            }
          : {}),
      });
      if (changed && prev.user !== null && effectiveUrl !== '') {
        void get().refreshCloudProjects();
      }
    },

    setCloudServerUrl: (url) => {
      const trimmed = url.trim();
      get().setCloudSourceConfig(
        trimmed === ''
          ? { sourceMode: 'official', customServerUrl: '' }
          : { sourceMode: 'custom', customServerUrl: trimmed },
      );
    },

    openAuthModal: () => {
      patchCloud({ authModalOpen: true, syncError: null });
      void sharedCloudClient
        .getAuthProviders()
        .then((p) => patchCloud({ githubOAuthEnabled: p.github }))
        .catch(() => patchCloud({ githubOAuthEnabled: false }));
    },

    closeAuthModal: () => {
      patchCloud({ authModalOpen: false, syncError: null });
    },

    openShareModal: () => {
      patchCloud({ shareModalOpen: true });
      const activeId = get().cloud.activeCloudProjectId;
      if (activeId !== null) {
        void get().loadActiveProjectShares();
      }
    },

    closeShareModal: () => {
      patchCloud({ shareModalOpen: false });
    },

    hydrateCloudSession: async () => {
      sharedCloudClient.setSyncServerUrl(get().cloud.serverUrl);
      const saved = loadSavedCloudSession();
      if (saved === null) return;
      sharedCloudClient.setSession(saved);
      try {
        const { user } = await sharedCloudClient.getMe();
        patchCloud({ user });
        if (get().cloud.serverUrl !== '') {
          await get().refreshCloudProjects();
        }
      } catch {
        patchCloud({ user: null, projects: [] });
      }
    },

    sendCloudEmailOtp: async (email, purpose: EmailOtpPurpose) => {
      await sharedCloudClient.sendEmailOtp(email, purpose);
    },

    registerCloudEmail: async (input) => {
      const session = await sharedCloudClient.registerWithEmail({
        ...input,
        platform: isTauriDesktopRuntime() ? 'desktop' : 'web',
      });
      patchCloud({ user: session.user, authModalOpen: false, syncError: null });
      await get().refreshCloudProjects();
    },

    loginCloudEmail: async (input) => {
      const session = await sharedCloudClient.loginWithEmail({
        ...input,
        platform: isTauriDesktopRuntime() ? 'desktop' : 'web',
      });
      patchCloud({ user: session.user, authModalOpen: false, syncError: null });
      await get().refreshCloudProjects();
    },

    loginCloudGitHub: async () => {
      const authBaseUrl = sharedCloudClient.getAuthServerUrl();
      if (isTauriDesktopRuntime()) {
        const { codeVerifier, codeChallenge } = await createPkcePair();
        const transport = new TauriNativeFsTransport();
        const authCode = await transport.waitDesktopOAuthCallback({
          authorizeUrlBase: `${authBaseUrl}/api/v1/auth/github/start`,
          codeChallenge,
        });
        const session = await sharedCloudClient.exchangeGitHubAuthCode({
          code: authCode,
          codeVerifier,
        });
        patchCloud({ user: session.user, authModalOpen: false, syncError: null });
        if (get().cloud.serverUrl !== '') {
          await get().refreshCloudProjects();
        }
        return;
      }
      window.location.href = `${authBaseUrl}/api/v1/auth/github/start?mode=web`;
    },

    completeWebGitHubLogin: async (authCode) => {
      const session = await sharedCloudClient.exchangeGitHubAuthCode({ code: authCode });
      patchCloud({ user: session.user, authModalOpen: false, syncError: null });
      if (get().cloud.serverUrl !== '') {
        await get().refreshCloudProjects();
      }
    },

    logoutCloud: async () => {
      await sharedCloudClient.logout();
      patchCloud({
        user: null,
        projects: [],
        activeCloudProjectId: null,
        activeCloudRevision: null,
        activeShares: [],
        syncStatus: 'idle',
        syncConflict: null,
        syncError: null,
      });
    },

    refreshCloudProjects: async () => {
      if (get().cloud.user === null || get().cloud.serverUrl === '') return;
      patchCloud({ loadingProjects: true, syncError: null });
      try {
        const projects = await sharedCloudClient.listProjects();
        patchCloud({ projects, loadingProjects: false });
      } catch (err) {
        patchCloud({
          loadingProjects: false,
          syncError: err instanceof Error ? err.message : String(err),
        });
      }
    },

    uploadCurrentWorkspaceToCloud: async (name, description) => {
      const state = get();
      if (state.cloud.user === null) {
        patchCloud({ authModalOpen: true });
        return null;
      }
      patchCloud({ syncStatus: 'syncing', syncError: null });
      try {
        const files = serializeWorkspace(state.workspace);
        const snap = await sharedCloudClient.createProject({
          name: name ?? state.workspace.config.name,
          ...(description !== undefined ? { description } : {}),
          files,
        });
        patchCloud({
          activeCloudProjectId: snap.project.id,
          activeCloudRevision: snap.revision,
          syncStatus: 'synced',
          syncConflict: null,
          sharedView: null,
        });
        await get().refreshCloudProjects();
        return snap.project.id;
      } catch (err) {
        patchCloud({
          syncStatus: 'error',
          syncError: err instanceof Error ? err.message : String(err),
        });
        return null;
      }
    },

    openCloudProject: async (projectId) => {
      patchCloud({ syncStatus: 'syncing', syncError: null, syncConflict: null });
      try {
        const snap = await sharedCloudClient.getProjectSnapshot(projectId);
        await mountFilesInWorkbench(set, dispatcher, snap.files);
        patchCloud({
          activeCloudProjectId: snap.project.id,
          activeCloudRevision: snap.revision,
          syncStatus: 'synced',
          syncConflict: null,
          sharedView: null,
        });
      } catch (err) {
        patchCloud({
          syncStatus: 'error',
          syncError: err instanceof Error ? err.message : String(err),
        });
      }
    },

    pushActiveCloudProject: async (options) => {
      const state = get();
      const projectId = state.cloud.activeCloudProjectId;
      const baseRevision = state.cloud.activeCloudRevision;
      if (projectId === null || baseRevision === null || state.cloud.user === null) {
        return false;
      }
      patchCloud({ syncStatus: 'syncing', syncError: null });
      try {
        const effectiveBase =
          options?.force === true && state.cloud.syncConflict !== null
            ? state.cloud.syncConflict.serverRevision
            : baseRevision;
        const files = serializeWorkspace(state.workspace);
        const res = await sharedCloudClient.pushProjectSnapshot({
          projectId,
          baseRevision: effectiveBase,
          name: state.workspace.config.name,
          ...(options?.message !== undefined ? { message: options.message } : {}),
          files,
        });
        if (!res.ok) {
          patchCloud({
            syncStatus: 'conflict',
            syncConflict: {
              serverRevision: res.conflict.serverRevision,
              serverFiles: res.conflict.serverFiles,
            },
            syncError: res.conflict.error,
          });
          return false;
        }
        patchCloud({
          activeCloudRevision: res.snapshot.revision,
          syncStatus: 'synced',
          syncConflict: null,
          syncError: null,
        });
        await get().refreshCloudProjects();
        return true;
      } catch (err) {
        patchCloud({
          syncStatus: 'error',
          syncError: err instanceof Error ? err.message : String(err),
        });
        return false;
      }
    },

    resolveCloudConflictUseServer: () => {
      const conflict = get().cloud.syncConflict;
      if (conflict === null) return;
      void mountFilesInWorkbench(set, dispatcher, conflict.serverFiles).then(() => {
        patchCloud({
          activeCloudRevision: conflict.serverRevision,
          syncStatus: 'synced',
          syncConflict: null,
          syncError: null,
        });
      });
    },

    deleteCloudProject: async (projectId) => {
      await sharedCloudClient.deleteProject(projectId);
      const curActive = get().cloud.activeCloudProjectId;
      if (curActive === projectId) {
        patchCloud({
          activeCloudProjectId: null,
          activeCloudRevision: null,
          activeShares: [],
          syncStatus: 'idle',
        });
      }
      await get().refreshCloudProjects();
    },

    loadActiveProjectShares: async () => {
      const projectId = get().cloud.activeCloudProjectId;
      if (projectId === null) return;
      const shares = await sharedCloudClient.listShareLinks(projectId);
      patchCloud({ activeShares: shares });
    },

    createActiveProjectShare: async (input) => {
      const projectId = get().cloud.activeCloudProjectId;
      if (projectId === null) return null;
      const res = await sharedCloudClient.createShareLink({
        projectId,
        ...input,
      });
      await get().loadActiveProjectShares();
      return res;
    },

    revokeActiveProjectShare: async (projectId, shareId) => {
      await sharedCloudClient.revokeShareLink(projectId, shareId);
      await get().loadActiveProjectShares();
    },

    openPublicShareLink: async (slug, serverUrlOverride) => {
      const override =
        serverUrlOverride !== undefined && serverUrlOverride.trim() !== ''
          ? serverUrlOverride
          : get().cloud.serverUrl === '' && typeof window !== 'undefined'
            ? window.location.origin
            : undefined;
      const payload = await sharedCloudClient.fetchPublicShare(slug, override);
      await mountFilesInWorkbench(set, dispatcher, payload.files);
      patchCloud({
        activeCloudProjectId: null,
        activeCloudRevision: null,
        syncStatus: 'idle',
        syncError: null,
        syncConflict: null,
        sharedView: {
          slug: payload.slug,
          title: payload.title,
          projectName: payload.projectName,
          revision: payload.revision,
          pinned: payload.pinned,
          expiresAt: payload.expiresAt,
        },
      });
    },

    cloneSharedWorkspaceToLocal: () => {
      const state = get();
      const shared = state.cloud.sharedView;
      const files = serializeWorkspace(state.workspace);
      const now = Date.now();
      const id = `proj_shared_${now.toString(36)}`;
      const metrics = extractWorkspaceMetrics(state.workspace);
      const entry: ProjectEntry = {
        id,
        name: shared !== null ? `${shared.projectName} (Copy)` : state.workspace.config.name,
        kind: 'sandbox',
        pinned: false,
        archived: false,
        tags: ['shared'],
        description: trNow('从只读分享链接克隆的本地沙盒副本', 'Editable local sandbox cloned from read-only share'),
        createdAt: now,
        lastOpenedAt: now,
        ...metrics,
      };
      saveSandboxWorkspaceFiles(id, files);
      const nextProjects = [entry, ...state.projects];
      saveProjectRegistry(nextProjects);
      set({
        projects: nextProjects,
        activeProjectId: id,
        cloud: { ...state.cloud, sharedView: null },
      });
    },

    exitSharedView: () => {
      patchCloud({ sharedView: null });
      set({ appRoute: 'home' });
    },
  };
}
