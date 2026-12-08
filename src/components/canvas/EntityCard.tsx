import React, { useEffect, useRef, useState } from 'react';
import {
  isDataSchemaEntityKind,
  resolveEntityVisualAccent,
} from '../../core/schema/constants';
import type {
  Entity,
  EntityKind,
  LodLevel,
  NodeProjection,
  NodeStyleTone,
} from '../../core/schema/types';
import {
  ER_CARD_HEADER_HEIGHT,
  ER_CARD_ROW_HEIGHT,
  getVisibleTableColumns,
} from '../../core/engine/router';
import { measureNodeCardRect, resolveEffectiveLod } from './canvasHelpers';
import type { StyleMode, ThemeMode } from '../../store/useWorkspaceStore';
import { useI18n } from '../../utils/i18n';

export type CardPortSide = 'top' | 'right' | 'bottom' | 'left';

const SKETCH_FONT_STACK =
  "'Segoe Print', 'Bradley Hand', 'Comic Sans MS', 'KaiTi', 'STKaiti', cursive, sans-serif";

interface EntityCardProps {
  entity: Entity;
  node: NodeProjection;
  lod: LodLevel;
  relatedMemberIds?: ReadonlySet<string>;
  theme: ThemeMode;
  styleMode?: StyleMode;
  selected: boolean;
  highlighted: boolean;
  dimmed: boolean;
  diffStatus?: 'added' | 'modified';
  hasDrillDown: boolean;
  isLocked?: boolean;
  canvasInteractionMode?: 'select' | 'connect' | 'draw' | 'pan';
  isConnectTarget?: boolean;
  isRenaming?: boolean;
  dragDx: number;
  dragDy: number;
  onPointerDown: (e: React.PointerEvent<SVGGElement>, entityId: string) => void;
  onDoubleClick: (e: React.MouseEvent<SVGGElement>, entityId: string) => void;
  onDrillDown?: (entityId: string) => void;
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
  cache_key: 'CACHE KEY',
  event_schema: 'EVENT',
  external: 'EXTERNAL',
};

function truncate(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text;
  return `${text.slice(0, Math.max(1, maxLen - 1))}…`;
}

function estimateMonoTextWidthPx(text: string): number {
  let w = 0;
  for (const ch of text) {
    w += ch.charCodeAt(0) > 0x2e7f ? 10 : 6.1;
  }
  return w;
}

function measureTechPill(raw: string): { label: string; width: number } {
  const label = truncate(raw, 15);
  const textW = estimateMonoTextWidthPx(label);
  return {
    label,
    width: Math.min(116, Math.max(34, Math.ceil(textW + 14))),
  };
}

interface ComponentVisualRole {
  accent: string;
  label: string;
}

/**
 * 纯语义视觉派生（绝不在 model/*.yaml 存颜色字段）：
 * 根据 L3 组件名称与 responsibility，自动匹配左侧组件库一致的 Handler / Domain / Worker / Repo 语义色与副标签。
 */
function resolveComponentVisualRole(entity: Entity): ComponentVisualRole | null {
  if (entity.kind !== 'component') return null;
  const probe = `${entity.name} ${entity.spec?.responsibility ?? ''}`;
  if (/handler|controller|接入|路由|入口|grpc|http|endpoint/i.test(probe)) {
    return { accent: '#38BDF8', label: 'COMPONENT · HANDLER' };
  }
  if (/worker|consumer|async|job|cron|异步|消费|任务/i.test(probe)) {
    return { accent: '#F59E0B', label: 'COMPONENT · WORKER' };
  }
  if (/repo|repository|dao|store|仓储|持久|数据库/i.test(probe)) {
    return { accent: '#10B981', label: 'COMPONENT · REPO' };
  }
  if (/domain|领域|编排|规则/i.test(probe)) {
    return { accent: '#818CF8', label: 'COMPONENT · DOMAIN' };
  }
  return null;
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

/**
 * 自定义比较器：平移/缩放只改变 viewport，不触碰 node / entity / 选中态 / LOD / 回调，
 * 因此这些引用（值）不变时整卡跳过重渲；拖拽瞬态只比较 dragDx/dragDy 两个标量。
 */
function areEntityCardPropsEqual(prev: EntityCardProps, next: EntityCardProps): boolean {
  return (
    prev.entity === next.entity &&
    prev.node === next.node &&
    prev.lod === next.lod &&
    prev.relatedMemberIds === next.relatedMemberIds &&
    prev.theme === next.theme &&
    prev.styleMode === next.styleMode &&
    prev.selected === next.selected &&
    prev.highlighted === next.highlighted &&
    prev.dimmed === next.dimmed &&
    prev.diffStatus === next.diffStatus &&
    prev.hasDrillDown === next.hasDrillDown &&
    prev.isLocked === next.isLocked &&
    prev.canvasInteractionMode === next.canvasInteractionMode &&
    prev.isConnectTarget === next.isConnectTarget &&
    prev.isRenaming === next.isRenaming &&
    prev.dragDx === next.dragDx &&
    prev.dragDy === next.dragDy &&
    prev.onPointerDown === next.onPointerDown &&
    prev.onDoubleClick === next.onDoubleClick &&
    prev.onDrillDown === next.onDrillDown &&
    prev.onContextMenu === next.onContextMenu &&
    prev.onPortPointerDown === next.onPortPointerDown &&
    prev.onCommitRename === next.onCommitRename &&
    prev.onCancelRename === next.onCancelRename
  );
}

interface ResolvedTonePalette {
  bg: string;
  border: string;
  strokeWidth: number;
  kindColor?: string;
}

function resolveNodeTonePalette(
  tone: NodeStyleTone | undefined,
  entityKind: EntityKind,
  isDark: boolean,
  isEditorial: boolean,
): ResolvedTonePalette | null {
  const effectiveTone: NodeStyleTone | undefined =
    tone !== undefined && tone !== 'default'
      ? tone
      : isEditorial && entityKind === 'database'
        ? 'blue'
        : undefined;

  if (effectiveTone === undefined) {
    return null;
  }

  switch (effectiveTone) {
    case 'emphasis':
      return isDark
        ? { bg: '#1E293B', border: '#94A3B8', strokeWidth: 1.35 }
        : { bg: '#EFF2F6', border: '#64748B', strokeWidth: 1.35 };
    case 'blue':
      return isDark
        ? { bg: '#0F2544', border: '#60A5FA', strokeWidth: 1.35, kindColor: '#93C5FD' }
        : { bg: '#EBF4FF', border: '#3B82F6', strokeWidth: 1.35, kindColor: '#2563EB' };
    case 'emerald':
      return isDark
        ? { bg: '#082A20', border: '#34D399', strokeWidth: 1.3, kindColor: '#6EE7B7' }
        : { bg: '#ECFDF5', border: '#10B981', strokeWidth: 1.3, kindColor: '#059669' };
    case 'amber':
      return isDark
        ? { bg: '#2B1D08', border: '#FBBF24', strokeWidth: 1.3, kindColor: '#FDE68A' }
        : { bg: '#FFFBEB', border: '#F59E0B', strokeWidth: 1.3, kindColor: '#D97706' };
    case 'violet':
      return isDark
        ? { bg: '#1E1538', border: '#A78BFA', strokeWidth: 1.3, kindColor: '#C4B5FD' }
        : { bg: '#F5F3FF', border: '#8B5CF6', strokeWidth: 1.3, kindColor: '#7C3AED' };
    case 'rose':
      return isDark
        ? { bg: '#2E111A', border: '#FB7185', strokeWidth: 1.3, kindColor: '#FDA4AF' }
        : { bg: '#FFF1F2', border: '#F43F5E', strokeWidth: 1.3, kindColor: '#E11D48' };
  }
}

export const EntityCard = React.memo(function EntityCard({
  entity,
  node,
  lod,
  relatedMemberIds,
  theme,
  styleMode = 'engineering',
  selected,
  highlighted,
  dimmed,
  diffStatus,
  hasDrillDown,
  isLocked = false,
  canvasInteractionMode = 'select',
  isConnectTarget = false,
  isRenaming = false,
  dragDx,
  dragDy,
  onPointerDown,
  onDoubleClick,
  onDrillDown,
  onContextMenu,
  onPortPointerDown,
  onCommitRename,
  onCancelRename,
}: EntityCardProps) {
  const { tr } = useI18n();
  const [hovered, setHovered] = useState(false);
  const renameSourceLabel =
    entity.kind === 'cache_key'
      ? (entity.spec?.keyPattern ?? entity.name)
      : entity.kind === 'event_schema'
        ? (entity.spec?.topicName ?? entity.name)
        : entity.name;
  const [draftName, setDraftName] = useState(renameSourceLabel);
  const renameInputRef = useRef<HTMLInputElement | null>(null);
  const renameCommittedRef = useRef(false);

  useEffect(() => {
    if (isRenaming) {
      renameCommittedRef.current = false;
      setDraftName(renameSourceLabel);
      requestAnimationFrame(() => {
        renameInputRef.current?.focus();
        renameInputRef.current?.select();
      });
    }
  }, [isRenaming, renameSourceLabel]);
  const collapsed = node.collapsed === true;
  const effectiveLod = resolveEffectiveLod(lod, node.lodOverride);
  // 与画布热区量测共用同一解析函数（含 node.lodOverride / collapsed / 显式 width、height / 关联字段集合）
  const measured = measureNodeCardRect(entity, node, lod, relatedMemberIds);
  const width = measured.width;
  const height = measured.height;

  const isDark = theme === 'dark';
  const isSketch = styleMode === 'sketch';
  const isEditorial = styleMode === 'editorial';
  const customStyle = node.style;
  const tonePalette = resolveNodeTonePalette(customStyle?.tone, entity.kind, isDark, isEditorial);
  const componentRole = resolveComponentVisualRole(entity);
  const accent = componentRole?.accent ?? resolveEntityVisualAccent(entity);
  const baseCardBg = isSketch
    ? isDark
      ? '#1B1D26'
      : '#FFFEFA'
    : isEditorial
      ? isDark
        ? '#111827'
        : '#FFFFFF'
      : isDark
        ? '#111827'
        : '#FFFFFF';
  const cardBg = customStyle?.fillColor ?? tonePalette?.bg ?? baseCardBg;
  const headerSubBg = isSketch
    ? isDark
      ? '#212430'
      : '#F7F2E6'
    : isDark
      ? '#0F172A'
      : '#F8FAFC';
  const baseBorder = isSketch
    ? isDark
      ? '#64748B'
      : '#475569'
    : isEditorial
      ? isDark
        ? '#2A3548'
        : '#E2E8F0'
      : isDark
        ? '#1F2937'
        : '#E2E8F0';
  const defaultBorder = customStyle?.strokeColor ?? tonePalette?.border ?? baseBorder;
  const cardRadius = customStyle?.cornerRadius ?? (isEditorial ? 16 : isSketch ? 12 : 8);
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

  const diffBorder =
    diffStatus === 'added'
      ? '#10B981'
      : diffStatus === 'modified'
        ? '#F59E0B'
        : null;
  const strokeColor = selected
    ? selectedBorder
    : diffBorder !== null
      ? diffBorder
      : highlighted
        ? selectedBorder
        : defaultBorder;
  const baseRestStrokeWidth =
    customStyle?.strokeColor !== undefined
      ? 1.4
      : (tonePalette?.strokeWidth ?? (isEditorial ? 1.05 : 1));
  const strokeWidth = isSketch
    ? selected
      ? 2.4
      : diffBorder !== null || highlighted
        ? 2.2
        : 1.75
    : selected
      ? 1.85
      : diffBorder !== null
        ? 2.0
        : highlighted
          ? 1.45
          : baseRestStrokeWidth;

  const tx = node.x + dragDx;
  const ty = node.y + dragDy;
  const clipId = `clip-card-${entity.id}`;

  const renderTableCard = (): React.ReactNode => {
    const isCacheKey = entity.kind === 'cache_key';
    const isEventSchema = entity.kind === 'event_schema';
    const headerTitle =
      isCacheKey
        ? (entity.spec?.keyPattern ?? entity.name)
        : isEventSchema
          ? (entity.spec?.topicName ?? entity.name)
          : entity.name;
    const headerBadge = isCacheKey
      ? `${(entity.spec?.dataStructure ?? 'string').toUpperCase()}${entity.spec?.ttl !== undefined ? `·${entity.spec.ttl}` : ''}`
      : isEventSchema
        ? (entity.spec?.format ?? 'json').toUpperCase()
        : (entity.kind === 'table' ? (entity.spec?.tableKind ?? 'entity') : 'entity');
    const macroKindTag = isCacheKey
      ? `CACHE · ${(entity.spec?.dataStructure ?? 'string').toUpperCase()}`
      : isEventSchema
        ? `EVENT · ${(entity.spec?.format ?? 'json').toUpperCase()}`
        : `TABLE · ${entity.kind === 'table' ? (entity.spec?.tableKind ?? 'entity') : 'entity'}`;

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
            {macroKindTag}
          </text>
          {!isRenaming && (
            <text
              x={16}
              y={40}
              fill={textPrimary}
              fontSize={13.5}
              fontWeight={600}
              className="font-mono"
            >
              {truncate(headerTitle, 19)}
            </text>
          )}
        </>
      );
    }

    const { columns, hiddenCount } = getVisibleTableColumns(
      entity,
      effectiveLod,
      collapsed,
      relatedMemberIds,
    );
    const badgeWidth = Math.min(92, Math.max(54, headerBadge.length * 6.5 + 14));
    const badgeX = width - badgeWidth - 10;
    const titleMaxChars = Math.max(14, Math.floor((badgeX - 20) / 7.5));

    return (
      <>
        {/* 表头 / 键空间 / Topic 契约头背景 */}
        <rect
          x={3}
          y={0}
          width={width - 3}
          height={ER_CARD_HEADER_HEIGHT}
          fill={headerSubBg}
        />
        {!isRenaming && (
          <text
            x={14}
            y={23.5}
            fill={textPrimary}
            fontSize={isCacheKey || isEventSchema ? 12 : 13}
            fontWeight={600}
            className="font-mono"
          >
            {truncate(headerTitle, titleMaxChars)}
          </text>
        )}
        <rect
          x={badgeX}
          y={10}
          width={badgeWidth}
          height={18}
          rx={5}
          fill={`${accent}22`}
          stroke={`${accent}55`}
          strokeWidth={0.85}
        />
        <text
          x={badgeX + badgeWidth / 2}
          y={19.25}
          textAnchor="middle"
          dominantBaseline="central"
          fill={accent}
          fontSize={9}
          fontWeight={600}
          className="font-mono"
        >
          {truncate(headerBadge, 13)}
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
                {isCacheKey || isEventSchema
                  ? tr(
                      `+${hiddenCount} 个字段（放大至 125%+ 查看详情）`,
                      `+${hiddenCount} more fields (zoom to 125%+ for details)`,
                    )
                  : tr(
                      `+${hiddenCount} 个列（放大至 125%+ 查看详情）`,
                      `+${hiddenCount} more columns (zoom to 125%+ for details)`,
                    )}
              </text>
            )}
          </>
        )}
      </>
    );
  };

  const renderArchitectureCard = (): React.ReactNode => {
    const kindLabel = componentRole?.label ?? KIND_SHORT_LABELS[entity.kind];
    const tierBadge = getTierOrSlaBadge(entity);

    // 极简蓝图风（Editorial Blueprint）：居中三段式精致排版（上方微标签、中间加粗主名、下方柔和规格/摘要）
    if (isEditorial && (effectiveLod === 'standard' || effectiveLod === 'macro' || collapsed)) {
      const topMeta =
        tierBadge !== null ? `${kindLabel} · ${truncate(tierBadge, 12)}` : kindLabel;
      const subtitleText = (() => {
        const summary = entity.summary?.trim();
        if (summary !== undefined && summary !== '') return truncate(summary, 28);
        if (entity.kind === 'component' && entity.spec?.responsibility !== undefined && entity.spec.responsibility.trim() !== '') {
          return truncate(entity.spec.responsibility.trim(), 28);
        }
        const techs = (entity.tech ?? []).filter((t) => t.trim() !== '');
        if (techs.length > 0) return truncate(techs.slice(0, 3).join(' · '), 28);
        return null;
      })();
      const editorialKindColor =
        tonePalette?.kindColor ?? (isDark ? '#94A3B8' : '#64748B');
      const cx = width / 2;
      const isCompact = effectiveLod === 'macro' || collapsed;
      const topY = isCompact ? Math.round(height * 0.36) : subtitleText !== null ? Math.round(height * 0.27) : Math.round(height * 0.36);
      const nameY = isCompact ? Math.round(height * 0.68) : subtitleText !== null ? Math.round(height * 0.54) : Math.round(height * 0.66);
      const subY = Math.round(height * 0.78);

      return (
        <>
          <text
            x={cx}
            y={topY}
            textAnchor="middle"
            dominantBaseline="central"
            fill={editorialKindColor}
            fontSize={9}
            fontWeight={600}
            letterSpacing="0.08em"
            className="font-mono uppercase"
          >
            {topMeta}
          </text>
          {!isRenaming && (
            <text
              x={cx}
              y={nameY}
              textAnchor="middle"
              dominantBaseline="central"
              fill={textPrimary}
              fontSize={13.5}
              fontWeight={650}
              className="font-sans"
            >
              {truncate(entity.name, 22)}
            </text>
          )}
          {!isCompact && subtitleText !== null && (
            <text
              x={cx}
              y={subY}
              textAnchor="middle"
              dominantBaseline="central"
              fill={textSecondary}
              fontSize={10.5}
              className="font-sans"
            >
              {subtitleText}
            </text>
          )}
          {hasDrillDown && !isCompact && (
            <g
              transform={`translate(${width - 28}, 10)`}
              style={{ cursor: 'pointer' }}
              opacity={hovered || selected ? 0.95 : 0.55}
              onPointerDown={(e) => e.stopPropagation()}
              onDoubleClick={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                onDrillDown?.(entity.id);
              }}
            >
              <title>{tr('点击直接下钻子视图', 'Click to drill down to sub-view')}</title>
              <rect
                x={0}
                y={0}
                width={18}
                height={18}
                rx={6}
                fill={isDark ? 'rgba(148, 163, 184, 0.14)' : 'rgba(15, 23, 42, 0.05)'}
              />
              <text
                x={9}
                y={9.5}
                textAnchor="middle"
                dominantBaseline="central"
                fill={editorialKindColor}
                fontSize={10}
                fontWeight={600}
                className="font-mono"
              >
                ↘
              </text>
            </g>
          )}
        </>
      );
    }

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
          {!isRenaming && (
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
          )}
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

          {!isRenaming && (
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
          )}

          {!collapsed && (
            <g transform="translate(14, 54)">
              {techBadges.length === 0 &&
                entity.kind === 'component' &&
                entity.spec?.responsibility !== undefined &&
                entity.spec.responsibility.trim() !== '' && (
                  <text
                    x={0}
                    y={13}
                    fill={textSecondary}
                    fontSize={10.5}
                    className="font-sans"
                  >
                    {truncate(entity.spec.responsibility.trim(), 22)}
                  </text>
                )}
              {(() => {
                const drillReserve = hasDrillDown ? 56 : 0;
                const maxBadgeRowW = Math.max(80, width - 28 - drillReserve);
                const pillItems: Array<{ key: string; label: string; x: number; w: number }> = [];
                let cursorX = 0;
                for (let i = 0; i < techBadges.length; i++) {
                  const raw = techBadges[i];
                  if (raw === undefined) continue;
                  const { label, width: pillW } = measureTechPill(raw);
                  if (i > 0 && cursorX + pillW > maxBadgeRowW) break;
                  const finalW = Math.min(pillW, maxBadgeRowW - cursorX);
                  if (finalW < 26) break;
                  pillItems.push({ key: `${raw}-${i}`, label, x: cursorX, w: finalW });
                  cursorX += finalW + 6;
                }
                return pillItems.map((item) => (
                  <g key={item.key} transform={`translate(${item.x}, 0)`}>
                    <rect
                      x={0}
                      y={0}
                      width={item.w}
                      height={19}
                      rx={4}
                      fill={pillBg}
                      stroke={pillBorder}
                      strokeWidth={0.75}
                    />
                    <text
                      x={item.w / 2}
                      y={12.5}
                      textAnchor="middle"
                      fill={textSecondary}
                      fontSize={9.5}
                      className="font-mono"
                    >
                      {item.label}
                    </text>
                  </g>
                ));
              })()}

              {hasDrillDown && (() => {
                const drillMeta =
                  entity.kind === 'database'
                    ? {
                        label: '↘ ER',
                        color: isDark ? '#FBBF24' : '#D97706',
                        bg: isDark ? 'rgba(245, 158, 11, 0.14)' : 'rgba(245, 158, 11, 0.1)',
                      }
                    : entity.kind === 'cache'
                      ? {
                          label: '↘ KEY',
                          color: isDark ? '#FB7185' : '#E11D48',
                          bg: isDark ? 'rgba(244, 63, 94, 0.14)' : 'rgba(244, 63, 94, 0.1)',
                        }
                      : entity.kind === 'queue'
                        ? {
                            label: '↘ EVT',
                            color: isDark ? '#34D399' : '#059669',
                            bg: isDark ? 'rgba(16, 185, 129, 0.14)' : 'rgba(16, 185, 129, 0.1)',
                          }
                        : entity.kind === 'service' || entity.kind === 'gateway'
                          ? {
                              label: '↘ L3',
                              color: isDark ? '#818CF8' : '#4F46E5',
                              bg: isDark ? 'rgba(99, 102, 241, 0.15)' : 'rgba(99, 102, 241, 0.1)',
                            }
                          : entity.kind === 'domain'
                            ? {
                                label: '↘ L2',
                                color: isDark ? '#C084FC' : '#7C3AED',
                                bg: isDark ? 'rgba(139, 92, 246, 0.15)' : 'rgba(139, 92, 246, 0.1)',
                              }
                            : {
                                label: '↘ SUB',
                                color: selectedBorder,
                                bg: isDark ? 'rgba(56, 189, 248, 0.14)' : 'rgba(2, 132, 199, 0.1)',
                              };
                const pillW = Math.max(44, drillMeta.label.length * 6.2 + 12);
                const pillX = width - 26 - pillW;
                return (
                  <g
                    transform={`translate(${pillX}, 0)`}
                    style={{ cursor: 'pointer' }}
                    onPointerDown={(e) => e.stopPropagation()}
                    onDoubleClick={(e) => e.stopPropagation()}
                    onClick={(e) => {
                      e.stopPropagation();
                      onDrillDown?.(entity.id);
                    }}
                  >
                    <title>{tr('点击直接下钻子视图', 'Click to drill down to sub-view')}</title>
                    <rect
                      x={0}
                      y={0}
                      width={pillW}
                      height={19}
                      rx={4}
                      fill={drillMeta.bg}
                      stroke={drillMeta.color}
                      strokeWidth={0.75}
                    />
                    <text
                      x={pillW / 2}
                      y={12.5}
                      textAnchor="middle"
                      fill={drillMeta.color}
                      fontSize={9}
                      fontWeight={600}
                      className="font-mono"
                    >
                      {drillMeta.label}
                    </text>
                  </g>
                );
              })()}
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
        {!isRenaming && (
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
        )}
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

  const showPorts =
    !dimmed &&
    !isRenaming &&
    canvasInteractionMode !== 'draw' &&
    canvasInteractionMode !== 'pan' &&
    (hovered || selected || isConnectTarget);
  const cardCursor =
    canvasInteractionMode === 'pan'
      ? 'grab'
      : canvasInteractionMode === 'draw' || canvasInteractionMode === 'connect'
        ? 'crosshair'
        : isRenaming || isLocked
          ? 'default'
          : 'grab';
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
      style={{ cursor: cardCursor, transition: 'opacity 140ms ease' }}
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      onPointerDown={(e) => onPointerDown(e, entity.id)}
      onDoubleClick={(e) => onDoubleClick(e, entity.id)}
      onContextMenu={(e) => onContextMenu(e, entity.id)}
    >
      <defs>
        <clipPath id={clipId}>
          <rect x={0} y={0} width={width} height={height} rx={cardRadius} ry={cardRadius} />
        </clipPath>
      </defs>

      {/* 选中 / 拖拽连线命中外圈微晕 */}
      {(selected || highlighted || isConnectTarget) && (
        <rect
          x={-4}
          y={-4}
          width={width + 8}
          height={height + 8}
          rx={cardRadius + 3}
          ry={cardRadius + 3}
          fill="none"
          stroke={isConnectTarget ? '#10B981' : selectedBorder}
          strokeOpacity={isConnectTarget ? 0.85 : selected ? 0.38 : 0.22}
          strokeWidth={isConnectTarget ? 2.5 : selected ? 3 : 2}
          pointerEvents="none"
        />
      )}

      {/* 极简蓝图风专属：克制的极浅层次投影 */}
      {isEditorial && !isDark && (
        <rect
          x={0}
          y={2}
          width={width}
          height={height}
          rx={cardRadius}
          ry={cardRadius}
          fill="#0F172A"
          fillOpacity={0.035}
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
          rx={cardRadius}
          ry={cardRadius}
          fill={isDark ? 'url(#arch-sketch-hatch-dark)' : 'url(#arch-sketch-hatch-light)'}
          stroke={defaultBorder}
          strokeOpacity={0.35}
          strokeWidth={1}
          filter="url(#arch-sketch-stroke)"
          pointerEvents="none"
        />
      )}

      {/* 卡片主体（极简蓝图风大圆角柔和卡片 / 草图风双笔触 / 工程风精密 1px 直线框） */}
      <rect
        x={0}
        y={0}
        width={width}
        height={height}
        rx={cardRadius}
        ry={cardRadius}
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
          rx={cardRadius + 1}
          ry={Math.max(0, cardRadius - 1)}
          fill="none"
          stroke={isConnectTarget ? '#10B981' : strokeColor}
          strokeOpacity={0.45}
          strokeWidth={1.1}
          filter="url(#arch-sketch-stroke)"
          pointerEvents="none"
        />
      )}

      {/* 裁剪内容 + 语义色条（极简蓝图风隐藏左侧硬色条，保持整体柔和统一；草图风为宽荧光笔高光条） */}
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
        ) : !isEditorial || isDataSchemaEntityKind(entity.kind) ? (
          <rect x={0} y={0} width={3} height={height} fill={accent} />
        ) : null}
        {isDataSchemaEntityKind(entity.kind) ? renderTableCard() : renderArchitectureCard()}
      </g>

      {/* F2 / 双击原地无缝重命名输入框（隐藏原 SVG 标题并像素对齐，消除重影与多层套框） */}
      {isRenaming && (() => {
        const isSchemaCard = isDataSchemaEntityKind(entity.kind);
        const renameX = isSchemaCard && effectiveLod === 'macro' ? 12 : 10;
        const renameY = isSchemaCard
          ? effectiveLod === 'macro'
            ? 24
            : 7
          : 25;
        const renameWidth = isSchemaCard && effectiveLod !== 'macro'
          ? Math.max(96, width - 112)
          : Math.max(110, width - 20);
        const renameHeight = isSchemaCard && effectiveLod === 'macro' ? 22 : 24;
        return (
          <foreignObject
            x={renameX}
            y={renameY}
            width={renameWidth}
            height={renameHeight}
            onPointerDown={(e) => e.stopPropagation()}
          >
            <div
              className={`flex h-full w-full items-center rounded-[5px] border-b-[1.5px] px-1 transition-colors ${
                isDark
                  ? 'border-sky-400/80 bg-white/[0.07]'
                  : 'border-sky-500/85 bg-slate-100/95'
              }`}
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
                    if (renameCommittedRef.current) return;
                    renameCommittedRef.current = true;
                    const trimmed = draftName.trim();
                    if (trimmed !== '' && trimmed !== entity.name) {
                      onCommitRename?.(entity.id, trimmed);
                    } else {
                      onCancelRename?.();
                    }
                  } else if (e.key === 'Escape') {
                    e.preventDefault();
                    renameCommittedRef.current = true;
                    onCancelRename?.();
                  }
                }}
                onBlur={() => {
                  if (renameCommittedRef.current) return;
                  renameCommittedRef.current = true;
                  const trimmed = draftName.trim();
                  if (trimmed !== '' && trimmed !== entity.name) {
                    onCommitRename?.(entity.id, trimmed);
                  } else {
                    onCancelRename?.();
                  }
                }}
                className={`h-full w-full bg-transparent p-0 font-semibold leading-none outline-none caret-sky-400 ${
                  isSchemaCard
                    ? 'font-mono text-[12.5px]'
                    : 'font-sans text-[13.5px]'
                } ${
                  isDark
                    ? 'text-slate-100 selection:bg-sky-400/30'
                    : 'text-slate-900 selection:bg-sky-500/20'
                }`}
              />
            </div>
          </foreignObject>
        );
      })()}

      {/* 锁定位置微徽章（浮于卡片左上角，提示不可拖动） */}
      {isLocked && (
        <g
          data-testid={`entity-lock-badge-${entity.id}`}
          transform="translate(-6, -8)"
          pointerEvents="none"
        >
          <rect
            x={0}
            y={0}
            width={18}
            height={18}
            rx={9}
            fill={isDark ? '#1E293B' : '#FFFBEB'}
            stroke="#F59E0B"
            strokeWidth={1.1}
          />
          <rect
            x={5.2}
            y={8.4}
            width={7.6}
            height={5.6}
            rx={1.2}
            fill="none"
            stroke="#F59E0B"
            strokeWidth={1.2}
          />
          <path
            d="M 6.8 8.4 V 6.6 A 2.2 2.2 0 0 1 11.2 6.6 V 8.4"
            fill="none"
            stroke="#F59E0B"
            strokeWidth={1.2}
            strokeLinecap="round"
          />
        </g>
      )}

      {/* v0.15 画布可视化 Diff 状态微徽章（+ NEW / ~ MOD，浮于卡片右上角） */}
      {diffStatus !== undefined && (
        <g
          data-testid={`entity-diff-badge-${entity.id}`}
          transform={`translate(${Math.max(4, width - 52)}, -10)`}
          pointerEvents="none"
        >
          <rect
            x={0}
            y={0}
            width={48}
            height={17}
            rx={8.5}
            fill={
              diffStatus === 'added'
                ? isDark
                  ? '#064E3B'
                  : '#DCFCE7'
                : isDark
                  ? '#78350F'
                  : '#FEF3C7'
            }
            stroke={diffStatus === 'added' ? '#10B981' : '#F59E0B'}
            strokeWidth={1.1}
          />
          <text
            x={24}
            y={11.5}
            textAnchor="middle"
            fill={
              diffStatus === 'added'
                ? isDark
                  ? '#34D399'
                  : '#047857'
                : isDark
                  ? '#FBBF24'
                  : '#B45309'
            }
            fontSize={9}
            fontWeight={700}
            className="font-mono"
          >
            {diffStatus === 'added' ? '+ NEW' : '~ MOD'}
          </text>
        </g>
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
              <title>
                {tr(
                  '拖拽连线（拖到空白处松手可快速新建下游节点）',
                  'Drag to connect (drop on canvas to quick-create downstream node)',
                )}
              </title>
            </circle>
          ))}
        </g>
      )}
    </g>
  );
}, areEntityCardPropsEqual);
