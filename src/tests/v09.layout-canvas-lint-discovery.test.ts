import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { computeAutoLayout, computeSmartAutoLayout } from '../core/engine/autoLayout';
import { lintViewCanvas, lintWorkspaceCanvas } from '../core/engine/canvasLint';
import { parseK8sManifests } from '../core/engine/k8sImport';
import { serializeWorkspace } from '../core/engine/serializer';
import { applyCandidateDecisions, scanAssetsToStaging } from '../core/engine/staging';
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

  it('computeSmartAutoLayout 在 Commerce Core L1 与多表 ER 上杜绝单列面条链，保持宽屏均衡比例与零穿卡', () => {
    const ws = createSeedWorkspace();
    const l1 = ws.views['view_l1_system']!;
    const smart = computeSmartAutoLayout(ws.model, l1, { direction: 'auto', lod: 'standard' });

    // 6 节点架构图不得退化为 5-6 层单列面条；应为 3-4 层均衡宽屏布局
    expect(smart.direction).toBe('LR');
    expect(smart.layerCount).toBeGreaterThanOrEqual(3);
    expect(smart.layerCount).toBeLessThanOrEqual(4);

    const lint = lintViewCanvas(ws.model, smart.view, { lod: 'standard' });
    expect(lint.overlapCount).toBe(0);
    expect(lint.cardPenetrationCount).toBe(0);
    expect(lint.outlierCount).toBe(0);

    const xs = Object.values(smart.view.nodes).map((n) => n.x);
    const ys = Object.values(smart.view.nodes).map((n) => n.y);
    const spanW = Math.max(...xs) - Math.min(...xs) + 230;
    const spanH = Math.max(...ys) - Math.min(...ys) + 100;
    const aspect = spanW / spanH;
    expect(aspect).toBeGreaterThan(0.95);
    expect(aspect).toBeLessThan(3.2);

    // 10 张无外键的孤立 ER 表自动均衡折行，避免单列 10 行超高卡片墙
    const erModel: SemanticModel = {
      schemaVersion: '0.2',
      entities: Object.fromEntries(
        Array.from({ length: 10 }, (_, idx) => [
          `tbl_${idx + 1}`,
          {
            id: `tbl_${idx + 1}`,
            kind: 'table' as const,
            name: `table_${idx + 1}`,
            members: [
              { id: `c_${idx}_1`, name: 'id', kind: 'column' as const, dataType: 'uuid', constraints: ['PK' as const] },
              { id: `c_${idx}_2`, name: 'name', kind: 'column' as const, dataType: 'text' },
            ],
          },
        ]),
      ),
      relations: {},
      flows: {},
    };
    const flatErView: ViewDocument = {
      schemaVersion: '0.2',
      id: 'view_er_grid',
      name: 'ER Grid',
      kind: 'er',
      nodes: Object.fromEntries(
        Array.from({ length: 10 }, (_, idx) => [`tbl_${idx + 1}`, { x: 80, y: 80 }]),
      ),
    };
    const erSmart = computeSmartAutoLayout(erModel, flatErView, { direction: 'auto', lod: 'detail' });
    expect(erSmart.layerCount).toBeGreaterThanOrEqual(2);
    expect(lintViewCanvas(erModel, erSmart.view, { lod: 'detail' }).overlapCount).toBe(0);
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

  it('Online Boutique 实战 4 项精进：REDIS_ADDR→Redis、多 service Protobuf 精确路由、已 reject 漂移静音、标签避障零碰撞', () => {
    // 1. K8s REDIS_ADDR 识别为 Redis 而非被 _addr 误判为 gRPC
    const k8sYaml = `apiVersion: apps/v1
kind: Deployment
metadata:
  name: cartservice
spec:
  template:
    spec:
      containers:
        - name: server
          image: gcr.io/demo/cartservice:v1
          env:
            - name: REDIS_ADDR
              value: redis-cart:6379
---
apiVersion: apps/v1
kind: Deployment
metadata:
  name: redis-cart
spec:
  template:
    spec:
      containers:
        - name: redis
          image: redis:alpine
`;
    const parsedK8s = parseK8sManifests(k8sYaml);
    const redisDep = parsedK8s.dependencies.find(
      (d) => d.sourceName === 'cartservice' && d.targetName === 'redis-cart',
    );
    expect(redisDep?.protocol).toBe('Redis');

    // 2. 单 .proto 内含多 service 块精确分派到各自实体，未知 Health 不误挂
    const multiProto = `syntax = "proto3";
service CartService {
  rpc AddItem(AddItemRequest) returns (Empty) {}
}
service PaymentService {
  rpc Charge(ChargeRequest) returns (ChargeResponse) {}
}
service Health {
  rpc Check(HealthCheckRequest) returns (HealthCheckResponse) {}
}
message AddItemRequest { string user_id = 1; }
message ChargeRequest { int64 amount = 1; }
`;
    const ws: WorkspaceState = {
      config: {
        schemaVersion: '0.2',
        id: 'ws_demo',
        name: 'Demo',
        defaultViewId: 'view_l1',
        preferences: { theme: 'dark', styleMode: 'engineering', gridSize: 20 },
      },
      model: {
        schemaVersion: '0.2',
        entities: {
          svc_adservice: { id: 'svc_adservice', kind: 'service', name: 'Ad Service' },
          svc_cartservice: { id: 'svc_cartservice', kind: 'service', name: 'Cart Service' },
          svc_paymentservice: { id: 'svc_paymentservice', kind: 'service', name: 'Payment Service' },
        },
        relations: {},
        flows: {},
      },
      views: {
        view_l1: { schemaVersion: '0.2', id: 'view_l1', name: 'L1', kind: 'architecture', nodes: {} },
      },
    };

    const scanProto = scanAssetsToStaging(ws, [
      { filePath: 'protos/demo.proto', kind: 'protobuf', content: multiProto },
    ]);
    const memTargets = scanProto.staging.candidates
      .filter((c) => c.itemKind === 'member')
      .map((c) => `${c.memberTarget?.entityId}.${c.memberTarget?.member.name}`);
    expect(memTargets).toContain('svc_cartservice.AddItem');
    expect(memTargets).toContain('svc_paymentservice.Charge');
    expect(memTargets.some((m) => m.startsWith('svc_adservice.'))).toBe(false);
    expect(memTargets.some((m) => m.includes('Check'))).toBe(false);

    // 3. 明确 reject 候选后复扫：driftCount 归零静音
    const rejected = applyCandidateDecisions(
      ws,
      scanProto.staging,
      scanProto.staging.candidates.map((c) => ({ candidateId: c.id, decision: 'reject' as const })),
    );
    const rescanAfterReject = scanAssetsToStaging(
      rejected.workspace,
      [{ filePath: 'protos/demo.proto', kind: 'protobuf', content: multiProto }],
      rejected.staging,
    );
    expect(rescanAfterReject.summary.pendingCount).toBe(0);
    expect(rescanAfterReject.summary.driftCount).toBe(0);

    // 4. 自动排版 + 智能标签避障在默认 Seed 工作区 L1 视图达到 0 标签碰撞、0 重叠、0 穿卡
    const seed = createSeedWorkspace();
    const l1 = seed.views['view_l1_system']!;
    const laid = computeAutoLayout(seed.model, l1, { direction: 'LR', lod: 'standard' });
    const lint = lintViewCanvas(seed.model, laid.view, { lod: 'standard' });
    expect(lint.overlapCount).toBe(0);
    expect(lint.cardPenetrationCount).toBe(0);
    expect(lint.labelCollisionCount).toBe(0);
  });

  it('智能架构布局（architectural）：默认电商 L1 呈现清晰 4 层流向与直线主干，L3 组件按职责自然分层', () => {
    const seed = createSeedWorkspace();
    const l1 = seed.views['view_l1_system']!;
    const smart = computeSmartAutoLayout(seed.model, l1, { direction: 'auto', lod: 'standard' });
    const lint = lintViewCanvas(seed.model, smart.view, { lod: 'standard' });

    expect(smart.direction).toBe('LR');
    expect(lint.overlapCount).toBe(0);
    expect(lint.cardPenetrationCount).toBe(0);
    expect(lint.labelCollisionCount).toBe(0);

    const nGw = smart.view.nodes['gw_api']!;
    const nOrder = smart.view.nodes['svc_order']!;
    const nPay = smart.view.nodes['svc_payment']!;
    const nInv = smart.view.nodes['svc_inventory']!;
    const nDb = smart.view.nodes['db_order']!;
    const nMq = smart.view.nodes['mq_events']!;

    // 入口 -> 核心服务 -> 下游服务 -> 独立基础设施列，不再把 4 张卡挤在同一列
    expect(nGw.x).toBeLessThan(nOrder.x);
    expect(nOrder.x).toBeLessThan(nPay.x);
    expect(nOrder.x).toBeLessThan(nInv.x);
    expect(nPay.x).toBeLessThan(nMq.x);
    expect(nOrder.x).toBeLessThan(nDb.x);

    // 1-to-1 主干 API Gateway -> Order Service 保持笔直对齐（Y 差 <= 20px）
    expect(Math.abs(nGw.y - nOrder.y)).toBeLessThanOrEqual(20);

    // L3 服务内部组件视图：即使尚未连线，也应按 Handler -> Domain -> Worker / Repository 自左向右自动排布
    const l3Model: SemanticModel = {
      schemaVersion: '0.2',
      entities: {
        svc_order: seed.model.entities['svc_order']!,
        cmp_handler: {
          id: 'cmp_handler',
          kind: 'component',
          name: 'API Handler',
          parentId: 'svc_order',
          spec: { responsibility: 'HTTP / gRPC 入口校验与路由' },
        },
        cmp_domain: {
          id: 'cmp_domain',
          kind: 'component',
          name: 'Domain Service',
          parentId: 'svc_order',
          spec: { responsibility: '核心业务规则与编排' },
        },
        cmp_worker: {
          id: 'cmp_worker',
          kind: 'component',
          name: 'Async Worker',
          parentId: 'svc_order',
          spec: { responsibility: '消息消费与异步任务' },
        },
        cmp_repo: {
          id: 'cmp_repo',
          kind: 'component',
          name: 'Repository',
          parentId: 'svc_order',
          spec: { responsibility: '持久化查询与事务封装' },
        },
      },
      relations: {},
      flows: {},
    };
    const l3View: ViewDocument = {
      schemaVersion: '0.2',
      id: 'view_l3_order',
      name: 'Order Service',
      kind: 'architecture',
      rootEntityId: 'svc_order',
      nodes: {
        cmp_handler: { x: 200, y: 200 },
        cmp_domain: { x: 200, y: 200 },
        cmp_worker: { x: 200, y: 200 },
        cmp_repo: { x: 200, y: 200 },
      },
    };
    const l3Layout = computeAutoLayout(l3Model, l3View, {
      direction: 'LR',
      strategy: 'architectural',
      lod: 'standard',
    });
    expect(l3Layout.view.nodes['cmp_handler']!.x).toBeLessThan(l3Layout.view.nodes['cmp_domain']!.x);
    expect(l3Layout.view.nodes['cmp_domain']!.x).toBeLessThan(l3Layout.view.nodes['cmp_repo']!.x);
    expect(l3Layout.view.nodes['cmp_domain']!.x).toBeLessThan(l3Layout.view.nodes['cmp_worker']!.x);
    expect(lintViewCanvas(l3Model, l3Layout.view, { lod: 'standard' }).overlapCount).toBe(0);
  });
});
