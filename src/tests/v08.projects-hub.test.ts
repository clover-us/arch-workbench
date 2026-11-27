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
});
