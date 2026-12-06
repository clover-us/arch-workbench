import React from 'react';
import { Radar, RotateCcw, X } from 'lucide-react';
import type { RoutingResult } from '../../core/schema/types';
import { useWorkspaceStore } from '../../store/useWorkspaceStore';
import { useI18n } from '../../utils/i18n';
import { getCanvasOverlayLeftInsetPx } from './canvasHelpers';

interface RoutingXRayLayerProps {
  routing: RoutingResult;
}

/**
 * 隐藏路由调试透视层（SVG 世界坐标系内渲染）：
 * - 绝不出现在常驻工具栏或底部抽屉，仅通过 Cmd+K 或 Shift+X 显隐
 * - 渲染稀疏可见性网格、青色障碍膨胀框、端口 Stub 向量与琥珀色跨线探测环
 */
export const RoutingXRayLayer = React.memo(function RoutingXRayLayer({
  routing,
}: RoutingXRayLayerProps) {
  const { gridX, gridY, inflatedObstacles } = routing.debug;
  const minX = gridX[0];
  const maxX = gridX[gridX.length - 1];
  const minY = gridY[0];
  const maxY = gridY[gridY.length - 1];

  return (
    <g data-layer="routing-xray" pointerEvents="none">
      {/* 1. 稀疏正交可见性网格 */}
      {minX !== undefined && maxX !== undefined && minY !== undefined && maxY !== undefined && (
        <g opacity={0.28}>
          {gridX.map((x) => (
            <line
              key={`gx-${x}`}
              x1={x}
              y1={minY}
              x2={x}
              y2={maxY}
              stroke="#22D3EE"
              strokeWidth={0.65}
              strokeDasharray="3 4"
            />
          ))}
          {gridY.map((y) => (
            <line
              key={`gy-${y}`}
              x1={minX}
              y1={y}
              x2={maxX}
              y2={y}
              stroke="#22D3EE"
              strokeWidth={0.65}
              strokeDasharray="3 4"
            />
          ))}
        </g>
      )}

      {/* 2. 青色障碍膨胀框（Clearance） */}
      {inflatedObstacles.map(({ entityId, rect }) => (
        <g key={`obs-${entityId}`}>
          <rect
            x={rect.x}
            y={rect.y}
            width={rect.width}
            height={rect.height}
            rx={6}
            fill="rgba(34, 211, 238, 0.06)"
            stroke="#22D3EE"
            strokeOpacity={0.7}
            strokeWidth={1}
            strokeDasharray="4 3"
          />
        </g>
      ))}

      {/* 3. 端口引出 Stub 向量与锚点 */}
      {Object.values(routing.paths).map((path) => (
        <g key={`stub-${path.edgeId}`}>
          <line
            x1={path.sourcePort.x}
            y1={path.sourcePort.y}
            x2={path.sourceStub.x}
            y2={path.sourceStub.y}
            stroke="#38BDF8"
            strokeWidth={1.6}
          />
          <circle cx={path.sourcePort.x} cy={path.sourcePort.y} r={3} fill="#38BDF8" />
          <rect
            x={path.sourceStub.x - 2.5}
            y={path.sourceStub.y - 2.5}
            width={5}
            height={5}
            fill="#22D3EE"
          />

          <line
            x1={path.targetPort.x}
            y1={path.targetPort.y}
            x2={path.targetStub.x}
            y2={path.targetStub.y}
            stroke="#38BDF8"
            strokeWidth={1.6}
          />
          <circle cx={path.targetPort.x} cy={path.targetPort.y} r={3} fill="#38BDF8" />
          <rect
            x={path.targetStub.x - 2.5}
            y={path.targetStub.y - 2.5}
            width={5}
            height={5}
            fill="#22D3EE"
          />
        </g>
      ))}

      {/* 4. 琥珀色跨线桥探测环 */}
      {routing.crossings.map((c, idx) => (
        <g key={`xing-${c.horizontalEdgeId}-${c.verticalEdgeId}-${idx}`}>
          <circle
            cx={c.x}
            cy={c.y}
            r={9}
            fill="rgba(245, 158, 11, 0.14)"
            stroke="#F59E0B"
            strokeWidth={1.4}
            strokeDasharray="3 2"
          />
          <circle cx={c.x} cy={c.y} r={2.2} fill="#F59E0B" />
        </g>
      ))}
    </g>
  );
});

interface RoutingXRayTunerCardProps {
  gridCols: number;
  gridRows: number;
  crossingCount: number;
}

/**
 * Routing X-Ray 开启时在左下角浮现的轻量实时调参微卡（Clearance / Bend Penalty / Arc-Gap）
 */
export function RoutingXRayTunerCard({
  gridCols,
  gridRows,
  crossingCount,
}: RoutingXRayTunerCardProps) {
  const routingXRayEnabled = useWorkspaceStore((s) => s.routingXRayEnabled);
  const routerOptions = useWorkspaceStore((s) => s.routerOptions);
  const theme = useWorkspaceStore((s) => s.theme);
  const drawerOpen = useWorkspaceStore((s) => s.drawerOpen);
  const drawerHeight = useWorkspaceStore((s) => s.drawerHeight);
  const zenMode = useWorkspaceStore((s) => s.zenMode);
  const leftNavOpen = useWorkspaceStore((s) => s.leftNavOpen);

  const setRouterOptions = useWorkspaceStore((s) => s.setRouterOptions);
  const resetRouterOptions = useWorkspaceStore((s) => s.resetRouterOptions);
  const setRoutingXRay = useWorkspaceStore((s) => s.setRoutingXRay);
  const { tr } = useI18n();

  if (!routingXRayEnabled) return null;

  const isDark = theme === 'dark';
  const cardClass = isDark
    ? 'bg-[#111827]/95 border-cyan-500/40 text-slate-200 shadow-2xl shadow-black/60'
    : 'bg-white/95 border-cyan-600/40 text-slate-800 shadow-xl shadow-slate-900/15';
  const borderClass = isDark ? 'border-slate-800' : 'border-slate-200';
  const mutedText = isDark ? 'text-slate-400' : 'text-slate-500';
  const bottomPx = zenMode ? 16 : (drawerOpen ? drawerHeight + 88 : 88);
  // 左侧导轨/展开面板的唯一来源：收起 44+12=56，展开 44+264+12=320，Zen 16
  const leftPx = getCanvasOverlayLeftInsetPx({ leftNavOpen, zenMode });

  return (
    <div
      data-testid="routing-xray-tuner"
      style={{ bottom: `${bottomPx}px`, left: `${leftPx}px` }}
      className={`fixed z-30 w-64 rounded-xl border p-3 font-mono text-[11px] backdrop-blur-xl transition-[left,bottom] ${cardClass}`}
    >
      <div className={`flex items-center justify-between border-b pb-2 ${borderClass}`}>
        <div className="flex items-center gap-1.5 text-cyan-400">
          <Radar className="h-3.5 w-3.5" />
          <span className="font-semibold">Routing X-Ray</span>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={resetRouterOptions}
            className="rounded p-1 opacity-60 hover:bg-slate-500/20 hover:opacity-100"
            title={tr('重置路由默认参数', 'Reset default routing options')}
          >
            <RotateCcw className="h-3 w-3" />
          </button>
          <button
            type="button"
            onClick={() => setRoutingXRay(false)}
            className="rounded p-1 opacity-60 hover:bg-slate-500/20 hover:opacity-100"
            title={tr('隐藏透视层 (Shift+X)', 'Hide X-Ray overlay (Shift+X)')}
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* 稀疏网格遥测 */}
      <div className={`mt-2 flex items-center justify-between text-[10px] ${mutedText}`}>
        <span>Sparse Grid: {gridCols}×{gridRows}</span>
        <span className="text-amber-400">Crossings: {crossingCount}</span>
      </div>

      <div className="mt-2.5 space-y-2.5">
        {/* Clearance 膨胀边距 */}
        <label className="block">
          <div className="flex items-center justify-between text-[10.5px]">
            <span className={mutedText}>Clearance</span>
            <span className="text-cyan-400">{routerOptions.clearance}px</span>
          </div>
          <input
            type="range"
            min={8}
            max={48}
            step={2}
            value={routerOptions.clearance}
            onChange={(e) => setRouterOptions({ clearance: Number(e.target.value) })}
            className="mt-1 h-1.5 w-full cursor-pointer accent-cyan-400"
          />
        </label>

        {/* Bend Penalty 拐弯惩罚 */}
        <label className="block">
          <div className="flex items-center justify-between text-[10.5px]">
            <span className={mutedText}>Bend Penalty</span>
            <span className="text-cyan-400">{routerOptions.bendPenalty}</span>
          </div>
          <input
            type="range"
            min={0}
            max={200}
            step={10}
            value={routerOptions.bendPenalty}
            onChange={(e) => setRouterOptions({ bendPenalty: Number(e.target.value) })}
            className="mt-1 h-1.5 w-full cursor-pointer accent-cyan-400"
          />
        </label>

        {/* Arc / Gap 跨线样式切换 */}
        <div>
          <div className={`mb-1 text-[10.5px] ${mutedText}`}>Crossing Style</div>
          <div className={`grid grid-cols-2 gap-1 rounded-lg border p-0.5 ${borderClass}`}>
            <button
              type="button"
              onClick={() => setRouterOptions({ crossingStyle: 'arc' })}
              className={`rounded-md py-1 text-[10.5px] transition ${
                routerOptions.crossingStyle === 'arc'
                  ? 'bg-cyan-500/20 text-cyan-400 font-semibold'
                  : `${mutedText} hover:bg-slate-500/15`
              }`}
            >
              {tr('Arc 微弧桥', 'Arc Bridge')}
            </button>
            <button
              type="button"
              onClick={() => setRouterOptions({ crossingStyle: 'gap' })}
              className={`rounded-md py-1 text-[10.5px] transition ${
                routerOptions.crossingStyle === 'gap'
                  ? 'bg-cyan-500/20 text-cyan-400 font-semibold'
                  : `${mutedText} hover:bg-slate-500/15`
              }`}
            >
              {tr('Gap 断口', 'Gap Break')}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
