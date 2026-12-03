import type {
  ArchVersionCommit,
  ExternalFileChangeEvent,
  GitRefOption,
  GitStatusInfo,
  NativeFsTransport,
} from '../core/storage/nativeFs';
import type { UpdateDownloadProgress } from './updateChecker';

interface TauriInternals {
  invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T>;
}

interface TauriEventApi {
  listen<T>(
    event: string,
    handler: (evt: { payload: T }) => void,
  ): Promise<() => void>;
}

declare global {
  interface Window {
    __TAURI_INTERNALS__?: TauriInternals;
    __TAURI__?: {
      core?: TauriInternals;
      event?: TauriEventApi;
    };
  }
}

export interface BundledMcpInfo {
  scriptPath: string | null;
  exists: boolean;
  source: 'installed' | 'resource' | 'dev' | 'missing';
  nodeVersion: string | null;
}

export interface DiscoveredWorkspaceInfo {
  archDir: string;
  repoRoot: string;
  relativePath: string;
  name: string;
}

export function isTauriDesktopRuntime(): boolean {
  return (
    typeof window !== 'undefined' &&
    (window.__TAURI__?.core !== undefined || window.__TAURI_INTERNALS__ !== undefined)
  );
}

export interface NativeExportFileEntry {
  relPath: string;
  text?: string;
  bytes?: number[];
}

export async function tauriSaveFileDialog(params: {
  defaultName: string;
  filterName: string;
  extensions: string[];
  text?: string;
  bytes?: number[];
}): Promise<string | null> {
  const core =
    typeof window !== 'undefined'
      ? (window.__TAURI__?.core ?? window.__TAURI_INTERNALS__)
      : undefined;
  if (core === undefined) {
    throw new Error('当前非 Tauri 桌面运行环境');
  }
  return core.invoke<string | null>('arch_save_file_dialog', {
    defaultName: params.defaultName,
    filterName: params.filterName,
    extensions: params.extensions,
    text: params.text ?? null,
    bytes: params.bytes ?? null,
  });
}

export async function tauriExportFilesToDir(params: {
  defaultSubdir?: string;
  files: NativeExportFileEntry[];
}): Promise<string | null> {
  const core =
    typeof window !== 'undefined'
      ? (window.__TAURI__?.core ?? window.__TAURI_INTERNALS__)
      : undefined;
  if (core === undefined) {
    throw new Error('当前非 Tauri 桌面运行环境');
  }
  return core.invoke<string | null>('arch_export_files_to_dir', {
    defaultSubdir: params.defaultSubdir ?? null,
    files: params.files.map((f) => ({
      relPath: f.relPath,
      text: f.text ?? null,
      bytes: f.bytes ?? null,
    })),
  });
}

export async function tauriRevealInExplorer(path: string): Promise<void> {
  const core =
    typeof window !== 'undefined'
      ? (window.__TAURI__?.core ?? window.__TAURI_INTERNALS__)
      : undefined;
  if (core === undefined) return;
  await core.invoke<void>('arch_reveal_in_explorer', { path });
}

/**
 * Tauri 2.0 运行时 IPC 桥接（零额外 npm 依赖，零类型断言）
 */
export class TauriNativeFsTransport implements NativeFsTransport {
  private getInternals(): TauriInternals {
    if (typeof window === 'undefined') {
      throw new Error('当前非 Tauri 2.0 桌面运行环境，无法调用本地文件系统 IPC');
    }
    const core = window.__TAURI__?.core ?? window.__TAURI_INTERNALS__;
    if (core === undefined) {
      throw new Error('当前非 Tauri 2.0 桌面运行环境，无法调用本地文件系统 IPC');
    }
    return core;
  }

  public async getDefaultWorkspaceDir(): Promise<string | null> {
    return this.getInternals().invoke('arch_default_workspace_dir');
  }

  public async discoverWorkspaces(rootDir: string): Promise<DiscoveredWorkspaceInfo[]> {
    return this.getInternals().invoke('arch_discover_workspaces', { rootDir });
  }

  public async pickDirectory(): Promise<string | null> {
    return this.getInternals().invoke('arch_pick_directory');
  }

  public async initWorkspace(
    rootDir: string,
    name?: string,
  ): Promise<{ rootDir: string; files: Record<string, string> }> {
    return this.getInternals().invoke('arch_init_workspace', {
      rootDir,
      name: name ?? null,
    });
  }

  public async openWorkspace(
    rootDir: string,
  ): Promise<{ rootDir: string; files: Record<string, string> }> {
    return this.getInternals().invoke('arch_open_workspace', { rootDir });
  }

  public async listFiles(): Promise<string[]> {
    return this.getInternals().invoke('arch_list_files');
  }

  public async readFile(relativePath: string): Promise<string | null> {
    return this.getInternals().invoke('arch_read_file', { path: relativePath });
  }

  public async writeFileAtomic(
    relativePath: string,
    content: string,
  ): Promise<{ sha256: string }> {
    return this.getInternals().invoke('arch_write_file_atomic', {
      path: relativePath,
      content,
    });
  }

  public async deleteFile(relativePath: string): Promise<void> {
    await this.getInternals().invoke('arch_delete_file', { path: relativePath });
  }

  public async getGitStatus(): Promise<GitStatusInfo> {
    return this.getInternals().invoke('arch_git_status');
  }

  public async getGitBaseline(relativePath: string): Promise<string | null> {
    return this.getInternals().invoke('arch_git_baseline', { path: relativePath });
  }

  public async listGitRefs(): Promise<GitRefOption[]> {
    return this.getInternals().invoke('arch_git_list_refs');
  }

  public async getGitWorkspaceAtRef(gitRef: string): Promise<Record<string, string>> {
    return this.getInternals().invoke('arch_git_workspace_at_ref', { gitRef });
  }

  public async listArchCommits(limit = 30): Promise<ArchVersionCommit[]> {
    return this.getInternals().invoke('arch_git_list_arch_commits', { limit });
  }

  public async commitArchVersion(message: string): Promise<ArchVersionCommit> {
    return this.getInternals().invoke('arch_git_commit_arch', { message });
  }

  public async openExternalUrl(url: string): Promise<void> {
    await this.getInternals().invoke('arch_open_external_url', { url });
  }

  public async downloadAndRunInstaller(
    downloadUrl: string,
    fileName: string,
    expectedSha256: string,
    expectedSize?: number | null,
  ): Promise<void> {
    const normalized = expectedSha256.trim().toLowerCase();
    if (!/^[a-f0-9]{64}$/.test(normalized)) {
      throw new Error('安装包 SHA-256 校验值缺失或格式非法，已拒绝自动安装');
    }
    await this.getInternals().invoke('arch_download_and_run_installer', {
      downloadUrl,
      fileName,
      expectedSha256: normalized,
      expectedSize: expectedSize ?? null,
    });
  }

  public subscribeUpdateDownloadProgress(
    handler: (progress: UpdateDownloadProgress) => void,
  ): () => void {
    const listen =
      typeof window !== 'undefined' ? window.__TAURI__?.event?.listen : undefined;
    if (listen === undefined) {
      return () => undefined;
    }

    let disposed = false;
    let unlistenFn: (() => void) | null = null;

    void listen<UpdateDownloadProgress>('arch://update-download-progress', (evt) => {
      if (!disposed) {
        handler(evt.payload);
      }
    })
      .then((unlisten) => {
        if (disposed) {
          unlisten();
        } else {
          unlistenFn = unlisten;
        }
      })
      .catch(() => {
        // 忽略非桌面环境或窗口关闭期间的监听初始化失败
      });

    return () => {
      disposed = true;
      if (unlistenFn !== null) {
        unlistenFn();
        unlistenFn = null;
      }
    };
  }

  public async getBundledMcpInfo(): Promise<BundledMcpInfo> {
    return this.getInternals().invoke('arch_get_bundled_mcp_info');
  }

  public async startWindowDragging(): Promise<void> {
    await this.getInternals().invoke('arch_window_start_dragging');
  }

  public async minimizeWindow(): Promise<void> {
    await this.getInternals().invoke('arch_window_minimize');
  }

  public async toggleWindowMaximize(): Promise<boolean> {
    return this.getInternals().invoke('arch_window_toggle_maximize');
  }

  public async isWindowMaximized(): Promise<boolean> {
    return this.getInternals().invoke('arch_window_is_maximized');
  }

  public async closeWindow(): Promise<void> {
    await this.getInternals().invoke('arch_window_close');
  }

  public subscribeWindowMaximized(handler: (maximized: boolean) => void): () => void {
    const listen =
      typeof window !== 'undefined' ? window.__TAURI__?.event?.listen : undefined;
    if (listen === undefined) {
      return () => undefined;
    }

    let disposed = false;
    let unlistenFn: (() => void) | null = null;

    void listen<boolean>('arch://window-maximized-changed', (evt) => {
      if (!disposed) {
        handler(evt.payload);
      }
    })
      .then((unlisten) => {
        if (disposed) {
          unlisten();
        } else {
          unlistenFn = unlisten;
        }
      })
      .catch(() => {
        // 忽略非桌面环境或窗口关闭期间的监听初始化失败
      });

    return () => {
      disposed = true;
      if (unlistenFn !== null) {
        unlistenFn();
        unlistenFn = null;
      }
    };
  }

  public subscribeExternalChange(
    handler: (event: ExternalFileChangeEvent) => void,
  ): () => void {
    const listen =
      typeof window !== 'undefined' ? window.__TAURI__?.event?.listen : undefined;
    if (listen === undefined) {
      return () => undefined;
    }

    let disposed = false;
    let unlistenFn: (() => void) | null = null;

    void listen<ExternalFileChangeEvent>('workspace:external-change', (evt) => {
      if (!disposed) {
        handler(evt.payload);
      }
    })
      .then((unlisten) => {
        if (disposed) {
          unlisten();
        } else {
          unlistenFn = unlisten;
        }
      })
      .catch(() => {
        // 忽略非桌面环境或窗口关闭期间的监听初始化失败，防止 Unhandled Rejection
      });

    return () => {
      disposed = true;
      if (unlistenFn !== null) {
        unlistenFn();
        unlistenFn = null;
      }
    };
  }
}
