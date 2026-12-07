import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  computeAutoLayout,
  computeSmartAutoLayout,
  optimizeSequenceLifelineOrder,
} from '../core/engine/autoLayout';
import { lintViewCanvas } from '../core/engine/canvasLint';
import {
  buildPrArchitectureReport,
  formatPrArchitectureReportMarkdown,
  PR_GATE_COMMENT_MARKER,
} from '../core/engine/prReport';
import { serializeWorkspace } from '../core/engine/serializer';
import { ArchMcpServer } from '../core/mcp/archMcpServer';
import type { McpWorkspaceHost } from '../core/mcp/protocol';
import { SUPPORTED_SCHEMA_VERSION } from '../core/schema/constants';
import { createSeedWorkspace } from '../core/schema/seedWorkspace';
import type { WorkspaceState } from '../core/schema/types';
import { getCachedViewCanvasLint } from '../utils/canvasLintCache';

const REPO_ROOT = path.resolve(process.cwd());
const CLI_BUNDLE = path.join(REPO_ROOT, 'dist-cli', 'arch-cli.mjs');

function buildFragmentedSequenceWorkspace(): WorkspaceState {
  const ws = createSeedWorkspace();
  ws.model.entities = {
    ext_shopper: { id: 'ext_shopper', kind: 'external', name: 'Shopper' },
    dom_web: { id: 'dom_web', kind: 'domain', name: 'Storefront Domain' },
    dom_order: { id: 'dom_order', kind: 'domain', name: 'Order Domain' },
    svc_frontend: {
      id: 'svc_frontend',
      kind: 'service',
      name: 'Frontend',
      parentId: 'dom_web',
    },
    svc_cart: {
      id: 'svc_cart',
      kind: 'service',
      name: 'Cart Service',
      parentId: 'dom_web',
    },
    svc_checkout: {
      id: 'svc_checkout',
      kind: 'service',
      name: 'Checkout Service',
      parentId: 'dom_order',
    },
    db_orders: {
      id: 'db_orders',
      kind: 'database',
      name: 'Orders DB',
      parentId: 'dom_order',
    },
  };
  ws.model.relations = {
    rel_shop_fe: {
      id: 'rel_shop_fe',
      kind: 'sync',
      source: { entityId: 'ext_shopper' },
      target: { entityId: 'svc_frontend' },
      protocol: 'HTTPS',
      label: 'Place Order',
    },
    rel_fe_chk: {
      id: 'rel_fe_chk',
      kind: 'sync',
      source: { entityId: 'svc_frontend' },
      target: { entityId: 'svc_checkout' },
      protocol: 'gRPC',
      label: 'Checkout',
    },
    rel_chk_cart: {
      id: 'rel_chk_cart',
      kind: 'sync',
      source: { entityId: 'svc_checkout' },
      target: { entityId: 'svc_cart' },
      protocol: 'gRPC',
      label: 'GetCart',
    },
    rel_chk_db: {
      id: 'rel_chk_db',
      kind: 'data_rw',
      source: { entityId: 'svc_checkout' },
      target: { entityId: 'db_orders' },
      protocol: 'SQL',
      label: 'SaveOrder',
    },
  };
  ws.model.flows = {
    flow_checkout: {
      id: 'flow_checkout',
      name: 'Checkout Flow',
      criticality: 'P0',
      entryPoint: { entityId: 'svc_frontend' },
      steps: [
        { order: 1, relationId: 'rel_shop_fe' },
        { order: 2, relationId: 'rel_fe_chk' },
        { order: 3, relationId: 'rel_chk_cart' },
        { order: 4, relationId: 'rel_chk_db' },
      ],
    },
  };
  ws.views = {
    view_l1: {
      schemaVersion: SUPPORTED_SCHEMA_VERSION,
      id: 'view_l1',
      name: 'L1 Context',
      kind: 'architecture',
      nodes: {
        ext_shopper: { x: 80, y: 120 },
        dom_web: { x: 360, y: 120 },
        dom_order: { x: 640, y: 120 },
      },
    },
    view_seq_checkout: {
      schemaVersion: SUPPORTED_SCHEMA_VERSION,
      id: 'view_seq_checkout',
      name: 'Checkout Sequence',
      kind: 'flow',
      defaultFlowId: 'flow_checkout',
      // 故意倒置起始调用并把 dom_web (svc_frontend / svc_cart) 拆成两段
      lifelineOrder: ['svc_frontend', 'ext_shopper', 'svc_checkout', 'svc_cart', 'db_orders'],
      nodes: {},
    },
  };
  return ws;
}

function createInMemoryMcpHost(initialFiles: Record<string, string>): {
  host: McpWorkspaceHost;
  files: Record<string, string>;
} {
  const files: Record<string, string> = { ...initialFiles };
  const host: McpWorkspaceHost = {
    loadWorkspaceFiles: async () => ({ rootDir: '/mock/repo', files: { ...files } }),
    writeWorkspaceFileAtomic: async (relPath, content) => {
      files[relPath] = content;
    },
    deleteWorkspaceFile: async (relPath) => {
      delete files[relPath];
    },
  };
  return { host, files };
}

function writeWorkspaceToTempDir(prefix: string, files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const archDir = path.join(dir, '.arch');
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(archDir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, 'utf8');
  }
  return dir;
}

describe('v0.21 · Sequence Lifeline Auto-Layout, Drawer Lint Cache & PR Architecture Gate', () => {
  it('optimizeSequenceLifelineOrder & computeAutoLayout/computeSmartAutoLayout 消除时序图碎片域与起始倒序且幂等', () => {
    const ws = buildFragmentedSequenceWorkspace();
    const seqView = ws.views['view_seq_checkout']!;

    const beforeLint = lintViewCanvas(ws.model, seqView);
    expect(beforeLint.warnings.map((w) => w.code)).toContain('W_CANVAS_SEQ_FRAGMENTED_DOMAIN_LANE');
    expect(beforeLint.warnings.map((w) => w.code)).toContain('W_CANVAS_SEQ_BACKWARD_FLOW');
    expect(beforeLint.sequenceMetrics?.fragmentedDomains.length).toBeGreaterThan(0);

    const opt = optimizeSequenceLifelineOrder(ws.model, ws.model.flows['flow_checkout']!);
    // 入口首调方 ext_shopper 必须位于 svc_frontend 左侧
    expect(opt.lifelineOrder.indexOf('ext_shopper')).toBeLessThan(
      opt.lifelineOrder.indexOf('svc_frontend'),
    );
    // 同域 dom_web 的 svc_frontend 与 svc_cart 必须连续相邻
    expect(
      Math.abs(opt.lifelineOrder.indexOf('svc_frontend') - opt.lifelineOrder.indexOf('svc_cart')),
    ).toBe(1);
    // 同域 dom_order 的 svc_checkout 与 db_orders 必须连续相邻，且存储节点位于服务右侧
    expect(
      Math.abs(opt.lifelineOrder.indexOf('svc_checkout') - opt.lifelineOrder.indexOf('db_orders')),
    ).toBe(1);
    expect(opt.lifelineOrder.indexOf('svc_checkout')).toBeLessThan(
      opt.lifelineOrder.indexOf('db_orders'),
    );

    const laidOut = computeAutoLayout(ws.model, seqView);
    expect(laidOut.movedCount).toBeGreaterThan(0);
    expect(laidOut.view.lifelineOrder).toEqual(opt.lifelineOrder);

    const afterLint = lintViewCanvas(ws.model, laidOut.view);
    expect(afterLint.warnings.map((w) => w.code)).not.toContain('W_CANVAS_SEQ_FRAGMENTED_DOMAIN_LANE');
    expect(afterLint.warnings.map((w) => w.code)).not.toContain('W_CANVAS_SEQ_BACKWARD_FLOW');
    expect(afterLint.sequenceMetrics?.fragmentedDomains).toHaveLength(0);

    // 二次重排应幂等（movedCount === 0），且 computeSmartAutoLayout 结果一致
    const second = computeSmartAutoLayout(ws.model, laidOut.view);
    expect(second.movedCount).toBe(0);
    expect(second.view.lifelineOrder).toEqual(opt.lifelineOrder);
  });

  it('MCP arch_auto_layout 支持 kind="flow" 时序图并严格保持 Model/View 隔离', async () => {
    const ws = buildFragmentedSequenceWorkspace();
    const { host } = createInMemoryMcpHost(serializeWorkspace(ws));
    const server = new ArchMcpServer(host, { readOnly: false });

    const res = await server.handleRequest({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: {
        name: 'arch_auto_layout',
        arguments: { viewId: 'view_seq_checkout' },
      },
    });
    expect(res).not.toBeNull();
    const payload = JSON.parse(
      ((res!.result as { content: Array<{ text: string }> }).content[0]?.text) ?? '{}',
    ) as {
      ok: boolean;
      writtenFiles: string[];
      views: Array<{
        viewId: string;
        viewKind: string;
        movedCount: number;
        beforeWarnings: number;
        afterWarnings: number;
        beforeFragmentedDomains?: number;
        afterFragmentedDomains?: number;
        lifelineOrder?: string[];
      }>;
    };

    expect(payload.ok).toBe(true);
    expect(payload.writtenFiles).toEqual(['views/view_seq_checkout.view.yaml']);
    expect(payload.writtenFiles.every((f) => f.startsWith('views/'))).toBe(true);
    expect(payload.views[0]?.viewKind).toBe('flow');
    expect(payload.views[0]?.movedCount).toBeGreaterThan(0);
    expect(payload.views[0]?.beforeFragmentedDomains).toBeGreaterThan(0);
    expect(payload.views[0]?.afterFragmentedDomains).toBe(0);
    expect(payload.views[0]?.afterWarnings).toBe(0);
    expect(payload.views[0]?.lifelineOrder?.[0]).toBe('ext_shopper');
  });

  it('getCachedViewCanvasLint 对 kind="flow" 时序视图返回真实 sequenceMetrics 且引用缓存命中', () => {
    const ws = buildFragmentedSequenceWorkspace();
    const seqView = ws.views['view_seq_checkout']!;

    const first = getCachedViewCanvasLint(ws.model, seqView);
    const second = getCachedViewCanvasLint(ws.model, seqView);

    expect(first).not.toBeNull();
    expect(first).toBe(second);
    expect(first?.sequenceMetrics?.flowId).toBe('flow_checkout');
    expect(first?.warnings.some((w) => w.code === 'W_CANVAS_SEQ_FRAGMENTED_DOMAIN_LANE')).toBe(true);
  });

  it('buildPrArchitectureReport 与 formatPrArchitectureReportMarkdown 聚合校验、规则、画布、Diff 与 Blast Radius', () => {
    const baseWs = buildFragmentedSequenceWorkspace();
    const headWs = structuredClone(baseWs);
    // 修改核心服务摘要以触发 Semantic Diff + Blast Radius，并添加一条 error 级治理规则
    headWs.model.entities['svc_checkout']!.summary = 'Orchestrates checkout and payment capture';
    headWs.rules = [
      {
        id: 'rule_require_owner',
        name: 'Checkout service requires owner',
        severity: 'error',
        kind: 'require_fields',
        target: { ids: ['svc_checkout'] },
        requiredFields: ['spec.owner'],
      },
    ];

    const report = buildPrArchitectureReport(headWs, baseWs, {
      baseLabel: 'origin/main',
      includeCanvasLint: true,
      depth: 'standard',
    });

    expect(report.passed).toBe(false);
    expect(report.fitness?.errorCount).toBe(1);
    expect(report.canvasLint?.totalWarnings).toBeGreaterThan(0);
    expect(report.diff.hasChanges).toBe(true);
    expect(report.changedEntityImpacts.some((i) => i.entityId === 'svc_checkout')).toBe(true);
    expect(report.changedEntityImpacts[0]?.p0FlowCount).toBeGreaterThanOrEqual(1);

    const md = formatPrArchitectureReportMarkdown(report);
    expect(md.startsWith(PR_GATE_COMMENT_MARKER)).toBe(true);
    expect(md).toContain('ArchWeft Architecture PR Gate — FAILED');
    expect(md).toContain('Blast Radius (Top Changed Entities)');
    expect(md).toContain('`svc_checkout`');
    expect(md).toContain('`rule_require_owner`');
    expect(md).toContain('W_CANVAS_SEQ_FRAGMENTED_DOMAIN_LANE');
    expect(md).toContain('Semantic Architecture Diff Details');
  });

  it('CLI `arch pr-report` E2E：正确产出 Sticky Markdown 文件并在门禁失败时返回退出码 1', () => {
    expect(fs.existsSync(CLI_BUNDLE)).toBe(true);

    const baseWs = buildFragmentedSequenceWorkspace();
    // 把 base 的时序视图先排好，保证 head 干净时能 PASS
    baseWs.views['view_seq_checkout'] = computeAutoLayout(
      baseWs.model,
      baseWs.views['view_seq_checkout']!,
    ).view;

    const headPassWs = structuredClone(baseWs);
    headPassWs.model.entities['svc_checkout']!.summary = 'Updated checkout summary';

    const baseDir = writeWorkspaceToTempDir('arch-pr-base-', serializeWorkspace(baseWs));
    const headDir = writeWorkspaceToTempDir('arch-pr-head-', serializeWorkspace(headPassWs));
    const reportOut = path.join(headDir, 'pr-report.md');

    try {
      const passRes = spawnSync(
        process.execPath,
        [
          CLI_BUNDLE,
          'pr-report',
          headDir,
          '--base-dir',
          baseDir,
          '--canvas-lint',
          '--out',
          reportOut,
        ],
        { encoding: 'utf8', timeout: 45_000 },
      );
      expect(passRes.status).toBe(0);
      expect(fs.existsSync(reportOut)).toBe(true);
      const passMd = fs.readFileSync(reportOut, 'utf8');
      expect(passMd).toContain(PR_GATE_COMMENT_MARKER);
      expect(passMd).toContain('PASSED');
      expect(passMd).toContain('`svc_checkout`');

      // 注入一条 error 规则后应返回退出码 1，但仍将失败报告写入 --out 文件供 CI 发评论
      const headFailWs = structuredClone(headPassWs);
      headFailWs.rules = [
        {
          id: 'rule_must_have_owner',
          name: 'Services must declare owner',
          severity: 'error',
          kind: 'require_fields',
          target: { ids: ['svc_checkout'] },
          requiredFields: ['spec.owner'],
        },
      ];
      const failDir = writeWorkspaceToTempDir('arch-pr-fail-', serializeWorkspace(headFailWs));
      const failOut = path.join(failDir, 'pr-fail.md');
      try {
        const failRes = spawnSync(
          process.execPath,
          [
            CLI_BUNDLE,
            'pr-report',
            failDir,
            '--base-dir',
            baseDir,
            '--out',
            failOut,
          ],
          { encoding: 'utf8', timeout: 45_000 },
        );
        expect(failRes.status).toBe(1);
        expect(fs.existsSync(failOut)).toBe(true);
        const failMd = fs.readFileSync(failOut, 'utf8');
        expect(failMd).toContain(PR_GATE_COMMENT_MARKER);
        expect(failMd).toContain('FAILED');
        expect(failMd).toContain('rule_must_have_owner');
      } finally {
        fs.rmSync(failDir, { recursive: true, force: true });
      }
    } finally {
      fs.rmSync(baseDir, { recursive: true, force: true });
      fs.rmSync(headDir, { recursive: true, force: true });
    }
  });
});
