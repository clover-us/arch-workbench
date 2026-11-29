import { beforeEach, describe, expect, it } from 'vitest';
import { createSeedWorkspace } from '../core/schema/seedWorkspace';
import { SUPPORTED_SCHEMA_VERSION, WORKSPACE_FILE_PATHS } from '../core/schema/constants';
import {
  deserializeWorkspace,
  serializeWorkspace,
} from '../core/engine/serializer';
import {
  healWorkspace,
  validateWorkspace,
} from '../core/engine/validator';
import {
  buildArchitectureViewTree,
  buildViewBreadcrumbs,
  canPlaceEntityInView,
  evaluateRelationRule,
  getViewRuleProfile,
  resolveDataModelKind,
  resolveViewContextKind,
} from '../core/engine/viewRules';
import { computeServiceBoundaryContext } from '../core/engine/boundaryContext';
import { measureCardBounds } from '../core/engine/router';
import { generateStandaloneSvg } from '../core/engine/svgExporter';
import { ArchMcpServer } from '../core/mcp/archMcpServer';
import type { McpWorkspaceHost } from '../core/mcp/protocol';
import type { BaseEntity, ViewDocument } from '../core/schema/types';
import { useWorkspaceStore } from '../store/useWorkspaceStore';

function createInMemoryMcpHost(initialFiles: Record<string, string>): {
  host: McpWorkspaceHost;
  files: Record<string, string>;
} {
  const files: Record<string, string> = { ...initialFiles };
  const host: McpWorkspaceHost = {
    async loadWorkspaceFiles() {
      return { rootDir: '/mock/.arch', files: { ...files } };
    },
    async writeWorkspaceFileAtomic(relPath: string, content: string) {
      files[relPath] = content;
    },
    async readRepoFile() {
      return null;
    },
  };
  return { host, files };
}

function parseMcpToolResult(resp: Awaited<ReturnType<ArchMcpServer['handleRequest']>>): {
  isError: boolean;
  data: Record<string, unknown>;
} {
  const result = resp?.result as
    | { isError?: boolean; content?: Array<{ text?: string }> }
    | undefined;
  const text = result?.content?.[0]?.text ?? '{}';
  return {
    isError: result?.isError === true,
    data: JSON.parse(text) as Record<string, unknown>,
  };
}

describe('v0.12.0 多形态数据模型视图 (Cache Key-Space / Event Topic / Data Lineage)', () => {
  beforeEach(async () => {
    await useWorkspaceStore.getState().resetVfsBaseline();
  });

  it('cache_key 与 event_schema 严格落盘至 model/schemas.yaml，且满足 YAML 幂等律与 dataModelKind 往返无损', () => {
    const ws = createSeedWorkspace();

    const cacheKey: BaseEntity<'cache_key'> = {
      id: 'ck_order_detail',
      kind: 'cache_key',
      name: '订单详情缓存',
      parentId: 'cache_redis',
      spec: {
        keyPattern: 'order:detail:{order_id}',
        dataStructure: 'hash',
        ttl: '30m',
        cachePattern: 'cache_aside',
        evictionSafe: true,
      },
      members: [
        { id: 'col_ck_id', name: 'order_id', kind: 'column', dataType: 'uuid', constraints: ['PK'] },
        { id: 'col_ck_status', name: 'status', kind: 'column', dataType: 'varchar(32)', constraints: ['NN'] },
      ],
    };

    const eventSchema: BaseEntity<'event_schema'> = {
      id: 'evt_order_created',
      kind: 'event_schema',
      name: '订单创建事件',
      parentId: 'mq_events',
      spec: {
        topicName: 'trade.order.created.v1',
        format: 'json',
        partitionKey: 'order_id',
        idempotencyKey: 'event_id',
        dlqTopic: 'trade.order.created.dlq',
        retention: '7d',
      },
      members: [
        { id: 'col_ev_id', name: 'event_id', kind: 'column', dataType: 'uuid', constraints: ['PK'] },
        { id: 'col_ev_order', name: 'order_id', kind: 'column', dataType: 'uuid', constraints: ['NN', 'IDX'] },
      ],
    };

    const cacheView: ViewDocument = {
      schemaVersion: SUPPORTED_SCHEMA_VERSION,
      id: 'view_cache_redis',
      name: 'Redis Cache · Key-Space',
      kind: 'er',
      dataModelKind: 'cache',
      rootEntityId: 'cache_redis',
      autoRollupEdges: false,
      consolidateEdges: false,
      nodes: {
        ck_order_detail: { x: 120, y: 140, pinned: true },
      },
    };

    const lineageView: ViewDocument = {
      schemaVersion: SUPPORTED_SCHEMA_VERSION,
      id: 'view_lineage_order',
      name: '订单跨存储数据流',
      kind: 'er',
      dataModelKind: 'lineage',
      autoRollupEdges: false,
      consolidateEdges: false,
      nodes: {
        tbl_orders: { x: 100, y: 120, pinned: true },
        evt_order_created: { x: 420, y: 120, pinned: true },
        ck_order_detail: { x: 740, y: 120, pinned: true },
      },
    };

    ws.model.entities[cacheKey.id] = cacheKey;
    ws.model.entities[eventSchema.id] = eventSchema;
    ws.views[cacheView.id] = cacheView;
    ws.views[lineageView.id] = lineageView;

    const files1 = serializeWorkspace(ws);
    // 物理分区断言：cache_key & event_schema 仅出现于 model/schemas.yaml，绝不污染 model/entities.yaml
    expect(files1[WORKSPACE_FILE_PATHS.SCHEMAS]).toContain('ck_order_detail');
    expect(files1[WORKSPACE_FILE_PATHS.SCHEMAS]).toContain('evt_order_created');
    expect(files1[WORKSPACE_FILE_PATHS.ENTITIES]).not.toContain('ck_order_detail');
    expect(files1[WORKSPACE_FILE_PATHS.ENTITIES]).not.toContain('evt_order_created');
    expect(files1['views/view_cache_redis.view.yaml']).toContain('dataModelKind: cache');
    expect(files1['views/view_lineage_order.view.yaml']).toContain('dataModelKind: lineage');

    const { workspace: reparsed } = deserializeWorkspace(files1);
    const files2 = serializeWorkspace(reparsed);
    expect(files2).toEqual(files1);

    const parsedCk = reparsed.model.entities['ck_order_detail'];
    expect(parsedCk?.kind).toBe('cache_key');
    if (parsedCk?.kind === 'cache_key') {
      expect(parsedCk.spec?.keyPattern).toBe('order:detail:{order_id}');
      expect(parsedCk.spec?.dataStructure).toBe('hash');
      expect(parsedCk.spec?.ttl).toBe('30m');
      expect(parsedCk.spec?.evictionSafe).toBe(true);
    }

    const parsedEvt = reparsed.model.entities['evt_order_created'];
    expect(parsedEvt?.kind).toBe('event_schema');
    if (parsedEvt?.kind === 'event_schema') {
      expect(parsedEvt.spec?.topicName).toBe('trade.order.created.v1');
      expect(parsedEvt.spec?.dlqTopic).toBe('trade.order.created.dlq');
      expect(parsedEvt.spec?.format).toBe('json');
    }

    expect(reparsed.views['view_cache_redis']?.dataModelKind).toBe('cache');
    expect(reparsed.views['view_lineage_order']?.dataModelKind).toBe('lineage');

    // W_PARTITION_MISMATCH 校验与自愈：若人为将 cache_key 误置于 entities.yaml，应触发警告并安全自愈
    const reportMismatch = validateWorkspace(reparsed, {
      rawEntityFileSource: { ck_order_detail: 'entities.yaml' },
    });
    expect(
      reportMismatch.warnings.some(
        (w) => w.code === 'W_PARTITION_MISMATCH' && w.targetId === 'ck_order_detail',
      ),
    ).toBe(true);
    const healed = healWorkspace(reparsed, {
      rawEntityFileSource: { ck_order_detail: 'entities.yaml' },
    });
    expect(healed.fixedCount).toBeGreaterThanOrEqual(1);
    expect(healed.workspace.model.entities['ck_order_detail']).toBeDefined();
  });

  it('7 维度视图规则引擎严格隔离实体放置权限，并支持跨存储数据流连线规则', () => {
    const ws = createSeedWorkspace();
    ws.model.entities['cache_redis'] = {
      id: 'cache_redis',
      kind: 'cache',
      name: 'Redis Cache',
      tech: ['Redis 7.2'],
      spec: { engine: 'Redis 7.2', topology: 'Cluster' },
    };
    const cacheView: ViewDocument = {
      schemaVersion: SUPPORTED_SCHEMA_VERSION,
      id: 'view_cache_test',
      name: 'Redis Key-Space',
      kind: 'er',
      dataModelKind: 'cache',
      rootEntityId: 'cache_redis',
      nodes: {},
    };
    const eventView: ViewDocument = {
      schemaVersion: SUPPORTED_SCHEMA_VERSION,
      id: 'view_event_test',
      name: 'Event Bus Schema',
      kind: 'er',
      rootEntityId: 'mq_events', // 即便省略 dataModelKind，也应由 rootEntityId=queue 推导为 event_schema
      nodes: {},
    };
    const lineageView: ViewDocument = {
      schemaVersion: SUPPORTED_SCHEMA_VERSION,
      id: 'view_lineage_test',
      name: '跨存储数据血缘',
      kind: 'er',
      dataModelKind: 'lineage',
      nodes: {},
    };

    expect(resolveDataModelKind(ws.model, cacheView)).toBe('cache');
    expect(resolveViewContextKind(ws.model, cacheView)).toBe('cache_schema');
    expect(resolveDataModelKind(ws.model, eventView)).toBe('event');
    expect(resolveViewContextKind(ws.model, eventView)).toBe('event_schema');
    expect(resolveViewContextKind(ws.model, lineageView)).toBe('data_lineage');

    // Cache 视图仅允许 cache_key，且自动绑定 parentId = cache_redis
    const allowCk = canPlaceEntityInView(ws.model, cacheView, 'cache_key');
    expect(allowCk.allowed).toBe(true);
    expect(allowCk.autoParentId).toBe('cache_redis');
    expect(canPlaceEntityInView(ws.model, cacheView, 'service').allowed).toBe(false);
    expect(canPlaceEntityInView(ws.model, cacheView, 'table').allowed).toBe(false);

    // Event 视图仅允许 event_schema，且自动绑定 parentId = mq_events
    const allowEvt = canPlaceEntityInView(ws.model, eventView, 'event_schema');
    expect(allowEvt.allowed).toBe(true);
    expect(allowEvt.autoParentId).toBe('mq_events');
    expect(canPlaceEntityInView(ws.model, eventView, 'cache_key').allowed).toBe(false);

    // Data Lineage 视图同时允许 table / cache_key / event_schema，阻止 service / gateway
    expect(canPlaceEntityInView(ws.model, lineageView, 'table').allowed).toBe(true);
    expect(canPlaceEntityInView(ws.model, lineageView, 'cache_key').allowed).toBe(true);
    expect(canPlaceEntityInView(ws.model, lineageView, 'event_schema').allowed).toBe(true);
    expect(canPlaceEntityInView(ws.model, lineageView, 'service').allowed).toBe(false);
    expect(getViewRuleProfile(ws.model, lineageView).allowedEntityKinds).toEqual([
      'table',
      'cache_key',
      'event_schema',
    ]);

    // L1 系统架构图禁止直接拖入 cache_key / event_schema
    const l1View = Object.values(ws.views).find((v) => v.kind === 'architecture')!;
    expect(canPlaceEntityInView(ws.model, l1View, 'cache_key').allowed).toBe(false);
    expect(canPlaceEntityInView(ws.model, l1View, 'event_schema').allowed).toBe(false);

    // 跨存储数据流连线语义规则
    const ckEnt: BaseEntity<'cache_key'> = { id: 'ck_a', kind: 'cache_key', name: 'k' };
    const evtEnt: BaseEntity<'event_schema'> = { id: 'evt_a', kind: 'event_schema', name: 'e' };
    const tblEnt = ws.model.entities['tbl_orders']!;
    const svcEnt = ws.model.entities['svc_order']!;

    const tblToCk = evaluateRelationRule(tblEnt, ckEnt);
    expect(tblToCk.allowed).toBe(true);
    expect(tblToCk.defaultKind).toBe('data_rw');

    const tblToEvt = evaluateRelationRule(tblEnt, evtEnt);
    expect(tblToEvt.allowed).toBe(true);
    expect(tblToEvt.defaultKind).toBe('async');

    const evtToCk = evaluateRelationRule(evtEnt, ckEnt);
    expect(evtToCk.allowed).toBe(true);
    expect(evtToCk.defaultKind).toBe('async');

    const ckToSvc = evaluateRelationRule(ckEnt, svcEnt);
    expect(ckToSvc.allowed).toBe(false);
  });

  it('measureCardBounds 与独立 SVG 导出器支持 cache_key 与 event_schema 卡片渲染', () => {
    const ws = createSeedWorkspace();
    const ck: BaseEntity<'cache_key'> = {
      id: 'ck_hot_sku',
      kind: 'cache_key',
      name: '热点商品缓存',
      spec: { keyPattern: 'sku:stock:{sku_id}', dataStructure: 'hash', ttl: '10m' },
      members: [
        { id: 'col_sku_id', name: 'sku_id', kind: 'column', dataType: 'string', constraints: ['PK'] },
        { id: 'col_avail', name: 'available', kind: 'column', dataType: 'int', constraints: ['NN'] },
      ],
    };
    const evt: BaseEntity<'event_schema'> = {
      id: 'evt_stock_locked',
      kind: 'event_schema',
      name: '库存预扣事件',
      spec: { topicName: 'inventory.stock.locked', format: 'protobuf' },
      members: [
        { id: 'col_eid', name: 'event_id', kind: 'column', dataType: 'uuid', constraints: ['PK'] },
      ],
    };
    ws.model.entities[ck.id] = ck;
    ws.model.entities[evt.id] = evt;
    const lineageView: ViewDocument = {
      schemaVersion: SUPPORTED_SCHEMA_VERSION,
      id: 'view_lineage_svg',
      name: '库存数据流',
      kind: 'er',
      dataModelKind: 'lineage',
      nodes: {
        ck_hot_sku: { x: 100, y: 100 },
        evt_stock_locked: { x: 440, y: 100 },
      },
    };
    ws.views[lineageView.id] = lineageView;

    const ckBoundsStd = measureCardBounds(ck, 0, 0, 'standard', false);
    const ckBoundsCollapsed = measureCardBounds(ck, 0, 0, 'standard', true);
    expect(ckBoundsStd.height).toBeGreaterThan(ckBoundsCollapsed.height);

    const svgDark = generateStandaloneSvg(ws, lineageView.id, 'dark');
    const svgLight = generateStandaloneSvg(ws, lineageView.id, 'light');
    expect(svgDark.svg).toContain('sku:stock:{sku_id}');
    expect(svgDark.svg).toContain('HASH · 10m');
    expect(svgDark.svg).toContain('inventory.stock.loc');
    expect(svgDark.svg).toContain('PROTOBUF');
    expect(svgLight.svg).toContain('sku:stock:{sku_id}');
  });

  it('Store 端到端下钻、跨存储数据流连线与 Model/View 严格物理脏标隔离', async () => {
    const store = useWorkspaceStore.getState();

    // 1. 为 mq_events 创建 Event Schema 视图并新建事件契约
    const evtViewId = store.createView({
      name: 'Event Bus · Event 契约',
      kind: 'er',
      dataModelKind: 'event',
      rootEntityId: 'mq_events',
    });
    const createdEvtId = useWorkspaceStore.getState().createEntityAtPosition(
      'event_schema',
      160,
      180,
      {
        name: 'OrderCreated',
        topicName: 'trade.order.created.v1',
        format: 'json',
        partitionKey: 'order_id',
        dlqTopic: 'trade.order.created.dlq',
      },
    );
    expect(createdEvtId).not.toBeNull();
    const evtEntity = useWorkspaceStore.getState().workspace.model.entities[createdEvtId!];
    expect(evtEntity?.kind).toBe('event_schema');
    expect(evtEntity?.parentId).toBe('mq_events');

    // 2. 从 L1 调用 drillDownEntity('mq_events') 应直接跳转回该 Event 视图
    const l1Id = Object.values(useWorkspaceStore.getState().workspace.views).find(
      (v) => v.kind === 'architecture',
    )!.id;
    useWorkspaceStore.getState().setActiveView(l1Id);
    expect(useWorkspaceStore.getState().activeViewId).toBe(l1Id);
    expect(useWorkspaceStore.getState().drillDownEntity('mq_events')).toBe(true);
    expect(useWorkspaceStore.getState().activeViewId).toBe(evtViewId);

    // 3. 创建跨存储 Data Lineage 视图，把关系表 + 缓存键 + 事件契约同屏连线
    const lineageViewId = useWorkspaceStore.getState().createView({
      name: '订单数据血缘',
      kind: 'er',
      dataModelKind: 'lineage',
    });
    expect(useWorkspaceStore.getState().addEntityToActiveView('tbl_orders', { x: 100, y: 160 })).toBe(true);
    expect(useWorkspaceStore.getState().addEntityToActiveView(createdEvtId!, { x: 460, y: 160 })).toBe(true);
    const createdCkId = useWorkspaceStore.getState().createEntityAtPosition(
      'cache_key',
      820,
      160,
      {
        name: 'Order Detail',
        keyPattern: 'order:detail:{order_id}',
        dataStructure: 'hash',
        ttl: '30m',
        cachePattern: 'cache_aside',
      },
    );
    expect(createdCkId).not.toBeNull();

    // 表 -> 事件 (CDC / Outbox async), 表 -> 缓存键 (Redis data_rw)
    const relEvtId = useWorkspaceStore.getState().createRelationBetween('tbl_orders', createdEvtId!);
    const relCkId = useWorkspaceStore.getState().createRelationBetween('tbl_orders', createdCkId!);
    expect(relEvtId).not.toBeNull();
    expect(relCkId).not.toBeNull();
    expect(useWorkspaceStore.getState().workspace.model.relations[relEvtId!]?.kind).toBe('async');
    expect(useWorkspaceStore.getState().workspace.model.relations[relEvtId!]?.protocol).toBe('CDC / Outbox');
    expect(useWorkspaceStore.getState().workspace.model.relations[relCkId!]?.kind).toBe('data_rw');
    expect(useWorkspaceStore.getState().workspace.model.relations[relCkId!]?.protocol).toBe('Redis');

    // 4. 验证 Model/View 严格物理隔离：重置干净基线后，仅拖拽节点不脏标 model/*.yaml；仅改 TTL 不脏标 views/*.view.yaml
    await useWorkspaceStore.getState().flushPersistNow();
    await useWorkspaceStore.getState().resetVfsBaseline();

    // 仅拖拽节点 -> 仅脏标当前视图，model/*.yaml 为 Clean
    useWorkspaceStore.getState().commitNodeMove(createdCkId!, 900, 220);
    await useWorkspaceStore.getState().flushPersistNow();
    const dirtyAfterDrag = useWorkspaceStore
      .getState()
      .fileStatuses.filter((f) => f.dirty)
      .map((f) => f.path);
    expect(dirtyAfterDrag).toEqual([`views/${lineageViewId}.view.yaml`]);

    await useWorkspaceStore.getState().resetVfsBaseline();

    // 仅修改 cache_key 的 TTL -> 仅脏标 model/schemas.yaml，views/*.view.yaml 为 Clean
    useWorkspaceStore.getState().updateEntity(createdCkId!, (prev) => {
      if (prev.kind !== 'cache_key') return prev;
      return { ...prev, spec: { ...prev.spec, ttl: '1h' } };
    });
    await useWorkspaceStore.getState().flushPersistNow();
    const dirtyAfterSpec = useWorkspaceStore
      .getState()
      .fileStatuses.filter((f) => f.dirty)
      .map((f) => f.path);
    expect(dirtyAfterSpec).toEqual([WORKSPACE_FILE_PATHS.SCHEMAS]);
  });

  it('MCP Server 全链路打通：严格枚举校验、dataModelKind/defaultFlowId/lifelineOrder 视图管理、viewRules 强阻断、Flow.entryPoint 与 arch_get_data_models', async () => {
    const ws = createSeedWorkspace();
    ws.model.entities['cache_redis'] = {
      id: 'cache_redis',
      kind: 'cache',
      name: 'Redis Cache',
      tech: ['Redis 7.2'],
      spec: { engine: 'Redis 7.2', topology: 'Cluster' },
    };
    const { host, files } = createInMemoryMcpHost(serializeWorkspace(ws));
    const server = new ArchMcpServer(host);

    const callTool = async (name: string, args: Record<string, unknown>) =>
      parseMcpToolResult(
        await server.handleRequest({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name, arguments: args },
        }),
      );

    // 1. 严格枚举校验：cache_key.spec.dataStructure / event_schema.spec.format 传非法大小写立即报错
    const badCk = await callTool('arch_upsert_entity', {
      id: 'ck_bad_enum',
      kind: 'cache_key',
      name: 'Bad Key',
      spec: { dataStructure: 'Hash', cachePattern: 'Cache-Aside' },
    });
    expect(badCk.isError).toBe(true);
    expect(String(badCk.data['error'])).toContain('spec.dataStructure');

    const badEvt = await callTool('arch_upsert_entity', {
      id: 'evt_bad_enum',
      kind: 'event_schema',
      name: 'Bad Event',
      spec: { format: 'JSON' },
    });
    expect(badEvt.isError).toBe(true);
    expect(String(badEvt.data['error'])).toContain('spec.format');

    // 2. 合法创建 cache_key & event_schema + 跨存储数据流关系，仅落盘 model/schemas.yaml & model/relations.yaml
    const okCk = await callTool('arch_upsert_entity', {
      id: 'ck_mcp_order',
      kind: 'cache_key',
      name: '订单缓存键',
      parentId: 'cache_redis',
      spec: {
        keyPattern: 'order:detail:{order_id}',
        dataStructure: 'hash',
        ttl: '30m',
        cachePattern: 'cache_aside',
        evictionSafe: true,
      },
      members: [{ id: 'col_ck_oid', name: 'order_id', kind: 'column', dataType: 'uuid', constraints: ['PK'] }],
    });
    expect(okCk.isError).toBe(false);
    expect(okCk.data['writtenFiles']).toEqual([WORKSPACE_FILE_PATHS.SCHEMAS]);

    const okEvt = await callTool('arch_upsert_entity', {
      id: 'evt_mcp_created',
      kind: 'event_schema',
      name: '订单创建事件契约',
      parentId: 'mq_events',
      spec: {
        topicName: 'trade.order.created.v1',
        format: 'json',
        partitionKey: 'order_id',
        dlqTopic: 'trade.order.created.dlq',
      },
      members: [{ id: 'col_ev_id', name: 'event_id', kind: 'column', dataType: 'uuid', constraints: ['PK'] }],
    });
    expect(okEvt.isError).toBe(false);
    expect(files[WORKSPACE_FILE_PATHS.SCHEMAS]).toContain('ck_mcp_order');
    expect(files[WORKSPACE_FILE_PATHS.SCHEMAS]).toContain('evt_mcp_created');
    expect(files[WORKSPACE_FILE_PATHS.ENTITIES]).not.toContain('ck_mcp_order');

    const relCk = await callTool('arch_upsert_relation', {
      id: 'rel_tbl_to_ck_mcp',
      kind: 'data_rw',
      sourceEntityId: 'tbl_orders',
      targetEntityId: 'ck_mcp_order',
      protocol: 'Redis',
      label: '缓存回源',
    });
    const relEvt = await callTool('arch_upsert_relation', {
      id: 'rel_tbl_to_evt_mcp',
      kind: 'async',
      sourceEntityId: 'tbl_orders',
      targetEntityId: 'evt_mcp_created',
      protocol: 'CDC / Outbox',
      label: '变更事件',
    });
    expect(relCk.isError).toBe(false);
    expect(relEvt.isError).toBe(false);

    // 3. arch_manage_view：创建 Cache / Lineage / Sequence 视图并严格执行 7 维度 viewRules 治理
    const blockedCacheView = await callTool('arch_manage_view', {
      viewId: 'view_cache_mcp',
      name: 'Redis Key-Space',
      kind: 'er',
      dataModelKind: 'cache',
      rootEntityId: 'cache_redis',
      addNodeIds: ['svc_order'],
    });
    expect(blockedCacheView.isError).toBe(true);
    expect(String(blockedCacheView.data['error'])).toContain('View governance rule blocked');

    const okCacheView = await callTool('arch_manage_view', {
      viewId: 'view_cache_mcp',
      name: 'Redis Key-Space',
      kind: 'er',
      dataModelKind: 'cache',
      rootEntityId: 'cache_redis',
      addNodeIds: ['ck_mcp_order'],
    });
    expect(okCacheView.isError).toBe(false);
    expect(okCacheView.data['writtenFiles']).toEqual(['views/view_cache_mcp.view.yaml']);
    expect(files['views/view_cache_mcp.view.yaml']).toContain('dataModelKind: cache');

    const okLineageView = await callTool('arch_manage_view', {
      viewId: 'view_lineage_mcp',
      name: '跨存储数据血缘',
      kind: 'er',
      dataModelKind: 'lineage',
      addNodeIds: ['tbl_orders', 'ck_mcp_order', 'evt_mcp_created'],
    });
    expect(okLineageView.isError).toBe(false);
    expect(files['views/view_lineage_mcp.view.yaml']).toContain('dataModelKind: lineage');

    const blockedLineageSvc = await callTool('arch_manage_view', {
      viewId: 'view_lineage_mcp',
      addNodeIds: ['svc_order'],
    });
    expect(blockedLineageSvc.isError).toBe(true);

    // 4. arch_upsert_flow 支持 entryPoint（含合法校验与接口时序绑定）+ arch_manage_view 绑定 defaultFlowId & lifelineOrder
    const badEntryFlow = await callTool('arch_upsert_flow', {
      id: 'flow_mcp_bad',
      name: '无效入口',
      entryPoint: { entityId: 'svc_order', memberId: 'ep_not_exists' },
      steps: [],
    });
    expect(badEntryFlow.isError).toBe(true);

    const okFlow = await callTool('arch_upsert_flow', {
      id: 'flow_mcp_order',
      name: '创建订单接口时序',
      entryPoint: { entityId: 'svc_order', memberId: 'ep_create_order' },
      criticality: 'P0',
      steps: [{ order: 1, relationId: 'rel_gw_create_order', branch: 'main' }],
    });
    expect(okFlow.isError).toBe(false);

    const okSeqView = await callTool('arch_manage_view', {
      viewId: 'view_seq_mcp',
      name: '下单时序视图',
      kind: 'flow',
      defaultFlowId: 'flow_mcp_order',
      lifelineOrder: ['gw_api', 'svc_order', 'mq_events'],
    });
    expect(okSeqView.isError).toBe(false);
    expect(files['views/view_seq_mcp.view.yaml']).toContain('defaultFlowId: flow_mcp_order');
    expect(files['views/view_seq_mcp.view.yaml']).toContain('lifelineOrder:');

    // 5. arch_get_data_models / arch_get_summary / arch_get_flow_trace / arch_auto_layout (populateMissing 遵循 viewRules)
    const dataModels = await callTool('arch_get_data_models', {});
    expect(dataModels.isError).toBe(false);
    const dmCounts = dataModels.data['counts'] as Record<string, number>;
    expect(dmCounts['tables']).toBeGreaterThanOrEqual(2);
    expect(dmCounts['cacheKeys']).toBe(1);
    expect(dmCounts['eventSchemas']).toBe(1);
    expect(dmCounts['lineageRelations']).toBeGreaterThanOrEqual(2);

    const traceRes = await callTool('arch_get_flow_trace', { flowId: 'flow_mcp_order' });
    expect(traceRes.isError).toBe(false);
    const tracedFlows = traceRes.data['flows'] as Array<{ entryPoint?: { entityId: string; memberId?: string } }>;
    expect(tracedFlows[0]?.entryPoint).toEqual({ entityId: 'svc_order', memberId: 'ep_create_order' });

    const summaryRes = await callTool('arch_get_summary', {});
    expect(summaryRes.isError).toBe(false);
    const summaryViews = summaryRes.data['views'] as Array<{ id: string; contextKind: string; dataModelKind: string | null }>;
    expect(summaryViews.find((v) => v.id === 'view_cache_mcp')?.contextKind).toBe('cache_schema');
    expect(summaryViews.find((v) => v.id === 'view_lineage_mcp')?.dataModelKind).toBe('lineage');
    expect(summaryViews.find((v) => v.id === 'view_seq_mcp')?.contextKind).toBe('flow_sequence');

    // arch_auto_layout populateMissing on L1 architecture view MUST NOT pull cache_key / event_schema / table in
    const l1Id = Object.values(ws.views).find((v) => v.kind === 'architecture')!.id;
    const layoutRes = await callTool('arch_auto_layout', {
      viewId: l1Id,
      populateMissing: true,
      dryRun: true,
    });
    expect(layoutRes.isError).toBe(false);
    const l1Diff = (layoutRes.data['diffs'] as Record<string, string[]>)[`views/${l1Id}.view.yaml`] ?? [];
    expect(l1Diff.join('\n')).not.toContain('ck_mcp_order');
    expect(l1Diff.join('\n')).not.toContain('evt_mcp_created');
  });

  it('L2 业务域下钻视图自动投影跨域上下游边界桩（不污染 view.nodes 且已手动放入画布的外部节点不重复生桩）', () => {
    const ws = createSeedWorkspace();
    const l2View: ViewDocument = {
      schemaVersion: SUPPORTED_SCHEMA_VERSION,
      id: 'view_l2_trade',
      name: '核心交易域 · 内部架构',
      kind: 'architecture',
      rootEntityId: 'dom_trade',
      nodes: {
        svc_order: { x: 180, y: 160 },
        svc_inventory: { x: 460, y: 120 },
        svc_payment: { x: 460, y: 260 },
      },
    };

    const ctx = computeServiceBoundaryContext(ws.model, l2View, 'standard');
    expect(ctx).not.toBeNull();
    expect(ctx?.boundaryLevel).toBe('l2_domain');
    expect(ctx?.hostEntity.id).toBe('dom_trade');
    // 上游域外入口 gw_api 自动投影在左侧
    expect(ctx?.upstreamStubs.some((s) => s.entityId === 'gw_api')).toBe(true);
    // 下游域外依赖（如 ext_pay_channel / db_order_pg / mq_events 中不在 dom_trade 下的实体）自动投影在右侧
    expect((ctx?.downstreamStubs.length ?? 0)).toBeGreaterThanOrEqual(1);
    // 绝不篡改 view.nodes
    expect(l2View.nodes['gw_api']).toBeUndefined();

    // 若用户手动把 gw_api 放入 L2 画布，则不再生成重复的 gw_api 边界桩
    const l2WithManualGw: ViewDocument = {
      ...l2View,
      nodes: { ...l2View.nodes, gw_api: { x: 20, y: 160 } },
    };
    const ctxManual = computeServiceBoundaryContext(ws.model, l2WithManualGw, 'standard');
    expect(ctxManual?.upstreamStubs.some((s) => s.entityId === 'gw_api')).toBe(false);
  });

  it('架构视图树严格构建 L1 -> L2 -> L3 语义三级缩进与三级面包屑，且同级 L2 永排在 L3 之前', () => {
    const ws = createSeedWorkspace();
    // svc_order 属于 dom_trade；gw_api 不属于任何 domain
    ws.views['view_l3_order'] = {
      schemaVersion: SUPPORTED_SCHEMA_VERSION,
      id: 'view_l3_order',
      name: 'Order Service',
      kind: 'architecture',
      rootEntityId: 'svc_order',
      nodes: {},
    };
    ws.views['view_l3_gw'] = {
      schemaVersion: SUPPORTED_SCHEMA_VERSION,
      id: 'view_l3_gw',
      name: 'API Gateway',
      kind: 'architecture',
      rootEntityId: 'gw_api',
      nodes: {},
    };
    ws.views['view_l2_trade'] = {
      schemaVersion: SUPPORTED_SCHEMA_VERSION,
      id: 'view_l2_trade',
      name: '核心交易域',
      kind: 'architecture',
      rootEntityId: 'dom_trade',
      nodes: { svc_order: { x: 120, y: 120 } },
    };

    const tree = buildArchitectureViewTree(ws.model, ws.views);
    // 期望顺序与缩进：L1 (0) -> L2 核心交易域 (1) -> L3 Order Service (2) -> L3 API Gateway (1)
    expect(tree.map((r) => ({ id: r.view.id, depth: r.depth, level: r.level }))).toEqual([
      { id: 'view_l1_system', depth: 0, level: 'l1' },
      { id: 'view_l2_trade', depth: 1, level: 'l2' },
      { id: 'view_l3_order', depth: 2, level: 'l3' },
      { id: 'view_l3_gw', depth: 1, level: 'l3' },
    ]);

    // 三级面包屑：L1 系统上下文 > 核心交易域 > Order Service
    const crumbs = buildViewBreadcrumbs(ws.model, ws.views, ws.views['view_l3_order']);
    expect(crumbs.map((c) => c.id)).toEqual(['view_l1_system', 'view_l2_trade', 'view_l3_order']);
  });
});
