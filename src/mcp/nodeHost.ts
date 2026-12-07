import fs from 'node:fs';
import path from 'node:path';
import { loadArchFilesFromGitRef } from '../cli/gitLoader';
import { matchGlobPath } from '../core/engine/staging';
import {
  deserializeWorkspaceWithDiagnostics,
  serializeWorkspace,
} from '../core/engine/serializer';
import { WORKSPACE_FILE_PATHS } from '../core/schema/constants';
import type { WorkspaceState } from '../core/schema/types';
import { validateWorkspace } from '../core/engine/validator';
import {
  normalizeMcpPath,
  resolveEffectiveProjectAccess,
  type McpPolicyConfig,
} from '../core/mcp/policyEngine';
import type { McpProjectDescriptor, McpWorkspaceHost } from '../core/mcp/protocol';
import { normalizeArchRelativePath } from '../core/storage/nativeFs';
import { WriteJournal } from '../core/storage/writeJournal';
import { expandTildePath } from './policyLoader';

export interface ResolvedArchWorkspace {
  archDir: string;
  repoRoot: string;
}

export interface DiscoveredArchWorkspace {
  archDir: string;
  repoRoot: string;
  relativePath: string;
  name: string;
}

const DISCOVERY_SKIP_DIRS = new Set([
  '.git',
  'node_modules',
  'target',
  'dist',
  'dist-mcp',
  'dist-cli',
  'build',
  '.vite',
  '.next',
  'vendor',
  '__pycache__',
]);

function readWorkspaceNameQuick(archDir: string, fallback: string): string {
  const wsFile = path.join(archDir, 'workspace.yaml');
  if (!fs.existsSync(wsFile)) return fallback;
  try {
    const text = fs.readFileSync(wsFile, 'utf8');
    const match = /^name:\s*(.+)$/m.exec(text);
    if (match?.[1] !== undefined) {
      return match[1].trim().replace(/^["']|["']$/g, '') || fallback;
    }
  } catch {
    // 忽略读取异常
  }
  return fallback;
}

/**
 * 向下扫描指定目录内包含的所有 `.arch/` 工作区（最多 4 层，自动跳过构建与依赖目录）
 */
export function discoverArchWorkspaces(
  searchRoot: string,
  maxDepth = 4,
): DiscoveredArchWorkspace[] {
  const absRoot = path.resolve(searchRoot);
  const results: DiscoveredArchWorkspace[] = [];
  const seen = new Set<string>();

  const walk = (dir: string, depth: number): void => {
    if (depth > maxDepth || results.length >= 64) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (entry.name === '.arch') {
        const archDir = path.join(dir, '.arch');
        const key = archDir.toLowerCase();
        if (!seen.has(key)) {
          seen.add(key);
          const rel = path.relative(absRoot, dir).replace(/\\/g, '/') || '.';
          const fallbackName = path.basename(dir) || 'Arch Workspace';
          results.push({
            archDir,
            repoRoot: dir,
            relativePath: rel,
            name: readWorkspaceNameQuick(archDir, fallbackName),
          });
        }
        continue;
      }
      if (entry.name.startsWith('.') || DISCOVERY_SKIP_DIRS.has(entry.name.toLowerCase())) {
        continue;
      }
      walk(path.join(dir, entry.name), depth + 1);
    }
  };

  walk(absRoot, 0);
  return results.sort((a, b) => (a.relativePath < b.relativePath ? -1 : a.relativePath > b.relativePath ? 1 : 0));
}

/**
 * 解析目标工作区目录：
 * 1. 若指向 `.arch` 目录本身，则直接挂载，`repoRoot` 取其父目录；
 * 2. 若指向代码仓库根目录且存在 `<dir>/.arch`，则挂载 `<dir>/.arch`；
 * 3. 若未直接命中，向上查找父目录是否存在 `.arch/`（如在子目录运行 CLI）；
 * 4. 若仍未命中，向下扫描子目录中的多工作区，在报错中完整列出所有候选路径供选择。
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

  // 向下探测是否存在多个子工作区（优先提示，避免误挂载不相关的祖先目录）
  const discovered = discoverArchWorkspaces(resolved, 3);
  if (discovered.length === 1 && discovered[0] !== undefined) {
    return {
      archDir: discovered[0].archDir,
      repoRoot: discovered[0].repoRoot,
    };
  }
  if (discovered.length > 1) {
    const listStr = discovered
      .map((w) => `  - ${w.relativePath} (${w.name}) -> --workspace "${w.repoRoot}"`)
      .join('\n');
    throw new Error(
      `目录 "${resolved}" 根目录无 .arch/，但在子目录中发现 ${discovered.length} 个架构工作区：\n${listStr}\n请使用 --workspace 指定目标子工作区，或运行 \`arch workspaces "${resolved}"\` 查看全部工作区。`,
    );
  }

  // 向上查找父级仓库的 .arch/（方便在 src/ 等子目录直接运行 arch 命令）
  let parent = path.dirname(resolved);
  let hops = 0;
  while (parent !== resolved && hops < 6) {
    const upArch = path.join(parent, '.arch');
    if (fs.existsSync(upArch)) {
      return {
        archDir: upArch,
        repoRoot: parent,
      };
    }
    const nextParent = path.dirname(parent);
    if (nextParent === parent) break;
    parent = nextParent;
    hops += 1;
  }

  throw new Error(
    `未在目录 "${resolved}" 下找到 .arch/ 工作区；请通过 --workspace 指定包含 .arch/ 的仓库路径，或运行 \`arch init "${resolved}"\` 初始化新工作区。`,
  );
}

const MAX_ARCH_YAML_BYTES = 4 * 1024 * 1024; // 单 YAML 文件安全读取上限 4MB

function isPathInsideRoot(rootDir: string, candidatePath: string): boolean {
  const rel = path.relative(rootDir, candidatePath);
  if (rel === '') return true;
  if (rel.startsWith('..') || path.isAbsolute(rel)) return false;
  return true;
}

function assertNoSymlinkEscape(rootDir: string, targetPath: string, label: string): void {
  const realRoot = fs.realpathSync(rootDir);
  if (!isPathInsideRoot(path.resolve(rootDir), path.resolve(targetPath))) {
    throw new Error(`禁止越界访问外部路径：${label}`);
  }
  // 检查目标自身是否为符号链接
  if (fs.existsSync(targetPath)) {
    const lstat = fs.lstatSync(targetPath);
    if (lstat.isSymbolicLink()) {
      throw new Error(`安全阻断：禁止通过符号链接访问路径：${label}`);
    }
    const realTarget = fs.realpathSync(targetPath);
    if (!isPathInsideRoot(realRoot, realTarget)) {
      throw new Error(`安全阻断：真实路径逃逸出受控根目录：${label}`);
    }
    return;
  }
  // 目标尚不存在时，校验其最深已存在父目录解析后仍在 realRoot 内部
  let probe = path.dirname(targetPath);
  while (!fs.existsSync(probe)) {
    const parent = path.dirname(probe);
    if (parent === probe) break;
    probe = parent;
  }
  if (fs.existsSync(probe)) {
    const realParent = fs.realpathSync(probe);
    if (!isPathInsideRoot(realRoot, realParent)) {
      throw new Error(`安全阻断：父目录符号链接逃逸出受控根目录：${label}`);
    }
  }
}

function isHardGatedWorkspacePath(relativePath: string): boolean {
  if (relativePath === 'workspace.yaml' || relativePath === 'rules.yaml') {
    return true;
  }
  if (relativePath.startsWith('model/')) {
    return true;
  }
  return /^views\/[^/]+\.view\.yaml$/.test(relativePath);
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
    // 严格跳过符号链接，防止软链逃逸读取仓库外文件或目录循环
    if (entry.isSymbolicLink()) {
      continue;
    }
    const fullPath = path.join(currentDir, entry.name);
    if (entry.isDirectory()) {
      collectArchFilesRecursive(archDir, fullPath, out);
      continue;
    }
    if (!entry.isFile()) {
      continue;
    }
    const lower = entry.name.toLowerCase();
    if (!lower.endsWith('.yaml') && !lower.endsWith('.yml')) {
      continue;
    }
    const stat = fs.statSync(fullPath);
    if (stat.size > MAX_ARCH_YAML_BYTES) {
      continue;
    }
    const relPath = path.relative(archDir, fullPath).replace(/\\/g, '/');
    out[relPath] = fs.readFileSync(fullPath, 'utf8');
  }
}

export interface InitArchWorkspaceResult {
  rootDir: string;
  archDir: string;
  workspaceId: string;
  name: string;
  writtenFiles: string[];
  dryRun: boolean;
}

/**
 * 在指定代码仓库根目录初始化标准 `.arch/` 架构工作区骨架（与 `arch init` 完全一致）。
 */
export function initializeArchWorkspaceDir(options: {
  directory: string;
  name?: string;
  id?: string;
  force?: boolean;
  dryRun?: boolean;
}): InitArchWorkspaceResult {
  const expanded = expandTildePath(options.directory);
  const targetDir = path.resolve(expanded);
  const isArchLeaf = path.basename(targetDir) === '.arch';
  const archDir = isArchLeaf ? targetDir : path.join(targetDir, '.arch');
  const repoRoot = isArchLeaf ? path.dirname(targetDir) : targetDir;

  if (!fs.existsSync(repoRoot) || !fs.statSync(repoRoot).isDirectory()) {
    throw new Error(`目标仓库目录不存在或不是目录：${repoRoot}`);
  }

  const workspaceYamlPath = path.join(archDir, WORKSPACE_FILE_PATHS.WORKSPACE);
  const force = options.force === true;
  const dryRun = options.dryRun === true;
  if (fs.existsSync(workspaceYamlPath) && !force) {
    throw new Error(
      `目标目录已存在 .arch/workspace.yaml（${workspaceYamlPath}）；如需重新初始化请传 force: true。`,
    );
  }

  const rawName = options.name?.trim() || path.basename(repoRoot) || 'Arch Workspace';
  const rawSlug = (options.id?.trim() || rawName)
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '');
  const wsId =
    options.id?.trim() && /^[a-z][a-z0-9_]{1,63}$/.test(options.id.trim())
      ? options.id.trim()
      : rawSlug !== '' && /^[a-z]/.test(rawSlug)
        ? (rawSlug.startsWith('ws_') ? rawSlug : `ws_${rawSlug}`).slice(0, 60)
        : 'ws_workspace';

  const initialWorkspace: WorkspaceState = {
    config: {
      schemaVersion: '0.2',
      id: wsId,
      name: rawName,
      defaultViewId: 'view_l1_system',
      preferences: {
        theme: 'dark',
        styleMode: 'engineering',
        gridSize: 20,
      },
    },
    model: {
      schemaVersion: '0.2',
      entities: {},
      relations: {},
      flows: {},
    },
    views: {
      view_l1_system: {
        schemaVersion: '0.2',
        id: 'view_l1_system',
        name: 'L1 System Topology',
        kind: 'architecture',
        autoRollupEdges: true,
        consolidateEdges: true,
        nodes: {},
      },
    },
  };

  const files = serializeWorkspace(initialWorkspace);
  const sortedEntries = Object.entries(files).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const writtenFiles = sortedEntries.map(([relPath]) => relPath);

  if (dryRun) {
    return {
      rootDir: repoRoot,
      archDir,
      workspaceId: wsId,
      name: rawName,
      writtenFiles,
      dryRun: true,
    };
  }

  if (force && fs.existsSync(workspaceYamlPath)) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    fs.cpSync(archDir, `${archDir}.backup-${stamp}`, { recursive: true });
  }

  const previousContents = new Map<string, string | null>();
  try {
    for (const [relPath, content] of sortedEntries) {
      const outPath = path.join(archDir, relPath);
      fs.mkdirSync(path.dirname(outPath), { recursive: true });
      previousContents.set(outPath, fs.existsSync(outPath) ? fs.readFileSync(outPath, 'utf8') : null);
      fs.writeFileSync(outPath, content, 'utf8');
    }
  } catch (error) {
    for (const [outPath, previous] of Array.from(previousContents.entries()).reverse()) {
      try {
        if (previous === null) {
          fs.rmSync(outPath, { force: true });
        } else {
          fs.writeFileSync(outPath, previous, 'utf8');
        }
      } catch {
        // best-effort rollback
      }
    }
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`初始化工作区写盘失败：${detail}`, { cause: error });
  }

  return {
    rootDir: repoRoot,
    archDir,
    workspaceId: wsId,
    name: rawName,
    writtenFiles,
    dryRun: false,
  };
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

  public getCurrentProjectDescriptor(): McpProjectDescriptor {
    const fallbackName = path.basename(this.repoRoot) || 'Arch Workspace';
    return {
      id: normalizeMcpPath(this.repoRoot),
      name: readWorkspaceNameQuick(this.archDir, fallbackName),
      rootDir: this.repoRoot,
      archDir: this.archDir,
    };
  }

  public async initWorkspace(options: {
    directory?: string;
    name?: string;
    id?: string;
    force?: boolean;
    dryRun?: boolean;
  }): Promise<InitArchWorkspaceResult> {
    return initializeArchWorkspaceDir({
      directory: options.directory?.trim() || this.repoRoot,
      ...(options.name !== undefined ? { name: options.name } : {}),
      ...(options.id !== undefined ? { id: options.id } : {}),
      ...(options.force !== undefined ? { force: options.force } : {}),
      ...(options.dryRun !== undefined ? { dryRun: options.dryRun } : {}),
    });
  }

  public async loadGitRefFiles(gitRef: string): Promise<Record<string, string> | null> {
    return loadArchFilesFromGitRef(this.repoRoot, gitRef);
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

  /**
   * MCP / CLI 直接写盘入口的硬错误门禁：任何托管 YAML 在落盘前都必须先通过
   * 全工作区语义校验，避免 Agent 通过工具写入会破坏工作区的结构。
   * 支持整批提交校验，避免多文件跨分区变更在中间态被单文件门禁误拦。
   */
  private assertHardErrorFreeBatch(
    writes: ReadonlyArray<{ relativePath: string; content: string }>,
    deletes: ReadonlyArray<string>,
  ): void {
    const hasGatedPath =
      writes.some((item) => isHardGatedWorkspacePath(item.relativePath)) ||
      deletes.some((relPath) => isHardGatedWorkspacePath(relPath));
    if (!hasGatedPath) {
      return;
    }
    const files: Record<string, string> = {};
    collectArchFilesRecursive(this.archDir, this.archDir, files);
    if (
      files['workspace.yaml'] === undefined &&
      !writes.some((item) => item.relativePath === 'workspace.yaml')
    ) {
      // 尚未初始化的工作区由调用方（init 等）自行保证，不做语义门禁
      return;
    }
    for (const item of writes) {
      files[item.relativePath] = item.content;
    }
    for (const relPath of deletes) {
      delete files[relPath];
    }
    const { workspace, rawEntityFileSource, diagnostics } =
      deserializeWorkspaceWithDiagnostics(files);
    const hardDiagnostics = diagnostics.filter((item) => item.severity === 'error');
    const report = validateWorkspace(workspace, { rawEntityFileSource });
    if (hardDiagnostics.length > 0 || report.hasHardErrors) {
      const messages = [
        ...hardDiagnostics.map((item) => `${item.code}: ${item.message}`),
        ...report.errors.map((item) => `${item.code}: ${item.message}`),
      ];
      const label =
        writes.length === 1 && deletes.length === 0
          ? (writes[0]?.relativePath ?? 'workspace')
          : `${writes.length} 写/${deletes.length} 删`;
      throw new Error(`写盘被硬错误阻断（${label}）：${messages.join('；')}`);
    }
  }

  private writeWorkspaceFileAtomicUnchecked(safeRel: string, content: string): void {
    const targetPath = path.resolve(this.archDir, safeRel);
    assertNoSymlinkEscape(this.archDir, targetPath, safeRel);

    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    assertNoSymlinkEscape(this.archDir, targetPath, safeRel);

    const tmpPath = `${targetPath}.${process.pid}.${Date.now()}.arch-mcp.tmp`;
    const fd = fs.openSync(tmpPath, 'wx');
    try {
      fs.writeFileSync(fd, content, 'utf8');
      fs.fsyncSync(fd);
    } catch (err) {
      try {
        fs.unlinkSync(tmpPath);
      } catch {
        // ignore cleanup
      }
      throw err;
    } finally {
      fs.closeSync(fd);
    }
    try {
      fs.renameSync(tmpPath, targetPath);
    } catch (err) {
      // rename 失败时目标文件仍是旧内容，清理临时文件即可保证「要么旧、要么新」
      try {
        fs.unlinkSync(tmpPath);
      } catch {
        // ignore cleanup
      }
      throw err;
    }
  }

  private deleteWorkspaceFileUnchecked(safeRel: string): void {
    const targetPath = path.resolve(this.archDir, safeRel);
    assertNoSymlinkEscape(this.archDir, targetPath, safeRel);
    if (!fs.existsSync(targetPath)) {
      return;
    }
    fs.unlinkSync(targetPath);
  }

  public async writeWorkspaceFileAtomic(
    relativePath: string,
    content: string,
  ): Promise<void> {
    const safeRel = normalizeArchRelativePath(relativePath);
    this.assertHardErrorFreeBatch([{ relativePath: safeRel, content }], []);
    this.writeWorkspaceFileAtomicUnchecked(safeRel, content);
  }

  public async deleteWorkspaceFile(relativePath: string): Promise<void> {
    const safeRel = normalizeArchRelativePath(relativePath);
    this.deleteWorkspaceFileUnchecked(safeRel);
  }

  /**
   * 整批校验并原子提交多文件写入/删除：
   * - 先在内存中应用全部改动并执行一次全工作区硬错误门禁，避免跨分区迁移在中间态被误拦；
   * - 逐文件落盘前记录旧内容，任一文件失败时用底层未门禁原语逆序回滚，杜绝回滚被门禁二次阻断。
   */
  public async commitWorkspaceChanges(
    writes: ReadonlyArray<{ relativePath: string; content: string }>,
    deletes: ReadonlyArray<string> = [],
  ): Promise<void> {
    if (writes.length === 0 && deletes.length === 0) return;

    const normalizedWrites = writes.map((item) => {
      const safeRel = normalizeArchRelativePath(item.relativePath);
      const targetPath = path.resolve(this.archDir, safeRel);
      assertNoSymlinkEscape(this.archDir, targetPath, item.relativePath);
      return { relativePath: safeRel, content: item.content, targetPath };
    });
    const normalizedDeletes = deletes.map((relPath) => {
      const safeRel = normalizeArchRelativePath(relPath);
      const targetPath = path.resolve(this.archDir, safeRel);
      assertNoSymlinkEscape(this.archDir, targetPath, relPath);
      return { relativePath: safeRel, targetPath };
    });

    this.assertHardErrorFreeBatch(
      normalizedWrites.map(({ relativePath, content }) => ({ relativePath, content })),
      normalizedDeletes.map(({ relativePath }) => relativePath),
    );

    const journal = new WriteJournal();
    const readExisting = (targetPath: string): string | undefined =>
      fs.existsSync(targetPath) ? fs.readFileSync(targetPath, 'utf8') : undefined;

    try {
      for (const item of normalizedWrites) {
        journal.record(item.relativePath, readExisting(item.targetPath));
        this.writeWorkspaceFileAtomicUnchecked(item.relativePath, item.content);
      }
      for (const item of normalizedDeletes) {
        journal.record(item.relativePath, readExisting(item.targetPath));
        this.deleteWorkspaceFileUnchecked(item.relativePath);
      }
    } catch (error) {
      const failures = await journal.rollback({
        write: async (relPath, content) => {
          this.writeWorkspaceFileAtomicUnchecked(relPath, content);
        },
        remove: async (relPath) => {
          this.deleteWorkspaceFileUnchecked(relPath);
        },
      });
      const detail = error instanceof Error ? error.message : String(error);
      if (failures.length === 0) {
        throw new Error(
          `批量写盘失败，已将 ${journal.size} 个文件回滚到提交前状态：${detail}`,
          { cause: error },
        );
      }
      const failedPaths = failures.map((failure) => failure.path).join('、');
      throw new Error(
        `批量写盘失败，且回滚未完全成功：${failures.length}/${journal.size} 个文件需人工检查（${failedPaths}）：${detail}`,
        { cause: error },
      );
    }
  }

  public async readRepoFile(repoRelativePath: string): Promise<string | null> {
    const safeRel = normalizeArchRelativePath(repoRelativePath);
    const targetPath = path.resolve(this.repoRoot, safeRel);
    assertNoSymlinkEscape(this.repoRoot, targetPath, repoRelativePath);
    if (!fs.existsSync(targetPath)) {
      return null;
    }
    const stat = fs.statSync(targetPath);
    if (!stat.isFile()) {
      return null;
    }
    return fs.readFileSync(targetPath, 'utf8');
  }

  public async writeRepoFile(
    repoRelativePath: string,
    content: string | Uint8Array,
  ): Promise<{ relativePath: string; bytes: number }> {
    const safeRel = normalizeArchRelativePath(repoRelativePath);
    const lower = safeRel.toLowerCase();
    if (
      lower === '.git' ||
      lower.startsWith('.git/') ||
      lower === '.arch' ||
      lower.startsWith('.arch/')
    ) {
      throw new Error(
        `Refusing to write export artifact into protected directory "${safeRel}". Choose a repository path outside .git/ and .arch/.`,
      );
    }
    const targetPath = path.resolve(this.repoRoot, safeRel);
    assertNoSymlinkEscape(this.repoRoot, targetPath, repoRelativePath);
    const parentDir = path.dirname(targetPath);
    fs.mkdirSync(parentDir, { recursive: true });
    assertNoSymlinkEscape(this.repoRoot, targetPath, repoRelativePath);

    const buf = typeof content === 'string' ? Buffer.from(content, 'utf8') : Buffer.from(content);
    const tmpPath = `${targetPath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmpPath, buf);
    fs.renameSync(tmpPath, targetPath);
    return { relativePath: safeRel, bytes: buf.byteLength };
  }

  public async listRepoFiles(): Promise<string[]> {
    const IGNORED_DIRS = new Set([
      '.git',
      '.arch',
      'node_modules',
      'target',
      'dist',
      'dist-mcp',
      'dist-cli',
      'build',
      '.vite',
      '.next',
      'vendor',
      '__pycache__',
      'extras',
      'examples',
      'example',
      'samples',
      'sample',
      'testdata',
      'fixtures',
      '__tests__',
      'e2e',
      'helm-chart',
      'helm-charts',
      'charts',
    ]);
    const IGNORED_REL_PREFIXES = ['kustomize/components', 'kustomize/overlays'];
    const ALLOWED_EXTS = [
      '.yaml',
      '.yml',
      '.json',
      '.proto',
      '.sql',
      '.prisma',
      '.java',
      '.kt',
      '.go',
      '.py',
      '.ts',
      '.js',
      '.mjs',
    ];
    const ALLOWED_EXACT_NAMES = new Set([
      'package.json',
      'go.mod',
      'pom.xml',
      'pyproject.toml',
      'requirements.txt',
    ]);

    // 读取仓库根目录 .archignore（每行一个 glob 或目录前缀，# 开头为注释）
    const ignorePatterns: string[] = [];
    const ignorePath = path.join(this.repoRoot, '.archignore');
    if (fs.existsSync(ignorePath)) {
      try {
        const rawIgnore = fs.readFileSync(ignorePath, 'utf8');
        for (const rawLine of rawIgnore.split(/\r?\n/)) {
          const line = rawLine.trim();
          if (line === '' || line.startsWith('#')) continue;
          ignorePatterns.push(line);
        }
      } catch {
        // 忽略读取错误
      }
    }

    const isIgnoredByArchIgnore = (relPosix: string, isDir: boolean): boolean => {
      for (const pat of ignorePatterns) {
        const normPat = pat.replace(/\\/g, '/').replace(/^\.\//, '');
        if (normPat.endsWith('/')) {
          const prefix = normPat.slice(0, -1);
          if (relPosix === prefix || relPosix.startsWith(`${prefix}/`)) return true;
        } else if (isDir) {
          if (relPosix === normPat || matchGlobPath(relPosix, normPat)) return true;
        } else {
          if (
            relPosix === normPat ||
            relPosix.startsWith(`${normPat}/`) ||
            matchGlobPath(relPosix, normPat) ||
            matchGlobPath(relPosix, `**/${normPat}`)
          ) {
            return true;
          }
        }
      }
      return false;
    };

    const out: string[] = [];

    const walk = (dir: string, depth: number): void => {
      if (depth > 8 || out.length >= 2000) return;
      let entries;
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        if (out.length >= 2000) break;
        const full = path.join(dir, entry.name);
        const rel = path.relative(this.repoRoot, full).replace(/\\/g, '/');
        if (entry.isDirectory()) {
          const relLower = rel.toLowerCase();
          if (
            IGNORED_DIRS.has(entry.name.toLowerCase()) ||
            IGNORED_REL_PREFIXES.some((p) => relLower === p || relLower.startsWith(`${p}/`)) ||
            entry.name.startsWith('.') ||
            isIgnoredByArchIgnore(rel, true)
          ) {
            continue;
          }
          walk(full, depth + 1);
          continue;
        }
        const lower = entry.name.toLowerCase();
        if (
          !ALLOWED_EXTS.some((ext) => lower.endsWith(ext)) &&
          !ALLOWED_EXACT_NAMES.has(lower)
        ) {
          continue;
        }
        if (
          lower === 'package-lock.json' ||
          lower === 'tsconfig.json' ||
          lower.endsWith('.d.ts') ||
          lower.endsWith('.min.js') ||
          lower.endsWith('.min.mjs') ||
          /\.test\.[a-z]+$/.test(lower) ||
          /\.spec\.[a-z]+$/.test(lower) ||
          /_test\.(go|py)$/.test(lower) ||
          /^test_.*\.py$/.test(lower) ||
          /(test|tests|spec)\.(java|kt)$/.test(lower)
        ) {
          continue;
        }
        if (isIgnoredByArchIgnore(rel, false)) continue;
        out.push(rel);
      }
    };

    walk(this.repoRoot, 0);
    return out.sort();
  }
}

/**
 * 多项目 Hub 宿主（用于全局 MCP stdio / 本地 HTTP 服务）：
 * - 基于 `~/.archweft/mcp-policy.json` 动态列举并解析已授权本地项目；
 * - 可选绑定一个 defaultWorkspaceDir（单仓库模式兼容，支持尚未初始化 `.arch/` 的 pendingWorkspaceDir 冷启动）；
 * - 未指定 `project` 时若仅存在 1 个可见项目则自动命中，否则提示 AI 先调用 `arch_list_projects` 或 `arch_init`。
 */
export class MultiProjectMcpWorkspaceHost implements McpWorkspaceHost {
  private defaultHost: NodeMcpWorkspaceHost | null;
  private pendingWorkspaceDir: string | null;
  private readonly sessionInitializedProjects = new Map<string, McpProjectDescriptor>();
  private readonly policyProvider: () => McpPolicyConfig;
  private readonly readOnlyCeiling: boolean;

  constructor(options: {
    defaultWorkspaceDir?: string;
    pendingWorkspaceDir?: string;
    policyProvider: () => McpPolicyConfig;
    readOnlyCeiling?: boolean;
  }) {
    this.policyProvider = options.policyProvider;
    this.readOnlyCeiling = options.readOnlyCeiling === true;
    this.pendingWorkspaceDir = null;
    if (
      options.defaultWorkspaceDir !== undefined &&
      options.defaultWorkspaceDir.trim() !== ''
    ) {
      this.defaultHost = new NodeMcpWorkspaceHost(options.defaultWorkspaceDir);
    } else {
      this.defaultHost = null;
      if (
        options.pendingWorkspaceDir !== undefined &&
        options.pendingWorkspaceDir.trim() !== ''
      ) {
        this.pendingWorkspaceDir = path.resolve(expandTildePath(options.pendingWorkspaceDir));
      }
    }
  }

  public async initWorkspace(options: {
    directory?: string;
    name?: string;
    id?: string;
    force?: boolean;
    dryRun?: boolean;
  }): Promise<InitArchWorkspaceResult> {
    const targetDir =
      options.directory?.trim() ||
      this.pendingWorkspaceDir ||
      this.defaultHost?.getRepoRoot();
    if (targetDir === undefined || targetDir.trim() === '') {
      throw new Error(
        '多项目 Hub 模式下请传入 directory 参数指定要初始化的本地代码仓库绝对路径（例如 arch_init({ directory: "/path/to/repo" })）。',
      );
    }
    const res = initializeArchWorkspaceDir({
      directory: targetDir,
      ...(options.name !== undefined ? { name: options.name } : {}),
      ...(options.id !== undefined ? { id: options.id } : {}),
      ...(options.force !== undefined ? { force: options.force } : {}),
      ...(options.dryRun !== undefined ? { dryRun: options.dryRun } : {}),
    });
    if (!res.dryRun) {
      const desc: McpProjectDescriptor = {
        id: res.workspaceId,
        name: res.name,
        rootDir: res.rootDir,
        archDir: res.archDir,
      };
      this.sessionInitializedProjects.set(normalizeMcpPath(res.rootDir), desc);
      if (
        this.pendingWorkspaceDir !== null &&
        normalizeMcpPath(this.pendingWorkspaceDir) === normalizeMcpPath(res.rootDir)
      ) {
        this.defaultHost = new NodeMcpWorkspaceHost(res.rootDir);
        this.pendingWorkspaceDir = null;
      }
    }
    return res;
  }

  public getCurrentProjectDescriptor(): McpProjectDescriptor | null {
    if (this.defaultHost === null) return null;
    const base = this.defaultHost.getCurrentProjectDescriptor();
    const policy = this.policyProvider();
    const normRoot = normalizeMcpPath(base.rootDir);
    for (const rule of Object.values(policy.projects)) {
      if (normalizeMcpPath(rule.rootDir) === normRoot) {
        return {
          ...base,
          id: rule.id,
          name: rule.name || base.name,
        };
      }
    }
    return base;
  }

  public async listProjects(): Promise<McpProjectDescriptor[]> {
    const policy = this.policyProvider();
    const out: McpProjectDescriptor[] = [];
    const seenPaths = new Set<string>();

    for (const rule of Object.values(policy.projects)) {
      const norm = normalizeMcpPath(rule.rootDir);
      if (seenPaths.has(norm)) continue;
      seenPaths.add(norm);
      try {
        const resolved = resolveArchWorkspace(rule.rootDir);
        out.push({
          id: rule.id,
          name: rule.name || readWorkspaceNameQuick(resolved.archDir, path.basename(resolved.repoRoot)),
          rootDir: resolved.repoRoot,
          archDir: resolved.archDir,
        });
      } catch {
        // 磁盘路径暂不可达或未初始化 .arch/ 时仍保留在清单外，避免 AI 选中无效目录
      }
    }

    if (this.defaultHost !== null) {
      const desc = this.getCurrentProjectDescriptor();
      if (desc !== null && !seenPaths.has(normalizeMcpPath(desc.rootDir))) {
        seenPaths.add(normalizeMcpPath(desc.rootDir));
        out.push(desc);
      }
    }
    for (const [normKey, desc] of this.sessionInitializedProjects.entries()) {
      if (!seenPaths.has(normKey) && fs.existsSync(path.join(desc.rootDir, '.arch'))) {
        seenPaths.add(normKey);
        out.push(desc);
      }
    }
    return out;
  }

  public async resolveProjectHost(
    projectSelector: string,
  ): Promise<{ project: McpProjectDescriptor; host: McpWorkspaceHost } | null> {
    const trimmed = projectSelector.trim();
    if (trimmed === '') return null;
    const lower = trimmed.toLowerCase();
    const normSelector = normalizeMcpPath(trimmed);

    const projects = await this.listProjects();
    for (const proj of projects) {
      if (
        proj.id === trimmed ||
        proj.name.toLowerCase() === lower ||
        normalizeMcpPath(proj.rootDir) === normSelector
      ) {
        try {
          const host = new NodeMcpWorkspaceHost(proj.rootDir);
          return { project: proj, host };
        } catch {
          return null;
        }
      }
    }

    // 兼容按绝对路径直接指定未登记仓库（仍受 policyEngine 的 unknownProjectPolicy 管控）
    if (path.isAbsolute(trimmed) && fs.existsSync(trimmed)) {
      try {
        const host = new NodeMcpWorkspaceHost(trimmed);
        return { project: host.getCurrentProjectDescriptor(), host };
      } catch {
        return null;
      }
    }
    return null;
  }

  private async resolveDefaultHostOrThrow(): Promise<NodeMcpWorkspaceHost> {
    if (this.defaultHost !== null) {
      return this.defaultHost;
    }
    if (this.pendingWorkspaceDir !== null) {
      // 若外部已创建了 .arch/，自动晋升为活跃宿主
      try {
        this.defaultHost = new NodeMcpWorkspaceHost(this.pendingWorkspaceDir);
        this.pendingWorkspaceDir = null;
        return this.defaultHost;
      } catch {
        throw new Error(
          `目录 "${this.pendingWorkspaceDir}" 尚未初始化 .arch/ 工作区。请直接调用 MCP 工具 arch_init({}) 完成冷启动初始化，或运行 \`arch init "${this.pendingWorkspaceDir}"\`。`,
        );
      }
    }
    const policy = this.policyProvider();
    const projects = await this.listProjects();
    const visible = projects.filter((proj) => {
      const eff = resolveEffectiveProjectAccess(
        policy,
        { projectId: proj.id, rootDir: proj.rootDir },
        this.readOnlyCeiling,
      );
      return eff.visible && eff.permission !== 'deny';
    });
    if (visible.length === 1 && visible[0] !== undefined) {
      return new NodeMcpWorkspaceHost(visible[0].rootDir);
    }
    if (visible.length === 0) {
      throw new Error(
        '当前处于多项目 MCP Hub 模式，但暂无已授权的本地项目。你可以直接调用 MCP 工具 arch_init({ directory: "<仓库绝对路径>" }) 冷启动初始化新仓库，或在 ArchWeft「设置 → MCP Server → 权限管理」中授权已有项目。',
      );
    }
    const names = visible.map((p) => `${p.id} (${p.name})`).join(', ');
    throw new Error(
      `当前存在 ${visible.length} 个已授权项目，请在工具参数中传入 project 字段（可选：${names}），或先调用 arch_list_projects 查看详情。`,
    );
  }

  public async loadWorkspaceFiles(): Promise<{
    rootDir: string;
    files: Record<string, string>;
  }> {
    const host = await this.resolveDefaultHostOrThrow();
    return host.loadWorkspaceFiles();
  }

  public async writeWorkspaceFileAtomic(
    relativePath: string,
    content: string,
  ): Promise<void> {
    const host = await this.resolveDefaultHostOrThrow();
    return host.writeWorkspaceFileAtomic(relativePath, content);
  }

  public async deleteWorkspaceFile(relativePath: string): Promise<void> {
    const host = await this.resolveDefaultHostOrThrow();
    return host.deleteWorkspaceFile(relativePath);
  }

  public async commitWorkspaceChanges(
    writes: ReadonlyArray<{ relativePath: string; content: string }>,
    deletes?: ReadonlyArray<string>,
  ): Promise<void> {
    const host = await this.resolveDefaultHostOrThrow();
    return host.commitWorkspaceChanges(writes, deletes);
  }

  public async readRepoFile(repoRelativePath: string): Promise<string | null> {
    const host = await this.resolveDefaultHostOrThrow();
    return host.readRepoFile(repoRelativePath);
  }

  public async writeRepoFile(
    repoRelativePath: string,
    content: string | Uint8Array,
  ): Promise<{ relativePath: string; bytes: number }> {
    const host = await this.resolveDefaultHostOrThrow();
    return host.writeRepoFile(repoRelativePath, content);
  }

  public async listRepoFiles(): Promise<string[]> {
    const host = await this.resolveDefaultHostOrThrow();
    return host.listRepoFiles();
  }

  public async loadGitRefFiles(gitRef: string): Promise<Record<string, string> | null> {
    const host = await this.resolveDefaultHostOrThrow();
    return host.loadGitRefFiles(gitRef);
  }
}
