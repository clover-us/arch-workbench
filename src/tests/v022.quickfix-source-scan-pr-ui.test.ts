import { describe, expect, it } from 'vitest';
import { lintViewCanvas } from '../core/engine/canvasLint';
import {
  buildDataViewForStorage,
  buildL2ViewForDomain,
  buildSequenceViewForFlow,
} from '../core/engine/completenessQuickFix';
import { serializeWorkspace } from '../core/engine/serializer';
import {
  hasSourceCodeArchitectureSignals,
  isScannableSourceFile,
  parseSourceCodeSignals,
} from '../core/engine/sourceCodeScanner';
import {
  classifyRepoAssetFile,
  collectRepoAssets,
  mergeIncrementalStaging,
  scanAssetsToStaging,
} from '../core/engine/staging';
import { ArchMcpServer } from '../core/mcp/archMcpServer';
import type { McpWorkspaceHost } from '../core/mcp/protocol';
import { SUPPORTED_SCHEMA_VERSION } from '../core/schema/constants';
import { createSeedWorkspace } from '../core/schema/seedWorkspace';
import type { WorkspaceState } from '../core/schema/types';
import { useWorkspaceStore } from '../store/useWorkspaceStore';

function buildMultiDomainWorkspace(): WorkspaceState {
  const ws = createSeedWorkspace();
  ws.model.entities = {
    ext_client: { id: 'ext_client', kind: 'external', name: 'Web Client' },
    dom_order: { id: 'dom_order', kind: 'domain', name: 'Order Domain' },
    dom_pay: { id: 'dom_pay', kind: 'domain', name: 'Payment Domain' },
    svc_order: {
      id: 'svc_order',
      kind: 'service',
      name: 'Order Service',
      parentId: 'dom_order',
    },
    svc_payment: {
      id: 'svc_payment',
      kind: 'service',
      name: 'Payment Service',
      parentId: 'dom_pay',
    },
    db_order: {
      id: 'db_order',
      kind: 'database',
      name: 'Order DB',
      parentId: 'dom_order',
    },
    tbl_orders: {
      id: 'tbl_orders',
      kind: 'table',
      name: 'orders',
      parentId: 'db_order',
      members: [{ id: 'col_id', name: 'id', kind: 'column', dataType: 'uuid', constraints: ['PK'] }],
    },
    cache_order: {
      id: 'cache_order',
      kind: 'cache',
      name: 'Order Redis',
      parentId: 'dom_order',
    },
    mq_events: {
      id: 'mq_events',
      kind: 'queue',
      name: 'Order Kafka',
      parentId: 'dom_order',
    },
  };
  ws.model.relations = {
    rel_cli_ord: {
      id: 'rel_cli_ord',
      kind: 'sync',
      source: { entityId: 'ext_client' },
      target: { entityId: 'svc_order' },
      protocol: 'HTTPS',
      label: 'Create Order',
    },
    rel_ord_pay: {
      id: 'rel_ord_pay',
      kind: 'sync',
      source: { entityId: 'svc_order' },
      target: { entityId: 'svc_payment' },
      protocol: 'gRPC',
      label: 'Charge',
    },
    rel_ord_db: {
      id: 'rel_ord_db',
      kind: 'data_rw',
      source: { entityId: 'svc_order' },
      target: { entityId: 'db_order' },
      protocol: 'SQL',
      label: 'Insert Order',
    },
  };
  ws.model.flows = {
    flow_create_order: {
      id: 'flow_create_order',
      name: 'Create Order Flow',
      criticality: 'P0',
      entryPoint: { entityId: 'svc_order' },
      steps: [
        { order: 1, relationId: 'rel_cli_ord' },
        { order: 2, relationId: 'rel_ord_pay' },
        { order: 3, relationId: 'rel_ord_db' },
      ],
    },
  };
  ws.views = {
    view_l1: {
      schemaVersion: SUPPORTED_SCHEMA_VERSION,
      id: 'view_l1',
      name: 'L1 System',
      kind: 'architecture',
      nodes: {
        ext_client: { x: 80, y: 120 },
        dom_order: { x: 360, y: 120 },
        dom_pay: { x: 640, y: 120 },
      },
    },
  };
  return ws;
}

describe('v0.22 · 一键重构动作、源码级轻量扫描器与增量路径过滤', () => {
  it('buildL2ViewForDomain / buildSequenceViewForFlow / buildDataViewForStorage 严格保持零模型污染且排版健康', () => {
    const ws = buildMultiDomainWorkspace();
    const modelBefore = JSON.stringify(ws.model);

    const l2 = buildL2ViewForDomain(ws, 'dom_order');
    expect(l2).not.toBeNull();
    expect(l2?.existed).toBe(false);
    expect(l2?.view.rootEntityId).toBe('dom_order');
    expect(l2?.view.nodes['svc_order']).toBeDefined();
    expect(l2?.view.nodes['db_order']).toBeDefined();
    expect(l2?.view.nodes['cache_order']).toBeDefined();
    expect(l2?.view.nodes['mq_events']).toBeDefined();
    // 严格遵守 L2 域边界治理：其他业务域服务 svc_payment 不混入 dom_order 的 L2 视图节点（跨域依赖由边界桩呈现）
    expect(l2?.view.nodes['svc_payment']).toBeUndefined();
    expect(lintViewCanvas(ws.model, l2!.view).overlapCount).toBe(0);

    const seq = buildSequenceViewForFlow(ws, 'flow_create_order');
    expect(seq).not.toBeNull();
    expect(seq?.existed).toBe(false);
    expect(seq?.view.kind).toBe('flow');
    expect(seq?.view.defaultFlowId).toBe('flow_create_order');
    expect(seq?.view.lifelineOrder?.[0]).toBe('ext_client');
    const seqLint = lintViewCanvas(ws.model, seq!.view);
    expect(seqLint.sequenceMetrics?.fragmentedDomains).toHaveLength(0);
    expect(seqLint.warnings).toHaveLength(0);

    const er = buildDataViewForStorage(ws, 'db_order');
    expect(er).not.toBeNull();
    expect(er?.view.kind).toBe('er');
    expect(er?.view.dataModelKind).toBe('relational');
    expect(er?.view.rootEntityId).toBe('db_order');
    expect(er?.view.nodes['tbl_orders']).toBeDefined();

    // 严格 Model/View 隔离：原模型分毫未动
    expect(JSON.stringify(ws.model)).toBe(modelBefore);
  });

  it('Store createL2DomainView / createFlowSequenceView 支持撤销且绝不脏标 model/*.yaml', () => {
    const ws = buildMultiDomainWorkspace();
    useWorkspaceStore.setState({ workspace: ws, activeViewId: 'view_l1' });
    const store = useWorkspaceStore.getState();

    const l2Res = store.createL2DomainView('dom_order');
    expect(l2Res).not.toBeNull();
    expect(l2Res?.existed).toBe(false);
    expect(useWorkspaceStore.getState().activeViewId).toBe(l2Res?.viewId);
    expect(useWorkspaceStore.getState().workspace.views[l2Res!.viewId]).toBeDefined();

    // 二次调用复用已有 L2 视图
    const l2Second = useWorkspaceStore.getState().createL2DomainView('dom_order');
    expect(l2Second?.existed).toBe(true);
    expect(l2Second?.viewId).toBe(l2Res?.viewId);

    // 撤销后新视图移除，工作区恢复干净
    useWorkspaceStore.getState().undo();
    expect(useWorkspaceStore.getState().workspace.views[l2Res!.viewId]).toBeUndefined();
  });

  it('parseSourceCodeSignals 精准提取 Spring/NestJS/FastAPI/Gin/Express 路由、MQ Topic 与 Redis Key 并过滤测试文件', () => {
    expect(isScannableSourceFile('services/order/OrderController.java')).toBe(true);
    expect(isScannableSourceFile('services/order/OrderControllerTest.java')).toBe(false);
    expect(isScannableSourceFile('services/pay/handler_test.go')).toBe(false);
    expect(isScannableSourceFile('services/web/routes.spec.ts')).toBe(false);

    const springSrc = `
      // @GetMapping("/commented-out")
      /* @PostMapping("/block-commented") */
      @RestController
      @RequestMapping("/api/v1/orders")
      public class OrderController {
        @PostMapping("")
        public Order create() {
          kafkaTemplate.send("order.created", payload);
          redisTemplate.opsForHash().put("order:detail:{id}", "status", "NEW");
          return null;
        }
        @GetMapping("/{id}")
        @Cacheable(value = "order_summary")
        public Order get() { return null; }
        @KafkaListener(topics = "payment.succeeded")
        public void onPaid() {}
      }
    `;
    expect(hasSourceCodeArchitectureSignals(springSrc)).toBe(true);
    const springRes = parseSourceCodeSignals('services/order/OrderController.java', springSrc);
    expect(springRes.endpoints.map((e) => `${e.method} ${e.path}`)).toEqual([
      'POST /api/v1/orders',
      'GET /api/v1/orders/{id}',
    ]);
    // 纯注释或正则字面量零信号的源码文件不被 classifyRepoAssetFile 误判为可扫描资产
    expect(
      classifyRepoAssetFile('services/order/Dead.java', '// @GetMapping("/dead")\n// kafkaTemplate.send("x")'),
    ).toBeNull();
    expect(springRes.mqTopics.map((t) => `${t.role}:${t.topic}`)).toEqual([
      'consume:payment.succeeded',
      'produce:order.created',
    ]);
    expect(springRes.redisKeys.map((k) => `${k.dataStructure}:${k.keyPattern}`)).toEqual([
      'string:order_summary:{id}',
      'hash:order:detail:{id}',
    ]);

    const goSrc = `
      api := r.Group("/v1/payments")
      api.POST("/charge", handleCharge)
      rdb.Set(ctx, "payment:lock:123", "1", time.Minute)
    `;
    const goRes = parseSourceCodeSignals('services/payment/router.go', goSrc);
    expect(goRes.endpoints.map((e) => `${e.method} ${e.path}`)).toEqual(['POST /v1/payments/charge']);
    expect(goRes.redisKeys.map((k) => k.keyPattern)).toEqual(['payment:lock:123']);

    const pySrc = `
      @router.get("/health")
      def health(): pass
      @app.route("/webhooks/stripe", methods=["POST"])
      def webhook(): pass
    `;
    const pyRes = parseSourceCodeSignals('services/payment/app.py', pySrc);
    expect(pyRes.endpoints.map((e) => `${e.method} ${e.path}`)).toEqual([
      'GET /health',
      'POST /webhooks/stripe',
    ]);

    const tsSrc = `
      @Controller('cart')
      export class CartController {
        @Get(':userId')
        getCart() {
          const map = new Map<string, string>();
          map.get('not-a-route');
          redis.hset('cart:items:\${userId}', 'sku', '1');
        }
      }
      router.delete('/api/cart/:id', deleteCart);
    `;
    const tsRes = parseSourceCodeSignals('services/cart/cart.controller.ts', tsSrc);
    expect(tsRes.endpoints.map((e) => `${e.method} ${e.path}`)).toEqual([
      'GET /cart/:userId',
      'DELETE /api/cart/:id',
    ]);
    expect(tsRes.redisKeys.map((k) => `${k.dataStructure}:${k.keyPattern}`)).toEqual([
      'hash:cart:items:{id}',
    ]);
  });

  it('collectRepoAssets(paths) 与 MCP arch_scan_repo(paths) 支持定向增量扫描源码并产出 Staging 候选', async () => {
    const ws = buildMultiDomainWorkspace();
    const repoFiles: Record<string, string> = {
      'services/order/OrderController.java': `
        @RequestMapping("/api/orders")
        public class OrderController {
          @PostMapping("/submit")
          public void submit() {
            kafkaTemplate.send("order.submitted", "{}");
            redisTemplate.opsForValue().get("order:quota:daily");
          }
        }
      `,
      'services/payment/router.go': `
        r.POST("/api/pay", handlePay)
      `,
    };

    // 仅扫描 services/order 目录时，应跳过 services/payment/router.go
    const filteredAssets = await collectRepoAssets(
      {
        listRepoFiles: async () => Object.keys(repoFiles),
        readRepoFile: async (p) => repoFiles[p] ?? null,
      },
      undefined,
      { paths: ['services/order'] },
    );
    expect(filteredAssets.map((a) => a.filePath)).toEqual(['services/order/OrderController.java']);
    expect(filteredAssets[0]?.kind).toBe('source_code');

    const scanRes = scanAssetsToStaging(ws, filteredAssets);
    expect(
      scanRes.staging.candidates.some(
        (c) =>
          c.itemKind === 'member' &&
          c.memberTarget?.entityId === 'svc_order' &&
          c.memberTarget.member.name === 'POST /api/orders/submit',
      ),
    ).toBe(true);
    expect(
      scanRes.staging.candidates.some(
        (c) =>
          c.itemKind === 'entity' &&
          c.entity?.kind === 'event_schema' &&
          c.entity.spec?.topicName === 'order.submitted' &&
          c.entity.parentId === 'mq_events',
      ),
    ).toBe(true);
    expect(
      scanRes.staging.candidates.some(
        (c) =>
          c.itemKind === 'entity' &&
          c.entity?.kind === 'cache_key' &&
          c.entity.spec?.keyPattern === 'order:quota:daily' &&
          c.entity.parentId === 'cache_order',
      ),
    ).toBe(true);

    // 通过 MCP arch_scan_repo({ paths: ['services/payment'] }) 验证只扫描 payment 路径
    const workspaceFiles = serializeWorkspace(ws);
    const host: McpWorkspaceHost = {
      loadWorkspaceFiles: async () => ({ rootDir: '/mock/repo', files: { ...workspaceFiles } }),
      writeWorkspaceFileAtomic: async (rel, content) => {
        workspaceFiles[rel] = content;
      },
      deleteWorkspaceFile: async (rel) => {
        delete workspaceFiles[rel];
      },
      listRepoFiles: async () => Object.keys(repoFiles),
      readRepoFile: async (p) => repoFiles[p] ?? null,
    };
    const server = new ArchMcpServer(host, { readOnly: false });
    const mcpRes = await server.handleRequest({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: {
        name: 'arch_scan_repo',
        arguments: { paths: ['services/payment'] },
      },
    });
    const parsed = JSON.parse(
      ((mcpRes!.result as { content: Array<{ text: string }> }).content[0]?.text) ?? '{}',
    ) as {
      scannedFiles: string[];
      candidates: Array<{ itemKind: string; memberTarget?: { entityId: string; member: { name: string } } }>;
    };
    expect(parsed.scannedFiles).toEqual(['services/payment/router.go']);
    expect(
      parsed.candidates.some(
        (c) =>
          c.itemKind === 'member' &&
          c.memberTarget?.entityId === 'svc_payment' &&
          c.memberTarget.member.name === 'POST /api/pay',
      ),
    ).toBe(true);

    // 验证 mergeIncrementalStaging 仅替换重扫文件的旧候选，绝不清空其他未触及文件的既有候选
    const merged = mergeIncrementalStaging(
      scanRes.staging,
      {
        schemaVersion: '0.2',
        generatedAt: new Date().toISOString(),
        scannedFiles: ['services/payment/router.go'],
        candidates: [],
      },
      ['services/payment/router.go'],
    );
    expect(merged.candidates.length).toBe(scanRes.staging.candidates.length);
    expect(merged.scannedFiles).toContain('services/order/OrderController.java');
    expect(merged.scannedFiles).toContain('services/payment/router.go');
  });
});
