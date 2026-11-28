import { useEffect, useState } from 'react';
import { AlertTriangle, FolderPlus, ShieldAlert, X } from 'lucide-react';
import { useWorkspaceStore } from '../../store/useWorkspaceStore';

export function WorkspaceOpenPromptModal() {
  const prompt = useWorkspaceStore((s) => s.workspaceOpenPrompt);
  const theme = useWorkspaceStore((s) => s.theme);
  const dismissWorkspaceOpenPrompt = useWorkspaceStore((s) => s.dismissWorkspaceOpenPrompt);
  const confirmInitPendingWorkspace = useWorkspaceStore((s) => s.confirmInitPendingWorkspace);
  const [initializing, setInitializing] = useState(false);

  useEffect(() => {
    if (prompt === null) return;
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && !initializing) {
        e.preventDefault();
        dismissWorkspaceOpenPrompt();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [dismissWorkspaceOpenPrompt, initializing, prompt]);

  if (prompt === null) return null;

  const isDark = theme === 'dark';
  const isMissing = prompt.kind === 'missing_arch';

  const modalClass = isDark
    ? 'border-white/[0.1] bg-[#11111B] text-slate-100 shadow-2xl shadow-black/80'
    : 'border-slate-200 bg-white text-slate-900 shadow-2xl shadow-slate-900/15';
  const borderClass = isDark ? 'border-white/[0.08]' : 'border-slate-200';
  const mutedText = isDark ? 'text-slate-400' : 'text-slate-500';
  const pathBoxClass = isDark
    ? 'border-white/[0.08] bg-[#090910] text-slate-300'
    : 'border-slate-200 bg-slate-50 text-slate-700';

  const handleConfirmInit = async (): Promise<void> => {
    setInitializing(true);
    try {
      await confirmInitPendingWorkspace();
    } finally {
      setInitializing(false);
    }
  };

  return (
    <div
      data-testid="workspace-open-prompt-modal"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 px-4 backdrop-blur-sm"
      onPointerDown={(e) => {
        if (e.target === e.currentTarget && !initializing) {
          dismissWorkspaceOpenPrompt();
        }
      }}
    >
      <div className={`w-full max-w-lg overflow-hidden rounded-2xl border font-sans ${modalClass}`}>
        <div className={`flex items-center justify-between border-b px-5 py-4 ${borderClass}`}>
          <div className="flex items-center gap-2.5">
            {isMissing ? (
              <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-amber-500/15 text-amber-400">
                <AlertTriangle className="h-4 w-4" />
              </div>
            ) : (
              <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-rose-500/15 text-rose-400">
                <ShieldAlert className="h-4 w-4" />
              </div>
            )}
            <div>
              <h2 className="text-sm font-semibold leading-tight">
                {isMissing ? '未找到 .arch/ 架构工作区' : '打开本地工作区失败'}
              </h2>
              <p className={`mt-0.5 text-[11px] leading-tight ${mutedText}`}>
                {isMissing
                  ? '为防止误操作，研构不会静默写入空白模板覆盖你的目录'
                  : '原目录文件未做任何改写，请检查目录权限或 YAML 语法'}
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={initializing}
            onClick={dismissWorkspaceOpenPrompt}
            className={`rounded-lg p-1.5 opacity-60 transition hover:opacity-100 disabled:opacity-30 ${
              isDark ? 'hover:bg-white/[0.08]' : 'hover:bg-slate-100'
            }`}
            title="关闭 (Esc)"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-3 px-5 py-4 text-xs">
          <div>
            <div className={`mb-1 text-[11px] font-medium ${mutedText}`}>所选目录</div>
            <div className={`break-all rounded-xl border px-3 py-2 font-mono text-[11px] ${pathBoxClass}`}>
              {prompt.rootDir}
            </div>
          </div>

          {isMissing ? (
            <p className={`leading-relaxed ${mutedText}`}>
              该目录下尚未包含 <code className="font-mono text-sky-400">.arch/</code> 目录。
              如果你打算打开已有的架构模型，请取消并选择包含 <code className="font-mono">.arch/</code> 的仓库根目录（或直接选中 <code className="font-mono">.arch</code> 目录本身）；
              如果是首次为该仓库建立架构工作区，可点击下方按钮初始化标准 v0.2 骨架。
            </p>
          ) : (
            <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2.5 font-mono text-[11px] leading-relaxed text-rose-300">
              {prompt.detail}
            </div>
          )}
        </div>

        <div className={`flex items-center justify-end gap-2 border-t px-5 py-3.5 ${borderClass}`}>
          <button
            type="button"
            disabled={initializing}
            onClick={dismissWorkspaceOpenPrompt}
            className={`rounded-xl border px-3.5 py-1.5 text-xs font-medium transition disabled:opacity-40 ${borderClass} ${
              isDark
                ? 'bg-white/[0.04] text-slate-200 hover:bg-white/[0.08]'
                : 'bg-white text-slate-700 hover:bg-slate-100'
            }`}
          >
            {isMissing ? '取消' : '我知道了'}
          </button>
          {isMissing && (
            <button
              type="button"
              disabled={initializing}
              onClick={() => void handleConfirmInit()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-violet-600 to-sky-500 px-4 py-1.5 text-xs font-semibold text-white shadow-sm transition hover:brightness-110 disabled:opacity-50"
            >
              <FolderPlus className="h-3.5 w-3.5" />
              <span>{initializing ? '正在初始化…' : '初始化新 .arch/ 工作区'}</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
