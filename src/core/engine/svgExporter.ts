import {
  ENTITY_ACCENT_COLORS,
  isDataSchemaEntityKind,
  resolveEntityVisualAccent,
} from '../schema/constants';
import type {
  CrossingStyle,
  Entity,
  GroupTone,
  LodLevel,
  Point,
  ProjectionFilterOptions,
  RelationKind,
  RouterOptions,
  SegmentCrossing,
  WorkspaceState,
} from '../schema/types';
import { projectView } from './projection';
import {
  ER_CARD_HEADER_HEIGHT,
  ER_CARD_ROW_HEIGHT,
  getVisibleTableColumns,
  measureCardBounds,
  routeViewEdges,
} from './router';
import { computeSequenceLayout } from './sequenceLayout';

export type ExportTheme = 'dark' | 'light';

export interface SvgExportOptions {
  lod?: LodLevel;
  padding?: number;
  filterOptions?: ProjectionFilterOptions;
  routerOptions?: Partial<RouterOptions>;
  includeGrid?: boolean;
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

function truncate(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text;
  return `${text.slice(0, Math.max(1, maxLen - 1))}…`;
}

function getEdgeStroke(kind: RelationKind, theme: ExportTheme): string {
  const isDark = theme === 'dark';
  switch (kind) {
    case 'sync':
      return isDark ? '#38BDF8' : '#0284C7';
    case 'async':
      return isDark ? '#10B981' : '#059669';
    case 'data_rw':
      return isDark ? '#F59E0B' : '#D97706';
    case 'foreign_key':
      return isDark ? '#F59E0B' : '#D97706';
    case 'depends':
      return isDark ? '#64748B' : '#64748B';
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

const GROUP_STROKE_DARK: Record<GroupTone, string> = {
  neutral: 'rgba(148,163,184,0.28)',
  blue: 'rgba(56,189,248,0.32)',
  emerald: 'rgba(16,185,129,0.32)',
  amber: 'rgba(245,158,11,0.32)',
  rose: 'rgba(244,63,94,0.32)',
  violet: 'rgba(139,92,246,0.32)',
};

const GROUP_STROKE_LIGHT: Record<GroupTone, string> = {
  neutral: 'rgba(100,116,139,0.30)',
  blue: 'rgba(2,132,199,0.30)',
  emerald: 'rgba(5,150,105,0.30)',
  amber: 'rgba(217,119,6,0.30)',
  rose: 'rgba(225,29,72,0.30)',
  violet: 'rgba(124,58,237,0.30)',
};

function toSafeSvgDomId(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_-]/g, '_');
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
  idScope: string,
): string {
  const isDark = theme === 'dark';
  const accent = resolveEntityVisualAccent(entity);
  const cardBg = isDark ? '#111827' : '#FFFFFF';
  const headerBg = isDark ? '#0F172A' : '#F8FAFC';
  const border = isDark ? '#1F2937' : '#E2E8F0';
  const textPrimary = isDark ? '#F1F5F9' : '#0F172A';
  const textSecondary = isDark ? '#94A3B8' : '#475569';
  const textMuted = isDark ? '#64748B' : '#94A3B8';
  const pillBg = isDark ? '#1E293B' : '#F1F5F9';
  const pillBorder = isDark ? '#334155' : '#CBD5E1';
  const clipId = `exp-clip-${toSafeSvgDomId(idScope)}-${toSafeSvgDomId(entity.id)}`;

  const inner: string[] = [
    `<rect x="0" y="0" width="3" height="${h}" fill="${accent}" />`,
  ];

  if (isDataSchemaEntityKind(entity.kind)) {
    const schemaBadge =
      entity.kind === 'table'
        ? (entity.spec?.tableKind ?? 'entity')
        : entity.kind === 'cache_key'
          ? `${(entity.spec?.dataStructure ?? 'string').toUpperCase()}${entity.spec?.ttl ? ` · ${entity.spec.ttl}` : ''}`
          : entity.kind === 'event_schema'
            ? `${(entity.spec?.format ?? 'json').toUpperCase()}`
            : '';
    const titleLabel =
      entity.kind === 'cache_key'
        ? (entity.spec?.keyPattern ?? entity.name)
        : entity.kind === 'event_schema'
          ? (entity.spec?.topicName ?? entity.name)
          : entity.name;
    const badgeW = Math.min(92, Math.max(54, schemaBadge.length * 6.2 + 12));
    const { columns, hiddenCount } = getVisibleTableColumns(entity, lod, collapsed);
    inner.push(`<rect x="3" y="0" width="${w - 3}" height="${ER_CARD_HEADER_HEIGHT}" fill="${headerBg}" />`);
    inner.push(`<text x="14" y="24" fill="${textPrimary}" font-size="12.5" font-weight="600" class="mono">${escapeXml(truncate(titleLabel, 20))}</text>`);
    inner.push(`<rect x="${w - badgeW - 10}" y="11" width="${badgeW}" height="18" rx="5" fill="${accent}22" stroke="${accent}55" stroke-width="0.85" />`);
    inner.push(`<text x="${w - badgeW / 2 - 10}" y="20.25" text-anchor="middle" dominant-baseline="central" fill="${accent}" font-size="9" font-weight="600" class="mono">${escapeXml(truncate(schemaBadge, 14))}</text>`);
    if (!collapsed && lod !== 'macro') {
      inner.push(`<line x1="3" y1="${ER_CARD_HEADER_HEIGHT}" x2="${w}" y2="${ER_CARD_HEADER_HEIGHT}" stroke="${border}" stroke-width="1" />`);
      columns.forEach((col, idx) => {
        const rowTop = ER_CARD_HEADER_HEIGHT + idx * ER_CARD_ROW_HEIGHT;
        const baseY = rowTop + 16;
        const isPk = col.constraints?.includes('PK') ?? false;
        const isFk = col.constraints?.includes('FK') ?? false;
        const tag = isPk ? 'PK' : isFk ? 'FK' : (col.constraints?.[0] ?? '');
        const tagColor = isPk ? '#F59E0B' : isFk ? '#38BDF8' : textMuted;
        if (tag !== '') {
          inner.push(`<text x="14" y="${baseY}" fill="${tagColor}" font-size="9" font-weight="700" class="mono">${escapeXml(tag)}</text>`);
        }
        inner.push(`<text x="38" y="${baseY}" fill="${textPrimary}" font-size="11" class="mono">${escapeXml(truncate(col.name, 16))}</text>`);
        inner.push(`<text x="${w - 12}" y="${baseY}" text-anchor="end" fill="${textSecondary}" font-size="10" class="mono">${escapeXml(truncate(col.dataType ?? '', 16))}</text>`);
      });
      if (hiddenCount > 0) {
        const fy = ER_CARD_HEADER_HEIGHT + columns.length * ER_CARD_ROW_HEIGHT + 16;
        inner.push(`<text x="14" y="${fy}" fill="${textMuted}" font-size="10" class="mono">+${hiddenCount} more fields</text>`);
      }
    }
  } else {
    inner.push(`<text x="14" y="20" fill="${accent}" font-size="9.5" font-weight="600" letter-spacing="0.06em" class="mono">${escapeXml(entity.kind.toUpperCase())}</text>`);
    inner.push(`<text x="14" y="42" fill="${textPrimary}" font-size="13.5" font-weight="600" class="sans">${escapeXml(truncate(entity.name, 22))}</text>`);
    const techs = (entity.tech ?? []).slice(0, 2);
    let offsetX = 14;
    for (const tech of techs) {
      const label = truncate(tech, 15);
      let textW = 0;
      for (const ch of label) {
        textW += ch.charCodeAt(0) > 0x2e7f ? 10 : 6.1;
      }
      const pw = Math.min(116, Math.max(34, Math.ceil(textW + 14)));
      if (offsetX + pw > w - 12 && offsetX > 14) break;
      inner.push(`<rect x="${offsetX}" y="54" width="${pw}" height="19" rx="4" fill="${pillBg}" stroke="${pillBorder}" stroke-width="0.75" />`);
      inner.push(`<text x="${offsetX + pw / 2}" y="66.5" text-anchor="middle" fill="${textSecondary}" font-size="9.5" class="mono">${escapeXml(label)}</text>`);
      offsetX += pw + 6;
    }
  }

  return [
    `<g transform="translate(${x}, ${y})">`,
    `<defs><clipPath id="${clipId}"><rect x="0" y="0" width="${w}" height="${h}" rx="8" ry="8" /></clipPath></defs>`,
    `<rect x="0" y="0" width="${w}" height="${h}" rx="8" ry="8" fill="${cardBg}" stroke="${border}" stroke-width="1" />`,
    `<g clip-path="url(#${clipId})">${inner.join('')}</g>`,
    `</g>`,
  ].join('');
}

/**
 * 确定性纯函数：将业务链路 Flow 导出为独立高锐度时序图 SVG（支持暗/亮双主题）
 */
export function generateSequenceSvg(
  workspace: WorkspaceState,
  flowId: string,
  theme: ExportTheme,
  options?: Pick<SvgExportOptions, 'includeGrid'> & { participantOrder?: readonly string[] },
): ExportedSvgDocument {
  const flow = workspace.model.flows[flowId];
  if (flow === undefined) {
    return {
      svg: `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="80"></svg>`,
      width: 320,
      height: 80,
    };
  }

  const layout = computeSequenceLayout(
    workspace.model,
    flow,
    options?.participantOrder !== undefined ? { participantOrder: options.participantOrder } : {},
  );
  const isDark = theme === 'dark';
  const bg = isDark ? '#0B0F17' : '#F8FAFC';
  const dotColor = isDark ? '#1E293B' : '#CBD5E1';
  const cardBg = isDark ? '#111827' : '#FFFFFF';
  const cardBorder = isDark ? '#1F2937' : '#CBD5E1';
  const textPrimary = isDark ? '#F1F5F9' : '#0F172A';
  const textSecondary = isDark ? '#94A3B8' : '#475569';
  const lifelineStroke = isDark ? '#334155' : '#94A3B8';
  const width = Math.max(640, layout.width);
  const height = Math.max(360, layout.height + 24);

  const frameSvgs = layout.frames
    .map((f) => {
      const stroke =
        f.kind === 'par'
          ? 'rgba(139,92,246,0.5)'
          : f.kind === 'fallback'
            ? 'rgba(244,63,94,0.5)'
            : f.kind === 'alt'
              ? 'rgba(245,158,11,0.5)'
              : 'rgba(56,189,248,0.5)';
      const fill =
        f.kind === 'par'
          ? 'rgba(139,92,246,0.05)'
          : f.kind === 'fallback'
            ? 'rgba(244,63,94,0.05)'
            : 'rgba(56,189,248,0.04)';
      const bw = Math.max(46, f.badge.length * 8 + 14);
      const dash = f.kind === 'par' ? ' stroke-dasharray="6 4"' : '';
      return `<g><rect x="${f.x}" y="${f.y}" width="${f.width}" height="${f.height}" rx="8" fill="${fill}" stroke="${stroke}" stroke-width="1.2"${dash} /><rect x="${f.x}" y="${f.y}" width="${bw}" height="18" rx="4" fill="${stroke}" /><text x="${f.x + bw / 2}" y="${f.y + 12.5}" text-anchor="middle" fill="${textPrimary}" font-size="9.5" font-weight="700" class="mono">${escapeXml(f.badge)}</text><text x="${f.x + bw + 8}" y="${f.y + 12.5}" fill="${textSecondary}" font-size="10" class="mono">${escapeXml(f.label)}</text></g>`;
    })
    .join('');

  const lifelineSvgs = layout.lifelines
    .map((lf) => {
      const accent = ENTITY_ACCENT_COLORS[lf.entityKind];
      return `<g><line x1="${lf.centerX}" y1="${lf.lineStartY}" x2="${lf.centerX}" y2="${lf.lineEndY}" stroke="${lifelineStroke}" stroke-width="1.3" stroke-dasharray="6 5" /><rect x="${lf.headerRect.x}" y="${lf.headerRect.y}" width="${lf.headerRect.width}" height="${lf.headerRect.height}" rx="8" fill="${cardBg}" stroke="${cardBorder}" stroke-width="1.1" /><rect x="${lf.headerRect.x}" y="${lf.headerRect.y}" width="3" height="${lf.headerRect.height}" fill="${accent}" /><text x="${lf.headerRect.x + 14}" y="${lf.headerRect.y + 23}" fill="${textPrimary}" font-size="12.5" font-weight="600" class="sans">${escapeXml(truncate(lf.name, 18))}</text><text x="${lf.headerRect.x + 14}" y="${lf.headerRect.y + 41}" fill="${textSecondary}" font-size="9.5" class="mono">${escapeXml(truncate(lf.techSummary, 22))}</text><rect x="${lf.footerRect.x}" y="${lf.footerRect.y}" width="${lf.footerRect.width}" height="${lf.footerRect.height}" rx="6" fill="${cardBg}" stroke="${cardBorder}" stroke-width="1" /><text x="${lf.centerX}" y="${lf.footerRect.y + 21}" text-anchor="middle" fill="${textSecondary}" font-size="11" class="sans">${escapeXml(truncate(lf.name, 18))}</text></g>`;
    })
    .join('');

  const activationSvgs = layout.activations
    .map(
      (a) =>
        `<rect x="${a.x}" y="${a.y}" width="${a.width}" height="${a.height}" rx="3" fill="${isDark ? '#1E293B' : '#E2E8F0'}" stroke="${isDark ? '#38BDF8' : '#0284C7'}" stroke-width="1" />`,
    )
    .join('');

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
      const lineSvg = m.isSelfCall
        ? `<path d="M ${m.fromX + 5} ${m.y} H ${m.fromX + 76} V ${m.y + 26} H ${m.fromX + 8}" fill="none" stroke="${color}" stroke-width="1.6"${dash} /><path d="M ${m.fromX + 6} ${m.y + 26} L ${m.fromX + 14} ${m.y + 21} L ${m.fromX + 14} ${m.y + 31} Z" fill="${color}" />`
        : `<line x1="${x1}" y1="${m.y}" x2="${x2}" y2="${m.y}" stroke="${color}" stroke-width="1.6"${dash} /><path d="M ${x2} ${m.y} L ${x2 - dir * 9} ${m.y - 4.5} L ${x2 - dir * 9} ${m.y + 4.5} Z" fill="${color}" />`;
      const mainLabel = `${m.memberName !== undefined ? `${m.label} · ${m.memberName}` : m.label} [${m.protocol}]`;
      let estW = 0;
      for (const ch of mainLabel) {
        estW += ch.charCodeAt(0) > 0x2e80 ? 11.5 : 6.6;
      }
      const badgeR = 8.5;
      const badgeGap = 6;
      const totalW = badgeR * 2 + badgeGap + Math.ceil(estW);
      const startX = m.isSelfCall ? m.fromX + 16 : Math.round(midX - totalW / 2);
      const badgeX = startX + badgeR;
      const textX = startX + badgeR * 2 + badgeGap;
      return `<g>${lineSvg}<rect x="${startX - 6}" y="${m.y - 25}" width="${totalW + 12}" height="20" rx="6" fill="${bg}" fill-opacity="0.92" /><circle cx="${badgeX}" cy="${m.y - 15}" r="${badgeR}" fill="${color}" /><text x="${badgeX}" y="${m.y - 11.5}" text-anchor="middle" fill="#0B0F17" font-size="9.5" font-weight="700" class="mono">${m.order}</text><text x="${textX}" y="${m.y - 11}" text-anchor="start" fill="${textPrimary}" font-size="11.5" font-weight="600" class="sans">${escapeXml(mainLabel)}</text></g>`;
    })
    .join('');

  const gridId = `export-grid-seq-${toSafeSvgDomId(flowId)}-${theme}`;
  const gridDef =
    options?.includeGrid !== false
      ? `<pattern id="${gridId}" width="20" height="20" patternUnits="userSpaceOnUse"><circle cx="1" cy="1" r="1" fill="${dotColor}" /></pattern>`
      : '';
  const gridRect =
    options?.includeGrid !== false
      ? `<rect x="0" y="0" width="${width}" height="${height}" fill="url(#${gridId})" />`
      : '';

  const svg = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`,
    `<defs>`,
    `<style>.sans{font-family:Inter,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;}.mono{font-family:"JetBrains Mono","Fira Code",ui-monospace,SFMono-Regular,monospace;}</style>`,
    gridDef,
    `</defs>`,
    `<rect x="0" y="0" width="${width}" height="${height}" fill="${bg}" />`,
    gridRect,
    `<text x="72" y="28" fill="${textPrimary}" font-size="14" font-weight="700" class="sans">${escapeXml(layout.flowName)}</text>`,
    frameSvgs,
    lifelineSvgs,
    activationSvgs,
    messageSvgs,
    `<text x="${width - 16}" y="${height - 10}" text-anchor="end" fill="#64748B" font-size="10" class="mono">${escapeXml(`${workspace.config.name} · ${flow.name} (Sequence) · ${theme}`)}</text>`,
    `</svg>`,
  ].join('\n');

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
      const seqOpts: Pick<SvgExportOptions, 'includeGrid'> & { participantOrder?: readonly string[] } = {};
      if (options?.includeGrid !== undefined) seqOpts.includeGrid = options.includeGrid;
      if (view.lifelineOrder !== undefined && view.lifelineOrder.length > 0) {
        seqOpts.participantOrder = view.lifelineOrder;
      }
      return generateSequenceSvg(workspace, targetFlowId, theme, seqOpts);
    }
  }

  const lod: LodLevel = options?.lod ?? (view.kind === 'er' ? 'detail' : 'standard');
  const padding = options?.padding ?? 48;
  const projection = projectView(workspace.model, view, options?.filterOptions);
  const routing = routeViewEdges(
    workspace.model,
    view,
    projection.edges,
    lod,
    options?.routerOptions,
    projection.visibleNodeIds,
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

  for (const entityId of projection.visibleNodeIds) {
    const entity = workspace.model.entities[entityId];
    const node = view.nodes[entityId];
    if (entity === undefined || node === undefined) continue;
    const effectiveLod: LodLevel =
      node.lodOverride === 'compact'
        ? 'macro'
        : node.lodOverride === 'detail'
          ? 'detail'
          : lod;
    const bounds = measureCardBounds(entity, node.x, node.y, effectiveLod, node.collapsed === true);
    includeRect(node.x, node.y, node.width ?? bounds.width, node.height ?? bounds.height);
  }
  for (const g of view.visualGroups ?? []) {
    includeRect(g.x, g.y - 12, g.width, g.height + 12);
  }
  for (const path of Object.values(routing.paths)) {
    for (const pt of path.points) {
      includeRect(pt.x - 10, pt.y - 10, 20, 20);
    }
  }

  if (!Number.isFinite(minX)) {
    minX = 0;
    minY = 0;
    maxX = 640;
    maxY = 360;
  }

  const footerSpace = 28;
  const width = Math.round(maxX - minX + padding * 2);
  const height = Math.round(maxY - minY + padding * 2 + footerSpace);
  const offsetX = Math.round(-minX + padding);
  const offsetY = Math.round(-minY + padding);

  const isDark = theme === 'dark';
  const bg = isDark ? '#0B0F17' : '#F8FAFC';
  const dotColor = isDark ? '#1E293B' : '#CBD5E1';
  const haloBorder = isDark ? '#1E293B' : '#CBD5E1';
  const badgeText = isDark ? '#CBD5E1' : '#334155';
  const footerText = isDark ? '#64748B' : '#64748B';
  const crossingStyle: CrossingStyle = options?.routerOptions?.crossingStyle ?? 'arc';

  // 分组层
  const groupSvgs = (view.visualGroups ?? [])
    .map((g) => {
      const tone: GroupTone = g.tone ?? 'neutral';
      const stroke = isDark ? GROUP_STROKE_DARK[tone] : GROUP_STROKE_LIGHT[tone];
      const fill = isDark ? 'rgba(56,189,248,0.04)' : 'rgba(2,132,199,0.04)';
      const tw = Math.max(72, g.title.length * 7.5 + 22);
      return `<g transform="translate(${g.x}, ${g.y})"><rect x="0" y="0" width="${g.width}" height="${g.height}" rx="12" fill="${fill}" stroke="${stroke}" stroke-width="1.2" stroke-dasharray="6 4" /><rect x="14" y="-11" width="${tw}" height="22" rx="6" fill="${bg}" stroke="${stroke}" stroke-width="1" /><text x="24" y="3.5" fill="${badgeText}" font-size="10.5" font-weight="600" class="mono">${escapeXml(g.title.toUpperCase())}</text></g>`;
    })
    .join('');

  // 边层
  const crossingsByEdge = new Map<string, SegmentCrossing[]>();
  for (const c of routing.crossings) {
    const list = crossingsByEdge.get(c.horizontalEdgeId);
    if (list === undefined) crossingsByEdge.set(c.horizontalEdgeId, [c]);
    else list.push(c);
  }

  const edgeSvgs = projection.edges
    .filter((e) => !e.hidden)
    .map((edge) => {
      const routed = routing.paths[edge.id];
      if (routed === undefined || routed.points.length < 2) return '';
      const stroke = getEdgeStroke(edge.kind, theme);
      const dash = getEdgeDash(edge.kind);
      const d = buildRoundedPath(routed.points, crossingsByEdge.get(edge.id) ?? [], crossingStyle);
      const arrow = buildArrowPath(routed.points);
      let labelW = 0;
      for (const ch of edge.badgeText) {
        labelW += ch.charCodeAt(0) > 0x2e7f ? 9.5 : 5.9;
      }
      const pillW = Math.max(34, Math.ceil(labelW + 16));
      const pillFill =
        edge.kind === 'async'
          ? isDark ? '#091A17' : '#ECFDF5'
          : edge.kind === 'data_rw' || edge.kind === 'foreign_key'
            ? isDark ? '#1B150A' : '#FFFBEB'
            : isDark ? '#0E1525' : '#FFFFFF';
      const pillStroke =
        edge.kind === 'async'
          ? isDark ? '#115E49' : '#6EE7B7'
          : edge.kind === 'data_rw' || edge.kind === 'foreign_key'
            ? isDark ? '#784812' : '#FCD34D'
            : haloBorder;
      const pillTextFill =
        edge.kind === 'async'
          ? isDark ? '#6EE7B7' : '#047857'
          : edge.kind === 'data_rw' || edge.kind === 'foreign_key'
            ? isDark ? '#FCD34D' : '#B45309'
            : badgeText;
      const labelSvg =
        lod !== 'macro' && edge.badgeText !== ''
          ? `<g transform="translate(${routed.labelPoint.x}, ${routed.labelPoint.y})"><rect x="${-pillW / 2 - 2}" y="-11" width="${pillW + 4}" height="22" rx="11" fill="${bg}" /><rect x="${-pillW / 2}" y="-9" width="${pillW}" height="18" rx="9" fill="${pillFill}" stroke="${pillStroke}" stroke-width="0.9" /><text x="0" y="0.25" text-anchor="middle" dominant-baseline="central" fill="${pillTextFill}" font-size="9.5" font-weight="500" letter-spacing="0.02em" class="mono">${escapeXml(edge.badgeText)}</text></g>`
          : '';
      return `<g><path d="${d}" fill="none" stroke="${stroke}" stroke-width="1.6"${dash} stroke-linecap="round" stroke-linejoin="round" /><path d="${arrow}" fill="${stroke}" />${labelSvg}</g>`;
    })
    .join('');

  // 节点层
  const idScope = `${viewId}-${theme}`;
  const nodeSvgs = projection.visibleNodeIds
    .map((entityId) => {
      const entity = workspace.model.entities[entityId];
      const node = view.nodes[entityId];
      if (entity === undefined || node === undefined) return '';
      const collapsed = node.collapsed === true;
      const effectiveLod: LodLevel =
        node.lodOverride === 'compact'
          ? 'macro'
          : node.lodOverride === 'detail'
            ? 'detail'
            : lod;
      const bounds = measureCardBounds(entity, node.x, node.y, effectiveLod, collapsed);
      return renderEntityCardSvg(
        entity,
        node.x,
        node.y,
        node.width ?? bounds.width,
        node.height ?? bounds.height,
        effectiveLod,
        collapsed,
        theme,
        idScope,
      );
    })
    .join('');

  const gridId = `export-grid-${toSafeSvgDomId(idScope)}`;
  const gridDef =
    options?.includeGrid !== false
      ? `<pattern id="${gridId}" width="20" height="20" patternUnits="userSpaceOnUse"><circle cx="1" cy="1" r="1" fill="${dotColor}" /></pattern>`
      : '';
  const gridRect =
    options?.includeGrid !== false
      ? `<rect x="0" y="0" width="${width}" height="${height}" fill="url(#${gridId})" />`
      : '';

  const svg = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`,
    `<defs>`,
    `<style>.sans{font-family:Inter,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;}.mono{font-family:"JetBrains Mono","Fira Code",ui-monospace,SFMono-Regular,monospace;}</style>`,
    gridDef,
    `</defs>`,
    `<rect x="0" y="0" width="${width}" height="${height}" fill="${bg}" />`,
    gridRect,
    `<g transform="translate(${offsetX}, ${offsetY})">`,
    groupSvgs,
    edgeSvgs,
    nodeSvgs,
    `</g>`,
    `<text x="${width - 16}" y="${height - 12}" text-anchor="end" fill="${footerText}" font-size="10" class="mono">${escapeXml(`${workspace.config.name} · ${view.name} · ${theme}`)}</text>`,
    `</svg>`,
  ].join('\n');

  return { svg, width, height };
}
