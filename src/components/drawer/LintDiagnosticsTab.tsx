import { useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  FlaskConical,
  Sparkles,
  Undo2,
} from 'lucide-react';
import { useWorkspaceStore } from '../../store/useWorkspaceStore';

export function LintDiagnosticsTab() {
  const validationReport = useWorkspaceStore((s) => s.validationReport);
  const lastPersistError = useWorkspaceStore((s) => s.lastPersistError);
  const theme = useWorkspaceStore((s) => s.theme);
  const runHealWorkspace = useWorkspaceStore((s) => s.runHealWorkspace);
  const injectSoftWarningTest = useWorkspaceStore((s) => s.injectSoftWarningTest);
  const injectCycleHardErrorTest = useWorkspaceStore((s) => s.injectCycleHardErrorTest);
  const recoverCycleHardErrorTest = useWorkspaceStore((s) => s.recoverCycleHardErrorTest);
  const runDeterministicSanitizeTest = useWorkspaceStore((s) => s.runDeterministicSanitizeTest);
  const openDrawer = useWorkspaceStore((s) => s.openDrawer);

  const [actionBanner, setActionBanner] = useState<string | null>(null);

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

  return (
    <div className="flex h-full w-full flex-col overflow-hidden">
      {/* 顶部工具栏：一键自愈 + 角落契约测试触发器 */}
      <div className={`flex flex-wrap items-center justify-between gap-2 border-b px-3 py-1.5 font-mono text-[11px] ${borderClass}`}>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void handleHeal()}
            disabled={validationReport.warnings.length === 0}
            className="flex items-center gap-1 rounded bg-emerald-500 px-2.5 py-1 text-[10.5px] font-semibold text-slate-950 transition hover:bg-emerald-400 disabled:opacity-35"
          >
            <Sparkles className="h-3 w-3" />
            <span>一键自愈 ({validationReport.warnings.length})</span>
          </button>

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

        {/* 角落测试工具 */}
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
        {validationReport.errors.length === 0 && validationReport.warnings.length === 0 ? (
          <div className="flex items-center gap-2 text-emerald-400">
            <CheckCircle2 className="h-4 w-4" />
            <span>0 Hard Errors · 0 Soft Warnings — 所有契约不变量与分区规则校验通过。</span>
          </div>
        ) : (
          <div className="space-y-2">
            {validationReport.errors.map((err, idx) => (
              <div
                key={`err-${err.code}-${idx}`}
                className="rounded-lg border border-rose-500/35 bg-rose-500/10 p-2.5"
              >
                <div className="flex items-center gap-2 text-rose-400">
                  <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                  <span className="font-semibold">{err.code}</span>
                  {err.filePath !== undefined && (
                    <span className="opacity-75">({err.filePath})</span>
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

            {validationReport.warnings.map((warn, idx) => (
              <div
                key={`warn-${warn.code}-${idx}`}
                className="rounded-lg border border-amber-500/35 bg-amber-500/10 p-2.5"
              >
                <div className="flex items-center gap-2 text-amber-400">
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                  <span className="font-semibold">{warn.code}</span>
                  {warn.filePath !== undefined && (
                    <span className="opacity-75">({warn.filePath})</span>
                  )}
                </div>
                <div className="mt-1 text-[11px] opacity-90">{warn.message}</div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
