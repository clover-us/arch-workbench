import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { isImeComposing, parseBooleanFlag } from '../utils/ime';

/** 读取源码文本做结构性断言（不引入 DOM 测试环境）。 */
function readSource(relativePath: string): string {
  return readFileSync(relativePath, 'utf8');
}

describe('v0.19 · IME 组词判定', () => {
  it('React 合成事件 nativeEvent.isComposing 为真时视为组词', () => {
    expect(isImeComposing({ nativeEvent: { isComposing: true } })).toBe(true);
    expect(isImeComposing({ nativeEvent: { isComposing: false } })).toBe(false);
  });

  it('DOM 事件自身 isComposing 为真时视为组词', () => {
    expect(isImeComposing({ isComposing: true })).toBe(true);
    expect(isImeComposing({ isComposing: false })).toBe(false);
  });

  it('keyCode 229 是旧版浏览器组词信号', () => {
    expect(isImeComposing({ keyCode: 229 })).toBe(true);
    expect(isImeComposing({ nativeEvent: { keyCode: 229 } })).toBe(true);
    expect(isImeComposing({ keyCode: 13 })).toBe(false);
  });

  it('普通回车 / Esc / 空事件不会被误判为组词', () => {
    expect(isImeComposing({ keyCode: 13 })).toBe(false);
    expect(isImeComposing({ keyCode: 27 })).toBe(false);
    expect(isImeComposing({})).toBe(false);
    expect(
      isImeComposing({
        nativeEvent: { isComposing: false, keyCode: 13 },
        isComposing: false,
        keyCode: 13,
      }),
    ).toBe(false);
  });
});

describe('v0.19 · 布尔偏好显式解析', () => {
  it('保留真正的布尔值', () => {
    expect(parseBooleanFlag(true)).toBe(true);
    expect(parseBooleanFlag(false)).toBe(false);
  });

  it('字符串 "false" 不再被误判为 true', () => {
    expect(parseBooleanFlag('false')).toBe(false);
    expect(parseBooleanFlag('FALSE')).toBe(false);
    expect(parseBooleanFlag(' false ')).toBe(false);
    expect(parseBooleanFlag('0')).toBe(false);
    expect(parseBooleanFlag('off')).toBe(false);
    expect(parseBooleanFlag('')).toBe(false);
  });

  it('字符串真值正确解析', () => {
    expect(parseBooleanFlag('true')).toBe(true);
    expect(parseBooleanFlag('1')).toBe(true);
    expect(parseBooleanFlag('on')).toBe(true);
    expect(parseBooleanFlag('yes')).toBe(true);
  });

  it('缺失/未知值使用 fallback', () => {
    expect(parseBooleanFlag(undefined)).toBe(false);
    expect(parseBooleanFlag(undefined, true)).toBe(true);
    expect(parseBooleanFlag(null, true)).toBe(true);
    expect(parseBooleanFlag('unknown', true)).toBe(true);
    expect(parseBooleanFlag('unknown', false)).toBe(false);
    expect(parseBooleanFlag(0, true)).toBe(false);
    expect(parseBooleanFlag(1, false)).toBe(true);
  });
});

describe('v0.19 · 交互入口源码防线', () => {
  it('CommandPalette 在 Enter 执行前先过滤 IME 组词', () => {
    const source = readSource('src/components/topbar/CommandPalette.tsx');
    expect(source).toContain("import { isImeComposing } from '../../utils/ime';");
    expect(source).toContain('if (isImeComposing(e)) return;');
    expect(source).toContain('executeItem(picked)');
  });

  it('TopFloatingBar 的 Enter/菜单删除均带 IME 与二次确认', () => {
    const source = readSource('src/components/topbar/TopFloatingBar.tsx');
    expect(source).toContain('isImeComposing(e)');
    expect(source).toContain('删除后不可撤销');
    expect(source).toContain('setPendingDeleteFlowId(flow.id)');
    expect(source).toContain('setPendingDeleteViewId(v.id)');
    expect(source).toContain('targetEl instanceof Element');
  });

  it('FlowEditorPanel：Esc 取消标记跳过 onBlur 提交，复制先 await', () => {
    const source = readSource('src/components/inspector/FlowEditorPanel.tsx');
    expect(source).toContain('nameInputCanceledRef');
    expect(source).toContain('nameInputCanceledRef.current = true;');
    expect(source).toContain('if (nameInputCanceledRef.current)');
    expect(source).toContain('await navigator.clipboard.writeText');
    expect(source).toContain('复制失败');
  });

  it('SettingsModal 与 McpAuditLogModal 在捕获阶段拦截 Esc', () => {
    const settings = readSource('src/components/topbar/SettingsModal.tsx');
    expect(settings).toContain("window.addEventListener('keydown', onKeyDown, true)");
    expect(settings).toContain('e.stopPropagation();');
    expect(settings).toContain('isImeComposing(e)');

    const canvasPrefs = readSource('src/components/settings/CanvasPrefsTab.tsx');
    expect(canvasPrefs).toContain('parseBooleanFlag(appPreferences.showGrid');

    const auditModal = readSource('src/components/settings/mcp/McpAuditLogModal.tsx');
    expect(auditModal).toContain("window.addEventListener('keydown', onKeyDown, true)");
    expect(auditModal).toContain('e.stopPropagation();');
    expect(auditModal).toContain('isImeComposing(e)');
  });

  it('左侧导航三个面板的删除入口都要求二次确认', () => {
    for (const path of [
      'src/components/canvas/leftnav/FlowsTabPane.tsx',
      'src/components/canvas/leftnav/AdrsTabPane.tsx',
      'src/components/canvas/leftnav/ViewsTabPane.tsx',
    ]) {
      const source = readSource(path);
      expect(source, path).toContain('不可撤销');
    }
    // 有 Enter 新建入口的面板必须带 IME 防护
    expect(readSource('src/components/canvas/leftnav/FlowsTabPane.tsx')).toContain(
      'isImeComposing(e)',
    );
    expect(readSource('src/components/canvas/leftnav/ViewsTabPane.tsx')).toContain(
      'isImeComposing(e)',
    );
  });

  it('画布右键菜单的永久删除需要二次点击确认', () => {
    const source = readSource('src/components/canvas/CanvasContextMenus.tsx');
    expect(source).toContain('confirmPermanentEntityId');
    expect(source).toContain('确认永久删除（不可撤销）');
  });
});