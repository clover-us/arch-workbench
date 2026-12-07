// ============================================================================
// Arch Workbench Pre-Render Canvas Readability Lint (v0.9)
// Pure TypeScript — ZERO React, Zustand, DOM, or Node.js dependencies.
// Detects node overlaps, edges penetrating cards, label collisions, and
// extreme coordinate outliers BEFORE rendering PNG/SVG so humans & AI agents
// can fix layout defects deterministically without eyeballing screenshots.
// ============================================================================

import type {
  DiagnosticItem,
  LodLevel,
  Point,
  Rect,
  RouterOptions,
  SemanticModel,
  ViewDocument,
  WorkspaceState,
} from '../schema/types';
import { DEFAULT_ROUTER_OPTIONS } from '../schema/constants';
import { projectView } from './projection';
import {
  collectViewRelatedMemberIds,
  measureCardBounds,
  resolveEffectiveLod,
  resolveViewLayoutLod,
  routeViewEdges,
} from './router';

export interface CanvasLintOptions {
  /** 检查使用的目标 LOD（默认 architecture 用 standard，er 用 detail） */
  lod?: LodLevel;
  /** 卡片间最小呼吸间隙（像素，默认 12） */
  minNodeGap?: number;
  /** 离群节点阈值（与主群中心距离超过该像素则告警，默认 4500） */
  outlierDistance?: number;
  /**
   * 路由参数（与画布同源）。缺省时使用 DEFAULT_ROUTER_OPTIONS，
   * 避免 lint 用另一套默认值而误报/漏报连线穿透。
   */
  routerOptions?: Partial<RouterOptions>;
}

export interface ViewCanvasLintResult {
  viewId: string;
  viewName: string;
  lod: LodLevel;
  nodeCount: number;
  edgeCount: number;
  crossingCount: number;
  overlapCount: number;
  cardPenetrationCount: number;
  labelCollisionCount: number;
  outlierCount: number;
  totalBends: number;
  totalEdgeLength: number;
  warnings: DiagnosticItem[];
}

export interface WorkspaceCanvasLintResult {
  ok: boolean;
  totalWarnings: number;
  views: ViewCanvasLintResult[];
  warnings: DiagnosticItem[];
}

function compareAscii(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function rectsOverlap(a: Rect, b: Rect, pad = 0): boolean {
  return (
    a.x < b.x + b.width + pad &&
    a.x + a.width + pad > b.x &&
    a.y < b.y + b.height + pad &&
    a.y + a.height + pad > b.y
  );
}

/**
 * 判断正交（或一般）线段 p1 -> p2 是否穿透矩形内部（排除刚好擦边的情况）
 */
function segmentPenetratesRectInterior(p1: Point, p2: Point, rect: Rect): boolean {
  const eps = 1.5;
  const rx1 = rect.x + eps;
  const ry1 = rect.y + eps;
  const rx2 = rect.x + rect.width - eps;
  const ry2 = rect.y + rect.height - eps;
  if (rx2 <= rx1 || ry2 <= ry1) return false;

  // 水平段
  if (Math.abs(p1.y - p2.y) < 0.5) {
    const minX = Math.min(p1.x, p2.x);
    const maxX = Math.max(p1.x, p2.x);
    return p1.y > ry1 && p1.y < ry2 && maxX > rx1 && minX < rx2;
  }
  // 垂直段
  if (Math.abs(p1.x - p2.x) < 0.5) {
    const minY = Math.min(p1.y, p2.y);
    const maxY = Math.max(p1.y, p2.y);
    return p1.x > rx1 && p1.x < rx2 && maxY > ry1 && minY < ry2;
  }

  // 斜线段 Liang-Barsky 裁剪检测
  const dx = p2.x - p1.x;
  const dy = p2.y - p1.y;
  let t0 = 0;
  let t1 = 1;
  const checks: Array<[number, number]> = [
    [-dx, p1.x - rx1],
    [dx, rx2 - p1.x],
    [-dy, p1.y - ry1],
    [dy, ry2 - p1.y],
  ];
  for (const [p, q] of checks) {
    if (Math.abs(p) < 1e-6) {
      if (q < 0) return false;
    } else {
      const r = q / p;
      if (p < 0) {
        if (r > t1) return false;
        if (r > t0) t0 = r;
      } else {
        if (r < t0) return false;
        if (r < t1) t1 = r;
      }
    }
  }
  return t0 < t1;
}

/**
 * East Asian Width 近似：Unicode 全角 / 宽字符（CJK、假名、谚文、全角标点、emoji）
 * 按 2 个半角宽度计，其余按 1。仅用于渲染前标签包围盒估算，不依赖 ICU。
 */
const WIDE_CODE_POINT_RANGES: ReadonlyArray<readonly [number, number]> = [
  [0x1100, 0x115f],
  [0x2e80, 0x303e],
  [0x3041, 0x33ff],
  [0x3400, 0x4dbf],
  [0x4e00, 0x9fff],
  [0xa000, 0xa4cf],
  [0xa960, 0xa97f],
  [0xac00, 0xd7a3],
  [0xf900, 0xfaff],
  [0xfe10, 0xfe19],
  [0xfe30, 0xfe6f],
  [0xff00, 0xff60],
  [0xffe0, 0xffe6],
  [0x1f300, 0x1faff],
  [0x20000, 0x3fffd],
];

function isWideCodePoint(codePoint: number): boolean {
  for (const [start, end] of WIDE_CODE_POINT_RANGES) {
    if (codePoint >= start && codePoint <= end) return true;
  }
  return false;
}

/** 纯函数：按 East Asian Width 近似估算文本显示宽度（半角单位）。 */
export function estimateTextDisplayWidth(text: string): number {
  let width = 0;
  for (const char of text) {
    const codePoint = char.codePointAt(0);
    if (codePoint === undefined) continue;
    width += isWideCodePoint(codePoint) ? 2 : 1;
  }
  return width;
}

function estimateLabelRect(labelPoint: Point, text: string): Rect {
  const charCount = Math.max(2, Math.min(36, estimateTextDisplayWidth(text)));
  const width = Math.round(charCount * 6.8 + 14);
  const height = 20;
  return {
    x: labelPoint.x - width / 2,
    y: labelPoint.y - height / 2,
    width,
    height,
  };
}

/**
 * 对单个视图执行渲染前可读性检查：
 * - W_CANVAS_NODE_OVERLAP：可见卡片重叠或间距不足
 * - W_CANVAS_EDGE_CROSSES_CARD：路由边（含手工 waypoints）穿透无关第三方卡片
 * - W_CANVAS_LABEL_OVERLAP：边标签互相遮挡或压在卡片内部
 * - W_CANVAS_NODE_OUTLIER：极端坐标越界或严重离群节点
 */
export function lintViewCanvas(
  model: SemanticModel,
  view: ViewDocument,
  options: CanvasLintOptions = {},
): ViewCanvasLintResult {
  const lod: LodLevel =
    options.lod ??
    (view.displayMode !== undefined
      ? resolveViewLayoutLod(view)
      : view.kind === 'er'
        ? 'detail'
        : 'standard');
  const relatedMemberIds = collectViewRelatedMemberIds(model, view);
  const minNodeGap = options.minNodeGap ?? 12;
  const outlierDistance = options.outlierDistance ?? 4500;
  const filePath = `views/${view.id}.view.yaml`;

  const warnings: DiagnosticItem[] = [];
  const proj = projectView(model, view);
  const routerOptions = options.routerOptions ?? DEFAULT_ROUTER_OPTIONS;
  const routed = routeViewEdges(
    model,
    view,
    proj.edges,
    lod,
    routerOptions,
    proj.visibleNodeIds,
  );

  // 1. 构建全部可见卡片的精确包围盒（排除 domain 分组标签以防误报，并统一遵守 node.lodOverride）
  const cardRects = new Map<string, Rect>();
  const orderedNodeIds = [...proj.visibleNodeIds].sort(compareAscii);
  for (const nid of orderedNodeIds) {
    const ent = model.entities[nid];
    const np = view.nodes[nid];
    if (ent === undefined || np === undefined || ent.kind === 'domain') continue;
    const effLod = resolveEffectiveLod(lod, np.lodOverride);
    const measured = measureCardBounds(
      ent,
      np.x,
      np.y,
      effLod,
      np.collapsed ?? false,
      relatedMemberIds,
    );
    cardRects.set(nid, {
      x: np.x,
      y: np.y,
      width: np.width ?? measured.width,
      height: np.height ?? measured.height,
    });
  }

  const rectEntries = Array.from(cardRects.entries());

  // 2. 检测节点卡片重叠 / 过近（W_CANVAS_NODE_OVERLAP）
  let overlapCount = 0;
  for (let i = 0; i < rectEntries.length; i += 1) {
    const aEntry = rectEntries[i];
    if (aEntry === undefined) continue;
    const [idA, rectA] = aEntry;
    for (let j = i + 1; j < rectEntries.length; j += 1) {
      const bEntry = rectEntries[j];
      if (bEntry === undefined) continue;
      const [idB, rectB] = bEntry;
      if (rectsOverlap(rectA, rectB, minNodeGap)) {
        overlapCount += 1;
        const isDirectOverlap = rectsOverlap(rectA, rectB, 0);
        warnings.push({
          code: 'W_CANVAS_NODE_OVERLAP',
          severity: 'warning',
          message: isDirectOverlap
            ? `视图 "${view.id}" 中节点 "${idA}" 与 "${idB}" 卡片重叠（建议运行 arch layout 自动排布）`
            : `视图 "${view.id}" 中节点 "${idA}" 与 "${idB}" 间距不足 ${minNodeGap}px`,
          filePath,
          targetId: idA,
        });
      }
    }
  }

  // 3. 检测路由边穿透无关卡片（W_CANVAS_EDGE_CROSSES_CARD）并统计总拐点数与路径总长度
  let cardPenetrationCount = 0;
  let totalBends = 0;
  let totalEdgeLength = 0;
  const labelBoxes: Array<{ edgeId: string; text: string; rect: Rect }> = [];

  for (const edge of proj.edges) {
    if (edge.hidden) continue;
    const path = routed.paths[edge.id];
    if (path === undefined) continue;

    if (path.points.length > 2) {
      totalBends += path.points.length - 2;
    }
    const penetratedCards = new Set<string>();
    for (let i = 0; i < path.points.length - 1; i += 1) {
      const p1 = path.points[i];
      const p2 = path.points[i + 1];
      if (p1 === undefined || p2 === undefined) continue;
      totalEdgeLength += Math.hypot(p2.x - p1.x, p2.y - p1.y);
      for (const [nid, rect] of rectEntries) {
        if (nid === edge.sourceEntityId || nid === edge.targetEntityId) continue;
        if (penetratedCards.has(nid)) continue;
        if (segmentPenetratesRectInterior(p1, p2, rect)) {
          penetratedCards.add(nid);
          cardPenetrationCount += 1;
          warnings.push({
            code: 'W_CANVAS_EDGE_CROSSES_CARD',
            severity: 'warning',
            message: `视图 "${view.id}" 中边 "${edge.id}" 穿透了卡片 "${nid}"（可运行 arch layout 或调整该边 waypoints）`,
            filePath,
            targetId: edge.id,
          });
        }
      }
    }

    const labelText =
      edge.badgeText !== '' ? edge.badgeText : edge.protocols.join('/');
    if (labelText !== '') {
      labelBoxes.push({
        edgeId: edge.id,
        text: labelText,
        rect: estimateLabelRect(path.labelPoint, labelText),
      });
    }
  }

  // 4. 检测边标签互相重叠或压在卡片上（W_CANVAS_LABEL_OVERLAP）
  let labelCollisionCount = 0;
  for (let i = 0; i < labelBoxes.length; i += 1) {
    const la = labelBoxes[i];
    if (la === undefined) continue;

    for (let j = i + 1; j < labelBoxes.length; j += 1) {
      const lb = labelBoxes[j];
      if (lb === undefined) continue;
      if (rectsOverlap(la.rect, lb.rect, 2)) {
        labelCollisionCount += 1;
        warnings.push({
          code: 'W_CANVAS_LABEL_OVERLAP',
          severity: 'warning',
          message: `视图 "${view.id}" 中边 "${la.edgeId}" 与 "${lb.edgeId}" 的标签发生重叠（可调整 labelRatio 或增加节点间距）`,
          filePath,
          targetId: la.edgeId,
        });
      }
    }

    for (const [nid, cardRect] of rectEntries) {
      if (rectsOverlap(la.rect, cardRect, -2)) {
        labelCollisionCount += 1;
        warnings.push({
          code: 'W_CANVAS_LABEL_OVERLAP',
          severity: 'warning',
          message: `视图 "${view.id}" 中边 "${la.edgeId}" 的标签压在了节点卡片 "${nid}" 上`,
          filePath,
          targetId: la.edgeId,
        });
        break;
      }
    }
  }

  // 5. 检测极端坐标越界或严重离群节点（W_CANVAS_NODE_OUTLIER）
  let outlierCount = 0;
  if (rectEntries.length >= 2) {
    const xs = rectEntries.map(([, r]) => r.x + r.width / 2).sort((a, b) => a - b);
    const ys = rectEntries.map(([, r]) => r.y + r.height / 2).sort((a, b) => a - b);
    const medX = xs[Math.floor(xs.length / 2)] ?? 0;
    const medY = ys[Math.floor(ys.length / 2)] ?? 0;

    for (const [nid, r] of rectEntries) {
      const cx = r.x + r.width / 2;
      const cy = r.y + r.height / 2;
      const dist = Math.hypot(cx - medX, cy - medY);
      if (r.x < -2000 || r.y < -2000 || dist > outlierDistance) {
        outlierCount += 1;
        warnings.push({
          code: 'W_CANVAS_NODE_OUTLIER',
          severity: 'warning',
          message: `视图 "${view.id}" 中节点 "${nid}" 坐标 (${Math.round(r.x)}, ${Math.round(r.y)}) 严重越界或离群`,
          filePath,
          targetId: nid,
        });
      }
    }
  }

  return {
    viewId: view.id,
    viewName: view.name,
    lod,
    nodeCount: rectEntries.length,
    edgeCount: proj.edges.filter((e) => !e.hidden).length,
    crossingCount: routed.crossings.length,
    overlapCount,
    cardPenetrationCount,
    labelCollisionCount,
    outlierCount,
    totalBends,
    totalEdgeLength: Math.round(totalEdgeLength),
    warnings,
  };
}

/**
 * 批量检查工作区全部视图（或指定视图）的渲染前画布可读性
 */
export function lintWorkspaceCanvas(
  workspace: WorkspaceState,
  options: CanvasLintOptions & { viewId?: string } = {},
): WorkspaceCanvasLintResult {
  const viewIds =
    options.viewId !== undefined
      ? workspace.views[options.viewId] !== undefined
        ? [options.viewId]
        : []
      : Object.keys(workspace.views).sort(compareAscii);

  const views: ViewCanvasLintResult[] = [];
  const allWarnings: DiagnosticItem[] = [];

  for (const vid of viewIds) {
    const view = workspace.views[vid];
    if (view === undefined) continue;
    const res = lintViewCanvas(workspace.model, view, options);
    views.push(res);
    allWarnings.push(...res.warnings);
  }

  return {
    ok: allWarnings.length === 0,
    totalWarnings: allWarnings.length,
    views,
    warnings: allWarnings,
  };
}
