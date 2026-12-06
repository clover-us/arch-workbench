import { useMemo, useState } from 'react';
import { AlertCircle, AlertTriangle, Check, CheckCircle2, Code2, Container, Database, FileCode2, FolderOpen, GitBranch, ShieldCheck } from 'lucide-react';
import { evaluateArchitectureRules } from '../../core/engine/fitnessRules';
import { applyEnvironmentOverlayToModel } from '../../core/engine/overlays';
import { getViewDisplayModeMeta } from '../../core/engine/utils/cardMetrics';
import type { ViewDisplayMode } from '../../core/schema/types';
import { useWorkspaceStore, type DrawerTab } from '../../store/useWorkspaceStore';
import { getCachedViewCanvasLint } from '../../utils/canvasLintCache';
import type { ArchCanvasStats } from '../canvas/ArchCanvas';

interface BottomStatusBarProps {
  stats: ArchCanvasStats;
}

export function BottomStatusBar({ stats }: BottomStatusBarProps) {
  const workspace = useWorkspaceStore((s) => s.workspace);
  const activeViewId = useWorkspaceStore((s) => s.activeViewId);
  const activeFlowId = useWorkspaceStore((s) => s.activeFlowId);
  const sequencePreviewMode = useWorkspaceStore((s) => s.sequencePreviewMode);
  const activeEnvOverlayId = useWorkspaceStore((s) => s.activeEnvOverlayId);
  const storageMode = useWorkspaceStore((s) => s.storageMode);
  const nativeRootDir = useWorkspaceStore((s) => s.nativeRootDir);
  const gitBranch = useWorkspaceStore((s) => s.gitBranch);
  const fileStatuses = useWorkspaceStore((s) => s.fileStatuses);
  const validationReport = useWorkspaceStore((s) => s.validationReport);
  const lastPersistError = useWorkspaceStore((s) => s.lastPersistError);
  const lastExternalReloadNotice = useWorkspaceStore((s) => s.lastExternalReloadNotice);
  const driftReport = useWorkspaceStore((s) => s.driftReport);
  const drawerOpen = useWorkspaceStore((s) => s.drawerOpen);
  const drawerTab = useWorkspaceStore((s) => s.drawerTab);
  const theme = useWorkspaceStore((s) => s.theme);
  const toggleDrawerTab = useWorkspaceStore((s) => s.toggleDrawerTab);
  const setActiveViewDisplayMode = useWorkspaceStore((s) => s.setActiveViewDisplayMode);
  const [copiedPath, setCopiedPath] = useState(false);

  const activeView = workspace.views[activeViewId];
  const effectiveModel = useMemo(
    () => applyEnvironmentOverlayToModel(workspace.model, activeEnvOverlayId),
    [workspace.model, activeEnvOverlayId],
  );
  const canvasLintCount = useMemo(
    () => getCachedViewCanvasLint(effectiveModel, activeView)?.warnings.length ?? 0,
    [effectiveModel, activeView],
  );
  const fitnessReport = useMemo(
    () => evaluateArchitectureRules(workspace, { envOverlayId: activeEnvOverlayId }),
    [workspace, activeEnvOverlayId],
  );

  const dirtyCount = fileStatuses.filter((f) => f.dirty).length;
  const errorCount = validationReport.errors.length;
  const warningCount = validationReport.warnings.length;
  const ruleViolationCount = fitnessReport.violations.length;
  const totalLintCount = errorCount + warningCount + canvasLintCount + ruleViolationCount;

  const noiseReductionPct =
    stats.rawEdgeCount > 0
      ? Math.round(((stats.rawEdgeCount - stats.visibleEdgeCount) / stats.rawEdgeCount) * 100)
      : 0;

  const isDark = theme === 'dark';
  const barClass = isDark
    ? 'bg-[#0F172A]/95 border-[#1F2937] text-slate-300'
    : 'bg-slate-100/95 border-slate-200 text-slate-700';

  const tabBtn = (tab: DrawerTab, label: string, icon: React.ReactNode, badge?: string) => {
    const active = drawerOpen && drawerTab === tab;
    return (
      <button
        type="button"
        onClick={() => toggleDrawerTab(tab)}
        title={label}
        aria-label={label}
        className={`inline-flex h-full shrink-0 items-center gap-1.5 whitespace-nowrap px-2 text-[11px] leading-none transition md:px-2.5 ${
          active
            ? 'bg-sky-500/20 text-sky-400 font-medium'
            : isDark
              ? 'hover:bg-slate-800 hover:text-slate-100'
              : 'hover:bg-slate-200/80 hover:text-slate-900'
        }`}
      >
        <span className="inline-flex shrink-0 items-center justify-center">{icon}</span>
        <span className="hidden leading-none md:inline">{label}</span>
        {badge !== undefined && (
          <span className="inline-flex shrink-0 items-center rounded bg-amber-500/20 px-1 py-0.5 font-mono text-[10px] leading-none tabular-nums text-amber-400">
            {badge}
          </span>
        )}
      </button>
    );
  };

  return (
    <div
      data-testid="bottom-status-bar"
      className={`flex h-[28px] w-full shrink-0 items-center justify-between gap-2 overflow-hidden whitespace-nowrap border-t px-3 font-sans text-[11px] leading-none select-none ${barClass}`}
    >
      {/* 左侧：Native Disk + Git 分支 + 视图摘要 + 降噪率 + Lint 实时状态 */}
      <div className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden">
        {storageMode === 'native' && (
          <span className="inline-flex shrink-0 items-center rounded bg-emerald-500/15 px-1.5 py-0.5 font-mono text-[10px] font-semibold leading-none text-emerald-400">
            LOCAL DISK
          </span>
        )}
        {storageMode === 'native' && nativeRootDir !== null && (
          <button
            type="button"
            onClick={() => {
              if (typeof navigator !== 'undefined' && navigator.clipboard !== undefined) {
                void navigator.clipboard.writeText(nativeRootDir);
                setCopiedPath(true);
                window.setTimeout(() => setCopiedPath(false), 1500);
              }
            }}
            className={`hidden max-w-[260px] shrink-0 items-center gap-1 rounded px-1.5 py-0.5 font-mono text-[10px] leading-none transition lg:inline-flex ${
              isDark
                ? 'bg-slate-800/70 text-slate-300 hover:bg-slate-700/80'
                : 'bg-slate-200/80 text-slate-700 hover:bg-slate-300/80'
            }`}
            title={`当前挂载工作区路径（点击复制）：${nativeRootDir}`}
          >
            {copiedPath ? (
              <Check className="h-3 w-3 shrink-0 text-emerald-400" />
            ) : (
              <FolderOpen className="h-3 w-3 shrink-0 opacity-65" />
            )}
            <span className="truncate">{copiedPath ? '已复制路径' : nativeRootDir}</span>
          </button>
        )}
        {gitBranch !== null && (
          <span className="hidden shrink-0 items-center gap-1 rounded bg-sky-500/15 px-1.5 py-0.5 font-mono text-[10px] leading-none text-sky-400 sm:inline-flex">
            <GitBranch className="h-3 w-3 shrink-0" />
            <span className="leading-none">{gitBranch}</span>
          </span>
        )}
        {(() => {
          const isSeq = activeView?.kind === 'flow' || (sequencePreviewMode && activeFlowId !== null);
          if (isSeq) {
            const seqFlowId =
              activeFlowId ?? activeView?.defaultFlowId ?? Object.keys(workspace.model.flows)[0];
            const seqFlow = seqFlowId !== undefined ? workspace.model.flows[seqFlowId] : undefined;
            const stepCount = seqFlow?.steps.length ?? 0;
            const stageCount =
              seqFlow !== undefined ? new Set(seqFlow.steps.map((s) => s.order)).size : 0;
            return (
              <>
                <span className="hidden min-w-0 truncate font-medium leading-none sm:inline">
                  {activeView?.kind === 'flow'
                    ? activeView.name
                    : `时序预览 · ${seqFlow?.name ?? '未选择链路'}`}
                </span>
                <span className="hidden shrink-0 opacity-40 leading-none lg:inline">·</span>
                <span className="hidden shrink-0 whitespace-nowrap tabular-nums leading-none lg:inline">
                  {stageCount} 阶段 / {stepCount} 消息
                </span>
              </>
            );
          }
          return (
            <>
              <span className="hidden min-w-0 truncate font-medium leading-none sm:inline">
                {activeView?.name ?? activeViewId}
              </span>
              <span className="hidden shrink-0 opacity-40 leading-none lg:inline">·</span>
              <span className="hidden shrink-0 whitespace-nowrap tabular-nums leading-none lg:inline">
                {stats.entityCount} 实体
              </span>
              <span className="hidden shrink-0 opacity-40 leading-none lg:inline">·</span>
              <span className="hidden shrink-0 whitespace-nowrap tabular-nums leading-none lg:inline">
                {stats.visibleEdgeCount}/{stats.rawEdgeCount} 边
                {noiseReductionPct > 0 ? ` (-${noiseReductionPct}%)` : ''}
              </span>
            </>
          );
        })()}

        {activeView !== undefined &&
          !(sequencePreviewMode && activeFlowId !== null && activeView.kind !== 'flow') && (() => {
            const curMode: ViewDisplayMode = activeView.displayMode ?? 'standard';
            const meta = getViewDisplayModeMeta(activeView.kind, curMode);
            const cycleOrder: readonly ViewDisplayMode[] = ['compact', 'standard', 'detail', 'auto'];
            const nextMode =
              cycleOrder[(cycleOrder.indexOf(curMode) + 1) % cycleOrder.length] ?? 'standard';
            return (
              <button
                type="button"
                data-testid="status-display-mode-btn"
                onClick={() => setActiveViewDisplayMode(nextMode)}
                title={`当前视图显示模式：${meta.label}（${meta.description}）· 点击循环切换，或在画布右键菜单中精确选择`}
                className={`hidden shrink-0 items-center whitespace-nowrap rounded px-1.5 py-0.5 text-[10px] leading-none transition md:inline-flex ${
                  curMode === 'standard'
                    ? isDark
                      ? 'bg-slate-800/80 text-slate-300 hover:bg-slate-700/80'
                      : 'bg-slate-200/75 text-slate-700 hover:bg-slate-200'
                    : isDark
                      ? 'bg-sky-500/15 text-sky-300 hover:bg-sky-500/25'
                      : 'bg-sky-50 text-sky-700 hover:bg-sky-100'
                }`}
              >
                {meta.shortLabel}
              </button>
            );
          })()}

        <button
          type="button"
          data-testid={lastPersistError !== null ? 'status-persist-error-btn' : 'status-lint-btn'}
          onClick={() => toggleDrawerTab('lint')}
          title={lastPersistError ?? undefined}
          className={`ml-0.5 inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded px-1.5 py-1 leading-none transition ${
            lastPersistError !== null
              ? 'bg-rose-500/15 hover:bg-rose-500/25'
              : 'hover:bg-slate-500/15'
          }`}
        >
          {lastPersistError !== null ? (
            <>
              <AlertCircle className="h-3.5 w-3.5 shrink-0 text-rose-400" />
              <span className="font-medium leading-none text-rose-400">
                写盘失败
                {errorCount > 0 ? ` (${errorCount} 错误)` : ''}
              </span>
            </>
          ) : errorCount > 0 || fitnessReport.errorCount > 0 ? (
            <>
              <AlertCircle className="h-3.5 w-3.5 shrink-0 text-rose-400" />
              <span className="tabular-nums leading-none text-rose-400">
                {errorCount + fitnessReport.errorCount} 错误
                {warningCount + fitnessReport.warningCount > 0
                  ? ` / ${warningCount + fitnessReport.warningCount} 警告`
                  : ''}
              </span>
            </>
          ) : warningCount > 0 || fitnessReport.warningCount > 0 ? (
            <>
              <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-400" />
              <span className="tabular-nums leading-none text-amber-400">
                {warningCount + fitnessReport.warningCount} 警告
                {canvasLintCount > 0 ? ` · ${canvasLintCount} 排版` : ''}
              </span>
            </>
          ) : canvasLintCount > 0 ? (
            <>
              <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-sky-400" />
              <span className="tabular-nums leading-none text-sky-400">
                {canvasLintCount} 排版建议
              </span>
            </>
          ) : (
            <>
              <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
              <span className="leading-none text-emerald-400">Lint Clean</span>
            </>
          )}
        </button>

        {lastExternalReloadNotice !== null && (
          <span
            data-testid="external-reload-badge"
            className="hidden max-w-[240px] shrink-0 items-center gap-1 truncate rounded bg-sky-500/15 px-1.5 py-0.5 text-[10px] font-medium leading-none text-sky-400 xl:inline-flex"
            title={lastExternalReloadNotice.message}
          >
            <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-sky-400" />
            <span className="truncate">{lastExternalReloadNotice.message}</span>
          </span>
        )}
      </div>

      {/* 右侧：抽屉页签快捷入口 */}
      <div className="flex h-full shrink-0 items-center">
        {tabBtn(
          'yaml',
          'YAML & Diff',
          <FileCode2 className="h-3.5 w-3.5" />,
          dirtyCount > 0 ? `${dirtyCount}M` : undefined,
        )}
        {tabBtn('sql', 'SQL DDL 同步', <Database className="h-3.5 w-3.5" />)}
        {tabBtn(
          'assets',
          '工程资产 & 漂移',
          <Container className="h-3.5 w-3.5" />,
          driftReport !== null && driftReport.driftCount > 0
            ? `${driftReport.driftCount}D`
            : undefined,
        )}
        {tabBtn(
          'lint',
          '契约校验',
          errorCount > 0 || lastPersistError !== null ? (
            <Code2 className="h-3.5 w-3.5 text-rose-400" />
          ) : (
            <ShieldCheck className="h-3.5 w-3.5" />
          ),
          totalLintCount > 0 ? String(totalLintCount) : lastPersistError !== null ? '!' : undefined,
        )}
      </div>
    </div>
  );
}
