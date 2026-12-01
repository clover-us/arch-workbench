import { describe, expect, it } from 'vitest';
import { buildViewBreadcrumbs, resolveViewDisplayName } from '../core/engine/viewRules';
import {
  buildDataViewSyncList,
  buildSequenceViewSyncTree,
} from '../core/engine/viewSyncTree';
import { createSeedWorkspace } from '../core/schema/seedWorkspace';
import { formatBytes, formatDownloadSpeed } from '../utils/updateChecker';

describe('v0.15 · 左侧视图面板「数据 / 时序」与架构语义实时同步树', () => {
  it('buildDataViewSyncList 自动为未建模的 DB/Cache/Queue 生成虚拟占位，创建视图后自动转正，删除实体后自动消失', () => {
    const ws = createSeedWorkspace();

    // 初始种子工作区：db_order 已有 ER 视图，mq_events 尚无独立 Event 视图
    const initial = buildDataViewSyncList(ws.model, ws.views);
    expect(initial.materializedViews.map((v) => v.id)).toContain('view_er_order_db');
    expect(initial.placeholders.map((p) => p.entityId)).toEqual(['mq_events']);
    expect(initial.placeholders[0]?.badgeLabel).toBe('EVENT');

    // 在架构中新增 Redis 缓存与支付库（尚未创建数据视图 -> 立即出现对应占位，不写 views/）
    ws.model.entities['cache_session'] = {
      id: 'cache_session',
      kind: 'cache',
      name: 'Session Redis',
    };
    ws.model.entities['db_payment'] = {
      id: 'db_payment',
      kind: 'database',
      name: 'Payment DB',
    };

    const afterAdd = buildDataViewSyncList(ws.model, ws.views);
    expect(afterAdd.placeholders.map((p) => p.entityId)).toEqual([
      'db_payment',
      'cache_session',
      'mq_events',
    ]);
    expect(afterAdd.placeholders.find((p) => p.entityId === 'cache_session')?.dataModelKind).toBe(
      'cache',
    );

    // 按需创建 Session Redis 视图后，占位自动转正进入 materializedViews
    ws.views['view_cache_session'] = {
      schemaVersion: '0.2',
      id: 'view_cache_session',
      name: 'Session Redis · Cache Key-Space',
      kind: 'er',
      dataModelKind: 'cache',
      rootEntityId: 'cache_session',
      nodes: {},
    };
    const afterMaterialize = buildDataViewSyncList(ws.model, ws.views);
    expect(afterMaterialize.materializedViews.map((v) => v.id)).toContain('view_cache_session');
    expect(afterMaterialize.placeholders.map((p) => p.entityId)).not.toContain('cache_session');

    // 删除 Payment DB 实体后，占位同步消失
    delete ws.model.entities['db_payment'];
    const afterDelete = buildDataViewSyncList(ws.model, ws.views);
    expect(afterDelete.placeholders.map((p) => p.entityId)).not.toContain('db_payment');
  });

  it('buildSequenceViewSyncTree 自动按架构 Gateway/Service 同步归组，支持接口待建模与全局链路兼容', () => {
    const ws = createSeedWorkspace();

    // 在架构中新增一个新服务，验证时序分组自动同步出现
    ws.model.entities['svc_risk'] = {
      id: 'svc_risk',
      kind: 'service',
      name: 'Risk Service',
      members: [
        { id: 'ep_risk_check', name: 'POST /risk/check', kind: 'endpoint' },
      ],
    };

    // 给 Order Service 的 CreateOrder 绑定一条时序链路
    ws.model.flows['flow_ep_create_order'] = {
      id: 'flow_ep_create_order',
      name: 'CreateOrder 接口时序',
      entryPoint: { entityId: 'svc_order', memberId: 'ep_create_order' },
      steps: [{ order: 1, relationId: 'rel_gw_create_order' }],
    };

    // 新增一条独立的全局时序视图
    ws.views['view_seq_global'] = {
      schemaVersion: '0.2',
      id: 'view_seq_global',
      name: 'Sequence',
      kind: 'flow',
      defaultFlowId: 'flow_place_order',
      nodes: {},
    };

    const tree = buildSequenceViewSyncTree(ws.model, ws.views);
    const serviceIds = tree.serviceGroups.map((g) => g.entityId);
    expect(serviceIds[0]).toBe('gw_api'); // gateway 优先
    expect(serviceIds).toContain('svc_order');
    expect(serviceIds).toContain('svc_risk');

    const orderGroup = tree.serviceGroups.find((g) => g.entityId === 'svc_order')!;
    expect(orderGroup.items.some((i) => i.flowId === 'flow_ep_create_order')).toBe(true);
    // 已绑定时序的 ep_create_order 不应重复出现在 unmodeledEndpoints
    expect(orderGroup.unmodeledEndpoints.some((e) => e.memberId === 'ep_create_order')).toBe(
      false,
    );
    // 未绑定时序的其他接口保留在 unmodeledEndpoints 中，支持一键生成
    expect(orderGroup.unmodeledEndpoints.length).toBeGreaterThanOrEqual(1);

    const riskGroup = tree.serviceGroups.find((g) => g.entityId === 'svc_risk')!;
    expect(riskGroup.unmodeledEndpoints.map((e) => e.name)).toEqual(['POST /risk/check']);

    // 全局时序视图与其余未绑定服务的全局链路均无遗漏且不重复
    expect(tree.globalViews.map((v) => v.id)).toEqual(['view_seq_global']);
    expect(tree.globalFlows.map((f) => f.id)).not.toContain('flow_place_order');
    expect(tree.globalFlows.map((f) => f.id)).toContain('flow_refund');
  });

  it('resolveViewDisplayName 与面包屑实时读取业务域/服务实体最新名称（零视图脏写）', () => {
    const ws = createSeedWorkspace();
    ws.model.entities['dom_saas'] = {
      id: 'dom_saas',
      kind: 'domain',
      name: 'Domain 1',
    };
    ws.views['view_l2_saas'] = {
      schemaVersion: '0.2',
      id: 'view_l2_saas',
      name: 'Domain 1 · L2 域架构',
      kind: 'architecture',
      rootEntityId: 'dom_saas',
      nodes: {},
    };
    ws.views['view_l3_order'] = {
      schemaVersion: '0.2',
      id: 'view_l3_order',
      name: 'Order Service · L3 内部组件',
      kind: 'architecture',
      rootEntityId: 'svc_order',
      nodes: {},
    };

    // 重命名语义实体后（不修改 view.name 字段），实时显示名与面包屑立刻同步
    ws.model.entities['dom_saas'].name = 'SAAS';
    ws.model.entities['svc_order']!.name = 'Order Core';

    expect(resolveViewDisplayName(ws.model, ws.views['view_l2_saas'])).toBe('SAAS');
    expect(resolveViewDisplayName(ws.model, ws.views['view_l3_order'])).toBe('Order Core');
    // 顶层无 rootEntityId 的 L1 视图保持自身 view.name
    const defaultView = ws.views[ws.config.defaultViewId]!;
    expect(resolveViewDisplayName(ws.model, defaultView)).toBe(defaultView.name);

    const crumbs = buildViewBreadcrumbs(ws.model, ws.views, ws.views['view_l2_saas']!);
    expect(crumbs[crumbs.length - 1]?.name).toBe('SAAS');

    // 格式化下载体积与速率工具纯函数校验
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(formatBytes(18 * 1024 * 1024)).toBe('18.00 MB');
    expect(formatDownloadSpeed(2.5 * 1024 * 1024)).toBe('2.50 MB/s');
    expect(formatDownloadSpeed(null)).toBe('');
  });
});
