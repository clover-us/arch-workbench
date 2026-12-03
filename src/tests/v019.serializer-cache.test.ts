import { describe, expect, it } from 'vitest';
import { applyPatchOps } from '../store/commandBus';
import { createWorkspaceSerializeCache, serializeWorkspace } from '../core/engine/serializer';
import { createSeedWorkspace } from '../core/schema/seedWorkspace';
import { WORKSPACE_FILE_PATHS } from '../core/schema/constants';

describe('v0.19 · 序列化增量缓存', () => {
  it('缓存与非缓存序列化结果完全一致', () => {
    const workspace = createSeedWorkspace();
    const cache = createWorkspaceSerializeCache();
    expect(serializeWorkspace(workspace, cache)).toEqual(serializeWorkspace(workspace));
  });

  it('仅改视图时复用实体文件文本，且整体输出等于非缓存结果', () => {
    const workspace = createSeedWorkspace();
    const cache = createWorkspaceSerializeCache();
    const first = serializeWorkspace(workspace, cache);

    const viewId = workspace.config.defaultViewId;
    const firstNodeId = Object.keys(workspace.views[viewId]!.nodes)[0]!;
    const dragged = applyPatchOps(workspace, [
      {
        target: 'view_node',
        action: 'upsert',
        viewId,
        id: firstNodeId,
        value: { x: 512, y: 384 },
      },
    ]);

    const cached = serializeWorkspace(dragged, cache);
    expect(cached).toEqual(serializeWorkspace(dragged));
    expect(cached[WORKSPACE_FILE_PATHS.ENTITIES]).toBe(
      first[WORKSPACE_FILE_PATHS.ENTITIES],
    );
    expect(cached[WORKSPACE_FILE_PATHS.SCHEMAS]).toBe(first[WORKSPACE_FILE_PATHS.SCHEMAS]);
    expect(cached[WORKSPACE_FILE_PATHS.RELATIONS]).toBe(
      first[WORKSPACE_FILE_PATHS.RELATIONS],
    );
    expect(cached[WORKSPACE_FILE_PATHS.viewPath(viewId)]).not.toBe(
      first[WORKSPACE_FILE_PATHS.viewPath(viewId)],
    );
  });

  it('仅改实体时复用其他视图文本，实体文件同步更新', () => {
    const workspace = createSeedWorkspace();
    const cache = createWorkspaceSerializeCache();
    const first = serializeWorkspace(workspace, cache);

    const entityId = Object.keys(workspace.model.entities)[0]!;
    const entity = workspace.model.entities[entityId]!;
    const renamed = {
      ...workspace,
      model: {
        ...workspace.model,
        entities: {
          ...workspace.model.entities,
          [entityId]: { ...entity, name: `${entity.name}·缓存探针` },
        },
      },
    };

    const cached = serializeWorkspace(renamed, cache);
    expect(cached).toEqual(serializeWorkspace(renamed));
    for (const viewId of Object.keys(workspace.views)) {
      const path = WORKSPACE_FILE_PATHS.viewPath(viewId);
      expect(cached[path]).toBe(first[path]);
    }
    expect(cached[WORKSPACE_FILE_PATHS.ENTITIES]).not.toBe(
      first[WORKSPACE_FILE_PATHS.ENTITIES],
    );
  });

  it('删除视图后缓存不会复活已删除文件', () => {
    const workspace = createSeedWorkspace();
    const cache = createWorkspaceSerializeCache();
    serializeWorkspace(workspace, cache);

    const viewId = Object.keys(workspace.views).find(
      (id) => id !== workspace.config.defaultViewId,
    ) ?? workspace.config.defaultViewId;
    const remainingViews = { ...workspace.views };
    delete remainingViews[viewId];

    const cached = serializeWorkspace({ ...workspace, views: remainingViews }, cache);
    expect(cached[WORKSPACE_FILE_PATHS.viewPath(viewId)]).toBeUndefined();
    expect(cached).toEqual(
      serializeWorkspace({ ...workspace, views: remainingViews }),
    );
  });

  it('schemaVersion 变化会让缓存失效', () => {
    const workspace = createSeedWorkspace();
    const cache = createWorkspaceSerializeCache();
    serializeWorkspace(workspace, cache);

    const bumped = {
      ...workspace,
      model: { ...workspace.model, schemaVersion: '9.9' as (typeof workspace.model.schemaVersion) },
    };
    const cached = serializeWorkspace(bumped, cache);
    expect(cached[WORKSPACE_FILE_PATHS.ENTITIES]).toContain('schemaVersion: "9.9"');
  });
});