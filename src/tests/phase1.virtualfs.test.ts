import { describe, expect, it } from 'vitest';
import { WORKSPACE_FILE_PATHS } from '../core/schema/constants';
import { createSeedWorkspace } from '../core/schema/seedWorkspace';
import { computeLineDiff, serializeWorkspace } from '../core/engine/serializer';
import { healWorkspace, validateWorkspace } from '../core/engine/validator';
import { HardValidationError, VirtualFsAdapter, sha256Hex } from '../core/storage/virtualFs';

describe('Phase 1 · VirtualFsAdapter、Diff 与硬阻断写盘', () => {
  it('初始化后全部文件为 Clean，拖拽节点仅脏标当前视图，改名仅脏标 model/entities.yaml', async () => {
    const seed = createSeedWorkspace();
    const vfs = new VirtualFsAdapter(seed);

    const initialStatuses = await vfs.getFileStatuses();
    expect(initialStatuses.length).toBe(7);
    expect(initialStatuses.every((s) => !s.dirty)).toBe(true);

    // 1. 仅修改视口 Pan/Zoom，不产生任何脏写
    const withViewport = createSeedWorkspace();
    const l1View = withViewport.views['view_l1_system'];
    if (l1View) {
      l1View.viewport = { x: 123, y: -456, zoom: 1.45 };
    }
    const vpResult = await vfs.writeWorkspace(withViewport);
    expect(vpResult.writtenPaths).toEqual([]);
    expect((await vfs.getFileStatuses()).every((s) => !s.dirty)).toBe(true);

    // 2. 仅拖拽节点坐标 -> 只脏标 view_l1_system.view.yaml，model/*.yaml 全为 Clean
    const dragged = createSeedWorkspace();
    const l1Dragged = dragged.views['view_l1_system'];
    if (l1Dragged && l1Dragged.nodes['svc_order']) {
      l1Dragged.nodes['svc_order'].x = 510;
      l1Dragged.nodes['svc_order'].y = 260;
    }
    const dragResult = await vfs.writeWorkspace(dragged);
    expect(dragResult.writtenPaths).toEqual([WORKSPACE_FILE_PATHS.viewPath('view_l1_system')]);

    const afterDrag = await vfs.getFileStatuses();
    const dirtyAfterDrag = afterDrag.filter((s) => s.dirty).map((s) => s.path);
    expect(dirtyAfterDrag).toEqual([WORKSPACE_FILE_PATHS.viewPath('view_l1_system')]);
    const l1Status = afterDrag.find((s) => s.path === WORKSPACE_FILE_PATHS.viewPath('view_l1_system'));
    expect(l1Status?.diff.some((d) => d.type === 'add' && d.line.includes('x: 510'))).toBe(true);
    expect(l1Status?.diff.some((d) => d.type === 'remove' && d.line.includes('x: 380'))).toBe(true);

    // 3. 重置基线后全部 Clean，再仅改名实体 -> 只脏标 model/entities.yaml
    await vfs.resetBaseline();
    expect((await vfs.getFileStatuses()).every((s) => !s.dirty)).toBe(true);

    const renamed = createSeedWorkspace();
    const l1Sync = renamed.views['view_l1_system'];
    if (l1Sync && l1Sync.nodes['svc_order']) {
      l1Sync.nodes['svc_order'].x = 510;
      l1Sync.nodes['svc_order'].y = 260;
    }
    const svcOrder = renamed.model.entities['svc_order'];
    if (svcOrder) {
      svcOrder.name = 'Order Orchestrator';
    }
    const renameResult = await vfs.writeWorkspace(renamed);
    expect(renameResult.writtenPaths).toEqual([WORKSPACE_FILE_PATHS.ENTITIES]);

    const dirtyAfterRename = (await vfs.getFileStatuses())
      .filter((s) => s.dirty)
      .map((s) => s.path);
    expect(dirtyAfterRename).toEqual([WORKSPACE_FILE_PATHS.ENTITIES]);
  });

  it('存在任意 Hard Error 时硬阻断写盘且保持虚拟文件系统未被污染', async () => {
    const seed = createSeedWorkspace();
    const vfs = new VirtualFsAdapter(seed);
    const beforeEntities = await vfs.readFile(WORKSPACE_FILE_PATHS.ENTITIES);

    // 1. 注入 parentId 成环 -> writeWorkspace 硬阻断
    const cyclic = createSeedWorkspace();
    const domTrade = cyclic.model.entities['dom_trade'];
    if (domTrade) {
      domTrade.parentId = 'svc_order';
    }
    await expect(vfs.writeWorkspace(cyclic)).rejects.toThrow(HardValidationError);
    expect(await vfs.readFile(WORKSPACE_FILE_PATHS.ENTITIES)).toBe(beforeEntities);

    // 2. 注入非法 YAML 语法 -> writeFiles 硬阻断
    await expect(
      vfs.writeFiles({
        [WORKSPACE_FILE_PATHS.ENTITIES]: 'schemaVersion: "0.2"\nentities:\n  bad: [\n',
      }),
    ).rejects.toThrow(HardValidationError);
    expect(await vfs.readFile(WORKSPACE_FILE_PATHS.ENTITIES)).toBe(beforeEntities);

    // 3. 注入非法 ID -> writeWorkspace 硬阻断
    const invalidIdWs = createSeedWorkspace();
    invalidIdWs.config.id = 'INVALID ID!!';
    await expect(vfs.writeWorkspace(invalidIdWs)).rejects.toThrow(HardValidationError);
  });

  it('校验与一键自愈覆盖全部 Soft Warning 类型（悬空父级/悬空关系/悬空视图边）', () => {
    const ws = createSeedWorkspace();
    const svcOrder = ws.model.entities['svc_order'];
    if (svcOrder) {
      svcOrder.parentId = 'dom_missing';
    }
    ws.model.relations['rel_ghost'] = {
      id: 'rel_ghost',
      kind: 'sync',
      source: { entityId: 'svc_order' },
      target: { entityId: 'svc_missing' },
    };
    const l1 = ws.views['view_l1_system'];
    if (l1) {
      l1.edges = {
        rel_missing_edge: { hidden: true },
        rel_gw_create_order: { labelRatio: 0.3333 },
      };
    }

    const report = validateWorkspace(ws);
    expect(report.hasHardErrors).toBe(false);
    expect(report.warnings.some((w) => w.code === 'W_DANGLING_PARENT')).toBe(true);
    expect(report.warnings.some((w) => w.code === 'W_DANGLING_REL_REF')).toBe(true);
    expect(report.warnings.some((w) => w.code === 'W_DANGLING_VIEW_EDGE')).toBe(true);

    const healed = healWorkspace(ws);
    expect(healed.fixedCount).toBe(3);

    const after = validateWorkspace(healed.workspace);
    expect(after.hasHardErrors).toBe(false);
    expect(after.warnings).toHaveLength(0);

    // 验证 labelRatio 序列化保留 2 位小数
    const serialized = serializeWorkspace(healed.workspace);
    expect(serialized[WORKSPACE_FILE_PATHS.viewPath('view_l1_system')]).toContain('labelRatio: 0.33');
  });

  it('computeLineDiff 与纯 TS sha256Hex 输出确定正确', () => {
    const diff = computeLineDiff('a\nb\nc\n', 'a\nb2\nc\nd\n');
    expect(diff).toEqual([
      { type: 'context', line: 'a' },
      { type: 'remove', line: 'b' },
      { type: 'add', line: 'b2' },
      { type: 'context', line: 'c' },
      { type: 'add', line: 'd' },
    ]);

    // NIST standard SHA-256 test vector for "abc"
    expect(sha256Hex('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
  });
});
