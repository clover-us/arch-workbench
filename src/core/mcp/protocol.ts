// ============================================================================
// Arch Workbench Local MCP Protocol Contract (v0.7)
// Pure TypeScript — ZERO framework, DOM, or Node.js dependencies.
// Implements Model Context Protocol (MCP) JSON-RPC 2.0 over stdio (2024-11-05).
// ============================================================================

export const MCP_PROTOCOL_VERSION = '2024-11-05';
export const MCP_SERVER_NAME = 'archweft-mcp';
export const MCP_SERVER_VERSION = '0.20.2';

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
