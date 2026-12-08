import { useMemo } from 'react';
import {
  AlertTriangle,
  CloudUpload,
  CopyPlus,
  ExternalLink,
  Eye,
  GitCompareArrows,
  History,
  Home,
  MessageSquare,
  RefreshCw,
  Share2,
} from 'lucide-react';
import { serializeWorkspace } from '../../core/engine/serializer';
import { useWorkspaceStore } from '../../store/useWorkspaceStore';
import { computeWorkspaceFilesHash } from '../../utils/cloudClient';
import { useI18n } from '../../utils/i18n';
import { isTauriDesktopRuntime } from '../../utils/tauriBridge';
import { computeRightOverlayOffsetPx } from '../canvas/canvasHelpers';

/**
 * 工作台极简纯图标云同步 / 只读分享浮层：
 * - 未登录且非分享模式时返回 null，对离线本地用户 0 视觉侵入；
 * - 已登录时仅呈现极简纯图标微胶囊（无文字），带本地未推送角标，悬停显示完整状态 Tooltip；
 * - 遇到 409 冲突时支持一键拉起 Visual Diff 语义+画布对比再决定采用云端或强制覆盖；
 * - Zen 模式下自动隐藏，绝不挤压 95% 纯净画布。
 */
export function CloudWorkbenchOverlay() {
  const cloud = useWorkspaceStore((s) => s.cloud);
  const workspace = useWorkspaceStore((s) => s.workspace);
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
  const compareCloudConflictVisualDiff = useWorkspaceStore((s) => s.compareCloudConflictVisualDiff);
  const uploadCurrentWorkspaceToCloud = useWorkspaceStore((s) => s.uploadCurrentWorkspaceToCloud);
  const openShareModal = useWorkspaceStore((s) => s.openShareModal);
  const openCloudRevisionsPanel = useWorkspaceStore((s) => s.openCloudRevisionsPanel);
  const closeCloudRevisionsPanel = useWorkspaceStore((s) => s.closeCloudRevisionsPanel);
  const openCloudCommentsPanel = useWorkspaceStore((s) => s.openCloudCommentsPanel);
  const closeCloudCommentsPanel = useWorkspaceStore((s) => s.closeCloudCommentsPanel);
  const cloneSharedWorkspaceToLocal = useWorkspaceStore((s) => s.cloneSharedWorkspaceToLocal);
  const exitSharedView = useWorkspaceStore((s) => s.exitSharedView);
  const { tr } = useI18n();

  const openCommentCount = useMemo(
    () => cloud.comments.filter((c) => c.parentCommentId === null && c.status === 'open').length,
    [cloud.comments],
  );
  const isViewerOnly = cloud.activeProjectRole === 'viewer';

  const hasUnpushedChanges = useMemo(() => {
    if (cloud.activeCloudProjectId === null || cloud.lastSyncedHash === null) {
      return false;
    }
    const curHash = computeWorkspaceFilesHash(serializeWorkspace(workspace));
    return curHash !== cloud.lastSyncedHash;
  }, [workspace, cloud.activeCloudProjectId, cloud.lastSyncedHash]);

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
    const cloudQuery =
      typeof window !== 'undefined'
        ? new URLSearchParams(window.location.search).get('cloud')?.trim() ?? ''
        : '';
    const desktopDeepLink = `archweft://share/${encodeURIComponent(cloud.sharedView.slug)}${
      cloudQuery !== '' ? `?cloud=${encodeURIComponent(cloudQuery)}` : ''
    }`;

    return (
      <div
        data-testid="shared-view-banner"
        style={{ top: '54px', right: `${rightOverlayPx}px` }}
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
        {!isTauriDesktopRuntime() && (
          <a
            href={desktopDeepLink}
            data-testid="shared-open-desktop-btn"
            title={tr('在 ArchWeft 桌面端打开', 'Open in ArchWeft Desktop')}
            aria-label={tr('在 ArchWeft 桌面端打开', 'Open in ArchWeft Desktop')}
            className={`inline-flex h-6 w-6 items-center justify-center rounded-lg transition ${iconBtnClass}`}
          >
            <ExternalLink className="h-3.5 w-3.5" />
          </a>
        )}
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
              data-testid="cloud-conflict-diff-btn"
              onClick={() => void compareCloudConflictVisualDiff()}
              title={tr('打开 Visual Diff 对比本地与云端差异', 'Open Visual Diff against cloud revision')}
              className="inline-flex items-center gap-1 rounded-lg border border-violet-500/40 bg-violet-500/15 px-2 py-0.5 text-[10.5px] text-violet-300 hover:bg-violet-500/25"
            >
              <GitCompareArrows className="h-3 w-3" />
              <span>{tr('对比', 'Diff')}</span>
            </button>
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
            {isViewerOnly ? (
              <span
                data-testid="cloud-viewer-role-badge"
                title={tr('团队只读成员（可查看历史与发表评审评论）', 'Team Viewer (Read & Comment only)')}
                className="inline-flex h-7 items-center gap-1 rounded-lg bg-slate-500/15 px-2 text-[10.5px] font-medium text-slate-300"
              >
                <Eye className="h-3 w-3 text-sky-400" />
                <span>{tr('只读', 'Viewer')}</span>
              </span>
            ) : (
              <>
                <button
                  type="button"
                  data-testid="cloud-manual-sync-btn"
                  data-unpushed={hasUnpushedChanges ? 'true' : 'false'}
                  disabled={cloud.syncStatus === 'syncing'}
                  onClick={() => void pushActiveCloudProject()}
                  title={
                    cloud.syncStatus === 'syncing'
                      ? tr('正在同步到云端…', 'Syncing to cloud…')
                      : hasUnpushedChanges
                        ? tr(
                            `有本地未推送变更 · 点击手动同步到云端（当前基线 v${cloud.activeCloudRevision ?? 1}）`,
                            `Unpushed local changes · Click to push to cloud (base v${cloud.activeCloudRevision ?? 1})`,
                          )
                        : tr(
                            `已与云端同步（v${cloud.activeCloudRevision ?? 1}）· 点击手动同步`,
                            `Synced with cloud (v${cloud.activeCloudRevision ?? 1}) · Click to push`,
                          )
                  }
                  aria-label={tr('手动同步到云端', 'Push changes to cloud')}
                  className={`relative inline-flex h-7 w-7 items-center justify-center rounded-lg transition disabled:opacity-45 ${iconBtnClass}`}
                >
                  <RefreshCw
                    className={`h-3.5 w-3.5 ${cloud.syncStatus === 'syncing' ? 'animate-spin text-sky-400' : ''}`}
                  />
                  {cloud.syncStatus !== 'syncing' && (
                    <span
                      data-testid="cloud-sync-dot"
                      className={`absolute right-1 top-1 h-1.5 w-1.5 rounded-full ${
                        cloud.syncStatus === 'error'
                          ? 'bg-rose-400'
                          : hasUnpushedChanges
                            ? 'bg-amber-400'
                            : 'bg-emerald-400'
                      }`}
                    />
                  )}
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
            <button
              type="button"
              data-testid="cloud-open-revisions-btn"
              onClick={() => {
                if (cloud.revisionPanelOpen) {
                  closeCloudRevisionsPanel();
                } else {
                  void openCloudRevisionsPanel();
                }
              }}
              title={
                isViewerOnly
                  ? tr('云端历史版本（只读）', 'Cloud Revisions (Read-Only)')
                  : tr('云端历史版本与回滚', 'Cloud Revisions & Rollback')
              }
              aria-label={
                isViewerOnly
                  ? tr('云端历史版本（只读）', 'Cloud Revisions (Read-Only)')
                  : tr('云端历史版本与回滚', 'Cloud Revisions & Rollback')
              }
              className={`inline-flex h-7 w-7 items-center justify-center rounded-lg transition ${
                cloud.revisionPanelOpen ? 'bg-indigo-500/20 text-indigo-400' : iconBtnClass
              }`}
            >
              <History className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              data-testid="cloud-open-comments-btn"
              onClick={() => {
                if (cloud.commentsPanelOpen) {
                  closeCloudCommentsPanel();
                } else {
                  void openCloudCommentsPanel();
                }
              }}
              title={
                openCommentCount > 0
                  ? tr(`架构评审评论（${openCommentCount} 条待处理）`, `Review Comments (${openCommentCount} open)`)
                  : tr('架构评审评论', 'Review Comments')
              }
              aria-label={tr('架构评审评论', 'Review Comments')}
              className={`relative inline-flex h-7 w-7 items-center justify-center rounded-lg transition ${
                cloud.commentsPanelOpen ? 'bg-sky-500/20 text-sky-400' : iconBtnClass
              }`}
            >
              <MessageSquare className="h-3.5 w-3.5" />
              {openCommentCount > 0 && (
                <span
                  data-testid="cloud-comments-open-dot"
                  className="absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-sky-400"
                />
              )}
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
      title={tr('上传当前项目到云端', 'Upload current project to cloud')}
      aria-label={tr('上传当前项目到云端', 'Upload current project to cloud')}
      style={overlayPosStyle}
      className={`fixed z-40 inline-flex h-8 w-8 items-center justify-center rounded-xl border shadow-lg backdrop-blur-xl transition hover:border-sky-400/50 disabled:opacity-45 ${surfaceClass}`}
    >
      <CloudUpload className="h-4 w-4 text-sky-400" />
    </button>
  );
}
