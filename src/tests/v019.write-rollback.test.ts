import { describe, expect, it } from 'vitest';
import { applyPatchOps } from '../store/commandBus';
import { serializeWorkspace } from '../core/engine/serializer';
import { createSeedWorkspace } from '../core/schema/seedWorkspace';
import { WORKSPACE_FILE_PATHS } from '../core/schema/constants';
import {
  NativeFsAdapter,
  type ExternalFileChangeEvent,
  type GitStatusInfo,
  type NativeFsTransport,
} from '../core/storage/nativeFs';
import { sha256Hex, VirtualFsAdapter } from '../core/storage/virtualFs';
import type { WorkspaceState } from '../core/schema/types';

/**
 * 可注入故障的内存传输层：按「写盘/删除调用序号」触发一次失败，
 * 用于验证多文件保存的补偿回滚（失败后 nextWriteFailAt 自动清空，回滚写盘可正常执行）。
 */
class FlakyTransport implements NativeFsTransport {
  public files: Record<string, string>;
  public writeCalls = 0;
  public deleteCalls = 0;
  public writtenPathLog: string[] = [];
  public deletedPathLog: string[] = [];
  public nextWriteFailAt: number | null = null;
  public nextDeleteFailAt: number | null = null;
  public rootDir = 'C:/tmp/ws/.arch';
  private externalListeners = new Set<(event: ExternalFileChangeEvent) => void>();

  public constructor(files: Record<string, string>) {
    this.files = { ...files };
  }

  public snapshot(): Record<string, string> {
    return { ...this.files };
  }

  public async openWorkspace(): Promise<{
    rootDir: string;
    files: Record<string, string>;
  }> {
    return { rootDir: this.rootDir, files: { ...this.files } };
  }

  public async listFiles(): Promise<string[]> {
    return Object.keys(this.files).sort();
  }

  public async readFile(relativePath: string): Promise<string | null> {
    return this.files[relativePath] ?? null;
  }

  public async writeFileAtomic(
    relativePath: string,
    content: string,
  ): Promise<{ sha256: string }> {
    this.writeCalls += 1;
    this.writtenPathLog.push(relativePath);
    if (this.nextWriteFailAt !== null && this.writeCalls === this.nextWriteFailAt) {
      this.nextWriteFailAt = null;
      throw new Error('EIO: 模拟第 N 次写盘失败');
    }
    this.files[relativePath] = content;
    return { sha256: sha256Hex(content) };
  }

  public async deleteFile(relativePath: string): Promise<void> {
    this.deleteCalls += 1;
    this.deletedPathLog.push(relativePath);
    if (this.nextDeleteFailAt !== null && this.deleteCalls === this.nextDeleteFailAt) {
      this.nextDeleteFailAt = null;
      throw new Error('EIO: 模拟删除失败');
    }
    delete this.files[relativePath];
  }

  public async getGitStatus(): Promise<GitStatusInfo> {
    return { isGitRepo: false, branch: null, dirtyFiles: {} };
  }

  public async getGitBaseline(): Promise<string | null> {
    return null;
  }

  public subscribeExternalChange(
    handler: (event: ExternalFileChangeEvent) => void,
  ): () => void {
    this.externalListeners.add(handler);
    return () => {
      this.externalListeners.delete(handler);
    };
  }

  public emitExternalChange(event: ExternalFileChangeEvent): void {
    for (const handler of this.externalListeners) {
      handler(event);
    }
  }
}

function pickEntityId(workspace: WorkspaceState, kind: string): string {
  const found = Object.values(workspace.model.entities).find(
    (entity) => entity.kind === kind,
  );
  if (found === undefined) throw new Error(`种子工作区缺少 ${kind} 实体`);
  return found.id;
}

function renameEntity(workspace: WorkspaceState, entityId: string): WorkspaceState {
  const entity = workspace.model.entities[entityId];
  if (entity === undefined) throw new Error(`实体不存在：${entityId}`);
  return {
    ...workspace,
    model: {
      ...workspace.model,
      entities: {
        ...workspace.model.entities,
        [entityId]: { ...entity, name: `${entity.name}·回滚探针` },
      },
    },
  };
}

/** 同时改动 entities.yaml / schemas.yaml / 视图 / workspace.yaml 四个文件 */
function buildMultiFileChange(seed: WorkspaceState): WorkspaceState {
  const serviceId = pickEntityId(seed, 'service');
  const tableId = pickEntityId(seed, 'table');
  const afterEntities = renameEntity(renameEntity(seed, serviceId), tableId);
  const viewId = afterEntities.config.defaultViewId;
  const firstNodeId = Object.keys(afterEntities.views[viewId]?.nodes ?? {})[0];
  if (firstNodeId === undefined) throw new Error('种子工作区缺少视图节点');
  const afterLayout = applyPatchOps(afterEntities, [
    { target: 'view_node', action: 'upsert', viewId, id: firstNodeId, value: { x: 321, y: 654 } },
  ]);
  return { ...afterLayout, config: { ...afterLayout.config, name: '回滚探针工作区' } };
}

async function openAdapter(
  workspace: WorkspaceState,
): Promise<{ transport: FlakyTransport; adapter: NativeFsAdapter }> {
  const transport = new FlakyTransport(serializeWorkspace(workspace));
  const adapter = new NativeFsAdapter(transport);
  const opened = await adapter.openWorkspace('C:/tmp/ws');
  expect(opened.report.hasHardErrors).toBe(false);
  return { transport, adapter };
}

describe('v0.19 · 写盘失败回滚（多文件补偿事务）', () => {
  it('多文件保存中途失败时，磁盘恢复到保存前状态', async () => {
    const seed = createSeedWorkspace();
    const { transport, adapter } = await openAdapter(seed);
    const before = transport.snapshot();
    const changed = buildMultiFileChange(seed);

    transport.nextWriteFailAt = transport.writeCalls + 3;
    await expect(adapter.writeWorkspace(changed)).rejects.toThrow(/回滚到保存前状态/);

    expect(transport.snapshot()).toEqual(before);

    // 回滚后内存基线退回旧状态：下一次保存应完整落盘并收敛到新内容
    const retry = await adapter.writeWorkspace(changed);
    expect(retry.writtenPaths.length).toBeGreaterThanOrEqual(3);
    expect(transport.snapshot()).toEqual(serializeWorkspace(changed));
  });

  it('删除阶段失败时，被删除的视图文件恢复原内容', async () => {
    const seed = createSeedWorkspace();
    const { transport, adapter } = await openAdapter(seed);
    const before = transport.snapshot();

    const removedViewId = Object.keys(seed.views).find(
      (id) => id !== seed.config.defaultViewId,
    );
    if (removedViewId === undefined) throw new Error('种子工作区需要至少两个视图');
    const remainingViews = { ...seed.views };
    delete remainingViews[removedViewId];

    transport.nextDeleteFailAt = transport.deleteCalls + 1;
    await expect(
      adapter.writeWorkspace({ ...seed, views: remainingViews }),
    ).rejects.toThrow(/回滚到保存前状态/);

    expect(transport.snapshot()).toEqual(before);
    expect(transport.files[WORKSPACE_FILE_PATHS.viewPath(removedViewId)]).toBe(
      before[WORKSPACE_FILE_PATHS.viewPath(removedViewId)],
    );
  });

  it('writeFiles 中途失败时，已写入的文件一并回滚', async () => {
    const seed = createSeedWorkspace();
    const { transport, adapter } = await openAdapter(seed);
    const before = transport.snapshot();
    const serialized = serializeWorkspace(seed);

    const changedFiles: Record<string, string> = {
      [WORKSPACE_FILE_PATHS.RULES]: `${serialized[WORKSPACE_FILE_PATHS.RULES] ?? ''}\n# 回滚探针\n`,
      'sources.yaml': 'schemaVersion: "0.2"\nsources: []\n',
    };

    transport.nextWriteFailAt = transport.writeCalls + 2;
    await expect(adapter.writeFiles(changedFiles)).rejects.toThrow(/回滚到保存前状态/);
    expect(transport.snapshot()).toEqual(before);
  });

  it('虚拟适配器整份写盘同样不清理 sources.yaml / staging 等外部资产', async () => {
    const seed = createSeedWorkspace();
    const vfs = new VirtualFsAdapter(seed);
    await vfs.writeFiles({
      'sources.yaml': 'schemaVersion: "0.2"\nsources: []\n',
      'staging/candidates.yaml': 'schemaVersion: "0.2"\ncandidates: []\n',
    });

    const result = await vfs.writeWorkspace(seed);
    expect(result.deletedPaths).toEqual([]);
    expect(await vfs.readFile('sources.yaml')).toContain('sources: []');
    expect(await vfs.readFile('staging/candidates.yaml')).toContain('candidates: []');
  });

  it('中途失败仅回滚已触碰文件，且保留回滚写回的 SHA-256 防回声记录', async () => {
    const seed = createSeedWorkspace();
    const { transport, adapter } = await openAdapter(seed);
    const before = transport.snapshot();
    const changed = buildMultiFileChange(seed);

    let externalEventCount = 0;
    adapter.onExternalChange(() => {
      externalEventCount += 1;
    });

    // 第 2 次写盘失败：第 3/4 个计划文件尚未执行，回滚不应触碰它们
    transport.writtenPathLog = [];
    transport.nextWriteFailAt = transport.writeCalls + 2;
    await expect(adapter.writeWorkspace(changed)).rejects.toThrow(/已将 2 个文件回滚到保存前状态/);

    // 总写盘调用应为：2 次正向尝试（第 2 次抛错）+ 2 次回滚写回 = 4 次，未触碰第 3/4 文件
    expect(transport.writtenPathLog).toHaveLength(4);
    const rolledBackPath = transport.writtenPathLog[0];
    if (rolledBackPath === undefined) throw new Error('expected rolled back path');
    const rolledBackContent = before[rolledBackPath];
    if (rolledBackContent === undefined) throw new Error('expected original content');

    // 模拟文件监听器延迟回推回滚写回的同一内容：应被防回声表吸收，不误报外部变更
    transport.emitExternalChange({
      path: rolledBackPath,
      content: rolledBackContent,
      sha256: sha256Hex(rolledBackContent),
    });
    expect(externalEventCount).toBe(0);
  });
});