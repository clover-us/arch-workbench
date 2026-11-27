export interface FileSnapshot {
  path: string;
  content: string;
  sha256: string;
}

export interface FileDiffLine {
  type: 'context' | 'add' | 'remove';
  line: string;
}

export interface FileStatus {
  path: string;
  dirty: boolean;
  baselineContent: string;
  currentContent: string;
  diff: FileDiffLine[];
}

/**
 * 存储层统一抽象：
 * - v0.3: VirtualFsAdapter（内存虚拟 .arch/ 目录 + 基线 Diff）
 * - v0.5: NativeFsAdapter（Tauri 2.0 + Go fsnotify 原子落盘 + SHA-256 防回声）
 */
export interface WorkspaceStorageAdapter {
  listFiles(): Promise<string[]>;
  readFile(path: string): Promise<string | null>;
  writeFiles(files: Record<string, string>): Promise<void>;
  getFileStatuses(): Promise<FileStatus[]>;
  resetBaseline(): Promise<void>;
  onExternalChange?(handler: (changedPath: string, content: string) => void): () => void;
}
