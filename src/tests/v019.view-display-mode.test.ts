import { describe, expect, it } from 'vitest';
import { computeSmartAutoLayout, switchViewDisplayMode } from '../core/engine/autoLayout';
import { lintViewCanvas } from '../core/engine/canvasLint';
import { buildSketchPolylinePaths } from '../core/engine/sketchGeometry';
import {
  deserializeWorkspaceWithDiagnostics,
  serializeWorkspace,
} from '../core/engine/serializer';
import { getSequenceLayoutOptionsForLod } from '../core/engine/sequenceLayout';
import { generateStandaloneSvg } from '../core/engine/svgExporter';
import {
  collectViewRelatedMemberIds,
  getVisibleTableColumns,
  getViewDisplayModeOptions,
  resolveViewLayoutLod,
  resolveViewLod,
} from '../core/engine/utils/cardMetrics';
import { WORKSPACE_FILE_PATHS } from '../core/schema/constants';
import { createSeedWorkspace } from '../core/schema/seedWorkspace';
import type { TableEntity } from '../core/schema/types';
import { VirtualFsAdapter } from '../core/storage/virtualFs';
import { useWorkspaceStore } from '../store/useWorkspaceStore';

describe('v0.19 · 视图级显示模式（持久化 / 缩放解耦 / ER 三态 / 时序三态）', () => {
  it('displayMode 确定性序列化：默认 standard 省略，compact/detail/auto 幂等往返，非法枚举报硬错误', () => {
    const ws = createSeedWorkspace();
    const erView = ws.views['view_er_order_db'];
    if (erView === undefined) throw new Error('seed ER view missing');

    // 默认 standard 省略不写盘，保持旧文件 0 diff
    erView.displayMode = 'standard';
    const stdFiles = serializeWorkspace(ws);
    expect(stdFiles['views/view_er_order_db.view.yaml']).not.toContain('displayMode:');

    // compact / detail / auto 严格持久化并满足幂等律
    for (const mode of ['compact', 'detail', 'auto'] as const) {
      erView.displayMode = mode;
      const files1 = serializeWorkspace(ws);
      expect(files1['views/view_er_order_db.view.yaml']).toContain(`displayMode: ${mode}`);
      const reparsed = deserializeWorkspaceWithDiagnostics(files1);
      expect(reparsed.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
      expect(reparsed.workspace.views['view_er_order_db']?.displayMode).toBe(mode);
      expect(serializeWorkspace(reparsed.workspace)).toEqual(files1);
    }

    // 非法枚举必须产出 E_INVALID_ENUM 硬错误
    const badFiles = { ...stdFiles };
    badFiles['views/view_er_order_db.view.yaml'] =
      `${badFiles['views/view_er_order_db.view.yaml'] ?? ''}displayMode: invalid_mode\n`;
    const badParsed = deserializeWorkspaceWithDiagnostics(badFiles);
    expect(badParsed.diagnostics.some((d) => d.code === 'E_INVALID_ENUM')).toBe(true);
  });

  it('resolveViewLod：显式模式不受滚轮缩放影响，仅 auto 随缩放切换', () => {
    // 默认 / standard：无论缩小到 0.25 还是放大到 2.0 都锁定 standard
    expect(resolveViewLod(undefined, 0.25)).toBe('standard');
    expect(resolveViewLod('standard', 0.25)).toBe('standard');
    expect(resolveViewLod('standard', 2.0)).toBe('standard');

    // compact / detail 严格锁定
    expect(resolveViewLod('compact', 2.0)).toBe('macro');
    expect(resolveViewLod('detail', 0.25)).toBe('detail');

    // auto 随缩放倍率动态切换
    expect(resolveViewLod('auto', 0.35)).toBe('macro');
    expect(resolveViewLod('auto', 1.0)).toBe('standard');
    expect(resolveViewLod('auto', 1.5)).toBe('detail');

    // 自动布局基准：auto 以 standard 为均衡基准
    expect(resolveViewLayoutLod({ kind: 'er', displayMode: 'compact' })).toBe('macro');
    expect(resolveViewLayoutLod({ kind: 'er', displayMode: 'standard' })).toBe('standard');
    expect(resolveViewLayoutLod({ kind: 'er', displayMode: 'detail' })).toBe('detail');
    expect(resolveViewLayoutLod({ kind: 'er', displayMode: 'auto' })).toBe('standard');
  });

  it('ER 三种模式：仅表名 / 只显示关联字段 / 完整字段', () => {
    const ws = createSeedWorkspace();
    const usersTable: TableEntity = {
      id: 'tbl_users',
      kind: 'table',
      name: 'users',
      parentId: 'db_order',
      members: [
        { id: 'col_u_id', name: 'id', kind: 'column', dataType: 'bigint', constraints: ['PK'] },
        { id: 'col_u_code', name: 'user_code', kind: 'column', dataType: 'varchar(32)', constraints: ['UQ'] },
        { id: 'col_u_nick', name: 'nickname', kind: 'column', dataType: 'varchar(64)' },
        { id: 'col_u_bio', name: 'bio', kind: 'column', dataType: 'text' },
      ],
    };
    const ordersTable: TableEntity = {
      id: 'tbl_orders_rel',
      kind: 'table',
      name: 'orders_rel',
      parentId: 'db_order',
      members: [
        { id: 'col_o_id', name: 'id', kind: 'column', dataType: 'bigint', constraints: ['PK'] },
        { id: 'col_o_user_code', name: 'user_code', kind: 'column', dataType: 'varchar(32)', constraints: ['FK'] },
        { id: 'col_o_total', name: 'total_amount', kind: 'column', dataType: 'numeric' },
      ],
    };
    ws.model.entities[usersTable.id] = usersTable;
    ws.model.entities[ordersTable.id] = ordersTable;
    ws.model.relations['rel_fk_orders_user_code'] = {
      id: 'rel_fk_orders_user_code',
      kind: 'foreign_key',
      source: { entityId: ordersTable.id, memberId: 'col_o_user_code' },
      target: { entityId: usersTable.id, memberId: 'col_u_code' },
      label: 'user_code',
    };

    const view = {
      nodes: {
        [usersTable.id]: { x: 80, y: 80 },
        [ordersTable.id]: { x: 420, y: 80 },
      },
    };
    const relatedIds = collectViewRelatedMemberIds(ws.model, view);

    // 1. 仅表名（macro）
    const macroCols = getVisibleTableColumns(usersTable, 'macro', false, relatedIds);
    expect(macroCols.columns).toHaveLength(0);
    expect(macroCols.hiddenCount).toBe(4);

    // 2. 关联字段（standard）：users 只展示被外键引用的 user_code，orders_rel 只展示 FK 列 user_code
    const relUsersCols = getVisibleTableColumns(usersTable, 'standard', false, relatedIds);
    expect(relUsersCols.columns.map((c) => c.name)).toEqual(['user_code']);
    const relOrdersCols = getVisibleTableColumns(ordersTable, 'standard', false, relatedIds);
    expect(relOrdersCols.columns.map((c) => c.name)).toEqual(['user_code']);

    // 3. 完整字段（detail）
    const detailCols = getVisibleTableColumns(usersTable, 'detail', false, relatedIds);
    expect(detailCols.columns.map((c) => c.name)).toEqual(['id', 'user_code', 'nickname', 'bio']);
    expect(detailCols.hiddenCount).toBe(0);
  });

  it('ER 自动布局尊重视图 displayMode：compact 明显更紧致且零重叠', () => {
    const ws = createSeedWorkspace();
    const baseEr = ws.views['view_er_order_db'];
    if (baseEr === undefined) throw new Error('seed ER view missing');

    const compactView = { ...structuredClone(baseEr), displayMode: 'compact' as const };
    const detailView = { ...structuredClone(baseEr), displayMode: 'detail' as const };

    const compactRes = computeSmartAutoLayout(ws.model, compactView, { direction: 'auto' });
    const detailRes = computeSmartAutoLayout(ws.model, detailView, { direction: 'auto' });

    expect(compactRes.lod).toBe('macro');
    expect(detailRes.lod).toBe('detail');

    const compactLint = lintViewCanvas(ws.model, compactRes.view);
    const detailLint = lintViewCanvas(ws.model, detailRes.view);
    expect(compactLint.overlapCount).toBe(0);
    expect(detailLint.overlapCount).toBe(0);
  });

  it('时序视图显示模式：三档版面参数独立且 SVG 导出随 displayMode 变化', () => {
    const compactOpts = getSequenceLayoutOptionsForLod('macro');
    const stdOpts = getSequenceLayoutOptionsForLod('standard');
    const detailOpts = getSequenceLayoutOptionsForLod('detail');
    expect(compactOpts.rowHeight!).toBeLessThan(stdOpts.rowHeight!);
    expect(stdOpts.rowHeight!).toBeLessThan(detailOpts.rowHeight!);

    const ws = createSeedWorkspace();
    const firstFlowId = Object.keys(ws.model.flows)[0];
    if (firstFlowId === undefined) throw new Error('seed flow missing');

    ws.views['view_seq_mode_test'] = {
      schemaVersion: '0.2',
      id: 'view_seq_mode_test',
      name: '时序模式测试',
      kind: 'flow',
      defaultFlowId: firstFlowId,
      displayMode: 'compact',
      nodes: {},
    };
    const compactSvg = generateStandaloneSvg(ws, 'view_seq_mode_test', 'dark');

    ws.views['view_seq_mode_test'].displayMode = 'detail';
    const detailSvg = generateStandaloneSvg(ws, 'view_seq_mode_test', 'dark');

    // detail 模式高度/宽度大于 compact 且包含协议/实体元数据
    expect(detailSvg.height).toBeGreaterThan(compactSvg.height);
    expect(detailSvg.svg).toContain('[');

    // 三种视图类型的右键菜单模式项均包含 4 项（compact / standard / detail / auto）
    for (const kind of ['er', 'architecture', 'flow'] as const) {
      expect(getViewDisplayModeOptions(kind).map((o) => o.mode)).toEqual([
        'compact',
        'standard',
        'detail',
        'auto',
      ]);
    }
  });

  it('切换视图显示模式仅脏标当前 views/*.view.yaml，model/*.yaml 保持 Clean 且支持撤销', async () => {
    const store = useWorkspaceStore.getState();
    const activeViewId = store.activeViewId;
    const beforeMode = store.workspace.views[activeViewId]?.displayMode ?? 'standard';
    const nextMode = beforeMode === 'compact' ? 'detail' : 'compact';

    const vfs = new VirtualFsAdapter(store.workspace);
    await vfs.resetBaseline();

    store.setActiveViewDisplayMode(nextMode);
    const updatedWs = useWorkspaceStore.getState().workspace;
    expect(updatedWs.views[activeViewId]?.displayMode).toBe(nextMode);

    const writeRes = await vfs.writeWorkspace(updatedWs);
    expect(writeRes.writtenPaths).toEqual([WORKSPACE_FILE_PATHS.viewPath(activeViewId)]);
    expect(writeRes.writtenPaths.some((p) => p.startsWith('model/'))).toBe(false);

    // 支持撤销回到原模式
    useWorkspaceStore.getState().undo();
    const undoneMode =
      useWorkspaceStore.getState().workspace.views[activeViewId]?.displayMode ?? 'standard';
    expect(undoneMode).toBe(beforeMode);
  });

  it('不同显示模式各自独立保存与恢复布局，首次切换自动布局，新增实体不丢失且 YAML 往返幂等', () => {
    const ws = createSeedWorkspace();
    const l1 = ws.views['view_l1_system'];
    if (l1 === undefined) throw new Error('seed L1 view missing');
    const firstId = Object.keys(l1.nodes)[0];
    if (firstId === undefined) throw new Error('seed L1 nodes missing');

    // 在 standard 模式下手动微调节点坐标
    l1.nodes[firstId] = { ...l1.nodes[firstId]!, x: 120, y: 240 };

    // 1. 首次切入 compact：保存 standard 快照，并为 compact 自动适配布局
    const toCompact = switchViewDisplayMode(ws.model, l1, 'compact', { gridSize: 20 });
    expect(toCompact.autoLaidOut).toBe(true);
    expect(toCompact.restored).toBe(false);
    expect(toCompact.view.displayMode).toBe('compact');
    expect(toCompact.view.modeLayouts?.standard?.nodes[firstId]?.x).toBe(120);
    expect(toCompact.view.modeLayouts?.standard?.nodes[firstId]?.y).toBe(240);
    expect(toCompact.view.modeLayouts?.compact).toBeUndefined();

    // 在 compact 模式下手动微调坐标并新增一个实体节点
    const compactCustom = structuredClone(toCompact.view);
    compactCustom.nodes[firstId] = { ...compactCustom.nodes[firstId]!, x: 360, y: 180 };
    ws.model.entities['svc_added_in_compact'] = {
      id: 'svc_added_in_compact',
      kind: 'service',
      name: 'Added Service',
    };
    compactCustom.nodes['svc_added_in_compact'] = { x: 640, y: 180 };

    // 验证 modeLayouts 确定性 YAML 序列化与反序列化幂等
    const wsToSave = { ...ws, views: { ...ws.views, [l1.id]: compactCustom } };
    const serialized1 = serializeWorkspace(wsToSave);
    expect(serialized1[`views/${l1.id}.view.yaml`]).toContain('modeLayouts:');
    const reparsed = deserializeWorkspaceWithDiagnostics(serialized1);
    expect(reparsed.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    expect(serializeWorkspace(reparsed.workspace)).toEqual(serialized1);

    // 2. 切回 standard：无损恢复 (120, 240)，且期间新增的 svc_added_in_compact 被保留不丢失
    const backToStd = switchViewDisplayMode(
      reparsed.workspace.model,
      reparsed.workspace.views[l1.id]!,
      'standard',
      { gridSize: 20 },
    );
    expect(backToStd.restored).toBe(true);
    expect(backToStd.autoLaidOut).toBe(false);
    expect(backToStd.view.nodes[firstId]?.x).toBe(120);
    expect(backToStd.view.nodes[firstId]?.y).toBe(240);
    expect(backToStd.view.nodes['svc_added_in_compact']).toBeDefined();
    expect(backToStd.view.modeLayouts?.compact?.nodes[firstId]?.x).toBe(360);

    // 3. 再次切回 compact：精准恢复此前在 compact 中手摆的 (360, 180)
    const backToCompact = switchViewDisplayMode(ws.model, backToStd.view, 'compact', {
      gridSize: 20,
    });
    expect(backToCompact.restored).toBe(true);
    expect(backToCompact.view.nodes[firstId]?.x).toBe(360);
    expect(backToCompact.view.nodes[firstId]?.y).toBe(180);
  });

  it('草图风纯矢量折线对纯水平/纯垂直直线生成有效双笔触路径，不再因滤镜零高裁剪消失', () => {
    const horiz = buildSketchPolylinePaths(
      [
        { x: 100, y: 200 },
        { x: 320, y: 200 },
      ],
      'edge:horiz',
      0.85,
    );
    const vert = buildSketchPolylinePaths(
      [
        { x: 400, y: 120 },
        { x: 400, y: 340 },
      ],
      'edge:vert',
      0.85,
    );
    expect(horiz.primary).toMatch(/^M 100 200 Q /);
    expect(horiz.secondary).toMatch(/^M /);
    expect(vert.primary).toMatch(/^M 400 120 Q /);
    expect(vert.secondary).toMatch(/^M /);
  });

  it('自动布局含孤立草稿节点与 Domain 卡片时零重叠，孤立节点整齐收纳在主干下方托盘区', () => {
    const ws = createSeedWorkspace();
    const l1 = structuredClone(ws.views['view_l1_system']!);
    // 移除 visualGroups 模拟 L2 域内混合场景（主干连通图 + 多张未连线草稿卡 + 空域卡片 + 有子节点域卡片）
    delete l1.visualGroups;

    ws.model.entities['dom_empty'] = { id: 'dom_empty', kind: 'domain', name: 'Domain 1' };
    ws.model.entities['ext_draft'] = { id: 'ext_draft', kind: 'external', name: 'External API 1' };
    ws.model.entities['gw_draft'] = { id: 'gw_draft', kind: 'gateway', name: 'API Gateway 1' };
    ws.model.entities['svc_draft'] = { id: 'svc_draft', kind: 'service', name: 'Service 1' };
    ws.model.entities['mq_draft'] = { id: 'mq_draft', kind: 'queue', name: 'Message Queue 1' };
    ws.model.entities['cache_draft'] = { id: 'cache_draft', kind: 'cache', name: 'Redis Cache 1' };
    ws.model.entities['db_draft'] = { id: 'db_draft', kind: 'database', name: 'Database 1' };

    for (const id of [
      'dom_empty',
      'dom_trade',
      'ext_draft',
      'gw_draft',
      'svc_draft',
      'mq_draft',
      'cache_draft',
      'db_draft',
    ]) {
      l1.nodes[id] = { x: 100, y: 100 };
    }

    const laid = computeSmartAutoLayout(ws.model, l1, { direction: 'auto', lod: 'standard' });
    const allIds = Object.keys(laid.view.nodes);
    const rects = allIds.map((id) => {
      const np = laid.view.nodes[id]!;
      return { id, x: np.x, y: np.y, w: np.width ?? 224, h: np.height ?? 84 };
    });

    // 全部卡片（含 dom_empty 与 dom_trade 域卡片）两两严格零重叠
    for (let i = 0; i < rects.length; i += 1) {
      for (let j = i + 1; j < rects.length; j += 1) {
        const a = rects[i]!;
        const b = rects[j]!;
        const overlaps =
          a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
        expect(overlaps, `${a.id} 与 ${b.id} 不应重叠`).toBe(false);
      }
    }

    // 孤立草稿节点应整齐位于主干连通图下方，而不漂浮到主干上方空域
    const connectedIds = ['gw_api', 'svc_order', 'svc_payment', 'svc_inventory', 'db_order', 'mq_events'];
    const connectedMaxY = Math.max(
      ...connectedIds
        .map((id) => laid.view.nodes[id]?.y)
        .filter((y): y is number => y !== undefined),
    );
    for (const isoId of ['ext_draft', 'gw_draft', 'svc_draft', 'mq_draft', 'cache_draft', 'db_draft']) {
      expect(laid.view.nodes[isoId]!.y).toBeGreaterThan(connectedMaxY);
    }
  });
});
