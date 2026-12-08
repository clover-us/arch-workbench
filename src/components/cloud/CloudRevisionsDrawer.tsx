import { useState } from 'react';
import { GitCompare, History, RefreshCw, RotateCcw, X } from 'lucide-react';
import { useWorkspaceStore } from '../../store/useWorkspaceStore';
import { useI18n } from '../../utils/i18n';

export function CloudRevisionsDrawer() {
  const cloud = useWorkspaceStore((s) => s.cloud);
  const zenMode = useWorkspaceStore((s) => s.zenMode);
  const theme = useWorkspaceStore((s) => s.theme);
  const visualDiffActive = useWorkspaceStore((s) => s.visualDiff.active);
  const closeCloudRevisionsPanel = useWorkspaceStore((s) => s.closeCloudRevisionsPanel);
  const loadActiveCloudRevisions = useWorkspaceStore((s) => s.loadActiveCloudRevisions);
  const compareCloudRevisionVisualDiff = useWorkspaceStore(
    (s) => s.compareCloudRevisionVisualDiff,
  );
  const rollbackActiveCloudProject = useWorkspaceStore((s) => s.rollbackActiveCloudProject);
  const { tr } = useI18n();

  const [confirmRev, setConfirmRev] = useState<number | null>(null);
  const [busyRev, setBusyRev] = useState<number | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);

  if (!cloud.revisionPanelOpen || zenMode || cloud.activeCloudProjectId === null) {
    return null;
  }

  const isDark = theme === 'dark';
  const borderClass = isDark ? 'border-white/[0.1]' : 'border-slate-200';
  const mutedText = isDark ? 'text-slate-400' : 'text-slate-500';
  const canWrite = cloud.activeProjectRole !== 'viewer';

  const handleDiff = async (rev: number) => {
    setBusyRev(rev);
    setLocalError(null);
    try {
      await compareCloudRevisionVisualDiff(rev);
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyRev(null);
    }
  };

  const handleConfirmRollback = async (rev: number) => {
    setBusyRev(rev);
    setLocalError(null);
    try {
      await rollbackActiveCloudProject(rev);
      setConfirmRev(null);
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyRev(null);
    }
  };

  return (
    <aside
      data-testid="cloud-revisions-drawer"
      className={`fixed right-3 z-40 flex w-[348px] flex-col overflow-hidden rounded-2xl border shadow-2xl backdrop-blur-md transition-[top] duration-150 ${
        visualDiffActive ? 'top-[122px] max-h-[calc(100vh-178px)]' : 'top-[54px] max-h-[calc(100vh-110px)]'
      } ${
        isDark
          ? 'border-white/[0.12] bg-[#0f1624]/95 text-slate-100'
          : 'border-slate-200 bg-white/95 text-slate-900'
      }`}
    >
      {/* Header */}
      <div className={`flex items-center justify-between border-b px-4 py-3 ${borderClass}`}>
        <div className="flex items-center gap-2">
          <History className="h-4 w-4 text-indigo-400" />
          <span className="text-[13px] font-semibold">
            {tr('云端历史版本', 'Cloud Revisions')}
          </span>
          <span className="rounded bg-indigo-500/15 px-1.5 py-0.5 font-mono text-[10.5px] text-indigo-400">
            v{cloud.activeCloudRevision ?? 1}
          </span>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => void loadActiveCloudRevisions()}
            title={tr('刷新版本列表', 'Refresh revisions')}
            className={`rounded-lg p-1.5 transition-colors ${mutedText} hover:text-indigo-400`}
          >
            <RefreshCw className={`h-3.5 w-3.5 ${cloud.loadingRevisions ? 'animate-spin' : ''}`} />
          </button>
          <button
            type="button"
            data-testid="cloud-revisions-close-btn"
            onClick={closeCloudRevisionsPanel}
            aria-label={tr('关闭', 'Close')}
            className={`rounded-lg p-1.5 transition-colors ${mutedText} hover:text-slate-200`}
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {localError !== null && (
        <div className="mx-3 mt-2.5 rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 py-1.5 text-[11.5px] text-rose-400">
          {localError}
        </div>
      )}

      {/* Timeline list */}
      <div className="flex-1 space-y-2 overflow-y-auto p-3">
        {cloud.loadingRevisions && cloud.revisions.length === 0 ? (
          <div className={`py-8 text-center text-[12px] ${mutedText}`}>
            {tr('正在加载云端历史版本...', 'Loading cloud revisions...')}
          </div>
        ) : cloud.revisions.length === 0 ? (
          <div className={`py-8 text-center text-[12px] ${mutedText}`}>
            {tr('暂无历史记录', 'No revisions yet')}
          </div>
        ) : (
          cloud.revisions.map((rev) => {
            const isCurrent = rev.revision === cloud.activeCloudRevision;
            const isConfirming = confirmRev === rev.revision;
            const isBusy = busyRev === rev.revision;
            return (
              <div
                key={rev.id}
                data-testid={`cloud-rev-item-${rev.revision}`}
                className={`rounded-xl border p-3 transition-colors ${
                  isCurrent
                    ? 'border-indigo-500/40 bg-indigo-500/[0.08]'
                    : isDark
                      ? 'border-white/[0.08] bg-white/[0.02]'
                      : 'border-slate-200 bg-slate-50/70'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <span className="rounded bg-indigo-500/15 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-indigo-400">
                      v{rev.revision}
                    </span>
                    {isCurrent && (
                      <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-medium text-emerald-400">
                        {tr('当前版本', 'Current')}
                      </span>
                    )}
                  </div>
                  <span className={`text-[10.5px] ${mutedText}`}>
                    {new Date(rev.createdAt).toLocaleString()}
                  </span>
                </div>

                <div className="mt-1.5 text-[12px] leading-snug">
                  {rev.message || tr('架构快照提交', 'Architecture snapshot')}
                </div>
                <div className={`mt-1 text-[10.5px] ${mutedText}`}>
                  {rev.authorName}
                </div>

                {/* Actions */}
                <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    data-testid={`cloud-rev-diff-${rev.revision}`}
                    disabled={isBusy}
                    onClick={() => void handleDiff(rev.revision)}
                    className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-medium transition-colors disabled:opacity-40 ${
                      isDark
                        ? 'border-white/[0.12] bg-white/[0.04] hover:bg-white/[0.1]'
                        : 'border-slate-300 bg-white hover:bg-slate-100'
                    }`}
                  >
                    <GitCompare className="h-3 w-3 text-indigo-400" />
                    {tr('画布 Diff 对比', 'Visual Diff')}
                  </button>

                  {!isCurrent && canWrite && !isConfirming && (
                    <button
                      type="button"
                      data-testid={`cloud-rev-rollback-${rev.revision}`}
                      disabled={isBusy}
                      onClick={() => setConfirmRev(rev.revision)}
                      className="inline-flex items-center gap-1 rounded-lg border border-amber-500/30 bg-amber-500/10 px-2 py-1 text-[11px] font-medium text-amber-400 hover:bg-amber-500/20 disabled:opacity-40"
                    >
                      <RotateCcw className="h-3 w-3" />
                      {tr('回滚到此版本', 'Rollback')}
                    </button>
                  )}
                </div>

                {isConfirming && (
                  <div className="mt-2 rounded-lg border border-amber-500/30 bg-amber-500/10 p-2 text-[11px]">
                    <div className="text-amber-300">
                      {tr(
                        `将以 v${rev.revision} 内容创建新版本 v${(cloud.activeCloudRevision ?? rev.revision) + 1}（保留完整历史），确认回滚？`,
                        `Create new rev v${(cloud.activeCloudRevision ?? rev.revision) + 1} from v${rev.revision} (non-destructive)?`,
                      )}
                    </div>
                    <div className="mt-1.5 flex items-center gap-1.5">
                      <button
                        type="button"
                        data-testid={`cloud-rev-rollback-confirm-${rev.revision}`}
                        disabled={isBusy}
                        onClick={() => void handleConfirmRollback(rev.revision)}
                        className="rounded-md bg-amber-500 px-2 py-0.5 text-[11px] font-medium text-slate-950 hover:bg-amber-400 disabled:opacity-40"
                      >
                        {tr('确认回滚', 'Confirm')}
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmRev(null)}
                        className={`rounded-md px-2 py-0.5 text-[11px] ${mutedText} hover:text-white`}
                      >
                        {tr('取消', 'Cancel')}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </aside>
  );
}
