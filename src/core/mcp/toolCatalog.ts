// ============================================================================
// Arch Workbench MCP Tool & Prompt Catalog (Single Source of Truth)
// Pure TypeScript — ZERO React, Zustand, DOM, or Node.js dependencies.
// ============================================================================

import type { McpPromptDefinition, McpPromptGetResult } from './protocol';

export type McpToolRisk = 'read' | 'write' | 'high';

export type McpPermissionLevel =
  | 'deny'
  | 'read_only'
  | 'safe_write'
  | 'full_access';

export type McpProjectPermissionSetting = 'inherit' | McpPermissionLevel;

export type McpToolStorageScope =
  | 'none'
  | 'model'
  | 'views'
  | 'rules'
  | 'staging'
  | 'mixed';

export type McpCategoryId =
  | 'workspace'
  | 'discovery'
  | 'data_models'
  | 'modeling'
  | 'views_layout'
  | 'governance'
  | 'export';

export interface McpCategoryMeta {
  id: McpCategoryId;
  label: string;
  description: string;
}

export interface McpToolsetMeta {
  id: string;
  categoryId: McpCategoryId;
  label: string;
  description: string;
  risks: readonly McpToolRisk[];
}

export interface McpToolMeta {
  name: string;
  toolsetId: string;
  categoryId: McpCategoryId;
  label: string;
  description: string;
  risk: McpToolRisk;
  storageScope: McpToolStorageScope;
  supportsDryRun?: boolean;
  /** 是否属于跨项目全局工具（不要求必须绑定单个工作区） */
  globalScope?: boolean;
}

export const MCP_CATEGORIES: readonly McpCategoryMeta[] = [
  {
    id: 'workspace',
    label: '工作区与项目',
    description: '发现已授权本地项目、读取拓扑总览与画布视图目录。',
  },
  {
    id: 'discovery',
    label: '模型检索与上下文',
    description: '检索实体、1 跳上下游上下文、变更前简报与业务调用链路。',
  },
  {
    id: 'data_models',
    label: '多模型数据契约',
    description: '查询 ER 表结构、Redis 缓存键与 MQ 事件契约，以及 SQL DDL 增量同步。',
  },
  {
    id: 'modeling',
    label: '架构建模与变更',
    description: '受控创建、更新、批量提交或删除语义实体、关系、业务链路与 ADR。',
  },
  {
    id: 'views_layout',
    label: '视图与画布排版',
    description: '管理视图投影、执行纯 TS 确定性自动布局与画布可读性 Lint 检查。',
  },
  {
    id: 'governance',
    label: '治理、漂移与审计',
    description: '校验架构规则、检测资产漂移、分析变更影响面、语义 Diff 与工作区自愈。',
  },
  {
    id: 'export',
    label: '文档与图表导出',
    description: '生成完整架构 RFC 设计文档包与独立 SVG / Mermaid 图表代码。',
  },
];

export const MCP_TOOLSETS: readonly McpToolsetMeta[] = [
  {
    id: 'ts_workspace_overview',
    categoryId: 'workspace',
    label: '项目与工作区总览',
    description: '枚举可见本地项目清单、拓扑计数、视图清单与健康摘要。',
    risks: ['read'],
  },
  {
    id: 'ts_workspace_init',
    categoryId: 'workspace',
    label: '工作区冷启动初始化',
    description: '在指定代码仓库根目录初始化标准 .arch/ 架构工作区骨架（零外部 CLI 依赖）。',
    risks: ['write'],
  },
  {
    id: 'ts_entity_search',
    categoryId: 'discovery',
    label: '实体与上下文检索',
    description: '按类型、父域、关键词检索实体，并提取单实体 1 跳上下游依赖。',
    risks: ['read'],
  },
  {
    id: 'ts_brief_and_flows',
    categoryId: 'discovery',
    label: '变更前简报与业务链路',
    description: '单次调用聚合实体契约/影响面/规则清单，以及查询端到端业务链路。',
    risks: ['read'],
  },
  {
    id: 'ts_data_query',
    categoryId: 'data_models',
    label: '多模型数据契约查询',
    description: '读取数据库表列约束（PK/FK/UQ）、Redis 缓存键规格与 MQ 事件契约。',
    risks: ['read'],
  },
  {
    id: 'ts_ddl_sync',
    categoryId: 'data_models',
    label: 'SQL DDL 增量同步',
    description: '无损同步 PostgreSQL DDL 到 schemas.yaml / relations.yaml（复用旧 ID）。',
    risks: ['write'],
  },
  {
    id: 'ts_entity_relation_write',
    categoryId: 'modeling',
    label: '实体、关系与批量提交',
    description: '受控创建/更新语义实体与关系，或原子批量提交多文件语义变更。',
    risks: ['write'],
  },
  {
    id: 'ts_flow_adr_write',
    categoryId: 'modeling',
    label: '业务链路与 ADR 维护',
    description: '维护业务调用链路（flows.yaml）与架构决策记录（adrs.yaml）。',
    risks: ['write'],
  },
  {
    id: 'ts_destructive_delete',
    categoryId: 'modeling',
    label: '受控删除（高危）',
    description: '从语义模型中删除实体或关系，支持影响预检、dryRun 与级联保护。',
    risks: ['high'],
  },
  {
    id: 'ts_view_lint',
    categoryId: 'views_layout',
    label: '画布可读性检查',
    description: '渲染前检测卡片重叠、连线穿透、标签碰撞与坐标离群点。',
    risks: ['read'],
  },
  {
    id: 'ts_view_layout_write',
    categoryId: 'views_layout',
    label: '视图投影与自动排版',
    description: '管理视图节点投影并执行基于真实卡片尺寸的确定性分层布局。',
    risks: ['write'],
  },
  {
    id: 'ts_governance_read',
    categoryId: 'governance',
    label: '规则校验、影响面与语义 Diff',
    description: '执行契约 Lint、漂移检测、规则评估、Blast Radius 分析与 Git 语义 Diff。',
    risks: ['read'],
  },
  {
    id: 'ts_repo_scan_and_rules',
    categoryId: 'governance',
    label: '资产扫描、候选审核与规则编排',
    description: '整仓扫描 K8s/Compose/OpenAPI/Proto/DDL、审核 Staging 候选与维护规则。',
    risks: ['write'],
  },
  {
    id: 'ts_workspace_heal',
    categoryId: 'governance',
    label: '工作区一键自愈（高危）',
    description: '自动清理悬空引用并归位错位实体分区，会直接重写模型与视图文件。',
    risks: ['high'],
  },
  {
    id: 'ts_doc_export',
    categoryId: 'export',
    label: 'RFC 文档与图表导出',
    description: '生成完整架构 RFC 设计文档，以及单视图的独立 SVG / Mermaid 代码。',
    risks: ['read'],
  },
];

export const MCP_TOOLS_META: readonly McpToolMeta[] = [
  // 1. 工作区与项目
  {
    name: 'arch_list_projects',
    toolsetId: 'ts_workspace_overview',
    categoryId: 'workspace',
    label: '列举已授权项目',
    description: '列举当前对 MCP 可见的本地架构工作区、路径与有效权限级别',
    risk: 'read',
    storageScope: 'none',
    globalScope: true,
  },
  {
    name: 'arch_init',
    toolsetId: 'ts_workspace_init',
    categoryId: 'workspace',
    label: '初始化新工作区',
    description: '在目标代码仓库初始化标准 .arch/ 骨架，支持冷启动后直接扫描与建模',
    risk: 'write',
    storageScope: 'mixed',
    supportsDryRun: true,
    globalScope: true,
  },
  {
    name: 'arch_get_summary',
    toolsetId: 'ts_workspace_overview',
    categoryId: 'workspace',
    label: '工作区拓扑总览',
    description: '读取拓扑总览、实体统计、视图/链路清单、规则与 Lint 健康状态',
    risk: 'read',
    storageScope: 'none',
  },
  {
    name: 'arch_list_views',
    toolsetId: 'ts_workspace_overview',
    categoryId: 'workspace',
    label: '列举画布视图',
    description: '读取全部视图的分类、数据模型子类型、钻取根节点与投影节点列表',
    risk: 'read',
    storageScope: 'none',
  },

  // 2. 模型检索与上下文
  {
    name: 'arch_query_entities',
    toolsetId: 'ts_entity_search',
    categoryId: 'discovery',
    label: '检索语义实体',
    description: '按类型、父域、关键词检索服务、数据库、缓存、队列、表与成员',
    risk: 'read',
    storageScope: 'none',
  },
  {
    name: 'arch_get_entity_context',
    toolsetId: 'ts_entity_search',
    categoryId: 'discovery',
    label: '实体 1 跳上下文',
    description: '读取单实体的祖先链、子实体、上下游关系与参与的业务链路',
    risk: 'read',
    storageScope: 'none',
  },
  {
    name: 'arch_pre_change_brief',
    toolsetId: 'ts_brief_and_flows',
    categoryId: 'discovery',
    label: '变更前架构简报',
    description: '单次调用聚合实体契约、数据约束、影响面、ADR 与治理规则清单',
    risk: 'read',
    storageScope: 'none',
  },
  {
    name: 'arch_get_flow_trace',
    toolsetId: 'ts_brief_and_flows',
    categoryId: 'discovery',
    label: '业务调用链路追踪',
    description: '读取端到端业务链路步骤、分支、循环、协议与说明',
    risk: 'read',
    storageScope: 'none',
  },

  // 3. 多模型数据契约
  {
    name: 'arch_get_er_schema',
    toolsetId: 'ts_data_query',
    categoryId: 'data_models',
    label: 'ER 数据库表结构',
    description: '读取表结构、列类型、约束（PK/FK/NN/UQ/IDX）与外键关系',
    risk: 'read',
    storageScope: 'none',
  },
  {
    name: 'arch_get_data_models',
    toolsetId: 'ts_data_query',
    categoryId: 'data_models',
    label: '多模型数据与血缘',
    description: '读取关系表、Redis 缓存键、MQ 事件契约及跨存储血缘关系',
    risk: 'read',
    storageScope: 'none',
  },
  {
    name: 'arch_sync_sql_ddl',
    toolsetId: 'ts_ddl_sync',
    categoryId: 'data_models',
    label: 'SQL DDL 增量同步',
    description: '无损同步 PostgreSQL DDL 到 schemas.yaml / relations.yaml',
    risk: 'write',
    storageScope: 'model',
    supportsDryRun: true,
  },

  // 4. 架构建模与变更
  {
    name: 'arch_upsert_entity',
    toolsetId: 'ts_entity_relation_write',
    categoryId: 'modeling',
    label: '创建/更新语义实体',
    description: '受控写入 model/entities.yaml 或 schemas.yaml，Hard Error 硬阻断',
    risk: 'write',
    storageScope: 'model',
    supportsDryRun: true,
  },
  {
    name: 'arch_upsert_relation',
    toolsetId: 'ts_entity_relation_write',
    categoryId: 'modeling',
    label: '创建/更新语义关系',
    description: '受控写入 model/relations.yaml，阻断悬空引用并默认保留已有字段',
    risk: 'write',
    storageScope: 'model',
    supportsDryRun: true,
  },
  {
    name: 'arch_apply_batch',
    toolsetId: 'ts_entity_relation_write',
    categoryId: 'modeling',
    label: '原子批量语义提交',
    description: '单事务批量写入实体、关系、业务链路与 ADR，任一失败零落盘',
    risk: 'write',
    storageScope: 'model',
    supportsDryRun: true,
  },
  {
    name: 'arch_upsert_flow',
    toolsetId: 'ts_flow_adr_write',
    categoryId: 'modeling',
    label: '创建/更新业务链路',
    description: '受控维护 model/flows.yaml 业务时序链路（不触碰视图文件）',
    risk: 'write',
    storageScope: 'model',
    supportsDryRun: true,
  },
  {
    name: 'arch_upsert_adr',
    toolsetId: 'ts_flow_adr_write',
    categoryId: 'modeling',
    label: '创建/更新 ADR 决策',
    description: '受控维护 model/adrs.yaml 架构决策记录与关联实体',
    risk: 'write',
    storageScope: 'model',
    supportsDryRun: true,
  },
  {
    name: 'arch_delete_entity',
    toolsetId: 'ts_destructive_delete',
    categoryId: 'modeling',
    label: '受控删除实体',
    description: '删除语义实体（支持 dryRun 预检受影响关系/视图/链路与级联开关）',
    risk: 'high',
    storageScope: 'mixed',
    supportsDryRun: true,
  },
  {
    name: 'arch_delete_relation',
    toolsetId: 'ts_destructive_delete',
    categoryId: 'modeling',
    label: '受控删除关系',
    description: '删除语义关系（自动校验业务链路引用，支持 dryRun 与级联清理）',
    risk: 'high',
    storageScope: 'model',
    supportsDryRun: true,
  },

  // 5. 视图与画布排版
  {
    name: 'arch_lint_canvas',
    toolsetId: 'ts_view_lint',
    categoryId: 'views_layout',
    label: '画布可读性 Lint',
    description: '渲染前检测节点重叠、连线穿透卡片、标签碰撞与离群坐标',
    risk: 'read',
    storageScope: 'none',
  },
  {
    name: 'arch_manage_view',
    toolsetId: 'ts_view_layout_write',
    categoryId: 'views_layout',
    label: '管理视图与节点投影',
    description: '仅修改 views/*.view.yaml，执行 7 类上下文治理并维护节点投影',
    risk: 'write',
    storageScope: 'views',
    supportsDryRun: true,
  },
  {
    name: 'arch_auto_layout',
    toolsetId: 'ts_view_layout_write',
    categoryId: 'views_layout',
    label: '确定性自动分层布局',
    description: '按真实卡片尺寸避障重排视图坐标（严守 Model/View 隔离）',
    risk: 'write',
    storageScope: 'views',
    supportsDryRun: true,
  },

  // 6. 治理、漂移与审计
  {
    name: 'arch_validate_and_drift',
    toolsetId: 'ts_governance_read',
    categoryId: 'governance',
    label: '契约校验与漂移检测',
    description: '执行 Hard/Soft Lint 并对比 Docker Compose / OpenAPI / Protobuf',
    risk: 'read',
    storageScope: 'none',
  },
  {
    name: 'arch_check_rules',
    toolsetId: 'ts_governance_read',
    categoryId: 'governance',
    label: '评估架构治理规则',
    description: '评估 .arch/rules.yaml 中的声明式架构契约规则并返回违规详情',
    risk: 'read',
    storageScope: 'none',
  },
  {
    name: 'arch_analyze_impact',
    toolsetId: 'ts_governance_read',
    categoryId: 'governance',
    label: '多跳影响面分析',
    description: '计算实体变更的 Blast Radius、受影响 P0/P1 链路、ADR 与风险评级',
    risk: 'read',
    storageScope: 'none',
  },
  {
    name: 'arch_get_semantic_diff',
    toolsetId: 'ts_governance_read',
    categoryId: 'governance',
    label: '架构语义级 Git Diff',
    description: '对比当前工作区与指定 Git 基线（默认 HEAD）的实体/表列/关系/链路变更',
    risk: 'read',
    storageScope: 'none',
  },
  {
    name: 'arch_scan_repo',
    toolsetId: 'ts_repo_scan_and_rules',
    categoryId: 'governance',
    label: '整仓工程资产扫描',
    description: '扫描 K8s/Compose/OpenAPI/Proto/DDL 并产出待审 Staging 候选层',
    risk: 'write',
    storageScope: 'staging',
  },
  {
    name: 'arch_review_candidates',
    toolsetId: 'ts_repo_scan_and_rules',
    categoryId: 'governance',
    label: '审核 Staging 候选层',
    description: '采纳或忽略 .arch/staging/candidates.yaml 中的待确认架构候选',
    risk: 'write',
    storageScope: 'model',
    supportsDryRun: true,
  },
  {
    name: 'arch_import_docker_compose',
    toolsetId: 'ts_repo_scan_and_rules',
    categoryId: 'governance',
    label: '导入 Docker Compose',
    description: '无损增量导入 docker-compose.yml 服务与依赖（复用旧 Entity.id）',
    risk: 'write',
    storageScope: 'model',
    supportsDryRun: true,
  },
  {
    name: 'arch_upsert_rule',
    toolsetId: 'ts_repo_scan_and_rules',
    categoryId: 'governance',
    label: '维护架构治理规则',
    description: '仅修改 .arch/rules.yaml，支持创建/更新/删除规则或载入内置预设',
    risk: 'write',
    storageScope: 'rules',
    supportsDryRun: true,
  },
  {
    name: 'arch_heal_workspace',
    toolsetId: 'ts_workspace_heal',
    categoryId: 'governance',
    label: '工作区一键自愈',
    description: '自动修复悬空引用与分区错位（建议先 dryRun 预览）',
    risk: 'high',
    storageScope: 'mixed',
    supportsDryRun: true,
  },

  // 7. 文档与图表导出
  {
    name: 'arch_export_rfc',
    toolsetId: 'ts_doc_export',
    categoryId: 'export',
    label: '生成架构 RFC 文档',
    description: '导出包含视图、API、多模型数据契约、时序与 ADR 的确定性 RFC',
    risk: 'read',
    storageScope: 'none',
  },
  {
    name: 'arch_export_diagram',
    toolsetId: 'ts_doc_export',
    categoryId: 'export',
    label: '导出单视图 Mermaid / SVG',
    description: '将指定架构/ER/时序视图确定性导出为 Mermaid 代码或独立 SVG 矢量图',
    risk: 'read',
    storageScope: 'none',
  },
];

const TOOL_META_MAP: ReadonlyMap<string, McpToolMeta> = new Map(
  MCP_TOOLS_META.map((item) => [item.name, item]),
);

const TOOLSET_META_MAP: ReadonlyMap<string, McpToolsetMeta> = new Map(
  MCP_TOOLSETS.map((item) => [item.id, item]),
);

const CATEGORY_META_MAP: ReadonlyMap<McpCategoryId, McpCategoryMeta> = new Map(
  MCP_CATEGORIES.map((item) => [item.id, item]),
);

export function getToolMeta(name: string): McpToolMeta | undefined {
  return TOOL_META_MAP.get(name);
}

export function getToolsetMeta(id: string): McpToolsetMeta | undefined {
  return TOOLSET_META_MAP.get(id);
}

export function getCategoryMeta(id: McpCategoryId): McpCategoryMeta | undefined {
  return CATEGORY_META_MAP.get(id);
}

export function getToolsByCategory(categoryId: McpCategoryId): McpToolMeta[] {
  return MCP_TOOLS_META.filter((t) => t.categoryId === categoryId);
}

export function getToolsByToolset(toolsetId: string): McpToolMeta[] {
  return MCP_TOOLS_META.filter((t) => t.toolsetId === toolsetId);
}

export function getToolsetsByCategory(categoryId: McpCategoryId): McpToolsetMeta[] {
  return MCP_TOOLSETS.filter((ts) => ts.categoryId === categoryId);
}

export const MCP_PROMPTS_DEFINITIONS: readonly McpPromptDefinition[] = [
  {
    name: 'arch_bootstrap_architecture',
    description:
      '从零为代码仓库建立架构模型，支持按需选择建模深度：compact（精简概览）/ standard（完整标准，默认）/ detailed（深度详尽）。',
    arguments: [
      {
        name: 'depth',
        description: '建模深度档位：compact（精简）| standard（完整，默认）| detailed（详细）',
        required: false,
      },
      {
        name: 'directory',
        description: '可选目标代码仓库绝对路径（尚未初始化 .arch/ 时自动调用 arch_init）',
        required: false,
      },
      {
        name: 'focusScope',
        description: '可选重点建模范围（例如核心交易链路、重点业务域或数据血缘）',
        required: false,
      },
    ],
  },
  {
    name: 'arch_pre_change_checklist',
    description: '修改核心服务或数据表代码前的标准架构影响面审查清单工作流。',
    arguments: [
      {
        name: 'entityId',
        description: '目标实体 ID（例如 svc_order、tbl_orders）',
        required: true,
      },
      {
        name: 'changeGoal',
        description: '本次代码或接口变更的简短目标说明',
        required: false,
      },
    ],
  },
  {
    name: 'arch_review_drift',
    description: '扫描代码仓库并与 .arch/ 语义模型比对，分级整理架构漂移与修复建议。',
    arguments: [
      {
        name: 'project',
        description: '可选项目名称或路径（多项目 Hub 模式下使用）',
        required: false,
      },
    ],
  },
  {
    name: 'arch_draft_adr',
    description: '结合现有系统拓扑与治理规则，起草结构化架构决策记录（ADR）。',
    arguments: [
      {
        name: 'topic',
        description: '架构决策主题（例如「订单服务引入本地消息表」）',
        required: true,
      },
      {
        name: 'entityIds',
        description: '逗号分隔的关联实体 ID 列表',
        required: false,
      },
    ],
  },
  {
    name: 'arch_design_er_change',
    description: '在修改数据库表结构前检查外键、缓存键、事件血缘与 PII 敏感字段约束。',
    arguments: [
      {
        name: 'tableName',
        description: '目标表名或表实体 ID',
        required: true,
      },
      {
        name: 'requirement',
        description: '新增/修改字段或索引的业务需求',
        required: false,
      },
    ],
  },
];

export function renderBuiltinPrompt(
  name: string,
  args: Record<string, string>,
  options?: { defaultDepth?: 'compact' | 'standard' | 'detailed' },
): McpPromptGetResult | null {
  switch (name) {
    case 'arch_bootstrap_architecture': {
      const directory = args['directory']?.trim();
      const focusScope = args['focusScope']?.trim();
      const rawDepth = args['depth']?.trim().toLowerCase();
      const depth: 'compact' | 'standard' | 'detailed' =
        rawDepth === 'compact' || rawDepth === 'standard' || rawDepth === 'detailed'
          ? rawDepth
          : (options?.defaultDepth ?? 'standard');
      const dirHint = directory ? `（仓库路径：\`${directory}\`）` : '';
      const scopeHint = focusScope ? `，重点关注：${focusScope}` : '';
      const depthTitle =
        depth === 'compact'
          ? '精简模式 (compact)'
          : depth === 'detailed'
            ? '详细模式 (detailed)'
            : '完整模式 (standard)';

      if (depth === 'compact') {
        return {
          description: `快速架构建模剧本 · ${depthTitle}${dirHint}`,
          messages: [
            {
              role: 'user',
              content: {
                type: 'text',
                text: [
                  `请使用 ArchWeft MCP 为当前代码仓库${dirHint}按 **${depthTitle}** 完成快速架构摸底${scopeHint}（目标：低 Token 消耗，快速产出干净的 L1 + ER + 核心主干时序）：`,
                  '',
                  '1. **冷启动与配置扫描**：' +
                    (directory
                      ? `若尚未初始化，调用 \`arch_init({ directory: "${directory}" })\`；`
                      : '若尚未初始化，调用 `arch_init`；') +
                    '调用 `arch_scan_repo({ summaryOnly: true })` → `arch_review_candidates` 合入高置信服务、存储、端点与表结构；有 SQL DDL 时用 `arch_sync_sql_ddl` 绑定 `databaseEntityId`。',
                  '2. **L1 架构与 ER 数据视图**：按主要业务域做好 `domain` 分组，保持 `view_l1_system` 清晰不拥挤；为已有数据表的数据库创建 `kind: "er"` 视图（无需展开所有 L2/L3 源码细节）。',
                  '3. **1~2 条主干 P0 时序链路**：用 `arch_upsert_flow` 建模 1~2 条最核心主干链路，并分别建立 `kind: "flow"` 时序视图（确保 `lifelineOrder` 入口在最左）。',
                  '4. **画布与精简门禁校验**：依次运行 `arch_auto_layout` → `arch_lint_canvas` → `arch_get_summary({ depth: "compact" })`，确保 0 Hard Error、画布与时序图零告警且 `completeness.isComplete === true`。',
                ].join('\n'),
              },
            },
          ],
        };
      }

      const stage3Detail =
        depth === 'detailed'
          ? '5. `arch_scan_repo` 只能扫配置文件；请深读所有核心（P0/P1）服务与网关源码，拆解其内部模块为 `component` 实体（`parentId: "svc_*"`，补全 `spec.modulePath` / `spec.responsibility`），并逐一建立 L3 视图（`kind: "architecture", rootEntityId: "svc_*"`）。\n6. 完整建模 Redis `cache_key`、MQ `event_schema`、表敏感列（`sensitive: true`）与跨存储数据血缘视图（`kind: "er", dataModelKind: "relational" | "cache" | "event" | "lineage"`）。'
          : '5. `arch_scan_repo` 只能扫配置文件；请阅读核心 P0 服务与网关的业务源码，拆解其内部模块为 `component` 实体（`parentId: "svc_*"`，写明 `spec.modulePath` / `spec.responsibility`），并建立 L3 视图（`kind: "architecture", rootEntityId: "svc_*"`）。\n6. 若源码使用了 Redis 缓存键、MQ Topic 或跨存储同步，补建 `cache_key` / `event_schema` 实体、关系及对应数据视图（`kind: "er", dataModelKind: "relational" | "cache" | "event" | "lineage"`）。';

      const stage4Extra =
        depth === 'detailed'
          ? [
              '7. 阅读所有核心入口源码，用 `arch_upsert_flow` 覆盖全部关键对外 API 端点：务必填全 `entryPoint`、`criticality` 以及每步的 `memberId`、`branch`（`main`/`fallback`/`async`）、`loop`（对象 `{ kind: "for_each"|"retry"|"while", over?, maxAttempts? }`）、`condition`、`payloadSummary` 与 `note`；复杂下游子链路拆分为独立子 Flow（通过 `entryPoint` 以 REF 折叠）。',
              '8. 为每条 Flow 创建专属时序视图（`arch_manage_view({ viewId: "view_seq_<flow>", kind: "flow", defaultFlowId: "<flowId>", lifelineOrder: [...] })`），并补充关键 ADR（`arch_upsert_adr`）与 `.arch/rules.yaml` 治理规则（`arch_upsert_rule({ loadPresets: true })`）。',
              '9. 依次执行 `arch_auto_layout` → `arch_lint_canvas` → `arch_validate_and_drift({ depth: "detailed" })` → `arch_get_summary({ depth: "detailed" })`，逐条关闭 `completeness.hints` 与时序图告警，直到 `completeness.isComplete === true`。',
            ]
          : [
              '7. 阅读核心入口代码，用 `arch_upsert_flow` 建模关键 P0/P1 业务链路：务必填全 `entryPoint`、`criticality` 以及每步的 `memberId`、`branch`（`main`/`fallback`/`async`）、`loop`（对象 `{ kind: "for_each"|"retry"|"while", over?, maxAttempts? }`）、`condition`、`payloadSummary` 与 `note`。',
              '8. 为每条 Flow 创建专属时序视图（`arch_manage_view({ viewId: "view_seq_<flow>", kind: "flow", defaultFlowId: "<flowId>", lifelineOrder: [...] })`），保证调用方在左、同域参与者连续相邻。',
              '9. 依次执行 `arch_auto_layout` → `arch_lint_canvas` → `arch_validate_and_drift({ depth: "standard" })` → `arch_get_summary({ depth: "standard" })`，逐条处理 `completeness.hints`（`severity: "recommended"`）与画布/时序告警，直到 `completeness.isComplete === true`。',
            ];

      return {
        description: `从零架构建模剧本 · ${depthTitle}${dirHint}`,
        messages: [
          {
            role: 'user',
            content: {
              type: 'text',
              text: [
                `请使用 ArchWeft MCP 为当前代码仓库${dirHint}按 **${depthTitle}** 完成架构建模${scopeHint}，严格按以下 4 个阶段交付并逐项闭环：`,
                '',
                '### 阶段 1：冷启动与配置资产骨架扫描',
                directory
                  ? `1. 若目录尚未包含 \`.arch/\`，先调用 \`arch_init({ directory: "${directory}" })\` 初始化工作区。`
                  : '1. 先调用 `arch_list_projects` 或 `arch_get_summary` 确认工作区；若尚未初始化 `.arch/`，调用 `arch_init`。',
                '2. 调用 `arch_scan_repo({ summaryOnly: true })` 查看发现的资产与候选分布（大仓可用 `limit`/`offset` 分页），再通过 `arch_review_candidates` 审阅合入高置信实体、gRPC/OpenAPI 端点、表结构与依赖；若存在 SQL DDL，调用 `arch_sync_sql_ddl` 将数据表挂载至对应 `databaseEntityId`。',
                '',
                '### 阶段 2：业务域划分（L1 上下文 + L2 业务域视图）',
                '3. 按业务职责建立 `domain` 实体（`dom_*`），为服务与存储设置 `parentId: "dom_*"` 并补齐 `spec`（如 `tier: "P0"|"P1"|"P2"`、`deployKind`、`topology` 等）。',
                '4. 保持 L1 全局视图（`kind: "architecture"`，不设 `rootEntityId`）清爽精炼（仅放域边界、顶层入口与共享基础设施，避免把所有域内微服务混塞进 L1）；为每个业务域通过 `arch_manage_view({ viewId: "view_l2_<domain>", kind: "architecture", rootEntityId: "dom_<domain>", addNodeIds: [...] })` 创建独立 L2 视图。',
                '',
                '### 阶段 3：深读核心源码，补齐 L3 组件与多模型数据契约',
                stage3Detail,
                '',
                '### 阶段 4：端到端业务时序图 + 完整度与画布质量门禁',
                ...stage4Extra,
              ].join('\n'),
            },
          },
        ],
      };
    }
    case 'arch_pre_change_checklist': {
      const entityId = args['entityId']?.trim() || '<entity_id>';
      const goal = args['changeGoal']?.trim();
      return {
        description: `变更前架构影响面审查：${entityId}`,
        messages: [
          {
            role: 'user',
            content: {
              type: 'text',
              text: [
                `我准备修改架构实体 \`${entityId}\`${goal ? `，目标是：${goal}` : ''}。`,
                '在编辑任何业务代码之前，请严格按以下步骤使用 ArchWeft MCP 工具完成审查：',
                `1. 调用 \`arch_pre_change_brief\`（entityId="${entityId}"）拉取实体定义、API/列契约、影响面、关联 ADR 与架构治理规则。`,
                '2. 明确指出所有受影响的 P0/P1 业务链路、敏感（PII）字段及上游调用方。',
                '3. 若存在违反 `.arch/rules.yaml` 的风险，先给出合规替代方案，确认无误后再动代码。',
              ].join('\n'),
            },
          },
        ],
      };
    }
    case 'arch_review_drift': {
      const project = args['project']?.trim();
      const projHint = project ? `（目标项目：${project}）` : '';
      return {
        description: `代码与架构模型漂移巡检${projHint}`,
        messages: [
          {
            role: 'user',
            content: {
              type: 'text',
              text: [
                `请对当前代码仓库${projHint}执行一次架构漂移巡检：`,
                '1. 先调用 `arch_get_summary` 与 `arch_validate_and_drift` 检查现有契约健康度。',
                '2. 如权限允许，调用 `arch_scan_repo`（优先写入 staging 候选层，不直接覆写正式 model/）。',
                '3. 按「高置信度缺失实体/接口」「依赖漂移」「治理规则违规」三类输出清晰摘要，并等待我确认后再采纳候选。',
              ].join('\n'),
            },
          },
        ],
      };
    }
    case 'arch_draft_adr': {
      const topic = args['topic']?.trim() || '<architecture_topic>';
      const entityIds = args['entityIds']?.trim();
      return {
        description: `起草架构决策记录（ADR）：${topic}`,
        messages: [
          {
            role: 'user',
            content: {
              type: 'text',
              text: [
                `请围绕主题「${topic}」起草一份架构决策记录（ADR）。`,
                entityIds
                  ? `1. 先通过 \`arch_get_entity_context\` 检查关联实体：${entityIds}。`
                  : '1. 先通过 `arch_get_summary` 了解当前系统拓扑与已有 ADR。',
                '2. 调用 `arch_check_rules` 确认该方案是否符合现有架构治理规则。',
                '3. 以「背景 Context / 决策 Decision / 权衡与后果 Consequences / 关联实体」结构输出草案，并在我确认后使用 `arch_upsert_adr`（先 dryRun: true 预览）落盘。',
              ].join('\n'),
            },
          },
        ],
      };
    }
    case 'arch_design_er_change': {
      const tableName = args['tableName']?.trim() || '<table_name>';
      const req = args['requirement']?.trim();
      return {
        description: `数据表结构变更审查：${tableName}`,
        messages: [
          {
            role: 'user',
            content: {
              type: 'text',
              text: [
                `我计划调整数据表 \`${tableName}\`${req ? `（需求：${req}）` : ''}。`,
                `1. 调用 \`arch_get_er_schema\`（tableName="${tableName}"）与 \`arch_get_data_models\` 查看当前列约束、外键、关联的 Redis 缓存键及 MQ 事件契约。`,
                `2. 对该表实体调用 \`arch_analyze_impact\` 评估上下游服务与链路影响。`,
                '3. 给出兼容性评估、PostgreSQL DDL 变更草案，以及是否需要同步更新缓存失效策略或事件 Schema。',
              ].join('\n'),
            },
          },
        ],
      };
    }
    default:
      return null;
  }
}
