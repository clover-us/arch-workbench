import type { StoreApi } from 'zustand';
import {
  detectArchitectureDrift,
  importApiContractToEntity,
  importDockerComposeToWorkspace,
} from '../../core/engine/assetImport';
import { syncSqlDdlToWorkspace } from '../../core/engine/ddlSync';
import { importMermaidToWorkspace } from '../../core/engine/mermaidImport';
import { importPrismaSchemaToWorkspace } from '../../core/engine/prismaImport';
import {
  applyCandidateDecisions,
  collectRepoAssets,
  scanAssetsToStaging,
  serializeStagingDocument,
} from '../../core/engine/staging';
import {
  healWorkspace,
  validateWorkspace,
  type ValidateOptions,
} from '../../core/engine/validator';
import { WORKSPACE_FILE_PATHS } from '../../core/schema/constants';
import { trNow } from '../../utils/localeRuntime';
import { isTauriDesktopRuntime, TauriNativeFsTransport } from '../../utils/tauriBridge';
import type { CommandDispatcher } from '../commandBus';
import type { WorkspaceStoreState } from '../workspaceStoreTypes';

export type ImportAndStagingActions = Pick<
  WorkspaceStoreState,
  | 'applySqlDdlSync'
  | 'applyComposeImport'
  | 'applyApiContractImport'
  | 'applyPrismaImport'
  | 'applyMermaidImport'
  | 'runArchitectureDriftCheck'
  | 'scanInlineAssetsToStaging'
  | 'scanMountedLocalRepoToStaging'
  | 'reviewStagingCandidates'
  | 'runHealWorkspace'
  | 'injectSoftWarningTest'
  | 'injectCycleHardErrorTest'
  | 'recoverCycleHardErrorTest'
  | 'runDeterministicSanitizeTest'
>;

export function createImportAndStagingActions(
  set: StoreApi<WorkspaceStoreState>['setState'],
  get: StoreApi<WorkspaceStoreState>['getState'],
  deps: {
    dispatcher: CommandDispatcher;
    buildValidateOptions: (
      rawEntityFileSource: Record<string, 'entities.yaml' | 'schemas.yaml'> | undefined,
    ) => ValidateOptions | undefined;
  },
): ImportAndStagingActions {
  const { dispatcher, buildValidateOptions } = deps;

  return {
    applySqlDdlSync: async (databaseEntityId, erViewId, sql) => {
      const state = get();
      const result = syncSqlDdlToWorkspace(
        state.workspace,
        databaseEntityId,
        erViewId,
        sql,
      );
      const report = validateWorkspace(
        result.workspace,
        buildValidateOptions(state.rawEntityFileSource),
      );
      dispatcher.clear();
      set({
        workspace: result.workspace,
        validationReport: report,
        history: dispatcher.getSnapshot(state.activeViewId),
      });
      await get().flushPersistNow();
      return result;
    },

    applyComposeImport: async (targetViewId, composeYaml) => {
      const state = get();
      const result = importDockerComposeToWorkspace(
        state.workspace,
        targetViewId,
        composeYaml,
      );
      const report = validateWorkspace(
        result.workspace,
        buildValidateOptions(state.rawEntityFileSource),
      );
      dispatcher.clear();
      set({
        workspace: result.workspace,
        validationReport: report,
        history: dispatcher.getSnapshot(state.activeViewId),
      });
      await get().flushPersistNow();
      return result;
    },

    applyApiContractImport: async (targetEntityId, rawContent) => {
      const state = get();
      const result = importApiContractToEntity(
        state.workspace,
        targetEntityId,
        rawContent,
      );
      const report = validateWorkspace(
        result.workspace,
        buildValidateOptions(state.rawEntityFileSource),
      );
      dispatcher.clear();
      set({
        workspace: result.workspace,
        validationReport: report,
        history: dispatcher.getSnapshot(state.activeViewId),
      });
      await get().flushPersistNow();
      return result;
    },

    applyPrismaImport: async (rawPrisma, options) => {
      const state = get();
      const result = importPrismaSchemaToWorkspace(state.workspace, rawPrisma, {
        ...options,
        erViewName: trNow('Prisma 数据模型 ER', 'Prisma Data Model ER'),
      });
      const report = validateWorkspace(
        result.workspace,
        buildValidateOptions(state.rawEntityFileSource),
      );
      dispatcher.clear();
      set({
        workspace: result.workspace,
        activeViewId: result.erViewId,
        validationReport: report,
        history: dispatcher.getSnapshot(result.erViewId),
      });
      await get().flushPersistNow();
      return result;
    },

    applyMermaidImport: async (rawMermaid, options) => {
      const state = get();
      const result = importMermaidToWorkspace(state.workspace, rawMermaid, {
        targetViewId: options?.targetViewId ?? state.activeViewId,
        ...(options?.flowName !== undefined ? { flowName: options.flowName } : {}),
      });
      const report = validateWorkspace(
        result.workspace,
        buildValidateOptions(state.rawEntityFileSource),
      );
      dispatcher.clear();
      set({
        workspace: result.workspace,
        activeViewId: result.targetViewId,
        validationReport: report,
        history: dispatcher.getSnapshot(result.targetViewId),
      });
      await get().flushPersistNow();
      return result;
    },

    runArchitectureDriftCheck: (input) => {
      const report = detectArchitectureDrift(get().workspace, input);
      set({ driftReport: report });
      return report;
    },

    scanInlineAssetsToStaging: async (assets) => {
      const state = get();
      const result = scanAssetsToStaging(state.workspace, assets, state.stagingDoc);
      set({ stagingDoc: result.staging });
      const adapter =
        state.storageMode === 'native' && state.nativeFs !== null
          ? state.nativeFs
          : state.vfs;
      await adapter.writeFiles({
        [WORKSPACE_FILE_PATHS.STAGING_CANDIDATES]: serializeStagingDocument(result.staging),
      });
      const statuses = await adapter.getFileStatuses();
      set({ fileStatuses: statuses });
      return result;
    },

    scanMountedLocalRepoToStaging: async () => {
      const state = get();
      if (!isTauriDesktopRuntime()) {
        throw new Error(
          trNow(
            '整仓一键扫描仅在桌面端原生环境可用；浏览器模式可在下方粘贴 YAML/Proto 体验扫描。',
            'One-click full-repo scanning is only available in the desktop app; in browser mode you can paste YAML/Proto below to try scanning.',
          ),
        );
      }
      if (state.storageMode !== 'native' || state.nativeFs === null) {
        throw new Error(
          trNow(
            '当前为沙盒项目，请先在项目主页打开本地磁盘代码仓库后再执行整仓扫描。',
            'Current project is a sandbox workspace. Open a local repository from Projects Hub before scanning.',
          ),
        );
      }
      const transport = new TauriNativeFsTransport();
      const rawSourcesYaml = (await state.nativeFs.readFile(WORKSPACE_FILE_PATHS.SOURCES)) ?? undefined;
      const assets = await collectRepoAssets(
        {
          listRepoFiles: () => transport.listRepoFiles(),
          readRepoFile: (relPath) => transport.readRepoFile(relPath),
        },
        rawSourcesYaml,
      );
      const scannedByKind: Record<string, number> = {};
      for (const a of assets) {
        scannedByKind[a.kind] = (scannedByKind[a.kind] ?? 0) + 1;
      }
      const result = scanAssetsToStaging(state.workspace, assets, state.stagingDoc);
      set({ stagingDoc: result.staging });
      await state.nativeFs.writeFiles({
        [WORKSPACE_FILE_PATHS.STAGING_CANDIDATES]: serializeStagingDocument(result.staging),
      });
      const statuses = await state.nativeFs.getFileStatuses();
      set({ fileStatuses: statuses });
      return {
        ...result,
        scannedAssetCount: assets.length,
        scannedByKind,
      };
    },

    reviewStagingCandidates: async (decisions, targetViewId) => {
      const state = get();
      if (state.stagingDoc === null || decisions.length === 0) return null;
      const applied = applyCandidateDecisions(
        state.workspace,
        state.stagingDoc,
        decisions,
        targetViewId ?? state.activeViewId,
      );
      const report = validateWorkspace(
        applied.workspace,
        buildValidateOptions(state.rawEntityFileSource),
      );
      if (report.errors.length > 0) {
        set({
          validationReport: report,
          lastPersistError: trNow(
            `候选合入被 Hard Error 阻断：${report.errors[0]?.message ?? ''}`,
            `Candidate merge blocked by Hard Error: ${report.errors[0]?.message ?? ''}`,
          ),
        });
        return null;
      }
      dispatcher.clear();
      set({
        workspace: applied.workspace,
        stagingDoc: applied.staging,
        validationReport: report,
        history: dispatcher.getSnapshot(state.activeViewId),
        lastPersistError: null,
      });
      await get().flushPersistNow();
      const adapter =
        state.storageMode === 'native' && state.nativeFs !== null
          ? state.nativeFs
          : state.vfs;
      await adapter.writeFiles({
        [WORKSPACE_FILE_PATHS.STAGING_CANDIDATES]: serializeStagingDocument(applied.staging),
      });
      const statuses = await adapter.getFileStatuses();
      set({ fileStatuses: statuses });
      return applied;
    },

    runHealWorkspace: async () => {
      const state = get();
      const healed = healWorkspace(
        state.workspace,
        buildValidateOptions(state.rawEntityFileSource),
      );
      const report = validateWorkspace(healed.workspace);
      dispatcher.clear();
      set({
        workspace: healed.workspace,
        rawEntityFileSource: undefined,
        validationReport: report,
        history: dispatcher.getSnapshot(state.activeViewId),
      });
      await get().flushPersistNow();
      return healed;
    },

    injectSoftWarningTest: async () => {
      const state = get();
      const next = structuredClone(state.workspace);
      const l1 = next.views['view_l1_system'];
      if (l1 !== undefined) {
        l1.nodes['svc_ghost_deleted'] = { x: 100, y: 100 };
      }
      const nextRawSource: Record<string, 'entities.yaml' | 'schemas.yaml'> = {
        tbl_orders: 'entities.yaml',
      };
      const report = validateWorkspace(next, { rawEntityFileSource: nextRawSource });
      set({
        workspace: next,
        rawEntityFileSource: nextRawSource,
        validationReport: report,
      });
      await get().flushPersistNow();
    },

    injectCycleHardErrorTest: async () => {
      const state = get();
      const next = structuredClone(state.workspace);
      const domTrade = next.model.entities['dom_trade'];
      if (domTrade !== undefined) {
        domTrade.parentId = 'svc_order';
      }
      const report = validateWorkspace(
        next,
        buildValidateOptions(state.rawEntityFileSource),
      );
      set({
        workspace: next,
        validationReport: report,
      });
      // 触发一次落盘以验证 VirtualFsAdapter 的 Hard Error 硬阻断
      await get().flushPersistNow();
    },

    recoverCycleHardErrorTest: async () => {
      const state = get();
      const next = structuredClone(state.workspace);
      const domTrade = next.model.entities['dom_trade'];
      if (domTrade !== undefined && domTrade.parentId === 'svc_order') {
        delete domTrade.parentId;
      }
      const report = validateWorkspace(
        next,
        buildValidateOptions(state.rawEntityFileSource),
      );
      set({
        workspace: next,
        validationReport: report,
        lastPersistError: null,
      });
      await get().flushPersistNow();
    },

    runDeterministicSanitizeTest: async () => {
      const state = get();
      const next = structuredClone(state.workspace);
      const l1 = next.views['view_l1_system'];
      if (l1?.nodes['svc_order'] !== undefined) {
        l1.nodes['svc_order'] = {
          x: 380.49,
          y: 199.8,
          pinned: false,
          collapsed: false,
          lodOverride: 'auto',
        };
      }
      set({
        workspace: next,
        validationReport: validateWorkspace(
          next,
          buildValidateOptions(state.rawEntityFileSource),
        ),
      });
      await get().flushPersistNow();
    },
  };
}
