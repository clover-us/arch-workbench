import React, { useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  Crosshair,
  Eye,
  EyeOff,
  GitCompareArrows,
  Ghost,
  History,
  Loader2,
  RefreshCw,
  RotateCcw,
  X,
} from 'lucide-react';
import type { VisualDiffOverlay } from '../../core/engine/visualDiff';
import type { ThemeMode, VisualDiffState } from '../../store/useWorkspaceStore';
import { useI18n } from '../../utils/i18n';

interface VisualDiffGhostsSvgProps {
  overlay: VisualDiffOverlay;
  theme: ThemeMode;
  showRemovedGhosts: boolean;
}

/**
 * 在 SVG 根 `<g transform>` 内渲染已删除实体与已删除关系的红色虚线残影。
 * 纯视觉只读图层：绝不修改 WorkspaceState，也不参与 A* 路由重算。
 */
export const VisualDiffGhostsSvg = React.memo(function VisualDiffGhostsSvg({
  overlay,
  theme,
  showRemovedGhosts,
}: VisualDiffGhostsSvgProps) {
  const { tr } = useI18n();
  if (!showRemovedGhosts) return null;
  if (overlay.removedGhostNodes.length === 0 && overlay.removedGhostEdges.length === 0) {
    return null;
  }

  const isDark = theme === 'dark';
  const ghostFill = isDark ? 'rgba(244, 63, 94, 0.08)' : 'rgba(244, 63, 94, 0.06)';
  const ghostStroke = '#F43F5E';
  const ghostText = isDark ? '#FDA4AF' : '#BE123C';
  const pillBg = isDark ? '#4C0519' : '#FFE4E6';

  return (
    <g data-layer="visual-diff-ghosts" pointerEvents="none">
      {/* 已删除关系的红色虚线残影 */}
      {overlay.removedGhostEdges.map((ghost) => {
        if (ghost.points.length < 2) return null;
        const d = ghost.points
          .map((pt, idx) => `${idx === 0 ? 'M' : 'L'} ${pt.x} ${pt.y}`)
          .join(' ');
        const pillW = Math.max(44, ghost.labelText.length * 6.4 + 14);
        return (
          <g key={`ghost-edge-${ghost.relation.id}`} opacity={0.78}>
            <path
              d={d}
              fill="none"
              stroke={ghostStroke}
              strokeWidth={1.8}
              strokeDasharray="6 4"
              strokeLinecap="round"
            />
            <g transform={`translate(${ghost.labelPoint.x}, ${ghost.labelPoint.y})`}>
              <rect
                x={-pillW / 2}
                y={-9}
                width={pillW}
                height={18}
                rx={5}
                fill={pillBg}
                stroke={ghostStroke}
                strokeWidth={0.9}
              />
              <text
                x={0}
                y={3.5}
                textAnchor="middle"
                fill={ghostText}
                fontSize={9.5}
                fontWeight={600}
                className="font-mono"
              >
                {ghost.labelText}
              </text>
            </g>
          </g>
        );
      })}

      {/* 已删除实体的红色虚线残影卡片 */}
      {overlay.removedGhostNodes.map((ghost) => {
        const badgeText = ghost.reason === 'deleted_from_model' ? '- DEL' : '- HID';
        return (
          <g
            key={`ghost-node-${ghost.entity.id}`}
            data-testid={`visual-diff-ghost-${ghost.entity.id}`}
            transform={`translate(${ghost.node.x}, ${ghost.node.y})`}
            opacity={0.72}
          >
            <rect
              x={0}
              y={0}
              width={ghost.width}
              height={ghost.height}
              rx={8}
              ry={8}
              fill={ghostFill}
              stroke={ghostStroke}
              strokeWidth={1.8}
              strokeDasharray="6 4"
            />
            <text
              x={14}
              y={22}
              fill={ghostStroke}
              fontSize={9.5}
              fontWeight={600}
              className="font-mono uppercase"
            >
              {ghost.entity.kind} · {ghost.entity.id}
            </text>
            <text
              x={14}
              y={42}
              fill={ghostText}
              fontSize={13}
              fontWeight={600}
              textDecoration="line-through"
            >
              {ghost.entity.name.length > 22
                ? `${ghost.entity.name.slice(0, 21)}…`
                : ghost.entity.name}
            </text>
            {ghost.height >= 64 && (
              <text
                x={14}
                y={60}
                fill={ghostText}
                fontSize={10}
                opacity={0.8}
                className="font-mono"
              >
                {ghost.reason === 'deleted_from_model'
                  ? tr('已从语义模型删除', 'Deleted from semantic model')
                  : tr('已从当前视图移除', 'Removed from current view')}
              </text>
            )}
            <g transform={`translate(${Math.max(4, ghost.width - 52)}, -10)`}>
              <rect
                x={0}
                y={0}
                width={48}
                height={17}
                rx={8.5}
                fill={pillBg}
                stroke={ghostStroke}
                strokeWidth={1.1}
              />
              <text
                x={24}
                y={11.5}
                textAnchor="middle"
                fill={ghostText}
                fontSize={9}
                fontWeight={700}
                className="font-mono"
              >
                {badgeText}
              </text>
            </g>
          </g>
        );
      })}
    </g>
  );
});

interface VisualDiffFloatingBarProps {
  visualDiff: VisualDiffState;
  overlay: VisualDiffOverlay | null;
  selectedEntityId: string | null;
  selectedEdgeId: string | null;
  theme: ThemeMode;
  topOffsetPx?: number;
  onSwitchRef: (baseRef: string) => void;
  onRefresh: () => void;
  onToggleDimUnchanged: () => void;
  onToggleRemovedGhosts: () => void;
  onRollbackToBase: () => void;
  onOpenVersionHistory: () => void;
  onClose: () => void;
  onFocusEntity: (entityId: string) => void;
  onSwitchView: (viewId: string) => void;
}

/**
 * 悬浮式可视化架构 Diff 审阅胶囊（不挤压画布面积，Zen 模式自动隐藏）。
 */
export function VisualDiffFloatingBar({
  visualDiff,
  overlay,
  selectedEntityId,
  selectedEdgeId,
  theme,
  topOffsetPx = 52,
  onSwitchRef,
  onRefresh,
  onToggleDimUnchanged,
  onToggleRemovedGhosts,
  onRollbackToBase,
  onOpenVersionHistory,
  onClose,
  onFocusEntity,
  onSwitchView,
}: VisualDiffFloatingBarProps) {
  const { tr } = useI18n();
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [customRefDraft, setCustomRefDraft] = useState('');
  const [confirmRollback, setConfirmRollback] = useState(false);

  if (!visualDiff.active) return null;

  const isDark = theme === 'dark';
  const pillClass = isDark
    ? 'border-emerald-500/40 bg-[#111827]/95 text-slate-100 shadow-2xl shadow-black/50'
    : 'border-emerald-500/45 bg-white/95 text-slate-800 shadow-xl shadow-slate-900/10';
  const panelClass = isDark
    ? 'border-[#1F2937] bg-[#111827]/96 text-slate-200 shadow-2xl shadow-black/60'
    : 'border-slate-200 bg-white/96 text-slate-800 shadow-2xl shadow-slate-900/15';
  const borderClass = isDark ? 'border-slate-700' : 'border-slate-300';

  const summary = overlay?.semanticDiff.summary;
  const totalAdded = (summary?.entitiesAdded ?? 0) + (summary?.relationsAdded ?? 0);
  const totalModified = (summary?.entitiesModified ?? 0) + (summary?.relationsModified ?? 0);
  const totalRemoved = (summary?.entitiesRemoved ?? 0) + (summary?.relationsRemoved ?? 0);

  // 当前选中节点/边的内联变更详情
  const selectedChanges =
    selectedEntityId !== null && overlay !== null
      ? overlay.nodeChangesById.get(selectedEntityId)
      : selectedEdgeId !== null && overlay !== null
        ? overlay.relationChangesById.get(selectedEdgeId)
        : undefined;

  return (
    <div
      data-testid="visual-diff-bar"
      style={{ top: `${topOffsetPx}px` }}
      className="pointer-events-none fixed inset-x-0 z-30 flex flex-col items-center gap-2 px-14"
    >
      {/* 主悬浮控制胶囊（全元素统一 h-6 = 24px 单行中心线对齐，中文按钮使用 font-sans 避免 Windows 等宽中文字体基线偏移） */}
      <div
        className={`pointer-events-auto flex max-w-full flex-nowrap items-center gap-1.5 overflow-x-auto whitespace-nowrap rounded-full border px-3 py-1.5 font-sans text-[11px] leading-none backdrop-blur-xl ${pillClass}`}
      >
        <span className="inline-flex h-6 shrink-0 items-center gap-1.5 font-mono font-semibold leading-none text-emerald-400">
          <GitCompareArrows className="h-3.5 w-3.5 shrink-0" />
          <span className="leading-none">Visual Diff</span>
        </span>

        {/* 对比基准选择器（会话基线 + Git refs / 本地快照） */}
        <select
          data-testid="visual-diff-ref-select"
          value={
            visualDiff.availableRefs.some((r) => r.refName === visualDiff.baseRef)
              ? visualDiff.baseRef
              : '__custom__'
          }
          onChange={(e) => {
            const val = e.target.value;
            if (val !== '__custom__') {
              setConfirmRollback(false);
              onSwitchRef(val);
            }
          }}
          className={`h-6 max-w-[190px] shrink-0 rounded-full border px-2.5 py-0 font-mono text-[11px] leading-none outline-none ${borderClass} ${
            isDark ? 'bg-[#0B0F17] text-slate-100' : 'bg-slate-50 text-slate-900'
          }`}
        >
          {visualDiff.availableRefs.map((opt) => (
            <option key={opt.refName} value={opt.refName}>
              vs {opt.label}
            </option>
          ))}
          {!visualDiff.availableRefs.some((r) => r.refName === visualDiff.baseRef) && (
            <option value="__custom__">vs {visualDiff.baseRef}</option>
          )}
        </select>

        {visualDiff.loading ? (
          <span className="inline-flex h-6 shrink-0 items-center gap-1 text-[11px] leading-none text-sky-400">
            <Loader2 className="h-3 w-3 shrink-0 animate-spin" />
            <span className="leading-none">{tr('加载快照…', 'Loading snapshot…')}</span>
          </span>
        ) : visualDiff.error !== null ? (
          <span
            className="inline-flex h-6 max-w-[240px] items-center truncate leading-none text-rose-400"
            title={visualDiff.error}
          >
            {visualDiff.error}
          </span>
        ) : (
          <button
            type="button"
            data-testid="visual-diff-toggle-details"
            onClick={() => setDetailsOpen((o) => !o)}
            className={`inline-flex h-6 shrink-0 items-center gap-1.5 rounded-full border px-2.5 font-mono text-[11px] tabular-nums leading-none transition ${
              detailsOpen
                ? 'border-sky-500/50 bg-sky-500/15 text-sky-300'
                : `${borderClass} hover:bg-slate-500/15`
            }`}
            title={tr('展开/收起架构变更明细清单', 'Toggle architecture diff details')}
          >
            <span className="font-semibold leading-none text-emerald-400">+{totalAdded}</span>
            <span className="font-semibold leading-none text-amber-400">~{totalModified}</span>
            <span className="font-semibold leading-none text-rose-400">-{totalRemoved}</span>
            {detailsOpen ? (
              <ChevronUp className="h-3 w-3 shrink-0 opacity-70" />
            ) : (
              <ChevronDown className="h-3 w-3 shrink-0 opacity-70" />
            )}
          </button>
        )}

        <span className={`h-3.5 w-px shrink-0 ${isDark ? 'bg-slate-700' : 'bg-slate-300'}`} />

        <button
          type="button"
          onClick={onToggleDimUnchanged}
          className={`inline-flex h-6 shrink-0 items-center gap-1 rounded-full px-2.5 text-[11px] leading-none transition ${
            visualDiff.dimUnchanged
              ? 'bg-sky-500/20 text-sky-400'
              : 'opacity-70 hover:bg-slate-500/15 hover:opacity-100'
          }`}
          title={tr('淡化未变更节点与连线以突出差异', 'Dim unchanged nodes & edges to highlight changes')}
        >
          {visualDiff.dimUnchanged ? (
            <Eye className="h-3 w-3 shrink-0" />
          ) : (
            <EyeOff className="h-3 w-3 shrink-0" />
          )}
          <span className="leading-none">{tr('聚焦差异', 'Focus Diff')}</span>
        </button>

        <button
          type="button"
          onClick={onToggleRemovedGhosts}
          className={`inline-flex h-6 shrink-0 items-center gap-1 rounded-full px-2.5 text-[11px] leading-none transition ${
            visualDiff.showRemovedGhosts
              ? 'bg-rose-500/20 text-rose-400'
              : 'opacity-70 hover:bg-slate-500/15 hover:opacity-100'
          }`}
          title={tr('显隐已删除实体与关系的红色虚线残影', 'Toggle dashed ghost outlines for removed items')}
        >
          <Ghost className="h-3 w-3 shrink-0" />
          <span className="leading-none">{tr('删除残影', 'Ghosts')}</span>
        </button>

        {!visualDiff.loading && visualDiff.error === null && visualDiff.baseWorkspace !== null && (
          <>
            <span className={`h-3.5 w-px shrink-0 ${isDark ? 'bg-slate-700' : 'bg-slate-300'}`} />
            {confirmRollback ? (
              <div className="inline-flex h-6 shrink-0 items-center gap-1">
                <button
                  type="button"
                  data-testid="visual-diff-confirm-rollback"
                  onClick={() => {
                    setConfirmRollback(false);
                    onRollbackToBase();
                  }}
                  className="inline-flex h-6 items-center gap-1 rounded-full bg-amber-500 px-2.5 text-[11px] font-semibold leading-none text-slate-950 transition hover:bg-amber-400"
                >
                  <span className="leading-none">{tr('确认回退', 'Confirm')}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmRollback(false)}
                  className="inline-flex h-6 items-center rounded-full px-2 text-[11px] leading-none opacity-75 hover:bg-slate-500/20 hover:opacity-100"
                >
                  <span className="leading-none">{tr('取消', 'Cancel')}</span>
                </button>
              </div>
            ) : (
              <button
                type="button"
                data-testid="visual-diff-rollback-btn"
                onClick={() => setConfirmRollback(true)}
                className="inline-flex h-6 shrink-0 items-center gap-1 rounded-full px-2.5 text-[11px] leading-none text-amber-400 transition hover:bg-amber-500/15"
                title={tr(
                  `安全回退 .arch/ 至当前对比基线 (${visualDiff.baseLabel})，不改动业务代码`,
                  `Safely rollback .arch/ to baseline (${visualDiff.baseLabel}) without touching app code`,
                )}
              >
                <RotateCcw className="h-3 w-3 shrink-0" />
                <span className="leading-none">{tr('回退此版', 'Rollback')}</span>
              </button>
            )}
          </>
        )}

        <button
          type="button"
          onClick={onOpenVersionHistory}
          className="inline-flex h-6 shrink-0 items-center gap-1 rounded-full px-2.5 text-[11px] leading-none text-sky-400 transition hover:bg-sky-500/15"
          title={tr('打开架构版本管理（保存新版本 / 查看历史）', 'Open Version History (save / browse)')}
        >
          <History className="h-3 w-3 shrink-0" />
          <span className="leading-none">{tr('版本', 'Versions')}</span>
        </button>

        <button
          type="button"
          onClick={onRefresh}
          className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full opacity-70 transition hover:bg-slate-500/20 hover:opacity-100"
          title={tr('刷新当前对比快照', 'Refresh diff baseline')}
        >
          <RefreshCw className="h-3 w-3 shrink-0" />
        </button>

        <button
          type="button"
          data-testid="visual-diff-close-btn"
          onClick={onClose}
          className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full opacity-70 transition hover:bg-rose-500/20 hover:text-rose-400 hover:opacity-100"
          title={tr('退出画布 Diff 模式 (Esc)', 'Exit Visual Diff (Esc)')}
        >
          <X className="h-3.5 w-3.5 shrink-0" />
        </button>
      </div>

      {/* 选中变更节点/边时的轻量内联变更摘要条 */}
      {selectedChanges !== undefined && selectedChanges.length > 0 && !detailsOpen && (
        <div
          className={`pointer-events-auto max-w-[560px] rounded-xl border px-3 py-1.5 font-mono text-[10.5px] backdrop-blur-xl ${panelClass}`}
        >
          <span className="mr-2 font-semibold text-amber-400">
            {tr(
              `变更详情 (${selectedEntityId ?? selectedEdgeId}):`,
              `Changes (${selectedEntityId ?? selectedEdgeId}):`,
            )}
          </span>
          <span className="opacity-90">{selectedChanges.join(' · ')}</span>
        </div>
      )}

      {/* 可展开的悬浮变更明细面板（支持自定义 Git Ref 输入 + 跨视图跳转 + 画布点击定位） */}
      {detailsOpen && overlay !== null && (
        <div
          data-testid="visual-diff-details-popover"
          className={`pointer-events-auto w-[480px] max-w-[92vw] rounded-2xl border p-3 font-mono text-[11px] backdrop-blur-xl ${panelClass}`}
        >
          {/* 自定义 Git Ref 快捷输入（仅在有 Git 引用时提供） */}
          {visualDiff.availableRefs.some((r) => r.kind !== 'baseline') && (
            <form
              className="mb-2.5 flex items-center gap-1.5"
              onSubmit={(e) => {
                e.preventDefault();
                const trimmed = customRefDraft.trim();
                if (trimmed !== '') {
                  onSwitchRef(trimmed);
                  setCustomRefDraft('');
                }
              }}
            >
              <input
                type="text"
                value={customRefDraft}
                onChange={(e) => setCustomRefDraft(e.target.value)}
                placeholder={tr(
                  '输入任意 Git 分支 / Tag / Commit SHA 回车对比…',
                  'Enter any Git branch / tag / commit SHA and press Enter…',
                )}
                className={`flex-1 rounded-lg border px-2.5 py-1 text-[10.5px] outline-none ${borderClass} ${
                  isDark ? 'bg-[#0B0F17] text-slate-100' : 'bg-slate-50 text-slate-900'
                }`}
              />
              <button
                type="submit"
                className="rounded-lg border border-sky-500/40 bg-sky-500/15 px-2.5 py-1 text-[10.5px] font-semibold text-sky-400 hover:bg-sky-500/25"
              >
                {tr('对比', 'Diff')}
              </button>
            </form>
          )}

          {/* 其他存在变更的视图跳转胶囊 */}
          {overlay.otherViewsWithChanges.length > 0 && (
            <div className="mb-2.5 flex flex-wrap items-center gap-1.5">
              <span className="text-[10px] opacity-60">{tr('其他变更视图:', 'Other changed views:')}</span>
              {overlay.otherViewsWithChanges.map((v) => (
                <button
                  key={v.viewId}
                  type="button"
                  onClick={() => onSwitchView(v.viewId)}
                  className="inline-flex items-center gap-1 rounded-full border border-sky-500/35 bg-sky-500/10 px-2 py-0.5 text-[10px] text-sky-400 hover:bg-sky-500/20"
                >
                  <span>{v.viewName}</span>
                  <span className="opacity-80">({v.totalCount})</span>
                </button>
              ))}
            </div>
          )}

          {/* 变更明细列表 */}
          <div className="scroll-stable max-h-64 space-y-1.5 overflow-y-auto">
            {overlay.entries.length === 0 ? (
              <div className="py-4 text-center text-[11px] opacity-65">
                {tr(
                  `与「${visualDiff.baseLabel}」相比，当前模型无语义变更。`,
                  `No semantic changes compared to "${visualDiff.baseLabel}".`,
                )}
              </div>
            ) : (
              overlay.entries.map((entry) => {
                const badgeCls =
                  entry.status === 'added'
                    ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-400'
                    : entry.status === 'modified'
                      ? 'border-amber-500/40 bg-amber-500/15 text-amber-400'
                      : 'border-rose-500/40 bg-rose-500/15 text-rose-400';
                const statusTag =
                  entry.status === 'added' ? '+ NEW' : entry.status === 'modified' ? '~ MOD' : '- DEL';
                return (
                  <div
                    key={`${entry.targetKind}-${entry.status}-${entry.id}`}
                    className={`rounded-lg border p-2 ${
                      isDark ? 'border-slate-800 bg-white/[0.02]' : 'border-slate-200 bg-slate-50/70'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-1.5">
                        <span className={`shrink-0 rounded border px-1 py-0.5 text-[9px] font-bold ${badgeCls}`}>
                          {statusTag}
                        </span>
                        <span className="truncate font-semibold">{entry.name}</span>
                        <span className="truncate text-[9.5px] opacity-60">{entry.subtitle}</span>
                      </div>
                      {entry.targetKind === 'entity' && entry.status !== 'removed' && (
                        <button
                          type="button"
                          onClick={() => onFocusEntity(entry.id)}
                          className="inline-flex shrink-0 items-center gap-1 rounded border border-sky-500/35 px-1.5 py-0.5 text-[9.5px] text-sky-400 hover:bg-sky-500/15"
                        >
                          <Crosshair className="h-2.5 w-2.5" />
                          <span>{tr('定位', 'Locate')}</span>
                        </button>
                      )}
                    </div>
                    {entry.changes.length > 0 && (
                      <div className="mt-1 text-[10px] leading-snug opacity-75">
                        {entry.changes.join(' · ')}
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
}
