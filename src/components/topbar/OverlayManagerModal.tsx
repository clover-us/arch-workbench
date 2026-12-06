import { useEffect, useMemo, useState } from 'react';
import { Eye, Layers, Plus, Trash2, X } from 'lucide-react';
import { ID_PATTERN } from '../../core/schema/constants';
import type { EntityOverlayPatch, EnvironmentOverlay } from '../../core/schema/types';
import { useWorkspaceStore } from '../../store/useWorkspaceStore';
import { isImeComposing } from '../../utils/ime';
import { useI18n } from '../../utils/i18n';

function parseSpecPairs(raw: string): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {};
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed === '') continue;
    const colonIdx = trimmed.indexOf(':');
    if (colonIdx <= 0) continue;
    const k = trimmed.slice(0, colonIdx).trim();
    const vRaw = trimmed.slice(colonIdx + 1).trim();
    if (k === '' || vRaw === '') continue;
    if (vRaw === 'true') out[k] = true;
    else if (vRaw === 'false') out[k] = false;
    else if (/^-?\d+(\.\d+)?$/.test(vRaw)) out[k] = Number(vRaw);
    else out[k] = vRaw;
  }
  return out;
}

function formatSpecPairs(spec: Record<string, string | number | boolean> | undefined): string {
  if (spec === undefined) return '';
  return Object.entries(spec)
    .map(([k, v]) => `${k}: ${String(v)}`)
    .join('\n');
}

interface OverrideDraft {
  entityId: string;
  replicas: string;
  disabled: boolean;
  techCsv: string;
  summary: string;
  specText: string;
}

function toDrafts(ov: EnvironmentOverlay | null): OverrideDraft[] {
  if (ov === null) return [];
  return Object.entries(ov.entityOverrides).map(([entityId, patch]) => ({
    entityId,
    replicas: patch.replicas !== undefined ? String(patch.replicas) : '',
    disabled: patch.disabled === true,
    techCsv: (patch.tech ?? []).join(', '),
    summary: patch.summary ?? '',
    specText: formatSpecPairs(patch.spec),
  }));
}

export function OverlayManagerModal() {
  const open = useWorkspaceStore((s) => s.overlayManagerOpen);
  if (!open) return null;
  return <OverlayManagerDialog />;
}

function OverlayManagerDialog() {
  const closeOverlayManager = useWorkspaceStore((s) => s.closeOverlayManager);
  const workspace = useWorkspaceStore((s) => s.workspace);
  const theme = useWorkspaceStore((s) => s.theme);
  const activeEnvOverlayId = useWorkspaceStore((s) => s.activeEnvOverlayId);
  const setActiveEnvOverlay = useWorkspaceStore((s) => s.setActiveEnvOverlay);
  const upsertEnvironmentOverlay = useWorkspaceStore((s) => s.upsertEnvironmentOverlay);
  const deleteEnvironmentOverlay = useWorkspaceStore((s) => s.deleteEnvironmentOverlay);
  const { t, tr } = useI18n();

  const overlays = useMemo(
    () =>
      Object.values(workspace.model.overlays ?? {}).sort((a, b) =>
        a.id.localeCompare(b.id),
      ),
    [workspace.model.overlays],
  );
  const allEntities = useMemo(
    () =>
      Object.values(workspace.model.entities).sort((a, b) =>
        a.name.localeCompare(b.name, 'zh-Hans-CN'),
      ),
    [workspace.model.entities],
  );

  const initialSelected = overlays[0] ?? null;
  const [selectedId, setSelectedId] = useState<string | '__new__'>(
    initialSelected?.id ?? '__new__',
  );
  const [id, setId] = useState(initialSelected?.id ?? 'prod');
  const [name, setName] = useState(
    initialSelected?.name ?? tr('生产环境 (Prod)', 'Production (Prod)'),
  );
  const [description, setDescription] = useState(initialSelected?.description ?? '');
  const [drafts, setDrafts] = useState<OverrideDraft[]>(() => toDrafts(initialSelected));
  const [pickEntityId, setPickEntityId] = useState<string>(allEntities[0]?.id ?? '');
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      if (isImeComposing(e)) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        closeOverlayManager();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [closeOverlayManager]);

  const loadIntoForm = (ov: EnvironmentOverlay | null): void => {
    setNotice(null);
    if (ov === null) {
      setSelectedId('__new__');
      const suggestedId =
        workspace.model.overlays?.['prod'] === undefined
          ? 'prod'
          : workspace.model.overlays?.['staging'] === undefined
            ? 'staging'
            : `env_${overlays.length + 1}`;
      setId(suggestedId);
      setName(
        suggestedId === 'prod'
          ? tr('生产环境 (Prod)', 'Production (Prod)')
          : suggestedId === 'staging'
            ? tr('预发环境 (Staging)', 'Staging')
            : tr(`自定义环境 ${overlays.length + 1}`, `Custom Env ${overlays.length + 1}`),
      );
      setDescription('');
      setDrafts([]);
      return;
    }
    setSelectedId(ov.id);
    setId(ov.id);
    setName(ov.name);
    setDescription(ov.description ?? '');
    setDrafts(toDrafts(ov));
  };

  const updateDraft = (entityId: string, patch: Partial<OverrideDraft>): void => {
    setDrafts((prev) =>
      prev.map((d) => (d.entityId === entityId ? { ...d, ...patch } : d)),
    );
  };

  const removeDraft = (entityId: string): void => {
    setDrafts((prev) => prev.filter((d) => d.entityId !== entityId));
  };

  const handleSave = (): void => {
    const cleanId = id.trim();
    if (!ID_PATTERN.test(cleanId)) {
      setNotice({
        ok: false,
        text: tr(
          '叠加层 ID 需为 snake_case（2–64 位小写字母/数字/下划线，如 prod、staging、dr_cn）。',
          'Overlay ID must be snake_case (2–64 lowercase letters, digits, or underscores, e.g. prod, staging, dr_cn).',
        ),
      });
      return;
    }
    if (name.trim() === '') {
      setNotice({
        ok: false,
        text: tr('请填写叠加层显示名称。', 'Please enter an overlay display name.'),
      });
      return;
    }

    const entityOverrides: Record<string, EntityOverlayPatch> = {};
    for (const d of drafts) {
      const patch: EntityOverlayPatch = {};
      const rep = Number.parseInt(d.replicas.trim(), 10);
      if (Number.isFinite(rep) && rep >= 0) patch.replicas = rep;
      if (d.disabled) patch.disabled = true;
      const tech = d.techCsv
        .split(/[,，]/)
        .map((s) => s.trim())
        .filter((s) => s !== '');
      if (tech.length > 0) patch.tech = tech;
      if (d.summary.trim() !== '') patch.summary = d.summary.trim();
      const spec = parseSpecPairs(d.specText);
      if (Object.keys(spec).length > 0) patch.spec = spec;
      entityOverrides[d.entityId] = patch;
    }

    const nextOverlay: EnvironmentOverlay = {
      id: cleanId,
      name: name.trim(),
      ...(description.trim() !== '' ? { description: description.trim() } : {}),
      entityOverrides,
    };

    upsertEnvironmentOverlay(nextOverlay);
    setSelectedId(cleanId);
    setNotice({
      ok: true,
      text: tr(
        `已保存环境叠加层「${nextOverlay.name}」至 model/overlays/${cleanId}.yaml。`,
        `Saved environment overlay "${nextOverlay.name}" to model/overlays/${cleanId}.yaml.`,
      ),
    });
  };

  const handleDeleteCurrent = (): void => {
    if (selectedId === '__new__') return;
    deleteEnvironmentOverlay(selectedId);
    const remaining = overlays.filter((o) => o.id !== selectedId);
    loadIntoForm(remaining[0] ?? null);
    setNotice({
      ok: true,
      text: tr(
        `已删除环境叠加层 ${selectedId}（可按 Ctrl+Z 撤销）。`,
        `Deleted environment overlay ${selectedId} (press Ctrl+Z to undo).`,
      ),
    });
  };

  const isDark = theme === 'dark';
  const borderClass = isDark ? 'border-white/[0.08]' : 'border-slate-200';
  const mutedText = isDark ? 'text-slate-400' : 'text-slate-500';
  const modalBg = isDark
    ? 'border-white/[0.1] bg-[#111320] text-slate-100'
    : 'border-slate-200 bg-white text-slate-900';
  const sidebarBg = isDark ? 'bg-[#0C0D16]' : 'bg-slate-50';
  const inputClass = `w-full rounded-xl border px-3 py-1.5 text-xs outline-none ${borderClass} ${
    isDark ? 'bg-[#090A12] text-slate-100' : 'bg-white text-slate-900'
  }`;

  const availableToAdd = allEntities.filter(
    (e) => !drafts.some((d) => d.entityId === e.id),
  );

  return (
    <div
      data-testid="overlay-manager-modal"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 px-4 backdrop-blur-sm"
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) closeOverlayManager();
      }}
    >
      <div className={`flex h-[600px] max-h-[88vh] w-full max-w-4xl overflow-hidden rounded-2xl border shadow-2xl ${modalBg}`}>
        {/* 左侧：叠加层清单 */}
        <aside className={`flex w-52 shrink-0 flex-col border-r p-3 ${borderClass} ${sidebarBg}`}>
          <div className="mb-3 flex items-center justify-between px-1">
            <span className="inline-flex items-center gap-1.5 text-xs font-semibold">
              <Layers className="h-3.5 w-3.5 text-violet-400" />
              <span>{tr('环境叠加层', 'Overlays')}</span>
            </span>
            <button
              type="button"
              data-testid="overlay-new-btn"
              onClick={() => loadIntoForm(null)}
              className="inline-flex items-center gap-0.5 rounded-lg border border-violet-500/40 bg-violet-500/15 px-2 py-0.5 text-[10.5px] font-medium text-violet-300 hover:bg-violet-500/25"
            >
              <Plus className="h-3 w-3" />
              <span>{tr('新建', 'New')}</span>
            </button>
          </div>

          <div className="scroll-stable flex-1 space-y-1 overflow-y-auto text-xs">
            {overlays.length === 0 ? (
              <div className={`rounded-xl border border-dashed p-3 text-center text-[11px] ${borderClass} ${mutedText}`}>
                {tr(
                  '暂无叠加层，填写右侧表单即可创建 prod / staging 覆写',
                  'No overlays yet. Fill out the form to create prod / staging overrides.',
                )}
              </div>
            ) : (
              overlays.map((ov) => {
                const active = selectedId === ov.id;
                const previewing = activeEnvOverlayId === ov.id;
                return (
                  <button
                    key={ov.id}
                    type="button"
                    onClick={() => loadIntoForm(ov)}
                    className={`flex w-full flex-col rounded-xl px-2.5 py-2 text-left transition ${
                      active
                        ? isDark
                          ? 'bg-violet-500/18 text-violet-200 ring-1 ring-violet-500/35'
                          : 'bg-white text-violet-700 shadow-sm ring-1 ring-slate-200'
                        : `${mutedText} ${isDark ? 'hover:bg-white/[0.04]' : 'hover:bg-slate-200/60'}`
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span className="truncate font-medium">{ov.name}</span>
                      {previewing && (
                        <span className="rounded bg-emerald-500/15 px-1 py-0.5 text-[9px] text-emerald-400">
                          {tr('预览中', 'Preview')}
                        </span>
                      )}
                    </div>
                    <span className="mt-0.5 font-mono text-[10px] opacity-70">
                      {ov.id} ·{' '}
                      {tr(
                        `${Object.keys(ov.entityOverrides).length} 覆写`,
                        `${Object.keys(ov.entityOverrides).length} overrides`,
                      )}
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </aside>

        {/* 右侧：叠加层表单与实体覆写编辑器 */}
        <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
          <div className={`flex shrink-0 items-center justify-between border-b px-5 py-3.5 ${borderClass}`}>
            <div>
              <h2 className="text-sm font-semibold">{t('overlays.title')}</h2>
              <p className={`mt-0.5 text-[11px] ${mutedText}`}>
                {tr(
                  '为不同部署环境声明副本数、技术栈或 Spec 差异（严守 Model/View 隔离，绝不改动基础实体与视图坐标）。',
                  'Declare replicas, tech stack, or spec overrides per environment (preserves Model/View isolation without touching base entities or coordinates).',
                )}
              </p>
            </div>
            <button
              type="button"
              onClick={closeOverlayManager}
              className="rounded-lg p-1 opacity-60 hover:opacity-100"
              title={tr('关闭 (Esc)', 'Close (Esc)')}
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="scroll-stable flex-1 space-y-4 overflow-y-auto p-5 text-xs">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div>
                <label className={`mb-1 block text-[11px] font-medium ${mutedText}`}>
                  {tr('环境 ID（文件名）', 'Overlay ID (filename)')}
                </label>
                <input
                  type="text"
                  value={id}
                  disabled={selectedId !== '__new__'}
                  onChange={(e) => setId(e.target.value)}
                  placeholder="prod"
                  className={`${inputClass} font-mono disabled:opacity-55`}
                />
              </div>
              <div>
                <label className={`mb-1 block text-[11px] font-medium ${mutedText}`}>
                  {tr('环境名称', 'Display Name')}
                </label>
                <input
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder={tr('生产环境 (Prod)', 'Production (Prod)')}
                  className={inputClass}
                />
              </div>
              <div>
                <label className={`mb-1 block text-[11px] font-medium ${mutedText}`}>
                  {tr('环境说明（可选）', 'Description (optional)')}
                </label>
                <input
                  type="text"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder={tr('多可用区高可用部署', 'Multi-AZ high availability deployment')}
                  className={inputClass}
                />
              </div>
            </div>

            {/* 添加实体覆写条 */}
            <div className={`rounded-2xl border p-3.5 ${borderClass}`}>
              <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold">
                  {tr(`实体差异覆写 (${drafts.length})`, `Entity Overrides (${drafts.length})`)}
                </span>
                <div className="flex items-center gap-1.5">
                  <select
                    value={availableToAdd.some((e) => e.id === pickEntityId) ? pickEntityId : (availableToAdd[0]?.id ?? '')}
                    onChange={(e) => setPickEntityId(e.target.value)}
                    disabled={availableToAdd.length === 0}
                    className={`max-w-[220px] rounded-lg border px-2 py-1 text-[11px] outline-none ${borderClass} ${
                      isDark ? 'bg-[#090A12] text-slate-100' : 'bg-white text-slate-900'
                    }`}
                  >
                    {availableToAdd.map((ent) => (
                      <option key={ent.id} value={ent.id}>
                        {ent.name} ({ent.id})
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    disabled={availableToAdd.length === 0}
                    onClick={() => {
                      const chosen = availableToAdd.some((e) => e.id === pickEntityId)
                        ? pickEntityId
                        : (availableToAdd[0]?.id ?? '');
                      if (chosen !== '') {
                        setDrafts((prev) => [
                          ...prev,
                          {
                            entityId: chosen,
                            replicas: '',
                            disabled: false,
                            techCsv: '',
                            summary: '',
                            specText: '',
                          },
                        ]);
                      }
                    }}
                    className="inline-flex items-center gap-1 rounded-lg border border-sky-500/40 bg-sky-500/15 px-2.5 py-1 text-[11px] font-medium text-sky-400 hover:bg-sky-500/25 disabled:opacity-40"
                  >
                    <Plus className="h-3 w-3" />
                    <span>{tr('添加实体覆写', 'Add Override')}</span>
                  </button>
                </div>
              </div>

              {drafts.length === 0 ? (
                <div className={`py-6 text-center text-[11px] ${mutedText}`}>
                  {tr(
                    '尚未添加实体覆写。选择上方实体即可覆盖其副本数、技术栈或 Spec 属性。',
                    'No entity overrides yet. Pick an entity above to override its replicas, tech stack, or spec.',
                  )}
                </div>
              ) : (
                <div className="space-y-3">
                  {drafts.map((d) => {
                    const ent = workspace.model.entities[d.entityId];
                    return (
                      <div
                        key={d.entityId}
                        className={`space-y-2.5 rounded-xl border p-3 ${borderClass} ${
                          isDark ? 'bg-white/[0.02]' : 'bg-slate-50/70'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <span className="font-semibold">{ent?.name ?? d.entityId}</span>
                            <code className={`font-mono text-[10px] ${mutedText}`}>
                              {d.entityId}
                            </code>
                          </div>
                          <div className="flex items-center gap-3">
                            <label className="inline-flex cursor-pointer items-center gap-1 text-[11px]">
                              <input
                                type="checkbox"
                                checked={d.disabled}
                                onChange={(e) =>
                                  updateDraft(d.entityId, { disabled: e.target.checked })
                                }
                                className="accent-rose-500"
                              />
                              <span className={mutedText}>{tr('此环境停用', 'Disabled in env')}</span>
                            </label>
                            <button
                              type="button"
                              onClick={() => removeDraft(d.entityId)}
                              className="rounded p-1 text-rose-400 opacity-70 hover:opacity-100"
                              title={tr('移除该实体覆写', 'Remove entity override')}
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>

                        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                          <div>
                            <label className={`mb-0.5 block text-[10px] ${mutedText}`}>
                              {tr('副本数 (replicas)', 'Replicas')}
                            </label>
                            <input
                              type="number"
                              min={0}
                              value={d.replicas}
                              onChange={(e) =>
                                updateDraft(d.entityId, { replicas: e.target.value })
                              }
                              placeholder={tr('例如 6', 'e.g. 6')}
                              className={`${inputClass} font-mono`}
                            />
                          </div>
                          <div className="sm:col-span-2">
                            <label className={`mb-0.5 block text-[10px] ${mutedText}`}>
                              {tr('技术栈覆写 (tech，逗号分隔)', 'Tech Stack Override (comma-separated)')}
                            </label>
                            <input
                              type="text"
                              value={d.techCsv}
                              onChange={(e) =>
                                updateDraft(d.entityId, { techCsv: e.target.value })
                              }
                              placeholder={tr('例如 PostgreSQL 16, Multi-AZ', 'e.g. PostgreSQL 16, Multi-AZ')}
                              className={inputClass}
                            />
                          </div>
                        </div>

                        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                          <div>
                            <label className={`mb-0.5 block text-[10px] ${mutedText}`}>
                              {tr('简介覆写 (summary，可选)', 'Summary Override (optional)')}
                            </label>
                            <input
                              type="text"
                              value={d.summary}
                              onChange={(e) =>
                                updateDraft(d.entityId, { summary: e.target.value })
                              }
                              placeholder={tr('留空继承基础模型简介', 'Leave blank to inherit base summary')}
                              className={inputClass}
                            />
                          </div>
                          <div>
                            <label className={`mb-0.5 block text-[10px] ${mutedText}`}>
                              {tr('Spec 键值覆写（每行 key: value）', 'Spec Key-Value Overrides (one key: value per line)')}
                            </label>
                            <textarea
                              rows={2}
                              value={d.specText}
                              onChange={(e) =>
                                updateDraft(d.entityId, { specText: e.target.value })
                              }
                              placeholder={'topology: Multi-AZ\nsla: 99.99%'}
                              className={`${inputClass} font-mono`}
                            />
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {notice !== null && (
              <div
                className={`rounded-xl border px-3 py-2 text-[11px] ${
                  notice.ok
                    ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-400'
                    : 'border-rose-500/30 bg-rose-500/10 text-rose-400'
                }`}
              >
                {notice.text}
              </div>
            )}
          </div>

          <div className={`flex flex-wrap items-center justify-between gap-2 border-t px-5 py-3 ${borderClass}`}>
            <div className="flex items-center gap-2">
              {selectedId !== '__new__' && (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      setActiveEnvOverlay(activeEnvOverlayId === selectedId ? null : selectedId);
                    }}
                    className="inline-flex items-center gap-1 rounded-xl border border-sky-500/40 bg-sky-500/15 px-3 py-1.5 text-[11px] font-medium text-sky-400 hover:bg-sky-500/25"
                  >
                    <Eye className="h-3.5 w-3.5" />
                    <span>
                      {activeEnvOverlayId === selectedId
                        ? tr('退出环境预览', 'Exit Preview')
                        : tr('在画布预览此环境', 'Preview on Canvas')}
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={handleDeleteCurrent}
                    className="inline-flex items-center gap-1 rounded-xl border border-rose-500/35 bg-rose-500/10 px-3 py-1.5 text-[11px] font-medium text-rose-400 hover:bg-rose-500/20"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    <span>{tr('删除叠加层', 'Delete Overlay')}</span>
                  </button>
                </>
              )}
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={closeOverlayManager}
                className={`rounded-xl border px-3.5 py-1.5 text-xs font-medium ${borderClass} ${mutedText}`}
              >
                {tr('关闭', 'Close')}
              </button>
              <button
                type="button"
                data-testid="overlay-save-btn"
                onClick={handleSave}
                className="rounded-xl bg-gradient-to-r from-violet-600 to-indigo-500 px-4 py-1.5 text-xs font-semibold text-white shadow-sm hover:brightness-110"
              >
                {t('overlays.saveOverlay')}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
