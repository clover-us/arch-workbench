import type { StoreApi } from 'zustand';
import {
  deserializeWorkspaceWithDiagnostics,
  serializeWorkspace,
} from '../../core/engine/serializer';
import { validateWorkspace, type ValidateOptions } from '../../core/engine/validator';
import {
  createWorkspaceFromTemplate,
  sortProjectSummaries,
} from '../../core/schema/projectTemplates';
import type { ViewportState, WorkspaceState } from '../../core/schema/types';
import { VirtualFsAdapter } from '../../core/storage/virtualFs';
import {
  deleteSandboxWorkspaceFiles,
  extractWorkspaceMetrics,
  loadSandboxWorkspaceFiles,
  normalizeDirKey,
  saveProjectRegistry,
  saveSandboxWorkspaceFiles,
  type ProjectEntry,
} from '../../utils/projectRegistry';
import { isTauriDesktopRuntime, TauriNativeFsTransport } from '../../utils/tauriBridge';
import { trNow } from '../../utils/localeRuntime';
import type { CommandDispatcher } from '../commandBus';
import type { WorkspaceStoreState } from '../workspaceStoreTypes';
import {
  createDefaultVisualDiffState,
  DEFAULT_VERSION_HISTORY_STATE,
} from './versioningSlice';

export type ProjectsHubActions = Pick<
  WorkspaceStoreState,
  | 'goHome'
  | 'enterActiveWorkspace'
  | 'enterWorkspaceWithDrawer'
  | 'openProject'
  | 'createSandboxProject'
  | 'resolveDefaultWorkspaceRoot'
  | 'scanWorkspaceRoot'
  | 'createLocalProjectFromTemplate'
  | 'createProjectFromImportedWorkspace'
  | 'toggleProjectPinned'
  | 'toggleProjectArchived'
  | 'renameProject'
  | 'removeProjectFromList'
  | 'discoverDefaultLocalProject'
>;

export function createProjectsHubActions(
  set: StoreApi<WorkspaceStoreState>['setState'],
  get: StoreApi<WorkspaceStoreState>['getState'],
  deps: {
    dispatcher: CommandDispatcher;
    hasPendingPersist: () => boolean;
    bumpMountRequestSeq: () => void;
    cancelPendingExternalReload: () => void;
    buildValidateOptions: (
      rawEntityFileSource: Record<string, 'entities.yaml' | 'schemas.yaml'> | undefined,
    ) => ValidateOptions | undefined;
    getDefaultViewport: (viewId: string) => ViewportState;
    schedulePersist: () => void;
  },
): ProjectsHubActions {
  const {
    dispatcher,
    hasPendingPersist,
    bumpMountRequestSeq,
    cancelPendingExternalReload,
    buildValidateOptions,
    getDefaultViewport,
    schedulePersist,
  } = deps;

  /** 打开项目序号：沙盒项目打开流程在 await 边界检查是否被更新的请求取代 */
  let openProjectRequestSeq = 0;

  return {
    goHome: () => {
      if (hasPendingPersist()) {
        void get().flushPersistNow();
      }
      const state = get();
      if (state.storageMode === 'virtual' && state.activeProjectId !== null) {
        saveSandboxWorkspaceFiles(
          state.activeProjectId,
          serializeWorkspace(state.workspace),
        );
      }
      const metrics = extractWorkspaceMetrics(state.workspace);
      const nextProjects =
        state.activeProjectId !== null
          ? sortProjectSummaries(
              state.projects.map((p) =>
                p.id === state.activeProjectId
                  ? { ...p, ...metrics, gitBranch: state.gitBranch }
                  : p,
              ),
            )
          : state.projects;
      if (state.activeProjectId !== null) {
        saveProjectRegistry(nextProjects);
      }
      set({
        appRoute: 'home',
        projects: nextProjects,
        commandPaletteOpen: false,
        visualDiff: createDefaultVisualDiffState(),
        versionHistory: { ...DEFAULT_VERSION_HISTORY_STATE },
      });
    },

    enterActiveWorkspace: () => {
      set({ appRoute: 'workspace' });
    },

    enterWorkspaceWithDrawer: (tab) => {
      set({
        appRoute: 'workspace',
        drawerOpen: true,
        drawerTab: tab,
      });
    },

    openProject: async (projectId) => {
      const openSeq = ++openProjectRequestSeq;
      const isStaleOpen = (): boolean => openSeq !== openProjectRequestSeq;
      const state = get();
      const target = state.projects.find((p) => p.id === projectId);
      if (target === undefined) {
        return { ok: false, message: trNow('未找到对应项目记录', 'Project record not found') };
      }

      if (target.kind === 'local') {
        if (target.rootDir === undefined) {
          return {
            ok: false,
            message: trNow('该项目缺少本地目录路径', 'Project is missing a local directory path'),
          };
        }
        if (!isTauriDesktopRuntime()) {
          return {
            ok: false,
            message: trNow(
              '浏览器模式无法直接访问本地磁盘路径，请在桌面端打开本地仓库项目。',
              'Browser mode cannot access local disk paths directly. Please open local repository projects in the desktop app.',
            ),
          };
        }
        try {
          const transport = new TauriNativeFsTransport();
          const mounted = await get().mountNativeWorkspace(target.rootDir, transport);
          if (!mounted || isStaleOpen()) {
            return {
              ok: false,
              message: trNow(
                '该打开请求已被更新的打开操作取代',
                'This open request was superseded by a newer one',
              ),
            };
          }
          try {
            localStorage.setItem('arch_workbench_last_dir', target.rootDir);
          } catch {
            // ignore
          }
          set({ appRoute: 'workspace', drawerOpen: false });
          get().restoreCloudBindingForProject(target.id);
          return {
            ok: true,
            message: trNow(`已打开本地项目：${target.name}`, `Opened local project: ${target.name}`),
          };
        } catch (err) {
          const errMsg = err instanceof Error ? err.message : String(err);
          return {
            ok: false,
            message: trNow(
              `打开本地目录失败（目录可能已移动或删除）：${errMsg}`,
              `Failed to open local directory (it may have been moved or deleted): ${errMsg}`,
            ),
          };
        }
      }

      // 沙盒项目：切出本地项目前先冲刷未落盘防抖队列，同时作废更早的本地挂载请求
      bumpMountRequestSeq();
      if (hasPendingPersist()) {
        await get().flushPersistNow();
      }
      if (isStaleOpen()) {
        return {
          ok: false,
          message: trNow(
            '该打开请求已被更新的打开操作取代',
            'This open request was superseded by a newer one',
          ),
        };
      }
      cancelPendingExternalReload();
      state.nativeFs?.dispose();
      const savedFiles = loadSandboxWorkspaceFiles(target.id);
      let ws: WorkspaceState;
      let rawSource: Record<string, 'entities.yaml' | 'schemas.yaml'> | undefined;
      if (savedFiles !== null) {
        const parsed = deserializeWorkspaceWithDiagnostics(savedFiles);
        ws = parsed.workspace;
        rawSource = parsed.rawEntityFileSource;
      } else {
        ws = createWorkspaceFromTemplate(
          target.templateId ?? 'commerce_microservices',
          target.name,
          target.description,
        );
        saveSandboxWorkspaceFiles(target.id, serializeWorkspace(ws));
      }

      const nextVfs = new VirtualFsAdapter(ws);
      const statuses = await nextVfs.getFileStatuses();
      if (isStaleOpen()) {
        return {
          ok: false,
          message: trNow(
            '该打开请求已被更新的打开操作取代',
            'This open request was superseded by a newer one',
          ),
        };
      }
      const report = validateWorkspace(ws, buildValidateOptions(rawSource));
      const defaultViewId =
        ws.views[ws.config.defaultViewId] !== undefined
          ? ws.config.defaultViewId
          : (Object.keys(ws.views)[0] ?? 'view_l1_system');

      const now = Date.now();
      const metrics = extractWorkspaceMetrics(ws);
      const nextProjects = sortProjectSummaries(
        state.projects.map((p) =>
          p.id === target.id
            ? { ...p, ...metrics, lastOpenedAt: now }
            : p,
        ),
      );
      saveProjectRegistry(nextProjects);
      dispatcher.clear();

      set({
        appRoute: 'workspace',
        drawerOpen: false,
        storageMode: 'virtual',
        nativeRootDir: null,
        nativeFs: null,
        vfs: nextVfs,
        workspace: ws,
        activeViewId: defaultViewId,
        rawEntityFileSource: rawSource,
        validationReport: report,
        fileStatuses: statuses,
        gitBranch: null,
        history: dispatcher.getSnapshot(defaultViewId),
        projects: nextProjects,
        activeProjectId: target.id,
        selectedEntityId: null,
        selectedEntityIds: [],
        selectedEdgeId: null,
        activeFlowId: null,
        activeFlowStepOrder: null,
        egoFocus: null,
        impactFocus: null,
        visualDiff: createDefaultVisualDiffState(),
        versionHistory: { ...DEFAULT_VERSION_HISTORY_STATE },
        driftReport: null,
        stagingDoc: null,
        lastPersistError: null,
        viewports: {
          [defaultViewId]: getDefaultViewport(defaultViewId),
        },
      });
      get().restoreCloudBindingForProject(target.id);
      return {
        ok: true,
        message: trNow(`已打开沙盒项目：${target.name}`, `Opened sandbox project: ${target.name}`),
      };
    },

    createSandboxProject: async (input) => {
      const name = input.name.trim() || 'Untitled Architecture';
      const ws = createWorkspaceFromTemplate(
        input.templateId,
        name,
        input.description,
        input.canvasKinds !== undefined ? { canvasKinds: input.canvasKinds } : undefined,
      );
      const now = Date.now();
      const projectId = `proj_sb_${now.toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
      const metrics = extractWorkspaceMetrics(ws);

      const entry: ProjectEntry = {
        id: projectId,
        name,
        kind: 'sandbox',
        templateId: input.templateId,
        pinned: false,
        archived: false,
        tags: input.tags !== undefined && input.tags.length > 0 ? input.tags : [input.templateId],
        ...metrics,
        lastOpenedAt: now,
        createdAt: now,
      };
      if (input.description !== undefined && input.description.trim() !== '') {
        entry.description = input.description.trim();
      }

      saveSandboxWorkspaceFiles(projectId, serializeWorkspace(ws));
      const nextProjects = sortProjectSummaries([entry, ...get().projects]);
      saveProjectRegistry(nextProjects);
      set({ projects: nextProjects });

      await get().openProject(projectId);
      return entry;
    },

    resolveDefaultWorkspaceRoot: async () => {
      const configured = get().appPreferences.defaultWorkspaceRoot.trim();
      if (configured !== '') return configured;
      const cached = get().recommendedWorkspaceRoot;
      if (cached !== null && cached.trim() !== '') return cached;
      if (!isTauriDesktopRuntime()) return null;
      try {
        const transport = new TauriNativeFsTransport();
        const rec = await transport.getRecommendedWorkspaceRoot();
        if (rec !== null && rec.trim() !== '') {
          set({ recommendedWorkspaceRoot: rec.trim() });
          return rec.trim();
        }
      } catch {
        // ignore
      }
      return null;
    },

    scanWorkspaceRoot: async (rootDir) => {
      if (!isTauriDesktopRuntime()) {
        return {
          ok: false,
          discovered: 0,
          added: 0,
          message: trNow(
            '当前为浏览器沙盒模式，请在桌面端扫描本地默认工作空间目录。',
            'Running in browser sandbox mode. Use the desktop app to scan the local workspace directory.',
          ),
        };
      }
      const effectiveRoot = (rootDir ?? '').trim() || (await get().resolveDefaultWorkspaceRoot()) || '';
      if (effectiveRoot === '') {
        return {
          ok: false,
          discovered: 0,
          added: 0,
          message: trNow(
            '尚未配置默认工作空间根目录，请先在设置中选择目录。',
            'Default workspace root directory is not configured. Please choose one in Settings.',
          ),
        };
      }
      try {
        const transport = new TauriNativeFsTransport();
        const found = await transport.discoverWorkspaces(effectiveRoot);
        let projects = get().projects;
        let added = 0;
        const now = Date.now();

        for (const item of found) {
          const targetDir = item.repoRoot || item.archDir;
          const key = normalizeDirKey(targetDir);
          const archKey = normalizeDirKey(item.archDir);
          const exists = projects.some(
            (p) =>
              p.kind === 'local' &&
              p.rootDir !== undefined &&
              (normalizeDirKey(p.rootDir) === key || normalizeDirKey(p.rootDir) === archKey),
          );
          if (exists) continue;
          const entry: ProjectEntry = {
            id: `proj_ws_${now.toString(36)}_${added}_${Math.random().toString(36).slice(2, 5)}`,
            name: item.name || targetDir.split(/[\\/]/).pop() || 'Local Project',
            kind: 'local',
            rootDir: targetDir,
            pinned: false,
            archived: false,
            tags: ['local', 'workspace'],
            entityCount: 0,
            relationCount: 0,
            viewCount: 0,
            lastOpenedAt: now - added,
            createdAt: now - added,
          };
          projects = sortProjectSummaries([entry, ...projects]);
          added += 1;
        }

        if (added > 0) {
          saveProjectRegistry(projects);
          set({ projects });
        }

        return {
          ok: true,
          discovered: found.length,
          added,
          message:
            found.length === 0
              ? trNow(
                  `工作空间目录中暂未发现 .arch/ 项目：${effectiveRoot}`,
                  `No .arch/ projects found in workspace directory: ${effectiveRoot}`,
                )
              : added > 0
                ? trNow(
                    `已从默认工作空间发现 ${found.length} 个项目，新登记 ${added} 个。`,
                    `Discovered ${found.length} projects in workspace; registered ${added} new.`,
                  )
                : trNow(
                    `工作空间内 ${found.length} 个项目均已在列表中。`,
                    `All ${found.length} workspace projects are already listed.`,
                  ),
        };
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        return {
          ok: false,
          discovered: 0,
          added: 0,
          message: trNow(`扫描工作空间失败：${errMsg}`, `Failed to scan workspace: ${errMsg}`),
        };
      }
    },

    createLocalProjectFromTemplate: async (input) => {
      if (!isTauriDesktopRuntime()) {
        return {
          ok: false,
          message: trNow(
            '当前为浏览器模式，无法直接在本地磁盘创建目录项目；请改选「沙盒项目」或在桌面端操作。',
            'Cannot create local disk projects in browser mode. Choose "Sandbox Project" or use the desktop app.',
          ),
        };
      }
      const transport = new TauriNativeFsTransport();
      const name = input.name.trim() || 'New Architecture Project';
      let pickedDir: string | null = null;

      if (input.targetMode === 'default_workspace') {
        const wsRoot =
          (input.workspaceRootDir ?? '').trim() ||
          (await get().resolveDefaultWorkspaceRoot()) ||
          '';
        if (wsRoot === '') {
          return {
            ok: false,
            message: trNow(
              '尚未解析到默认工作空间根目录，请先在设置中指定或改用「手动选择目录」。',
              'Default workspace root directory could not be resolved. Set it in Settings or choose a directory manually.',
            ),
          };
        }
        try {
          pickedDir = await transport.prepareProjectDir(wsRoot, name);
        } catch (err) {
          return {
            ok: false,
            message: err instanceof Error ? err.message : String(err),
          };
        }
      } else {
        pickedDir = await transport.pickDirectory();
        if (pickedDir === null) {
          return {
            ok: false,
            message: trNow('已取消选择目录', 'Directory selection cancelled'),
          };
        }
      }

      // 若目录已有 .arch/，直接无损挂载绝不覆盖既有文件
      let alreadyHasArch = false;
      try {
        await transport.openWorkspace(pickedDir);
        alreadyHasArch = true;
      } catch {
        alreadyHasArch = false;
      }

      if (!alreadyHasArch) {
        const ws = createWorkspaceFromTemplate(
          input.templateId,
          name,
          input.description,
          input.canvasKinds !== undefined ? { canvasKinds: input.canvasKinds } : undefined,
        );
        const initRes = await transport.initWorkspace(pickedDir, name);
        const templateFiles = serializeWorkspace(ws);

        // 清理 initWorkspace 默认生成的但模板不使用的视图文件
        for (const existingRel of Object.keys(initRes.files)) {
          if (existingRel.startsWith('views/') && templateFiles[existingRel] === undefined) {
            await transport.deleteFile(existingRel);
          }
        }
        for (const [relPath, content] of Object.entries(templateFiles)) {
          await transport.writeFileAtomic(relPath, content);
        }
      }

      await get().mountNativeWorkspace(pickedDir, transport);
      try {
        localStorage.setItem('arch_workbench_last_dir', pickedDir);
      } catch {
        // ignore
      }
      set({ appRoute: 'workspace' });
      return {
        ok: true,
        message: alreadyHasArch
          ? trNow(
              `检测到目录已存在 .arch/，已直接无损挂载：${pickedDir}`,
              `Detected existing .arch/ directory; mounted non-destructively: ${pickedDir}`,
            )
          : trNow(
              `已在本地目录初始化项目：${pickedDir}`,
              `Initialized project in local directory: ${pickedDir}`,
            ),
      };
    },

    createProjectFromImportedWorkspace: async (input) => {
      const name = input.name.trim() || 'Imported Architecture';
      const nextWs = structuredClone(input.workspace);
      nextWs.config.name = name;
      if (input.description !== undefined && input.description.trim() !== '') {
        nextWs.config.description = input.description.trim();
      }

      if (input.storageMode === 'local') {
        if (!isTauriDesktopRuntime()) {
          return {
            ok: false,
            message: trNow(
              '当前为浏览器模式，无法直接写入本地目录；请改选「工作台沙盒项目」。',
              'Cannot write to local directories in browser mode. Please select "Sandbox Project" instead.',
            ),
          };
        }
        const transport = new TauriNativeFsTransport();
        let pickedDir: string | null = null;

        if (input.targetMode === 'default_workspace') {
          const wsRoot =
            (input.workspaceRootDir ?? '').trim() ||
            (await get().resolveDefaultWorkspaceRoot()) ||
            '';
          if (wsRoot === '') {
            return {
              ok: false,
              message: trNow(
                '尚未解析到默认工作空间根目录，请先在设置中指定或改用「手动选择目录」。',
                'Default workspace root directory could not be resolved. Set it in Settings or choose a directory manually.',
              ),
            };
          }
          try {
            pickedDir = await transport.prepareProjectDir(wsRoot, name);
          } catch (err) {
            return {
              ok: false,
              message: err instanceof Error ? err.message : String(err),
            };
          }
        } else {
          pickedDir = await transport.pickDirectory();
          if (pickedDir === null) {
            return {
              ok: false,
              message: trNow('已取消选择目录', 'Directory selection cancelled'),
            };
          }
        }

        let alreadyHasArch = false;
        try {
          await transport.openWorkspace(pickedDir);
          alreadyHasArch = true;
        } catch {
          alreadyHasArch = false;
        }
        if (alreadyHasArch) {
          return {
            ok: false,
            message: trNow(
              `目录 "${pickedDir}" 已存在 .arch/ 工作区；为避免覆盖既有架构，请选择空白目录或先打开该项目后再增量导入。`,
              `Directory "${pickedDir}" already contains an .arch/ workspace. Choose an empty directory or open it first for incremental import.`,
            ),
          };
        }

        const initRes = await transport.initWorkspace(pickedDir, name);
        const importedFiles = serializeWorkspace(nextWs);
        for (const existingRel of Object.keys(initRes.files)) {
          if (existingRel.startsWith('views/') && importedFiles[existingRel] === undefined) {
            await transport.deleteFile(existingRel);
          }
        }
        for (const [relPath, content] of Object.entries(importedFiles)) {
          await transport.writeFileAtomic(relPath, content);
        }

        await get().mountNativeWorkspace(pickedDir, transport);
        try {
          localStorage.setItem('arch_workbench_last_dir', pickedDir);
        } catch {
          // ignore
        }
        set({ appRoute: 'workspace' });
        return {
          ok: true,
          message: trNow(
            `已导入并落盘到本地目录：${pickedDir}`,
            `Imported and saved to local directory: ${pickedDir}`,
          ),
        };
      }

      const now = Date.now();
      const projectId = `proj_imp_${now.toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
      const metrics = extractWorkspaceMetrics(nextWs);
      const entry: ProjectEntry = {
        id: projectId,
        name,
        kind: 'sandbox',
        pinned: false,
        archived: false,
        tags: input.tags !== undefined && input.tags.length > 0 ? input.tags : ['imported'],
        ...metrics,
        lastOpenedAt: now,
        createdAt: now,
      };
      if (input.description !== undefined && input.description.trim() !== '') {
        entry.description = input.description.trim();
      }

      saveSandboxWorkspaceFiles(projectId, serializeWorkspace(nextWs));
      const nextProjects = sortProjectSummaries([entry, ...get().projects]);
      saveProjectRegistry(nextProjects);
      set({ projects: nextProjects });

      await get().openProject(projectId);
      return {
        ok: true,
        message: trNow(`已成功导入项目：${name}`, `Successfully imported project: ${name}`),
      };
    },

    toggleProjectPinned: (projectId) => {
      const next = sortProjectSummaries(
        get().projects.map((p) =>
          p.id === projectId ? { ...p, pinned: !p.pinned } : p,
        ),
      );
      saveProjectRegistry(next);
      set({ projects: next });
    },

    toggleProjectArchived: (projectId) => {
      const next = sortProjectSummaries(
        get().projects.map((p) =>
          p.id === projectId
            ? { ...p, archived: !p.archived, pinned: !p.archived ? false : p.pinned }
            : p,
        ),
      );
      saveProjectRegistry(next);
      set({ projects: next });
    },

    renameProject: (projectId, name, description) => {
      const trimmed = name.trim();
      if (trimmed === '') return;
      const state = get();
      const next = sortProjectSummaries(
        state.projects.map((p) => {
          if (p.id !== projectId) return p;
          const updated: ProjectEntry = { ...p, name: trimmed };
          if (description !== undefined) {
            if (description.trim() === '') {
              delete updated.description;
            } else {
              updated.description = description.trim();
            }
          }
          return updated;
        }),
      );
      saveProjectRegistry(next);

      if (state.activeProjectId === projectId) {
        const nextWs = structuredClone(state.workspace);
        nextWs.config.name = trimmed;
        if (description !== undefined) {
          if (description.trim() === '') {
            delete nextWs.config.description;
          } else {
            nextWs.config.description = description.trim();
          }
        }
        set({ projects: next, workspace: nextWs });
        schedulePersist();
      } else {
        set({ projects: next });
      }
    },

    removeProjectFromList: (projectId) => {
      const state = get();
      const target = state.projects.find((p) => p.id === projectId);
      if (target === undefined) return;
      // 本地仓库项目仅移除主页列表记录，绝不删除磁盘文件；沙盒项目同步释放浏览器快照
      if (target.kind === 'sandbox') {
        deleteSandboxWorkspaceFiles(projectId);
      }
      const next = state.projects.filter((p) => p.id !== projectId);
      saveProjectRegistry(next);
      set({
        projects: next,
        activeProjectId: state.activeProjectId === projectId ? null : state.activeProjectId,
      });
    },

    discoverDefaultLocalProject: async () => {
      if (!isTauriDesktopRuntime()) return;
      const transport = new TauriNativeFsTransport();
      await get().resolveDefaultWorkspaceRoot();
      const candidates: string[] = [];
      try {
        const lastDir = localStorage.getItem('arch_workbench_last_dir');
        if (lastDir !== null && lastDir.trim() !== '') {
          candidates.push(lastDir.trim());
        }
      } catch {
        // ignore
      }
      try {
        const defDir = await transport.getDefaultWorkspaceDir();
        if (defDir !== null && defDir.trim() !== '') {
          candidates.push(defDir.trim());
        }
      } catch {
        // ignore
      }

      let projects = get().projects;
      let changed = false;

      for (const dir of candidates) {
        const key = normalizeDirKey(dir);
        if (
          projects.some(
            (p) => p.kind === 'local' && p.rootDir !== undefined && normalizeDirKey(p.rootDir) === key,
          )
        ) {
          continue;
        }
        try {
          const opened = await transport.openWorkspace(dir);
          const parsed = deserializeWorkspaceWithDiagnostics(opened.files);
          const git = await transport.getGitStatus();
          const metrics = extractWorkspaceMetrics(parsed.workspace);
          const now = Date.now();
          const entry: ProjectEntry = {
            id: `proj_local_${now.toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
            name: parsed.workspace.config.name || dir.split(/[\\/]/).pop() || 'Local Workspace',
            kind: 'local',
            rootDir: opened.rootDir,
            pinned: true,
            archived: false,
            tags: ['local'],
            ...metrics,
            gitBranch: git.branch,
            lastOpenedAt: now,
            createdAt: now,
          };
          if (parsed.workspace.config.description !== undefined) {
            entry.description = parsed.workspace.config.description;
          }
          projects = sortProjectSummaries([entry, ...projects]);
          changed = true;
        } catch {
          // 跳过不可访问的候选目录
        }
      }

      if (changed) {
        saveProjectRegistry(projects);
        set({ projects });
      }

      // 若默认工作空间根目录已存在，也静默同步其中的子项目到项目列表
      const wsRoot = await get().resolveDefaultWorkspaceRoot();
      if (wsRoot !== null && wsRoot.trim() !== '') {
        await get().scanWorkspaceRoot(wsRoot);
      }
    },
  };
}
