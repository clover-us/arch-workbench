import React from 'react';
import type { ServiceBoundaryContext } from '../../core/engine/boundaryContext';
import { ENTITY_ACCENT_COLORS } from '../../core/schema/constants';
import type { NodeProjection } from '../../core/schema/types';
import type { StyleMode, ThemeMode } from '../../store/useWorkspaceStore';

interface ServiceBoundaryLayerProps {
  context: ServiceBoundaryContext;
  nodes: Record<string, NodeProjection>;
  theme: ThemeMode;
  styleMode: StyleMode;
  /** Drag-to-Connect 拖线命中外部边界桩时高亮该桩 */
  hoveredConnectStubId?: string | null;
  onSelectStub: (entityId: string) => void;
  onDoubleClickStub: (entityId: string) => void;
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
  onStartStubConnect,
}: ServiceBoundaryLayerProps) {
  const isDark = theme === 'dark';
  const isSketch = styleMode === 'sketch';
  const { boundaryLevel, hostEntity, scopeRect, exposedEndpoints, upstreamStubs, downstreamStubs } =
    context;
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

        {/* 服务边界顶部标题与对外暴露接口（Endpoints）摘要 */}
        <rect
          x={scopeRect.x + 16}
          y={scopeRect.y - 14}
          width={Math.min(scopeRect.width - 32, Math.max(210, hostEntity.name.length * 9 + 150))}
          height={26}
          rx={8}
          fill={headerBg}
          stroke={scopeStroke}
          strokeWidth={1.1}
          filter={isSketch ? 'url(#arch-sketch-stroke)' : undefined}
        />
        <circle cx={scopeRect.x + 30} cy={scopeRect.y - 1} r={4} fill={hostAccent} />
        <text
          x={scopeRect.x + 40}
          y={scopeRect.y + 3}
          fill={headerTitleColor}
          fontSize={11}
          fontWeight={600}
          className="font-mono"
        >
          {hostEntity.name} · {isL2Domain ? 'L2 业务域边界' : 'L3 内部组件边界'}
        </text>

        {isL2Domain && domainMetaSummary !== '' && (
          <g transform={`translate(${scopeRect.x + 18}, ${scopeRect.y + 20})`}>
            <text x={0} y={10} fill={textMuted} fontSize={9.5} className="font-mono">
              域边界属性：{domainMetaSummary}
            </text>
          </g>
        )}

        {!isL2Domain && exposedEndpoints.length > 0 && (
          <g transform={`translate(${scopeRect.x + 18}, ${scopeRect.y + 20})`}>
            <text x={0} y={10} fill={textMuted} fontSize={9.5} className="font-mono">
              API 入口：{exposedEndpoints.slice(0, 4).map((ep) => ep.name).join(' · ')}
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

        // 若有内部具体目标组件则直连该组件，否则锚定至服务边界框边缘
        const directTargetId = stub.links.find((l) => l.internalTargetId !== undefined)?.internalTargetId;
        const directNode = directTargetId !== undefined ? nodes[directTargetId] : undefined;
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

        const midX = (stubPortX + boundaryX) / 2;
        const primaryLink = stub.links[0];
        const linkBadge =
          stub.links.length > 1
            ? `${primaryLink?.protocol ?? ''} · ${stub.links.length}`
            : (primaryLink?.protocol ?? primaryLink?.label ?? '');
        const lineColor =
          primaryLink?.kind === 'async'
            ? '#10B981'
            : primaryLink?.kind === 'data_rw'
              ? '#F59E0B'
              : '#38BDF8';

        const arrowTipX = isUp ? boundaryX : stubPortX;
        const arrowTipY = isUp ? boundaryY : stubPortY;
        const arrowDir = 1; // 上游向右指边界，下游向右指外部桩

        return (
          <g key={`stub-${stub.side}-${stub.entityId}`} data-boundary-stub={stub.entityId}>
            {/* 跨边界虚线连线 */}
            <path
              d={`M ${stubPortX} ${stubPortY} C ${midX} ${stubPortY}, ${midX} ${boundaryY}, ${boundaryX} ${boundaryY}`}
              fill="none"
              stroke={lineColor}
              strokeWidth={1.4}
              strokeOpacity={0.7}
              strokeDasharray="5 4"
              filter={isSketch ? 'url(#arch-sketch-stroke)' : undefined}
              pointerEvents="none"
            />
            <path
              d={`M ${arrowTipX} ${arrowTipY} L ${arrowTipX - arrowDir * 7} ${arrowTipY - 3.5} L ${arrowTipX - arrowDir * 7} ${arrowTipY + 3.5} Z`}
              fill={lineColor}
              fillOpacity={0.8}
              pointerEvents="none"
            />
            {linkBadge !== '' && (
              <text
                x={midX}
                y={(stubPortY + boundaryY) / 2 - 6}
                textAnchor="middle"
                fill={textMuted}
                fontSize={9.5}
                className="font-mono"
                pointerEvents="none"
              >
                {linkBadge}
              </text>
            )}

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
                {isUp ? '← 上游调用' : '下游依赖 →'} · {stub.entityKind}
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
                  ? '松手建立跨边界调用连线'
                  : `双击跳转 · ${stub.techSummary.slice(0, 16)}`}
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
                <title>{`从「${stub.name}」拖线连接至${isL2Domain ? '域内节点' : '服务内部组件'}`}</title>
              </circle>
            )}
          </g>
        );
      })}
    </g>
  );
});
