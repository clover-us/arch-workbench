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

  it('多业务域（SAAS + PAAS）存在跨域调用时，左右分层与上下分层严守分组泳道隔离，绝不重叠或串域', () => {
    const multiDomainModel: SemanticModel = {
      schemaVersion: '0.2',
      entities: {
        dom_saas: { id: 'dom_saas', kind: 'domain', name: 'SAAS' },
        dom_paas: { id: 'dom_paas', kind: 'domain', name: 'PAAS' },
        gw_saas: { id: 'gw_saas', kind: 'gateway', name: 'gateway', parentId: 'dom_saas' },
        svc_tenant: { id: 'svc_tenant', kind: 'service', name: 'tenant-server', parentId: 'dom_saas' },
        svc_asset: { id: 'svc_asset', kind: 'service', name: 'asset-connect', parentId: 'dom_saas' },
        svc_authz_saas: { id: 'svc_authz_saas', kind: 'service', name: 'authz-server', parentId: 'dom_saas' },
        db_tenant: { id: 'db_tenant', kind: 'database', name: 'tenant_db', parentId: 'dom_saas' },
        gw_paas: { id: 'gw_paas', kind: 'gateway', name: 'gateway', parentId: 'dom_paas' },
        gw_ingress: { id: 'gw_ingress', kind: 'gateway', name: 'Ingress', parentId: 'dom_paas' },
        svc_platform: { id: 'svc_platform', kind: 'service', name: 'platform-admin', parentId: 'dom_paas' },
        db_platform: { id: 'db_platform', kind: 'database', name: 'platform_db', parentId: 'dom_paas' },
      },
      relations: {
        r1: { id: 'r1', kind: 'sync', source: { entityId: 'gw_saas' }, target: { entityId: 'svc_tenant' }, protocol: 'gRPC' },
        r2: { id: 'r2', kind: 'sync', source: { entityId: 'gw_saas' }, target: { entityId: 'svc_asset' }, protocol: 'gRPC' },
        r3: { id: 'r3', kind: 'sync', source: { entityId: 'gw_saas' }, target: { entityId: 'svc_authz_saas' }, protocol: 'gRPC' },
        r4: { id: 'r4', kind: 'data_rw', source: { entityId: 'svc_tenant' }, target: { entityId: 'db_tenant' }, protocol: 'SQL' },
        r5: { id: 'r5', kind: 'data_rw', source: { entityId: 'svc_authz_saas' }, target: { entityId: 'db_tenant' }, protocol: 'SQL' },
        // 跨域调用：SAAS 内两个节点依赖 PAAS 内的 Ingress
        r_cross_1: { id: 'r_cross_1', kind: 'sync', source: { entityId: 'gw_saas' }, target: { entityId: 'gw_ingress' }, protocol: 'HTTP/2' },
        r_cross_2: { id: 'r_cross_2', kind: 'sync', source: { entityId: 'svc_asset' }, target: { entityId: 'gw_ingress' }, protocol: 'gRPC' },
        // PAAS 内部调用
        r6: { id: 'r6', kind: 'sync', source: { entityId: 'gw_paas' }, target: { entityId: 'svc_platform' }, protocol: 'gRPC' },
        r7: { id: 'r7', kind: 'async', source: { entityId: 'svc_platform' }, target: { entityId: 'gw_ingress' }, protocol: 'gRPC' },
        r8: { id: 'r8', kind: 'data_rw', source: { entityId: 'svc_platform' }, target: { entityId: 'db_platform' }, protocol: 'SQL' },
      },
      flows: {},
    };

    const multiDomainView: ViewDocument = {
      schemaVersion: '0.2',
      id: 'view_multi_domain',
      name: 'L1 系统上下文',
      kind: 'architecture',
      visualGroups: [
        { id: 'vg_saas', title: 'SAAS', x: 40, y: 40, width: 920, height: 420, tone: 'blue' },
        { id: 'vg_paas', title: 'PAAS', x: 40, y: 520, width: 920, height: 320, tone: 'violet' },
      ],
      nodes: {
        gw_saas: { x: 80, y: 200 },
        svc_tenant: { x: 380, y: 80 },
        svc_asset: { x: 380, y: 200 },
        svc_authz_saas: { x: 380, y: 320 },
        db_tenant: { x: 700, y: 200 },
        gw_paas: { x: 80, y: 660 },
        gw_ingress: { x: 380, y: 560 },
        svc_platform: { x: 380, y: 680 },
        db_platform: { x: 700, y: 680 },
      },
    };

    // 1. 左右分层 (LR)：SAAS 居上、PAAS 居下，两框零重叠，Ingress 严格落在 PAAS 框内且绝不落入 SAAS 框
    const lrRes = computeAutoLayout(multiDomainModel, multiDomainView, {
      direction: 'LR',
      lod: 'standard',
    });
    const lrSaas = lrRes.view.visualGroups!.find((g) => g.id === 'vg_saas')!;
    const lrPaas = lrRes.view.visualGroups!.find((g) => g.id === 'vg_paas')!;
    expect(lrSaas.y + lrSaas.height).toBeLessThan(lrPaas.y);

    const lrIngress = lrRes.view.nodes['gw_ingress']!;
    expect(lrIngress.y).toBeGreaterThanOrEqual(lrPaas.y);
    expect(lrIngress.y).toBeLessThanOrEqual(lrPaas.y + lrPaas.height);
    expect(lrIngress.y).toBeGreaterThan(lrSaas.y + lrSaas.height);
    expect(lintViewCanvas(multiDomainModel, lrRes.view, { lod: 'standard' }).overlapCount).toBe(0);

    // 2. 即使从已经串域重叠的破损坐标再次执行自动布局，也能按语义 parentId 把 Ingress 拉回 PAAS
    const brokenView: ViewDocument = structuredClone(multiDomainView);
    brokenView.nodes['gw_ingress'] = { x: 80, y: 120 }; // 强行塞进 SAAS 框里
    const healed = computeAutoLayout(multiDomainModel, brokenView, {
      direction: 'LR',
      lod: 'standard',
    });
    const hSaas = healed.view.visualGroups!.find((g) => g.id === 'vg_saas')!;
    const hPaas = healed.view.visualGroups!.find((g) => g.id === 'vg_paas')!;
    expect(hSaas.y + hSaas.height).toBeLessThan(hPaas.y);
    expect(healed.view.nodes['gw_ingress']!.y).toBeGreaterThan(hSaas.y + hSaas.height);

    // 3. 上下分层 (TB)：两框水平分栏零重叠
    const tbRes = computeAutoLayout(multiDomainModel, multiDomainView, {
      direction: 'TB',
      lod: 'standard',
    });
    const tbSaas = tbRes.view.visualGroups!.find((g) => g.id === 'vg_saas')!;
    const tbPaas = tbRes.view.visualGroups!.find((g) => g.id === 'vg_paas')!;
    const tbBoxesDisjoint =
      tbSaas.x + tbSaas.width < tbPaas.x || tbPaas.x + tbPaas.width < tbSaas.x;
    expect(tbBoxesDisjoint).toBe(true);
    expect(lintViewCanvas(multiDomainModel, tbRes.view, { lod: 'standard' }).overlapCount).toBe(0);
  });

  it('上游未分组 Web 前端 + 多业务域（PAAS/SAAS）智能自动布局自动选 LR、前端贴左对齐各自网关、域内保持紧致 3 列与齐平域框', () => {
    const model: SemanticModel = {
      schemaVersion: '0.2',
      entities: {
        dom_paas: { id: 'dom_paas', kind: 'domain', name: 'PAAS' },
        dom_saas: { id: 'dom_saas', kind: 'domain', name: 'SAAS' },
        web_platform: { id: 'web_platform', kind: 'service', name: 'platform-manage-web' },
        web_tenant: { id: 'web_tenant', kind: 'service', name: 'tenant-web' },
        web_asset: { id: 'web_asset', kind: 'service', name: 'asset-web' },
        web_tenant_mgr: { id: 'web_tenant_mgr', kind: 'service', name: 'tenant-manage-web' },
        gw_paas: { id: 'gw_paas', kind: 'gateway', name: 'gateway', parentId: 'dom_paas' },
        svc_authz_p: { id: 'svc_authz_p', kind: 'service', name: 'authz-server', parentId: 'dom_paas' },
        svc_platform: { id: 'svc_platform', kind: 'service', name: 'platform-admin', parentId: 'dom_paas' },
        db_platform: { id: 'db_platform', kind: 'database', name: 'platform_db', parentId: 'dom_paas' },
        gw_ingress: { id: 'gw_ingress', kind: 'gateway', name: 'Ingress', parentId: 'dom_paas' },
        gw_saas: { id: 'gw_saas', kind: 'gateway', name: 'gateway', parentId: 'dom_saas' },
        svc_tenant: { id: 'svc_tenant', kind: 'service', name: 'tenant-server', parentId: 'dom_saas' },
        svc_asset: { id: 'svc_asset', kind: 'service', name: 'asset-connect', parentId: 'dom_saas' },
        svc_authz_s: { id: 'svc_authz_s', kind: 'service', name: 'authz-server', parentId: 'dom_saas' },
        svc_tenant_admin: { id: 'svc_tenant_admin', kind: 'service', name: 'tenant-admin', parentId: 'dom_saas' },
        db_tenant: { id: 'db_tenant', kind: 'database', name: 'tenant_db', parentId: 'dom_saas' },
      },
      relations: {
        r_w1: { id: 'r_w1', kind: 'sync', source: { entityId: 'web_platform' }, target: { entityId: 'gw_paas' }, protocol: 'HTTP/2' },
        r_w2: { id: 'r_w2', kind: 'sync', source: { entityId: 'web_tenant' }, target: { entityId: 'gw_saas' }, protocol: 'HTTP/2' },
        r_w3: { id: 'r_w3', kind: 'sync', source: { entityId: 'web_asset' }, target: { entityId: 'gw_saas' }, protocol: 'HTTP/2' },
        r_w4: { id: 'r_w4', kind: 'sync', source: { entityId: 'web_tenant_mgr' }, target: { entityId: 'gw_saas' }, protocol: 'HTTP/2' },
        r_p1: { id: 'r_p1', kind: 'sync', source: { entityId: 'gw_paas' }, target: { entityId: 'svc_authz_p' }, protocol: 'gRPC' },
        r_p2: { id: 'r_p2', kind: 'sync', source: { entityId: 'gw_paas' }, target: { entityId: 'svc_platform' }, protocol: 'gRPC' },
        r_p3: { id: 'r_p3', kind: 'sync', source: { entityId: 'svc_platform' }, target: { entityId: 'svc_authz_p' }, protocol: 'gRPC' },
        r_p4: { id: 'r_p4', kind: 'async', source: { entityId: 'svc_platform' }, target: { entityId: 'gw_ingress' }, protocol: 'gRPC' },
        r_p5: { id: 'r_p5', kind: 'data_rw', source: { entityId: 'svc_authz_p' }, target: { entityId: 'db_platform' }, protocol: 'SQL' },
        r_p6: { id: 'r_p6', kind: 'data_rw', source: { entityId: 'svc_platform' }, target: { entityId: 'db_platform' }, protocol: 'SQL' },
        r_s1: { id: 'r_s1', kind: 'sync', source: { entityId: 'gw_saas' }, target: { entityId: 'svc_tenant' }, protocol: 'gRPC' },
        r_s2: { id: 'r_s2', kind: 'sync', source: { entityId: 'gw_saas' }, target: { entityId: 'svc_asset' }, protocol: 'gRPC' },
        r_s3: { id: 'r_s3', kind: 'sync', source: { entityId: 'gw_saas' }, target: { entityId: 'svc_authz_s' }, protocol: 'gRPC' },
        r_s4: { id: 'r_s4', kind: 'sync', source: { entityId: 'gw_saas' }, target: { entityId: 'svc_tenant_admin' }, protocol: 'gRPC' },
        r_s5: { id: 'r_s5', kind: 'sync', source: { entityId: 'svc_tenant' }, target: { entityId: 'svc_asset' }, protocol: 'gRPC' },
        r_s6: { id: 'r_s6', kind: 'sync', source: { entityId: 'svc_asset' }, target: { entityId: 'svc_tenant' }, protocol: 'gRPC' },
        r_s7: { id: 'r_s7', kind: 'sync', source: { entityId: 'svc_asset' }, target: { entityId: 'svc_authz_s' }, protocol: 'gRPC' },
        r_s8: { id: 'r_s8', kind: 'sync', source: { entityId: 'svc_tenant_admin' }, target: { entityId: 'svc_authz_s' }, protocol: 'gRPC' },
        r_s9: { id: 'r_s9', kind: 'data_rw', source: { entityId: 'svc_tenant' }, target: { entityId: 'db_tenant' }, protocol: 'SQL' },
        r_s10: { id: 'r_s10', kind: 'data_rw', source: { entityId: 'svc_authz_s' }, target: { entityId: 'db_tenant' }, protocol: 'SQL' },
        r_s11: { id: 'r_s11', kind: 'data_rw', source: { entityId: 'svc_tenant_admin' }, target: { entityId: 'db_tenant' }, protocol: 'SQL' },
        r_c1: { id: 'r_c1', kind: 'sync', source: { entityId: 'gw_saas' }, target: { entityId: 'gw_ingress' }, protocol: 'HTTP/2' },
        r_c2: { id: 'r_c2', kind: 'sync', source: { entityId: 'svc_asset' }, target: { entityId: 'gw_ingress' }, protocol: 'gRPC' },
      },
      flows: {},
    };

    const view: ViewDocument = {
      schemaVersion: '0.2',
      id: 'view_full_multi_domain',
      name: 'L1 系统上下文',
      kind: 'architecture',
      visualGroups: [
        { id: 'vg_paas', title: 'PAAS', x: 460, y: 40, width: 880, height: 300, tone: 'violet' },
        { id: 'vg_saas', title: 'SAAS', x: 460, y: 400, width: 880, height: 500, tone: 'blue' },
      ],
      nodes: {
        web_platform: { x: 80, y: 160 },
        web_tenant: { x: 80, y: 500 },
        web_asset: { x: 80, y: 620 },
        web_tenant_mgr: { x: 80, y: 740 },
        gw_paas: { x: 500, y: 160 },
        svc_authz_p: { x: 820, y: 100 },
        svc_platform: { x: 820, y: 220 },
        db_platform: { x: 1120, y: 100 },
        gw_ingress: { x: 1120, y: 220 },
        gw_saas: { x: 500, y: 620 },
        svc_tenant: { x: 820, y: 460 },
        svc_asset: { x: 820, y: 580 },
        svc_authz_s: { x: 820, y: 700 },
        svc_tenant_admin: { x: 820, y: 820 },
        db_tenant: { x: 1120, y: 640 },
      },
    };

    const smart = computeSmartAutoLayout(model, view, { direction: 'auto', lod: 'standard' });
    expect(smart.direction).toBe('LR');

    const paasBox = smart.view.visualGroups!.find((g) => g.id === 'vg_paas')!;
    const saasBox = smart.view.visualGroups!.find((g) => g.id === 'vg_saas')!;
    // 两域上下泳道零重叠且左右边界完全齐平
    expect(paasBox.y + paasBox.height).toBeLessThan(saasBox.y);
    expect(paasBox.x).toBe(saasBox.x);
    expect(paasBox.width).toBe(saasBox.width);

    // 4 个未分组 Web 前端全部自动归位到域外框左侧上游列
    for (const wid of ['web_platform', 'web_tenant', 'web_asset', 'web_tenant_mgr']) {
      expect(smart.view.nodes[wid]!.x).toBeLessThan(paasBox.x);
    }
    // platform-manage-web 与 PAAS 网关高度对齐，且位于租户前端上方
    expect(Math.abs(smart.view.nodes['web_platform']!.y - smart.view.nodes['gw_paas']!.y)).toBeLessThanOrEqual(40);
    expect(smart.view.nodes['web_platform']!.y).toBeLessThan(smart.view.nodes['web_tenant']!.y);

    // SAAS 内网关直连的 4 个微服务保持紧致同列（gateway < services < tenant_db）
    const saasGwX = smart.view.nodes['gw_saas']!.x;
    const saasDbX = smart.view.nodes['db_tenant']!.x;
    for (const sid of ['svc_tenant', 'svc_asset', 'svc_authz_s', 'svc_tenant_admin']) {
      expect(smart.view.nodes[sid]!.x).toBeGreaterThan(saasGwX);
      expect(smart.view.nodes[sid]!.x).toBeLessThan(saasDbX);
    }
    expect(smart.view.nodes['svc_tenant']!.x).toBe(smart.view.nodes['svc_authz_s']!.x);

    // PAAS 内被 platform-admin 调用的 Ingress 居于右侧出口列且严格位于 PAAS 框内
    expect(smart.view.nodes['gw_ingress']!.x).toBeGreaterThan(smart.view.nodes['svc_platform']!.x);
    expect(smart.view.nodes['gw_ingress']!.y).toBeLessThan(paasBox.y + paasBox.height);

    const lint = lintViewCanvas(model, smart.view, { lod: 'standard' });
    expect(lint.overlapCount).toBe(0);
    expect(lint.cardPenetrationCount).toBe(0);
  });

  it('无上游生产者的 Queue -> Service 小图：LR 严格左右排布，TB 严格上下排布', () => {
    const model: SemanticModel = {
      schemaVersion: '0.2',
      entities: {
        mq_1: {
          id: 'mq_1',
          kind: 'queue',
          name: 'Message Queue 1',
          tech: ['Kafka 3.7'],
          spec: { engine: 'Kafka 3.7', retention: '7d' },
        },
        svc_core: {
          id: 'svc_core',
          kind: 'service',
          name: 'Core Service',
          tech: ['TypeScript'],
          spec: { tier: 'P1' },
        },
      },
      relations: {
        rel_mq_core: {
          id: 'rel_mq_core',
          kind: 'async',
          source: { entityId: 'mq_1' },
          target: { entityId: 'svc_core' },
          protocol: 'Kafka',
        },
      },
      flows: {},
    };
    const view: ViewDocument = {
      schemaVersion: '0.2',
      id: 'view_l1',
      name: 'L1',
      kind: 'architecture',
      nodes: {
        mq_1: { x: 200, y: 120 },
        svc_core: { x: 200, y: 300 },
      },
    };

    const lr = computeSmartAutoLayout(model, view, { direction: 'LR', lod: 'standard' });
    expect(lr.layerCount).toBe(2);
    expect(lr.view.nodes['mq_1']!.x).toBeLessThan(lr.view.nodes['svc_core']!.x);
    expect(Math.abs(lr.view.nodes['mq_1']!.y - lr.view.nodes['svc_core']!.y)).toBeLessThanOrEqual(20);

    const tb = computeSmartAutoLayout(model, view, { direction: 'TB', lod: 'standard' });
    expect(tb.layerCount).toBe(2);
    expect(tb.view.nodes['mq_1']!.y).toBeLessThan(tb.view.nodes['svc_core']!.y);
    expect(Math.abs(tb.view.nodes['mq_1']!.x - tb.view.nodes['svc_core']!.x)).toBeLessThanOrEqual(20);
  });
});
