interface NodeReadableStream {
  on(event: string, listener: (...args: unknown[]) => void): this;
  pause(): void;
  resume(): void;
}

interface NodeWritableStream {
  write(chunk: string): boolean;
}

declare const process: {
  cwd(): string;
  pid: number;
  argv: string[];
  execPath: string;
  platform: string;
  env: Record<string, string | undefined>;
  stdin: NodeReadableStream;
  stdout: NodeWritableStream;
  stderr: NodeWritableStream;
  exit(code?: number): never;
};

interface ImportMetaEnv {
  readonly DEV?: boolean;
  readonly PROD?: boolean;
  readonly MODE?: string;
}

interface ImportMeta {
  readonly env?: ImportMetaEnv;
}

declare module 'node:readline' {
  export interface Interface {
    on(event: 'line', listener: (line: string) => void): this;
    on(event: 'close', listener: () => void): this;
    pause(): this;
    resume(): this;
    close(): void;
  }
  export function createInterface(options: {
    input: NodeReadableStream;
    crlfDelay?: number;
  }): Interface;
}

declare module 'node:fs' {
  export interface Dirent {
    name: string;
    isDirectory(): boolean;
    isFile(): boolean;
    isSymbolicLink(): boolean;
  }
  export interface Stats {
    size: number;
    isFile(): boolean;
    isDirectory(): boolean;
    isSymbolicLink(): boolean;
  }
  export function readdirSync(path: string, options: { withFileTypes: true }): Dirent[];
  export function readFileSync(path: string, encoding: 'utf8'): string;
  export function writeFileSync(target: string | number, data: string, encoding?: 'utf8'): void;
  export function existsSync(path: string): boolean;
  export function mkdirSync(path: string, options?: { recursive?: boolean }): void;
  export function openSync(path: string, flags: string): number;
  export function fsyncSync(fd: number): void;
  export function closeSync(fd: number): void;
  export function renameSync(oldPath: string, newPath: string): void;
  export function unlinkSync(path: string): void;
  export function mkdtempSync(prefix: string): string;
  export function cpSync(src: string, dest: string, options?: { recursive?: boolean }): void;
  export function rmSync(path: string, options?: { recursive?: boolean; force?: boolean }): void;
  export function realpathSync(path: string): string;
  export function lstatSync(path: string): Stats;
  export function statSync(path: string): Stats;
  export function symlinkSync(target: string, path: string, type?: string): void;

  const fsDefault: {
    readdirSync: typeof readdirSync;
    readFileSync: typeof readFileSync;
    writeFileSync: typeof writeFileSync;
    existsSync: typeof existsSync;
    mkdirSync: typeof mkdirSync;
    openSync: typeof openSync;
    fsyncSync: typeof fsyncSync;
    closeSync: typeof closeSync;
    renameSync: typeof renameSync;
    unlinkSync: typeof unlinkSync;
    mkdtempSync: typeof mkdtempSync;
    cpSync: typeof cpSync;
    rmSync: typeof rmSync;
    realpathSync: typeof realpathSync;
    lstatSync: typeof lstatSync;
    statSync: typeof statSync;
    symlinkSync: typeof symlinkSync;
  };
  export default fsDefault;
}

declare module 'node:os' {
  export function tmpdir(): string;
  const osDefault: { tmpdir: typeof tmpdir };
  export default osDefault;
}

declare module 'node:path' {
  export const sep: string;
  export function resolve(...paths: string[]): string;
  export function basename(p: string): string;
  export function dirname(p: string): string;
  export function join(...paths: string[]): string;
  export function relative(from: string, to: string): string;
  export function isAbsolute(p: string): boolean;

  const pathDefault: {
    sep: string;
    resolve: typeof resolve;
    basename: typeof basename;
    dirname: typeof dirname;
    join: typeof join;
    relative: typeof relative;
    isAbsolute: typeof isAbsolute;
  };
  export default pathDefault;
}

declare module 'node:child_process' {
  export interface SpawnSyncResult {
    status: number | null;
    stdout: string;
    stderr: string;
    error?: Error;
  }
  export function execFileSync(
    file: string,
    args: string[],
    options?: {
      encoding?: 'utf8';
      stdio?: 'ignore' | Array<'ignore' | 'pipe' | 'inherit'>;
      timeout?: number;
      maxBuffer?: number;
    },
  ): string;
  export function spawnSync(
    command: string,
    args: string[],
    options?: {
      input?: string;
      encoding?: 'utf8';
      timeout?: number;
    },
  ): SpawnSyncResult;
}

declare module 'node:url' {
  export function pathToFileURL(filepath: string): { toString(): string };
}
