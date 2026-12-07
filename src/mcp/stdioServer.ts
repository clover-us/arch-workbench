#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import {
  MCP_SERVER_NAME,
  MCP_SERVER_VERSION,
} from '../core/mcp/protocol';
import { McpAuditLogger } from './auditLogger';
import { startHttpMcpServer } from './httpServer';
import {
  MultiProjectMcpWorkspaceHost,
  resolveArchWorkspace,
} from './nodeHost';
import { expandTildePath, McpPolicyHotLoader } from './policyLoader';
import { runStdioMcpLoop } from './stdioLoop';

interface CliOptions {
  workspaceDir: string | null;
  hubMode: boolean;
  httpMode: boolean;
  httpPort: number | undefined;
  httpToken: string | undefined;
  policyPath: string | undefined;
  readOnly: boolean;
  showHelp: boolean;
  showVersion: boolean;
}

function parseCliArgs(argv: string[]): CliOptions {
  const envWs =
    process.env['ARCHWEFT_WORKSPACE']?.trim() ||
    process.env['ARCH_WORKBENCH_WORKSPACE']?.trim();
  let workspaceDir: string | null =
    envWs !== undefined && envWs !== '' ? expandTildePath(envWs) : null;
  let hubMode = false;
  let httpMode = false;
  let httpPort: number | undefined;
  let httpToken: string | undefined =
    process.env['ARCHWEFT_MCP_HTTP_TOKEN']?.trim() ||
    process.env['ARCH_MCP_HTTP_TOKEN']?.trim() ||
    undefined;
  let policyPath: string | undefined;
  let readOnly = false;
  let showHelp = false;
  let showVersion = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === undefined) continue;
    if (arg === '--help' || arg === '-h') {
      showHelp = true;
    } else if (arg === '--version' || arg === '-v') {
      showVersion = true;
    } else if (arg === '--readonly' || arg === '--read-only') {
      readOnly = true;
    } else if (arg === '--hub') {
      hubMode = true;
    } else if (arg === '--http') {
      httpMode = true;
    } else if ((arg === '--workspace' || arg === '-w') && argv[i + 1] !== undefined) {
      workspaceDir = expandTildePath(argv[i + 1] ?? '') || workspaceDir;
      i += 1;
    } else if (arg.startsWith('--workspace=')) {
      workspaceDir = expandTildePath(arg.slice('--workspace='.length));
    } else if (arg === '--port' && argv[i + 1] !== undefined) {
      const parsed = Number.parseInt(argv[i + 1] ?? '', 10);
      if (Number.isFinite(parsed) && parsed >= 1024 && parsed <= 65535) {
        httpPort = parsed;
      }
      i += 1;
    } else if (arg.startsWith('--port=')) {
      const parsed = Number.parseInt(arg.slice('--port='.length), 10);
      if (Number.isFinite(parsed) && parsed >= 1024 && parsed <= 65535) {
        httpPort = parsed;
      }
    } else if (arg === '--token' && argv[i + 1] !== undefined) {
      httpToken = argv[i + 1] ?? httpToken;
      i += 1;
    } else if (arg.startsWith('--token=')) {
      httpToken = arg.slice('--token='.length);
    } else if (arg === '--policy' && argv[i + 1] !== undefined) {
      policyPath = expandTildePath(argv[i + 1] ?? '') || policyPath;
      i += 1;
    } else if (arg.startsWith('--policy=')) {
      policyPath = expandTildePath(arg.slice('--policy='.length));
    }
  }

  return {
    workspaceDir,
    hubMode,
    httpMode,
    httpPort,
    httpToken,
    policyPath,
    readOnly,
    showHelp,
    showVersion,
  };
}

function printHelp(): void {
  process.stderr.write(
    [
      `${MCP_SERVER_NAME} v${MCP_SERVER_VERSION}`,
      '',
      'Usage:',
      '  node arch-mcp-server.mjs [--workspace <dir> | --hub] [--readonly] [--policy <file>]',
      '  node arch-mcp-server.mjs --http [--port <port>] [--token <token>] [--workspace <dir>]',
      '',
      'Options:',
      '  -w, --workspace <dir>  Repository root containing .arch/ (or .arch/ dir itself).',
      '  --hub                  Multi-project Hub mode driven by ~/.archweft/mcp-policy.json.',
      '  --http                 Start local Streamable HTTP MCP server on 127.0.0.1.',
      '  --port <port>          HTTP port (default: policy.http.port or 38410).',
      '  --token <token>        Optional Bearer auth token override for HTTP mode.',
      '  --policy <path>        Optional custom mcp-policy.json file path.',
      '  --readonly             Hard read-only ceiling (overrides policy write permissions).',
      '  -v, --version          Print MCP server version.',
      '  -h, --help             Show this help message.',
      '',
    ].join('\n'),
  );
}

async function main(): Promise<void> {
  const opts = parseCliArgs(process.argv.slice(2));
  if (opts.showVersion) {
    process.stdout.write(`${MCP_SERVER_VERSION}\n`);
    process.exit(0);
  }
  if (opts.showHelp) {
    printHelp();
    process.exit(0);
  }

  const policyLoader = new McpPolicyHotLoader(opts.policyPath);
  const policyProvider = () => policyLoader.load();
  const auditLogger = new McpAuditLogger({
    getMaxEntries: () => policyProvider().runtime.auditMaxEntries,
  });

  // 确定工作区绑定：显式 --workspace 直接绑定；若目录存在但尚未初始化 .arch/ 则进入冷启动待初始化态（允许直接调用 arch_init）；
  // 未指定且非 --hub 时优先探测 cwd，探测不到则自动回退到多项目 Hub 模式
  let boundWorkspaceDir: string | undefined;
  let pendingWorkspaceDir: string | undefined;
  if (opts.workspaceDir !== null && opts.workspaceDir.trim() !== '') {
    const absWorkspace = path.resolve(opts.workspaceDir);
    try {
      const resolved = resolveArchWorkspace(absWorkspace);
      boundWorkspaceDir = resolved.repoRoot;
    } catch (err) {
      if (fs.existsSync(absWorkspace) && fs.statSync(absWorkspace).isDirectory()) {
        pendingWorkspaceDir = absWorkspace;
        process.stderr.write(
          `[${MCP_SERVER_NAME}] Workspace "${absWorkspace}" does not contain .arch/ yet; starting in cold-start mode (call arch_init to initialize).\n`,
        );
      } else {
        const msg = err instanceof Error ? err.message : String(err);
        process.stderr.write(`[${MCP_SERVER_NAME}] 启动失败: ${msg}\n`);
        process.exit(1);
      }
    }
  } else if (!opts.hubMode && !opts.httpMode) {
    try {
      const resolved = resolveArchWorkspace(process.cwd());
      boundWorkspaceDir = resolved.repoRoot;
    } catch {
      // 当前目录无 .arch/ 时自动进入多项目 Hub 模式，由 mcp-policy.json 驱动
      boundWorkspaceDir = undefined;
    }
  }

  const host = new MultiProjectMcpWorkspaceHost({
    ...(boundWorkspaceDir !== undefined ? { defaultWorkspaceDir: boundWorkspaceDir } : {}),
    ...(pendingWorkspaceDir !== undefined ? { pendingWorkspaceDir } : {}),
    policyProvider,
    readOnlyCeiling: opts.readOnly,
  });

  if (opts.httpMode) {
    const running = await startHttpMcpServer(host, {
      ...(opts.httpPort !== undefined ? { port: opts.httpPort } : {}),
      ...(opts.httpToken !== undefined ? { authToken: opts.httpToken } : {}),
      readOnly: opts.readOnly,
      policyProvider,
      onAudit: (entry) => auditLogger.append(entry),
    });
    process.stderr.write(
      `[${MCP_SERVER_NAME}] HTTP Ready (v${MCP_SERVER_VERSION}) · url=${running.url} · mode=${opts.readOnly ? 'readonly' : 'policy-controlled'}\n`,
    );
    const shutdown = (): void => {
      void running.close().finally(() => process.exit(0));
    };
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
    return;
  }

  runStdioMcpLoop(host, {
    readOnly: opts.readOnly,
    label: boundWorkspaceDir ?? 'multi-project-hub',
    policyProvider,
    onAudit: (entry) => auditLogger.append(entry),
  });
}

void main();
