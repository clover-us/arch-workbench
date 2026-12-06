import React, { useEffect, useRef, useState } from 'react';
import type { GroupTone, VisualGroup } from '../../core/schema/types';
import type { StyleMode, ThemeMode } from '../../store/useWorkspaceStore';
import { useI18n } from '../../utils/i18n';

const SKETCH_FONT_STACK =
  "'Segoe Print', 'Bradley Hand', 'Comic Sans MS', 'KaiTi', 'STKaiti', cursive, sans-serif";

export type GroupResizeCorner = 'nw' | 'ne' | 'sw' | 'se';

export interface GroupDragTransient {
  groupId: string;
  x: number;
  y: number;
  width: number;
  height: number;
  mode?: 'move' | 'resize';
  dx?: number;
  dy?: number;
  containedNodeIds?: readonly string[];
}

interface VisualGroupLayerProps {
  groups: VisualGroup[];
  theme: ThemeMode;
  styleMode?: StyleMode;
  dragTransient?: GroupDragTransient | null;
  renamingGroupId?: string | null;
  groupL2BadgeMap?: Record<string, { hasL2View: boolean; isDomain: boolean; domainName?: string }>;
  interactionBlocked?: boolean;
  onGroupMovePointerDown?: (
    e: React.PointerEvent<SVGGElement>,
    group: VisualGroup,
  ) => void;
  onGroupResizePointerDown?: (
    e: React.PointerEvent<SVGRectElement>,
    group: VisualGroup,
    corner: GroupResizeCorner,
  ) => void;
  onGroupContextMenu?: (
    e: React.MouseEvent<SVGElement>,
    group: VisualGroup,
  ) => void;
  onOpenGroupL2?: (groupId: string) => void;
  onStartRenameGroup?: (groupId: string) => void;
  onCommitRenameGroup?: (groupId: string, nextTitle: string) => void;
  onCancelRenameGroup?: () => void;
}

interface TonePalette {
  fill: string;
  stroke: string;
  badgeFill: string;
  text: string;
}

const DARK_TONES: Record<GroupTone, TonePalette> = {
  neutral: {
    fill: 'rgba(148, 163, 184, 0.04)',
    stroke: 'rgba(148, 163, 184, 0.22)',
    badgeFill: 'rgba(30, 41, 59, 0.92)',
    text: '#94A3B8',
  },
  blue: {
    fill: 'rgba(56, 189, 248, 0.045)',
    stroke: 'rgba(56, 189, 248, 0.28)',
    badgeFill: 'rgba(15, 23, 42, 0.94)',
    text: '#7DD3FC',
  },
  emerald: {
    fill: 'rgba(16, 185, 129, 0.045)',
    stroke: 'rgba(16, 185, 129, 0.28)',
    badgeFill: 'rgba(15, 23, 42, 0.94)',
    text: '#6EE7B7',
  },
  amber: {
    fill: 'rgba(245, 158, 11, 0.045)',
    stroke: 'rgba(245, 158, 11, 0.28)',
    badgeFill: 'rgba(15, 23, 42, 0.94)',
    text: '#FCD34D',
  },
  rose: {
    fill: 'rgba(244, 63, 94, 0.045)',
    stroke: 'rgba(244, 63, 94, 0.28)',
    badgeFill: 'rgba(15, 23, 42, 0.94)',
    text: '#FDA4AF',
  },
  violet: {
    fill: 'rgba(139, 92, 246, 0.045)',
    stroke: 'rgba(139, 92, 246, 0.28)',
    badgeFill: 'rgba(15, 23, 42, 0.94)',
    text: '#C4B5FD',
  },
};

const LIGHT_TONES: Record<GroupTone, TonePalette> = {
  neutral: {
    fill: 'rgba(100, 116, 139, 0.05)',
    stroke: 'rgba(100, 116, 139, 0.28)',
    badgeFill: 'rgba(248, 250, 252, 0.96)',
    text: '#475569',
  },
  blue: {
    fill: 'rgba(2, 132, 199, 0.045)',
    stroke: 'rgba(2, 132, 199, 0.28)',
    badgeFill: 'rgba(248, 250, 252, 0.96)',
    text: '#0369A1',
  },
  emerald: {
    fill: 'rgba(5, 150, 105, 0.045)',
    stroke: 'rgba(5, 150, 105, 0.28)',
    badgeFill: 'rgba(248, 250, 252, 0.96)',
    text: '#047857',
  },
  amber: {
    fill: 'rgba(217, 119, 6, 0.045)',
    stroke: 'rgba(217, 119, 6, 0.28)',
    badgeFill: 'rgba(248, 250, 252, 0.96)',
    text: '#B45309',
  },
  rose: {
    fill: 'rgba(225, 29, 72, 0.045)',
    stroke: 'rgba(225, 29, 72, 0.28)',
    badgeFill: 'rgba(248, 250, 252, 0.96)',
    text: '#BE123C',
  },
  violet: {
    fill: 'rgba(124, 58, 237, 0.045)',
    stroke: 'rgba(124, 58, 237, 0.28)',
    badgeFill: 'rgba(248, 250, 252, 0.96)',
    text: '#6D28D9',
  },
};

export const VisualGroupLayer = React.memo(function VisualGroupLayer({
  groups,
  theme,
  styleMode = 'engineering',
  dragTransient = null,
  renamingGroupId = null,
  groupL2BadgeMap,
  interactionBlocked = false,
  onGroupMovePointerDown,
  onGroupResizePointerDown,
  onGroupContextMenu,
  onOpenGroupL2,
  onStartRenameGroup,
  onCommitRenameGroup,
  onCancelRenameGroup,
}: VisualGroupLayerProps) {
  const { tr } = useI18n();
  const [hoveredGroupId, setHoveredGroupId] = useState<string | null>(null);
  const [draftTitle, setDraftTitle] = useState('');
  const inputRef = useRef<HTMLInputElement | null>(null);
  const renameCommittedRef = useRef(false);

  useEffect(() => {
    if (renamingGroupId !== null) {
      renameCommittedRef.current = false;
      const target = groups.find((g) => g.id === renamingGroupId);
      const liveTitle =
        target !== undefined
          ? (groupL2BadgeMap?.[target.id]?.domainName ?? target.title)
          : '';
      setDraftTitle(liveTitle);
      requestAnimationFrame(() => {
        inputRef.current?.focus();
        inputRef.current?.select();
      });
    }
  }, [renamingGroupId, groups, groupL2BadgeMap]);

  if (groups.length === 0) return null;

  const isDark = theme === 'dark';
  const isSketch = styleMode === 'sketch';
  const paletteMap = isDark ? DARK_TONES : LIGHT_TONES;
  const sorted = [...groups].sort((a, b) => (a.zIndex ?? 0) - (b.zIndex ?? 0));

  return (
    <g data-layer="visual-groups" pointerEvents={interactionBlocked ? 'none' : undefined}>
      {sorted.map((group) => {
        const tone: GroupTone = group.tone ?? 'neutral';
        const palette = paletteMap[tone];
        const preview = dragTransient?.groupId === group.id ? dragTransient : null;
        const gx = preview?.x ?? group.x;
        const gy = preview?.y ?? group.y;
        const gw = preview?.width ?? group.width;
        const gh = preview?.height ?? group.height;
        const displayTitle = groupL2BadgeMap?.[group.id]?.domainName ?? group.title;
        const titleWidth = Math.max(88, displayTitle.length * 8 + 24);
        const isHovered = hoveredGroupId === group.id || preview !== null;
        const isRenaming = renamingGroupId === group.id;

        const corners: Array<{
          corner: GroupResizeCorner;
          x: number;
          y: number;
          cursor: string;
        }> = [
          { corner: 'nw', x: -4, y: -4, cursor: 'nwse-resize' },
          { corner: 'ne', x: gw - 4, y: -4, cursor: 'nesw-resize' },
          { corner: 'sw', x: -4, y: gh - 4, cursor: 'nesw-resize' },
          { corner: 'se', x: gw - 4, y: gh - 4, cursor: 'nwse-resize' },
        ];

        return (
          <g
            key={group.id}
            data-visual-group-id={group.id}
            transform={`translate(${gx}, ${gy})`}
            onPointerEnter={() => setHoveredGroupId(group.id)}
            onPointerLeave={() =>
              setHoveredGroupId((prev) => (prev === group.id ? null : prev))
            }
          >
            {/* 内部填充保持 pointerEvents="none"，绝不阻挡内部节点的拖拽、平移与框选 */}
            <rect
              x={0}
              y={0}
              width={gw}
              height={gh}
              rx={isSketch ? 18 : 12}
              ry={isSketch ? 18 : 12}
              fill={palette.fill}
              stroke={palette.stroke}
              strokeWidth={isSketch ? (isHovered ? 2.2 : 1.8) : isHovered ? 1.7 : 1.2}
              strokeDasharray={isSketch ? '11 6' : '6 4'}
              filter={isSketch ? 'url(#arch-sketch-stroke)' : undefined}
              pointerEvents="none"
            />

            {/* 隐形边框命中区（仅命中边线，支持右键换色/删除） */}
            <rect
              x={0}
              y={0}
              width={gw}
              height={gh}
              rx={12}
              ry={12}
              fill="none"
              stroke="transparent"
              strokeWidth={10}
              pointerEvents={interactionBlocked ? 'none' : 'stroke'}
              style={{ cursor: interactionBlocked ? undefined : 'context-menu' }}
              onContextMenu={(e) => {
                e.preventDefault();
                e.stopPropagation();
                onGroupContextMenu?.(e, group);
              }}
            />

            {/* 标题胶囊：拖拽移动（连带框内节点，按住 Alt 仅移框）、双击改名、右键换色/删除 */}
            {!isRenaming ? (
              <g
                data-testid={`visual-group-header-${group.id}`}
                transform={isSketch ? 'rotate(-1, 56, 0)' : undefined}
                style={{ cursor: 'grab' }}
                onPointerDown={(e) => {
                  if (e.button !== 0) return;
                  e.stopPropagation();
                  onGroupMovePointerDown?.(e, group);
                }}
                onDoubleClick={(e) => {
                  e.stopPropagation();
                  onStartRenameGroup?.(group.id);
                }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  onGroupContextMenu?.(e, group);
                }}
              >
                <rect
                  x={14}
                  y={-11}
                  width={titleWidth}
                  height={22}
                  rx={isSketch ? 9 : 6}
                  fill={palette.badgeFill}
                  stroke={palette.stroke}
                  strokeWidth={isSketch ? 1.5 : isHovered ? 1.4 : 1}
                  filter={isSketch ? 'url(#arch-sketch-stroke)' : undefined}
                />
                <text
                  x={24}
                  y={3.5}
                  fill={palette.text}
                  fontSize={isSketch ? 11.5 : 10.5}
                  fontWeight={600}
                  letterSpacing={isSketch ? '0.03em' : '0.06em'}
                  style={isSketch ? { fontFamily: SKETCH_FONT_STACK } : undefined}
                  className={isSketch ? 'select-none' : 'font-mono select-none'}
                >
                  {displayTitle}
                </text>
              </g>
            ) : (
              <foreignObject
                x={14}
                y={-13}
                width={Math.max(132, titleWidth + 28)}
                height={26}
                onPointerDown={(e) => e.stopPropagation()}
              >
                <div
                  className={`flex h-[22px] w-full items-center rounded-md border px-2 transition ${
                    isDark
                      ? 'border-sky-400/65 bg-[#0F172A]/95 ring-2 ring-sky-400/15'
                      : 'border-sky-500/75 bg-white/95 ring-2 ring-sky-500/15'
                  }`}
                >
                  <input
                    ref={inputRef}
                    data-testid="visual-group-rename-input"
                    type="text"
                    value={draftTitle}
                    onChange={(e) => setDraftTitle(e.target.value)}
                    onKeyDown={(e) => {
                      e.stopPropagation();
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        if (renameCommittedRef.current) return;
                        renameCommittedRef.current = true;
                        const trimmed = draftTitle.trim();
                        if (trimmed !== '' && trimmed !== displayTitle) {
                          onCommitRenameGroup?.(group.id, trimmed);
                        } else {
                          onCancelRenameGroup?.();
                        }
                      } else if (e.key === 'Escape') {
                        e.preventDefault();
                        renameCommittedRef.current = true;
                        onCancelRenameGroup?.();
                      }
                    }}
                    onBlur={() => {
                      if (renameCommittedRef.current) return;
                      renameCommittedRef.current = true;
                      const trimmed = draftTitle.trim();
                      if (trimmed !== '' && trimmed !== displayTitle) {
                        onCommitRenameGroup?.(group.id, trimmed);
                      } else {
                        onCancelRenameGroup?.();
                      }
                    }}
                    className={`h-full w-full bg-transparent p-0 font-mono text-[10.5px] font-semibold tracking-[0.04em] outline-none selection:bg-sky-500/35 ${
                      isDark ? 'text-slate-100' : 'text-slate-900'
                    }`}
                  />
                </div>
              </foreignObject>
            )}

            {/* L2 业务域一键下钻按钮（Domain 分组常驻显示，普通分组悬浮显示） */}
            {!isRenaming &&
              onOpenGroupL2 !== undefined &&
              ((groupL2BadgeMap?.[group.id]?.isDomain ?? false) || isHovered) && (
                <g
                  data-testid={`visual-group-l2-btn-${group.id}`}
                  style={{ cursor: 'pointer' }}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation();
                    onOpenGroupL2(group.id);
                  }}
                >
                  <rect
                    x={14 + titleWidth + 6}
                    y={-11}
                    width={46}
                    height={22}
                    rx={isSketch ? 9 : 6}
                    fill={isDark ? 'rgba(139, 92, 246, 0.22)' : 'rgba(124, 58, 237, 0.12)'}
                    stroke={isDark ? 'rgba(167, 139, 250, 0.55)' : 'rgba(124, 58, 237, 0.45)'}
                    strokeWidth={1}
                  />
                  <text
                    x={14 + titleWidth + 29}
                    y={3.5}
                    textAnchor="middle"
                    fill={isDark ? '#DDD6FE' : '#6D28D9'}
                    fontSize={9.5}
                    fontWeight={700}
                    className="font-mono select-none"
                  >
                    ↘ L2
                  </text>
                  <title>
                    {groupL2BadgeMap?.[group.id]?.hasL2View
                      ? tr(`进入「${group.title}」L2 域架构视图`, `Open "${group.title}" L2 Domain View`)
                      : tr(`创建并进入「${group.title}」L2 域架构视图`, `Create & open "${group.title}" L2 Domain View`)}
                  </title>
                </g>
              )}

            {/* 四角缩放手柄（悬停或拖拽时显示） */}
            {isHovered &&
              onGroupResizePointerDown !== undefined &&
              corners.map((c) => (
                <rect
                  key={c.corner}
                  data-testid={`visual-group-resize-${group.id}-${c.corner}`}
                  x={c.x}
                  y={c.y}
                  width={8}
                  height={8}
                  rx={2}
                  fill={palette.badgeFill}
                  stroke={palette.text}
                  strokeWidth={1.3}
                  style={{ cursor: c.cursor }}
                  onPointerDown={(e) => {
                    if (e.button !== 0) return;
                    e.stopPropagation();
                    onGroupResizePointerDown(e, group, c.corner);
                  }}
                />
              ))}
          </g>
        );
      })}
    </g>
  );
});
