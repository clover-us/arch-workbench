import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Check,
  ChevronDown,
  ChevronRight,
  CircleDot,
  Copy,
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
import { useI18n } from '../../utils/i18n';
import { isImeComposing } from '../../utils/ime';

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
  const inspectorWidth = useWorkspaceStore((s) => s.inspectorWidth);
  const setInspectorWidth = useWorkspaceStore((s) => s.setInspectorWidth);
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
  const { tr } = useI18n();

  // 左侧边缘拖拽调宽状态（与 FloatingInspector 共享同一 inspectorWidth）
  const dragStartXRef = useRef<number | null>(null);
  const dragStartWidthRef = useRef<number>(inspectorWidth);
  const [isResizing, setIsResizing] = useState(false);

  const handleResizePointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      e.preventDefault();
      e.stopPropagation();
      e.currentTarget.setPointerCapture(e.pointerId);
      dragStartXRef.current = e.clientX;
      dragStartWidthRef.current = inspectorWidth;
      setIsResizing(true);
    },
    [inspectorWidth],
  );

  const handleResizePointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (dragStartXRef.current === null) return;
      const delta = dragStartXRef.current - e.clientX;
      setInspectorWidth(dragStartWidthRef.current + delta);
    },
    [setInspectorWidth],
  );

  const handleResizePointerUp = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    dragStartXRef.current = null;
    setIsResizing(false);
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  }, []);

  const [expandedStepIdx, setExpandedStepIdx] = useState<number | null>(null);
  const [draggingStepIdx, setDraggingStepIdx] = useState<number | null>(null);
  const [dragOverStepIdx, setDragOverStepIdx] = useState<number | null>(null);
  const [copiedId, setCopiedId] = useState(false);
  const [copyError, setCopyError] = useState(false);
  const [confirmDeleteFlow, setConfirmDeleteFlow] = useState(false);

  const flow = workspace.model.flows[activeFlowId];
  const [nameDraft, setNameDraft] = useState<string>(flow?.name ?? '');
  const nameInputFocusedRef = useRef(false);
  // Esc 取消后 onBlur 仍会触发一次，必须用一次性标记跳过提交，避免旧草稿回写
  const nameInputCanceledRef = useRef(false);

  useEffect(() => {
    if (!nameInputFocusedRef.current && flow !== undefined) {
      setNameDraft(flow.name);
    }
  }, [flow?.id, flow?.name]);

  useEffect(() => {
    setConfirmDeleteFlow(false);
    setCopiedId(false);
    setCopyError(false);
    nameInputCanceledRef.current = false;
  }, [activeFlowId]);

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
  const drawerClass = isDark
    ? 'bg-[#0F1623]/95 border-[#1F2937] text-slate-100 shadow-2xl shadow-black/60'
    : 'bg-white/95 border-slate-200 text-slate-800 shadow-xl shadow-slate-900/10';
  const cardSurface = isDark
    ? 'bg-[#141D2E]/80 border-white/10'
    : 'bg-slate-50/80 border-slate-200/80';
  const inputClass = isDark
    ? 'bg-[#090E18] border-white/10 text-slate-100 placeholder:text-slate-600 focus:border-sky-500/70 focus:ring-1 focus:ring-sky-500/20'
    : 'bg-white border-slate-200 text-slate-900 placeholder:text-slate-400 focus:border-sky-500 focus:ring-1 focus:ring-sky-500/20';
  const dividerClass = isDark ? 'border-white/10' : 'border-slate-200/80';
  const mutedText = isDark ? 'text-slate-400' : 'text-slate-500';
  const fieldLabelClass = `block text-[11px] font-medium ${isDark ? 'text-slate-400' : 'text-slate-600'}`;
  const fieldInputClass = `mt-1 w-full rounded-lg border px-2.5 py-1.5 text-[12px] outline-none transition ${inputClass}`;
  const monoFieldInputClass = `mt-1 w-full rounded-lg border px-2.5 py-1.5 font-mono text-[11.5px] outline-none transition ${inputClass}`;
  // 与左侧 LeftNavRail 及 FloatingInspector 对称贴齐：顶栏 40px 下沿，底栏 28px（或展开抽屉）上沿
  const bottomOffset = drawerOpen ? drawerHeight + 28 : 28;

  const criticalityBadgeCls =
    flow.criticality === 'P0'
      ? 'bg-rose-500/15 text-rose-400 border-rose-500/30'
      : flow.criticality === 'P2'
        ? 'bg-slate-500/15 text-slate-400 border-slate-500/30'
        : 'bg-amber-500/15 text-amber-400 border-amber-500/30';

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
      style={{ width: `${inspectorWidth}px`, bottom: `${bottomOffset}px` }}
      className={`fixed right-0 top-[40px] z-[34] flex flex-col border-l backdrop-blur-xl ${drawerClass}`}
    >
      {/* 左侧拖拽调宽手柄 */}
      <div
        data-testid="flow-editor-resize-handle"
        onPointerDown={handleResizePointerDown}
        onPointerMove={handleResizePointerMove}
        onPointerUp={handleResizePointerUp}
        onPointerCancel={handleResizePointerUp}
        onDoubleClick={() => setInspectorWidth(400)}
        title={tr('拖拽调整右侧抽屉宽度（双击重置为 400px）', 'Drag to resize inspector drawer (double-click to reset to 400px)')}
        className="group absolute inset-y-0 -left-1.5 z-40 flex w-3 cursor-col-resize items-center justify-center touch-none select-none"
      >
        <div
          className={`h-full w-[2px] transition-colors ${
            isResizing ? 'bg-sky-400' : 'bg-transparent group-hover:bg-sky-400/70'
          }`}
        />
      </div>

      {/* 顶部头部（与 FloatingInspector 保持完全一致的排版与视觉层级） */}
      <div className={`border-b px-4 py-3 ${dividerClass}`}>
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="inline-flex items-center gap-1 rounded-md bg-sky-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-sky-400">
                <Route className="h-3 w-3 shrink-0" />
                <span>{tr('业务链路', 'Flow')}</span>
              </span>
              <span
                className={`rounded-md border px-1.5 py-0.5 font-mono text-[10px] font-semibold ${criticalityBadgeCls}`}
              >
                {flow.criticality ?? 'P1'}
              </span>
              <button
                type="button"
                onClick={() => {
                  void (async () => {
                    try {
                      if (
                        typeof navigator === 'undefined' ||
                        navigator.clipboard === undefined
                      ) {
                        throw new Error('Clipboard API unavailable');
                      }
                      // 仅 await 成功后才提示「已复制」，失败明确提示
                      await navigator.clipboard.writeText(flow.id);
                      setCopyError(false);
                      setCopiedId(true);
                      window.setTimeout(() => setCopiedId(false), 1400);
                    } catch {
                      setCopiedId(false);
                      setCopyError(true);
                      window.setTimeout(() => setCopyError(false), 1800);
                    }
                  })();
                }}
                className={`inline-flex max-w-[160px] items-center gap-1 rounded-md px-1.5 py-0.5 font-mono text-[10.5px] transition ${
                  isDark ? 'hover:bg-white/10' : 'hover:bg-slate-200/70'
                } ${mutedText}`}
                title={tr(`点击复制链路 ID：${flow.id}`, `Copy flow ID: ${flow.id}`)}
              >
                <span className="truncate">{flow.id}</span>
                {copyError ? (
                  <span className="shrink-0 text-[9px] font-medium text-rose-400">{tr('复制失败', 'Copy failed')}</span>
                ) : copiedId ? (
                  <Check className="h-2.5 w-2.5 shrink-0 text-emerald-400" />
                ) : (
                  <Copy className="h-2.5 w-2.5 shrink-0 opacity-60" />
                )}
              </button>
            </div>
            <h2 className="mt-1.5 truncate text-[15px] font-semibold tracking-tight">
              {flow.name}
            </h2>
          </div>

          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              onClick={() => setFlowRecordingMode(!flowRecordingMode)}
              className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 font-mono text-[10.5px] font-medium transition ${
                flowRecordingMode
                  ? 'border-rose-500/60 bg-rose-500/20 text-rose-400 animate-pulse'
                  : 'border-sky-500/40 bg-sky-500/15 text-sky-400 hover:bg-sky-500/25'
              }`}
              title={
                flowRecordingMode
                  ? tr('停止画布点击录制', 'Stop canvas click recording')
                  : tr('开启画布录制：直接在画布点击连线按序追加步骤', 'Start recording: click edges on canvas to append steps')
              }
            >
              {flowRecordingMode ? (
                <>
                  <Square className="h-2.5 w-2.5 fill-current" />
                  <span>{tr('停止录制', 'Stop')}</span>
                </>
              ) : (
                <>
                  <CircleDot className="h-3 w-3" />
                  <span>{tr('录制', 'Record')}</span>
                </>
              )}
            </button>
            <button
              type="button"
              onClick={() => setFlowEditorOpen(false)}
              className="rounded-lg p-1.5 opacity-60 transition hover:bg-slate-500/15 hover:opacity-100"
              title={tr('关闭链路编排抽屉 (Esc)', 'Close flow editor (Esc)')}
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>
      </div>

      {flowRecordingMode && (
        <div className="border-b border-rose-500/30 bg-rose-500/10 px-4 py-2 text-[11px] leading-relaxed text-rose-300">
          {tr(
            '录制模式已开启：请在画布上依次点击连线以追加链路步骤（点击折叠边可挑选具体关系）。',
            'Recording active: click edges on canvas to append flow steps (click consolidated edges to pick a relation).',
          )}
        </div>
      )}

      {/* 主内容滚动区（scroll-stable + pr-2 与 8px 浮感滚动条槽合成 16px 对称留白，显隐滚动条零压缩） */}
      <div className="scroll-stable flex-1 space-y-3.5 overflow-y-auto py-3.5 pl-4 pr-2 text-xs">
        {/* 卡片 1：链路资料 */}
        <section className={`space-y-3 rounded-xl border p-3 ${cardSurface}`}>
          <div className="flex items-center justify-between">
            <span className="text-[12px] font-semibold">{tr('链路资料', 'Flow Details')}</span>
            {flow.category !== undefined && flow.category !== '' && (
              <span className={`font-mono text-[10.5px] ${mutedText}`}>{flow.category}</span>
            )}
          </div>

          <label className="block">
            <span className={fieldLabelClass}>{tr('链路名称', 'Flow Name')}</span>
            <input
              type="text"
              value={nameDraft}
              onFocus={() => {
                nameInputFocusedRef.current = true;
                nameInputCanceledRef.current = false;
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
                if (nameInputCanceledRef.current) {
                  // Esc 已取消：跳过本次 blur 提交，并把草稿恢复为已保存名称
                  nameInputCanceledRef.current = false;
                  setNameDraft(flow.name);
                  return;
                }
                const trimmed = nameDraft.trim();
                if (trimmed === '') {
                  setNameDraft(flow.name);
                } else if (trimmed !== flow.name) {
                  updateFlowMeta(flow.id, { name: trimmed });
                }
              }}
              onKeyDown={(e) => {
                // 输入法组词确认/取消不触发提交或 Esc 取消
                if (isImeComposing(e)) return;
                if (e.key === 'Enter') {
                  e.currentTarget.blur();
                } else if (e.key === 'Escape') {
                  nameInputCanceledRef.current = true;
                  setNameDraft(flow.name);
                  e.currentTarget.blur();
                }
              }}
              placeholder={tr('业务链路名称', 'Flow name')}
              className={fieldInputClass}
            />
          </label>

          <div className="grid grid-cols-3 gap-2.5">
            <label className="col-span-2 block">
              <span className={fieldLabelClass}>{tr('业务分类', 'Category')}</span>
              <input
                type="text"
                value={flow.category ?? ''}
                onChange={(e) => updateFlowMeta(flow.id, { category: e.target.value })}
                placeholder={tr('如核心交易 / 异步对账', 'e.g. Core Checkout / Async Recon')}
                className={fieldInputClass}
              />
            </label>
            <label className="block">
              <span className={fieldLabelClass}>{tr('重要级别', 'Criticality')}</span>
              <select
                value={flow.criticality ?? 'P1'}
                onChange={(e) => {
                  const v = e.target.value;
                  if (v === 'P0' || v === 'P1' || v === 'P2') {
                    updateFlowMeta(flow.id, { criticality: v });
                  }
                }}
                className={monoFieldInputClass}
              >
                <option value="P0">P0</option>
                <option value="P1">P1</option>
                <option value="P2">P2</option>
              </select>
            </label>
          </div>

          <label className="block">
            <span className={fieldLabelClass}>{tr('触发入口', 'Trigger')}</span>
            <input
              type="text"
              value={flow.trigger ?? ''}
              onChange={(e) => updateFlowMeta(flow.id, { trigger: e.target.value })}
              placeholder={tr('如 POST /v1/orders 或 领域事件触发', 'e.g. POST /v1/orders or Domain Event')}
              className={monoFieldInputClass}
            />
          </label>

          {/* 归属服务 / 归属接口绑定 */}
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
              <div className="grid grid-cols-2 gap-2.5">
                <label className="block">
                  <span className={fieldLabelClass}>{tr('归属服务', 'Owner Service')}</span>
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
                    className={fieldInputClass}
                  >
                    <option value="">{tr('跨服务全局', 'Cross-service Global')}</option>
                    {hostEntities.map((ent) => (
                      <option key={ent.id} value={ent.id}>
                        {ent.name}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="block">
                  <span className={fieldLabelClass}>{tr('归属接口', 'Owner Endpoint')}</span>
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
                    className={`${fieldInputClass} disabled:opacity-45`}
                  >
                    <option value="">{tr('服务级默认', 'Service Default')}</option>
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
        </section>

        {/* 卡片 2：调用步骤 */}
        <section className={`space-y-2.5 rounded-xl border p-3 ${cardSurface}`}>
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-1.5">
              <span className="text-[12px] font-semibold">{tr('调用步骤', 'Flow Steps')}</span>
              <span
                className={`rounded-full px-1.5 py-0.5 font-mono text-[10px] ${
                  isDark ? 'bg-white/10 text-slate-300' : 'bg-slate-200/80 text-slate-600'
                }`}
              >
                {flow.steps.length}
              </span>
            </div>
            <button
              type="button"
              onClick={handleAddStep}
              disabled={relationOptions.length === 0}
              className="inline-flex items-center gap-1 rounded-lg border border-sky-500/40 bg-sky-500/15 px-2.5 py-1 text-[11px] font-medium text-sky-400 transition hover:bg-sky-500/25 disabled:opacity-40"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>{tr('新增步骤', 'Add Step')}</span>
            </button>
          </div>

          {flow.steps.length === 0 ? (
            <div
              className={`rounded-lg border border-dashed p-4 text-center text-[11.5px] leading-relaxed ${dividerClass} ${mutedText}`}
            >
              {tr(
                '暂无步骤。点击右上「录制」在架构图上点选连线，或点「新增步骤」手工添加。',
                'No steps yet. Click "Record" to pick edges on the canvas or click "Add Step".',
              )}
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
                    : tr(`${step.relationId}（悬空关系）`, `${step.relationId} (Dangling relation)`);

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
                    className={`rounded-lg border p-2.5 transition ${
                      dragOverStepIdx === idx
                        ? 'border-sky-400 ring-1 ring-sky-400/50'
                        : isExpanded
                          ? 'border-sky-500/40'
                          : dividerClass
                    } ${draggingStepIdx === idx ? 'opacity-45' : ''} ${
                      isDark ? 'bg-[#090E18]/80' : 'bg-white'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1.5">
                      <span
                        className="cursor-grab opacity-40 hover:opacity-85 active:cursor-grabbing"
                        title={tr('按住拖动调整步骤顺序', 'Drag to reorder step')}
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
                        <span className="inline-flex h-5 min-w-6 shrink-0 items-center justify-center rounded-md bg-sky-500/15 px-1.5 font-mono text-[10.5px] font-semibold text-sky-400">
                          #{step.order}
                        </span>
                        <span className="truncate text-[12px] font-medium">{summaryTitle}</span>
                        {isExpanded ? (
                          <ChevronDown className={`h-3.5 w-3.5 shrink-0 ${mutedText}`} />
                        ) : (
                          <ChevronRight className={`h-3.5 w-3.5 shrink-0 ${mutedText}`} />
                        )}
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
                          className="rounded p-1 opacity-60 transition hover:bg-slate-500/15 hover:opacity-100 disabled:opacity-20"
                          title={tr('上移步骤', 'Move up')}
                        >
                          <ArrowUp className="h-3 w-3" />
                        </button>
                        <button
                          type="button"
                          onClick={() => reorderFlowSteps(flow.id, idx, idx + 1)}
                          disabled={idx === flow.steps.length - 1}
                          className="rounded p-1 opacity-60 transition hover:bg-slate-500/15 hover:opacity-100 disabled:opacity-20"
                          title={tr('下移步骤', 'Move down')}
                        >
                          <ArrowDown className="h-3 w-3" />
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            removeFlowStepAt(flow.id, idx);
                            if (expandedStepIdx === idx) setExpandedStepIdx(null);
                          }}
                          className="rounded p-1 text-rose-400/75 transition hover:bg-rose-500/15 hover:text-rose-400"
                          title={tr('移除步骤', 'Remove step')}
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </div>
                    </div>

                    {/* 摘要徽章行 */}
                    {(step.branch !== undefined && step.branch !== 'main') ||
                    step.memberId !== undefined ||
                    step.loop !== undefined ||
                    step.subFlowId !== undefined ||
                    step.note !== undefined ? (
                      <div
                        className={`mt-1.5 flex flex-wrap items-center gap-1.5 pl-5 font-mono text-[10px] ${mutedText}`}
                      >
                        {step.branch !== undefined && step.branch !== 'main' && (
                          <span className="rounded-md bg-amber-500/15 px-1.5 py-0.5 text-amber-400">
                            {step.branch}
                          </span>
                        )}
                        {step.memberId !== undefined && (
                          <span className="rounded-md bg-sky-500/15 px-1.5 py-0.5 text-sky-300">
                            .{step.memberId}
                          </span>
                        )}
                        {step.loop !== undefined && (
                          <span className="rounded-md bg-violet-500/15 px-1.5 py-0.5 text-violet-300">
                            loop:{step.loop.kind}
                          </span>
                        )}
                        {step.subFlowId !== undefined && (
                          <span className="rounded-md bg-teal-500/15 px-1.5 py-0.5 text-teal-400">
                            ref:{workspace.model.flows[step.subFlowId]?.name ?? step.subFlowId}
                          </span>
                        )}
                        {step.note !== undefined && (
                          <span className="truncate font-sans text-[11px] opacity-80">
                            {step.note}
                          </span>
                        )}
                      </div>
                    ) : null}

                    {/* 展开详情表单 */}
                    {isExpanded && (
                      <div className={`mt-2.5 space-y-2.5 border-t pt-2.5 ${dividerClass}`}>
                        <div className="grid grid-cols-3 gap-2">
                          <label className="block">
                            <span className={fieldLabelClass}>{tr('序号（同号并发）', 'Order (same = parallel)')}</span>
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
                              className={monoFieldInputClass}
                            />
                          </label>
                          <label className="col-span-2 block">
                            <span className={fieldLabelClass}>{tr('分支类型', 'Branch')}</span>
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
                              className={fieldInputClass}
                            >
                              <option value="main">{tr('主干调用 (main)', 'Main (main)')}</option>
                              <option value="async">{tr('异步旁路 (async)', 'Async (async)')}</option>
                              <option value="fallback">{tr('降级回退 (fallback)', 'Fallback (fallback)')}</option>
                            </select>
                          </label>
                        </div>

                        <label className="block">
                          <span className={fieldLabelClass}>{tr('关联关系', 'Relation')}</span>
                          <select
                            value={step.relationId}
                            onChange={(e) =>
                              updateFlowStep(flow.id, idx, (prev) => {
                                const next = { ...prev, relationId: e.target.value };
                                delete next.memberId;
                                return next;
                              })
                            }
                            className={monoFieldInputClass}
                          >
                            {relationOptions.map((opt) => (
                              <option key={opt.id} value={opt.id}>
                                {opt.label}
                              </option>
                            ))}
                          </select>
                        </label>

                        {memberCandidates.length > 0 && (
                          <label className="block">
                            <span className={fieldLabelClass}>{tr('精确调用接口 / 主题', 'Target Endpoint / Topic')}</span>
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
                              className={monoFieldInputClass}
                            >
                              <option value="">{tr('未指定具体成员', 'Unspecified')}</option>
                              {memberCandidates.map((m) => (
                                <option key={m.id} value={m.id}>
                                  {m.name} ({m.kind})
                                </option>
                              ))}
                            </select>
                          </label>
                        )}

                        {/* 关联子时序 (subFlowId) 选择器 */}
                        <label className="block">
                          <span className={fieldLabelClass}>{tr('关联子时序 (REF)', 'Sub-Flow Reference (REF)')}</span>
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
                            className={fieldInputClass}
                          >
                            <option value="">{tr('自动按目标接口发现', 'Auto-detect by endpoint')}</option>
                            {Object.values(workspace.model.flows)
                              .filter((f) => f.id !== flow.id)
                              .sort((a, b) => a.name.localeCompare(b.name))
                              .map((f) => (
                                <option key={f.id} value={f.id}>
                                  {tr(
                                    `${f.name} (${f.steps.length} 步)`,
                                    `${f.name} (${f.steps.length} ${f.steps.length === 1 ? 'step' : 'steps'})`,
                                  )}
                                </option>
                              ))}
                          </select>
                        </label>

                        <div className="grid grid-cols-2 gap-2">
                          <label className="block">
                            <span className={fieldLabelClass}>{tr('循环控制', 'Loop Control')}</span>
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
                              className={monoFieldInputClass}
                            >
                              <option value="">{tr('无循环', 'No loop')}</option>
                              <option value="for_each">for_each</option>
                              <option value="retry">retry</option>
                              <option value="while">while</option>
                            </select>
                          </label>

                          {step.loop !== undefined && (
                            <label className="block">
                              <span className={fieldLabelClass}>
                                {step.loop.kind === 'retry' ? tr('最大重试次数', 'Max Retries') : tr('遍历对象', 'Iterator Target')}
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
                                          ...(prev.loop?.over !== undefined
                                            ? { over: prev.loop.over }
                                            : {}),
                                          maxAttempts: num,
                                        },
                                      }));
                                    }
                                  }}
                                  className={monoFieldInputClass}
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
                                  className={monoFieldInputClass}
                                />
                              )}
                            </label>
                          )}
                        </div>

                        <label className="block">
                          <span className={fieldLabelClass}>{tr('条件分支表达式', 'Guard Condition')}</span>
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
                            placeholder={tr('可选，如 amount > 1000', 'Optional, e.g. amount > 1000')}
                            className={monoFieldInputClass}
                          />
                        </label>

                        <label className="block">
                          <span className={fieldLabelClass}>{tr('载荷摘要', 'Payload Summary')}</span>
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
                            placeholder={tr('可选，如 orderId, items[]', 'Optional, e.g. orderId, items[]')}
                            className={monoFieldInputClass}
                          />
                        </label>

                        <label className="block">
                          <span className={fieldLabelClass}>{tr('步骤说明', 'Step Note')}</span>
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
                            placeholder={tr('步进播放时展示在顶部与消息下方', 'Shown during step-by-step playback')}
                            className={fieldInputClass}
                          />
                        </label>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>

      {/* 底部固定低侵入操作栏（与 FloatingInspector 底部栏保持一致） */}
      <div
        className={`flex items-center justify-between gap-2 border-t px-4 py-2.5 ${dividerClass} ${
          isDark ? 'bg-[#0B101B]/85' : 'bg-slate-50/85'
        }`}
      >
        <span className={`font-mono text-[11px] ${mutedText}`}>
          {tr(`共 ${flow.steps.length} 个调用步骤`, `${flow.steps.length} flow steps`)}
        </span>

        <button
          type="button"
          onClick={() => {
            if (!confirmDeleteFlow) {
              setConfirmDeleteFlow(true);
              return;
            }
            deleteFlow(flow.id);
            setConfirmDeleteFlow(false);
          }}
          className={`inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-[11.5px] font-medium transition ${
            confirmDeleteFlow
              ? 'border border-rose-500/40 bg-rose-500/20 text-rose-400'
              : `${mutedText} hover:bg-rose-500/15 hover:text-rose-400`
          }`}
          title={tr('从模型中永久删除当前业务链路', 'Permanently delete this flow from model')}
        >
          <Trash2 className="h-3.5 w-3.5" />
          <span>{confirmDeleteFlow ? tr('再次点击确认删除', 'Click again to delete') : tr('删除链路', 'Delete Flow')}</span>
        </button>
      </div>
    </aside>
  );
}
