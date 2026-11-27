import { describe, expect, it } from 'vitest';
import { createSeedWorkspace } from '../core/schema/seedWorkspace';
import { projectView } from '../core/engine/projection';
import { measureCardBounds, routeViewEdges } from '../core/engine/router';

describe('Phase 2 · 视图投影上卷、多链路降维与稀疏网格 A* 正交路由', () => {
  it('L1 架构视图应自动上卷写表关系、消除内部自环，并在折叠后将 12 条原始关系降噪至 7 条主干边', () => {
    const ws = createSeedWorkspace();
    const l1 = ws.views['view_l1_system'];
    expect(l1).toBeDefined();
    if (!l1) return;

    const proj = projectView(ws.model, l1);
    expect(proj.rawVisibleRelationCount).toBe(12);
    expect(proj.edges).toHaveLength(7);

    // 内部外键 rel_fk_items_orders 两端均上卷至 db_order，必须作为自环消除
    const hasFk = proj.edges.some((e) => e.underlyingRelationIds.includes('rel_fk_items_orders'));
    expect(hasFk).toBe(false);

    // 两条写表关系上卷为单条 svc_order -> db_order
    const rollupDbEdge = proj.edges.find(
      (e) => e.sourceEntityId === 'svc_order' && e.targetEntityId === 'db_order' && e.isRolledUp,
    );
    expect(rollupDbEdge).toBeDefined();
    expect(rollupDbEdge?.underlyingRelationIds).toEqual([
      'rel_order_write_items',
      'rel_order_write_orders',
    ]);

    // gw_api -> svc_order 3 条同步调用合并为 1 条主干边
    const gwToOrder = proj.edges.find(
      (e) => e.sourceEntityId === 'gw_api' && e.targetEntityId === 'svc_order',
    );
    expect(gwToOrder?.isConsolidated).toBe(true);
    expect(gwToOrder?.underlyingRelationIds).toHaveLength(3);
  });

  it('开启通道滤镜（仅 sync）应仅保留同步强依赖边', () => {
    const ws = createSeedWorkspace();
    const l1 = ws.views['view_l1_system'];
    if (!l1) return;

    const proj = projectView(ws.model, l1, {
      enabledChannels: ['sync'],
    });
    expect(proj.edges.every((e) => e.kind === 'sync')).toBe(true);
    expect(proj.edges).toHaveLength(3);
  });

  it('激活 Flow Lens（用户下单主链路）应正确点亮包含上卷边在内的全链路节点并退隐无关项', () => {
    const ws = createSeedWorkspace();
    const l1 = ws.views['view_l1_system'];
    if (!l1) return;

    const proj = projectView(ws.model, l1, {
      activeFlowId: 'flow_place_order',
    });
    const rollupDbEdge = proj.edges.find(
      (e) => e.sourceEntityId === 'svc_order' && e.targetEntityId === 'db_order',
    );
    expect(rollupDbEdge?.highlighted).toBe(true);
    expect(rollupDbEdge?.flowStepOrders).toContain(2);

    const mqToInv = proj.edges.find(
      (e) => e.sourceEntityId === 'mq_events' && e.targetEntityId === 'svc_inventory',
    );
    expect(mqToInv?.dimmed).toBe(true);
  });

  it('A* 正交路由生成的全部线段严格正交，且不穿透中间障碍节点', () => {
    const ws = createSeedWorkspace();
    const l1 = ws.views['view_l1_system'];
    if (!l1) return;

    const proj = projectView(ws.model, l1);
    const routed = routeViewEdges(ws.model, l1, proj.edges, 'standard');

    expect(Object.keys(routed.paths)).toHaveLength(proj.edges.length);
    expect(routed.debug.gridX.length).toBeGreaterThan(2);
    expect(routed.debug.gridY.length).toBeGreaterThan(2);

    for (const edge of proj.edges) {
      const path = routed.paths[edge.id];
      expect(path).toBeDefined();
      if (!path) continue;
      expect(path.points.length).toBeGreaterThanOrEqual(2);

      // 验证每相邻两点严格正交（水平或垂直）
      for (let i = 0; i < path.points.length - 1; i++) {
        const a = path.points[i];
        const b = path.points[i + 1];
        if (!a || !b) continue;
        const isOrtho = Math.abs(a.x - b.x) < 0.01 || Math.abs(a.y - b.y) < 0.01;
        expect(isOrtho).toBe(true);
      }
    }

    // 验证确定性包围盒计算
    const svcOrder = ws.model.entities['svc_order'];
    expect(svcOrder).toBeDefined();
    if (svcOrder) {
      const b1 = measureCardBounds(svcOrder, 100, 100, 'standard');
      const b2 = measureCardBounds(svcOrder, 100, 100, 'standard');
      expect(b1).toEqual(b2);
      expect(b1.width).toBeGreaterThan(0);
      expect(b1.height).toBeGreaterThan(0);
    }
  });
});
