import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createSeedWorkspace } from '../core/schema/seedWorkspace';
import { SAMPLE_DOCKER_COMPOSE, SAMPLE_PROTOBUF_CONTRACT } from '../core/engine/assetSamples';
import { serializeWorkspace } from '../core/engine/serializer';
import { ArchMcpServer } from '../core/mcp/archMcpServer';
import {
  MCP_PROTOCOL_VERSION,
  MCP_SERVER_NAME,
  parseJsonRpcLine,
  type JsonRpcResponse,
  type McpToolCallResult,
  type McpWorkspaceHost,
} from '../core/mcp/protocol';

class InMemoryMcpHost implements McpWorkspaceHost {
  public readonly files: Record<string, string>;
  public readonly writtenPaths: string[] = [];
  public readonly repoFiles: Record<string, string>;

  constructor(
    initialFiles: Record<string, string>,
    repoFiles: Record<string, string> = {},
  ) {
    this.files = { ...initialFiles };
    this.repoFiles = { ...repoFiles };
  }

  public async loadWorkspaceFiles(): Promise<{
    rootDir: string;
    files: Record<string, string>;
  }> {
    return {
      rootDir: '/virtual/.arch',
      files: { ...this.files },
    };
  }

  public async writeWorkspaceFileAtomic(
    relativePath: string,
    content: string,
  ): Promise<void> {
    this.files[relativePath] = content;
    this.writtenPaths.push(relativePath);
  }

  public async readRepoFile(repoRelativePath: string): Promise<string | null> {
    return this.repoFiles[repoRelativePath] ?? null;
  }
}

function parseToolPayload(resp: JsonRpcResponse | null): {
  isError: boolean;
  data: Record<string, unknown>;
} {
  expect(resp).not.toBeNull();
  expect(resp?.error).toBeUndefined();
  const res = resp?.result as McpToolCallResult;
  const text = res.content[0]?.text ?? '{}';
  return {
    isError: res.isError === true,
    data: JSON.parse(text) as Record<string, unknown>,
  };
}

describe('v0.7 · 本地 MCP Server（JSON-RPC 2.0 协议、语义读写隔离与真实 stdio 子进程）', () => {
  it('完成 MCP 握手、资源列表/读取与工具清单暴露', async () => {
    const seed = createSeedWorkspace();
    const host = new InMemoryMcpHost(serializeWorkspace(seed));
    const server = new ArchMcpServer(host);

    const initResp = await server.handleRequest({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {},
    });
    expect(initResp?.error).toBeUndefined();
    const initResult = initResp?.result as {
      protocolVersion: string;
      serverInfo: { name: string };
    };
    expect(initResult.protocolVersion).toBe(MCP_PROTOCOL_VERSION);
    expect(initResult.serverInfo.name).toBe(MCP_SERVER_NAME);

    // JSON-RPC Notification 不应产生任何响应
    const notifResp = await server.handleRequest({
      jsonrpc: '2.0',
      method: 'notifications/initialized',
    });
    expect(notifResp).toBeNull();

    const toolsResp = await server.handleRequest({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/list',
    });
    const toolsList = (toolsResp?.result as { tools: Array<{ name: string }> }).tools;
    expect(toolsList.length).toBe(24);
    expect(toolsList.some((t) => t.name === 'arch_get_entity_context')).toBe(true);
    expect(toolsList.some((t) => t.name === 'arch_get_data_models')).toBe(true);
    expect(toolsList.some((t) => t.name === 'arch_analyze_impact')).toBe(true);
    expect(toolsList.some((t) => t.name === 'arch_export_rfc')).toBe(true);
    expect(toolsList.some((t) => t.name === 'arch_pre_change_brief')).toBe(true);
    expect(toolsList.some((t) => t.name === 'arch_check_rules')).toBe(true);
    expect(toolsList.some((t) => t.name === 'arch_upsert_rule')).toBe(true);
    expect(toolsList.some((t) => t.name === 'arch_upsert_entity')).toBe(true);
    expect(toolsList.some((t) => t.name === 'arch_upsert_flow')).toBe(true);
    expect(toolsList.some((t) => t.name === 'arch_upsert_adr')).toBe(true);
    expect(toolsList.some((t) => t.name === 'arch_manage_view')).toBe(true);
    expect(toolsList.some((t) => t.name === 'arch_apply_batch')).toBe(true);
    expect(toolsList.some((t) => t.name === 'arch_lint_canvas')).toBe(true);
    expect(toolsList.some((t) => t.name === 'arch_auto_layout')).toBe(true);
    expect(toolsList.some((t) => t.name === 'arch_scan_repo')).toBe(true);
    expect(toolsList.some((t) => t.name === 'arch_review_candidates')).toBe(true);

    const resRead = await server.handleRequest({
      jsonrpc: '2.0',
      id: 3,
      method: 'resources/read',
      params: { uri: 'arch://model/entities.yaml' },
    });
    const contents = (resRead?.result as { contents: Array<{ text: string }> }).contents;
    expect(contents[0]?.text).toContain('svc_order');

    // 验证畸形 JSON 解析返回标准 -32700 Parse Error
    const badJson = parseJsonRpcLine('{invalid-json');
    expect(badJson.errorResponse?.error?.code).toBe(-32700);
  });

  it('只读语义查询工具可精准返回拓扑摘要、1 跳上下文、ER 表结构、业务链路与漂移报告', async () => {
    const seed = createSeedWorkspace();
    const host = new InMemoryMcpHost(serializeWorkspace(seed), {
      'docker-compose.yml': SAMPLE_DOCKER_COMPOSE,
    });
    const server = new ArchMcpServer(host);

    const ctxResp = await server.handleRequest({
      jsonrpc: '2.0',
      id: 10,
      method: 'tools/call',
      params: {
        name: 'arch_get_entity_context',
        arguments: { entityId: 'svc_order' },
      },
    });
    const ctxPayload = parseToolPayload(ctxResp);
    expect(ctxPayload.isError).toBe(false);
    expect((ctxPayload.data['entity'] as { id: string }).id).toBe('svc_order');
    expect((ctxPayload.data['outgoingRelations'] as unknown[]).length).toBeGreaterThan(0);

    const erResp = await server.handleRequest({
      jsonrpc: '2.0',
      id: 11,
      method: 'tools/call',
      params: {
        name: 'arch_get_er_schema',
        arguments: { databaseId: 'db_order' },
      },
    });
    const erPayload = parseToolPayload(erResp);
    expect(erPayload.isError).toBe(false);
    expect(erPayload.data['tableCount']).toBeGreaterThanOrEqual(2);
    expect((erPayload.data['foreignKeys'] as unknown[]).length).toBeGreaterThanOrEqual(1);

    const flowResp = await server.handleRequest({
      jsonrpc: '2.0',
      id: 12,
      method: 'tools/call',
      params: {
        name: 'arch_get_flow_trace',
        arguments: {},
      },
    });
    const flowPayload = parseToolPayload(flowResp);
    expect(flowPayload.isError).toBe(false);
    expect(flowPayload.data['count']).toBeGreaterThanOrEqual(1);

    const driftResp = await server.handleRequest({
      jsonrpc: '2.0',
      id: 13,
      method: 'tools/call',
      params: {
        name: 'arch_validate_and_drift',
        arguments: {
          composeFilePath: 'docker-compose.yml',
          apiContractEntityId: 'svc_order',
          apiContractText: SAMPLE_PROTOBUF_CONTRACT,
        },
      },
    });
    const driftPayload = parseToolPayload(driftResp);
    expect(driftPayload.isError).toBe(false);
    const drift = driftPayload.data['drift'] as { driftCount: number };
    expect(drift.driftCount).toBeGreaterThan(0);
  });

  it('受控写入严格保持 Model/View 物理隔离、支持 dryRun 预览并硬阻断悬空引用与只读模式', async () => {
    const seed = createSeedWorkspace();
    const initialFiles = serializeWorkspace(seed);
    const host = new InMemoryMcpHost(initialFiles);
    const server = new ArchMcpServer(host);

    // 1. dryRun 不写盘但返回 diff 预览
    const dryResp = await server.handleRequest({
      jsonrpc: '2.0',
      id: 20,
      method: 'tools/call',
      params: {
        name: 'arch_upsert_entity',
        arguments: {
          id: 'svc_notification',
          kind: 'service',
          name: 'Notification Service',
          tech: ['Go 1.23'],
          dryRun: true,
        },
      },
    });
    const dryPayload = parseToolPayload(dryResp);
    expect(dryPayload.isError).toBe(false);
    expect(dryPayload.data['dryRun']).toBe(true);
    expect(dryPayload.data['writtenFiles']).toEqual(['model/entities.yaml']);
    expect(host.writtenPaths).toEqual([]);

    // 2. 正式写盘：仅修改 model/entities.yaml，绝不触碰任何 views/*.view.yaml
    const writeResp = await server.handleRequest({
      jsonrpc: '2.0',
      id: 21,
      method: 'tools/call',
      params: {
        name: 'arch_upsert_entity',
        arguments: {
          id: 'svc_notification',
          kind: 'service',
          name: 'Notification Service',
          tech: ['Go 1.23'],
        },
      },
    });
    const writePayload = parseToolPayload(writeResp);
    expect(writePayload.isError).toBe(false);
    expect(host.writtenPaths).toEqual(['model/entities.yaml']);
    expect(host.files['model/entities.yaml']).toContain('svc_notification');
    for (const filePath of Object.keys(initialFiles)) {
      if (filePath.startsWith('views/')) {
        expect(host.files[filePath]).toBe(initialFiles[filePath]);
      }
    }

    // 3. 悬空端点关系被直接阻断，零磁盘写入
    const badRelResp = await server.handleRequest({
      jsonrpc: '2.0',
      id: 22,
      method: 'tools/call',
      params: {
        name: 'arch_upsert_relation',
        arguments: {
          id: 'rel_bad_dangling',
          kind: 'sync',
          sourceEntityId: 'svc_order',
          targetEntityId: 'svc_nonexistent',
        },
      },
    });
    const badRelPayload = parseToolPayload(badRelResp);
    expect(badRelPayload.isError).toBe(true);
    expect(host.writtenPaths).toEqual(['model/entities.yaml']);

    // 4. --readonly 模式隐藏写工具并拒绝写调用（只读工具含 arch_lint_canvas、arch_get_data_models、arch_analyze_impact、arch_export_rfc、arch_pre_change_brief、arch_check_rules 共 12 个）
    const roServer = new ArchMcpServer(host, { readOnly: true });
    expect(roServer.getTools().length).toBe(12);
    const roWriteResp = await roServer.handleRequest({
      jsonrpc: '2.0',
      id: 23,
      method: 'tools/call',
      params: {
        name: 'arch_upsert_entity',
        arguments: {
          id: 'svc_blocked',
          kind: 'service',
          name: 'Blocked Service',
        },
      },
    });
    const roPayload = parseToolPayload(roWriteResp);
    expect(roPayload.isError).toBe(true);
  });

  it('真实子进程 E2E：通过 stdio 管道驱动打包后的 dist-mcp/arch-mcp-server.mjs 读写临时 .arch/ 目录', () => {
    const bundlePath = path.resolve(process.cwd(), 'dist-mcp', 'arch-mcp-server.mjs');
    expect(fs.existsSync(bundlePath)).toBe(true);

    const tempRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'arch-mcp-e2e-'));
    const sourceArch = path.resolve(process.cwd(), '.arch');
    const targetArch = path.join(tempRepo, '.arch');
    fs.cpSync(sourceArch, targetArch, { recursive: true });

    try {
      const viewPath = path.join(targetArch, 'views', 'view_l1_context.view.yaml');
      const viewBefore = fs.existsSync(viewPath) ? fs.readFileSync(viewPath, 'utf8') : null;

      const messages = [
        JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
        JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
        JSON.stringify({
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: { name: 'arch_get_summary', arguments: {} },
        }),
        JSON.stringify({
          jsonrpc: '2.0',
          id: 3,
          method: 'tools/call',
          params: {
            name: 'arch_upsert_entity',
            arguments: {
              id: 'svc_audit_e2e',
              kind: 'service',
              name: 'Audit E2E Service',
              tech: ['Rust'],
            },
          },
        }),
      ].join('\n') + '\n';

      const run = spawnSync('node', [bundlePath, '--workspace', tempRepo], {
        input: messages,
        encoding: 'utf8',
        timeout: 10000,
      });

      expect(run.error).toBeUndefined();
      expect(run.status).toBe(0);

      const lines = run.stdout
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l !== '');
      expect(lines.length).toBe(3);

      const resp1 = JSON.parse(lines[0] ?? '{}') as JsonRpcResponse;
      const resp2 = JSON.parse(lines[1] ?? '{}') as JsonRpcResponse;
      const resp3 = JSON.parse(lines[2] ?? '{}') as JsonRpcResponse;

      expect(resp1.id).toBe(1);
      expect(resp2.id).toBe(2);
      expect(resp3.id).toBe(3);

      const upsertPayload = parseToolPayload(resp3);
      expect(upsertPayload.isError).toBe(false);
      expect(upsertPayload.data['writtenFiles']).toEqual(['model/entities.yaml']);

      // 确认真实磁盘上的 model/entities.yaml 已原子写入，而 views/*.view.yaml 字节未动
      const entitiesYaml = fs.readFileSync(
        path.join(targetArch, 'model', 'entities.yaml'),
        'utf8',
      );
      expect(entitiesYaml).toContain('svc_audit_e2e');
      if (viewBefore !== null) {
        expect(fs.readFileSync(viewPath, 'utf8')).toBe(viewBefore);
      }
    } finally {
      fs.rmSync(tempRepo, { recursive: true, force: true });
    }
  });
});
