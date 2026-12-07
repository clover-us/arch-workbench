// ============================================================================
// Arch Workbench Raw Text & Encoding Health Checker (v0.21)
// Pure TypeScript — ZERO React, Zustand, DOM, or Node.js dependencies.
// Detects UTF-8 BOM, Unicode replacement chars (U+FFFD), NUL bytes (\u0000),
// mojibake / double-encoded UTF-8 sequences, and excessively long single lines
// across `.arch/**/*.yaml` files before they corrupt Git diffs or renders.
// ============================================================================

export type TextHealthCode =
  | 'W_TEXT_BOM'
  | 'W_TEXT_REPLACEMENT_CHAR'
  | 'W_TEXT_NULL_BYTE'
  | 'W_TEXT_DOUBLE_ENCODING'
  | 'W_TEXT_LONG_LINE';

export interface TextHealthIssue {
  code: TextHealthCode;
  severity: 'warning';
  filePath: string;
  line: number;
  column?: number;
  message: string;
  snippet?: string;
}

export interface TextHealthOptions {
  /** 单行最大推荐字符长度（默认 500） */
  maxLineLength?: number;
  /** 每个文件最多报告的问题条数（默认 10，避免刷屏） */
  maxIssuesPerFile?: number;
}

export interface TextHealthReport {
  ok: boolean;
  checkedFileCount: number;
  issueCount: number;
  maxLineLength: number;
  issues: TextHealthIssue[];
}

function compareAscii(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

/**
 * 常见 UTF-8 双重编码（UTF-8 字节被按 Latin-1 / CP1252 解码后再次 UTF-8 编码）特征：
 * - 典型西欧字符双重编码：Ã© / Ã¤ / Ã¶ / Ã¼ / Ã± / Â· / â€” / â€œ / â€
 * - 典型中文 UTF-8 三字节（E4-E9）误按 Latin-1 解码产生的连续模式：
 *   例如「中」(E4 B8 AD) -> ä¸­、「服」(E6 9C 8D) -> æœ、「系」(E7 B3 BB) -> ç³»、
 *   「，」(EF BC 8C) -> ï¼Œ、以及连续 C3/C2 引导字符 Ã/Â 后紧跟控制/标点块。
 */
const DOUBLE_ENCODING_PATTERNS: ReadonlyArray<{
  label: string;
  regex: RegExp;
}> = [
  {
    label: 'UTF-8/Latin-1 mojibake (Ã/Â/â sequence)',
    regex: /(?:Ã[\x80-\xBF]|Â[\xA0-\xBF]|â€[œ™˜“”–—•…])/,
  },
  {
    label: 'CJK UTF-8 double-encoded mojibake (ä/å/æ/ç/è/é/ï sequence)',
    regex: /(?:[äåæçèé][\x80-\xBF¡-¿]|ï¼[\x80-\xBF¡-¿])/,
  },
  {
    label: 'Double-escaped Unicode/NUL literal (\\\\u00)',
    regex: /\\\\u00[0-9a-fA-F]{2}/,
  },
];

function makeSnippet(line: string, colIndex: number, maxLen = 80): string {
  const start = Math.max(0, colIndex - 20);
  const raw = line.slice(start, start + maxLen);
  const clean = raw.replace(/\u0000/g, '\\u0000').replace(/\uFEFF/g, '\\uFEFF');
  return start > 0 ? `…${clean}` : clean;
}

/**
 * 检查 `.arch/` 原始文本文件的编码与排版健康度：
 * - `W_TEXT_BOM`: 文件开头存在 UTF-8 BOM (`\uFEFF`)
 * - `W_TEXT_REPLACEMENT_CHAR`: 存在 Unicode 替换字符 `U+FFFD`（乱码损坏标志）
 * - `W_TEXT_NULL_BYTE`: 存在 `\u0000` 空字节
 * - `W_TEXT_DOUBLE_ENCODING`: 疑似 UTF-8 双重编码 / Mojibake 乱码
 * - `W_TEXT_LONG_LINE`: 单行长度超过阈值（默认 500 字符）
 */
export function checkWorkspaceTextHealth(
  rawFiles: Record<string, string>,
  options: TextHealthOptions = {},
): TextHealthReport {
  const maxLineLength =
    options.maxLineLength !== undefined && Number.isFinite(options.maxLineLength)
      ? Math.max(80, Math.floor(options.maxLineLength))
      : 500;
  const maxIssuesPerFile =
    options.maxIssuesPerFile !== undefined && Number.isFinite(options.maxIssuesPerFile)
      ? Math.max(1, Math.floor(options.maxIssuesPerFile))
      : 10;

  const issues: TextHealthIssue[] = [];
  const filePaths = Object.keys(rawFiles).sort(compareAscii);

  for (const filePath of filePaths) {
    const content = rawFiles[filePath];
    if (content === undefined) continue;
    let fileIssueCount = 0;

    const pushIssue = (issue: TextHealthIssue): boolean => {
      if (fileIssueCount >= maxIssuesPerFile) return false;
      issues.push(issue);
      fileIssueCount += 1;
      return true;
    };

    // 1. UTF-8 BOM 检查
    if (content.startsWith('\uFEFF')) {
      pushIssue({
        code: 'W_TEXT_BOM',
        severity: 'warning',
        filePath,
        line: 1,
        column: 1,
        message: `文件 "${filePath}" 开头包含 UTF-8 BOM (\\uFEFF)，可能导致 YAML 解析或跨平台 Git Diff 异常`,
      });
    }

    const lines = content.split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      if (fileIssueCount >= maxIssuesPerFile) break;
      const lineText = lines[i] ?? '';
      const lineNo = i + 1;

      // 2. NUL 字节检查 (\u0000)
      const nulIdx = lineText.indexOf('\u0000');
      if (nulIdx !== -1) {
        pushIssue({
          code: 'W_TEXT_NULL_BYTE',
          severity: 'warning',
          filePath,
          line: lineNo,
          column: nulIdx + 1,
          message: `文件 "${filePath}" 第 ${lineNo} 行包含 NUL 空字节 (\\u0000)`,
          snippet: makeSnippet(lineText, nulIdx),
        });
      }

      // 3. Unicode 替换字符检查 (U+FFFD)
      const fffdIdx = lineText.indexOf('\uFFFD');
      if (fffdIdx !== -1) {
        pushIssue({
          code: 'W_TEXT_REPLACEMENT_CHAR',
          severity: 'warning',
          filePath,
          line: lineNo,
          column: fffdIdx + 1,
          message: `文件 "${filePath}" 第 ${lineNo} 行包含 Unicode 替换字符 (U+FFFD)，说明曾发生编码损坏或截断`,
          snippet: makeSnippet(lineText, fffdIdx),
        });
      }

      // 4. 双重编码 / Mojibake 检查
      for (const pat of DOUBLE_ENCODING_PATTERNS) {
        const m = pat.regex.exec(lineText);
        if (m !== null) {
          pushIssue({
            code: 'W_TEXT_DOUBLE_ENCODING',
            severity: 'warning',
            filePath,
            line: lineNo,
            column: m.index + 1,
            message: `文件 "${filePath}" 第 ${lineNo} 行检测到疑似双重编码 / 乱码片段 (${pat.label})`,
            snippet: makeSnippet(lineText, m.index),
          });
          break;
        }
      }

      // 5. 单行超长检查
      if (lineText.length > maxLineLength) {
        pushIssue({
          code: 'W_TEXT_LONG_LINE',
          severity: 'warning',
          filePath,
          line: lineNo,
          column: maxLineLength + 1,
          message: `文件 "${filePath}" 第 ${lineNo} 行长度为 ${lineText.length} 字符，超出建议上限 ${maxLineLength} 字符`,
          snippet: makeSnippet(lineText, 0, 100),
        });
      }
    }
  }

  return {
    ok: issues.length === 0,
    checkedFileCount: filePaths.length,
    issueCount: issues.length,
    maxLineLength,
    issues,
  };
}
