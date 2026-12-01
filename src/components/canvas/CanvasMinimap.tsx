import React, { useMemo, useRef } from 'react';
import { X } from 'lucide-react';
import { measureCardBounds } from '../../core/engine/router';
import { ENTITY_ACCENT_COLORS } from '../../core/schema/constants';
import type { SemanticModel, ViewDocument, ViewportState } from '../../core/schema/types';
import { useWorkspaceStore } from '../../store/useWorkspaceStore';

interface CanvasMinimapProps {
  model: SemanticModel;
  view: ViewDocument;
  visibleNodeIds: string[];
  viewport: ViewportState;
  theme: 'dark' | 'light';
  bottomOffset: number;
  onPanTo: (nextViewport: ViewportState) => void;
  onClose: () => void;
}

const MINI_W = 216;
const MINI_H = 128;
const PAD = 32;

export function CanvasMinimap({
  model,
  view,
  visibleNodeIds,
  viewport,
  theme,
  bottomOffset,
  onPanTo,
  onClose,
}: CanvasMinimapProps) {
  const dragBoxRef = useRef<{ left: number; top: number; width: number; height: number } | null>(null);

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
      const b = measureCardBounds(ent, node.x, node.y, 'standard', node.collapsed ?? false);
      const w = node.width ?? b.width;
      const h = node.height ?? b.height;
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
  }, [model.entities, view.nodes, visibleNodeIds]);

  const winW = typeof window !== 'undefined' ? window.innerWidth : 1440;
  const winH = typeof window !== 'undefined' ? window.innerHeight : 900;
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
    const rect = e.currentTarget.getBoundingClientRect();
    dragBoxRef.current = { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
    e.currentTarget.setPointerCapture(e.pointerId);
    panFromClient(e.clientX, e.clientY, dragBoxRef.current);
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

  const hasRightPanel = useWorkspaceStore(
    (s) =>
      (s.inspectorOpen && (s.selectedEntityId !== null || s.selectedEdgeId !== null)) ||
      (s.flowEditorOpen && s.activeFlowId !== null),
  );
  const isDark = theme === 'dark';

  return (
    <div
      data-testid="canvas-minimap"
      style={{
        bottom: `${bottomOffset}px`,
        right: `${hasRightPanel ? 304 : 16}px`,
      }}
      className={`fixed z-30 overflow-hidden rounded-xl border backdrop-blur-xl select-none ${
        isDark
          ? 'border-[#1F2937] bg-[#0F172A]/90 text-slate-300 shadow-2xl shadow-black/50'
          : 'border-slate-200 bg-white/95 text-slate-700 shadow-xl shadow-slate-900/10'
      }`}
    >
      <div
        className={`flex items-center justify-between border-b px-2.5 py-1 font-mono text-[10px] ${
          isDark ? 'border-slate-800 text-slate-400' : 'border-slate-200 text-slate-500'
        }`}
      >
        <span>概览导航 · {visibleNodeIds.length} 节点</span>
        <button
          type="button"
          onClick={onClose}
          className="rounded p-0.5 opacity-60 hover:bg-slate-500/20 hover:opacity-100"
          title="隐藏概览图 (M)"
        >
          <X className="h-3 w-3" />
        </button>
      </div>
      <svg
        width={MINI_W}
        height={MINI_H}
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
            width={Math.max(3, r.w * layout.scale)}
            height={Math.max(2.5, r.h * layout.scale)}
            rx={1.5}
            fill={r.color}
            fillOpacity={isDark ? 0.72 : 0.78}
          />
        ))}
        <rect
          x={vpMiniX}
          y={vpMiniY}
          width={vpMiniW}
          height={vpMiniH}
          rx={2}
          fill={isDark ? 'rgba(56,189,248,0.12)' : 'rgba(2,132,199,0.12)'}
          stroke={isDark ? '#38BDF8' : '#0284C7'}
          strokeWidth={1.2}
        />
      </svg>
    </div>
  );
}
