import { describe, expect, it } from 'vitest';
import { createSeedWorkspace } from '../core/schema/seedWorkspace';
import {
  buildCommandPaletteItems,
  searchCommandPalette,
  shouldSilenceGlobalShortcut,
} from '../store/commandSearch';

describe('Phase 5 · 命令面板模糊检索与快捷键静音审计', () => {
  it('命令面板支持模糊搜索实体、表字段、业务链路与隐藏 Routing X-Ray 指令', () => {
    const ws = createSeedWorkspace();
    const items = buildCommandPaletteItems(ws, null, false);

    // 1. 搜索「透视」或「x-ray」能直接命中 Routing X-Ray 指令
    const xrayByZh = searchCommandPalette(items, '透视');
    expect(xrayByZh[0]?.actionId).toBe('toggle_xray');

    const xrayByEn = searchCommandPalette(items, 'x-ray');
    expect(xrayByEn[0]?.actionId).toBe('toggle_xray');

    // 2. 搜索表字段名 buyer_phone 精准命中 orders.buyer_phone
    const colHits = searchCommandPalette(items, 'buyer_phone');
    expect(colHits.some((i) => i.category === 'member' && i.entityId === 'tbl_orders')).toBe(true);

    // 3. 搜索链路关键字「下单」命中 flow_place_order
    const flowHits = searchCommandPalette(items, '下单');
    expect(flowHits.some((i) => i.category === 'flow' && i.flowId === 'flow_place_order')).toBe(
      true,
    );

    // 4. 搜索实体关键字「Payment」命中 svc_payment
    const entHits = searchCommandPalette(items, 'Payment');
    expect(entHits.some((i) => i.category === 'entity' && i.entityId === 'svc_payment')).toBe(true);
  });

  it('快捷键静音规则：焦点位于 input / textarea / select / contentEditable 时必须自动静音', () => {
    expect(shouldSilenceGlobalShortcut({ tagName: 'INPUT' })).toBe(true);
    expect(shouldSilenceGlobalShortcut({ tagName: 'textarea' })).toBe(true);
    expect(shouldSilenceGlobalShortcut({ tagName: 'SELECT' })).toBe(true);
    expect(shouldSilenceGlobalShortcut({ tagName: 'DIV', isContentEditable: true })).toBe(true);
    expect(shouldSilenceGlobalShortcut({ tagName: 'SPAN', insideContentEditable: true })).toBe(true);

    expect(shouldSilenceGlobalShortcut({ tagName: 'SVG' })).toBe(false);
    expect(shouldSilenceGlobalShortcut({ tagName: 'BODY' })).toBe(false);
    expect(shouldSilenceGlobalShortcut(null)).toBe(false);
  });
});
