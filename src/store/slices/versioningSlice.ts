import type { StoreApi } from 'zustand';
import {
  deserializeWorkspaceWithDiagnostics,
  serializeWorkspace,
} from '../../core/engine/serializer';
import { parseStagingDocument } from '../../core/engine/staging';
import { validateWorkspace } from '../../core/engine/validator';
import { WORKSPACE_FILE_PATHS } from '../../core/schema/constants';
import type { WorkspaceState } from '../../core/schema/types';
import type { GitRefOption } from '../../core/storage/nativeFs';
import { saveSandboxWorkspaceFiles } from '../../utils/projectRegistry';
import { trNow } from '../../utils/localeRuntime';
import type { CommandDispatcher } from '../commandBus';
import type { WorkspaceStoreState } from '../useWorkspaceStore';

export interface VisualDiffState {
  active: boolean;
  /** '__baseline__' 表示当前会话/磁盘基线；'snap_*' 表示本地快照；其余值为 Git ref（HEAD / HEAD~1 / 分支 / 标签 / Commit） */
  baseRef: string;
  baseLabel: string;
  baseWorkspace: WorkspaceState | null;
  availableRefs: GitRefOption[];
  dimUnchanged: boolean;
  showRemovedGhosts: boolean;
  loading: boolean;
  error: string | null;
}

export function createDefaultVisualDiffState(): VisualDiffState {
  return {
    active: false,
    baseRef: '__baseline__',
    baseLabel: trNow('会话基线', 'Session Baseline'),
    baseWorkspace: null,
    availableRefs: [],
    dimUnchanged: true,
    showRemovedGhosts: true,
    loading: false,
    error: null,
  };
}

export const DEFAULT_VISUAL_DIFF_STATE: VisualDiffState = createDefaultVisualDiffState();

export interface ArchitectureVersionEntry {
  id: string;
  shortLabel: string;
  message: string;
  author: string;
  timestamp: string;
  source: 'git' | 'snapshot';
  /** 仅本地快照模式存储完整序列化 YAML 字典；Git 模式按需通过 git show 读取 */
  files?: Record<string, string>;
}

export interface VersionHistoryState {
  panelOpen: boolean;
  backend: 'git' | 'snapshot';
  entries: ArchitectureVersionEntry[];
  loading: boolean;
  busy: boolean;
  error: string | null;
  notice: string | null;
}

export const DEFAULT_VERSION_HISTORY_STATE: VersionHistoryState = {
  panelOpen: false,
  backend: 'snapshot',
  entries: [],
  loading: false,
  busy: false,
  error: null,
  notice: null,
};

const MAX_LOCAL_SNAPSHOTS = 25;

function getLocalSnapshotStorageKey(state: {
  storageMode: 'virtual' | 'native';
  nativeRootDir: string | null;
  activeProjectId: string | null;
  workspace: WorkspaceState;
}): string {
  if (state.storageMode === 'native' && state.nativeRootDir !== null) {
    return `arch_workbench_snapshots_v1:native:${state.nativeRootDir}`;
  }
  if (state.activeProjectId !== null) {
    return `arch_workbench_snapshots_v1:project:${state.activeProjectId}`;
  }
  return `arch_workbench_snapshots_v1:ws:${state.workspace.config.id}`;
}

function loadPersistedLocalSnapshots(storageKey: string): ArchitectureVersionEntry[] {
  if (typeof localStorage === 'undefined') return [];
  try {
    const raw = localStorage.getItem(storageKey);
    if (raw === null || raw.trim() === '') return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: ArchitectureVersionEntry[] = [];
    for (const item of parsed) {
      if (typeof item !== 'object' || item === null) continue;
      const rec = item as Record<string, unknown>;
      if (
        typeof rec['id'] === 'string' &&
        typeof rec['shortLabel'] === 'string' &&
        typeof rec['message'] === 'string' &&
        typeof rec['timestamp'] === 'string' &&
        typeof rec['files'] === 'object' &&
        rec['files'] !== null
      ) {
        const filesObj: Record<string, string> = {};
        for (const [k, v] of Object.entries(rec['files'] as Record<string, unknown>)) {
          if (typeof v === 'string') filesObj[k] = v;
        }
        out.push({
          id: rec['id'],
          shortLabel: rec['shortLabel'],
          message: rec['message'],
          author:
            typeof rec['author'] === 'string'
              ? rec['author']
              : trNow('本地快照', 'Local Snapshot'),
          timestamp: rec['timestamp'],
          source: 'snapshot',
          files: filesObj,
        });
      }
    }
    return out.slice(0, MAX_LOCAL_SNAPSHOTS);
  } catch {
    return [];
  }
}

function persistLocalSnapshots(storageKey: string, entries: ArchitectureVersionEntry[]): void {
  if (typeof localStorage === 'undefined') return;
  try {
    const snapshots = entries
      .filter((e) => e.source === 'snapshot' && e.files !== undefined)
      .slice(0, MAX_LOCAL_SNAPSHOTS);
    localStorage.setItem(storageKey, JSON.stringify(snapshots));
  } catch {
    // ignore storage quota errors gracefully
  }
}

function areWorkspaceFileMapsEqual(
  a: Record<string, string> | undefined,
  b: Record<string, string> | undefined,
): boolean {
  if (a === undefined || b === undefined) return false;
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  if (aKeys.length !== bKeys.length) return false;
  for (const key of aKeys) {
    if (a[key] !== b[key]) return false;
  }
  return true;
}

export type VersioningActions = Pick<
  WorkspaceStoreState,
  | 'openVisualDiff'
  | 'closeVisualDiff'
  | 'setVisualDiffOptions'
  | 'refreshVersionHistory'
  | 'openVersionHistory'
  | 'closeVersionHistory'
  | 'toggleVersionHistory'
  | 'saveArchitectureVersion'
  | 'compareWithVersion'
  | 'rollbackToVersion'
>;

export function createVersioningActions(
  set: StoreApi<WorkspaceStoreState>['setState'],
  get: StoreApi<WorkspaceStoreState>['getState'],
  dispatcher: CommandDispatcher,
): VersioningActions {
  return {
    openVisualDiff: async (requestedBaseRef) => {
      const state = get();
      const baselineOpt: GitRefOption = {
        refName: '__baseline__',
        label:
          state.storageMode === 'native'
            ? trNow('工作区打开基线', 'Workspace Open Baseline')
            : trNow('会话基线', 'Session Baseline'),
        kind: 'baseline',
      };

      let gitRefs: GitRefOption[] = [];
      const isNativeGit =
        state.storageMode === 'native' &&
        state.nativeFs !== null &&
        state.nativeFs.getCachedGitStatus().isGitRepo;
      if (isNativeGit && state.nativeFs !== null) {
        try {
          gitRefs = await state.nativeFs.listGitRefs();
        } catch {
          gitRefs = [];
        }
      }

      const snapshotKey = getLocalSnapshotStorageKey(state);
      const localSnaps = isNativeGit
        ? []
        : state.versionHistory.entries.some((e) => e.source === 'snapshot')
          ? state.versionHistory.entries.filter((e) => e.source === 'snapshot')
          : loadPersistedLocalSnapshots(snapshotKey);
      const snapshotRefs: GitRefOption[] = localSnaps.map((snap) => ({
        refName: snap.id,
        label: `${snap.shortLabel} · ${snap.message.slice(0, 36)}`,
        kind: 'commit',
      }));

      const cloudConflictOpt: GitRefOption[] =
        state.cloud.syncConflict !== null
          ? [
              {
                refName: '__cloud_conflict__',
                label: trNow(
                  `云端冲突版本 (v${state.cloud.syncConflict.serverRevision})`,
                  `Cloud Conflict (v${state.cloud.syncConflict.serverRevision})`,
                ),
                kind: 'baseline',
              },
            ]
          : [];
      const cloudRevisionOpt: GitRefOption[] =
        state.cloud.diffCloudRevisionSnapshot !== null
          ? [
              {
                refName: '__cloud_revision__',
                label: trNow(
                  `云端历史版本 (v${state.cloud.diffCloudRevisionSnapshot.revision})`,
                  `Cloud Revision (v${state.cloud.diffCloudRevisionSnapshot.revision})`,
                ),
                kind: 'commit',
              },
            ]
          : [];
      const availableRefs: GitRefOption[] = [
        ...cloudConflictOpt,
        ...cloudRevisionOpt,
        baselineOpt,
        ...gitRefs,
        ...snapshotRefs,
      ];
      const defaultRef = gitRefs.some((r) => r.refName === 'HEAD')
        ? 'HEAD'
        : snapshotRefs[0]?.refName ?? '__baseline__';
      const targetRef =
        requestedBaseRef !== undefined && requestedBaseRef.trim() !== ''
          ? requestedBaseRef.trim()
          : state.visualDiff.active
            ? state.visualDiff.baseRef
            : defaultRef;
      const targetLabel =
        availableRefs.find((r) => r.refName === targetRef)?.label ??
        state.versionHistory.entries.find((e) => e.id === targetRef)?.shortLabel ??
        targetRef;

      set((prev) => ({
        activeFlowId: null,
        activeFlowStepOrder: null,
        egoFocus: null,
        impactFocus: null,
        visualDiff: {
          ...prev.visualDiff,
          active: true,
          baseRef: targetRef,
          baseLabel: targetLabel,
          availableRefs,
          loading: true,
          error: null,
        },
      }));

      try {
        let baseFiles: Record<string, string>;
        if (targetRef === '__cloud_conflict__') {
          if (state.cloud.syncConflict === null) {
            throw new Error(
              trNow('当前没有待解决的云端同步冲突快照', 'No active cloud sync conflict snapshot to compare'),
            );
          }
          baseFiles = state.cloud.syncConflict.serverFiles;
        } else if (targetRef === '__cloud_revision__') {
          if (state.cloud.diffCloudRevisionSnapshot === null) {
            throw new Error(
              trNow('当前未选中可对比的云端历史版本快照', 'No cloud revision snapshot selected to compare'),
            );
          }
          baseFiles = state.cloud.diffCloudRevisionSnapshot.files;
        } else if (targetRef === '__baseline__') {
          baseFiles =
            state.storageMode === 'native' && state.nativeFs !== null
              ? state.nativeFs.getBaselineFiles()
              : state.vfs.getBaselineFiles();
        } else if (targetRef.startsWith('snap_')) {
          const snap =
            localSnaps.find((e) => e.id === targetRef) ??
            get().versionHistory.entries.find((e) => e.id === targetRef);
          if (snap?.files === undefined) {
            throw new Error(
              trNow(`未找到本地快照 "${targetRef}"`, `Local snapshot "${targetRef}" not found`),
            );
          }
          baseFiles = snap.files;
        } else if (state.storageMode === 'native' && state.nativeFs !== null) {
          baseFiles = await state.nativeFs.loadWorkspaceFilesAtGitRef(targetRef);
        } else {
          throw new Error(
            trNow(
              '浏览器沙盒模式支持对比「会话基线」与「本地快照」；请打开本地 Git 仓库使用 Git 分支/提交对比。',
              'Browser sandbox mode supports comparing against Session Baseline and Local Snapshots; open a local Git repo to compare Git branches or commits.',
            ),
          );
        }

        const parsed = deserializeWorkspaceWithDiagnostics(baseFiles);
        set((prev) => ({
          visualDiff: {
            ...prev.visualDiff,
            active: true,
            baseRef: targetRef,
            baseLabel: targetLabel,
            baseWorkspace: parsed.workspace,
            availableRefs,
            loading: false,
            error: null,
          },
        }));
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        set((prev) => ({
          visualDiff: {
            ...prev.visualDiff,
            active: true,
            baseRef: targetRef,
            baseLabel: targetLabel,
            baseWorkspace: null,
            availableRefs,
            loading: false,
            error: msg,
          },
        }));
      }
    },

    closeVisualDiff: () => {
      set({ visualDiff: createDefaultVisualDiffState() });
    },

    setVisualDiffOptions: (patch) => {
      set((prev) => ({
        visualDiff: {
          ...prev.visualDiff,
          ...patch,
        },
      }));
    },

    refreshVersionHistory: async () => {
      const state = get();
      const isNativeGit =
        state.storageMode === 'native' &&
        state.nativeFs !== null &&
        state.nativeFs.getCachedGitStatus().isGitRepo;

      set((prev) => ({
        versionHistory: {
          ...prev.versionHistory,
          backend: isNativeGit ? 'git' : 'snapshot',
          loading: true,
          error: null,
        },
      }));

      if (isNativeGit && state.nativeFs !== null) {
        try {
          const commits = await state.nativeFs.listArchCommits(40);
          const entries: ArchitectureVersionEntry[] = commits.map((c) => ({
            id: c.hash,
            shortLabel: c.shortHash,
            message: c.message,
            author: c.author,
            timestamp: c.timestamp,
            source: 'git',
          }));
          set((prev) => ({
            versionHistory: {
              ...prev.versionHistory,
              backend: 'git',
              entries,
              loading: false,
              error: null,
            },
          }));
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          set((prev) => ({
            versionHistory: {
              ...prev.versionHistory,
              backend: 'git',
              loading: false,
              error: msg,
            },
          }));
        }
        return;
      }

      const storageKey = getLocalSnapshotStorageKey(state);
      let entries = loadPersistedLocalSnapshots(storageKey);
      if (entries.length === 0) {
        const baselineFiles =
          state.storageMode === 'native' && state.nativeFs !== null
            ? state.nativeFs.getBaselineFiles()
            : state.vfs.getBaselineFiles();
        const initialSnap: ArchitectureVersionEntry = {
          id: `snap_base_${Date.now().toString(36)}`,
          shortLabel: 'v0',
          message: trNow('初始基线快照', 'Initial Baseline Snapshot'),
          author: trNow('本地快照', 'Local Snapshot'),
          timestamp: new Date().toISOString(),
          source: 'snapshot',
          files:
            Object.keys(baselineFiles).length > 0
              ? baselineFiles
              : serializeWorkspace(state.workspace),
        };
        entries = [initialSnap];
        persistLocalSnapshots(storageKey, entries);
      }
      set((prev) => ({
        versionHistory: {
          ...prev.versionHistory,
          backend: 'snapshot',
          entries,
          loading: false,
          error: null,
        },
      }));
    },

    openVersionHistory: async () => {
      set((prev) => ({
        leftNavOpen: true,
        leftNavTab: 'versions',
        editingAdrId: null,
        versionHistory: {
          ...prev.versionHistory,
          panelOpen: true,
          error: null,
          notice: null,
        },
      }));
      await get().refreshVersionHistory();
    },

    closeVersionHistory: () => {
      set((prev) => ({
        leftNavOpen: prev.leftNavTab === 'versions' ? false : prev.leftNavOpen,
        versionHistory: {
          ...prev.versionHistory,
          panelOpen: false,
          error: null,
        },
      }));
    },

    toggleVersionHistory: async () => {
      const st = get();
      if (st.leftNavOpen && st.leftNavTab === 'versions') {
        st.closeVersionHistory();
      } else {
        await st.openVersionHistory();
      }
    },

    saveArchitectureVersion: async (rawMessage) => {
      const trimmed = rawMessage.trim();
      if (trimmed === '') {
        const error = trNow(
          '请输入版本说明（例如：feat(arch): 新增支付风控服务）',
          'Please enter a version note (e.g. feat(arch): add payment risk service)',
        );
        set((prev) => ({
          versionHistory: { ...prev.versionHistory, error, notice: null },
        }));
        return { ok: false, error };
      }

      set((prev) => ({
        versionHistory: { ...prev.versionHistory, busy: true, error: null, notice: null },
      }));

      try {
        const flushed = await get().flushPersistNow();
        if (!flushed.ok) {
          const unknownErr = trNow('未知错误', 'Unknown error');
          const error = trNow(
            `保存版本前写盘失败：${flushed.error ?? unknownErr}`,
            `Failed to persist before saving version: ${flushed.error ?? unknownErr}`,
          );
          set((prev) => ({
            versionHistory: { ...prev.versionHistory, busy: false, error, notice: null },
          }));
          return { ok: false, error };
        }
        const latest = get();
        if (latest.validationReport.hasHardErrors) {
          const error = trNow(
            '当前存在契约硬错误（Hard Error），请先在底部「契约校验」中修复后再保存版本。',
            'Contract Hard Errors exist. Fix them in the bottom Lint tab before saving a version.',
          );
          set((prev) => ({
            versionHistory: { ...prev.versionHistory, busy: false, error },
          }));
          return { ok: false, error };
        }

        const isNativeGit =
          latest.storageMode === 'native' &&
          latest.nativeFs !== null &&
          latest.nativeFs.getCachedGitStatus().isGitRepo;

        if (isNativeGit && latest.nativeFs !== null) {
          const created = await latest.nativeFs.commitArchVersion(trimmed);
          const nextStatuses = await latest.nativeFs.getFileStatuses();
          const nextBranch = latest.nativeFs.getCachedGitStatus().branch;
          const entry: ArchitectureVersionEntry = {
            id: created.hash,
            shortLabel: created.shortHash,
            message: created.message,
            author: created.author,
            timestamp: created.timestamp,
            source: 'git',
          };
          const notice = trNow(
            `已保存架构版本 ${entry.shortLabel}（仅提交 .arch/，未改动业务代码）`,
            `Saved architecture version ${entry.shortLabel} (committed .arch/ only; business code untouched)`,
          );
          set((prev) => ({
            fileStatuses: nextStatuses,
            gitBranch: nextBranch,
            lastRuleNotice: notice,
            versionHistory: {
              ...prev.versionHistory,
              backend: 'git',
              busy: false,
              error: null,
              notice,
            },
          }));
          await get().refreshVersionHistory();
          if (get().visualDiff.active) {
            await get().openVisualDiff(get().visualDiff.baseRef);
          }
          return { ok: true, entry };
        }

        const storageKey = getLocalSnapshotStorageKey(latest);
        let existing = latest.versionHistory.entries.some((e) => e.source === 'snapshot')
          ? latest.versionHistory.entries.filter((e) => e.source === 'snapshot')
          : loadPersistedLocalSnapshots(storageKey);

        const currentFiles = serializeWorkspace(latest.workspace);
        if (existing[0] !== undefined && areWorkspaceFileMapsEqual(existing[0].files, currentFiles)) {
          const error = trNow(
            `当前架构与最新快照 ${existing[0].shortLabel} 完全一致，暂无新增改动可保存。`,
            `Current architecture matches the latest snapshot ${existing[0].shortLabel}; no new changes to save.`,
          );
          set((prev) => ({
            versionHistory: { ...prev.versionHistory, busy: false, error },
          }));
          return { ok: false, error };
        }

        const nextSeq =
          existing.reduce((max, item) => {
            const m = /^v(\d+)$/.exec(item.shortLabel);
            const n = m?.[1] !== undefined ? Number(m[1]) : 0;
            return Number.isFinite(n) && n > max ? n : max;
          }, 0) + 1;

        const entry: ArchitectureVersionEntry = {
          id: `snap_${Date.now().toString(36)}_${nextSeq}`,
          shortLabel: `v${nextSeq}`,
          message: trimmed,
          author: trNow('本地快照', 'Local Snapshot'),
          timestamp: new Date().toISOString(),
          source: 'snapshot',
          files: currentFiles,
        };
        existing = [entry, ...existing].slice(0, MAX_LOCAL_SNAPSHOTS);
        persistLocalSnapshots(storageKey, existing);

        if (latest.storageMode === 'native' && latest.nativeFs !== null) {
          await latest.nativeFs.resetBaseline();
        } else {
          await latest.vfs.resetBaseline();
        }
        const nextStatuses =
          latest.storageMode === 'native' && latest.nativeFs !== null
            ? await latest.nativeFs.getFileStatuses()
            : await latest.vfs.getFileStatuses();

        const notice = trNow(
          `已保存本地架构快照 ${entry.shortLabel}：${entry.message}`,
          `Saved local architecture snapshot ${entry.shortLabel}: ${entry.message}`,
        );
        set((prev) => ({
          fileStatuses: nextStatuses,
          lastRuleNotice: notice,
          versionHistory: {
            ...prev.versionHistory,
            backend: 'snapshot',
            entries: existing,
            busy: false,
            error: null,
            notice,
          },
        }));
        if (get().visualDiff.active) {
          await get().openVisualDiff(entry.id);
        }
        return { ok: true, entry };
      } catch (err) {
        const error = err instanceof Error ? err.message : String(err);
        set((prev) => ({
          versionHistory: { ...prev.versionHistory, busy: false, error, notice: null },
        }));
        return { ok: false, error };
      }
    },

    compareWithVersion: async (versionId) => {
      await get().openVisualDiff(versionId);
      set((prev) => ({
        versionHistory: { ...prev.versionHistory, panelOpen: false },
      }));
    },

    rollbackToVersion: async (versionId) => {
      set((prev) => ({
        versionHistory: { ...prev.versionHistory, busy: true, error: null, notice: null },
      }));

      try {
        const flushed = await get().flushPersistNow();
        if (!flushed.ok) {
          const unknownErr = trNow('未知错误', 'Unknown error');
          throw new Error(
            trNow(
              `回退版本前写盘失败：${flushed.error ?? unknownErr}`,
              `Failed to persist before rolling back: ${flushed.error ?? unknownErr}`,
            ),
          );
        }
        const state = get();
        const isNativeGit =
          state.storageMode === 'native' &&
          state.nativeFs !== null &&
          state.nativeFs.getCachedGitStatus().isGitRepo;

        let targetFiles: Record<string, string>;
        let targetLabel = versionId;

        if (versionId === '__baseline__') {
          targetFiles =
            state.storageMode === 'native' && state.nativeFs !== null
              ? state.nativeFs.getBaselineFiles()
              : state.vfs.getBaselineFiles();
          targetLabel =
            state.storageMode === 'native'
              ? trNow('工作区基线', 'Workspace Baseline')
              : trNow('会话基线', 'Session Baseline');
        } else if (versionId.startsWith('snap_')) {
          const storageKey = getLocalSnapshotStorageKey(state);
          const pool = state.versionHistory.entries.some((e) => e.id === versionId)
            ? state.versionHistory.entries
            : loadPersistedLocalSnapshots(storageKey);
          const found = pool.find((e) => e.id === versionId);
          if (found?.files === undefined) {
            throw new Error(
              trNow(
                `未找到可回退的本地快照 "${versionId}"`,
                `Local snapshot "${versionId}" not found for rollback`,
              ),
            );
          }
          targetFiles = found.files;
          targetLabel = `${found.shortLabel} (${found.message})`;
        } else if (isNativeGit && state.nativeFs !== null) {
          targetFiles = await state.nativeFs.loadWorkspaceFilesAtGitRef(versionId);
          const match = state.versionHistory.entries.find((e) => e.id === versionId);
          targetLabel =
            match !== undefined ? `${match.shortLabel} (${match.message})` : versionId;
        } else {
          throw new Error(
            trNow(
              '当前工作区不支持从该 Git 引用回退版本',
              'Current workspace does not support rolling back from this Git ref',
            ),
          );
        }

        if (Object.keys(targetFiles).length === 0) {
          throw new Error(
            trNow(
              `目标版本 "${targetLabel}" 不包含有效的 .arch/ 文件`,
              `Target version "${targetLabel}" does not contain valid .arch/ files`,
            ),
          );
        }

        const parsed = deserializeWorkspaceWithDiagnostics(targetFiles);
        const report = validateWorkspace(parsed.workspace, {
          rawEntityFileSource: parsed.rawEntityFileSource,
          extraDiagnostics: parsed.diagnostics,
        });
        if (report.hasHardErrors) {
          throw new Error(
            trNow(
              `目标版本 "${targetLabel}" 存在契约硬错误（${report.errors[0]?.code ?? 'E_INVALID'}），已阻止回退以保护工作区。`,
              `Target version "${targetLabel}" has contract Hard Errors (${report.errors[0]?.code ?? 'E_INVALID'}); rollback blocked to protect workspace.`,
            ),
          );
        }

        if (state.storageMode === 'native' && state.nativeFs !== null) {
          await state.nativeFs.writeWorkspace(parsed.workspace, {
            rawEntityFileSource: parsed.rawEntityFileSource,
            extraDiagnostics: parsed.diagnostics,
          });
        } else {
          await state.vfs.writeWorkspace(parsed.workspace, {
            rawEntityFileSource: parsed.rawEntityFileSource,
            extraDiagnostics: parsed.diagnostics,
          });
          if (state.activeProjectId !== null) {
            saveSandboxWorkspaceFiles(
              state.activeProjectId,
              serializeWorkspace(parsed.workspace),
            );
          }
        }

        const nextStatuses =
          state.storageMode === 'native' && state.nativeFs !== null
            ? await state.nativeFs.getFileStatuses()
            : await state.vfs.getFileStatuses();

        const stagingRaw = targetFiles[WORKSPACE_FILE_PATHS.STAGING_CANDIDATES];
        const curActiveViewId = state.activeViewId;
        const nextActiveViewId =
          parsed.workspace.views[curActiveViewId] !== undefined
            ? curActiveViewId
            : parsed.workspace.views[parsed.workspace.config.defaultViewId] !== undefined
              ? parsed.workspace.config.defaultViewId
              : (Object.keys(parsed.workspace.views)[0] ?? curActiveViewId);

        dispatcher.clear();
        const notice = trNow(
          `已安全回退架构至版本 ${targetLabel}（仅恢复 .arch/，可随时保存为新版本或对比差异）`,
          `Safely rolled back architecture to ${targetLabel} (.arch/ restored only; you can save as a new version or compare diffs anytime)`,
        );
        set((prev) => ({
          workspace: parsed.workspace,
          activeViewId: nextActiveViewId,
          rawEntityFileSource: parsed.rawEntityFileSource,
          validationReport: report,
          stagingDoc: stagingRaw !== undefined ? parseStagingDocument(stagingRaw) : null,
          fileStatuses: nextStatuses,
          history: dispatcher.getSnapshot(nextActiveViewId),
          selectedEntityId: null,
          selectedEntityIds: [],
          selectedEdgeId: null,
          activeFlowId: null,
          activeFlowStepOrder: null,
          egoFocus: null,
          impactFocus: null,
          lastPersistError: null,
          lastRuleNotice: notice,
          versionHistory: {
            ...prev.versionHistory,
            busy: false,
            error: null,
            notice,
          },
        }));

        if (get().visualDiff.active) {
          await get().openVisualDiff(get().visualDiff.baseRef);
        }
        return { ok: true };
      } catch (err) {
        const error = err instanceof Error ? err.message : String(err);
        set((prev) => ({
          versionHistory: { ...prev.versionHistory, busy: false, error, notice: null },
        }));
        return { ok: false, error };
      }
    },
  };
}
