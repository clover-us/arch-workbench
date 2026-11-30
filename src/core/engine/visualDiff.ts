// ============================================================================
// Arch Workbench Visual Architecture Diff Engine (v0.15)
// Pure TypeScript — ZERO React, Zustand, DOM, or Node.js dependencies.
// Maps SemanticDiffReport between any base snapshot (Git ref / session baseline)
// and current WorkspaceState directly onto an active canvas view:
//   - Added nodes & edges (emerald highlight)
//   - Modified nodes & edges with field-level change details (amber highlight)
//   - Removed ghost nodes & ghost edges at historical coordinates (rose dashed)
//   - Cross-view change navigation summary
// Strictly read-only: NEVER mutates WorkspaceState or triggers disk writes.
// ============================================================================

import type {
  Entity,
  NodeProjection,
  Point,
  Relation,
  RenderedEdge,
  ViewDocument,
  WorkspaceState,
} from '../schema/types';
import { measureCardBounds } from './router';
import { computeSemanticDiff, type SemanticDiffReport } from './semanticDiff';
import { compareAscii } from './utils/common';

export type VisualDiffStatus = 'added' | 'modified' | 'removed';

export interface RemovedGhostNode {
  entity: Entity;
  node: NodeProjection;
  width: number;
  height: number;
  /** deleted_from_model: 从语义模型彻底删除；removed_from_view: 仅从当前视图移除 */
  reason: 'deleted_from_model' | 'removed_from_view';
}

export interface RemovedGhostEdge {
  relation: Relation;
  sourceName: string;
  targetName: string;
  points: Point[];
  labelPoint: Point;
  labelText: string;
}

export interface VisualDiffChangeEntry {
  id: string;
  targetKind: 'entity' | 'relation';
  status: VisualDiffStatus;
  name: string;
  subtitle: string;
  changes: string[];
  inActiveView: boolean;
  viewIds: string[];
}

export interface VisualDiffViewSummary {
  viewId: string;
  viewName: string;
  addedCount: number;
  modifiedCount: number;
  removedCount: number;
  totalCount: number;
}

export interface VisualDiffOverlay {
  activeViewId: string;
  semanticDiff: SemanticDiffReport;
  nodeStatusById: Map<string, 'added' | 'modified'>;
  nodeChangesById: Map<string, string[]>;
  addedRelationIds: Set<string>;
  modifiedRelationIds: Set<string>;
  relationChangesById: Map<string, string[]>;
  removedGhostNodes: RemovedGhostNode[];
  removedGhostEdges: RemovedGhostEdge[];
  activeViewCounts: {
    addedNodes: number;
    modifiedNodes: number;
    removedNodes: number;
    addedEdges: number;
    modifiedEdges: number;
    removedEdges: number;
    total: number;
  };
  otherViewsWithChanges: VisualDiffViewSummary[];
  entries: VisualDiffChangeEntry[];
}

function collectAncestorIdsSafe(
  entityId: string,
  entities: Record<string, Entity>,
): string[] {
  const result: string[] = [];
  const visited = new Set<string>([entityId]);
  let curr: string | undefined = entities[entityId]?.parentId;
  while (curr !== undefined) {
    if (visited.has(curr)) break;
    visited.add(curr);
    result.push(curr);
    curr = entities[curr]?.parentId;
  }
  return result;
}

function getNodeCenterRect(
  entity: Entity,
  node: NodeProjection,
): { x: number; y: number; width: number; height: number; cx: number; cy: number } {
  const measured = measureCardBounds(entity, node.x, node.y, 'standard', node.collapsed === true);
  const width = node.width ?? measured.width;
  const height = node.height ?? measured.height;
  return {
    x: node.x,
    y: node.y,
    width,
    height,
    cx: node.x + width / 2,
    cy: node.y + height / 2,
  };
}

/** 轻量正交幽灵边路径（零 A* 开销，仅用于已删除关系残影展示） */
function buildGhostOrthogonalPath(
  src: { x: number; y: number; width: number; height: number; cx: number; cy: number },
  tgt: { x: number; y: number; width: number; height: number; cx: number; cy: number },
): { points: Point[]; labelPoint: Point } {
  const dx = tgt.cx - src.cx;
  const dy = tgt.cy - src.cy;

  if (Math.abs(dx) >= Math.abs(dy)) {
    const startX = dx >= 0 ? src.x + src.width : src.x;
    const endX = dx >= 0 ? tgt.x : tgt.x + tgt.width;
    const midX = Math.round((startX + endX) / 2);
    const points: Point[] =
      Math.abs(src.cy - tgt.cy) < 4
        ? [
            { x: startX, y: Math.round(src.cy) },
            { x: endX, y: Math.round(tgt.cy) },
          ]
        : [
            { x: startX, y: Math.round(src.cy) },
            { x: midX, y: Math.round(src.cy) },
            { x: midX, y: Math.round(tgt.cy) },
            { x: endX, y: Math.round(tgt.cy) },
          ];
    return {
      points,
      labelPoint: { x: midX, y: Math.round((src.cy + tgt.cy) / 2) },
    };
  }

  const startY = dy >= 0 ? src.y + src.height : src.y;
  const endY = dy >= 0 ? tgt.y : tgt.y + tgt.height;
  const midY = Math.round((startY + endY) / 2);
  const points: Point[] =
    Math.abs(src.cx - tgt.cx) < 4
      ? [
          { x: Math.round(src.cx), y: startY },
          { x: Math.round(tgt.cx), y: endY },
        ]
      : [
          { x: Math.round(src.cx), y: startY },
          { x: Math.round(src.cx), y: midY },
          { x: Math.round(tgt.cx), y: midY },
          { x: Math.round(tgt.cx), y: endY },
        ];
  return {
    points,
    labelPoint: { x: Math.round((src.cx + tgt.cx) / 2), y: midY },
  };
}

function findViewsContainingEntity(
  workspace: WorkspaceState,
  entityId: string,
): string[] {
  const ids: string[] = [];
  for (const vid of Object.keys(workspace.views).sort(compareAscii)) {
    if (workspace.views[vid]?.nodes[entityId] !== undefined) {
      ids.push(vid);
    }
  }
  return ids;
}

/**
 * 计算任意基线快照与当前工作区之间的画布级可视化 Diff 叠加层。
 */
export function computeVisualDiffOverlay(
  baseWorkspace: WorkspaceState,
  currentWorkspace: WorkspaceState,
  activeViewId: string,
): VisualDiffOverlay {
  const semanticDiff = computeSemanticDiff(baseWorkspace, currentWorkspace);
  const activeView: ViewDocument | undefined = currentWorkspace.views[activeViewId];
  const baseView: ViewDocument | undefined = baseWorkspace.views[activeViewId];

  const addedEntityIds = new Set(semanticDiff.entities.added.map((e) => e.id));
  const removedEntityIds = new Set(semanticDiff.entities.removed.map((e) => e.id));
  const modifiedEntityMap = new Map(semanticDiff.entities.modified.map((e) => [e.id, e.changes]));

  const addedRelationIds = new Set(semanticDiff.relations.added.map((r) => r.id));
  const modifiedRelationIds = new Set(semanticDiff.relations.modified.map((r) => r.id));
  const relationChangesById = new Map<string, string[]>();
  for (const r of semanticDiff.relations.modified) {
    relationChangesById.set(r.id, r.changes ?? []);
  }

  const nodeStatusById = new Map<string, 'added' | 'modified'>();
  const nodeChangesById = new Map<string, string[]>();

  const activeNodeIds = Object.keys(activeView?.nodes ?? {}).sort(compareAscii);
  const activeNodeSet = new Set(activeNodeIds);

  // 1. 直接标记当前视图中的新增与修改实体
  for (const eid of activeNodeIds) {
    if (addedEntityIds.has(eid)) {
      nodeStatusById.set(eid, 'added');
      nodeChangesById.set(eid, ['新增实体']);
    } else if (modifiedEntityMap.has(eid)) {
      nodeStatusById.set(eid, 'modified');
      nodeChangesById.set(eid, [...(modifiedEntityMap.get(eid) ?? [])]);
    } else if (baseView !== undefined && baseView.nodes[eid] === undefined) {
      // 原模型中已存在、但在本次变更中新投影到该视图的实体
      nodeStatusById.set(eid, 'added');
      nodeChangesById.set(eid, ['新加入当前视图']);
    }
  }

  // 2. 子实体变更向上卷到可见父容器（例如 ER 表改动在 L1 视图上标注对应 Database 为 modified）
  const rollupChildChanges = (
    childId: string,
    childName: string,
    changeTag: string,
    entitiesMap: Record<string, Entity>,
  ): void => {
    if (activeNodeSet.has(childId)) return;
    const ancestors = collectAncestorIdsSafe(childId, entitiesMap);
    for (const ancId of ancestors) {
      if (!activeNodeSet.has(ancId)) continue;
      if (!nodeStatusById.has(ancId)) {
        nodeStatusById.set(ancId, 'modified');
      }
      const list = nodeChangesById.get(ancId) ?? [];
      list.push(`下属实体 ${changeTag}: ${childName} (${childId})`);
      nodeChangesById.set(ancId, list);
      break;
    }
  };

  for (const e of semanticDiff.entities.added) {
    rollupChildChanges(e.id, e.name, '新增', currentWorkspace.model.entities);
  }
  for (const e of semanticDiff.entities.modified) {
    rollupChildChanges(e.id, e.name, '变更', currentWorkspace.model.entities);
  }
  for (const e of semanticDiff.entities.removed) {
    rollupChildChanges(e.id, e.name, '删除', baseWorkspace.model.entities);
  }

  // 3. 计算当前视图中已删除实体的红色虚线残影（保留历史坐标，绝不污染当前模型）
  const removedGhostNodes: RemovedGhostNode[] = [];
  const ghostRectById = new Map<
    string,
    { x: number; y: number; width: number; height: number; cx: number; cy: number }
  >();

  if (baseView !== undefined) {
    for (const eid of Object.keys(baseView.nodes).sort(compareAscii)) {
      if (activeNodeSet.has(eid)) continue;
      const baseNode = baseView.nodes[eid];
      const baseEnt = baseWorkspace.model.entities[eid];
      if (baseNode === undefined || baseEnt === undefined) continue;
      const rect = getNodeCenterRect(baseEnt, baseNode);
      ghostRectById.set(eid, rect);
      removedGhostNodes.push({
        entity: baseEnt,
        node: baseNode,
        width: rect.width,
        height: rect.height,
        reason: removedEntityIds.has(eid) ? 'deleted_from_model' : 'removed_from_view',
      });
    }
  }

  // 4. 计算已删除关系的红色虚线残影边（起止两端在当前视图节点或残影节点中均可定位时渲染）
  const removedGhostEdges: RemovedGhostEdge[] = [];
  const resolveEndpointRect = (eid: string) => {
    const curNode = activeView?.nodes[eid];
    const curEnt = currentWorkspace.model.entities[eid];
    if (curNode !== undefined && curEnt !== undefined) {
      return getNodeCenterRect(curEnt, curNode);
    }
    return ghostRectById.get(eid);
  };

  for (const relDiff of semanticDiff.relations.removed) {
    const baseRel = baseWorkspace.model.relations[relDiff.id];
    if (baseRel === undefined) continue;
    const srcRect = resolveEndpointRect(baseRel.source.entityId);
    const tgtRect = resolveEndpointRect(baseRel.target.entityId);
    if (srcRect === undefined || tgtRect === undefined) continue;

    const { points, labelPoint } = buildGhostOrthogonalPath(srcRect, tgtRect);
    const srcName =
      currentWorkspace.model.entities[baseRel.source.entityId]?.name ??
      baseWorkspace.model.entities[baseRel.source.entityId]?.name ??
      baseRel.source.entityId;
    const tgtName =
      currentWorkspace.model.entities[baseRel.target.entityId]?.name ??
      baseWorkspace.model.entities[baseRel.target.entityId]?.name ??
      baseRel.target.entityId;
    const labelText = [baseRel.protocol ?? baseRel.kind, baseRel.label]
      .filter((x): x is string => x !== undefined && x.trim() !== '')
      .join(' · ');

    removedGhostEdges.push({
      relation: baseRel,
      sourceName: srcName,
      targetName: tgtName,
      points,
      labelPoint,
      labelText: labelText !== '' ? `- ${labelText}` : '- DEL',
    });
  }

  // 5. 统计当前视图中受影响的边数量
  let addedEdgesInView = 0;
  let modifiedEdgesInView = 0;
  for (const relId of addedRelationIds) {
    const rel = currentWorkspace.model.relations[relId];
    if (
      rel !== undefined &&
      activeNodeSet.has(rel.source.entityId) &&
      activeNodeSet.has(rel.target.entityId)
    ) {
      addedEdgesInView += 1;
    }
  }
  for (const relId of modifiedRelationIds) {
    const rel = currentWorkspace.model.relations[relId];
    if (
      rel !== undefined &&
      activeNodeSet.has(rel.source.entityId) &&
      activeNodeSet.has(rel.target.entityId)
    ) {
      modifiedEdgesInView += 1;
    }
  }

  let addedNodesCount = 0;
  let modifiedNodesCount = 0;
  for (const st of nodeStatusById.values()) {
    if (st === 'added') addedNodesCount += 1;
    else modifiedNodesCount += 1;
  }

  // 6. 汇总其他存在语义变更的视图（方便评审者一键跳转）
  const otherViewsWithChanges: VisualDiffViewSummary[] = [];
  for (const vid of Object.keys(currentWorkspace.views).sort(compareAscii)) {
    if (vid === activeViewId) continue;
    const v = currentWorkspace.views[vid];
    if (v === undefined) continue;
    const bv = baseWorkspace.views[vid];
    const vNodes = Object.keys(v.nodes);
    const vNodeSet = new Set(vNodes);
    let addedCount = 0;
    let modifiedCount = 0;
    let removedCount = 0;

    for (const eid of vNodes) {
      if (addedEntityIds.has(eid) || (bv !== undefined && bv.nodes[eid] === undefined)) {
        addedCount += 1;
      } else if (modifiedEntityMap.has(eid)) {
        modifiedCount += 1;
      }
    }
    if (bv !== undefined) {
      for (const eid of Object.keys(bv.nodes)) {
        if (!vNodeSet.has(eid)) removedCount += 1;
      }
    }
    const totalCount = addedCount + modifiedCount + removedCount;
    if (totalCount > 0) {
      otherViewsWithChanges.push({
        viewId: vid,
        viewName: v.name,
        addedCount,
        modifiedCount,
        removedCount,
        totalCount,
      });
    }
  }

  // 7. 构建平铺变更明细清单（供悬浮 Diff 审阅面板展示与点击定位）
  const entries: VisualDiffChangeEntry[] = [];
  for (const e of semanticDiff.entities.added) {
    const viewIds = findViewsContainingEntity(currentWorkspace, e.id);
    entries.push({
      id: e.id,
      targetKind: 'entity',
      status: 'added',
      name: e.name,
      subtitle: `${e.kind}${e.tech.length > 0 ? ` · ${e.tech.join(', ')}` : ''}`,
      changes: ['新增实体'],
      inActiveView: activeNodeSet.has(e.id),
      viewIds,
    });
  }
  for (const e of semanticDiff.entities.modified) {
    const viewIds = findViewsContainingEntity(currentWorkspace, e.id);
    entries.push({
      id: e.id,
      targetKind: 'entity',
      status: 'modified',
      name: e.name,
      subtitle: e.kind,
      changes: e.changes,
      inActiveView: activeNodeSet.has(e.id),
      viewIds,
    });
  }
  for (const e of semanticDiff.entities.removed) {
    const viewIds = findViewsContainingEntity(baseWorkspace, e.id);
    entries.push({
      id: e.id,
      targetKind: 'entity',
      status: 'removed',
      name: e.name,
      subtitle: e.kind,
      changes: ['已从模型删除'],
      inActiveView: baseView?.nodes[e.id] !== undefined,
      viewIds,
    });
  }
  for (const r of semanticDiff.relations.added) {
    entries.push({
      id: r.id,
      targetKind: 'relation',
      status: 'added',
      name: `${r.sourceId} → ${r.targetId}`,
      subtitle: `${r.protocol ?? r.kind}${r.label !== undefined ? ` · ${r.label}` : ''}`,
      changes: ['新增依赖关系'],
      inActiveView: activeNodeSet.has(r.sourceId) && activeNodeSet.has(r.targetId),
      viewIds: [],
    });
  }
  for (const r of semanticDiff.relations.modified) {
    entries.push({
      id: r.id,
      targetKind: 'relation',
      status: 'modified',
      name: `${r.sourceId} → ${r.targetId}`,
      subtitle: `${r.protocol ?? r.kind}${r.label !== undefined ? ` · ${r.label}` : ''}`,
      changes: r.changes ?? ['属性变更'],
      inActiveView: activeNodeSet.has(r.sourceId) && activeNodeSet.has(r.targetId),
      viewIds: [],
    });
  }
  for (const r of semanticDiff.relations.removed) {
    entries.push({
      id: r.id,
      targetKind: 'relation',
      status: 'removed',
      name: `${r.sourceId} → ${r.targetId}`,
      subtitle: `${r.protocol ?? r.kind}${r.label !== undefined ? ` · ${r.label}` : ''}`,
      changes: ['已删除关系'],
      inActiveView: removedGhostEdges.some((g) => g.relation.id === r.id),
      viewIds: [],
    });
  }

  return {
    activeViewId,
    semanticDiff,
    nodeStatusById,
    nodeChangesById,
    addedRelationIds,
    modifiedRelationIds,
    relationChangesById,
    removedGhostNodes,
    removedGhostEdges,
    activeViewCounts: {
      addedNodes: addedNodesCount,
      modifiedNodes: modifiedNodesCount,
      removedNodes: removedGhostNodes.length,
      addedEdges: addedEdgesInView,
      modifiedEdges: modifiedEdgesInView,
      removedEdges: removedGhostEdges.length,
      total:
        addedNodesCount +
        modifiedNodesCount +
        removedGhostNodes.length +
        addedEdgesInView +
        modifiedEdgesInView +
        removedGhostEdges.length,
    },
    otherViewsWithChanges,
    entries,
  };
}

/**
 * 解析渲染边（支持普通边、上卷边与同源折叠边）在 Visual Diff 中的高亮状态。
 */
export function resolveRenderedEdgeDiffStatus(
  edge: RenderedEdge,
  overlay: VisualDiffOverlay | null,
): 'added' | 'modified' | null {
  if (overlay === null) return null;
  let allAdded = edge.underlyingRelationIds.length > 0;
  let anyAdded = false;
  let anyModified = false;

  for (const rid of edge.underlyingRelationIds) {
    if (overlay.addedRelationIds.has(rid)) {
      anyAdded = true;
    } else {
      allAdded = false;
      if (overlay.modifiedRelationIds.has(rid)) {
        anyModified = true;
      }
    }
  }

  if (allAdded && anyAdded) return 'added';
  if (anyAdded || anyModified) return 'modified';
  return null;
}
