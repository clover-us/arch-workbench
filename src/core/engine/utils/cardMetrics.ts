// ============================================================================
// Arch Workbench Deterministic Card Metrics (Zero-DOM Geometry)
// Pure TypeScript — ZERO framework, DOM, or Node.js dependencies.
// Shared across Router, AutoLayout, CanvasLint, SVG Exporter & EntityCard.
// ============================================================================

import { isDataSchemaEntityKind } from '../../schema/constants';
import type {
  Entity,
  EntityMember,
  LodLevel,
  NodeLodOverride,
  NodeProjection,
  Rect,
} from '../../schema/types';

export const ER_CARD_HEADER_HEIGHT = 40;
export const ER_CARD_ROW_HEIGHT = 24;
export const ER_CARD_FOOTER_HEIGHT = 24;

/**
 * 解析节点在视图当前 LOD 与单节点 lodOverride 下的实际渲染粒度
 */
export function resolveEffectiveLod(
  viewLod: LodLevel,
  override?: NodeLodOverride,
): LodLevel {
  if (override === 'compact') return 'macro';
  if (override === 'detail') return 'detail';
  return viewLod;
}

/**
 * 计算 ER 表 / 数据模型卡片在不同 LOD 下可见的字段列表（供 EntityCard 与路由器共享，确保字段端口零偏差）
 */
export function getVisibleTableColumns(
  entity: Entity,
  lod: LodLevel,
  collapsed = false,
): { columns: EntityMember[]; hiddenCount: number } {
  const allColumns = (entity.members ?? []).filter((m) => m.kind === 'column');
  if (collapsed || lod === 'macro') {
    return { columns: [], hiddenCount: allColumns.length };
  }
  if (lod === 'detail') {
    return { columns: allColumns, hiddenCount: 0 };
  }
  // Standard LOD: 仅展示 PK / FK 关键字段；若均无则展示前 2 列
  const keyCols = allColumns.filter(
    (col) =>
      col.constraints !== undefined &&
      (col.constraints.includes('PK') || col.constraints.includes('FK')),
  );
  const visible = keyCols.length > 0 ? keyCols : allColumns.slice(0, 2);
  return {
    columns: visible,
    hiddenCount: Math.max(0, allColumns.length - visible.length),
  };
}

/**
 * 计算 ER 表中指定字段行的中心 Y 坐标（若该字段在当前 LOD 下不可见，则回落到卡片垂直中心）
 */
export function getMemberAnchorY(
  entity: Entity,
  rect: Rect,
  memberId: string | undefined,
  lod: LodLevel,
  collapsed = false,
): number | null {
  if (
    !isDataSchemaEntityKind(entity.kind) ||
    memberId === undefined ||
    collapsed ||
    lod === 'macro'
  ) {
    return null;
  }
  const { columns } = getVisibleTableColumns(entity, lod, collapsed);
  const rowIndex = columns.findIndex((col) => col.id === memberId);
  if (rowIndex < 0) {
    return null;
  }
  const rawY =
    rect.y + ER_CARD_HEADER_HEIGHT + rowIndex * ER_CARD_ROW_HEIGHT + ER_CARD_ROW_HEIGHT / 2;
  return Math.max(rect.y + 12, Math.min(rect.y + rect.height - 12, rawY));
}

/**
 * 零 DOM 测量的确定性卡片包围盒计算（供 SVG 渲染、自动布局、画布 Lint 与路由端口共享）
 */
export function measureCardBounds(
  entity: Entity,
  x: number,
  y: number,
  lod: LodLevel,
  collapsed = false,
): Rect {
  if (isDataSchemaEntityKind(entity.kind)) {
    if (lod === 'macro') {
      return { x, y, width: 184, height: 52 };
    }
    if (collapsed) {
      return { x, y, width: lod === 'detail' ? 288 : 248, height: 44 };
    }
    const { columns, hiddenCount } = getVisibleTableColumns(entity, lod, false);
    const width = lod === 'detail' ? 288 : 248;
    const rowsHeight = columns.length * ER_CARD_ROW_HEIGHT;
    const footerHeight = hiddenCount > 0 ? ER_CARD_FOOTER_HEIGHT : 0;
    const height = ER_CARD_HEADER_HEIGHT + rowsHeight + footerHeight + 12;
    return { x, y, width, height };
  }

  // 架构实体卡片（gateway / service / component / database / cache / queue / domain / external）
  if (lod === 'macro') {
    return { x, y, width: 180, height: 56 };
  }
  if (lod === 'standard') {
    if (collapsed) {
      return { x, y, width: 216, height: 58 };
    }
    return { x, y, width: 224, height: 84 };
  }

  // Detail LOD
  if (collapsed) {
    return { x, y, width: 244, height: 62 };
  }
  const width = 264;
  let height = 74;
  if (entity.summary !== undefined && entity.summary.trim() !== '') {
    height += 30;
  }
  const specCount = entity.spec !== undefined ? Object.keys(entity.spec).length : 0;
  if (specCount > 0) {
    height += 10 + Math.min(specCount, 4) * 18;
  }
  const memberCount = entity.members?.length ?? 0;
  if (memberCount > 0) {
    height += 20 + Math.min(memberCount, 6) * 20;
  }
  if (entity.links !== undefined && entity.links.length > 0) {
    height += 26;
  }
  height += 12;

  return { x, y, width, height };
}

/**
 * 结合 NodeProjection 的 lodOverride / collapsed / width / height 计算节点最终渲染矩形
 */
export function measureNodeRect(
  entity: Entity,
  node: NodeProjection,
  viewLod: LodLevel,
): Rect {
  const effLod = resolveEffectiveLod(viewLod, node.lodOverride);
  const measured = measureCardBounds(entity, node.x, node.y, effLod, node.collapsed === true);
  return {
    x: node.x,
    y: node.y,
    width: node.width ?? measured.width,
    height: node.height ?? measured.height,
  };
}

export interface NodePlacementOptions {
  preferredX: number;
  preferredY: number;
  width: number;
  height: number;
  existingRects: readonly Rect[];
  gridSize?: number;
  gapX?: number;
  gapY?: number;
}

/**
 * 确定性防重叠节点落点计算（零 DOM 测量）：
 * - 首选落点若无碰撞，直接按网格对齐返回（尊重用户拖拽精确放点）；
 * - 若与已有卡片碰撞，按“右 -> 下 -> 右下 -> 上 -> 左 -> 螺旋扩圈”优先序寻找最近无重叠空位，
 *   彻底杜绝连续按 N / 点击组件库 / Tab 派生时节点叠罗汉。
 */
export function findNonOverlappingNodePosition(
  options: NodePlacementOptions,
): { x: number; y: number } {
  const grid = Math.max(1, options.gridSize ?? 20);
  const gapX = options.gapX ?? 28;
  const gapY = options.gapY ?? 24;
  const snap = (v: number): number => Math.round(v / grid) * grid;

  const baseX = snap(options.preferredX);
  const baseY = snap(options.preferredY);
  const { width, height, existingRects } = options;

  const collides = (x: number, y: number): boolean =>
    existingRects.some(
      (r) =>
        x < r.x + r.width + gapX &&
        x + width + gapX > r.x &&
        y < r.y + r.height + gapY &&
        y + height + gapY > r.y,
    );

  if (existingRects.length === 0 || !collides(baseX, baseY)) {
    return { x: baseX, y: baseY };
  }

  const stepX = snap(width + Math.max(40, gapX + 16));
  const stepY = snap(height + Math.max(36, gapY + 12));

  // 优先探测紧邻阅读动线（右、下、右下、上、左），再逐圈扩展
  const priorityDirs: ReadonlyArray<readonly [number, number]> = [
    [1, 0],
    [0, 1],
    [1, 1],
    [0, -1],
    [-1, 0],
    [1, -1],
    [-1, 1],
    [-1, -1],
  ];

  for (let ring = 1; ring <= 8; ring += 1) {
    let best: { x: number; y: number; dist: number } | null = null;
    if (ring === 1) {
      for (const [dx, dy] of priorityDirs) {
        const cx = snap(baseX + dx * stepX);
        const cy = snap(baseY + dy * stepY);
        if (!collides(cx, cy)) {
          return { x: cx, y: cy };
        }
      }
    } else {
      for (let gx = -ring; gx <= ring; gx += 1) {
        for (let gy = -ring; gy <= ring; gy += 1) {
          if (Math.abs(gx) !== ring && Math.abs(gy) !== ring) continue;
          const cx = snap(baseX + gx * stepX);
          const cy = snap(baseY + gy * stepY);
          if (collides(cx, cy)) continue;
          const dist = Math.hypot(cx - baseX, cy - baseY);
          if (best === null || dist < best.dist) {
            best = { x: cx, y: cy, dist };
          }
        }
      }
      if (best !== null) {
        return { x: best.x, y: best.y };
      }
    }
  }

  return { x: snap(baseX + stepX), y: baseY };
}
