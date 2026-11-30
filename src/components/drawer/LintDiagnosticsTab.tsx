import { useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Crosshair,
  FlaskConical,
  LayoutGrid,
  Sparkles,
  Undo2,
} from 'lucide-react';
import { applyEnvironmentOverlayToModel } from '../../core/engine/overlays';
import { useWorkspaceStore } from '../../store/useWorkspaceStore';
import { getCachedViewCanvasLint } from '../../utils/canvasLintCache';

type LintFilterTab = 'all' | 'contract' | 'canvas';

export function LintDiagnosticsTab() {
  const workspace = useWorkspaceStore((s) => s.workspace);
  const activeViewId = useWorkspaceStore((s) => s.activeViewId);
  const activeEnvOverlayId = useWorkspaceStore((s) => s.activeEnvOverlayId);
  const validationReport = useWorkspaceStore((s) => s.validationReport);
  const lastPersistError = useWorkspaceStore((s) => s.lastPersistError);
  const theme = useWorkspaceStore((s) => s.theme);
  const runHealWorkspace = useWorkspaceStore((s) => s.runHealWorkspace);
  const focusCanvasTarget = useWorkspaceStore((s) => s.focusCanvasTarget);
  const autoLayoutActiveView = useWorkspaceStore((s) => s.autoLayoutActiveView);
  const injectSoftWarningTest = useWorkspaceStore((s) => s.injectSoftWarningTest);
  const injectCycleHardErrorTest = useWorkspaceStore((s) => s.injectCycleHardErrorTest);
  const recoverCycleHardErrorTest = useWorkspaceStore((s) => s.recoverCycleHardErrorTest);
  const runDeterministicSanitizeTest = useWorkspaceStore((s) => s.runDeterministicSanitizeTest);
  const openDrawer = useWorkspaceStore((s) => s.openDrawer);

  const [actionBanner, setActionBanner] = useState<string | null>(null);
  const [filterTab, setFilterTab] = useState<LintFilterTab>('all');

  const activeView = workspace.views[activeViewId];
  const effectiveModel = useMemo(
    () => applyEnvironmentOverlayToModel(workspace.model, activeEnvOverlayId),
    [workspace.model, activeEnvOverlayId],
  );
  // 仅依赖已提交的 model 与 activeView，并与 BottomStatusBar 共享 WeakMap 缓存，避免重复 A* 路由
  const canvasLint = useMemo(
    () => getCachedViewCanvasLint(effectiveModel, activeView),
    [effectiveModel, activeView],
  );

  const canvasWarnings = canvasLint?.warnings ?? [];
  const contractCount = validationReport.errors.length + validationReport.warnings.length;
  const canvasCount = canvasWarnings.length;

  const isDark = theme === 'dark';
  const borderClass = isDark ? 'border-[#1F2937]' : 'border-slate-200';
  const mutedText = isDark ? 'text-slate-400' : 'text-slate-500';
  const hasCycleErr = validationReport.errors.some((e) => e.code === 'E_PARENT_CYCLE');

  const handleHeal = async (): Promise<void> => {
    const res = await runHealWorkspace();
    if (res.fixedCount === 0) {
      setActionBanner('当前无可自愈的 Soft Warning。');
    } else {
      setActionBanner(`已完成一键自愈（修复 ${res.fixedCount} 项）：${res.fixedSummary.join('；')}`);
    }
  };

  const handleAutoLayoutFix = (): void => {
    const res = autoLayoutActiveView('auto');
    setActionBanner(
      `已自动选择最佳布局（${res.direction}，重排 ${res.movedCount} 个节点 / ${res.layerCount} 层），仅更新当前视图坐标。`,
    );
  };

  const showContract = filterTab === 'all' || filterTab === 'contract';
  const showCanvas = filterTab === 'all' || filterTab === 'canvas';

  return (
    <div className="flex h-full w-full flex-col overflow-hidden">
      {/* 顶部工具栏：分段筛选 + 一键自愈 + 画布一键排版修复 + 角落契约测试触发器 */}
      <div className={`flex flex-wrap items-center justify-between gap-2 border-b px-3 py-1.5 font-mono text-[11px] ${borderClass}`}>
        <div className="flex flex-wrap items-center gap-2">
          <div className={`inline-flex items-center rounded border p-0.5 text-[10px] ${borderClass}`}>
            {(
              [
                { id: 'all', label: `全部 (${contractCount + canvasCount})` },
                { id: 'contract', label: `契约 (${contractCount})` },
                { id: 'canvas', label: `画布可读性 (${canvasCount})` },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setFilterTab(tab.id)}
                className={`rounded px-2 py-0.5 transition ${
                  filterTab === tab.id
                    ? 'bg-sky-500/20 text-sky-400 font-semibold'
                    : `${mutedText} hover:text-slate-200`
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => void handleHeal()}
            disabled={validationReport.warnings.length === 0}
            className="flex items-center gap-1 rounded bg-emerald-500 px-2.5 py-1 text-[10.5px] font-semibold text-slate-950 transition hover:bg-emerald-400 disabled:opacity-35"
          >
            <Sparkles className="h-3 w-3" />
            <span>一键自愈 ({validationReport.warnings.length})</span>
          </button>

          {canvasCount > 0 && (
            <button
              type="button"
              onClick={handleAutoLayoutFix}
              className="flex items-center gap-1 rounded border border-sky-500/40 bg-sky-500/15 px-2.5 py-1 text-[10.5px] text-sky-400 transition hover:bg-sky-500/25"
              title="智能评估重叠/穿卡/交叉线与画幅比例，自动选择最佳分层布局"
            >
              <LayoutGrid className="h-3 w-3" />
              <span>一键自动布局</span>
            </button>
          )}

          {hasCycleErr && (
            <button
              type="button"
              onClick={() => {
                void recoverCycleHardErrorTest();
                setActionBanner('已解除测试注入的 parentId 成环硬错误并恢复正常写盘。');
              }}
              className="flex items-center gap-1 rounded border border-rose-500/50 bg-rose-500/15 px-2 py-1 text-[10.5px] text-rose-400 hover:bg-rose-500/25"
            >
              <Undo2 className="h-3 w-3" />
              <span>恢复成环测试</span>
            </button>
          )}
        </div>

        {/* 角落测试工具（仅开发态可见，避免生产环境误点污染真实 .arch/ 工作区） */}
        {import.meta.env?.DEV === true && (
        <div className="flex items-center gap-1.5">
          <span className={`flex items-center gap-1 text-[10px] ${mutedText}`}>
            <FlaskConical className="h-3 w-3" />
            测试：
          </span>
          <button
            type="button"
            onClick={() => {
              void injectSoftWarningTest();
              setActionBanner('已注入悬空视图节点与分区错位软警告（画布保持降级渲染，可点击「一键自愈」修复）。');
            }}
            className={`rounded border px-2 py-0.5 text-[10px] transition ${borderClass} hover:bg-amber-500/15 hover:text-amber-400`}
          >
            注入软警告
          </button>
          <button
            type="button"
            onClick={() => {
              void injectCycleHardErrorTest();
              setActionBanner('已注入 dom_trade -> svc_order -> dom_trade 成环硬错误，写盘入口已硬阻断。');
            }}
            className={`rounded border px-2 py-0.5 text-[10px] transition ${borderClass} hover:bg-rose-500/15 hover:text-rose-400`}
          >
            注入成环硬错误
          </button>
          <button
            type="button"
            onClick={async () => {
              await runDeterministicSanitizeTest();
              setActionBanner('已注入浮点坐标 (380.49, 199.8) 与默认值并落盘，已自动清洗取整并省略默认值。');
              openDrawer('yaml');
            }}
            className={`rounded border px-2 py-0.5 text-[10px] transition ${borderClass} hover:bg-sky-500/15 hover:text-sky-400`}
          >
            测试确定性清洗
          </button>
        </div>
        )}
      </div>

      {lastPersistError !== null && (
        <div className="border-b border-rose-500/30 bg-rose-500/10 px-3 py-1.5 font-mono text-[11px] text-rose-400">
          写盘硬阻断：{lastPersistError}
        </div>
      )}

      {actionBanner !== null && (
        <div className={`border-b px-3 py-1 font-mono text-[10.5px] text-sky-400 ${borderClass}`}>
          {actionBanner}
        </div>
      )}

      {/* 诊断清单 */}
      <div className="flex-1 overflow-y-auto p-3 font-mono text-[11px]">
        {((showContract ? contractCount : 0) + (showCanvas ? canvasCount : 0)) === 0 ? (
          <div className="flex items-center gap-2 text-emerald-400">
            <CheckCircle2 className="h-4 w-4" />
            <span>
              {filterTab === 'canvas'
                ? `当前视图 "${activeView?.name ?? activeViewId}" 0 重叠 · 0 穿卡 · 0 标签碰撞 · 0 离群节点。`
                : '0 Hard Errors · 0 Soft Warnings · 0 画布可读性告警 — 契约与排版均健康。'}
            </span>
          </div>
        ) : (
          <div className="space-y-2">
            {showContract &&
              validationReport.errors.map((err, idx) => (
                <div
                  key={`err-${err.code}-${idx}`}
                  className="rounded-lg border border-rose-500/35 bg-rose-500/10 p-2.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-rose-400">
                      <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                      <span className="font-semibold">{err.code}</span>
                      {err.filePath !== undefined && (
                        <span className="opacity-75">({err.filePath})</span>
                      )}
                    </div>
                    {err.targetId !== undefined && (
                      <button
                        type="button"
                        onClick={() => focusCanvasTarget(err.targetId!)}
                        className="inline-flex items-center gap-1 rounded border border-rose-500/40 px-1.5 py-0.5 text-[10px] text-rose-300 hover:bg-rose-500/20"
                      >
                        <Crosshair className="h-3 w-3" />
                        <span>定位</span>
                      </button>
                    )}
                  </div>
                  <div className="mt-1 text-[11px] opacity-90">{err.message}</div>
                  {err.cyclePath !== undefined && (
                    <div className="mt-1 text-[10.5px] text-rose-300">
                      环路路径：{err.cyclePath.join(' → ')}
                    </div>
                  )}
                </div>
              ))}

            {showContract &&
              validationReport.warnings.map((warn, idx) => (
                <div
                  key={`warn-${warn.code}-${idx}`}
                  className="rounded-lg border border-amber-500/35 bg-amber-500/10 p-2.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-amber-400">
                      <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                      <span className="font-semibold">{warn.code}</span>
                      {warn.filePath !== undefined && (
                        <span className="opacity-75">({warn.filePath})</span>
                      )}
                    </div>
                    {warn.targetId !== undefined && (
                      <button
                        type="button"
                        onClick={() => focusCanvasTarget(warn.targetId!)}
                        className="inline-flex items-center gap-1 rounded border border-amber-500/40 px-1.5 py-0.5 text-[10px] text-amber-300 hover:bg-amber-500/20"
                      >
                        <Crosshair className="h-3 w-3" />
                        <span>定位</span>
                      </button>
                    )}
                  </div>
                  <div className="mt-1 text-[11px] opacity-90">{warn.message}</div>
                </div>
              ))}

            {showCanvas && canvasCount > 0 && (
              <div className="space-y-2 pt-1">
                {filterTab === 'all' && (
                  <div className={`flex items-center justify-between text-[10px] uppercase tracking-wider ${mutedText}`}>
                    <span>
                      画布可读性诊断 ({canvasLint?.viewName ?? activeViewId}) · 交叉线{' '}
                      {canvasLint?.crossingCount ?? 0}
                    </span>
                    <span>
                      重叠 {canvasLint?.overlapCount ?? 0} · 穿卡{' '}
                      {canvasLint?.cardPenetrationCount ?? 0} · 标签压卡{' '}
                      {canvasLint?.labelCollisionCount ?? 0} · 离群{' '}
                      {canvasLint?.outlierCount ?? 0}
                    </span>
                  </div>
                )}
                {canvasWarnings.map((cw, idx) => (
                  <div
                    key={`canvas-${cw.code}-${idx}`}
                    className="rounded-lg border border-sky-500/30 bg-sky-500/10 p-2.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 text-sky-400">
                        <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                        <span className="font-semibold">{cw.code}</span>
                        {cw.targetId !== undefined && (
                          <span className="opacity-75">[{cw.targetId}]</span>
                        )}
                      </div>
                      {cw.targetId !== undefined && (
                        <button
                          type="button"
                          onClick={() => {
                            const ok = focusCanvasTarget(cw.targetId!);
                            if (!ok) {
                              setActionBanner(`目标 "${cw.targetId}" 当前视图中不可直接聚焦。`);
                            }
                          }}
                          className="inline-flex items-center gap-1 rounded border border-sky-500/40 px-1.5 py-0.5 text-[10px] text-sky-300 hover:bg-sky-500/20"
                          title="在画布中平滑定位并高亮该目标"
                        >
                          <Crosshair className="h-3 w-3" />
                          <span>定位</span>
                        </button>
                      )}
                    </div>
                    <div className="mt-1 text-[11px] opacity-90">{cw.message}</div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
