/**
 * 输入法（IME）与交互安全相关的纯函数。
 *
 * 中文/日文/韩文输入法在组词确认时会派发 Enter / Escape，且 `keyCode === 229`。
 * 这些按键属于「确认候选词」或「取消组词」，绝不能触发命令执行、提交、关闭弹窗
 * 或清空画布选中态。所有 Enter / Escape 入口必须先调用 `isImeComposing`。
 */

/** 最小结构化键盘事件：同时兼容 DOM KeyboardEvent 与 React.SyntheticEvent。 */
export interface ImeKeyEventLike {
  readonly nativeEvent?: {
    readonly isComposing?: boolean;
    readonly keyCode?: number;
  };
  readonly keyCode?: number;
  readonly isComposing?: boolean;
}

/**
 * 判断本次按键是否仍处于输入法组词中。
 * 任一信号成立即视为组词：`isComposing`（React / DOM）、`keyCode === 229`
 * （旧版 Chrome/Safari 在 compositionend 前固定上报 229）。
 */
export function isImeComposing(event: ImeKeyEventLike): boolean {
  if (event.isComposing === true) return true;
  if (event.nativeEvent?.isComposing === true) return true;
  if (event.keyCode === 229) return true;
  if (event.nativeEvent?.keyCode === 229) return true;
  return false;
}

/**
 * 显式解析布尔偏好。`showGrid !== false` 之类的写法会把字符串 `"false"` 当成 true，
 * 因此持久化偏好（localStorage / JSON / 远端配置）必须走这里。
 *
 * - boolean 原样返回
 * - `"true" / "1" / "on" / "yes"` → true
 * - `"false" / "0" / "off" / "no" / ""` → false
 * - 其他未知值返回 fallback
 */
export function parseBooleanFlag(value: unknown, fallback = false): boolean {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    if (Number.isNaN(value)) return fallback;
    return value !== 0;
  }
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (normalized === 'true' || normalized === '1' || normalized === 'on' || normalized === 'yes') {
      return true;
    }
    if (
      normalized === '' ||
      normalized === 'false' ||
      normalized === '0' ||
      normalized === 'off' ||
      normalized === 'no'
    ) {
      return false;
    }
    return fallback;
  }
  return fallback;
}