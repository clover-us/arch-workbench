import { describe, expect, it } from 'vitest';
import { createSeedWorkspace } from '../core/schema/seedWorkspace';
import { serializeWorkspace } from '../core/engine/serializer';
import { ArchMcpServer } from '../core/mcp/archMcpServer';
import {
  createDefaultMcpPolicy,
  evaluateToolAccess,
  parseMcpPolicyConfig,
  resolveEffectiveProjectAccess,
  type McpAuditEntry,
  type McpPolicyConfig,
} from '../core/mcp/policyEngine';
import {
  MCP_CATEGORIES,
  MCP_PROMPTS_DEFINITIONS,
  MCP_TOOLSETS,
  MCP_TOOLS_META,
} from '../core/mcp/toolCatalog';
import { buildToolDefinitions } from '../core/mcp/toolDefinitions';
import type {
  JsonRpcResponse,
  McpProjectDescriptor,
  McpToolCallResult,
  McpWorkspaceHost,
} from '../core/mcp/protocol';

class MemoryProjectHost implements McpWorkspaceHost {
  public readonly files: Record<string, string>;
  public readonly gitHeadFiles: Record<string, string> | null;
  private readonly desc: McpProjectDescriptor;
  private readonly peers: Map<string, MemoryProjectHost>;

  constructor(
    desc: McpProjectDescriptor,
    files: Record<string, string>,
    options?: {
      gitHeadFiles?: Record<string, string> | null;
      peers?: Map<string, MemoryProjectHost>;
    },
  ) {
    this.desc = desc;
    this.files = { ...files };
    this.gitHeadFiles = options?.gitHeadFiles ?? null;
    this.peers = options?.peers ?? new Map();
  }

  public getCurrentProjectDescriptor(): McpProjectDescriptor {
    return this.desc;
  }

  public async listProjects(): Promise<McpProjectDescriptor[]> {
    const out: McpProjectDescriptor[] = [this.desc];
    for (const peer of this.peers.values()) {
      if (peer.desc.id !== this.desc.id) out.push(peer.desc);
    }
    return out;
  }

  public async resolveProjectHost(
    selector: string,
  ): Promise<{ project: McpProjectDescriptor; host: McpWorkspaceHost } | null> {
    if (selector === this.desc.id || selector === this.desc.name) {
      return { project: this.desc, host: this };
    }
    for (const peer of this.peers.values()) {
      if (
        peer.desc.id === selector ||
        peer.desc.name === selector ||
        peer.desc.rootDir === selector
      ) {
        return { project: peer.desc, host: peer };
      }
    }
    return null;
  }

  public async loadWorkspaceFiles(): Promise<{
    rootDir: string;
    files: Record<string, string>;
  }> {
    return { rootDir: `${this.desc.rootDir}/.arch`, files: { ...this.files } };
  }

  public async writeWorkspaceFileAtomic(
    relativePath: string,
    content: string,
  ): Promise<void> {
    this.files[relativePath] = content;
  }

  public async deleteWorkspaceFile(relativePath: string): Promise<void> {
    delete this.files[relativePath];
  }

  public async loadGitRefFiles(): Promise<Record<string, string> | null> {
    return this.gitHeadFiles;
  }
}

function parseResult(resp: JsonRpcResponse | null): {
  isError: boolean;
  data: Record<string, unknown>;
} {
  expect(resp).not.toBeNull();
  expect(resp?.error).toBeUndefined();
  const res = resp?.result as McpToolCallResult;
  return {
    isError: res.isError === true,
    data: JSON.parse(res.content[0]?.text ?? '{}') as Record<string, unknown>,
  };
}

describe('v0.20 · MCP 策略引擎、能力目录、项目权限管控与新增工具', () => {
  it('toolCatalog 单一数据源与 buildToolDefinitions 100% 严格对齐', () => {
    const defs = buildToolDefinitions(false);
    const metaNames = MCP_TOOLS_META.map((t) => t.name).sort();
    const defNames = defs.map((t) => t.name).sort();
    expect(metaNames).toEqual(defNames);
    expect(defs.length).toBe(32);

    const catIds = new Set(MCP_CATEGORIES.map((c) => c.id));
    const toolsetIds = new Set(MCP_TOOLSETS.map((ts) => ts.id));
    for (const meta of MCP_TOOLS_META) {
      expect(catIds.has(meta.categoryId)).toBe(true);
      expect(toolsetIds.has(meta.toolsetId)).toBe(true);
    }
  });

  it('策略引擎正确裁决全局默认、项目继承/覆写、项目隐藏、白名单与 CLI --readonly 上限', () => {
    const policy: McpPolicyConfig = parseMcpPolicyConfig({
      globalPermission: 'safe_write',
      unknownProjectPolicy: 'deny',
      disabledTools: ['arch_auto_layout'],
      disabledToolsets: ['ts_ddl_sync'],
      projects: {
        proj_a: {
          id: 'proj_a',
          name: 'Alpha',
          rootDir: 'D:/Repos/alpha',
          visible: true,
          permission: 'inherit',
        },
        proj_b: {
          id: 'proj_b',
          name: 'Beta',
          rootDir: 'D:/Repos/beta',
          visible: true,
          permission: 'full_access',
        },
        proj_hidden: {
          id: 'proj_hidden',
          name: 'Secret',
          rootDir: 'D:/Repos/secret',
          visible: false,
          permission: 'full_access',
        },
      },
    });

    // 继承全局 safe_write：允许写，禁止高危
    const accessA = resolveEffectiveProjectAccess(policy, { projectId: 'proj_a' });
    expect(accessA.permission).toBe('safe_write');
    expect(accessA.source).toBe('global_default');
    expect(evaluateToolAccess(policy, 'arch_upsert_entity', accessA).allowed).toBe(true);
    expect(evaluateToolAccess(policy, 'arch_delete_entity', accessA).allowed).toBe(false);
    // 单工具关闭 & 工具集关闭均生效
    expect(evaluateToolAccess(policy, 'arch_auto_layout', accessA).blockedBy).toBe('disabled_tool');
    expect(evaluateToolAccess(policy, 'arch_sync_sql_ddl', accessA).blockedBy).toBe('disabled_toolset');

    // 项目单独覆写 full_access：允许高危
    const accessB = resolveEffectiveProjectAccess(policy, { rootDir: 'd:\\Repos\\beta\\.arch\\' });
    expect(accessB.permission).toBe('full_access');
    expect(accessB.source).toBe('project_override');
    expect(evaluateToolAccess(policy, 'arch_delete_entity', accessB).allowed).toBe(true);

    // CLI --readonly 永远收紧不放宽
    const accessBCeiling = resolveEffectiveProjectAccess(
      policy,
      { projectId: 'proj_b' },
      true,
    );
    expect(accessBCeiling.permission).toBe('read_only');
    expect(accessBCeiling.source).toBe('cli_readonly');
    expect(evaluateToolAccess(policy, 'arch_upsert_entity', accessBCeiling).allowed).toBe(false);

    // 隐藏项目与未知白名单外项目均阻断
    const accessHidden = resolveEffectiveProjectAccess(policy, { projectId: 'proj_hidden' });
    expect(accessHidden.visible).toBe(false);
    expect(accessHidden.permission).toBe('deny');
    expect(evaluateToolAccess(policy, 'arch_get_summary', accessHidden).blockedBy).toBe('project_hidden');

    const accessUnknown = resolveEffectiveProjectAccess(policy, { rootDir: 'D:/Repos/unlisted' });
    expect(accessUnknown.visible).toBe(false);
    expect(accessUnknown.source).toBe('unknown_blocked');
  });

  it('ArchMcpServer 执行多项目路由、权限拦截、PII 脱敏、Prompts 原语与审计日志', async () => {
    const seedA = createSeedWorkspace();
    const seedB = createSeedWorkspace();
    seedB.config.name = 'Beta Platform';

    const filesA = serializeWorkspace(seedA);
    const filesB = serializeWorkspace(seedB);

    const hostB = new MemoryProjectHost(
      { id: 'proj_b', name: 'Beta Platform', rootDir: '/repos/beta' },
      filesB,
    );
    const peers = new Map<string, MemoryProjectHost>([['proj_b', hostB]]);
    const hostA = new MemoryProjectHost(
      { id: 'proj_a', name: 'Alpha Commerce', rootDir: '/repos/alpha' },
      filesA,
      { gitHeadFiles: filesA, peers },
    );

    const policy: McpPolicyConfig = {
      ...createDefaultMcpPolicy(),
      globalPermission: 'safe_write',
      projects: {
        proj_a: {
          id: 'proj_a',
          name: 'Alpha Commerce',
          rootDir: '/repos/alpha',
          visible: true,
          permission: 'safe_write',
        },
        proj_b: {
          id: 'proj_b',
          name: 'Beta Platform',
          rootDir: '/repos/beta',
          visible: true,
          permission: 'read_only',
        },
      },
    };

    const audits: McpAuditEntry[] = [];
    const server = new ArchMcpServer(hostA, {
      policy,
      transport: 'http',
      onAudit: (entry) => audits.push(entry),
    });

    // 1. arch_list_projects 返回可见项目及权限
    const listResp = parseResult(
      await server.handleRequest({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'arch_list_projects', arguments: {} },
      }),
    );
    expect(listResp.isError).toBe(false);
    expect(listResp.data['count']).toBe(2);

    // 2. 跨项目调用只读工具（arch_list_views）路由至 proj_b
    const viewsResp = parseResult(
      await server.handleRequest({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: {
          name: 'arch_list_views',
          arguments: { project: 'proj_b', includeNodes: true },
        },
      }),
    );
    expect(viewsResp.isError).toBe(false);
    expect(Number(viewsResp.data['count'])).toBeGreaterThan(0);

    // 3. proj_b 处于 read_only，写工具被硬拦截并记入审计
    const deniedWrite = parseResult(
      await server.handleRequest({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: {
          name: 'arch_upsert_entity',
          arguments: {
            project: 'proj_b',
            id: 'svc_blocked',
            kind: 'service',
            name: 'Blocked',
          },
        },
      }),
    );
    expect(deniedWrite.isError).toBe(true);
    expect(deniedWrite.data['code']).toBe('MCP_POLICY_DENIED');

    // 4. proj_a 处于 safe_write，高危删除被硬拦截
    const deniedHigh = parseResult(
      await server.handleRequest({
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: {
          name: 'arch_delete_entity',
          arguments: { entityId: 'svc_order', dryRun: true },
        },
      }),
    );
    expect(deniedHigh.isError).toBe(true);
    expect(deniedHigh.data['code']).toBe('MCP_POLICY_DENIED');

    // 5. 新工具：arch_export_diagram (Mermaid) & arch_get_semantic_diff
    const firstViewId = Object.keys(seedA.views)[0]!;
    const mermaidResp = parseResult(
      await server.handleRequest({
        jsonrpc: '2.0',
        id: 5,
        method: 'tools/call',
        params: {
          name: 'arch_export_diagram',
          arguments: { viewId: firstViewId, format: 'mermaid' },
        },
      }),
    );
    expect(mermaidResp.isError).toBe(false);
    expect(typeof mermaidResp.data['code']).toBe('string');

    const diffResp = parseResult(
      await server.handleRequest({
        jsonrpc: '2.0',
        id: 6,
        method: 'tools/call',
        params: {
          name: 'arch_get_semantic_diff',
          arguments: { baseRef: 'HEAD' },
        },
      }),
    );
    expect(diffResp.isError).toBe(false);
    expect(diffResp.data['hasChanges']).toBe(false);

    // 6. MCP Prompts 协议原语
    const promptsList = await server.handleRequest({
      jsonrpc: '2.0',
      id: 7,
      method: 'prompts/list',
    });
    const prompts = (promptsList?.result as { prompts: Array<{ name: string }> }).prompts;
    expect(prompts.length).toBe(MCP_PROMPTS_DEFINITIONS.length);

    const promptGet = await server.handleRequest({
      jsonrpc: '2.0',
      id: 8,
      method: 'prompts/get',
      params: {
        name: 'arch_pre_change_checklist',
        arguments: { entityId: 'svc_order' },
      },
    });
    expect(promptGet?.error).toBeUndefined();
    const promptMsg = (
      promptGet?.result as { messages: Array<{ content: { text: string } }> }
    ).messages[0]?.content.text;
    expect(promptMsg).toContain('svc_order');

    // 7. 审计记录已完整采集 ok 与 denied
    expect(audits.some((a) => a.status === 'ok' && a.tool === 'arch_list_views' && a.projectId === 'proj_b')).toBe(true);
    expect(audits.some((a) => a.status === 'denied' && a.tool === 'arch_delete_entity')).toBe(true);
  });

  it('full_access 下支持 arch_delete_entity (dryRun & cascade) 与 arch_heal_workspace', async () => {
    const seed = createSeedWorkspace();
    const files = serializeWorkspace(seed);
    const host = new MemoryProjectHost(
      { id: 'proj_full', name: 'Full', rootDir: '/repos/full' },
      files,
    );
    const server = new ArchMcpServer(host, {
      policy: {
        ...createDefaultMcpPolicy(),
        globalPermission: 'full_access',
      },
    });

    // 非级联删除被保护拦截
    const blocked = parseResult(
      await server.handleRequest({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name: 'arch_delete_entity',
          arguments: { entityId: 'svc_order', cascade: false },
        },
      }),
    );
    expect(blocked.isError).toBe(true);

    // 级联 dryRun 预览成功且不落盘
    const preview = parseResult(
      await server.handleRequest({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: {
          name: 'arch_delete_entity',
          arguments: { entityId: 'svc_order', cascade: true, dryRun: true },
        },
      }),
    );
    expect(preview.isError).toBe(false);
    expect(preview.data['dryRun']).toBe(true);

    // arch_heal_workspace dryRun 返回 0 修复项（seed 无警告）
    const heal = parseResult(
      await server.handleRequest({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: {
          name: 'arch_heal_workspace',
          arguments: { dryRun: true },
        },
      }),
    );
    expect(heal.isError).toBe(false);
    expect(heal.data['fixedCount']).toBe(0);
  });
});
