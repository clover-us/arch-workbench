import { describe, expect, it } from 'vitest';
import { createSeedWorkspace } from '../core/schema/seedWorkspace';
import { WORKSPACE_FILE_PATHS } from '../core/schema/constants';
import { healWorkspace, validateWorkspace } from '../core/engine/validator';
import { deserializeWorkspace, serializeWorkspace } from '../core/engine/serializer';

describe('Phase 1 · 契约校验、一键自愈与确定性 YAML 序列化', () => {
  it('种子工作区必须以 0 Hard Error 和 0 Soft Warning 通过校验', () => {
    const ws = createSeedWorkspace();
    const report = validateWorkspace(ws);
    expect(report.hasHardErrors).toBe(false);
    expect(report.errors).toHaveLength(0);
    expect(report.warnings).toHaveLength(0);
  });

  it('注入 parentId 成环时必须拦截并输出完整环路路径 E_PARENT_CYCLE', () => {
    const ws = createSeedWorkspace();
    const domTrade = ws.model.entities['dom_trade'];
    expect(domTrade).toBeDefined();
    if (domTrade) {
      domTrade.parentId = 'svc_order';
    }
    const report = validateWorkspace(ws);
    expect(report.hasHardErrors).toBe(true);
    const cycleErr = report.errors.find((e) => e.code === 'E_PARENT_CYCLE');
    expect(cycleErr).toBeDefined();
    expect(cycleErr?.cyclePath?.length).toBeGreaterThanOrEqual(3);
  });

  it('注入悬空视图引用与分区错位时，只报 Soft Warning 且可一键自愈', () => {
    const ws = createSeedWorkspace();
    const l1 = ws.views['view_l1_system'];
    expect(l1).toBeDefined();
    if (l1) {
      l1.nodes['svc_ghost_deleted'] = { x: 100, y: 100 };
    }
    const report = validateWorkspace(ws, {
      rawEntityFileSource: { tbl_orders: 'entities.yaml' },
    });
    expect(report.hasHardErrors).toBe(false);
    expect(report.warnings.some((w) => w.code === 'W_DANGLING_VIEW_NODE')).toBe(true);
    expect(report.warnings.some((w) => w.code === 'W_PARTITION_MISMATCH')).toBe(true);

    const healed = healWorkspace(ws);
    expect(healed.fixedCount).toBeGreaterThanOrEqual(1);
    const afterReport = validateWorkspace(healed.workspace);
    expect(afterReport.warnings.filter((w) => w.code === 'W_DANGLING_VIEW_NODE')).toHaveLength(0);
  });

  it('确定性序列化严格分区、清洗浮点坐标与默认值，且满足字节级幂等律', () => {
    const ws = createSeedWorkspace();
    const l1 = ws.views['view_l1_system'];
    if (l1 && l1.nodes['svc_order']) {
      l1.nodes['svc_order'] = {
        x: 380.49,
        y: 199.8,
        pinned: false,
        collapsed: false,
        lodOverride: 'auto',
      };
    }

    const files1 = serializeWorkspace(ws);
    expect(files1[WORKSPACE_FILE_PATHS.ENTITIES]).toBeDefined();
    expect(files1[WORKSPACE_FILE_PATHS.SCHEMAS]).toBeDefined();
    expect(files1[WORKSPACE_FILE_PATHS.ENTITIES]).not.toContain('tbl_orders:');
    expect(files1[WORKSPACE_FILE_PATHS.SCHEMAS]).toContain('tbl_orders:');

    const l1Yaml = files1[WORKSPACE_FILE_PATHS.viewPath('view_l1_system')] ?? '';
    expect(l1Yaml).toContain('x: 380');
    expect(l1Yaml).toContain('y: 200');
    expect(l1Yaml).not.toContain('pinned: false');
    expect(l1Yaml).not.toContain('lodOverride: auto');

    const { workspace: parsed } = deserializeWorkspace(files1);
    const files2 = serializeWorkspace(parsed);
    expect(files2).toEqual(files1);
  });

  it('Model 与 View 物理隔离：拖拽节点不改动任何 model/*.yaml，改名不改动任何 views/*.view.yaml', () => {
    const wsBase = createSeedWorkspace();
    const baseFiles = serializeWorkspace(wsBase);

    // 1. 仅拖拽节点坐标
    const wsDragged = createSeedWorkspace();
    const l1Dragged = wsDragged.views['view_l1_system'];
    if (l1Dragged && l1Dragged.nodes['svc_order']) {
      l1Dragged.nodes['svc_order'].x = 460;
      l1Dragged.nodes['svc_order'].y = 240;
    }
    const draggedFiles = serializeWorkspace(wsDragged);
    expect(draggedFiles[WORKSPACE_FILE_PATHS.ENTITIES]).toBe(baseFiles[WORKSPACE_FILE_PATHS.ENTITIES]);
    expect(draggedFiles[WORKSPACE_FILE_PATHS.SCHEMAS]).toBe(baseFiles[WORKSPACE_FILE_PATHS.SCHEMAS]);
    expect(draggedFiles[WORKSPACE_FILE_PATHS.RELATIONS]).toBe(baseFiles[WORKSPACE_FILE_PATHS.RELATIONS]);
    expect(draggedFiles[WORKSPACE_FILE_PATHS.FLOWS]).toBe(baseFiles[WORKSPACE_FILE_PATHS.FLOWS]);
    expect(draggedFiles[WORKSPACE_FILE_PATHS.viewPath('view_l1_system')]).not.toBe(
      baseFiles[WORKSPACE_FILE_PATHS.viewPath('view_l1_system')],
    );

    // 2. 仅修改实体名称
    const wsRenamed = createSeedWorkspace();
    const svcOrder = wsRenamed.model.entities['svc_order'];
    if (svcOrder) {
      svcOrder.name = 'Order Core Service';
    }
    const renamedFiles = serializeWorkspace(wsRenamed);
    expect(renamedFiles[WORKSPACE_FILE_PATHS.ENTITIES]).not.toBe(baseFiles[WORKSPACE_FILE_PATHS.ENTITIES]);
    expect(renamedFiles[WORKSPACE_FILE_PATHS.viewPath('view_l1_system')]).toBe(
      baseFiles[WORKSPACE_FILE_PATHS.viewPath('view_l1_system')],
    );
    expect(renamedFiles[WORKSPACE_FILE_PATHS.viewPath('view_er_order_db')]).toBe(
      baseFiles[WORKSPACE_FILE_PATHS.viewPath('view_er_order_db')],
    );
  });
});
