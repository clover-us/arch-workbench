import { AlertTriangle, CloudUpload, CopyPlus, Eye, Home, RefreshCw, Share2 } from 'lucide-react';
import { useWorkspaceStore } from '../../store/useWorkspaceStore';
import { useI18n } from '../../utils/i18n';
import { computeRightOverlayOffsetPx } from '../canvas/canvasHelpers';

/**
 * 工作台极简纯图标云同步 / 只读分享浮层：
 * - 未登录且非分享模式时返回 null，对离线本地用户 0 视觉侵入；
 * - 已登录时仅呈现极简纯图标微胶囊（无文字），悬停显示完整状态 Tooltip；
 * - Zen 模式下自动隐藏，绝不挤压 95% 纯净画布。
 */
export function CloudWorkbenchOverlay() {
  const cloud = useWorkspaceStore((s) => s.cloud);
  const zenMode = useWorkspaceStore((s) => s.zenMode);
  const theme = useWorkspaceStore((s) => s.theme);
  const drawerOpen = useWorkspaceStore((s) => s.drawerOpen);
  const drawerHeight = useWorkspaceStore((s) => s.drawerHeight);
  const minimapOpen = useWorkspaceStore((s) => s.minimapOpen);
  const isSequenceMode = useWorkspaceStore(
    (s) =>
      s.workspace.views[s.activeViewId]?.kind === 'flow' ||
      (s.sequencePreviewMode && s.activeFlowId !== null),
  );
  const flowEditorVisible = useWorkspaceStore(
    (s) => s.flowEditorOpen && s.activeFlowId !== null,
  );
  const inspectorVisible = useWorkspaceStore(
    (s) => s.inspectorOpen && (s.selectedEntityId !== null || s.selectedEdgeId !== null),
  );
  const inspectorWidth = useWorkspaceStore((s) => s.inspectorWidth);
  const pushActiveCloudProject = useWorkspaceStore((s) => s.pushActiveCloudProject);
  const resolveCloudConflictUseServer = useWorkspaceStore((s) => s.resolveCloudConflictUseServer);
  const uploadCurrentWorkspaceToCloud = useWorkspaceStore((s) => s.uploadCurrentWorkspaceToCloud);
  const openShareModal = useWorkspaceStore((s) => s.openShareModal);
  const cloneSharedWorkspaceToLocal = useWorkspaceStore((s) => s.cloneSharedWorkspaceToLocal);
  const exitSharedView = useWorkspaceStore((s) => s.exitSharedView);
  const { tr } = useI18n();

  if (zenMode) return null;

  const rightOverlayPx = computeRightOverlayOffsetPx({
    flowEditorVisible,
    inspectorVisible,
    inspectorWidth,
  });
  // 避让右下角 36px 宽的缩放/迷你概览图竖条（留 10px 呼吸间距）及底部抽屉
  const overlayPosStyle = {
    bottom: `${drawerOpen ? drawerHeight + 40 : 40}px`,
    right: `${rightOverlayPx + (!isSequenceMode && minimapOpen ? 214 : 0) + 46}px`,
  };

  const isDark = theme === 'dark';
  const surfaceClass = isDark
    ? 'border-white/[0.12] bg-[#0F172A]/90 text-slate-100'
    : 'border-slate-200 bg-white/95 text-slate-800';
  const iconBtnClass = isDark
    ? 'text-slate-300 hover:bg-white/[0.08] hover:text-sky-300'
    : 'text-slate-600 hover:bg-slate-100 hover:text-sky-700';

  if (cloud.sharedView !== null) {
    return (
      <div
        data-testid="shared-view-banner"
        style={overlayPosStyle}
        className={`fixed z-40 flex items-center gap-1.5 rounded-xl border px-2.5 py-1.5 text-xs shadow-xl backdrop-blur-xl ${surfaceClass}`}
      >
        <span
          className="inline-flex items-center gap-1.5 font-medium text-sky-400"
          title={tr(
            `只读分享 · ${cloud.sharedView.title} (v${cloud.sharedView.revision})`,
            `Read-Only Share · ${cloud.sharedView.title} (v${cloud.sharedView.revision})`,
          )}
        >
          <Eye className="h-3.5 w-3.5" />
          <span className="max-w-[180px] truncate text-[11px]">
            {tr(
              `只读分享 · ${cloud.sharedView.title} (v${cloud.sharedView.revision})`,
              `Read-Only Share · ${cloud.sharedView.title} (v${cloud.sharedView.revision})`,
            )}
          </span>
        </span>
        <button
          type="button"
          data-testid="shared-clone-local-btn"
          onClick={cloneSharedWorkspaceToLocal}
          title={tr('复制到本地编辑', 'Clone to Local')}
          aria-label={tr('复制到本地编辑', 'Clone to Local')}
          className="inline-flex h-6 items-center gap-1 rounded-lg bg-emerald-500 px-2 text-[10.5px] font-semibold text-slate-950 transition hover:bg-emerald-400"
        >
          <CopyPlus className="h-3 w-3" />
          <span>{tr('克隆', 'Clone')}</span>
        </button>
        <button
          type="button"
          onClick={exitSharedView}
          title={tr('返回项目主页', 'Back to Home')}
          aria-label={tr('返回项目主页', 'Back to Home')}
          className={`inline-flex h-6 w-6 items-center justify-center rounded-lg transition ${iconBtnClass}`}
        >
          <Home className="h-3.5 w-3.5" />
        </button>
      </div>
    );
  }

  if (cloud.user === null) {
    return null;
  }

  if (cloud.activeCloudProjectId !== null) {
    return (
      <div
        data-testid="cloud-sync-pill"
        style={overlayPosStyle}
        className={`fixed z-40 flex items-center gap-1 rounded-xl border p-1 text-[11px] shadow-xl backdrop-blur-xl ${surfaceClass}`}
      >
        {cloud.syncStatus === 'conflict' && cloud.syncConflict !== null ? (
          <>
            <span
              className="inline-flex h-6 w-6 items-center justify-center text-amber-400"
              title={tr(
                `云端冲突（服务器已更新至 v${cloud.syncConflict.serverRevision}）`,
                `Sync conflict (server at v${cloud.syncConflict.serverRevision})`,
              )}
            >
              <AlertTriangle className="h-3.5 w-3.5" />
            </span>
            <button
              type="button"
              onClick={resolveCloudConflictUseServer}
              className="rounded-lg border border-sky-500/40 bg-sky-500/15 px-2 py-0.5 text-[10.5px] text-sky-400 hover:bg-sky-500/25"
            >
              {tr('采用云端', 'Use Cloud')}
            </button>
            <button
              type="button"
              onClick={() => void pushActiveCloudProject({ force: true })}
              className="rounded-lg border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 text-[10.5px] text-amber-400 hover:bg-amber-500/25"
            >
              {tr('覆盖', 'Force')}
            </button>
          </>
        ) : (
          <>
            <button
              type="button"
              data-testid="cloud-manual-sync-btn"
              disabled={cloud.syncStatus === 'syncing'}
              onClick={() => void pushActiveCloudProject()}
              title={
                cloud.syncStatus === 'syncing'
                  ? tr('正在同步到云端…', 'Syncing to cloud…')
                  : tr(
                      `手动同步到云端（当前 v${cloud.activeCloudRevision ?? 1}）`,
                      `Push changes to cloud (v${cloud.activeCloudRevision ?? 1})`,
                    )
              }
              aria-label={tr('手动同步到云端', 'Push changes to cloud')}
              className={`inline-flex h-7 w-7 items-center justify-center rounded-lg transition disabled:opacity-45 ${iconBtnClass}`}
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${cloud.syncStatus === 'syncing' ? 'animate-spin text-sky-400' : ''}`}
              />
            </button>
            <button
              type="button"
              data-testid="cloud-open-share-btn"
              onClick={openShareModal}
              title={tr('只读分享链接', 'Read-Only Share Links')}
              aria-label={tr('只读分享链接', 'Read-Only Share Links')}
              className={`inline-flex h-7 w-7 items-center justify-center rounded-lg transition ${iconBtnClass}`}
            >
              <Share2 className="h-3.5 w-3.5" />
            </button>
          </>
        )}
      </div>
    );
  }

  return (
    <button
      type="button"
      data-testid="cloud-upload-current-btn"
      disabled={cloud.syncStatus === 'syncing'}
      onClick={() => void uploadCurrentWorkspaceToCloud()}
      title={tr('手动上传当前工作区到云端', 'Upload current workspace to cloud')}
      aria-label={tr('手动上传当前工作区到云端', 'Upload current workspace to cloud')}
      style={overlayPosStyle}
      className={`fixed z-40 inline-flex h-8 w-8 items-center justify-center rounded-xl border shadow-lg backdrop-blur-xl transition hover:border-sky-400/50 disabled:opacity-45 ${surfaceClass}`}
    >
      <CloudUpload
        className={`h-4 w-4 text-sky-400 ${cloud.syncStatus === 'syncing' ? 'animate-pulse' : ''}`}
      />
    </button>
  );
}
