import type {
  Cardinality,
  Entity,
  ProjectionFilterOptions,
  ProjectionResult,
  Relation,
  RelationKind,
  RenderedEdge,
  SemanticModel,
  ViewDocument,
} from '../schema/types';

function compareAscii(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function sortedKeys<T>(record: Record<string, T>): string[] {
  return Object.keys(record).sort(compareAscii);
}

/**
 * 带 visited 防环保护的最近可见祖先查找：
 * - 若 entityId 自身在 visibleIds 中，直接返回 entityId
 * - 否则沿 parentId 向上查找，返回首个在 visibleIds 中的祖先
 * - 若遇环路、悬空父级或已达根节点仍不可见，返回 null
 */
export function resolveVisibleAncestor(
  entityId: string,
  visibleIds: ReadonlySet<string>,
  model: SemanticModel,
): string | null {
  const visited = new Set<string>();
  let current: string | undefined = entityId;

  while (current !== undefined) {
    if (visibleIds.has(current)) {
      return current;
    }
    if (visited.has(current)) {
      return null;
    }
    visited.add(current);

    const entity: Entity | undefined = model.entities[current];
    if (entity === undefined || entity.parentId === undefined) {
      return null;
    }
    current = entity.parentId;
  }

  return null;
}

interface CandidateEdge {
  id: string;
  sourceEntityId: string;
  targetEntityId: string;
  sourceMemberId?: string;
  targetMemberId?: string;
  kind: RelationKind;
  isRolledUp: boolean;
  underlyingRelationIds: string[];
  protocols: string[];
  labels: string[];
  cardinality?: Cardinality;
}

function addUnique(list: string[], value: string | undefined): void {
  if (value === undefined || value === '') return;
  if (!list.includes(value)) {
    list.push(value);
  }
}

function buildBadgeText(
  kind: RelationKind,
  protocols: string[],
  labels: string[],
  underlyingCount: number,
  cardinality?: Cardinality,
): string {
  if (kind === 'foreign_key') {
    return cardinality ?? 'FK';
  }
  const primary =
    protocols.length > 0
      ? protocols.join('/')
      : labels.length > 0
        ? (labels[0] ?? kind.toUpperCase())
        : kind.toUpperCase();

  if (underlyingCount > 1) {
    return `${primary} · ${underlyingCount}`;
  }
  return primary;
}

function isEdgeHiddenInView(
  edgeId: string,
  underlyingRelationIds: string[],
  view: ViewDocument,
): boolean {
  const viewEdges = view.edges;
  if (viewEdges === undefined) return false;
  if (viewEdges[edgeId]?.hidden === true) return true;
  if (underlyingRelationIds.length > 0) {
    return underlyingRelationIds.every((relId) => viewEdges[relId]?.hidden === true);
  }
  return false;
}

/**
 * 视图投影流水线（SPEC-v0.3 第 5.1 节）：
 * 1. 过滤出模型中真实存在的可见节点（悬空视图节点软降级跳过）
 * 2. 直接边 + 自动层级上卷边（rollup:${u'}->${v'}:${kind}），丢弃内部自环
 * 3. 通道滤镜（ER 视图保留 foreign_key）
 * 4. 同源多边折叠（非 ER 视图按 (source, target, kind) 归并）
 * 5. Flow Lens 链路步进着色 & N-Hop Ego 邻域 BFS 聚焦着色
 */
export function projectView(
  model: SemanticModel,
  view: ViewDocument,
  options?: ProjectionFilterOptions,
): ProjectionResult {
  // 1. 收集有效可见节点（软跳过悬空节点）
  const rawVisibleNodeIds = sortedKeys(view.nodes).filter(
    (nodeId) => model.entities[nodeId] !== undefined,
  );

  // 1.5. 若开启 Domain 摘要模式：折叠所有位于可见 Domain 内的后代组件，仅保留域级摘要与自动上卷边
  let visibleNodeIds = rawVisibleNodeIds;
  const collapsedDomainCounts: Record<string, number> = {};
  if (options?.domainSummaryMode === true) {
    const visibleDomainIds = new Set<string>(
      rawVisibleNodeIds.filter((id) => model.entities[id]?.kind === 'domain'),
    );
    if (visibleDomainIds.size > 0) {
      const kept: string[] = [];
      for (const nodeId of rawVisibleNodeIds) {
        if (visibleDomainIds.has(nodeId)) {
          kept.push(nodeId);
          continue;
        }
        // 沿 parentId 向上查找最近可见 Domain 祖先（严格带 visited 防环保护）
        const visited = new Set<string>([nodeId]);
        let curr: string | undefined = model.entities[nodeId]?.parentId;
        let collapsedInto: string | null = null;
        while (curr !== undefined) {
          if (visibleDomainIds.has(curr)) {
            collapsedInto = curr;
            break;
          }
          if (visited.has(curr)) break;
          visited.add(curr);
          curr = model.entities[curr]?.parentId;
        }
        if (collapsedInto !== null) {
          collapsedDomainCounts[collapsedInto] =
            (collapsedDomainCounts[collapsedInto] ?? 0) + 1;
        } else {
          kept.push(nodeId);
        }
      }
      visibleNodeIds = kept;
    }
  }

  const visibleSet = new Set<string>(visibleNodeIds);

  const autoRollup = view.autoRollupEdges !== false;
  const directCandidates: CandidateEdge[] = [];
  const rollupBuckets = new Map<string, CandidateEdge>();
  let rawVisibleRelationCount = 0;

  // 2. 直接边 & 上卷边
  for (const relId of sortedKeys(model.relations)) {
    const rel: Relation | undefined = model.relations[relId];
    if (rel === undefined) continue;
    if (
      model.entities[rel.source.entityId] === undefined ||
      model.entities[rel.target.entityId] === undefined
    ) {
      continue;
    }

    const uDirect = visibleSet.has(rel.source.entityId);
    const vDirect = visibleSet.has(rel.target.entityId);

    if (uDirect && vDirect) {
      rawVisibleRelationCount += 1;
      const candidate: CandidateEdge = {
        id: rel.id,
        sourceEntityId: rel.source.entityId,
        targetEntityId: rel.target.entityId,
        kind: rel.kind,
        isRolledUp: false,
        underlyingRelationIds: [rel.id],
        protocols: rel.protocol !== undefined && rel.protocol !== '' ? [rel.protocol] : [],
        labels: rel.label !== undefined && rel.label !== '' ? [rel.label] : [],
      };
      if (rel.source.memberId !== undefined) {
        candidate.sourceMemberId = rel.source.memberId;
      }
      if (rel.target.memberId !== undefined) {
        candidate.targetMemberId = rel.target.memberId;
      }
      if (rel.cardinality !== undefined) {
        candidate.cardinality = rel.cardinality;
      }
      directCandidates.push(candidate);
      continue;
    }

    if (!autoRollup) {
      continue;
    }

    const uPrime = resolveVisibleAncestor(rel.source.entityId, visibleSet, model);
    const vPrime = resolveVisibleAncestor(rel.target.entityId, visibleSet, model);
    if (uPrime === null || vPrime === null) {
      continue;
    }
    // 内部自环消除
    if (uPrime === vPrime) {
      continue;
    }

    rawVisibleRelationCount += 1;
    const rollupKey = `rollup:${uPrime}->${vPrime}:${rel.kind}`;
    const existing = rollupBuckets.get(rollupKey);
    if (existing === undefined) {
      const bucket: CandidateEdge = {
        id: rollupKey,
        sourceEntityId: uPrime,
        targetEntityId: vPrime,
        kind: rel.kind,
        isRolledUp: true,
        underlyingRelationIds: [rel.id],
        protocols: rel.protocol !== undefined && rel.protocol !== '' ? [rel.protocol] : [],
        labels: rel.label !== undefined && rel.label !== '' ? [rel.label] : [],
      };
      if (rel.cardinality !== undefined) {
        bucket.cardinality = rel.cardinality;
      }
      rollupBuckets.set(rollupKey, bucket);
    } else {
      existing.underlyingRelationIds.push(rel.id);
      addUnique(existing.protocols, rel.protocol);
      addUnique(existing.labels, rel.label);
    }
  }

  for (const bucket of rollupBuckets.values()) {
    bucket.underlyingRelationIds.sort(compareAscii);
    bucket.protocols.sort(compareAscii);
  }

  let candidates: CandidateEdge[] = [
    ...directCandidates,
    ...Array.from(rollupBuckets.values()),
  ];

  // 3. 通道滤镜（ER 视图保留 foreign_key）
  if (options?.enabledChannels !== undefined) {
    const allowedChannels = new Set<RelationKind>(options.enabledChannels);
    candidates = candidates.filter((edge) => {
      if (view.kind === 'er' && edge.kind === 'foreign_key') {
        return true;
      }
      return allowedChannels.has(edge.kind);
    });
  }

  // 4. 同源多边折叠（非 ER 视图）
  const shouldConsolidate =
    (options?.consolidateEdgesOverride ?? view.consolidateEdges !== false) &&
    view.kind !== 'er';

  let renderedEdges: RenderedEdge[] = [];

  if (shouldConsolidate) {
    const groups = new Map<string, CandidateEdge[]>();
    for (const candidate of candidates) {
      const groupKey = `${candidate.sourceEntityId}->${candidate.targetEntityId}:${candidate.kind}`;
      const list = groups.get(groupKey);
      if (list === undefined) {
        groups.set(groupKey, [candidate]);
      } else {
        list.push(candidate);
      }
    }

    for (const [groupKey, group] of groups.entries()) {
      if (group.length === 1) {
        const single = group[0];
        if (single === undefined) continue;
        const hidden = isEdgeHiddenInView(single.id, single.underlyingRelationIds, view);
        const edge: RenderedEdge = {
          id: single.id,
          sourceEntityId: single.sourceEntityId,
          targetEntityId: single.targetEntityId,
          kind: single.kind,
          isRolledUp: single.isRolledUp,
          isConsolidated: false,
          underlyingRelationIds: [...single.underlyingRelationIds].sort(compareAscii),
          protocols: [...single.protocols].sort(compareAscii),
          badgeText: buildBadgeText(
            single.kind,
            single.protocols,
            single.labels,
            single.underlyingRelationIds.length,
            single.cardinality,
          ),
          hidden,
          dimmed: false,
          highlighted: false,
          flowStepOrders: [],
        };
        if (single.sourceMemberId !== undefined) edge.sourceMemberId = single.sourceMemberId;
        if (single.targetMemberId !== undefined) edge.targetMemberId = single.targetMemberId;
        if (single.cardinality !== undefined) edge.cardinality = single.cardinality;
        renderedEdges.push(edge);
        continue;
      }

      const first = group[0];
      if (first === undefined) continue;
      const underlyingSet = new Set<string>();
      const protocols: string[] = [];
      const labels: string[] = [];
      let anyRolledUp = false;
      let cardinality: Cardinality | undefined;

      for (const item of group) {
        if (item.isRolledUp) anyRolledUp = true;
        for (const relId of item.underlyingRelationIds) {
          underlyingSet.add(relId);
        }
        for (const proto of item.protocols) {
          addUnique(protocols, proto);
        }
        for (const lbl of item.labels) {
          addUnique(labels, lbl);
        }
        if (cardinality === undefined && item.cardinality !== undefined) {
          cardinality = item.cardinality;
        }
      }

      const underlyingRelationIds = Array.from(underlyingSet).sort(compareAscii);
      protocols.sort(compareAscii);
      const id = `consolidated:${groupKey}`;
      const hidden = isEdgeHiddenInView(id, underlyingRelationIds, view);

      const edge: RenderedEdge = {
        id,
        sourceEntityId: first.sourceEntityId,
        targetEntityId: first.targetEntityId,
        kind: first.kind,
        isRolledUp: anyRolledUp,
        isConsolidated: true,
        underlyingRelationIds,
        protocols,
        badgeText: buildBadgeText(
          first.kind,
          protocols,
          labels,
          underlyingRelationIds.length,
          cardinality,
        ),
        hidden,
        dimmed: false,
        highlighted: false,
        flowStepOrders: [],
      };
      if (cardinality !== undefined) edge.cardinality = cardinality;
      renderedEdges.push(edge);
    }
  } else {
    renderedEdges = candidates.map((item) => {
      const underlyingRelationIds = [...item.underlyingRelationIds].sort(compareAscii);
      const protocols = [...item.protocols].sort(compareAscii);
      const hidden = isEdgeHiddenInView(item.id, underlyingRelationIds, view);
      const edge: RenderedEdge = {
        id: item.id,
        sourceEntityId: item.sourceEntityId,
        targetEntityId: item.targetEntityId,
        kind: item.kind,
        isRolledUp: item.isRolledUp,
        isConsolidated: false,
        underlyingRelationIds,
        protocols,
        badgeText: buildBadgeText(
          item.kind,
          protocols,
          item.labels,
          underlyingRelationIds.length,
          item.cardinality,
        ),
        hidden,
        dimmed: false,
        highlighted: false,
        flowStepOrders: [],
      };
      if (item.sourceMemberId !== undefined) edge.sourceMemberId = item.sourceMemberId;
      if (item.targetMemberId !== undefined) edge.targetMemberId = item.targetMemberId;
      if (item.cardinality !== undefined) edge.cardinality = item.cardinality;
      return edge;
    });
  }

  renderedEdges.sort((a, b) => compareAscii(a.id, b.id));

  // 5. Flow Lens & Ego Focus 着色
  const dimmedNodeIds = new Set<string>();
  const highlightedNodeIds = new Set<string>();

  const activeFlow =
    options?.activeFlowId !== undefined ? model.flows[options.activeFlowId] : undefined;

  if (activeFlow !== undefined) {
    const relToOrders = new Map<string, Set<number>>();
    for (const step of activeFlow.steps) {
      let set = relToOrders.get(step.relationId);
      if (set === undefined) {
        set = new Set<number>();
        relToOrders.set(step.relationId, set);
      }
      set.add(step.order);
    }

    const activeStepOrder = options?.activeFlowStepOrder;

    for (const edge of renderedEdges) {
      const matchedOrders = new Set<number>();
      for (const relId of edge.underlyingRelationIds) {
        const orders = relToOrders.get(relId);
        if (orders !== undefined) {
          for (const ord of orders) {
            matchedOrders.add(ord);
          }
        }
      }

      const sortedOrders = Array.from(matchedOrders).sort((a, b) => a - b);
      edge.flowStepOrders = sortedOrders;

      const isHit =
        sortedOrders.length > 0 &&
        (activeStepOrder === undefined || matchedOrders.has(activeStepOrder));

      if (isHit && !edge.hidden) {
        edge.highlighted = true;
        edge.dimmed = false;
        highlightedNodeIds.add(edge.sourceEntityId);
        highlightedNodeIds.add(edge.targetEntityId);
      } else {
        edge.highlighted = false;
        edge.dimmed = true;
      }
    }

    for (const nodeId of visibleNodeIds) {
      if (!highlightedNodeIds.has(nodeId)) {
        dimmedNodeIds.add(nodeId);
      }
    }
  } else if (options?.egoFocus !== undefined) {
    const { entityId: focusId, hops } = options.egoFocus;
    if (visibleSet.has(focusId)) {
      const adjacency = new Map<string, Set<string>>();
      for (const nodeId of visibleNodeIds) {
        adjacency.set(nodeId, new Set<string>());
      }
      for (const edge of renderedEdges) {
        if (edge.hidden) continue;
        adjacency.get(edge.sourceEntityId)?.add(edge.targetEntityId);
        adjacency.get(edge.targetEntityId)?.add(edge.sourceEntityId);
      }

      // BFS 计算 N-Hop 距离
      const distMap = new Map<string, number>();
      distMap.set(focusId, 0);
      const queue: string[] = [focusId];
      let head = 0;

      while (head < queue.length) {
        const current = queue[head];
        head += 1;
        if (current === undefined) break;
        const currentDist = distMap.get(current) ?? 0;
        if (currentDist >= hops) continue;

        const neighbors = adjacency.get(current);
        if (neighbors === undefined) continue;
        for (const next of neighbors) {
          if (!distMap.has(next)) {
            distMap.set(next, currentDist + 1);
            queue.push(next);
          }
        }
      }

      for (const nodeId of visibleNodeIds) {
        if (distMap.has(nodeId)) {
          highlightedNodeIds.add(nodeId);
        } else {
          dimmedNodeIds.add(nodeId);
        }
      }

      for (const edge of renderedEdges) {
        const dSrc = distMap.get(edge.sourceEntityId);
        const dTgt = distMap.get(edge.targetEntityId);
        const inNeighborhood =
          !edge.hidden &&
          dSrc !== undefined &&
          dTgt !== undefined &&
          (dSrc < hops || dTgt < hops);

        if (inNeighborhood) {
          edge.highlighted = true;
          edge.dimmed = false;
        } else {
          edge.highlighted = false;
          edge.dimmed = true;
        }
      }
    }
  }

  const result: ProjectionResult = {
    visibleNodeIds,
    rawVisibleRelationCount,
    edges: renderedEdges,
    dimmedNodeIds,
    highlightedNodeIds,
  };
  if (Object.keys(collapsedDomainCounts).length > 0) {
    result.collapsedDomainCounts = collapsedDomainCounts;
  }
  return result;
}
