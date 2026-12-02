import { describe, expect, it } from 'vitest';
import {
  deserializeWorkspaceWithDiagnostics,
  serializeWorkspace,
} from '../core/engine/serializer';
import { validateWorkspace } from '../core/engine/validator';
import {
  PROJECT_TEMPLATES,
  createWorkspaceFromTemplate,
  sortProjectSummaries,
} from '../core/schema/projectTemplates';
import { buildCommandPaletteItems, searchCommandPalette } from '../store/commandSearch';
import { useWorkspaceStore } from '../store/useWorkspaceStore';

describe('Projects Hub · 架构模板契约、确定性排序与主页导航检索', () => {
  it('所有内置架构模板均满足 0 Hard Error / 0 Soft Warning 与序列化幂等律', () => {
    for (const tpl of PROJECT_TEMPLATES) {
      const ws = createWorkspaceFromTemplate(tpl.id, `Test ${tpl.id}`, 'Template verification');
      const report = validateWorkspace(ws);
      expect(report.errors).toEqual([]);
      expect(report.warnings).toEqual([]);

      const firstPass = serializeWorkspace(ws);
      const parsed = deserializeWorkspaceWithDiagnostics(firstPass);
      expect(parsed.diagnostics).toEqual([]);
      const secondPass = serializeWorkspace(parsed.workspace);
      expect(secondPass).toEqual(firstPass);
    }
  });

  it('项目列表确定性排序：置顶优先 -> 最近打开降序 -> 名称 ASCII 升序', () => {
    const sorted = sortProjectSummaries([
      { name: 'Beta', pinned: false, lastOpenedAt: 1000 },
      { name: 'Alpha', pinned: false, lastOpenedAt: 2000 },
      { name: 'Pinned Old', pinned: true, lastOpenedAt: 500 },
      { name: 'Pinned New', pinned: true, lastOpenedAt: 1500 },
      { name: 'Alpha Tie', pinned: false, lastOpenedAt: 2000 },
    ]);

    expect(sorted.map((s) => s.name)).toEqual([
      'Pinned New',
      'Pinned Old',
      'Alpha',
      'Alpha Tie',
      'Beta',
    ]);
  });

  it('命令面板支持快速检索「主页 / home」返回 Projects Hub', () => {
    const ws = createWorkspaceFromTemplate('blank', 'My Project');
    const items = buildCommandPaletteItems(ws, null, false);
    const hits = searchCommandPalette(items, '主页');
    expect(hits[0]?.actionId).toBe('go_home');
  });

  it('空白项目支持单选/多选画布类型，所有组合均满足 0 Error / 0 Warning 与序列化幂等', () => {
    const combos = [
      ['architecture'],
      ['er'],
      ['flow'],
      ['architecture', 'er'],
      ['architecture', 'flow'],
      ['er', 'flow'],
      ['architecture', 'er', 'flow'],
    ] as const;

    for (const canvasKinds of combos) {
      const ws = createWorkspaceFromTemplate(
        'blank',
        `Blank ${canvasKinds.join('_')}`,
        'Multi-canvas test',
        { canvasKinds },
      );
      const report = validateWorkspace(ws);
      expect(report.errors).toEqual([]);
      expect(report.warnings).toEqual([]);
      expect(Object.keys(ws.views)).toHaveLength(canvasKinds.length);
      expect(ws.views[ws.config.defaultViewId]?.kind).toBe(canvasKinds[0]);

      const firstPass = serializeWorkspace(ws);
      const parsed = deserializeWorkspaceWithDiagnostics(firstPass);
      expect(parsed.diagnostics).toEqual([]);
      expect(serializeWorkspace(parsed.workspace)).toEqual(firstPass);
    }
  });

  it('从单视图项目后续新建 L1 / Cache / Lineage 视图时，autoPopulate 与 addEntityToView 自动挂载并联动', () => {
    const erWs = createWorkspaceFromTemplate('blank', 'Solo ER', undefined, {
      canvasKinds: ['er'],
    });
    useWorkspaceStore.setState({
      workspace: erWs,
      activeViewId: erWs.config.defaultViewId,
      activeFlowId: null,
      sequencePreviewMode: false,
    });

    // 1. 后续新建 L1 架构图：自动挂载已有 Main Database (db_main)
    const l1Id = useWorkspaceStore.getState().createView({
      name: 'L1 系统上下文',
      kind: 'architecture',
      autoPopulate: true,
    });
    const l1View = useWorkspaceStore.getState().workspace.views[l1Id];
    expect(l1View?.nodes['db_main']).toBeDefined();

    // 2. 新建缓存容器并联动挂载到 L1 + 绑定新 Cache 视图
    const cacheId = useWorkspaceStore.getState().createModelEntity({
      kind: 'cache',
      name: 'Session Cache',
    });
    expect(cacheId).not.toBeNull();
    expect(useWorkspaceStore.getState().addEntityToView(l1Id, cacheId!)).toBe(true);
    expect(useWorkspaceStore.getState().workspace.views[l1Id]?.nodes[cacheId!]).toBeDefined();

    const cacheViewId = useWorkspaceStore.getState().createView({
      name: 'Session Cache · Cache',
      kind: 'er',
      dataModelKind: 'cache',
      rootEntityId: cacheId!,
      autoPopulate: true,
    });
    expect(useWorkspaceStore.getState().workspace.views[cacheViewId]?.rootEntityId).toBe(cacheId);

    // 3. 新建 Data Lineage 视图：自动挂载模型中已有数据表 tbl_items
    const lineageId = useWorkspaceStore.getState().createView({
      name: '跨存储数据血缘',
      kind: 'er',
      dataModelKind: 'lineage',
      autoPopulate: true,
    });
    expect(useWorkspaceStore.getState().workspace.views[lineageId]?.nodes['tbl_items']).toBeDefined();

    const report = validateWorkspace(useWorkspaceStore.getState().workspace);
    expect(report.errors).toEqual([]);
    expect(report.warnings).toEqual([]);
  });
});
