import React from 'react';
import type { GroupTone, VisualGroup } from '../../core/schema/types';
import type { ThemeMode } from '../../store/useWorkspaceStore';

interface VisualGroupLayerProps {
  groups: VisualGroup[];
  theme: ThemeMode;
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
    badgeFill: 'rgba(30, 41, 59, 0.9)',
    text: '#94A3B8',
  },
  blue: {
    fill: 'rgba(56, 189, 248, 0.045)',
    stroke: 'rgba(56, 189, 248, 0.24)',
    badgeFill: 'rgba(15, 23, 42, 0.92)',
    text: '#7DD3FC',
  },
  emerald: {
    fill: 'rgba(16, 185, 129, 0.045)',
    stroke: 'rgba(16, 185, 129, 0.24)',
    badgeFill: 'rgba(15, 23, 42, 0.92)',
    text: '#6EE7B7',
  },
  amber: {
    fill: 'rgba(245, 158, 11, 0.045)',
    stroke: 'rgba(245, 158, 11, 0.24)',
    badgeFill: 'rgba(15, 23, 42, 0.92)',
    text: '#FCD34D',
  },
  rose: {
    fill: 'rgba(244, 63, 94, 0.045)',
    stroke: 'rgba(244, 63, 94, 0.24)',
    badgeFill: 'rgba(15, 23, 42, 0.92)',
    text: '#FDA4AF',
  },
  violet: {
    fill: 'rgba(139, 92, 246, 0.045)',
    stroke: 'rgba(139, 92, 246, 0.24)',
    badgeFill: 'rgba(15, 23, 42, 0.92)',
    text: '#C4B5FD',
  },
};

const LIGHT_TONES: Record<GroupTone, TonePalette> = {
  neutral: {
    fill: 'rgba(100, 116, 139, 0.05)',
    stroke: 'rgba(100, 116, 139, 0.28)',
    badgeFill: 'rgba(248, 250, 252, 0.95)',
    text: '#475569',
  },
  blue: {
    fill: 'rgba(2, 132, 199, 0.045)',
    stroke: 'rgba(2, 132, 199, 0.25)',
    badgeFill: 'rgba(248, 250, 252, 0.95)',
    text: '#0369A1',
  },
  emerald: {
    fill: 'rgba(5, 150, 105, 0.045)',
    stroke: 'rgba(5, 150, 105, 0.25)',
    badgeFill: 'rgba(248, 250, 252, 0.95)',
    text: '#047857',
  },
  amber: {
    fill: 'rgba(217, 119, 6, 0.045)',
    stroke: 'rgba(217, 119, 6, 0.25)',
    badgeFill: 'rgba(248, 250, 252, 0.95)',
    text: '#B45309',
  },
  rose: {
    fill: 'rgba(225, 29, 72, 0.045)',
    stroke: 'rgba(225, 29, 72, 0.25)',
    badgeFill: 'rgba(248, 250, 252, 0.95)',
    text: '#BE123C',
  },
  violet: {
    fill: 'rgba(124, 58, 237, 0.045)',
    stroke: 'rgba(124, 58, 237, 0.25)',
    badgeFill: 'rgba(248, 250, 252, 0.95)',
    text: '#6D28D9',
  },
};

export const VisualGroupLayer = React.memo(function VisualGroupLayer({
  groups,
  theme,
}: VisualGroupLayerProps) {
  if (groups.length === 0) return null;

  const paletteMap = theme === 'dark' ? DARK_TONES : LIGHT_TONES;
  const sorted = [...groups].sort((a, b) => (a.zIndex ?? 0) - (b.zIndex ?? 0));

  return (
    <g data-layer="visual-groups" pointerEvents="none">
      {sorted.map((group) => {
        const tone: GroupTone = group.tone ?? 'neutral';
        const palette = paletteMap[tone];
        const titleWidth = Math.max(72, group.title.length * 7.5 + 22);

        return (
          <g key={group.id} transform={`translate(${group.x}, ${group.y})`}>
            <rect
              x={0}
              y={0}
              width={group.width}
              height={group.height}
              rx={12}
              ry={12}
              fill={palette.fill}
              stroke={palette.stroke}
              strokeWidth={1.2}
              strokeDasharray="6 4"
            />
            <rect
              x={14}
              y={-11}
              width={titleWidth}
              height={22}
              rx={6}
              fill={palette.badgeFill}
              stroke={palette.stroke}
              strokeWidth={1}
            />
            <text
              x={24}
              y={3.5}
              fill={palette.text}
              fontSize={10.5}
              fontWeight={600}
              letterSpacing="0.06em"
              className="font-mono uppercase"
            >
              {group.title}
            </text>
          </g>
        );
      })}
    </g>
  );
});
