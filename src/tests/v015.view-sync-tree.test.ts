import { describe, expect, it } from 'vitest';
import { computeSequenceLayout } from '../core/engine/sequenceLayout';
import { buildViewBreadcrumbs, resolveViewDisplayName } from '../core/engine/viewRules';
import {
  buildDataViewSyncList,
  buildSequenceViewSyncTree,
  resolveEntityDomain,
} from '../core/engine/viewSyncTree';
import { createSeedWorkspace } from '../core/schema/seedWorkspace';
import { useWorkspaceStore } from '../store/useWorkspaceStore';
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

  it('L1 域框内新建实体自动归入业务域并同步至 L2，且 assignEntitiesToDomain 支持归入/迁移/移出与撤销', () => {
    const store = useWorkspaceStore.getState();
    const l1Id = store.workspace.config.defaultViewId;
    store.setActiveView(l1Id);

    // 为种子工作区的 TRADE DOMAIN 视觉分组创建 L2 视图
    const tradeGroup = useWorkspaceStore.getState().workspace.views[l1Id]?.visualGroups?.[0];
    expect(tradeGroup).toBeDefined();
    const l2ViewId = store.openOrCreateDomainL2View(tradeGroup!.id);
    expect(l2ViewId).not.toBeNull();
    const tradeDomainId = useWorkspaceStore.getState().workspace.views[l2ViewId!]!.rootEntityId!;
    expect(tradeDomainId).toBeDefined();

    // 回到 L1，在 TRADE DOMAIN 框内直接新建一个 Redis 缓存：自动挂 parentId 并同步写入 L2 视图
    store.setActiveView(l1Id);
    const createdInBoxId = store.createEntityAtPosition(
      'cache',
      tradeGroup!.x + 80,
      tradeGroup!.y + 80,
    );
    expect(createdInBoxId).not.toBeNull();
    expect(useWorkspaceStore.getState().workspace.model.entities[createdInBoxId!]?.parentId).toBe(
      tradeDomainId,
    );
    expect(useWorkspaceStore.getState().workspace.views[l2ViewId!]?.nodes[createdInBoxId!]).toBeDefined();

    // 在 L1 域框外部新建一个服务，再通过 assignEntitiesToDomain 一键归入该域并同步入 L2
    const outsideId = store.createEntityAtPosition('service', tradeGroup!.x + tradeGroup!.width + 300, 120);
    expect(outsideId).not.toBeNull();
    expect(useWorkspaceStore.getState().workspace.model.entities[outsideId!]?.parentId).toBeUndefined();
    expect(useWorkspaceStore.getState().workspace.views[l2ViewId!]?.nodes[outsideId!]).toBeUndefined();

    const assignedCount = store.assignEntitiesToDomain([outsideId!], tradeDomainId);
    expect(assignedCount).toBe(1);
    expect(useWorkspaceStore.getState().workspace.model.entities[outsideId!]?.parentId).toBe(
      tradeDomainId,
    );
    expect(useWorkspaceStore.getState().workspace.views[l2ViewId!]?.nodes[outsideId!]).toBeDefined();

    // 一键移出业务域：清除 parentId 并同步从 L2 移除
    const removedCount = store.assignEntitiesToDomain([outsideId!], null);
    expect(removedCount).toBe(1);
    expect(useWorkspaceStore.getState().workspace.model.entities[outsideId!]?.parentId).toBeUndefined();
    expect(useWorkspaceStore.getState().workspace.views[l2ViewId!]?.nodes[outsideId!]).toBeUndefined();

    // 撤销移出操作：应同时恢复 parentId 与 L2 视图节点
    store.undo();
    expect(useWorkspaceStore.getState().workspace.model.entities[outsideId!]?.parentId).toBe(
      tradeDomainId,
    );
    expect(useWorkspaceStore.getState().workspace.views[l2ViewId!]?.nodes[outsideId!]).toBeDefined();
  });

  it('多域同名服务自动按「公共未分域置顶 → 业务域升序」分组消歧，并在时序图中生成跨城泳道横条与防环保护', () => {
    const ws = createSeedWorkspace();
    ws.model.entities = {
      gw_ingress: { id: 'gw_ingress', kind: 'gateway', name: 'Ingress' },
      dom_paas: { id: 'dom_paas', kind: 'domain', name: 'Paas' },
      dom_saas: { id: 'dom_saas', kind: 'domain', name: 'Saas' },
      gw_paas: { id: 'gw_paas', kind: 'gateway', name: 'gateway', parentId: 'dom_paas' },
      svc_authz_paas: {
        id: 'svc_authz_paas',
        kind: 'service',
        name: 'authz-server',
        parentId: 'dom_paas',
      },
      gw_saas: { id: 'gw_saas', kind: 'gateway', name: 'gateway', parentId: 'dom_saas' },
      svc_authz_saas: {
        id: 'svc_authz_saas',
        kind: 'service',
        name: 'authz-server',
        parentId: 'dom_saas',
      },
      // 人工构造异常 parentId 环，校验 resolveEntityDomain 绝不死循环
      svc_cycle_a: { id: 'svc_cycle_a', kind: 'service', name: 'cycle-a', parentId: 'svc_cycle_b' },
      svc_cycle_b: { id: 'svc_cycle_b', kind: 'service', name: 'cycle-b', parentId: 'svc_cycle_a' },
    };
    ws.model.relations = {
      rel_1: {
        id: 'rel_1',
        kind: 'sync',
        source: { entityId: 'gw_ingress' },
        target: { entityId: 'gw_saas' },
        protocol: 'HTTP/2',
      },
      rel_2: {
        id: 'rel_2',
        kind: 'sync',
        source: { entityId: 'gw_saas' },
        target: { entityId: 'gw_paas' },
        protocol: 'gRPC',
      },
      rel_3: {
        id: 'rel_3',
        kind: 'sync',
        source: { entityId: 'gw_paas' },
        target: { entityId: 'svc_authz_paas' },
        protocol: 'gRPC',
      },
    };
    ws.model.flows = {
      flow_cross_domain: {
        id: 'flow_cross_domain',
        name: '跨城鉴权链路',
        steps: [
          { order: 1, relationId: 'rel_1' },
          { order: 2, relationId: 'rel_2' },
          { order: 3, relationId: 'rel_3' },
        ],
      },
    };

    // 防环校验
    expect(resolveEntityDomain(ws.model, 'svc_cycle_a')).toBeNull();
    expect(resolveEntityDomain(ws.model, 'gw_paas')?.domainName).toBe('Paas');

    // 视图树时序按「公共置顶 → Paas → Saas」分组，同名服务标记 hasNameCollision
    const tree = buildSequenceViewSyncTree(ws.model, {});
    expect(tree.hasDomains).toBe(true);
    expect(tree.domainBuckets.map((b) => b.domainName)).toEqual(['公共 / 顶层', 'Paas', 'Saas']);
    expect(tree.domainBuckets[0]?.isShared).toBe(true);
    expect(tree.domainBuckets[0]?.groups[0]?.entityId).toBe('gw_ingress');

    const paasGw = tree.domainBuckets[1]?.groups.find((g) => g.entityId === 'gw_paas');
    const saasGw = tree.domainBuckets[2]?.groups.find((g) => g.entityId === 'gw_saas');
    expect(paasGw?.hasNameCollision).toBe(true);
    expect(saasGw?.hasNameCollision).toBe(true);

    // 跨城时序图布局自动生成 3 个顶部泳道横条（公共 / 域外 -> Saas -> Paas）并标记重名生命线
    const seqLayout = computeSequenceLayout(ws.model, ws.model.flows['flow_cross_domain']!);
    expect(seqLayout.domainLanes.map((l) => l.domainName)).toEqual([
      '公共 / 域外',
      'Saas',
      'Paas',
    ]);
    expect(seqLayout.domainLanes[2]?.startColumn).toBe(2);
    expect(seqLayout.domainLanes[2]?.endColumn).toBe(3);
    expect(seqLayout.lifelines.find((l) => l.entityId === 'gw_paas')?.hasNameCollision).toBe(true);
    expect(seqLayout.lifelines.find((l) => l.entityId === 'gw_saas')?.domainName).toBe('Saas');
  });
});
