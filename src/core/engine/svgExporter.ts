import {
  ENTITY_ACCENT_COLORS,
  isDataSchemaEntityKind,
  resolveEntityVisualAccent,
} from '../schema/constants';
import type {
  CrossingStyle,
  Entity,
  EntityKind,
  GroupTone,
  LodLevel,
  NodeProjection,
  Point,
  ProjectionFilterOptions,
  RelationKind,
  RenderedEdge,
  RouterOptions,
  SegmentCrossing,
  SemanticModel,
  SequenceFoldedLifelineGroup,
  ViewStylePreset,
  WorkspaceState,
} from '../schema/types';
import {
  computeServiceBoundaryContext,
  type ServiceBoundaryContext,
} from './boundaryContext';
import { applyEnvironmentOverlayToModel } from './overlays';
import { projectView } from './projection';
import {
  collectViewRelatedMemberIds,
  ER_CARD_HEADER_HEIGHT,
  ER_CARD_ROW_HEIGHT,
  getVisibleTableColumns,
  measureCardBounds,
  resolveViewLayoutLod,
  routeViewEdges,
} from './router';
import { computeSequenceLayout, getSequenceLayoutOptionsForLod } from './sequenceLayout';
import {
  buildSketchHatchPath,
  buildSketchLinePath,
  buildSketchPolylinePaths,
  buildSketchRoundedRectPaths,
} from './sketchGeometry';

const SKETCH_FONT_CSS =
  '"Segoe Print","Bradley Hand","Comic Sans MS","KaiTi","STKaiti",cursive,sans-serif';
const SKETCH_FONT_ATTR = ' font-family="Segoe Print"';
const ENG_SANS_FONT_ATTR = ' font-family="Segoe UI"';
const ENG_MONO_FONT_ATTR = ' font-family="Consolas"';

function r2(n: number): number {
  return Math.round(n * 100) / 100;
}

export type ExportTheme = 'dark' | 'light';
export type ExportBackground = 'solid' | 'transparent';
export type ExportStyleMode = ViewStylePreset;

export interface ExportFreehandStroke {
  id: string;
  color: string;
  width: number;
  points: readonly Point[];
}

export interface SvgExportOptions {
  lod?: LodLevel;
  padding?: number;
  filterOptions?: ProjectionFilterOptions;
  routerOptions?: Partial<RouterOptions>;
  includeGrid?: boolean;
  /** 背景模式：solid（默认画布底色）或 transparent（透明底，适配 PPT/文档嵌入） */
  background?: ExportBackground;
  /** 是否显示右下角角标水印（默认 true 保持向后兼容，UI 可一键关闭） */
  includeFooter?: boolean;
  /** 渲染风格（精密工程风 / 手绘草图风） */
  styleMode?: ExportStyleMode;
  /** 可选自由落绘批注层 */
  freehandStrokes?: readonly ExportFreehandStroke[];
  /** 可选选区裁剪：仅导出选中节点及其内部连线 */
  selectedEntityIds?: readonly string[];
  /** 可选环境叠加层 ID（导出前自动覆写节点规格） */
  activeEnvOverlayId?: string | null;
  /** 时序图专用：是否展示业务域泳道（默认 true 保持引擎兼容；画布 UI 透传实时开关） */
  includeDomainLanes?: boolean;
  /** 时序图专用：显式指定导出某条 Flow（用于瞬态时序预览） */
  sequenceFlowId?: string;
  /** 时序图专用：已展开的 REF 子时序键集合 */
  expandedSubFlowKeys?: ReadonlySet<string>;
  /** 时序图专用：瞬态暂存参与者 ID */
  extraParticipantIds?: readonly string[];
}

/**
 * 纯函数：生成跨平台安全且可读的导出文件名（剔除 Windows/macOS 非法字符，保留中英文）
 */
export function sanitizeExportFilename(raw: string, fallback = 'diagram'): string {
  const cleaned = raw
    .trim()
    .replace(/[\\/:*?"<>|]/g, '-')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '');
  if (cleaned === '') return fallback;
  // 按 Unicode 码点截断，既不切断代理对，也不在文件名末尾附加省略号 `…`
  const sliced = Array.from(cleaned).slice(0, 80).join('').replace(/[-.]+$/, '');
  return sliced === '' ? fallback : sliced;
}

export interface ExportedSvgDocument {
  svg: string;
  width: number;
  height: number;
}

function escapeXml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * 按 Unicode 码点安全截断（emoji / 生僻字等代理对绝不从中间切断），
 * 超长时在末尾追加省略号 `…`，返回值仍是合法 UTF-16 字符串。
 */
export function truncateByCodePoints(text: string, maxLen: number): string {
  const limit = Math.max(0, Math.floor(maxLen));
  if (limit === 0) return '';
  const codePoints = Array.from(text);
  if (codePoints.length <= limit) return text;
  if (limit === 1) return '…';
  return `${codePoints.slice(0, limit - 1).join('')}…`;
}

function truncate(text: string, maxLen: number): string {
  return truncateByCodePoints(text, maxLen);
}

function getEdgeStroke(kind: RelationKind, theme: ExportTheme): string {
  const isDark = theme === 'dark';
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

function getEdgeDash(kind: RelationKind): string {
  switch (kind) {
    case 'async':
      return ' stroke-dasharray="6 4"';
    case 'data_rw':
      return ' stroke-dasharray="3 3"';
    case 'depends':
      return ' stroke-dasharray="4 4"';
    default:
      return '';
  }
}

function buildRoundedPath(
  points: Point[],
  edgeCrossings: SegmentCrossing[],
  crossingStyle: CrossingStyle,
): string {
  if (points.length < 2) return '';
  const p0 = points[0];
  if (p0 === undefined) return '';
  const cmds: string[] = [`M ${p0.x} ${p0.y}`];
  const R = 6;
  const BR = 5;

  for (let i = 0; i < points.length - 1; i += 1) {
    const start = points[i];
    const end = points[i + 1];
    if (start === undefined || end === undefined) continue;
    const prev = i > 0 ? points[i - 1] : undefined;
    const next = i + 2 < points.length ? points[i + 2] : undefined;
    const dx = end.x - start.x;
    const dy = end.y - start.y;
    const len = Math.hypot(dx, dy);
    if (len < 0.05) continue;

    const ux = dx / len;
    const uy = dy / len;
    const tStart = prev !== undefined ? Math.min(R, len / 2) : 0;
    const tEnd = next !== undefined ? Math.min(R, len / 2) : 0;
    const sx = start.x + ux * tStart;
    const ex = end.x - ux * tEnd;
    const ey = end.y - uy * tEnd;

    if (Math.abs(dy) < 0.05 && Math.abs(dx) > 0.05 && edgeCrossings.length > 0) {
      const minX = Math.min(sx, ex);
      const maxX = Math.max(sx, ex);
      const hits = edgeCrossings
        .filter((c) => Math.abs(c.y - start.y) < 0.8 && c.x > minX + 6 && c.x < maxX - 6)
        .sort((a, b) => (dx > 0 ? a.x - b.x : b.x - a.x));
      const dir = dx > 0 ? 1 : -1;
      for (const hit of hits) {
        cmds.push(`L ${hit.x - dir * BR} ${start.y}`);
        if (crossingStyle === 'arc') {
          cmds.push(`A ${BR} ${BR} 0 0 ${dir > 0 ? 1 : 0} ${hit.x + dir * BR} ${start.y}`);
        } else {
          cmds.push(`M ${hit.x + dir * BR} ${start.y}`);
        }
      }
    }

    cmds.push(`L ${ex} ${ey}`);
    if (next !== undefined) {
      const ndx = next.x - end.x;
      const ndy = next.y - end.y;
      const nLen = Math.hypot(ndx, ndy);
      if (nLen > 0.05) {
        const nt = Math.min(R, nLen / 2);
        cmds.push(`Q ${end.x} ${end.y} ${end.x + (ndx / nLen) * nt} ${end.y + (ndy / nLen) * nt}`);
      }
    }
  }
  return cmds.join(' ');
}

function buildArrowPath(points: Point[]): string {
  if (points.length < 2) return '';
  const end = points[points.length - 1];
  const prev = points[points.length - 2];
  if (end === undefined || prev === undefined) return '';
  const dx = end.x - prev.x;
  const dy = end.y - prev.y;
  const len = Math.hypot(dx, dy);
  if (len < 0.05) return '';
  const ux = dx / len;
  const uy = dy / len;
  const bx = end.x - ux * 8;
  const by = end.y - uy * 8;
  const px = -uy * 4;
  const py = ux * 4;
  return `M ${end.x} ${end.y} L ${bx + px} ${by + py} L ${bx - px} ${by - py} Z`;
}

interface ExportGroupTonePalette {
  fill: string;
  fillOpacity: string;
  stroke: string;
  strokeOpacity: string;
  badgeFill: string;
  badgeFillOpacity: string;
  text: string;
}

const GROUP_TONES_DARK: Record<GroupTone, ExportGroupTonePalette> = {
  neutral: {
    fill: '#94A3B8',
    fillOpacity: '0.04',
    stroke: '#94A3B8',
    strokeOpacity: '0.22',
    badgeFill: '#1E293B',
    badgeFillOpacity: '0.92',
    text: '#94A3B8',
  },
  blue: {
    fill: '#38BDF8',
    fillOpacity: '0.045',
    stroke: '#38BDF8',
    strokeOpacity: '0.28',
    badgeFill: '#0F172A',
    badgeFillOpacity: '0.94',
    text: '#7DD3FC',
  },
  emerald: {
    fill: '#10B981',
    fillOpacity: '0.045',
    stroke: '#10B981',
    strokeOpacity: '0.28',
    badgeFill: '#0F172A',
    badgeFillOpacity: '0.94',
    text: '#6EE7B7',
  },
  amber: {
    fill: '#F59E0B',
    fillOpacity: '0.045',
    stroke: '#F59E0B',
    strokeOpacity: '0.28',
    badgeFill: '#0F172A',
    badgeFillOpacity: '0.94',
    text: '#FCD34D',
  },
  rose: {
    fill: '#F43F5E',
    fillOpacity: '0.045',
    stroke: '#F43F5E',
    strokeOpacity: '0.28',
    badgeFill: '#0F172A',
    badgeFillOpacity: '0.94',
    text: '#FDA4AF',
  },
  violet: {
    fill: '#8B5CF6',
    fillOpacity: '0.045',
    stroke: '#8B5CF6',
    strokeOpacity: '0.28',
    badgeFill: '#0F172A',
    badgeFillOpacity: '0.94',
    text: '#C4B5FD',
  },
};

const GROUP_TONES_LIGHT: Record<GroupTone, ExportGroupTonePalette> = {
  neutral: {
    fill: '#64748B',
    fillOpacity: '0.05',
    stroke: '#64748B',
    strokeOpacity: '0.28',
    badgeFill: '#F8FAFC',
    badgeFillOpacity: '0.96',
    text: '#475569',
  },
  blue: {
    fill: '#0284C7',
    fillOpacity: '0.045',
    stroke: '#0284C7',
    strokeOpacity: '0.28',
    badgeFill: '#F8FAFC',
    badgeFillOpacity: '0.96',
    text: '#0369A1',
  },
  emerald: {
    fill: '#059669',
    fillOpacity: '0.045',
    stroke: '#059669',
    strokeOpacity: '0.28',
    badgeFill: '#F8FAFC',
    badgeFillOpacity: '0.96',
    text: '#047857',
  },
  amber: {
    fill: '#D97706',
    fillOpacity: '0.045',
    stroke: '#D97706',
    strokeOpacity: '0.28',
    badgeFill: '#F8FAFC',
    badgeFillOpacity: '0.96',
    text: '#B45309',
  },
  rose: {
    fill: '#E11D48',
    fillOpacity: '0.045',
    stroke: '#E11D48',
    strokeOpacity: '0.28',
    badgeFill: '#F8FAFC',
    badgeFillOpacity: '0.96',
    text: '#BE123C',
  },
  violet: {
    fill: '#7C3AED',
    fillOpacity: '0.045',
    stroke: '#7C3AED',
    strokeOpacity: '0.28',
    badgeFill: '#F8FAFC',
    badgeFillOpacity: '0.96',
    text: '#6D28D9',
  },
};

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

function resolveComponentVisualRole(entity: Entity): { accent: string; label: string } | null {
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

function buildDetailEdgeLabel(edge: RenderedEdge, model: SemanticModel): string {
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

function estimateTextWidthPx(text: string, fontSize: number): number {
  const factor = fontSize / 10;
  let w = 0;
  for (const ch of text) {
    w += ch.charCodeAt(0) > 0x2e7f ? 10.2 * factor : 6.1 * factor;
  }
  return Math.ceil(w);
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

function toSafeSvgDomId(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_-]/g, '_');
}

/**
 * 纯几何精确计算贴合圆角卡片左侧的语义色条路径（不依赖 clip-path，所有 SVG 阅读器 100% 零溢角）
 */
function buildLeftAccentBarPath(
  x: number,
  y: number,
  barWidth: number,
  h: number,
  radius: number,
): string {
  const r = r2(Math.min(radius, h / 2));
  const a = Math.max(1, Math.min(barWidth, r));
  const dx = r - a;
  const dy = Math.sqrt(Math.max(0, r * r - dx * dx));
  const xLeft = r2(x);
  const xRight = r2(x + a);
  const yTop = r2(y + r - dy);
  const yArcTop = r2(y + r);
  const yArcBot = r2(y + h - r);
  const yBot = r2(y + h - r + dy);
  return `M ${xRight} ${yTop} A ${r} ${r} 0 0 0 ${xLeft} ${yArcTop} L ${xLeft} ${yArcBot} A ${r} ${r} 0 0 0 ${xRight} ${yBot} Z`;
}

/**
 * 纯几何精确计算贴合圆角卡片顶部的 ER 表头底色路径（不依赖 clip-path，零直角溢出）
 */
function buildCardHeaderBgPath(
  x: number,
  y: number,
  barWidth: number,
  w: number,
  headerH: number,
  radius: number,
): string {
  const r = r2(Math.min(radius, headerH - y, w / 2));
  const a = Math.max(1, Math.min(barWidth, r));
  const dx = r - a;
  const dy = Math.sqrt(Math.max(0, r * r - dx * dx));
  const yBase = r2(y);
  const yTop = r2(y + r - dy);
  const xStart = r2(x + a);
  const xArcLeft = r2(x + r);
  const xRight = r2(x + w);
  const xArcRight = r2(x + w - r);
  const yArcTop = r2(y + r);
  return `M ${xStart} ${yTop} A ${r} ${r} 0 0 1 ${xArcLeft} ${yBase} L ${xArcRight} ${yBase} A ${r} ${r} 0 0 1 ${xRight} ${yArcTop} L ${xRight} ${headerH} L ${xStart} ${headerH} Z`;
}

function buildSvgFontStyleTag(isSketch: boolean): string {
  // 用 @supports 包裹多字体回退链：
  // 1) Chrome / Edge / Safari / Firefox / Figma 等现代引擎启用完整跨平台字体回退栈（含中文字体回退）；
  // 2) QtSvg / Direct2D / Svg.NET 等原生看图器忽略 @supports，直接读取各 <text> 的单字体无引号属性，
  //    彻底避免单引号与逗号回退链导致 QFont::setFamily 匹配失败回退 Arial。
  if (isSketch) {
    return `<style>@supports (font-family: cursive){.sans,.mono,text{font-family:${SKETCH_FONT_CSS};letter-spacing:0.015em;}}</style>`;
  }
  return `<style>@supports (font-family: sans-serif){.sans{font-family:Inter,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;}.mono{font-family:"JetBrains Mono","Fira Code",ui-monospace,SFMono-Regular,Consolas,monospace;}}</style>`;
}

function renderEntityCardSvg(
  entity: Entity,
  x: number,
  y: number,
  w: number,
  h: number,
  lod: LodLevel,
  collapsed: boolean,
  theme: ExportTheme,
  styleMode: ExportStyleMode = 'engineering',
  relatedMemberIds?: ReadonlySet<string>,
): string {
  const isDark = theme === 'dark';
  const isSketch = styleMode === 'sketch';
  const componentRole = resolveComponentVisualRole(entity);
  const accent = componentRole?.accent ?? resolveEntityVisualAccent(entity);
  const cardBg = isSketch
    ? isDark
      ? '#1B1D26'
      : '#FFFEFA'
    : isDark
      ? '#111827'
      : '#FFFFFF';
  const headerBg = isSketch
    ? isDark
      ? '#212430'
      : '#F7F2E6'
    : isDark
      ? '#0F172A'
      : '#F8FAFC';
  const border = isSketch
    ? isDark
      ? '#64748B'
      : '#475569'
    : isDark
      ? '#1F2937'
      : '#E2E8F0';
  const dividerColor = isDark ? '#1F2937' : '#E2E8F0';
  const hatchStroke = isDark ? '#475569' : '#94A3B8';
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
  const radius = isSketch ? 12 : 8;
  const accentWidth = isSketch ? 6.5 : 3;
  // 手绘风略微内缩 0.6px 绘制色条与底色，确保手绘描边向内轻微抖动时绝不漏边
  const inset = isSketch ? 0.6 : 0;
  const accentPathD = buildLeftAccentBarPath(
    inset,
    inset,
    accentWidth,
    h - inset * 2,
    Math.max(2, radius - inset),
  );
  const sansFontAttr = isSketch ? SKETCH_FONT_ATTR : ENG_SANS_FONT_ATTR;
  const monoFontAttr = isSketch ? SKETCH_FONT_ATTR : ENG_MONO_FONT_ATTR;
  const titleWeight = isSketch ? 'bold' : '600';

  const inner: string[] = [
    isSketch
      ? `<path d="${accentPathD}" fill="${accent}" fill-opacity="0.78" />`
      : `<path d="${accentPathD}" fill="${accent}" />`,
  ];

  if (isDataSchemaEntityKind(entity.kind)) {
    const isCacheKey = entity.kind === 'cache_key';
    const isEventSchema = entity.kind === 'event_schema';
    const schemaBadge = isCacheKey
      ? `${(entity.spec?.dataStructure ?? 'string').toUpperCase()}${entity.spec?.ttl ? ` · ${entity.spec.ttl}` : ''}`
      : isEventSchema
        ? `${(entity.spec?.format ?? 'json').toUpperCase()}`
        : entity.kind === 'table'
          ? (entity.spec?.tableKind ?? 'entity')
          : 'entity';
    const titleLabel = isCacheKey
      ? (entity.spec?.keyPattern ?? entity.name)
      : isEventSchema
        ? (entity.spec?.topicName ?? entity.name)
        : entity.name;
    if (lod === 'macro') {
      const macroKindTag = isCacheKey
        ? `CACHE · ${(entity.spec?.dataStructure ?? 'string').toUpperCase()}`
        : isEventSchema
          ? `EVENT · ${(entity.spec?.format ?? 'json').toUpperCase()}`
          : `TABLE · ${entity.kind === 'table' ? (entity.spec?.tableKind ?? 'entity') : 'entity'}`;
      inner.push(`<text x="16" y="22" fill="${accent}" font-size="9.5" font-weight="${titleWeight}" class="mono"${monoFontAttr}>${escapeXml(macroKindTag.toUpperCase())}</text>`);
      inner.push(`<text x="16" y="40" fill="${textPrimary}" font-size="13.5" font-weight="${titleWeight}" class="mono"${monoFontAttr}>${escapeXml(truncate(titleLabel, 19))}</text>`);
    } else {
      const badgeW = Math.min(92, Math.max(54, schemaBadge.length * 6.5 + 14));
      const badgeX = w - badgeW - 10;
      const titleMaxChars = Math.max(14, Math.floor((badgeX - 20) / 7.5));
      const { columns, hiddenCount } = getVisibleTableColumns(
        entity,
        lod,
        collapsed,
        relatedMemberIds,
      );
      const headerPathD = buildCardHeaderBgPath(
        inset,
        inset,
        accentWidth,
        w - inset * 2,
        ER_CARD_HEADER_HEIGHT,
        Math.max(2, radius - inset),
      );
      inner.push(`<path d="${headerPathD}" fill="${headerBg}" />`);
      inner.push(`<text x="${isSketch ? 16 : 14}" y="23.5" fill="${textPrimary}" font-size="${isCacheKey || isEventSchema ? 12 : 12.5}" font-weight="${titleWeight}" class="mono"${monoFontAttr}>${escapeXml(truncate(titleLabel, titleMaxChars))}</text>`);
      inner.push(`<rect x="${badgeX}" y="10" width="${badgeW}" height="18" rx="${isSketch ? 7 : 5}" fill="${accent}" fill-opacity="0.14" stroke="${accent}" stroke-opacity="0.36" stroke-width="${isSketch ? 1.15 : 0.85}" />`);
      inner.push(`<text x="${badgeX + badgeW / 2}" y="22.2" text-anchor="middle" fill="${accent}" font-size="9" font-weight="${titleWeight}" class="mono"${monoFontAttr}>${escapeXml(truncate(schemaBadge, 13))}</text>`);
      if (!collapsed) {
        if (isSketch) {
          const divD = buildSketchLinePath(accentWidth + inset, ER_CARD_HEADER_HEIGHT, w - inset, ER_CARD_HEADER_HEIGHT, `${entity.id}:div`, 0.7);
          inner.push(`<path d="${divD}" fill="none" stroke="${border}" stroke-width="1.25" stroke-linecap="round" />`);
        } else {
          inner.push(`<line x1="${accentWidth}" y1="${ER_CARD_HEADER_HEIGHT}" x2="${w}" y2="${ER_CARD_HEADER_HEIGHT}" stroke="${dividerColor}" stroke-width="1" />`);
        }
        columns.forEach((col, idx) => {
          const rowTop = ER_CARD_HEADER_HEIGHT + idx * ER_CARD_ROW_HEIGHT;
          const baseY = rowTop + 16;
          if (idx > 0) {
            inner.push(`<line x1="10" y1="${rowTop}" x2="${w - 10}" y2="${rowTop}" stroke="${dividerColor}" stroke-width="0.5" stroke-opacity="0.6" />`);
          }
          const isPk = col.constraints?.includes('PK') ?? false;
          const isFk = col.constraints?.includes('FK') ?? false;
          const tag = isPk ? 'PK' : isFk ? 'FK' : (col.constraints?.[0] ?? '');
          const tagColor = isPk ? '#F59E0B' : isFk ? '#38BDF8' : textMuted;
          if (tag !== '') {
            inner.push(`<text x="${isSketch ? 16 : 14}" y="${baseY}" fill="${tagColor}" font-size="9" font-weight="bold" class="mono"${monoFontAttr}>${escapeXml(tag)}</text>`);
          }
          inner.push(`<text x="${isSketch ? 40 : 38}" y="${baseY}" fill="${textPrimary}" font-size="11" class="mono"${monoFontAttr}>${escapeXml(truncate(col.name, lod === 'detail' ? 16 : 14))}</text>`);
          if (col.sensitive === true) {
            inner.push(`<rect x="${w - 108}" y="${rowTop + 6}" width="24" height="13" rx="3" fill="#F59E0B" fill-opacity="0.16" stroke="#F59E0B" stroke-opacity="0.45" stroke-width="0.7" />`);
            inner.push(`<text x="${w - 96}" y="${rowTop + 15.5}" text-anchor="middle" fill="#F59E0B" font-size="8" font-weight="bold" class="mono"${monoFontAttr}>PII</text>`);
          }
          const typeStr =
            lod === 'detail' && col.defaultValue !== undefined
              ? `${col.dataType ?? ''} = ${col.defaultValue}`
              : (col.dataType ?? '');
          inner.push(`<text x="${w - 12}" y="${baseY}" text-anchor="end" fill="${textSecondary}" font-size="10" class="mono"${monoFontAttr}>${escapeXml(truncate(typeStr, lod === 'detail' ? 18 : 13))}</text>`);
        });
        if (hiddenCount > 0) {
          const fy = ER_CARD_HEADER_HEIGHT + columns.length * ER_CARD_ROW_HEIGHT + 16;
          inner.push(`<text x="${isSketch ? 16 : 14}" y="${fy}" fill="${textMuted}" font-size="10" class="mono"${monoFontAttr}>+${hiddenCount} 个${isCacheKey || isEventSchema ? '字段' : '列'}</text>`);
        }
      }
    }
  } else {
    const padLeft = 14;
    const kindLabel = componentRole?.label ?? KIND_SHORT_LABELS[entity.kind];
    const tierBadge = getTierOrSlaBadge(entity);
    if (lod === 'macro') {
      inner.push(`<text x="16" y="21" fill="${accent}" font-size="9.5" font-weight="${titleWeight}" letter-spacing="0.06em" class="mono"${monoFontAttr}>${escapeXml(kindLabel)}</text>`);
      inner.push(`<text x="16" y="42" fill="${textPrimary}" font-size="14" font-weight="${titleWeight}" class="sans"${sansFontAttr}>${escapeXml(truncate(entity.name, 16))}</text>`);
    } else if (lod === 'detail' && !collapsed) {
      const techs = (entity.tech ?? []).slice(0, 2);
      inner.push(`<text x="${padLeft}" y="20" fill="${accent}" font-size="9.5" font-weight="${titleWeight}" letter-spacing="0.06em" class="mono"${monoFontAttr}>${escapeXml(kindLabel)}</text>`);
      if (tierBadge !== null) {
        inner.push(`<text x="${w - 12}" y="20" text-anchor="end" fill="${textMuted}" font-size="9.5" class="mono"${monoFontAttr}>${escapeXml(truncate(tierBadge, 16))}</text>`);
      }
      inner.push(`<text x="${padLeft}" y="41" fill="${textPrimary}" font-size="14" font-weight="${titleWeight}" class="sans"${sansFontAttr}>${escapeXml(truncate(entity.name, 24))}</text>`);
      if (techs.length > 0) {
        inner.push(`<text x="${padLeft}" y="57" fill="${textSecondary}" font-size="10" class="mono"${monoFontAttr}>${escapeXml(techs.join(' · '))}</text>`);
      }
      let cursorY = 66;
      if (entity.summary !== undefined && entity.summary.trim() !== '') {
        inner.push(`<text x="${padLeft}" y="${cursorY + 14}" fill="${textSecondary}" font-size="10.5" class="sans"${sansFontAttr}>${escapeXml(truncate(entity.summary.trim(), 28))}</text>`);
        cursorY += 30;
      }
      const specEntries = entity.spec !== undefined ? Object.entries(entity.spec).slice(0, 4) : [];
      if (specEntries.length > 0) {
        const topY = cursorY + 4;
        inner.push(`<line x1="12" y1="${topY}" x2="${w - 12}" y2="${topY}" stroke="${dividerColor}" stroke-width="0.8" />`);
        specEntries.forEach(([k, v], idx) => {
          const rowY = topY + 15 + idx * 18;
          inner.push(`<text x="${padLeft}" y="${rowY}" fill="${textMuted}" font-size="9.5" class="mono"${monoFontAttr}>${escapeXml(k)}</text>`);
          inner.push(`<text x="${w - 14}" y="${rowY}" text-anchor="end" fill="${textPrimary}" font-size="9.5" class="mono"${monoFontAttr}>${escapeXml(truncate(String(v), 20))}</text>`);
        });
        cursorY += 10 + specEntries.length * 18;
      }
      const members = (entity.members ?? []).slice(0, 6);
      if (members.length > 0) {
        const topY = cursorY + 4;
        inner.push(`<line x1="12" y1="${topY}" x2="${w - 12}" y2="${topY}" stroke="${dividerColor}" stroke-width="0.8" />`);
        inner.push(`<text x="${padLeft}" y="${topY + 14}" fill="${textMuted}" font-size="9" font-weight="${titleWeight}" class="mono"${monoFontAttr}>MEMBERS (${entity.members?.length ?? 0})</text>`);
        members.forEach((m, idx) => {
          const rowY = topY + 32 + idx * 20;
          inner.push(`<text x="${padLeft}" y="${rowY}" fill="${textPrimary}" font-size="10" class="mono"${monoFontAttr}>${escapeXml(truncate(m.name, 26))}</text>`);
          if (m.partitions !== undefined) {
            inner.push(`<text x="${w - 14}" y="${rowY}" text-anchor="end" fill="${textMuted}" font-size="9" class="mono"${monoFontAttr}>p:${m.partitions}</text>`);
          }
        });
      }
    } else {
      inner.push(`<text x="${padLeft}" y="20" fill="${accent}" font-size="9.5" font-weight="${titleWeight}" letter-spacing="0.06em" class="mono"${monoFontAttr}>${escapeXml(kindLabel)}</text>`);
      if (tierBadge !== null) {
        inner.push(`<text x="${w - 12}" y="20" text-anchor="end" fill="${textMuted}" font-size="9.5" class="mono"${monoFontAttr}>${escapeXml(truncate(tierBadge, 14))}</text>`);
      }
      inner.push(`<text x="${padLeft}" y="42" fill="${textPrimary}" font-size="13.5" font-weight="${titleWeight}" class="sans"${sansFontAttr}>${escapeXml(truncate(entity.name, 22))}</text>`);
      if (!collapsed) {
        const techs = (entity.tech ?? []).slice(0, 2);
        if (
          techs.length === 0 &&
          entity.kind === 'component' &&
          entity.spec?.responsibility !== undefined &&
          entity.spec.responsibility.trim() !== ''
        ) {
          inner.push(`<text x="${padLeft}" y="67" fill="${textSecondary}" font-size="10.5" class="sans"${sansFontAttr}>${escapeXml(truncate(entity.spec.responsibility.trim(), 22))}</text>`);
        } else {
          let offsetX = padLeft;
          for (const tech of techs) {
            const label = truncate(tech, 15);
            let textW = 0;
            for (const ch of label) {
              textW += ch.charCodeAt(0) > 0x2e7f ? 10 : 6.4;
            }
            const pw = Math.min(116, Math.max(36, Math.ceil(textW + 16)));
            if (offsetX + pw > w - 12 && offsetX > padLeft) break;
            inner.push(`<rect x="${offsetX}" y="54" width="${pw}" height="19" rx="4" fill="${pillBg}" stroke="${pillBorder}" stroke-width="0.75" />`);
            inner.push(`<text x="${offsetX + pw / 2}" y="66.5" text-anchor="middle" fill="${textSecondary}" font-size="9.5" class="mono"${monoFontAttr}>${escapeXml(label)}</text>`);
            offsetX += pw + 6;
          }
        }
      }
    }
  }

  let cardChromeSvg: string;
  if (isSketch) {
    const hatchD = buildSketchHatchPath(5, 5, w, h, 7, `${entity.id}:hatch`);
    const shadowOutline = buildSketchRoundedRectPaths(5, 5, w, h, radius, `${entity.id}:shd`, 0.75);
    const cardPaths = buildSketchRoundedRectPaths(0, 0, w, h, radius, `${entity.id}:card`, 0.95);
    cardChromeSvg = [
      `<path d="${hatchD}" fill="none" stroke="${hatchStroke}" stroke-width="1.15" stroke-opacity="0.48" stroke-linecap="round" />`,
      `<path d="${shadowOutline.primary}" fill="none" stroke="${border}" stroke-opacity="0.28" stroke-width="0.95" stroke-linecap="round" stroke-linejoin="round" />`,
      `<rect x="${inset}" y="${inset}" width="${w - inset * 2}" height="${h - inset * 2}" rx="${radius - inset}" ry="${radius - inset}" fill="${cardBg}" />`,
      `<g>${inner.join('')}</g>`,
      `<path d="${cardPaths.primary}" fill="none" stroke="${border}" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" />`,
      `<path d="${cardPaths.secondary}" fill="none" stroke="${border}" stroke-opacity="0.45" stroke-width="1.05" stroke-linecap="round" stroke-linejoin="round" />`,
    ].join('');
  } else {
    cardChromeSvg = [
      `<rect x="0" y="0" width="${w}" height="${h}" rx="${radius}" ry="${radius}" fill="${cardBg}" />`,
      `<g>${inner.join('')}</g>`,
      `<rect x="0" y="0" width="${w}" height="${h}" rx="${radius}" ry="${radius}" fill="none" stroke="${border}" stroke-width="1" />`,
    ].join('');
  }

  return `<g transform="translate(${x}, ${y})">${cardChromeSvg}</g>`;
}

/**
 * 确定性纯函数：为 L2 业务域 / L3 服务内部组件视图渲染边界容器与上下游外部上下文桩（严格 SVG 1.1，零 clipPath/filter/rgba）
 */
function renderBoundaryContextSvg(
  context: ServiceBoundaryContext,
  nodes: Record<string, NodeProjection>,
  theme: ExportTheme,
  styleMode: ExportStyleMode,
): string {
  const isDark = theme === 'dark';
  const isSketch = styleMode === 'sketch';
  const { boundaryLevel, hostEntity, scopeRect, exposedEndpoints, upstreamStubs, downstreamStubs } =
    context;
  const isL2Domain = boundaryLevel === 'l2_domain';
  const hostAccent = ENTITY_ACCENT_COLORS[hostEntity.kind];
  const sansFontAttr = isSketch ? SKETCH_FONT_ATTR : ENG_SANS_FONT_ATTR;
  const monoFontAttr = isSketch ? SKETCH_FONT_ATTR : ENG_MONO_FONT_ATTR;
  const titleWeight = isSketch ? 'bold' : '600';

  const scopeFill = isL2Domain
    ? isDark
      ? '#8B5CF6'
      : '#7C3AED'
    : isDark
      ? '#38BDF8'
      : '#0284C7';
  const scopeFillOp = isL2Domain ? (isDark ? '0.04' : '0.035') : '0.035';
  const scopeStroke = isL2Domain
    ? isDark
      ? '#A78BFA'
      : '#7C3AED'
    : isDark
      ? '#38BDF8'
      : '#0284C7';
  const scopeStrokeOp = isL2Domain ? (isDark ? '0.42' : '0.36') : '0.35';
  const headerTitleColor = isL2Domain
    ? isDark
      ? '#C4B5FD'
      : '#6D28D9'
    : isDark
      ? '#7DD3FC'
      : '#0369A1';
  const headerBg = isSketch
    ? isDark
      ? '#1B1D26'
      : '#FFFEFA'
    : isDark
      ? '#0F172A'
      : '#F8FAFC';
  const headerBgOp = isDark ? '0.94' : '0.96';
  const stubBg = isSketch
    ? isDark
      ? '#1B1D26'
      : '#FFFEFA'
    : isDark
      ? '#111827'
      : '#FFFFFF';
  const stubBgOp = isDark ? '0.78' : '0.9';
  const stubBorder = isSketch ? (isDark ? '#64748B' : '#475569') : isDark ? '#334155' : '#94A3B8';
  const textPrimary = isDark ? '#E2E8F0' : '#0F172A';
  const textMuted = isDark ? '#94A3B8' : '#64748B';

  const hostTitle = `${hostEntity.name} · ${isL2Domain ? 'L2 业务域边界' : 'L3 内部组件边界'}`;
  const pillW = Math.min(
    Math.max(160, scopeRect.width - 32),
    Math.max(220, estimateTextWidthPx(hostTitle, 11) + 42),
  );
  const pillX = scopeRect.x + 16;
  const pillY = scopeRect.y - 14;

  const domainMetaSummary =
    hostEntity.kind === 'domain' && hostEntity.spec !== undefined
      ? [
          hostEntity.spec.boundaryType,
          hostEntity.spec.securityZone !== undefined ? `zone: ${hostEntity.spec.securityZone}` : undefined,
          hostEntity.spec.owner !== undefined ? `owner: ${hostEntity.spec.owner}` : undefined,
        ]
          .filter((s): s is string => s !== undefined && s !== '')
          .join(' · ')
      : '';

  const parts: string[] = [];

  // 1. 宿主边界框与顶部胶囊
  if (isSketch) {
    const scopePaths = buildSketchRoundedRectPaths(
      scopeRect.x,
      scopeRect.y,
      scopeRect.width,
      scopeRect.height,
      20,
      `bnd:${hostEntity.id}`,
      0.9,
    );
    const pillPaths = buildSketchRoundedRectPaths(
      pillX,
      pillY,
      pillW,
      26,
      9,
      `bndp:${hostEntity.id}`,
      0.7,
    );
    parts.push(
      `<rect x="${scopeRect.x}" y="${scopeRect.y}" width="${scopeRect.width}" height="${scopeRect.height}" rx="20" fill="${scopeFill}" fill-opacity="${scopeFillOp}" />`,
      `<path d="${scopePaths.primary}" fill="none" stroke="${scopeStroke}" stroke-opacity="${scopeStrokeOp}" stroke-width="1.9" stroke-dasharray="10 6" stroke-linecap="round" stroke-linejoin="round" />`,
      `<rect x="${pillX}" y="${pillY}" width="${pillW}" height="26" rx="9" fill="${headerBg}" fill-opacity="${headerBgOp}" />`,
      `<path d="${pillPaths.primary}" fill="none" stroke="${scopeStroke}" stroke-opacity="${scopeStrokeOp}" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" />`,
    );
  } else {
    parts.push(
      `<rect x="${scopeRect.x}" y="${scopeRect.y}" width="${scopeRect.width}" height="${scopeRect.height}" rx="14" fill="${scopeFill}" fill-opacity="${scopeFillOp}" stroke="${scopeStroke}" stroke-opacity="${scopeStrokeOp}" stroke-width="1.5" stroke-dasharray="7 5" />`,
      `<rect x="${pillX}" y="${pillY}" width="${pillW}" height="26" rx="8" fill="${headerBg}" fill-opacity="${headerBgOp}" stroke="${scopeStroke}" stroke-opacity="${scopeStrokeOp}" stroke-width="1.1" />`,
    );
  }

  parts.push(
    `<circle cx="${pillX + 14}" cy="${pillY + 13}" r="4" fill="${hostAccent}" />`,
    `<text x="${pillX + 24}" y="${pillY + 17}" fill="${headerTitleColor}" font-size="11" font-weight="${titleWeight}" class="mono"${monoFontAttr}>${escapeXml(hostTitle)}</text>`,
  );

  if (isL2Domain && domainMetaSummary !== '') {
    parts.push(
      `<text x="${scopeRect.x + 18}" y="${scopeRect.y + 30}" fill="${textMuted}" font-size="9.5" class="mono"${monoFontAttr}>${escapeXml(`域边界属性：${domainMetaSummary}`)}</text>`,
    );
  } else if (!isL2Domain && exposedEndpoints.length > 0) {
    const apiLine = `API 入口：${exposedEndpoints.slice(0, 4).map((ep) => ep.name).join(' · ')}${exposedEndpoints.length > 4 ? ` (+${exposedEndpoints.length - 4})` : ''}`;
    parts.push(
      `<text x="${scopeRect.x + 18}" y="${scopeRect.y + 30}" fill="${textMuted}" font-size="9.5" class="mono"${monoFontAttr}>${escapeXml(apiLine)}</text>`,
    );
  }

  // 2. 上下游外部边界桩与跨边界虚线连线
  const allStubs = [...upstreamStubs, ...downstreamStubs];
  for (const stub of allStubs) {
    const accent = ENTITY_ACCENT_COLORS[stub.entityKind];
    const isUp = stub.side === 'upstream';
    const stubPortX = isUp ? stub.rect.x + stub.rect.width : stub.rect.x;
    const stubPortY = stub.rect.y + stub.rect.height / 2;

    const linksByInternal = new Map<string, typeof stub.links>();
    for (const link of stub.links) {
      const key =
        link.internalTargetId !== undefined && nodes[link.internalTargetId] !== undefined
          ? link.internalTargetId
          : '__boundary__';
      const arr = linksByInternal.get(key) ?? [];
      arr.push(link);
      linksByInternal.set(key, arr);
    }

    const connectionEntries = Array.from(linksByInternal.entries()).map(([key, groupLinks]) => {
      const directNode = key !== '__boundary__' ? nodes[key] : undefined;
      const boundaryX = isUp
        ? directNode !== undefined
          ? directNode.x
          : scopeRect.x
        : directNode !== undefined
          ? directNode.x + (directNode.width ?? 230)
          : scopeRect.x + scopeRect.width;
      const boundaryY =
        directNode !== undefined
          ? directNode.y + (directNode.height ?? 96) / 2
          : Math.max(scopeRect.y + 40, Math.min(scopeRect.y + scopeRect.height - 40, stubPortY));
      return { key, groupLinks, boundaryX, boundaryY };
    });
    connectionEntries.sort((a, b) => a.boundaryY - b.boundaryY);
    const connCount = connectionEntries.length;

    connectionEntries.forEach(({ groupLinks, boundaryX, boundaryY }, idx) => {
      const spread = Math.min(28, Math.max(0, (connCount - 1) * 12));
      const localStubY =
        connCount <= 1
          ? stubPortY
          : stubPortY - spread / 2 + (spread * idx) / (connCount - 1);
      const midX = r2((stubPortX + boundaryX) / 2);
      const primaryLink = groupLinks[0];
      const uniqueProtocols = Array.from(
        new Set(
          groupLinks
            .map((l) => l.protocol || l.label)
            .filter((s) => s !== ''),
        ),
      );
      const linkBadge =
        groupLinks.length > 1
          ? uniqueProtocols.length > 1
            ? uniqueProtocols.slice(0, 2).join(' / ')
            : `${uniqueProtocols[0] ?? ''} · ${groupLinks.length}`
          : (primaryLink?.protocol ?? primaryLink?.label ?? '');
      const lineColor =
        primaryLink?.kind === 'async'
          ? '#10B981'
          : primaryLink?.kind === 'data_rw'
            ? '#F59E0B'
            : '#38BDF8';
      const arrowTipX = isUp ? boundaryX : stubPortX;
      const arrowTipY = r2(isUp ? boundaryY : localStubY);
      const t = connCount <= 1 ? 0.5 : 0.34 + (idx % 3) * 0.14;
      const omt = 1 - t;
      const labelX = r2(
        omt * omt * omt * stubPortX +
          3 * omt * omt * t * midX +
          3 * omt * t * t * midX +
          t * t * t * boundaryX,
      );
      const labelY = r2(
        omt * omt * omt * localStubY +
          3 * omt * omt * t * localStubY +
          3 * omt * t * t * boundaryY +
          t * t * t * boundaryY,
      );
      parts.push(
        `<path d="M ${r2(stubPortX)} ${r2(localStubY)} C ${midX} ${r2(localStubY)}, ${midX} ${r2(boundaryY)}, ${r2(boundaryX)} ${r2(boundaryY)}" fill="none" stroke="${lineColor}" stroke-width="${isSketch ? 1.65 : 1.4}" stroke-opacity="0.72" stroke-dasharray="5 4" stroke-linecap="round" />`,
        `<path d="M ${r2(arrowTipX)} ${arrowTipY} L ${r2(arrowTipX - 7)} ${r2(arrowTipY - 3.5)} L ${r2(arrowTipX - 7)} ${r2(arrowTipY + 3.5)} Z" fill="${lineColor}" fill-opacity="0.85" />`,
      );
      if (linkBadge !== '') {
        parts.push(
          `<text x="${labelX}" y="${r2(labelY - 6)}" text-anchor="middle" fill="${textMuted}" font-size="9.5" class="mono"${monoFontAttr}>${escapeXml(linkBadge)}</text>`,
        );
      }
    });

    const stubR = isSketch ? 11 : 8;
    const stubInset = isSketch ? 0.6 : 0;
    const stubAccentD = buildLeftAccentBarPath(
      stub.rect.x + stubInset,
      stub.rect.y + stubInset,
      isSketch ? 5.5 : 3,
      stub.rect.height - stubInset * 2,
      Math.max(2, stubR - stubInset),
    );
    const stubRoleLabel = `${isUp ? '← 上游调用' : '下游依赖 →'} · ${stub.entityKind.toUpperCase()}`;
    const stubSubText = stub.techSummary.trim() !== '' ? truncate(stub.techSummary, 20) : stub.entityKind;

    if (isSketch) {
      const stubPaths = buildSketchRoundedRectPaths(
        stub.rect.x,
        stub.rect.y,
        stub.rect.width,
        stub.rect.height,
        stubR,
        `stub:${stub.side}:${stub.entityId}`,
        0.8,
      );
      parts.push(
        `<rect x="${r2(stub.rect.x + stubInset)}" y="${r2(stub.rect.y + stubInset)}" width="${r2(stub.rect.width - stubInset * 2)}" height="${r2(stub.rect.height - stubInset * 2)}" rx="${r2(stubR - stubInset)}" fill="${stubBg}" fill-opacity="${stubBgOp}" />`,
        `<path d="${stubAccentD}" fill="${accent}" fill-opacity="0.75" />`,
        `<path d="${stubPaths.primary}" fill="none" stroke="${stubBorder}" stroke-width="1.35" stroke-dasharray="5 3.5" stroke-linecap="round" stroke-linejoin="round" />`,
      );
    } else {
      parts.push(
        `<rect x="${stub.rect.x}" y="${stub.rect.y}" width="${stub.rect.width}" height="${stub.rect.height}" rx="${stubR}" fill="${stubBg}" fill-opacity="${stubBgOp}" />`,
        `<path d="${stubAccentD}" fill="${accent}" fill-opacity="0.8" />`,
        `<rect x="${stub.rect.x}" y="${stub.rect.y}" width="${stub.rect.width}" height="${stub.rect.height}" rx="${stubR}" fill="none" stroke="${stubBorder}" stroke-width="1.1" stroke-dasharray="4 3" />`,
      );
    }

    parts.push(
      `<text x="${stub.rect.x + 12}" y="${stub.rect.y + 18}" fill="${accent}" font-size="8.5" font-weight="${titleWeight}" class="mono"${monoFontAttr}>${escapeXml(stubRoleLabel)}</text>`,
      `<text x="${stub.rect.x + 12}" y="${stub.rect.y + 37}" fill="${textPrimary}" font-size="12" font-weight="${titleWeight}" class="sans"${sansFontAttr}>${escapeXml(truncate(stub.name, 18))}</text>`,
      `<text x="${stub.rect.x + 12}" y="${stub.rect.y + 53}" fill="${textMuted}" font-size="9" class="mono"${monoFontAttr}>${escapeXml(stubSubText)}</text>`,
    );
  }

  return `<g>${parts.join('')}</g>`;
}

export interface SequenceSvgExportOptions {
  includeGrid?: boolean;
  background?: ExportBackground;
  includeFooter?: boolean;
  styleMode?: ExportStyleMode;
  includeDomainLanes?: boolean;
  activeEnvOverlayId?: string | null;
  participantOrder?: readonly string[];
  foldedLifelineGroups?: readonly SequenceFoldedLifelineGroup[];
  expandedSubFlowKeys?: ReadonlySet<string>;
  extraParticipantIds?: readonly string[];
  /** 时序视图显示粒度（macro=脉络精简 / standard=标准交互 / detail=完整契约） */
  lod?: LodLevel;
}

/**
 * 确定性纯函数：将业务链路 Flow 导出为独立高锐度时序图 SVG（支持暗/亮双主题、透明底与泳道显隐）
 */
export function generateSequenceSvg(
  workspace: WorkspaceState,
  flowId: string,
  theme: ExportTheme,
  options?: SequenceSvgExportOptions,
): ExportedSvgDocument {
  const effectiveModel = applyEnvironmentOverlayToModel(
    workspace.model,
    options?.activeEnvOverlayId ?? null,
  );
  const flow = effectiveModel.flows[flowId];
  if (flow === undefined) {
    return {
      svg: `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="80"></svg>`,
      width: 320,
      height: 80,
    };
  }

  const seqLod: LodLevel = options?.lod ?? 'standard';
  const seqLayoutOpts: Parameters<typeof computeSequenceLayout>[2] = {
    ...getSequenceLayoutOptionsForLod(seqLod),
    topMargin: 58,
  };
  if (options?.participantOrder !== undefined && options.participantOrder.length > 0) {
    seqLayoutOpts.participantOrder = options.participantOrder;
  }
  if (options?.foldedLifelineGroups !== undefined && options.foldedLifelineGroups.length > 0) {
    seqLayoutOpts.foldedLifelineGroups = options.foldedLifelineGroups;
  }
  if (options?.includeDomainLanes !== undefined) {
    seqLayoutOpts.includeDomainLanes = options.includeDomainLanes;
  }
  if (options?.expandedSubFlowKeys !== undefined && options.expandedSubFlowKeys.size > 0) {
    seqLayoutOpts.expandedSubFlowKeys = options.expandedSubFlowKeys;
  }
  if (options?.extraParticipantIds !== undefined && options.extraParticipantIds.length > 0) {
    seqLayoutOpts.extraParticipantIds = options.extraParticipantIds;
  }

  const layout = computeSequenceLayout(effectiveModel, flow, seqLayoutOpts);
  const isDark = theme === 'dark';
  const isTransparent = options?.background === 'transparent';
  const includeFooter = options?.includeFooter !== false;
  const includeGrid = !isTransparent && options?.includeGrid !== false;
  const isSketch = options?.styleMode === 'sketch';
  const bg = isSketch
    ? isDark
      ? '#15161B'
      : '#FBF8F1'
    : isDark
      ? '#0B0F17'
      : '#F8FAFC';
  const dotColor = isSketch
    ? isDark
      ? '#2D313E'
      : '#D6CFC0'
    : isDark
      ? '#1E293B'
      : '#CBD5E1';
  const cardBg = isSketch
    ? isDark
      ? '#1B1D26'
      : '#FFFEFA'
    : isDark
      ? '#111827'
      : '#FFFFFF';
  const cardBorder = isSketch
    ? isDark
      ? '#64748B'
      : '#475569'
    : isDark
      ? '#1F2937'
      : '#CBD5E1';
  const textPrimary = isDark ? '#F1F5F9' : '#0F172A';
  const textSecondary = isDark ? '#94A3B8' : '#475569';
  const lifelineStroke = isSketch
    ? isDark
      ? '#64748B'
      : '#64748B'
    : isDark
      ? '#334155'
      : '#94A3B8';
  const hatchStroke = isDark ? '#475569' : '#94A3B8';
  const sansFontAttr = isSketch ? SKETCH_FONT_ATTR : ENG_SANS_FONT_ATTR;
  const monoFontAttr = isSketch ? SKETCH_FONT_ATTR : ENG_MONO_FONT_ATTR;
  const titleWeight = isSketch ? 'bold' : '600';

  const domainLaneSvgs = layout.domainLanes
    .map((lane) => {
      const darkPalettes = [
        { accent: '#A78BFA', header: '#8B5CF6', headerOp: '0.14', band: '#8B5CF6', bandOp: '0.04', stroke: '#A78BFA', strokeOp: '0.34', text: '#DDD6FE' },
        { accent: '#38BDF8', header: '#38BDF8', headerOp: '0.13', band: '#38BDF8', bandOp: '0.04', stroke: '#38BDF8', strokeOp: '0.34', text: '#BAE6FD' },
        { accent: '#34D399', header: '#10B981', headerOp: '0.13', band: '#10B981', bandOp: '0.04', stroke: '#34D399', strokeOp: '0.34', text: '#A7F3D0' },
        { accent: '#FBBF24', header: '#F59E0B', headerOp: '0.13', band: '#F59E0B', bandOp: '0.04', stroke: '#FBBF24', strokeOp: '0.34', text: '#FDE68A' },
      ];
      const lightPalettes = [
        { accent: '#7C3AED', header: '#7C3AED', headerOp: '0.09', band: '#7C3AED', bandOp: '0.03', stroke: '#7C3AED', strokeOp: '0.25', text: '#5B21B6' },
        { accent: '#0284C7', header: '#0284C7', headerOp: '0.09', band: '#0284C7', bandOp: '0.03', stroke: '#0284C7', strokeOp: '0.25', text: '#075985' },
        { accent: '#059669', header: '#059669', headerOp: '0.09', band: '#059669', bandOp: '0.03', stroke: '#059669', strokeOp: '0.25', text: '#065F46' },
        { accent: '#D97706', header: '#D97706', headerOp: '0.09', band: '#D97706', bandOp: '0.03', stroke: '#D97706', strokeOp: '0.25', text: '#92400E' },
      ];
      const shared = isDark
        ? { accent: '#94A3B8', header: '#334155', headerOp: '0.35', band: '#94A3B8', bandOp: '0.025', stroke: '#94A3B8', strokeOp: '0.24', text: '#94A3B8' }
        : { accent: '#64748B', header: '#E2E8F0', headerOp: '0.65', band: '#94A3B8', bandOp: '0.04', stroke: '#94A3B8', strokeOp: '0.35', text: '#475569' };
      const palettes = isDark ? darkPalettes : lightPalettes;
      const st = lane.isShared ? shared : palettes[Math.abs(lane.colorIndex) % palettes.length]!;
      return `<g><rect x="${lane.x}" y="${lane.bandY}" width="${lane.width}" height="${lane.bandHeight}" rx="12" fill="${st.band}" fill-opacity="${st.bandOp}" stroke="${st.stroke}" stroke-opacity="${st.strokeOp}" stroke-width="1" stroke-dasharray="5 4" /><rect x="${lane.x}" y="${lane.y}" width="${lane.width}" height="${lane.height}" rx="10" fill="${st.header}" fill-opacity="${st.headerOp}" stroke="${st.stroke}" stroke-opacity="${st.strokeOp}" stroke-width="1" /><circle cx="${lane.x + 14}" cy="${lane.y + lane.height / 2}" r="3" fill="${st.accent}" /><text x="${lane.x + 24}" y="${lane.y + lane.height / 2 + 3.5}" fill="${st.text}" font-size="10.5" font-weight="${titleWeight}" class="sans"${sansFontAttr}>${escapeXml(truncate(lane.domainName, 24))}</text></g>`;
    })
    .join('');

  const frameSvgs = layout.frames
    .map((f) => {
      const style =
        f.kind === 'par'
          ? isDark
            ? { stroke: '#8B5CF6', strokeOp: '0.5', fill: '#8B5CF6', fillOp: '0.05', badgeBg: '#8B5CF6', badgeOp: '0.24', badgeText: '#DDD6FE' }
            : { stroke: '#7C3AED', strokeOp: '0.42', fill: '#7C3AED', fillOp: '0.04', badgeBg: '#7C3AED', badgeOp: '0.14', badgeText: '#5B21B6' }
          : f.kind === 'fallback'
            ? isDark
              ? { stroke: '#F43F5E', strokeOp: '0.5', fill: '#F43F5E', fillOp: '0.05', badgeBg: '#F43F5E', badgeOp: '0.24', badgeText: '#FECDD3' }
              : { stroke: '#E11D48', strokeOp: '0.4', fill: '#E11D48', fillOp: '0.04', badgeBg: '#E11D48', badgeOp: '0.14', badgeText: '#BE123C' }
            : f.kind === 'ref'
              ? isDark
                ? { stroke: '#14B8A6', strokeOp: '0.58', fill: '#14B8A6', fillOp: '0.06', badgeBg: '#14B8A6', badgeOp: '0.24', badgeText: '#99F6E4' }
                : { stroke: '#0D9488', strokeOp: '0.48', fill: '#0D9488', fillOp: '0.045', badgeBg: '#0D9488', badgeOp: '0.14', badgeText: '#0F766E' }
              : f.kind === 'alt'
                ? isDark
                  ? { stroke: '#F59E0B', strokeOp: '0.48', fill: '#F59E0B', fillOp: '0.05', badgeBg: '#F59E0B', badgeOp: '0.22', badgeText: '#FDE68A' }
                  : { stroke: '#D97706', strokeOp: '0.42', fill: '#D97706', fillOp: '0.04', badgeBg: '#D97706', badgeOp: '0.14', badgeText: '#B45309' }
                : isDark
                  ? { stroke: '#38BDF8', strokeOp: '0.5', fill: '#38BDF8', fillOp: '0.04', badgeBg: '#38BDF8', badgeOp: '0.22', badgeText: '#BAE6FD' }
                  : { stroke: '#0284C7', strokeOp: '0.42', fill: '#0284C7', fillOp: '0.04', badgeBg: '#0284C7', badgeOp: '0.14', badgeText: '#0369A1' };
      const bw = Math.max(46, f.badge.length * 8 + 14);
      const dash = f.kind === 'par' ? ' stroke-dasharray="6 4"' : '';
      if (isSketch) {
        const fp = buildSketchRoundedRectPaths(f.x, f.y, f.width, f.height, 12, `seqf:${f.id}`, 0.85);
        return `<g><rect x="${f.x}" y="${f.y}" width="${f.width}" height="${f.height}" rx="12" fill="${style.fill}" fill-opacity="${style.fillOp}" /><path d="${fp.primary}" fill="none" stroke="${style.stroke}" stroke-opacity="${style.strokeOp}" stroke-width="1.65"${dash} stroke-linecap="round" stroke-linejoin="round" /><rect x="${f.x}" y="${f.y}" width="${bw}" height="18" rx="4" fill="${style.badgeBg}" fill-opacity="${style.badgeOp}" /><text x="${f.x + bw / 2}" y="${f.y + 12.5}" text-anchor="middle" fill="${style.badgeText}" font-size="9.5" font-weight="bold" class="mono"${monoFontAttr}>${escapeXml(f.badge)}</text><text x="${f.x + bw + 8}" y="${f.y + 12.5}" fill="${style.badgeText}" font-size="10" class="mono"${monoFontAttr}>${escapeXml(f.label)}</text></g>`;
      }
      return `<g><rect x="${f.x}" y="${f.y}" width="${f.width}" height="${f.height}" rx="8" fill="${style.fill}" fill-opacity="${style.fillOp}" stroke="${style.stroke}" stroke-opacity="${style.strokeOp}" stroke-width="1.2"${dash} /><rect x="${f.x}" y="${f.y}" width="${bw}" height="18" rx="4" fill="${style.badgeBg}" fill-opacity="${style.badgeOp}" /><text x="${f.x + bw / 2}" y="${f.y + 12.5}" text-anchor="middle" fill="${style.badgeText}" font-size="9.5" font-weight="bold" class="mono"${monoFontAttr}>${escapeXml(f.badge)}</text><text x="${f.x + bw + 8}" y="${f.y + 12.5}" fill="${style.badgeText}" font-size="10" class="mono"${monoFontAttr}>${escapeXml(f.label)}</text></g>`;
    })
    .join('');

  const lifelineSvgs = layout.lifelines
    .map((lf) => {
      const accent = ENTITY_ACCENT_COLORS[lf.entityKind];
      const isCompactSeq = seqLod === 'macro';
      const isDetailSeq = seqLod === 'detail';
      const maxHeaderNameLen = isCompactSeq ? 16 : lf.domainName !== undefined ? 13 : 18;
      const headerName = truncate(lf.name, maxHeaderNameLen);
      const footerRaw =
        lf.hasNameCollision === true && lf.domainName !== undefined
          ? `${lf.domainName}/${lf.name}`
          : lf.name;
      const footerName = truncate(footerRaw, 18);
      let domainPillSvg = '';
      if (!isCompactSeq && lf.domainName !== undefined) {
        const shortDom = truncate(lf.domainName, 8);
        const pillW = Math.min(64, Math.max(30, estimateTextWidthPx(shortDom, 8.5) + 10));
        const pillX = lf.headerRect.x + lf.headerRect.width - pillW - 8;
        const domFill = isDark ? '#8B5CF6' : '#7C3AED';
        const domFillOp = isDark ? '0.18' : '0.1';
        const domStroke = isDark ? '#A78BFA' : '#7C3AED';
        const domStrokeOp = isDark ? '0.35' : '0.25';
        const domText = isDark ? '#C4B5FD' : '#6D28D9';
        domainPillSvg = `<rect x="${pillX}" y="${lf.headerRect.y + 10}" width="${pillW}" height="15" rx="4" fill="${domFill}" fill-opacity="${domFillOp}" stroke="${domStroke}" stroke-opacity="${domStrokeOp}" stroke-width="0.75" /><text x="${r2(pillX + pillW / 2)}" y="${lf.headerRect.y + 20.5}" text-anchor="middle" fill="${domText}" font-size="8.5" font-weight="${titleWeight}" class="mono"${monoFontAttr}>${escapeXml(shortDom)}</text>`;
      }
      const titleY = isCompactSeq ? lf.headerRect.y + 25 : lf.headerRect.y + 23;
      const techSubSvg = isCompactSeq
        ? ''
        : `<text x="${lf.headerRect.x + (isSketch ? 16 : 14)}" y="${lf.headerRect.y + 41}" fill="${textSecondary}" font-size="9.5" class="mono"${monoFontAttr}>${escapeXml(truncate(lf.techSummary, 22))}</text>`;
      const detailMetaSvg = isDetailSeq
        ? `<text x="${lf.headerRect.x + (isSketch ? 16 : 14)}" y="${lf.headerRect.y + 56}" fill="${textSecondary}" font-size="8.5" opacity="0.75" class="mono"${monoFontAttr}>${escapeXml(truncate(`${lf.entityKind.toUpperCase()} · ${lf.entityId}`, 26))}</text>`
        : '';
      if (isSketch) {
        const lineD = buildSketchLinePath(lf.centerX, lf.lineStartY, lf.centerX, lf.lineEndY, `seql:${lf.entityId}`, 0.7);
        const hatchD = buildSketchHatchPath(lf.headerRect.x + 5, lf.headerRect.y + 5, lf.headerRect.width, lf.headerRect.height, 7, `seqh:${lf.entityId}`, 12);
        const hdrPaths = buildSketchRoundedRectPaths(lf.headerRect.x, lf.headerRect.y, lf.headerRect.width, lf.headerRect.height, 12, `seqhdr:${lf.entityId}`, 0.9);
        const ftrPaths = buildSketchRoundedRectPaths(lf.footerRect.x, lf.footerRect.y, lf.footerRect.width, lf.footerRect.height, 10, `seqftr:${lf.entityId}`, 0.8);
        const seqAccentD = buildLeftAccentBarPath(lf.headerRect.x + 0.6, lf.headerRect.y + 0.6, 6.5, lf.headerRect.height - 1.2, 11.4);
        return `<g><path d="${lineD}" fill="none" stroke="${lifelineStroke}" stroke-width="1.55" stroke-dasharray="8 6" stroke-linecap="round" /><path d="${hatchD}" fill="none" stroke="${hatchStroke}" stroke-width="1.15" stroke-opacity="0.48" stroke-linecap="round" /><rect x="${r2(lf.headerRect.x + 0.6)}" y="${r2(lf.headerRect.y + 0.6)}" width="${r2(lf.headerRect.width - 1.2)}" height="${r2(lf.headerRect.height - 1.2)}" rx="11.4" fill="${cardBg}" /><path d="${seqAccentD}" fill="${accent}" fill-opacity="0.78" /><path d="${hdrPaths.primary}" fill="none" stroke="${cardBorder}" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" /><path d="${hdrPaths.secondary}" fill="none" stroke="${cardBorder}" stroke-opacity="0.45" stroke-width="1.05" stroke-linecap="round" stroke-linejoin="round" /><text x="${lf.headerRect.x + 16}" y="${titleY}" fill="${textPrimary}" font-size="12.5" font-weight="${titleWeight}" class="sans"${sansFontAttr}>${escapeXml(headerName)}</text>${domainPillSvg}${techSubSvg}${detailMetaSvg}<g opacity="0.88"><rect x="${lf.footerRect.x}" y="${lf.footerRect.y}" width="${lf.footerRect.width}" height="${lf.footerRect.height}" rx="10" fill="${cardBg}" /><path d="${ftrPaths.primary}" fill="none" stroke="${cardBorder}" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" /><text x="${lf.centerX}" y="${lf.footerRect.y + 21}" text-anchor="middle" fill="${textSecondary}" font-size="11" class="sans"${sansFontAttr}>${escapeXml(footerName)}</text></g></g>`;
      }
      const seqAccentD = buildLeftAccentBarPath(lf.headerRect.x, lf.headerRect.y, 3, lf.headerRect.height, 8);
      return `<g><line x1="${lf.centerX}" y1="${lf.lineStartY}" x2="${lf.centerX}" y2="${lf.lineEndY}" stroke="${lifelineStroke}" stroke-width="1.3" stroke-dasharray="6 5" /><rect x="${lf.headerRect.x}" y="${lf.headerRect.y}" width="${lf.headerRect.width}" height="${lf.headerRect.height}" rx="8" fill="${cardBg}" /><path d="${seqAccentD}" fill="${accent}" /><rect x="${lf.headerRect.x}" y="${lf.headerRect.y}" width="${lf.headerRect.width}" height="${lf.headerRect.height}" rx="8" fill="none" stroke="${cardBorder}" stroke-width="1.1" /><text x="${lf.headerRect.x + 14}" y="${titleY}" fill="${textPrimary}" font-size="12.5" font-weight="600" class="sans"${sansFontAttr}>${escapeXml(headerName)}</text>${domainPillSvg}${techSubSvg}${detailMetaSvg}<g opacity="0.85"><rect x="${lf.footerRect.x}" y="${lf.footerRect.y}" width="${lf.footerRect.width}" height="${lf.footerRect.height}" rx="6" fill="${cardBg}" stroke="${cardBorder}" stroke-width="1" /><text x="${lf.centerX}" y="${lf.footerRect.y + 21}" text-anchor="middle" fill="${textSecondary}" font-size="11" class="sans"${sansFontAttr}>${escapeXml(footerName)}</text></g></g>`;
    })
    .join('');

  const activationSvgs = layout.activations
    .map(
      (a) =>
        `<rect x="${a.x}" y="${a.y}" width="${a.width}" height="${a.height}" rx="3" fill="${isDark ? '#1E293B' : '#E2E8F0'}" stroke="${isDark ? '#38BDF8' : '#0284C7'}" stroke-width="${isSketch ? 1.35 : 1}" />`,
    )
    .join('');

  let maxMsgRightX = layout.width;
  const messageSvgs = layout.messages
    .map((m) => {
      const color =
        m.branch === 'fallback'
          ? isDark
            ? '#FB7185'
            : '#E11D48'
          : m.isAsync
            ? isDark
              ? '#34D399'
              : '#059669'
            : m.relationKind === 'data_rw'
              ? isDark
                ? '#FBBF24'
                : '#D97706'
              : isDark
                ? '#38BDF8'
                : '#0284C7';
      const dir = m.toX >= m.fromX ? 1 : -1;
      const x1 = m.fromX + (m.isSelfCall ? 5 : dir * 5);
      const x2 = m.toX - (m.isSelfCall ? -5 : dir * 6);
      const midX = m.isSelfCall ? m.fromX + 58 : (x1 + x2) / 2;
      const dash = m.isAsync ? ' stroke-dasharray="6 4"' : '';
      const msgStrokeW = isSketch ? 2.0 : 1.6;
      let lineSvg: string;
      if (m.isSelfCall) {
        const selfPts: Point[] = [
          { x: m.fromX + 5, y: m.y },
          { x: m.fromX + 76, y: m.y },
          { x: m.fromX + 76, y: m.y + 26 },
          { x: m.fromX + 8, y: m.y + 26 },
        ];
        const selfPath = isSketch
          ? buildSketchPolylinePaths(selfPts, `seqself:${m.expandKey}`, 0.85).primary
          : `M ${m.fromX + 5} ${m.y} H ${m.fromX + 76} V ${m.y + 26} H ${m.fromX + 8}`;
        lineSvg = `<path d="${selfPath}" fill="none" stroke="${color}" stroke-width="${msgStrokeW}"${dash} stroke-linecap="round" stroke-linejoin="round" /><path d="M ${m.fromX + 6} ${m.y + 26} L ${m.fromX + 14} ${m.y + 21} L ${m.fromX + 14} ${m.y + 31} Z" fill="${color}" />`;
      } else if (isSketch) {
        const d1 = buildSketchLinePath(x1, m.y, x2, m.y, `seqm1:${m.expandKey}`, 0.85);
        const d2 = buildSketchLinePath(x1, m.y + 0.9, x2, m.y + 0.9, `seqm2:${m.expandKey}`, 1.0);
        lineSvg = `<path d="${d1}" fill="none" stroke="${color}" stroke-width="${msgStrokeW}"${dash} stroke-linecap="round" /><path d="${d2}" fill="none" stroke="${color}" stroke-width="1.05" stroke-opacity="0.45"${dash} stroke-linecap="round" /><path d="M ${x2} ${m.y} L ${x2 - dir * 9} ${m.y - 4.5} L ${x2 - dir * 9} ${m.y + 4.5} Z" fill="${color}" />`;
      } else {
        lineSvg = `<line x1="${x1}" y1="${m.y}" x2="${x2}" y2="${m.y}" stroke="${color}" stroke-width="${msgStrokeW}"${dash} /><path d="M ${x2} ${m.y} L ${x2 - dir * 9} ${m.y - 4.5} L ${x2 - dir * 9} ${m.y + 4.5} Z" fill="${color}" />`;
      }
      const mainLabel =
        seqLod === 'macro'
          ? m.label
          : `${m.memberName !== undefined ? `${m.label} · ${m.memberName}` : m.label} [${m.protocol}]`;
      const estW = estimateTextWidthPx(mainLabel, 11.5);
      const isWideOrder = m.displayOrder.length > 2;
      const badgeW = isWideOrder ? Math.max(24, m.displayOrder.length * 6.5 + 8) : 17;
      const badgeGap = 6;
      const totalW = badgeW + badgeGap + estW;
      const startX = m.isSelfCall ? m.fromX + 16 : Math.round(midX - totalW / 2);
      const badgeCx = r2(startX + badgeW / 2);
      const textX = startX + badgeW + badgeGap;
      if (startX + totalW + 24 > maxMsgRightX) {
        maxMsgRightX = startX + totalW + 24;
      }
      const labelBackdrop = isTransparent
        ? ''
        : `<rect x="${startX - 6}" y="${m.y - 25}" width="${totalW + 12}" height="20" rx="6" fill="${bg}" fill-opacity="0.92" />`;

      const relDesc =
        seqLod === 'detail' ? effectiveModel.relations[m.relationId]?.description : undefined;
      const subParts =
        seqLod === 'macro'
          ? []
          : [
              seqLod === 'detail' && m.condition !== undefined ? `if ${m.condition}` : undefined,
              m.payloadSummary,
              m.timeoutMs !== undefined ? `${m.timeoutMs}ms` : undefined,
              relDesc,
              m.note,
            ].filter((p): p is string => p !== undefined && p !== '');
      const subText = subParts.join(' · ');
      let subSvg = '';
      if (subText !== '') {
        const subTextW = estimateTextWidthPx(subText, 10);
        const subBoxX = m.isSelfCall ? m.fromX + 80 : Math.round(midX - subTextW / 2 - 5);
        if (subBoxX + subTextW + 20 > maxMsgRightX) {
          maxMsgRightX = subBoxX + subTextW + 20;
        }
        const subBackdrop = isTransparent
          ? ''
          : `<rect x="${subBoxX}" y="${m.y + 5}" width="${subTextW + 10}" height="15" rx="4" fill="${bg}" fill-opacity="0.86" />`;
        subSvg = `${subBackdrop}<text x="${m.isSelfCall ? m.fromX + 84 : midX}" y="${m.y + 16}" text-anchor="${m.isSelfCall ? 'start' : 'middle'}" fill="${textSecondary}" font-size="10" class="mono"${monoFontAttr}>${escapeXml(subText)}</text>`;
      }

      return `<g>${lineSvg}${labelBackdrop}<rect x="${startX}" y="${m.y - 23.5}" width="${badgeW}" height="17" rx="8.5" fill="${color}" /><text x="${badgeCx}" y="${m.y - 11.5}" text-anchor="middle" fill="#0B0F17" font-size="${isWideOrder ? 8.5 : 9.5}" font-weight="bold" class="mono"${monoFontAttr}>${escapeXml(m.displayOrder)}</text><text x="${textX}" y="${m.y - 11}" text-anchor="start" fill="${textPrimary}" font-size="11.5" font-weight="${titleWeight}" class="sans"${sansFontAttr}>${escapeXml(mainLabel)}</text>${subSvg}</g>`;
    })
    .join('');

  const width = Math.max(640, Math.ceil(maxMsgRightX + (isSketch ? 12 : 0)));
  const height = Math.max(360, layout.height + (includeFooter ? 28 : 12));

  const gridId = `export-grid-seq-${toSafeSvgDomId(flowId)}-${theme}`;
  const gridDef = includeGrid
    ? `<pattern id="${gridId}" width="20" height="20" patternUnits="userSpaceOnUse"><circle cx="1" cy="1" r="1" fill="${dotColor}" /></pattern>`
    : '';
  const gridRect = includeGrid
    ? `<rect x="0" y="0" width="${width}" height="${height}" fill="url(#${gridId})" />`
    : '';
  const bgRect = isTransparent
    ? ''
    : `<rect x="0" y="0" width="${width}" height="${height}" fill="${bg}" />`;
  const subtitleParts = [
    layout.criticality,
    layout.category,
    layout.trigger !== undefined ? `Trigger: ${layout.trigger}` : undefined,
  ].filter((x): x is string => x !== undefined && x !== '');
  const subtitleSvg =
    subtitleParts.length > 0
      ? `<text x="72" y="44" fill="${textSecondary}" font-size="10.5" class="mono"${monoFontAttr}>${escapeXml(subtitleParts.join(' · '))}</text>`
      : '';
  const footerSvg = includeFooter
    ? `<text x="${width - 16}" y="${height - 10}" text-anchor="end" fill="#64748B" font-size="10" class="mono"${monoFontAttr}>${escapeXml(`${workspace.config.name} · ${flow.name} (Sequence) · ${theme}`)}</text>`
    : '';

  const svg = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"${sansFontAttr}>`,
    `<defs>`,
    buildSvgFontStyleTag(isSketch),
    gridDef,
    `</defs>`,
    bgRect,
    gridRect,
    `<g${sansFontAttr}>`,
    `<text x="72" y="28" fill="${textPrimary}" font-size="14" font-weight="bold" class="sans"${sansFontAttr}>${escapeXml(layout.flowName)}</text>`,
    subtitleSvg,
    domainLaneSvgs,
    frameSvgs,
    lifelineSvgs,
    activationSvgs,
    messageSvgs,
    `</g>`,
    footerSvg,
    `</svg>`,
  ]
    .filter((line) => line !== '')
    .join('\n');

  return { svg, width, height };
}

/**
 * 确定性纯函数：生成可直贴 GitHub README / RFC 的自包含高锐度 SVG（支持暗/亮双主题）
 */
export function generateStandaloneSvg(
  workspace: WorkspaceState,
  viewId: string,
  theme: ExportTheme,
  options?: SvgExportOptions,
): ExportedSvgDocument {
  // 瞬态时序预览导出：显式指定了 sequenceFlowId 时直接委托给时序图导出器
  if (
    options?.sequenceFlowId !== undefined &&
    workspace.model.flows[options.sequenceFlowId] !== undefined
  ) {
    const seqOpts: SequenceSvgExportOptions = {};
    if (options.includeGrid !== undefined) seqOpts.includeGrid = options.includeGrid;
    if (options.background !== undefined) seqOpts.background = options.background;
    if (options.includeFooter !== undefined) seqOpts.includeFooter = options.includeFooter;
    if (options.styleMode !== undefined) seqOpts.styleMode = options.styleMode;
    if (options.includeDomainLanes !== undefined) {
      seqOpts.includeDomainLanes = options.includeDomainLanes;
    }
    if (options.activeEnvOverlayId !== undefined) {
      seqOpts.activeEnvOverlayId = options.activeEnvOverlayId;
    }
    if (options.expandedSubFlowKeys !== undefined) {
      seqOpts.expandedSubFlowKeys = options.expandedSubFlowKeys;
    }
    if (options.extraParticipantIds !== undefined) {
      seqOpts.extraParticipantIds = options.extraParticipantIds;
    }
    return generateSequenceSvg(workspace, options.sequenceFlowId, theme, seqOpts);
  }

  const view = workspace.views[viewId];
  if (view === undefined) {
    return {
      svg: `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="80"></svg>`,
      width: 320,
      height: 80,
    };
  }

  // Flow 时序视图自动委托给确定性时序图导出器
  if (view.kind === 'flow') {
    const targetFlowId =
      options?.filterOptions?.activeFlowId ??
      view.defaultFlowId ??
      Object.keys(workspace.model.flows).sort()[0];
    if (targetFlowId !== undefined && workspace.model.flows[targetFlowId] !== undefined) {
      const seqOpts: SequenceSvgExportOptions = {};
      if (options?.includeGrid !== undefined) seqOpts.includeGrid = options.includeGrid;
      if (options?.background !== undefined) seqOpts.background = options.background;
      if (options?.includeFooter !== undefined) seqOpts.includeFooter = options.includeFooter;
      if (options?.styleMode !== undefined) seqOpts.styleMode = options.styleMode;
      if (options?.includeDomainLanes !== undefined) {
        seqOpts.includeDomainLanes = options.includeDomainLanes;
      }
      if (options?.activeEnvOverlayId !== undefined) {
        seqOpts.activeEnvOverlayId = options.activeEnvOverlayId;
      }
      if (options?.expandedSubFlowKeys !== undefined) {
        seqOpts.expandedSubFlowKeys = options.expandedSubFlowKeys;
      }
      if (options?.extraParticipantIds !== undefined) {
        seqOpts.extraParticipantIds = options.extraParticipantIds;
      }
      if (view.lifelineOrder !== undefined && view.lifelineOrder.length > 0) {
        seqOpts.participantOrder = view.lifelineOrder;
      }
      if (view.foldedLifelineGroups !== undefined && view.foldedLifelineGroups.length > 0) {
        seqOpts.foldedLifelineGroups = view.foldedLifelineGroups;
      }
      seqOpts.lod = options?.lod ?? resolveViewLayoutLod(view);
      return generateSequenceSvg(workspace, targetFlowId, theme, seqOpts);
    }
  }

  const effectiveModel = applyEnvironmentOverlayToModel(
    workspace.model,
    options?.activeEnvOverlayId ?? null,
  );
  const lod: LodLevel = options?.lod ?? resolveViewLayoutLod(view);
  const relatedMemberIds = collectViewRelatedMemberIds(effectiveModel, view);
  const padding = options?.padding ?? 48;
  const projection = projectView(effectiveModel, view, options?.filterOptions);

  const selectedSet =
    options?.selectedEntityIds !== undefined && options.selectedEntityIds.length > 0
      ? new Set(options.selectedEntityIds)
      : null;

  const exportVisibleNodeIds =
    selectedSet !== null
      ? projection.visibleNodeIds.filter((id) => selectedSet.has(id))
      : projection.visibleNodeIds;
  const exportVisibleSet = new Set(exportVisibleNodeIds);

  const exportEdges =
    selectedSet !== null
      ? projection.edges.filter(
          (e) => exportVisibleSet.has(e.sourceEntityId) && exportVisibleSet.has(e.targetEntityId),
        )
      : projection.edges;

  const routing = routeViewEdges(
    effectiveModel,
    view,
    exportEdges,
    lod,
    options?.routerOptions,
    exportVisibleNodeIds,
  );

  // 计算精确包围盒
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  const includeRect = (x: number, y: number, w: number, h: number): void => {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x + w > maxX) maxX = x + w;
    if (y + h > maxY) maxY = y + h;
  };

  for (const entityId of exportVisibleNodeIds) {
    const entity = effectiveModel.entities[entityId];
    const node = view.nodes[entityId];
    if (entity === undefined || node === undefined) continue;
    const effectiveLod: LodLevel =
      node.lodOverride === 'compact'
        ? 'macro'
        : node.lodOverride === 'detail'
          ? 'detail'
          : lod;
    const bounds = measureCardBounds(
      entity,
      node.x,
      node.y,
      effectiveLod,
      node.collapsed === true,
      relatedMemberIds,
    );
    includeRect(node.x, node.y, node.width ?? bounds.width, node.height ?? bounds.height);
  }

  const exportVisualGroups =
    selectedSet === null
      ? (view.visualGroups ?? [])
      : (view.visualGroups ?? []).filter((g) => {
          for (const eid of exportVisibleNodeIds) {
            const node = view.nodes[eid];
            if (node === undefined) continue;
            if (
              node.x >= g.x - 12 &&
              node.x <= g.x + g.width + 12 &&
              node.y >= g.y - 12 &&
              node.y <= g.y + g.height + 12
            ) {
              return true;
            }
          }
          return false;
        });

  const boundaryContext =
    selectedSet === null
      ? computeServiceBoundaryContext(effectiveModel, view, lod)
      : null;

  for (const g of exportVisualGroups) {
    includeRect(g.x, g.y - 12, g.width, g.height + 12);
  }
  if (boundaryContext !== null) {
    includeRect(
      boundaryContext.scopeRect.x,
      boundaryContext.scopeRect.y - 18,
      boundaryContext.scopeRect.width,
      boundaryContext.scopeRect.height + 18,
    );
    for (const stub of [...boundaryContext.upstreamStubs, ...boundaryContext.downstreamStubs]) {
      includeRect(stub.rect.x, stub.rect.y, stub.rect.width, stub.rect.height);
    }
  }
  for (const path of Object.values(routing.paths)) {
    for (const pt of path.points) {
      includeRect(pt.x - 10, pt.y - 10, 20, 20);
    }
  }
  const freehandStrokes = options?.freehandStrokes ?? [];
  for (const stroke of freehandStrokes) {
    for (const pt of stroke.points) {
      includeRect(pt.x - stroke.width, pt.y - stroke.width, stroke.width * 2, stroke.width * 2);
    }
  }

  if (!Number.isFinite(minX)) {
    minX = 0;
    minY = 0;
    maxX = 640;
    maxY = 360;
  }

  const isTransparent = options?.background === 'transparent';
  const includeFooter = options?.includeFooter !== false;
  const includeGrid = !isTransparent && options?.includeGrid !== false;
  const isSketch = options?.styleMode === 'sketch';
  const footerSpace = includeFooter ? 28 : 0;
  const width = Math.round(maxX - minX + padding * 2);
  const height = Math.round(maxY - minY + padding * 2 + footerSpace);
  const offsetX = Math.round(-minX + padding);
  const offsetY = Math.round(-minY + padding);

  const isDark = theme === 'dark';
  const bg = isSketch
    ? isDark
      ? '#15161B'
      : '#FBF8F1'
    : isDark
      ? '#0B0F17'
      : '#F8FAFC';
  const dotColor = isSketch
    ? isDark
      ? '#2D313E'
      : '#D6CFC0'
    : isDark
      ? '#1E293B'
      : '#CBD5E1';
  const haloBorder = isSketch
    ? '#64748B'
    : isDark
      ? '#1E293B'
      : '#CBD5E1';
  const sketchCardBg = isDark ? '#1B1D26' : '#FFFEFA';
  const badgeText = isDark ? '#CBD5E1' : '#334155';
  const footerText = isDark ? '#64748B' : '#64748B';
  const crossingStyle: CrossingStyle = options?.routerOptions?.crossingStyle ?? 'arc';
  const idScope = `${viewId}-${theme}`;
  const sansFontAttr = isSketch ? SKETCH_FONT_ATTR : ENG_SANS_FONT_ATTR;
  const monoFontAttr = isSketch ? SKETCH_FONT_ATTR : ENG_MONO_FONT_ATTR;
  const titleWeight = isSketch ? 'bold' : '600';

  // Flow Lens / Ego Focus 高亮判定（开启聚焦时弱化非焦点节点与边）
  const hasFocusLens = projection.dimmedNodeIds.size > 0;

  // 分组层（与 VisualGroupLayer 保持 1:1 色彩与标题样式；手绘风采用纯矢量路径，零滤镜全端一致）
  const groupSvgs = exportVisualGroups
    .map((g) => {
      const tone: GroupTone = g.tone ?? 'neutral';
      const palette = isDark ? GROUP_TONES_DARK[tone] : GROUP_TONES_LIGHT[tone];
      let titleEstW = 0;
      for (const ch of g.title) {
        titleEstW += ch.charCodeAt(0) > 0x2e7f ? 11.5 : 7.2;
      }
      const tw = Math.max(72, Math.ceil(titleEstW + 24));
      if (isSketch) {
        const boxPaths = buildSketchRoundedRectPaths(0, 0, g.width, g.height, 18, `grp:${g.id}`, 0.9);
        const badgePaths = buildSketchRoundedRectPaths(14, -11, tw, 22, 9, `grpb:${g.id}`, 0.7);
        return `<g transform="translate(${g.x}, ${g.y})"><rect x="0" y="0" width="${g.width}" height="${g.height}" rx="18" ry="18" fill="${palette.fill}" fill-opacity="${palette.fillOpacity}" /><path d="${boxPaths.primary}" fill="none" stroke="${palette.stroke}" stroke-opacity="${palette.strokeOpacity}" stroke-width="1.8" stroke-dasharray="11 6" stroke-linecap="round" stroke-linejoin="round" /><g transform="rotate(-1, 56, 0)"><rect x="14" y="-11" width="${tw}" height="22" rx="9" fill="${palette.badgeFill}" fill-opacity="${palette.badgeFillOpacity}" /><path d="${badgePaths.primary}" fill="none" stroke="${palette.stroke}" stroke-opacity="${palette.strokeOpacity}" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" /><text x="24" y="3.5" fill="${palette.text}" font-size="11.5" font-weight="${titleWeight}" letter-spacing="0.03em" class="mono"${monoFontAttr}>${escapeXml(g.title)}</text></g></g>`;
      }
      return `<g transform="translate(${g.x}, ${g.y})"><rect x="0" y="0" width="${g.width}" height="${g.height}" rx="12" ry="12" fill="${palette.fill}" fill-opacity="${palette.fillOpacity}" stroke="${palette.stroke}" stroke-opacity="${palette.strokeOpacity}" stroke-width="1.2" stroke-dasharray="6 4" /><g><rect x="14" y="-11" width="${tw}" height="22" rx="6" fill="${palette.badgeFill}" fill-opacity="${palette.badgeFillOpacity}" stroke="${palette.stroke}" stroke-opacity="${palette.strokeOpacity}" stroke-width="1" /><text x="24" y="3.5" fill="${palette.text}" font-size="10.5" font-weight="600" letter-spacing="0.06em" class="mono"${monoFontAttr}>${escapeXml(g.title)}</text></g></g>`;
    })
    .join('');

  // 边层（手绘风使用纯矢量双笔触路径，彻底消除 horizontal/vertical 0-height 滤镜裁剪问题）
  const crossingsByEdge = new Map<string, SegmentCrossing[]>();
  for (const c of routing.crossings) {
    const list = crossingsByEdge.get(c.horizontalEdgeId);
    if (list === undefined) crossingsByEdge.set(c.horizontalEdgeId, [c]);
    else list.push(c);
  }

  const edgeSvgs = exportEdges
    .filter((e) => !e.hidden)
    .map((edge) => {
      const routed = routing.paths[edge.id];
      if (routed === undefined || routed.points.length < 2) return '';
      const isFlowHit = hasFocusLens && edge.flowStepOrders.length > 0;
      const isDimmedEdge =
        hasFocusLens &&
        !isFlowHit &&
        (projection.dimmedNodeIds.has(edge.sourceEntityId) ||
          projection.dimmedNodeIds.has(edge.targetEntityId));
      const opacityAttr = isDimmedEdge ? ' opacity="0.24"' : '';
      const stroke = isFlowHit ? (isDark ? '#38BDF8' : '#0284C7') : getEdgeStroke(edge.kind, theme);
      const baseStrokeW = isFlowHit ? 2.2 : 1.6;
      const strokeW = (baseStrokeW + (isSketch ? 0.45 : 0)).toFixed(2);
      const dash = getEdgeDash(edge.kind);
      const arrow = buildArrowPath(routed.points);
      const edgeLabel = lod === 'detail' ? buildDetailEdgeLabel(edge, effectiveModel) : edge.badgeText;
      let labelW = 0;
      for (const ch of edgeLabel) {
        labelW += ch.charCodeAt(0) > 0x2e7f ? 9.5 : 5.9;
      }
      const pillW = Math.max(34, Math.ceil(labelW + 16));
      const pillFill = isSketch
        ? sketchCardBg
        : edge.kind === 'async'
          ? isDark ? '#091A17' : '#ECFDF5'
          : edge.kind === 'data_rw' || edge.kind === 'foreign_key'
            ? isDark ? '#1B150A' : '#FFFBEB'
            : isDark ? '#0E1525' : '#FFFFFF';
      const pillStroke = isSketch
        ? haloBorder
        : edge.kind === 'async'
          ? isDark ? '#115E49' : '#6EE7B7'
          : edge.kind === 'data_rw' || edge.kind === 'foreign_key'
            ? isDark ? '#784812' : '#FCD34D'
            : haloBorder;
      const pillTextFill = isSketch
        ? badgeText
        : edge.kind === 'async'
          ? isDark ? '#6EE7B7' : '#047857'
          : edge.kind === 'data_rw' || edge.kind === 'foreign_key'
            ? isDark ? '#FCD34D' : '#B45309'
            : badgeText;
      const labelHalo =
        isTransparent || isSketch
          ? ''
          : `<rect x="${-pillW / 2 - 2}" y="-11" width="${pillW + 4}" height="22" rx="11" fill="${bg}" />`;
      const labelTransform = isSketch
        ? `translate(${routed.labelPoint.x}, ${routed.labelPoint.y}) rotate(-1.4)`
        : `translate(${routed.labelPoint.x}, ${routed.labelPoint.y})`;
      let labelSvg = '';
      if (lod !== 'macro' && edgeLabel !== '') {
        if (isSketch) {
          const pillPaths = buildSketchRoundedRectPaths(-pillW / 2, -9, pillW, 18, 9, `epill:${edge.id}`, 0.65);
          labelSvg = `<g transform="${labelTransform}"><rect x="${-pillW / 2}" y="-9" width="${pillW}" height="18" rx="9" fill="${pillFill}" /><path d="${pillPaths.primary}" fill="none" stroke="${pillStroke}" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" /><text x="0" y="3.5" text-anchor="middle" fill="${pillTextFill}" font-size="10" class="mono"${monoFontAttr}>${escapeXml(edgeLabel)}</text></g>`;
        } else {
          labelSvg = `<g transform="${labelTransform}">${labelHalo}<rect x="${-pillW / 2}" y="-9" width="${pillW}" height="18" rx="9" fill="${pillFill}" stroke="${pillStroke}" stroke-width="0.9" /><text x="0" y="3.3" text-anchor="middle" fill="${pillTextFill}" font-size="9.5" font-weight="500" letter-spacing="0.02em" class="mono"${monoFontAttr}>${escapeXml(edgeLabel)}</text></g>`;
        }
      }

      if (isSketch) {
        const sketchPaths = buildSketchPolylinePaths(routed.points, `edge:${edge.id}`, 0.9);
        return `<g${opacityAttr}><path d="${sketchPaths.primary}" fill="none" stroke="${stroke}" stroke-width="${strokeW}"${dash} stroke-linecap="round" stroke-linejoin="round" /><path d="${sketchPaths.secondary}" fill="none" stroke="${stroke}" stroke-width="1.05" stroke-opacity="0.45"${dash} stroke-linecap="round" stroke-linejoin="round" /><path d="${arrow}" fill="${stroke}" />${labelSvg}</g>`;
      }
      const d = buildRoundedPath(routed.points, crossingsByEdge.get(edge.id) ?? [], crossingStyle);
      return `<g${opacityAttr}><path d="${d}" fill="none" stroke="${stroke}" stroke-width="${strokeW}"${dash} stroke-linecap="round" stroke-linejoin="round" /><path d="${arrow}" fill="${stroke}" />${labelSvg}</g>`;
    })
    .join('');

  // 节点层
  const nodeSvgs = exportVisibleNodeIds
    .map((entityId) => {
      const entity = effectiveModel.entities[entityId];
      const node = view.nodes[entityId];
      if (entity === undefined || node === undefined) return '';
      const collapsed = node.collapsed === true;
      const effectiveLod: LodLevel =
        node.lodOverride === 'compact'
          ? 'macro'
          : node.lodOverride === 'detail'
            ? 'detail'
            : lod;
      const bounds = measureCardBounds(
        entity,
        node.x,
        node.y,
        effectiveLod,
        collapsed,
        relatedMemberIds,
      );
      const cardSvg = renderEntityCardSvg(
        entity,
        node.x,
        node.y,
        node.width ?? bounds.width,
        node.height ?? bounds.height,
        effectiveLod,
        collapsed,
        theme,
        options?.styleMode ?? 'engineering',
        relatedMemberIds,
      );
      if (hasFocusLens && projection.dimmedNodeIds.has(entityId)) {
        return `<g opacity="0.28">${cardSvg}</g>`;
      }
      return cardSvg;
    })
    .join('');

  // 自由落绘批注层
  const freehandSvgs = freehandStrokes
    .map((stroke) => {
      if (stroke.points.length < 2) return '';
      const d = stroke.points
        .map((pt, i) => `${i === 0 ? 'M' : 'L'} ${Math.round(pt.x * 10) / 10} ${Math.round(pt.y * 10) / 10}`)
        .join(' ');
      return `<path d="${d}" fill="none" stroke="${escapeXml(stroke.color)}" stroke-width="${stroke.width}" stroke-linecap="round" stroke-linejoin="round" />`;
    })
    .join('');

  const gridId = `export-grid-${toSafeSvgDomId(idScope)}`;
  const gridDef = includeGrid
    ? `<pattern id="${gridId}" width="20" height="20" patternUnits="userSpaceOnUse"><circle cx="1" cy="1" r="1" fill="${dotColor}" /></pattern>`
    : '';
  const gridRect = includeGrid
    ? `<rect x="0" y="0" width="${width}" height="${height}" fill="url(#${gridId})" />`
    : '';
  const bgRect = isTransparent
    ? ''
    : `<rect x="0" y="0" width="${width}" height="${height}" fill="${bg}" />`;
  const footerSvg = includeFooter
    ? `<text x="${width - 16}" y="${height - 12}" text-anchor="end" fill="${footerText}" font-size="10" class="mono"${monoFontAttr}>${escapeXml(`${workspace.config.name} · ${view.name} · ${theme}`)}</text>`
    : '';

  const boundarySvg =
    boundaryContext !== null
      ? renderBoundaryContextSvg(
          boundaryContext,
          view.nodes,
          theme,
          options?.styleMode ?? 'engineering',
        )
      : '';

  const svg = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"${sansFontAttr}>`,
    `<defs>`,
    buildSvgFontStyleTag(isSketch),
    gridDef,
    `</defs>`,
    bgRect,
    gridRect,
    `<g transform="translate(${offsetX}, ${offsetY})"${sansFontAttr}>`,
    groupSvgs,
    boundarySvg,
    edgeSvgs,
    nodeSvgs,
    freehandSvgs,
    `</g>`,
    footerSvg,
    `</svg>`,
  ]
    .filter((line) => line !== '')
    .join('\n');

  return { svg, width, height };
}
