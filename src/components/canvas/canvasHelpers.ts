import { measureNodeRect, resolveEffectiveLod } from '../../core/engine/utils/cardMetrics';
import type { Entity, LodLevel, NodeProjection, Rect, ViewDocument } from '../../core/schema/types';

// 与 measureNodeCardRect 共用同一 LOD 解析实现，供卡片渲染（折叠/LOD 覆盖）与热区量测保持一致
export { resolveEffectiveLod };

/**
 * 画布左侧导航唯一宽度来源（与 LeftNavRail 的 44px 图标导轨 + 264px 展开面板严格一致）。
 * e2e 断言 `left-nav-rail` 恒为 44px；任何画布内边距/居中/浮层定位都必须引用这里，
 * 禁止再散落 44/308/56/320 等魔法数字。
 */
export const CANVAS_NAV_RAIL_WIDTH = 44;
export const CANVAS_NAV_PANEL_WIDTH = 264;
/** 导轨 + 展开面板的安全区总宽度（44 + 264 = 308） */
export const CANVAS_NAV_EXPANDED_INSET = CANVAS_NAV_RAIL_WIDTH + CANVAS_NAV_PANEL_WIDTH;
/** 浮层与左侧导航之间保留的视觉间隙（仅浮层定位使用，不计入安全区） */
export const CANVAS_NAV_OVERLAY_GAP = 12;

/**
 * 纯函数：左侧导航实际占用的画布水平安全区内边距。
 * Zen 模式整体隐藏时为 0；面板收起时仅图标导轨；展开时导轨 + 面板。
 */
export function getCanvasLeftInsetPx(opts: {
  leftNavOpen: boolean;
  zenMode: boolean;
}): number {
  if (opts.zenMode) return 0;
  return opts.leftNavOpen ? CANVAS_NAV_EXPANDED_INSET : CANVAS_NAV_RAIL_WIDTH;
}

/**
 * 纯函数：画布内左侧浮层（Routing X-Ray 调参卡等）的 `left` 像素值，
 * 在安全区内边距之外再让出 12px 间隙，避免与导轨/面板贴边。
 */
export function getCanvasOverlayLeftInsetPx(opts: {
  leftNavOpen: boolean;
  zenMode: boolean;
}): number {
  if (opts.zenMode) return 16;
  return getCanvasLeftInsetPx(opts) + CANVAS_NAV_OVERLAY_GAP;
}

/**
 * 纯函数：画布“安全区”中心相对视口中心的水平偏移量。
 * 语义确认：旧代码 `calc(50% + 132px)` 的 132 是“展开面板宽 264 / 2”（面板中心），
 * 并非安全区中心；扣除导轨后安全区中心应为 (44 + 264) / 2 = 154px。
 * 空态引导卡/时序图提示需要在整个可视安全区内居中，因此统一按安全区中心推导。
 */
export function getCanvasSafeAreaCenterOffsetPx(opts: {
  leftNavOpen: boolean;
  zenMode: boolean;
}): number {
  return getCanvasLeftInsetPx(opts) / 2;
}

/**
 * 纯函数：节点最终渲染矩形（含 node.lodOverride / collapsed / width / height）。
 * 画布所有量测（热区、吸附、框选、拟合、小地图）必须走这里，禁止直接用 view lod
 * 调用 measureCardBounds —— 否则 LOD 覆盖节点会出现“卡片已折叠/放大、热区仍是旧矩形”的错位。
 */
export function measureNodeCardRect(
  entity: Entity,
  node: NodeProjection,
  viewLod: LodLevel,
  relatedMemberIds?: ReadonlySet<string>,
): Rect {
  return measureNodeRect(entity, node, viewLod, relatedMemberIds);
}

export interface GroupL2BadgeInfo {
  hasL2View: boolean;
  isDomain: boolean;
  /** 若该分组映射到语义业务域实体，直接透传实时域名称（不脏标视图文件） */
  domainName?: string;
}

/**
 * 纯函数：统一解析 VisualGroup 对应的语义业务域（Domain）实体 ID。
 * 渲染层（VisualGroupLayer）与写操作层（updateVisualGroup）共用同一判定口径，
 * 杜绝 L1 重命名分组时因判定不一致导致“改名后又被旧域名称覆写弹回”。
 * 纯视觉分组（非紫域样式、无 L2 视图且标题未命中业务域）严格返回 undefined，严守 Model/View 隔离。
 */
export function resolveVisualGroupLinkedDomainId(
  view: ViewDocument,
  group: NonNullable<ViewDocument['visualGroups']>[number],
  entities: Record<string, Entity>,
  views: Record<string, ViewDocument>,
  lod: LodLevel = 'standard',
): string | undefined {
  const allEntities = Object.values(entities);
  const allViews = Object.values(views);
  const lowerTitle = group.title.trim().toLowerCase();

  // 1. 统计分组框内节点的 domain parentId 多数归属（容忍个别跨归属节点，避免 size !== 1 导致失效）
  const domainCounts = new Map<string, number>();
  for (const [nid, node] of Object.entries(view.nodes)) {
    const ent = entities[nid];
    if (ent?.parentId === undefined) continue;
    if (entities[ent.parentId]?.kind !== 'domain') continue;
    const bounds = measureNodeCardRect(ent, node, lod);
    const cx = node.x + bounds.width / 2;
    const cy = node.y + bounds.height / 2;
    if (cx >= group.x && cx <= group.x + group.width && cy >= group.y && cy <= group.y + group.height) {
      domainCounts.set(ent.parentId, (domainCounts.get(ent.parentId) ?? 0) + 1);
    }
  }

  let dominantDomainId: string | undefined;
  let dominantCount = 0;
  for (const [domId, cnt] of domainCounts.entries()) {
    if (cnt > dominantCount || (cnt === dominantCount && dominantDomainId !== undefined && domId < dominantDomainId)) {
      dominantDomainId = domId;
      dominantCount = cnt;
    }
  }

  if (dominantDomainId !== undefined) {
    const domEnt = entities[dominantDomainId];
    const hasL2View = allViews.some(
      (v) => v.kind === 'architecture' && v.rootEntityId === dominantDomainId,
    );
    const titleMatchesDom =
      domEnt !== undefined && domEnt.name.trim().toLowerCase() === lowerTitle;
    if (group.tone === 'violet' || hasL2View || titleMatchesDom) {
      return dominantDomainId;
    }
  }

  // 2. 回退：按分组标题精确匹配 domain 实体名称
  if (lowerTitle !== '') {
    const nameMatch = allEntities.find(
      (e) => e.kind === 'domain' && e.name.trim().toLowerCase() === lowerTitle,
    );
    if (nameMatch !== undefined) {
      return nameMatch.id;
    }
  }

  return undefined;
}

/**
 * 纯函数：为当前视图内每个 VisualGroup 计算其对应的 L2 业务域下钻徽章状态
 */
export function computeGroupL2BadgeMap(
  activeView: ViewDocument | undefined,
  entities: Record<string, Entity>,
  views: Record<string, ViewDocument>,
  lod: LodLevel,
): Record<string, GroupL2BadgeInfo> {
  const map: Record<string, GroupL2BadgeInfo> = {};
  if (activeView === undefined) return map;
  const groups = activeView.visualGroups ?? [];
  if (groups.length === 0) return map;

  const allViews = Object.values(views);

  for (const g of groups) {
    const matchedDomainId = resolveVisualGroupLinkedDomainId(activeView, g, entities, views, lod);
    const matchedDomainName =
      matchedDomainId !== undefined ? entities[matchedDomainId]?.name : undefined;
    const hasL2View =
      matchedDomainId !== undefined &&
      allViews.some((v) => v.kind === 'architecture' && v.rootEntityId === matchedDomainId);
    map[g.id] = {
      hasL2View,
      isDomain: matchedDomainId !== undefined || g.tone === 'violet',
      ...(matchedDomainName !== undefined ? { domainName: matchedDomainName } : {}),
    };
  }

  return map;
}

export interface WheelViewportState {
  x: number;
  y: number;
  zoom: number;
}

export interface WheelEventLike {
  deltaX: number;
  deltaY: number;
  deltaMode: number;
  ctrlKey: boolean;
  metaKey?: boolean;
  clientX: number;
  clientY: number;
}

export interface WheelZoomOptions {
  stepFactor: number;
  minZoom: number;
  maxZoom: number;
}

/**
 * 纯函数：统一处理鼠标滚轮与高精度触控板的画布缩放/平移计算（零写盘，仅更新瞬态视口）。
 * - 触控板捏合（ctrlKey）：按 deltaY 幅度平滑指数缩放，避免一划直接顶到缩放上下限
 * - 纯横向滑动（deltaY === 0 && deltaX !== 0）或双指偏横向平移：执行画布平移，杜绝横向滑动误触发缩小
 * - 鼠标滚轮 / 纵向触控板滚动：按单格 100px 归一化比例缩放，鼠标保持原手感，触控板微步平滑可控
 */
export function computeWheelViewportUpdate(
  viewport: WheelViewportState,
  event: WheelEventLike,
  options: WheelZoomOptions,
): WheelViewportState | null {
  const modeScale = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 400 : 1;
  const normX = event.deltaX * modeScale;
  const normY = event.deltaY * modeScale;

  if (normX === 0 && normY === 0) {
    return null;
  }

  // 1. 触控板双指捏合 / Ctrl+滚轮：必定以光标为中心缩放
  if (event.ctrlKey) {
    if (normY === 0) return null;
    const steps = Math.max(-1.5, Math.min(1.5, -normY / 40));
    const factor = Math.pow(options.stepFactor, steps);
    const nextZoom = Math.max(
      options.minZoom,
      Math.min(options.maxZoom, Math.round(viewport.zoom * factor * 10000) / 10000),
    );
    if (nextZoom === viewport.zoom) return null;
    const worldX = (event.clientX - viewport.x) / viewport.zoom;
    const worldY = (event.clientY - viewport.y) / viewport.zoom;
    return {
      x: event.clientX - worldX * nextZoom,
      y: event.clientY - worldY * nextZoom,
      zoom: nextZoom,
    };
  }

  // 2. 纯横向滑动或高精度触控板偏横向双指滑动 -> 平移画布（绝不误缩）
  if (normY === 0) {
    return {
      x: viewport.x - normX,
      y: viewport.y,
      zoom: viewport.zoom,
    };
  }
  if (
    event.deltaMode === 0 &&
    Math.abs(normX) > 0 &&
    Math.abs(normX) >= Math.abs(normY) * 0.5
  ) {
    return {
      x: viewport.x - normX,
      y: viewport.y - normY,
      zoom: viewport.zoom,
    };
  }

  // 3. 纵向滚轮 / 触控板纵向滑轮 -> 按位移幅度比例缩放（单格约 100px 对应 1 个 stepFactor）
  const notches = Math.max(-1.5, Math.min(1.5, -normY / 100));
  const factor = Math.pow(options.stepFactor, notches);
  const nextZoom = Math.max(
    options.minZoom,
    Math.min(options.maxZoom, Math.round(viewport.zoom * factor * 10000) / 10000),
  );
  if (nextZoom === viewport.zoom) return null;
  const worldX = (event.clientX - viewport.x) / viewport.zoom;
  const worldY = (event.clientY - viewport.y) / viewport.zoom;
  return {
    x: event.clientX - worldX * nextZoom,
    y: event.clientY - worldY * nextZoom,
    zoom: nextZoom,
  };
}

export type CanvasEscapeLayer =
  | 'rename'
  | 'menus'
  | 'gesture_or_tool'
  | 'panels_or_lens'
  | 'selection'
  | 'zen'
  | 'none';

export interface CanvasEscapeContext {
  hasInlineRename: boolean;
  hasOpenMenuOrPicker: boolean;
  hasActiveGestureOrTool: boolean;
  hasOpenPanelOrLens: boolean;
  hasSelection: boolean;
  isZenMode: boolean;
}

/**
 * 纯函数：画布分层 Escape 退栈判定（每次按 Esc 仅退一层，避免误伤当前工作上下文与 Zen 模式）
 */
export function resolveCanvasEscapeLayer(ctx: CanvasEscapeContext): CanvasEscapeLayer {
  if (ctx.hasInlineRename) return 'rename';
  if (ctx.hasOpenMenuOrPicker) return 'menus';
  if (ctx.hasActiveGestureOrTool) return 'gesture_or_tool';
  if (ctx.hasOpenPanelOrLens) return 'panels_or_lens';
  if (ctx.hasSelection) return 'selection';
  if (ctx.isZenMode) return 'zen';
  return 'none';
}

export interface CanvasPanelLayoutInput {
  zenMode: boolean;
  leftNavOpen: boolean;
  inspectorOpen: boolean;
  /** 右侧详情抽屉实时宽度（未传时回退兼容默认 292px） */
  inspectorWidth?: number;
  flowEditorOpen: boolean;
  drawerOpen: boolean;
  drawerHeight: number;
}

export interface VisibleCanvasRect {
  leftInset: number;
  rightInset: number;
  topInset: number;
  bottomInset: number;
  availWidth: number;
  availHeight: number;
  centerX: number;
  centerY: number;
}

/**
 * 纯函数：计算扣除左右侧栏、顶栏与底部抽屉后的真实无遮挡画布可视区域与中心点。
 * 统一用于节点聚焦、搜索定位、时序图自适应与空态卡片居中，避免内容落入已展开面板下方。
 */
export function computeVisibleCanvasRect(
  viewportWidth: number,
  viewportHeight: number,
  panels: CanvasPanelLayoutInput,
): VisibleCanvasRect {
  const leftInset = getCanvasLeftInsetPx({
    leftNavOpen: panels.leftNavOpen,
    zenMode: panels.zenMode,
  });
  const rightInset = panels.zenMode
    ? 0
    : panels.flowEditorOpen
      ? (panels.inspectorWidth ?? 320)
      : panels.inspectorOpen
        ? (panels.inspectorWidth ?? 292)
        : 0;
  const topInset = panels.zenMode ? 12 : 48;
  const bottomInset = panels.zenMode ? 12 : panels.drawerOpen ? panels.drawerHeight + 28 : 28;
  const availWidth = Math.max(240, viewportWidth - leftInset - rightInset);
  const availHeight = Math.max(200, viewportHeight - topInset - bottomInset);
  return {
    leftInset,
    rightInset,
    topInset,
    bottomInset,
    availWidth,
    availHeight,
    centerX: Math.round(leftInset + availWidth / 2),
    centerY: Math.round(topInset + availHeight / 2),
  };
}

/**
 * 纯函数：计算画布右下浮层（小地图、缩放条）距离右边缘的避让偏移量。
 * FlowEditorPanel 与 FloatingInspector 均已统一为共享 inspectorWidth 的右侧贴边可调宽抽屉。
 */
export function computeRightOverlayOffsetPx(opts: {
  flowEditorVisible: boolean;
  inspectorVisible: boolean;
  inspectorWidth?: number;
}): number {
  if (opts.flowEditorVisible) {
    return opts.inspectorWidth !== undefined ? opts.inspectorWidth + 16 : 332;
  }
  if (opts.inspectorVisible) {
    return opts.inspectorWidth !== undefined ? opts.inspectorWidth + 16 : 304;
  }
  return 16;
}

/**
 * 纯函数：计算左下 bottom-filter-bar 的总水平保留宽度（用于 CSS calc(100vw - Xpx)），
 * 确保在开启左栏 + 右侧面板 + 小地图时绝不与右下缩放条相撞。
 */
export function computeBottomFilterReservedPx(opts: {
  leftNavOpen: boolean;
  rightOverlayPx: number;
  showMinimapOffset: boolean;
}): number {
  // 与浮层/画布内边距共用同一来源：展开 308 或收起 44，再让出 12px 视觉间隙（保持原 320/56 像素不变）
  const leftEdge =
    (opts.leftNavOpen ? CANVAS_NAV_EXPANDED_INSET : CANVAS_NAV_RAIL_WIDTH) + CANVAS_NAV_OVERLAY_GAP;
  const zoomBarWidth = 36;
  const minimapOffset = opts.showMinimapOffset ? 214 : 0;
  const safetyGap = 16;
  return leftEdge + opts.rightOverlayPx + minimapOffset + zoomBarWidth + safetyGap;
}
