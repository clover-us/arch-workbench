import { timingSafeEqual } from 'node:crypto';
import http, { type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { ArchMcpServer } from '../core/mcp/archMcpServer';
import type { McpAuditEntry, McpPolicyConfig } from '../core/mcp/policyEngine';
import {
  JSON_RPC_ERROR,
  MCP_PROTOCOL_VERSION,
  MCP_SERVER_NAME,
  MCP_SERVER_VERSION,
  makeErrorResponse,
  parseJsonRpcLine,
  type McpWorkspaceHost,
} from '../core/mcp/protocol';

const MAX_HTTP_BODY_BYTES = 8 * 1024 * 1024;

export interface HttpMcpServerOptions {
  port?: number;
  authToken?: string;
  readOnly?: boolean;
  policyProvider: () => McpPolicyConfig;
  onAudit?: (entry: McpAuditEntry) => void;
}

export interface RunningHttpMcpServer {
  server: Server;
  host: '127.0.0.1';
  port: number;
  url: string;
  close(): Promise<void>;
}

function safeTokenEquals(expected: string, actual: string): boolean {
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(actual, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function isAllowedLoopbackOrigin(originHeader: string | undefined): boolean {
  if (originHeader === undefined || originHeader.trim() === '') return true;
  try {
    const parsed = new URL(originHeader);
    return (
      parsed.hostname === '127.0.0.1' ||
      parsed.hostname === 'localhost' ||
      parsed.hostname === '::1' ||
      parsed.protocol === 'tauri:'
    );
  } catch {
    return false;
  }
}

function readRequestBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Uint8Array[] = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > MAX_HTTP_BODY_BYTES) {
        reject(new Error('Request body exceeds 8 MiB limit'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      resolve(Buffer.concat(chunks).toString('utf8'));
    });
    req.on('error', reject);
  });
}

function sendJson(res: ServerResponse, statusCode: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

async function withTimeout<T>(promise: Promise<T>, timeoutSec: number): Promise<T> {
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
 * 启动本地 Streamable HTTP MCP 服务端（基于 Node 原生 `node:http`，零外部依赖）：
 * - 强制仅绑定 `127.0.0.1` 回环地址；
 * - 拒绝非回环 Origin（防止 DNS Rebinding / CSRF）；
 * - 校验 Bearer Token（恒定时间比对）；
 * - 实时热加载策略并记录 JSONL 审计日志。
 */
export async function startHttpMcpServer(
  host: McpWorkspaceHost,
  options: HttpMcpServerOptions,
): Promise<RunningHttpMcpServer> {
  const mcpServer = new ArchMcpServer(host, {
    readOnly: options.readOnly === true,
    policyProvider: options.policyProvider,
    transport: 'http',
    ...(options.onAudit !== undefined ? { onAudit: options.onAudit } : {}),
  });

  const resolvedPort = options.port ?? options.policyProvider().http.port;
  const resolveExpectedToken = (): string => {
    const cliToken = options.authToken?.trim();
    if (cliToken !== undefined && cliToken !== '') return cliToken;
    return options.policyProvider().http.authToken.trim();
  };

  const httpServer = http.createServer((req, res) => {
    void (async () => {
      const origin = typeof req.headers.origin === 'string' ? req.headers.origin : undefined;
      if (!isAllowedLoopbackOrigin(origin)) {
        sendJson(res, 403, { error: 'Forbidden cross-origin request' });
        return;
      }

      const rawUrl = req.url ?? '/';
      const pathname = rawUrl.split('?')[0] ?? '/';
      const method = (req.method ?? 'GET').toUpperCase();

      if (pathname === '/health' && method === 'GET') {
        sendJson(res, 200, {
          status: 'ok',
          server: MCP_SERVER_NAME,
          version: MCP_SERVER_VERSION,
          protocolVersion: MCP_PROTOCOL_VERSION,
          transport: 'http',
        });
        return;
      }

      // 除 /health 外全部校验 Bearer Token（若已配置）
      const expectedToken = resolveExpectedToken();
      if (expectedToken !== '') {
        const authHeader =
          typeof req.headers.authorization === 'string'
            ? req.headers.authorization.trim()
            : '';
        const bearerPrefix = 'Bearer ';
        const provided = authHeader.startsWith(bearerPrefix)
          ? authHeader.slice(bearerPrefix.length).trim()
          : '';
        if (provided === '' || !safeTokenEquals(expectedToken, provided)) {
          sendJson(res, 401, {
            error: 'Unauthorized: missing or invalid Bearer token',
          });
          return;
        }
      }

      if (pathname !== '/mcp') {
        sendJson(res, 404, { error: `Not found: ${pathname}. Use POST /mcp or GET /health.` });
        return;
      }

      if (method === 'DELETE') {
        sendJson(res, 200, { ok: true });
        return;
      }

      if (method === 'GET') {
        const accept = typeof req.headers.accept === 'string' ? req.headers.accept : '';
        if (accept.includes('text/event-stream')) {
          res.writeHead(200, {
            'Content-Type': 'text/event-stream; charset=utf-8',
            'Cache-Control': 'no-cache, no-transform',
            Connection: 'keep-alive',
          });
          res.write(`event: ready\ndata: ${JSON.stringify({ server: MCP_SERVER_NAME, version: MCP_SERVER_VERSION })}\n\n`);
          const keepalive = setInterval(() => {
            res.write(': keepalive\n\n');
          }, 25_000);
          req.on('close', () => {
            clearInterval(keepalive);
          });
          return;
        }
        sendJson(res, 405, { error: 'Use POST /mcp for JSON-RPC 2.0 requests.' });
        return;
      }

      if (method !== 'POST') {
        sendJson(res, 405, { error: `Method not allowed: ${method}` });
        return;
      }

      let rawBody: string;
      try {
        rawBody = await readRequestBody(req);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        sendJson(res, 413, makeErrorResponse(null, JSON_RPC_ERROR.INVALID_REQUEST, msg));
        return;
      }

      const parsed = parseJsonRpcLine(rawBody.trim());
      if (parsed.errorResponse !== undefined) {
        sendJson(res, 400, parsed.errorResponse);
        return;
      }
      if (parsed.request === undefined) {
        sendJson(
          res,
          400,
          makeErrorResponse(null, JSON_RPC_ERROR.INVALID_REQUEST, 'Empty JSON-RPC payload'),
        );
        return;
      }

      const timeoutSec = options.policyProvider().runtime.timeoutSec;
      try {
        const rpcResponse = await withTimeout(
          mcpServer.handleRequest(parsed.request),
          timeoutSec,
        );
        if (rpcResponse === null) {
          res.writeHead(202);
          res.end();
          return;
        }
        sendJson(res, 200, rpcResponse);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        sendJson(
          res,
          200,
          makeErrorResponse(
            parsed.request.id ?? null,
            JSON_RPC_ERROR.INTERNAL_ERROR,
            msg,
          ),
        );
      }
    })();
  });

  await new Promise<void>((resolve, reject) => {
    httpServer.once('error', reject);
    httpServer.listen(resolvedPort, '127.0.0.1', () => {
      httpServer.off('error', reject);
      resolve();
    });
  });

  const addr = httpServer.address();
  const actualPort =
    typeof addr === 'object' && addr !== null ? addr.port : resolvedPort;

  return {
    server: httpServer,
    host: '127.0.0.1',
    port: actualPort,
    url: `http://127.0.0.1:${actualPort}/mcp`,
    close: () =>
      new Promise<void>((resolve) => {
        httpServer.close(() => resolve());
      }),
  };
}
