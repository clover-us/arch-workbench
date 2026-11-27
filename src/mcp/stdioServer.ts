#!/usr/bin/env node
import { createInterface } from 'node:readline';
import { ArchMcpServer } from '../core/mcp/archMcpServer';
import {
  MCP_SERVER_NAME,
  MCP_SERVER_VERSION,
  parseJsonRpcLine,
} from '../core/mcp/protocol';
import { NodeMcpWorkspaceHost } from './nodeHost';

interface CliOptions {
  workspaceDir: string;
  readOnly: boolean;
  showHelp: boolean;
}

function parseCliArgs(argv: string[]): CliOptions {
  let workspaceDir = process.env['ARCH_WORKBENCH_WORKSPACE'] ?? process.cwd();
  let readOnly = false;
  let showHelp = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      showHelp = true;
    } else if (arg === '--readonly' || arg === '--read-only') {
      readOnly = true;
    } else if ((arg === '--workspace' || arg === '-w') && argv[i + 1] !== undefined) {
      workspaceDir = argv[i + 1] ?? workspaceDir;
      i += 1;
    } else if (arg !== undefined && arg.startsWith('--workspace=')) {
      workspaceDir = arg.slice('--workspace='.length);
    }
  }

  return { workspaceDir, readOnly, showHelp };
}

function printHelp(): void {
  process.stderr.write(
    [
      `${MCP_SERVER_NAME} v${MCP_SERVER_VERSION}`,
      '',
      'Usage:',
      '  node dist-mcp/arch-mcp-server.mjs --workspace <repo-or-.arch-dir> [--readonly]',
      '',
      'Options:',
      '  -w, --workspace <dir>  Repository root containing .arch/ (or .arch/ dir itself).',
      '                         Defaults to $ARCH_WORKBENCH_WORKSPACE or current working directory.',
      '  --readonly             Expose only read-only topology/ER/flow/drift tools.',
      '  -h, --help             Show this help message.',
      '',
    ].join('\n'),
  );
}

function main(): void {
  const opts = parseCliArgs(process.argv.slice(2));
  if (opts.showHelp) {
    printHelp();
    process.exit(0);
  }

  let host: NodeMcpWorkspaceHost;
  try {
    host = new NodeMcpWorkspaceHost(opts.workspaceDir);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    process.stderr.write(`[${MCP_SERVER_NAME}] 启动失败: ${msg}\n`);
    process.exit(1);
  }

  const server = new ArchMcpServer(host, { readOnly: opts.readOnly });
  process.stderr.write(
    `[${MCP_SERVER_NAME}] Ready (v${MCP_SERVER_VERSION}) · workspace=${host.getArchDir()} · mode=${opts.readOnly ? 'readonly' : 'read-write'}\n`,
  );

  const rl = createInterface({
    input: process.stdin,
    crlfDelay: Infinity,
  });

  // 串行队列处理每条 JSON-RPC 消息，确保连续写入不会出现竞态覆盖
  let queue: Promise<void> = Promise.resolve();

  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (trimmed === '') return;

    queue = queue.then(async () => {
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
    });
  });

  rl.on('close', () => {
    void queue.then(() => {
      process.exit(0);
    });
  });
}

main();
