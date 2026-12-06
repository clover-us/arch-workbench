import { useEffect, useState } from 'react';
import { FileText, GitCompare, History, RotateCcw } from 'lucide-react';
import { useWorkspaceStore } from '../../store/useWorkspaceStore';
import { useI18n } from '../../utils/i18n';

export function YamlDiffTab() {
  const fileStatuses = useWorkspaceStore((s) => s.fileStatuses);
  const theme = useWorkspaceStore((s) => s.theme);
  const resetVfsBaseline = useWorkspaceStore((s) => s.resetVfsBaseline);
  const flushPersistNow = useWorkspaceStore((s) => s.flushPersistNow);
  const openVersionHistory = useWorkspaceStore((s) => s.openVersionHistory);
  const { tr } = useI18n();

  const [selectedPath, setSelectedPath] = useState<string>('model/entities.yaml');
  const [viewMode, setViewMode] = useState<'full' | 'diff'>('full');

  useEffect(() => {
    void flushPersistNow();
  }, [flushPersistNow]);

  const activeFile =
    fileStatuses.find((f) => f.path === selectedPath) ?? fileStatuses[0];

  const isDark = theme === 'dark';
  const borderClass = isDark ? 'border-[#1F2937]' : 'border-slate-200';
  const codeBg = isDark ? 'bg-[#0B0F17]' : 'bg-slate-50';
  const mutedText = isDark ? 'text-slate-400' : 'text-slate-500';

  const dirtyCount = fileStatuses.filter((f) => f.dirty).length;

  return (
    <div className="flex h-full w-full overflow-hidden">
      {/* 左侧 .arch/ 虚拟文件树 */}
      <div className={`flex w-60 shrink-0 flex-col border-r ${borderClass}`}>
        <div className={`flex items-center justify-between border-b px-3 py-1.5 font-mono text-[10px] uppercase tracking-wider ${borderClass} ${mutedText}`}>
          <span>.arch/ ({fileStatuses.length})</span>
          <span className={dirtyCount > 0 ? 'text-amber-400' : 'text-emerald-400'}>
            {dirtyCount > 0 ? `${dirtyCount} Dirty` : 'All Clean'}
          </span>
        </div>
        <div className="scroll-stable flex-1 overflow-y-auto py-1.5 pl-2 pr-0 font-mono text-[11px]">
          {fileStatuses.map((file) => {
            const isSelected = file.path === activeFile?.path;
            return (
              <button
                key={file.path}
                type="button"
                onClick={() => setSelectedPath(file.path)}
                className={`mb-0.5 flex w-full items-center justify-between rounded px-2 py-1 text-left transition ${
                  isSelected
                    ? 'bg-sky-500/15 text-sky-400 font-medium'
                    : isDark
                      ? 'text-slate-300 hover:bg-slate-800/80'
                      : 'text-slate-700 hover:bg-slate-200/70'
                }`}
              >
                <span className="truncate">{file.path}</span>
                <span
                  className={`ml-2 shrink-0 rounded px-1 text-[9.5px] font-semibold ${
                    file.dirty
                      ? 'bg-amber-500/20 text-amber-400'
                      : 'text-emerald-500/70'
                  }`}
                >
                  {file.dirty ? 'M' : 'Clean'}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* 右侧 YAML / 行级 Diff 视图 */}
      <div className="flex min-w-0 flex-1 flex-col">
        <div className={`flex items-center justify-between border-b px-3 py-1.5 font-mono text-[11px] ${borderClass}`}>
          <div className="flex items-center gap-2">
            <span className="font-semibold">{activeFile?.path ?? '-'}</span>
            {activeFile?.dirty && (
              <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] text-amber-400">
                Modified
              </span>
            )}
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setViewMode('full')}
              className={`flex items-center gap-1 rounded px-2 py-0.5 text-[10px] ${
                viewMode === 'full'
                  ? 'bg-sky-500/20 text-sky-400'
                  : `${mutedText} hover:bg-slate-500/15`
              }`}
            >
              <FileText className="h-3 w-3" />
              <span>{tr('完整文件', 'Full File')}</span>
            </button>
            <button
              type="button"
              onClick={() => setViewMode('diff')}
              className={`flex items-center gap-1 rounded px-2 py-0.5 text-[10px] ${
                viewMode === 'diff'
                  ? 'bg-sky-500/20 text-sky-400'
                  : `${mutedText} hover:bg-slate-500/15`
              }`}
            >
              <GitCompare className="h-3 w-3" />
              <span>{tr('行级 Diff', 'Line Diff')}</span>
            </button>

            <button
              type="button"
              onClick={() => void openVersionHistory()}
              className="ml-1 flex items-center gap-1 rounded border border-sky-500/40 bg-sky-500/15 px-2 py-0.5 text-[10px] font-medium text-sky-400 transition hover:bg-sky-500/25"
              title={tr(
                '打开架构版本管理：保存新版本 / 查看历史 / 画布对比 / 回退版本',
                'Open Version History: save version / browse history / visual diff / rollback',
              )}
            >
              <History className="h-3 w-3" />
              <span>{tr('保存/版本', 'Save / Versions')}</span>
            </button>

            <button
              type="button"
              onClick={() => void resetVfsBaseline()}
              disabled={dirtyCount === 0}
              className={`flex items-center gap-1 rounded border px-2 py-0.5 text-[10px] transition disabled:opacity-35 ${borderClass} hover:bg-slate-500/15`}
              title={tr(
                '将当前虚拟文件树设为新的对比基线（清零 Dirty 标记）',
                'Set current virtual files as the new diff baseline (clears Dirty markers)',
              )}
            >
              <RotateCcw className="h-3 w-3" />
              <span>{tr('重置基线', 'Reset Baseline')}</span>
            </button>
          </div>
        </div>

        <div className={`scroll-stable flex-1 overflow-auto py-3 pl-3 pr-1 font-mono text-[11px] leading-relaxed ${codeBg}`}>
          {activeFile === undefined ? (
            <div className={mutedText}>{tr('暂无文件', 'No files')}</div>
          ) : viewMode === 'full' ? (
            <pre className="whitespace-pre">{activeFile.currentContent}</pre>
          ) : !activeFile.dirty ? (
            <div className={mutedText}>
              {tr(
                '该文件与基线完全一致（0 行变更 · Clean）。',
                'This file matches the baseline (0 line changes · Clean).',
              )}
            </div>
          ) : (
            <div className="space-y-0.5">
              {activeFile.diff.map((d, idx) => {
                const lineClass =
                  d.type === 'add'
                    ? 'bg-emerald-500/15 text-emerald-400'
                    : d.type === 'remove'
                      ? 'bg-rose-500/15 text-rose-400'
                      : mutedText;
                const prefix = d.type === 'add' ? '+' : d.type === 'remove' ? '-' : ' ';
                return (
                  <div key={idx} className={`whitespace-pre px-2 ${lineClass}`}>
                    {prefix} {d.line}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
