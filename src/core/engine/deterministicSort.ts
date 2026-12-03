// ============================================================================
// Arch Workbench Deterministic Sorting Utilities (v0.19)
// Pure TypeScript — ZERO React, Zustand, DOM, Node.js, or ICU dependency.
// String ordering is defined by Unicode code points (not locale), so layout
// and serialization output are byte-identical across machines and ICU versions.
// ============================================================================

/**
 * 确定性 Unicode 码点字典序比较。
 *
 * 逐个码点比较（代理对按一个码点处理），与宿主 Locale / ICU 版本无关。
 * 不使用 `localeCompare`，避免同一份工作区在不同机器上产生不同排序，
 * 破坏序列化幂等与跨机一致性。
 */
export function compareCodePoints(a: string, b: string): number {
  const aIterator = a[Symbol.iterator]();
  const bIterator = b[Symbol.iterator]();
  for (;;) {
    const aNext = aIterator.next();
    const bNext = bIterator.next();
    if (aNext.done === true && bNext.done === true) return 0;
    if (aNext.done === true) return -1;
    if (bNext.done === true) return 1;
    const aCodePoint = aNext.value.codePointAt(0) ?? 0;
    const bCodePoint = bNext.value.codePointAt(0) ?? 0;
    if (aCodePoint !== bCodePoint) {
      return aCodePoint < bCodePoint ? -1 : 1;
    }
  }
}

/**
 * 稳定排序辅助：按比较器排序，比较结果相同时保留输入顺序。
 *
 * 显式以原始索引兜底，不依赖运行时 `Array.prototype.sort` 的稳定性实现
 * （虽然 ES2019 起规范要求稳定，但这里让确定性在代码层面自证）。
 */
export function stableSortBy<T>(
  items: readonly T[],
  compare: (a: T, b: T) => number,
): T[] {
  return items
    .map((value, index) => ({ value, index }))
    .sort((a, b) => {
      const order = compare(a.value, b.value);
      return order !== 0 ? order : a.index - b.index;
    })
    .map((entry) => entry.value);
}