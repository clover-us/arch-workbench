import React, { useEffect, useRef, useState } from 'react';
import { ENTITY_ACCENT_COLORS } from '../../core/schema/constants';
import type { Entity, EntityKind, LodLevel, NodeProjection } from '../../core/schema/types';
import {
  ER_CARD_HEADER_HEIGHT,
  ER_CARD_ROW_HEIGHT,
  getVisibleTableColumns,
  measureCardBounds,
} from '../../core/engine/router';
import type { StyleMode, ThemeMode } from '../../store/useWorkspaceStore';

export type CardPortSide = 'top' | 'right' | 'bottom' | 'left';

const SKETCH_FONT_STACK =
  "'Segoe Print', 'Bradley Hand', 'Comic Sans MS', 'KaiTi', 'STKaiti', cursive, sans-serif";

interface EntityCardProps {
  entity: Entity;
  node: NodeProjection;
  lod: LodLevel;
  theme: ThemeMode;
  styleMode?: StyleMode;
  selected: boolean;
  highlighted: boolean;
  dimmed: boolean;
  hasDrillDown: boolean;
  isConnectTarget?: boolean;
  isRenaming?: boolean;
  dragDx: number;
  dragDy: number;
  onPointerDown: (e: React.PointerEvent<SVGGElement>, entityId: string) => void;
  onDoubleClick: (e: React.MouseEvent<SVGGElement>, entityId: string) => void;
  onContextMenu: (e: React.MouseEvent<SVGGElement>, entityId: string) => void;
  onPortPointerDown?: (
    e: React.PointerEvent<SVGCircleElement>,
    entityId: string,
    side: CardPortSide,
    worldX: number,
    worldY: number,
  ) => void;
  onCommitRename?: (entityId: string, nextName: string) => void;
  onCancelRename?: () => void;
}

const KIND_SHORT_LABELS: Record<EntityKind, string> = {
  domain: 'DOMAIN',
  gateway: 'GATEWAY',
  service: 'SERVICE',
  component: 'COMPONENT',
  database: 'DATABASE',
  cache: 'CACHE',
  queue: 'QUEUE',
  table: 'TABLE',
  external: 'EXTERNAL',
};

function truncate(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text;
  return `${text.slice(0, Math.max(1, maxLen - 1))}…`;
}

function getEffectiveLod(viewLod: LodLevel, node: NodeProjection): LodLevel {
  if (node.lodOverride === 'compact') return 'macro';
  if (node.lodOverride === 'detail') return 'detail';
  return viewLod;
}

function getTierOrSlaBadge(entity: Entity): string | null {
  if (entity.kind === 'service') {
    const parts: string[] = [];
    if (entity.spec?.tier !== undefined) parts.push(entity.spec.tier);
    if (entity.spec?.sla !== undefined) parts.push(entity.spec.sla);
    return parts.length > 0 ? parts.join(' · ') : null;
  }
  if (entity.kind === 'gateway' && entity.spec?.sla !== undefined) {
    return entity.spec.sla;
  }
  if (entity.kind === 'database' && entity.spec?.topology !== undefined) {
    return entity.spec.topology;
  }
  if (entity.kind === 'queue' && entity.spec?.retention !== undefined) {
    return entity.spec.retention;
  }
  return null;
}

export const EntityCard = React.memo(function EntityCard({
  entity,
  node,
  lod,
  theme,
  styleMode = 'engineering',
  selected,
  highlighted,
  dimmed,
  hasDrillDown,
  isConnectTarget = false,
  isRenaming = false,
  dragDx,
  dragDy,
  onPointerDown,
  onDoubleClick,
  onContextMenu,
  onPortPointerDown,
  onCommitRename,
  onCancelRename,
}: EntityCardProps) {
  const [hovered, setHovered] = useState(false);
  const [draftName, setDraftName] = useState(entity.name);
  const renameInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (isRenaming) {
      setDraftName(entity.name);
      requestAnimationFrame(() => {
        renameInputRef.current?.focus();
        renameInputRef.current?.select();
      });
    }
  }, [isRenaming, entity.name]);
  const effectiveLod = getEffectiveLod(lod, node);
  const collapsed = node.collapsed === true;
  const measured = measureCardBounds(entity, node.x, node.y, effectiveLod, collapsed);
  const width = node.width ?? measured.width;
  const height = node.height ?? measured.height;

  const isDark = theme === 'dark';
  const isSketch = styleMode === 'sketch';
  const accent = ENTITY_ACCENT_COLORS[entity.kind];
  const cardBg = isSketch
    ? isDark
      ? '#1B1D26'
      : '#FFFEFA'
    : isDark
      ? '#111827'
      : '#FFFFFF';
  const headerSubBg = isSketch
    ? isDark
      ? '#212430'
      : '#F7F2E6'
    : isDark
      ? '#0F172A'
      : '#F8FAFC';
  const defaultBorder = isSketch
    ? isDark
      ? '#64748B'
      : '#475569'
    : isDark
      ? '#1F2937'
      : '#E2E8F0';
  const selectedBorder = isDark ? '#38BDF8' : '#0284C7';
  const textPrimary = isDark ? '#F1F5F9' : '#0F172A';
  const textSecondary = isDark ? '#94A3B8' : '#475569';
  const textMuted = isDark ? '#64748B' : '#94A3B8';
  const pillBg = isSketch
    ? isDark
      ? '#262A38'
      : '#F3ECE0'
    : isDark
      ? '#1E293B'
      : '#F1F5F9';
  const pillBorder = isSketch
    ? isDark
      ? '#475569'
      : '#94A3B8'
    : isDark
      ? '#334155'
      : '#CBD5E1';
  const dividerColor = isDark ? '#1F2937' : '#E2E8F0';

  const strokeColor = selected || highlighted ? selectedBorder : defaultBorder;
  const strokeWidth = isSketch
    ? selected
      ? 2.4
      : highlighted
        ? 2.1
        : 1.75
    : selected
      ? 1.8
      : highlighted
        ? 1.4
        : 1;

  const tx = node.x + dragDx;
  const ty = node.y + dragDy;
  const clipId = `clip-card-${entity.id}`;

  const renderTableCard = (): React.ReactNode => {
    const tableKind = entity.kind === 'table' ? (entity.spec?.tableKind ?? 'entity') : 'entity';

    if (effectiveLod === 'macro') {
      return (
        <>
          <text
            x={16}
            y={22}
            fill={accent}
            fontSize={9.5}
            fontWeight={600}
            className="font-mono uppercase"
          >
            TABLE · {tableKind}
          </text>
          <text
            x={16}
            y={40}
            fill={textPrimary}
            fontSize={14}
            fontWeight={600}
            className="font-mono"
          >
            {truncate(entity.name, 18)}
          </text>
        </>
      );
    }

    const { columns, hiddenCount } = getVisibleTableColumns(entity, effectiveLod, collapsed);

    return (
      <>
        {/* 表头背景 */}
        <rect
          x={3}
          y={0}
          width={width - 3}
          height={ER_CARD_HEADER_HEIGHT}
          fill={headerSubBg}
        />
        <text
          x={14}
          y={24}
          fill={textPrimary}
          fontSize={13}
          fontWeight={600}
          className="font-mono"
        >
          {truncate(entity.name, 20)}
        </text>
        <rect
          x={width - 66}
          y={11}
          width={54}
          height={18}
          rx={4}
          fill={pillBg}
          stroke={pillBorder}
          strokeWidth={0.75}
        />
        <text
          x={width - 39}
          y={23}
          textAnchor="middle"
          fill={accent}
          fontSize={9.5}
          fontWeight={600}
          className="font-mono"
        >
          {tableKind}
        </text>

        {!collapsed && (
          <>
            <line
              x1={3}
              y1={ER_CARD_HEADER_HEIGHT}
              x2={width}
              y2={ER_CARD_HEADER_HEIGHT}
              stroke={dividerColor}
              strokeWidth={1}
            />
            {columns.map((col, idx) => {
              const rowTop = ER_CARD_HEADER_HEIGHT + idx * ER_CARD_ROW_HEIGHT;
              const baselineY = rowTop + 16;
              const isPk = col.constraints?.includes('PK') ?? false;
              const isFk = col.constraints?.includes('FK') ?? false;
              const tagText = isPk ? 'PK' : isFk ? 'FK' : col.constraints?.[0] ?? '';
              const tagColor = isPk ? '#F59E0B' : isFk ? '#38BDF8' : textMuted;

              return (
                <g key={col.id}>
                  {idx > 0 && (
                    <line
                      x1={10}
                      y1={rowTop}
                      x2={width - 10}
                      y2={rowTop}
                      stroke={dividerColor}
                      strokeWidth={0.5}
                      strokeOpacity={0.6}
                    />
                  )}
                  {tagText !== '' && (
                    <text
                      x={14}
                      y={baselineY}
                      fill={tagColor}
                      fontSize={9}
                      fontWeight={700}
                      className="font-mono"
                    >
                      {tagText}
                    </text>
                  )}
                  <text
                    x={38}
                    y={baselineY}
                    fill={textPrimary}
                    fontSize={11}
                    className="font-mono"
                  >
                    {truncate(col.name, effectiveLod === 'detail' ? 16 : 14)}
                  </text>
                  {col.sensitive === true && (
                    <text
                      x={width - 102}
                      y={baselineY}
                      fill="#F59E0B"
                      fontSize={9}
                      fontWeight={600}
                      className="font-mono"
                    >
                      🔒PII
                    </text>
                  )}
                  <text
                    x={width - 12}
                    y={baselineY}
                    textAnchor="end"
                    fill={textSecondary}
                    fontSize={10}
                    className="font-mono"
                  >
                    {truncate(
                      effectiveLod === 'detail' && col.defaultValue !== undefined
                        ? `${col.dataType ?? ''} = ${col.defaultValue}`
                        : (col.dataType ?? ''),
                      effectiveLod === 'detail' ? 18 : 13,
                    )}
                  </text>
                </g>
              );
            })}

            {hiddenCount > 0 && (
              <text
                x={14}
                y={ER_CARD_HEADER_HEIGHT + columns.length * ER_CARD_ROW_HEIGHT + 16}
                fill={textMuted}
                fontSize={10}
                className="font-mono"
              >
                +{hiddenCount} more columns (zoom &gt; 125% for detail)
              </text>
            )}
          </>
        )}
      </>
    );
  };

  const renderArchitectureCard = (): React.ReactNode => {
    const kindLabel = KIND_SHORT_LABELS[entity.kind];
    const tierBadge = getTierOrSlaBadge(entity);

    if (effectiveLod === 'macro') {
      return (
        <>
          <text
            x={16}
            y={21}
            fill={accent}
            fontSize={9.5}
            fontWeight={600}
            letterSpacing="0.06em"
            className="font-mono uppercase"
          >
            {kindLabel}
          </text>
          <text
            x={16}
            y={42}
            fill={textPrimary}
            fontSize={14}
            fontWeight={600}
            className="font-sans"
          >
            {truncate(entity.name, 16)}
          </text>
        </>
      );
    }

    const techBadges = (entity.tech ?? []).slice(0, 2);

    if (effectiveLod === 'standard' || collapsed) {
      return (
        <>
          <text
            x={14}
            y={20}
            fill={accent}
            fontSize={9.5}
            fontWeight={600}
            letterSpacing="0.06em"
            className="font-mono uppercase"
          >
            {kindLabel}
          </text>

          {tierBadge !== null && (
            <text
              x={width - 12}
              y={20}
              textAnchor="end"
              fill={textMuted}
              fontSize={9.5}
              className="font-mono"
            >
              {truncate(tierBadge, 14)}
            </text>
          )}

          <text
            x={14}
            y={42}
            fill={textPrimary}
            fontSize={13.5}
            fontWeight={600}
            className="font-sans"
          >
            {truncate(entity.name, 20)}
          </text>

          {!collapsed && (
            <g transform="translate(14, 54)">
              {techBadges.map((tech, i) => {
                const prevLen = i === 0 ? 0 : (techBadges[0]?.length ?? 0) * 6.4 + 20;
                const pillW = Math.min(110, Math.max(46, tech.length * 6.4 + 14));
                return (
                  <g key={tech} transform={`translate(${prevLen}, 0)`}>
                    <rect
                      x={0}
                      y={0}
                      width={pillW}
                      height={19}
                      rx={4}
                      fill={pillBg}
                      stroke={pillBorder}
                      strokeWidth={0.75}
                    />
                    <text
                      x={7}
                      y={12.5}
                      fill={textSecondary}
                      fontSize={9.5}
                      className="font-mono"
                    >
                      {truncate(tech, 15)}
                    </text>
                  </g>
                );
              })}

              {hasDrillDown && (
                <g transform={`translate(${width - 70}, 0)`}>
                  <rect
                    x={0}
                    y={0}
                    width={44}
                    height={19}
                    rx={4}
                    fill={isDark ? 'rgba(56, 189, 248, 0.14)' : 'rgba(2, 132, 199, 0.1)'}
                    stroke={selectedBorder}
                    strokeWidth={0.75}
                  />
                  <text
                    x={22}
                    y={12.5}
                    textAnchor="middle"
                    fill={selectedBorder}
                    fontSize={9}
                    fontWeight={600}
                    className="font-mono"
                  >
                    ↘ ER
                  </text>
                </g>
              )}
            </g>
          )}
        </>
      );
    }

    // Detail LOD (> 1.25)
    let cursorY = 66;
    const specEntries = entity.spec !== undefined ? Object.entries(entity.spec).slice(0, 4) : [];
    const members = (entity.members ?? []).slice(0, 6);

    return (
      <>
        <text
          x={14}
          y={20}
          fill={accent}
          fontSize={9.5}
          fontWeight={600}
          letterSpacing="0.06em"
          className="font-mono uppercase"
        >
          {kindLabel}
        </text>
        {tierBadge !== null && (
          <text
            x={width - 12}
            y={20}
            textAnchor="end"
            fill={textMuted}
            fontSize={9.5}
            className="font-mono"
          >
            {truncate(tierBadge, 16)}
          </text>
        )}
        <text
          x={14}
          y={41}
          fill={textPrimary}
          fontSize={14}
          fontWeight={600}
          className="font-sans"
        >
          {truncate(entity.name, 24)}
        </text>
        {techBadges.length > 0 && (
          <text
            x={14}
            y={57}
            fill={textSecondary}
            fontSize={10}
            className="font-mono"
          >
            {techBadges.join(' · ')}
          </text>
        )}

        {entity.summary !== undefined && entity.summary.trim() !== '' && (() => {
          const y = cursorY + 14;
          cursorY += 30;
          return (
            <text
              x={14}
              y={y}
              fill={textSecondary}
              fontSize={10.5}
              className="font-sans"
            >
              {truncate(entity.summary, 28)}
            </text>
          );
        })()}

        {specEntries.length > 0 && (() => {
          const topY = cursorY + 4;
          cursorY += 10 + specEntries.length * 18;
          return (
            <g>
              <line x1={12} y1={topY} x2={width - 12} y2={topY} stroke={dividerColor} strokeWidth={0.8} />
              {specEntries.map(([k, v], idx) => (
                <g key={k} transform={`translate(14, ${topY + 15 + idx * 18})`}>
                  <text x={0} y={0} fill={textMuted} fontSize={9.5} className="font-mono">
                    {k}
                  </text>
                  <text
                    x={width - 28}
                    y={0}
                    textAnchor="end"
                    fill={textPrimary}
                    fontSize={9.5}
                    className="font-mono"
                  >
                    {truncate(String(v), 20)}
                  </text>
                </g>
              ))}
            </g>
          );
        })()}

        {members.length > 0 && (() => {
          const topY = cursorY + 4;
          cursorY += 20 + members.length * 20;
          return (
            <g>
              <line x1={12} y1={topY} x2={width - 12} y2={topY} stroke={dividerColor} strokeWidth={0.8} />
              <text
                x={14}
                y={topY + 14}
                fill={textMuted}
                fontSize={9}
                fontWeight={600}
                className="font-mono uppercase"
              >
                MEMBERS ({entity.members?.length ?? 0})
              </text>
              {members.map((m, idx) => (
                <g key={m.id} transform={`translate(14, ${topY + 32 + idx * 20})`}>
                  <text x={0} y={0} fill={textPrimary} fontSize={10} className="font-mono">
                    {truncate(m.name, 26)}
                  </text>
                  {m.partitions !== undefined && (
                    <text
                      x={width - 28}
                      y={0}
                      textAnchor="end"
                      fill={textMuted}
                      fontSize={9}
                      className="font-mono"
                    >
                      p:{m.partitions}
                    </text>
                  )}
                </g>
              ))}
            </g>
          );
        })()}

        {entity.links !== undefined && entity.links.length > 0 && (
          <g transform={`translate(14, ${cursorY + 14})`}>
            <text x={0} y={0} fill={selectedBorder} fontSize={9.5} className="font-mono">
              ↗ {entity.links.map((l) => l.label).join(' · ')}
            </text>
          </g>
        )}
      </>
    );
  };

  const showPorts = !dimmed && !isRenaming && (hovered || selected || isConnectTarget);
  const portPoints: Array<{ side: CardPortSide; cx: number; cy: number }> = [
    { side: 'top', cx: width / 2, cy: 0 },
    { side: 'right', cx: width, cy: height / 2 },
    { side: 'bottom', cx: width / 2, cy: height },
    { side: 'left', cx: 0, cy: height / 2 },
  ];

  return (
    <g
      data-entity-id={entity.id}
      transform={`translate(${tx}, ${ty})`}
      opacity={dimmed ? 0.15 : 1}
      style={{ cursor: isRenaming ? 'default' : 'grab', transition: 'opacity 140ms ease' }}
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      onPointerDown={(e) => onPointerDown(e, entity.id)}
      onDoubleClick={(e) => onDoubleClick(e, entity.id)}
      onContextMenu={(e) => onContextMenu(e, entity.id)}
    >
      <defs>
        <clipPath id={clipId}>
          <rect x={0} y={0} width={width} height={height} rx={8} ry={8} />
        </clipPath>
      </defs>

      {/* 选中 / 拖拽连线命中外圈微晕 */}
      {(selected || highlighted || isConnectTarget) && (
        <rect
          x={-4}
          y={-4}
          width={width + 8}
          height={height + 8}
          rx={11}
          ry={11}
          fill="none"
          stroke={isConnectTarget ? '#10B981' : selectedBorder}
          strokeOpacity={isConnectTarget ? 0.85 : selected ? 0.38 : 0.22}
          strokeWidth={isConnectTarget ? 2.5 : selected ? 3 : 2}
          pointerEvents="none"
        />
      )}

      {/* 手绘草图风专属：右下方 45° 斜线手绘投影 */}
      {isSketch && (
        <rect
          x={5}
          y={5}
          width={width}
          height={height}
          rx={12}
          ry={12}
          fill={isDark ? 'url(#arch-sketch-hatch-dark)' : 'url(#arch-sketch-hatch-light)'}
          stroke={defaultBorder}
          strokeOpacity={0.35}
          strokeWidth={1}
          filter="url(#arch-sketch-stroke)"
          pointerEvents="none"
        />
      )}

      {/* 卡片主体（草图风使用双笔触不规则手绘描边；工程风保持精密 1px 直线框） */}
      <rect
        x={0}
        y={0}
        width={width}
        height={height}
        rx={isSketch ? 12 : 8}
        ry={isSketch ? 12 : 8}
        fill={cardBg}
        stroke={isConnectTarget ? '#10B981' : strokeColor}
        strokeWidth={isConnectTarget ? 2 : strokeWidth}
        filter={isSketch ? 'url(#arch-sketch-stroke)' : undefined}
      />

      {/* 手绘草图风第二遍错位手绘复描（Excalidraw 双笔触质感） */}
      {isSketch && (
        <rect
          x={1.4}
          y={-1.1}
          width={width - 2.2}
          height={height + 1.8}
          rx={13}
          ry={11}
          fill="none"
          stroke={isConnectTarget ? '#10B981' : strokeColor}
          strokeOpacity={0.45}
          strokeWidth={1.1}
          filter="url(#arch-sketch-stroke)"
          pointerEvents="none"
        />
      )}

      {/* 裁剪内容 + 语义色条（草图风为宽荧光笔涂抹高光条 + 手写感字体） */}
      <g
        clipPath={`url(#${clipId})`}
        style={isSketch ? { fontFamily: SKETCH_FONT_STACK } : undefined}
      >
        {isSketch ? (
          <rect
            x={0}
            y={0}
            width={7}
            height={height}
            fill={accent}
            fillOpacity={0.78}
            filter="url(#arch-sketch-stroke)"
          />
        ) : (
          <rect x={0} y={0} width={3} height={height} fill={accent} />
        )}
        {entity.kind === 'table' ? renderTableCard() : renderArchitectureCard()}
      </g>

      {/* F2 原地重命名输入框 */}
      {isRenaming && (
        <foreignObject
          x={10}
          y={entity.kind === 'table' ? 6 : 20}
          width={Math.max(120, width - 20)}
          height={30}
          onPointerDown={(e) => e.stopPropagation()}
        >
          <input
            ref={renameInputRef}
            data-testid="entity-inline-rename-input"
            type="text"
            value={draftName}
            onChange={(e) => setDraftName(e.target.value)}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === 'Enter') {
                e.preventDefault();
                const trimmed = draftName.trim();
                if (trimmed !== '') onCommitRename?.(entity.id, trimmed);
                else onCancelRename?.();
              } else if (e.key === 'Escape') {
                e.preventDefault();
                onCancelRename?.();
              }
            }}
            onBlur={() => {
              const trimmed = draftName.trim();
              if (trimmed !== '' && trimmed !== entity.name) {
                onCommitRename?.(entity.id, trimmed);
              } else {
                onCancelRename?.();
              }
            }}
            className={`h-7 w-full rounded border px-2 text-xs font-semibold outline-none shadow-md ${
              isDark
                ? 'border-sky-400 bg-[#0B0F17] text-slate-100'
                : 'border-sky-500 bg-white text-slate-900'
            }`}
          />
        </foreignObject>
      )}

      {/* 四边悬浮连接句柄（Drag-to-Connect：拖至目标节点直接建线，拖至空白松手快速新建下游节点） */}
      {showPorts && onPortPointerDown !== undefined && (
        <g data-layer="card-ports">
          {portPoints.map((pt) => (
            <circle
              key={pt.side}
              data-testid={`port-handle-${entity.id}-${pt.side}`}
              cx={pt.cx}
              cy={pt.cy}
              r={5.5}
              fill={isDark ? '#0B0F17' : '#FFFFFF'}
              stroke={isConnectTarget ? '#10B981' : selectedBorder}
              strokeWidth={1.8}
              style={{ cursor: 'crosshair' }}
              onPointerDown={(e) => {
                e.stopPropagation();
                onPortPointerDown(e, entity.id, pt.side, tx + pt.cx, ty + pt.cy);
              }}
            >
              <title>拖拽连线（拖到空白处松手可快速新建下游节点）</title>
            </circle>
          ))}
        </g>
      )}
    </g>
  );
});
