import type { Point, Rect } from '../../core/schema/types';
import { shouldSilenceGlobalShortcut } from '../../store/commandSearch';

export const MIN_ZOOM = 0.25;
export const MAX_ZOOM = 2.5;

export function isEditableEventTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return shouldSilenceGlobalShortcut({
    tagName: target.tagName,
    isContentEditable: target.isContentEditable,
    insideContentEditable: target.closest('[contenteditable="true"]') !== null,
  });
}

export interface FreehandDrawSession {
  pointerId: number;
  strokeId: string;
  color: string;
  width: number;
  points: Point[];
}

export function buildSmoothFreehandPath(points: ReadonlyArray<Point>): string {
  const first = points[0];
  if (first === undefined) return '';
  if (points.length === 1) {
    return `M ${first.x} ${first.y} L ${first.x + 0.1} ${first.y + 0.1}`;
  }
  const second = points[1];
  if (points.length === 2 && second !== undefined) {
    return `M ${first.x} ${first.y} L ${second.x} ${second.y}`;
  }
  let d = `M ${first.x} ${first.y}`;
  for (let i = 1; i < points.length - 1; i += 1) {
    const curr = points[i];
    const next = points[i + 1];
    if (curr === undefined || next === undefined) continue;
    const midX = (curr.x + next.x) / 2;
    const midY = (curr.y + next.y) / 2;
    d += ` Q ${curr.x} ${curr.y} ${midX} ${midY}`;
  }
  const last = points[points.length - 1];
  if (last !== undefined) {
    d += ` L ${last.x} ${last.y}`;
  }
  return d;
}

export interface PanSession {
  pointerId: number;
  startClientX: number;
  startClientY: number;
  originX: number;
  originY: number;
  moved: boolean;
}

export interface MarqueeSession {
  pointerId: number;
  startWorldX: number;
  startWorldY: number;
  currentWorldX: number;
  currentWorldY: number;
}

export interface DragSession {
  pointerId: number;
  entityId: string;
  movingEntities: Array<{ entityId: string; originX: number; originY: number }>;
  wasMultiSelection: boolean;
  startClientX: number;
  startClientY: number;
  originNodeX: number;
  originNodeY: number;
  dragWidth: number;
  dragHeight: number;
  otherRects: Rect[];
  zoomAtStart: number;
  lastDx: number;
  lastDy: number;
}

export interface EdgeSegmentDragSession {
  pointerId: number;
  edgeId: string;
  segIndex: number;
  originalPoints: Point[];
  startClientX: number;
  startClientY: number;
  zoomAtStart: number;
  latestWaypoints: Point[];
  moved: boolean;
}

export interface EdgeContextMenuState {
  edgeId: string;
  clientX: number;
  clientY: number;
}

export interface EntityContextMenuState {
  entityId: string;
  clientX: number;
  clientY: number;
}

export interface CanvasContextMenuState {
  clientX: number;
  clientY: number;
  worldX: number;
  worldY: number;
}

export interface ArchCanvasStats {
  entityCount: number;
  visibleEdgeCount: number;
  rawEdgeCount: number;
}
