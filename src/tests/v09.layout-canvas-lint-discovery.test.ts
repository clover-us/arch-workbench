import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { computeAutoLayout } from '../core/engine/autoLayout';
import { lintViewCanvas, lintWorkspaceCanvas } from '../core/engine/canvasLint';
import { serializeWorkspace } from '../core/engine/serializer';
import { ArchMcpServer } from '../core/mcp/archMcpServer';
import type { McpWorkspaceHost } from '../core/mcp/protocol';
import { createSeedWorkspace } from '../core/schema/seedWorkspace';
import type { SemanticModel, ViewDocument, WorkspaceState } from '../core/schema/types';
import { discoverArchWorkspaces, resolveArchWorkspace } from '../mcp/nodeHost';

function createMemMcpHost(ws: WorkspaceState): {
  host: McpWorkspaceHost;
  files: Record<string, string>;
  writtenPaths: string[];
} {
  const files = { ...serializeWorkspace(ws) };
  const writtenPaths: string[] = [];
  const host: McpWorkspaceHost = {
    async loadWorkspaceFiles() {
      return { rootDir: '/mem/.arch', files: { ...files } };
    },
    async writeWorkspaceFileAtomic(relPath, content) {
      writtenPaths.push(relPath);
      files[relPath] = content;
    },
  };
  return { host, files, writtenPaths };
}

async function callMcpTool(
  server: ArchMcpServer,
  name: string,
  args: Record<string, unknown>,
): Promise<{ isError: boolean; payload: Record<string, unknown> }> {
  const resp = await server.handleRequest({
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name, arguments: args },
  });
  const result = resp?.result as
    | { isError?: boolean; content?: Array<{ text?: string }> }
    | undefined;
  const text = result?.content?.[0]?.text ?? '{}';
  return {
    isError: result?.isError === true,
    payload: JSON.parse(text) as Record<string, unknown>,
  };
}

describe('v0.9.0 · 纯 TS 自动分层排版、渲染前画布可读性 Lint 与多工作区发现', () => {
  it('lintViewCanvas 精准检出节点重叠、边穿卡、标签重叠与离群越界四类 Soft Warning', () => {
    const model: SemanticModel = {
      schemaVersion: '0.2',
      entities: {
        gw_front: { id: 'gw_front', kind: 'gateway', name: 'Frontend Gateway' },
        svc_blocker: { id: 'svc_blocker', kind: 'service', name: 'Blocker Service' },
        svc_back: { id: 'svc_back', kind: 'service', name: 'Backend Service' },
        svc_overlap: { id: 'svc_overlap', kind: 'service', name: 'Overlapping Service' },
        svc_far: { id: 'svc_far', kind: 'service', name: 'Far Outlier Service' },
      },
      relations: {
        rel_cross: {
          id: 'rel_cross',
          kind: 'sync',
          source: { entityId: 'gw_front' },
          target: { entityId: 'svc_back' },
          protocol: 'gRPC',
          label: 'Call Backend',
        },
      },
      flows: {},
    };

    const messyView: ViewDocument = {
      schemaVersion: '0.2',
      id: 'view_messy',
      name: 'Messy View',
      kind: 'architecture',
      nodes: {
        gw_front: { x: 80, y: 200 },
        svc_blocker: { x: 380, y: 200 },
        svc_overlap: { x: 400, y: 210 }, // 与 svc_blocker 重叠
        svc_back: { x: 720, y: 200 },
        svc_far: { x: 9500, y: 9500 }, // 严重离群
      },
      edges: {
        // 手工拐点强行穿过 svc_blocker 中心
        rel_cross: {
          waypoints: [{ x: 480, y: 240 }],
        },
      },
    };

    const lint = lintViewCanvas(model, messyView, { lod: 'standard' });
    const codes = lint.warnings.map((w) => w.code);
    expect(lint.overlapCount).toBeGreaterThanOrEqual(1);
    expect(lint.cardPenetrationCount).toBeGreaterThanOrEqual(1);
    expect(lint.outlierCount).toBeGreaterThanOrEqual(1);
    expect(codes).toContain('W_CANVAS_NODE_OVERLAP');
    expect(codes).toContain('W_CANVAS_EDGE_CROSSES_CARD');
    expect(codes).toContain('W_CANVAS_NODE_OUTLIER');
  });

  it('computeAutoLayout 确定性消除全堆叠图的卡片重叠与边穿卡，支持 LR / TB、populateMissing 与 keepPinned', () => {
    const ws = createSeedWorkspace();
    const l1 = ws.views['view_l1_system']!;

    // 故意把全部节点叠在同一点 (100, 100)
    const stacked: ViewDocument = {
      ...l1,
      nodes: Object.fromEntries(
        Object.keys(l1.nodes).map((id) => [id, { x: 100, y: 100 }]),
      ),
    };
    const before = lintViewCanvas(ws.model, stacked, { lod: 'standard' });
    expect(before.overlapCount).toBeGreaterThan(0);

    // 1. LR 自动排版
    const lr1 = computeAutoLayout(ws.model, stacked, { direction: 'LR', lod: 'standard' });
    const lr2 = computeAutoLayout(ws.model, stacked, { direction: 'LR', lod: 'standard' });
    // 确定性保证：同输入两次排版坐标字节级一致
    expect(lr1.view.nodes).toEqual(lr2.view.nodes);
    expect(lr1.layerCount).toBeGreaterThanOrEqual(2);

    const afterLr = lintViewCanvas(ws.model, lr1.view, { lod: 'standard' });
    expect(afterLr.overlapCount).toBe(0);
    expect(afterLr.cardPenetrationCount).toBe(0);
    expect(afterLr.outlierCount).toBe(0);

    // 2. TB 垂直排版同样零重叠
    const tb = computeAutoLayout(ws.model, stacked, { direction: 'TB', lod: 'standard' });
    const afterTb = lintViewCanvas(ws.model, tb.view, { lod: 'standard' });
    expect(afterTb.overlapCount).toBe(0);
    expect(afterTb.cardPenetrationCount).toBe(0);

    // 3. keepPinned: true 严格保留已锁定节点坐标
    const pinnedView: ViewDocument = {
      ...stacked,
      nodes: {
        ...stacked.nodes,
        gw_api: { x: 60, y: 360, pinned: true },
      },
    };
    const withPinned = computeAutoLayout(ws.model, pinnedView, {
      direction: 'LR',
      keepPinned: true,
    });
    expect(withPinned.view.nodes['gw_api']?.x).toBe(60);
    expect(withPinned.view.nodes['gw_api']?.y).toBe(360);
    expect(lintViewCanvas(ws.model, withPinned.view).overlapCount).toBe(0);

    // 4. ER 视图按 detail 真实表高排布零重叠
    const erView = ws.views['view_er_order_db']!;
    const stackedEr: ViewDocument = {
      ...erView,
      nodes: Object.fromEntries(Object.keys(erView.nodes).map((id) => [id, { x: 80, y: 80 }])),
    };
    const laidEr = computeAutoLayout(ws.model, stackedEr, { direction: 'LR', lod: 'detail' });
    expect(lintViewCanvas(ws.model, laidEr.view, { lod: 'detail' }).overlapCount).toBe(0);
  });

  it('MCP arch_lint_canvas 与 arch_auto_layout 严格遵守 Model/View 隔离（仅写 views/*.view.yaml）', async () => {
    const ws = createSeedWorkspace();
    const l1 = ws.views['view_l1_system']!;
    // 故意制造重叠
    for (const id of Object.keys(l1.nodes)) {
      l1.nodes[id] = { x: 120, y: 120 };
    }

    const { host, writtenPaths } = createMemMcpHost(ws);
    const server = new ArchMcpServer(host);

    const beforeLint = await callMcpTool(server, 'arch_lint_canvas', {
      viewId: 'view_l1_system',
    });
    expect(beforeLint.isError).toBe(false);
    expect(Number(beforeLint.payload['totalWarnings'])).toBeGreaterThan(0);

    const layoutRes = await callMcpTool(server, 'arch_auto_layout', {
      viewId: 'view_l1_system',
      direction: 'LR',
    });
    expect(layoutRes.isError).toBe(false);
    expect(writtenPaths.length).toBeGreaterThan(0);
    // 严禁脏标任何 model/*.yaml
    expect(writtenPaths.every((p) => p.startsWith('views/'))).toBe(true);

    const afterLint = await callMcpTool(server, 'arch_lint_canvas', {
      viewId: 'view_l1_system',
    });
    const afterViews = afterLint.payload['views'] as Array<{ overlapCount: number; cardPenetrationCount: number }>;
    expect(afterViews[0]?.overlapCount).toBe(0);
    expect(afterViews[0]?.cardPenetrationCount).toBe(0);
  });

  it('多工作区自动发现（discoverArchWorkspaces / resolveArchWorkspace / CLI workspaces & layout）', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'arch-v09-multi-'));
    try {
      const wsA = createSeedWorkspace();
      wsA.config.name = 'Bank of Anthos';
      // 故意弄乱 wsA 坐标，测试 CLI `arch validate --canvas-lint` 与 `arch layout`
      const l1 = wsA.views['view_l1_system']!;
      for (const id of Object.keys(l1.nodes)) {
        l1.nodes[id] = { x: 100, y: 100 };
      }

      const wsB = createSeedWorkspace();
      wsB.config.name = 'Online Boutique';

      const dirA = path.join(tmpRoot, 'examples', 'bank-of-anthos');
      const dirB = path.join(tmpRoot, 'examples', 'online-boutique');
      for (const [dir, ws] of [
        [dirA, wsA],
        [dirB, wsB],
      ] as const) {
        const files = serializeWorkspace(ws);
        for (const [rel, content] of Object.entries(files)) {
          const full = path.join(dir, '.arch', rel);
          fs.mkdirSync(path.dirname(full), { recursive: true });
          fs.writeFileSync(full, content, 'utf8');
        }
      }

      // 1. discoverArchWorkspaces 列出全部子工作区
      const discovered = discoverArchWorkspaces(tmpRoot);
      expect(discovered.map((d) => d.relativePath)).toEqual([
        'examples/bank-of-anthos',
        'examples/online-boutique',
      ]);
      expect(discovered[0]?.name).toBe('Bank of Anthos');

      // 2. resolveArchWorkspace 在多工作区根目录抛出列出全部子工作区的清晰提示
      expect(() => resolveArchWorkspace(tmpRoot)).toThrow(/examples\/bank-of-anthos/);

      // 3. 在子目录（如 src/）内运行 resolveArchWorkspace 可向上自动定位父仓 .arch
      const nestedSub = path.join(dirA, 'src', 'frontend');
      fs.mkdirSync(nestedSub, { recursive: true });
      const resolvedUp = resolveArchWorkspace(nestedSub);
      expect(resolvedUp.repoRoot).toBe(dirA);

      // 4. CLI E2E：arch workspaces + arch validate --canvas-lint --strict (fail) -> arch layout -> pass
      const cliEntry = path.resolve(process.cwd(), 'dist-cli/arch-cli.mjs');
      if (fs.existsSync(cliEntry)) {
        const wsListJson = JSON.parse(
          execFileSync(process.execPath, [cliEntry, 'workspaces', tmpRoot, '--json'], {
            encoding: 'utf8',
          }),
        ) as { count: number };
        expect(wsListJson.count).toBe(2);

        // 重叠态 --canvas-lint --strict 应返回退出码 1
        let failedOnOverlap = false;
        try {
          execFileSync(process.execPath, [cliEntry, 'validate', dirA, '--canvas-lint', '--strict'], {
            encoding: 'utf8',
          });
        } catch {
          failedOnOverlap = true;
        }
        expect(failedOnOverlap).toBe(true);

        // 运行 arch layout 自动排版（仅改 views/*.view.yaml）
        const layoutJson = JSON.parse(
          execFileSync(process.execPath, [cliEntry, 'layout', dirA, '--json'], {
            encoding: 'utf8',
          }),
        ) as { ok: boolean; writtenFiles: string[]; views: Array<{ afterOverlaps: number }> };
        expect(layoutJson.ok).toBe(true);
        expect(layoutJson.writtenFiles.every((f) => f.startsWith('views/'))).toBe(true);
        expect(layoutJson.views.every((v) => v.afterOverlaps === 0)).toBe(true);
      }

      expect(lintWorkspaceCanvas(wsB).views.length).toBeGreaterThan(0);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
