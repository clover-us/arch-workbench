import { describe, expect, it } from 'vitest';
import { computeAutoLayout } from '../core/engine/autoLayout';
import { lintWorkspaceCanvas } from '../core/engine/canvasLint';
import {
  deserializeWorkspaceWithDiagnostics,
  serializeWorkspace,
} from '../core/engine/serializer';
import {
  normalizeCanonicalEntityId,
  scanAssetsToStaging,
} from '../core/engine/staging';
import { checkWorkspaceTextHealth } from '../core/engine/textHealth';
import { ArchMcpServer } from '../core/mcp/archMcpServer';
import type { McpToolCallResult, McpWorkspaceHost } from '../core/mcp/protocol';
import { createSeedWorkspace } from '../core/schema/seedWorkspace';
import type { WorkspaceState } from '../core/schema/types';

class RichInMemoryHost implements McpWorkspaceHost {
  public readonly files: Record<string, string>;
  public readonly repoFiles: Record<string, string>;
  public readonly exportedFiles: Record<string, string | Uint8Array> = {};
  public readonly writtenArchPaths: string[] = [];

  constructor(files: Record<string, string>, repoFiles: Record<string, string> = {}) {
    this.files = { ...files };
    this.repoFiles = { ...repoFiles };
  }

  public async loadWorkspaceFiles(): Promise<{ rootDir: string; files: Record<string, string> }> {
    return { rootDir: '/virtual/.arch', files: { ...this.files } };
  }

  public async writeWorkspaceFileAtomic(relativePath: string, content: string): Promise<void> {
    this.files[relativePath] = content;
    this.writtenArchPaths.push(relativePath);
  }

  public async readRepoFile(repoRelativePath: string): Promise<string | null> {
    return this.repoFiles[repoRelativePath] ?? null;
  }

  public async listRepoFiles(): Promise<string[]> {
    return Object.keys(this.repoFiles).sort();
  }

  public async writeRepoFile(
    repoRelativePath: string,
    content: string | Uint8Array,
  ): Promise<{ relativePath: string; bytes: number }> {
    const clean = repoRelativePath.replace(/\\/g, '/').replace(/^\/+/, '');
    this.exportedFiles[clean] = content;
    const bytes = typeof content === 'string' ? Buffer.byteLength(content, 'utf8') : content.byteLength;
    return { relativePath: clean, bytes };
  }
}

async function callMcpTool(
  server: ArchMcpServer,
  name: string,
  args: Record<string, unknown>,
): Promise<{ isError: boolean; data: Record<string, unknown> }> {
  const resp = await server.handleRequest({
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name, arguments: args },
  });
  const res = resp?.result as McpToolCallResult;
  const text = res.content[0]?.text ?? '{}';
  return {
    isError: res.isError === true,
    data: JSON.parse(text) as Record<string, unknown>,
  };
}

function buildWideSequenceWorkspace(lifelineCount: number): WorkspaceState {
  const ws = createSeedWorkspace();
  ws.model.entities = {};
  ws.model.relations = {};
  ws.model.flows = {};
  ws.views = {};

  for (let i = 1; i <= lifelineCount; i += 1) {
    const id = `svc_step_${i}`;
    ws.model.entities[id] = {
      id,
      kind: 'service',
      name: `Service ${i}`,
      tech: ['Go'],
    };
  }
  const steps = [];
  for (let i = 1; i < lifelineCount; i += 1) {
    const relId = `rel_step_${i}_${i + 1}`;
    ws.model.relations[relId] = {
      id: relId,
      kind: 'sync',
      source: { entityId: `svc_step_${i}` },
      target: { entityId: `svc_step_${i + 1}` },
      protocol: 'gRPC',
      label: `Call ${i + 1}`,
    };
    steps.push({ order: i, relationId: relId });
  }
  ws.model.flows['flow_long_chain'] = {
    id: 'flow_long_chain',
    name: 'Long Chain Flow',
    steps,
  };
  ws.views['view_seq_long'] = {
    schemaVersion: '0.2',
    id: 'view_seq_long',
    name: 'Long Chain Sequence',
    kind: 'flow',
    defaultFlowId: 'flow_long_chain',
    nodes: {},
  };
  ws.config.defaultViewId = 'view_seq_long';
  return ws;
}

describe('v0.24 · MCP Dogfooding 六大工程能力增强回归', () => {
  it('1. arch_export_diagram 支持 flowId 与 outDir 批量落盘，返回紧凑文件清单而非内联大 SVG', async () => {
    const ws = createSeedWorkspace();
    const flowId = Object.keys(ws.model.flows)[0]!;
    const host = new RichInMemoryHost(serializeWorkspace(ws));
    const server = new ArchMcpServer(host);

    // 单 flowId 导出（Mermaid）
    const flowMmd = await callMcpTool(server, 'arch_export_diagram', {
      flowId,
      format: 'mermaid',
    });
    expect(flowMmd.isError).toBe(false);
    expect(flowMmd.data['flowId']).toBe(flowId);
    expect(String(flowMmd.data['code'])).toContain('sequenceDiagram');

    // 批量全量落盘到 outDir，返回紧凑文件清单且默认省略内联 SVG 文本
    const batchOut = await callMcpTool(server, 'arch_export_diagram', {
      all: true,
      format: 'svg',
      theme: 'light',
      outDir: 'docs/arch/assets',
    });
    expect(batchOut.isError).toBe(false);
    expect(batchOut.data['outDir']).toBe('docs/arch/assets');
    const files = batchOut.data['files'] as Array<Record<string, unknown>>;
    expect(files.length).toBeGreaterThanOrEqual(
      Object.keys(ws.views).length + Object.keys(ws.model.flows).length,
    );
    expect(files.every((f) => f['svg'] === undefined && typeof f['filePath'] === 'string')).toBe(
      true,
    );
    expect(host.exportedFiles[`docs/arch/assets/flow-${flowId}-light.svg`]).toBeDefined();
    expect(String(host.exportedFiles[`docs/arch/assets/flow-${flowId}-light.svg`])).toContain(
      '<svg',
    );
  });

  it('2. arch_export_rfc 资产自洽：未落盘时返回 missingAssets[]，指定 outDir 时一键写齐文档与全部 SVG 资产', async () => {
    const ws = createSeedWorkspace();
    const host = new RichInMemoryHost(serializeWorkspace(ws));
    const server = new ArchMcpServer(host);

    // 默认 files 模式且未落盘 -> 返回完整 missingAssets[]，每项携带可直接执行的 arch_export_diagram 参数
    const preview = await callMcpTool(server, 'arch_export_rfc', {
      theme: 'light',
      svgMode: 'files',
    });
    expect(preview.isError).toBe(false);
    const missing = preview.data['missingAssets'] as Array<Record<string, unknown>>;
    expect(missing.length).toBeGreaterThan(0);
    expect(missing.some((m) => m['sourceKind'] === 'flow')).toBe(true);

    // 指定 flowAssetNaming: 'seq_view' + svgMode: 'mermaid'
    const mermaidRfc = await callMcpTool(server, 'arch_export_rfc', {
      svgMode: 'mermaid',
      flowAssetNaming: 'seq_view',
    });
    expect(mermaidRfc.isError).toBe(false);
    expect((mermaidRfc.data['missingAssets'] as unknown[]).length).toBe(0);
    expect(String(mermaidRfc.data['markdown'])).toContain('```mermaid');

    // 指定 outDir 整包落盘 -> missingAssets 清零，所有引用资产全部落地
    const written = await callMcpTool(server, 'arch_export_rfc', {
      theme: 'light',
      svgMode: 'files',
      outDir: 'docs/rfc',
      includeHtml: true,
    });
    expect(written.isError).toBe(false);
    expect((written.data['missingAssets'] as unknown[]).length).toBe(0);
    expect(written.data['markdown']).toBeUndefined();
    expect(host.exportedFiles['docs/rfc/ARCHITECTURE.md']).toBeDefined();
    expect(host.exportedFiles['docs/rfc/ARCHITECTURE.html']).toBeDefined();
    const flowId = Object.keys(ws.model.flows)[0]!;
    expect(host.exportedFiles[`docs/rfc/assets/flow-${flowId}-light.svg`]).toBeDefined();
  });

  it('3. arch_validate_and_drift 与 textHealth 检查 UTF-8 BOM、U+FFFD、NUL、双重编码与单行超长', async () => {
    const ws = createSeedWorkspace();
    const rawFiles = serializeWorkspace(ws);
    const longText = 'x'.repeat(540);
    rawFiles['model/entities.yaml'] =
      `\uFEFF${rawFiles['model/entities.yaml']}\n# garbled \uFFFD \u0000 Ã© ${longText}\n`;

    const health = checkWorkspaceTextHealth(rawFiles, { maxLineLength: 500 });
    const codes = new Set(health.issues.map((i) => i.code));
    expect(health.ok).toBe(false);
    expect(codes.has('W_TEXT_BOM')).toBe(true);
    expect(codes.has('W_TEXT_REPLACEMENT_CHAR')).toBe(true);
    expect(codes.has('W_TEXT_NULL_BYTE')).toBe(true);
    expect(codes.has('W_TEXT_DOUBLE_ENCODING')).toBe(true);
    expect(codes.has('W_TEXT_LONG_LINE')).toBe(true);

    const host = new RichInMemoryHost(rawFiles);
    const server = new ArchMcpServer(host);
    const res = await callMcpTool(server, 'arch_validate_and_drift', { maxLineLength: 500 });
    expect(res.isError).toBe(false);
    const textHealth = res.data['textHealth'] as { ok: boolean; issueCount: number };
    expect(textHealth.ok).toBe(false);
    expect(textHealth.issueCount).toBeGreaterThanOrEqual(5);
  });

  it('4. arch_upsert_entity 支持 specRemovals、null 清除与 replace (PUT) 语义，并拦截 cand_ent_* 机械 ID', async () => {
    const ws = createSeedWorkspace();
    const host = new RichInMemoryHost(serializeWorkspace(ws));
    const server = new ArchMcpServer(host);

    // 1. 拦截机械 cand_ent_* ID
    const badIdRes = await callMcpTool(server, 'arch_upsert_entity', {
      id: 'cand_ent_cache_redis',
      kind: 'cache',
      name: 'Redis',
    });
    expect(badIdRes.isError).toBe(true);
    expect(String(badIdRes.data['error'])).toContain('cache_redis');

    // 2. 先写入带 sla / tier / runtime 的服务
    const createRes = await callMcpTool(server, 'arch_upsert_entity', {
      id: 'svc_billing',
      kind: 'service',
      name: 'Billing Service',
      summary: 'Old summary',
      tech: ['Go'],
      spec: { runtime: 'Go 1.23', tier: 'P0', sla: '99.99%', owner: 'team-pay' },
    });
    expect(createRes.isError).toBe(false);

    // 3. 使用 specRemovals + null 删除 sla 与 tier
    const removeRes = await callMcpTool(server, 'arch_upsert_entity', {
      id: 'svc_billing',
      kind: 'service',
      name: 'Billing Service',
      specRemovals: ['sla'],
      spec: { tier: null },
    });
    expect(removeRes.isError).toBe(false);
    const afterRemove = deserializeWorkspaceWithDiagnostics(host.files).workspace.model.entities[
      'svc_billing'
    ];
    expect(afterRemove?.kind).toBe('service');
    if (afterRemove?.kind === 'service') {
      expect(afterRemove.spec?.sla).toBeUndefined();
      expect(afterRemove.spec?.tier).toBeUndefined();
      expect(afterRemove.spec?.runtime).toBe('Go 1.23');
      expect(afterRemove.spec?.owner).toBe('team-pay');
    }

    // 4. 使用 replace: true (PUT 语义) 完整覆盖，省略的 summary/tech/spec 字段自动清空
    const putRes = await callMcpTool(server, 'arch_upsert_entity', {
      id: 'svc_billing',
      kind: 'service',
      name: 'Billing V2',
      replace: true,
      spec: { runtime: 'Rust' },
    });
    expect(putRes.isError).toBe(false);
    const afterPut = deserializeWorkspaceWithDiagnostics(host.files).workspace.model.entities[
      'svc_billing'
    ];
    expect(afterPut?.name).toBe('Billing V2');
    expect(afterPut?.summary).toBeUndefined();
    expect(afterPut?.tech).toBeUndefined();
    if (afterPut?.kind === 'service') {
      expect(afterPut.spec).toEqual({ runtime: 'Rust' });
    }
  });

  it('5. 布局能力：ER cluster 策略按簇排版、seq 超 8 生命线 compact 自动 REF 折叠、以及阈值可配置', async () => {
    // 5a. ER cluster 策略
    const ws = createSeedWorkspace();
    const erView = Object.values(ws.views).find((v) => v.kind === 'er')!;
    const erCluster = computeAutoLayout(ws.model, erView, {
      strategy: 'cluster',
      populateMissing: true,
    });
    expect(erCluster.clusterCount).toBeGreaterThanOrEqual(1);
    const erLint = lintWorkspaceCanvas({
      ...ws,
      views: { ...ws.views, [erView.id]: erCluster.view },
    }, { viewId: erView.id });
    expect(erLint.views[0]?.overlapCount).toBe(0);

    // 5b. 10 生命线时序视图：默认触发 W_CANVAS_SEQ_TOO_WIDE，可配置阈值消除，或 compact 自动 REF 折叠消除
    const wideWs = buildWideSequenceWorkspace(10);
    const defaultLint = lintWorkspaceCanvas(wideWs, { viewId: 'view_seq_long' });
    expect(defaultLint.warnings.some((w) => w.code === 'W_CANVAS_SEQ_TOO_WIDE')).toBe(true);

    // 通过 preferences 配置更高阈值，序列化幂等且 lint 清零
    wideWs.config.preferences.maxSeqLifelines = 12;
    wideWs.config.preferences.maxSeqWidth = 4000;
    const roundTripped = deserializeWorkspaceWithDiagnostics(serializeWorkspace(wideWs)).workspace;
    expect(roundTripped.config.preferences.maxSeqLifelines).toBe(12);
    expect(roundTripped.config.preferences.maxSeqWidth).toBe(4000);
    const customThresholdLint = lintWorkspaceCanvas(roundTripped, { viewId: 'view_seq_long' });
    expect(customThresholdLint.warnings.some((w) => w.code === 'W_CANVAS_SEQ_TOO_WIDE')).toBe(false);

    // 通过 MCP arch_auto_layout(strategy: 'compact') 在默认 8 条阈值下自动折叠尾部生命线为 REF
    const wideHost = new RichInMemoryHost(serializeWorkspace(buildWideSequenceWorkspace(10)));
    const wideServer = new ArchMcpServer(wideHost);
    const foldedRes = await callMcpTool(wideServer, 'arch_auto_layout', {
      viewId: 'view_seq_long',
      strategy: 'compact',
      maxSeqLifelines: 8,
    });
    expect(foldedRes.isError).toBe(false);
    // 严格 Model/View 隔离：仅写入 views/*.view.yaml
    expect(wideHost.writtenArchPaths.every((p) => p.startsWith('views/'))).toBe(true);
    const postLint = await callMcpTool(wideServer, 'arch_lint_canvas', {
      viewId: 'view_seq_long',
      maxSeqLifelines: 8,
    });
    const postViews = postLint.data['views'] as Array<{
      sequenceMetrics?: { lifelineCount: number };
      warnings: Array<{ code: string }>;
    }>;
    expect(postViews[0]?.sequenceMetrics?.lifelineCount).toBeLessThanOrEqual(8);
    expect(postViews[0]?.warnings.some((w) => w.code === 'W_CANVAS_SEQ_TOO_WIDE')).toBe(false);
  });

  it('6. scan_repo 候选 ID 规范化去重前缀，并产出精准的 tableCoverage 表覆盖率报告', async () => {
    expect(normalizeCanonicalEntityId('cache', 'cache-redis')).toBe('cache_redis');
    expect(normalizeCanonicalEntityId('cache', 'cand_ent_cache_redis')).toBe('cache_redis');
    expect(normalizeCanonicalEntityId('table', 'tbl_users')).toBe('tbl_users');
    expect(normalizeCanonicalEntityId('database', 'db_main')).toBe('db_main');
    expect(normalizeCanonicalEntityId('service', 'svc-order')).toBe('svc_order');

    const ws = createSeedWorkspace();
    // 模型已有 tbl_orders (name: orders)，DDL 包含 orders（已建模）和 shipments（未建模）
    const ddl = [
      'CREATE TABLE orders (id uuid PRIMARY KEY, total_cents bigint NOT NULL);',
      'CREATE TABLE shipments (id uuid PRIMARY KEY, order_id uuid REFERENCES orders(id));',
    ].join('\n');
    const compose = [
      'services:',
      '  cache-redis:',
      '    image: redis:7',
    ].join('\n');

    const scan = scanAssetsToStaging(ws, [
      { filePath: 'db/schema.sql', kind: 'sql_ddl', content: ddl },
      { filePath: 'docker-compose.yml', kind: 'docker_compose', content: compose },
    ]);

    expect(scan.tableCoverage.discoveredTableCount).toBe(2);
    expect(scan.tableCoverage.modeledTableCount).toBe(1);
    expect(scan.tableCoverage.coveragePercent).toBe(50);
    expect(scan.tableCoverage.coveredTables.map((t) => t.tableName)).toEqual(['orders']);
    expect(scan.tableCoverage.missingTables[0]?.tableName).toBe('shipments');
    expect(scan.tableCoverage.missingTables[0]?.canonicalId).toBe('tbl_shipments');

    const shipmentCand = scan.staging.candidates.find((c) => c.entity?.id === 'tbl_shipments');
    expect(shipmentCand?.canonicalId).toBe('tbl_shipments');

    const host = new RichInMemoryHost(serializeWorkspace(ws), {
      'db/schema.sql': ddl,
      'docker-compose.yml': compose,
    });
    const server = new ArchMcpServer(host);
    const mcpScan = await callMcpTool(server, 'arch_scan_repo', { summaryOnly: true });
    expect(mcpScan.isError).toBe(false);
    const cov = mcpScan.data['tableCoverage'] as {
      discoveredTableCount: number;
      modeledTableCount: number;
      coveragePercent: number;
    };
    expect(cov.discoveredTableCount).toBe(2);
    expect(cov.modeledTableCount).toBe(1);
    expect(cov.coveragePercent).toBe(50);
  });
});
