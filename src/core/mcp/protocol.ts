// ============================================================================
// Arch Workbench Local MCP Protocol Contract (v0.7)
// Pure TypeScript — ZERO framework, DOM, or Node.js dependencies.
// Implements Model Context Protocol (MCP) JSON-RPC 2.0 over stdio (2024-11-05).
// ============================================================================

export const MCP_PROTOCOL_VERSION = '2024-11-05';
export const MCP_SERVER_NAME = 'archweft-mcp';
export const MCP_SERVER_VERSION = '0.21.0';

/**
 * 构建标准 MCP `initialize.instructions`：向外部 AI 编程代理明确 Model/View 隔离原则、
 * 三档建模深度（compact / standard / detailed）、4 阶段深度建模标准剧本与完工自检门禁。
 */
export function buildMcpServerInstructions(
  defaultDepth: 'compact' | 'standard' | 'detailed' = 'standard',
): string {
  const depthLabel =
    defaultDepth === 'compact'
      ? 'compact (精简模式：L1 + ER + 1~2 条主干时序)'
      : defaultDepth === 'detailed'
        ? 'detailed (详细模式：全量 L1/L2/L3 + 全端点时序含控制流与载荷 + 数据血缘 + 治理规则)'
        : 'standard (完整模式：L1 + 全部 L2 + P0 L3 + 数据视图 + 核心业务时序)';

  return [
    'ArchWeft manages deterministic Git-native system architecture in `.arch/` with strict physical isolation: `model/*.yaml` holds semantic entities/relations/flows/ADRs, while `views/*.view.yaml` holds canvas projections and coordinates.',
    '',
    '## Modeling Depth Modes (`compact` | `standard` | `detailed`)',
    `- **Active default depth**: \`${depthLabel}\` (configured in ArchWeft Settings → MCP Server; override per call via \`depth\` on \`arch_get_summary\`, \`arch_validate_and_drift\`, or \`arch_bootstrap_architecture\`).`,
    '- **`compact` (精简)**: Fast 1–2 min repo overview from config files only — L1 topology, ER tables, and 1–2 P0 main flows + sequence views.',
    '- **`standard` (完整, default)**: Balanced team baseline — L1 system context, L2 domain views (`rootEntityId: "dom_*"`), P0 service L3 views (`rootEntityId: "svc_*"`), data views, and core P0/P1 flows + sequence views.',
    '- **`detailed` (详细)**: Exhaustive design/RFC audit — full L1 + all L2 + core/P0-P1 L3 internal components, full multi-model data lineage & PII annotations, full API endpoint flow coverage (with `loop`/`condition`/`fallback`/`payloadSummary`), ADRs, and `.arch/rules.yaml` governance rules.',
    '',
    '## Full-Depth Architecture Modeling Playbook',
    'Config scanning (`arch_scan_repo`) only discovers flat containers, API signatures, and DDL tables. Follow the stages matching the target depth:',
    '1. **Stage 1 — Scaffold & Scan Configs** (`compact` / `standard` / `detailed`): Call `arch_init` (if `.arch/` does not exist yet), then `arch_scan_repo({ summaryOnly: true })` (or paginated `limit`/`offset`) -> `arch_review_candidates` -> `arch_sync_sql_ddl`.',
    '2. **Stage 2 — Domain Stratification (L1 + L2)** (`standard` / `detailed`): Group services/storages under `domain` entities (`parentId: "dom_*"`). Keep L1 views (`kind: "architecture"`, omit `rootEntityId`) concise at domain/system level and create dedicated **L2 Domain Views** via `arch_manage_view({ viewId: "view_l2_<domain>", kind: "architecture", rootEntityId: "dom_<domain>", addNodeIds: [...] })`.',
    '3. **Stage 3 — Source-Code Deep Dive for L3 & Data Contracts** (`standard` P0 / `detailed` all core): Read key service source code to decompose internal `component` entities (`parentId: "svc_*"`) and build **L3 Service Views** (`kind: "architecture", rootEntityId: "svc_*"`), plus Redis `cache_key` / MQ `event_schema` / `lineage` data views.',
    '4. **Stage 4 — End-to-End Business Flows & Sequence Views** (all depths; depth controls breadth/detail): Read core request handlers to model business flows via `arch_upsert_flow` (fill `entryPoint`, `criticality`, `steps` with `memberId`, `branch`, `loop: { kind, over?, maxAttempts? }`, `condition`, `payloadSummary`, `note`). Bind a dedicated `kind: "flow"` sequence view (`defaultFlowId`, clean left-to-right `lifelineOrder`) for every flow.',
    '',
    '## Mandatory Verification Before Finishing',
    '- Run `arch_auto_layout` on architecture/ER views, then verify with `arch_lint_canvas` (checks architecture, ER detail LOD, L1 density, AND `kind: "flow"` sequence views for fragmented domain lanes, backward call direction, and excessive width).',
    '- Run `arch_get_summary` and `arch_validate_and_drift`: inspect `completeness.hints` for the active `depth` and resolve recommended gaps before declaring done.',
    '- Never modify existing `Entity.id` values; prefer `dryRun: true` before risky writes.',
  ].join('\n');
}

export const MCP_SERVER_INSTRUCTIONS = buildMcpServerInstructions('standard');

export type JsonRpcId = string | number | null;

export interface JsonRpcRequest {
  jsonrpc: '2.0';
  id?: JsonRpcId;
  method: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcErrorObject {
  code: number;
  message: string;
  data?: unknown;
}

export interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: JsonRpcId;
  result?: unknown;
  error?: JsonRpcErrorObject;
}

export const JSON_RPC_ERROR = {
  PARSE_ERROR: -32700,
  INVALID_REQUEST: -32600,
  METHOD_NOT_FOUND: -32601,
  INVALID_PARAMS: -32602,
  INTERNAL_ERROR: -32603,
} as const;

export interface McpToolInputSchema {
  type: 'object';
  properties: Record<string, Record<string, unknown>>;
  required?: string[];
  additionalProperties?: boolean;
}

export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: McpToolInputSchema;
}

export interface McpTextContent {
  type: 'text';
  text: string;
}

export interface McpToolCallResult {
  content: McpTextContent[];
  isError?: boolean;
}

export interface McpResourceDefinition {
  uri: string;
  name: string;
  description: string;
  mimeType: string;
}

export interface McpResourceContent {
  uri: string;
  mimeType: string;
  text: string;
}

export interface McpPromptArgument {
  name: string;
  description: string;
  required?: boolean;
}

export interface McpPromptDefinition {
  name: string;
  description: string;
  arguments?: McpPromptArgument[];
}

export interface McpPromptMessage {
  role: 'user' | 'assistant';
  content: McpTextContent;
}

export interface McpPromptGetResult {
  description?: string;
  messages: McpPromptMessage[];
}

export interface McpProjectDescriptor {
  id: string;
  name: string;
  rootDir: string;
  archDir?: string;
  entityCount?: number;
  relationCount?: number;
  viewCount?: number;
}

/**
 * 抽象本地 `.arch/` 工作区宿主（由 Node.js stdio/HTTP 宿主或内存测试宿主实现）。
 * 保持 `src/core/mcp/**` 100% 纯 TypeScript，零 Node / DOM / 框架依赖。
 */
export interface McpWorkspaceHost {
  /** 读取当前工作区 `.arch/` 下的全部文本文件（正斜杠相对路径） */
  loadWorkspaceFiles(): Promise<{
    rootDir: string;
    files: Record<string, string>;
  }>;
  /** 原子写入 `.arch/` 下的单个文件（tmp -> fsync -> rename） */
  writeWorkspaceFileAtomic(relativePath: string, content: string): Promise<void>;
  /** 可选：删除 `.arch/` 下不再存在的受管文件（例如清空最后一条 ADR 后移除 model/adrs.yaml） */
  deleteWorkspaceFile?(relativePath: string): Promise<void>;
  /** 可选：整批校验并原子提交多文件写入与删除（失败时逆序回滚），避免跨文件变更的中间态触发单文件门禁误拦 */
  commitWorkspaceChanges?(
    writes: ReadonlyArray<{ relativePath: string; content: string }>,
    deletes?: ReadonlyArray<string>,
  ): Promise<void>;
  /** 可选：读取同代码仓库内的工程资产文件（如 docker-compose.yml / schema.sql），严禁越界 */
  readRepoFile?(repoRelativePath: string): Promise<string | null>;
  /** 可选：将导出产物（如 SVG/Mermaid/RFC 文档）安全原子写入代码仓库内指定相对路径（严禁越出 repoRoot 或覆盖 .git/.arch） */
  writeRepoFile?(
    repoRelativePath: string,
    content: string | Uint8Array,
  ): Promise<{ relativePath: string; bytes: number }>;
  /** 可选：将 SVG 光栅化为 PNG 二进制（若运行环境提供光栅器） */
  rasterizeSvgToPng?(
    svg: string,
    options?: { width?: number; height?: number },
  ): Promise<Uint8Array | null>;
  /** 可选：枚举同代码仓库内的候选工程资产相对路径（用于整仓自动扫描与持续漂移检测） */
  listRepoFiles?(): Promise<string[]>;
  /** 可选：读取指定 Git ref（默认 HEAD）下的 `.arch/` 快照文件映射（用于语义级 Diff） */
  loadGitRefFiles?(gitRef: string): Promise<Record<string, string> | null>;
  /** 可选：返回当前默认挂载的项目描述（用于项目级权限匹配与审计记录） */
  getCurrentProjectDescriptor?(): McpProjectDescriptor | null;
  /** 可选：多项目 Hub 模式下，列举已登记的本地项目清单 */
  listProjects?(): Promise<McpProjectDescriptor[]>;
  /** 可选：多项目 Hub 模式下，按项目 ID / 名称 / 路径解析对应的单项目宿主 */
  resolveProjectHost?(
    projectSelector: string,
  ): Promise<{ project: McpProjectDescriptor; host: McpWorkspaceHost } | null>;
  /** 可选：初始化新仓库的 `.arch/` 工作区骨架（冷启动支持，无需外部 CLI） */
  initWorkspace?(options: {
    directory?: string;
    name?: string;
    id?: string;
    force?: boolean;
    dryRun?: boolean;
  }): Promise<{
    rootDir: string;
    archDir: string;
    workspaceId: string;
    name: string;
    writtenFiles: string[];
    dryRun: boolean;
  }>;
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function parseJsonRpcLine(rawLine: string): {
  request?: JsonRpcRequest;
  errorResponse?: JsonRpcResponse;
} {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawLine);
  } catch {
    return {
      errorResponse: makeErrorResponse(
        null,
        JSON_RPC_ERROR.PARSE_ERROR,
        'Invalid JSON payload',
      ),
    };
  }

  if (!isPlainObject(parsed)) {
    return {
      errorResponse: makeErrorResponse(
        null,
        JSON_RPC_ERROR.INVALID_REQUEST,
        'JSON-RPC request must be an object',
      ),
    };
  }

  const rawId = parsed['id'];
  const id: JsonRpcId | undefined =
    rawId === undefined
      ? undefined
      : typeof rawId === 'string' || typeof rawId === 'number' || rawId === null
        ? rawId
        : null;

  if (parsed['jsonrpc'] !== '2.0' || typeof parsed['method'] !== 'string') {
    return {
      errorResponse: makeErrorResponse(
        id ?? null,
        JSON_RPC_ERROR.INVALID_REQUEST,
        'Invalid JSON-RPC 2.0 request envelope',
      ),
    };
  }

  const paramsRaw = parsed['params'];
  if (paramsRaw !== undefined && !isPlainObject(paramsRaw)) {
    return {
      errorResponse: makeErrorResponse(
        id ?? null,
        JSON_RPC_ERROR.INVALID_PARAMS,
        'Request params must be a JSON object',
      ),
    };
  }

  const req: JsonRpcRequest = {
    jsonrpc: '2.0',
    method: parsed['method'],
  };
  if (id !== undefined) {
    req.id = id;
  }
  if (paramsRaw !== undefined) {
    req.params = paramsRaw;
  }
  return { request: req };
}

export function makeSuccessResponse(id: JsonRpcId, result: unknown): JsonRpcResponse {
  return {
    jsonrpc: '2.0',
    id,
    result,
  };
}

export function makeErrorResponse(
  id: JsonRpcId,
  code: number,
  message: string,
  data?: unknown,
): JsonRpcResponse {
  const err: JsonRpcErrorObject = { code, message };
  if (data !== undefined) {
    err.data = data;
  }
  return {
    jsonrpc: '2.0',
    id,
    error: err,
  };
}

export function makeToolJsonResult(payload: unknown, isError = false): McpToolCallResult {
  const res: McpToolCallResult = {
    content: [
      {
        type: 'text',
        text: JSON.stringify(payload, null, 2),
      },
    ],
  };
  if (isError) {
    res.isError = true;
  }
  return res;
}
