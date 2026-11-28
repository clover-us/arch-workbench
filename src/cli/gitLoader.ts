import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

/**
 * 从指定 Git ref（如 HEAD / origin/main / commit SHA）读取 `.arch/` 目录下的全部文件。
 * 若仓库非 Git 仓库或该 ref 下尚无 `.arch/`，返回 null。
 */
export function loadArchFilesFromGitRef(
  repoRoot: string,
  gitRef: string,
): Record<string, string> | null {
  let treeOutput: string;
  try {
    treeOutput = execFileSync(
      'git',
      ['-C', repoRoot, 'ls-tree', '-r', '--name-only', gitRef, '--', '.arch'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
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
    if (rel === '' || rel.includes('..')) continue;
    try {
      const content = execFileSync('git', ['-C', repoRoot, 'show', `${gitRef}:${gitPath}`], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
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
