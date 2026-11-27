import fs from 'node:fs';
import path from 'node:path';
import type { McpWorkspaceHost } from '../core/mcp/protocol';
import { normalizeArchRelativePath } from '../core/storage/nativeFs';

export interface ResolvedArchWorkspace {
  archDir: string;
  repoRoot: string;
}

/**
 * 解析目标工作区目录：
 * - 若指向 `.arch` 目录本身，则直接挂载，`repoRoot` 取其父目录；
 * - 若指向代码仓库根目录且存在 `<dir>/.arch`，则挂载 `<dir>/.arch`；
 * - 否则抛出清晰诊断错误。
 */
export function resolveArchWorkspace(inputDir: string): ResolvedArchWorkspace {
  const resolved = path.resolve(inputDir);
  if (path.basename(resolved) === '.arch' && fs.existsSync(resolved)) {
    return {
      archDir: resolved,
      repoRoot: path.dirname(resolved),
    };
  }
  const nestedArch = path.join(resolved, '.arch');
  if (fs.existsSync(nestedArch)) {
    return {
      archDir: nestedArch,
      repoRoot: resolved,
    };
  }
  throw new Error(
    `未在目录 "${resolved}" 下找到 .arch/ 工作区，请通过 --workspace 指定包含 .arch/ 的代码仓库路径。`,
  );
}

function collectArchFilesRecursive(
  archDir: string,
  currentDir: string,
  out: Record<string, string>,
): void {
  const entries = fs.readdirSync(currentDir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name.startsWith('.') || entry.name.endsWith('.tmp')) {
      continue;
    }
    const fullPath = path.join(currentDir, entry.name);
    if (entry.isDirectory()) {
      collectArchFilesRecursive(archDir, fullPath, out);
      continue;
    }
    const relPath = path.relative(archDir, fullPath).replace(/\\/g, '/');
    out[relPath] = fs.readFileSync(fullPath, 'utf8');
  }
}

/**
 * 基于 Node.js 原生 fs 的本地 `.arch/` 宿主：
 * - 严格路径归一化与目录穿越阻断；
 * - 原子写盘（.tmp -> fsync -> rename），可无缝触发 Tauri 桌面端 Rust notify 实时热重载；
 * - 仓库只读文件访问严格限制在 repoRoot 内部。
 */
export class NodeMcpWorkspaceHost implements McpWorkspaceHost {
  private readonly archDir: string;
  private readonly repoRoot: string;

  constructor(workspaceDir: string) {
    const resolved = resolveArchWorkspace(workspaceDir);
    this.archDir = resolved.archDir;
    this.repoRoot = resolved.repoRoot;
  }

  public getArchDir(): string {
    return this.archDir;
  }

  public getRepoRoot(): string {
    return this.repoRoot;
  }

  public async loadWorkspaceFiles(): Promise<{
    rootDir: string;
    files: Record<string, string>;
  }> {
    const files: Record<string, string> = {};
    collectArchFilesRecursive(this.archDir, this.archDir, files);
    return {
      rootDir: this.archDir,
      files,
    };
  }

  public async writeWorkspaceFileAtomic(
    relativePath: string,
    content: string,
  ): Promise<void> {
    const safeRel = normalizeArchRelativePath(relativePath);
    const targetPath = path.resolve(this.archDir, safeRel);
    const expectedPrefix = this.archDir.endsWith(path.sep)
      ? this.archDir
      : `${this.archDir}${path.sep}`;
    if (!targetPath.startsWith(expectedPrefix)) {
      throw new Error(`禁止越界写入 .arch/ 外部路径：${relativePath}`);
    }

    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    const tmpPath = `${targetPath}.arch-mcp.tmp`;
    const fd = fs.openSync(tmpPath, 'w');
    try {
      fs.writeFileSync(fd, content, 'utf8');
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmpPath, targetPath);
  }

  public async readRepoFile(repoRelativePath: string): Promise<string | null> {
    const safeRel = normalizeArchRelativePath(repoRelativePath);
    const targetPath = path.resolve(this.repoRoot, safeRel);
    const expectedPrefix = this.repoRoot.endsWith(path.sep)
      ? this.repoRoot
      : `${this.repoRoot}${path.sep}`;
    if (!targetPath.startsWith(expectedPrefix)) {
      throw new Error(`禁止越界读取仓库外部文件：${repoRelativePath}`);
    }
    if (!fs.existsSync(targetPath)) {
      return null;
    }
    return fs.readFileSync(targetPath, 'utf8');
  }
}
