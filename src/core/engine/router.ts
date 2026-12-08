import { DEFAULT_ROUTER_OPTIONS } from '../schema/constants';
import { buildManualOrthogonalPolyline } from './hybridRouting';
import {
  collectViewRelatedMemberIds,
  ER_CARD_FOOTER_HEIGHT,
  ER_CARD_HEADER_HEIGHT,
  ER_CARD_ROW_HEIGHT,
  getMemberAnchorY,
  getVisibleTableColumns,
  measureCardBounds,
  resolveEffectiveLod,
  resolveViewLayoutLod,
  resolveViewLod,
} from './utils/cardMetrics';
import { compareAscii } from './utils/common';
import type {
  AnchorSide,
  BundledTrunkSegment,
  LodLevel,
  Point,
  Rect,
  RenderedEdge,
  RoutedEdgePath,
  RouterOptions,
  RoutingResult,
  SegmentCrossing,
  SemanticModel,
  ViewDocument,
} from '../schema/types';

export {
  collectViewRelatedMemberIds,
  ER_CARD_FOOTER_HEIGHT,
  ER_CARD_HEADER_HEIGHT,
  ER_CARD_ROW_HEIGHT,
  getMemberAnchorY,
  getVisibleTableColumns,
  measureCardBounds,
  resolveEffectiveLod,
  resolveViewLayoutLod,
  resolveViewLod,
};

type CardinalSide = 'top' | 'right' | 'bottom' | 'left';

// ----------------------------------------------------------------------------
// Binary Min-Heap (Zero-Allocation Parallel Typed/Number Arrays)
// ----------------------------------------------------------------------------

class MinHeap {
  private readonly states: number[] = [];
  private readonly priorities: number[] = [];
  private count = 0;

  public get size(): number {
    return this.count;
  }

  public clear(): void {
    this.count = 0;
  }

  public push(state: number, priority: number): void {
    let idx = this.count;
    this.count += 1;
    this.states[idx] = state;
    this.priorities[idx] = priority;

    while (idx > 0) {
      const parent = (idx - 1) >> 1;
      const parentPrio = this.priorities[parent] ?? Number.POSITIVE_INFINITY;
      if (parentPrio <= priority) break;
      this.states[idx] = this.states[parent] ?? 0;
      this.priorities[idx] = parentPrio;
      idx = parent;
    }
    this.states[idx] = state;
    this.priorities[idx] = priority;
  }

  public pop(): number {
    if (this.count === 0) return -1;
    const topState = this.states[0] ?? -1;
    this.count -= 1;
    if (this.count > 0) {
      const lastState = this.states[this.count] ?? 0;
      const lastPrio = this.priorities[this.count] ?? 0;
      let idx = 0;
      const half = this.count >> 1;
      while (idx < half) {
        let child = (idx << 1) + 1;
        let childPrio = this.priorities[child] ?? Number.POSITIVE_INFINITY;
        const right = child + 1;
        if (right < this.count) {
          const rightPrio = this.priorities[right] ?? Number.POSITIVE_INFINITY;
          if (rightPrio < childPrio) {
            child = right;
            childPrio = rightPrio;
          }
        }
        if (lastPrio <= childPrio) break;
        this.states[idx] = this.states[child] ?? 0;
        this.priorities[idx] = childPrio;
        idx = child;
      }
      this.states[idx] = lastState;
      this.priorities[idx] = lastPrio;
    }
    return topState;
  }
}

// ----------------------------------------------------------------------------
// Port Allocation & Stub Geometry
// ----------------------------------------------------------------------------

interface EdgePortAssignment {
  edge: RenderedEdge;
  sourceSide: CardinalSide;
  targetSide: CardinalSide;
  sourcePort: Point;
  targetPort: Point;
  sourceStub: Point;
  targetStub: Point;
}

interface PortSlotRequest {
  edgeId: string;
  isSource: boolean;
  sortKey: number;
  fixedCoord: number | null;
}

function chooseAutoSides(
  srcRect: Rect,
  tgtRect: Rect,
  isErHorizontalBias: boolean,
): { sourceSide: CardinalSide; targetSide: CardinalSide } {
  const srcCx = srcRect.x + srcRect.width / 2;
  const srcCy = srcRect.y + srcRect.height / 2;
  const tgtCx = tgtRect.x + tgtRect.width / 2;
  const tgtCy = tgtRect.y + tgtRect.height / 2;
  const dx = tgtCx - srcCx;
  const dy = tgtCy - srcCy;

  if (isErHorizontalBias) {
    if (dx >= 0) {
      return { sourceSide: 'right', targetSide: 'left' };
    }
    return { sourceSide: 'left', targetSide: 'right' };
  }

  if (Math.abs(dx) >= Math.abs(dy)) {
    return dx >= 0
      ? { sourceSide: 'right', targetSide: 'left' }
      : { sourceSide: 'left', targetSide: 'right' };
  }
  return dy >= 0
    ? { sourceSide: 'bottom', targetSide: 'top' }
    : { sourceSide: 'top', targetSide: 'bottom' };
}

function resolveAnchorSide(
  preferred: AnchorSide | undefined,
  fallback: CardinalSide,
): CardinalSide {
  if (
    preferred === 'top' ||
    preferred === 'right' ||
    preferred === 'bottom' ||
    preferred === 'left'
  ) {
    return preferred;
  }
  return fallback;
}

function makePortPoint(rect: Rect, side: CardinalSide, alongCoord: number): Point {
  switch (side) {
    case 'left':
      return { x: rect.x, y: alongCoord };
    case 'right':
      return { x: rect.x + rect.width, y: alongCoord };
    case 'top':
      return { x: alongCoord, y: rect.y };
    case 'bottom':
      return { x: alongCoord, y: rect.y + rect.height };
  }
}

function makeStubPoint(port: Point, side: CardinalSide, stubLength: number): Point {
  switch (side) {
    case 'left':
      return { x: port.x - stubLength, y: port.y };
    case 'right':
      return { x: port.x + stubLength, y: port.y };
    case 'top':
      return { x: port.x, y: port.y - stubLength };
    case 'bottom':
      return { x: port.x, y: port.y + stubLength };
  }
}

/**
 * 面对面端口净距自适应夹紧 Stub 长度：
 * 当上下/左右两张卡片间距小于 2 * stubLength 时，防止 sourceStub 越过 targetStub 形成折返 S 弯。
 */
function computeEffectiveStubLength(
  sourcePort: Point,
  sourceSide: CardinalSide,
  targetPort: Point,
  targetSide: CardinalSide,
  baseStub: number,
): number {
  let facingGap = Number.POSITIVE_INFINITY;
  if (sourceSide === 'bottom' && targetSide === 'top' && targetPort.y > sourcePort.y) {
    facingGap = targetPort.y - sourcePort.y;
  } else if (sourceSide === 'top' && targetSide === 'bottom' && sourcePort.y > targetPort.y) {
    facingGap = sourcePort.y - targetPort.y;
  } else if (sourceSide === 'right' && targetSide === 'left' && targetPort.x > sourcePort.x) {
    facingGap = targetPort.x - sourcePort.x;
  } else if (sourceSide === 'left' && targetSide === 'right' && sourcePort.x > targetPort.x) {
    facingGap = sourcePort.x - targetPort.x;
  }
  if (!Number.isFinite(facingGap)) return baseStub;
  if (facingGap >= baseStub * 2) return baseStub;
  return Math.max(4, Math.floor(facingGap * 0.42));
}

// ----------------------------------------------------------------------------
// Sparse Visibility Grid Construction & Precomputed Obstacle Maps
// ----------------------------------------------------------------------------

function dedupeSortedCoords(values: number[], tolerance = 0.5): number[] {
  if (values.length === 0) return [];
  const sorted = [...values].sort((a, b) => a - b);
  const out: number[] = [];
  for (const v of sorted) {
    const prev = out[out.length - 1];
    if (prev === undefined || Math.abs(v - prev) > tolerance) {
      out.push(Math.round(v * 100) / 100);
    }
  }
  return out;
}

function findNearestIndex(sortedCoords: number[], target: number): number {
  let lo = 0;
  let hi = sortedCoords.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    const mv = sortedCoords[mid] ?? 0;
    if (mv < target) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  if (lo > 0) {
    const curr = sortedCoords[lo] ?? 0;
    const prev = sortedCoords[lo - 1] ?? 0;
    if (Math.abs(prev - target) < Math.abs(curr - target)) {
      return lo - 1;
    }
  }
  return lo;
}

const EPS = 0.01;

function segmentPenetratesRect(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  rect: Rect,
): boolean {
  if (Math.abs(y1 - y2) < EPS) {
    // 水平线段
    const y = y1;
    const minX = x1 < x2 ? x1 : x2;
    const maxX = x1 > x2 ? x1 : x2;
    return (
      y > rect.y + EPS &&
      y < rect.y + rect.height - EPS &&
      maxX > rect.x + EPS &&
      minX < rect.x + rect.width - EPS
    );
  }
  // 垂直线段
  const x = x1;
  const minY = y1 < y2 ? y1 : y2;
  const maxY = y1 > y2 ? y1 : y2;
  return (
    x > rect.x + EPS &&
    x < rect.x + rect.width - EPS &&
    maxY > rect.y + EPS &&
    minY < rect.y + rect.height - EPS
  );
}

interface PrecomputedGrid {
  gridX: number[];
  gridY: number[];
  nx: number;
  ny: number;
  /** 水平边 (ix, iy) -> (ix+1, iy) 是否穿透膨胀障碍（1=穿透） */
  hInflated: Uint8Array;
  /** 垂直边 (ix, iy) -> (ix, iy+1) 是否穿透膨胀障碍（1=穿透） */
  vInflated: Uint8Array;
  /** 水平边是否穿透真实卡片包围盒（严格禁穿） */
  hHard: Uint8Array;
  /** 垂直边是否穿透真实卡片包围盒（严格禁穿） */
  vHard: Uint8Array;
}

function buildSparseGrid(
  rawRects: Rect[],
  inflatedRects: Rect[],
  extraPoints: Point[],
  clearance: number,
): PrecomputedGrid {
  const xCoords: number[] = [];
  const yCoords: number[] = [];
  const obsXBounds: number[] = [];
  const obsYBounds: number[] = [];

  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  for (const r of inflatedRects) {
    const left = r.x;
    const right = r.x + r.width;
    const top = r.y;
    const bottom = r.y + r.height;
    xCoords.push(left, right);
    yCoords.push(top, bottom);
    obsXBounds.push(left, right);
    obsYBounds.push(top, bottom);
    if (left < minX) minX = left;
    if (right > maxX) maxX = right;
    if (top < minY) minY = top;
    if (bottom > maxY) maxY = bottom;
  }

  for (const p of extraPoints) {
    xCoords.push(p.x);
    yCoords.push(p.y);
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }

  // 外围安全逃生通道边界（留足顶部/底部跨列长边走廊）
  const outerMargin = Math.max(clearance + 8, 28);
  if (Number.isFinite(minX) && Number.isFinite(maxX)) {
    xCoords.push(minX - outerMargin, maxX + outerMargin);
  }
  if (Number.isFinite(minY) && Number.isFinite(maxY)) {
    yCoords.push(minY - outerMargin, maxY + outerMargin);
  }

  // 相邻障碍边界中点（保证相邻节点走廊存在居中通道）
  const sortedObsX = dedupeSortedCoords(obsXBounds, 1);
  for (let i = 0; i < sortedObsX.length - 1; i += 1) {
    const a = sortedObsX[i];
    const b = sortedObsX[i + 1];
    if (a !== undefined && b !== undefined && b - a > 4) {
      xCoords.push((a + b) / 2);
    }
  }
  const sortedObsY = dedupeSortedCoords(obsYBounds, 1);
  for (let i = 0; i < sortedObsY.length - 1; i += 1) {
    const a = sortedObsY[i];
    const b = sortedObsY[i + 1];
    if (a !== undefined && b !== undefined && b - a > 4) {
      yCoords.push((a + b) / 2);
    }
  }

  const gridX = dedupeSortedCoords(xCoords, 0.5);
  const gridY = dedupeSortedCoords(yCoords, 0.5);
  const nx = gridX.length;
  const ny = gridY.length;

  const hCols = Math.max(0, nx - 1);
  const vRows = Math.max(0, ny - 1);
  const hInflated = new Uint8Array(ny * hCols);
  const vInflated = new Uint8Array(vRows * nx);
  const hHard = new Uint8Array(ny * hCols);
  const vHard = new Uint8Array(vRows * nx);

  const hardRects: Rect[] = rawRects.map((r) => ({
    x: r.x - 1,
    y: r.y - 1,
    width: r.width + 2,
    height: r.height + 2,
  }));

  // 预计算水平网格段阻挡状态
  for (let iy = 0; iy < ny; iy += 1) {
    const y = gridY[iy] ?? 0;
    const rowBase = iy * hCols;
    for (let ix = 0; ix < hCols; ix += 1) {
      const x1 = gridX[ix] ?? 0;
      const x2 = gridX[ix + 1] ?? 0;
      for (let k = 0; k < inflatedRects.length; k += 1) {
        const obs = inflatedRects[k];
        if (obs !== undefined && segmentPenetratesRect(x1, y, x2, y, obs)) {
          hInflated[rowBase + ix] = 1;
          break;
        }
      }
      for (let k = 0; k < hardRects.length; k += 1) {
        const hr = hardRects[k];
        if (hr !== undefined && segmentPenetratesRect(x1, y, x2, y, hr)) {
          hHard[rowBase + ix] = 1;
          break;
        }
      }
    }
  }

  // 预计算垂直网格段阻挡状态
  for (let iy = 0; iy < vRows; iy += 1) {
    const y1 = gridY[iy] ?? 0;
    const y2 = gridY[iy + 1] ?? 0;
    const rowBase = iy * nx;
    for (let ix = 0; ix < nx; ix += 1) {
      const x = gridX[ix] ?? 0;
      for (let k = 0; k < inflatedRects.length; k += 1) {
        const obs = inflatedRects[k];
        if (obs !== undefined && segmentPenetratesRect(x, y1, x, y2, obs)) {
          vInflated[rowBase + ix] = 1;
          break;
        }
      }
      for (let k = 0; k < hardRects.length; k += 1) {
        const hr = hardRects[k];
        if (hr !== undefined && segmentPenetratesRect(x, y1, x, y2, hr)) {
          vHard[rowBase + ix] = 1;
          break;
        }
      }
    }
  }

  return { gridX, gridY, nx, ny, hInflated, vInflated, hHard, vHard };
}

// ----------------------------------------------------------------------------
// A* Orthogonal Search on Sparse Visibility Grid
// ----------------------------------------------------------------------------

interface AStarScratch {
  heap: MinHeap;
  gScore: Float64Array;
  parent: Int32Array;
  visitStamp: Uint32Array;
  closedStamp: Uint32Array;
  stamp: number;
}

function createAStarScratch(totalStates: number): AStarScratch {
  return {
    heap: new MinHeap(),
    gScore: new Float64Array(totalStates),
    parent: new Int32Array(totalStates),
    visitStamp: new Uint32Array(totalStates),
    closedStamp: new Uint32Array(totalStates),
    stamp: 0,
  };
}

interface TrunkCorridorState {
  hTrunk: Uint16Array;
  vTrunk: Uint16Array;
  discount: number;
}

function runAStar(
  grid: PrecomputedGrid,
  scratch: AStarScratch,
  startIx: number,
  startIy: number,
  startDir: 0 | 1, // 0 = H, 1 = V
  goalIx: number,
  goalIy: number,
  goalDir: 0 | 1,
  bendPenalty: number,
  allowSoftInflated: boolean,
  trunk?: TrunkCorridorState,
): Point[] | null {
  const { gridX, gridY, nx, ny, hInflated, vInflated, hHard, vHard } = grid;
  const hCols = nx - 1;
  const goalX = gridX[goalIx] ?? 0;
  const goalY = gridY[goalIy] ?? 0;
  const hWeight = trunk !== undefined ? trunk.discount : 1;

  scratch.stamp += 1;
  const stamp = scratch.stamp;
  const { heap, gScore, parent, visitStamp, closedStamp } = scratch;
  heap.clear();

  const startState = ((startIy * nx + startIx) << 1) | startDir;
  visitStamp[startState] = stamp;
  gScore[startState] = 0;
  parent[startState] = -1;

  const startX = gridX[startIx] ?? 0;
  const startY = gridY[startIy] ?? 0;
  heap.push(startState, (Math.abs(startX - goalX) + Math.abs(startY - goalY)) * hWeight);

  const SOFT_INFLATED_PENALTY = 8000;
  let bestGoalState = -1;
  let bestGoalCost = Number.POSITIVE_INFINITY;

  while (heap.size > 0) {
    const state = heap.pop();
    if (state < 0) break;
    if (closedStamp[state] === stamp) continue;
    closedStamp[state] = stamp;

    const currentG = gScore[state] ?? Number.POSITIVE_INFINITY;
    if (currentG >= bestGoalCost) {
      break;
    }

    const dir: 0 | 1 = (state & 1) === 0 ? 0 : 1;
    const cellIdx = state >> 1;
    const ix = cellIdx % nx;
    const iy = (cellIdx - ix) / nx;

    if (ix === goalIx && iy === goalIy) {
      const finalCost = currentG + (dir === goalDir ? 0 : bendPenalty);
      if (finalCost < bestGoalCost) {
        bestGoalCost = finalCost;
        bestGoalState = state;
      }
      continue;
    }

    const cx = gridX[ix] ?? 0;
    const cy = gridY[iy] ?? 0;

    // 4 个正交邻居：右、左、下、上
    // 1) 右 (ix + 1, iy), moveDir = 0
    if (ix + 1 < nx) {
      const edgeIdx = iy * hCols + ix;
      const hardBlocked = hHard[edgeIdx] === 1;
      const softBlocked = hInflated[edgeIdx] === 1;
      if (!hardBlocked && (!softBlocked || allowSoftInflated)) {
        const nextIx = ix + 1;
        const nextX = gridX[nextIx] ?? cx;
        const rawDist = nextX - cx;
        const dist =
          !softBlocked && trunk !== undefined && (trunk.hTrunk[edgeIdx] ?? 0) > 0
            ? rawDist * trunk.discount
            : rawDist;
        const stepCost =
          dist +
          (dir !== 0 ? bendPenalty : 0) +
          (softBlocked ? SOFT_INFLATED_PENALTY : 0);
        const nextG = currentG + stepCost;
        const nextState = ((iy * nx + nextIx) << 1) | 0;
        if (
          closedStamp[nextState] !== stamp &&
          (visitStamp[nextState] !== stamp || nextG < (gScore[nextState] ?? Number.POSITIVE_INFINITY))
        ) {
          visitStamp[nextState] = stamp;
          gScore[nextState] = nextG;
          parent[nextState] = state;
          const h = (Math.abs(nextX - goalX) + Math.abs(cy - goalY)) * hWeight;
          heap.push(nextState, nextG + h);
        }
      }
    }

    // 2) 左 (ix - 1, iy), moveDir = 0
    if (ix - 1 >= 0) {
      const edgeIdx = iy * hCols + (ix - 1);
      const hardBlocked = hHard[edgeIdx] === 1;
      const softBlocked = hInflated[edgeIdx] === 1;
      if (!hardBlocked && (!softBlocked || allowSoftInflated)) {
        const nextIx = ix - 1;
        const nextX = gridX[nextIx] ?? cx;
        const rawDist = cx - nextX;
        const dist =
          !softBlocked && trunk !== undefined && (trunk.hTrunk[edgeIdx] ?? 0) > 0
            ? rawDist * trunk.discount
            : rawDist;
        const stepCost =
          dist +
          (dir !== 0 ? bendPenalty : 0) +
          (softBlocked ? SOFT_INFLATED_PENALTY : 0);
        const nextG = currentG + stepCost;
        const nextState = ((iy * nx + nextIx) << 1) | 0;
        if (
          closedStamp[nextState] !== stamp &&
          (visitStamp[nextState] !== stamp || nextG < (gScore[nextState] ?? Number.POSITIVE_INFINITY))
        ) {
          visitStamp[nextState] = stamp;
          gScore[nextState] = nextG;
          parent[nextState] = state;
          const h = (Math.abs(nextX - goalX) + Math.abs(cy - goalY)) * hWeight;
          heap.push(nextState, nextG + h);
        }
      }
    }

    // 3) 下 (ix, iy + 1), moveDir = 1
    if (iy + 1 < ny) {
      const edgeIdx = iy * nx + ix;
      const hardBlocked = vHard[edgeIdx] === 1;
      const softBlocked = vInflated[edgeIdx] === 1;
      if (!hardBlocked && (!softBlocked || allowSoftInflated)) {
        const nextIy = iy + 1;
        const nextY = gridY[nextIy] ?? cy;
        const rawDist = nextY - cy;
        const dist =
          !softBlocked && trunk !== undefined && (trunk.vTrunk[edgeIdx] ?? 0) > 0
            ? rawDist * trunk.discount
            : rawDist;
        const stepCost =
          dist +
          (dir !== 1 ? bendPenalty : 0) +
          (softBlocked ? SOFT_INFLATED_PENALTY : 0);
        const nextG = currentG + stepCost;
        const nextState = ((nextIy * nx + ix) << 1) | 1;
        if (
          closedStamp[nextState] !== stamp &&
          (visitStamp[nextState] !== stamp || nextG < (gScore[nextState] ?? Number.POSITIVE_INFINITY))
        ) {
          visitStamp[nextState] = stamp;
          gScore[nextState] = nextG;
          parent[nextState] = state;
          const h = (Math.abs(cx - goalX) + Math.abs(nextY - goalY)) * hWeight;
          heap.push(nextState, nextG + h);
        }
      }
    }

    // 4) 上 (ix, iy - 1), moveDir = 1
    if (iy - 1 >= 0) {
      const edgeIdx = (iy - 1) * nx + ix;
      const hardBlocked = vHard[edgeIdx] === 1;
      const softBlocked = vInflated[edgeIdx] === 1;
      if (!hardBlocked && (!softBlocked || allowSoftInflated)) {
        const nextIy = iy - 1;
        const nextY = gridY[nextIy] ?? cy;
        const rawDist = cy - nextY;
        const dist =
          !softBlocked && trunk !== undefined && (trunk.vTrunk[edgeIdx] ?? 0) > 0
            ? rawDist * trunk.discount
            : rawDist;
        const stepCost =
          dist +
          (dir !== 1 ? bendPenalty : 0) +
          (softBlocked ? SOFT_INFLATED_PENALTY : 0);
        const nextG = currentG + stepCost;
        const nextState = ((nextIy * nx + ix) << 1) | 1;
        if (
          closedStamp[nextState] !== stamp &&
          (visitStamp[nextState] !== stamp || nextG < (gScore[nextState] ?? Number.POSITIVE_INFINITY))
        ) {
          visitStamp[nextState] = stamp;
          gScore[nextState] = nextG;
          parent[nextState] = state;
          const h = (Math.abs(cx - goalX) + Math.abs(nextY - goalY)) * hWeight;
          heap.push(nextState, nextG + h);
        }
      }
    }
  }

  if (bestGoalState < 0) {
    return null;
  }

  const reversed: Point[] = [];
  let cursor = bestGoalState;
  let prevIx = -1;
  let prevIy = -1;
  while (cursor >= 0) {
    const cellIdx = cursor >> 1;
    const ix = cellIdx % nx;
    const iy = (cellIdx - ix) / nx;
    if (trunk !== undefined && prevIx >= 0) {
      if (iy === prevIy && Math.abs(ix - prevIx) === 1) {
        const hIdx = iy * hCols + Math.min(ix, prevIx);
        trunk.hTrunk[hIdx] = Math.min(65535, (trunk.hTrunk[hIdx] ?? 0) + 1);
      } else if (ix === prevIx && Math.abs(iy - prevIy) === 1) {
        const vIdx = Math.min(iy, prevIy) * nx + ix;
        trunk.vTrunk[vIdx] = Math.min(65535, (trunk.vTrunk[vIdx] ?? 0) + 1);
      }
    }
    prevIx = ix;
    prevIy = iy;
    reversed.push({ x: gridX[ix] ?? 0, y: gridY[iy] ?? 0 });
    cursor = parent[cursor] ?? -1;
  }
  reversed.reverse();
  return reversed;
}

function collectBundledTrunks(
  grid: PrecomputedGrid,
  trunk: TrunkCorridorState,
): BundledTrunkSegment[] {
  const segments: BundledTrunkSegment[] = [];
  const { gridX, gridY, nx, ny } = grid;
  const hCols = Math.max(0, nx - 1);
  const vRows = Math.max(0, ny - 1);

  for (let iy = 0; iy < ny; iy += 1) {
    const y = gridY[iy] ?? 0;
    let ix = 0;
    while (ix < hCols) {
      const cnt = trunk.hTrunk[iy * hCols + ix] ?? 0;
      if (cnt < 2) {
        ix += 1;
        continue;
      }
      const startIx = ix;
      let minCnt = cnt;
      while (ix + 1 < hCols && (trunk.hTrunk[iy * hCols + (ix + 1)] ?? 0) >= 2) {
        ix += 1;
        const c = trunk.hTrunk[iy * hCols + ix] ?? 2;
        if (c < minCnt) minCnt = c;
      }
      segments.push({
        x1: gridX[startIx] ?? 0,
        y1: y,
        x2: gridX[ix + 1] ?? 0,
        y2: y,
        edgeCount: minCnt,
      });
      ix += 1;
    }
  }

  for (let ix = 0; ix < nx; ix += 1) {
    const x = gridX[ix] ?? 0;
    let iy = 0;
    while (iy < vRows) {
      const cnt = trunk.vTrunk[iy * nx + ix] ?? 0;
      if (cnt < 2) {
        iy += 1;
        continue;
      }
      const startIy = iy;
      let minCnt = cnt;
      while (iy + 1 < vRows && (trunk.vTrunk[(iy + 1) * nx + ix] ?? 0) >= 2) {
        iy += 1;
        const c = trunk.vTrunk[iy * nx + ix] ?? 2;
        if (c < minCnt) minCnt = c;
      }
      segments.push({
        x1: x,
        y1: gridY[startIy] ?? 0,
        x2: x,
        y2: gridY[iy + 1] ?? 0,
        edgeCount: minCnt,
      });
      iy += 1;
    }
  }

  return segments;
}

// ----------------------------------------------------------------------------
// Polyline Simplification, Label Placement & Crossing Detection
// ----------------------------------------------------------------------------

function simplifyOrthogonalPolyline(rawPoints: Point[]): Point[] {
  // 1. 去除相邻重合点
  const deduped: Point[] = [];
  for (const pt of rawPoints) {
    const prev = deduped[deduped.length - 1];
    if (
      prev === undefined ||
      Math.abs(prev.x - pt.x) > EPS ||
      Math.abs(prev.y - pt.y) > EPS
    ) {
      deduped.push({ x: Math.round(pt.x * 100) / 100, y: Math.round(pt.y * 100) / 100 });
    }
  }

  if (deduped.length <= 2) return deduped;

  // 2. 合并共线中间点
  const simplified: Point[] = [];
  for (const pt of deduped) {
    while (simplified.length >= 2) {
      const a = simplified[simplified.length - 2];
      const b = simplified[simplified.length - 1];
      if (a === undefined || b === undefined) break;
      const sameX = Math.abs(a.x - b.x) < EPS && Math.abs(b.x - pt.x) < EPS;
      const sameY = Math.abs(a.y - b.y) < EPS && Math.abs(b.y - pt.y) < EPS;
      if (sameX || sameY) {
        simplified.pop();
      } else {
        break;
      }
    }
    simplified.push(pt);
  }
  return simplified;
}

function connectOrthogonalFallback(a: Point, b: Point): Point[] {
  if (Math.abs(a.x - b.x) < EPS || Math.abs(a.y - b.y) < EPS) {
    return [a, b];
  }
  const midX = (a.x + b.x) / 2;
  return [a, { x: midX, y: a.y }, { x: midX, y: b.y }, b];
}

function computeLabelPoint(points: Point[], ratio: number): Point {
  if (points.length === 0) return { x: 0, y: 0 };
  if (points.length === 1) return points[0] ?? { x: 0, y: 0 };

  const clamped = Math.max(0.1, Math.min(0.9, ratio));
  let totalLen = 0;
  const segLens: number[] = [];
  for (let i = 0; i < points.length - 1; i += 1) {
    const a = points[i];
    const b = points[i + 1];
    if (a === undefined || b === undefined) continue;
    const len = Math.abs(b.x - a.x) + Math.abs(b.y - a.y);
    segLens.push(len);
    totalLen += len;
  }

  if (totalLen < EPS) {
    return points[0] ?? { x: 0, y: 0 };
  }

  const targetDist = totalLen * clamped;
  let acc = 0;
  for (let i = 0; i < segLens.length; i += 1) {
    const len = segLens[i] ?? 0;
    const a = points[i];
    const b = points[i + 1];
    if (a === undefined || b === undefined) continue;
    if (acc + len >= targetDist && len > EPS) {
      const t = (targetDist - acc) / len;
      return {
        x: Math.round((a.x + (b.x - a.x) * t) * 100) / 100,
        y: Math.round((a.y + (b.y - a.y) * t) * 100) / 100,
      };
    }
    acc += len;
  }

  return points[points.length - 1] ?? { x: 0, y: 0 };
}

function rectsOverlapSimple(a: Rect, b: Rect, pad: number): boolean {
  return (
    a.x < b.x + b.width + pad &&
    a.x + a.width + pad > b.x &&
    a.y < b.y + b.height + pad &&
    a.y + a.height + pad > b.y
  );
}

interface RoutedEdgeSegment {
  edgeId: string;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

function orthoSegmentIntersectsRect(seg: RoutedEdgeSegment, rect: Rect, pad: number): boolean {
  const minX = Math.min(seg.x1, seg.x2);
  const maxX = Math.max(seg.x1, seg.x2);
  const minY = Math.min(seg.y1, seg.y2);
  const maxY = Math.max(seg.y1, seg.y2);
  return (
    maxX >= rect.x - pad &&
    minX <= rect.x + rect.width + pad &&
    maxY >= rect.y - pad &&
    minY <= rect.y + rect.height + pad
  );
}

function makeLabelPillRect(pt: Point, width: number, height: number): Rect {
  return {
    x: pt.x - width / 2,
    y: pt.y - height / 2,
    width,
    height,
  };
}

/**
 * 智能避障边标签落点算法：
 * - 若用户显式配置了 `labelRatio`，严格遵从用户手工比例；
 * - 否则在折线各段候选点中优先挑选「不压住任何可见卡片、不与已放置兄弟标签重叠、不被其他边线段穿过、优先落在较长水平段」的最佳位置。
 */
function computeSmartLabelPoint(
  edgeId: string,
  points: Point[],
  explicitRatio: number | undefined,
  labelText: string,
  obstacleRects: readonly Rect[],
  placedLabelRects: Rect[],
  allSegments: readonly RoutedEdgeSegment[],
): Point {
  const charCount = Math.max(2, Math.min(36, labelText.length || 4));
  const pillW = Math.round(charCount * 6.8 + 14);
  const pillH = 20;

  const defaultPt = computeLabelPoint(points, explicitRatio ?? 0.5);
  if (explicitRatio !== undefined || points.length < 2) {
    // 显式指定比例的标签同样向 placedLabelRects 注册占位，防止后续自动标签叠压
    if (labelText !== '') {
      placedLabelRects.push({
        x: defaultPt.x - pillW / 2,
        y: defaultPt.y - pillH / 2,
        width: pillW,
        height: pillH,
      });
    }
    return defaultPt;
  }

  let totalLen = 0;
  const segLens: number[] = [];
  for (let i = 0; i < points.length - 1; i += 1) {
    const a = points[i];
    const b = points[i + 1];
    if (a === undefined || b === undefined) {
      segLens.push(0);
      continue;
    }
    const len = Math.abs(b.x - a.x) + Math.abs(b.y - a.y);
    segLens.push(len);
    totalLen += len;
  }
  if (totalLen < EPS) return defaultPt;

  interface LabelCandidate {
    pt: Point;
    isHorizontal: boolean;
    segLen: number;
    globalRatio: number;
    isEndStub: boolean;
  }
  const candidates: LabelCandidate[] = [];
  const sampleFractions = [0.5, 0.35, 0.65, 0.22, 0.78, 0.14, 0.86];

  let acc = 0;
  const segCount = Math.max(0, points.length - 1);
  for (let i = 0; i < segCount; i += 1) {
    const a = points[i];
    const b = points[i + 1];
    const len = segLens[i] ?? 0;
    if (a === undefined || b === undefined || len < 16) {
      acc += len;
      continue;
    }
    const isHorizontal = Math.abs(a.y - b.y) < 0.5;
    const isEndStub = segCount >= 3 && (i === 0 || i === segCount - 1);
    const fracs = len >= 60 ? sampleFractions : [0.5, 0.3, 0.7];
    for (const f of fracs) {
      const pt: Point = {
        x: Math.round((a.x + (b.x - a.x) * f) * 100) / 100,
        y: Math.round((a.y + (b.y - a.y) * f) * 100) / 100,
      };
      candidates.push({
        pt,
        isHorizontal,
        segLen: len,
        globalRatio: (acc + len * f) / totalLen,
        isEndStub,
      });
    }
    acc += len;
  }

  candidates.push({
    pt: defaultPt,
    isHorizontal: true,
    segLen: 0,
    globalRatio: 0.5,
    isEndStub: segCount >= 3,
  });

  const evaluatePoint = (
    pt: Point,
    isHorizontal: boolean,
    segLen: number,
    globalRatio: number,
    offsetPenalty: number,
    isEndStub: boolean,
  ): number => {
    const rect = makeLabelPillRect(pt, pillW, pillH);
    let score = offsetPenalty;
    for (let i = 0; i < obstacleRects.length; i += 1) {
      const obs = obstacleRects[i];
      if (obs !== undefined && rectsOverlapSimple(rect, obs, 4)) {
        score += 10_000;
      }
    }
    for (let i = 0; i < placedLabelRects.length; i += 1) {
      const prev = placedLabelRects[i];
      if (prev !== undefined && rectsOverlapSimple(rect, prev, 4)) {
        score += 5_000;
      }
    }
    for (let i = 0; i < allSegments.length; i += 1) {
      const seg = allSegments[i];
      if (
        seg !== undefined &&
        seg.edgeId !== edgeId &&
        orthoSegmentIntersectsRect(seg, rect, 2)
      ) {
        score += 2_500;
      }
    }
    // 多段折线尽量把标签放在专属中段/支路上，避免挤占起点/终点的扇出短通道
    if (isEndStub) {
      score += 120;
    }
    if (!isHorizontal) {
      score += 24;
    }
    score += Math.abs(globalRatio - 0.5) * 20;
    score -= Math.min(segLen, 240) * 0.06;
    return score;
  };

  let bestPt = defaultPt;
  let bestScore = Number.POSITIVE_INFINITY;

  for (const cand of candidates) {
    const score = evaluatePoint(
      cand.pt,
      cand.isHorizontal,
      cand.segLen,
      cand.globalRatio,
      0,
      cand.isEndStub,
    );
    if (score < bestScore) {
      bestScore = score;
      bestPt = cand.pt;
    }
  }

  // 若所有在线段上的候选点都与卡片、兄弟标签或其他边线段碰撞，尝试沿法线方向轻微偏移寻找零碰撞空位
  if (bestScore >= 2_500) {
    const offsets = [-16, 16, -24, 24, -32, 32];
    for (const cand of candidates) {
      for (const delta of offsets) {
        const shifted: Point = cand.isHorizontal
          ? { x: cand.pt.x, y: Math.round((cand.pt.y + delta) * 100) / 100 }
          : { x: Math.round((cand.pt.x + delta) * 100) / 100, y: cand.pt.y };
        const score = evaluatePoint(
          shifted,
          cand.isHorizontal,
          cand.segLen,
          cand.globalRatio,
          Math.abs(delta) * 2,
          cand.isEndStub,
        );
        if (score < bestScore) {
          bestScore = score;
          bestPt = shifted;
        }
      }
    }
  }

  if (labelText !== '') {
    placedLabelRects.push(makeLabelPillRect(bestPt, pillW, pillH));
  }
  return bestPt;
}

interface HorizontalSeg {
  edgeId: string;
  y: number;
  minX: number;
  maxX: number;
}

interface VerticalSeg {
  edgeId: string;
  x: number;
  minY: number;
  maxY: number;
}

function detectCrossings(paths: Record<string, RoutedEdgePath>): SegmentCrossing[] {
  const hSegs: HorizontalSeg[] = [];
  const vSegs: VerticalSeg[] = [];

  for (const edgeId of Object.keys(paths).sort(compareAscii)) {
    const path = paths[edgeId];
    if (path === undefined) continue;
    const pts = path.points;
    for (let i = 0; i < pts.length - 1; i += 1) {
      const a = pts[i];
      const b = pts[i + 1];
      if (a === undefined || b === undefined) continue;
      if (Math.abs(a.y - b.y) < EPS) {
        const minX = Math.min(a.x, b.x);
        const maxX = Math.max(a.x, b.x);
        if (maxX - minX > 2) {
          hSegs.push({ edgeId, y: a.y, minX, maxX });
        }
      } else if (Math.abs(a.x - b.x) < EPS) {
        const minY = Math.min(a.y, b.y);
        const maxY = Math.max(a.y, b.y);
        if (maxY - minY > 2) {
          vSegs.push({ edgeId, x: a.x, minY, maxY });
        }
      }
    }
  }

  const crossings: SegmentCrossing[] = [];
  const MARGIN = 2;

  for (const h of hSegs) {
    for (const v of vSegs) {
      if (h.edgeId === v.edgeId) continue;
      if (
        v.x > h.minX + MARGIN &&
        v.x < h.maxX - MARGIN &&
        h.y > v.minY + MARGIN &&
        h.y < v.maxY - MARGIN
      ) {
        crossings.push({
          x: Math.round(v.x * 100) / 100,
          y: Math.round(h.y * 100) / 100,
          horizontalEdgeId: h.edgeId,
          verticalEdgeId: v.edgeId,
        });
      }
    }
  }

  crossings.sort((a, b) => {
    const cmpH = compareAscii(a.horizontalEdgeId, b.horizontalEdgeId);
    if (cmpH !== 0) return cmpH;
    if (a.x !== b.x) return a.x - b.x;
    return a.y - b.y;
  });

  return crossings;
}

/**
 * 稀疏可见性网格 A* 正交避障路由 + 跨线微弧桥/断口检测（SPEC-v0.3 第 5.2 节）
 */
export function routeViewEdges(
  model: SemanticModel,
  view: ViewDocument,
  edges: RenderedEdge[],
  lod: LodLevel,
  options?: Partial<RouterOptions>,
  visibleNodeIds?: readonly string[],
): RoutingResult {
  const opts: RouterOptions = {
    clearance: options?.clearance ?? DEFAULT_ROUTER_OPTIONS.clearance,
    stubLength: options?.stubLength ?? DEFAULT_ROUTER_OPTIONS.stubLength,
    bendPenalty: options?.bendPenalty ?? DEFAULT_ROUTER_OPTIONS.bendPenalty,
    portSpacing: options?.portSpacing ?? DEFAULT_ROUTER_OPTIONS.portSpacing,
    crossingStyle: options?.crossingStyle ?? DEFAULT_ROUTER_OPTIONS.crossingStyle,
    trunkBundling: options?.trunkBundling ?? DEFAULT_ROUTER_OPTIONS.trunkBundling ?? true,
  };

  // 1. 计算全部可见节点包围盒与膨胀障碍（若传入 visibleNodeIds 则严格跳过 Domain Summary 折叠隐藏的子节点，消除隐形障碍墙）
  const nodeRects = new Map<string, Rect>();
  const nodeEffectiveLods = new Map<string, LodLevel>();
  const nodeCollapsed = new Map<string, boolean>();
  const rawRects: Rect[] = [];
  const inflatedRects: Rect[] = [];
  const inflatedObstacles: Array<{ entityId: string; rect: Rect }> = [];
  const obstacleIds =
    visibleNodeIds !== undefined
      ? [...new Set(visibleNodeIds)].sort(compareAscii)
      : Object.keys(view.nodes).sort(compareAscii);

  const relatedMemberIds = collectViewRelatedMemberIds(model, view);

  for (const entityId of obstacleIds) {
    const node = view.nodes[entityId];
    const entity = model.entities[entityId];
    if (node === undefined || entity === undefined) continue;

    const effLod = resolveEffectiveLod(lod, node.lodOverride);
    const collapsed = node.collapsed === true;
    const measured = measureCardBounds(
      entity,
      node.x,
      node.y,
      effLod,
      collapsed,
      relatedMemberIds,
    );
    const rect: Rect = {
      x: node.x,
      y: node.y,
      width: node.width ?? measured.width,
      height: node.height ?? measured.height,
    };
    nodeRects.set(entityId, rect);
    nodeEffectiveLods.set(entityId, effLod);
    nodeCollapsed.set(entityId, collapsed);
    rawRects.push(rect);

    const inflated: Rect = {
      x: rect.x - opts.clearance,
      y: rect.y - opts.clearance,
      width: rect.width + opts.clearance * 2,
      height: rect.height + opts.clearance * 2,
    };
    inflatedRects.push(inflated);
    inflatedObstacles.push({ entityId, rect: inflated });
  }

  // 2. 为每条可见边分配端口侧边，并按 (entityId, side) 均匀错开多端口
  const activeEdges = edges.filter((e) => !e.hidden);
  const sideBuckets = new Map<string, PortSlotRequest[]>();
  const edgeSideMeta = new Map<
    string,
    { sourceSide: CardinalSide; targetSide: CardinalSide }
  >();

  for (const edge of activeEdges) {
    const srcRect = nodeRects.get(edge.sourceEntityId);
    const tgtRect = nodeRects.get(edge.targetEntityId);
    const srcEntity = model.entities[edge.sourceEntityId];
    const tgtEntity = model.entities[edge.targetEntityId];
    if (
      srcRect === undefined ||
      tgtRect === undefined ||
      srcEntity === undefined ||
      tgtEntity === undefined
    ) {
      continue;
    }

    const isErBias = view.kind === 'er' || edge.kind === 'foreign_key';
    const autoSides = chooseAutoSides(srcRect, tgtRect, isErBias);
    const edgeProj = view.edges?.[edge.id];
    const sourceSide = resolveAnchorSide(edgeProj?.sourceAnchor, autoSides.sourceSide);
    const targetSide = resolveAnchorSide(edgeProj?.targetAnchor, autoSides.targetSide);
    edgeSideMeta.set(edge.id, { sourceSide, targetSide });

    const srcEffLod = nodeEffectiveLods.get(edge.sourceEntityId) ?? lod;
    const tgtEffLod = nodeEffectiveLods.get(edge.targetEntityId) ?? lod;
    const srcCol = nodeCollapsed.get(edge.sourceEntityId) ?? false;
    const tgtCol = nodeCollapsed.get(edge.targetEntityId) ?? false;

    const srcFixedY =
      sourceSide === 'left' || sourceSide === 'right'
        ? getMemberAnchorY(
            srcEntity,
            srcRect,
            edge.sourceMemberId,
            srcEffLod,
            srcCol,
            relatedMemberIds,
          )
        : null;
    const tgtFixedY =
      targetSide === 'left' || targetSide === 'right'
        ? getMemberAnchorY(
            tgtEntity,
            tgtRect,
            edge.targetMemberId,
            tgtEffLod,
            tgtCol,
            relatedMemberIds,
          )
        : null;

    const srcSortKey =
      sourceSide === 'left' || sourceSide === 'right'
        ? tgtRect.y + tgtRect.height / 2
        : tgtRect.x + tgtRect.width / 2;
    const tgtSortKey =
      targetSide === 'left' || targetSide === 'right'
        ? srcRect.y + srcRect.height / 2
        : srcRect.x + srcRect.width / 2;

    const srcBucketKey = `${edge.sourceEntityId}:${sourceSide}`;
    const srcList = sideBuckets.get(srcBucketKey);
    const srcReq: PortSlotRequest = {
      edgeId: edge.id,
      isSource: true,
      sortKey: srcSortKey,
      fixedCoord: srcFixedY,
    };
    if (srcList === undefined) {
      sideBuckets.set(srcBucketKey, [srcReq]);
    } else {
      srcList.push(srcReq);
    }

    const tgtBucketKey = `${edge.targetEntityId}:${targetSide}`;
    const tgtList = sideBuckets.get(tgtBucketKey);
    const tgtReq: PortSlotRequest = {
      edgeId: edge.id,
      isSource: false,
      sortKey: tgtSortKey,
      fixedCoord: tgtFixedY,
    };
    if (tgtList === undefined) {
      sideBuckets.set(tgtBucketKey, [tgtReq]);
    } else {
      tgtList.push(tgtReq);
    }
  }

  // 计算每条边源/目标端口坐标
  const assignedSourcePorts = new Map<string, Point>();
  const assignedTargetPorts = new Map<string, Point>();

  for (const [bucketKey, requests] of sideBuckets.entries()) {
    const colonIdx = bucketKey.lastIndexOf(':');
    const entityId = bucketKey.slice(0, colonIdx);
    const sideStr = bucketKey.slice(colonIdx + 1);
    const rect = nodeRects.get(entityId);
    if (
      rect === undefined ||
      (sideStr !== 'top' && sideStr !== 'right' && sideStr !== 'bottom' && sideStr !== 'left')
    ) {
      continue;
    }
    const side: CardinalSide = sideStr;
    const isVerticalSide = side === 'left' || side === 'right';
    const sideStart = isVerticalSide ? rect.y : rect.x;
    const sideSpan = isVerticalSide ? rect.height : rect.width;
    const sideMid = sideStart + sideSpan / 2;

    const dynamicRequests: PortSlotRequest[] = [];
    for (const req of requests) {
      if (req.fixedCoord !== null) {
        const pt = makePortPoint(rect, side, req.fixedCoord);
        if (req.isSource) {
          assignedSourcePorts.set(req.edgeId, pt);
        } else {
          assignedTargetPorts.set(req.edgeId, pt);
        }
      } else {
        dynamicRequests.push(req);
      }
    }

    dynamicRequests.sort((a, b) => {
      if (a.sortKey !== b.sortKey) return a.sortKey - b.sortKey;
      return compareAscii(a.edgeId, b.edgeId);
    });

    const count = dynamicRequests.length;
    const usableSpan = Math.max(0, sideSpan - 24);
    const isReciprocalPair =
      count === 2 &&
      dynamicRequests[0] !== undefined &&
      dynamicRequests[1] !== undefined &&
      dynamicRequests[0].isSource !== dynamicRequests[1].isSource;
    const preferredSpacing = isReciprocalPair
      ? Math.max(opts.portSpacing, 24)
      : opts.portSpacing;
    const step =
      count > 1 ? Math.min(preferredSpacing, usableSpan / (count - 1)) : 0;

    for (let i = 0; i < count; i += 1) {
      const req = dynamicRequests[i];
      if (req === undefined) continue;
      const offset = (i - (count - 1) / 2) * step;
      const coord = Math.max(
        sideStart + 12,
        Math.min(sideStart + sideSpan - 12, sideMid + offset),
      );
      const pt = makePortPoint(rect, side, coord);
      if (req.isSource) {
        assignedSourcePorts.set(req.edgeId, pt);
      } else {
        assignedTargetPorts.set(req.edgeId, pt);
      }
    }
  }

  // 汇总端口与 Stub 坐标，构建视图共享稀疏可见性网格
  const assignments: EdgePortAssignment[] = [];
  const extraGridPoints: Point[] = [];

  for (const edge of activeEdges) {
    const sides = edgeSideMeta.get(edge.id);
    const sourcePort = assignedSourcePorts.get(edge.id);
    const targetPort = assignedTargetPorts.get(edge.id);
    if (sides === undefined || sourcePort === undefined || targetPort === undefined) {
      continue;
    }
    const effStub = computeEffectiveStubLength(
      sourcePort,
      sides.sourceSide,
      targetPort,
      sides.targetSide,
      opts.stubLength,
    );
    const sourceStub = makeStubPoint(sourcePort, sides.sourceSide, effStub);
    const targetStub = makeStubPoint(targetPort, sides.targetSide, effStub);
    assignments.push({
      edge,
      sourceSide: sides.sourceSide,
      targetSide: sides.targetSide,
      sourcePort,
      targetPort,
      sourceStub,
      targetStub,
    });
    // 手工 waypoints 边跳过 A*，不再向稀疏网格注入多余拐点坐标，减少建网开销
    const manualWaypoints = view.edges?.[edge.id]?.waypoints;
    if (manualWaypoints === undefined || manualWaypoints.length === 0) {
      extraGridPoints.push(sourceStub, targetStub);
    }
  }

  const grid = buildSparseGrid(rawRects, inflatedRects, extraGridPoints, opts.clearance);
  const totalStates = grid.nx * grid.ny * 2;
  const scratch = createAStarScratch(Math.max(2, totalStates));

  const useTrunkBundling = opts.trunkBundling === true && assignments.length >= 2;
  const trunkState: TrunkCorridorState | undefined = useTrunkBundling
    ? {
        hTrunk: new Uint16Array(grid.ny * Math.max(0, grid.nx - 1)),
        vTrunk: new Uint16Array(Math.max(0, grid.ny - 1) * grid.nx),
        discount: 0.72,
      }
    : undefined;

  // 3. 复用预计算稀疏网格逐边执行二叉堆 A* 搜索
  const paths: Record<string, RoutedEdgePath> = {};
  const placedLabelRects: Rect[] = [];

  for (const item of assignments) {
    const { edge, sourceSide, targetSide, sourcePort, targetPort, sourceStub, targetStub } =
      item;

    const startDir: 0 | 1 = sourceSide === 'left' || sourceSide === 'right' ? 0 : 1;
    const goalDir: 0 | 1 = targetSide === 'left' || targetSide === 'right' ? 0 : 1;

    const manualWaypoints = view.edges?.[edge.id]?.waypoints;
    let fullPoints: Point[];

    if (manualWaypoints !== undefined && manualWaypoints.length > 0) {
      // 混合路由模式：严格保持用户手动拖拽的折线段拐点，并强制首尾端口按法线垂直进出
      const effStub = Math.max(
        6,
        Math.round(Math.hypot(targetStub.x - targetPort.x, targetStub.y - targetPort.y)),
      );
      fullPoints = buildManualOrthogonalPolyline(sourcePort, targetPort, manualWaypoints, {
        sourceSide,
        targetSide,
        stubLength: effStub,
      });
    } else {
      let bodyPoints: Point[];
      if (grid.nx >= 2 && grid.ny >= 2) {
        const startIx = findNearestIndex(grid.gridX, sourceStub.x);
        const startIy = findNearestIndex(grid.gridY, sourceStub.y);
        const goalIx = findNearestIndex(grid.gridX, targetStub.x);
        const goalIy = findNearestIndex(grid.gridY, targetStub.y);

        bodyPoints =
          runAStar(
            grid,
            scratch,
            startIx,
            startIy,
            startDir,
            goalIx,
            goalIy,
            goalDir,
            opts.bendPenalty,
            false,
            trunkState,
          ) ??
          runAStar(
            grid,
            scratch,
            startIx,
            startIy,
            startDir,
            goalIx,
            goalIy,
            goalDir,
            opts.bendPenalty,
            true,
            trunkState,
          ) ??
          connectOrthogonalFallback(sourceStub, targetStub);
      } else {
        bodyPoints = connectOrthogonalFallback(sourceStub, targetStub);
      }

      // 消除稀疏网格 0.5px 合并带来的起止微米阶梯（防止末段出现 sub-pixel 横折扭偏箭头）
      if (bodyPoints.length >= 1) {
        const firstBody = bodyPoints[0];
        if (
          firstBody !== undefined &&
          Math.abs(firstBody.x - sourceStub.x) <= 1 &&
          Math.abs(firstBody.y - sourceStub.y) <= 1
        ) {
          bodyPoints[0] = { x: sourceStub.x, y: sourceStub.y };
        }
        const lastBody = bodyPoints[bodyPoints.length - 1];
        if (
          lastBody !== undefined &&
          Math.abs(lastBody.x - targetStub.x) <= 1 &&
          Math.abs(lastBody.y - targetStub.y) <= 1
        ) {
          bodyPoints[bodyPoints.length - 1] = { x: targetStub.x, y: targetStub.y };
        }
      }

      fullPoints = simplifyOrthogonalPolyline([
        sourcePort,
        sourceStub,
        ...bodyPoints,
        targetStub,
        targetPort,
      ]);
    }

    paths[edge.id] = {
      edgeId: edge.id,
      points: fullPoints,
      sourcePort,
      targetPort,
      sourceStub,
      targetStub,
      labelPoint: computeLabelPoint(fullPoints, view.edges?.[edge.id]?.labelRatio ?? 0.5),
    };
  }

  // 3.5 按折线总长度升序分配智能避障标签（直连短边优先占位，多段长边自适应落于无遮挡中段）
  const edgeLengthOf = (pts: Point[]): number => {
    let total = 0;
    for (let i = 0; i < pts.length - 1; i += 1) {
      const a = pts[i];
      const b = pts[i + 1];
      if (a !== undefined && b !== undefined) {
        total += Math.abs(b.x - a.x) + Math.abs(b.y - a.y);
      }
    }
    return total;
  };

  const labelOrder = [...assignments].sort((a, b) => {
    const la = edgeLengthOf(paths[a.edge.id]?.points ?? []);
    const lb = edgeLengthOf(paths[b.edge.id]?.points ?? []);
    return la - lb || compareAscii(a.edge.id, b.edge.id);
  });

  const allRoutedSegments: RoutedEdgeSegment[] = [];
  for (const [eid, rp] of Object.entries(paths)) {
    const pts = rp.points;
    for (let i = 0; i < pts.length - 1; i += 1) {
      const a = pts[i];
      const b = pts[i + 1];
      if (a === undefined || b === undefined) continue;
      if (Math.abs(b.x - a.x) < EPS && Math.abs(b.y - a.y) < EPS) continue;
      allRoutedSegments.push({ edgeId: eid, x1: a.x, y1: a.y, x2: b.x, y2: b.y });
    }
  }

  for (const item of labelOrder) {
    const routedPath = paths[item.edge.id];
    if (routedPath === undefined) continue;
    const explicitLabelRatio = view.edges?.[item.edge.id]?.labelRatio;
    // badgeText 已在 projection.ts 内部整合 protocols，避免重复拼接成 "gRPC · gRPC" 导致宽度翻倍误判
    const labelText =
      item.edge.badgeText !== ''
        ? item.edge.badgeText
        : item.edge.protocols.join('/');
    routedPath.labelPoint = computeSmartLabelPoint(
      item.edge.id,
      routedPath.points,
      explicitLabelRatio,
      labelText,
      rawRects,
      placedLabelRects,
      allRoutedSegments,
    );
  }

  // 4. 全局跨线交点检测与正交共享主干汇总
  const crossings = detectCrossings(paths);
  const bundledTrunks =
    trunkState !== undefined ? collectBundledTrunks(grid, trunkState) : undefined;

  const result: RoutingResult = {
    paths,
    crossings,
    debug: {
      inflatedObstacles,
      gridX: grid.gridX,
      gridY: grid.gridY,
    },
  };
  if (bundledTrunks !== undefined && bundledTrunks.length > 0) {
    result.bundledTrunks = bundledTrunks;
  }
  return result;
}
