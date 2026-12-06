import { useMemo, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Search,
  SlidersHorizontal,
} from 'lucide-react';
import {
  formatPermissionLabel,
  formatRiskLabel,
  isRiskAllowedByPermission,
  type McpPolicyConfig,
} from '../../../core/mcp/policyEngine';
import {
  MCP_CATEGORIES,
  MCP_PROMPTS_DEFINITIONS,
  MCP_TOOLS_META,
  getToolsByCategory,
  getToolsByToolset,
  getToolsetsByCategory,
  type McpCategoryId,
  type McpPermissionLevel,
  type McpToolRisk,
} from '../../../core/mcp/toolCatalog';
import { RESOURCE_DEFINITIONS } from '../../../core/mcp/toolDefinitions';
import { useI18n } from '../../../utils/i18n';

interface McpCapabilitiesPaneProps {
  isDark: boolean;
  cardBg: string;
  borderClass: string;
  mutedText: string;
  segWrap: string;
  segActive: string;
  segIdle: string;
  policy: McpPolicyConfig;
  onUpdatePolicy: (updater: (prev: McpPolicyConfig) => McpPolicyConfig) => void;
  renderToggle: (checked: boolean, onToggle: () => void, label: string) => JSX.Element;
}

const RISK_LABEL_EN: Record<McpToolRisk, string> = {
  read: 'Read',
  write: 'Write',
  high: 'High Risk',
};

const PERMISSION_LABEL_EN: Record<McpPermissionLevel, string> = {
  deny: 'Denied',
  read_only: 'Read Only',
  safe_write: 'Safe Write',
  full_access: 'Full Access',
};

const EN_CATEGORY_COPY: Record<McpCategoryId, { label: string; description: string }> = {
  workspace: {
    label: 'Workspace & Projects',
    description: 'Discover authorized local projects, topology summary, and canvas view catalog.',
  },
  discovery: {
    label: 'Model Search & Context',
    description: 'Query entities, 1-hop upstream/downstream context, pre-change briefs, and business flows.',
  },
  data_models: {
    label: 'Multi-Model Data Contracts',
    description: 'Inspect ER schemas, Redis cache keys, MQ event contracts, and sync SQL DDL.',
  },
  modeling: {
    label: 'Architecture Modeling',
    description: 'Create, update, batch-commit, or delete semantic entities, relations, flows, and ADRs.',
  },
  views_layout: {
    label: 'Views & Canvas Layout',
    description: 'Manage view projections, deterministic auto-layout, and canvas readability lint.',
  },
  governance: {
    label: 'Governance, Drift & Audit',
    description: 'Evaluate fitness rules, detect drift, analyze blast radius, semantic Git diff, and heal workspace.',
  },
  export: {
    label: 'Docs & Diagram Export',
    description: 'Generate complete architecture RFC packages and standalone SVG / Mermaid diagrams.',
  },
};

const EN_TOOLSET_COPY: Record<string, { label: string; description: string }> = {
  ts_workspace_overview: {
    label: 'Projects & Workspace Summary',
    description: 'List visible local projects, topology counts, view catalog, and health summary.',
  },
  ts_entity_search: {
    label: 'Entity & Context Search',
    description: 'Filter entities by kind, parent domain, or keyword, and inspect 1-hop dependencies.',
  },
  ts_brief_and_flows: {
    label: 'Pre-Change Brief & Flows',
    description: 'Fetch entity contracts, blast radius, and rules in one call, plus end-to-end flows.',
  },
  ts_data_query: {
    label: 'Multi-Model Data Query',
    description: 'Read table constraints (PK/FK/UQ), Redis cache key specs, and MQ event schemas.',
  },
  ts_ddl_sync: {
    label: 'Incremental SQL DDL Sync',
    description: 'Losslessly sync PostgreSQL DDL into schemas.yaml / relations.yaml (preserving IDs).',
  },
  ts_entity_relation_write: {
    label: 'Entities, Relations & Batch',
    description: 'Create/update semantic entities & relations, or atomically commit multi-file batches.',
  },
  ts_flow_adr_write: {
    label: 'Business Flows & ADRs',
    description: 'Maintain business call flows (flows.yaml) and architecture decision records (adrs.yaml).',
  },
  ts_destructive_delete: {
    label: 'Controlled Delete (High Risk)',
    description: 'Delete entities or relations with impact pre-check, dryRun preview, and cascade guard.',
  },
  ts_view_lint: {
    label: 'Canvas Readability Lint',
    description: 'Detect overlapping cards, crossing edges, label collisions, and outlier coordinates.',
  },
  ts_view_layout_write: {
    label: 'View Projection & Auto Layout',
    description: 'Manage view projections and run deterministic layered layout using real card bounds.',
  },
  ts_governance_read: {
    label: 'Rules, Impact & Semantic Diff',
    description: 'Run contract lint, drift check, rule evaluation, blast radius, and Git semantic diff.',
  },
  ts_repo_scan_and_rules: {
    label: 'Repo Scan, Staging & Rules',
    description: 'Scan K8s/Compose/OpenAPI/Proto/DDL, review staging candidates, and manage rules.',
  },
  ts_workspace_heal: {
    label: 'One-Click Workspace Heal (High Risk)',
    description: 'Clean dangling references and fix partition mismatches; directly rewrites model & view files.',
  },
  ts_doc_export: {
    label: 'RFC Docs & Diagram Export',
    description: 'Generate architecture RFC design docs and single-view SVG / Mermaid exports.',
  },
};

const EN_TOOL_DESC: Record<string, string> = {
  arch_list_projects: 'List local architecture workspaces visible to MCP, with paths and effective permission levels',
  arch_get_summary: 'Read topology overview, entity counts, views/flows catalog, rules, and lint health',
  arch_list_views: 'Read all views with kinds, data model subtypes, drilldown roots, and projected nodes',
  arch_query_entities: 'Search services, databases, caches, queues, tables, and members by kind, parent, or keyword',
  arch_get_entity_context: "Read an entity's ancestor chain, children, upstream/downstream relations, and flows",
  arch_pre_change_brief: 'Aggregate entity contracts, data constraints, blast radius, ADRs, and fitness rules in one call',
  arch_get_flow_trace: 'Read end-to-end business flow steps, branches, loops, protocols, and notes',
  arch_get_er_schema: 'Read table schemas, column types, constraints (PK/FK/NN/UQ/IDX), and foreign keys',
  arch_get_data_models: 'Read relational tables, Redis cache keys, MQ event schemas, and cross-store lineage',
  arch_sync_sql_ddl: 'Losslessly sync PostgreSQL DDL to schemas.yaml / relations.yaml',
  arch_upsert_entity: 'Safely write model/entities.yaml or schemas.yaml with Hard Error gating',
  arch_upsert_relation: 'Safely write model/relations.yaml, blocking dangling refs while preserving existing fields',
  arch_apply_batch: 'Atomically commit entities, relations, flows, and ADRs in one transaction (all-or-nothing)',
  arch_upsert_flow: 'Maintain business sequence flows in model/flows.yaml without touching view files',
  arch_upsert_adr: 'Maintain architecture decision records and linked entities in model/adrs.yaml',
  arch_delete_entity: 'Delete a semantic entity (supports dryRun impact preview & cascade flag)',
  arch_delete_relation: 'Delete a semantic relation (validates flow refs, supports dryRun & cascade cleanup)',
  arch_lint_canvas: 'Pre-render check for node overlaps, edge crossings, label collisions, and outliers',
  arch_manage_view: 'Edit views/*.view.yaml only, enforcing view governance and node projections',
  arch_auto_layout: 'Deterministically re-layout view coordinates using real card bounds (strict Model/View isolation)',
  arch_validate_and_drift: 'Run Hard/Soft lint and compare against Docker Compose / OpenAPI / Protobuf',
  arch_check_rules: 'Evaluate declarative fitness rules in .arch/rules.yaml and report violations',
  arch_analyze_impact: 'Compute blast radius, impacted P0/P1 flows, ADRs, and risk rating for an entity change',
  arch_get_semantic_diff: 'Compare current workspace against a Git baseline (default HEAD) for semantic changes',
  arch_scan_repo: 'Scan K8s/Compose/OpenAPI/Proto/DDL and stage reviewable architecture candidates',
  arch_review_candidates: 'Accept or dismiss pending candidates in .arch/staging/candidates.yaml',
  arch_import_docker_compose: 'Losslessly import docker-compose.yml services & dependencies (reusing existing Entity.id)',
  arch_upsert_rule: 'Edit .arch/rules.yaml only: create/update/delete fitness rules or load presets',
  arch_heal_workspace: 'Auto-fix dangling references and partition mismatches (preview with dryRun first)',
  arch_export_rfc: 'Export deterministic architecture RFC docs covering views, APIs, data models, flows, and ADRs',
  arch_export_diagram: 'Deterministically export a view to Mermaid code or standalone SVG',
};

function RiskBadge({ risk }: { risk: McpToolRisk }) {
  const { tr } = useI18n();
  const cls =
    risk === 'read'
      ? 'border-emerald-500/30 bg-emerald-500/12 text-emerald-400'
      : risk === 'write'
        ? 'border-amber-500/35 bg-amber-500/12 text-amber-400'
        : 'border-rose-500/35 bg-rose-500/12 text-rose-400';
  return (
    <span className={`inline-flex items-center rounded-md border px-1.5 py-0.5 text-[9.5px] font-medium ${cls}`}>
      {tr(formatRiskLabel(risk), RISK_LABEL_EN[risk])}
    </span>
  );
}

export function McpCapabilitiesPane({
  isDark,
  cardBg,
  borderClass,
  mutedText,
  segWrap,
  segActive,
  segIdle,
  policy,
  onUpdatePolicy,
  renderToggle,
}: McpCapabilitiesPaneProps) {
  const { tr } = useI18n();
  const [search, setSearch] = useState('');
  const [viewMode, setViewMode] = useState<'category' | 'overview'>('category');
  const [onlyEnabled, setOnlyEnabled] = useState(false);
  const [selectedNav, setSelectedNav] = useState<McpCategoryId | 'advanced'>('workspace');
  const [expandedToolsets, setExpandedToolsets] = useState<Record<string, boolean>>({});

  const isToolEnabled = (toolName: string, toolsetId: string): boolean => {
    return (
      !policy.disabledToolsets.includes(toolsetId) &&
      !policy.disabledTools.includes(toolName)
    );
  };

  const toggleToolset = (toolsetId: string): void => {
    const tools = getToolsByToolset(toolsetId);
    const allEnabled = tools.every((t) => isToolEnabled(t.name, toolsetId));
    onUpdatePolicy((prev) => {
      const nextDisabledToolsets = allEnabled
        ? Array.from(new Set([...prev.disabledToolsets, toolsetId]))
        : prev.disabledToolsets.filter((id) => id !== toolsetId);
      const toolNames = new Set(tools.map((t) => t.name));
      const nextDisabledTools = allEnabled
        ? prev.disabledTools
        : prev.disabledTools.filter((n) => !toolNames.has(n));
      return {
        ...prev,
        disabledToolsets: nextDisabledToolsets,
        disabledTools: nextDisabledTools,
      };
    });
  };

  const toggleSingleTool = (toolName: string, toolsetId: string): void => {
    const currentlyOn = isToolEnabled(toolName, toolsetId);
    onUpdatePolicy((prev) => {
      if (currentlyOn) {
        return {
          ...prev,
          disabledTools: Array.from(new Set([...prev.disabledTools, toolName])),
        };
      }
      // 开启单工具时，如果整个工具集被关过，需要把其余工具转入 disabledTools 并解封工具集
      if (prev.disabledToolsets.includes(toolsetId)) {
        const siblings = getToolsByToolset(toolsetId)
          .map((t) => t.name)
          .filter((n) => n !== toolName);
        return {
          ...prev,
          disabledToolsets: prev.disabledToolsets.filter((id) => id !== toolsetId),
          disabledTools: Array.from(
            new Set([
              ...prev.disabledTools.filter((n) => n !== toolName),
              ...siblings,
            ]),
          ),
        };
      }
      return {
        ...prev,
        disabledTools: prev.disabledTools.filter((n) => n !== toolName),
      };
    });
  };

  const setCategoryAll = (categoryId: McpCategoryId, enabled: boolean): void => {
    const catToolsets = getToolsetsByCategory(categoryId).map((ts) => ts.id);
    const catTools = getToolsByCategory(categoryId).map((t) => t.name);
    onUpdatePolicy((prev) => {
      if (enabled) {
        const tsSet = new Set(catToolsets);
        const tSet = new Set(catTools);
        return {
          ...prev,
          disabledToolsets: prev.disabledToolsets.filter((id) => !tsSet.has(id)),
          disabledTools: prev.disabledTools.filter((n) => !tSet.has(n)),
        };
      }
      return {
        ...prev,
        disabledToolsets: Array.from(new Set([...prev.disabledToolsets, ...catToolsets])),
      };
    });
  };

  const query = search.trim().toLowerCase();

  const overviewTools = useMemo(() => {
    return MCP_TOOLS_META.filter((tool) => {
      const on = isToolEnabled(tool.name, tool.toolsetId);
      if (onlyEnabled && !on) return false;
      if (query === '') return true;
      const enDesc = EN_TOOL_DESC[tool.name] ?? '';
      const hay = `${tool.name} ${tool.label} ${tool.description} ${enDesc} ${tool.categoryId}`.toLowerCase();
      return hay.includes(query);
    });
  }, [onlyEnabled, policy.disabledTools, policy.disabledToolsets, query]);

  const activeCategory =
    selectedNav === 'advanced'
      ? null
      : (MCP_CATEGORIES.find((c) => c.id === selectedNav) ?? MCP_CATEGORIES[0]!);

  const activeToolsets = useMemo(() => {
    if (activeCategory === null) return [];
    return getToolsetsByCategory(activeCategory.id).filter((ts) => {
      const tools = getToolsByToolset(ts.id);
      const anyOn = tools.some((t) => isToolEnabled(t.name, ts.id));
      if (onlyEnabled && !anyOn) return false;
      if (query === '') return true;
      const enTs = EN_TOOLSET_COPY[ts.id];
      const hay = [
        ts.label,
        ts.description,
        enTs?.label ?? '',
        enTs?.description ?? '',
        ...tools.map((t) => `${t.name} ${t.label} ${t.description} ${EN_TOOL_DESC[t.name] ?? ''}`),
      ]
        .join(' ')
        .toLowerCase();
      return hay.includes(query);
    });
  }, [activeCategory, onlyEnabled, policy.disabledTools, policy.disabledToolsets, query]);

  const activeCategoryStats = useMemo(() => {
    if (activeCategory === null) return null;
    const toolsets = getToolsetsByCategory(activeCategory.id);
    const tools = getToolsByCategory(activeCategory.id);
    const enabledCount = tools.filter((t) => isToolEnabled(t.name, t.toolsetId)).length;
    return {
      toolsetCount: toolsets.length,
      toolCount: tools.length,
      enabledCount,
    };
  }, [activeCategory, policy.disabledTools, policy.disabledToolsets]);

  const subCardBg = isDark
    ? 'border-white/[0.08] bg-[#0B0B13]/85'
    : 'border-slate-200/90 bg-white';

  return (
    <div className="space-y-3.5">
      {/* 顶部搜索与视图切换条（对齐参考图 2） */}
      <div className="flex flex-wrap items-center gap-2.5">
        <div className="relative min-w-[200px] flex-1">
          <Search className={`pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 ${mutedText}`} />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={tr('搜索分类、能力或工具...', 'Search categories, capabilities, or tools...')}
            className={`w-full rounded-xl border py-1.5 pl-8 pr-3 text-xs outline-none ${borderClass} ${
              isDark
                ? 'bg-[#090910] text-slate-100 placeholder:text-slate-500 focus:border-violet-500/60'
                : 'bg-white text-slate-900 placeholder:text-slate-400 focus:border-violet-500'
            }`}
          />
        </div>

        <div className={`inline-flex items-center gap-0.5 rounded-xl border p-0.5 ${segWrap}`}>
          <button
            type="button"
            onClick={() => setViewMode('category')}
            className={`rounded-lg px-2.5 py-1 text-[11px] font-medium transition ${
              viewMode === 'category' ? segActive : segIdle
            }`}
          >
            {tr('分类管理', 'By Category')}
          </button>
          <button
            type="button"
            onClick={() => setViewMode('overview')}
            className={`rounded-lg px-2.5 py-1 text-[11px] font-medium transition ${
              viewMode === 'overview' ? segActive : segIdle
            }`}
          >
            {tr('全局总览', 'All Tools')}
          </button>
        </div>

        <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px]">
          <input
            type="checkbox"
            checked={onlyEnabled}
            onChange={(e) => setOnlyEnabled(e.target.checked)}
            className="accent-violet-500"
          />
          <span>{tr('仅显示已开启', 'Enabled only')}</span>
        </label>
      </div>

      {/* 全局总览模式 */}
      {viewMode === 'overview' ? (
        <div className="space-y-2">
          <div className={`text-[11px] ${mutedText}`}>
            {tr(
              `共匹配 ${overviewTools.length} / ${MCP_TOOLS_META.length} 个 MCP 工具（当前全局默认权限：`,
              `Showing ${overviewTools.length} / ${MCP_TOOLS_META.length} MCP tools (global default permission: `,
            )}
            <strong className="font-medium text-sky-400">
              {tr(
                formatPermissionLabel(policy.globalPermission),
                PERMISSION_LABEL_EN[policy.globalPermission],
              )}
            </strong>
            {tr('）', ')')}
          </div>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {overviewTools.map((tool) => {
              const on = isToolEnabled(tool.name, tool.toolsetId);
              const blockedByGlobal = !isRiskAllowedByPermission(
                tool.risk,
                policy.globalPermission,
              );
              return (
                <div
                  key={tool.name}
                  className={`flex items-start justify-between gap-2.5 rounded-xl border p-3 ${subCardBg} ${
                    !on ? 'opacity-60' : ''
                  }`}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <code className="truncate font-mono text-[11px] font-semibold text-sky-400">
                        {tool.name}
                      </code>
                      <RiskBadge risk={tool.risk} />
                      {blockedByGlobal && on && (
                        <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[9.5px] text-amber-400">
                          {tr('受全局权限限制', 'Restricted by global permission')}
                        </span>
                      )}
                    </div>
                    <div className={`mt-1 text-[10.5px] leading-snug ${mutedText}`}>
                      {tr(tool.description, EN_TOOL_DESC[tool.name] ?? tool.description)}
                    </div>
                  </div>
                  {renderToggle(on, () => toggleSingleTool(tool.name, tool.toolsetId), tool.name)}
                </div>
              );
            })}
          </div>
        </div>
      ) : (
        /* 分类管理双栏布局（对齐参考图 2） */
        <div className="flex flex-col gap-3.5 sm:flex-row">
          {/* 左侧分类树 */}
          <div className={`flex w-full shrink-0 flex-col justify-between rounded-2xl border p-2.5 sm:w-44 ${cardBg}`}>
            <div>
              <div className={`mb-1.5 flex items-center justify-between px-2 text-[10.5px] font-semibold ${mutedText}`}>
                <span>{tr('内置能力', 'Built-in')}</span>
                <span className="font-mono">{MCP_CATEGORIES.length}</span>
              </div>
              <div className="space-y-0.5">
                {MCP_CATEGORIES.map((cat) => {
                  const tsCount = getToolsetsByCategory(cat.id).length;
                  const active = selectedNav === cat.id;
                  return (
                    <button
                      key={cat.id}
                      type="button"
                      onClick={() => setSelectedNav(cat.id)}
                      className={`flex w-full items-center justify-between rounded-xl px-2.5 py-1.5 text-left text-[11.5px] transition ${
                        active
                          ? isDark
                            ? 'bg-violet-500/18 font-semibold text-violet-200 ring-1 ring-violet-500/30'
                            : 'bg-white font-semibold text-slate-900 shadow-sm ring-1 ring-slate-200'
                          : `${mutedText} ${isDark ? 'hover:bg-white/[0.04] hover:text-slate-200' : 'hover:bg-white/70 hover:text-slate-900'}`
                      }`}
                    >
                      <span className="truncate">{tr(cat.label, EN_CATEGORY_COPY[cat.id].label)}</span>
                      <span className="ml-1.5 shrink-0 font-mono text-[10px] opacity-70">
                        {tsCount}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className={`mt-3 border-t pt-2.5 ${borderClass}`}>
              <button
                type="button"
                onClick={() => setSelectedNav('advanced')}
                className={`flex w-full items-center gap-1.5 rounded-xl px-2.5 py-1.5 text-left text-[11.5px] transition ${
                  selectedNav === 'advanced'
                    ? isDark
                      ? 'bg-violet-500/18 font-semibold text-violet-200 ring-1 ring-violet-500/30'
                      : 'bg-white font-semibold text-slate-900 shadow-sm ring-1 ring-slate-200'
                    : `${mutedText} ${isDark ? 'hover:bg-white/[0.04] hover:text-slate-200' : 'hover:bg-white/70 hover:text-slate-900'}`
                }`}
              >
                <SlidersHorizontal className="h-3.5 w-3.5 shrink-0" />
                <span>{tr('高级配置', 'Advanced')}</span>
              </button>
            </div>
          </div>

          {/* 右侧分类详情或高级配置 */}
          <div className="min-w-0 flex-1 space-y-3">
            {selectedNav === 'advanced' ? (
              <div className="space-y-3">
                <div>
                  <div className="text-sm font-semibold">{tr('高级能力与协议配置', 'Advanced Capabilities & Protocol')}</div>
                  <div className={`mt-0.5 text-[11px] ${mutedText}`}>
                    {tr(
                      '控制 MCP Prompts 原语、只读资源 URI 开放范围与写入安全引导。',
                      'Control MCP Prompts, read-only resource URIs, and write safety guidance.',
                    )}
                  </div>
                </div>

                <div className={`divide-y rounded-2xl border ${subCardBg} ${isDark ? 'divide-white/[0.06]' : 'divide-slate-200/80'}`}>
                  <div className="flex items-center justify-between gap-4 p-3.5">
                    <div>
                      <div className="font-semibold">
                        {tr(
                          `开放内置 MCP Prompts（${MCP_PROMPTS_DEFINITIONS.length} 个）`,
                          `Enable Built-in MCP Prompts (${MCP_PROMPTS_DEFINITIONS.length})`,
                        )}
                      </div>
                      <div className={`mt-0.5 text-[11px] ${mutedText}`}>
                        {tr(
                          '暴露变更前审查、漂移巡检、起草 ADR 与 ER 变更引导模板',
                          'Expose pre-change review, drift audit, ADR drafting, and ER change templates',
                        )}
                      </div>
                    </div>
                    {renderToggle(
                      policy.runtime.promptsEnabled,
                      () =>
                        onUpdatePolicy((prev) => ({
                          ...prev,
                          runtime: {
                            ...prev.runtime,
                            promptsEnabled: !prev.runtime.promptsEnabled,
                          },
                        })),
                      tr('开放 MCP Prompts', 'Enable MCP Prompts'),
                    )}
                  </div>

                  <div className="flex items-center justify-between gap-4 p-3.5">
                    <div>
                      <div className="font-semibold">
                        {tr(
                          `开放 arch:// 只读资源 URI（${RESOURCE_DEFINITIONS.length}+）`,
                          `Enable arch:// Read-Only Resource URIs (${RESOURCE_DEFINITIONS.length}+)`,
                        )}
                      </div>
                      <div className={`mt-0.5 text-[11px] ${mutedText}`}>
                        {tr(
                          '允许 AI 通过 resources/read 直接拉取模型、规则、Overlay 与视图 YAML',
                          'Allow AI agents to read model, rules, overlays, and view YAML via resources/read',
                        )}
                      </div>
                    </div>
                    {renderToggle(
                      policy.runtime.resourcesEnabled,
                      () =>
                        onUpdatePolicy((prev) => ({
                          ...prev,
                          runtime: {
                            ...prev.runtime,
                            resourcesEnabled: !prev.runtime.resourcesEnabled,
                          },
                        })),
                      tr('开放 arch:// 资源', 'Enable arch:// resources'),
                    )}
                  </div>

                  <div className="flex items-center justify-between gap-4 p-3.5">
                    <div>
                      <div className="font-semibold">
                        {tr('写工具描述追加 dryRun 预览建议', 'Hint dryRun Preview on Write Tools')}
                      </div>
                      <div className={`mt-0.5 text-[11px] ${mutedText}`}>
                        {tr(
                          '在支持 dryRun 的工具定义中主动提示 AI 先执行 Diff 预览再落盘',
                          'Suggest previewing diffs via dryRun before committing changes in tool descriptions',
                        )}
                      </div>
                    </div>
                    {renderToggle(
                      policy.runtime.preferDryRunHint,
                      () =>
                        onUpdatePolicy((prev) => ({
                          ...prev,
                          runtime: {
                            ...prev.runtime,
                            preferDryRunHint: !prev.runtime.preferDryRunHint,
                          },
                        })),
                      tr('提示优先 dryRun 预览', 'Hint dryRun preview first'),
                    )}
                  </div>

                  <div className="flex items-center justify-between gap-4 p-3.5">
                    <div>
                      <div className="font-semibold">
                        {tr('自动遮蔽 PII 敏感字段默认值', 'Auto-Mask Sensitive (PII) Field Defaults')}
                      </div>
                      <div className={`mt-0.5 text-[11px] ${mutedText}`}>
                        {tr(
                          '将标有 sensitive: true 的字段默认值替换为 [REDACTED_PII]',
                          'Replace default values of fields marked sensitive: true with [REDACTED_PII]',
                        )}
                      </div>
                    </div>
                    {renderToggle(
                      policy.runtime.maskSensitiveFields,
                      () =>
                        onUpdatePolicy((prev) => ({
                          ...prev,
                          runtime: {
                            ...prev.runtime,
                            maskSensitiveFields: !prev.runtime.maskSensitiveFields,
                          },
                        })),
                      tr('遮蔽 PII 默认值', 'Mask PII defaults'),
                    )}
                  </div>
                </div>
              </div>
            ) : (
              activeCategory !== null &&
              activeCategoryStats !== null && (
                <>
                  <div>
                    <div className="text-sm font-semibold">
                      {tr(activeCategory.label, EN_CATEGORY_COPY[activeCategory.id].label)}
                    </div>
                    <div className={`mt-0.5 text-[11px] ${mutedText}`}>
                      {tr(activeCategory.description, EN_CATEGORY_COPY[activeCategory.id].description)}
                    </div>
                    <div className={`mt-1.5 font-mono text-[10.5px] ${mutedText}`}>
                      {tr(
                        `${activeCategoryStats.toolsetCount} 个工具集 · ${activeCategoryStats.toolCount} 个工具 · 已开启 ${activeCategoryStats.enabledCount} 个`,
                        `${activeCategoryStats.toolsetCount} toolsets · ${activeCategoryStats.toolCount} tools · ${activeCategoryStats.enabledCount} enabled`,
                      )}
                    </div>
                    <div className="mt-2.5 flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setCategoryAll(activeCategory.id, true)}
                        className={`rounded-lg border px-2.5 py-1 text-[11px] font-medium transition ${borderClass} ${
                          isDark ? 'hover:bg-white/[0.06]' : 'hover:bg-white'
                        }`}
                      >
                        {tr('本分类全部开启', 'Enable All in Category')}
                      </button>
                      <button
                        type="button"
                        onClick={() => setCategoryAll(activeCategory.id, false)}
                        className={`rounded-lg border px-2.5 py-1 text-[11px] font-medium transition ${borderClass} ${
                          isDark ? 'hover:bg-white/[0.06]' : 'hover:bg-white'
                        }`}
                      >
                        {tr('本分类全部关闭', 'Disable All in Category')}
                      </button>
                    </div>
                  </div>

                  <div className="space-y-2.5">
                    {activeToolsets.length === 0 ? (
                      <div className={`rounded-xl border p-6 text-center text-[11px] ${borderClass} ${mutedText}`}>
                        {tr('当前筛选条件下无匹配工具集', 'No matching toolsets for current filter')}
                      </div>
                    ) : (
                      activeToolsets.map((ts) => {
                        const tools = getToolsByToolset(ts.id);
                        const enabledTools = tools.filter((t) => isToolEnabled(t.name, ts.id));
                        const allOn = enabledTools.length === tools.length;
                        const expanded = expandedToolsets[ts.id] === true;
                        const anyRestrictedByGlobal = tools.some(
                          (t) =>
                            isToolEnabled(t.name, ts.id) &&
                            !isRiskAllowedByPermission(t.risk, policy.globalPermission),
                        );
                        const tsEn = EN_TOOLSET_COPY[ts.id];
                        const tsLabel = tr(ts.label, tsEn?.label ?? ts.label);
                        const tsDesc = tr(ts.description, tsEn?.description ?? ts.description);
                        const globalPermText = tr(
                          formatPermissionLabel(policy.globalPermission),
                          PERMISSION_LABEL_EN[policy.globalPermission],
                        );
                        return (
                          <div key={ts.id} className={`rounded-2xl border p-3.5 ${subCardBg}`}>
                            <div className="flex items-start justify-between gap-3">
                              <div className="min-w-0 flex-1">
                                <div className="flex flex-wrap items-center gap-2">
                                  <span className="font-semibold">{tsLabel}</span>
                                  <span className={`font-mono text-[10.5px] ${mutedText}`}>
                                    {tr(
                                      `已开启 ${enabledTools.length}/${tools.length}`,
                                      `Enabled ${enabledTools.length}/${tools.length}`,
                                    )}
                                  </span>
                                  {ts.risks.map((r) => (
                                    <RiskBadge key={r} risk={r} />
                                  ))}
                                </div>
                                <div className={`mt-1 text-[11px] ${mutedText}`}>
                                  {tsDesc}
                                </div>
                                <div className="mt-2 flex flex-wrap items-center gap-3">
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setExpandedToolsets((prev) => ({
                                        ...prev,
                                        [ts.id]: !prev[ts.id],
                                      }))
                                    }
                                    className="inline-flex items-center gap-1 text-[11px] font-medium text-sky-400 hover:underline"
                                  >
                                    {expanded ? (
                                      <ChevronDown className="h-3 w-3" />
                                    ) : (
                                      <ChevronRight className="h-3 w-3" />
                                    )}
                                    <span>
                                      {expanded
                                        ? tr('收起工具明细', 'Hide tools')
                                        : tr(`展开 ${tools.length} 个工具`, `Show ${tools.length} tools`)}
                                    </span>
                                  </button>
                                  {anyRestrictedByGlobal && (
                                    <span className="text-[10.5px] text-amber-400">
                                      {tr(
                                        `当前全局权限为「${globalPermText}」，部分写入/高危工具需在权限管理中放行`,
                                        `Global permission is "${globalPermText}"; some write/high-risk tools require elevating permissions`,
                                      )}
                                    </span>
                                  )}
                                </div>
                              </div>
                              {renderToggle(allOn, () => toggleToolset(ts.id), tsLabel)}
                            </div>

                            {expanded && (
                              <div className={`mt-3 space-y-1.5 border-t pt-2.5 ${borderClass}`}>
                                {tools.map((tool) => {
                                  const on = isToolEnabled(tool.name, ts.id);
                                  return (
                                    <div
                                      key={tool.name}
                                      className={`flex items-start justify-between gap-2.5 rounded-xl border px-2.5 py-2 ${borderClass} ${
                                        !on ? 'opacity-55' : ''
                                      }`}
                                    >
                                      <div className="min-w-0 flex-1">
                                        <div className="flex flex-wrap items-center gap-1.5">
                                          <code className="font-mono text-[10.5px] font-semibold text-sky-400">
                                            {tool.name}
                                          </code>
                                          <RiskBadge risk={tool.risk} />
                                          {tool.storageScope !== 'none' && (
                                            <span className={`rounded px-1.5 py-0.5 font-mono text-[9.5px] ${isDark ? 'bg-white/[0.06] text-slate-300' : 'bg-slate-100 text-slate-600'}`}>
                                              {tool.storageScope === 'model'
                                                ? 'model/'
                                                : tool.storageScope === 'views'
                                                  ? 'views/'
                                                  : tool.storageScope === 'rules'
                                                    ? 'rules.yaml'
                                                    : tool.storageScope === 'staging'
                                                      ? 'staging/'
                                                      : 'model+views'}
                                            </span>
                                          )}
                                        </div>
                                        <div className={`mt-0.5 text-[10.5px] ${mutedText}`}>
                                          {tr(tool.description, EN_TOOL_DESC[tool.name] ?? tool.description)}
                                        </div>
                                      </div>
                                      {renderToggle(
                                        on,
                                        () => toggleSingleTool(tool.name, ts.id),
                                        tool.name,
                                      )}
                                    </div>
                                  );
                                })}
                              </div>
                            )}
                          </div>
                        );
                      })
                    )}
                  </div>
                </>
              )
            )}
          </div>
        </div>
      )}
    </div>
  );
}
