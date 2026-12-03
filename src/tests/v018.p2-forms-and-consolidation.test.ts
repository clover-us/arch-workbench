import { describe, expect, it } from 'vitest';
import {
  getProtocolSuggestionsForRelation,
  getQuickRelationPresets,
} from '../components/canvas/relationPresets';
import { createSeedWorkspace } from '../core/schema/seedWorkspace';
import { buildCommandPaletteItems } from '../store/commandSearch';
import { useWorkspaceStore } from '../store/useWorkspaceStore';

describe('P2 表单细节与入口收拢回归验证', () => {
  it('openMcpConfig 统一收拢至 SettingsModal 的 mcp 页签，不再弹出重复旧版独立弹窗', () => {
    const store = useWorkspaceStore.getState();
    store.closeSettings();
    store.closeMcpConfig();

    store.openMcpConfig();
    const after = useWorkspaceStore.getState();
    expect(after.settingsOpen).toBe(true);
    expect(after.settingsTab).toBe('mcp');
    expect(after.mcpConfigOpen).toBe(false);

    after.closeSettings();
  });

  it('命令面板动作清单不含过时的内部版本号徽标（如 v0.6）', () => {
    const ws = createSeedWorkspace();
    const items = buildCommandPaletteItems(ws, null, false);
    const assetsCmd = items.find((i) => i.actionId === 'open_assets');
    expect(assetsCmd).toBeDefined();
    expect(assetsCmd?.badge).toBe('ASSETS');
    expect(items.some((i) => i.badge !== undefined && /^v0\./i.test(i.badge))).toBe(false);
  });

  it('实体成员更新仅脏标 model/*.yaml，不破坏既有 Entity.id 且可单步撤销', async () => {
    const store = useWorkspaceStore.getState();
    await store.resetVfsBaseline();

    const targetEntity = Object.values(store.workspace.model.entities).find(
      (e) => (e.members?.length ?? 0) > 0,
    );
    expect(targetEntity).toBeDefined();
    const originalMember = targetEntity!.members![0]!;

    store.updateEntity(
      targetEntity!.id,
      (prev) => ({
        ...prev,
        members: (prev.members ?? []).map((m) =>
          m.id === originalMember.id
            ? { ...m, name: `${originalMember.name}_renamed`, dataType: 'varchar(64)' }
            : m,
        ),
      }),
      `更新成员 ${originalMember.name}_renamed`,
    );
    await useWorkspaceStore.getState().flushPersistNow();

    const afterEdit = useWorkspaceStore.getState();
    const updatedMember = afterEdit.workspace.model.entities[targetEntity!.id]?.members?.find(
      (m) => m.id === originalMember.id,
    );
    expect(updatedMember?.name).toBe(`${originalMember.name}_renamed`);
    expect(updatedMember?.dataType).toBe('varchar(64)');

    const dirtyPaths = afterEdit.fileStatuses.filter((f) => f.dirty).map((f) => f.path);
    expect(dirtyPaths.some((p) => p.startsWith('model/'))).toBe(true);
    expect(dirtyPaths.some((p) => p.startsWith('views/'))).toBe(false);

    afterEdit.undo();
    const restoredMember = useWorkspaceStore
      .getState()
      .workspace.model.entities[targetEntity!.id]?.members?.find((m) => m.id === originalMember.id);
    expect(restoredMember?.name).toBe(originalMember.name);
  });

  it('batchUpdateEntities 原子批量打标签：仅脏标 model/*.yaml，支持单步撤销与重做', async () => {
    const store = useWorkspaceStore.getState();
    await store.resetVfsBaseline();

    const services = Object.values(store.workspace.model.entities)
      .filter((e) => e.kind === 'service')
      .slice(0, 2);
    expect(services.length).toBe(2);
    const ids = services.map((s) => s.id);

    const updatedCount = store.batchUpdateEntities(
      ids,
      (prev) => ({ ...prev, tech: [...(prev.tech ?? []), 'OpenTelemetry'] }),
      '批量添加技术栈标签 OpenTelemetry',
    );
    expect(updatedCount).toBe(2);
    await useWorkspaceStore.getState().flushPersistNow();

    const after = useWorkspaceStore.getState();
    for (const id of ids) {
      expect(after.workspace.model.entities[id]?.tech).toContain('OpenTelemetry');
    }
    const dirtyPaths = after.fileStatuses.filter((f) => f.dirty).map((f) => f.path);
    expect(dirtyPaths.some((p) => p.startsWith('model/'))).toBe(true);
    expect(dirtyPaths.some((p) => p.startsWith('views/'))).toBe(false);

    after.undo();
    for (const id of ids) {
      expect(useWorkspaceStore.getState().workspace.model.entities[id]?.tech ?? []).not.toContain(
        'OpenTelemetry',
      );
    }
  });

  it('连线快选协议推荐按起终点实体类型智能匹配', () => {
    const dbPresets = getQuickRelationPresets('service', 'database');
    expect(dbPresets[0]?.kind).toBe('data_rw');
    expect(dbPresets.some((p) => p.protocol === 'SQL')).toBe(true);

    const mqPresets = getQuickRelationPresets('service', 'queue');
    expect(mqPresets.every((p) => p.kind === 'async')).toBe(true);

    const fkPresets = getQuickRelationPresets('table', 'table');
    expect(fkPresets.every((p) => p.kind === 'foreign_key')).toBe(true);

    expect(getProtocolSuggestionsForRelation('sync', 'service')).toContain('gRPC');
    expect(getProtocolSuggestionsForRelation('data_rw', 'cache')).toContain('Redis');
    expect(getProtocolSuggestionsForRelation('foreign_key', 'table')).toHaveLength(0);
  });

  it('openFlowSequenceView 严格 1:1 复用已有时序视图（不重复新建）且支持返回原架构视图', async () => {
    const store = useWorkspaceStore.getState();
    await store.resetVfsBaseline();

    const originViewId = store.activeViewId;
    const flowId = Object.keys(store.workspace.model.flows)[0]!;
    const firstViewId = store.openFlowSequenceView(flowId);
    expect(firstViewId).not.toBeNull();
    expect(useWorkspaceStore.getState().activeViewId).toBe(firstViewId);
    expect(useWorkspaceStore.getState().sequencePreviewMode).toBe(false);
    expect(useWorkspaceStore.getState().lastArchViewIdBeforeSequence).toBe(originViewId);

    // 一键返回来源架构视图
    useWorkspaceStore.getState().returnFromSequenceView();
    expect(useWorkspaceStore.getState().activeViewId).toBe(originViewId);

    // 再次打开同一条链路：必须 1:1 复用已存在的时序视图，绝不重复创建
    const viewCountBefore = Object.keys(useWorkspaceStore.getState().workspace.views).length;
    const secondViewId = useWorkspaceStore.getState().openFlowSequenceView(flowId);
    expect(secondViewId).toBe(firstViewId);
    expect(Object.keys(useWorkspaceStore.getState().workspace.views).length).toBe(viewCountBefore);
  });
});
