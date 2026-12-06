import { useEffect, useMemo, useState } from 'react';
import { ArrowLeft, Check, Pencil, Trash2 } from 'lucide-react';
import type { AdrStatus, ArchitectureDecisionRecord } from '../../../core/schema/types';
import { useWorkspaceStore } from '../../../store/useWorkspaceStore';
import { useI18n } from '../../../utils/i18n';
import { getAdrStatusStyles } from '../palettePresets';
import type { LeftNavPaneProps } from './navIcons';

export function AdrsTabPane({
  query,
  isDark,
  borderClass,
  mutedText,
  inputClass,
}: LeftNavPaneProps) {
  const workspace = useWorkspaceStore((s) => s.workspace);
  const editingAdrId = useWorkspaceStore((s) => s.editingAdrId);
  const pendingAdrLinkEntityId = useWorkspaceStore((s) => s.pendingAdrLinkEntityId);
  const activeAdrHighlightId = useWorkspaceStore((s) => s.activeAdrHighlightId);
  const upsertAdr = useWorkspaceStore((s) => s.upsertAdr);
  const deleteAdr = useWorkspaceStore((s) => s.deleteAdr);
  const openAdrEditor = useWorkspaceStore((s) => s.openAdrEditor);
  const setActiveAdrHighlight = useWorkspaceStore((s) => s.setActiveAdrHighlight);
  const focusEntityInWorkspace = useWorkspaceStore((s) => s.focusEntityInWorkspace);
  const { tr, locale } = useI18n();
  const adrStatusStyles = useMemo(() => getAdrStatusStyles(locale), [locale]);

  const [adrStatusFilter, setAdrStatusFilter] = useState<'all' | AdrStatus>('all');
  const [adrId, setAdrId] = useState('');
  const [adrTitle, setAdrTitle] = useState('');
  const [adrStatus, setAdrStatus] = useState<AdrStatus>('proposed');
  const [adrDate, setAdrDate] = useState('');
  const [adrDeciders, setAdrDeciders] = useState('');
  const [adrContext, setAdrContext] = useState('');
  const [adrDecision, setAdrDecision] = useState('');
  const [adrConsequences, setAdrConsequences] = useState('');
  const [adrEntityIds, setAdrEntityIds] = useState<string[]>([]);
  const [adrError, setAdrError] = useState<string | null>(null);
  const [pendingDeleteAdrId, setPendingDeleteAdrId] = useState<string | null>(null);

  useEffect(() => {
    setAdrError(null);
    if (editingAdrId === null) return;
    if (editingAdrId === '__new__') {
      const existing = Object.keys(workspace.model.adrs ?? {});
      let seq = existing.length + 1;
      let candidate = `adr_${String(seq).padStart(3, '0')}`;
      while (workspace.model.adrs?.[candidate] !== undefined) {
        seq += 1;
        candidate = `adr_${String(seq).padStart(3, '0')}`;
      }
      setAdrId(candidate);
      setAdrTitle('');
      setAdrStatus('proposed');
      setAdrDate(new Date().toISOString().slice(0, 10));
      setAdrDeciders('');
      setAdrContext('');
      setAdrDecision('');
      setAdrConsequences('');
      setAdrEntityIds(pendingAdrLinkEntityId !== null ? [pendingAdrLinkEntityId] : []);
      return;
    }
    const existingAdr = workspace.model.adrs?.[editingAdrId];
    if (existingAdr !== undefined) {
      setAdrId(existingAdr.id);
      setAdrTitle(existingAdr.title);
      setAdrStatus(existingAdr.status);
      setAdrDate(existingAdr.date);
      setAdrDeciders((existingAdr.deciders ?? []).join(', '));
      setAdrContext(existingAdr.context);
      setAdrDecision(existingAdr.decision);
      setAdrConsequences(existingAdr.consequences ?? '');
      setAdrEntityIds([...(existingAdr.entityIds ?? [])]);
    }
  }, [editingAdrId, pendingAdrLinkEntityId, workspace.model.adrs]);

  const q = query.trim().toLowerCase();

  const allAdrs = useMemo(() => {
    const raw = workspace.model.adrs;
    if (raw === undefined) return [];
    return Object.values(raw).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }, [workspace.model.adrs]);

  const filteredAdrs = useMemo(
    () =>
      allAdrs.filter((adr) => {
        if (adrStatusFilter !== 'all' && adr.status !== adrStatusFilter) return false;
        if (q === '') return true;
        return (
          adr.id.toLowerCase().includes(q) ||
          adr.title.toLowerCase().includes(q) ||
          adr.decision.toLowerCase().includes(q) ||
          adr.context.toLowerCase().includes(q)
        );
      }),
    [allAdrs, adrStatusFilter, q],
  );

  const handleSaveAdr = (): void => {
    const decidersList = adrDeciders
      .split(/[,，]/)
      .map((s) => s.trim())
      .filter((s) => s !== '');
    const existingAdr = workspace.model.adrs?.[adrId.trim()];
    const payload: ArchitectureDecisionRecord = {
      id: adrId.trim(),
      title: adrTitle.trim(),
      status: adrStatus,
      date: adrDate.trim() || new Date().toISOString().slice(0, 10),
      context: adrContext.trim(),
      decision: adrDecision.trim(),
    };
    if (decidersList.length > 0) payload.deciders = decidersList;
    if (adrConsequences.trim() !== '') payload.consequences = adrConsequences.trim();
    if (adrEntityIds.length > 0) payload.entityIds = adrEntityIds;
    if (existingAdr?.relationIds !== undefined && existingAdr.relationIds.length > 0) {
      payload.relationIds = [...existingAdr.relationIds];
    }
    if (existingAdr?.supersededBy !== undefined && existingAdr.supersededBy !== '') {
      payload.supersededBy = existingAdr.supersededBy;
    }

    const res = upsertAdr(payload);
    if (!res.ok) {
      setAdrError(res.error ?? tr('保存失败', 'Save failed'));
      return;
    }
    setAdrError(null);
    openAdrEditor(null);
    setActiveAdrHighlight(payload.id);
  };

  if (editingAdrId !== null) {
    return (
      <div className="space-y-2.5">
        <button
          type="button"
          onClick={() => openAdrEditor(null)}
          className={`inline-flex items-center gap-1 text-[11px] hover:text-sky-400 ${mutedText}`}
        >
          <ArrowLeft className="h-3 w-3" />
          <span>{tr('返回 ADR 列表', 'Back to ADR List')}</span>
        </button>

        {adrError !== null && (
          <div className="rounded border border-rose-500/40 bg-rose-500/10 px-2 py-1 font-mono text-[10.5px] text-rose-400">
            {adrError}
          </div>
        )}

        <label className="block space-y-0.5">
          <span className={`font-mono text-[10px] ${mutedText}`}>
            ADR ID {editingAdrId !== '__new__' ? tr('（已锁定）', ' (locked)') : ''}
          </span>
          <input
            type="text"
            value={adrId}
            disabled={editingAdrId !== '__new__'}
            onChange={(e) => setAdrId(e.target.value)}
            placeholder="adr_001"
            className={`w-full rounded border px-2 py-1 font-mono text-[11px] outline-none disabled:opacity-60 ${inputClass}`}
          />
        </label>

        <label className="block space-y-0.5">
          <span className={`font-mono text-[10px] ${mutedText}`}>{tr('标题', 'Title')}</span>
          <input
            type="text"
            value={adrTitle}
            onChange={(e) => setAdrTitle(e.target.value)}
            placeholder={tr('例如：采用 Outbox 模式保障最终一致性', 'e.g. Adopt Outbox pattern for eventual consistency')}
            className={`w-full rounded border px-2 py-1 text-[11px] outline-none ${inputClass}`}
          />
        </label>

        <div className="grid grid-cols-2 gap-1.5">
          <label className="space-y-0.5">
            <span className={`font-mono text-[10px] ${mutedText}`}>{tr('状态', 'Status')}</span>
            <select
              value={adrStatus}
              onChange={(e) => {
                const v = e.target.value;
                if (
                  v === 'proposed' ||
                  v === 'accepted' ||
                  v === 'deprecated' ||
                  v === 'superseded'
                ) {
                  setAdrStatus(v);
                }
              }}
              className={`w-full rounded border px-1.5 py-1 font-mono text-[10.5px] outline-none ${inputClass}`}
            >
              <option value="proposed">proposed</option>
              <option value="accepted">accepted</option>
              <option value="deprecated">deprecated</option>
              <option value="superseded">superseded</option>
            </select>
          </label>
          <label className="space-y-0.5">
            <span className={`font-mono text-[10px] ${mutedText}`}>{tr('日期', 'Date')}</span>
            <input
              type="text"
              value={adrDate}
              onChange={(e) => setAdrDate(e.target.value)}
              placeholder="YYYY-MM-DD"
              className={`w-full rounded border px-2 py-1 font-mono text-[10.5px] outline-none ${inputClass}`}
            />
          </label>
        </div>

        <label className="block space-y-0.5">
          <span className={`font-mono text-[10px] ${mutedText}`}>{tr('决策背景 (Context)', 'Context')}</span>
          <textarea
            rows={2}
            value={adrContext}
            onChange={(e) => setAdrContext(e.target.value)}
            placeholder={tr('面临的架构痛点与约束…', 'Architectural challenges and constraints…')}
            className={`w-full resize-y rounded border px-2 py-1 text-[11px] outline-none ${inputClass}`}
          />
        </label>

        <label className="block space-y-0.5">
          <span className={`font-mono text-[10px] ${mutedText}`}>{tr('决策结论 (Decision)', 'Decision')}</span>
          <textarea
            rows={3}
            value={adrDecision}
            onChange={(e) => setAdrDecision(e.target.value)}
            placeholder={tr('最终选型与约束规则…', 'Final choice and governing rules…')}
            className={`w-full resize-y rounded border px-2 py-1 text-[11px] outline-none ${inputClass}`}
          />
        </label>

        <label className="block space-y-0.5">
          <span className={`font-mono text-[10px] ${mutedText}`}>{tr('影响与权衡 (可选)', 'Consequences (optional)')}</span>
          <textarea
            rows={2}
            value={adrConsequences}
            onChange={(e) => setAdrConsequences(e.target.value)}
            placeholder={tr('收益、风险与后续演进代价…', 'Benefits, risks, and trade-offs…')}
            className={`w-full resize-y rounded border px-2 py-1 text-[11px] outline-none ${inputClass}`}
          />
        </label>

        <label className="block space-y-0.5">
          <span className={`font-mono text-[10px] ${mutedText}`}>{tr('决策人 (逗号分隔)', 'Deciders (comma-separated)')}</span>
          <input
            type="text"
            value={adrDeciders}
            onChange={(e) => setAdrDeciders(e.target.value)}
            placeholder="Alice, Bob"
            className={`w-full rounded border px-2 py-1 text-[11px] outline-none ${inputClass}`}
          />
        </label>

        <div className="space-y-1">
          <span className={`block font-mono text-[10px] ${mutedText}`}>
            {tr(`关联实体 (${adrEntityIds.length})`, `Linked Entities (${adrEntityIds.length})`)}
          </span>
          <div className={`scroll-stable max-h-32 space-y-0.5 overflow-y-auto rounded border py-1.5 pl-2 pr-0 ${borderClass}`}>
            {Object.values(workspace.model.entities)
              .sort((a, b) => a.name.localeCompare(b.name))
              .map((ent) => {
                const checked = adrEntityIds.includes(ent.id);
                return (
                  <label
                    key={ent.id}
                    className="flex cursor-pointer items-center gap-1.5 rounded px-1 py-0.5 text-[11px] hover:bg-slate-500/10"
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() =>
                        setAdrEntityIds((prev) =>
                          checked ? prev.filter((id) => id !== ent.id) : [...prev, ent.id],
                        )
                      }
                      className="h-3 w-3 accent-sky-500"
                    />
                    <span className="truncate">{ent.name}</span>
                  </label>
                );
              })}
          </div>
        </div>

        <div className="flex items-center gap-1.5 pt-1">
          <button
            type="button"
            onClick={handleSaveAdr}
            className="flex flex-1 items-center justify-center gap-1 rounded-md bg-sky-500 py-1.5 text-[11px] font-semibold text-slate-950 transition hover:bg-sky-400"
          >
            <Check className="h-3.5 w-3.5" />
            <span>{tr('保存至 adrs.yaml', 'Save to adrs.yaml')}</span>
          </button>
          <button
            type="button"
            onClick={() => openAdrEditor(null)}
            className={`rounded-md border px-3 py-1.5 text-[11px] ${borderClass}`}
          >
            {tr('取消', 'Cancel')}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-1 font-mono text-[9.5px]">
        {(['all', 'accepted', 'proposed', 'deprecated', 'superseded'] as const).map((st) => (
          <button
            key={st}
            type="button"
            onClick={() => setAdrStatusFilter(st)}
            className={`rounded border px-1.5 py-0.5 uppercase transition ${
              adrStatusFilter === st
                ? 'border-sky-500/50 bg-sky-500/20 font-semibold text-sky-400'
                : `${borderClass} ${mutedText}`
            }`}
          >
            {st === 'all' ? tr('全部', 'All') : st}
          </button>
        ))}
      </div>

      {filteredAdrs.length === 0 ? (
        <div
          className={`rounded-lg border border-dashed p-3 text-center text-[11px] ${borderClass} ${mutedText}`}
        >
          {tr(
            '暂无架构决策记录（`.arch/model/adrs.yaml`）。点击右上角「新建」记录首条 ADR。',
            'No ADRs yet (`.arch/model/adrs.yaml`). Click "New" in the top-right to record your first ADR.',
          )}
        </div>
      ) : (
        <div className="space-y-2">
          {filteredAdrs.map((adr) => {
            const highlighted = activeAdrHighlightId === adr.id;
            return (
              <div
                key={adr.id}
                className={`rounded-lg border p-2 transition ${
                  highlighted
                    ? 'border-sky-500/60 bg-sky-500/10'
                    : `${borderClass} ${isDark ? 'bg-white/[0.02]' : 'bg-slate-50/70'}`
                }`}
              >
                <div className="flex items-center justify-between gap-1">
                  <button
                    type="button"
                    onClick={() => setActiveAdrHighlight(highlighted ? null : adr.id)}
                    className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                    title={tr(
                      '点击在画布瞬态高亮该 ADR 关联的实体',
                      'Click to highlight entities linked to this ADR on canvas',
                    )}
                  >
                    <span className="truncate font-mono text-[10.5px] font-semibold text-sky-400">
                      {adr.id}
                    </span>
                    <span
                      className={`shrink-0 rounded border px-1 py-0.5 font-mono text-[8.5px] uppercase ${adrStatusStyles[adr.status]}`}
                    >
                      {adr.status}
                    </span>
                  </button>
                  <div className="flex shrink-0 items-center gap-0.5">
                    <button
                      type="button"
                      onClick={() => openAdrEditor(adr.id)}
                      className="rounded p-1 opacity-65 hover:bg-sky-500/20 hover:text-sky-400 hover:opacity-100"
                      title={tr('编辑 ADR', 'Edit ADR')}
                    >
                      <Pencil className="h-3 w-3" />
                    </button>
                    {pendingDeleteAdrId === adr.id ? (
                      <div className="flex shrink-0 items-center gap-0.5 rounded bg-rose-500/10 px-1 py-0.5">
                        <span className="text-[8.5px] font-medium text-rose-300">
                          {tr('不可撤销', 'Irreversible')}
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            deleteAdr(adr.id);
                            setPendingDeleteAdrId(null);
                          }}
                          className="rounded bg-rose-500/25 px-1 py-0.5 text-[9px] font-semibold text-rose-200 hover:bg-rose-500/35"
                        >
                          {tr('确认', 'Confirm')}
                        </button>
                        <button
                          type="button"
                          onClick={() => setPendingDeleteAdrId(null)}
                          className="rounded px-1 py-0.5 text-[9px] opacity-70 hover:bg-white/10"
                        >
                          {tr('取消', 'Cancel')}
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setPendingDeleteAdrId(adr.id)}
                        className="rounded p-1 opacity-65 hover:bg-rose-500/15 hover:text-rose-400 hover:opacity-100"
                        title={tr(
                          `删除 ADR ${adr.id}（需二次确认，删除后不可撤销）`,
                          `Delete ADR ${adr.id} (irreversible, requires confirmation)`,
                        )}
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    )}
                  </div>
                </div>
                <div className="mt-1 text-[11.5px] font-medium leading-snug">{adr.title}</div>
                <div className={`mt-1 line-clamp-2 text-[10.5px] leading-snug ${mutedText}`}>
                  {adr.decision}
                </div>
                {(adr.entityIds?.length ?? 0) > 0 && (
                  <div className="mt-1.5 flex flex-wrap gap-1">
                    {adr.entityIds!.map((eid) => (
                      <button
                        key={eid}
                        type="button"
                        onClick={() => focusEntityInWorkspace(eid, false)}
                        className="rounded bg-slate-500/15 px-1.5 py-0.5 font-mono text-[9.5px] hover:bg-sky-500/20 hover:text-sky-400"
                      >
                        {workspace.model.entities[eid]?.name ?? eid}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
