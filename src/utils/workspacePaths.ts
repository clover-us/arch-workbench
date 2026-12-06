/**
 * 跨平台项目目录名规整与路径预览工具（与 Rust `FsEngine::sanitize_project_folder_name` 规则对齐）
 */

const WINDOWS_RESERVED_NAMES = new Set([
  'CON',
  'PRN',
  'AUX',
  'NUL',
  'COM1',
  'COM2',
  'COM3',
  'COM4',
  'COM5',
  'COM6',
  'COM7',
  'COM8',
  'COM9',
  'LPT1',
  'LPT2',
  'LPT3',
  'LPT4',
  'LPT5',
  'LPT6',
  'LPT7',
  'LPT8',
  'LPT9',
]);

export function sanitizeProjectFolderName(raw: string): string {
  let out = '';
  let prevSep = false;
  for (const ch of raw.trim()) {
    const code = ch.codePointAt(0) ?? 0;
    const forbidden =
      code < 0x20 ||
      code === 0x7f ||
      ch === '<' ||
      ch === '>' ||
      ch === ':' ||
      ch === '"' ||
      ch === '/' ||
      ch === '\\' ||
      ch === '|' ||
      ch === '?' ||
      ch === '*';
    if (forbidden || /\s/.test(ch)) {
      if (out.length > 0 && !prevSep) {
        out += '-';
        prevSep = true;
      }
    } else {
      out += ch;
      prevSep = false;
    }
  }
  const cleaned = out.replace(/^[-.\s]+|[-.\s]+$/g, '');
  if (cleaned === '') {
    return 'arch-project';
  }
  const truncated = Array.from(cleaned).slice(0, 64).join('');
  if (WINDOWS_RESERVED_NAMES.has(truncated.toUpperCase())) {
    return `proj-${truncated}`;
  }
  return truncated;
}

export function joinWorkspacePreviewPath(
  rootDir: string,
  projectName: string,
  includeArchSuffix = true,
): string {
  const trimmedRoot = rootDir.trim();
  if (trimmedRoot === '') return '';
  const sep = trimmedRoot.includes('\\') ? '\\' : '/';
  const cleanRoot = trimmedRoot.replace(/[\\/]+$/, '');
  const folder = sanitizeProjectFolderName(projectName);
  return includeArchSuffix
    ? `${cleanRoot}${sep}${folder}${sep}.arch`
    : `${cleanRoot}${sep}${folder}`;
}
