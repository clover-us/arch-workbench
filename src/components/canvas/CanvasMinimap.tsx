import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { ENTITY_ACCENT_COLORS } from '../../core/schema/constants';
import type {
  LodLevel,
  SemanticModel,
  ViewDocument,
  ViewportState,
} from '../../core/schema/types';
import { useWorkspaceStore } from '../../store/useWorkspaceStore';
import { useI18n } from '../../utils/i18n';
import { computeRightOverlayOffsetPx, measureNodeCardRect } from './canvasHelpers';

interface CanvasMinimapProps {
  model: SemanticModel;
  view: ViewDocument;
  visibleNodeIds: string[];
  lod?: LodLevel;
  relatedMemberIds?: ReadonlySet<string>;
  viewport: ViewportState;
  theme: 'dark' | 'light';
  bottomOffset: number;
  onPanTo: (nextViewport: ViewportState) => void;
  onClose: () => void;
}

const MINI_W = 204;
const MINI_H = 148;
const PAD = 36;

export function CanvasMinimap({
  model,
  view,
  visibleNodeIds,
  lod = 'standard',
  relatedMemberIds,
  viewport,
  theme,
  bottomOffset,
  onPanTo,
  onClose,
}: CanvasMinimapProps) {
  const { tr } = useI18n();
  const dragBoxRef = useRef<{ left: number; top: number; width: number; height: number } | null>(null);
  // 迷你图屏幕矩形缓存：仅在 pointerenter / 窗口尺寸变化时读取一次，
  // pointerdown 与 pointermove 都只用缓存；pointermove 内绝不 getBoundingClientRect。
  const svgRef = useRef<SVGSVGElement | null>(null);
  const svgRectRef = useRef<{ left: number; top: number; width: number; height: number } | null>(null);

  const cacheSvgRect = useCallback((): void => {
    const el = svgRef.current;
    if (el === null) return;
    const rect = el.getBoundingClientRect();
    svgRectRef.current = { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
  }, []);
  const [winSize, setWinSize] = useState<{ w: number; h: number }>(() => ({
    w: typeof window !== 'undefined' ? window.innerWidth : 1440,
    h: typeof window !== 'undefined' ? window.innerHeight : 900,
  }));

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onResize = (): void => {
      setWinSize({ w: window.innerWidth, h: window.innerHeight });
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const layout = useMemo(() => {
    const rects: Array<{ id: string; x: number; y: number; w: number; h: number; color: string }> = [];
    let minX = Number.POSITIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;

    for (const id of visibleNodeIds) {
      const ent = model.entities[id];
      const node = view.nodes[id];
      if (ent === undefined || node === undefined) continue;
      const b = measureNodeCardRect(ent, node, lod, relatedMemberIds);
      const w = b.width;
      const h = b.height;
      rects.push({
        id,
        x: node.x,
        y: node.y,
        w,
        h,
        color: ENTITY_ACCENT_COLORS[ent.kind],
      });
      if (node.x < minX) minX = node.x;
      if (node.y < minY) minY = node.y;
      if (node.x + w > maxX) maxX = node.x + w;
      if (node.y + h > maxY) maxY = node.y + h;
    }

    if (!Number.isFinite(minX)) {
      minX = 0;
      minY = 0;
      maxX = 1200;
      maxY = 800;
    }

    minX -= PAD;
    minY -= PAD;
    maxX += PAD;
    maxY += PAD;
    const worldW = Math.max(200, maxX - minX);
    const worldH = Math.max(150, maxY - minY);
    const scale = Math.min((MINI_W - 12) / worldW, (MINI_H - 12) / worldH);
    const offsetX = (MINI_W - worldW * scale) / 2 - minX * scale;
    const offsetY = (MINI_H - worldH * scale) / 2 - minY * scale;

    return { rects, scale, offsetX, offsetY };
  }, [lod, model.entities, relatedMemberIds, view.nodes, visibleNodeIds]);

  const winW = winSize.w;
  const winH = winSize.h;
  const vpWorldX = -viewport.x / viewport.zoom;
  const vpWorldY = -viewport.y / viewport.zoom;
  const vpWorldW = winW / viewport.zoom;
  const vpWorldH = winH / viewport.zoom;

  const vpMiniX = vpWorldX * layout.scale + layout.offsetX;
  const vpMiniY = vpWorldY * layout.scale + layout.offsetY;
  const vpMiniW = Math.max(12, vpWorldW * layout.scale);
  const vpMiniH = Math.max(8, vpWorldH * layout.scale);

  const panFromClient = (clientX: number, clientY: number, box: { left: number; top: number }): void => {
    const mx = clientX - box.left;
    const my = clientY - box.top;
    const worldX = (mx - layout.offsetX) / layout.scale;
    const worldY = (my - layout.offsetY) / layout.scale;
    onPanTo({
      x: Math.round(winW / 2 - worldX * viewport.zoom),
      y: Math.round(winH / 2 - worldY * viewport.zoom),
      zoom: viewport.zoom,
    });
  };

  const handlePointerDown = (e: React.PointerEvent<SVGSVGElement>): void => {
    e.stopPropagation();
    let box = svgRectRef.current;
    if (box === null) {
      // 降级路径：缓存未建立时只在 pointerdown 读取一次（红线禁止的是 pointermove 逐帧读取）
      cacheSvgRect();
      box = svgRectRef.current;
    }
    if (box === null) return;
    dragBoxRef.current = box;
    e.currentTarget.setPointerCapture(e.pointerId);
    panFromClient(e.clientX, e.clientY, box);
  };

  const handlePointerMove = (e: React.PointerEvent<SVGSVGElement>): void => {
    if (dragBoxRef.current === null) return;
    panFromClient(e.clientX, e.clientY, dragBoxRef.current);
  };

  const handlePointerUp = (e: React.PointerEvent<SVGSVGElement>): void => {
    dragBoxRef.current = null;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  };

  const flowEditorVisible = useWorkspaceStore(
    (s) => s.flowEditorOpen && s.activeFlowId !== null,
  );
  const inspectorVisible = useWorkspaceStore(
    (s) => s.inspectorOpen && (s.selectedEntityId !== null || s.selectedEdgeId !== null),
  );
  const inspectorWidth = useWorkspaceStore((s) => s.inspectorWidth);
  const rightOffset = computeRightOverlayOffsetPx({
    flowEditorVisible,
    inspectorVisible,
    inspectorWidth,
  });
  const isDark = theme === 'dark';
  const zoomPercent = Math.round(viewport.zoom * 100);

  // 迷你图尺寸固定，但窗口缩放 / 悬浮位置变化后其屏幕坐标会变，这里统一刷新缓存（非 pointermove）
  useEffect(() => {
    cacheSvgRect();
  }, [cacheSvgRect, winSize.w, winSize.h, bottomOffset, rightOffset]);

  return (
    <div
      data-testid="canvas-minimap"
      style={{
        bottom: `${bottomOffset}px`,
        right: `${rightOffset}px`,
      }}
      className={`group fixed z-30 overflow-hidden rounded-2xl border backdrop-blur-xl select-none ${
        isDark
          ? 'border-[#1F2937] bg-[#111827]/95 text-slate-300 shadow-[0_10px_30px_rgba(0,0,0,0.45)]'
          : 'border-slate-200/90 bg-white/95 text-slate-700 shadow-[0_8px_28px_rgba(15,23,42,0.10)]'
      }`}
    >
      {/* 极简无头卡片：悬停时显示缩放比/节点数；关闭按钮保持柔和可见以兼顾触控与可发现性 */}
      <div
        className={`pointer-events-none absolute left-2 top-1.5 z-10 rounded-md px-1.5 py-0.5 font-mono text-[9.5px] opacity-0 transition-opacity group-hover:opacity-100 ${
          isDark ? 'bg-[#0B0F17]/75 text-slate-300' : 'bg-white/85 text-slate-600'
        }`}
      >
        {tr(`${zoomPercent}% · ${visibleNodeIds.length} 节点`, `${zoomPercent}% · ${visibleNodeIds.length} nodes`)}
      </div>
      <button
        type="button"
        onClick={onClose}
        className={`absolute right-1.5 top-1.5 z-10 flex h-5 w-5 items-center justify-center rounded-full opacity-55 transition group-hover:opacity-90 hover:!opacity-100 ${
          isDark
            ? 'bg-[#0B0F17]/75 text-slate-300 hover:bg-slate-800'
            : 'bg-white/85 text-slate-500 hover:bg-slate-100 hover:text-slate-800'
        }`}
        title={tr('收起迷你概览图 (M)', 'Collapse Minimap (M)')}
        aria-label={tr('收起迷你概览图', 'Collapse Minimap')}
      >
        <X className="h-3 w-3" />
      </button>

      <svg
        ref={svgRef}
        width={MINI_W}
        height={MINI_H}
        onPointerEnter={cacheSvgRect}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        className="block cursor-crosshair"
      >
        {layout.rects.map((r) => (
          <rect
            key={r.id}
            x={r.x * layout.scale + layout.offsetX}
            y={r.y * layout.scale + layout.offsetY}
            width={Math.max(4, r.w * layout.scale)}
            height={Math.max(3, r.h * layout.scale)}
            rx={3}
            fill={r.color}
            fillOpacity={isDark ? 0.78 : 0.82}
          />
        ))}
        <rect
          x={vpMiniX}
          y={vpMiniY}
          width={vpMiniW}
          height={vpMiniH}
          rx={4}
          fill={isDark ? 'rgba(139,92,246,0.10)' : 'rgba(124,58,237,0.08)'}
          stroke={isDark ? 'rgba(167,139,250,0.65)' : 'rgba(124,58,237,0.45)'}
          strokeWidth={1.1}
        />
      </svg>
    </div>
  );
}
