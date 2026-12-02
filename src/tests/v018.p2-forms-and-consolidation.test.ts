import { describe, expect, it } from 'vitest';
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
});
