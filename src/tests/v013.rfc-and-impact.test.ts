import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  analyzeEntityImpact,
  formatImpactReportMarkdown,
} from '../core/engine/impactAnalysis';
import { generateArchitectureRfcBundle } from '../core/engine/rfcExporter';
import { serializeWorkspace } from '../core/engine/serializer';
import { ArchMcpServer } from '../core/mcp/archMcpServer';
import type { McpToolCallResult, McpWorkspaceHost } from '../core/mcp/protocol';
import { createSeedWorkspace } from '../core/schema/seedWorkspace';
import type { WorkspaceState } from '../core/schema/types';
import { useWorkspaceStore } from '../store/useWorkspaceStore';

class InMemoryHost implements McpWorkspaceHost {
  public readonly files: Record<string, string>;
  public readonly writtenPaths: string[] = [];

  constructor(files: Record<string, string>) {
    this.files = { ...files };
  }

  public async loadWorkspaceFiles(): Promise<{ rootDir: string; files: Record<string, string> }> {
    return { rootDir: '/virtual/.arch', files: { ...this.files } };
  }

  public async writeWorkspaceFileAtomic(relativePath: string, content: string): Promise<void> {
    this.files[relativePath] = content;
    this.writtenPaths.push(relativePath);
  }
}

function buildMultiModelWorkspace(): WorkspaceState {
  const ws = createSeedWorkspace();
  // 补充 cache_key + event_schema + 跨存储数据流 + ADR 用于完整测试 RFC 与影响面引擎
  ws.model.entities['ck_order_detail'] = {
    id: 'ck_order_detail',
    kind: 'cache_key',
    name: 'order:detail:{id}',
    parentId: 'cache_redis',
    summary: '订单详情读穿缓存键',
    spec: {
      keyPattern: 'order:detail:{order_id}',
      dataStructure: 'hash',
      ttl: '15m',
      cachePattern: 'cache_aside',
    },
    members: [
      { id: 'col_ck_status', name: 'status', kind: 'column', dataType: 'string' },
      { id: 'col_ck_phone', name: 'buyer_phone', kind: 'column', dataType: 'string', sensitive: true },
    ],
  };
  ws.model.entities['evt_order_created'] = {
    id: 'evt_order_created',
    kind: 'event_schema',
    name: 'order.created.v1',
    parentId: 'mq_kafka',
    summary: '订单创建事件契约',
    spec: {
      topicName: 'order.created.v1',
      format: 'json',
      partitionKey: 'order_id',
      dlqTopic: 'order.created.dlq',
    },
    members: [
      { id: 'col_evt_order_id', name: 'order_id', kind: 'column', dataType: 'uuid', constraints: ['PK', 'NN'] },
      { id: 'col_evt_amount', name: 'amount_cents', kind: 'column', dataType: 'bigint', constraints: ['NN'] },
    ],
  };
  ws.model.relations['rel_lineage_tbl_evt'] = {
    id: 'rel_lineage_tbl_evt',
    kind: 'async',
    source: { entityId: 'tbl_orders' },
    target: { entityId: 'evt_order_created' },
    protocol: 'Outbox CDC',
    label: '发布订单创建事件',
  };
  ws.model.relations['rel_lineage_evt_ck'] = {
    id: 'rel_lineage_evt_ck',
    kind: 'data_rw',
    source: { entityId: 'evt_order_created' },
    target: { entityId: 'ck_order_detail' },
    protocol: 'Redis HSET',
    label: '异步刷新订单缓存',
  };

  ws.views['view_cache_redis'] = {
    schemaVersion: '0.2',
    id: 'view_cache_redis',
    name: 'Redis Cache · Key-Space',
    kind: 'er',
    dataModelKind: 'cache',
    rootEntityId: 'cache_redis',
    nodes: {
      ck_order_detail: { x: 160, y: 120 },
    },
  };
  ws.views['view_event_kafka'] = {
    schemaVersion: '0.2',
    id: 'view_event_kafka',
    name: 'Event Bus · 事件契约',
    kind: 'er',
    dataModelKind: 'event',
    rootEntityId: 'mq_kafka',
    nodes: {
      evt_order_created: { x: 160, y: 120 },
    },
  };
  ws.views['view_data_lineage'] = {
    schemaVersion: '0.2',
    id: 'view_data_lineage',
    name: '核心订单 · 跨存储数据流',
    kind: 'er',
    dataModelKind: 'lineage',
    nodes: {
      tbl_orders: { x: 80, y: 120 },
      evt_order_created: { x: 420, y: 120 },
      ck_order_detail: { x: 760, y: 120 },
    },
  };

  ws.model.adrs = {
    ...(ws.model.adrs ?? {}),
    adr_001_order_outbox: {
      id: 'adr_001_order_outbox',
      title: '订单表变更采用 Outbox CDC 发布事件并刷新缓存',
      status: 'accepted',
      date: '2026-11-28',
      entityIds: ['svc_order', 'tbl_orders', 'evt_order_created'],
      context: '避免双写数据库与消息队列不一致。',
      decision: '统一通过 Outbox 表投递 order.created.v1。',
      consequences: '下游消费者需保证幂等。',
    },
  };
  return ws;
}

describe('v0.13 · 变更影响面分析 (Blast Radius) 与一键导出架构 RFC 文档包', () => {
  it('多跳影响面分析：支持表实体向容器库继承上游调用方、跨存储血缘追踪、P0 链路/PII 风险评级与防环保护', () => {
    const ws = buildMultiModelWorkspace();

    // 1. 分析底层数据表 tbl_orders：
    //    - 向下应追踪到 evt_order_created (1跳) -> ck_order_detail (2跳)
    //    - 向上通过容器 db_order_pg 继承 svc_order，进而追踪到 gw_api
    //    - 命中 P0 业务链路与关联 ADR
    const tblReport = analyzeEntityImpact(ws, 'tbl_orders', { maxDepth: 3, direction: 'both' });
    expect(tblReport).not.toBeNull();
    expect(tblReport?.downstream.some((d) => d.entityId === 'evt_order_created' && d.hop === 1)).toBe(true);
    expect(tblReport?.downstream.some((d) => d.entityId === 'ck_order_detail' && d.hop === 2)).toBe(true);
    expect(tblReport?.upstream.some((u) => u.entityId === 'svc_order')).toBe(true);
    expect(tblReport?.upstream.some((u) => u.entityId === 'gw_api')).toBe(true);
    expect(tblReport?.impactedAdrs.length).toBeGreaterThanOrEqual(1);
    expect(
      tblReport?.target.hasPii ||
        tblReport?.downstream.some((d) => d.hasPii) ||
        tblReport?.upstream.some((u) => u.hasPii),
    ).toBe(true);
    expect(['critical', 'high']).toContain(tblReport?.riskLevel);

    // 2. 方向隔离：仅 downstream 时不应返回 upstream
    const dnOnly = analyzeEntityImpact(ws, 'tbl_orders', { maxDepth: 2, direction: 'downstream' });
    expect(dnOnly?.upstream.length).toBe(0);
    expect(dnOnly?.downstream.length).toBeGreaterThanOrEqual(2);

    // 3. 深度裁剪：maxDepth = 1 时不应包含 2 跳的 ck_order_detail
    const hop1 = analyzeEntityImpact(ws, 'tbl_orders', { maxDepth: 1, direction: 'downstream' });
    expect(hop1?.downstream.some((d) => d.entityId === 'evt_order_created')).toBe(true);
    expect(hop1?.downstream.some((d) => d.entityId === 'ck_order_detail')).toBe(false);

    // 4. Markdown 格式化输出可用于 PR Review
    const md = formatImpactReportMarkdown(tblReport!);
    expect(md).toContain('## 变更影响面分析：orders (`tbl_orders`)');
    expect(md).toContain('evt_order_created');
    expect(md).toContain('svc_order');

    // 5. 构造非法 parentId 环路时，影响面分析必须安全防环不崩溃
    const cyclic = structuredClone(ws);
    cyclic.model.entities['svc_order']!.parentId = 'dom_trade';
    cyclic.model.entities['dom_trade'] = {
      id: 'dom_trade',
      kind: 'domain',
      name: 'Cyclic Domain',
      parentId: 'svc_order',
    };
    const cyclicReport = analyzeEntityImpact(cyclic, 'svc_order', { maxDepth: 3, direction: 'both' });
    expect(cyclicReport).not.toBeNull();
    expect(cyclicReport?.target.id).toBe('svc_order');
  });

  it('一键生成架构 RFC 文档包：确定性输出 Markdown、单文件交互 HTML 与全套 SVG 资产', () => {
    const ws = buildMultiModelWorkspace();
    const bundle1 = generateArchitectureRfcBundle(ws, { theme: 'light', svgMode: 'files' });
    const bundle2 = generateArchitectureRfcBundle(ws, { theme: 'light', svgMode: 'files' });

    // 严格确定性幂等
    expect(bundle1.markdown).toBe(bundle2.markdown);
    expect(bundle1.html).toBe(bundle2.html);
    expect(bundle1.assets).toEqual(bundle2.assets);

    // 覆盖所有 L1/L2/L3、多形态数据模型（ER / Cache / Event / Lineage）、时序链路与 ADR
    expect(bundle1.stats.viewCount).toBeGreaterThanOrEqual(5);
    expect(bundle1.stats.tableCount).toBeGreaterThanOrEqual(1);
    expect(bundle1.stats.cacheKeyCount).toBe(1);
    expect(bundle1.stats.eventSchemaCount).toBe(1);
    expect(bundle1.stats.flowCount).toBeGreaterThanOrEqual(1);
    expect(bundle1.stats.adrCount).toBeGreaterThanOrEqual(1);

    expect(bundle1.markdown).toContain('## 1. 架构资产总览');
    expect(bundle1.markdown).toContain('## 2. 系统架构视图（L1 → L2 → L3）');
    expect(bundle1.markdown).toContain('## 3. 多形态数据模型与跨存储血缘');
    expect(bundle1.markdown).toContain('order:detail:{order_id}');
    expect(bundle1.markdown).toContain('order.created.v1');
    expect(bundle1.markdown).toContain('Data Lineage');
    expect(bundle1.markdown).toContain('## 4. 核心业务链路与时序图 (Sequence Diagrams)');
    expect(bundle1.markdown).toContain('## 5. 架构决策记录 (ADR Ledger)');
    expect(bundle1.markdown).toContain('adr_001_order_outbox');

    // 单文件 HTML 自包含全套内联 SVG 与目录导航
    expect(bundle1.html).toContain('<!DOCTYPE html>');
    expect(bundle1.html).toContain('<svg');
    expect(bundle1.html).toContain('order:detail:{order_id}');
    expect(bundle1.html).toContain('order.created.v1');
    expect(bundle1.html).toContain('<nav>');
    expect(bundle1.html).toContain('id="sec-adrs"');

    // 资产清单包含视图 SVG 和时序图 SVG
    const assetKeys = Object.keys(bundle1.assets);
    expect(assetKeys.some((k) => k.startsWith('assets/view_l1_system-'))).toBe(true);
    expect(assetKeys.some((k) => k.startsWith('assets/flow-'))).toBe(true);
  });

  it('MCP Server 只读工具：arch_analyze_impact 与 arch_export_rfc 零写盘且在 --readonly 模式下可用', async () => {
    const ws = buildMultiModelWorkspace();
    const host = new InMemoryHost(serializeWorkspace(ws));
    const roServer = new ArchMcpServer(host, { readOnly: true });

    const impactResp = await roServer.handleRequest({
      jsonrpc: '2.0',
      id: 101,
      method: 'tools/call',
      params: {
        name: 'arch_analyze_impact',
        arguments: {
          entityId: 'tbl_orders',
          maxDepth: 3,
          direction: 'both',
          includeMarkdown: true,
        },
      },
    });
    const impactResult = impactResp?.result as McpToolCallResult;
    expect(impactResult.isError).not.toBe(true);
    const impactData = JSON.parse(impactResult.content[0]?.text ?? '{}') as {
      markdown: string;
      riskLevel: string;
    };
    expect(impactData.markdown).toContain('tbl_orders');
    expect(impactData.riskLevel).toBeDefined();

    const rfcResp = await roServer.handleRequest({
      jsonrpc: '2.0',
      id: 102,
      method: 'tools/call',
      params: {
        name: 'arch_export_rfc',
        arguments: {
          theme: 'light',
          svgMode: 'none',
          includeHtml: true,
        },
      },
    });
    const rfcResult = rfcResp?.result as McpToolCallResult;
    expect(rfcResult.isError).not.toBe(true);
    const rfcData = JSON.parse(rfcResult.content[0]?.text ?? '{}') as {
      markdown: string;
      html: string;
      stats: { cacheKeyCount: number; eventSchemaCount: number };
    };
    expect(rfcData.markdown).toContain('order.created.v1');
    expect(rfcData.html).toContain('<!DOCTYPE html>');
    expect(rfcData.stats.cacheKeyCount).toBe(1);
    expect(rfcData.stats.eventSchemaCount).toBe(1);

    // 严格零写盘
    expect(host.writtenPaths).toEqual([]);
  });

  it('CLI 真实子进程 E2E：arch doc 写出完整文档包，arch impact 输出精确影响面报告', () => {
    const cliBundle = path.resolve(process.cwd(), 'dist-cli', 'arch-cli.mjs');
    expect(fs.existsSync(cliBundle)).toBe(true);

    const tempRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'arch-v013-cli-'));
    try {
      const ws = buildMultiModelWorkspace();
      const files = serializeWorkspace(ws);
      const archDir = path.join(tempRepo, '.arch');
      for (const [rel, content] of Object.entries(files)) {
        const out = path.join(archDir, rel);
        fs.mkdirSync(path.dirname(out), { recursive: true });
        fs.writeFileSync(out, content, 'utf8');
      }

      // 1. arch doc --format bundle
      const docOutDir = path.join(tempRepo, 'docs', 'rfc');
      const docRun = spawnSync(
        process.execPath,
        [cliBundle, 'doc', tempRepo, '--format', 'bundle', '--theme', 'light', '-o', docOutDir, '--json'],
        { encoding: 'utf8' },
      );
      expect(docRun.status).toBe(0);
      const docJson = JSON.parse(docRun.stdout) as { ok: boolean; writtenFiles: string[] };
      expect(docJson.ok).toBe(true);
      expect(fs.existsSync(path.join(docOutDir, 'ARCHITECTURE.md'))).toBe(true);
      expect(fs.existsSync(path.join(docOutDir, 'ARCHITECTURE.html'))).toBe(true);
      expect(docJson.writtenFiles.some((f) => f.startsWith('assets/'))).toBe(true);

      // 2. arch impact tbl_orders --format markdown
      const impactRun = spawnSync(
        process.execPath,
        [cliBundle, 'impact', 'tbl_orders', tempRepo, '--depth', '3', '--format', 'markdown'],
        { encoding: 'utf8' },
      );
      expect(impactRun.status).toBe(0);
      expect(impactRun.stdout).toContain('变更影响面分析');
      expect(impactRun.stdout).toContain('evt_order_created');
      expect(impactRun.stdout).toContain('svc_order');

      // 3. arch impact 不存在的实体应返回非零退出码
      const missingRun = spawnSync(
        process.execPath,
        [cliBundle, 'impact', 'nonexistent_entity', tempRepo, '--json'],
        { encoding: 'utf8' },
      );
      expect(missingRun.status).toBe(1);
    } finally {
      fs.rmSync(tempRepo, { recursive: true, force: true });
    }
  });

  it('Store 瞬态约束：开启/调节/关闭 Impact Lens 绝不脏标任何 model 或 view 文件', async () => {
    const store = useWorkspaceStore.getState();
    await store.flushPersistNow();
    const beforeDirty = useWorkspaceStore
      .getState()
      .fileStatuses.filter((f) => f.dirty)
      .map((f) => f.path);

    useWorkspaceStore.getState().setImpactFocus({
      entityId: 'svc_order',
      maxDepth: 3,
      direction: 'both',
    });
    expect(useWorkspaceStore.getState().impactFocus?.entityId).toBe('svc_order');
    expect(useWorkspaceStore.getState().egoFocus).toBeNull();

    useWorkspaceStore.getState().setImpactFocus({
      entityId: 'svc_order',
      maxDepth: 1,
      direction: 'upstream',
    });
    useWorkspaceStore.getState().setImpactFocus(null);

    const afterDirty = useWorkspaceStore
      .getState()
      .fileStatuses.filter((f) => f.dirty)
      .map((f) => f.path);
    expect(afterDirty).toEqual(beforeDirty);
  });
});
