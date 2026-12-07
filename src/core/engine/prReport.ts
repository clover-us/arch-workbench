// ============================================================================
// ArchWeft PR Architecture Gate Report Engine (v0.21)
// Pure TypeScript — ZERO React, Zustand, DOM, or Node.js dependencies.
// Combines Contract Validation, Fitness Rules, optional Canvas/Sequence Lint,
// Semantic Diff, Blast Radius on changed entities, and Completeness Hints into
// a single deterministic PR gate payload & sticky GitHub Markdown comment.
// ============================================================================

import type {
  DiagnosticItem,
  FitnessRuleReport,
  ValidationReport,
  WorkspaceState,
} from '../schema/types';
import { lintWorkspaceCanvas, type WorkspaceCanvasLintResult } from './canvasLint';
import {
  analyzeArchitectureCompleteness,
  type ArchitectureCompletenessReport,
  type ArchitectureModelingDepth,
} from './completenessHints';
import { evaluateArchitectureRules } from './fitnessRules';
import {
  analyzeEntityImpact,
  type ImpactAnalysisReport,
  type ImpactRiskLevel,
} from './impactAnalysis';
import {
  computeSemanticDiff,
  formatSemanticDiffMarkdown,
  type SemanticDiffReport,
} from './semanticDiff';
import { compareAscii } from './utils/common';
import { validateWorkspace } from './validator';

export const PR_GATE_COMMENT_MARKER = '<!-- archweft:pr-gate-report -->';

export interface PrArchitectureReportOptions {
  baseLabel?: string;
  strict?: boolean;
  includeCanvasLint?: boolean;
  includeRules?: boolean;
  depth?: ArchitectureModelingDepth;
  maxImpactEntities?: number;
  impactMaxDepth?: number;
  envOverlayId?: string | null;
  rawEntityFileSource?: Record<string, 'entities.yaml' | 'schemas.yaml'>;
  extraDiagnostics?: DiagnosticItem[];
}

export interface PrChangedEntityImpact {
  entityId: string;
  entityName: string;
  entityKind: string;
  changeType: 'added' | 'modified' | 'removed';
  riskLevel: ImpactRiskLevel;
  upstreamCount: number;
  downstreamCount: number;
  impactedFlowCount: number;
  p0FlowCount: number;
  hasPii: boolean;
  riskReasons: string[];
  report: ImpactAnalysisReport;
}

export interface PrArchitectureReport {
  workspaceId: string;
  workspaceName: string;
  baseLabel: string;
  strict: boolean;
  passed: boolean;
  failReasons: string[];
  validation: ValidationReport;
  fitness: FitnessRuleReport | null;
  canvasLint: WorkspaceCanvasLintResult | null;
  completeness: ArchitectureCompletenessReport;
  diff: SemanticDiffReport;
  changedEntityImpacts: PrChangedEntityImpact[];
  highestImpactRisk: ImpactRiskLevel | 'none';
}

const RISK_WEIGHT: Record<ImpactRiskLevel, number> = {
  critical: 4,
  high: 3,
  medium: 2,
  low: 1,
};

function riskBadge(risk: ImpactRiskLevel | 'none'): string {
  switch (risk) {
    case 'critical':
      return 'CRITICAL';
    case 'high':
      return 'HIGH';
    case 'medium':
      return 'MEDIUM';
    case 'low':
      return 'LOW';
    case 'none':
      return 'NONE';
  }
}

function escapeMdCell(value: string): string {
  return value.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

/**
 * 构建单次 PR 架构门禁综合报告（纯函数、确定性输出）。
 */
export function buildPrArchitectureReport(
  headWorkspace: WorkspaceState,
  baseWorkspace: WorkspaceState | null,
  options: PrArchitectureReportOptions = {},
): PrArchitectureReport {
  const baseLabel = options.baseLabel ?? 'HEAD';
  const strict = options.strict === true;
  const includeCanvasLint = options.includeCanvasLint === true;
  const includeRules = options.includeRules !== false;
  const depth: ArchitectureModelingDepth = options.depth ?? 'standard';
  const maxImpactEntities = Math.max(1, Math.min(20, options.maxImpactEntities ?? 5));
  const impactMaxDepth = Math.max(1, Math.min(5, options.impactMaxDepth ?? 2));

  const validation = validateWorkspace(headWorkspace, {
    ...(options.rawEntityFileSource !== undefined
      ? { rawEntityFileSource: options.rawEntityFileSource }
      : {}),
    ...(options.extraDiagnostics !== undefined
      ? { extraDiagnostics: options.extraDiagnostics }
      : {}),
  });
  const fitness = includeRules
    ? evaluateArchitectureRules(
        headWorkspace,
        options.envOverlayId !== undefined ? { envOverlayId: options.envOverlayId } : undefined,
      )
    : null;
  const canvasLint = includeCanvasLint ? lintWorkspaceCanvas(headWorkspace) : null;
  const completeness = analyzeArchitectureCompleteness(headWorkspace, { depth });
  const diff = computeSemanticDiff(baseWorkspace, headWorkspace);

  // 对本次 PR 中变更（修改 / 删除 / 新增）的实体自动计算 Blast Radius，并按风险从高到低截取 Top N
  const impactCandidates: Array<{
    entityId: string;
    changeType: 'added' | 'modified' | 'removed';
    sourceWorkspace: WorkspaceState;
  }> = [];
  const seenIds = new Set<string>();

  for (const ent of diff.entities.modified) {
    if (!seenIds.has(ent.id)) {
      seenIds.add(ent.id);
      impactCandidates.push({
        entityId: ent.id,
        changeType: 'modified',
        sourceWorkspace: headWorkspace,
      });
    }
  }
  if (baseWorkspace !== null) {
    for (const ent of diff.entities.removed) {
      if (!seenIds.has(ent.id)) {
        seenIds.add(ent.id);
        impactCandidates.push({
          entityId: ent.id,
          changeType: 'removed',
          sourceWorkspace: baseWorkspace,
        });
      }
    }
  }
  for (const ent of diff.entities.added) {
    if (!seenIds.has(ent.id)) {
      seenIds.add(ent.id);
      impactCandidates.push({
        entityId: ent.id,
        changeType: 'added',
        sourceWorkspace: headWorkspace,
      });
    }
  }

  const allImpacts: PrChangedEntityImpact[] = [];
  for (const cand of impactCandidates) {
    const impact = analyzeEntityImpact(cand.sourceWorkspace, cand.entityId, {
      maxDepth: impactMaxDepth,
      direction: 'both',
    });
    if (impact === null) continue;
    const p0FlowCount = impact.impactedFlows.filter((f) => f.criticality === 'P0').length;
    allImpacts.push({
      entityId: impact.target.id,
      entityName: impact.target.name,
      entityKind: impact.target.kind,
      changeType: cand.changeType,
      riskLevel: impact.riskLevel,
      upstreamCount: impact.upstream.length,
      downstreamCount: impact.downstream.length,
      impactedFlowCount: impact.impactedFlows.length,
      p0FlowCount,
      hasPii: impact.target.hasPii || impact.upstream.some((u) => u.hasPii) || impact.downstream.some((d) => d.hasPii),
      riskReasons: impact.riskReasons,
      report: impact,
    });
  }

  allImpacts.sort(
    (a, b) =>
      RISK_WEIGHT[b.riskLevel] - RISK_WEIGHT[a.riskLevel] ||
      b.p0FlowCount - a.p0FlowCount ||
      b.upstreamCount + b.downstreamCount - (a.upstreamCount + a.downstreamCount) ||
      compareAscii(a.entityId, b.entityId),
  );
  const changedEntityImpacts = allImpacts.slice(0, maxImpactEntities);
  const highestImpactRisk: ImpactRiskLevel | 'none' =
    changedEntityImpacts[0]?.riskLevel ?? 'none';

  const failReasons: string[] = [];
  if (validation.errors.length > 0) {
    failReasons.push(`Contract validation found ${validation.errors.length} Hard Error(s)`);
  }
  if (fitness !== null && fitness.errorCount > 0) {
    failReasons.push(`Fitness rules found ${fitness.errorCount} error-level violation(s)`);
  }
  if (strict) {
    if (validation.warnings.length > 0) {
      failReasons.push(`Strict mode: ${validation.warnings.length} contract warning(s)`);
    }
    if (fitness !== null && fitness.warningCount > 0) {
      failReasons.push(`Strict mode: ${fitness.warningCount} fitness rule warning(s)`);
    }
    if (canvasLint !== null && canvasLint.totalWarnings > 0) {
      failReasons.push(`Strict mode: ${canvasLint.totalWarnings} canvas readability warning(s)`);
    }
  }

  return {
    workspaceId: headWorkspace.config.id,
    workspaceName: headWorkspace.config.name,
    baseLabel,
    strict,
    passed: failReasons.length === 0,
    failReasons,
    validation,
    fitness,
    canvasLint,
    completeness,
    diff,
    changedEntityImpacts,
    highestImpactRisk,
  };
}

/**
 * 将 PR 架构门禁报告渲染为带 Sticky 标记（<!-- archweft:pr-gate-report -->）的 GitHub Markdown。
 */
export function formatPrArchitectureReportMarkdown(report: PrArchitectureReport): string {
  const lines: string[] = [];
  const statusLabel = report.passed ? 'PASSED' : 'FAILED';
  const statusIcon = report.passed ? '✅' : '❌';

  lines.push(PR_GATE_COMMENT_MARKER);
  lines.push(`## ${statusIcon} ArchWeft Architecture PR Gate — ${statusLabel}`);
  lines.push('');
  lines.push(
    `> Workspace: **${escapeMdCell(report.workspaceName)}** (\`${report.workspaceId}\`) · Baseline: \`${report.baseLabel}\` · Mode: \`${report.strict ? 'strict' : 'standard'}\``,
  );
  lines.push('');

  // 总览表
  const { summary: ds } = report.diff;
  const diffSummary = report.diff.hasChanges
    ? `Entities \`+${ds.entitiesAdded}/~${ds.entitiesModified}/-${ds.entitiesRemoved}\` · Relations \`+${ds.relationsAdded}/~${ds.relationsModified}/-${ds.relationsRemoved}\` · Flows \`+${ds.flowsAdded}/~${ds.flowsModified}/-${ds.flowsRemoved}\``
    : 'No semantic architecture changes';

  lines.push('| Check | Status | Details |');
  lines.push('| --- | --- | --- |');
  lines.push(
    `| Contract Validation | ${report.validation.errors.length === 0 ? '✅ Pass' : '❌ Fail'} | ${report.validation.errors.length} error(s), ${report.validation.warnings.length} warning(s) |`,
  );
  if (report.fitness !== null) {
    const ruleOk =
      report.fitness.errorCount === 0 && (!report.strict || report.fitness.warningCount === 0);
    lines.push(
      `| Fitness Rules | ${ruleOk ? '✅ Pass' : '❌ Fail'} | ${report.fitness.enabledRuleCount} enabled · ${report.fitness.errorCount} error(s), ${report.fitness.warningCount} warning(s) |`,
    );
  }
  if (report.canvasLint !== null) {
    const canvasOk = !report.strict || report.canvasLint.totalWarnings === 0;
    lines.push(
      `| Canvas & Sequence Lint | ${canvasOk ? '✅ Pass' : '❌ Fail'} | ${report.canvasLint.views.length} view(s) · ${report.canvasLint.totalWarnings} warning(s) |`,
    );
  }
  lines.push(
    `| Semantic Diff | ${report.diff.hasChanges ? 'ℹ️ Changed' : '✅ Clean'} | ${diffSummary} |`,
  );
  lines.push(
    `| Blast Radius | ${report.highestImpactRisk === 'critical' || report.highestImpactRisk === 'high' ? `⚠️ ${riskBadge(report.highestImpactRisk)}` : `ℹ️ ${riskBadge(report.highestImpactRisk)}`} | ${report.changedEntityImpacts.length} changed entit(y/ies) analyzed |`,
  );
  lines.push(
    `| Completeness (${report.completeness.depth}) | ${report.completeness.isComplete ? '✅ Complete' : 'ℹ️ Advisory'} | ${report.completeness.hintCount} hint(s) · L2 ${report.completeness.metrics.domainsWithL2View}/${report.completeness.metrics.domainCount} · L3 ${report.completeness.metrics.coreServicesWithL3View}/${report.completeness.metrics.coreServiceCount} · Seq ${report.completeness.metrics.flowsWithSequenceView}/${report.completeness.metrics.flowCount} |`,
  );
  lines.push('');

  if (report.failReasons.length > 0) {
    lines.push('### Blocking Reasons');
    for (const reason of report.failReasons) {
      lines.push(`- ${reason}`);
    }
    lines.push('');
  }

  if (report.validation.errors.length > 0 || report.validation.warnings.length > 0) {
    lines.push('### Contract Diagnostics');
    for (const err of report.validation.errors.slice(0, 15)) {
      lines.push(
        `- **[ERROR] \`${err.code}\`**${err.filePath !== undefined ? ` (${err.filePath})` : ''}: ${err.message}`,
      );
    }
    for (const warn of report.validation.warnings.slice(0, 15)) {
      lines.push(
        `- **[WARN] \`${warn.code}\`**${warn.filePath !== undefined ? ` (${warn.filePath})` : ''}: ${warn.message}`,
      );
    }
    lines.push('');
  }

  if (report.fitness !== null && report.fitness.violations.length > 0) {
    lines.push('### Architecture Fitness Rule Violations');
    lines.push('| Severity | Rule | Target | Message |');
    lines.push('| --- | --- | --- | --- |');
    for (const v of report.fitness.violations.slice(0, 20)) {
      lines.push(
        `| \`${v.severity.toUpperCase()}\` | \`${escapeMdCell(v.ruleId)}\` | \`${escapeMdCell(v.targetId ?? '-')}\` | ${escapeMdCell(v.message)} |`,
      );
    }
    if (report.fitness.violations.length > 20) {
      lines.push('');
      lines.push(`_...and ${report.fitness.violations.length - 20} more violation(s)._`);
    }
    lines.push('');
  }

  if (report.canvasLint !== null && report.canvasLint.totalWarnings > 0) {
    lines.push('### Canvas & Sequence Readability Warnings');
    for (const warn of report.canvasLint.warnings.slice(0, 15)) {
      lines.push(
        `- **\`${warn.code}\`**${warn.filePath !== undefined ? ` (${warn.filePath})` : ''}: ${warn.message}`,
      );
    }
    if (report.canvasLint.warnings.length > 15) {
      lines.push(`- _...and ${report.canvasLint.warnings.length - 15} more warning(s)._`);
    }
    lines.push('');
  }

  if (report.changedEntityImpacts.length > 0) {
    lines.push('### Blast Radius (Top Changed Entities)');
    lines.push('| Entity | Change | Risk | Upstream / Downstream | Impacted Flows | PII |');
    lines.push('| --- | --- | --- | --- | --- | --- |');
    for (const imp of report.changedEntityImpacts) {
      const flowNote =
        imp.p0FlowCount > 0
          ? `${imp.impactedFlowCount} (${imp.p0FlowCount} P0)`
          : `${imp.impactedFlowCount}`;
      lines.push(
        `| \`${escapeMdCell(imp.entityId)}\` (${escapeMdCell(imp.entityName)}) | \`${imp.changeType}\` | **${riskBadge(imp.riskLevel)}** | ${imp.upstreamCount} up / ${imp.downstreamCount} down | ${flowNote} | ${imp.hasPii ? 'Yes' : 'No'} |`,
      );
    }
    lines.push('');
  }

  if (report.diff.hasChanges) {
    lines.push('<details>');
    lines.push('<summary>Semantic Architecture Diff Details</summary>');
    lines.push('');
    lines.push(formatSemanticDiffMarkdown(report.diff, report.baseLabel).trimEnd());
    lines.push('');
    lines.push('</details>');
    lines.push('');
  }

  if (report.completeness.hints.length > 0) {
    lines.push('<details>');
    lines.push(
      `<summary>Advisory Architecture Completeness Hints (${report.completeness.hintCount} · non-blocking)</summary>`,
    );
    lines.push('');
    for (const hint of report.completeness.hints) {
      lines.push(`- **\`${hint.code}\`** (${hint.severity}): ${hint.title} — ${hint.detail}`);
    }
    lines.push('');
    lines.push('</details>');
    lines.push('');
  }

  lines.push('_Generated by ArchWeft (`arch pr-report`)._');
  lines.push('');
  return lines.join('\n');
}
