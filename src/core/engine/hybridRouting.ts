import type { Point, Rect } from '../schema/types';

const EPS = 0.05;

export interface SnapGuideLine {
  axis: 'x' | 'y';
  coord: number;
  start: number;
  end: number;
}

export interface SnapResult {
  x: number;
  y: number;
  guides: SnapGuideLine[];
}

function roundInt(v: number): number {
  const r = Math.round(v);
  return r === 0 ? 0 : r;
}

/**
 * 合并连续重合点与共线点，并取整坐标
 */
export function normalizeOrthogonalPoints(raw: Point[]): Point[] {
  const deduped: Point[] = [];
  for (const p of raw) {
    const pt: Point = { x: roundInt(p.x), y: roundInt(p.y) };
    const prev = deduped[deduped.length - 1];
    if (
      prev === undefined ||
      Math.abs(prev.x - pt.x) > EPS ||
      Math.abs(prev.y - pt.y) > EPS
    ) {
      deduped.push(pt);
    }
  }
  if (deduped.length <= 2) return deduped;

  const out: Point[] = [];
  for (const pt of deduped) {
    while (out.length >= 2) {
      const a = out[out.length - 2];
      const b = out[out.length - 1];
      if (a === undefined || b === undefined) break;
      const sameX = Math.abs(a.x - b.x) < EPS && Math.abs(b.x - pt.x) < EPS;
      const sameY = Math.abs(a.y - b.y) < EPS && Math.abs(b.y - pt.y) < EPS;
      if (sameX || sameY) {
        out.pop();
      } else {
        break;
      }
    }
    out.push(pt);
  }
  return out;
}

export type PortCardinalSide = 'top' | 'right' | 'bottom' | 'left';

export interface ManualPolylinePortHints {
  sourceSide?: PortCardinalSide;
  targetSide?: PortCardinalSide;
  stubLength?: number;
}

function offsetAlongSide(port: Point, side: PortCardinalSide, dist: number): Point {
  switch (side) {
    case 'left':
      return { x: port.x - dist, y: port.y };
    case 'right':
      return { x: port.x + dist, y: port.y };
    case 'top':
      return { x: port.x, y: port.y - dist };
    case 'bottom':
      return { x: port.x, y: port.y + dist };
  }
}

function clampStubForWaypoint(
  port: Point,
  side: PortCardinalSide,
  wp: Point,
  desiredStub: number,
): number {
  let outwardDelta: number;
  switch (side) {
    case 'left':
      outwardDelta = port.x - wp.x;
      break;
    case 'right':
      outwardDelta = wp.x - port.x;
      break;
    case 'top':
      outwardDelta = port.y - wp.y;
      break;
    case 'bottom':
      outwardDelta = wp.y - port.y;
      break;
  }
  if (outwardDelta > 1 && outwardDelta < desiredStub) {
    return Math.max(8, Math.round(outwardDelta));
  }
  return desiredStub;
}

/**
 * 构建严格正交且精确经过用户手动 waypoints 的完整折线；
 * 若提供起止端口法线方向（sourceSide / targetSide），强制首尾线段严格垂直于卡片边进出端口，
 * 杜绝节点微移后连线贴边滑入导致箭头横向偏转或被卡片遮挡。
 */
export function buildManualOrthogonalPolyline(
  sourcePort: Point,
  targetPort: Point,
  waypoints: Point[],
  hints?: ManualPolylinePortHints,
): Point[] {
  if (waypoints.length === 0) {
    return normalizeOrthogonalPoints([sourcePort, targetPort]);
  }

  const baseStub = Math.max(8, Math.round(hints?.stubLength ?? 16));
  const sourceSide = hints?.sourceSide;
  const targetSide = hints?.targetSide;
  const firstWp = waypoints[0];
  const lastWp = waypoints[waypoints.length - 1];

  const raw: Point[] = [sourcePort];

  if (sourceSide !== undefined && firstWp !== undefined) {
    const effSrcStub = clampStubForWaypoint(sourcePort, sourceSide, firstWp, baseStub);
    const srcStub = offsetAlongSide(sourcePort, sourceSide, effSrcStub);
    raw.push(srcStub);
    if (Math.abs(srcStub.x - firstWp.x) > EPS && Math.abs(srcStub.y - firstWp.y) > EPS) {
      const exitHorizontal = sourceSide === 'left' || sourceSide === 'right';
      if (exitHorizontal) {
        raw.push({ x: srcStub.x, y: firstWp.y });
      } else {
        raw.push({ x: firstWp.x, y: srcStub.y });
      }
    }
  } else if (firstWp !== undefined) {
    if (Math.abs(sourcePort.x - firstWp.x) > EPS && Math.abs(sourcePort.y - firstWp.y) > EPS) {
      const secondWp = waypoints[1];
      const firstSegVertical =
        secondWp !== undefined && Math.abs(firstWp.x - secondWp.x) < EPS;
      if (firstSegVertical) {
        raw.push({ x: firstWp.x, y: sourcePort.y });
      } else {
        raw.push({ x: sourcePort.x, y: firstWp.y });
      }
    }
  }

  for (let i = 0; i < waypoints.length; i += 1) {
    const wp = waypoints[i];
    if (wp === undefined) continue;
    const prev = raw[raw.length - 1];
    if (
      prev !== undefined &&
      Math.abs(prev.x - wp.x) > EPS &&
      Math.abs(prev.y - wp.y) > EPS
    ) {
      raw.push({ x: wp.x, y: prev.y });
    }
    raw.push(wp);
  }

  const last = raw[raw.length - 1];
  if (targetSide !== undefined && last !== undefined && lastWp !== undefined) {
    const effTgtStub = clampStubForWaypoint(targetPort, targetSide, lastWp, baseStub);
    const tgtStub = offsetAlongSide(targetPort, targetSide, effTgtStub);
    if (Math.abs(last.x - tgtStub.x) > EPS && Math.abs(last.y - tgtStub.y) > EPS) {
      const entryHorizontal = targetSide === 'left' || targetSide === 'right';
      if (entryHorizontal) {
        raw.push({ x: tgtStub.x, y: last.y });
      } else {
        raw.push({ x: last.x, y: tgtStub.y });
      }
    }
    raw.push(tgtStub);
  } else if (
    last !== undefined &&
    Math.abs(last.x - targetPort.x) > EPS &&
    Math.abs(last.y - targetPort.y) > EPS
  ) {
    const prevLast = raw[raw.length - 2];
    const lastSegHorizontal =
      prevLast !== undefined && Math.abs(prevLast.y - last.y) < EPS;
    if (lastSegHorizontal) {
      raw.push({ x: targetPort.x, y: last.y });
    } else {
      raw.push({ x: last.x, y: targetPort.y });
    }
  }
  raw.push(targetPort);

  return normalizeOrthogonalPoints(raw);
}

export interface SegmentDragComputation {
  previewPoints: Point[];
  waypoints: Point[];
}

/**
 * 手动拖拽正交边段（Segment Dragging）：
 * - 水平段仅允许垂直方向（deltaY）平移，垂直段仅允许水平方向（deltaX）平移
 * - 始终保持首尾端口锚定在卡片边缘且全路径严格正交
 * - 返回预览折线与待持久化的内部 waypoints（整数坐标）
 */
export function computeDraggedSegmentWaypoints(
  points: Point[],
  segIndex: number,
  deltaX: number,
  deltaY: number,
  snapStep = 1,
): SegmentDragComputation {
  if (points.length < 2 || segIndex < 0 || segIndex >= points.length - 1) {
    return {
      previewPoints: points,
      waypoints: points.length > 2 ? points.slice(1, -1) : [],
    };
  }

  const a = points[segIndex];
  const b = points[segIndex + 1];
  if (a === undefined || b === undefined) {
    return {
      previewPoints: points,
      waypoints: points.length > 2 ? points.slice(1, -1) : [],
    };
  }

  const isHorizontal = Math.abs(a.y - b.y) < EPS;
  const isVertical = Math.abs(a.x - b.x) < EPS;
  if (!isHorizontal && !isVertical) {
    return {
      previewPoints: points,
      waypoints: points.length > 2 ? points.slice(1, -1) : [],
    };
  }

  const snap = (val: number): number =>
    snapStep > 1 ? Math.round(val / snapStep) * snapStep : roundInt(val);

  const nextPts: Point[] = points.map((p) => ({ x: p.x, y: p.y }));
  const lastIdx = nextPts.length - 1;

  if (isHorizontal) {
    const targetY = snap(a.y + deltaY);
    if (segIndex === 0 && segIndex + 1 === lastIdx) {
      // 单段直连边：在起止端口之间生成标准 Z/U 型正交折线
      const stubOffset = Math.min(24, Math.max(12, Math.abs(b.x - a.x) / 4));
      const dir = b.x >= a.x ? 1 : -1;
      const x1 = roundInt(a.x + dir * stubOffset);
      const x2 = roundInt(b.x - dir * stubOffset);
      const resultPts = normalizeOrthogonalPoints([
        a,
        { x: x1, y: a.y },
        { x: x1, y: targetY },
        { x: x2, y: targetY },
        { x: x2, y: b.y },
        b,
      ]);
      return {
        previewPoints: resultPts,
        waypoints: resultPts.length > 2 ? resultPts.slice(1, -1) : [],
      };
    }

    if (segIndex === 0) {
      // 贴近起点端口的水平段：保留起点 Stub，插入垂直转折
      const stubX = roundInt(a.x + (b.x >= a.x ? 16 : -16));
      const head: Point[] = [a, { x: stubX, y: a.y }, { x: stubX, y: targetY }];
      const tail = nextPts.slice(1);
      if (tail[0] !== undefined) tail[0] = { x: tail[0].x, y: targetY };
      const resultPts = normalizeOrthogonalPoints([...head, ...tail]);
      return {
        previewPoints: resultPts,
        waypoints: resultPts.length > 2 ? resultPts.slice(1, -1) : [],
      };
    }

    if (segIndex + 1 === lastIdx) {
      // 贴近终点端口的水平段：保留终点 Stub
      const stubX = roundInt(b.x + (a.x >= b.x ? 16 : -16));
      const head = nextPts.slice(0, lastIdx);
      const prevEnd = head[head.length - 1];
      if (prevEnd !== undefined) head[head.length - 1] = { x: prevEnd.x, y: targetY };
      const resultPts = normalizeOrthogonalPoints([
        ...head,
        { x: stubX, y: targetY },
        { x: stubX, y: b.y },
        b,
      ]);
      return {
        previewPoints: resultPts,
        waypoints: resultPts.length > 2 ? resultPts.slice(1, -1) : [],
      };
    }

    // 常规内部水平段：直接平移两端点 Y
    nextPts[segIndex] = { x: a.x, y: targetY };
    nextPts[segIndex + 1] = { x: b.x, y: targetY };
  } else {
    const targetX = snap(a.x + deltaX);
    if (segIndex === 0 && segIndex + 1 === lastIdx) {
      const stubOffset = Math.min(24, Math.max(12, Math.abs(b.y - a.y) / 4));
      const dir = b.y >= a.y ? 1 : -1;
      const y1 = roundInt(a.y + dir * stubOffset);
      const y2 = roundInt(b.y - dir * stubOffset);
      const resultPts = normalizeOrthogonalPoints([
        a,
        { x: a.x, y: y1 },
        { x: targetX, y: y1 },
        { x: targetX, y: y2 },
        { x: b.x, y: y2 },
        b,
      ]);
      return {
        previewPoints: resultPts,
        waypoints: resultPts.length > 2 ? resultPts.slice(1, -1) : [],
      };
    }

    if (segIndex === 0) {
      const stubY = roundInt(a.y + (b.y >= a.y ? 16 : -16));
      const head: Point[] = [a, { x: a.x, y: stubY }, { x: targetX, y: stubY }];
      const tail = nextPts.slice(1);
      if (tail[0] !== undefined) tail[0] = { x: targetX, y: tail[0].y };
      const resultPts = normalizeOrthogonalPoints([...head, ...tail]);
      return {
        previewPoints: resultPts,
        waypoints: resultPts.length > 2 ? resultPts.slice(1, -1) : [],
      };
    }

    if (segIndex + 1 === lastIdx) {
      const stubY = roundInt(b.y + (a.y >= b.y ? 16 : -16));
      const head = nextPts.slice(0, lastIdx);
      const prevEnd = head[head.length - 1];
      if (prevEnd !== undefined) head[head.length - 1] = { x: targetX, y: prevEnd.y };
      const resultPts = normalizeOrthogonalPoints([
        ...head,
        { x: targetX, y: stubY },
        { x: b.x, y: stubY },
        b,
      ]);
      return {
        previewPoints: resultPts,
        waypoints: resultPts.length > 2 ? resultPts.slice(1, -1) : [],
      };
    }

    // 常规内部垂直段：直接平移两端点 X
    nextPts[segIndex] = { x: targetX, y: a.y };
    nextPts[segIndex + 1] = { x: targetX, y: b.y };
  }

  const simplified = normalizeOrthogonalPoints(nextPts);
  return {
    previewPoints: simplified,
    waypoints: simplified.length > 2 ? simplified.slice(1, -1) : [],
  };
}

/**
 * Shift + Drag 网格轴向锁定（沿主移动轴锁定并按 gridSize 吸附）
 */
export function applyAxisGridLock(
  originX: number,
  originY: number,
  dx: number,
  dy: number,
  gridSize: number,
): Point {
  const step = Math.max(1, gridSize);
  if (Math.abs(dx) >= Math.abs(dy)) {
    return {
      x: Math.round((originX + dx) / step) * step,
      y: originY,
    };
  }
  return {
    x: originX,
    y: Math.round((originY + dy) / step) * step,
  };
}

/**
 * 智能磁吸对齐辅助线（Snap Guides）：
 * 检测拖拽卡片的左/中/右与上/中/下边缘与其他可见节点的对齐关系
 */
export function computeSnapGuides(
  rawX: number,
  rawY: number,
  dragWidth: number,
  dragHeight: number,
  otherRects: Rect[],
  threshold = 6,
): SnapResult {
  let snappedX = rawX;
  let snappedY = rawY;
  let bestDx = threshold + 1;
  let bestDy = threshold + 1;
  let xGuide: SnapGuideLine | null = null;
  let yGuide: SnapGuideLine | null = null;

  const dragXAnchors = [
    { val: rawX, offset: 0 },
    { val: rawX + dragWidth / 2, offset: dragWidth / 2 },
    { val: rawX + dragWidth, offset: dragWidth },
  ];
  const dragYAnchors = [
    { val: rawY, offset: 0 },
    { val: rawY + dragHeight / 2, offset: dragHeight / 2 },
    { val: rawY + dragHeight, offset: dragHeight },
  ];

  for (const other of otherRects) {
    const otherX = [other.x, other.x + other.width / 2, other.x + other.width];
    const otherY = [other.y, other.y + other.height / 2, other.y + other.height];

    for (const da of dragXAnchors) {
      for (const ox of otherX) {
        const dist = Math.abs(da.val - ox);
        if (dist <= threshold && dist < bestDx) {
          bestDx = dist;
          snappedX = ox - da.offset;
          xGuide = {
            axis: 'x',
            coord: ox,
            start: Math.min(rawY, other.y) - 24,
            end: Math.max(rawY + dragHeight, other.y + other.height) + 24,
          };
        }
      }
    }

    for (const da of dragYAnchors) {
      for (const oy of otherY) {
        const dist = Math.abs(da.val - oy);
        if (dist <= threshold && dist < bestDy) {
          bestDy = dist;
          snappedY = oy - da.offset;
          yGuide = {
            axis: 'y',
            coord: oy,
            start: Math.min(rawX, other.x) - 24,
            end: Math.max(rawX + dragWidth, other.x + other.width) + 24,
          };
        }
      }
    }
  }

  const guides: SnapGuideLine[] = [];
  if (xGuide !== null) guides.push(xGuide);
  if (yGuide !== null) guides.push(yGuide);

  return { x: snappedX, y: snappedY, guides };
}
