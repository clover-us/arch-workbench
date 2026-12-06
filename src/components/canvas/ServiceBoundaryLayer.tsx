import React, { useEffect, useState } from 'react';
import type { ServiceBoundaryContext } from '../../core/engine/boundaryContext';
import { ENTITY_ACCENT_COLORS } from '../../core/schema/constants';
import type { NodeProjection } from '../../core/schema/types';
import type { StyleMode, ThemeMode } from '../../store/useWorkspaceStore';
import { useI18n } from '../../utils/i18n';

interface ServiceBoundaryLayerProps {
  context: ServiceBoundaryContext;
  nodes: Record<string, NodeProjection>;
  theme: ThemeMode;
  styleMode: StyleMode;
  /** Drag-to-Connect 拖线命中外部边界桩时高亮该桩 */
  hoveredConnectStubId?: string | null;
  onSelectStub: (entityId: string) => void;
  onDoubleClickStub: (entityId: string) => void;
  /** 单击 L2/L3 边界顶部宿主胶囊：选中宿主域/服务并在右侧检查器展示 */
  onSelectHostEntity?: (entityId: string) => void;
  /** 双击 L2/L3 边界顶部宿主胶囊后直接原地重命名宿主域/服务 */
  onRenameHostEntity?: (entityId: string, nextName: string) => void;
  /** 从外部边界桩端口拖线连接至内部组件 */
  onStartStubConnect?: (
    e: React.PointerEvent<SVGCircleElement>,
    stubEntityId: string,
    anchorX: number,
    anchorY: number,
  ) => void;
}

export const ServiceBoundaryLayer = React.memo(function ServiceBoundaryLayer({
  context,
  nodes,
  theme,
  styleMode,
  hoveredConnectStubId = null,
  onSelectStub,
  onDoubleClickStub,
  onSelectHostEntity,
  onRenameHostEntity,
  onStartStubConnect,
}: ServiceBoundaryLayerProps) {
  const { tr } = useI18n();
  const isDark = theme === 'dark';
  const isSketch = styleMode === 'sketch';
  const { boundaryLevel, hostEntity, scopeRect, exposedEndpoints, upstreamStubs, downstreamStubs } =
    context;
  const [editingHostName, setEditingHostName] = useState(false);
  const [hostNameDraft, setHostNameDraft] = useState(hostEntity.name);
  useEffect(() => {
    setEditingHostName(false);
    setHostNameDraft(hostEntity.name);
  }, [hostEntity.id, hostEntity.name]);
  const isL2Domain = boundaryLevel === 'l2_domain';
  const hostAccent = ENTITY_ACCENT_COLORS[hostEntity.kind];

  const scopeFill = isL2Domain
    ? isDark
      ? 'rgba(139, 92, 246, 0.04)'
      : 'rgba(124, 58, 237, 0.035)'
    : isDark
      ? 'rgba(56, 189, 248, 0.035)'
      : 'rgba(2, 132, 199, 0.035)';
  const scopeStroke = isL2Domain
    ? isDark
      ? 'rgba(167, 139, 250, 0.42)'
      : 'rgba(124, 58, 237, 0.36)'
    : isDark
      ? 'rgba(56, 189, 248, 0.35)'
      : 'rgba(2, 132, 199, 0.35)';
  const headerTitleColor = isL2Domain
    ? isDark
      ? '#C4B5FD'
      : '#6D28D9'
    : isDark
      ? '#7DD3FC'
      : '#0369A1';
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
  const headerBg = isDark ? 'rgba(15, 23, 42, 0.94)' : 'rgba(248, 250, 252, 0.96)';
  const stubBg = isDark ? 'rgba(17, 24, 39, 0.72)' : 'rgba(255, 255, 255, 0.85)';
  const stubBorder = isDark ? '#334155' : '#94A3B8';
  const textPrimary = isDark ? '#E2E8F0' : '#0F172A';
  const textMuted = isDark ? '#94A3B8' : '#64748B';

  const allStubs = [...upstreamStubs, ...downstreamStubs];

  return (
    <g data-layer="service-boundary-context" data-testid="service-boundary-layer">
      {/* 1. 服务内部组件主边界容器框 */}
      <g pointerEvents="none">
        <rect
          x={scopeRect.x}
          y={scopeRect.y}
          width={scopeRect.width}
          height={scopeRect.height}
          rx={isSketch ? 20 : 14}
          fill={scopeFill}
          stroke={scopeStroke}
          strokeWidth={isSketch ? 2 : 1.5}
          strokeDasharray={isSketch ? '10 6' : '7 5'}
          filter={isSketch ? 'url(#arch-sketch-stroke)' : undefined}
        />

        {/* 服务/域边界顶部标题（单击打开右侧属性检查器，双击直接原地重命名） */}
        {(() => {
          const pillW = Math.min(
            scopeRect.width - 32,
            Math.max(220, hostEntity.name.length * 10 + 160),
          );
          const pillX = scopeRect.x + 16;
          const pillY = scopeRect.y - 14;
          const commitHostRename = (): void => {
            const trimmed = hostNameDraft.trim();
            setEditingHostName(false);
            if (trimmed !== '' && trimmed !== hostEntity.name) {
              onRenameHostEntity?.(hostEntity.id, trimmed);
            } else {
              setHostNameDraft(hostEntity.name);
            }
          };
          return (
            <g
              data-testid="boundary-host-header"
              pointerEvents="auto"
              style={{ cursor: 'pointer' }}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                if (!editingHostName) {
                  onSelectHostEntity?.(hostEntity.id);
                }
              }}
              onDoubleClick={(e) => {
                e.stopPropagation();
                if (onRenameHostEntity !== undefined) {
                  setHostNameDraft(hostEntity.name);
                  setEditingHostName(true);
                }
              }}
            >
              <title>
                {tr(
                  '单击查看域/服务属性；双击原地重命名',
                  'Click to inspect domain/service; double-click to rename',
                )}
              </title>
              <rect
                x={pillX}
                y={pillY}
                width={pillW}
                height={26}
                rx={8}
                fill={editingHostName ? (isDark ? 'rgba(15, 23, 42, 0.98)' : 'rgba(255, 255, 255, 0.98)') : headerBg}
                stroke={editingHostName ? 'rgba(56, 189, 248, 0.75)' : scopeStroke}
                strokeWidth={editingHostName ? 1.4 : 1.1}
                filter={isSketch ? 'url(#arch-sketch-stroke)' : undefined}
              />
              <circle cx={pillX + 14} cy={pillY + 13} r={4} fill={hostAccent} />
              {editingHostName ? (
                <foreignObject x={pillX + 24} y={pillY + 2} width={pillW - 34} height={22}>
                  <input
                    data-testid="boundary-host-rename-input"
                    type="text"
                    autoFocus
                    value={hostNameDraft}
                    onFocus={(e) => e.currentTarget.select()}
                    onChange={(e) => setHostNameDraft(e.target.value)}
                    onBlur={commitHostRename}
                    onKeyDown={(e) => {
                      e.stopPropagation();
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        commitHostRename();
                      } else if (e.key === 'Escape') {
                        e.preventDefault();
                        setEditingHostName(false);
                        setHostNameDraft(hostEntity.name);
                      }
                    }}
                    className={`h-[22px] w-full bg-transparent p-0 font-mono text-[11px] font-semibold leading-[22px] outline-none selection:bg-sky-500/35 ${
                      isDark ? 'text-slate-100' : 'text-slate-900'
                    }`}
                  />
                </foreignObject>
              ) : (
                <text
                  x={pillX + 24}
                  y={pillY + 17}
                  fill={headerTitleColor}
                  fontSize={11}
                  fontWeight={600}
                  className="font-mono select-none"
                >
                  {hostEntity.name} ·{' '}
                  {isL2Domain
                    ? tr('L2 业务域边界', 'L2 Domain Boundary')
                    : tr('L3 内部组件边界', 'L3 Internal Component Boundary')}
                </text>
              )}
            </g>
          );
        })()}

        {isL2Domain && domainMetaSummary !== '' && (
          <g transform={`translate(${scopeRect.x + 18}, ${scopeRect.y + 20})`}>
            <text x={0} y={10} fill={textMuted} fontSize={9.5} className="font-mono">
              {tr('域边界属性：', 'Boundary: ')}
              {domainMetaSummary}
            </text>
          </g>
        )}

        {!isL2Domain && exposedEndpoints.length > 0 && (
          <g transform={`translate(${scopeRect.x + 18}, ${scopeRect.y + 20})`}>
            <text x={0} y={10} fill={textMuted} fontSize={9.5} className="font-mono">
              {tr('API 入口：', 'API Entry: ')}
              {exposedEndpoints.slice(0, 4).map((ep) => ep.name).join(' · ')}
              {exposedEndpoints.length > 4 ? ` (+${exposedEndpoints.length - 4})` : ''}
            </text>
          </g>
        )}
      </g>

      {/* 2. 上下游外部边界桩（纯瞬态上下文投影，绝不写入 .view.yaml） */}
      {allStubs.map((stub) => {
        const accent = ENTITY_ACCENT_COLORS[stub.entityKind];
        const isUp = stub.side === 'upstream';
        const stubPortX = isUp ? stub.rect.x + stub.rect.width : stub.rect.x;
        const stubPortY = stub.rect.y + stub.rect.height / 2;

        // 按内部关联节点分组：确保同一外部桩关联多个内部节点（如 gateway + asset-connect 同时依赖 Ingress）时
        // 为每个内部节点分别绘制独立跨边界连线与各自协议标签，不再只取第一个节点吞掉其余连线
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
              : Math.max(
                  scopeRect.y + 40,
                  Math.min(scopeRect.y + scopeRect.height - 40, stubPortY),
                );
          return { key, groupLinks, boundaryX, boundaryY };
        });

        // 按内部节点纵坐标升序分配桩端接入点，避免多条连线进入同一外部桩时发生无谓交叉
        connectionEntries.sort((a, b) => a.boundaryY - b.boundaryY);
        const connCount = connectionEntries.length;

        return (
          <g key={`stub-${stub.side}-${stub.entityId}`} data-boundary-stub={stub.entityId}>
            {/* 跨边界虚线连线（每个关联的内部节点各一条） */}
            {connectionEntries.map(({ key, groupLinks, boundaryX, boundaryY }, idx) => {
              const spread = Math.min(28, Math.max(0, (connCount - 1) * 12));
              const localStubY =
                connCount <= 1
                  ? stubPortY
                  : stubPortY - spread / 2 + (spread * idx) / (connCount - 1);
              const midX = (stubPortX + boundaryX) / 2;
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
              const arrowTipY = isUp ? boundaryY : localStubY;
              const arrowDir = 1; // 上游向右指边界，下游向右指外部桩

              // 在三次贝塞尔曲线上按索引错开标签采样点，避免多条连线标签重叠
              const t = connCount <= 1 ? 0.5 : 0.34 + ((idx % 3) * 0.14);
              const omt = 1 - t;
              const labelX =
                omt * omt * omt * stubPortX +
                3 * omt * omt * t * midX +
                3 * omt * t * t * midX +
                t * t * t * boundaryX;
              const labelY =
                omt * omt * omt * localStubY +
                3 * omt * omt * t * localStubY +
                3 * omt * t * t * boundaryY +
                t * t * t * boundaryY;

              return (
                <g
                  key={`stub-link-${stub.side}-${stub.entityId}-${key}`}
                  data-testid={`boundary-stub-link-${stub.entityId}-${key}`}
                  pointerEvents="none"
                >
                  <path
                    d={`M ${stubPortX} ${localStubY} C ${midX} ${localStubY}, ${midX} ${boundaryY}, ${boundaryX} ${boundaryY}`}
                    fill="none"
                    stroke={lineColor}
                    strokeWidth={1.4}
                    strokeOpacity={0.72}
                    strokeDasharray="5 4"
                    filter={
                      isSketch && Math.abs(localStubY - boundaryY) > 1
                        ? 'url(#arch-sketch-stroke)'
                        : undefined
                    }
                  />
                  <path
                    d={`M ${arrowTipX} ${arrowTipY} L ${arrowTipX - arrowDir * 7} ${arrowTipY - 3.5} L ${arrowTipX - arrowDir * 7} ${arrowTipY + 3.5} Z`}
                    fill={lineColor}
                    fillOpacity={0.85}
                  />
                  {linkBadge !== '' && (
                    <text
                      x={labelX}
                      y={labelY - 6}
                      textAnchor="middle"
                      fill={textMuted}
                      fontSize={9.5}
                      className="font-mono"
                    >
                      {linkBadge}
                    </text>
                  )}
                </g>
              );
            })}

            {/* 外部实体边界桩卡片（单击查看属性，双击跳转/下钻，支持作为内部组件拖线目标与源端） */}
            <g
              style={{ cursor: 'pointer' }}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                onSelectStub(stub.entityId);
              }}
              onDoubleClick={(e) => {
                e.stopPropagation();
                onDoubleClickStub(stub.entityId);
              }}
            >
              <rect
                x={stub.rect.x}
                y={stub.rect.y}
                width={stub.rect.width}
                height={stub.rect.height}
                rx={isSketch ? 11 : 8}
                fill={
                  hoveredConnectStubId === stub.entityId
                    ? isDark
                      ? 'rgba(16, 185, 129, 0.16)'
                      : 'rgba(16, 185, 129, 0.1)'
                    : stubBg
                }
                stroke={hoveredConnectStubId === stub.entityId ? '#10B981' : stubBorder}
                strokeWidth={hoveredConnectStubId === stub.entityId ? 2.2 : 1.1}
                strokeDasharray={hoveredConnectStubId === stub.entityId ? undefined : '4 3'}
                filter={isSketch ? 'url(#arch-sketch-stroke)' : undefined}
              />
              <rect
                x={stub.rect.x}
                y={stub.rect.y}
                width={3}
                height={stub.rect.height}
                rx={1.5}
                fill={accent}
                fillOpacity={0.75}
              />
              <text
                x={stub.rect.x + 12}
                y={stub.rect.y + 18}
                fill={accent}
                fontSize={8.5}
                fontWeight={600}
                className="font-mono uppercase"
              >
                {isUp ? tr('← 上游调用', '← Upstream') : tr('下游依赖 →', 'Downstream →')} ·{' '}
                {stub.entityKind}
              </text>
              <text
                x={stub.rect.x + 12}
                y={stub.rect.y + 37}
                fill={textPrimary}
                fontSize={12}
                fontWeight={600}
              >
                {stub.name.length > 18 ? `${stub.name.slice(0, 17)}…` : stub.name}
              </text>
              <text
                x={stub.rect.x + 12}
                y={stub.rect.y + 53}
                fill={textMuted}
                fontSize={9}
                className="font-mono"
              >
                {hoveredConnectStubId === stub.entityId
                  ? tr('松手建立跨边界调用连线', 'Drop to create cross-boundary link')
                  : tr(
                      `双击跳转 · ${stub.techSummary.slice(0, 16)}`,
                      `Dbl-click · ${stub.techSummary.slice(0, 16)}`,
                    )}
              </text>
            </g>

            {/* 边界桩端口手柄：支持从上游/下游外部桩直接拖线连接到服务内部组件 */}
            {onStartStubConnect !== undefined && (
              <circle
                data-testid={`boundary-stub-port-${stub.entityId}`}
                cx={stubPortX}
                cy={stubPortY}
                r={5.5}
                fill={hoveredConnectStubId === stub.entityId ? '#10B981' : '#38BDF8'}
                stroke={isDark ? '#0B0F17' : '#FFFFFF'}
                strokeWidth={2}
                style={{ cursor: 'crosshair' }}
                onPointerDown={(e) => {
                  e.stopPropagation();
                  onStartStubConnect(e, stub.entityId, stubPortX, stubPortY);
                }}
              >
                <title>
                  {isL2Domain
                    ? tr(
                        `从「${stub.name}」拖线连接至域内节点`,
                        `Drag from "${stub.name}" to connect to a domain node`,
                      )
                    : tr(
                        `从「${stub.name}」拖线连接至服务内部组件`,
                        `Drag from "${stub.name}" to connect to an internal component`,
                      )}
                </title>
              </circle>
            )}
          </g>
        );
      })}
    </g>
  );
});
