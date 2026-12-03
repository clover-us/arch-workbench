import {
  computeLineDiff,
  createWorkspaceSerializeCache,
  deserializeWorkspaceWithDiagnostics,
  serializeWorkspace,
  type SerializedWorkspaceFiles,
  type WorkspaceSerializeCache,
} from '../engine/serializer';
import { validateWorkspace, type ValidateOptions } from '../engine/validator';
import { WORKSPACE_FILE_PATHS } from '../schema/constants';
import type { ValidationReport, WorkspaceState } from '../schema/types';
import type { FileSnapshot, FileStatus, WorkspaceStorageAdapter } from './adapter';
import {
  HardValidationError,
  sha256Hex,
  type WorkspaceWriteResult,
} from './virtualFs';

export type GitFileChangeKind = 'modified' | 'added' | 'deleted' | 'untracked';

export interface GitStatusInfo {
  isGitRepo: boolean;
  branch: string | null;
  dirtyFiles: Record<string, GitFileChangeKind>;
}

export interface GitRefOption {
  refName: string;
  label: string;
  kind: 'head' | 'branch' | 'tag' | 'commit' | 'baseline';
}

export interface ArchVersionCommit {
  hash: string;
  shortHash: string;
  message: string;
  author: string;
  timestamp: string;
}

export interface ExternalFileChangeEvent {
  /** 相对于 .arch/ 的正斜杠路径，如 model/entities.yaml */
  path: string;
  content: string;
  sha256?: string;
  deleted?: boolean;
}

/**
 * 底层传输契约（供 Tauri 2.0 纯 Rust notify 宿主或本地集成测试实现）：
 * 保持 src/core/storage/nativeFs.ts 100% 纯 TypeScript，零 DOM/Window/框架依赖。
 */
export interface NativeFsTransport {
  openWorkspace(rootDir: string): Promise<{
    rootDir: string;
    files: Record<string, string>;
  }>;
  listFiles(): Promise<string[]>;
  readFile(relativePath: string): Promise<string | null>;
  /** 原子写盘协议：tmp -> fsync -> rename，返回写入内容的 SHA-256 十六进制摘要 */
  writeFileAtomic(relativePath: string, content: string): Promise<{ sha256: string }>;
  deleteFile(relativePath: string): Promise<void>;
  getGitStatus(): Promise<GitStatusInfo>;
  getGitBaseline(relativePath: string): Promise<string | null>;
  /** 可选：枚举可供画布 Visual Diff 对比的 Git 引用（HEAD / 分支 / 标签 / 提交） */
  listGitRefs?(): Promise<GitRefOption[]>;
  /** 可选：读取指定 Git Ref 下的整份 .arch/ YAML 快照（纯只读） */
  getGitWorkspaceAtRef?(gitRef: string): Promise<Record<string, string>>;
  /** 可选：读取仅触及 .arch/ 目录的 Git 架构提交历史 */
  listArchCommits?(limit?: number): Promise<ArchVersionCommit[]>;
  /** 可选：仅暂存并提交 .arch/ 目录变更（绝不夹带业务代码、绝不自动推送） */
  commitArchVersion?(message: string): Promise<ArchVersionCommit>;
  subscribeExternalChange(
    handler: (event: ExternalFileChangeEvent) => void,
  ): () => void;
}

function compareAscii(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

/**
 * 规范化并校验 .arch/ 相对路径，严格阻断目录穿越（.. / 绝对路径 / 盘符）
 */
export function normalizeArchRelativePath(rawPath: string): string {
  const normalized = rawPath.replace(/\\/g, '/').trim();
  if (
    normalized === '' ||
    normalized.startsWith('/') ||
    /^[a-zA-Z]:/.test(normalized)
  ) {
    throw new Error(`非法工作区路径（禁止绝对路径或盘符）：${rawPath}`);
  }
  const segments = normalized.split('/');
  for (const seg of segments) {
    if (seg === '' || seg === '.' || seg === '..') {
      throw new Error(`非法工作区路径（禁止目录穿越）：${rawPath}`);
    }
  }
  return segments.join('/');
}

const MANAGED_WORKSPACE_FILES: ReadonlySet<string> = new Set([
  WORKSPACE_FILE_PATHS.WORKSPACE,
  WORKSPACE_FILE_PATHS.ENTITIES,
  WORKSPACE_FILE_PATHS.SCHEMAS,
  WORKSPACE_FILE_PATHS.RELATIONS,
  WORKSPACE_FILE_PATHS.FLOWS,
  WORKSPACE_FILE_PATHS.ADRS,
  WORKSPACE_FILE_PATHS.RULES,
]);

/**
 * 判定某路径是否由序列化器完全托管（因而允许在整份写盘时清理）。
 *
 * 只有 `.arch/` 下的「工作区/模型/规则/视图/环境覆盖层」这五类文件由应用独占生成；
 * `sources.yaml`、`staging/candidates.yaml`、`model/flows/*.yaml` 分片以及用户自建 YAML
 * 属于 CLI / MCP / 人工维护的资产，序列化器从不产出它们 —— 绝不能在保存时被删除。
 */
export function isManagedWorkspaceFilePath(normalizedPath: string): boolean {
  if (MANAGED_WORKSPACE_FILES.has(normalizedPath)) return true;
  if (/^views\/[^/]+\.view\.yaml$/.test(normalizedPath)) return true;
  if (/^model\/overlays\/[^/]+\.yaml$/.test(normalizedPath)) return true;
  return false;
}

/**
 * v0.5 本地文件系统适配器（NativeFsAdapter）：
 * - 统一实现 WorkspaceStorageAdapter，与 v0.3 VirtualFsAdapter 无缝替换
 * - 严格遵守 SHA-256 双向防回声协议（落盘前预登记 lastWrittenHash，命中则丢弃自身回声）
 * - 严格执行 Hard Error 写盘硬阻断（校验通过前绝不触发磁盘原子写）
 * - 优先使用真实 Git HEAD 基线计算行级 Diff，非 Git 仓库自动降级为会话基线
 */
export class NativeFsAdapter implements WorkspaceStorageAdapter {
  private readonly transport: NativeFsTransport;
  private rootDir: string | null = null;
  private baselineFiles = new Map<string, string>();
  private currentFiles = new Map<string, string>();
  /** 记录各文件最近一次已知状态的确定性序列化快照，确保未改动文件绝不因手工排版差异被误重写 */
  private canonicalFiles = new Map<string, string>();
  /** 序列化增量缓存：按模型子对象引用复用 YAML 文本，避免每次保存重新 dump 未改动文件 */
  private readonly serializeCache: WorkspaceSerializeCache = createWorkspaceSerializeCache();
  private readonly lastWrittenHash = new Map<string, string>();
  private readonly selfDeletedAt = new Map<string, number>();
  private readonly externalHandlers = new Set<(changedPath: string, content: string) => void>();
  private unsubscribeTransport: (() => void) | null = null;
  private cachedGitStatus: GitStatusInfo = {
    isGitRepo: false,
    branch: null,
    dirtyFiles: {},
  };

  constructor(transport: NativeFsTransport) {
    this.transport = transport;
  }

  public getRootDir(): string | null {
    return this.rootDir;
  }

  public getCachedGitStatus(): GitStatusInfo {
    return this.cachedGitStatus;
  }

  /**
   * 挂载本地代码仓库下的 `.arch/` 工作区目录并启动 fsnotify 外部变更订阅
   */
  public async openWorkspace(rootDir: string): Promise<{
    workspace: WorkspaceState;
    rawEntityFileSource: Record<string, 'entities.yaml' | 'schemas.yaml'>;
    report: ValidationReport;
    gitStatus: GitStatusInfo;
  }> {
    this.dispose();

    const opened = await this.transport.openWorkspace(rootDir);
    this.rootDir = opened.rootDir;
    this.baselineFiles = new Map();
    this.currentFiles = new Map();
    this.lastWrittenHash.clear();
    this.selfDeletedAt.clear();

    // 紧接 openWorkspace 注册外部变更监听，消除等待 getGitStatus 窗口期漏收事件
    this.unsubscribeTransport = this.transport.subscribeExternalChange((event) => {
      this.handleTransportExternalChange(event);
    });

    const normalizedFiles: SerializedWorkspaceFiles = {};
    for (const rawPath of Object.keys(opened.files).sort(compareAscii)) {
      const content = opened.files[rawPath];
      if (content === undefined) continue;
      const normPath = normalizeArchRelativePath(rawPath);
      normalizedFiles[normPath] = content;
      this.currentFiles.set(normPath, content);
      this.baselineFiles.set(normPath, content);
    }

    this.cachedGitStatus = await this.transport.getGitStatus();

    const { workspace, rawEntityFileSource, diagnostics } =
      deserializeWorkspaceWithDiagnostics(normalizedFiles);
    const report = validateWorkspace(workspace, {
      rawEntityFileSource,
      extraDiagnostics: diagnostics,
    });

    this.canonicalFiles = new Map(
      Object.entries(serializeWorkspace(workspace, this.serializeCache)),
    );

    return {
      workspace,
      rawEntityFileSource,
      report,
      gitStatus: this.cachedGitStatus,
    };
  }

  private handleTransportExternalChange(event: ExternalFileChangeEvent): void {
    let normPath: string;
    try {
      normPath = normalizeArchRelativePath(event.path);
    } catch {
      return;
    }

    if (event.deleted === true) {
      const deletedTs = this.selfDeletedAt.get(normPath);
      if (deletedTs !== undefined && Date.now() - deletedTs < 1500) {
        this.selfDeletedAt.delete(normPath);
        return;
      }
      this.lastWrittenHash.delete(normPath);
      this.currentFiles.delete(normPath);
      this.canonicalFiles.delete(normPath);
      for (const handler of this.externalHandlers) {
        handler(normPath, '');
      }
      return;
    }

    const incomingHash = event.sha256 ?? sha256Hex(event.content);
    const expectedSelfHash = this.lastWrittenHash.get(normPath);

    // SHA-256 防回声协议：若命中自身刚刚写入的哈希，则判定为自身回声直接丢弃
    if (expectedSelfHash !== undefined && expectedSelfHash === incomingHash) {
      return;
    }

    // 同步刷新为外部最新哈希，防止外部 git restore / Ctrl+Z 回滚至先前自写版本时被误判为自身回声
    this.lastWrittenHash.set(normPath, incomingHash);
    this.currentFiles.set(normPath, event.content);
    // 同步刷新规范化基线，避免下一次保存其他文件时误写此外部文件
    const currentSnapshot: SerializedWorkspaceFiles = {};
    for (const [p, c] of this.currentFiles.entries()) {
      currentSnapshot[p] = c;
    }
    const reparsed = deserializeWorkspaceWithDiagnostics(currentSnapshot);
    const nextCanonical = serializeWorkspace(reparsed.workspace, this.serializeCache);
    const canonicalForPath = nextCanonical[normPath];
    if (canonicalForPath !== undefined) {
      this.canonicalFiles.set(normPath, canonicalForPath);
    }

    for (const handler of this.externalHandlers) {
      handler(normPath, event.content);
    }
  }

  public async listFiles(): Promise<string[]> {
    const rawPaths = await this.transport.listFiles();
    return rawPaths.map(normalizeArchRelativePath).sort(compareAscii);
  }

  public async readFile(path: string): Promise<string | null> {
    const normPath = normalizeArchRelativePath(path);
    const content = await this.transport.readFile(normPath);
    if (content !== null) {
      this.currentFiles.set(normPath, content);
    }
    return content;
  }

  /**
   * 仅写入真正变更的脏文件，严格执行 Hard Error 写盘硬阻断 + SHA-256 防回声预登记 + 原子写盘
   */
  public async writeFiles(files: Record<string, string>): Promise<void> {
    const changedEntries: Array<[string, string]> = [];
    for (const rawPath of Object.keys(files).sort(compareAscii)) {
      const nextContent = files[rawPath];
      if (nextContent === undefined) continue;
      const normPath = normalizeArchRelativePath(rawPath);
      if (this.currentFiles.get(normPath) !== nextContent) {
        changedEntries.push([normPath, nextContent]);
      }
    }
    if (changedEntries.length === 0) return;

    // 合并候选文件树并校验 Hard Error（存在任何 Hard Error 则硬阻断）
    const candidateFiles: SerializedWorkspaceFiles = {};
    for (const [p, c] of this.currentFiles.entries()) {
      candidateFiles[p] = c;
    }
    for (const [p, c] of changedEntries) {
      candidateFiles[p] = c;
    }

    // 托管文件必须连同 workspace.yaml 一起校验，避免「只写视图/模型」绕过 Hard Error 门禁
    const workspaceFilePresent =
      candidateFiles[WORKSPACE_FILE_PATHS.WORKSPACE] !== undefined;
    if (!workspaceFilePresent) {
      const unvalidatedManagedWrite = changedEntries.find(([p]) =>
        isManagedWorkspaceFilePath(p),
      );
      if (unvalidatedManagedWrite !== undefined) {
        throw new Error(
          `工作区未加载 workspace.yaml，拒绝写入未经校验的托管文件：${unvalidatedManagedWrite[0]}`,
        );
      }
    }

    if (workspaceFilePresent) {
      const { workspace, rawEntityFileSource, diagnostics } =
        deserializeWorkspaceWithDiagnostics(candidateFiles);
      const report = validateWorkspace(workspace, {
        rawEntityFileSource,
        extraDiagnostics: diagnostics,
      });
      if (report.hasHardErrors) {
        throw new HardValidationError(report);
      }
    }

    // 原子落盘：先登记 SHA-256 防回声表，再调用原子写盘
    for (const [normPath, content] of changedEntries) {
      const hash = sha256Hex(content);
      const prevHash = this.lastWrittenHash.get(normPath);
      this.lastWrittenHash.set(normPath, hash);
      this.selfDeletedAt.delete(normPath);
      try {
        const res = await this.transport.writeFileAtomic(normPath, content);
        this.lastWrittenHash.set(normPath, res.sha256 || hash);
        this.currentFiles.set(normPath, content);
      } catch (err) {
        if (prevHash !== undefined) this.lastWrittenHash.set(normPath, prevHash);
        else this.lastWrittenHash.delete(normPath);
        throw err;
      }
    }

    // 同步更新 canonicalFiles，避免后续 writeWorkspace 比对过期规范化快照
    if (candidateFiles[WORKSPACE_FILE_PATHS.WORKSPACE] !== undefined) {
      const reparsed = deserializeWorkspaceWithDiagnostics(candidateFiles);
      const nextCanonical = serializeWorkspace(reparsed.workspace, this.serializeCache);
      for (const [normPath] of changedEntries) {
        const canonical = nextCanonical[normPath];
        if (canonical !== undefined) {
          this.canonicalFiles.set(normPath, canonical);
        }
      }
    }
  }

  /**
   * 校验并原子落盘整个 WorkspaceState（只写入变更脏文件，清理已删除的视图文件）
   */
  public async writeWorkspace(
    workspace: WorkspaceState,
    options?: ValidateOptions,
  ): Promise<WorkspaceWriteResult> {
    this.assertNoCorruptManagedFiles();
    const report = validateWorkspace(workspace, options);
    if (report.hasHardErrors) {
      throw new HardValidationError(report);
    }

    const serialized = serializeWorkspace(workspace, this.serializeCache);
    const writtenPaths: string[] = [];
    const deletedPaths: string[] = [];

    for (const rawPath of Object.keys(serialized).sort(compareAscii)) {
      const nextContent = serialized[rawPath];
      if (nextContent === undefined) continue;
      const normPath = normalizeArchRelativePath(rawPath);
      const prevCanonical = this.canonicalFiles.get(normPath);
      const hasSemanticOrLayoutChange =
        prevCanonical !== undefined
          ? prevCanonical !== nextContent
          : this.currentFiles.get(normPath) !== nextContent;

      if (hasSemanticOrLayoutChange) {
        const hash = sha256Hex(nextContent);
        this.lastWrittenHash.set(normPath, hash);
        try {
          const res = await this.transport.writeFileAtomic(normPath, nextContent);
          this.lastWrittenHash.set(normPath, res.sha256 || hash);
          this.currentFiles.set(normPath, nextContent);
          this.canonicalFiles.set(normPath, nextContent);
          writtenPaths.push(normPath);
        } catch (err) {
          this.lastWrittenHash.delete(normPath);
          throw err;
        }
      }
    }

    for (const existingPath of Array.from(this.currentFiles.keys()).sort(compareAscii)) {
      // 仅清理序列化器托管且已从工作区移除的文件；sources.yaml / staging / flows 分片等外部资产原样保留
      if (serialized[existingPath] === undefined && isManagedWorkspaceFilePath(existingPath)) {
        this.selfDeletedAt.set(existingPath, Date.now());
        try {
          await this.transport.deleteFile(existingPath);
        } catch (err) {
          this.selfDeletedAt.delete(existingPath);
          throw err;
        }
        this.currentFiles.delete(existingPath);
        this.canonicalFiles.delete(existingPath);
        this.lastWrittenHash.delete(existingPath);
        deletedPaths.push(existingPath);
      }
    }

    return { writtenPaths, deletedPaths, report, serialized };
  }

  /**
   * 写盘前拦截结构层损坏（空文件 / 根节点非映射 / YAML 语法错误）。
   * 这类损坏只能靠恢复原文件解决；若照常写盘，内存中已经丢失的数据会永久覆盖磁盘原文。
   */
  private assertNoCorruptManagedFiles(): void {
    const managedFiles: SerializedWorkspaceFiles = {};
    for (const [p, c] of this.currentFiles.entries()) {
      if (isManagedWorkspaceFilePath(p)) managedFiles[p] = c;
    }
    if (managedFiles[WORKSPACE_FILE_PATHS.WORKSPACE] === undefined) return;
    const parsed = deserializeWorkspaceWithDiagnostics(managedFiles);
    const structural = parsed.diagnostics.filter(
      (d) =>
        d.code === 'E_YAML_EMPTY' ||
        d.code === 'E_YAML_SHAPE' ||
        d.code === 'E_YAML_SYNTAX',
    );
    if (structural.length === 0) return;
    throw new HardValidationError(
      validateWorkspace(parsed.workspace, {
        rawEntityFileSource: parsed.rawEntityFileSource,
        extraDiagnostics: structural,
      }),
    );
  }

  public async getFileStatuses(): Promise<FileStatus[]> {
    this.cachedGitStatus = await this.transport.getGitStatus();

    const allPaths = new Set<string>([
      ...this.baselineFiles.keys(),
      ...this.currentFiles.keys(),
      ...Object.keys(this.cachedGitStatus.dirtyFiles),
    ]);
    const sorted = Array.from(allPaths).sort(compareAscii);

    // 仅对 Git 脏文件或与会话基线有差异的文件并发拉取 Git HEAD 基线，消除 N+1 串行 git 进程风暴
    const statuses = await Promise.all(
      sorted.map(async (path): Promise<FileStatus> => {
        const currentContent = this.currentFiles.get(path) ?? '';
        let baselineContent = this.baselineFiles.get(path) ?? '';
        const gitDirtyKind = this.cachedGitStatus.dirtyFiles[path];

        if (this.cachedGitStatus.isGitRepo) {
          if (gitDirtyKind === 'untracked') {
            baselineContent = '';
          } else if (gitDirtyKind !== undefined || baselineContent !== currentContent) {
            const gitHeadContent = await this.transport.getGitBaseline(path);
            if (gitHeadContent !== null) {
              baselineContent = gitHeadContent;
            }
          } else {
            // Git 报告该文件干净且会话内无修改，HEAD 基线即当前内容
            baselineContent = currentContent;
          }
        }

        const dirty = baselineContent !== currentContent;
        return {
          path,
          dirty,
          baselineContent,
          currentContent,
          diff: dirty ? computeLineDiff(baselineContent, currentContent) : [],
        };
      }),
    );

    return statuses;
  }

  public async resetBaseline(): Promise<void> {
    this.baselineFiles = new Map(this.currentFiles);
  }

  public getBaselineFiles(): SerializedWorkspaceFiles {
    const out: SerializedWorkspaceFiles = {};
    for (const path of Array.from(this.baselineFiles.keys()).sort(compareAscii)) {
      const content = this.baselineFiles.get(path);
      if (content !== undefined) {
        out[path] = content;
      }
    }
    return out;
  }

  public async listGitRefs(): Promise<GitRefOption[]> {
    if (this.transport.listGitRefs === undefined) {
      return [];
    }
    return this.transport.listGitRefs();
  }

  public async loadWorkspaceFilesAtGitRef(
    gitRef: string,
  ): Promise<SerializedWorkspaceFiles> {
    if (this.transport.getGitWorkspaceAtRef === undefined) {
      throw new Error('当前传输层不支持读取 Git 历史快照');
    }
    const raw = await this.transport.getGitWorkspaceAtRef(gitRef);
    const out: SerializedWorkspaceFiles = {};
    for (const key of Object.keys(raw).sort(compareAscii)) {
      const content = raw[key];
      if (content === undefined) continue;
      out[normalizeArchRelativePath(key)] = content;
    }
    return out;
  }

  public async listArchCommits(limit = 30): Promise<ArchVersionCommit[]> {
    if (this.transport.listArchCommits === undefined) {
      return [];
    }
    return this.transport.listArchCommits(limit);
  }

  public async commitArchVersion(message: string): Promise<ArchVersionCommit> {
    if (this.transport.commitArchVersion === undefined) {
      throw new Error('当前传输层不支持 Git 架构版本提交');
    }
    const created = await this.transport.commitArchVersion(message);
    await this.resetBaseline();
    this.cachedGitStatus = await this.transport.getGitStatus();
    return created;
  }

  public getSnapshots(): FileSnapshot[] {
    return Array.from(this.currentFiles.keys())
      .sort(compareAscii)
      .map((path) => {
        const content = this.currentFiles.get(path) ?? '';
        return {
          path,
          content,
          sha256: sha256Hex(content),
        };
      });
  }

  public onExternalChange(
    handler: (changedPath: string, content: string) => void,
  ): () => void {
    this.externalHandlers.add(handler);
    return () => {
      this.externalHandlers.delete(handler);
    };
  }

  public dispose(): void {
    if (this.unsubscribeTransport !== null) {
      this.unsubscribeTransport();
      this.unsubscribeTransport = null;
    }
  }
}
