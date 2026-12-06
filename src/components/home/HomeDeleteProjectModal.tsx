import { AlertTriangle, Trash2 } from 'lucide-react';
import { useI18n } from '../../utils/i18n';
import type { ProjectEntry } from '../../utils/projectRegistry';

interface HomeDeleteProjectModalProps {
  project: ProjectEntry | null;
  isDark: boolean;
  borderSubtle: string;
  mutedText: string;
  onCancel: () => void;
  onConfirm: (target: ProjectEntry) => void;
}

export function HomeDeleteProjectModal({
  project,
  isDark,
  borderSubtle,
  mutedText,
  onCancel,
  onConfirm,
}: HomeDeleteProjectModalProps) {
  const { tr } = useI18n();
  if (project === null) return null;

  return (
    <div
      data-testid="delete-project-confirm-modal"
      role="dialog"
      aria-modal="true"
      aria-labelledby="delete-project-confirm-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm"
      onClick={onCancel}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className={`w-full max-w-md overflow-hidden rounded-2xl border shadow-2xl ${
          isDark
            ? 'border-slate-700/90 bg-[#0F172A] text-slate-100'
            : 'border-slate-200 bg-white text-slate-900'
        }`}
      >
        <div className="flex items-start gap-3 px-5 py-4">
          <div
            className={`mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${
              project.kind === 'sandbox'
                ? 'bg-rose-500/15 text-rose-400'
                : 'bg-amber-500/15 text-amber-400'
            }`}
          >
            <AlertTriangle className="h-4.5 w-4.5" />
          </div>
          <div className="min-w-0 flex-1">
            <h3
              id="delete-project-confirm-title"
              className="text-sm font-semibold leading-snug"
            >
              {project.kind === 'local'
                ? tr(`移出项目「${project.name}」？`, `Remove "${project.name}" from list?`)
                : tr(`永久删除沙盒项目「${project.name}」？`, `Permanently delete sandbox "${project.name}"?`)}
            </h3>
            <p className={`mt-1.5 text-xs leading-relaxed ${mutedText}`}>
              {project.kind === 'local'
                ? tr(
                    '仅会从最近项目列表中移除该快捷入口，不会删除本地磁盘上的 .arch/ 架构文件，后续可随时重新打开目录。',
                    'Only removes this shortcut from your recent list. Disk .arch/ files remain untouched and can be re-opened anytime.',
                  )
                : tr(
                    '此操作会永久清除浏览器沙盒中保存的全部模型、视图与草稿数据，且无法撤销。',
                    'This permanently clears all models, views, and drafts stored in browser localStorage and cannot be undone.',
                  )}
            </p>
          </div>
        </div>

        <div className={`flex items-center justify-end gap-2 border-t px-5 py-3 ${borderSubtle}`}>
          <button
            type="button"
            data-testid="delete-project-cancel-btn"
            onClick={onCancel}
            className={`rounded-xl px-3.5 py-1.5 text-xs ${mutedText} hover:bg-white/[0.06]`}
          >
            {tr('取消', 'Cancel')}
          </button>
          <button
            type="button"
            data-testid="delete-project-confirm-btn"
            onClick={() => onConfirm(project)}
            className={`inline-flex items-center gap-1.5 rounded-xl px-4 py-1.5 text-xs font-semibold text-white shadow-sm transition hover:brightness-110 ${
              project.kind === 'sandbox'
                ? 'bg-rose-600 hover:bg-rose-500'
                : 'bg-amber-600 hover:bg-amber-500'
            }`}
          >
            <Trash2 className="h-3.5 w-3.5" />
            <span>
              {project.kind === 'local'
                ? tr('确认移出列表', 'Remove from List')
                : tr('确认永久删除', 'Delete Permanently')}
            </span>
          </button>
        </div>
      </div>
    </div>
  );
}
