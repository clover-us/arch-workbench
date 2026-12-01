import { describe, expect, it } from 'vitest';
import {
  collectDescendantIds,
  computeServiceBoundaryContext,
} from '../core/engine/boundaryContext';
import { projectView } from '../core/engine/projection';
import {
  computeEndpointCallStats,
  computeSequenceLayout,
  generateEndpointFlowDraft,
} from '../core/engine/sequenceLayout';
import {
  deserializeWorkspaceWithDiagnostics,
  serializeWorkspace,
} from '../core/engine/serializer';
import { generateSequenceSvg, generateStandaloneSvg } from '../core/engine/svgExporter';
import {
  canPlaceEntityInView,
  evaluateRelationRule,
  getViewRuleProfile,
} from '../core/engine/viewRules';
import { createSeedWorkspace } from '../core/schema/seedWorkspace';
import type { Flow, ViewDocument } from '../core/schema/types';
import { useWorkspaceStore } from '../store/useWorkspaceStore';

describe('v0.11 · 业务链路时序图视图 (Sequence View) + 服务内部组件下钻 (L3 Boundary)', () => {
  it('computeSequenceLayout 按首次出现顺序排布生命线，并确定性生成 PAR / LOOP / ALT / FALLBACK 组合框与自调用', () => {
    const ws = createSeedWorkspace();
    // 新增一条自调用关系用于验证自调用消息布局
    ws.model.relations['rel_order_self_validate'] = {
      id: 'rel_order_self_validate',
      source: { entityId: 'svc_order' },
      target: { entityId: 'svc_order' },
      kind: 'sync',
      protocol: 'Internal',
      label: '校验幂等单号',
    };

    const richFlow: Flow = {
      id: 'flow_rich_seq',
      name: '复杂编排下单链路',
      category: '交易核心',
      criticality: 'P0',
      trigger: 'POST /api/v1/orders',
      steps: [
        { order: 1, relationId: 'rel_gw_create_order', note: '提交订单请求' },
        { order: 2, relationId: 'rel_order_self_validate', note: '本地幂等校验' },
        {
          order: 3,
          relationId: 'rel_inv_lock',
          note: '锁定库存',
          loop: { kind: 'retry', maxAttempts: 3, over: 'stock_items' },
        },
        // 同 order = 4 形成并行 PAR 框
        { order: 4, relationId: 'rel_pay_charge', note: '发起支付预扣' },
        { order: 4, relationId: 'rel_order_write_orders', note: '落库主单', condition: 'amount > 0' },
        {
          order: 5,
          relationId: 'rel_order_pub_created',
          note: '补偿降级投递',
          branch: 'fallback',
        },
        // 悬空关系必须软容错跳过，绝不抛错
        { order: 6, relationId: 'rel_non_existent_dangling' },
      ],
    };

    const layout1 = computeSequenceLayout(ws.model, richFlow);
    const layout2 = computeSequenceLayout(ws.model, richFlow);

    expect(JSON.stringify(layout1)).toBe(JSON.stringify(layout2));
    expect(layout1.skippedStepCount).toBe(1);
    expect(layout1.messages).toHaveLength(6);

    // 生命线必须按首次出现顺序排列
    expect(layout1.lifelines.map((l) => l.entityId)).toEqual([
      'gw_api',
      'svc_order',
      'svc_inventory',
      'svc_payment',
      'tbl_orders',
      'mq_events',
    ]);

    // 验证自调用消息几何特征
    const selfMsg = layout1.messages.find((m) => m.relationId === 'rel_order_self_validate');
    expect(selfMsg).toBeDefined();
    expect(selfMsg?.isSelfCall).toBe(true);
    expect(selfMsg?.fromX).toBe(selfMsg?.toX);

    // 验证四类控制流组合框全部生成
    const frameKinds = new Set(layout1.frames.map((f) => f.kind));
    expect(frameKinds.has('par')).toBe(true);
    expect(frameKinds.has('loop')).toBe(true);
    expect(frameKinds.has('alt')).toBe(true);
    expect(frameKinds.has('fallback')).toBe(true);
    expect(layout1.activations.length).toBeGreaterThan(0);
  });

  it('generateSequenceSvg 与 generateStandaloneSvg(kind=flow) 输出确定性暗/亮双主题高锐度 SVG', () => {
    const ws = createSeedWorkspace();
    const flowId = Object.keys(ws.model.flows)[0]!;
    const flow = ws.model.flows[flowId]!;

    const dark1 = generateSequenceSvg(ws, flowId, 'dark');
    const dark2 = generateSequenceSvg(ws, flowId, 'dark');
    const light = generateSequenceSvg(ws, flowId, 'light');

    expect(dark1.svg).toBe(dark2.svg);
    expect(dark1.width).toBeGreaterThanOrEqual(640);
    expect(dark1.height).toBeGreaterThanOrEqual(360);
    expect(dark1.svg).toContain('<svg ');
    expect(dark1.svg).toContain(flow.name);
    expect(dark1.svg).toContain('API Gateway');
    expect(dark1.svg).toContain('Order Service');
    expect(light.svg).toContain('#F8FAFC');
    expect(dark1.svg).toContain('#0B0F17');

    // 创建持久化 flow 视图后，generateStandaloneSvg 应自动委托给时序图导出器
    const seqView: ViewDocument = {
      schemaVersion: '0.2',
      id: 'view_seq_checkout',
      name: '下单时序图',
      kind: 'flow',
      defaultFlowId: flowId,
      nodes: {},
    };
    ws.views[seqView.id] = seqView;

    const delegated = generateStandaloneSvg(ws, seqView.id, 'dark');
    expect(delegated.svg).toBe(dark1.svg);
  });

  it('computeServiceBoundaryContext 为服务 L3 视图派生容器、暴露端点与上下游外部上下文桩，且防 parentId 成环', () => {
    const ws = createSeedWorkspace();

    // 普通 L1 视图不启用服务边界投影
    const l1View = Object.values(ws.views).find(
      (v) => v.kind === 'architecture' && v.rootEntityId === undefined,
    )!;
    expect(computeServiceBoundaryContext(ws.model, l1View, 'standard')).toBeNull();

    // ER 数据库视图不启用服务边界投影
    const erView = Object.values(ws.views).find((v) => v.kind === 'er')!;
    expect(computeServiceBoundaryContext(ws.model, erView, 'detail')).toBeNull();

    // 创建 Order Service L3 内部组件视图
    const svcL3View: ViewDocument = {
      schemaVersion: '0.2',
      id: 'view_svc_order_l3',
      name: 'Order Service · L3 内部组件',
      kind: 'architecture',
      rootEntityId: 'svc_order',
      nodes: {},
    };

    const ctx = computeServiceBoundaryContext(ws.model, svcL3View, 'standard');
    expect(ctx).not.toBeNull();
    expect(ctx?.hostEntity.id).toBe('svc_order');
    expect(ctx?.scopeRect.width).toBeGreaterThanOrEqual(420);

    // 上游调用方应包含 gw_api，下游依赖应包含 db_order / svc_inventory / svc_payment / mq_events
    const upstreamIds = (ctx?.upstreamStubs ?? []).map((s) => s.entityId);
    const downstreamIds = (ctx?.downstreamStubs ?? []).map((s) => s.entityId);
    expect(upstreamIds).toContain('gw_api');
    expect(downstreamIds).toContain('db_order');
    expect(downstreamIds).toContain('svc_inventory');
    expect(downstreamIds).toContain('svc_payment');
    expect(downstreamIds).toContain('mq_events');

    // 验证 collectDescendantIds 遇到 parentId 互指成环时安全终止
    ws.model.entities['cmp_cycle_a'] = {
      id: 'cmp_cycle_a',
      kind: 'component',
      name: 'Cycle A',
      parentId: 'cmp_cycle_b',
    };
    ws.model.entities['cmp_cycle_b'] = {
      id: 'cmp_cycle_b',
      kind: 'component',
      name: 'Cycle B',
      parentId: 'cmp_cycle_a',
    };
    const descendants = collectDescendantIds('svc_order', ws.model.entities);
    expect(descendants.has('svc_order')).toBe(true);
    expect(descendants.has('cmp_cycle_a')).toBe(false);
  });

  it('Store 契约：瞬态时序预览 0 脏盘、服务 L3 预设新建自动归属 parentId、保存时序视图仅脏标 .view.yaml', async () => {
    await useWorkspaceStore.getState().flushPersistNow();
    await useWorkspaceStore.getState().resetVfsBaseline();

    // 1. 瞬态切换时序图预览模式绝不脏标任何文件
    const flowId = Object.keys(useWorkspaceStore.getState().workspace.model.flows)[0]!;
    useWorkspaceStore.getState().setActiveFlow(flowId);
    useWorkspaceStore.getState().setSequencePreviewMode(true);
    expect(useWorkspaceStore.getState().sequencePreviewMode).toBe(true);
    expect(
      useWorkspaceStore.getState().fileStatuses.filter((f) => f.dirty),
    ).toHaveLength(0);
    useWorkspaceStore.getState().setSequencePreviewMode(false);
    expect(
      useWorkspaceStore.getState().fileStatuses.filter((f) => f.dirty),
    ).toHaveLength(0);

    // 2. 创建持久化时序图视图仅脏标 views/*.view.yaml，model/*.yaml 保持 Clean
    const seqViewId = useWorkspaceStore.getState().createView({
      name: '下单链路时序图',
      kind: 'flow',
      defaultFlowId: flowId,
    });
    expect(seqViewId).toBeTruthy();
    await useWorkspaceStore.getState().flushPersistNow();
    const afterSeqDirty = useWorkspaceStore
      .getState()
      .fileStatuses.filter((f) => f.dirty)
      .map((f) => f.path);
    expect(afterSeqDirty).toEqual([`views/${seqViewId}.view.yaml`]);
    expect(afterSeqDirty.some((p) => p.startsWith('model/'))).toBe(false);

    // 3. 在服务 L3 视图下通过上下文预设创建内部组件，必须自动绑定 parentId = 'svc_order'
    await useWorkspaceStore.getState().resetVfsBaseline();
    const l3ViewId = useWorkspaceStore.getState().createView({
      name: 'Order Service · L3 内部组件',
      kind: 'architecture',
      rootEntityId: 'svc_order',
    });
    expect(l3ViewId).toBeTruthy();

    const createdId = useWorkspaceStore.getState().createEntityAtPosition('component', 360, 220, {
      name: 'Domain Service',
      responsibility: '核心业务规则与编排',
    });
    expect(createdId).not.toBeNull();

    const createdEntity = useWorkspaceStore.getState().workspace.model.entities[createdId!];
    expect(createdEntity?.kind).toBe('component');
    expect(createdEntity?.parentId).toBe('svc_order');
    expect(createdEntity?.name).toContain('Domain Service');

    // 给内部组件建立一条指向 db_order 的关系，在 L1 视图投影应自动向上卷叠至 svc_order -> db_order
    const relId = useWorkspaceStore.getState().createRelationBetween(createdId!, 'db_order');
    expect(relId).not.toBeNull();

    const currentWs = useWorkspaceStore.getState().workspace;
    const l1View = Object.values(currentWs.views).find(
      (v) => v.kind === 'architecture' && v.rootEntityId === undefined,
    )!;
    const l1Proj = projectView(currentWs.model, l1View);
    const rolledUpEdge = l1Proj.edges.find(
      (e) =>
        e.sourceEntityId === 'svc_order' &&
        e.targetEntityId === 'db_order' &&
        e.underlyingRelationIds.includes(relId!),
    );
    expect(rolledUpEdge).toBeDefined();
  });

  it('组合式接口子时序 (entryPoint + REF 展开 + 循环防死循环) 与 YAML 幂等分片解析', () => {
    const ws = createSeedWorkspace();
    // 为 Inventory Service 的 LockStock 接口补充一条内部调用关系与专属子时序
    ws.model.relations['rel_inv_lock_write'] = {
      id: 'rel_inv_lock_write',
      kind: 'data_rw',
      source: { entityId: 'svc_inventory', memberId: 'ep_inv_lock' },
      target: { entityId: 'db_order' },
      protocol: 'SQL',
      label: '扣减 SKU 可售库存',
    };
    ws.model.flows['flow_ep_lock_stock'] = {
      id: 'flow_ep_lock_stock',
      name: 'Inventory · LockStock',
      entryPoint: { entityId: 'svc_inventory', memberId: 'ep_inv_lock' },
      category: 'Inventory Service',
      steps: [{ order: 1, relationId: 'rel_inv_lock_write' }],
    };

    // 主链路中调用 rel_inv_lock（目标为 svc_inventory.ep_inv_lock）应自动发现该子时序
    const mainFlow = ws.model.flows['flow_place_order']!;
    const collapsed = computeSequenceLayout(ws.model, mainFlow);
    const lockMsg = collapsed.messages.find((m) => m.relationId === 'rel_inv_lock');
    expect(lockMsg?.subFlowId).toBe('flow_ep_lock_stock');
    expect(lockMsg?.subFlowStepCount).toBe(1);
    expect(lockMsg?.isExpandedSubFlow).toBeUndefined();

    // 瞬态展开该步骤后，应自动内联子步骤并包裹在 REF 组合框中
    const expanded = computeSequenceLayout(ws.model, mainFlow, {
      expandedSubFlowKeys: new Set([lockMsg!.expandKey]),
    });
    const expandedLockMsg = expanded.messages.find((m) => m.expandKey === lockMsg!.expandKey);
    expect(expandedLockMsg?.isExpandedSubFlow).toBe(true);
    const nestedMsg = expanded.messages.find((m) => m.relationId === 'rel_inv_lock_write');
    expect(nestedMsg).toBeDefined();
    expect(nestedMsg?.depth).toBe(1);
    expect(nestedMsg?.displayOrder).toBe(`${lockMsg!.order}.1`);
    expect(expanded.frames.some((f) => f.kind === 'ref' && f.refFlowId === 'flow_ep_lock_stock')).toBe(
      true,
    );

    // 验证循环 subFlowId (A -> B -> A) 严格防环终止
    ws.model.flows['flow_ep_lock_stock']!.steps.push({
      order: 2,
      relationId: 'rel_gw_create_order',
      subFlowId: 'flow_place_order',
    });
    const cyclicLayout = computeSequenceLayout(ws.model, mainFlow, {
      expandedSubFlowKeys: new Set([lockMsg!.expandKey]),
    });
    expect(cyclicLayout.messages.length).toBeLessThan(20);

    // 验证 entryPoint + subFlowId 序列化幂等律与 model/flows/*.flows.yaml 分片加载
    const files1 = serializeWorkspace(ws);
    const reparsed = deserializeWorkspaceWithDiagnostics(files1);
    const files2 = serializeWorkspace(reparsed.workspace);
    expect(files2['model/flows.yaml']).toBe(files1['model/flows.yaml']);
    expect(reparsed.workspace.model.flows['flow_ep_lock_stock']?.entryPoint).toEqual({
      entityId: 'svc_inventory',
      memberId: 'ep_inv_lock',
    });

    // 额外注入一个按服务分片的 model/flows/svc_payment.flows.yaml，应能无损合并解析
    const withShard = {
      ...files1,
      'model/flows/svc_payment.flows.yaml': [
        'schemaVersion: "0.2"',
        'flows:',
        '  flow_ep_pay_charge:',
        '    name: Payment · Charge',
        '    entryPoint:',
        '      entityId: svc_payment',
        '      memberId: ep_pay_charge',
        '    steps:',
        '      - order: 1',
        '        relationId: rel_pay_pub_settled',
        '',
      ].join('\n'),
    };
    const parsedShard = deserializeWorkspaceWithDiagnostics(withShard);
    expect(parsedShard.workspace.model.flows['flow_ep_pay_charge']?.entryPoint?.memberId).toBe(
      'ep_pay_charge',
    );
  });

  it('视图专属实体规则与跨视图归属/连线约束 (viewRules + Store 强校验 + 接口一键生成时序)', async () => {
    const ws = createSeedWorkspace();
    const l1View = Object.values(ws.views).find(
      (v) => v.kind === 'architecture' && v.rootEntityId === undefined,
    )!;
    const erView = Object.values(ws.views).find((v) => v.kind === 'er')!;
    const svcOrderL3: ViewDocument = {
      schemaVersion: '0.2',
      id: 'view_l3_order',
      name: 'Order L3',
      kind: 'architecture',
      rootEntityId: 'svc_order',
      nodes: {},
    };
    const seqView: ViewDocument = {
      schemaVersion: '0.2',
      id: 'view_seq_1',
      name: 'Order Seq',
      kind: 'flow',
      nodes: {},
    };

    // 1. 不同视图允许的实体类型严格隔离
    expect(getViewRuleProfile(ws.model, l1View).allowedEntityKinds).not.toContain('table');
    expect(getViewRuleProfile(ws.model, l1View).allowedEntityKinds).not.toContain('component');
    expect(getViewRuleProfile(ws.model, svcOrderL3).allowedEntityKinds).toEqual(['component']);
    expect(getViewRuleProfile(ws.model, erView).allowedEntityKinds).toEqual(['table']);
    expect(getViewRuleProfile(ws.model, seqView).allowedEntityKinds).toEqual([]);

    // 2. 禁止跨层混放与跨宿主归属串放
    expect(canPlaceEntityInView(ws.model, l1View, 'table').allowed).toBe(false);
    expect(canPlaceEntityInView(ws.model, svcOrderL3, 'service').allowed).toBe(false);
    expect(canPlaceEntityInView(ws.model, erView, 'service').allowed).toBe(false);
    expect(canPlaceEntityInView(ws.model, seqView, 'service').allowed).toBe(false);

    const foreignComp = {
      id: 'cmp_pay_core',
      kind: 'component' as const,
      name: 'Payment Core',
      parentId: 'svc_payment',
    };
    expect(canPlaceEntityInView(ws.model, svcOrderL3, 'component', foreignComp).allowed).toBe(
      false,
    );

    // 3. 实体连线规则校验
    const tblOrders = ws.model.entities['tbl_orders']!;
    const tblItems = ws.model.entities['tbl_order_items']!;
    const svcOrder = ws.model.entities['svc_order']!;
    const dbOrder = ws.model.entities['db_order']!;
    expect(evaluateRelationRule(tblOrders, tblItems)).toMatchObject({
      allowed: true,
      defaultKind: 'foreign_key',
    });
    expect(evaluateRelationRule(svcOrder, dbOrder)).toMatchObject({
      allowed: true,
      defaultKind: 'data_rw',
    });
    expect(evaluateRelationRule(tblOrders, svcOrder).allowed).toBe(false);

    // 4. 接口双向统计与一键生成/复用接口时序图（首次写 model/flows.yaml，再次打开 0 脏盘）
    const epStats = computeEndpointCallStats(ws.model, 'svc_order', 'ep_create_order');
    expect(epStats.upstreamRelations.length).toBeGreaterThan(0);
    const draft = generateEndpointFlowDraft(ws.model, 'svc_order', 'ep_create_order');
    expect(draft?.entryPoint).toEqual({ entityId: 'svc_order', memberId: 'ep_create_order' });
    expect((draft?.steps.length ?? 0)).toBeGreaterThan(0);

    await useWorkspaceStore.getState().flushPersistNow();
    await useWorkspaceStore.getState().resetVfsBaseline();
    // 尝试在 L1 架构图创建 table 必须被规则拦截且 0 脏盘
    useWorkspaceStore.getState().setActiveView(l1View.id);
    const blockedTable = useWorkspaceStore.getState().createEntityAtPosition('table', 200, 200);
    expect(blockedTable).toBeNull();
    expect(useWorkspaceStore.getState().lastRuleNotice).toContain('ER 数据模型视图');
    expect(useWorkspaceStore.getState().fileStatuses.filter((f) => f.dirty)).toHaveLength(0);

    // 一键为 svc_order.ep_create_order 生成时序并再次打开验证 0 脏盘
    const epFlowId = useWorkspaceStore
      .getState()
      .openOrCreateEndpointFlow('svc_order', 'ep_create_order');
    expect(epFlowId).not.toBeNull();
    expect(useWorkspaceStore.getState().sequencePreviewMode).toBe(true);
    await useWorkspaceStore.getState().flushPersistNow();
    expect(
      useWorkspaceStore
        .getState()
        .fileStatuses.filter((f) => f.dirty)
        .map((f) => f.path),
    ).toEqual(['model/flows.yaml']);

    await useWorkspaceStore.getState().resetVfsBaseline();
    useWorkspaceStore.getState().setSequencePreviewMode(false);
    const reopenedId = useWorkspaceStore
      .getState()
      .openOrCreateEndpointFlow('svc_order', 'ep_create_order');
    expect(reopenedId).toBe(epFlowId);
    expect(useWorkspaceStore.getState().fileStatuses.filter((f) => f.dirty)).toHaveLength(0);
  });

  it('时序图原地直画契约：暂存参与者生命线、复用/自动创建关系、并行 PAR、自调用、规则拦截与原子撤销', async () => {
    const ws = createSeedWorkspace();
    const emptyFlow: Flow = {
      id: 'flow_blank_draft',
      name: '空白起草链路',
      steps: [],
    };
    ws.model.flows[emptyFlow.id] = emptyFlow;

    // 1. extraParticipantIds 在 0 步骤链路中即可派生生命线，且绝不污染原模型
    const stagedLayout = computeSequenceLayout(ws.model, emptyFlow, {
      extraParticipantIds: ['gw_api', 'svc_order'],
    });
    expect(stagedLayout.lifelines.map((l) => l.entityId)).toEqual(['gw_api', 'svc_order']);
    expect(stagedLayout.messages).toHaveLength(0);

    // 2. Store 原地画消息：复用已有关系只脏标 model/flows.yaml；不存在关系时原子新建 Relation + FlowStep 且可一键撤销
    await useWorkspaceStore.getState().flushPersistNow();
    await useWorkspaceStore.getState().resetVfsBaseline();
    const flowId = useWorkspaceStore.getState().createFlow({
      name: '直画验证链路',
      entryPoint: { entityId: 'svc_order', memberId: 'ep_get_order' },
    });
    await useWorkspaceStore.getState().flushPersistNow();
    await useWorkspaceStore.getState().resetVfsBaseline();

    // 2a. 已有关系 (gw_api -> svc_order) 直接复用，仅脏标 model/flows.yaml，views/*.view.yaml 为 Clean
    const reused = useWorkspaceStore
      .getState()
      .addSequenceMessageBetween(flowId, 'gw_api', 'svc_order');
    expect(reused).not.toBeNull();
    expect(reused?.relationId).toBe('rel_gw_create_order');
    await useWorkspaceStore.getState().flushPersistNow();
    expect(
      useWorkspaceStore
        .getState()
        .fileStatuses.filter((f) => f.dirty)
        .map((f) => f.path),
    ).toEqual(['model/flows.yaml']);

    // 2b. 新增不存在的自调用消息 (svc_order -> svc_order) 并设为并行，原子新建关系 + 步骤，单次 undo 全部回滚
    await useWorkspaceStore.getState().resetVfsBaseline();
    const beforeRelCount = Object.keys(useWorkspaceStore.getState().workspace.model.relations).length;
    const selfRes = useWorkspaceStore
      .getState()
      .addSequenceMessageBetween(flowId, 'svc_order', 'svc_order', {
        label: '幂等校验',
        parallelWithPrevious: true,
      });
    expect(selfRes).not.toBeNull();
    expect(Object.keys(useWorkspaceStore.getState().workspace.model.relations).length).toBe(
      beforeRelCount + 1,
    );
    const stepsAfter = useWorkspaceStore.getState().workspace.model.flows[flowId]!.steps;
    expect(stepsAfter).toHaveLength(2);
    expect(stepsAfter[1]?.order).toBe(stepsAfter[0]?.order);

    await useWorkspaceStore.getState().flushPersistNow();
    const dirtyBoth = useWorkspaceStore
      .getState()
      .fileStatuses.filter((f) => f.dirty)
      .map((f) => f.path)
      .sort();
    expect(dirtyBoth).toEqual(['model/flows.yaml', 'model/relations.yaml']);

    // 原子撤销：一次 undo 同时移除新建的 Relation 与 FlowStep
    useWorkspaceStore.getState().undo();
    expect(Object.keys(useWorkspaceStore.getState().workspace.model.relations).length).toBe(
      beforeRelCount,
    );
    expect(useWorkspaceStore.getState().workspace.model.flows[flowId]!.steps).toHaveLength(1);

    // 2c. 非法连线（数据表主动调用服务）被规则引擎拦截，0 脏盘
    await useWorkspaceStore.getState().flushPersistNow();
    await useWorkspaceStore.getState().resetVfsBaseline();
    const blocked = useWorkspaceStore
      .getState()
      .addSequenceMessageBetween(flowId, 'tbl_orders', 'svc_order');
    expect(blocked).toBeNull();
    expect(useWorkspaceStore.getState().lastRuleNotice).toContain('不可主动调用');
    expect(useWorkspaceStore.getState().fileStatuses.filter((f) => f.dirty)).toHaveLength(0);

    // 2d. updateFlowMeta 支持修改与清空 entryPoint
    useWorkspaceStore.getState().updateFlowMeta(flowId, { entryPoint: null });
    expect(useWorkspaceStore.getState().workspace.model.flows[flowId]?.entryPoint).toBeUndefined();
    useWorkspaceStore
      .getState()
      .updateFlowMeta(flowId, { entryPoint: { entityId: 'svc_order', memberId: 'ep_refund_order' } });
    expect(useWorkspaceStore.getState().workspace.model.flows[flowId]?.entryPoint).toEqual({
      entityId: 'svc_order',
      memberId: 'ep_refund_order',
    });

    // 3. 生命线列自定义重排 (participantOrder / view.lifelineOrder) 严守视图层隔离与 YAML 幂等律
    const targetFlow =
      Object.values(ws.model.flows).find((f) => f.steps.length >= 3) ??
      ws.model.flows['flow_place_order']!;
    const defaultIds = computeSequenceLayout(ws.model, targetFlow).lifelines.map((l) => l.entityId);
    const customOrder = [...defaultIds].reverse();
    const reorderedLayout = computeSequenceLayout(ws.model, targetFlow, {
      participantOrder: customOrder,
    });
    expect(reorderedLayout.lifelines.map((l) => l.entityId)).toEqual(customOrder);

    ws.views['view_seq_ordered'] = {
      schemaVersion: '0.2',
      id: 'view_seq_ordered',
      name: '自定义列序时序图',
      kind: 'flow',
      defaultFlowId: targetFlow.id,
      lifelineOrder: customOrder,
      nodes: {},
    };
    const serialized = serializeWorkspace(ws);
    const parsed = deserializeWorkspaceWithDiagnostics(serialized);
    expect(parsed.workspace.views['view_seq_ordered']?.lifelineOrder).toEqual(customOrder);
    expect(serializeWorkspace(parsed.workspace)['views/view_seq_ordered.view.yaml']).toBe(
      serialized['views/view_seq_ordered.view.yaml'],
    );
  });

  it('嵌套控制流组合片段（PAR 嵌套 FALLBACK）标题栏与边框严格分层、绝不重叠且不碰撞底部收口', () => {
    const ws = createSeedWorkspace();
    const refundFlow = ws.model.flows['flow_refund']!;
    const layout = computeSequenceLayout(ws.model, refundFlow);

    const parFrame = layout.frames.find((f) => f.kind === 'par');
    const fallbackFrame = layout.frames.find((f) => f.kind === 'fallback');
    expect(parFrame).toBeDefined();
    expect(fallbackFrame).toBeDefined();

    // 外层 PAR 必须完整包住内层 FALLBACK，且两者顶部标题栏间隔 >= 28px（标题高 18px + 10px 留白，彻底杜绝重叠）
    expect(fallbackFrame!.y - parFrame!.y).toBeGreaterThanOrEqual(28);
    expect(fallbackFrame!.x - parFrame!.x).toBeGreaterThanOrEqual(16);
    expect(parFrame!.x + parFrame!.width - (fallbackFrame!.x + fallbackFrame!.width)).toBeGreaterThanOrEqual(
      16,
    );
    expect(parFrame!.y + parFrame!.height - (fallbackFrame!.y + fallbackFrame!.height)).toBeGreaterThanOrEqual(
      12,
    );

    // 底部生命线收口框严格位于外层 PAR 底部下方，不发生擦碰
    const firstFooterY = layout.lifelines[0]!.footerRect.y;
    expect(firstFooterY).toBeGreaterThanOrEqual(parFrame!.y + parFrame!.height + 24);
  });
});
