import { SlidersHorizontal, X } from 'lucide-react';
import type { Relation, RenderedEdge, SemanticModel } from '../../core/schema/types';
import { useI18n } from '../../utils/i18n';
import { getQuickRelationPresets } from './relationPresets';

export interface RecentRelationPickerState {
  relationId: string;
  sourceEntityId: string;
  targetEntityId: string;
  sourceName: string;
  targetName: string;
  clientX: number;
  clientY: number;
}

interface ArchCanvasRecentRelationPickerProps {
  picker: RecentRelationPickerState | null;
  model: SemanticModel;
  projectedEdges: readonly RenderedEdge[];
  isDark: boolean;
  onUpdateRelation: (
    relationId: string,
    updater: (prev: Relation) => Relation,
    label?: string,
  ) => void;
  onSelectEdge: (edgeId: string, options?: { openInspector?: boolean }) => void;
  onClose: () => void;
}

export function ArchCanvasRecentRelationPicker({
  picker,
  model,
  projectedEdges,
  isDark,
  onUpdateRelation,
  onSelectEdge,
  onClose,
}: ArchCanvasRecentRelationPickerProps) {
  const { tr } = useI18n();
  if (picker === null) return null;

  const rel = model.relations[picker.relationId];
  if (rel === undefined) return null;

  const srcEnt = model.entities[picker.sourceEntityId];
  const tgtEnt = model.entities[picker.targetEntityId];
  const presets = getQuickRelationPresets(srcEnt?.kind, tgtEnt?.kind);
  const members = (tgtEnt?.members ?? []).filter(
    (m) => m.kind === 'endpoint' || m.kind === 'topic',
  );
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
  const cardW = 288;
  const estH = members.length > 0 ? 290 : 185;
  const left = Math.min(picker.clientX + 12, vw - cardW - 16);
  const top = Math.min(picker.clientY + 12, vh - estH - 40);

  return (
    <div
      data-testid="arch-relation-endpoint-picker"
      style={{
        left: `${Math.max(56, left)}px`,
        top: `${Math.max(52, top)}px`,
        width: `${cardW}px`,
      }}
      onPointerDown={(e) => e.stopPropagation()}
      className={`fixed z-40 space-y-2.5 rounded-2xl border p-3 text-xs shadow-2xl backdrop-blur-xl ${
        isDark
          ? 'border-sky-500/40 bg-[#0F1623]/95 text-slate-100'
          : 'border-sky-400/50 bg-white/95 text-slate-800'
      }`}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0 truncate text-[11.5px] font-semibold text-sky-400">
          {picker.sourceName} → {picker.targetName}
        </div>
        <button
          type="button"
          onClick={onClose}
          className="shrink-0 rounded p-0.5 opacity-60 transition hover:bg-slate-500/20 hover:opacity-100"
          title={tr('关闭 (Esc)', 'Close (Esc)')}
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      <div>
        <div className={`mb-1.5 text-[10px] font-medium ${isDark ? 'text-slate-400' : 'text-slate-500'}`}>
          {tr('快速选择协议', 'Quick Protocol')}
        </div>
        <div className="flex flex-wrap gap-1.5">
          {presets.map((preset) => {
            const isSelected =
              preset.cardinality !== undefined
                ? rel.kind === preset.kind && rel.cardinality === preset.cardinality
                : rel.kind === preset.kind &&
                  (rel.protocol ?? '').toLowerCase() === (preset.protocol ?? '').toLowerCase();
            return (
              <button
                key={preset.label}
                type="button"
                data-testid={`quick-rel-preset-${preset.label}`}
                onClick={() => {
                  onUpdateRelation(
                    rel.id,
                    (prev) => {
                      const next = { ...prev, kind: preset.kind };
                      if (preset.protocol !== undefined) next.protocol = preset.protocol;
                      if (preset.cardinality !== undefined) {
                        next.cardinality = preset.cardinality;
                      }
                      return next;
                    },
                    tr(`设置连线协议 ${preset.label}`, `Set relation protocol ${preset.label}`),
                  );
                }}
                className={`rounded-lg border px-2 py-1 font-mono text-[10.5px] font-medium transition ${
                  isSelected
                    ? 'border-sky-500/60 bg-sky-500/20 text-sky-300'
                    : isDark
                      ? 'border-white/10 bg-white/5 text-slate-300 hover:border-sky-500/40 hover:text-sky-300'
                      : 'border-slate-200 bg-slate-50 text-slate-700 hover:border-sky-500/50 hover:text-sky-600'
                }`}
              >
                {preset.label}
              </button>
            );
          })}
        </div>
      </div>

      <input
        type="text"
        data-testid="quick-rel-label-input"
        value={rel.label ?? ''}
        placeholder={tr(
          '调用动作，如 创建订单 / 查询库存（回车完成）',
          'Action label, e.g. Create Order / Query Stock (Enter to finish)',
        )}
        onChange={(e) =>
          onUpdateRelation(rel.id, (prev) => {
            const next = { ...prev };
            if (e.target.value !== '') next.label = e.target.value;
            else delete next.label;
            return next;
          })
        }
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === 'Escape') {
            e.preventDefault();
            onClose();
          }
        }}
        className={`w-full rounded-lg border px-2.5 py-1.5 text-[11.5px] outline-none transition ${
          isDark
            ? 'border-white/10 bg-[#090E18] text-slate-100 placeholder:text-slate-500 focus:border-sky-500/70'
            : 'border-slate-200 bg-slate-50 text-slate-900 placeholder:text-slate-400 focus:border-sky-500'
        }`}
      />

      {members.length > 0 && (
        <div className={`border-t pt-2 ${isDark ? 'border-white/10' : 'border-slate-200'}`}>
          <div className={`mb-1 text-[10px] font-medium ${isDark ? 'text-slate-400' : 'text-slate-500'}`}>
            {tr('绑定目标接口 / 主题', 'Bind Target Endpoint / Topic')}
          </div>
          <div className="scroll-stable max-h-36 space-y-1 overflow-y-auto">
            {members.map((m) => {
              const bound = rel.target.memberId === m.id;
              return (
                <button
                  key={m.id}
                  type="button"
                  data-testid={`arch-bind-endpoint-${m.id}`}
                  onClick={() => {
                    onUpdateRelation(
                      rel.id,
                      (prev) => ({
                        ...prev,
                        target: { ...prev.target, memberId: m.id },
                        label: m.name,
                      }),
                      tr(`绑定调用接口 ${m.name}`, `Bind target endpoint ${m.name}`),
                    );
                    onClose();
                  }}
                  className={`flex w-full items-center justify-between rounded-lg px-2 py-1 text-left transition ${
                    bound
                      ? 'bg-sky-500/20 text-sky-300'
                      : isDark
                        ? 'hover:bg-sky-500/15'
                        : 'hover:bg-sky-50'
                  }`}
                >
                  <span className="truncate font-mono text-[11px] font-medium">{m.name}</span>
                  <span className="ml-1.5 shrink-0 rounded bg-slate-500/15 px-1.5 py-0.5 font-mono text-[9px] uppercase opacity-75">
                    {m.kind}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      <div className={`flex items-center justify-between border-t pt-2 ${isDark ? 'border-white/10' : 'border-slate-200'}`}>
        <button
          type="button"
          onClick={() => {
            const targetEdge =
              projectedEdges.find((e) => e.underlyingRelationIds.includes(rel.id))?.id ?? rel.id;
            onClose();
            onSelectEdge(targetEdge, { openInspector: true });
          }}
          className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10.5px] text-slate-400 transition hover:bg-slate-500/15 hover:text-sky-400"
        >
          <SlidersHorizontal className="h-3 w-3" />
          <span>{tr('更多属性', 'More Properties')}</span>
        </button>
        <button
          type="button"
          onClick={onClose}
          className="rounded-lg bg-sky-500/20 px-2.5 py-1 text-[11px] font-medium text-sky-400 transition hover:bg-sky-500/30"
        >
          {tr('完成', 'Done')}
        </button>
      </div>
    </div>
  );
}
