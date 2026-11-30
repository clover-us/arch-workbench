// ============================================================================
// Arch Workbench Core Shared Pure Utilities
// Pure TypeScript — ZERO framework, DOM, or Node.js dependencies.
// ============================================================================

import type { Rect } from '../../schema/types';

/** 确定性 ASCII 字典序比较（不依赖宿主 Locale，保证全平台序列化与布局 100% 一致） */
export function compareAscii(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

/** 返回 Record 键的 ASCII 升序副本 */
export function sortedKeys(record: Record<string, unknown>): string[] {
  return Object.keys(record).sort(compareAscii);
}

/** 判定两个轴对齐矩形在指定边距 padding 下是否重叠 */
export function rectsOverlap(a: Rect, b: Rect, padding = 0): boolean {
  return (
    a.x - padding < b.x + b.width &&
    a.x + a.width + padding > b.x &&
    a.y - padding < b.y + b.height &&
    a.y + a.height + padding > b.y
  );
}

/** 转义 Markdown 表格单元格中的管道符与换行 */
export function escapeMarkdownCell(raw: string): string {
  return raw.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}
