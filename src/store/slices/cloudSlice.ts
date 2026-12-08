import type { StoreApi } from 'zustand';
import {
  deserializeWorkspaceWithDiagnostics,
  serializeWorkspace,
} from '../../core/engine/serializer';
import { validateWorkspace } from '../../core/engine/validator';
import type {
  CloudOrgInvite,
  CloudOrgMember,
  CloudOrgRole,
  CloudOrganizationSummary,
  CloudProjectSummary,
  CloudReviewComment,
  CloudRevisionSnapshot,
  CloudRevisionSummary,
  CloudShareLink,
  CloudUser,
  EmailOtpPurpose,
} from '../../core/storage/cloudContract';
import { VirtualFsAdapter } from '../../core/storage/virtualFs';
import {
  CloudApiClient,
  computeWorkspaceFilesHash,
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
  /** 可选自有同步源附加访问令牌（仅发往自有源） */
  customSyncToken: string;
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
  /** 当前打开云端项目的角色（owner / editor / viewer） */
  activeProjectRole: CloudOrgRole | null;
  /** 上次成功同步时的工作区内容指纹（用于判断是否存在本地未推送改动） */
  lastSyncedHash: string | null;
  syncStatus: 'idle' | 'syncing' | 'synced' | 'conflict' | 'error';
  syncError: string | null;
  syncConflict: CloudSyncConflictState | null;
  activeShares: CloudShareLink[];
  sharedView: CloudSharedViewInfo | null;
  shareLoading: boolean;
  shareLoadError: string | null;
  // M2: Teams & Organizations
  orgs: CloudOrganizationSummary[];
  activeOrgFilter: 'all' | 'personal' | string;
  teamModalOpen: boolean;
  activeTeamOrgId: string | null;
  activeOrgMembers: CloudOrgMember[];
  activeOrgInvites: CloudOrgInvite[];
  loadingTeamDetails: boolean;
  // M2: Cloud Revisions & Visual Diff
  revisions: CloudRevisionSummary[];
  loadingRevisions: boolean;
  revisionPanelOpen: boolean;
  diffCloudRevisionSnapshot: CloudRevisionSnapshot | null;
  // M2: Review Comments
  comments: CloudReviewComment[];
  loadingComments: boolean;
  commentsPanelOpen: boolean;
}

const initialCloudSource = loadSavedCloudSourceConfig();
const initialCloudServerUrl = resolveEffectiveCloudServerUrl(initialCloudSource);
const initialCloudSession = loadSavedCloudSession();
const sharedCloudClient = new CloudApiClient(
  initialCloudServerUrl,
  initialCloudSession,
  OFFICIAL_AUTH_API_URL,
  initialCloudSource.customSyncToken ?? '',
);

export function createInitialCloudState(): CloudState {
  return {
    authServerUrl: OFFICIAL_AUTH_API_URL,
    sourceMode: initialCloudSource.sourceMode,
    customServerUrl: initialCloudSource.customServerUrl,
    customSyncToken: initialCloudSource.customSyncToken ?? '',
    serverUrl: initialCloudServerUrl,
    user: initialCloudSession?.user ?? null,
    githubOAuthEnabled: false,
    authModalOpen: false,
    shareModalOpen: false,
    projects: [],
    loadingProjects: false,
    activeCloudProjectId: null,
    activeCloudRevision: null,
    activeProjectRole: null,
    lastSyncedHash: null,
    syncStatus: 'idle',
    syncError: null,
    syncConflict: null,
    activeShares: [],
    sharedView: null,
    shareLoading: false,
    shareLoadError: null,
    orgs: [],
    activeOrgFilter: 'all',
    teamModalOpen: false,
    activeTeamOrgId: null,
    activeOrgMembers: [],
    activeOrgInvites: [],
    loadingTeamDetails: false,
    revisions: [],
    loadingRevisions: false,
    revisionPanelOpen: false,
    diffCloudRevisionSnapshot: null,
    comments: [],
    loadingComments: false,
    commentsPanelOpen: false,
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
  | 'clearShareLoadError'
  | 'restoreCloudBindingForProject'
  | 'unlinkActiveCloudProject'
  | 'compareCloudConflictVisualDiff'
  | 'refreshCloudOrgs'
  | 'setActiveOrgFilter'
  | 'openTeamModal'
  | 'closeTeamModal'
  | 'selectTeamOrg'
  | 'createCloudOrg'
  | 'createCloudOrgInvite'
  | 'revokeCloudOrgInvite'
  | 'acceptCloudOrgInvite'
  | 'updateCloudOrgMemberRole'
  | 'removeCloudOrgMember'
  | 'openCloudRevisionsPanel'
  | 'closeCloudRevisionsPanel'
  | 'loadActiveCloudRevisions'
  | 'compareCloudRevisionVisualDiff'
  | 'rollbackActiveCloudProject'
  | 'openCloudCommentsPanel'
  | 'closeCloudCommentsPanel'
  | 'loadActiveCloudComments'
  | 'createCloudComment'
  | 'toggleCloudCommentStatus'
  | 'deleteCloudComment'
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

  /** 将本地/沙盒项目与云端项目的绑定关系持久化到本机注册表（零污染 .arch/ 文件） */
  const persistCloudLinkOnActiveProject = (
    cloudProjectId: string,
    revision: number,
    filesHash: string,
  ) => {
    const cur = get();
    if (cur.activeProjectId === null) return;
    const serverUrl = cur.cloud.serverUrl;
    const now = Date.now();
    const nextProjects = cur.projects.map((p) =>
      p.id === cur.activeProjectId
        ? {
            ...p,
            cloudLink: {
              projectId: cloudProjectId,
              serverUrl,
              lastSyncedRevision: revision,
              lastSyncedHash: filesHash,
              lastSyncedAt: now,
            },
          }
        : p,
    );
    saveProjectRegistry(nextProjects);
    set({ projects: nextProjects });
  };

  return {
    setCloudSourceConfig: (input) => {
      const prev = get().cloud;
      const nextToken = input.customSyncToken !== undefined ? input.customSyncToken : prev.customSyncToken;
      const saved = saveCloudSourceConfig({
        sourceMode: input.sourceMode,
        customServerUrl: input.customServerUrl ?? prev.customServerUrl,
        ...(nextToken.trim() !== '' ? { customSyncToken: nextToken } : {}),
      });
      const effectiveUrl = resolveEffectiveCloudServerUrl(saved);
      sharedCloudClient.setSyncServerUrl(effectiveUrl);
      sharedCloudClient.setSyncResourceToken(saved.customSyncToken ?? '');
      const changed =
        effectiveUrl !== prev.serverUrl || (saved.customSyncToken ?? '') !== prev.customSyncToken;
      patchCloud({
        sourceMode: saved.sourceMode,
        customServerUrl: saved.customServerUrl,
        customSyncToken: saved.customSyncToken ?? '',
        serverUrl: effectiveUrl,
        syncError: null,
        ...(changed
          ? {
              projects: [],
              orgs: [],
              activeOrgFilter: 'all',
              activeCloudProjectId: null,
              activeCloudRevision: null,
              activeProjectRole: null,
              lastSyncedHash: null,
              activeShares: [],
              revisions: [],
              revisionPanelOpen: false,
              diffCloudRevisionSnapshot: null,
              comments: [],
              commentsPanelOpen: false,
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
        orgs: [],
        activeOrgFilter: 'all',
        teamModalOpen: false,
        activeTeamOrgId: null,
        activeOrgMembers: [],
        activeOrgInvites: [],
        activeCloudProjectId: null,
        activeCloudRevision: null,
        activeProjectRole: null,
        activeShares: [],
        revisions: [],
        revisionPanelOpen: false,
        diffCloudRevisionSnapshot: null,
        comments: [],
        commentsPanelOpen: false,
        syncStatus: 'idle',
        syncConflict: null,
        syncError: null,
      });
    },

    refreshCloudProjects: async () => {
      const cur = get().cloud;
      if (cur.user === null || cur.serverUrl === '') return;
      patchCloud({ loadingProjects: true, syncError: null });
      try {
        const [projects, orgs] = await Promise.all([
          sharedCloudClient.listProjects(cur.activeOrgFilter),
          sharedCloudClient.listOrgs().catch(() => cur.orgs),
        ]);
        patchCloud({ projects, orgs, loadingProjects: false });
      } catch (err) {
        patchCloud({
          loadingProjects: false,
          syncError: err instanceof Error ? err.message : String(err),
        });
      }
    },

    uploadCurrentWorkspaceToCloud: async (name, description, orgId) => {
      const state = get();
      if (state.cloud.user === null) {
        patchCloud({ authModalOpen: true });
        return null;
      }
      patchCloud({ syncStatus: 'syncing', syncError: null });
      try {
        const files = serializeWorkspace(state.workspace);
        const filesHash = computeWorkspaceFilesHash(files);
        const effectiveOrgId =
          orgId !== undefined
            ? orgId
            : state.cloud.activeOrgFilter !== 'all' && state.cloud.activeOrgFilter !== 'personal'
              ? state.cloud.activeOrgFilter
              : null;
        const snap = await sharedCloudClient.createProject({
          name: name ?? state.workspace.config.name,
          ...(description !== undefined ? { description } : {}),
          ...(effectiveOrgId !== null ? { orgId: effectiveOrgId } : {}),
          files,
        });
        persistCloudLinkOnActiveProject(snap.project.id, snap.revision, filesHash);
        patchCloud({
          activeCloudProjectId: snap.project.id,
          activeCloudRevision: snap.revision,
          activeProjectRole: snap.project.role ?? 'owner',
          lastSyncedHash: filesHash,
          syncStatus: 'synced',
          syncConflict: null,
          sharedView: null,
          revisions: [],
          comments: [],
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
        const snapHash = computeWorkspaceFilesHash(snap.files);
        await mountFilesInWorkbench(set, dispatcher, snap.files);
        patchCloud({
          activeCloudProjectId: snap.project.id,
          activeCloudRevision: snap.revision,
          activeProjectRole: snap.project.role ?? 'owner',
          lastSyncedHash: snapHash,
          syncStatus: 'synced',
          syncConflict: null,
          sharedView: null,
          revisions: [],
          comments: [],
          revisionPanelOpen: false,
          commentsPanelOpen: false,
          diffCloudRevisionSnapshot: null,
        });
        void get().loadActiveCloudComments();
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
        const filesHash = computeWorkspaceFilesHash(files);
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
        persistCloudLinkOnActiveProject(projectId, res.snapshot.revision, filesHash);
        if (get().visualDiff.active && get().visualDiff.baseRef === '__cloud_conflict__') {
          get().closeVisualDiff();
        }
        patchCloud({
          activeCloudRevision: res.snapshot.revision,
          lastSyncedHash: filesHash,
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
      const state = get();
      const conflict = state.cloud.syncConflict;
      const projectId = state.cloud.activeCloudProjectId;
      if (conflict === null) return;
      const serverHash = computeWorkspaceFilesHash(conflict.serverFiles);
      void mountFilesInWorkbench(set, dispatcher, conflict.serverFiles).then(() => {
        if (projectId !== null) {
          persistCloudLinkOnActiveProject(projectId, conflict.serverRevision, serverHash);
        }
        if (get().visualDiff.active && get().visualDiff.baseRef === '__cloud_conflict__') {
          get().closeVisualDiff();
        }
        patchCloud({
          activeCloudRevision: conflict.serverRevision,
          lastSyncedHash: serverHash,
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
      patchCloud({ shareLoading: true, shareLoadError: null });
      try {
        let override: string | undefined;
        if (serverUrlOverride !== undefined && serverUrlOverride.trim() !== '') {
          override = serverUrlOverride.trim();
        } else if (typeof window !== 'undefined' && !isTauriDesktopRuntime()) {
          const origin = window.location.origin;
          const isLocalViteDev =
            /^https?:\/\/(?:localhost|127\.0\.0\.1):(?:5173|4173)$/i.test(origin);
          if (origin.startsWith('http') && !origin.includes('tauri.localhost') && !isLocalViteDev) {
            // 同源托管的 Web 分享页（官方或自部署 WEB_DIST_DIR）优先请求同源 API，零 CORS 依赖
            override = origin;
          } else if (get().cloud.serverUrl === '') {
            override = origin;
          }
        }
        const payload = await sharedCloudClient.fetchPublicShare(slug, override);
        await mountFilesInWorkbench(set, dispatcher, payload.files);
        patchCloud({
          activeCloudProjectId: null,
          activeCloudRevision: null,
          lastSyncedHash: null,
          syncStatus: 'idle',
          syncError: null,
          syncConflict: null,
          shareLoading: false,
          shareLoadError: null,
          sharedView: {
            slug: payload.slug,
            title: payload.title,
            projectName: payload.projectName,
            revision: payload.revision,
            pinned: payload.pinned,
            expiresAt: payload.expiresAt,
          },
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        patchCloud({
          shareLoading: false,
          shareLoadError: msg,
        });
        throw err;
      }
    },

    clearShareLoadError: () => {
      patchCloud({ shareLoadError: null });
    },

    restoreCloudBindingForProject: (projectId) => {
      const state = get();
      const entry = state.projects.find((p) => p.id === projectId);
      const link = entry?.cloudLink;
      if (link !== undefined && link.serverUrl === state.cloud.serverUrl) {
        const matched = state.cloud.projects.find((p) => p.id === link.projectId);
        patchCloud({
          activeCloudProjectId: link.projectId,
          activeCloudRevision: link.lastSyncedRevision,
          activeProjectRole: matched?.role ?? 'owner',
          lastSyncedHash: link.lastSyncedHash,
          syncStatus: 'synced',
          syncConflict: null,
          syncError: null,
          sharedView: null,
          revisions: [],
          comments: [],
          revisionPanelOpen: false,
          commentsPanelOpen: false,
        });
      } else {
        patchCloud({
          activeCloudProjectId: null,
          activeCloudRevision: null,
          activeProjectRole: null,
          lastSyncedHash: null,
          syncStatus: 'idle',
          syncConflict: null,
          syncError: null,
          activeShares: [],
          revisions: [],
          comments: [],
          revisionPanelOpen: false,
          commentsPanelOpen: false,
        });
      }
    },

    unlinkActiveCloudProject: () => {
      const state = get();
      if (state.activeProjectId !== null) {
        const nextProjects = state.projects.map((p) => {
          if (p.id !== state.activeProjectId) return p;
          const rest = { ...p };
          delete rest.cloudLink;
          return rest;
        });
        saveProjectRegistry(nextProjects);
        set({ projects: nextProjects });
      }
      patchCloud({
        activeCloudProjectId: null,
        activeCloudRevision: null,
        activeProjectRole: null,
        lastSyncedHash: null,
        activeShares: [],
        revisions: [],
        comments: [],
        revisionPanelOpen: false,
        commentsPanelOpen: false,
        diffCloudRevisionSnapshot: null,
        syncStatus: 'idle',
        syncConflict: null,
        syncError: null,
      });
    },

    compareCloudConflictVisualDiff: async () => {
      if (get().cloud.syncConflict === null) return;
      await get().openVisualDiff('__cloud_conflict__');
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

    // --- M2: Teams & Organizations ---

    refreshCloudOrgs: async () => {
      const cur = get().cloud;
      if (cur.user === null || cur.serverUrl === '') return;
      try {
        const orgs = await sharedCloudClient.listOrgs();
        patchCloud({ orgs });
      } catch {
        // non-fatal
      }
    },

    setActiveOrgFilter: async (filter) => {
      patchCloud({ activeOrgFilter: filter });
      await get().refreshCloudProjects();
    },

    openTeamModal: async (orgId) => {
      const cur = get().cloud;
      if (cur.user === null) {
        patchCloud({ authModalOpen: true });
        return;
      }
      patchCloud({ teamModalOpen: true });
      await get().refreshCloudOrgs();
      const orgs = get().cloud.orgs;
      const targetId = orgId ?? cur.activeTeamOrgId ?? orgs[0]?.id ?? null;
      await get().selectTeamOrg(targetId);
    },

    closeTeamModal: () => {
      patchCloud({ teamModalOpen: false });
    },

    selectTeamOrg: async (orgId) => {
      if (orgId === null) {
        patchCloud({ activeTeamOrgId: null, activeOrgMembers: [], activeOrgInvites: [] });
        return;
      }
      patchCloud({ activeTeamOrgId: orgId, loadingTeamDetails: true });
      try {
        const { members, myRole } = await sharedCloudClient.listOrgMembers(orgId);
        const invites = myRole === 'owner' ? await sharedCloudClient.listOrgInvites(orgId) : [];
        patchCloud({
          activeOrgMembers: members,
          activeOrgInvites: invites,
          loadingTeamDetails: false,
        });
      } catch (err) {
        patchCloud({
          loadingTeamDetails: false,
          syncError: err instanceof Error ? err.message : String(err),
        });
      }
    },

    createCloudOrg: async (name) => {
      const org = await sharedCloudClient.createOrg(name);
      await get().refreshCloudOrgs();
      await get().selectTeamOrg(org.id);
      return org;
    },

    createCloudOrgInvite: async (input) => {
      const invite = await sharedCloudClient.createOrgInvite(input.orgId, {
        role: input.role,
        ...(input.email !== undefined ? { email: input.email } : {}),
        ...(input.maxUses !== undefined ? { maxUses: input.maxUses } : {}),
        ...(input.expiresInDays !== undefined ? { expiresInDays: input.expiresInDays } : {}),
      });
      await get().selectTeamOrg(input.orgId);
      return invite;
    },

    revokeCloudOrgInvite: async (orgId, inviteId) => {
      await sharedCloudClient.revokeOrgInvite(orgId, inviteId);
      await get().selectTeamOrg(orgId);
    },

    acceptCloudOrgInvite: async (code) => {
      const org = await sharedCloudClient.acceptOrgInvite(code);
      await get().refreshCloudProjects();
      await get().selectTeamOrg(org.id);
      return org;
    },

    updateCloudOrgMemberRole: async (orgId, userId, role) => {
      const members = await sharedCloudClient.updateOrgMemberRole(orgId, userId, role);
      patchCloud({ activeOrgMembers: members });
      await get().refreshCloudOrgs();
    },

    removeCloudOrgMember: async (orgId, userId) => {
      await sharedCloudClient.removeOrgMember(orgId, userId);
      await get().refreshCloudOrgs();
      await get().selectTeamOrg(orgId);
    },

    // --- M2: Cloud Revision History & Non-Destructive Rollback ---

    openCloudRevisionsPanel: async () => {
      patchCloud({ revisionPanelOpen: true, commentsPanelOpen: false });
      await get().loadActiveCloudRevisions();
    },

    closeCloudRevisionsPanel: () => {
      patchCloud({ revisionPanelOpen: false });
    },

    loadActiveCloudRevisions: async () => {
      const projectId = get().cloud.activeCloudProjectId;
      if (projectId === null || get().cloud.user === null) return;
      patchCloud({ loadingRevisions: true });
      try {
        const revisions = await sharedCloudClient.listProjectRevisions(projectId);
        patchCloud({ revisions, loadingRevisions: false });
      } catch (err) {
        patchCloud({
          loadingRevisions: false,
          syncError: err instanceof Error ? err.message : String(err),
        });
      }
    },

    compareCloudRevisionVisualDiff: async (revision) => {
      const projectId = get().cloud.activeCloudProjectId;
      if (projectId === null || get().cloud.user === null) return;
      const snap = await sharedCloudClient.getProjectRevisionSnapshot(projectId, revision);
      patchCloud({ diffCloudRevisionSnapshot: snap });
      await get().openVisualDiff('__cloud_revision__');
    },

    rollbackActiveCloudProject: async (targetRevision, message) => {
      const state = get();
      const projectId = state.cloud.activeCloudProjectId;
      const baseRevision = state.cloud.activeCloudRevision;
      if (projectId === null || baseRevision === null || state.cloud.user === null) return false;
      patchCloud({ syncStatus: 'syncing', syncError: null });
      try {
        const res = await sharedCloudClient.rollbackProject({
          projectId,
          targetRevision,
          baseRevision,
          ...(message !== undefined ? { message } : {}),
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
        const snapHash = computeWorkspaceFilesHash(res.snapshot.files);
        await mountFilesInWorkbench(set, dispatcher, res.snapshot.files);
        persistCloudLinkOnActiveProject(projectId, res.snapshot.revision, snapHash);
        if (get().visualDiff.active && get().visualDiff.baseRef === '__cloud_revision__') {
          get().closeVisualDiff();
        }
        patchCloud({
          activeCloudRevision: res.snapshot.revision,
          lastSyncedHash: snapHash,
          syncStatus: 'synced',
          syncConflict: null,
          syncError: null,
        });
        await Promise.all([get().loadActiveCloudRevisions(), get().refreshCloudProjects()]);
        return true;
      } catch (err) {
        patchCloud({
          syncStatus: 'error',
          syncError: err instanceof Error ? err.message : String(err),
        });
        return false;
      }
    },

    // --- M2: Review Comments ---

    openCloudCommentsPanel: async () => {
      patchCloud({ commentsPanelOpen: true, revisionPanelOpen: false });
      await get().loadActiveCloudComments();
    },

    closeCloudCommentsPanel: () => {
      patchCloud({ commentsPanelOpen: false });
    },

    loadActiveCloudComments: async () => {
      const projectId = get().cloud.activeCloudProjectId;
      if (projectId === null || get().cloud.user === null) return;
      patchCloud({ loadingComments: true });
      try {
        const comments = await sharedCloudClient.listProjectComments(projectId);
        patchCloud({ comments, loadingComments: false });
      } catch (err) {
        patchCloud({
          loadingComments: false,
          syncError: err instanceof Error ? err.message : String(err),
        });
      }
    },

    createCloudComment: async (input) => {
      const projectId = get().cloud.activeCloudProjectId;
      if (projectId === null || get().cloud.user === null) return null;
      const comment = await sharedCloudClient.createProjectComment({
        projectId,
        targetType: input.targetType,
        targetId: input.targetId,
        ...(input.targetLabel !== undefined ? { targetLabel: input.targetLabel } : {}),
        ...(input.parentCommentId !== undefined ? { parentCommentId: input.parentCommentId } : {}),
        body: input.body,
      });
      patchCloud({ comments: [...get().cloud.comments, comment] });
      return comment;
    },

    toggleCloudCommentStatus: async (commentId, nextStatus) => {
      const projectId = get().cloud.activeCloudProjectId;
      if (projectId === null || get().cloud.user === null) return;
      const updated = await sharedCloudClient.updateProjectComment({
        projectId,
        commentId,
        status: nextStatus,
      });
      patchCloud({
        comments: get().cloud.comments.map((c) => (c.id === commentId ? updated : c)),
      });
    },

    deleteCloudComment: async (commentId) => {
      const projectId = get().cloud.activeCloudProjectId;
      if (projectId === null || get().cloud.user === null) return;
      await sharedCloudClient.deleteProjectComment(projectId, commentId);
      patchCloud({
        comments: get().cloud.comments.filter(
          (c) => c.id !== commentId && c.parentCommentId !== commentId,
        ),
      });
    },
  };
}
