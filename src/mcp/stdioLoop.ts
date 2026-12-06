import { createInterface } from 'node:readline';
import { ArchMcpServer } from '../core/mcp/archMcpServer';
import type { McpAuditEntry, McpPolicyConfig } from '../core/mcp/policyEngine';
import {
  JSON_RPC_ERROR,
  MCP_SERVER_NAME,
  MCP_SERVER_VERSION,
  makeErrorResponse,
  parseJsonRpcLine,
  type McpWorkspaceHost,
} from '../core/mcp/protocol';

const MAX_STDIO_LINE_CHARS = 8 * 1024 * 1024;
const MAX_PENDING_REQUESTS = 128;
const RESUME_PENDING_REQUESTS = 64;

export interface StdioLoopOptions {
  readOnly: boolean;
  label?: string;
  policyProvider?: () => McpPolicyConfig;
  onAudit?: (entry: McpAuditEntry) => void;
}

async function runWithOptionalTimeout<T>(promise: Promise<T>, timeoutSec: number): Promise<T> {
  if (timeoutSec <= 0) return promise;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_resolve, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`MCP request timed out after ${timeoutSec}s`));
        }, timeoutSec * 1000);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/**
 * 启动共享的 MCP JSON-RPC 2.0 stdio 事件循环（由 `stdioServer.ts` 与 `archCli.ts` 共用）。
 * 每条消息严格串行执行且具备完整错误捕获，支持策略热重载、超时保护与 JSONL 审计日志。
 */
export function runStdioMcpLoop(
  host: McpWorkspaceHost,
  options: StdioLoopOptions,
): void {
  const server = new ArchMcpServer(host, {
    readOnly: options.readOnly,
    transport: 'stdio',
    ...(options.policyProvider !== undefined ? { policyProvider: options.policyProvider } : {}),
    ...(options.onAudit !== undefined ? { onAudit: options.onAudit } : {}),
  });
  const scopeLabel =
    options.label ??
    host.getCurrentProjectDescriptor?.()?.archDir ??
    'multi-project-hub';
  process.stderr.write(
    `[${MCP_SERVER_NAME}] Ready (v${MCP_SERVER_VERSION}) · scope=${scopeLabel} · mode=${options.readOnly ? 'readonly' : 'policy-controlled'}\n`,
  );

  const rl = createInterface({
    input: process.stdin,
    crlfDelay: Infinity,
  });

  let queue: Promise<void> = Promise.resolve();
  let pending = 0;
  let paused = false;

  const release = (): void => {
    pending = Math.max(0, pending - 1);
    if (paused && pending <= RESUME_PENDING_REQUESTS) {
      paused = false;
      rl.resume();
    }
  };

  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (trimmed === '') return;
    if (trimmed.length > MAX_STDIO_LINE_CHARS) {
      process.stdout.write(
        `${JSON.stringify(makeErrorResponse(null, JSON_RPC_ERROR.INVALID_REQUEST, '请求体超过 8 MiB 上限，已拒绝'))}\n`,
      );
      return;
    }

    pending += 1;
    if (!paused && pending >= MAX_PENDING_REQUESTS) {
      paused = true;
      rl.pause();
    }

    queue = queue
      .then(async () => {
        const parsed = parseJsonRpcLine(trimmed);
        if (parsed.errorResponse !== undefined) {
          process.stdout.write(`${JSON.stringify(parsed.errorResponse)}\n`);
          return;
        }
        if (parsed.request === undefined) return;
        const timeoutSec = options.policyProvider?.().runtime.timeoutSec ?? 0;
        const response = await runWithOptionalTimeout(
          server.handleRequest(parsed.request),
          timeoutSec,
        );
        if (response !== null) {
          process.stdout.write(`${JSON.stringify(response)}\n`);
        }
      })
      .catch((err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        process.stderr.write(`[${MCP_SERVER_NAME}] 请求处理异常: ${msg}\n`);
        try {
          process.stdout.write(
            `${JSON.stringify(makeErrorResponse(null, JSON_RPC_ERROR.INTERNAL_ERROR, msg))}\n`,
          );
        } catch {
          // 忽略 stdout 已关闭时的写入异常
        }
      })
      .finally(() => {
        release();
      });
  });

  rl.on('close', () => {
    void queue.finally(() => {
      process.exit(0);
    });
  });

  process.stdin.on('error', (err: unknown) => {
    const msg = err instanceof Error ? err.message : String(err);
    process.stderr.write(`[${MCP_SERVER_NAME}] stdio 读取异常: ${msg}\n`);
    process.exit(1);
  });
}
