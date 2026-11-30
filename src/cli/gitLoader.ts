import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const GIT_MAX_BUFFER = 16 * 1024 * 1024; // 16MB，防止大工作区触发默认 1MB ENOBUFS

/**
 * 校验 Git ref 安全性：禁止以 `-` 开头（防止 Git CLI Flag 注入如 `--output=...`）及空白/控制字符。
 */
export function validateSafeGitRef(gitRef: string): string {
  const trimmed = gitRef.trim();
  if (
    trimmed === '' ||
    trimmed.startsWith('-') ||
    /[\s\0\r\n]/.test(trimmed) ||
    trimmed.includes('..') && trimmed.includes(':')
  ) {
    throw new Error(`非法 Git 引用参数（禁止以 "-" 开头或包含空白/控制字符）：${gitRef}`);
  }
  return trimmed;
}

/**
 * 从指定 Git ref（如 HEAD / origin/main / commit SHA）读取 `.arch/` 目录下的全部文件。
 * 若仓库非 Git 仓库或该 ref 下尚无 `.arch/`，返回 null。
 */
export function loadArchFilesFromGitRef(
  repoRoot: string,
  gitRef: string,
): Record<string, string> | null {
  const safeRef = validateSafeGitRef(gitRef);

  let treeOutput: string;
  try {
    treeOutput = execFileSync(
      'git',
      ['-C', repoRoot, '-c', 'core.quotePath=false', 'ls-tree', '-r', '--name-only', safeRef, '--', '.arch'],
      { encoding: 'utf8', maxBuffer: GIT_MAX_BUFFER, stdio: ['ignore', 'pipe', 'pipe'] },
    );
  } catch {
    return null;
  }

  const paths = treeOutput
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== '' && (line.endsWith('.yaml') || line.endsWith('.yml')));

  if (paths.length === 0) {
    return null;
  }

  const files: Record<string, string> = {};
  for (const gitPath of paths) {
    const rel = gitPath.replace(/^\.arch\//, '');
    if (rel === '' || rel.includes('..') || rel.startsWith('/')) continue;
    try {
      const content = execFileSync(
        'git',
        ['-C', repoRoot, 'show', '--end-of-options', `${safeRef}:${gitPath}`],
        {
          encoding: 'utf8',
          maxBuffer: GIT_MAX_BUFFER,
          stdio: ['ignore', 'pipe', 'pipe'],
        },
      );
      files[rel] = content;
    } catch {
      // skip unreadable blob
    }
  }

  return Object.keys(files).length > 0 ? files : null;
}

/**
 * 检查某目录内是否包含 `.arch/`（或自身就是 `.arch/`），并读取全部 YAML 文件。
 */
export function loadArchFilesFromDir(dirPath: string): Record<string, string> {
  const resolved = path.resolve(dirPath);
  const archDir =
    path.basename(resolved) === '.arch' && fs.existsSync(resolved)
      ? resolved
      : path.join(resolved, '.arch');

  if (!fs.existsSync(archDir)) {
    throw new Error(`未在目录 "${resolved}" 找到 .arch/ 工作区`);
  }

  const out: Record<string, string> = {};
  const walk = (current: string): void => {
    const entries = fs.readdirSync(current, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.name.endsWith('.tmp')) continue;
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        walk(full);
        continue;
      }
      if (!entry.name.endsWith('.yaml') && !entry.name.endsWith('.yml')) continue;
      const rel = path.relative(archDir, full).replace(/\\/g, '/');
      out[rel] = fs.readFileSync(full, 'utf8');
    }
  };
  walk(archDir);
  return out;
}
