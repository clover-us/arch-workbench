import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { detectArchitectureDrift } from '../core/engine/assetImport';
import { lintWorkspaceCanvas } from '../core/engine/canvasLint';
import { syncSqlDdlToWorkspace } from '../core/engine/ddlSync';
import { analyzeEntityImpact } from '../core/engine/impactAnalysis';
import { generateSequenceMermaid } from '../core/engine/mermaidExporter';
import { buildPreChangeBrief } from '../core/engine/preChangeBrief';
import { serializeWorkspace } from '../core/engine/serializer';
import { applyCandidateDecisions, scanAssetsToStaging } from '../core/engine/staging';
import { ArchMcpServer } from '../core/mcp/archMcpServer';
import { createDefaultMcpPolicy } from '../core/mcp/policyEngine';
import {
  MCP_SERVER_NAME,
  type JsonRpcResponse,
  type McpToolCallResult,
  type McpWorkspaceHost,
} from '../core/mcp/protocol';
import { buildToolDefinitions } from '../core/mcp/toolDefinitions';
import { createSeedWorkspace } from '../core/schema/seedWorkspace';
import type { WorkspaceState } from '../core/schema/types';
import { MultiProjectMcpWorkspaceHost } from '../mcp/nodeHost';
import { expandTildePath, getArchWeftHomeDir } from '../mcp/policyLoader';

function parseToolResponse(resp: JsonRpcResponse | null): {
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

class MemoryHost implements McpWorkspaceHost {
  public readonly files: Record<string, string>;
  public readonly repoFiles: Record<string, string>;

  constructor(files: Record<string, string>, repoFiles: Record<string, string> = {}) {
    this.files = { ...files };
    this.repoFiles = { ...repoFiles };
  }

  public async loadWorkspaceFiles(): Promise<{ rootDir: string; files: Record<string, string> }> {
    return { rootDir: '/mem/.arch', files: { ...this.files } };
  }

  public async writeWorkspaceFileAtomic(relativePath: string, content: string): Promise<void> {
    this.files[relativePath] = content;
  }

  public async deleteWorkspaceFile(relativePath: string): Promise<void> {
    delete this.files[relativePath];
  }

  public async readRepoFile(repoRelativePath: string): Promise<string | null> {
    return this.repoFiles[repoRelativePath] ?? null;
  }

  public async listRepoFiles(): Promise<string[]> {
    return Object.keys(this.repoFiles).sort();
  }
}

function createEmptyWorkspace(): WorkspaceState {
  return {
    config: {
      schemaVersion: '0.2',
      id: 'ws_demo',
      name: 'Demo Repo',
      defaultViewId: 'view_l1_system',
      preferences: { theme: 'dark', styleMode: 'engineering', gridSize: 20 },
    },
    model: {
      schemaVersion: '0.2',
      entities: {},
      relations: {},
      flows: {},
    },
    views: {
      view_l1_system: {
        schemaVersion: '0.2',
        id: 'view_l1_system',
        name: 'L1 System',
        kind: 'architecture',
        autoRollupEdges: true,
        consolidateEdges: true,
        nodes: {},
      },
    },
  };
}

const MULTI_SERVICE_PROTO = `
syntax = "proto3";
package oteldemo;

service CartService {
  rpc AddItem(AddItemRequest) returns (Empty);
  rpc GetCart(GetCartRequest) returns (Cart);
  rpc EmptyCart(EmptyCartRequest) returns (Empty);
}

service CheckoutService {
  rpc PlaceOrder(PlaceOrderRequest) returns (PlaceOrderResponse);
}

service PaymentService {
  rpc Charge(ChargeRequest) returns (ChargeResponse);
}
`;

const COMPOSE_YAML = `
services:
  checkout:
    image: otel/checkout:1.0
    depends_on:
      - cart
      - payment
  cart:
    image: otel/cart:1.0
  payment:
    image: otel/payment:1.0
  astronomy-db:
    image: postgres:16
`;

const SQL_DDL = `
CREATE TABLE orders (
  id BIGINT PRIMARY KEY,
  user_id BIGINT NOT NULL
);
CREATE TABLE shipping (
  id BIGINT PRIMARY KEY,
  order_id BIGINT NOT NULL REFERENCES orders(id)
);
CREATE TABLE products (
  id BIGINT PRIMARY KEY,
  title VARCHAR(128) NOT NULL
);
`;

describe('v0.20.2 · 真实用户踩坑全量回归（P0 路径与品牌、P1 漂移/DDL/LOD、P2 冷启动/扫描/批量/细节）', () => {
  it('P0: MCP 服务端名称已对齐 ArchWeft，且 ~ 路径可靠展开为绝对路径', () => {
    expect(MCP_SERVER_NAME).toBe('archweft-mcp');
    const expanded = expandTildePath('~/.archweft/mcp');
    expect(expanded).toBe(path.join(os.homedir(), '.archweft', 'mcp'));
    expect(expanded.includes('~')).toBe(false);
    expect(path.isAbsolute(expanded)).toBe(true);

    const prevEnv = process.env['ARCHWEFT_HOME'];
    const prevLegacy = process.env['ARCH_WORKBENCH_HOME'];
    try {
      delete process.env['ARCHWEFT_HOME'];
      delete process.env['ARCH_WORKBENCH_HOME'];
      expect(getArchWeftHomeDir()).toBe(path.join(os.homedir(), '.archweft'));
    } finally {
      if (prevEnv !== undefined) process.env['ARCHWEFT_HOME'] = prevEnv;
      if (prevLegacy !== undefined) process.env['ARCH_WORKBENCH_HOME'] = prevLegacy;
    }
  });

  it('P1-1: 多服务 .proto 文件下 arch_validate_and_drift 仅比对当前实体所属 service 块，零无关服务误报', () => {
    const ws = createEmptyWorkspace();
    ws.model.entities['svc_checkout'] = {
      id: 'svc_checkout',
      kind: 'service',
      name: 'Checkout',
      members: [{ id: 'ep_place_order', name: 'PlaceOrder', kind: 'endpoint' }],
    };

    const drift = detectArchitectureDrift(ws, {
      apiContract: {
        entityId: 'svc_checkout',
        content: MULTI_SERVICE_PROTO,
        format: 'protobuf',
      },
    });

    expect(drift.driftCount).toBe(0);
    expect(drift.inSyncCount).toBe(1);
    expect(drift.items).toEqual([]);
  });

  it('P1-2: arch_sync_sql_ddl 复用既有无 parentId 表时自动补写 parentId 并真实落盘', async () => {
    const ws = createEmptyWorkspace();
    ws.model.entities['db_astronomy_db'] = {
      id: 'db_astronomy_db',
      kind: 'database',
      name: 'Astronomy DB',
    };
    ws.model.entities['tbl_orders'] = {
      id: 'tbl_orders',
      kind: 'table',
      name: 'orders',
      spec: { schemaName: 'public', tableKind: 'entity' },
      members: [
        { id: 'col_orders_id', name: 'id', kind: 'column', dataType: 'BIGINT', constraints: ['PK'] },
        { id: 'col_orders_user_id', name: 'user_id', kind: 'column', dataType: 'BIGINT', constraints: ['NN'] },
      ],
    };

    // 内核级验证
    const synced = syncSqlDdlToWorkspace(ws, 'db_astronomy_db', 'view_er', SQL_DDL);
    expect(synced.updatedTables).toContain('orders');
    expect(synced.workspace.model.entities['tbl_orders']?.parentId).toBe('db_astronomy_db');

    // MCP 工具级验证：即使列完全一致，补写 parentId 也必须写入 model/schemas.yaml
    const host = new MemoryHost(serializeWorkspace(ws), { 'src/postgresql/init.sql': SQL_DDL });
    const server = new ArchMcpServer(host);
    const res = parseToolResponse(
      await server.handleRequest({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name: 'arch_sync_sql_ddl',
          arguments: {
            databaseEntityId: 'db_astronomy_db',
            sqlFilePath: 'src/postgresql/init.sql',
          },
        },
      }),
    );
    expect(res.isError).toBe(false);
    expect(res.data['writtenFiles']).toContain('model/schemas.yaml');
    expect(host.files['model/schemas.yaml']).toContain('parentId: db_astronomy_db');
  });

  it('P1-3: arch_lint_canvas 对未设 displayMode 的 ER / Lineage 视图默认使用 detail LOD 检出卡片重叠', async () => {
    const ws = createEmptyWorkspace();
    ws.model.entities['tbl_a'] = {
      id: 'tbl_a',
      kind: 'table',
      name: 'orders',
      members: Array.from({ length: 8 }, (_, idx) => ({
        id: `col_a_${idx}`,
        name: `field_${idx}`,
        kind: 'column' as const,
        dataType: 'varchar(64)',
      })),
    };
    ws.model.entities['tbl_b'] = {
      id: 'tbl_b',
      kind: 'table',
      name: 'shipping',
      members: [
        { id: 'col_b_0', name: 'id', kind: 'column', dataType: 'bigint', constraints: ['PK'] },
      ],
    };
    // standard LOD 高度约 110px 不重叠，但 detail LOD 展开 8 列后高度 > 240px 会压到 y=170 的 tbl_b
    ws.views['view_data_lineage'] = {
      schemaVersion: '0.2',
      id: 'view_data_lineage',
      name: 'Data Lineage',
      kind: 'er',
      dataModelKind: 'lineage',
      nodes: {
        tbl_a: { x: 100, y: 20 },
        tbl_b: { x: 100, y: 170 },
      },
    };

    const lint = lintWorkspaceCanvas(ws, { viewId: 'view_data_lineage' });
    expect(lint.views[0]?.lod).toBe('detail');
    expect(lint.views[0]?.overlapCount).toBeGreaterThan(0);

    const server = new ArchMcpServer(new MemoryHost(serializeWorkspace(ws)));
    const mcpRes = parseToolResponse(
      await server.handleRequest({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'arch_lint_canvas', arguments: { viewId: 'view_data_lineage' } },
      }),
    );
    expect(mcpRes.isError).toBe(false);
    const views = mcpRes.data['views'] as Array<{ lod: string; overlapCount: number }>;
    expect(views[0]?.lod).toBe('detail');
    expect(views[0]?.overlapCount).toBeGreaterThan(0);
  });

  it('P2-1: arch_init 支持 --hub 与 --workspace 未初始化目录冷启动，初始化后可直接扫描', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'archweft-init-'));
    try {
      fs.writeFileSync(path.join(tmpDir, 'compose.yaml'), COMPOSE_YAML, 'utf8');
      fs.mkdirSync(path.join(tmpDir, 'pb'), { recursive: true });
      fs.writeFileSync(path.join(tmpDir, 'pb', 'demo.proto'), MULTI_SERVICE_PROTO, 'utf8');

      // 模拟 --workspace 指向尚未初始化 .arch/ 的空仓库目录
      const host = new MultiProjectMcpWorkspaceHost({
        pendingWorkspaceDir: tmpDir,
        policyProvider: () => createDefaultMcpPolicy(),
      });
      const server = new ArchMcpServer(host, {
        policyProvider: () => createDefaultMcpPolicy(),
      });

      // dryRun 不写盘
      const dryRes = parseToolResponse(
        await server.handleRequest({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: 'arch_init', arguments: { dryRun: true, name: 'OTel Demo' } },
        }),
      );
      expect(dryRes.isError).toBe(false);
      expect(fs.existsSync(path.join(tmpDir, '.arch'))).toBe(false);

      // 正式初始化
      const initRes = parseToolResponse(
        await server.handleRequest({
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: { name: 'arch_init', arguments: { name: 'OTel Demo' } },
        }),
      );
      expect(initRes.isError).toBe(false);
      expect(fs.existsSync(path.join(tmpDir, '.arch', 'workspace.yaml'))).toBe(true);

      // 紧接着直接调用 arch_scan_repo({ summaryOnly: true }) 成功且无须重启 MCP
      const scanSummary = parseToolResponse(
        await server.handleRequest({
          jsonrpc: '2.0',
          id: 3,
          method: 'tools/call',
          params: { name: 'arch_scan_repo', arguments: { summaryOnly: true } },
        }),
      );
      expect(scanSummary.isError).toBe(false);
      expect(scanSummary.data['summaryOnly']).toBe(true);
      expect(scanSummary.data['candidates']).toBeUndefined();
      const countsByKind = scanSummary.data['countsByKind'] as Record<string, number>;
      // P2-2 验证：首轮空模型扫描即一次性产出 Compose 服务实体 + Protobuf gRPC 端点成员候选！
      expect(countsByKind['entity']).toBeGreaterThanOrEqual(4);
      expect(countsByKind['member']).toBe(5);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('P2-2: arch_scan_repo 单轮扫描空模型产出 Protobuf 端点候选并支持分页，且单轮 review 直接合入', async () => {
    const emptyWs = createEmptyWorkspace();
    const scanRes = scanAssetsToStaging(emptyWs, [
      { filePath: 'compose.yaml', kind: 'docker_compose', content: COMPOSE_YAML },
      { filePath: 'pb/demo.proto', kind: 'protobuf', content: MULTI_SERVICE_PROTO },
    ]);

    const memberCands = scanRes.staging.candidates.filter((c) => c.itemKind === 'member');
    expect(memberCands.length).toBe(5);
    expect(
      memberCands.some(
        (c) => c.memberTarget?.entityId === 'svc_checkout' && c.memberTarget.member.name === 'PlaceOrder',
      ),
    ).toBe(true);

    // 单轮 accept all：entity 先落位，member 紧跟挂到刚建好的 svc_checkout 上
    const applied = applyCandidateDecisions(
      emptyWs,
      scanRes.staging,
      scanRes.staging.candidates.map((c) => ({ candidateId: c.id, decision: 'accept' as const })),
    );
    expect(
      applied.workspace.model.entities['svc_checkout']?.members?.some((m) => m.name === 'PlaceOrder'),
    ).toBe(true);

    // 验证 MCP 分页参数 limit / offset
    const host = new MemoryHost(serializeWorkspace(emptyWs), {
      'compose.yaml': COMPOSE_YAML,
      'pb/demo.proto': MULTI_SERVICE_PROTO,
    });
    const server = new ArchMcpServer(host);
    const page1 = parseToolResponse(
      await server.handleRequest({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'arch_scan_repo', arguments: { limit: 3, offset: 0, itemKind: 'member' } },
      }),
    );
    expect(page1.isError).toBe(false);
    expect((page1.data['candidates'] as unknown[]).length).toBe(3);
    expect((page1.data['pagination'] as Record<string, unknown>)['hasMore']).toBe(true);
    expect((page1.data['pagination'] as Record<string, unknown>)['totalCandidates']).toBe(5);
  });

  it('P2-3: arch_upsert_entity Schema 完整覆盖全 EntityKind spec，arch_apply_batch 一次性聚合返回所有错误', async () => {
    const defs = buildToolDefinitions(false);
    const upsertDef = defs.find((d) => d.name === 'arch_upsert_entity');
    const specDesc = String(upsertDef?.inputSchema.properties['spec']?.['description'] ?? '');
    expect(specDesc).toContain('Primary-Replica');
    expect(specDesc).toContain('gateway:');
    expect(specDesc).toContain('service:');
    expect(specDesc).toContain('database:');
    expect(specDesc).toContain('cache:');
    expect(specDesc).toContain('queue:');

    const seed = createSeedWorkspace();
    const host = new MemoryHost(serializeWorkspace(seed));
    const server = new ArchMcpServer(host);
    const batchRes = parseToolResponse(
      await server.handleRequest({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name: 'arch_apply_batch',
          arguments: {
            entities: [
              { id: 'db_bad', kind: 'database', name: 'Bad DB', spec: { topology: 'InvalidTopo' } },
              { id: 'svc_bad', kind: 'service', name: 'Bad Svc', spec: { unknownKey: 'x' } },
            ],
            relations: [
              { id: 'rel_bad', kind: 'sync', sourceEntityId: 'svc_ghost', targetEntityId: 'svc_order' },
            ],
          },
        },
      }),
    );
    expect(batchRes.isError).toBe(true);
    expect(batchRes.data['errorCount']).toBe(3);
    const errors = batchRes.data['errors'] as Array<{ section: string; index: number; error: string }>;
    expect(errors.length).toBe(3);
    expect(errors.map((e) => `${e.section}[${e.index}]`)).toEqual([
      'entities[0]',
      'entities[1]',
      'relations[0]',
    ]);
  });

  it('P2-4: arch_upsert_rule 统一 diffs 为 string[]、brief 规则去重与 entryPoint 精准判定、Mermaid 时序标签去重、Blast Radius 表级精确隔离', async () => {
    const ws = createEmptyWorkspace();
    ws.model.entities['svc_frontend'] = { id: 'svc_frontend', kind: 'service', name: 'Frontend' };
    ws.model.entities['svc_checkout'] = {
      id: 'svc_checkout',
      kind: 'service',
      name: 'Checkout',
      members: [{ id: 'ep_place_order', name: 'PlaceOrder', kind: 'endpoint' }],
    };
    ws.model.entities['svc_shipping'] = { id: 'svc_shipping', kind: 'service', name: 'Shipping' };
    ws.model.entities['svc_product_catalog'] = {
      id: 'svc_product_catalog',
      kind: 'service',
      name: 'Product Catalog',
    };
    ws.model.entities['svc_reporting'] = { id: 'svc_reporting', kind: 'service', name: 'Reporting' };
    ws.model.entities['db_astronomy_db'] = { id: 'db_astronomy_db', kind: 'database', name: 'Astronomy DB' };
    ws.model.entities['tbl_shipping'] = {
      id: 'tbl_shipping',
      kind: 'table',
      name: 'shipping',
      parentId: 'db_astronomy_db',
    };
    ws.model.entities['tbl_products'] = {
      id: 'tbl_products',
      kind: 'table',
      name: 'products',
      parentId: 'db_astronomy_db',
    };

    ws.model.relations['rel_fe_checkout'] = {
      id: 'rel_fe_checkout',
      kind: 'sync',
      source: { entityId: 'svc_frontend' },
      target: { entityId: 'svc_checkout', memberId: 'ep_place_order' },
      protocol: 'gRPC',
      label: 'PlaceOrder',
    };
    ws.model.relations['rel_checkout_shipping'] = {
      id: 'rel_checkout_shipping',
      kind: 'sync',
      source: { entityId: 'svc_checkout' },
      target: { entityId: 'svc_shipping' },
      protocol: 'gRPC',
    };
    ws.model.relations['rel_ship_db'] = {
      id: 'rel_ship_db',
      kind: 'data_rw',
      source: { entityId: 'svc_shipping' },
      target: { entityId: 'db_astronomy_db' },
    };
    ws.model.relations['rel_ship_tbl'] = {
      id: 'rel_ship_tbl',
      kind: 'data_rw',
      source: { entityId: 'svc_shipping' },
      target: { entityId: 'tbl_shipping' },
    };
    // Product Catalog 有父库边 + 精确到 tbl_products 的表级 data_rw 边（不碰 tbl_shipping）
    ws.model.relations['rel_cat_db'] = {
      id: 'rel_cat_db',
      kind: 'data_rw',
      source: { entityId: 'svc_product_catalog' },
      target: { entityId: 'db_astronomy_db' },
    };
    ws.model.relations['rel_cat_tbl'] = {
      id: 'rel_cat_tbl',
      kind: 'data_rw',
      source: { entityId: 'svc_product_catalog' },
      target: { entityId: 'tbl_products' },
    };
    // Reporting 只有粗粒度父库边，仍应被保守计入 tbl_shipping 上游
    ws.model.relations['rel_rep_db'] = {
      id: 'rel_rep_db',
      kind: 'data_rw',
      source: { entityId: 'svc_reporting' },
      target: { entityId: 'db_astronomy_db' },
    };

    ws.model.flows['flow_checkout'] = {
      id: 'flow_checkout',
      name: 'Checkout Flow',
      criticality: 'P0',
      entryPoint: { entityId: 'svc_frontend' },
      steps: [
        { order: 1, relationId: 'rel_fe_checkout', memberId: 'ep_place_order' },
        { order: 2, relationId: 'rel_checkout_shipping' },
      ],
    };
    ws.rules = [
      {
        id: 'rule_sync_require_timeout',
        name: 'Sync Timeout Required',
        severity: 'warning',
        enabled: true,
        kind: 'require_relation_policy',
        relationKinds: ['sync'],
        requireTimeoutMs: true,
      },
    ];

    // 1. Blast Radius 对 tbl_shipping：不误把只查 tbl_products 的 svc_product_catalog 算进上游
    const impact = analyzeEntityImpact(ws, 'tbl_shipping', { maxDepth: 1 });
    expect(impact).not.toBeNull();
    const upIds = impact!.upstream.map((u) => u.entityId);
    expect(upIds).toContain('svc_shipping');
    expect(upIds).toContain('svc_reporting');
    expect(upIds).not.toContain('svc_product_catalog');

    // 2. Pre-Change Brief 对 svc_checkout：
    //    - 两条 sync 边都触发 rule_sync_require_timeout，但 Checklist 中该规则 ID 不重复；
    //    - flow_checkout 的 entryPoint 是 svc_frontend（非 svc_checkout），不应被标成 (entryPoint)
    const brief = buildPreChangeBrief(ws, 'svc_checkout', { maxDepth: 2 });
    expect(brief).not.toBeNull();
    const ruleChecklist = brief!.checklist.find((c) => c.includes('rule_sync_require_timeout')) ?? '';
    expect(ruleChecklist).toContain('2 条架构契约规则违规（rule_sync_require_timeout）');
    expect(ruleChecklist).not.toContain('rule_sync_require_timeout, rule_sync_require_timeout');
    const checkoutFlowImpact = brief!.flows.find((f) => f.flowId === 'flow_checkout');
    expect(checkoutFlowImpact?.touchesEntryPoint).toBe(false);
    expect(brief!.briefMarkdown).not.toContain('(entryPoint)');

    //    - 对真正的 entryPoint 实体 svc_frontend 则应正确标成 (entryPoint)
    const feBrief = buildPreChangeBrief(ws, 'svc_frontend', { maxDepth: 1 });
    expect(feBrief?.flows.find((f) => f.flowId === 'flow_checkout')?.touchesEntryPoint).toBe(true);
    expect(feBrief?.briefMarkdown).toContain('(entryPoint)');

    // 3. Mermaid 时序图：relation.label === member.name 时不拼成 PlaceOrder · PlaceOrder
    const seq = generateSequenceMermaid(ws, 'flow_checkout');
    expect(seq.code).toContain('PlaceOrder [gRPC]');
    expect(seq.code).not.toContain('PlaceOrder · PlaceOrder');

    // 4. arch_upsert_rule 的 diffs 统一返回 string[]（仅变更行）
    const server = new ArchMcpServer(new MemoryHost(serializeWorkspace(ws)));
    const ruleRes = parseToolResponse(
      await server.handleRequest({
        jsonrpc: '2.0',
        id: 10,
        method: 'tools/call',
        params: {
          name: 'arch_upsert_rule',
          arguments: { loadPresets: true },
        },
      }),
    );
    expect(ruleRes.isError).toBe(false);
    const diffs = ruleRes.data['diffs'] as Record<string, unknown>;
    const rulesDiff = diffs['rules.yaml'];
    expect(Array.isArray(rulesDiff)).toBe(true);
    expect((rulesDiff as unknown[]).every((line) => typeof line === 'string')).toBe(true);
  });
});
