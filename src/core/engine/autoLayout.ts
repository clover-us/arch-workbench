// ============================================================================
// Arch Workbench Deterministic Layered Auto-Layout Engine (v0.9)
// Pure TypeScript — ZERO third-party layout libraries (no dagre/elkjs),
// ZERO React, Zustand, DOM, or Node.js dependencies.
// Computes collision-free layered coordinates using exact measureCardBounds().
// ============================================================================

import type {
  Entity,
  EntityKind,
  LodLevel,
  NodeProjection,
  Rect,
  SemanticModel,
  ViewDocument,
} from '../schema/types';
import { lintViewCanvas } from './canvasLint';
import { projectView } from './projection';
import { measureCardBounds, resolveEffectiveLod } from './utils/cardMetrics';
import { canPlaceEntityInView } from './viewRules';

export type LayoutDirection = 'LR' | 'TB';
export type SmartLayoutDirection = LayoutDirection | 'auto';

export interface AutoLayoutOptions {
  /** 主流向：LR（左→右，默认架构图）或 TB（上→下） */
  direction?: LayoutDirection;
  /** 排版目标 LOD（用于按真实卡片宽高计算防碰撞间距，默认 standard） */
  lod?: LodLevel;
  /** 层与层之间主轴间距（像素，默认 120，确保 A* 正交通道充裕） */
  layerGap?: number;
  /** 同层相邻卡片次轴间距（像素，默认 56） */
  nodeGap?: number;
  /** 画布起始偏移（像素，默认 80） */
  originX?: number;
  originY?: number;
  /** 网格对齐步长（默认 20） */
  gridSize?: number;
  /** 若为 true，自动把 model 中适合当前视图类型但尚未入图的实体补入视图 */
  populateMissing?: boolean;
  /** 若为 true，保留已有 pinned: true 节点原坐标，仅排布未锁定节点并避开锁定卡片 */
  keepPinned?: boolean;
  /** 若为 true（默认），重排后清空已失效的手工边拐点 waypoints 以便 A* 重新避障 */
  resetWaypoints?: boolean;
}

export interface AutoLayoutResult {
  view: ViewDocument;
  movedCount: number;
  addedCount: number;
  layerCount: number;
  direction: LayoutDirection;
  lod: LodLevel;
}

function compareAscii(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function snapToGrid(value: number, gridSize: number): number {
  if (gridSize <= 1) return Math.round(value);
  return Math.round(value / gridSize) * gridSize;
}

function isEntityEligibleForView(
  model: SemanticModel,
  view: ViewDocument,
  entity: Entity,
): boolean {
  return canPlaceEntityInView(model, view, entity.kind, entity).allowed;
}

function rolePriorityRank(kind: EntityKind): number {
  switch (kind) {
    case 'external':
      return 0;
    case 'gateway':
      return 0;
    case 'service':
      return 1;
    case 'component':
      return 2;
    case 'queue':
      return 2;
    case 'cache':
      return 3;
    case 'database':
      return 3;
    case 'table':
      return 1;
    case 'cache_key':
      return 2;
    case 'event_schema':
      return 2;
    case 'domain':
      return 0;
  }
}

function rectsCollide(a: Rect, b: Rect, pad: number): boolean {
  return (
    a.x < b.x + b.width + pad &&
    a.x + a.width + pad > b.x &&
    a.y < b.y + b.height + pad &&
    a.y + a.height + pad > b.y
  );
}

/**
 * 计算单视图的确定性分层拓扑自动排版：
 * 1. 基于真实卡片包围盒 measureCardBounds() 排布，杜绝卡片重叠与长名挤压；
 * 2. 结合语义层级（gateway/external -> service -> component/queue -> db/cache）与 Kahn 最长路径分层；
 * 3. 层内按 barycenter 交叉最小化 + 同 parentId 聚类 + ASCII ID 稳定破平；
 * 4. 严格遵守 Model/View 物理隔离：仅返回新 ViewDocument，绝不修改 SemanticModel。
 */
export function computeAutoLayout(
  model: SemanticModel,
  view: ViewDocument,
  options: AutoLayoutOptions = {},
): AutoLayoutResult {
  const direction: LayoutDirection = options.direction ?? 'LR';
  const lod: LodLevel = options.lod ?? (view.kind === 'er' ? 'detail' : 'standard');
  const layerGap = Math.max(40, options.layerGap ?? 160);
  const nodeGap = Math.max(24, options.nodeGap ?? 64);
  const originX = options.originX ?? 80;
  const originY = options.originY ?? 80;
  const gridSize = Math.max(1, options.gridSize ?? 20);
  const populateMissing = options.populateMissing === true;
  const keepPinned = options.keepPinned === true;
  const resetWaypoints = options.resetWaypoints !== false;

  // 1. 收集待排版节点集合（过滤掉已不存在于 model 的悬空节点）
  const nextNodes: Record<string, NodeProjection> = {};
  for (const [nid, np] of Object.entries(view.nodes)) {
    nextNodes[nid] = { ...np };
  }

  let addedCount = 0;
  if (populateMissing) {
    const candidateIds = Object.keys(model.entities).sort(compareAscii);
    for (const eid of candidateIds) {
      const ent = model.entities[eid];
      if (ent === undefined || ent.kind === 'domain') continue;
      if (!isEntityEligibleForView(model, view, ent)) continue;
      if (nextNodes[eid] === undefined) {
        nextNodes[eid] = { x: originX, y: originY };
        addedCount += 1;
      }
    }
  }

  const validIds = Object.keys(nextNodes)
    .filter((id) => model.entities[id] !== undefined)
    .sort(compareAscii);

  const domainIds = validIds.filter((id) => model.entities[id]?.kind === 'domain');
  const contentIds = validIds.filter((id) => model.entities[id]?.kind !== 'domain');

  if (contentIds.length === 0 && domainIds.length === 0) {
    return {
      view: { ...view, nodes: nextNodes },
      movedCount: 0,
      addedCount,
      layerCount: 0,
      direction,
      lod,
    };
  }

  const targetIds = contentIds.length > 0 ? contentIds : domainIds;
  const targetSet = new Set<string>(targetIds);

  // 2. 构建有向邻接表（复用 projectView 投影边，自动兼容上卷边与外键边）
  const tempView: ViewDocument = { ...view, nodes: nextNodes };
  const projected = projectView(model, tempView);

  const outEdges = new Map<string, Set<string>>();
  const inEdges = new Map<string, Set<string>>();
  for (const id of targetIds) {
    outEdges.set(id, new Set());
    inEdges.set(id, new Set());
  }

  for (const edge of projected.edges) {
    if (edge.hidden) continue;
    const s = edge.sourceEntityId;
    const t = edge.targetEntityId;
    if (s === t || !targetSet.has(s) || !targetSet.has(t)) continue;
    // ER 视图下外键（子表 -> 父表）反向排列，让核心父表居左、明细子表居右
    if (view.kind === 'er' && edge.kind === 'foreign_key') {
      outEdges.get(t)?.add(s);
      inEdges.get(s)?.add(t);
    } else {
      outEdges.get(s)?.add(t);
      inEdges.get(t)?.add(s);
    }
  }

  // 3. 最长路径分层（Kahn 拓扑 + 破环保护 visited）
  const inDegree = new Map<string, number>();
  for (const id of targetIds) {
    inDegree.set(id, inEdges.get(id)?.size ?? 0);
  }

  const layerOf = new Map<string, number>();
  const processed = new Set<string>();
  const queue: string[] = targetIds
    .filter((id) => (inDegree.get(id) ?? 0) === 0)
    .sort((a, b) => {
      const ea = model.entities[a];
      const eb = model.entities[b];
      const ra = ea !== undefined ? rolePriorityRank(ea.kind) : 1;
      const rb = eb !== undefined ? rolePriorityRank(eb.kind) : 1;
      return ra - rb || compareAscii(a, b);
    });

  for (const id of queue) {
    const ent = model.entities[id];
    // 孤立无边节点按角色自然落层，避免全挤在第 0 层
    const hasOut = (outEdges.get(id)?.size ?? 0) > 0;
    const initialLayer =
      !hasOut && ent !== undefined && view.kind !== 'er'
        ? Math.min(2, rolePriorityRank(ent.kind))
        : 0;
    layerOf.set(id, initialLayer);
  }

  let queueHead = 0;
  const processQueue = (): void => {
    while (queueHead < queue.length) {
      const u = queue[queueHead];
      queueHead += 1;
      if (u === undefined || processed.has(u)) continue;
      processed.add(u);
      const uLayer = layerOf.get(u) ?? 0;
      const neighbors = Array.from(outEdges.get(u) ?? []).sort(compareAscii);
      for (const v of neighbors) {
        if (processed.has(v)) continue;
        const prevLayer = layerOf.get(v) ?? 0;
        if (uLayer + 1 > prevLayer) {
          layerOf.set(v, uLayer + 1);
        }
        const nextDeg = (inDegree.get(v) ?? 1) - 1;
        inDegree.set(v, nextDeg);
        if (nextDeg <= 0) {
          queue.push(v);
        }
      }
    }
  };

  processQueue();

  // 若图含环，按最小剩余入度 + 角色顺序确定性破环分配层号
  while (processed.size < targetIds.length) {
    const remaining = targetIds
      .filter((id) => !processed.has(id))
      .sort((a, b) => {
        const da = inDegree.get(a) ?? 0;
        const db = inDegree.get(b) ?? 0;
        if (da !== db) return da - db;
        const ra = rolePriorityRank(model.entities[a]?.kind ?? 'service');
        const rb = rolePriorityRank(model.entities[b]?.kind ?? 'service');
        return ra - rb || compareAscii(a, b);
      });
    const seed = remaining[0];
    if (seed === undefined) break;
    if (!layerOf.has(seed)) {
      layerOf.set(seed, 0);
    }
    queue.push(seed);
    processQueue();
  }

  // 数据存储终端沉底对齐（architecture 视图下无出边的 database/cache 归到最末层，构图更规整）
  if (view.kind !== 'er') {
    let maxNonSinkLayer = 0;
    for (const id of targetIds) {
      const ent = model.entities[id];
      const isDataSink =
        ent !== undefined &&
        (ent.kind === 'database' || ent.kind === 'cache') &&
        (outEdges.get(id)?.size ?? 0) === 0;
      if (!isDataSink) {
        maxNonSinkLayer = Math.max(maxNonSinkLayer, layerOf.get(id) ?? 0);
      }
    }
    for (const id of targetIds) {
      const ent = model.entities[id];
      const isDataSink =
        ent !== undefined &&
        (ent.kind === 'database' || ent.kind === 'cache') &&
        (outEdges.get(id)?.size ?? 0) === 0;
      if (isDataSink && (inEdges.get(id)?.size ?? 0) > 0) {
        layerOf.set(id, Math.max(layerOf.get(id) ?? 0, maxNonSinkLayer + 1));
      }
    }
  }

  // 压缩空层索引为连续 0..L-1
  const distinctLayers = Array.from(new Set(layerOf.values())).sort((a, b) => a - b);
  const compactIndex = new Map<number, number>();
  distinctLayers.forEach((rawLayer, idx) => compactIndex.set(rawLayer, idx));

  const layers: string[][] = distinctLayers.map(() => []);
  for (const id of targetIds) {
    const idx = compactIndex.get(layerOf.get(id) ?? 0) ?? 0;
    layers[idx]?.push(id);
  }

  // 初始层内排序：按 parentId 聚类 + kind + ASCII ID
  for (const layer of layers) {
    layer.sort((a, b) => {
      const pa = model.entities[a]?.parentId ?? '';
      const pb = model.entities[b]?.parentId ?? '';
      if (pa !== pb) return compareAscii(pa, pb);
      const ka = rolePriorityRank(model.entities[a]?.kind ?? 'service');
      const kb = rolePriorityRank(model.entities[b]?.kind ?? 'service');
      return ka - kb || compareAscii(a, b);
    });
  }

  // 4. Barycenter 跨层交叉最小化（正向 + 反向 2 轮共 4 趟）
  const reorderLayerByNeighbors = (
    layerIdx: number,
    neighborMap: Map<string, Set<string>>,
    refOrder: Map<string, number>,
  ): void => {
    const layer = layers[layerIdx];
    if (layer === undefined || layer.length <= 1) return;
    const score = new Map<string, number>();
    layer.forEach((id, currentPos) => {
      const nbrs = neighborMap.get(id);
      if (nbrs === undefined || nbrs.size === 0) {
        score.set(id, currentPos);
        return;
      }
      let sum = 0;
      let cnt = 0;
      for (const n of nbrs) {
        const pos = refOrder.get(n);
        if (pos !== undefined) {
          sum += pos;
          cnt += 1;
        }
      }
      score.set(id, cnt > 0 ? sum / cnt : currentPos);
    });
    layer.sort((a, b) => {
      const sa = score.get(a) ?? 0;
      const sb = score.get(b) ?? 0;
      if (Math.abs(sa - sb) > 1e-4) return sa - sb;
      const pa = model.entities[a]?.parentId ?? '';
      const pb = model.entities[b]?.parentId ?? '';
      if (pa !== pb) return compareAscii(pa, pb);
      return compareAscii(a, b);
    });
  };

  for (let pass = 0; pass < 2; pass += 1) {
    for (let l = 1; l < layers.length; l += 1) {
      const prev = layers[l - 1] ?? [];
      const ref = new Map<string, number>();
      prev.forEach((id, idx) => ref.set(id, idx));
      reorderLayerByNeighbors(l, inEdges, ref);
    }
    for (let l = layers.length - 2; l >= 0; l -= 1) {
      const next = layers[l + 1] ?? [];
      const ref = new Map<string, number>();
      next.forEach((id, idx) => ref.set(id, idx));
      reorderLayerByNeighbors(l, outEdges, ref);
    }
  }

  // 5. 计算真实卡片尺寸并按方向落位（确保零重叠 + 网格对齐）
  const sizeById = new Map<string, { width: number; height: number }>();
  for (const id of targetIds) {
    const ent = model.entities[id];
    const np = nextNodes[id];
    if (ent === undefined || np === undefined) continue;
    const effLod = resolveEffectiveLod(lod, np.lodOverride);
    const measured = measureCardBounds(ent, 0, 0, effLod, np.collapsed ?? false);
    sizeById.set(id, {
      width: np.width ?? measured.width,
      height: np.height ?? measured.height,
    });
  }

  // 记录已锁定节点包围盒（若 keepPinned = true）
  const pinnedRects: Rect[] = [];
  if (keepPinned) {
    for (const id of targetIds) {
      const np = nextNodes[id];
      const sz = sizeById.get(id);
      if (np?.pinned === true && sz !== undefined) {
        pinnedRects.push({ x: np.x, y: np.y, width: sz.width, height: sz.height });
      }
    }
  }

  const placedRects: Rect[] = [...pinnedRects];
  let movedCount = 0;

  if (direction === 'LR') {
    const layerWidths = layers.map((layer) => {
      let maxW = 180;
      for (const id of layer) {
        const w = sizeById.get(id)?.width ?? 224;
        if (w > maxW) maxW = w;
      }
      return maxW;
    });
    const layerHeights = layers.map((layer) => {
      let totalH = 0;
      layer.forEach((id, idx) => {
        totalH += sizeById.get(id)?.height ?? 84;
        if (idx > 0) totalH += nodeGap;
      });
      return totalH;
    });
    const maxTotalHeight = Math.max(0, ...layerHeights);

    let cursorX = originX;
    for (let l = 0; l < layers.length; l += 1) {
      const layer = layers[l] ?? [];
      const colWidth = layerWidths[l] ?? 224;
      const colHeight = layerHeights[l] ?? 0;
      let cursorY = originY + Math.max(0, (maxTotalHeight - colHeight) / 2);

      for (const id of layer) {
        const np = nextNodes[id];
        const sz = sizeById.get(id);
        if (np === undefined || sz === undefined) continue;
        if (keepPinned && np.pinned === true) {
          cursorY += sz.height + nodeGap;
          continue;
        }

        let x = snapToGrid(cursorX + (colWidth - sz.width) / 2, gridSize);
        let y = snapToGrid(cursorY, gridSize);
        let guard = 0;
        while (
          placedRects.some((r) => rectsCollide({ x, y, width: sz.width, height: sz.height }, r, 24)) &&
          guard < 60
        ) {
          y = snapToGrid(y + sz.height + nodeGap, gridSize);
          guard += 1;
        }

        if (np.x !== x || np.y !== y) {
          movedCount += 1;
          nextNodes[id] = { ...np, x, y };
        }
        placedRects.push({ x, y, width: sz.width, height: sz.height });
        cursorY = y + sz.height + nodeGap;
      }

      cursorX = snapToGrid(cursorX + colWidth + layerGap, gridSize);
    }
  } else {
    // TB（上→下分层）
    const layerHeights = layers.map((layer) => {
      let maxH = 84;
      for (const id of layer) {
        const h = sizeById.get(id)?.height ?? 84;
        if (h > maxH) maxH = h;
      }
      return maxH;
    });
    const layerWidths = layers.map((layer) => {
      let totalW = 0;
      layer.forEach((id, idx) => {
        totalW += sizeById.get(id)?.width ?? 224;
        if (idx > 0) totalW += nodeGap;
      });
      return totalW;
    });
    const maxTotalWidth = Math.max(0, ...layerWidths);

    let cursorY = originY;
    for (let l = 0; l < layers.length; l += 1) {
      const layer = layers[l] ?? [];
      const rowHeight = layerHeights[l] ?? 84;
      const rowWidth = layerWidths[l] ?? 0;
      let cursorX = originX + Math.max(0, (maxTotalWidth - rowWidth) / 2);

      for (const id of layer) {
        const np = nextNodes[id];
        const sz = sizeById.get(id);
        if (np === undefined || sz === undefined) continue;
        if (keepPinned && np.pinned === true) {
          cursorX += sz.width + nodeGap;
          continue;
        }

        let x = snapToGrid(cursorX, gridSize);
        let y = snapToGrid(cursorY + (rowHeight - sz.height) / 2, gridSize);
        let guard = 0;
        while (
          placedRects.some((r) => rectsCollide({ x, y, width: sz.width, height: sz.height }, r, 24)) &&
          guard < 60
        ) {
          x = snapToGrid(x + sz.width + nodeGap, gridSize);
          guard += 1;
        }

        if (np.x !== x || np.y !== y) {
          movedCount += 1;
          nextNodes[id] = { ...np, x, y };
        }
        placedRects.push({ x, y, width: sz.width, height: sz.height });
        cursorX = x + sz.width + nodeGap;
      }

      cursorY = snapToGrid(cursorY + rowHeight + layerGap, gridSize);
    }
  }

  // 6. 若视图中也放置了 Domain 实体节点，将其对齐到子孙节点外框左上角上方（避免盖住子卡片）
  if (contentIds.length > 0 && domainIds.length > 0) {
    for (const domId of domainIds) {
      const np = nextNodes[domId];
      if (np === undefined || (keepPinned && np.pinned === true)) continue;
      let minX = Number.POSITIVE_INFINITY;
      let minY = Number.POSITIVE_INFINITY;
      for (const cid of contentIds) {
        let cur: string | undefined = model.entities[cid]?.parentId;
        const visited = new Set<string>([cid]);
        let underDom = false;
        while (cur !== undefined && !visited.has(cur)) {
          visited.add(cur);
          if (cur === domId) {
            underDom = true;
            break;
          }
          cur = model.entities[cur]?.parentId;
        }
        if (underDom) {
          const cnp = nextNodes[cid];
          if (cnp !== undefined) {
            if (cnp.x < minX) minX = cnp.x;
            if (cnp.y < minY) minY = cnp.y;
          }
        }
      }
      if (Number.isFinite(minX) && Number.isFinite(minY)) {
        const nextX = snapToGrid(minX, gridSize);
        const nextY = snapToGrid(Math.max(20, minY - 110), gridSize);
        if (np.x !== nextX || np.y !== nextY) {
          movedCount += 1;
          nextNodes[domId] = { ...np, x: nextX, y: nextY };
        }
      }
    }
  }

  // 7. 若视图存在 VisualGroup，按重排前归属该分组框的节点自动贴合调整分组外框，避免框与卡片脱节
  let nextVisualGroups = view.visualGroups;
  if (view.visualGroups !== undefined && view.visualGroups.length > 0) {
    const padX = 32;
    const padTop = 38;
    const padBottom = 30;
    nextVisualGroups = view.visualGroups.map((group) => {
      const memberIds: string[] = [];
      for (const [nid, origNode] of Object.entries(view.nodes)) {
        const ent = model.entities[nid];
        const b =
          ent !== undefined
            ? measureCardBounds(
                ent,
                origNode.x,
                origNode.y,
                resolveEffectiveLod(lod, origNode.lodOverride),
                origNode.collapsed === true,
              )
            : { x: origNode.x, y: origNode.y, width: origNode.width ?? 230, height: origNode.height ?? 100 };
        const cx = origNode.x + (origNode.width ?? b.width) / 2;
        const cy = origNode.y + (origNode.height ?? b.height) / 2;
        if (
          cx >= group.x &&
          cx <= group.x + group.width &&
          cy >= group.y &&
          cy <= group.y + group.height
        ) {
          memberIds.push(nid);
        }
      }
      if (memberIds.length === 0) return structuredClone(group);

      let minX = Number.POSITIVE_INFINITY;
      let minY = Number.POSITIVE_INFINITY;
      let maxX = Number.NEGATIVE_INFINITY;
      let maxY = Number.NEGATIVE_INFINITY;
      for (const mid of memberIds) {
        const np = nextNodes[mid];
        if (np === undefined) continue;
        const ent = model.entities[mid];
        const b =
          ent !== undefined
            ? measureCardBounds(
                ent,
                np.x,
                np.y,
                resolveEffectiveLod(lod, np.lodOverride),
                np.collapsed === true,
              )
            : { x: np.x, y: np.y, width: np.width ?? 230, height: np.height ?? 100 };
        const w = np.width ?? b.width;
        const h = np.height ?? b.height;
        if (np.x < minX) minX = np.x;
        if (np.y < minY) minY = np.y;
        if (np.x + w > maxX) maxX = np.x + w;
        if (np.y + h > maxY) maxY = np.y + h;
      }
      if (!Number.isFinite(minX)) return structuredClone(group);

      return {
        ...structuredClone(group),
        x: Math.round(minX - padX),
        y: Math.round(minY - padTop),
        width: Math.max(160, Math.round(maxX - minX + padX * 2)),
        height: Math.max(110, Math.round(maxY - minY + padTop + padBottom)),
      };
    });
  }

  // 8. 清理重排后失效的手工边拐点（保留 hidden / sourceAnchor / targetAnchor / labelRatio）
  let nextEdges = view.edges;
  if (resetWaypoints && view.edges !== undefined) {
    const cleaned: NonNullable<ViewDocument['edges']> = {};
    for (const [edgeKey, ep] of Object.entries(view.edges)) {
      const copy = { ...ep };
      delete copy.waypoints;
      if (Object.keys(copy).length > 0) {
        cleaned[edgeKey] = copy;
      }
    }
    nextEdges = Object.keys(cleaned).length > 0 ? cleaned : undefined;
  }

  const nextView: ViewDocument = {
    ...view,
    nodes: nextNodes,
  };
  if (nextVisualGroups !== undefined) {
    nextView.visualGroups = nextVisualGroups;
  }
  if (nextEdges !== undefined) {
    nextView.edges = nextEdges;
  } else {
    delete nextView.edges;
  }

  return {
    view: nextView,
    movedCount,
    addedCount,
    layerCount: layers.length,
    direction,
    lod,
  };
}

function scoreLayoutCandidate(
  model: SemanticModel,
  candidate: AutoLayoutResult,
): number {
  const lint = lintViewCanvas(model, candidate.view, { lod: candidate.lod });
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  for (const [nid, np] of Object.entries(candidate.view.nodes)) {
    const ent = model.entities[nid];
    const b =
      ent !== undefined
        ? measureCardBounds(ent, np.x, np.y, candidate.lod, np.collapsed === true)
        : { x: np.x, y: np.y, width: np.width ?? 230, height: np.height ?? 100 };
    const w = np.width ?? b.width;
    const h = np.height ?? b.height;
    if (np.x < minX) minX = np.x;
    if (np.y < minY) minY = np.y;
    if (np.x + w > maxX) maxX = np.x + w;
    if (np.y + h > maxY) maxY = np.y + h;
  }

  const spanW = Number.isFinite(minX) ? Math.max(1, maxX - minX) : 1;
  const spanH = Number.isFinite(minY) ? Math.max(1, maxY - minY) : 1;
  const aspectRatio = spanW / spanH;
  const idealAspect = candidate.view.kind === 'er' ? 1.45 : 1.6;
  const aspectPenalty = Math.abs(Math.log(aspectRatio / idealAspect)) * 110;
  const areaPenalty = (spanW * spanH) / 120000;

  return (
    lint.overlapCount * 10000 +
    lint.cardPenetrationCount * 2000 +
    lint.labelCollisionCount * 400 +
    lint.crossingCount * 120 +
    aspectPenalty +
    areaPenalty
  );
}

/**
 * 智能最佳布局引擎：
 * 确定性评估 LR（左→右）与 TB（上→下）两套候选排版的可读性代价（零重叠、零穿卡、
 * 最少交叉线、最少标签压卡 + 黄金宽屏长宽比贴合度），自动挑选最优布局返回。
 */
export function computeSmartAutoLayout(
  model: SemanticModel,
  view: ViewDocument,
  options: Omit<AutoLayoutOptions, 'direction'> & { direction?: SmartLayoutDirection } = {},
): AutoLayoutResult {
  if (options.direction === 'LR' || options.direction === 'TB') {
    return computeAutoLayout(model, view, { ...options, direction: options.direction });
  }

  const lr = computeAutoLayout(model, view, { ...options, direction: 'LR' });
  const tb = computeAutoLayout(model, view, { ...options, direction: 'TB' });

  const lrScore = scoreLayoutCandidate(model, lr);
  const tbScore = scoreLayoutCandidate(model, tb);

  // 得分严格更优者胜出；相近时优先宽屏阅读友好的 LR
  return tbScore + 15 < lrScore ? tb : lr;
}
