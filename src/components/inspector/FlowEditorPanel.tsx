import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  CircleDot,
  GripVertical,
  Plus,
  Route,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import type {
  FlowLoopKind,
  FlowStep,
  FlowStepLoop,
} from '../../core/schema/types';
import { useWorkspaceStore } from '../../store/useWorkspaceStore';

/**
 * 外层薄壳：未打开链路编辑器或处于 Zen 模式时零订阅 workspace、零重算关系列表。
 */
export function FlowEditorPanel() {
  const flowEditorOpen = useWorkspaceStore((s) => s.flowEditorOpen);
  const activeFlowId = useWorkspaceStore((s) => s.activeFlowId);
  const zenMode = useWorkspaceStore((s) => s.zenMode);

  if (zenMode || !flowEditorOpen || activeFlowId === null) {
    return null;
  }

  return <FlowEditorPanelContent activeFlowId={activeFlowId} />;
}

function FlowEditorPanelContent({ activeFlowId }: { activeFlowId: string }) {
  const workspace = useWorkspaceStore((s) => s.workspace);
  const flowRecordingMode = useWorkspaceStore((s) => s.flowRecordingMode);
  const drawerOpen = useWorkspaceStore((s) => s.drawerOpen);
  const drawerHeight = useWorkspaceStore((s) => s.drawerHeight);
  const theme = useWorkspaceStore((s) => s.theme);

  const setFlowEditorOpen = useWorkspaceStore((s) => s.setFlowEditorOpen);
  const setFlowRecordingMode = useWorkspaceStore((s) => s.setFlowRecordingMode);
  const updateFlowMeta = useWorkspaceStore((s) => s.updateFlowMeta);
  const addStepToFlow = useWorkspaceStore((s) => s.addStepToFlow);
  const updateFlowStep = useWorkspaceStore((s) => s.updateFlowStep);
  const removeFlowStepAt = useWorkspaceStore((s) => s.removeFlowStepAt);
  const reorderFlowSteps = useWorkspaceStore((s) => s.reorderFlowSteps);
  const setActiveFlowStepOrder = useWorkspaceStore((s) => s.setActiveFlowStepOrder);
  const deleteFlow = useWorkspaceStore((s) => s.deleteFlow);

  const [expandedStepIdx, setExpandedStepIdx] = useState<number | null>(null);
  const [draggingStepIdx, setDraggingStepIdx] = useState<number | null>(null);
  const [dragOverStepIdx, setDragOverStepIdx] = useState<number | null>(null);

  const flow = workspace.model.flows[activeFlowId];
  const [nameDraft, setNameDraft] = useState<string>(flow?.name ?? '');
  const nameInputFocusedRef = useRef(false);

  useEffect(() => {
    if (!nameInputFocusedRef.current && flow !== undefined) {
      setNameDraft(flow.name);
    }
  }, [flow?.id, flow?.name]);

  const relationOptions = useMemo(() => {
    return Object.values(workspace.model.relations)
      .map((rel) => {
        const srcName = workspace.model.entities[rel.source.entityId]?.name ?? rel.source.entityId;
        const tgtName = workspace.model.entities[rel.target.entityId]?.name ?? rel.target.entityId;
        const proto = rel.protocol ?? rel.kind;
        return {
          id: rel.id,
          label: `${srcName} → ${tgtName} (${proto})`,
          sourceEntityId: rel.source.entityId,
          targetEntityId: rel.target.entityId,
        };
      })
      .sort((a, b) => a.label.localeCompare(b.label));
  }, [workspace.model.entities, workspace.model.relations]);

  if (flow === undefined) {
    return null;
  }

  const isDark = theme === 'dark';
  const panelClass = isDark
    ? 'bg-[#111827]/95 border-[#1F2937] text-slate-200 shadow-2xl shadow-black/50'
    : 'bg-white/95 border-slate-200 text-slate-800 shadow-xl shadow-slate-900/10';
  const borderClass = isDark ? 'border-[#1F2937]' : 'border-slate-200';
  const inputClass = isDark
    ? 'border-[#1F2937] bg-[#0B0F17] text-slate-100 placeholder:text-slate-500 focus:border-sky-500'
    : 'border-slate-300 bg-slate-50 text-slate-900 placeholder:text-slate-400 focus:border-sky-500';
  const mutedText = isDark ? 'text-slate-400' : 'text-slate-500';

  const handleAddStep = (): void => {
    const firstRel = relationOptions[0];
    if (firstRel === undefined) return;
    const maxOrder = flow.steps.reduce((acc, s) => Math.max(acc, s.order), 0);
    const nextStep: FlowStep = {
      order: maxOrder + 1,
      relationId: firstRel.id,
      branch: 'main',
    };
    addStepToFlow(flow.id, nextStep);
    setExpandedStepIdx(flow.steps.length);
  };

  return (
    <aside
      data-testid="flow-editor-panel"
      style={{ bottom: `${drawerOpen ? drawerHeight + 40 : 40}px` }}
      className={`fixed right-3 top-[52px] z-30 flex w-[308px] flex-col overflow-hidden rounded-xl border backdrop-blur-xl ${panelClass}`}
    >
      {/* 头部：标题 + 录制按钮 + 关闭 */}
      <div className={`flex items-center justify-between border-b px-3 py-2.5 ${borderClass}`}>
        <div className="flex min-w-0 items-center gap-2">
          <Route className="h-3.5 w-3.5 shrink-0 text-sky-400" />
          <span className="truncate text-xs font-semibold">链路编排 · {flow.name}</span>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setFlowRecordingMode(!flowRecordingMode)}
            className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 font-mono text-[10px] font-medium transition ${
              flowRecordingMode
                ? 'border-rose-500/60 bg-rose-500/20 text-rose-400 animate-pulse'
                : 'border-sky-500/40 bg-sky-500/15 text-sky-400 hover:bg-sky-500/25'
            }`}
            title={
              flowRecordingMode
                ? '停止画布点击录制'
                : '开启画布录制：直接在画布点击连线按序追加步骤'
            }
          >
            {flowRecordingMode ? (
              <>
                <Square className="h-2.5 w-2.5 fill-current" />
                <span>停止录制</span>
              </>
            ) : (
              <>
                <CircleDot className="h-3 w-3" />
                <span>录制</span>
              </>
            )}
          </button>
          <button
            type="button"
            onClick={() => setFlowEditorOpen(false)}
            className="rounded p-1 opacity-65 hover:bg-slate-500/20 hover:opacity-100"
            title="收起链路编排面板 (Esc)"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {flowRecordingMode && (
        <div className="border-b border-rose-500/30 bg-rose-500/10 px-3 py-1.5 text-[11px] text-rose-300">
          录制模式已开启：请在画布上依次点击连线以追加链路步骤（点击折叠边可挑选具体关系）。
        </div>
      )}

      <div className="flex-1 space-y-3 overflow-y-auto p-3 text-xs">
        {/* 基础元数据 */}
        <div className="space-y-2">
          <div className={`font-mono text-[10px] uppercase tracking-wider ${mutedText}`}>
            链路属性 ({flow.id})
          </div>
          <input
            type="text"
            value={nameDraft}
            onFocus={() => {
              nameInputFocusedRef.current = true;
            }}
            onChange={(e) => {
              const v = e.target.value;
              setNameDraft(v);
              if (v.trim() !== '') {
                updateFlowMeta(flow.id, { name: v });
              }
            }}
            onBlur={() => {
              nameInputFocusedRef.current = false;
              const trimmed = nameDraft.trim();
              if (trimmed === '') {
                setNameDraft(flow.name);
              } else if (trimmed !== flow.name) {
                updateFlowMeta(flow.id, { name: trimmed });
              }
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.currentTarget.blur();
              } else if (e.key === 'Escape') {
                setNameDraft(flow.name);
                e.currentTarget.blur();
              }
            }}
            placeholder="业务链路名称"
            className={`w-full rounded-md border px-2 py-1 text-xs outline-none ${inputClass}`}
          />
          <div className="grid grid-cols-3 gap-1.5">
            <input
              type="text"
              value={flow.category ?? ''}
              onChange={(e) => updateFlowMeta(flow.id, { category: e.target.value })}
              placeholder="分类（如核心交易）"
              className={`col-span-2 rounded-md border px-2 py-1 text-[11px] outline-none ${inputClass}`}
            />
            <select
              value={flow.criticality ?? 'P1'}
              onChange={(e) => {
                const v = e.target.value;
                if (v === 'P0' || v === 'P1' || v === 'P2') {
                  updateFlowMeta(flow.id, { criticality: v });
                }
              }}
              className={`rounded-md border px-1.5 py-1 font-mono text-[11px] outline-none ${inputClass}`}
            >
              <option value="P0">P0</option>
              <option value="P1">P1</option>
              <option value="P2">P2</option>
            </select>
          </div>
          <input
            type="text"
            value={flow.trigger ?? ''}
            onChange={(e) => updateFlowMeta(flow.id, { trigger: e.target.value })}
            placeholder="触发入口（如 POST /v1/orders）"
            className={`w-full rounded-md border px-2 py-1 font-mono text-[11px] outline-none ${inputClass}`}
          />

          {/* 归属服务 / 接口 (entryPoint) 绑定 */}
          {(() => {
            const hostEntities = Object.values(workspace.model.entities)
              .filter(
                (e) =>
                  e.kind === 'service' ||
                  e.kind === 'gateway' ||
                  e.kind === 'queue' ||
                  e.kind === 'component',
              )
              .sort((a, b) => a.name.localeCompare(b.name));
            const boundEntityId = flow.entryPoint?.entityId ?? '';
            const boundEntity =
              boundEntityId !== '' ? workspace.model.entities[boundEntityId] : undefined;
            const boundMembers = (boundEntity?.members ?? []).filter(
              (m) => m.kind === 'endpoint' || m.kind === 'topic',
            );

            return (
              <div className="grid grid-cols-2 gap-1.5">
                <label className="space-y-0.5">
                  <span className={`block font-mono text-[9.5px] ${mutedText}`}>
                    归属服务 (entryPoint)
                  </span>
                  <select
                    data-testid="flow-entrypoint-entity-select"
                    value={boundEntityId}
                    onChange={(e) => {
                      const nextEid = e.target.value;
                      if (nextEid === '') {
                        updateFlowMeta(flow.id, { entryPoint: null });
                      } else {
                        updateFlowMeta(flow.id, { entryPoint: { entityId: nextEid } });
                      }
                    }}
                    className={`w-full rounded-md border px-1.5 py-1 font-mono text-[10.5px] outline-none ${inputClass}`}
                  >
                    <option value="">（跨服务全局）</option>
                    {hostEntities.map((ent) => (
                      <option key={ent.id} value={ent.id}>
                        {ent.name}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="space-y-0.5">
                  <span className={`block font-mono text-[9.5px] ${mutedText}`}>
                    归属接口 (member)
                  </span>
                  <select
                    data-testid="flow-entrypoint-member-select"
                    value={flow.entryPoint?.memberId ?? ''}
                    disabled={boundEntity === undefined}
                    onChange={(e) => {
                      if (boundEntity === undefined) return;
                      const nextMid = e.target.value;
                      updateFlowMeta(flow.id, {
                        entryPoint:
                          nextMid !== ''
                            ? { entityId: boundEntity.id, memberId: nextMid }
                            : { entityId: boundEntity.id },
                      });
                    }}
                    className={`w-full rounded-md border px-1.5 py-1 font-mono text-[10.5px] outline-none disabled:opacity-45 ${inputClass}`}
                  >
                    <option value="">（服务级默认）</option>
                    {boundMembers.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.name}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
            );
          })()}
        </div>

        {/* 步骤列表 */}
        <div className={`space-y-2 border-t pt-3 ${borderClass}`}>
          <div className="flex items-center justify-between">
            <span className={`font-mono text-[10px] uppercase tracking-wider ${mutedText}`}>
              调用步骤 ({flow.steps.length})
            </span>
            <button
              type="button"
              onClick={handleAddStep}
              disabled={relationOptions.length === 0}
              className="inline-flex items-center gap-1 rounded border border-sky-500/40 bg-sky-500/15 px-2 py-0.5 font-mono text-[10px] text-sky-400 transition hover:bg-sky-500/25 disabled:opacity-40"
            >
              <Plus className="h-3 w-3" />
              <span>新增步骤</span>
            </button>
          </div>

          {flow.steps.length === 0 ? (
            <div className={`rounded-lg border border-dashed p-3 text-center text-[11px] ${borderClass} ${mutedText}`}>
              暂无步骤。点击右上「录制」并在画布点击连线，或点「新增步骤」手工添加。
            </div>
          ) : (
            <div className="space-y-2">
              {flow.steps.map((step, idx) => {
                const rel = workspace.model.relations[step.relationId];
                const srcEnt =
                  rel !== undefined ? workspace.model.entities[rel.source.entityId] : undefined;
                const tgtEnt =
                  rel !== undefined ? workspace.model.entities[rel.target.entityId] : undefined;
                const memberCandidates = [
                  ...(tgtEnt?.members ?? []),
                  ...(srcEnt?.members ?? []),
                ];
                const isExpanded = expandedStepIdx === idx;
                const summaryTitle =
                  rel !== undefined
                    ? `${srcEnt?.name ?? rel.source.entityId} → ${tgtEnt?.name ?? rel.target.entityId}`
                    : `${step.relationId}（悬空关系）`;

                return (
                  <div
                    key={`${step.relationId}-${step.order}-${idx}`}
                    data-testid={`flow-editor-step-${idx}`}
                    draggable
                    onDragStart={(e) => {
                      setDraggingStepIdx(idx);
                      e.dataTransfer.setData('text/plain', String(idx));
                      e.dataTransfer.effectAllowed = 'move';
                    }}
                    onDragOver={(e) => {
                      if (draggingStepIdx === null || draggingStepIdx === idx) return;
                      e.preventDefault();
                      e.dataTransfer.dropEffect = 'move';
                      if (dragOverStepIdx !== idx) setDragOverStepIdx(idx);
                    }}
                    onDragLeave={() => {
                      if (dragOverStepIdx === idx) setDragOverStepIdx(null);
                    }}
                    onDrop={(e) => {
                      e.preventDefault();
                      if (draggingStepIdx !== null && draggingStepIdx !== idx) {
                        reorderFlowSteps(flow.id, draggingStepIdx, idx);
                        if (expandedStepIdx === draggingStepIdx) {
                          setExpandedStepIdx(idx);
                        }
                      }
                      setDraggingStepIdx(null);
                      setDragOverStepIdx(null);
                    }}
                    onDragEnd={() => {
                      setDraggingStepIdx(null);
                      setDragOverStepIdx(null);
                    }}
                    className={`rounded-lg border p-2 transition ${
                      dragOverStepIdx === idx
                        ? 'border-sky-400 ring-1 ring-sky-400/50'
                        : borderClass
                    } ${draggingStepIdx === idx ? 'opacity-45' : ''} ${
                      isDark ? 'bg-white/[0.025]' : 'bg-slate-50/75'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span
                        className="cursor-grab opacity-40 hover:opacity-85 active:cursor-grabbing"
                        title="按住拖动调整步骤顺序"
                      >
                        <GripVertical className="h-3.5 w-3.5 shrink-0" />
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setExpandedStepIdx(isExpanded ? null : idx);
                          setActiveFlowStepOrder(step.order);
                        }}
                        className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                      >
                        <span className="inline-flex h-5 min-w-6 shrink-0 items-center justify-center rounded bg-sky-500/20 px-1 font-mono text-[10px] font-semibold text-sky-400">
                          #{step.order}
                        </span>
                        <span className="truncate text-[11px] font-medium">{summaryTitle}</span>
                      </button>

                      <div className="flex shrink-0 items-center gap-0.5">
                        <button
                          type="button"
                          onClick={() => {
                            reorderFlowSteps(flow.id, idx, idx - 1);
                            if (expandedStepIdx === idx) setExpandedStepIdx(idx - 1);
                            else if (expandedStepIdx === idx - 1) setExpandedStepIdx(idx);
                          }}
                          disabled={idx === 0}
                          className="rounded p-0.5 opacity-60 hover:bg-slate-500/20 hover:opacity-100 disabled:opacity-20"
                          title="上移步骤"
                        >
                          <ArrowUp className="h-3 w-3" />
                        </button>
                        <button
                          type="button"
                          onClick={() => reorderFlowSteps(flow.id, idx, idx + 1)}
                          disabled={idx === flow.steps.length - 1}
                          className="rounded p-0.5 opacity-60 hover:bg-slate-500/20 hover:opacity-100 disabled:opacity-20"
                          title="下移步骤"
                        >
                          <ArrowDown className="h-3 w-3" />
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            removeFlowStepAt(flow.id, idx);
                            if (expandedStepIdx === idx) setExpandedStepIdx(null);
                          }}
                          className="rounded p-0.5 text-rose-400/75 hover:bg-rose-500/15 hover:text-rose-400"
                          title="移除步骤"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </div>
                    </div>

                    {/* 摘要徽章行 */}
                    <div className={`mt-1 flex flex-wrap items-center gap-1 font-mono text-[9.5px] ${mutedText}`}>
                      {step.branch !== undefined && step.branch !== 'main' && (
                        <span className="rounded bg-amber-500/15 px-1 text-amber-400">
                          {step.branch}
                        </span>
                      )}
                      {step.memberId !== undefined && (
                        <span className="rounded bg-sky-500/15 px-1 text-sky-300">
                          .{step.memberId}
                        </span>
                      )}
                      {step.loop !== undefined && (
                        <span className="rounded bg-violet-500/15 px-1 text-violet-300">
                          loop:{step.loop.kind}
                        </span>
                      )}
                      {step.subFlowId !== undefined && (
                        <span className="rounded bg-teal-500/15 px-1 text-teal-400">
                          ref:{workspace.model.flows[step.subFlowId]?.name ?? step.subFlowId}
                        </span>
                      )}
                      {step.note !== undefined && (
                        <span className="truncate opacity-80">{step.note}</span>
                      )}
                    </div>

                    {/* 展开详情表单 */}
                    {isExpanded && (
                      <div className={`mt-2 space-y-2 border-t pt-2 ${borderClass}`}>
                        <div className="grid grid-cols-3 gap-1.5">
                          <label className="space-y-0.5">
                            <span className={`block font-mono text-[9.5px] ${mutedText}`}>
                              序号(可并发)
                            </span>
                            <input
                              type="number"
                              min={1}
                              value={step.order}
                              onChange={(e) => {
                                const parsed = Number.parseInt(e.target.value, 10);
                                if (!Number.isNaN(parsed) && parsed >= 1) {
                                  updateFlowStep(flow.id, idx, (prev) => ({
                                    ...prev,
                                    order: parsed,
                                  }));
                                  // 重排后立即追踪当前步骤的新下标，防止改序号时展开表单错位跳行
                                  const latestSteps =
                                    useWorkspaceStore.getState().workspace.model.flows[flow.id]
                                      ?.steps ?? [];
                                  const nextIdx = latestSteps.findIndex(
                                    (s) =>
                                      s.relationId === step.relationId &&
                                      s.order === parsed &&
                                      s.memberId === step.memberId &&
                                      s.note === step.note,
                                  );
                                  if (nextIdx >= 0) {
                                    setExpandedStepIdx(nextIdx);
                                  }
                                }
                              }}
                              className={`w-full rounded border px-1.5 py-1 font-mono text-[11px] outline-none ${inputClass}`}
                            />
                          </label>
                          <label className="col-span-2 space-y-0.5">
                            <span className={`block font-mono text-[9.5px] ${mutedText}`}>
                              分支类型
                            </span>
                            <select
                              value={step.branch ?? 'main'}
                              onChange={(e) => {
                                const v = e.target.value;
                                if (v === 'main' || v === 'fallback' || v === 'async') {
                                  updateFlowStep(flow.id, idx, (prev) => ({
                                    ...prev,
                                    branch: v,
                                  }));
                                }
                              }}
                              className={`w-full rounded border px-1.5 py-1 font-mono text-[11px] outline-none ${inputClass}`}
                            >
                              <option value="main">main（主干）</option>
                              <option value="async">async（异步旁路）</option>
                              <option value="fallback">fallback（降级回退）</option>
                            </select>
                          </label>
                        </div>

                        <label className="block space-y-0.5">
                          <span className={`block font-mono text-[9.5px] ${mutedText}`}>
                            关联关系 (relationId)
                          </span>
                          <select
                            value={step.relationId}
                            onChange={(e) =>
                              updateFlowStep(flow.id, idx, (prev) => {
                                const next = { ...prev, relationId: e.target.value };
                                delete next.memberId;
                                return next;
                              })
                            }
                            className={`w-full rounded border px-1.5 py-1 font-mono text-[10.5px] outline-none ${inputClass}`}
                          >
                            {relationOptions.map((opt) => (
                              <option key={opt.id} value={opt.id}>
                                {opt.label}
                              </option>
                            ))}
                          </select>
                        </label>

                        {memberCandidates.length > 0 && (
                          <label className="block space-y-0.5">
                            <span className={`block font-mono text-[9.5px] ${mutedText}`}>
                              精确调用点 (memberId)
                            </span>
                            <select
                              value={step.memberId ?? ''}
                              onChange={(e) => {
                                const v = e.target.value;
                                updateFlowStep(flow.id, idx, (prev) => {
                                  const next = { ...prev };
                                  if (v === '') delete next.memberId;
                                  else next.memberId = v;
                                  return next;
                                });
                              }}
                              className={`w-full rounded border px-1.5 py-1 font-mono text-[10.5px] outline-none ${inputClass}`}
                            >
                              <option value="">（未指定成员）</option>
                              {memberCandidates.map((m) => (
                                <option key={m.id} value={m.id}>
                                  {m.name} ({m.kind})
                                </option>
                              ))}
                            </select>
                          </label>
                        )}

                        {/* 关联子时序 (subFlowId) 选择器 */}
                        <label className="block space-y-0.5">
                          <span className={`block font-mono text-[9.5px] ${mutedText}`}>
                            关联子时序 (REF subFlowId)
                          </span>
                          <select
                            data-testid={`flow-step-subflow-select-${idx}`}
                            value={step.subFlowId ?? ''}
                            onChange={(e) => {
                              const v = e.target.value;
                              updateFlowStep(flow.id, idx, (prev) => {
                                const next = { ...prev };
                                if (v === '') delete next.subFlowId;
                                else next.subFlowId = v;
                                return next;
                              });
                            }}
                            className={`w-full rounded border px-1.5 py-1 font-mono text-[10.5px] outline-none ${inputClass}`}
                          >
                            <option value="">自动按目标接口发现</option>
                            {Object.values(workspace.model.flows)
                              .filter((f) => f.id !== flow.id)
                              .sort((a, b) => a.name.localeCompare(b.name))
                              .map((f) => (
                                <option key={f.id} value={f.id}>
                                  {f.name} ({f.steps.length} 步)
                                </option>
                              ))}
                          </select>
                        </label>

                        <div className="grid grid-cols-2 gap-1.5">
                          <label className="space-y-0.5">
                            <span className={`block font-mono text-[9.5px] ${mutedText}`}>
                              循环控制 (loop)
                            </span>
                            <select
                              value={step.loop?.kind ?? ''}
                              onChange={(e) => {
                                const v = e.target.value;
                                updateFlowStep(flow.id, idx, (prev) => {
                                  const next = { ...prev };
                                  if (v === 'for_each' || v === 'retry' || v === 'while') {
                                    const nextLoop: FlowStepLoop = {
                                      ...(prev.loop ?? {}),
                                      kind: v as FlowLoopKind,
                                    };
                                    next.loop = nextLoop;
                                  } else {
                                    delete next.loop;
                                  }
                                  return next;
                                });
                              }}
                              className={`w-full rounded border px-1.5 py-1 font-mono text-[10.5px] outline-none ${inputClass}`}
                            >
                              <option value="">无循环</option>
                              <option value="for_each">for_each</option>
                              <option value="retry">retry</option>
                              <option value="while">while</option>
                            </select>
                          </label>

                          {step.loop !== undefined && (
                            <label className="space-y-0.5">
                              <span className={`block font-mono text-[9.5px] ${mutedText}`}>
                                {step.loop.kind === 'retry' ? '最大重试次数' : '遍历对象 (over)'}
                              </span>
                              {step.loop.kind === 'retry' ? (
                                <input
                                  type="number"
                                  min={1}
                                  value={step.loop.maxAttempts ?? 3}
                                  onChange={(e) => {
                                    const num = Number.parseInt(e.target.value, 10);
                                    if (!Number.isNaN(num) && num >= 1) {
                                      updateFlowStep(flow.id, idx, (prev) => ({
                                        ...prev,
                                        loop: {
                                          kind: prev.loop?.kind ?? 'retry',
                                          ...(prev.loop?.over !== undefined ? { over: prev.loop.over } : {}),
                                          maxAttempts: num,
                                        },
                                      }));
                                    }
                                  }}
                                  className={`w-full rounded border px-1.5 py-1 font-mono text-[10.5px] outline-none ${inputClass}`}
                                />
                              ) : (
                                <input
                                  type="text"
                                  value={step.loop.over ?? ''}
                                  onChange={(e) =>
                                    updateFlowStep(flow.id, idx, (prev) => {
                                      const nextLoop: FlowStepLoop = {
                                        kind: prev.loop?.kind ?? 'for_each',
                                      };
                                      if (e.target.value.trim() !== '') {
                                        nextLoop.over = e.target.value;
                                      }
                                      if (prev.loop?.maxAttempts !== undefined) {
                                        nextLoop.maxAttempts = prev.loop.maxAttempts;
                                      }
                                      return { ...prev, loop: nextLoop };
                                    })
                                  }
                                  placeholder="items[]"
                                  className={`w-full rounded border px-1.5 py-1 font-mono text-[10.5px] outline-none ${inputClass}`}
                                />
                              )}
                            </label>
                          )}
                        </div>

                        <input
                          type="text"
                          value={step.condition ?? ''}
                          onChange={(e) =>
                            updateFlowStep(flow.id, idx, (prev) => {
                              const next = { ...prev };
                              if (e.target.value.trim() === '') delete next.condition;
                              else next.condition = e.target.value;
                              return next;
                            })
                          }
                          placeholder="条件分支表达式（可选，如 amount > 1000）"
                          className={`w-full rounded border px-2 py-1 font-mono text-[10.5px] outline-none ${inputClass}`}
                        />

                        <input
                          type="text"
                          value={step.payloadSummary ?? ''}
                          onChange={(e) =>
                            updateFlowStep(flow.id, idx, (prev) => {
                              const next = { ...prev };
                              if (e.target.value.trim() === '') delete next.payloadSummary;
                              else next.payloadSummary = e.target.value;
                              return next;
                            })
                          }
                          placeholder="载荷摘要（可选，如 orderId, items[]）"
                          className={`w-full rounded border px-2 py-1 font-mono text-[10.5px] outline-none ${inputClass}`}
                        />

                        <input
                          type="text"
                          value={step.note ?? ''}
                          onChange={(e) =>
                            updateFlowStep(flow.id, idx, (prev) => {
                              const next = { ...prev };
                              if (e.target.value.trim() === '') delete next.note;
                              else next.note = e.target.value;
                              return next;
                            })
                          }
                          placeholder="步骤说明（步进播放时展示在顶栏）"
                          className={`w-full rounded border px-2 py-1 text-[11px] outline-none ${inputClass}`}
                        />
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* 底部危险操作：删除链路 */}
        <div className={`border-t pt-2.5 ${borderClass}`}>
          <button
            type="button"
            onClick={() => deleteFlow(flow.id)}
            className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-rose-500/35 bg-rose-500/10 py-1.5 text-[11px] text-rose-400 transition hover:bg-rose-500/20"
          >
            <Trash2 className="h-3.5 w-3.5" />
            <span>删除当前链路</span>
          </button>
        </div>
      </div>
    </aside>
  );
}
