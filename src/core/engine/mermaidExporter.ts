// ============================================================================
// Arch Workbench Deterministic Mermaid Exporter
// Pure TypeScript — ZERO React, Zustand, DOM, or Node.js dependencies.
// Generates GitHub / Feishu / Notion / Obsidian ready Mermaid diagrams
// (flowchart, erDiagram, sequenceDiagram) directly from SSOT.
// ============================================================================

import type {
  Cardinality,
  Entity,
  EntityKind,
  ProjectionFilterOptions,
  RelationKind,
  SequenceFoldedLifelineGroup,
  WorkspaceState,
} from '../schema/types';
import { applyEnvironmentOverlayToModel } from './overlays';
import { projectView } from './projection';
import { computeSequenceLayout } from './sequenceLayout';

export interface MermaidExportOptions {
  /** 架构/数据流程图方向（默认 LR） */
  direction?: 'LR' | 'TD';
  /** 仅导出指定业务链路的时序图 */
  sequenceFlowId?: string;
  /** 可选环境叠加层 */
  activeEnvOverlayId?: string | null;
  /** 可选视图投影过滤参数 */
  filterOptions?: ProjectionFilterOptions;
  /** 可选选区实体过滤 */
  selectedEntityIds?: readonly string[];
}

export interface ExportedMermaidDocument {
  code: string;
  diagramType: 'flowchart' | 'erDiagram' | 'sequenceDiagram';
}

function compareAscii(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function safeMermaidId(raw: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_]/g, '_');
  if (cleaned === '') return 'node_x';
  return /^[a-zA-Z]/.test(cleaned) ? cleaned : `n_${cleaned}`;
}

function escapeMermaidLabel(raw: string): string {
  return raw
    .replace(/"/g, "'")
    .replace(/[\r\n]+/g, ' ')
    .trim();
}

function escapeMermaidSequenceText(raw: string): string {
  return raw
    .replace(/[\r\n]+/g, ' ')
    .replace(/;/g, '；')
    .trim();
}

function formatFlowchartNode(id: string, entity: Entity): string {
  const safeId = safeMermaidId(id);
  const techHint =
    entity.tech !== undefined && entity.tech.length > 0
      ? `<br/><small>${escapeMermaidLabel(entity.tech.slice(0, 2).join(' · '))}</small>`
      : '';
  const label = `"${escapeMermaidLabel(entity.name)}${techHint}"`;
  switch (entity.kind as EntityKind) {
    case 'database':
    case 'table':
      return `${safeId}[(${label})]`;
    case 'cache':
    case 'cache_key':
      return `${safeId}([${label}])`;
    case 'queue':
    case 'event_schema':
      return `${safeId}{{${label}}}`;
    case 'gateway':
      return `${safeId}[/${label}/]`;
    case 'external':
      return `${safeId}[${label}]`;
    default:
      return `${safeId}[${label}]`;
  }
}

function formatFlowchartArrow(kind: RelationKind, label: string): string {
  const safeText = escapeMermaidLabel(label);
  const hasLabel = safeText !== '';
  switch (kind) {
    case 'async':
      return hasLabel ? `-. "${safeText}" .->` : `-.->`;
    case 'data_rw':
    case 'foreign_key':
      return hasLabel ? `== "${safeText}" ==>` : `==>`;
    case 'depends':
      return hasLabel ? `-. "${safeText}" .->` : `-.->`;
    default:
      return hasLabel ? `-- "${safeText}" -->` : `-->`;
  }
}

function cardinalityToMermaid(cardinality: Cardinality | undefined): string {
  switch (cardinality) {
    case '1:1':
      return '||--||';
    case '1:N':
      return '||--o{';
    case 'N:1':
      return '}o--||';
    case 'N:M':
      return '}o--o{';
    default:
      return '||--o{';
  }
}

function sanitizeErType(raw: string | undefined): string {
  const cleaned = (raw ?? 'string')
    .trim()
    .replace(/[\s,()]+/g, '_')
    .replace(/[^a-zA-Z0-9_-]/g, '')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '');
  return cleaned === '' ? 'string' : cleaned;
}

/**
 * ER 列名清洗：保留 Unicode 字母/数字与下划线，其余字符替换为 '_'。
 * 同一张表内重名时追加 _2/_3 后缀，保证 Mermaid 属性名唯一且永不为空串。
 */
function sanitizeErColumnName(raw: string, used: Set<string>): string {
  const cleaned = raw.trim().replace(/[^\p{L}\p{N}_]/gu, '_');
  const base = cleaned === '' ? 'col' : cleaned;
  let name = base;
  let seq = 2;
  while (used.has(name)) {
    name = `${base}_${seq}`;
    seq += 1;
  }
  used.add(name);
  return name;
}

/**
 * 确定性纯函数：将业务链路 Flow 导出为标准 Mermaid sequenceDiagram
 */
export function generateSequenceMermaid(
  workspace: WorkspaceState,
  flowId: string,
  options?: Pick<MermaidExportOptions, 'activeEnvOverlayId'> & {
    participantOrder?: readonly string[];
    foldedLifelineGroups?: readonly SequenceFoldedLifelineGroup[];
  },
): ExportedMermaidDocument {
  const effectiveModel = applyEnvironmentOverlayToModel(
    workspace.model,
    options?.activeEnvOverlayId ?? null,
  );
  const flow = effectiveModel.flows[flowId];
  if (flow === undefined) {
    return {
      diagramType: 'sequenceDiagram',
      code: 'sequenceDiagram\n  Note over System: 未找到指定业务链路',
    };
  }

  const layout = computeSequenceLayout(effectiveModel, flow, {
    includeDomainLanes: false,
    ...(options?.participantOrder !== undefined && options.participantOrder.length > 0
      ? { participantOrder: options.participantOrder }
      : {}),
    ...(options?.foldedLifelineGroups !== undefined && options.foldedLifelineGroups.length > 0
      ? { foldedLifelineGroups: options.foldedLifelineGroups }
      : {}),
  });

  const lines: string[] = ['sequenceDiagram', '  autonumber'];
  for (const lf of layout.lifelines) {
    const pid = safeMermaidId(lf.entityId);
    lines.push(`  participant ${pid} as ${escapeMermaidSequenceText(lf.name)}`);
  }

  if (layout.messages.length === 0) {
    lines.push(`  Note over ${layout.lifelines[0] ? safeMermaidId(layout.lifelines[0].entityId) : 'System'}: 暂无调用步骤`);
    return { diagramType: 'sequenceDiagram', code: lines.join('\n') };
  }

  // 按 order 分组以还原并发 PAR 块
  let idx = 0;
  while (idx < layout.messages.length) {
    const first = layout.messages[idx]!;
    let endIdx = idx;
    while (
      endIdx + 1 < layout.messages.length &&
      layout.messages[endIdx + 1]!.order === first.order &&
      layout.messages[endIdx + 1]!.ownerFlowId === first.ownerFlowId
    ) {
      endIdx += 1;
    }

    const isPar = endIdx > idx;
    if (isPar) {
      lines.push(`  par 并发步骤 #${first.displayOrder}`);
    }

    for (let j = idx; j <= endIdx; j += 1) {
      const m = layout.messages[j]!;
      const indent = isPar ? '    ' : '  ';
      if (isPar && j > idx) {
        lines.push('  and');
      }

      const hasLoop = m.loop !== undefined;
      const hasCondition = !hasLoop && (m.condition !== undefined || m.branch === 'fallback');
      const innerIndent = hasLoop || hasCondition ? `${indent}  ` : indent;

      if (hasLoop && m.loop !== undefined) {
        const loopDesc =
          m.loop.kind === 'retry'
            ? `retry max ${m.loop.maxAttempts ?? 3}`
            : `${m.loop.kind}${m.loop.over !== undefined ? ` ${m.loop.over}` : ''}`;
        lines.push(`${indent}loop ${escapeMermaidSequenceText(loopDesc)}`);
      } else if (hasCondition) {
        const condDesc =
          m.branch === 'fallback'
            ? `Fallback: ${m.condition ?? '降级回退'}`
            : m.condition ?? '条件分支';
        lines.push(`${indent}alt ${escapeMermaidSequenceText(condDesc)}`);
      }

      const fromId = safeMermaidId(m.fromEntityId);
      const toId = safeMermaidId(m.toEntityId);
      const arrow = m.isAsync ? '-->>' : '->>';
      const normLabel = m.label.trim();
      const normMember = m.memberName?.trim();
      const labelCore =
        normLabel === ''
          ? (normMember ?? '')
          : normMember !== undefined &&
              normMember !== '' &&
              normMember.toLowerCase() !== normLabel.toLowerCase() &&
              !normLabel.toLowerCase().includes(normMember.toLowerCase())
            ? `${normLabel} · ${normMember}`
            : normLabel;
      const fullLabel = `${labelCore} [${m.protocol}]`;
      lines.push(`${innerIndent}${fromId}${arrow}${toId}: ${escapeMermaidSequenceText(fullLabel)}`);

      if (m.note !== undefined && m.note.trim() !== '') {
        const targetScope = fromId === toId ? fromId : `${fromId},${toId}`;
        lines.push(`${innerIndent}Note over ${targetScope}: ${escapeMermaidSequenceText(m.note)}`);
      }

      if (hasLoop || hasCondition) {
        lines.push(`${indent}end`);
      }
    }

    if (isPar) {
      lines.push('  end');
    }

    idx = endIdx + 1;
  }

  return {
    diagramType: 'sequenceDiagram',
    code: lines.join('\n'),
  };
}

/**
 * 确定性纯函数：将任意架构 / ER / 数据 / 时序视图导出为 Mermaid 语法
 */
export function generateViewMermaid(
  workspace: WorkspaceState,
  viewId: string,
  options?: MermaidExportOptions,
): ExportedMermaidDocument {
  if (options?.sequenceFlowId !== undefined) {
    return generateSequenceMermaid(workspace, options.sequenceFlowId, {
      ...(options.activeEnvOverlayId !== undefined
        ? { activeEnvOverlayId: options.activeEnvOverlayId }
        : {}),
    });
  }

  const view = workspace.views[viewId];
  if (view === undefined) {
    return {
      diagramType: 'flowchart',
      code: 'flowchart LR\n  empty["未找到指定视图"]',
    };
  }

  if (view.kind === 'flow') {
    const targetFlowId =
      options?.filterOptions?.activeFlowId ??
      view.defaultFlowId ??
      Object.keys(workspace.model.flows).sort(compareAscii)[0];
    if (targetFlowId !== undefined) {
      return generateSequenceMermaid(workspace, targetFlowId, {
        ...(options?.activeEnvOverlayId !== undefined
          ? { activeEnvOverlayId: options.activeEnvOverlayId }
          : {}),
        ...(view.lifelineOrder !== undefined && view.lifelineOrder.length > 0
          ? { participantOrder: view.lifelineOrder }
          : {}),
        ...(view.foldedLifelineGroups !== undefined && view.foldedLifelineGroups.length > 0
          ? { foldedLifelineGroups: view.foldedLifelineGroups }
          : {}),
      });
    }
  }

  const effectiveModel = applyEnvironmentOverlayToModel(
    workspace.model,
    options?.activeEnvOverlayId ?? null,
  );
  const projection = projectView(effectiveModel, view, options?.filterOptions);
  const selectedSet =
    options?.selectedEntityIds !== undefined && options.selectedEntityIds.length > 0
      ? new Set(options.selectedEntityIds)
      : null;

  const visibleIds = projection.visibleNodeIds
    .filter((id) => selectedSet === null || selectedSet.has(id))
    .sort(compareAscii);

  const visibleEntities = visibleIds
    .map((id) => effectiveModel.entities[id])
    .filter((e): e is Entity => e !== undefined);

  const visibleIdSet = new Set(visibleIds);
  const visibleEdges = projection.edges
    .filter(
      (e) =>
        !e.hidden &&
        visibleIdSet.has(e.sourceEntityId) &&
        visibleIdSet.has(e.targetEntityId),
    )
    .sort((a, b) => compareAscii(a.id, b.id));

  // ER 关系表视图（全部或主要为 table）输出标准 erDiagram
  const tableEntities = visibleEntities.filter((e) => e.kind === 'table');
  if (view.kind === 'er' && tableEntities.length > 0 && tableEntities.length === visibleEntities.length) {
    const lines: string[] = ['erDiagram'];
    for (const table of tableEntities) {
      // ER 节点 id 必须使用 Entity.id，避免跨库同名表（如 public.users / auth.users）
      // 因为显示名相同而被 Mermaid 合并为一个节点；显示名通过别名保留。
      const tid = safeMermaidId(table.id);
      const displayName = escapeMermaidLabel(table.name);
      lines.push(
        displayName !== '' ? `  ${tid}["${displayName}"] {` : `  ${tid} {`,
      );
      const columns = (table.members ?? []).filter((m) => m.kind === 'column');
      const usedColumnNames = new Set<string>();
      if (columns.length === 0) {
        lines.push('    string id PK');
      } else {
        for (const col of columns) {
          const colType = sanitizeErType(col.dataType);
          const colName = sanitizeErColumnName(col.name, usedColumnNames);
          const keyFlags: string[] = [];
          if (col.constraints?.includes('PK')) keyFlags.push('PK');
          if (col.constraints?.includes('FK')) keyFlags.push('FK');
          if (col.constraints?.includes('UQ')) keyFlags.push('UK');
          const keySuffix = keyFlags.length > 0 ? ` ${keyFlags.join(',')}` : '';
          lines.push(`    ${colType} ${colName}${keySuffix}`);
        }
      }
      lines.push('  }');
    }

    for (const edge of visibleEdges) {
      const srcEnt = effectiveModel.entities[edge.sourceEntityId];
      const tgtEnt = effectiveModel.entities[edge.targetEntityId];
      if (srcEnt === undefined || tgtEnt === undefined) continue;
      const firstRelId = edge.underlyingRelationIds[0];
      const rel = firstRelId !== undefined ? effectiveModel.relations[firstRelId] : undefined;
      const card = cardinalityToMermaid(rel?.cardinality);
      const label = escapeMermaidLabel(edge.badgeText || rel?.label || 'relates');
      lines.push(
        `  ${safeMermaidId(srcEnt.id)} ${card} ${safeMermaidId(tgtEnt.id)} : "${label}"`,
      );
    }

    return {
      diagramType: 'erDiagram',
      code: lines.join('\n'),
    };
  }

  // 架构视图 / 缓存 / 事件 / 跨存储血缘 -> flowchart
  const dir = options?.direction ?? 'LR';
  const lines: string[] = [`flowchart ${dir}`];

  // 按所属业务域（domain）或 L3 宿主服务（service/gateway）做确定性 subgraph 分组
  const hostGroups = new Map<string, { groupName: string; entities: Entity[] }>();
  const ungrouped: Entity[] = [];
  for (const ent of visibleEntities) {
    if (ent.kind === 'domain') {
      ungrouped.push(ent);
      continue;
    }
    const parent = ent.parentId !== undefined ? effectiveModel.entities[ent.parentId] : undefined;
    const isGroupableHost =
      parent !== undefined &&
      (parent.kind === 'domain' ||
        ((parent.kind === 'service' || parent.kind === 'gateway') &&
          view.rootEntityId === parent.id));
    if (isGroupableHost && parent !== undefined) {
      const existing = hostGroups.get(parent.id);
      if (existing !== undefined) {
        existing.entities.push(ent);
      } else {
        hostGroups.set(parent.id, { groupName: parent.name, entities: [ent] });
      }
    } else {
      ungrouped.push(ent);
    }
  }

  for (const [hostId, group] of Array.from(hostGroups.entries()).sort(([a], [b]) =>
    compareAscii(a, b),
  )) {
    lines.push(`  subgraph ${safeMermaidId(hostId)}["${escapeMermaidLabel(group.groupName)}"]`);
    for (const ent of group.entities) {
      lines.push(`    ${formatFlowchartNode(ent.id, ent)}`);
    }
    lines.push('  end');
  }

  for (const ent of ungrouped) {
    lines.push(`  ${formatFlowchartNode(ent.id, ent)}`);
  }

  for (const edge of visibleEdges) {
    const srcId = safeMermaidId(edge.sourceEntityId);
    const tgtId = safeMermaidId(edge.targetEntityId);
    const arrow = formatFlowchartArrow(edge.kind, edge.badgeText);
    lines.push(`  ${srcId} ${arrow} ${tgtId}`);
  }

  return {
    diagramType: 'flowchart',
    code: lines.join('\n'),
  };
}
