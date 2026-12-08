import { useMemo, useState } from 'react';
import {
  CheckCircle2,
  CircleDot,
  MessageSquare,
  RefreshCw,
  Reply,
  Send,
  Target,
  Trash2,
  X,
} from 'lucide-react';
import type {
  CloudCommentTargetType,
  CloudReviewComment,
} from '../../core/storage/cloudContract';
import { useWorkspaceStore } from '../../store/useWorkspaceStore';
import { useI18n } from '../../utils/i18n';

export function CloudCommentsDrawer() {
  const cloud = useWorkspaceStore((s) => s.cloud);
  const workspace = useWorkspaceStore((s) => s.workspace);
  const activeViewId = useWorkspaceStore((s) => s.activeViewId);
  const selectedEntityId = useWorkspaceStore((s) => s.selectedEntityId);
  const selectedEdgeId = useWorkspaceStore((s) => s.selectedEdgeId);
  const zenMode = useWorkspaceStore((s) => s.zenMode);
  const theme = useWorkspaceStore((s) => s.theme);
  const visualDiffActive = useWorkspaceStore((s) => s.visualDiff.active);
  const closeCloudCommentsPanel = useWorkspaceStore((s) => s.closeCloudCommentsPanel);
  const loadActiveCloudComments = useWorkspaceStore((s) => s.loadActiveCloudComments);
  const createCloudComment = useWorkspaceStore((s) => s.createCloudComment);
  const toggleCloudCommentStatus = useWorkspaceStore((s) => s.toggleCloudCommentStatus);
  const deleteCloudComment = useWorkspaceStore((s) => s.deleteCloudComment);
  const selectEntity = useWorkspaceStore((s) => s.selectEntity);
  const selectEdge = useWorkspaceStore((s) => s.selectEdge);
  const setActiveView = useWorkspaceStore((s) => s.setActiveView);
  const { tr } = useI18n();

  const [statusFilter, setStatusFilter] = useState<'all' | 'open' | 'resolved'>('all');
  const [onlySelectedTarget, setOnlySelectedTarget] = useState(false);
  const [attachToSelection, setAttachToSelection] = useState(true);
  const [replyTo, setReplyTo] = useState<CloudReviewComment | null>(null);
  const [draft, setDraft] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  const activeTarget = useMemo<{
    targetType: CloudCommentTargetType;
    targetId: string;
    targetLabel: string;
  }>(() => {
    if (attachToSelection && selectedEntityId !== null) {
      const ent = workspace.model.entities[selectedEntityId];
      return {
        targetType: 'entity',
        targetId: selectedEntityId,
        targetLabel: ent?.name ?? selectedEntityId,
      };
    }
    if (attachToSelection && selectedEdgeId !== null) {
      const rel = workspace.model.relations[selectedEdgeId];
      return {
        targetType: 'relation',
        targetId: selectedEdgeId,
        targetLabel: rel?.protocol ?? selectedEdgeId,
      };
    }
    const view = workspace.views[activeViewId];
    return {
      targetType: 'view',
      targetId: activeViewId,
      targetLabel: view?.name ?? activeViewId,
    };
  }, [activeViewId, attachToSelection, selectedEdgeId, selectedEntityId, workspace]);

  const { roots, repliesByParent, openCount } = useMemo(() => {
    const replies = new Map<string, CloudReviewComment[]>();
    const rootList: CloudReviewComment[] = [];
    let open = 0;
    for (const c of cloud.comments) {
      if (c.parentCommentId === null) {
        if (c.status === 'open') open += 1;
        rootList.push(c);
      } else {
        const list = replies.get(c.parentCommentId) ?? [];
        list.push(c);
        replies.set(c.parentCommentId, list);
      }
    }
    const filtered = rootList.filter((c) => {
      if (statusFilter !== 'all' && c.status !== statusFilter) return false;
      if (onlySelectedTarget) {
        if (selectedEntityId !== null) {
          return c.targetType === 'entity' && c.targetId === selectedEntityId;
        }
        if (selectedEdgeId !== null) {
          return c.targetType === 'relation' && c.targetId === selectedEdgeId;
        }
      }
      return true;
    });
    return { roots: filtered, repliesByParent: replies, openCount: open };
  }, [cloud.comments, onlySelectedTarget, selectedEdgeId, selectedEntityId, statusFilter]);

  if (!cloud.commentsPanelOpen || zenMode || cloud.activeCloudProjectId === null) {
    return null;
  }

  const isDark = theme === 'dark';
  const borderClass = isDark ? 'border-white/[0.1]' : 'border-slate-200';
  const mutedText = isDark ? 'text-slate-400' : 'text-slate-500';
  const inputClass = isDark
    ? 'border-white/[0.1] bg-white/[0.04] text-slate-100 placeholder:text-slate-500'
    : 'border-slate-300 bg-white text-slate-900 placeholder:text-slate-400';

  const jumpToTarget = (c: CloudReviewComment) => {
    if (c.targetType === 'entity') {
      selectEntity(c.targetId, { openInspector: false });
    } else if (c.targetType === 'relation') {
      selectEdge(c.targetId, { openInspector: false });
    } else if (c.targetType === 'view' && workspace.views[c.targetId] !== undefined) {
      setActiveView(c.targetId);
    }
  };

  const handleSubmit = async () => {
    const trimmed = draft.trim();
    if (trimmed === '') return;
    setSubmitting(true);
    setLocalError(null);
    try {
      const target =
        replyTo !== null
          ? {
              targetType: replyTo.targetType,
              targetId: replyTo.targetId,
              ...(replyTo.targetLabel !== undefined ? { targetLabel: replyTo.targetLabel } : {}),
            }
          : activeTarget;
      await createCloudComment({
        ...target,
        parentCommentId: replyTo !== null ? replyTo.id : null,
        body: trimmed,
      });
      setDraft('');
      setReplyTo(null);
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  const canResolve = (c: CloudReviewComment): boolean =>
    c.authorUserId === cloud.user?.id ||
    cloud.activeProjectRole === 'editor' ||
    cloud.activeProjectRole === 'owner';

  const canDelete = (c: CloudReviewComment): boolean =>
    c.authorUserId === cloud.user?.id || cloud.activeProjectRole === 'owner';

  return (
    <aside
      data-testid="cloud-comments-drawer"
      className={`fixed right-3 z-40 flex w-[364px] flex-col overflow-hidden rounded-2xl border shadow-2xl backdrop-blur-md transition-[top] duration-150 ${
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
          <MessageSquare className="h-4 w-4 text-sky-400" />
          <span className="text-[13px] font-semibold">
            {tr('架构评审评论', 'Review Comments')}
          </span>
          {openCount > 0 && (
            <span className="rounded-full bg-sky-500/15 px-1.5 py-0.5 text-[10.5px] font-medium text-sky-400">
              {openCount} {tr('待处理', 'open')}
            </span>
          )}
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => void loadActiveCloudComments()}
            title={tr('刷新评论', 'Refresh comments')}
            className={`rounded-lg p-1.5 transition-colors ${mutedText} hover:text-sky-400`}
          >
            <RefreshCw className={`h-3.5 w-3.5 ${cloud.loadingComments ? 'animate-spin' : ''}`} />
          </button>
          <button
            type="button"
            data-testid="cloud-comments-close-btn"
            onClick={closeCloudCommentsPanel}
            aria-label={tr('关闭', 'Close')}
            className={`rounded-lg p-1.5 transition-colors ${mutedText} hover:text-slate-200`}
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Filter bar */}
      <div className={`flex items-center justify-between gap-2 border-b px-3 py-2 ${borderClass}`}>
        <div className="flex items-center gap-1">
          {(['all', 'open', 'resolved'] as const).map((tab) => (
            <button
              key={tab}
              type="button"
              onClick={() => setStatusFilter(tab)}
              className={`rounded-md px-2 py-0.5 text-[11px] font-medium transition-colors ${
                statusFilter === tab
                  ? 'bg-sky-500/20 text-sky-400'
                  : `${mutedText} hover:bg-white/[0.06]`
              }`}
            >
              {tab === 'all'
                ? tr('全部', 'All')
                : tab === 'open'
                  ? tr('未解决', 'Open')
                  : tr('已解决', 'Resolved')}
            </button>
          ))}
        </div>
        {(selectedEntityId !== null || selectedEdgeId !== null) && (
          <label className={`flex cursor-pointer items-center gap-1 text-[11px] ${mutedText}`}>
            <input
              type="checkbox"
              checked={onlySelectedTarget}
              onChange={(e) => setOnlySelectedTarget(e.target.checked)}
              className="rounded border-slate-500"
            />
            {tr('仅当前选中', 'Selected only')}
          </label>
        )}
      </div>

      {localError !== null && (
        <div className="mx-3 mt-2 rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 py-1.5 text-[11.5px] text-rose-400">
          {localError}
        </div>
      )}

      {/* Threads list */}
      <div className="flex-1 space-y-2.5 overflow-y-auto p-3">
        {cloud.loadingComments && cloud.comments.length === 0 ? (
          <div className={`py-8 text-center text-[12px] ${mutedText}`}>
            {tr('正在加载评审评论...', 'Loading comments...')}
          </div>
        ) : roots.length === 0 ? (
          <div className={`py-8 text-center text-[12px] ${mutedText}`}>
            {tr('暂无匹配评论，选中任意节点即可发起架构评审讨论。', 'No matching comments. Select any node or post below.')}
          </div>
        ) : (
          roots.map((root) => {
            const childReplies = repliesByParent.get(root.id) ?? [];
            const isResolved = root.status === 'resolved';
            return (
              <div
                key={root.id}
                data-testid={`cloud-comment-card-${root.id}`}
                className={`rounded-xl border p-3 transition-colors ${
                  isResolved
                    ? isDark
                      ? 'border-emerald-500/20 bg-emerald-500/[0.04] opacity-75'
                      : 'border-emerald-200 bg-emerald-50/50 opacity-80'
                    : isDark
                      ? 'border-white/[0.08] bg-white/[0.025]'
                      : 'border-slate-200 bg-slate-50/70'
                }`}
              >
                {/* Target chip + status */}
                <div className="flex items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => jumpToTarget(root)}
                    title={tr('定位到画布对象', 'Focus on canvas target')}
                    className="inline-flex max-w-[200px] items-center gap-1 truncate rounded-md bg-indigo-500/15 px-1.5 py-0.5 text-[10.5px] font-medium text-indigo-400 hover:bg-indigo-500/25"
                  >
                    <Target className="h-3 w-3 shrink-0" />
                    <span className="truncate">{root.targetLabel || root.targetId}</span>
                  </button>
                  <span
                    className={`inline-flex items-center gap-1 text-[10.5px] font-medium ${
                      isResolved ? 'text-emerald-400' : 'text-amber-400'
                    }`}
                  >
                    {isResolved ? (
                      <CheckCircle2 className="h-3 w-3" />
                    ) : (
                      <CircleDot className="h-3 w-3" />
                    )}
                    {isResolved ? tr('已解决', 'Resolved') : tr('待处理', 'Open')}
                  </span>
                </div>

                {/* Author + body */}
                <div className="mt-1.5 flex items-baseline justify-between gap-2">
                  <span className="text-[11.5px] font-semibold">{root.authorName}</span>
                  <span className={`text-[10px] ${mutedText}`}>
                    {new Date(root.createdAt).toLocaleString()}
                  </span>
                </div>
                <p className="mt-1 whitespace-pre-wrap text-[12px] leading-relaxed">{root.body}</p>

                {/* Actions */}
                <div className="mt-2 flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setReplyTo(root)}
                    className={`inline-flex items-center gap-1 text-[11px] ${mutedText} hover:text-sky-400`}
                  >
                    <Reply className="h-3 w-3" />
                    {tr('回复', 'Reply')}
                  </button>
                  {canResolve(root) && (
                    <button
                      type="button"
                      data-testid={`cloud-comment-resolve-${root.id}`}
                      onClick={() =>
                        void toggleCloudCommentStatus(root.id, isResolved ? 'open' : 'resolved')
                      }
                      className={`inline-flex items-center gap-1 text-[11px] ${
                        isResolved
                          ? 'text-amber-400 hover:text-amber-300'
                          : 'text-emerald-400 hover:text-emerald-300'
                      }`}
                    >
                      <CheckCircle2 className="h-3 w-3" />
                      {isResolved ? tr('重新打开', 'Reopen') : tr('标记已解决', 'Resolve')}
                    </button>
                  )}
                  {canDelete(root) && (
                    <button
                      type="button"
                      data-testid={`cloud-comment-delete-${root.id}`}
                      onClick={() => void deleteCloudComment(root.id)}
                      title={tr('删除评论', 'Delete comment')}
                      className="ml-auto rounded p-0.5 text-slate-400 hover:text-rose-400"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  )}
                </div>

                {/* Replies */}
                {childReplies.length > 0 && (
                  <div className={`mt-2.5 space-y-2 border-l-2 pl-2.5 ${borderClass}`}>
                    {childReplies.map((rep) => (
                      <div key={rep.id} className="text-[11.5px]">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold">{rep.authorName}</span>
                          <div className="flex items-center gap-1">
                            <span className={`text-[10px] ${mutedText}`}>
                              {new Date(rep.createdAt).toLocaleTimeString()}
                            </span>
                            {canDelete(rep) && (
                              <button
                                type="button"
                                onClick={() => void deleteCloudComment(rep.id)}
                                className="text-slate-400 hover:text-rose-400"
                              >
                                <Trash2 className="h-3 w-3" />
                              </button>
                            )}
                          </div>
                        </div>
                        <p className="mt-0.5 whitespace-pre-wrap leading-relaxed opacity-90">
                          {rep.body}
                        </p>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      {/* Composer */}
      <div className={`border-t p-3 ${borderClass}`}>
        {replyTo !== null ? (
          <div className="mb-1.5 flex items-center justify-between rounded-md bg-sky-500/10 px-2 py-1 text-[11px] text-sky-400">
            <span className="truncate">
              {tr('回复', 'Replying to')} {replyTo.authorName}
            </span>
            <button
              type="button"
              onClick={() => setReplyTo(null)}
              className="ml-2 hover:text-white"
            >
              <X className="h-3 w-3" />
            </button>
          </div>
        ) : (
          <div className="mb-1.5 flex items-center justify-between text-[11px]">
            <span className={`flex items-center gap-1 truncate ${mutedText}`}>
              <Target className="h-3 w-3 text-indigo-400" />
              {tr('锚定目标：', 'Target: ')}
              <strong className="truncate font-medium text-indigo-400">
                {activeTarget.targetLabel}
              </strong>
            </span>
            {(selectedEntityId !== null || selectedEdgeId !== null) && (
              <button
                type="button"
                onClick={() => setAttachToSelection((v) => !v)}
                className="shrink-0 text-[10.5px] text-sky-400 hover:underline"
              >
                {attachToSelection ? tr('改为当前视图', 'Switch to view') : tr('绑定选中项', 'Use selection')}
              </button>
            )}
          </div>
        )}

        <div className="flex gap-1.5">
          <textarea
            data-testid="cloud-comment-input"
            rows={2}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                e.preventDefault();
                void handleSubmit();
              }
            }}
            placeholder={tr('输入评审意见（Ctrl+Enter 发送）...', 'Add a review comment (Ctrl+Enter)...')}
            className={`min-w-0 flex-1 resize-none rounded-lg border px-2.5 py-1.5 text-[12px] outline-none focus:border-sky-500 ${inputClass}`}
          />
          <button
            type="button"
            data-testid="cloud-comment-submit-btn"
            disabled={submitting || draft.trim() === ''}
            onClick={() => void handleSubmit()}
            title={tr('发送评论', 'Post comment')}
            className="flex shrink-0 items-center justify-center rounded-lg bg-sky-600 px-3 text-white hover:bg-sky-500 disabled:opacity-40"
          >
            <Send className="h-4 w-4" />
          </button>
        </div>
      </div>
    </aside>
  );
}
