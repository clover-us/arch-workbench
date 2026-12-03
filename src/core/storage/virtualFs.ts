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
import { isManagedWorkspaceFilePath } from './managedWorkspaceFiles';

function compareAscii(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

/**
 * 纯 TypeScript UTF-8 SHA-256 实现（零浏览器/Node 专属 API 依赖，满足 src/core/** 纯净要求）
 */
const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function encodeUtf8(str: string): Uint8Array {
  const bytes: number[] = [];
  for (let i = 0; i < str.length; i += 1) {
    let code = str.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length) {
      const next = str.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        code = ((code - 0xd800) << 10) + (next - 0xdc00) + 0x10000;
        i += 1;
      }
    }
    if (code < 0x80) {
      bytes.push(code);
    } else if (code < 0x800) {
      bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else if (code < 0x10000) {
      bytes.push(
        0xe0 | (code >> 12),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f),
      );
    } else {
      bytes.push(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 0x3f),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f),
      );
    }
  }
  return Uint8Array.from(bytes);
}

function rotr(value: number, bits: number): number {
  return (value >>> bits) | (value << (32 - bits));
}

export function sha256Hex(content: string): string {
  const msg = encodeUtf8(content);
  const bitLenHi = Math.floor((msg.length * 8) / 0x100000000);
  const bitLenLo = (msg.length * 8) >>> 0;

  const paddedLen = Math.ceil((msg.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(msg);
  padded[msg.length] = 0x80;

  const view = new DataView(padded.buffer);
  view.setUint32(paddedLen - 8, bitLenHi, false);
  view.setUint32(paddedLen - 4, bitLenLo, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);
  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i += 1) {
      const w15 = w[i - 15] ?? 0;
      const w2 = w[i - 2] ?? 0;
      const s0 = rotr(w15, 7) ^ rotr(w15, 18) ^ (w15 >>> 3);
      const s1 = rotr(w2, 17) ^ rotr(w2, 19) ^ (w2 >>> 10);
      w[i] = ((w[i - 16] ?? 0) + s0 + (w[i - 7] ?? 0) + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i += 1) {
      const s1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + s1 + ch + (SHA256_K[i] ?? 0) + (w[i] ?? 0)) >>> 0;
      const s0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (s0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((n) => n.toString(16).padStart(8, '0'))
    .join('');
}

export class HardValidationError extends Error {
  public readonly report: ValidationReport;

  constructor(report: ValidationReport) {
    const firstMsg = report.errors[0]?.message ?? 'Workspace validation failed with Hard Error';
    super(`写盘被阻断（存在 ${report.errors.length} 项 Hard Error）：${firstMsg}`);
    this.name = 'HardValidationError';
    this.report = report;
  }
}

export interface WorkspaceWriteResult {
  writtenPaths: string[];
  deletedPaths: string[];
  report: ValidationReport;
  /** 本次写盘使用的确定性文件快照，供沙盒持久化复用，避免再序列化一次 */
  serialized?: SerializedWorkspaceFiles;
}

/**
 * v0.3 内存虚拟 `.arch/` 文件系统适配器：
 * - 维护基线快照与当前文件树
 * - 仅写入内容发生变化的脏文件
 * - 校验存在任意 Hard Error 时硬阻断写盘
 */
export class VirtualFsAdapter implements WorkspaceStorageAdapter {
  private baselineFiles: Map<string, string>;
  private currentFiles: Map<string, string>;
  /** 序列化增量缓存：按模型子对象引用复用 YAML 文本，避免每次保存重新 dump 未改动文件 */
  private readonly serializeCache: WorkspaceSerializeCache = createWorkspaceSerializeCache();
  private readonly externalHandlers = new Set<(changedPath: string, content: string) => void>();

  constructor(initial?: WorkspaceState | SerializedWorkspaceFiles) {
    const initialFiles: SerializedWorkspaceFiles =
      initial === undefined
        ? {}
        : VirtualFsAdapter.isWorkspaceState(initial)
          ? serializeWorkspace(initial)
          : { ...initial };

    this.baselineFiles = new Map();
    this.currentFiles = new Map();

    for (const path of Object.keys(initialFiles).sort(compareAscii)) {
      const content = initialFiles[path];
      if (content === undefined) continue;
      this.baselineFiles.set(path, content);
      this.currentFiles.set(path, content);
    }
  }

  private static isWorkspaceState(
    input: WorkspaceState | SerializedWorkspaceFiles,
  ): input is WorkspaceState {
    return (
      typeof input === 'object' &&
      input !== null &&
      'config' in input &&
      'model' in input &&
      'views' in input
    );
  }

  public async listFiles(): Promise<string[]> {
    return Array.from(this.currentFiles.keys()).sort(compareAscii);
  }

  public async readFile(path: string): Promise<string | null> {
    return this.currentFiles.get(path) ?? null;
  }

  /**
   * 写入变更文件（仅更新内容有变化的文件；若合并后存在任意 Hard Error 则硬阻断）
   */
  public async writeFiles(files: Record<string, string>): Promise<void> {
    const incomingPaths = Object.keys(files).sort(compareAscii);
    if (incomingPaths.length === 0) return;

    // 计算真正发生变更的文件集合
    const changedEntries: Array<[string, string]> = [];
    for (const path of incomingPaths) {
      const nextContent = files[path];
      if (nextContent === undefined) continue;
      if (this.currentFiles.get(path) !== nextContent) {
        changedEntries.push([path, nextContent]);
      }
    }
    if (changedEntries.length === 0) return;

    // 合并候选文件树并执行 Hard Error 硬阻断校验
    const candidateFiles: SerializedWorkspaceFiles = {};
    for (const [path, content] of this.currentFiles.entries()) {
      candidateFiles[path] = content;
    }
    for (const [path, content] of changedEntries) {
      candidateFiles[path] = content;
    }

    if (candidateFiles[WORKSPACE_FILE_PATHS.WORKSPACE] !== undefined) {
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

    // 仅提交实际变更的脏文件
    for (const [path, content] of changedEntries) {
      this.currentFiles.set(path, content);
    }
  }

  /**
   * 校验并落盘整个 WorkspaceState：
   * - 存在 Hard Error 直接抛 HardValidationError，不改动虚拟文件树
   * - 仅覆写字节流发生变化的脏文件，并清理已删除的视图文件
   */
  public async writeWorkspace(
    workspace: WorkspaceState,
    options?: ValidateOptions,
  ): Promise<WorkspaceWriteResult> {
    const report = validateWorkspace(workspace, options);
    if (report.hasHardErrors) {
      throw new HardValidationError(report);
    }

    const serialized = serializeWorkspace(workspace, this.serializeCache);
    const writtenPaths: string[] = [];
    const deletedPaths: string[] = [];

    for (const path of Object.keys(serialized).sort(compareAscii)) {
      const nextContent = serialized[path];
      if (nextContent === undefined) continue;
      if (this.currentFiles.get(path) !== nextContent) {
        this.currentFiles.set(path, nextContent);
        writtenPaths.push(path);
      }
    }

    for (const existingPath of Array.from(this.currentFiles.keys()).sort(compareAscii)) {
      // 与本地文件系统适配器保持一致：只清理序列化器托管文件，
      // sources.yaml / staging / flows 分片等外部资产绝不在保存时被删除
      if (
        serialized[existingPath] === undefined &&
        isManagedWorkspaceFilePath(existingPath)
      ) {
        this.currentFiles.delete(existingPath);
        deletedPaths.push(existingPath);
      }
    }

    return { writtenPaths, deletedPaths, report, serialized };
  }

  public async getFileStatuses(): Promise<FileStatus[]> {
    const allPaths = new Set<string>([
      ...this.baselineFiles.keys(),
      ...this.currentFiles.keys(),
    ]);
    const sorted = Array.from(allPaths).sort(compareAscii);

    return sorted.map((path) => {
      const baselineContent = this.baselineFiles.get(path) ?? '';
      const currentContent = this.currentFiles.get(path) ?? '';
      const dirty = baselineContent !== currentContent;
      return {
        path,
        dirty,
        baselineContent,
        currentContent,
        diff: dirty ? computeLineDiff(baselineContent, currentContent) : [],
      };
    });
  }

  public async resetBaseline(): Promise<void> {
    this.baselineFiles = new Map(this.currentFiles);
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

  public getCurrentFiles(): SerializedWorkspaceFiles {
    const out: SerializedWorkspaceFiles = {};
    for (const path of Array.from(this.currentFiles.keys()).sort(compareAscii)) {
      const content = this.currentFiles.get(path);
      if (content !== undefined) {
        out[path] = content;
      }
    }
    return out;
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

  public onExternalChange(
    handler: (changedPath: string, content: string) => void,
  ): () => void {
    this.externalHandlers.add(handler);
    return () => {
      this.externalHandlers.delete(handler);
    };
  }

  /**
   * 模拟外部文件变更（供测试与后续热重载联调使用）
   */
  public emitExternalChange(changedPath: string, content: string): void {
    this.currentFiles.set(changedPath, content);
    for (const handler of this.externalHandlers) {
      handler(changedPath, content);
    }
  }
}
