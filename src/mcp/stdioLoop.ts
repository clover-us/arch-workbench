import { createInterface } from 'node:readline';
import { ArchMcpServer } from '../core/mcp/archMcpServer';
import {
  JSON_RPC_ERROR,
  MCP_SERVER_NAME,
  MCP_SERVER_VERSION,
  makeErrorResponse,
  parseJsonRpcLine,
} from '../core/mcp/protocol';
import type { NodeMcpWorkspaceHost } from './nodeHost';

const MAX_STDIO_LINE_CHARS = 8 * 1024 * 1024;
const MAX_PENDING_REQUESTS = 128;
const RESUME_PENDING_REQUESTS = 64;

/**
 * 启动共享的 MCP JSON-RPC 2.0 stdio 事件循环（由 `stdioServer.ts` 与 `archCli.ts` 共用）。
 * 每条消息严格串行执行且具备完整错误捕获，杜绝单次异常毒化整条 Promise 队列。
 */
export function runStdioMcpLoop(
  host: NodeMcpWorkspaceHost,
  options: { readOnly: boolean },
): void {
  const server = new ArchMcpServer(host, { readOnly: options.readOnly });
  process.stderr.write(
    `[${MCP_SERVER_NAME}] Ready (v${MCP_SERVER_VERSION}) · workspace=${host.getArchDir()} · mode=${options.readOnly ? 'readonly' : 'read-write'}\n`,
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
      process.stdin.resume();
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
      process.stdin.pause();
    }

    queue = queue
      .then(async () => {
        const parsed = parseJsonRpcLine(trimmed);
        if (parsed.errorResponse !== undefined) {
          process.stdout.write(`${JSON.stringify(parsed.errorResponse)}\n`);
          return;
        }
        if (parsed.request === undefined) return;
        const response = await server.handleRequest(parsed.request);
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
