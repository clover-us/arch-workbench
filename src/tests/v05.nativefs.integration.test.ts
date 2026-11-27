import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { WORKSPACE_FILE_PATHS } from '../core/schema/constants';
import {
  NativeFsAdapter,
  normalizeArchRelativePath,
  type ExternalFileChangeEvent,
  type GitStatusInfo,
  type NativeFsTransport,
} from '../core/storage/nativeFs';
import { HardValidationError, sha256Hex } from '../core/storage/virtualFs';

/**
 * 真实本地磁盘集成测试传输层：
 * 使用 Node fs 执行与 Go backend 完全一致的 tmp -> fsync -> rename 原子写盘、
 * 真实 Git 命令读取分支与 HEAD 基线，以及可触发外部磁盘变更回调。
 */
class NodeDiskTestTransport implements NativeFsTransport {
  private archDir = '';
  private repoRoot = '';
  private readonly handlers = new Set<(evt: ExternalFileChangeEvent) => void>();

  public async openWorkspace(
    rootDir: string,
  ): Promise<{ rootDir: string; files: Record<string, string> }> {
    const abs = path.resolve(rootDir);
    const candidate = path.basename(abs) === '.arch' ? abs : path.join(abs, '.arch');
    this.archDir = candidate;
    this.repoRoot = path.dirname(candidate);

    const files: Record<string, string> = {};
    const walk = (dir: string): void => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(full);
        } else if (entry.name.endsWith('.yaml')) {
          const rel = path.relative(this.archDir, full).replace(/\\/g, '/');
          files[rel] = fs.readFileSync(full, 'utf8');
        }
      }
    };
    walk(this.archDir);
    return { rootDir: this.archDir, files };
  }

  public async listFiles(): Promise<string[]> {
    const out: string[] = [];
    const walk = (dir: string): void => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.name.endsWith('.yaml')) {
          out.push(path.relative(this.archDir, full).replace(/\\/g, '/'));
        }
      }
    };
    walk(this.archDir);
    return out.sort();
  }

  public async readFile(relativePath: string): Promise<string | null> {
    const norm = normalizeArchRelativePath(relativePath);
    const full = path.join(this.archDir, ...norm.split('/'));
    if (!fs.existsSync(full)) return null;
    return fs.readFileSync(full, 'utf8');
  }

  public async writeFileAtomic(
    relativePath: string,
    content: string,
  ): Promise<{ sha256: string }> {
    const norm = normalizeArchRelativePath(relativePath);
    const full = path.join(this.archDir, ...norm.split('/'));
    const dir = path.dirname(full);
    fs.mkdirSync(dir, { recursive: true });

    // tmp -> fsync -> rename 原子替换落盘
    const tmpPath = path.join(dir, `.arch-tmp-${Date.now()}-${Math.random().toString(16).slice(2)}.yaml`);
    const fd = fs.openSync(tmpPath, 'w');
    try {
      fs.writeFileSync(fd, content, 'utf8');
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmpPath, full);

    const hash = sha256Hex(content);

    // 模拟 OS fsnotify 立即回传自身写入事件，验证 SHA-256 防回声协议
    for (const h of this.handlers) {
      h({ path: norm, content, sha256: hash });
    }

    return { sha256: hash };
  }

  public async deleteFile(relativePath: string): Promise<void> {
    const norm = normalizeArchRelativePath(relativePath);
    const full = path.join(this.archDir, ...norm.split('/'));
    if (fs.existsSync(full)) {
      fs.unlinkSync(full);
    }
  }

  public async getGitStatus(): Promise<GitStatusInfo> {
    try {
      const branch = execFileSync(
        'git',
        ['-C', this.repoRoot, 'rev-parse', '--abbrev-ref', 'HEAD'],
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
      ).trim();
      const rawStatus = execFileSync(
        'git',
        ['-C', this.repoRoot, 'status', '--porcelain', '--', '.arch'],
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
      );
      const dirtyFiles: GitStatusInfo['dirtyFiles'] = {};
      for (const line of rawStatus.split('\n')) {
        if (line.length < 4) continue;
        const xy = line.slice(0, 2);
        const rel = line.slice(3).trim().replace(/^\.arch\//, '');
        if (!rel) continue;
        dirtyFiles[rel] = xy === '??' ? 'untracked' : xy.includes('D') ? 'deleted' : 'modified';
      }
      return { isGitRepo: true, branch, dirtyFiles };
    } catch {
      return { isGitRepo: false, branch: null, dirtyFiles: {} };
    }
  }

  public async getGitBaseline(relativePath: string): Promise<string | null> {
    const norm = normalizeArchRelativePath(relativePath);
    try {
      return execFileSync(
        'git',
        ['-C', this.repoRoot, 'show', `HEAD:.arch/${norm}`],
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
      );
    } catch {
      return null;
    }
  }

  public subscribeExternalChange(
    handler: (event: ExternalFileChangeEvent) => void,
  ): () => void {
    this.handlers.add(handler);
    return () => {
      this.handlers.delete(handler);
    };
  }

  public simulateExternalDiskWrite(relativePath: string, content: string): void {
    const norm = normalizeArchRelativePath(relativePath);
    const full = path.join(this.archDir, ...norm.split('/'));
    fs.writeFileSync(full, content, 'utf8');
    const hash = sha256Hex(content);
    for (const h of this.handlers) {
      h({ path: norm, content, sha256: hash });
    }
  }
}

const tempDirs: string[] = [];

function createTempArchRepo(withGit: boolean): string {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'arch-workbench-v05-'));
  tempDirs.push(tmpRoot);

  const srcArch = path.resolve(process.cwd(), '.arch');
  const dstArch = path.join(tmpRoot, '.arch');
  fs.cpSync(srcArch, dstArch, { recursive: true });

  if (withGit) {
    execFileSync('git', ['-C', tmpRoot, 'init', '-b', 'main'], { stdio: 'ignore' });
    execFileSync('git', ['-C', tmpRoot, 'config', 'user.email', 'test@arch-workbench.dev'], { stdio: 'ignore' });
    execFileSync('git', ['-C', tmpRoot, 'config', 'user.name', 'Arch Test'], { stdio: 'ignore' });
    execFileSync('git', ['-C', tmpRoot, 'add', '.arch'], { stdio: 'ignore' });
    execFileSync('git', ['-C', tmpRoot, 'commit', '-m', 'init .arch workspace'], { stdio: 'ignore' });
  }

  return tmpRoot;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('v0.5 · NativeFsAdapter 真实磁盘原子落盘、SHA-256 防回声与 Git 原生基线', () => {
  it('挂载真实 .arch/ 目录并通过 0 Hard Error / 0 Soft Warning 校验，支持真实 Git 分支与 HEAD 行级 Diff', async () => {
    const tmpRepo = createTempArchRepo(true);
    const transport = new NodeDiskTestTransport();
    const adapter = new NativeFsAdapter(transport);

    const opened = await adapter.openWorkspace(tmpRepo);
    expect(opened.report.hasHardErrors).toBe(false);
    expect(opened.report.warnings).toHaveLength(0);
    expect(opened.gitStatus.isGitRepo).toBe(true);
    expect(opened.gitStatus.branch).toBe('main');

    // 仅拖拽节点坐标 -> 原子写盘仅触碰 views/view_l1_system.view.yaml，Git HEAD Diff 精准捕获
    const dragged = structuredClone(opened.workspace);
    const l1 = dragged.views['view_l1_system'];
    expect(l1).toBeDefined();
    if (l1?.nodes['svc_order']) {
      l1.nodes['svc_order'].x = 444;
      l1.nodes['svc_order'].y = 222;
    }

    const writeRes = await adapter.writeWorkspace(dragged);
    expect(writeRes.writtenPaths).toEqual([WORKSPACE_FILE_PATHS.viewPath('view_l1_system')]);

    // 确认磁盘文件内容确实被原子替换且 model/entities.yaml 未被修改
    const diskL1 = fs.readFileSync(
      path.join(tmpRepo, '.arch', 'views', 'view_l1_system.view.yaml'),
      'utf8',
    );
    expect(diskL1).toContain('x: 444');
    expect(diskL1).toContain('y: 222');

    const statuses = await adapter.getFileStatuses();
    const l1Status = statuses.find((s) => s.path === 'views/view_l1_system.view.yaml');
    expect(l1Status?.dirty).toBe(true);
    expect(l1Status?.diff.some((d) => d.type === 'add' && d.line.includes('x: 444'))).toBe(true);

    const entitiesStatus = statuses.find((s) => s.path === 'model/entities.yaml');
    expect(entitiesStatus?.dirty).toBe(false);

    adapter.dispose();
  });

  it('SHA-256 防回声协议：自身原子写盘回传事件必须被丢弃，外部真实磁盘改写必须触发热重载回调', async () => {
    const tmpRepo = createTempArchRepo(false);
    const transport = new NodeDiskTestTransport();
    const adapter = new NativeFsAdapter(transport);

    const opened = await adapter.openWorkspace(tmpRepo);

    const externalEvents: Array<{ path: string; content: string }> = [];
    adapter.onExternalChange((changedPath, content) => {
      externalEvents.push({ path: changedPath, content });
    });

    // 1. 自身写盘（transport 会同步回传同哈希事件模拟 fsnotify 回声）-> 必须被丢弃
    const next = structuredClone(opened.workspace);
    const svcOrder = next.model.entities['svc_order'];
    if (svcOrder) {
      svcOrder.name = 'Order Core Engine';
    }
    await adapter.writeWorkspace(next);
    expect(externalEvents).toHaveLength(0);

    // 2. 外部进程直接修改磁盘文件 -> 哈希未命中 lastWrittenHash -> 必须推送外部变更
    const externalYaml = `${(await adapter.readFile('model/entities.yaml')) ?? ''}# external edit\n`;
    transport.simulateExternalDiskWrite('model/entities.yaml', externalYaml);
    expect(externalEvents).toHaveLength(1);
    expect(externalEvents[0]?.path).toBe('model/entities.yaml');
    expect(externalEvents[0]?.content).toContain('# external edit');

    adapter.dispose();
  });

  it('Hard Error 硬阻断磁盘写入，且路径穿越（.. / 绝对路径）被严格拒绝', async () => {
    const tmpRepo = createTempArchRepo(false);
    const transport = new NodeDiskTestTransport();
    const adapter = new NativeFsAdapter(transport);
    const opened = await adapter.openWorkspace(tmpRepo);

    const beforeEntitiesDisk = fs.readFileSync(
      path.join(tmpRepo, '.arch', 'model', 'entities.yaml'),
      'utf8',
    );

    // 注入 parentId 成环硬错误 -> 抛 HardValidationError 且不触碰磁盘
    const cyclic = structuredClone(opened.workspace);
    if (cyclic.model.entities['dom_trade']) {
      cyclic.model.entities['dom_trade'].parentId = 'svc_order';
    }
    await expect(adapter.writeWorkspace(cyclic)).rejects.toThrow(HardValidationError);
    expect(
      fs.readFileSync(path.join(tmpRepo, '.arch', 'model', 'entities.yaml'), 'utf8'),
    ).toBe(beforeEntitiesDisk);

    // 路径穿越防御
    expect(() => normalizeArchRelativePath('../package.json')).toThrow();
    expect(() => normalizeArchRelativePath('model/../../etc/passwd')).toThrow();
    expect(() => normalizeArchRelativePath('C:\\Windows\\win.ini')).toThrow();
    await expect(adapter.readFile('../package.json')).rejects.toThrow();

    adapter.dispose();
  });
});
