import { describe, expect, it } from 'vitest';
import { createSeedWorkspace, SAMPLE_APPEND_DDL } from '../core/schema/seedWorkspace';
import {
  exportDatabaseToSqlDdl,
  syncSqlDdlToWorkspace,
} from '../core/engine/ddlSync';
import { validateWorkspace } from '../core/engine/validator';
import { measureCardBounds } from '../core/engine/router';

describe('Phase 4 · PostgreSQL SQL DDL 双向同步与拓扑排序导出', () => {
  it('正向增量解析 SAMPLE_APPEND_DDL：新增 shipments & coupons 表、建立外键并分配不重叠坐标', () => {
    const ws = createSeedWorkspace();
    const res = syncSqlDdlToWorkspace(ws, 'db_order', 'view_er_order_db', SAMPLE_APPEND_DDL);

    expect(res.addedTables).toEqual(['shipments', 'coupons']);
    expect(res.updatedTables).toEqual([]);
    expect(res.addedForeignKeys).toBe(2);

    // 校验通过（0 Hard Error, 0 Soft Warning）
    const report = validateWorkspace(res.workspace);
    expect(report.hasHardErrors).toBe(false);
    expect(report.warnings).toHaveLength(0);

    // 验证单列索引标 IDX
    const shipments = Object.values(res.workspace.model.entities).find(
      (e) => e.kind === 'table' && e.name === 'shipments',
    );
    expect(shipments).toBeDefined();
    const orderIdCol = shipments?.members?.find((m) => m.name === 'order_id');
    expect(orderIdCol?.constraints).toContain('FK');
    expect(orderIdCol?.constraints).toContain('NN');
    expect(orderIdCol?.constraints).toContain('IDX');

    const statusCol = shipments?.members?.find((m) => m.name === 'status');
    expect(statusCol?.defaultValue).toBe("'CREATED'");

    // 验证新表在 ER 视图中不与既有表重叠
    const erView = res.workspace.views['view_er_order_db'];
    expect(erView).toBeDefined();
    if (erView) {
      const nodeIds = Object.keys(erView.nodes);
      expect(nodeIds).toHaveLength(4);
      const rects = nodeIds.map((id) => {
        const ent = res.workspace.model.entities[id];
        const node = erView.nodes[id];
        expect(ent).toBeDefined();
        expect(node).toBeDefined();
        return measureCardBounds(ent!, node!.x, node!.y, 'detail');
      });
      for (let i = 0; i < rects.length; i += 1) {
        for (let j = i + 1; j < rects.length; j += 1) {
          const a = rects[i]!;
          const b = rects[j]!;
          const overlaps =
            a.x < b.x + b.width &&
            a.x + a.width > b.x &&
            a.y < b.y + b.height &&
            a.y + a.height > b.y;
          expect(overlaps).toBe(false);
        }
      }
    }
  });

  it('非破坏性增量合并：命中已有表 orders 时必须复用原 Entity.id、原字段 id 与 ER 视图坐标', () => {
    const ws = createSeedWorkspace();
    const erViewBefore = ws.views['view_er_order_db'];
    if (erViewBefore?.nodes['tbl_orders']) {
      erViewBefore.nodes['tbl_orders'].x = 222;
      erViewBefore.nodes['tbl_orders'].y = 333;
    }

    const updateDdl = `
      CREATE TABLE orders (
        id uuid PRIMARY KEY,
        user_id uuid NOT NULL,
        buyer_phone varchar(32),
        status varchar(24) NOT NULL DEFAULT 'PAID',
        total_cents bigint NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        currency varchar(8) NOT NULL DEFAULT 'CNY'
      );
      CREATE INDEX idx_orders_user_status ON orders (user_id, status);
    `;

    const res = syncSqlDdlToWorkspace(ws, 'db_order', 'view_er_order_db', updateDdl);
    expect(res.addedTables).toEqual([]);
    expect(res.updatedTables).toEqual(['orders']);

    // 原 Entity.id 严格保留
    const orders = res.workspace.model.entities['tbl_orders'];
    expect(orders).toBeDefined();
    expect(orders?.kind).toBe('table');

    // 原坐标未被破坏
    expect(res.workspace.views['view_er_order_db']?.nodes['tbl_orders']?.x).toBe(222);
    expect(res.workspace.views['view_er_order_db']?.nodes['tbl_orders']?.y).toBe(333);

    // 原列 ID 与敏感标记保留，新增 currency 列生效
    const phoneCol = orders?.members?.find((m) => m.name === 'buyer_phone');
    expect(phoneCol?.id).toBe('col_ord_buyer_phone');
    expect(phoneCol?.sensitive).toBe(true);

    const currencyCol = orders?.members?.find((m) => m.name === 'currency');
    expect(currencyCol).toBeDefined();
    expect(currencyCol?.defaultValue).toBe("'CNY'");

    // 复合索引写入 TableSpec.compositeIndexes
    if (orders?.kind === 'table') {
      expect(orders.spec?.compositeIndexes).toContainEqual(['user_id', 'status']);
    }
  });

  it('反向生成 PostgreSQL DDL：按外键依赖拓扑排序（主表 orders 先于子表 order_items/shipments/coupons）', () => {
    const ws = createSeedWorkspace();
    const synced = syncSqlDdlToWorkspace(ws, 'db_order', 'view_er_order_db', SAMPLE_APPEND_DDL);
    const sql = exportDatabaseToSqlDdl(synced.workspace, 'db_order');

    const posOrders = sql.indexOf('CREATE TABLE orders (');
    const posItems = sql.indexOf('CREATE TABLE order_items (');
    const posShipments = sql.indexOf('CREATE TABLE shipments (');
    const posCoupons = sql.indexOf('CREATE TABLE coupons (');

    expect(posOrders).toBeGreaterThan(-1);
    expect(posItems).toBeGreaterThan(posOrders);
    expect(posShipments).toBeGreaterThan(posOrders);
    expect(posCoupons).toBeGreaterThan(posOrders);

    expect(sql).toContain('REFERENCES orders(id)');
    expect(sql).toContain('CREATE INDEX idx_orders_user_id_created_at ON orders (user_id, created_at);');

    // 将反向生成的 DDL 再次同步回模型，不应新增重复表或重复外键
    const reSynced = syncSqlDdlToWorkspace(synced.workspace, 'db_order', 'view_er_order_db', sql);
    expect(reSynced.addedTables).toEqual([]);
    expect(reSynced.addedForeignKeys).toBe(0);
  });
});
