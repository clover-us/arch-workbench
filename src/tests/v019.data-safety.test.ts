import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { serializeWorkspace } from '../core/engine/serializer';
import { WORKSPACE_FILE_PATHS } from '../core/schema/constants';
import { createSeedWorkspace } from '../core/schema/seedWorkspace';
import { NodeMcpWorkspaceHost } from '../mcp/nodeHost';
import {
  NativeFsAdapter,
  isManagedWorkspaceFilePath,
  type ExternalFileChangeEvent,
  type GitStatusInfo,
  type NativeFsTransport,
} from '../core/storage/nativeFs';
import { HardValidationError, sha256Hex } from '../core/storage/virtualFs';
import { useWorkspaceStore } from '../store/useWorkspaceStore';
import {
  loadProjectRegistry,
  loadProjectRegistryBackupRaw,
  saveProjectRegistry,
  type ProjectEntry,
} from '../utils/projectRegistry';

class MemoryTransport implements NativeFsTransport {
  public files: Record<string, string>;
  public failWrite = false;
  public rootDir = 'C:/tmp/ws/.arch';

  public constructor(files: Record<string, string>) {
    this.files = { ...files };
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
    if (this.failWrite) {
      throw new Error('EACCES: 模拟磁盘只读');
    }
    this.files[relativePath] = content;
    return { sha256: sha256Hex(content) };
  }

  public async deleteFile(relativePath: string): Promise<void> {
    delete this.files[relativePath];
  }

  public async getGitStatus(): Promise<GitStatusInfo> {
    return { isGitRepo: false, branch: null, dirtyFiles: {} };
  }

  public async getGitBaseline(): Promise<string | null> {
    return null;
  }

  public subscribeExternalChange(
    _handler: (event: ExternalFileChangeEvent) => void,
  ): () => void {
    return () => undefined;
  }
}

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  const storage: Storage = {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (key: string) => map.get(key) ?? null,
    key: (index: number) => Array.from(map.keys())[index] ?? null,
    removeItem: (key: string) => {
      map.delete(key);
    },
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
  };
  return storage;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('v0.19 · 数据安全回归（写盘白名单 / 空文件阻断 / 注册表备份 / 持久化失败可见）', () => {
  it('整份写盘只清理序列化器托管文件，sources.yaml / staging / flows 分片一律保留', async () => {
    const seed = createSeedWorkspace();
    const files = serializeWorkspace(seed);
    files['sources.yaml'] = 'schemaVersion: "0.2"\nsources: []\n';
    files['staging/candidates.yaml'] = 'schemaVersion: "0.2"\ncandidates: []\n';
    files['model/flows/order.flows.yaml'] = 'schemaVersion: "0.2"\nflows: {}\n';

    const transport = new MemoryTransport(files);
    const adapter = new NativeFsAdapter(transport);
    const opened = await adapter.openWorkspace('C:/tmp/ws');
    expect(opened.report.hasHardErrors).toBe(false);

    const result = await adapter.writeWorkspace(seed);
    expect(result.deletedPaths).toEqual([]);
    expect(transport.files['sources.yaml']).toBeDefined();
    expect(transport.files['staging/candidates.yaml']).toBeDefined();
    expect(transport.files['model/flows/order.flows.yaml']).toBeDefined();

    // 白名单判定：视图与环境覆盖层可清理，外部资产不可清理
    expect(isManagedWorkspaceFilePath('views/view_l1_system.view.yaml')).toBe(true);
    expect(isManagedWorkspaceFilePath('model/overlays/prod.yaml')).toBe(true);
    expect(isManagedWorkspaceFilePath('sources.yaml')).toBe(false);
    expect(isManagedWorkspaceFilePath('model/flows/order.flows.yaml')).toBe(false);
    expect(isManagedWorkspaceFilePath('staging/candidates.yaml')).toBe(false);

    adapter.dispose();
  });

  it('从工作区移除的视图仍会按白名单清理', async () => {
    const seed = createSeedWorkspace();
    const transport = new MemoryTransport(serializeWorkspace(seed));
    const adapter = new NativeFsAdapter(transport);
    await adapter.openWorkspace('C:/tmp/ws');

    const next = structuredClone(seed);
    const removedViewId = Object.keys(next.views)[0];
    expect(removedViewId).toBeDefined();
    if (removedViewId !== undefined) {
      delete next.views[removedViewId];
    }
    const result = await adapter.writeWorkspace(next);
    expect(result.deletedPaths).toContain(`views/${removedViewId ?? ''}.view.yaml`);
    expect(transport.files[`views/${removedViewId ?? ''}.view.yaml`]).toBeUndefined();

    adapter.dispose();
  });

  it('空 entities.yaml 产生 E_YAML_EMPTY 硬错误，且后续写盘被硬阻断而不是静默清空', async () => {
    const seed = createSeedWorkspace();
    const files = serializeWorkspace(seed);
    files['model/entities.yaml'] = '   \n';

    const transport = new MemoryTransport(files);
    const adapter = new NativeFsAdapter(transport);
    const opened = await adapter.openWorkspace('C:/tmp/ws');
    expect(opened.report.hasHardErrors).toBe(true);
    expect(opened.report.errors.map((e) => e.code)).toContain('E_YAML_EMPTY');

    // 内存模型已因截断丢失实体；此时再保存必须阻断，绝不能让磁盘原文被空模型覆盖
    await expect(adapter.writeWorkspace(seed)).rejects.toThrow(HardValidationError);
    expect(transport.files['model/entities.yaml']).toBe('   \n');

    adapter.dispose();
  });

  it('项目注册表解析失败时备份原文，而不是让后续保存覆盖为空数组', () => {
    vi.stubGlobal('localStorage', createMemoryStorage());
    const corrupt = '[{"id":"proj_a","name":"A","kind":"local"';
    localStorage.setItem('arch_workbench_projects_v1', corrupt);

    expect(loadProjectRegistry()).toEqual([]);
    expect(loadProjectRegistryBackupRaw()).toBe(corrupt);

    // 模拟随后的一次持久化：损坏原文仍可从备份键恢复
    localStorage.setItem('arch_workbench_projects_v1', '[]');
    expect(loadProjectRegistryBackupRaw()).toBe(corrupt);
  });

  it('注册表结构合法但条目全部无效时同样备份原文', () => {
    vi.stubGlobal('localStorage', createMemoryStorage());
    const raw = JSON.stringify([{ unexpected: true }, 42, null]);
    localStorage.setItem('arch_workbench_projects_v1', raw);

    expect(loadProjectRegistry()).toEqual([]);
    expect(loadProjectRegistryBackupRaw()).toBe(raw);
  });

  it('flushPersistNow 在写盘失败时返回 ok=false 并暴露错误，而不是假装保存成功', async () => {
    const seed = createSeedWorkspace();
    const transport = new MemoryTransport(serializeWorkspace(seed));
    const store = useWorkspaceStore.getState();
    await store.mountNativeWorkspace('C:/tmp/ws', transport);

    // 成功路径
    const healthy = await useWorkspaceStore.getState().flushPersistNow();
    expect(healthy.ok).toBe(true);

    // 制造脏数据后让磁盘写入失败
    const cloned = structuredClone(useWorkspaceStore.getState().workspace);
    const firstEntityId = Object.keys(cloned.model.entities)[0];
    expect(firstEntityId).toBeDefined();
    if (firstEntityId !== undefined) {
      const entity = cloned.model.entities[firstEntityId];
      if (entity !== undefined) {
        entity.name = `${entity.name} Renamed`;
      }
    }
    useWorkspaceStore.setState({ workspace: cloned });

    transport.failWrite = true;
    const failed = await useWorkspaceStore.getState().flushPersistNow();
    expect(failed.ok).toBe(false);
    expect(failed.error).toContain('EACCES');
    expect(useWorkspaceStore.getState().lastPersistError).toContain('EACCES');
  });
});

describe('v0.19 · MCP / CLI 写盘硬错误门禁', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  function makeWorkspaceRepo(): { repoDir: string; archDir: string } {
    const repoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'arch-mcp-gate-'));
    tempDirs.push(repoDir);
    const archDir = path.join(repoDir, '.arch');
    const files = serializeWorkspace(createSeedWorkspace());
    for (const [relPath, content] of Object.entries(files)) {
      const target = path.join(archDir, relPath);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, content, 'utf8');
    }
    return { repoDir, archDir };
  }

  it('拒绝写入会破坏工作区的 model YAML', async () => {
    const { repoDir } = makeWorkspaceRepo();
    const host = new NodeMcpWorkspaceHost(repoDir);
    await expect(
      host.writeWorkspaceFileAtomic('model/entities.yaml', 'schemaVersion: "0.2"\nentities: [oops\n'),
    ).rejects.toThrow(/硬错误|E_YAML/);
  });

  it('合法内容仍可正常原子写入', async () => {
    const { repoDir, archDir } = makeWorkspaceRepo();
    const host = new NodeMcpWorkspaceHost(repoDir);
    const before = fs.readFileSync(path.join(archDir, 'model/entities.yaml'), 'utf8');
    await host.writeWorkspaceFileAtomic('model/entities.yaml', before);
    expect(fs.readFileSync(path.join(archDir, 'model/entities.yaml'), 'utf8')).toBe(before);
  });

  it('staging 等非正式模型文件不受语义门禁限制', async () => {
    const { repoDir, archDir } = makeWorkspaceRepo();
    const host = new NodeMcpWorkspaceHost(repoDir);
    await host.writeWorkspaceFileAtomic('staging/candidates.yaml', 'schemaVersion: "0.2"\ncandidates: []\n');
    expect(fs.existsSync(path.join(archDir, 'staging/candidates.yaml'))).toBe(true);
  });

  it('commitWorkspaceChanges 支持跨分区批量提交，并拦截最终态存在硬错误的批量写入', async () => {
    const { repoDir, archDir } = makeWorkspaceRepo();
    const host = new NodeMcpWorkspaceHost(repoDir);
    const seed = createSeedWorkspace();
    // 构造跨分区变更：将已有 table 的 kind 变更为 service（从 schemas.yaml 迁移到 entities.yaml）
    const tableEnt = Object.values(seed.model.entities).find((e) => e.kind === 'table');
    if (tableEnt === undefined) throw new Error('seed table missing');
    const migrated = structuredClone(seed);
    migrated.model.entities[tableEnt.id] = {
      id: tableEnt.id,
      kind: 'service',
      name: tableEnt.name,
    };
    const nextFiles = serializeWorkspace(migrated);
    const entitiesYaml = nextFiles[WORKSPACE_FILE_PATHS.ENTITIES];
    const schemasYaml = nextFiles[WORKSPACE_FILE_PATHS.SCHEMAS];
    if (entitiesYaml === undefined || schemasYaml === undefined) {
      throw new Error('serialized partition missing');
    }

    // 单文件先写 entities.yaml 会因中间态与 schemas.yaml ID 重复而被拒；批量提交应一次通过
    await expect(
      host.writeWorkspaceFileAtomic(WORKSPACE_FILE_PATHS.ENTITIES, entitiesYaml),
    ).rejects.toThrow(/E_DUPLICATE_ID/);

    await host.commitWorkspaceChanges([
      { relativePath: WORKSPACE_FILE_PATHS.ENTITIES, content: entitiesYaml },
      { relativePath: WORKSPACE_FILE_PATHS.SCHEMAS, content: schemasYaml },
    ]);
    expect(fs.readFileSync(path.join(archDir, WORKSPACE_FILE_PATHS.ENTITIES), 'utf8')).toBe(
      entitiesYaml,
    );
    expect(fs.readFileSync(path.join(archDir, WORKSPACE_FILE_PATHS.SCHEMAS), 'utf8')).toBe(
      schemasYaml,
    );

    // 最终态存在硬错误的批量提交仍必须被整体拒绝，且磁盘保持原状
    await expect(
      host.commitWorkspaceChanges([
        { relativePath: WORKSPACE_FILE_PATHS.ENTITIES, content: 'schemaVersion: "0.2"\nentities: [broken\n' },
      ]),
    ).rejects.toThrow(/硬错误|E_YAML/);
    expect(fs.readFileSync(path.join(archDir, WORKSPACE_FILE_PATHS.ENTITIES), 'utf8')).toBe(
      entitiesYaml,
    );
  });
});

describe('v0.19 · 挂载返回值与空闲冲刷守卫', () => {
  it('mountNativeWorkspace 正常挂载返回 true，且空闲时 flushPendingPersistIfNeeded 不触盘', async () => {
    const seed = createSeedWorkspace();
    let writeCount = 0;
    const baseTransport = new MemoryTransport(serializeWorkspace(seed));
    const countingTransport: NativeFsTransport = {
      openWorkspace: () => baseTransport.openWorkspace(),
      listFiles: () => baseTransport.listFiles(),
      readFile: (p) => baseTransport.readFile(p),
      writeFileAtomic: async (p, c) => {
        writeCount += 1;
        return baseTransport.writeFileAtomic(p, c);
      },
      deleteFile: (p) => baseTransport.deleteFile(p),
      getGitStatus: () => baseTransport.getGitStatus(),
      getGitBaseline: () => baseTransport.getGitBaseline(),
      subscribeExternalChange: (h) => baseTransport.subscribeExternalChange(h),
    };

    const { useWorkspaceStore } = await import('../store/useWorkspaceStore');
    const mounted = await useWorkspaceStore
      .getState()
      .mountNativeWorkspace('C:/tmp/ws-return-check', countingTransport);
    expect(mounted).toBe(true);

    // 未发生编辑时调用 flushPendingPersistIfNeeded 应直接返回 ok 且零写盘
    const idleResult = await useWorkspaceStore.getState().flushPendingPersistIfNeeded();
    expect(idleResult.ok).toBe(true);
    expect(writeCount).toBe(0);
  });
});

describe('v0.19 · 模板项目 id 生成', () => {
  it('纯中文名称不再全部退化成 ws_project', async () => {
    const { createWorkspaceFromTemplate } = await import('../core/schema/projectTemplates');
    const a = createWorkspaceFromTemplate('blank', '订单中心');
    const b = createWorkspaceFromTemplate('blank', '支付网关');
    expect(a.config.id).toMatch(/^ws_[0-9a-f]{8}$/);
    expect(b.config.id).toMatch(/^ws_[0-9a-f]{8}$/);
    expect(a.config.id).not.toBe(b.config.id);
    // 同名重复创建必须稳定
    expect(createWorkspaceFromTemplate('blank', '订单中心').config.id).toBe(a.config.id);
  });
});

describe('v0.19 · 注册表写入辅助', () => {
  it('saveProjectRegistry 在无 localStorage 环境下安全降级', () => {
    const entry: ProjectEntry = {
      id: 'p1',
      name: 'P1',
      kind: 'sandbox',
      pinned: false,
      archived: false,
      tags: [],
      entityCount: 0,
      relationCount: 0,
      viewCount: 0,
      lastOpenedAt: 1,
      createdAt: 1,
    };
    expect(() => saveProjectRegistry([entry])).not.toThrow();
  });
});