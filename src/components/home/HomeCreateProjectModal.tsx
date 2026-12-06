import {
  Boxes,
  Check,
  Database,
  HardDrive,
  Layers,
  LayoutTemplate,
  Plus,
  Workflow,
  X,
} from 'lucide-react';
import {
  BLANK_CANVAS_OPTIONS,
  type ProjectTemplateId,
  type ProjectTemplateMeta,
} from '../../core/schema/projectTemplates';
import type { ViewKind } from '../../core/schema/types';
import { useI18n } from '../../utils/i18n';
import { joinWorkspacePreviewPath } from '../../utils/workspacePaths';

interface HomeCreateProjectModalProps {
  open: boolean;
  isDark: boolean;
  isDesktop: boolean;
  createMode: 'blank' | 'template';
  newName: string;
  newDesc: string;
  newTemplate: ProjectTemplateId;
  selectedCanvasKinds: ViewKind[];
  newStorageMode: 'local' | 'sandbox';
  localTargetMode: 'default_workspace' | 'pick_directory';
  effectiveWorkspaceRoot: string;
  nonBlankTemplates: readonly ProjectTemplateMeta[];
  creating: boolean;
  borderSubtle: string;
  mutedText: string;
  inputSurface: string;
  onNameChange: (v: string) => void;
  onDescChange: (v: string) => void;
  onTemplateChange: (tpl: ProjectTemplateId) => void;
  onToggleCanvasKind: (kind: ViewKind) => void;
  onSelectAllCanvasKinds: () => void;
  onStorageModeChange: (mode: 'local' | 'sandbox') => void;
  onLocalTargetModeChange: (mode: 'default_workspace' | 'pick_directory') => void;
  onOpenWorkspaceSettings: () => void;
  onSubmit: () => void;
  onClose: () => void;
}

export function HomeCreateProjectModal({
  open,
  isDark,
  isDesktop,
  createMode,
  newName,
  newDesc,
  newTemplate,
  selectedCanvasKinds,
  newStorageMode,
  localTargetMode,
  effectiveWorkspaceRoot,
  nonBlankTemplates,
  creating,
  borderSubtle,
  mutedText,
  inputSurface,
  onNameChange,
  onDescChange,
  onTemplateChange,
  onToggleCanvasKind,
  onSelectAllCanvasKinds,
  onStorageModeChange,
  onLocalTargetModeChange,
  onOpenWorkspaceSettings,
  onSubmit,
  onClose,
}: HomeCreateProjectModalProps) {
  const { tr } = useI18n();
  if (!open) return null;

  return (
    <div
      data-testid="create-project-modal"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 px-4 backdrop-blur-sm"
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <div
        className={`w-full max-w-lg overflow-hidden rounded-2xl border shadow-2xl ${
          isDark
            ? 'border-white/[0.1] bg-[#131624] text-slate-100'
            : 'border-slate-200 bg-white text-slate-900'
        }`}
      >
        <div className={`flex items-center justify-between border-b px-5 py-3.5 ${borderSubtle}`}>
          <div className="flex items-center gap-2">
            {createMode === 'blank' ? (
              <Plus className="h-4 w-4 text-sky-400" />
            ) : (
              <LayoutTemplate className="h-4 w-4 text-indigo-400" />
            )}
            <span className="text-sm font-semibold">
              {createMode === 'blank'
                ? tr('新建空白项目', 'New Blank Project')
                : tr('从架构模板新建', 'New Project from Template')}
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 opacity-60 hover:bg-white/[0.08] hover:opacity-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-4 p-5 text-xs">
          <div>
            <label className={`mb-1 block text-[11px] font-medium ${mutedText}`}>
              {tr('项目名称', 'Project Name')}
            </label>
            <input
              type="text"
              value={newName}
              onChange={(e) => onNameChange(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') onSubmit();
              }}
              autoFocus
              placeholder={tr('例如：微服务网关与 RPC 架构', 'e.g. Microservices Gateway & RPC')}
              className={`h-9 w-full rounded-xl border px-3 text-xs outline-none ${inputSurface}`}
            />
          </div>

          <div>
            <label className={`mb-1 block text-[11px] font-medium ${mutedText}`}>
              {tr('项目说明（可选）', 'Description (optional)')}
            </label>
            <input
              type="text"
              value={newDesc}
              onChange={(e) => onDescChange(e.target.value)}
              placeholder={tr('简要记录系统边界或团队归属', 'System boundary or owning team')}
              className={`h-9 w-full rounded-xl border px-3 text-xs outline-none ${inputSurface}`}
            />
          </div>

          {createMode === 'blank' ? (
            <div>
              <div className="mb-1.5 flex items-center justify-between">
                <label className={`text-[11px] font-medium ${mutedText}`}>
                  {tr('初始画布类型（单选 / 多选）', 'Initial View Types (single / multi-select)')}
                </label>
                <div className="flex items-center gap-2">
                  <span className={`font-mono text-[10.5px] tabular-nums ${mutedText}`}>
                    {tr(
                      `已选 ${selectedCanvasKinds.length} / ${BLANK_CANVAS_OPTIONS.length}`,
                      `${selectedCanvasKinds.length} / ${BLANK_CANVAS_OPTIONS.length} selected`,
                    )}
                  </span>
                  {selectedCanvasKinds.length < BLANK_CANVAS_OPTIONS.length && (
                    <button
                      type="button"
                      onClick={onSelectAllCanvasKinds}
                      className="text-[10.5px] font-medium text-sky-400 transition hover:text-sky-300"
                    >
                      {tr('全选', 'Select All')}
                    </button>
                  )}
                </div>
              </div>
              <div className="space-y-2" data-testid="blank-canvas-kind-picker">
                {BLANK_CANVAS_OPTIONS.map((opt) => {
                  const selected = selectedCanvasKinds.includes(opt.kind);
                  const isOnlySelected = selected && selectedCanvasKinds.length === 1;
                  const accentClasses =
                    opt.kind === 'architecture'
                      ? selected
                        ? isDark
                          ? 'border-sky-500/60 bg-sky-500/15 text-sky-200'
                          : 'border-sky-500/60 bg-sky-50 text-sky-900'
                        : `${borderSubtle} ${isDark ? 'hover:bg-white/[0.04]' : 'hover:bg-slate-50'}`
                      : opt.kind === 'er'
                        ? selected
                          ? isDark
                            ? 'border-amber-500/60 bg-amber-500/15 text-amber-200'
                            : 'border-amber-500/60 bg-amber-50 text-amber-900'
                          : `${borderSubtle} ${isDark ? 'hover:bg-white/[0.04]' : 'hover:bg-slate-50'}`
                        : selected
                          ? isDark
                            ? 'border-violet-500/60 bg-violet-500/15 text-violet-200'
                            : 'border-violet-500/60 bg-violet-50 text-violet-900'
                          : `${borderSubtle} ${isDark ? 'hover:bg-white/[0.04]' : 'hover:bg-slate-50'}`;

                  const iconBadgeClasses =
                    opt.kind === 'architecture'
                      ? isDark
                        ? 'border-sky-400/25 bg-sky-500/15 text-sky-300'
                        : 'border-sky-200 bg-sky-100/80 text-sky-600'
                      : opt.kind === 'er'
                        ? isDark
                          ? 'border-amber-400/25 bg-amber-500/15 text-amber-300'
                          : 'border-amber-200 bg-amber-100/80 text-amber-600'
                        : isDark
                          ? 'border-violet-400/25 bg-violet-500/15 text-violet-300'
                          : 'border-violet-200 bg-violet-100/80 text-violet-600';

                  const checkBoxClasses = selected
                    ? opt.kind === 'architecture'
                      ? 'border-sky-400 bg-sky-500 text-white'
                      : opt.kind === 'er'
                        ? 'border-amber-400 bg-amber-500 text-white'
                        : 'border-violet-400 bg-violet-500 text-white'
                    : isDark
                      ? 'border-white/20 bg-transparent text-transparent'
                      : 'border-slate-300 bg-white text-transparent';

                  return (
                    <button
                      key={opt.kind}
                      type="button"
                      data-testid={`canvas-kind-option-${opt.kind}`}
                      aria-pressed={selected}
                      onClick={() => onToggleCanvasKind(opt.kind)}
                      title={
                        isOnlySelected
                          ? tr('至少需保留 1 种初始画布类型', 'At least 1 initial view type is required')
                          : undefined
                      }
                      className={`flex w-full items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 text-left transition ${accentClasses}`}
                    >
                      <div className="flex min-w-0 items-center gap-3">
                        <div
                          className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border ${iconBadgeClasses}`}
                        >
                          {opt.kind === 'architecture' ? (
                            <Layers className="h-4 w-4" />
                          ) : opt.kind === 'er' ? (
                            <Database className="h-4 w-4" />
                          ) : (
                            <Workflow className="h-4 w-4" />
                          )}
                        </div>
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="font-semibold">
                              {opt.kind === 'architecture'
                                ? tr(opt.name, 'System Architecture')
                                : opt.kind === 'er'
                                  ? tr(opt.name, 'Data Model / ER')
                                  : tr(opt.name, 'Sequence Flow')}
                            </span>
                            <span className="font-mono text-[10px] opacity-65">
                              {opt.badge}
                            </span>
                          </div>
                          <div className={`mt-0.5 truncate text-[11px] ${mutedText}`}>
                            {opt.kind === 'architecture'
                              ? tr(opt.description, 'C4 services, gateways, queues, caches & boundaries')
                              : opt.kind === 'er'
                                ? tr(opt.description, 'Relational tables, cache keyspaces & event schemas')
                                : tr(opt.description, 'Lifeline sequence interactions & critical user flows')}
                          </div>
                        </div>
                      </div>
                      <span
                        className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border transition ${checkBoxClasses}`}
                      >
                        <Check className="h-3 w-3 stroke-[2.5]" />
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          ) : (
            <div>
              <label className={`mb-1.5 block text-[11px] font-medium ${mutedText}`}>
                {tr('初始架构模板', 'Starter Architecture Template')}
              </label>
              <div className="space-y-1.5">
                {nonBlankTemplates.map((tpl) => {
                  const selected = newTemplate === tpl.id;
                  return (
                    <button
                      key={tpl.id}
                      type="button"
                      onClick={() => onTemplateChange(tpl.id)}
                      className={`flex w-full items-center justify-between rounded-xl border px-3 py-2.5 text-left transition ${
                        selected
                          ? 'border-indigo-500/60 bg-indigo-500/15 text-indigo-300'
                          : `${borderSubtle} hover:bg-white/[0.04]`
                      }`}
                    >
                      <div className="min-w-0 pr-3">
                        <div className="font-medium">
                          {tpl.id === 'commerce_microservices'
                            ? tr(tpl.name, 'Commerce Microservices + ER Model')
                            : tpl.id === 'saas_multi_tenant'
                              ? tr(tpl.name, 'Multi-Tenant SaaS Platform Architecture')
                              : tr(tpl.name, 'Blank Architecture Canvas')}
                        </div>
                        <div className={`mt-0.5 truncate text-[11px] ${mutedText}`}>
                          {tpl.id === 'commerce_microservices'
                            ? tr(
                                `${tpl.previewStats} · ${tpl.description}`,
                                '9 entities · 2 views · 3 flows · API Gateway, Order/Inventory/Payment services, Kafka, PostgreSQL ER & core flows.',
                              )
                            : tpl.id === 'saas_multi_tenant'
                              ? tr(
                                  `${tpl.previewStats} · ${tpl.description}`,
                                  '9 entities · 2 views · 1 flow · Edge Gateway, Auth, Tenant Hub, Billing, Redis & multi-tenant ER schema.',
                                )
                              : tr(
                                  `${tpl.previewStats} · ${tpl.description}`,
                                  '1 entity · 1 view · Minimal starter canvas with one service node; press Tab to branch downstream.',
                                )}
                        </div>
                      </div>
                      <span className="shrink-0 font-mono text-[10px] opacity-75">
                        {tpl.badge}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          <div>
            <label className={`mb-1.5 block text-[11px] font-medium ${mutedText}`}>
              {tr('存储方式', 'Storage Mode')}
            </label>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                disabled={!isDesktop}
                onClick={() => onStorageModeChange('local')}
                className={`flex flex-col items-start rounded-xl border p-3 text-left transition disabled:cursor-not-allowed disabled:opacity-40 ${
                  newStorageMode === 'local'
                    ? 'border-emerald-500/60 bg-emerald-500/15'
                    : `${borderSubtle} hover:bg-white/[0.04]`
                }`}
              >
                <div className="flex items-center gap-1.5 font-semibold text-emerald-400">
                  <HardDrive className="h-3.5 w-3.5" />
                  <span>{tr('本地磁盘目录 (.arch/)', 'Local Disk Folder (.arch/)')}</span>
                </div>
                <span className={`mt-1 text-[10.5px] ${mutedText}`}>
                  {isDesktop
                    ? tr('落盘 Git 友好 YAML（支持默认工作空间或指定代码仓）', 'Git-friendly YAML in default workspace or any repo')
                    : tr('仅桌面端可用（当前为浏览器模式）', 'Desktop only (browser preview active)')}
                </span>
              </button>

              <button
                type="button"
                onClick={() => onStorageModeChange('sandbox')}
                className={`flex flex-col items-start rounded-xl border p-3 text-left transition ${
                  newStorageMode === 'sandbox'
                    ? 'border-sky-500/60 bg-sky-500/15'
                    : `${borderSubtle} hover:bg-white/[0.04]`
                }`}
              >
                <div className="flex items-center gap-1.5 font-semibold text-sky-400">
                  <Boxes className="h-3.5 w-3.5" />
                  <span>{tr('工作台沙盒项目', 'Workbench Sandbox')}</span>
                </div>
                <span className={`mt-1 text-[10.5px] ${mutedText}`}>
                  {tr('即开即画，自动保存在本地浏览器存储中', 'Instant modeling persisted in local browser storage')}
                </span>
              </button>
            </div>

            {isDesktop && newStorageMode === 'local' && (
              <div
                className={`mt-2.5 rounded-xl border p-3 ${borderSubtle} ${
                  isDark ? 'bg-white/[0.02]' : 'bg-slate-50/80'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="inline-flex items-center gap-1 rounded-lg border border-white/[0.08] p-0.5 text-[11px]">
                    <button
                      type="button"
                      onClick={() => onLocalTargetModeChange('default_workspace')}
                      className={`rounded-md px-2.5 py-1 font-medium transition ${
                        localTargetMode === 'default_workspace'
                          ? 'bg-emerald-500/20 text-emerald-300'
                          : `${mutedText} hover:text-slate-200`
                      }`}
                    >
                      {tr('默认工作空间（推荐）', 'Default Workspace (Recommended)')}
                    </button>
                    <button
                      type="button"
                      onClick={() => onLocalTargetModeChange('pick_directory')}
                      className={`rounded-md px-2.5 py-1 font-medium transition ${
                        localTargetMode === 'pick_directory'
                          ? 'bg-violet-500/20 text-violet-300'
                          : `${mutedText} hover:text-slate-200`
                      }`}
                    >
                      {tr('手动指定代码仓目录…', 'Pick Repo Folder…')}
                    </button>
                  </div>
                  <button
                    type="button"
                    onClick={onOpenWorkspaceSettings}
                    className="text-[11px] font-medium text-sky-400 hover:underline"
                  >
                    {tr('更改默认目录', 'Change Root')}
                  </button>
                </div>
                <div className={`mt-2 font-mono text-[10.5px] leading-relaxed ${mutedText}`}>
                  {localTargetMode === 'default_workspace' && effectiveWorkspaceRoot !== '' ? (
                    <span className="break-all">
                      {tr('将自动创建至：', 'Will create at: ')}
                      <span className="text-emerald-400">
                        {joinWorkspacePreviewPath(
                          effectiveWorkspaceRoot,
                          newName.trim() || tr('未命名架构项目', 'untitled-arch'),
                        )}
                      </span>
                    </span>
                  ) : (
                    <span>
                      {tr(
                        '点击下方按钮后弹出系统目录选择器，适合挂载已有业务代码仓库。',
                        'Opens folder picker on submit — ideal for existing code repositories.',
                      )}
                    </span>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>

        <div className={`flex items-center justify-end gap-2 border-t px-5 py-3 ${borderSubtle}`}>
          <button
            type="button"
            onClick={onClose}
            className={`rounded-xl px-3.5 py-1.5 text-xs ${mutedText} hover:bg-white/[0.06]`}
          >
            {tr('取消', 'Cancel')}
          </button>
          <button
            type="button"
            disabled={creating || newName.trim() === ''}
            onClick={onSubmit}
            className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-indigo-500 to-sky-500 px-4 py-1.5 text-xs font-semibold text-white shadow-sm transition hover:brightness-110 disabled:opacity-50"
          >
            <span>
              {creating
                ? tr('创建中…', 'Creating…')
                : newStorageMode === 'local'
                  ? localTargetMode === 'default_workspace' && effectiveWorkspaceRoot !== ''
                    ? tr('在工作空间中创建', 'Create in Workspace')
                    : tr('选择目录并创建', 'Pick Folder & Create')
                  : tr('创建并进入画布', 'Create & Open Canvas')}
            </span>
          </button>
        </div>
      </div>
    </div>
  );
}
