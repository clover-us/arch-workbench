import { useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Compass,
  Copy,
  Crosshair,
  FileCode2,
  FlaskConical,
  GitPullRequest,
  LayoutGrid,
  Pencil,
  Plus,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
  Undo2,
  Wand2,
} from 'lucide-react';
import {
  analyzeArchitectureCompleteness,
  type ArchitectureModelingDepth,
  type CompletenessHintCode,
} from '../../core/engine/completenessHints';
import { evaluateArchitectureRules } from '../../core/engine/fitnessRules';
import { applyEnvironmentOverlayToModel } from '../../core/engine/overlays';
import {
  buildPrArchitectureReport,
  formatPrArchitectureReportMarkdown,
  PR_GATE_WORKFLOW_RELATIVE_PATH,
  PR_GATE_WORKFLOW_YAML,
} from '../../core/engine/prReport';
import { deserializeWorkspaceWithDiagnostics } from '../../core/engine/serializer';
import type { ArchitectureRule } from '../../core/schema/types';
import { useWorkspaceStore } from '../../store/useWorkspaceStore';
import { getCachedViewCanvasLint } from '../../utils/canvasLintCache';
import { useI18n } from '../../utils/i18n';
import { isTauriDesktopRuntime, TauriNativeFsTransport } from '../../utils/tauriBridge';
import { RuleEditorModal } from './RuleEditorModal';

const PRESET_RULE_NAME_EN: Record<string, string> = {
  rule_no_external_to_db: 'Forbid direct external/gateway access to databases',
  rule_p0_require_owner_sla: 'P0 services must declare owner and sla',
  rule_no_sync_cycle: 'Forbid synchronous dependency cycles in service layer',
  rule_cache_key_require_ttl: 'Cache keys must declare an expiration policy (ttl)',
};

function formatContractDiagnosticMessage(
  diag: { code: string; message: string; targetId?: string; cyclePath?: string[] },
  isEn: boolean,
): string {
  if (!isEn) return diag.message;
  if (diag.code === 'E_PARENT_CYCLE') {
    return `Detected parentId hierarchy cycle: ${(diag.cyclePath ?? []).join(' -> ')}`;
  }
  if (diag.code === 'W_PARTITION_MISMATCH') {
    const id = diag.targetId ?? '';
    return `Entity "${id}" is stored in the wrong partition file and should be moved between entities.yaml and schemas.yaml.`;
  }
  if (diag.code === 'W_DANGLING_VIEW_NODE') {
    const id = diag.targetId ?? '';
    return `View references non-existent entity node "${id}".`;
  }
  if (diag.code === 'W_DANGLING_RELATION_ENDPOINT') {
    const id = diag.targetId ?? '';
    return `Relation "${id}" references a missing source or target entity.`;
  }
  if (diag.code === 'W_DANGLING_PARENT_ID') {
    const id = diag.targetId ?? '';
    return `Entity "${id}" references a missing parentId.`;
  }
  return diag.message;
}

function formatPersistErrorText(raw: string, isEn: boolean): string {
  if (!isEn) return raw;
  const cycleMatch = /检测到 parentId 层级成环：(.+)$/.exec(raw);
  if (cycleMatch !== null && cycleMatch[1] !== undefined) {
    return `Write blocked (Hard Error): parentId hierarchy cycle detected (${cycleMatch[1]}).`;
  }
  if (/写盘被阻断/.test(raw)) {
    return raw.replace(/^写盘被阻断（存在 (\d+) 项 Hard Error）：/, 'Write blocked ($1 Hard Error): ');
  }
  return raw;
}

type LintFilterTab = 'all' | 'contract' | 'rules' | 'canvas' | 'completeness' | 'pr_gate';

export function LintDiagnosticsTab() {
  const workspace = useWorkspaceStore((s) => s.workspace);
  const activeViewId = useWorkspaceStore((s) => s.activeViewId);
  const activeEnvOverlayId = useWorkspaceStore((s) => s.activeEnvOverlayId);
  const storageMode = useWorkspaceStore((s) => s.storageMode);
  const nativeRootDir = useWorkspaceStore((s) => s.nativeRootDir);
  const nativeFs = useWorkspaceStore((s) => s.nativeFs);
  const vfs = useWorkspaceStore((s) => s.vfs);
  const gitBranch = useWorkspaceStore((s) => s.gitBranch);
  const validationReport = useWorkspaceStore((s) => s.validationReport);
  const lastPersistError = useWorkspaceStore((s) => s.lastPersistError);
  const theme = useWorkspaceStore((s) => s.theme);
  const runHealWorkspace = useWorkspaceStore((s) => s.runHealWorkspace);
  const loadPresetArchitectureRules = useWorkspaceStore((s) => s.loadPresetArchitectureRules);
  const upsertArchitectureRule = useWorkspaceStore((s) => s.upsertArchitectureRule);
  const deleteArchitectureRule = useWorkspaceStore((s) => s.deleteArchitectureRule);
  const toggleArchitectureRule = useWorkspaceStore((s) => s.toggleArchitectureRule);
  const focusCanvasTarget = useWorkspaceStore((s) => s.focusCanvasTarget);
  const setActiveView = useWorkspaceStore((s) => s.setActiveView);
  const createL2DomainView = useWorkspaceStore((s) => s.createL2DomainView);
  const createFlowSequenceView = useWorkspaceStore((s) => s.createFlowSequenceView);
  const createStorageDataView = useWorkspaceStore((s) => s.createStorageDataView);
  const setSelectedEntityIds = useWorkspaceStore((s) => s.setSelectedEntityIds);
  const autoLayoutActiveView = useWorkspaceStore((s) => s.autoLayoutActiveView);
  const injectSoftWarningTest = useWorkspaceStore((s) => s.injectSoftWarningTest);
  const injectCycleHardErrorTest = useWorkspaceStore((s) => s.injectCycleHardErrorTest);
  const recoverCycleHardErrorTest = useWorkspaceStore((s) => s.recoverCycleHardErrorTest);
  const runDeterministicSanitizeTest = useWorkspaceStore((s) => s.runDeterministicSanitizeTest);
  const openDrawer = useWorkspaceStore((s) => s.openDrawer);
  const { tr, isEn } = useI18n();

  const [actionBanner, setActionBanner] = useState<string | null>(null);
  const [filterTab, setFilterTab] = useState<LintFilterTab>('all');
  const [completenessDepth, setCompletenessDepth] = useState<ArchitectureModelingDepth>('standard');
  const [ruleModalOpen, setRuleModalOpen] = useState(false);
  const [editingRule, setEditingRule] = useState<ArchitectureRule | null>(null);
  const [installingWorkflow, setInstallingWorkflow] = useState(false);

  const activeView = workspace.views[activeViewId];
  const isSequenceView = activeView?.kind === 'flow';
  const effectiveModel = useMemo(
    () => applyEnvironmentOverlayToModel(workspace.model, activeEnvOverlayId),
    [workspace.model, activeEnvOverlayId],
  );
  // 仅依赖已提交的 model 与 activeView，并与 BottomStatusBar 共享 WeakMap 缓存，避免重复 A* 路由
  const canvasLint = useMemo(
    () => getCachedViewCanvasLint(effectiveModel, activeView),
    [effectiveModel, activeView],
  );
  const fitnessReport = useMemo(
    () => evaluateArchitectureRules(workspace, { envOverlayId: activeEnvOverlayId }),
    [workspace, activeEnvOverlayId],
  );
  const completenessReport = useMemo(
    () => analyzeArchitectureCompleteness(workspace, { depth: completenessDepth }),
    [workspace, completenessDepth],
  );
  // 仅在切换到 PR 门禁页签时按需计算综合报告，避免日常拖拽/编辑开销
  const prGateReport = useMemo(() => {
    if (filterTab !== 'pr_gate') return null;
    const baseFiles =
      storageMode === 'native' && nativeFs !== null
        ? nativeFs.getBaselineFiles()
        : vfs.getBaselineFiles();
    const hasBase = Object.keys(baseFiles).length > 0;
    const baseWorkspace = hasBase
      ? deserializeWorkspaceWithDiagnostics(baseFiles).workspace
      : null;
    const baseLabel =
      storageMode === 'native'
        ? gitBranch !== null
          ? `${gitBranch} (HEAD)`
          : 'workspace baseline'
        : 'session baseline';
    return buildPrArchitectureReport(workspace, baseWorkspace, {
      baseLabel,
      includeCanvasLint: true,
      depth: completenessDepth,
      envOverlayId: activeEnvOverlayId,
    });
  }, [
    filterTab,
    workspace,
    storageMode,
    nativeFs,
    vfs,
    gitBranch,
    completenessDepth,
    activeEnvOverlayId,
  ]);

  const canvasWarnings = canvasLint?.warnings ?? [];
  const contractCount = validationReport.errors.length + validationReport.warnings.length;
  const rulesCount = fitnessReport.violations.length;
  const canvasCount = canvasWarnings.length;
  const completenessCount = completenessReport.hints.length;

  const formatCompletenessHintTitle = (code: CompletenessHintCode, fallbackEn: string): string => {
    switch (code) {
      case 'HINT_L1_MIXED_OR_OVERCROWDED':
        return tr('L1 系统总览视图过密或混入域内服务', fallbackEn);
      case 'HINT_DOMAIN_MISSING_L2_VIEW':
        return tr('存在业务域尚未拆分独立 L2 域内视图', fallbackEn);
      case 'HINT_CORE_SERVICE_MISSING_L3_VIEW':
        return tr('存在核心服务尚未展开 L3 内部模块视图', fallbackEn);
      case 'HINT_NO_FLOWS_DEFINED':
        return tr('尚未定义端到端核心业务链路（Flow）', fallbackEn);
      case 'HINT_FLOW_MISSING_SEQUENCE_VIEW':
        return tr('存在业务链路缺少独立时序视图', fallbackEn);
      case 'HINT_ENDPOINTS_UNCOVERED_BY_FLOWS':
        return tr('存在已声明 API 端点尚未被任何业务链路覆盖', fallbackEn);
      case 'HINT_STORAGE_MISSING_DATA_VIEW':
        return tr('存在存储/缓存/消息中间件缺少专属数据视图', fallbackEn);
      case 'HINT_FLOWS_MISSING_CONTROL_DETAIL':
        return tr('部分核心链路缺少循环/分支/载荷细节标注', fallbackEn);
      case 'HINT_NO_GOVERNANCE_RULES':
        return tr('尚未配置架构治理规则（.arch/rules.yaml）', fallbackEn);
    }
  };

  const isDark = theme === 'dark';
  const borderClass = isDark ? 'border-[#1F2937]' : 'border-slate-200';
  const mutedText = isDark ? 'text-slate-400' : 'text-slate-500';
  const hasCycleErr = validationReport.errors.some((e) => e.code === 'E_PARENT_CYCLE');

  const handleHeal = async (): Promise<void> => {
    const res = await runHealWorkspace();
    if (res.fixedCount === 0) {
      setActionBanner(tr('当前无可自愈的 Soft Warning。', 'No healable soft warnings found.'));
    } else {
      const displaySummary = isEn
        ? res.fixedSummary.map((item) => {
            const viewNodeMatch = /^移除视图\s+(\S+)\s+中的悬空节点引用\s+(\S+)$/.exec(item);
            if (viewNodeMatch !== null) {
              return `Removed dangling node "${viewNodeMatch[2]}" from view "${viewNodeMatch[1]}"`;
            }
            const partMatch = /^将实体\s+(\S+)（kind:\s*([^）]+)）从\s+(\S+)\s+归位至\s+(\S+)$/.exec(item);
            if (partMatch !== null) {
              return `Moved entity "${partMatch[1]}" (kind: ${partMatch[2]}) from ${partMatch[3]} to ${partMatch[4]}`;
            }
            return item;
          })
        : res.fixedSummary;
      setActionBanner(
        tr(
          `已完成一键自愈（修复 ${res.fixedCount} 项）：${res.fixedSummary.join('；')}`,
          `Self-heal completed (${res.fixedCount} fixed): ${displaySummary.join('; ')}`,
        ),
      );
    }
  };

  const handleLoadPresetRules = (): void => {
    const added = loadPresetArchitectureRules();
    if (added === 0) {
      setActionBanner(
        tr(
          '推荐架构契约规则已全部存在（.arch/rules.yaml）。',
          'All preset architecture fitness rules already exist (.arch/rules.yaml).',
        ),
      );
    } else {
      setActionBanner(
        tr(
          `已载入 ${added} 条推荐治理规则至 .arch/rules.yaml（禁止越层直连 DB、P0 必配 owner/sla、禁同步成环、缓存 TTL），不修改 model/ 与 views/。`,
          `Loaded ${added} preset rules into .arch/rules.yaml (no direct DB bypass, P0 owner/SLA, no sync cycles, cache TTL) without modifying model/ or views/.`,
        ),
      );
      setFilterTab('rules');
    }
  };

  const handleAutoLayoutFix = (): void => {
    const res = autoLayoutActiveView('auto');
    if (isSequenceView) {
      setActionBanner(
        res.movedCount > 0
          ? tr(
              `已优化时序图生命线顺序（调整 ${res.movedCount} 列 / 聚合 ${res.layerCount} 个域块），仅更新当前视图。`,
              `Optimized sequence lifeline order (${res.movedCount} columns / ${res.layerCount} domain blocks); only current view updated.`,
            )
          : tr(
              '当前时序图生命线顺序已处于最优状态。',
              'Current sequence lifeline order is already optimal.',
            ),
      );
      return;
    }
    setActionBanner(
      tr(
        `已自动选择最佳布局（${res.direction}，重排 ${res.movedCount} 个节点 / ${res.layerCount} 层），仅更新当前视图坐标。`,
        `Auto-layout applied (${res.direction}, ${res.movedCount} nodes / ${res.layerCount} layers); only current view coordinates updated.`,
      ),
    );
  };

  const showContract = filterTab === 'all' || filterTab === 'contract';
  const showRules = filterTab === 'all' || filterTab === 'rules';
  const showCanvas = filterTab === 'all' || filterTab === 'canvas';
  const showCompleteness = filterTab === 'completeness';
  const showPrGate = filterTab === 'pr_gate';

  const handleCopyPrMarkdown = async (): Promise<void> => {
    if (prGateReport === null) return;
    const md = formatPrArchitectureReportMarkdown(prGateReport);
    try {
      await navigator.clipboard.writeText(md);
      setActionBanner(
        tr(
          '已复制 PR 架构门禁 Markdown 报告（含 Sticky Comment 标记），可直接粘贴至 PR 评论。',
          'Copied PR architecture gate Markdown report (with sticky comment marker) to clipboard.',
        ),
      );
    } catch {
      setActionBanner(
        tr(
          '剪贴板不可用，请使用 CLI `arch pr-report --out ./arch-pr-report.md` 导出。',
          'Clipboard unavailable; use CLI `arch pr-report --out ./arch-pr-report.md` instead.',
        ),
      );
    }
  };

  const handleInstallPrWorkflow = async (): Promise<void> => {
    setInstallingWorkflow(true);
    try {
      if (isTauriDesktopRuntime() && storageMode === 'native' && nativeRootDir !== null) {
        const savedPath = await new TauriNativeFsTransport().writeRepoAiFile({
          repoRoot: nativeRootDir,
          relativePath: PR_GATE_WORKFLOW_RELATIVE_PATH,
          content: PR_GATE_WORKFLOW_YAML,
          appendIfExists: false,
        });
        setActionBanner(
          tr(
            `已一键写入 CI 架构门禁配置至 ${savedPath}。`,
            `Installed CI architecture gate workflow at ${savedPath}.`,
          ),
        );
      } else {
        await navigator.clipboard.writeText(PR_GATE_WORKFLOW_YAML);
        setActionBanner(
          tr(
            `已复制 ${PR_GATE_WORKFLOW_RELATIVE_PATH} 模板内容至剪贴板（挂载本地仓库后支持桌面端一键直写）。`,
            `Copied ${PR_GATE_WORKFLOW_RELATIVE_PATH} template to clipboard (open a local disk repo in Desktop to write directly).`,
          ),
        );
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setActionBanner(
        tr(
          `写入 CI 门禁配置失败：${msg}`,
          `Failed to install CI gate workflow: ${msg}`,
        ),
      );
    } finally {
      setInstallingWorkflow(false);
    }
  };

  return (
    <div className="flex h-full w-full flex-col overflow-hidden">
      {/* 顶部工具栏：分段筛选 + 一键自愈 + 架构规则预设 + 画布一键排版修复 + 角落契约测试触发器 */}
      <div className={`flex flex-wrap items-center justify-between gap-2 border-b px-3 py-1.5 font-mono text-[11px] ${borderClass}`}>
        <div className="flex flex-wrap items-center gap-2">
          <div className={`inline-flex items-center rounded border p-0.5 text-[10px] ${borderClass}`}>
            {(
              [
                {
                  id: 'all',
                  label: tr(
                    `全部 (${contractCount + rulesCount + canvasCount})`,
                    `All (${contractCount + rulesCount + canvasCount})`,
                  ),
                },
                {
                  id: 'contract',
                  label: tr(`契约 (${contractCount})`, `Contract (${contractCount})`),
                },
                {
                  id: 'rules',
                  label: tr(
                    `治理规则 (${rulesCount}/${fitnessReport.enabledRuleCount})`,
                    `Rules (${rulesCount}/${fitnessReport.enabledRuleCount})`,
                  ),
                },
                {
                  id: 'canvas',
                  label: tr(`画布可读性 (${canvasCount})`, `Canvas (${canvasCount})`),
                },
                {
                  id: 'completeness',
                  label: tr(`完整度 (${completenessCount})`, `Completeness (${completenessCount})`),
                },
                {
                  id: 'pr_gate',
                  label: tr('PR 门禁', 'PR Gate'),
                },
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
            <span>
              {tr(
                `一键自愈 (${validationReport.warnings.length})`,
                `Self-Heal (${validationReport.warnings.length})`,
              )}
            </span>
          </button>

          {fitnessReport.ruleCount === 0 && (
            <button
              type="button"
              onClick={handleLoadPresetRules}
              className="flex items-center gap-1 rounded border border-violet-500/40 bg-violet-500/15 px-2.5 py-1 text-[10.5px] text-violet-300 transition hover:bg-violet-500/25"
              title={tr(
                '向 .arch/rules.yaml 写入推荐架构治理规则预设（严格隔离 model/ 与 views/）',
                'Load recommended fitness rules into .arch/rules.yaml (strictly isolated from model/ and views/)',
              )}
            >
              <ShieldCheck className="h-3 w-3" />
              <span>{tr('载入推荐治理规则', 'Load Preset Rules')}</span>
            </button>
          )}

          <button
            type="button"
            data-testid="lint-new-rule-btn"
            onClick={() => {
              setEditingRule(null);
              setRuleModalOpen(true);
            }}
            className="flex items-center gap-1 rounded border border-violet-500/40 bg-violet-500/15 px-2.5 py-1 text-[10.5px] font-medium text-violet-300 transition hover:bg-violet-500/25"
            title={tr(
              '可视化创建自定义架构治理规则（落盘至 .arch/rules.yaml）',
              'Create a custom architecture rule (saved to .arch/rules.yaml)',
            )}
          >
            <Plus className="h-3 w-3" />
            <span>{tr('新建规则', 'New Rule')}</span>
          </button>

          {canvasCount > 0 && (
            <button
              type="button"
              onClick={handleAutoLayoutFix}
              className="flex items-center gap-1 rounded border border-sky-500/40 bg-sky-500/15 px-2.5 py-1 text-[10.5px] text-sky-400 transition hover:bg-sky-500/25"
              title={
                isSequenceView
                  ? tr(
                      '自动聚合同一业务域泳道并按左→右调用顺序重排生命线（仅修改当前视图 lifelineOrder）',
                      'Group same-domain lanes contiguously and order lifelines left-to-right (updates only current view lifelineOrder)',
                    )
                  : tr(
                      '智能评估重叠/穿卡/交叉线与画幅比例，自动选择最佳分层布局',
                      'Evaluate overlaps, card crossings & aspect ratio to apply optimal layered layout',
                    )
              }
            >
              <LayoutGrid className="h-3 w-3" />
              <span>
                {isSequenceView
                  ? tr('一键优化生命线顺序', 'Optimize Lifelines')
                  : tr('一键自动布局', 'Auto Layout')}
              </span>
            </button>
          )}

          {hasCycleErr && (
            <button
              type="button"
              onClick={() => {
                void recoverCycleHardErrorTest();
                setActionBanner(
                  tr(
                    '已解除测试注入的 parentId 成环硬错误并恢复正常写盘。',
                    'Cleared injected parentId cycle hard error and resumed persistence.',
                  ),
                );
              }}
              className="flex items-center gap-1 rounded border border-rose-500/50 bg-rose-500/15 px-2 py-1 text-[10.5px] text-rose-400 hover:bg-rose-500/25"
            >
              <Undo2 className="h-3 w-3" />
              <span>{tr('恢复成环测试', 'Revert Cycle Test')}</span>
            </button>
          )}
        </div>

        {/* 角落测试工具（仅开发态可见，避免生产环境误点污染真实 .arch/ 工作区） */}
        {import.meta.env?.DEV === true && (
        <div className="flex items-center gap-1.5">
          <span className={`flex items-center gap-1 text-[10px] ${mutedText}`}>
            <FlaskConical className="h-3 w-3" />
            {tr('测试：', 'Dev:')}
          </span>
          <button
            type="button"
            onClick={() => {
              void injectSoftWarningTest();
              setActionBanner(
                tr(
                  '已注入悬空视图节点与分区错位软警告（画布保持降级渲染，可点击「一键自愈」修复）。',
                  'Injected dangling node & partition mismatch soft warnings (canvas degrades gracefully; click Self-Heal to fix).',
                ),
              );
            }}
            className={`rounded border px-2 py-0.5 text-[10px] transition ${borderClass} hover:bg-amber-500/15 hover:text-amber-400`}
          >
            {tr('注入软警告', 'Inject Warning')}
          </button>
          <button
            type="button"
            onClick={() => {
              void injectCycleHardErrorTest();
              setActionBanner(
                tr(
                  '已注入 dom_trade -> svc_order -> dom_trade 成环硬错误，写盘入口已硬阻断。',
                  'Injected dom_trade -> svc_order -> dom_trade cycle hard error; persistence is now blocked.',
                ),
              );
            }}
            className={`rounded border px-2 py-0.5 text-[10px] transition ${borderClass} hover:bg-rose-500/15 hover:text-rose-400`}
          >
            {tr('注入成环硬错误', 'Inject Cycle Error')}
          </button>
          <button
            type="button"
            onClick={async () => {
              await runDeterministicSanitizeTest();
              setActionBanner(
                tr(
                  '已注入浮点坐标 (380.49, 199.8) 与默认值并落盘，已自动清洗取整并省略默认值。',
                  'Injected float coords (380.49, 199.8) & defaults; auto-rounded and omitted defaults on write.',
                ),
              );
              openDrawer('yaml');
            }}
            className={`rounded border px-2 py-0.5 text-[10px] transition ${borderClass} hover:bg-sky-500/15 hover:text-sky-400`}
          >
            {tr('测试确定性清洗', 'Test Sanitize')}
          </button>
        </div>
        )}
      </div>

      {lastPersistError !== null && (
        <div className="border-b border-rose-500/30 bg-rose-500/10 px-3 py-1.5 font-mono text-[11px] text-rose-400">
          {tr(
            `写盘硬阻断：${lastPersistError}`,
            `Persist blocked: ${formatPersistErrorText(lastPersistError, true)}`,
          )}
        </div>
      )}

      {actionBanner !== null && (
        <div className={`border-b px-3 py-1 font-mono text-[10.5px] text-sky-400 ${borderClass}`}>
          {actionBanner}
        </div>
      )}

      {/* 契约规则页签：顶部呈现可编辑规则清单（启停 / 编辑 / 删除） */}
      {filterTab === 'rules' && (workspace.rules?.length ?? 0) > 0 && (
        <div className={`border-b px-3 py-2 ${borderClass}`}>
          <div className={`mb-1.5 flex items-center justify-between text-[10px] ${mutedText}`}>
            <span>
              {tr(
                `已配置规则 (${workspace.rules?.length ?? 0} 条 · .arch/rules.yaml)`,
                `Configured Rules (${workspace.rules?.length ?? 0} · .arch/rules.yaml)`,
              )}
            </span>
            <span>{tr('支持一键启停、可视化编辑与撤销', 'Toggle, edit visually, or undo anytime')}</span>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {(workspace.rules ?? []).map((rule) => {
              const enabled = rule.enabled !== false;
              return (
                <div
                  key={rule.id}
                  className={`inline-flex items-center gap-1.5 rounded-lg border px-2 py-1 text-[10.5px] ${borderClass} ${
                    enabled
                      ? isDark
                        ? 'bg-white/[0.03] text-slate-200'
                        : 'bg-slate-50 text-slate-800'
                      : 'opacity-50'
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={enabled}
                    onChange={() => toggleArchitectureRule(rule.id)}
                    className="accent-violet-500"
                    title={enabled ? tr('点击停用规则', 'Click to disable rule') : tr('点击启用规则', 'Click to enable rule')}
                  />
                  <span className="font-medium">
                    {isEn ? (PRESET_RULE_NAME_EN[rule.id] ?? rule.name) : rule.name}
                  </span>
                  <span
                    className={`rounded px-1 py-0.5 text-[9px] uppercase ${
                      rule.severity === 'error'
                        ? 'bg-rose-500/15 text-rose-400'
                        : 'bg-amber-500/15 text-amber-400'
                    }`}
                  >
                    {rule.severity}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setEditingRule(rule);
                      setRuleModalOpen(true);
                    }}
                    className="rounded p-0.5 opacity-65 hover:text-sky-400 hover:opacity-100"
                    title={tr('编辑规则', 'Edit rule')}
                  >
                    <Pencil className="h-3 w-3" />
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      deleteArchitectureRule(rule.id);
                      setActionBanner(
                        tr(
                          `已删除规则「${rule.name}」（可按 Ctrl+Z 撤销）。`,
                          `Deleted rule "${rule.name}" (press Ctrl+Z to undo).`,
                        ),
                      );
                    }}
                    className="rounded p-0.5 opacity-65 hover:text-rose-400 hover:opacity-100"
                    title={tr('删除规则', 'Delete rule')}
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* 完整度页签：顶部建模深度档位切换 + 架构覆盖率概览 */}
      {filterTab === 'completeness' && (
        <div className={`flex flex-wrap items-center justify-between gap-2 border-b px-3 py-2 font-mono text-[10.5px] ${borderClass}`}>
          <div className="flex flex-wrap items-center gap-2">
            <span className={mutedText}>{tr('建模深度档位：', 'Depth profile:')}</span>
            <div className={`inline-flex items-center rounded border p-0.5 text-[10px] ${borderClass}`}>
              {(
                [
                  { id: 'compact', label: tr('精简', 'Compact') },
                  { id: 'standard', label: tr('完整', 'Standard') },
                  { id: 'detailed', label: tr('详细', 'Detailed') },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setCompletenessDepth(opt.id)}
                  className={`rounded px-2 py-0.5 transition ${
                    completenessDepth === opt.id
                      ? 'bg-teal-500/20 text-teal-400 font-semibold'
                      : `${mutedText} hover:text-slate-200`
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
          <div className={`flex flex-wrap items-center gap-2 text-[10px] ${mutedText}`}>
            <span>
              {tr(
                `L2 域视图 ${completenessReport.metrics.domainsWithL2View}/${completenessReport.metrics.domainCount}`,
                `L2 Views ${completenessReport.metrics.domainsWithL2View}/${completenessReport.metrics.domainCount}`,
              )}
            </span>
            <span>·</span>
            <span>
              {tr(
                `L3 服务视图 ${completenessReport.metrics.coreServicesWithL3View}/${completenessReport.metrics.coreServiceCount}`,
                `L3 Views ${completenessReport.metrics.coreServicesWithL3View}/${completenessReport.metrics.coreServiceCount}`,
              )}
            </span>
            <span>·</span>
            <span>
              {tr(
                `时序视图 ${completenessReport.metrics.flowsWithSequenceView}/${completenessReport.metrics.flowCount}`,
                `Sequence ${completenessReport.metrics.flowsWithSequenceView}/${completenessReport.metrics.flowCount}`,
              )}
            </span>
            <span>·</span>
            <span>
              {tr(
                `接口覆盖 ${completenessReport.metrics.coveredEndpoints}/${completenessReport.metrics.totalEndpoints}`,
                `Endpoints ${completenessReport.metrics.coveredEndpoints}/${completenessReport.metrics.totalEndpoints}`,
              )}
            </span>
          </div>
        </div>
      )}

      {/* 诊断清单 */}
      <div className="scroll-stable flex-1 overflow-y-auto py-3 pl-3 pr-1 font-mono text-[11px]">
        {showPrGate && prGateReport !== null ? (
          <div className="space-y-3" data-testid="pr-gate-preview-panel">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <GitPullRequest
                  className={`h-4 w-4 ${prGateReport.passed ? 'text-emerald-400' : 'text-rose-400'}`}
                />
                <span className="font-semibold">
                  {prGateReport.passed
                    ? tr('PR 架构门禁预览 · 通过 (PASS)', 'PR Architecture Gate Preview · PASS')
                    : tr('PR 架构门禁预览 · 阻断 (FAIL)', 'PR Architecture Gate Preview · FAIL')}
                </span>
                <span className={`text-[10px] ${mutedText}`}>
                  {tr(`基线：${prGateReport.baseLabel}`, `Base: ${prGateReport.baseLabel}`)}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  data-testid="pr-gate-copy-md-btn"
                  onClick={() => void handleCopyPrMarkdown()}
                  className="inline-flex items-center gap-1 rounded border border-sky-500/40 bg-sky-500/15 px-2 py-1 text-[10.5px] text-sky-400 transition hover:bg-sky-500/25"
                >
                  <Copy className="h-3 w-3" />
                  <span>{tr('复制 PR 评论 Markdown', 'Copy PR Markdown')}</span>
                </button>
                <button
                  type="button"
                  data-testid="pr-gate-install-ci-btn"
                  disabled={installingWorkflow}
                  onClick={() => void handleInstallPrWorkflow()}
                  className="inline-flex items-center gap-1 rounded border border-emerald-500/40 bg-emerald-500/15 px-2 py-1 text-[10.5px] text-emerald-400 transition hover:bg-emerald-500/25 disabled:opacity-40"
                >
                  <FileCode2 className="h-3 w-3" />
                  <span>
                    {storageMode === 'native' && isTauriDesktopRuntime()
                      ? tr('一键写入 CI 门禁配置', 'Install CI Gate YAML')
                      : tr('复制 CI 门禁配置', 'Copy CI Gate YAML')}
                  </span>
                </button>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2 md:grid-cols-5">
              <div className={`rounded-lg border p-2 ${borderClass}`}>
                <div className={`text-[10px] ${mutedText}`}>{tr('契约校验', 'Contract')}</div>
                <div
                  className={`mt-0.5 text-[11px] font-semibold ${
                    prGateReport.validation.errors.length === 0 ? 'text-emerald-400' : 'text-rose-400'
                  }`}
                >
                  {tr(
                    `${prGateReport.validation.errors.length} 错 / ${prGateReport.validation.warnings.length} 警`,
                    `${prGateReport.validation.errors.length} err / ${prGateReport.validation.warnings.length} warn`,
                  )}
                </div>
              </div>
              <div className={`rounded-lg border p-2 ${borderClass}`}>
                <div className={`text-[10px] ${mutedText}`}>{tr('治理规则', 'Fitness Rules')}</div>
                <div
                  className={`mt-0.5 text-[11px] font-semibold ${
                    (prGateReport.fitness?.errorCount ?? 0) === 0 ? 'text-emerald-400' : 'text-rose-400'
                  }`}
                >
                  {tr(
                    `${prGateReport.fitness?.errorCount ?? 0} 错 / ${prGateReport.fitness?.warningCount ?? 0} 警`,
                    `${prGateReport.fitness?.errorCount ?? 0} err / ${prGateReport.fitness?.warningCount ?? 0} warn`,
                  )}
                </div>
              </div>
              <div className={`rounded-lg border p-2 ${borderClass}`}>
                <div className={`text-[10px] ${mutedText}`}>{tr('画布/时序 Lint', 'Canvas & Seq')}</div>
                <div className="mt-0.5 text-[11px] font-semibold text-sky-400">
                  {tr(
                    `${prGateReport.canvasLint?.views.length ?? 0} 视图 · ${prGateReport.canvasLint?.totalWarnings ?? 0} 警`,
                    `${prGateReport.canvasLint?.views.length ?? 0} views · ${prGateReport.canvasLint?.totalWarnings ?? 0} warn`,
                  )}
                </div>
              </div>
              <div className={`rounded-lg border p-2 ${borderClass}`}>
                <div className={`text-[10px] ${mutedText}`}>{tr('语义 Diff', 'Semantic Diff')}</div>
                <div className="mt-0.5 text-[11px] font-semibold">
                  {prGateReport.diff.hasChanges
                    ? `+${prGateReport.diff.summary.entitiesAdded}/~${prGateReport.diff.summary.entitiesModified}/-${prGateReport.diff.summary.entitiesRemoved} E · +${prGateReport.diff.summary.relationsAdded}/~${prGateReport.diff.summary.relationsModified}/-${prGateReport.diff.summary.relationsRemoved} R`
                    : tr('无语义变更', 'No semantic diff')}
                </div>
              </div>
              <div className={`rounded-lg border p-2 ${borderClass}`}>
                <div className={`text-[10px] ${mutedText}`}>{tr('最高影响风险', 'Peak Risk')}</div>
                <div
                  className={`mt-0.5 text-[11px] font-semibold uppercase ${
                    prGateReport.highestImpactRisk === 'critical' ||
                    prGateReport.highestImpactRisk === 'high'
                      ? 'text-amber-400'
                      : 'text-emerald-400'
                  }`}
                >
                  {prGateReport.highestImpactRisk}
                </div>
              </div>
            </div>

            {prGateReport.failReasons.length > 0 && (
              <div className="rounded-lg border border-rose-500/35 bg-rose-500/10 p-2.5 text-rose-300">
                <div className="font-semibold">{tr('门禁阻断原因', 'Blocking Reasons')}</div>
                <ul className="mt-1 list-disc space-y-0.5 pl-4 text-[10.5px]">
                  {prGateReport.failReasons.map((reason, idx) => (
                    <li key={`pr-fail-${idx}`}>{reason}</li>
                  ))}
                </ul>
              </div>
            )}

            {prGateReport.changedEntityImpacts.length > 0 ? (
              <div className={`rounded-lg border p-2.5 ${borderClass}`}>
                <div className={`mb-1.5 text-[10px] uppercase tracking-wider ${mutedText}`}>
                  {tr(
                    `变更实体 Blast Radius 风险评估 (Top ${prGateReport.changedEntityImpacts.length})`,
                    `Changed Entity Blast Radius (Top ${prGateReport.changedEntityImpacts.length})`,
                  )}
                </div>
                <div className="space-y-1.5">
                  {prGateReport.changedEntityImpacts.map((imp) => (
                    <div
                      key={`pr-imp-${imp.entityId}`}
                      className={`flex flex-wrap items-center justify-between gap-2 rounded border px-2 py-1.5 ${borderClass}`}
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold">{imp.entityName}</span>
                        <span className="opacity-65">({imp.entityId})</span>
                        <span className="rounded bg-slate-500/20 px-1 py-0.5 text-[9.5px] uppercase">
                          {imp.changeType}
                        </span>
                        <span
                          className={`rounded px-1 py-0.5 text-[9.5px] font-semibold uppercase ${
                            imp.riskLevel === 'critical' || imp.riskLevel === 'high'
                              ? 'bg-rose-500/20 text-rose-400'
                              : imp.riskLevel === 'medium'
                                ? 'bg-amber-500/20 text-amber-400'
                                : 'bg-emerald-500/20 text-emerald-400'
                          }`}
                        >
                          {imp.riskLevel}
                        </span>
                        {imp.hasPii && (
                          <span className="rounded bg-amber-500/20 px-1 py-0.5 text-[9.5px] text-amber-400">
                            PII
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-2 text-[10px]">
                        <span className={mutedText}>
                          {tr(
                            `上游 ${imp.upstreamCount} / 下游 ${imp.downstreamCount} · 影响链路 ${imp.impactedFlowCount}${imp.p0FlowCount > 0 ? ` (${imp.p0FlowCount} P0)` : ''}`,
                            `${imp.upstreamCount} up / ${imp.downstreamCount} down · ${imp.impactedFlowCount} flows${imp.p0FlowCount > 0 ? ` (${imp.p0FlowCount} P0)` : ''}`,
                          )}
                        </span>
                        {imp.changeType !== 'removed' && (
                          <button
                            type="button"
                            onClick={() => focusCanvasTarget(imp.entityId)}
                            className="inline-flex items-center gap-1 rounded border border-sky-500/40 px-1.5 py-0.5 text-[10px] text-sky-300 hover:bg-sky-500/20"
                          >
                            <Crosshair className="h-3 w-3" />
                            <span>{tr('定位', 'Locate')}</span>
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ) : (
              <div className={`text-[10.5px] ${mutedText}`}>
                {tr(
                  '相对当前基线暂无实体增删改；编辑模型或提交变更后此处会自动呈现 Top 变更实体的 Blast Radius 风险表。',
                  'No entity changes relative to baseline yet; edit the model to preview Blast Radius risk for changed entities.',
                )}
              </div>
            )}
          </div>
        ) : showCompleteness ? (
          completenessCount === 0 ? (
            <div className="flex items-center gap-2 text-emerald-400">
              <CheckCircle2 className="h-4 w-4" />
              <span>
                {tr(
                  `当前工作区已满足「${completenessDepth === 'compact' ? '精简' : completenessDepth === 'detailed' ? '详细' : '完整'}」档位架构完整度目标（0 项缺口）。`,
                  `Workspace meets the "${completenessDepth}" architecture completeness profile (0 gaps).`,
                )}
              </span>
            </div>
          ) : (
            <div className="space-y-2">
              {completenessReport.hints.map((hint, idx) => {
                const isRec = hint.severity === 'recommended';
                const firstTarget = hint.targetIds[0];
                const isViewTarget =
                  firstTarget !== undefined && workspace.views[firstTarget] !== undefined;
                return (
                  <div
                    key={`hint-${hint.code}-${idx}`}
                    className={`rounded-lg border p-2.5 ${
                      isRec
                        ? 'border-teal-500/35 bg-teal-500/10'
                        : isDark
                          ? 'border-slate-700/80 bg-slate-800/40'
                          : 'border-slate-200 bg-slate-50'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div
                        className={`flex items-center gap-2 ${
                          isRec ? 'text-teal-400' : mutedText
                        }`}
                      >
                        <Compass className="h-3.5 w-3.5 shrink-0" />
                        <span className="font-semibold">
                          {formatCompletenessHintTitle(hint.code, hint.title)}
                        </span>
                        <span className="rounded bg-slate-500/20 px-1 py-0.5 text-[9.5px] uppercase">
                          {hint.severity}
                        </span>
                        <span className="opacity-60">{hint.code}</span>
                      </div>
                      <div className="flex items-center gap-1.5">
                        {hint.code === 'HINT_DOMAIN_MISSING_L2_VIEW' && firstTarget !== undefined && (
                          <button
                            type="button"
                            data-testid="quickfix-l2-view-btn"
                            onClick={() => {
                              const res = createL2DomainView(firstTarget);
                              if (res !== null) {
                                setActionBanner(
                                  res.existed
                                    ? tr(
                                        `已切换至已有 L2 域视图 "${res.viewId}"。`,
                                        `Switched to existing L2 domain view "${res.viewId}".`,
                                      )
                                    : tr(
                                        `已一键拆分并切入 L2 域视图 "${res.viewId}"（仅更新 views/，model/ 保持 Clean，可按 Ctrl+Z 撤销）。`,
                                        `Created & opened L2 domain view "${res.viewId}" (views/ only, model/ stays Clean; Ctrl+Z to undo).`,
                                      ),
                                );
                              }
                            }}
                            className="inline-flex items-center gap-1 rounded border border-emerald-500/40 bg-emerald-500/15 px-1.5 py-0.5 text-[10px] text-emerald-300 hover:bg-emerald-500/25"
                          >
                            <Wand2 className="h-3 w-3" />
                            <span>{tr('一键拆分 L2 视图', 'Create L2 View')}</span>
                          </button>
                        )}
                        {hint.code === 'HINT_FLOW_MISSING_SEQUENCE_VIEW' && firstTarget !== undefined && (
                          <button
                            type="button"
                            data-testid="quickfix-seq-view-btn"
                            onClick={() => {
                              const res = createFlowSequenceView(firstTarget);
                              if (res !== null) {
                                setActionBanner(
                                  res.existed
                                    ? tr(
                                        `已切换至已有时序视图 "${res.viewId}"。`,
                                        `Switched to existing sequence view "${res.viewId}".`,
                                      )
                                    : tr(
                                        `已一键生成并预优化生命线的时序视图 "${res.viewId}"（仅更新 views/，可按 Ctrl+Z 撤销）。`,
                                        `Created sequence view "${res.viewId}" with optimized lifeline order (views/ only; Ctrl+Z to undo).`,
                                      ),
                                );
                              }
                            }}
                            className="inline-flex items-center gap-1 rounded border border-emerald-500/40 bg-emerald-500/15 px-1.5 py-0.5 text-[10px] text-emerald-300 hover:bg-emerald-500/25"
                          >
                            <Wand2 className="h-3 w-3" />
                            <span>{tr('一键生成时序视图', 'Create Sequence View')}</span>
                          </button>
                        )}
                        {hint.code === 'HINT_STORAGE_MISSING_DATA_VIEW' && firstTarget !== undefined && (
                          <button
                            type="button"
                            data-testid="quickfix-data-view-btn"
                            onClick={() => {
                              const res = createStorageDataView(firstTarget);
                              if (res !== null) {
                                setActionBanner(
                                  res.existed
                                    ? tr(
                                        `已切换至已有数据视图 "${res.viewId}"。`,
                                        `Switched to existing data view "${res.viewId}".`,
                                      )
                                    : tr(
                                        `已一键生成并自动排版数据视图 "${res.viewId}"（仅更新 views/，可按 Ctrl+Z 撤销）。`,
                                        `Created & auto-laid-out data view "${res.viewId}" (views/ only; Ctrl+Z to undo).`,
                                      ),
                                );
                              }
                            }}
                            className="inline-flex items-center gap-1 rounded border border-emerald-500/40 bg-emerald-500/15 px-1.5 py-0.5 text-[10px] text-emerald-300 hover:bg-emerald-500/25"
                          >
                            <Wand2 className="h-3 w-3" />
                            <span>{tr('一键生成数据视图', 'Create Data View')}</span>
                          </button>
                        )}
                        {hint.code === 'HINT_NO_GOVERNANCE_RULES' && (
                          <button
                            type="button"
                            onClick={handleLoadPresetRules}
                            className="inline-flex items-center gap-1 rounded border border-violet-500/40 px-1.5 py-0.5 text-[10px] text-violet-300 hover:bg-violet-500/20"
                          >
                            <ShieldCheck className="h-3 w-3" />
                            <span>{tr('载入预设规则', 'Load Presets')}</span>
                          </button>
                        )}
                        {firstTarget !== undefined && (
                          <button
                            type="button"
                            onClick={() => {
                              if (isViewTarget) {
                                setActiveView(firstTarget);
                              } else {
                                const ok = focusCanvasTarget(firstTarget);
                                if (!ok) {
                                  setActionBanner(
                                    tr(
                                      `目标 "${firstTarget}" 不在当前视图中。`,
                                      `Target "${firstTarget}" is not in the current view.`,
                                    ),
                                  );
                                }
                              }
                            }}
                            className="inline-flex items-center gap-1 rounded border border-teal-500/40 px-1.5 py-0.5 text-[10px] text-teal-300 hover:bg-teal-500/20"
                          >
                            <Crosshair className="h-3 w-3" />
                            <span>
                              {isViewTarget ? tr('切换视图', 'Open View') : tr('定位', 'Locate')}
                            </span>
                          </button>
                        )}
                      </div>
                    </div>
                    <div className="mt-1 text-[11px] opacity-90">{hint.detail}</div>
                    {hint.targetIds.length > 0 && (
                      <div className={`mt-1 text-[10px] ${mutedText}`}>
                        {tr(
                          `涉及目标：${hint.targetIds.slice(0, 8).join(', ')}${hint.targetIds.length > 8 ? ` (+${hint.targetIds.length - 8})` : ''}`,
                          `Targets: ${hint.targetIds.slice(0, 8).join(', ')}${hint.targetIds.length > 8 ? ` (+${hint.targetIds.length - 8})` : ''}`,
                        )}
                      </div>
                    )}
                    <div className="mt-1 text-[10.5px] opacity-75">
                      {tr(`建议操作：${hint.suggestedAction}`, `Suggested: ${hint.suggestedAction}`)}
                    </div>
                  </div>
                );
              })}
            </div>
          )
        ) : ((showContract ? contractCount : 0) +
          (showRules ? rulesCount : 0) +
          (showCanvas ? canvasCount : 0)) === 0 ? (
          <div className="space-y-2">
            <div className="flex items-center gap-2 text-emerald-400">
              <CheckCircle2 className="h-4 w-4" />
              <span>
                {filterTab === 'canvas'
                  ? isSequenceView
                    ? tr(
                        `当前时序视图 "${activeView?.name ?? activeViewId}" 0 碎片泳道 · 0 倒序折返 · 宽度健康（${canvasLint?.sequenceMetrics?.lifelineCount ?? 0} 条生命线 / ${canvasLint?.sequenceMetrics?.messageCount ?? 0} 条消息）。`,
                        `Sequence view "${activeView?.name ?? activeViewId}": 0 fragmented lanes · 0 backward flows · healthy width (${canvasLint?.sequenceMetrics?.lifelineCount ?? 0} lifelines / ${canvasLint?.sequenceMetrics?.messageCount ?? 0} messages).`,
                      )
                    : tr(
                        `当前视图 "${activeView?.name ?? activeViewId}" 0 重叠 · 0 穿卡 · 0 标签碰撞 · 0 离群节点。`,
                        `View "${activeView?.name ?? activeViewId}": 0 overlaps · 0 card crossings · 0 label collisions · 0 outliers.`,
                      )
                  : filterTab === 'rules'
                    ? fitnessReport.ruleCount === 0
                      ? tr(
                          '当前工作区尚未配置 .arch/rules.yaml（可点击上方「载入推荐治理规则」一键初始化）。',
                          'No .arch/rules.yaml rules yet. Click "Load Preset Rules" above to initialize.',
                        )
                      : tr(
                          `全部 ${fitnessReport.enabledRuleCount} 条架构治理规则 100% 通过。`,
                          `All ${fitnessReport.enabledRuleCount} architecture fitness rules passed.`,
                        )
                    : tr(
                        '0 Hard Errors · 0 Soft Warnings · 0 规则违规 · 0 画布可读性告警 — 契约与排版均健康。',
                        '0 Hard Errors · 0 Soft Warnings · 0 Rule Violations · 0 Canvas Warnings — All checks healthy.',
                      )}
              </span>
            </div>
            {filterTab === 'all' && completenessCount > 0 && (
              <button
                type="button"
                onClick={() => setFilterTab('completeness')}
                className="inline-flex items-center gap-1.5 rounded-lg border border-teal-500/35 bg-teal-500/10 px-2.5 py-1.5 text-[10.5px] text-teal-400 transition hover:bg-teal-500/20"
              >
                <Compass className="h-3.5 w-3.5 shrink-0" />
                <span>
                  {tr(
                    `另有 ${completenessCount} 条建模完整度建议（L2/L3 拆分、时序覆盖等）→ 点击查看`,
                    `${completenessCount} advisory completeness hint(s) available (L2/L3 depth, sequence coverage) -> View`,
                  )}
                </span>
              </button>
            )}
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
                        <span>{tr('定位', 'Locate')}</span>
                      </button>
                    )}
                  </div>
                  <div className="mt-1 text-[11px] opacity-90">
                    {formatContractDiagnosticMessage(err, isEn)}
                  </div>
                  {err.cyclePath !== undefined && (
                    <div className="mt-1 text-[10.5px] text-rose-300">
                      {tr(`环路路径：${err.cyclePath.join(' → ')}`, `Cycle path: ${err.cyclePath.join(' → ')}`)}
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
                        <span>{tr('定位', 'Locate')}</span>
                      </button>
                    )}
                  </div>
                  <div className="mt-1 text-[11px] opacity-90">
                    {formatContractDiagnosticMessage(warn, isEn)}
                  </div>
                </div>
              ))}

            {showRules && rulesCount > 0 && (
              <div className="space-y-2 pt-1">
                {filterTab === 'all' && (
                  <div className={`flex items-center justify-between text-[10px] uppercase tracking-wider ${mutedText}`}>
                    <span>
                      {tr(
                        `架构治理规则 (.arch/rules.yaml · ${fitnessReport.enabledRuleCount} 条启用)`,
                        `Fitness Rules (.arch/rules.yaml · ${fitnessReport.enabledRuleCount} enabled)`,
                      )}
                    </span>
                    <span>
                      {tr(
                        `${fitnessReport.errorCount} 错误 · ${fitnessReport.warningCount} 警告`,
                        `${fitnessReport.errorCount} errors · ${fitnessReport.warningCount} warnings`,
                      )}
                    </span>
                  </div>
                )}
                {fitnessReport.violations.map((rv, idx) => {
                  const isErr = rv.severity === 'error';
                  const focusId = rv.targetId ?? rv.relatedIds?.[0];
                  return (
                    <div
                      key={`rule-${rv.ruleId}-${rv.targetId ?? idx}-${idx}`}
                      className={`rounded-lg border p-2.5 ${
                        isErr
                          ? 'border-violet-500/45 bg-violet-500/12'
                          : 'border-amber-500/35 bg-amber-500/10'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div
                          className={`flex items-center gap-2 ${
                            isErr ? 'text-violet-300' : 'text-amber-400'
                          }`}
                        >
                          <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
                          <span className="font-semibold">
                            {isEn ? (PRESET_RULE_NAME_EN[rv.ruleId] ?? rv.ruleName) : rv.ruleName}
                          </span>
                          <span className="rounded bg-slate-500/20 px-1 py-0.5 text-[9.5px] uppercase">
                            {rv.severity}
                          </span>
                          <span className="opacity-60">{rv.ruleId}</span>
                        </div>
                        {focusId !== undefined && (
                          <button
                            type="button"
                            onClick={() => {
                              const ok = focusCanvasTarget(focusId);
                              if (!ok && rv.relatedIds !== undefined) {
                                const fallback = rv.relatedIds.find((rid) => focusCanvasTarget(rid));
                                if (fallback === undefined) {
                                  setActionBanner(
                                    tr(
                                      `目标 "${focusId}" 不在当前视图中。`,
                                      `Target "${focusId}" is not in the current view.`,
                                    ),
                                  );
                                }
                              }
                              // 若该条违规关联多个实体（如循环依赖环路），在画布中同步多选高亮全部相关节点
                              if (rv.relatedIds !== undefined && activeView !== undefined) {
                                const visibleRelated = Array.from(
                                  new Set(
                                    rv.relatedIds.filter(
                                      (rid) => activeView.nodes[rid] !== undefined,
                                    ),
                                  ),
                                );
                                if (visibleRelated.length > 1) {
                                  setSelectedEntityIds(visibleRelated);
                                }
                              }
                            }}
                            className="inline-flex items-center gap-1 rounded border border-violet-500/40 px-1.5 py-0.5 text-[10px] text-violet-300 hover:bg-violet-500/20"
                          >
                            <Crosshair className="h-3 w-3" />
                            <span>{tr('定位', 'Locate')}</span>
                          </button>
                        )}
                      </div>
                      <div className="mt-1 text-[11px] opacity-95">{rv.message}</div>
                      {rv.suggestion !== undefined && (
                        <div className="mt-1 text-[10.5px] opacity-75">
                          {tr(`建议：${rv.suggestion}`, `Suggestion: ${rv.suggestion}`)}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            {showCanvas && canvasCount > 0 && (
              <div className="space-y-2 pt-1">
                {(filterTab === 'all' || canvasLint?.sequenceMetrics !== undefined) && (
                  <div className={`flex items-center justify-between text-[10px] uppercase tracking-wider ${mutedText}`}>
                    <span>
                      {canvasLint?.sequenceMetrics !== undefined
                        ? tr(
                            `时序图可读性诊断 (${canvasLint.viewName}) · ${canvasLint.sequenceMetrics.lifelineCount} 生命线 / ${canvasLint.sequenceMetrics.messageCount} 消息`,
                            `Sequence Readability (${canvasLint.viewName}) · ${canvasLint.sequenceMetrics.lifelineCount} Lifelines / ${canvasLint.sequenceMetrics.messageCount} Messages`,
                          )
                        : tr(
                            `画布可读性诊断 (${canvasLint?.viewName ?? activeViewId}) · 交叉线 ${canvasLint?.crossingCount ?? 0}`,
                            `Canvas Readability (${canvasLint?.viewName ?? activeViewId}) · Crossings ${canvasLint?.crossingCount ?? 0}`,
                          )}
                    </span>
                    <span>
                      {canvasLint?.sequenceMetrics !== undefined
                        ? tr(
                            `宽 ${canvasLint.sequenceMetrics.width}px · 逆向 ${canvasLint.sequenceMetrics.backwardMessageCount} · 碎片域 ${canvasLint.sequenceMetrics.fragmentedDomains.length}`,
                            `Width ${canvasLint.sequenceMetrics.width}px · Backward ${canvasLint.sequenceMetrics.backwardMessageCount} · Fragmented Domains ${canvasLint.sequenceMetrics.fragmentedDomains.length}`,
                          )
                        : tr(
                            `重叠 ${canvasLint?.overlapCount ?? 0} · 穿卡 ${canvasLint?.cardPenetrationCount ?? 0} · 标签压卡 ${canvasLint?.labelCollisionCount ?? 0} · 离群 ${canvasLint?.outlierCount ?? 0}`,
                            `Overlaps ${canvasLint?.overlapCount ?? 0} · Penetrations ${canvasLint?.cardPenetrationCount ?? 0} · Label Collisions ${canvasLint?.labelCollisionCount ?? 0} · Outliers ${canvasLint?.outlierCount ?? 0}`,
                          )}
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
                              setActionBanner(
                                tr(
                                  `目标 "${cw.targetId}" 当前视图中不可直接聚焦。`,
                                  `Target "${cw.targetId}" cannot be focused in the current view.`,
                                ),
                              );
                            }
                          }}
                          className="inline-flex items-center gap-1 rounded border border-sky-500/40 px-1.5 py-0.5 text-[10px] text-sky-300 hover:bg-sky-500/20"
                          title={tr('在画布中平滑定位并高亮该目标', 'Pan to and highlight this target on canvas')}
                        >
                          <Crosshair className="h-3 w-3" />
                          <span>{tr('定位', 'Locate')}</span>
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

      {ruleModalOpen && (
        <RuleEditorModal
          open={ruleModalOpen}
          isDark={isDark}
          workspace={workspace}
          initialRule={editingRule}
          onSave={(rule) => {
            upsertArchitectureRule(rule);
            setRuleModalOpen(false);
            setEditingRule(null);
            setFilterTab('rules');
            setActionBanner(
              tr(
                `已保存架构治理规则「${rule.name}」至 .arch/rules.yaml。`,
                `Saved architecture rule "${rule.name}" to .arch/rules.yaml.`,
              ),
            );
          }}
          onClose={() => {
            setRuleModalOpen(false);
            setEditingRule(null);
          }}
        />
      )}
    </div>
  );
}
