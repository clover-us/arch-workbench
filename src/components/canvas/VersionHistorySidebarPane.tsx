import { useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  GitBranch,
  GitCompareArrows,
  Loader2,
  RefreshCw,
  RotateCcw,
  Save,
} from 'lucide-react';
import { useWorkspaceStore } from '../../store/useWorkspaceStore';

function formatShortTime(iso: string): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return iso;
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return '刚刚';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前`;
  const d = new Date(ts);
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const min = String(d.getMinutes()).padStart(2, '0');
  return `${mm}-${dd} ${hh}:${min}`;
}

/**
 * 左侧导航栏（264px 浮层面板）内的「版本与快照」子面板：
 * 支持保存架构版本（Git .arch/ 隔离提交 / 本地快照）、历史时间线、画布 Diff 对比与安全回退。
 */
export function VersionHistorySidebarPane() {
  const versionHistory = useWorkspaceStore((s) => s.versionHistory);
  const visualDiff = useWorkspaceStore((s) => s.visualDiff);
  const fileStatuses = useWorkspaceStore((s) => s.fileStatuses);
  const validationReport = useWorkspaceStore((s) => s.validationReport);
  const gitBranch = useWorkspaceStore((s) => s.gitBranch);
  const theme = useWorkspaceStore((s) => s.theme);
  const refreshVersionHistory = useWorkspaceStore((s) => s.refreshVersionHistory);
  const saveArchitectureVersion = useWorkspaceStore((s) => s.saveArchitectureVersion);
  const compareWithVersion = useWorkspaceStore((s) => s.compareWithVersion);
  const rollbackToVersion = useWorkspaceStore((s) => s.rollbackToVersion);

  const [message, setMessage] = useState('');
  const [confirmRollbackId, setConfirmRollbackId] = useState<string | null>(null);

  const isDark = theme === 'dark';
  const dirtyCount = fileStatuses.filter((f) => f.dirty).length;
  const hasHardErrors = validationReport.hasHardErrors;

  const borderClass = isDark ? 'border-slate-800/90' : 'border-slate-200';
  const mutedText = isDark ? 'text-slate-400' : 'text-slate-500';
  const inputClass = isDark
    ? 'border-slate-700/90 bg-slate-900/90 text-slate-100 placeholder:text-slate-500 focus:border-sky-500'
    : 'border-slate-300 bg-slate-50 text-slate-800 placeholder:text-slate-400 focus:border-sky-500';

  const handleSave = async (): Promise<void> => {
    const res = await saveArchitectureVersion(message);
    if (res.ok) {
      setMessage('');
      setConfirmRollbackId(null);
    }
  };

  const handleConfirmRollback = async (versionId: string): Promise<void> => {
    const res = await rollbackToVersion(versionId);
    if (res.ok) {
      setConfirmRollbackId(null);
    }
  };

  return (
    <div data-testid="left-nav-versions-pane" className="flex h-full flex-col gap-2.5">
      {/* 后端模式与刷新行 */}
      <div className={`flex items-center justify-between border-b pb-2 ${borderClass}`}>
        <span
          className={`inline-flex max-w-[188px] items-center gap-1 truncate rounded px-1.5 py-0.5 font-mono text-[10px] ${
            versionHistory.backend === 'git'
              ? 'bg-emerald-500/15 text-emerald-400'
              : 'bg-sky-500/15 text-sky-400'
          }`}
          title={
            versionHistory.backend === 'git'
              ? 'Git 模式：仅提交 .arch/ 架构目录，绝不夹带业务代码、绝不自动推送'
              : '本地快照模式：保存不可变架构快照，支持随时画布对比与安全回退'
          }
        >
          {versionHistory.backend === 'git' && <GitBranch className="h-2.5 w-2.5 shrink-0" />}
          <span className="truncate">
            {versionHistory.backend === 'git' ? `Git · ${gitBranch ?? 'HEAD'}` : '本地快照'}
          </span>
        </span>

        <button
          type="button"
          onClick={() => void refreshVersionHistory()}
          disabled={versionHistory.loading || versionHistory.busy}
          className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-mono text-[10px] transition disabled:opacity-40 ${
            isDark
              ? 'text-slate-400 hover:bg-slate-800 hover:text-slate-200'
              : 'text-slate-500 hover:bg-slate-200/80 hover:text-slate-800'
          }`}
          title="刷新版本历史"
        >
          <RefreshCw className={`h-3 w-3 ${versionHistory.loading ? 'animate-spin' : ''}`} />
          <span>刷新</span>
        </button>
      </div>

      {/* 保存当前版本表单 */}
      <div className={`space-y-2 border-b pb-2.5 ${borderClass}`}>
        <div className="flex items-center justify-between text-[10.5px]">
          <span className="font-medium">保存新版本</span>
          <span
            className={`font-mono text-[9.5px] ${
              hasHardErrors
                ? 'text-rose-400'
                : dirtyCount > 0
                  ? 'text-amber-400'
                  : 'text-emerald-400'
            }`}
          >
            {hasHardErrors
              ? `${validationReport.errors.length} 硬错误`
              : dirtyCount > 0
                ? `${dirtyCount} 处待保存`
                : '无未提交改动'}
          </span>
        </div>

        <input
          type="text"
          value={message}
          onChange={(e) => setMessage(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !versionHistory.busy && !hasHardErrors) {
              e.preventDefault();
              void handleSave();
            }
          }}
          placeholder="输入版本说明，如：新增风控服务"
          disabled={versionHistory.busy}
          className={`w-full rounded-lg border px-2.5 py-1.5 text-[11px] outline-none transition ${inputClass}`}
        />

        <button
          type="button"
          data-testid="version-save-btn"
          onClick={() => void handleSave()}
          disabled={versionHistory.busy || hasHardErrors || message.trim() === ''}
          className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-sky-500 px-2.5 py-1.5 text-[11px] font-semibold text-slate-950 transition hover:bg-sky-400 disabled:cursor-not-allowed disabled:opacity-40"
        >
          {versionHistory.busy ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <Save className="h-3.5 w-3.5" />
          )}
          <span>
            {versionHistory.backend === 'git' ? '保存架构版本 (Commit .arch/)' : '保存架构快照'}
          </span>
        </button>

        <p className={`text-[9.5px] leading-relaxed ${mutedText}`}>
          {versionHistory.backend === 'git'
            ? '仅提交 .arch/ 架构目录，绝不夹带业务代码、绝不自动推送。'
            : '编辑实时落盘；点击保存将当前状态固化为命名快照。'}
        </p>

        {versionHistory.error !== null && (
          <div className="flex items-start gap-1.5 rounded-lg border border-rose-500/35 bg-rose-500/10 px-2 py-1.5 text-[10.5px] text-rose-400">
            <AlertCircle className="mt-0.5 h-3 w-3 shrink-0" />
            <span className="leading-snug">{versionHistory.error}</span>
          </div>
        )}

        {versionHistory.notice !== null && versionHistory.error === null && (
          <div className="flex items-start gap-1.5 rounded-lg border border-emerald-500/35 bg-emerald-500/10 px-2 py-1.5 text-[10.5px] text-emerald-400">
            <CheckCircle2 className="mt-0.5 h-3 w-3 shrink-0" />
            <span className="leading-snug">{versionHistory.notice}</span>
          </div>
        )}
      </div>

      {/* 历史时间线列表 */}
      <div className="flex items-center justify-between">
        <span className={`font-mono text-[9.5px] uppercase tracking-wider ${mutedText}`}>
          历史版本 ({versionHistory.entries.length})
        </span>
        <span className={`text-[9.5px] ${mutedText}`}>支持画布 Diff 与回退</span>
      </div>

      <div className="scroll-stable min-h-0 flex-1 space-y-1.5 overflow-y-auto">
        {versionHistory.loading && versionHistory.entries.length === 0 ? (
          <div className={`flex items-center justify-center gap-1.5 py-6 text-[11px] ${mutedText}`}>
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
            <span>读取版本历史...</span>
          </div>
        ) : versionHistory.entries.length === 0 ? (
          <div
            className={`rounded-lg border border-dashed px-2.5 py-5 text-center text-[10.5px] leading-relaxed ${borderClass} ${mutedText}`}
          >
            尚无已保存版本。请在上方输入说明并点击「保存」。
          </div>
        ) : (
          versionHistory.entries.map((entry, idx) => {
            const isComparing = visualDiff.active && visualDiff.baseRef === entry.id;
            const isConfirming = confirmRollbackId === entry.id;
            return (
              <div
                key={entry.id}
                className={`rounded-lg border px-2.5 py-2 transition ${
                  isComparing
                    ? 'border-sky-500/50 bg-sky-500/10'
                    : isDark
                      ? 'border-slate-800 bg-slate-900/55 hover:border-slate-700'
                      : 'border-slate-200 bg-slate-50/75 hover:border-slate-300'
                }`}
              >
                <div className="flex items-center gap-1">
                  <span
                    className={`rounded px-1.5 py-0.5 font-mono text-[9.5px] font-semibold ${
                      isDark ? 'bg-slate-800 text-sky-300' : 'bg-sky-100 text-sky-700'
                    }`}
                  >
                    {entry.shortLabel}
                  </span>
                  {idx === 0 && (
                    <span className="rounded bg-emerald-500/15 px-1 py-0.5 font-mono text-[9px] font-semibold text-emerald-400">
                      最新
                    </span>
                  )}
                  {isComparing && (
                    <span className="rounded bg-sky-500/20 px-1 py-0.5 font-mono text-[9px] font-semibold text-sky-400">
                      对比中
                    </span>
                  )}
                  <span className={`ml-auto shrink-0 font-mono text-[9.5px] ${mutedText}`}>
                    {formatShortTime(entry.timestamp)}
                  </span>
                </div>

                <div
                  className="mt-1 truncate text-[11px] font-medium"
                  title={`${entry.message} (${entry.author})`}
                >
                  {entry.message}
                </div>

                <div className="mt-1.5 flex items-center justify-end gap-1">
                  {isConfirming ? (
                    <>
                      <span className="mr-auto text-[9.5px] text-amber-400">确认回退？</span>
                      <button
                        type="button"
                        onClick={() => setConfirmRollbackId(null)}
                        disabled={versionHistory.busy}
                        className={`rounded border px-1.5 py-0.5 text-[10px] ${borderClass} ${mutedText}`}
                      >
                        取消
                      </button>
                      <button
                        type="button"
                        data-testid={`version-confirm-rollback-${entry.shortLabel}`}
                        onClick={() => void handleConfirmRollback(entry.id)}
                        disabled={versionHistory.busy}
                        className="rounded bg-amber-500 px-1.5 py-0.5 text-[10px] font-semibold text-slate-950 hover:bg-amber-400 disabled:opacity-40"
                      >
                        确认
                      </button>
                    </>
                  ) : (
                    <>
                      <button
                        type="button"
                        data-testid={`version-compare-${entry.shortLabel}`}
                        onClick={() => void compareWithVersion(entry.id)}
                        disabled={versionHistory.busy}
                        className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] transition ${
                          isComparing
                            ? 'border-sky-500/40 bg-sky-500/15 text-sky-400'
                            : `${borderClass} ${
                                isDark
                                  ? 'text-slate-300 hover:bg-slate-800'
                                  : 'text-slate-700 hover:bg-slate-200/70'
                              }`
                        }`}
                        title="在画布上以绿/黄/红虚线对比当前与此版本"
                      >
                        <GitCompareArrows className="h-2.5 w-2.5" />
                        <span>对比</span>
                      </button>
                      <button
                        type="button"
                        data-testid={`version-rollback-${entry.shortLabel}`}
                        onClick={() => setConfirmRollbackId(entry.id)}
                        disabled={versionHistory.busy}
                        className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] transition ${borderClass} ${
                          isDark
                            ? 'text-amber-300 hover:border-amber-500/40 hover:bg-amber-500/15'
                            : 'text-amber-700 hover:border-amber-400 hover:bg-amber-50'
                        }`}
                        title="安全恢复 .arch/ 到此版本（不改动业务代码）"
                      >
                        <RotateCcw className="h-2.5 w-2.5" />
                        <span>回退</span>
                      </button>
                    </>
                  )}
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
