import { describe, expect, it } from 'vitest';
import { createSeedWorkspace } from '../core/schema/seedWorkspace';
import { importDockerComposeToWorkspace } from '../core/engine/assetImport';
import { syncSqlDdlToWorkspace } from '../core/engine/ddlSync';
import { generateViewMermaid } from '../core/engine/mermaidExporter';
import { validateWorkspace } from '../core/engine/validator';
import type { EntityMember, TableEntity } from '../core/schema/types';

function findTableByName(
  workspace: ReturnType<typeof createSeedWorkspace>,
  name: string,
): TableEntity[] {
  return Object.values(workspace.model.entities).filter(
    (entity): entity is TableEntity => entity.kind === 'table' && entity.name === name,
  );
}

describe('v0.19 · 导入/导出正确性回归', () => {
  it('两个中文名 Compose 服务导入后是两个实体，依赖边方向正确且无 Hard Error', () => {
    const compose = `services:
  订单服务:
    image: node:20
    depends_on:
      - 用户服务
  用户服务:
    image: python:3.12
`;
    const res = importDockerComposeToWorkspace(createSeedWorkspace(), 'view_l1_system', compose);

    const orderEntity = Object.values(res.workspace.model.entities).find(
      (e) => e.name === '订单服务',
    );
    const userEntity = Object.values(res.workspace.model.entities).find(
      (e) => e.name === '用户服务',
    );
    expect(orderEntity).toBeDefined();
    expect(userEntity).toBeDefined();
    expect(orderEntity?.id).not.toBe(userEntity?.id);
    expect(res.addedEntities).toContain('订单服务');
    expect(res.addedEntities).toContain('用户服务');

    const dependencyEdges = Object.values(res.workspace.model.relations).filter(
      (rel) =>
        rel.source.entityId === orderEntity?.id && rel.target.entityId === userEntity?.id,
    );
    expect(dependencyEdges.length).toBeGreaterThanOrEqual(1);

    // 不能把反向依赖也挂到这两个中文服务之间
    const reversed = Object.values(res.workspace.model.relations).filter(
      (rel) =>
        rel.source.entityId === userEntity?.id && rel.target.entityId === orderEntity?.id,
    );
    expect(reversed).toHaveLength(0);

    expect(validateWorkspace(res.workspace).hasHardErrors).toBe(false);
  });

  it('DDL 的 public.users 与 auth.users 生成两个实体，字段互不覆盖', () => {
    const ddl = `
      CREATE TABLE public.users (
        id uuid PRIMARY KEY,
        email varchar(128) NOT NULL
      );
      CREATE TABLE auth.users (
        id uuid PRIMARY KEY,
        username varchar(64) NOT NULL
      );
    `;
    const res = syncSqlDdlToWorkspace(
      createSeedWorkspace(),
      'db_order',
      'view_er_order_db',
      ddl,
    );

    const usersTables = findTableByName(res.workspace, 'users');
    expect(usersTables).toHaveLength(2);
    expect(new Set(usersTables.map((t) => t.id)).size).toBe(2);

    const publicUsers = usersTables.find((t) => t.spec?.schemaName === 'public');
    const authUsers = usersTables.find((t) => t.spec?.schemaName === 'auth');
    expect(publicUsers).toBeDefined();
    expect(authUsers).toBeDefined();
    expect(publicUsers?.id).not.toBe(authUsers?.id);

    expect(publicUsers?.members?.map((m) => m.name)).toEqual(['id', 'email']);
    expect(authUsers?.members?.map((m) => m.name)).toEqual(['id', 'username']);
  });

  it('DDL 二次导入缺少某列时旧列仍保留，且既有 FK 的 memberId 不悬空', () => {
    const firstDdl = `
      CREATE TABLE audit_logs (
        id uuid PRIMARY KEY,
        actor varchar(64) NOT NULL,
        payload text
      );
    `;
    const first = syncSqlDdlToWorkspace(
      createSeedWorkspace(),
      'db_order',
      'view_er_order_db',
      firstDdl,
    );
    const auditBefore = findTableByName(first.workspace, 'audit_logs')[0];
    const payloadBefore = auditBefore?.members?.find((m) => m.name === 'payload');
    expect(payloadBefore).toBeDefined();

    const secondDdl = `
      CREATE TABLE audit_logs (
        id uuid PRIMARY KEY,
        actor varchar(64) NOT NULL
      );
    `;
    const second = syncSqlDdlToWorkspace(
      first.workspace,
      'db_order',
      'view_er_order_db',
      secondDdl,
    );
    const auditAfter = findTableByName(second.workspace, 'audit_logs')[0];
    expect(auditAfter?.id).toBe(auditBefore?.id);
    expect(auditAfter?.members?.map((m) => m.name)).toContain('payload');
    expect(auditAfter?.members?.find((m) => m.name === 'payload')?.id).toBe(
      payloadBefore?.id,
    );
    expect(second.updatedTables).toEqual(['audit_logs']);

    // 用种子库验证：只重导 orders 的 id 列，原有列与 FK 关系仍完整
    const seedRes = syncSqlDdlToWorkspace(
      createSeedWorkspace(),
      'db_order',
      'view_er_order_db',
      'CREATE TABLE orders (id uuid PRIMARY KEY);',
    );
    const orders = seedRes.workspace.model.entities['tbl_orders'];
    const fk = seedRes.workspace.model.relations['rel_fk_items_orders'];
    expect(orders?.kind).toBe('table');
    expect(orders?.members?.map((m) => m.name)).toContain('status');
    expect(fk).toBeDefined();
    const targetMemberId = fk?.target.memberId;
    expect(targetMemberId).toBeDefined();
    expect(orders?.members?.some((m: EntityMember) => m.id === targetMemberId)).toBe(true);
  });

  it('Mermaid ER 用 Entity.id 区分同名表，中文列名被完整保留且不重复', () => {
    const ws = createSeedWorkspace();
    const publicUsers: TableEntity = {
      id: 'tbl_public_users',
      kind: 'table',
      name: 'users',
      parentId: 'db_order',
      spec: { schemaName: 'public', tableKind: 'entity' },
      members: [
        { id: 'col_pu_id', name: 'id', kind: 'column', dataType: 'uuid', constraints: ['PK'] },
        {
          id: 'col_pu_order_no',
          name: '订单编号',
          kind: 'column',
          dataType: 'varchar(32)',
          constraints: ['NN'],
        },
        { id: 'col_pu_dash', name: '用户-id', kind: 'column', dataType: 'text' },
        { id: 'col_pu_space', name: '用户 id', kind: 'column', dataType: 'text' },
      ],
    };
    const authUsers: TableEntity = {
      id: 'tbl_auth_users',
      kind: 'table',
      name: 'users',
      parentId: 'db_order',
      spec: { schemaName: 'auth', tableKind: 'entity' },
      members: [
        { id: 'col_au_id', name: 'id', kind: 'column', dataType: 'uuid', constraints: ['PK'] },
        { id: 'col_au_mail', name: '邮箱', kind: 'column', dataType: 'varchar(128)' },
      ],
    };
    ws.model.entities['tbl_public_users'] = publicUsers;
    ws.model.entities['tbl_auth_users'] = authUsers;

    const erView = ws.views['view_er_order_db'];
    if (erView === undefined) throw new Error('seed view_er_order_db is missing');
    erView.nodes = {
      tbl_public_users: { x: 120, y: 140, pinned: true },
      tbl_auth_users: { x: 480, y: 140, pinned: true },
    };

    const mmd = generateViewMermaid(ws, 'view_er_order_db');
    expect(mmd.diagramType).toBe('erDiagram');
    expect(mmd.code).toContain('tbl_public_users["users"] {');
    expect(mmd.code).toContain('tbl_auth_users["users"] {');
    expect(mmd.code).toContain('varchar_32 订单编号');
    expect(mmd.code).toContain('varchar_128 邮箱');
    expect(mmd.code).not.toContain('___');
    // 清洗后重名的中文列必须去重，不能生成两行同名属性
    expect(mmd.code).toContain('用户_id');
    expect(mmd.code).toContain('用户_id_2');
  });

  it('SQL DDL 外键可关联历史未写 schemaName 的旧表，且 schema 匹配大小写不敏感', () => {
    const ws = createSeedWorkspace();
    // 历史旧表：spec 未声明 schemaName
    ws.model.entities['tbl_legacy_users'] = {
      id: 'tbl_legacy_users',
      kind: 'table',
      name: 'users',
      parentId: 'db_order',
      members: [
        { id: 'col_legacy_users_id', name: 'id', kind: 'column', dataType: 'bigint', constraints: ['PK'] },
      ],
    };

    const sql = `
      CREATE TABLE PUBLIC.orders_v2 (
        id bigint PRIMARY KEY,
        user_id bigint REFERENCES users(id)
      );
      CREATE TABLE public.orders_v2 (
        id bigint PRIMARY KEY,
        user_id bigint REFERENCES PUBLIC.users(id),
        amount numeric NOT NULL
      );
    `;
    const res = syncSqlDdlToWorkspace(ws, 'db_order', 'view_er_order_db', sql);

    // PUBLIC.orders_v2 与 public.orders_v2 应归一化为同一张表，后者覆盖前者
    const ordersTables = Object.values(res.workspace.model.entities).filter(
      (e) => e.kind === 'table' && e.name.toLowerCase() === 'orders_v2',
    );
    expect(ordersTables).toHaveLength(1);
    expect(ordersTables[0]?.members?.some((m) => m.name === 'amount')).toBe(true);

    // 外键必须成功关联到历史旧表 tbl_legacy_users
    expect(res.addedForeignKeys).toBeGreaterThanOrEqual(1);
    const fk = Object.values(res.workspace.model.relations).find(
      (r) =>
        r.kind === 'foreign_key' &&
        r.source.entityId === ordersTables[0]?.id &&
        r.target.entityId === 'tbl_legacy_users',
    );
    expect(fk).toBeDefined();
    expect(fk?.target.memberId).toBe('col_legacy_users_id');
  });
});