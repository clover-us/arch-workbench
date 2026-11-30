// ============================================================================
// Arch Workbench Deterministic Architect-Grade Auto-Layout Engine (v0.15)
// Pure TypeScript — ZERO third-party layout libraries (no dagre/elkjs),
// ZERO React, Zustand, DOM, or Node.js dependencies.
// Multi-strategy layered layout (Semantic Architectural Tiering + Compact BFS
// + Topological DAG) with barycenter + local swap crossing minimization,
// neighbor-center alignment, VisualGroup cohesion, and real A* route scoring.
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
export type LayoutStrategy = 'auto' | 'semantic' | 'compact_bfs' | 'topo';

export interface AutoLayoutOptions {
  /** 主流向：LR（左→右，默认架构图）或 TB（上→下） */
  direction?: LayoutDirection;
  /** 分层策略：默认 auto（自动在语义分层 / 紧致 BFS / 拓扑分层间择优） */
  strategy?: LayoutStrategy;
  /** 排版目标 LOD（用于按真实卡片宽高计算防碰撞间距，默认 standard） */
  lod?: LodLevel;
  /** 层与层之间主轴间距（像素，默认 LR=150 / TB=120，确保 A* 正交通道充裕） */
  layerGap?: number;
  /** 同层相邻卡片次轴间距（像素，默认 LR=56 / TB=64） */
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

type ConcreteStrategy = 'semantic' | 'compact_bfs' | 'topo';

interface LayoutGraph {
  targetIds: string[];
  targetSet: Set<string>;
  /** 全部有向边（用于交叉最小化与邻居居中对齐） */
  allOut: Map<string, Set<string>>;
  allIn: Map<string, Set<string>>;
  /** 主干层级边（剔除 queue -> 已有上游同步调用的服务 的异步回流边，杜绝面条链） */
  primaryOut: Map<string, Set<string>>;
  primaryIn: Map<string, Set<string>>;
  /** 原视图 VisualGroup 归属映射 */
  groupMembersByGroupId: Map<string, string[]>;
  groupIdOf: Map<string, string>;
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

function buildLayoutGraph(
  model: SemanticModel,
  view: ViewDocument,
  nextNodes: Record<string, NodeProjection>,
  targetIds: string[],
  lod: LodLevel,
): LayoutGraph {
  const targetSet = new Set<string>(targetIds);
  const tempView: ViewDocument = { ...view, nodes: nextNodes };
  const projected = projectView(model, tempView);

  const allOut = new Map<string, Set<string>>();
  const allIn = new Map<string, Set<string>>();
  const primaryOut = new Map<string, Set<string>>();
  const primaryIn = new Map<string, Set<string>>();
  const hasNonAsyncIn = new Set<string>();

  for (const id of targetIds) {
    allOut.set(id, new Set());
    allIn.set(id, new Set());
    primaryOut.set(id, new Set());
    primaryIn.set(id, new Set());
  }

  interface RawDirectedEdge {
    from: string;
    to: string;
    isAsyncFromQueue: boolean;
  }
  const rawEdges: RawDirectedEdge[] = [];

  for (const edge of projected.edges) {
    if (edge.hidden) continue;
    const s = edge.sourceEntityId;
    const t = edge.targetEntityId;
    if (s === t || !targetSet.has(s) || !targetSet.has(t)) continue;

    // ER 视图下外键（子表 -> 父表）反向排列，让核心父表居左/上、明细子表居右/下
    const from = view.kind === 'er' && edge.kind === 'foreign_key' ? t : s;
    const to = view.kind === 'er' && edge.kind === 'foreign_key' ? s : t;

    allOut.get(from)?.add(to);
    allIn.get(to)?.add(from);

    const srcKind = model.entities[from]?.kind;
    const isAsyncFromQueue =
      view.kind !== 'er' &&
      edge.kind === 'async' &&
      (srcKind === 'queue' || srcKind === 'event_schema');
    if (!isAsyncFromQueue) {
      hasNonAsyncIn.add(to);
    }
    rawEdges.push({ from, to, isAsyncFromQueue });
  }

  for (const re of rawEdges) {
    // 若某服务已有上游同步/数据调用，则来自 MQ 的异步消费回流边不再把该服务强推到更深一层
    if (re.isAsyncFromQueue && hasNonAsyncIn.has(re.to)) {
      continue;
    }
    primaryOut.get(re.from)?.add(re.to);
    primaryIn.get(re.to)?.add(re.from);
  }

  // 在移动节点前捕获 VisualGroup 成员归属，用于层内聚类与重排后紧凑框选
  const groupMembersByGroupId = new Map<string, string[]>();
  const groupIdOf = new Map<string, string>();
  if (view.visualGroups !== undefined && view.visualGroups.length > 0) {
    for (const group of view.visualGroups) {
      const members: string[] = [];
      for (const nid of Object.keys(view.nodes).sort(compareAscii)) {
        const origNode = view.nodes[nid];
        if (origNode === undefined) continue;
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
            : {
                x: origNode.x,
                y: origNode.y,
                width: origNode.width ?? 230,
                height: origNode.height ?? 100,
              };
        const cx = origNode.x + (origNode.width ?? b.width) / 2;
        const cy = origNode.y + (origNode.height ?? b.height) / 2;
        if (
          cx >= group.x &&
          cx <= group.x + group.width &&
          cy >= group.y &&
          cy <= group.y + group.height
        ) {
          members.push(nid);
          if (!groupIdOf.has(nid)) {
            groupIdOf.set(nid, group.id);
          }
        }
      }
      groupMembersByGroupId.set(group.id, members);
    }
  }

  return {
    targetIds,
    targetSet,
    allOut,
    allIn,
    primaryOut,
    primaryIn,
    groupMembersByGroupId,
    groupIdOf,
  };
}

/**
 * 策略 A：紧致 BFS 最短跳数分层（彻底消除“6 个节点拉成 6 层单列面条”的退化问题）
 */
function assignCompactBfsLayers(
  model: SemanticModel,
  view: ViewDocument,
  graph: LayoutGraph,
): Map<string, number> {
  const layerOf = new Map<string, number>();
  const { targetIds, primaryOut, primaryIn } = graph;

  const sortByRoleAndId = (a: string, b: string): number => {
    const ra = rolePriorityRank(model.entities[a]?.kind ?? 'service');
    const rb = rolePriorityRank(model.entities[b]?.kind ?? 'service');
    return ra - rb || compareAscii(a, b);
  };

  // 起点：主干入度为 0 且有出边的入口节点优先；孤立节点按角色自然归层
  const zeroInWithOut = targetIds
    .filter((id) => (primaryIn.get(id)?.size ?? 0) === 0 && (primaryOut.get(id)?.size ?? 0) > 0)
    .sort(sortByRoleAndId);

  const bfsQueue: string[] = [];
  for (const id of zeroInWithOut) {
    const ent = model.entities[id];
    const startLayer =
      view.kind !== 'er' && ent !== undefined && ent.kind !== 'gateway' && ent.kind !== 'external'
        ? Math.min(1, rolePriorityRank(ent.kind))
        : 0;
    layerOf.set(id, startLayer);
    bfsQueue.push(id);
  }

  const runBfs = (): void => {
    let head = 0;
    while (head < bfsQueue.length) {
      const u = bfsQueue[head];
      head += 1;
      if (u === undefined) continue;
      const uLayer = layerOf.get(u) ?? 0;
      const nbrs = Array.from(primaryOut.get(u) ?? []).sort(sortByRoleAndId);
      for (const v of nbrs) {
        if (!layerOf.has(v)) {
          layerOf.set(v, uLayer + 1);
          bfsQueue.push(v);
        }
      }
    }
  };

  runBfs();

  // 处理孤立无边节点或强连通环剩余节点
  while (layerOf.size < targetIds.length) {
    const remaining = targetIds
      .filter((id) => !layerOf.has(id))
      .sort((a, b) => {
        const da = primaryIn.get(a)?.size ?? 0;
        const db = primaryIn.get(b)?.size ?? 0;
        if (da !== db) return da - db;
        return sortByRoleAndId(a, b);
      });
    const seed = remaining[0];
    if (seed === undefined) break;
    const ent = model.entities[seed];
    const hasAnyEdge =
      (primaryIn.get(seed)?.size ?? 0) > 0 || (primaryOut.get(seed)?.size ?? 0) > 0;
    const baseLayer =
      !hasAnyEdge && ent !== undefined && view.kind !== 'er'
        ? Math.min(2, rolePriorityRank(ent.kind))
        : 0;
    layerOf.set(seed, baseLayer);
    bfsQueue.push(seed);
    runBfs();
  }

  // 数据存储终端贴合其直接调用方右侧/下方（仅推进到 maxCallerLayer + 1，绝不盲目推至全局最末层）
  if (view.kind !== 'er') {
    for (const id of targetIds) {
      const ent = model.entities[id];
      const isDataSink =
        ent !== undefined &&
        (ent.kind === 'database' || ent.kind === 'cache') &&
        (primaryOut.get(id)?.size ?? 0) === 0;
      if (!isDataSink) continue;
      const callers = Array.from(primaryIn.get(id) ?? []);
      if (callers.length === 0) continue;
      let maxCaller = 0;
      for (const c of callers) {
        maxCaller = Math.max(maxCaller, layerOf.get(c) ?? 0);
      }
      layerOf.set(id, maxCaller + 1);
    }
  }

  return layerOf;
}

/**
 * 策略 B：语义架构层级分层（入口 -> 核心服务 -> 下游服务/消息总线 -> 紧邻存储层）
 * 贴合架构师手绘 C4 / 微服务分层图的阅读习惯。
 */
function assignSemanticLayers(
  model: SemanticModel,
  graph: LayoutGraph,
): Map<string, number> {
  const layerOf = new Map<string, number>();
  const { targetIds, primaryOut, primaryIn, allIn, allOut } = graph;

  // 1. 入口层（gateway / external）固定在 Tier 0
  const entryIds: string[] = [];
  for (const id of targetIds) {
    const kind = model.entities[id]?.kind;
    if (kind === 'external' || kind === 'gateway') {
      layerOf.set(id, 0);
      entryIds.push(id);
    }
  }

  // 2. 从入口做 BFS 测算业务服务 / 组件的最短深度（限制最多占 Tier 1..3）
  const distFromEntry = new Map<string, number>();
  const bfs: string[] = [];
  if (entryIds.length > 0) {
    for (const id of entryIds) {
      distFromEntry.set(id, 0);
      bfs.push(id);
    }
  } else {
    // 无 gateway 时，以入度最小的业务服务作为起点
    const svcSeeds = targetIds
      .filter((id) => {
        const k = model.entities[id]?.kind;
        return (k === 'service' || k === 'component') && (primaryIn.get(id)?.size ?? 0) === 0;
      })
      .sort(compareAscii);
    for (const id of svcSeeds) {
      distFromEntry.set(id, 1);
      bfs.push(id);
    }
  }

  let head = 0;
  while (head < bfs.length) {
    const u = bfs[head];
    head += 1;
    if (u === undefined) continue;
    const du = distFromEntry.get(u) ?? 0;
    for (const v of Array.from(primaryOut.get(u) ?? []).sort(compareAscii)) {
      const vk = model.entities[v]?.kind;
      if (vk === 'database' || vk === 'cache') continue;
      if (!distFromEntry.has(v)) {
        distFromEntry.set(v, du + 1);
        bfs.push(v);
      }
    }
  }

  for (const id of targetIds) {
    if (layerOf.has(id)) continue;
    const kind = model.entities[id]?.kind ?? 'service';
    if (kind === 'service' || kind === 'component') {
      const d = distFromEntry.get(id);
      if (d !== undefined) {
        layerOf.set(id, Math.max(1, Math.min(3, d)));
      } else {
        const hasUpstream = (primaryIn.get(id)?.size ?? 0) > 0;
        layerOf.set(id, hasUpstream ? 2 : 1);
      }
    }
  }

  // 3. 消息队列（queue）紧贴其生产者/消费者平均层（偏好居于核心服务下游一侧）
  for (const id of targetIds) {
    if (layerOf.has(id)) continue;
    const kind = model.entities[id]?.kind;
    if (kind !== 'queue') continue;
    const producers = Array.from(allIn.get(id) ?? []).filter((p) => layerOf.has(p));
    const consumers = Array.from(allOut.get(id) ?? []).filter((c) => layerOf.has(c));
    if (producers.length > 0) {
      let maxProd = 1;
      for (const p of producers) {
        maxProd = Math.max(maxProd, layerOf.get(p) ?? 1);
      }
      // 若生产者与消费者都在同一层（如都在 Tier 2），MQ 放到同层相邻位避免无谓拉长宽度
      const consumerLayers = consumers.map((c) => layerOf.get(c) ?? 2);
      const maxCons = consumerLayers.length > 0 ? Math.max(...consumerLayers) : maxProd;
      const targetTier = maxProd >= 2 && maxCons <= maxProd ? maxProd : Math.min(3, maxProd + 1);
      layerOf.set(id, targetTier);
    } else {
      layerOf.set(id, 2);
    }
  }

  // 4. 数据库 / 缓存紧邻其直接调用方右侧/下方（maxCallerTier + 1）
  let maxNonStorageLayer = 1;
  for (const [id, tier] of layerOf.entries()) {
    const k = model.entities[id]?.kind;
    if (k !== 'database' && k !== 'cache') {
      maxNonStorageLayer = Math.max(maxNonStorageLayer, tier);
    }
  }
  for (const id of targetIds) {
    if (layerOf.has(id)) continue;
    const callers = Array.from(allIn.get(id) ?? []).filter((c) => layerOf.has(c));
    if (callers.length > 0) {
      let maxCaller = 1;
      for (const c of callers) {
        maxCaller = Math.max(maxCaller, layerOf.get(c) ?? 1);
      }
      layerOf.set(id, maxCaller + 1);
    } else {
      layerOf.set(id, maxNonStorageLayer + 1);
    }
  }

  return layerOf;
}

/**
 * 策略 C：经典 Kahn 拓扑最长路径分层（适合 ER 主从表与强顺序管道 DAG）
 */
function assignTopoLayers(
  model: SemanticModel,
  view: ViewDocument,
  graph: LayoutGraph,
): Map<string, number> {
  const { targetIds, primaryOut, primaryIn } = graph;
  const inDegree = new Map<string, number>();
  for (const id of targetIds) {
    inDegree.set(id, primaryIn.get(id)?.size ?? 0);
  }

  const layerOf = new Map<string, number>();
  const processed = new Set<string>();
  const queue: string[] = targetIds
    .filter((id) => (inDegree.get(id) ?? 0) === 0)
    .sort((a, b) => {
      const ra = rolePriorityRank(model.entities[a]?.kind ?? 'service');
      const rb = rolePriorityRank(model.entities[b]?.kind ?? 'service');
      return ra - rb || compareAscii(a, b);
    });

  for (const id of queue) {
    const ent = model.entities[id];
    const hasOut = (primaryOut.get(id)?.size ?? 0) > 0;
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
      const neighbors = Array.from(primaryOut.get(u) ?? []).sort(compareAscii);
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

  // 数据存储终端仅相对自身调用方后置一层，不再盲目跳到全局最深层
  if (view.kind !== 'er') {
    for (const id of targetIds) {
      const ent = model.entities[id];
      const isDataSink =
        ent !== undefined &&
        (ent.kind === 'database' || ent.kind === 'cache') &&
        (primaryOut.get(id)?.size ?? 0) === 0;
      if (!isDataSink) continue;
      const callers = Array.from(primaryIn.get(id) ?? []);
      if (callers.length === 0) continue;
      let maxCaller = 0;
      for (const c of callers) {
        maxCaller = Math.max(maxCaller, layerOf.get(c) ?? 0);
      }
      layerOf.set(id, Math.max(layerOf.get(id) ?? 0, maxCaller + 1));
    }
  }

  return layerOf;
}

function buildCompactLayers(
  targetIds: string[],
  layerOf: Map<string, number>,
): string[][] {
  const distinctLayers = Array.from(new Set(layerOf.values())).sort((a, b) => a - b);
  const compactIndex = new Map<number, number>();
  distinctLayers.forEach((rawLayer, idx) => compactIndex.set(rawLayer, idx));

  const layers: string[][] = distinctLayers.map(() => []);
  for (const id of targetIds) {
    const idx = compactIndex.get(layerOf.get(id) ?? 0) ?? 0;
    layers[idx]?.push(id);
  }

  // 若仅有 1-2 层但单层节点过多（如 10 张独立 ER 表或 1 拖 10 星型扇出），均衡折行避免超长卡片墙
  const maxPerLayer = Math.max(4, Math.ceil(Math.sqrt(targetIds.length * 1.4)));
  if (layers.length <= 2 && layers.some((l) => l.length > maxPerLayer)) {
    const balanced: string[][] = [];
    for (const layer of layers) {
      if (layer.length <= maxPerLayer) {
        balanced.push(layer);
      } else {
        const chunks = Math.ceil(layer.length / maxPerLayer);
        const perChunk = Math.ceil(layer.length / chunks);
        for (let i = 0; i < layer.length; i += perChunk) {
          balanced.push(layer.slice(i, i + perChunk));
        }
      }
    }
    return balanced;
  }

  return layers;
}

/**
 * 计算单层顺序的局部可读性代价（跨层边交叉 + 同层跳跃距离 + 分组撕裂惩罚）
 */
function evaluateLayerOrderCost(
  layer: string[],
  prevLayer: string[] | undefined,
  nextLayer: string[] | undefined,
  graph: LayoutGraph,
): number {
  const posInLayer = new Map<string, number>();
  layer.forEach((id, idx) => posInLayer.set(id, idx));

  let cost = 0;

  // 1. 同层直接相连节点的跳跃跨度（相邻为 0 惩罚；每跳过 1 张无关卡片 +5）
  for (let i = 0; i < layer.length; i += 1) {
    const u = layer[i];
    if (u === undefined) continue;
    for (const v of graph.allOut.get(u) ?? []) {
      const vj = posInLayer.get(v);
      if (vj !== undefined) {
        const jump = Math.abs(vj - i) - 1;
        if (jump > 0) cost += jump * 5;
      }
    }
  }

  // 2. 与上一层/下一层的精确边交叉数（O(E^2) 在单层内极快）
  const countCrossingsWith = (other: string[] | undefined, useIn: boolean): number => {
    if (other === undefined || other.length === 0) return 0;
    const otherPos = new Map<string, number>();
    other.forEach((id, idx) => otherPos.set(id, idx));
    const pairs: Array<[number, number]> = [];
    for (let i = 0; i < layer.length; i += 1) {
      const u = layer[i];
      if (u === undefined) continue;
      const nbrs = useIn ? graph.allIn.get(u) : graph.allOut.get(u);
      for (const n of nbrs ?? []) {
        const op = otherPos.get(n);
        if (op !== undefined) pairs.push([i, op]);
      }
    }
    let crossings = 0;
    for (let a = 0; a < pairs.length; a += 1) {
      const pa = pairs[a];
      if (pa === undefined) continue;
      for (let b = a + 1; b < pairs.length; b += 1) {
        const pb = pairs[b];
        if (pb === undefined) continue;
        if ((pa[0] < pb[0] && pa[1] > pb[1]) || (pa[0] > pb[0] && pa[1] < pb[1])) {
          crossings += 1;
        }
      }
    }
    return crossings;
  };

  cost += countCrossingsWith(prevLayer, true) * 12;
  cost += countCrossingsWith(nextLayer, false) * 12;

  // 3. VisualGroup 分组连续性（避免同一分组被非成员撕裂）
  const seenGroups = new Set<string>();
  let prevGroup = '';
  for (const id of layer) {
    const g = graph.groupIdOf.get(id) ?? '';
    if (g !== '' && g !== prevGroup && seenGroups.has(g)) {
      cost += 10;
    }
    if (g !== '') seenGroups.add(g);
    prevGroup = g;
  }

  return cost;
}

function orderNodesWithinLayers(
  model: SemanticModel,
  layers: string[][],
  graph: LayoutGraph,
): void {
  // 初始层内排序：VisualGroup -> parentId -> 实体角色 -> ASCII ID
  for (const layer of layers) {
    layer.sort((a, b) => {
      const ga = graph.groupIdOf.get(a) ?? '';
      const gb = graph.groupIdOf.get(b) ?? '';
      if (ga !== gb) return compareAscii(ga, gb);
      const pa = model.entities[a]?.parentId ?? '';
      const pb = model.entities[b]?.parentId ?? '';
      if (pa !== pb) return compareAscii(pa, pb);
      const ka = rolePriorityRank(model.entities[a]?.kind ?? 'service');
      const kb = rolePriorityRank(model.entities[b]?.kind ?? 'service');
      return ka - kb || compareAscii(a, b);
    });
  }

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
      const ga = graph.groupIdOf.get(a) ?? '';
      const gb = graph.groupIdOf.get(b) ?? '';
      if (ga !== gb) return compareAscii(ga, gb);
      const pa = model.entities[a]?.parentId ?? '';
      const pb = model.entities[b]?.parentId ?? '';
      if (pa !== pb) return compareAscii(pa, pb);
      return compareAscii(a, b);
    });
  };

  // 4 趟正反 Barycenter 跨层交叉最小化
  for (let pass = 0; pass < 2; pass += 1) {
    for (let l = 1; l < layers.length; l += 1) {
      const prev = layers[l - 1] ?? [];
      const ref = new Map<string, number>();
      prev.forEach((id, idx) => ref.set(id, idx));
      reorderLayerByNeighbors(l, graph.allIn, ref);
    }
    for (let l = layers.length - 2; l >= 0; l -= 1) {
      const next = layers[l + 1] ?? [];
      const ref = new Map<string, number>();
      next.forEach((id, idx) => ref.set(id, idx));
      reorderLayerByNeighbors(l, graph.allOut, ref);
    }
  }

  // 层内相邻交换微调：消除同层边跨卡跳跃与残余交叉
  for (let sweep = 0; sweep < 3; sweep += 1) {
    let improved = false;
    for (let l = 0; l < layers.length; l += 1) {
      const layer = layers[l];
      if (layer === undefined || layer.length <= 1) continue;
      let bestCost = evaluateLayerOrderCost(layer, layers[l - 1], layers[l + 1], graph);
      for (let i = 0; i < layer.length - 1; i += 1) {
        const a = layer[i];
        const b = layer[i + 1];
        if (a === undefined || b === undefined) continue;
        layer[i] = b;
        layer[i + 1] = a;
        const candCost = evaluateLayerOrderCost(layer, layers[l - 1], layers[l + 1], graph);
        if (candCost < bestCost) {
          bestCost = candCost;
          improved = true;
        } else {
          layer[i] = a;
          layer[i + 1] = b;
        }
      }
    }
    if (!improved) break;
  }
}

/**
 * 执行单一明确策略的完整分层落位与 VisualGroup 贴合计算
 */
function runConcreteAutoLayout(
  model: SemanticModel,
  view: ViewDocument,
  direction: LayoutDirection,
  strategy: ConcreteStrategy,
  options: AutoLayoutOptions,
): AutoLayoutResult {
  const lod: LodLevel = options.lod ?? (view.kind === 'er' ? 'detail' : 'standard');
  const layerGap = Math.max(40, options.layerGap ?? (direction === 'LR' ? 150 : 120));
  const nodeGap = Math.max(24, options.nodeGap ?? (direction === 'LR' ? 56 : 64));
  const originX = options.originX ?? 80;
  const originY = options.originY ?? 80;
  const gridSize = Math.max(1, options.gridSize ?? 20);
  const populateMissing = options.populateMissing === true;
  const keepPinned = options.keepPinned === true;
  const resetWaypoints = options.resetWaypoints !== false;

  const nextNodes: Record<string, NodeProjection> = {};
  for (const [nid, np] of Object.entries(view.nodes)) {
    nextNodes[nid] = { ...np };
  }

  let addedCount = 0;
  if (populateMissing) {
    for (const eid of Object.keys(model.entities).sort(compareAscii)) {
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
  const graph = buildLayoutGraph(model, view, nextNodes, targetIds, lod);

  // 1. 按选定策略分层
  const layerOf =
    strategy === 'semantic' && view.kind !== 'er'
      ? assignSemanticLayers(model, graph)
      : strategy === 'topo'
        ? assignTopoLayers(model, view, graph)
        : assignCompactBfsLayers(model, view, graph);

  const layers = buildCompactLayers(targetIds, layerOf);

  // 2. 层内排序（交叉最小化 + 同层邻接 + 分组连续）
  orderNodesWithinLayers(model, layers, graph);

  // 3. 精确卡片尺寸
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

  // 4. 以最宽/最密层为锚点向两侧做邻居居中对齐（大幅减少折线拐点，让核心节点自然居中于扇出群）
  const isLR = direction === 'LR';
  const primarySize = (id: string): number =>
    isLR ? (sizeById.get(id)?.width ?? 224) : (sizeById.get(id)?.height ?? 88);
  const secondarySize = (id: string): number =>
    isLR ? (sizeById.get(id)?.height ?? 88) : (sizeById.get(id)?.width ?? 224);

  const layerPrimarySpan = layers.map((layer) => {
    let maxS = isLR ? 180 : 84;
    for (const id of layer) {
      maxS = Math.max(maxS, primarySize(id));
    }
    return maxS;
  });

  const layerSecondarySpan = layers.map((layer) => {
    let sum = 0;
    layer.forEach((id, idx) => {
      sum += secondarySize(id);
      if (idx > 0) sum += nodeGap;
    });
    return sum;
  });

  // 计算每层主轴起点
  const layerPrimaryStart: number[] = [];
  let pCursor = isLR ? originX : originY;
  for (let l = 0; l < layers.length; l += 1) {
    layerPrimaryStart.push(pCursor);
    pCursor = snapToGrid(pCursor + (layerPrimarySpan[l] ?? 200) + layerGap, gridSize);
  }

  // 找到次轴跨度最大的锚点层
  let anchorIdx = 0;
  let maxSecSpan = -1;
  layerSecondarySpan.forEach((span, idx) => {
    if (span > maxSecSpan) {
      maxSecSpan = span;
      anchorIdx = idx;
    }
  });

  const secPosOf = new Map<string, number>();
  const secCenterOf = new Map<string, number>();

  // 落位锚点层
  const anchorLayer = layers[anchorIdx] ?? [];
  let aCursor = 0;
  for (const id of anchorLayer) {
    const s = secondarySize(id);
    secPosOf.set(id, aCursor);
    secCenterOf.set(id, aCursor + s / 2);
    aCursor += s + nodeGap;
  }

  const placeLayerAligned = (layerIdx: number): void => {
    const layer = layers[layerIdx] ?? [];
    if (layer.length === 0) return;
    const totalSpan = layerSecondarySpan[layerIdx] ?? 0;
    const fallbackStart = Math.max(0, (maxSecSpan - totalSpan) / 2);

    const desiredStarts: number[] = [];
    let fallbackCursor = fallbackStart;
    for (const id of layer) {
      const s = secondarySize(id);
      const placedNbrCenters: number[] = [];
      for (const n of graph.allIn.get(id) ?? []) {
        const c = secCenterOf.get(n);
        if (c !== undefined) placedNbrCenters.push(c);
      }
      for (const n of graph.allOut.get(id) ?? []) {
        const c = secCenterOf.get(n);
        if (c !== undefined) placedNbrCenters.push(c);
      }
      if (placedNbrCenters.length > 0) {
        const avgCenter =
          placedNbrCenters.reduce((acc, v) => acc + v, 0) / placedNbrCenters.length;
        desiredStarts.push(avgCenter - s / 2);
      } else {
        desiredStarts.push(fallbackCursor);
      }
      fallbackCursor += s + nodeGap;
    }

    // 顺序防重叠排布
    const actualStarts: number[] = [];
    for (let i = 0; i < layer.length; i += 1) {
      const id = layer[i];
      if (id === undefined) continue;
      const desired = desiredStarts[i] ?? 0;
      if (i === 0) {
        actualStarts.push(desired);
      } else {
        const prevId = layer[i - 1];
        const prevStart = actualStarts[i - 1] ?? 0;
        const prevEnd = prevStart + (prevId !== undefined ? secondarySize(prevId) : 88) + nodeGap;
        actualStarts.push(Math.max(desired, prevEnd));
      }
    }

    // 整体微调中心偏移，使实际均值中心贴合期望均值中心（不产生任何重叠）
    if (actualStarts.length > 0) {
      let desiredCenterSum = 0;
      let actualCenterSum = 0;
      for (let i = 0; i < layer.length; i += 1) {
        const id = layer[i];
        if (id === undefined) continue;
        const half = secondarySize(id) / 2;
        desiredCenterSum += (desiredStarts[i] ?? 0) + half;
        actualCenterSum += (actualStarts[i] ?? 0) + half;
      }
      const shift = (desiredCenterSum - actualCenterSum) / actualStarts.length;
      for (let i = 0; i < layer.length; i += 1) {
        const id = layer[i];
        if (id === undefined) continue;
        const s = secondarySize(id);
        const pos = (actualStarts[i] ?? 0) + shift;
        secPosOf.set(id, pos);
        secCenterOf.set(id, pos + s / 2);
      }
    }
  };

  for (let l = anchorIdx - 1; l >= 0; l -= 1) {
    placeLayerAligned(l);
  }
  for (let l = anchorIdx + 1; l < layers.length; l += 1) {
    placeLayerAligned(l);
  }

  // 归一化次轴起点到 originY (LR) / originX (TB)
  let minSec = Number.POSITIVE_INFINITY;
  for (const val of secPosOf.values()) {
    if (val < minSec) minSec = val;
  }
  const secOffset = Number.isFinite(minSec) ? (isLR ? originY : originX) - minSec : 0;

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

  for (let l = 0; l < layers.length; l += 1) {
    const layer = layers[l] ?? [];
    const pStart = layerPrimaryStart[l] ?? (isLR ? originX : originY);
    const pSpan = layerPrimarySpan[l] ?? (isLR ? 224 : 88);

    for (const id of layer) {
      const np = nextNodes[id];
      const sz = sizeById.get(id);
      if (np === undefined || sz === undefined) continue;
      if (keepPinned && np.pinned === true) continue;

      let x: number;
      let y: number;
      if (isLR) {
        x = snapToGrid(pStart + (pSpan - sz.width) / 2, gridSize);
        y = snapToGrid((secPosOf.get(id) ?? 0) + secOffset, gridSize);
      } else {
        x = snapToGrid((secPosOf.get(id) ?? 0) + secOffset, gridSize);
        y = snapToGrid(pStart + (pSpan - sz.height) / 2, gridSize);
      }

      let guard = 0;
      while (
        placedRects.some((r) => rectsCollide({ x, y, width: sz.width, height: sz.height }, r, 24)) &&
        guard < 60
      ) {
        if (isLR) {
          y = snapToGrid(y + sz.height + nodeGap, gridSize);
        } else {
          x = snapToGrid(x + sz.width + nodeGap, gridSize);
        }
        guard += 1;
      }

      if (np.x !== x || np.y !== y) {
        movedCount += 1;
        nextNodes[id] = { ...np, x, y };
      }
      placedRects.push({ x, y, width: sz.width, height: sz.height });
    }
  }

  // 5. 若视图中放置了 Domain 实体节点，将其对齐到子孙节点外框左上方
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

  // 6. 重排后自动贴合 VisualGroup 分组外框
  let nextVisualGroups = view.visualGroups;
  if (view.visualGroups !== undefined && view.visualGroups.length > 0) {
    const padX = 32;
    const padTop = 40;
    const padBottom = 28;
    nextVisualGroups = view.visualGroups.map((group) => {
      const memberIds = graph.groupMembersByGroupId.get(group.id) ?? [];
      if (memberIds.length === 0) return structuredClone(group);

      let minX = Number.POSITIVE_INFINITY;
      let minY = Number.POSITIVE_INFINITY;
      let maxX = Number.NEGATIVE_INFINITY;
      let maxY = Number.NEGATIVE_INFINITY;
      for (const mid of memberIds) {
        const np = nextNodes[mid];
        if (np === undefined) continue;
        const sz = sizeById.get(mid);
        const w = sz?.width ?? np.width ?? 230;
        const h = sz?.height ?? np.height ?? 100;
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

  // 7. 清理重排后失效的手工边拐点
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
  origView: ViewDocument,
  candidate: AutoLayoutResult,
): number {
  const nodeEntries = Object.entries(candidate.view.nodes).filter(
    ([nid]) => model.entities[nid] !== undefined && model.entities[nid]?.kind !== 'domain',
  );
  const nodeCount = nodeEntries.length;

  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  const rects = new Map<string, Rect>();

  for (const [nid, np] of nodeEntries) {
    const ent = model.entities[nid];
    const b =
      ent !== undefined
        ? measureCardBounds(
            ent,
            np.x,
            np.y,
            resolveEffectiveLod(candidate.lod, np.lodOverride),
            np.collapsed === true,
          )
        : { x: np.x, y: np.y, width: np.width ?? 230, height: np.height ?? 100 };
    const w = np.width ?? b.width;
    const h = np.height ?? b.height;
    rects.set(nid, { x: np.x, y: np.y, width: w, height: h });
    if (np.x < minX) minX = np.x;
    if (np.y < minY) minY = np.y;
    if (np.x + w > maxX) maxX = np.x + w;
    if (np.y + h > maxY) maxY = np.y + h;
  }

  const spanW = Number.isFinite(minX) ? Math.max(1, maxX - minX) : 1;
  const spanH = Number.isFinite(minY) ? Math.max(1, maxY - minY) : 1;
  const aspectRatio = spanW / spanH;
  const idealAspect = candidate.view.kind === 'er' ? 1.45 : 1.65;
  const logRatioErr = Math.abs(Math.log(aspectRatio / idealAspect));
  // 强力惩罚极端细长竖条（aspect < 0.65）或超宽拉面条（aspect > 3.5）
  const aspectPenalty = Math.pow(logRatioErr, 1.5) * 280;
  const areaPenalty = (spanW * spanH) / 140000;

  // 强力惩罚退化的“每层 1 张卡”单列面条链（如 6 节点分成 5-6 层）
  const idealMaxLayers = Math.max(2, Math.ceil(Math.sqrt(nodeCount)) + 1);
  const degenerateChainPenalty =
    nodeCount >= 4 && candidate.layerCount > idealMaxLayers
      ? (candidate.layerCount - idealMaxLayers) * 240
      : 0;

  // 检查 VisualGroup 重排后是否意外框住了非成员节点
  let groupIntruderCount = 0;
  if (
    origView.visualGroups !== undefined &&
    candidate.view.visualGroups !== undefined &&
    origView.visualGroups.length > 0
  ) {
    const origMembersByGid = new Map<string, Set<string>>();
    for (const g of origView.visualGroups) {
      const mSet = new Set<string>();
      for (const [nid, onp] of Object.entries(origView.nodes)) {
        const ent = model.entities[nid];
        const b =
          ent !== undefined
            ? measureCardBounds(ent, onp.x, onp.y, candidate.lod, onp.collapsed === true)
            : { x: onp.x, y: onp.y, width: onp.width ?? 230, height: onp.height ?? 100 };
        const cx = onp.x + (onp.width ?? b.width) / 2;
        const cy = onp.y + (onp.height ?? b.height) / 2;
        if (cx >= g.x && cx <= g.x + g.width && cy >= g.y && cy <= g.y + g.height) {
          mSet.add(nid);
        }
      }
      origMembersByGid.set(g.id, mSet);
    }
    for (const cg of candidate.view.visualGroups) {
      const allowed = origMembersByGid.get(cg.id);
      if (allowed === undefined) continue;
      for (const [nid, rect] of rects.entries()) {
        if (allowed.has(nid)) continue;
        const cx = rect.x + rect.width / 2;
        const cy = rect.y + rect.height / 2;
        if (cx >= cg.x && cx <= cg.x + cg.width && cy >= cg.y && cy <= cg.y + cg.height) {
          groupIntruderCount += 1;
        }
      }
    }
  }

  // <= 45 节点视图执行真实 A* 路由与画布可读性评分；超大视图使用快速几何评分防卡顿
  if (nodeCount <= 45) {
    const lint = lintViewCanvas(model, candidate.view, { lod: candidate.lod });
    return (
      lint.overlapCount * 15000 +
      lint.cardPenetrationCount * 3000 +
      lint.labelCollisionCount * 450 +
      lint.crossingCount * 160 +
      lint.totalBends * 14 +
      (lint.totalEdgeLength / 100) * 5 +
      groupIntruderCount * 650 +
      degenerateChainPenalty +
      aspectPenalty +
      areaPenalty
    );
  }

  return groupIntruderCount * 650 + degenerateChainPenalty + aspectPenalty + areaPenalty;
}

function getCandidateStrategiesForView(
  view: ViewDocument,
  strategy: LayoutStrategy,
): ConcreteStrategy[] {
  if (strategy !== 'auto') {
    return [strategy];
  }
  if (view.kind === 'er') {
    return ['compact_bfs', 'topo'];
  }
  return ['semantic', 'compact_bfs', 'topo'];
}

/**
 * 计算单视图的确定性自动合理布局：
 * - 指定方向（LR / TB）时，自动在语义分层 / 紧致 BFS / 拓扑分层之间择优，彻底杜绝面条链与边穿卡；
 * - 严格遵守 Model/View 物理隔离：仅返回新 ViewDocument，绝不修改 SemanticModel。
 */
export function computeAutoLayout(
  model: SemanticModel,
  view: ViewDocument,
  options: AutoLayoutOptions = {},
): AutoLayoutResult {
  const direction: LayoutDirection = options.direction ?? 'LR';
  const strategies = getCandidateStrategiesForView(view, options.strategy ?? 'auto');
  if (strategies.length === 1) {
    return runConcreteAutoLayout(model, view, direction, strategies[0]!, options);
  }

  let best: AutoLayoutResult | null = null;
  let bestScore = Number.POSITIVE_INFINITY;
  for (const strat of strategies) {
    const cand = runConcreteAutoLayout(model, view, direction, strat, options);
    const sc = scoreLayoutCandidate(model, view, cand);
    if (sc < bestScore) {
      bestScore = sc;
      best = cand;
    }
  }
  return best ?? runConcreteAutoLayout(model, view, direction, 'compact_bfs', options);
}

/**
 * 智能最佳布局引擎：
 * 综合评估 LR（左→右）与 TB（上→下）及多套分层策略的真实路由可读性代价
 *（零重叠、零穿卡、最少交叉与折线拐点、紧凑边长、反面条链、黄金宽屏长宽比与分组紧凑度），
 * 自动挑选视觉最平衡清晰的最优布局返回。
 */
export function computeSmartAutoLayout(
  model: SemanticModel,
  view: ViewDocument,
  options: Omit<AutoLayoutOptions, 'direction'> & { direction?: SmartLayoutDirection } = {},
): AutoLayoutResult {
  const { direction: requestedDir, ...baseOptions } = options;
  if (requestedDir === 'LR' || requestedDir === 'TB') {
    return computeAutoLayout(model, view, { ...baseOptions, direction: requestedDir });
  }

  const strategies = getCandidateStrategiesForView(view, baseOptions.strategy ?? 'auto');
  let bestLr: AutoLayoutResult | null = null;
  let bestLrScore = Number.POSITIVE_INFINITY;
  let bestTb: AutoLayoutResult | null = null;
  let bestTbScore = Number.POSITIVE_INFINITY;

  for (const strat of strategies) {
    const lrCand = runConcreteAutoLayout(model, view, 'LR', strat, baseOptions);
    const lrScore = scoreLayoutCandidate(model, view, lrCand);
    if (lrScore < bestLrScore) {
      bestLrScore = lrScore;
      bestLr = lrCand;
    }

    const tbCand = runConcreteAutoLayout(model, view, 'TB', strat, baseOptions);
    const tbScore = scoreLayoutCandidate(model, view, tbCand);
    if (tbScore < bestTbScore) {
      bestTbScore = tbScore;
      bestTb = tbCand;
    }
  }

  if (bestLr === null) {
    return bestTb ?? runConcreteAutoLayout(model, view, 'LR', 'compact_bfs', baseOptions);
  }
  if (bestTb === null) {
    return bestLr;
  }

  // 得分明显更优者胜出；相近时优先宽屏阅读更友好的 LR
  return bestTbScore + 25 < bestLrScore ? bestTb : bestLr;
}
