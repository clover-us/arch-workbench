import React from 'react';
import { buildSketchPolylinePaths } from '../../core/engine/sketchGeometry';
import type {
  CrossingStyle,
  EdgeLabelStyle,
  EdgeProjection,
  EdgeStrokeStyle,
  LodLevel,
  Point,
  RelationKind,
  RenderedEdge,
  RoutingResult,
  SegmentCrossing,
  SemanticModel,
  ViewVisualStyle,
} from '../../core/schema/types';
import type { StyleMode, ThemeMode } from '../../store/useWorkspaceStore';

const SKETCH_FONT_STACK =
  "'Segoe Print', 'Bradley Hand', 'Comic Sans MS', 'KaiTi', 'STKaiti', cursive, sans-serif";

export interface EdgeDragPreview {
  edgeId: string;
  points: Point[];
}

interface EdgeLayerProps {
  model: SemanticModel;
  edges: RenderedEdge[];
  routing: RoutingResult;
  lod: LodLevel;
  theme: ThemeMode;
  styleMode?: StyleMode;
  viewStyle?: ViewVisualStyle;
  viewEdges?: Readonly<Record<string, EdgeProjection>>;
  crossingStyle: CrossingStyle;
  selectedEdgeId: string | null;
  flowLensActive: boolean;
  edgeDragPreview: EdgeDragPreview | null;
  manualWaypointEdgeIds: ReadonlySet<string>;
  edgeDiffStatusMap?: ReadonlyMap<string, 'added' | 'modified'>;
  canvasInteractionMode?: 'select' | 'connect' | 'draw' | 'pan';
  onSelectEdge: (edgeId: string) => void;
  onDoubleClickEdge?: (edgeId: string) => void;
  onSegmentPointerDown: (
    e: React.PointerEvent<SVGLineElement>,
    edgeId: string,
    segIndex: number,
    points: Point[],
  ) => void;
  onEdgeContextMenu: (e: React.MouseEvent<SVGGElement>, edgeId: string) => void;
}

const EPS = 0.05;
const CORNER_RADIUS = 6;
const BRIDGE_RADIUS = 5;
const GAP_HALF = 5;

function getEdgeStrokeColor(
  kind: RelationKind,
  theme: ThemeMode,
  highlighted: boolean,
  selected: boolean,
  isEditorial: boolean,
): string {
  const isDark = theme === 'dark';
  if (selected) return isDark ? '#38BDF8' : '#0284C7';
  if (highlighted) {
    if (kind === 'async') return '#10B981';
    if (kind === 'data_rw' || kind === 'foreign_key') return isEditorial ? '#3B82F6' : '#F59E0B';
    return isDark ? '#38BDF8' : '#0284C7';
  }
  if (isEditorial) {
    if (kind === 'data_rw' || kind === 'foreign_key') {
      return isDark ? '#60A5FA' : '#2563EB';
    }
    return isDark ? '#64748B' : '#475569';
  }
  switch (kind) {
    case 'sync':
      return isDark ? '#64748B' : '#475569';
    case 'async':
      return isDark ? '#059669' : '#047857';
    case 'data_rw':
      return isDark ? '#D97706' : '#B45309';
    case 'foreign_key':
      return isDark ? '#F59E0B' : '#D97706';
    case 'depends':
      return isDark ? '#475569' : '#64748B';
  }
}

function getEdgeBadgeStyle(
  kind: RelationKind,
  theme: ThemeMode,
  emphasized: boolean,
  diffStatus: 'added' | 'modified' | undefined,
): { bg: string; border: string; text: string } {
  const isDark = theme === 'dark';
  if (diffStatus === 'added') {
    return isDark
      ? { bg: '#07221B', border: '#10B981', text: '#6EE7B7' }
      : { bg: '#ECFDF5', border: '#10B981', text: '#047857' };
  }
  if (diffStatus === 'modified') {
    return isDark
      ? { bg: '#221706', border: '#F59E0B', text: '#FCD34D' }
      : { bg: '#FFFBEB', border: '#F59E0B', text: '#B45309' };
  }
  if (emphasized) {
    if (kind === 'async') {
      return isDark
        ? { bg: '#08241D', border: '#34D399', text: '#6EE7B7' }
        : { bg: '#ECFDF5', border: '#059669', text: '#047857' };
    }
    if (kind === 'data_rw' || kind === 'foreign_key') {
      return isDark
        ? { bg: '#241807', border: '#FBBF24', text: '#FDE68A' }
        : { bg: '#FFFBEB', border: '#D97706', text: '#B45309' };
    }
    return isDark
      ? { bg: '#0C2038', border: '#38BDF8', text: '#7DD3FC' }
      : { bg: '#F0F9FF', border: '#0284C7', text: '#0369A1' };
  }
  switch (kind) {
    case 'async':
      return isDark
        ? { bg: '#091A17', border: '#115E49', text: '#6EE7B7' }
        : { bg: '#ECFDF5', border: '#6EE7B7', text: '#047857' };
    case 'data_rw':
    case 'foreign_key':
      return isDark
        ? { bg: '#1B150A', border: '#784812', text: '#FCD34D' }
        : { bg: '#FFFBEB', border: '#FCD34D', text: '#B45309' };
    case 'depends':
      return isDark
        ? { bg: '#101624', border: '#263245', text: '#94A3B8' }
        : { bg: '#F8FAFC', border: '#CBD5E1', text: '#475569' };
    default:
      return isDark
        ? { bg: '#0E1525', border: '#293548', text: '#CBD5E1' }
        : { bg: '#FFFFFF', border: '#CBD5E1', text: '#334155' };
  }
}

function estimateEdgeBadgeWidth(label: string): number {
  let w = 0;
  for (const ch of label) {
    w += ch.charCodeAt(0) > 0x2e7f ? 9.5 : 5.9;
  }
  return Math.max(34, Math.ceil(w + 16));
}

function getEdgeDashArray(kind: RelationKind, customStrokeStyle?: EdgeStrokeStyle): string | undefined {
  if (customStrokeStyle === 'solid') return undefined;
  if (customStrokeStyle === 'dashed') return '6 4';
  if (customStrokeStyle === 'dotted') return '2.5 3.5';
  switch (kind) {
    case 'async':
      return '6 4';
    case 'data_rw':
      return '3 3';
    case 'depends':
      return '4 4';
    default:
      return undefined;
  }
}

function buildOrthogonalSvgPath(
  points: Point[],
  edgeCrossings: SegmentCrossing[],
  crossingStyle: CrossingStyle,
  cornerRadius: number = CORNER_RADIUS,
): string {
  if (points.length < 2) return '';

  const p0 = points[0];
  if (p0 === undefined) return '';

  const cmds: string[] = [`M ${p0.x} ${p0.y}`];

  for (let i = 0; i < points.length - 1; i += 1) {
    const start = points[i];
    const end = points[i + 1];
    if (start === undefined || end === undefined) continue;

    const prev = i > 0 ? points[i - 1] : undefined;
    const next = i + 2 < points.length ? points[i + 2] : undefined;

    const dx = end.x - start.x;
    const dy = end.y - start.y;
    const segLen = Math.hypot(dx, dy);
    if (segLen < EPS) continue;

    const ux = dx / segLen;
    const uy = dy / segLen;

    const trimStart = prev !== undefined ? Math.min(cornerRadius, segLen / 2) : 0;
    const trimEnd = next !== undefined ? Math.min(cornerRadius, segLen / 2) : 0;

    const segStartX = start.x + ux * trimStart;
    const segEndX = end.x - ux * trimEnd;
    const segEndY = end.y - uy * trimEnd;

    const isHorizontal = Math.abs(dy) < EPS && Math.abs(dx) > EPS;
    if (isHorizontal && edgeCrossings.length > 0) {
      const minX = Math.min(segStartX, segEndX);
      const maxX = Math.max(segStartX, segEndX);
      const pad = crossingStyle === 'arc' ? BRIDGE_RADIUS + 1 : GAP_HALF + 1;

      const hits = edgeCrossings
        .filter(
          (c) =>
            Math.abs(c.y - start.y) < 0.8 &&
            c.x > minX + pad &&
            c.x < maxX - pad,
        )
        .sort((a, b) => (dx > 0 ? a.x - b.x : b.x - a.x));

      if (hits.length > 0) {
        const dir = dx > 0 ? 1 : -1;
        const radius = crossingStyle === 'arc' ? BRIDGE_RADIUS : GAP_HALF;
        for (const hit of hits) {
          const preX = hit.x - dir * radius;
          const postX = hit.x + dir * radius;
          cmds.push(`L ${preX} ${start.y}`);
          if (crossingStyle === 'arc') {
            const sweep = dir > 0 ? 1 : 0;
            cmds.push(`A ${BRIDGE_RADIUS} ${BRIDGE_RADIUS} 0 0 ${sweep} ${postX} ${start.y}`);
          } else {
            cmds.push(`M ${postX} ${start.y}`);
          }
        }
      }
    }

    cmds.push(`L ${segEndX} ${segEndY}`);

    if (next !== undefined) {
      const ndx = next.x - end.x;
      const ndy = next.y - end.y;
      const nLen = Math.hypot(ndx, ndy);
      if (nLen > EPS) {
        const nTrim = Math.min(cornerRadius, nLen / 2);
        const cornerEndX = end.x + (ndx / nLen) * nTrim;
        const cornerEndY = end.y + (ndy / nLen) * nTrim;
        cmds.push(`Q ${end.x} ${end.y} ${cornerEndX} ${cornerEndY}`);
      }
    }
  }

  return cmds.join(' ');
}

function buildArrowHeadPath(
  points: Point[],
  fallbackStub?: Point,
  atStart = false,
): string {
  if (points.length < 2) return '';
  const tip = atStart ? points[0] : points[points.length - 1];
  if (tip === undefined) return '';

  let prev: Point | undefined;
  if (atStart) {
    prev = points[1];
    for (let i = 1; i < points.length; i += 1) {
      const cand = points[i];
      if (cand !== undefined && Math.hypot(tip.x - cand.x, tip.y - cand.y) >= 2) {
        prev = cand;
        break;
      }
    }
  } else {
    // 跳过因坐标取整产生的 < 2px 退化末段，回退寻找真实入端方向（兜底使用 targetStub -> targetPort）
    prev = points[points.length - 2];
    for (let i = points.length - 2; i >= 0; i -= 1) {
      const cand = points[i];
      if (cand !== undefined && Math.hypot(tip.x - cand.x, tip.y - cand.y) >= 2) {
        prev = cand;
        break;
      }
    }
  }
  if (prev === undefined || Math.hypot(tip.x - prev.x, tip.y - prev.y) < 1) {
    prev = fallbackStub;
  }
  if (prev === undefined) return '';

  const dx = tip.x - prev.x;
  const dy = tip.y - prev.y;
  const len = Math.hypot(dx, dy);
  if (len < EPS) return '';

  const ux = dx / len;
  const uy = dy / len;
  const arrowLen = 7.5;
  const arrowHalfW = 3.6;

  const baseX = tip.x - ux * arrowLen;
  const baseY = tip.y - uy * arrowLen;
  const perpX = -uy * arrowHalfW;
  const perpY = ux * arrowHalfW;

  return `M ${tip.x} ${tip.y} L ${baseX + perpX} ${baseY + perpY} L ${baseX - perpX} ${baseY - perpY} Z`;
}

function computePreviewLabelPoint(points: Point[]): Point {
  if (points.length < 2) return points[0] ?? { x: 0, y: 0 };
  let total = 0;
  for (let i = 0; i < points.length - 1; i += 1) {
    const a = points[i];
    const b = points[i + 1];
    if (a && b) total += Math.abs(b.x - a.x) + Math.abs(b.y - a.y);
  }
  const target = total * 0.5;
  let acc = 0;
  for (let i = 0; i < points.length - 1; i += 1) {
    const a = points[i];
    const b = points[i + 1];
    if (!a || !b) continue;
    const len = Math.abs(b.x - a.x) + Math.abs(b.y - a.y);
    if (acc + len >= target && len > EPS) {
      const t = (target - acc) / len;
      return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
    }
    acc += len;
  }
  return points[0] ?? { x: 0, y: 0 };
}

function buildDetailLabel(edge: RenderedEdge, model: SemanticModel): string {
  if (edge.underlyingRelationIds.length !== 1) {
    return edge.badgeText;
  }
  const relId = edge.underlyingRelationIds[0];
  const rel = relId !== undefined ? model.relations[relId] : undefined;
  if (rel === undefined) return edge.badgeText;

  const parts: string[] = [];
  if (rel.protocol !== undefined) parts.push(rel.protocol);
  if (rel.label !== undefined) parts.push(rel.label);
  if (rel.timeoutMs !== undefined) parts.push(`${rel.timeoutMs}ms`);
  if (rel.cardinality !== undefined) parts.push(rel.cardinality);
  return parts.length > 0 ? parts.join(' · ') : edge.badgeText;
}

export const EdgeLayer = React.memo(function EdgeLayer({
  model,
  edges,
  routing,
  lod,
  theme,
  styleMode = 'engineering',
  viewStyle,
  viewEdges,
  crossingStyle,
  selectedEdgeId,
  flowLensActive,
  edgeDragPreview,
  manualWaypointEdgeIds,
  edgeDiffStatusMap,
  canvasInteractionMode = 'select',
  onSelectEdge,
  onDoubleClickEdge,
  onSegmentPointerDown,
  onEdgeContextMenu,
}: EdgeLayerProps) {
  const isDark = theme === 'dark';
  const isSketch = styleMode === 'sketch';
  const isEditorial = styleMode === 'editorial';
  const haloBg = isSketch
    ? isDark
      ? '#1B1D26'
      : '#FFFEFA'
    : isEditorial
      ? isDark
        ? '#0B0F17'
        : '#FAFAFA'
      : isDark
        ? '#0B0F17'
        : '#F8FAFC';
  const resolvedCornerRadius = viewStyle?.cornerRadius ?? (isEditorial ? 11 : CORNER_RADIUS);
  const haloBorder = isSketch
    ? isDark
      ? '#64748B'
      : '#64748B'
    : isDark
      ? '#1E293B'
      : '#CBD5E1';
  const badgeTextColor = isDark ? '#CBD5E1' : '#334155';
  const highlightAccent = isDark ? '#38BDF8' : '#0284C7';

  const crossingsByEdge = new Map<string, SegmentCrossing[]>();
  for (const c of routing.crossings) {
    const list = crossingsByEdge.get(c.horizontalEdgeId);
    if (list === undefined) {
      crossingsByEdge.set(c.horizontalEdgeId, [c]);
    } else {
      list.push(c);
    }
  }

  const orderedEdges = [...edges]
    .filter((e) => !e.hidden)
    .sort((a, b) => {
      const aDiffRank = edgeDiffStatusMap?.has(a.id) ? 1 : 0;
      const bDiffRank = edgeDiffStatusMap?.has(b.id) ? 1 : 0;
      const aRank =
        (a.id === selectedEdgeId || edgeDragPreview?.edgeId === a.id ? 2 : 0) +
        (a.highlighted ? 1 : 0) +
        aDiffRank;
      const bRank =
        (b.id === selectedEdgeId || edgeDragPreview?.edgeId === b.id ? 2 : 0) +
        (b.highlighted ? 1 : 0) +
        bDiffRank;
      return aRank - bRank;
    });

  return (
    <g data-layer="edges">
      {orderedEdges.map((edge) => {
        const routed = routing.paths[edge.id];
        if (routed === undefined || routed.points.length < 2) return null;

        const isDraggingThis = edgeDragPreview?.edgeId === edge.id;
        const activePoints = isDraggingThis ? edgeDragPreview.points : routed.points;
        const labelPoint = isDraggingThis
          ? computePreviewLabelPoint(activePoints)
          : routed.labelPoint;

        const isSelected = edge.id === selectedEdgeId || isDraggingThis;
        const isHighlighted = edge.highlighted;
        const hasManualWaypoints = manualWaypointEdgeIds.has(edge.id);
        const edgeDiff = edgeDiffStatusMap?.get(edge.id);
        const edgeStyle = viewEdges?.[edge.id]?.style;
        const singleRel =
          edge.underlyingRelationIds.length === 1 && edge.underlyingRelationIds[0] !== undefined
            ? model.relations[edge.underlyingRelationIds[0]]
            : undefined;
        const isBidirectional = singleRel?.bidirectional === true;
        const strokeColor = isSelected
          ? getEdgeStrokeColor(edge.kind, theme, isHighlighted, true, isEditorial)
          : edgeDiff === 'added'
            ? '#10B981'
            : edgeDiff === 'modified'
              ? '#F59E0B'
              : edgeStyle?.color ??
                getEdgeStrokeColor(edge.kind, theme, isHighlighted, false, isEditorial);
        const dashArray = getEdgeDashArray(edge.kind, edgeStyle?.strokeStyle);
        const resolvedStrokeWidth =
          (edgeStyle?.strokeWidth ??
            (isSelected ? 2.3 : isHighlighted ? 2.0 : isEditorial ? 1.35 : 1.5)) +
          (isSketch ? 0.55 : 0);
        const edgeCrossings = isDraggingThis ? [] : (crossingsByEdge.get(edge.id) ?? []);
        const d = buildOrthogonalSvgPath(
          activePoints,
          edgeCrossings,
          crossingStyle,
          resolvedCornerRadius,
        );
        // 草图风优先使用纯矢量手绘路径，彻底规避 SVG objectBoundingBox 滤镜把纯水平/垂直直线裁剪消失的缺陷
        const useVectorSketch = isSketch && edgeCrossings.length === 0;
        const sketchPaths = useVectorSketch
          ? buildSketchPolylinePaths(activePoints, `edge:${edge.id}`, 0.85)
          : null;
        let hasNonZeroBbox = false;
        if (isSketch && !useVectorSketch && activePoints.length >= 2) {
          let minX = Number.POSITIVE_INFINITY;
          let maxX = Number.NEGATIVE_INFINITY;
          let minY = Number.POSITIVE_INFINITY;
          let maxY = Number.NEGATIVE_INFINITY;
          for (const pt of activePoints) {
            if (pt.x < minX) minX = pt.x;
            if (pt.x > maxX) maxX = pt.x;
            if (pt.y < minY) minY = pt.y;
            if (pt.y > maxY) maxY = pt.y;
          }
          hasNonZeroBbox = maxX - minX > 1 && maxY - minY > 1;
        }
        const arrowD = buildArrowHeadPath(activePoints, routed.targetStub, false);
        const startArrowD = isBidirectional
          ? buildArrowHeadPath(activePoints, routed.sourceStub, true)
          : '';

        const rawLabelText = lod === 'detail' ? buildDetailLabel(edge, model) : edge.badgeText;
        const labelText =
          edgeDiff === 'added'
            ? `+ ${rawLabelText || 'NEW'}`
            : edgeDiff === 'modified'
              ? `~ ${rawLabelText || 'MOD'}`
              : rawLabelText;
        const resolvedLabelStyle: EdgeLabelStyle =
          edgeStyle?.labelStyle ?? viewStyle?.edgeLabelStyle ?? (isEditorial ? 'inline' : 'pill');
        const showLabel =
          lod !== 'macro' &&
          labelText.trim() !== '' &&
          resolvedLabelStyle !== 'hidden';
        const stepBadgeText =
          edge.flowStepOrders.length > 0
            ? `#${edge.flowStepOrders.join(',')}`
            : null;
        const pillWidth = estimateEdgeBadgeWidth(labelText);
        const badgeStyle = getEdgeBadgeStyle(
          edge.kind,
          theme,
          isSelected || isHighlighted,
          edgeDiff,
        );
        const inlineLabelColor = isSelected
          ? highlightAccent
          : edgeStyle?.color ??
            (edge.kind === 'data_rw' && isEditorial
              ? isDark
                ? '#93C5FD'
                : '#1D4ED8'
              : isDark
                ? '#CBD5E1'
                : '#475569');

        const passThroughEdge = canvasInteractionMode === 'draw' || canvasInteractionMode === 'pan';

        return (
          <g
            key={edge.id}
            data-edge-id={edge.id}
            opacity={edge.dimmed ? 0.15 : 1}
            pointerEvents={passThroughEdge ? 'none' : undefined}
            style={{ transition: isDraggingThis ? undefined : 'opacity 140ms ease' }}
            onContextMenu={(e) => onEdgeContextMenu(e, edge.id)}
          >
            {/* 分段热区：支持点击选中 + 直接拖拽水平/垂直边段（Segment Dragging） */}
            {activePoints.slice(0, -1).map((ptA, segIdx) => {
              const ptB = activePoints[segIdx + 1];
              if (ptB === undefined) return null;
              const isHoriz = Math.abs(ptA.y - ptB.y) < EPS;
              const isVert = Math.abs(ptA.x - ptB.x) < EPS;
              const segCursor =
                canvasInteractionMode === 'connect'
                  ? 'crosshair'
                  : isHoriz
                    ? 'ns-resize'
                    : isVert
                      ? 'ew-resize'
                      : 'pointer';

              return (
                <line
                  key={`seg-${segIdx}`}
                  x1={ptA.x}
                  y1={ptA.y}
                  x2={ptB.x}
                  y2={ptB.y}
                  stroke="transparent"
                  strokeWidth={14}
                  style={{ cursor: segCursor }}
                  onPointerDown={(e) => onSegmentPointerDown(e, edge.id, segIdx, activePoints)}
                  onClick={(e) => {
                    e.stopPropagation();
                    onSelectEdge(edge.id);
                  }}
                  onDoubleClick={(e) => {
                    e.stopPropagation();
                    onDoubleClickEdge?.(edge.id);
                  }}
                />
              );
            })}

            {/* 主干正交线（草图风使用纯矢量双笔触，彻底避免纯水平/垂直线被滤镜裁剪消失） */}
            <path
              d={sketchPaths !== null ? sketchPaths.primary : d}
              fill="none"
              stroke={strokeColor}
              strokeWidth={resolvedStrokeWidth}
              strokeDasharray={dashArray}
              strokeLinecap="round"
              strokeLinejoin="round"
              filter={isSketch && !useVectorSketch && hasNonZeroBbox ? 'url(#arch-sketch-stroke)' : undefined}
              pointerEvents="none"
            />
            {isSketch && (
              <path
                d={sketchPaths !== null ? sketchPaths.secondary : d}
                fill="none"
                stroke={strokeColor}
                strokeWidth={1.1}
                strokeOpacity={0.35}
                strokeDasharray={dashArray}
                strokeLinecap="round"
                strokeLinejoin="round"
                transform={sketchPaths !== null ? undefined : 'translate(1, 0.8)'}
                filter={!useVectorSketch && hasNonZeroBbox ? 'url(#arch-sketch-stroke)' : undefined}
                pointerEvents="none"
              />
            )}

            {/* 手动拐点微圆点标记（仅选中或拖拽时显示，保持纯净画布克制感） */}
            {isSelected &&
              hasManualWaypoints &&
              activePoints.slice(1, -1).map((wp, idx) => (
                <circle
                  key={`wp-${idx}`}
                  cx={wp.x}
                  cy={wp.y}
                  r={3.2}
                  fill={haloBg}
                  stroke={highlightAccent}
                  strokeWidth={1.5}
                  pointerEvents="none"
                />
              ))}

            {/* Flow Lens 单向脉冲流向动画 */}
            {flowLensActive && isHighlighted && (
              <path
                d={d}
                fill="none"
                stroke={isDark ? '#E0F2FE' : '#0369A1'}
                strokeWidth={2.2}
                strokeLinecap="round"
                className="flow-pulse-edge"
                pointerEvents="none"
              />
            )}

            {/* 终点箭头（及双向关系起点箭头） */}
            {arrowD !== '' && (
              <path
                d={arrowD}
                fill={strokeColor}
                filter={isSketch ? 'url(#arch-sketch-stroke)' : undefined}
                pointerEvents="none"
              />
            )}
            {startArrowD !== '' && (
              <path
                d={startArrowD}
                fill={strokeColor}
                filter={isSketch ? 'url(#arch-sketch-stroke)' : undefined}
                pointerEvents="none"
              />
            )}

            {/* 连线标签：支持极简无框斜体光晕文字（inline）与胶囊徽章（pill）两种风格 */}
            {showLabel && (
              <g
                transform={
                  isSketch
                    ? `translate(${labelPoint.x}, ${labelPoint.y}) rotate(-1.4)`
                    : `translate(${labelPoint.x}, ${labelPoint.y})`
                }
                style={{
                  cursor: canvasInteractionMode === 'connect' ? 'crosshair' : 'pointer',
                  fontFamily: isSketch ? SKETCH_FONT_STACK : undefined,
                }}
                onPointerDown={(e) => {
                  if (canvasInteractionMode === 'select') {
                    e.stopPropagation();
                  }
                }}
                onClick={(e) => {
                  e.stopPropagation();
                  onSelectEdge(edge.id);
                }}
                onDoubleClick={(e) => {
                  e.stopPropagation();
                  onDoubleClickEdge?.(edge.id);
                }}
              >
                {resolvedLabelStyle === 'inline' ? (
                  <>
                    <rect
                      x={-pillWidth / 2}
                      y={-9}
                      width={pillWidth}
                      height={18}
                      fill="transparent"
                    />
                    <text
                      x={0}
                      y={0.25}
                      textAnchor="middle"
                      dominantBaseline="central"
                      fill={inlineLabelColor}
                      stroke={haloBg}
                      strokeWidth={5.5}
                      strokeLinejoin="round"
                      paintOrder="stroke"
                      fontSize={10.5}
                      fontStyle="italic"
                      fontWeight={edge.isConsolidated || edge.isRolledUp || isSelected ? 600 : 500}
                      className={isSketch ? undefined : 'font-sans'}
                    >
                      {labelText}
                    </text>
                  </>
                ) : (
                  <>
                    {/* 极细画布底色外圈，让连线进入胶囊边缘更干脆利落 */}
                    {!isSketch && (
                      <rect
                        x={-pillWidth / 2 - 2}
                        y={-10}
                        width={pillWidth + 4}
                        height={20}
                        rx={10}
                        fill={haloBg}
                        pointerEvents="none"
                      />
                    )}
                    <rect
                      x={-pillWidth / 2}
                      y={-8.5}
                      width={pillWidth}
                      height={17}
                      rx={8.5}
                      fill={isSketch ? haloBg : badgeStyle.bg}
                      stroke={
                        isSketch
                          ? isSelected || isHighlighted
                            ? highlightAccent
                            : haloBorder
                          : edgeStyle?.color ?? badgeStyle.border
                      }
                      strokeWidth={isSketch ? 1.3 : isSelected || isHighlighted ? 1.25 : 0.85}
                      filter={isSketch ? 'url(#arch-sketch-stroke)' : undefined}
                    />
                    <text
                      x={0}
                      y={0.25}
                      textAnchor="middle"
                      dominantBaseline="central"
                      fill={
                        isSketch
                          ? isSelected || isHighlighted
                            ? highlightAccent
                            : badgeTextColor
                          : edgeStyle?.color ?? badgeStyle.text
                      }
                      fontSize={isSketch ? 10 : 9.5}
                      letterSpacing={isSketch ? undefined : '0.02em'}
                      fontWeight={edge.isConsolidated || edge.isRolledUp || isSelected ? 600 : 500}
                      className={isSketch ? undefined : 'font-mono'}
                    >
                      {labelText}
                    </text>
                  </>
                )}

                {stepBadgeText !== null && (
                  <g transform={`translate(${pillWidth / 2 + 12}, 0)`}>
                    <rect
                      x={-13}
                      y={-9.5}
                      width={26}
                      height={19}
                      rx={9.5}
                      fill={highlightAccent}
                    />
                    <text
                      x={0}
                      y={3.5}
                      textAnchor="middle"
                      fill={isDark ? '#0B0F17' : '#FFFFFF'}
                      fontSize={9.5}
                      fontWeight={700}
                      className="font-mono"
                    >
                      {stepBadgeText}
                    </text>
                  </g>
                )}
              </g>
            )}
          </g>
        );
      })}
    </g>
  );
});
