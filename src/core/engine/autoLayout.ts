// ============================================================================
// Arch Workbench Deterministic Architect-Grade Auto-Layout Engine (v0.15)
// Pure TypeScript — ZERO third-party layout libraries (no dagre/elkjs),
// ZERO React, Zustand, DOM, or Node.js dependencies.
// Multi-strategy layered layout (Semantic Architectural Tiering + Compact BFS
// + Topological DAG) with barycenter + local swap crossing minimization,
// neighbor-center alignment, VisualGroup cohesion, and real A* route scoring.
// ============================================================================

import type {
  EdgeProjection,
  Entity,
  EntityKind,
  Flow,
  LodLevel,
  NodeProjection,
  Rect,
  SemanticModel,
  SequenceFoldedLifelineGroup,
  ViewDisplayMode,
  ViewDocument,
  ViewModeLayoutSnapshot,
  VisualGroup,
} from '../schema/types';
import { lintViewCanvas } from './canvasLint';
import { projectView } from './projection';
import { computeSequenceLayout } from './sequenceLayout';
import { runSugiyamaDummyAndBrandesKopf } from './sugiyamaLayered';
import {
  collectViewRelatedMemberIds,
  findNonOverlappingNodePosition,
  measureCardBounds,
  resolveEffectiveLod,
  resolveViewLayoutLod,
} from './utils/cardMetrics';
import { canPlaceEntityInView } from './viewRules';
import { resolveEntityDomain } from './viewSyncTree';

export type LayoutDirection = 'LR' | 'TB';
export type SmartLayoutDirection = LayoutDirection | 'auto';
export type LayoutStrategy =
  | 'auto'
  | 'layered'
  | 'architectural'
  | 'semantic'
  | 'compact_bfs'
  | 'topo'
  | 'cluster'
  | 'compact';

export interface AutoLayoutOptions {
  /** 主流向：LR（左→右，默认架构图）或 TB（上→下） */
  direction?: LayoutDirection;
  /** 分层策略：默认 auto（自动择优）；支持 cluster（ER/域按簇分块排版）与 compact（紧致排版 + 时序超阈值自动 REF 折叠） */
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
  /** 时序视图最大推荐生命线数（默认 8；超出且启用 compact/cluster 或 autoFoldLifelines 时自动折叠为 REF 生命线） */
  maxSeqLifelines?: number;
  /** 时序视图超出 maxSeqLifelines 时是否自动折叠尾部参与者为 REF 生命线（strategy 为 compact/cluster 时默认 true） */
  autoFoldLifelines?: boolean;
}

export interface AutoLayoutResult {
  view: ViewDocument;
  movedCount: number;
  addedCount: number;
  layerCount: number;
  direction: LayoutDirection;
  lod: LodLevel;
  clusterCount?: number;
  foldedLifelineGroups?: SequenceFoldedLifelineGroup[];
}

type ConcreteStrategy =
  | 'layered'
  | 'architectural'
  | 'semantic'
  | 'compact_bfs'
  | 'topo'
  | 'cluster'
  | 'compact';

interface LayoutGraph {
  targetIds: string[];
  targetSet: Set<string>;
  /** 全部有向边（用于交叉最小化与邻居居中对齐） */
  allOut: Map<string, Set<string>>;
  allIn: Map<string, Set<string>>;
  /** 主干层级边（剔除 queue -> 已有上游同步调用的服务 的异步回流边，杜绝面条链） */
  primaryOut: Map<string, Set<string>>;
  primaryIn: Map<string, Set<string>>;
  /** 每对节点间最长边标签的估算像素宽度（用于层间走廊动态留白，防止协议徽章压字） */
  maxLabelWidthByPair: Map<string, number>;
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

/**
 * L3 服务内部组件的语义分层顺序：
 * Handler/API 接入层 (0) -> Domain 核心业务层 (1) -> Async Worker / Repository 持久化层 (2)
 */
function componentSubRank(entity: Entity | undefined): number {
  if (entity === undefined || entity.kind !== 'component') return 1;
  const text = `${entity.name} ${entity.spec?.responsibility ?? ''} ${entity.summary ?? ''}`.toLowerCase();
  if (/(handler|controller|api|endpoint|router|ingress|接入|入口|路由)/.test(text)) {
    return 0;
  }
  if (/(repo|repository|dao|store|storage|mapper|persistence|仓储|持久化|数据)/.test(text)) {
    return 2;
  }
  if (/(worker|consumer|job|cron|scheduler|async|queue|异步|消费|任务)/.test(text)) {
    return 2;
  }
  if (/(domain|service|engine|orchestrator|usecase|核心|领域|业务|编排)/.test(text)) {
    return 1;
  }
  return 1;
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
  const maxLabelWidthByPair = new Map<string, number>();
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

    const labelStr = edge.badgeText !== '' ? edge.badgeText : edge.protocols.join('/');
    if (labelStr !== '') {
      let estW = 0;
      for (const ch of labelStr) {
        estW += ch.charCodeAt(0) > 0x2e7f ? 9.5 : 6.0;
      }
      const pillW = Math.min(200, Math.max(38, Math.ceil(estW + 18)));
      const pairKey = from < to ? `${from}\u0000${to}` : `${to}\u0000${from}`;
      const prevW = maxLabelWidthByPair.get(pairKey) ?? 0;
      if (pillW > prevW) maxLabelWidthByPair.set(pairKey, pillW);
    }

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

  // 在移动节点前捕获 VisualGroup 成员归属，用于分组隔离泳道排版与重排后紧凑框选；
  // 优先依据语义 domain parentId 绑定（即便此前曾因旧布局导致域框重叠，也能准确把节点归回所属域），
  // 纯视觉分组回退到几何中心命中判定。
  const groupMembersByGroupId = new Map<string, string[]>();
  const groupIdOf = new Map<string, string>();
  const relatedMemberIds = collectViewRelatedMemberIds(model, view);
  if (view.visualGroups !== undefined && view.visualGroups.length > 0) {
    const geoMembersByGroupId = new Map<string, string[]>();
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
                relatedMemberIds,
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
        }
      }
      geoMembersByGroupId.set(group.id, members);
      groupMembersByGroupId.set(group.id, []);
    }

    // 建立 domain 实体 ID -> VisualGroup ID 映射（先标题精确匹配，再按框内多数 parentId 推断）
    const domainToGroupId = new Map<string, string>();
    const claimedGroupIds = new Set<string>();
    const domainEntities = Object.values(model.entities).filter((e) => e.kind === 'domain');
    for (const group of view.visualGroups) {
      const lowerTitle = group.title.trim().toLowerCase();
      const matchedDom = domainEntities.find(
        (d) => !domainToGroupId.has(d.id) && d.name.trim().toLowerCase() === lowerTitle,
      );
      if (matchedDom !== undefined) {
        domainToGroupId.set(matchedDom.id, group.id);
        claimedGroupIds.add(group.id);
      }
    }
    for (const group of view.visualGroups) {
      if (claimedGroupIds.has(group.id)) continue;
      const counts = new Map<string, number>();
      for (const mid of geoMembersByGroupId.get(group.id) ?? []) {
        const pId = model.entities[mid]?.parentId;
        if (
          pId !== undefined &&
          model.entities[pId]?.kind === 'domain' &&
          !domainToGroupId.has(pId)
        ) {
          counts.set(pId, (counts.get(pId) ?? 0) + 1);
        }
      }
      let bestDom: string | undefined;
      let bestCnt = 0;
      for (const [domId, cnt] of counts.entries()) {
        if (cnt > bestCnt || (cnt === bestCnt && bestDom !== undefined && compareAscii(domId, bestDom) < 0)) {
          bestDom = domId;
          bestCnt = cnt;
        }
      }
      if (bestDom !== undefined) {
        domainToGroupId.set(bestDom, group.id);
        claimedGroupIds.add(group.id);
      }
    }

    // 按优先级分配每个节点的所属 VisualGroup：语义域归属优先，其次几何框选（重叠时取最小面积外框）
    const groupAreaById = new Map<string, number>();
    for (const group of view.visualGroups) {
      groupAreaById.set(group.id, Math.max(1, group.width * group.height));
    }
    for (const nid of Object.keys(view.nodes).sort(compareAscii)) {
      const ent = model.entities[nid];
      let assignedGroupId: string | undefined;
      if (ent?.parentId !== undefined && domainToGroupId.has(ent.parentId)) {
        assignedGroupId = domainToGroupId.get(ent.parentId);
      }
      if (assignedGroupId === undefined) {
        let bestArea = Number.POSITIVE_INFINITY;
        for (const group of view.visualGroups) {
          const geo = geoMembersByGroupId.get(group.id);
          if (geo !== undefined && geo.includes(nid)) {
            const area = groupAreaById.get(group.id) ?? Number.POSITIVE_INFINITY;
            if (area < bestArea) {
              bestArea = area;
              assignedGroupId = group.id;
            }
          }
        }
      }
      if (assignedGroupId !== undefined) {
        groupIdOf.set(nid, assignedGroupId);
        groupMembersByGroupId.get(assignedGroupId)?.push(nid);
      }
    }
  }

  return {
    targetIds,
    targetSet,
    allOut,
    allIn,
    primaryOut,
    primaryIn,
    maxLabelWidthByPair,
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
 * 策略 0：经典架构层级分层（入口层 -> 业务服务层 -> 独立数据/消息基础设施层；L3 自动按 Handler/Domain/Worker+Repo 整洁架构分层）
 * 让业务调用流严格自左向右（或自上向下）推进，基础设施存储与事件总线独立成列，避免“4 张混杂卡挤在同一列 + 同列垂直绕线”。
 */
function assignArchitecturalLayers(
  model: SemanticModel,
  graph: LayoutGraph,
): Map<string, number> {
  const layerOf = new Map<string, number>();
  const { targetIds, primaryOut, primaryIn, allIn, allOut } = graph;

  // L3 服务内部组件视图（全部或绝大多数为 component）：按 Clean Architecture 职责 + 边方向智能分层
  const compCount = targetIds.filter((id) => model.entities[id]?.kind === 'component').length;
  if (compCount > 0 && compCount >= Math.ceil(targetIds.length * 0.7)) {
    const hasEdges = targetIds.some(
      (id) => (primaryOut.get(id)?.size ?? 0) > 0 || (primaryIn.get(id)?.size ?? 0) > 0,
    );
    for (const id of targetIds) {
      const ent = model.entities[id];
      const rank =
        ent?.kind === 'component'
          ? componentSubRank(ent)
          : Math.min(2, rolePriorityRank(ent?.kind ?? 'component'));
      layerOf.set(id, rank);
    }
    if (hasEdges) {
      // 按主干边顺推 2 轮，让显式调用链方向优先于静态命名（限制在 0..3 层）
      for (let iter = 0; iter < 2; iter += 1) {
        for (const u of targetIds) {
          const lu = layerOf.get(u) ?? 0;
          for (const v of primaryOut.get(u) ?? []) {
            if (primaryOut.get(v)?.has(u)) continue;
            const lv = layerOf.get(v) ?? 0;
            if (lv <= lu && lu < 3) {
              layerOf.set(v, lu + 1);
            }
          }
        }
      }
    }
    return layerOf;
  }

  // 1. 入口层（gateway / 上游入度为 0 或有出边的 external）固定在 Tier 0；
  // 下游第三方终端（external 且 inDeg > 0 && outDeg === 0，如 阿里云 OpenAPI / 自建 Redis / 通知通道）
  // 绝不拉回最左侧入口列，而是留在下游按调用方推至右侧。
  const entryIds: string[] = [];
  const entrySet = new Set<string>();
  for (const id of targetIds) {
    const kind = model.entities[id]?.kind;
    if (kind === 'external' || kind === 'gateway') {
      const inCount = allIn.get(id)?.size ?? 0;
      const outCount = primaryOut.get(id)?.size ?? 0;
      if (kind === 'external' && inCount > 0 && outCount === 0) {
        continue;
      }
      const hasInFromService = Array.from(allIn.get(id) ?? []).some((srcId) => {
        const sk = model.entities[srcId]?.kind;
        return sk === 'service' || sk === 'component';
      });
      if (kind === 'gateway' && hasInFromService && outCount === 0) {
        continue;
      }
      layerOf.set(id, 0);
      entryIds.push(id);
      entrySet.add(id);
    }
  }

  // 若存在上游前端/客户端服务（inDeg === 0 且唯一出边指向同分组的 Tier 0 gateway），归入入口列 Tier 0；
  // 若前端位于分组外而网关位于业务域框内，则绝不强行合并同列，保持前端贴左对齐业务域框。
  for (const id of targetIds) {
    if (layerOf.has(id)) continue;
    const inCount = allIn.get(id)?.size ?? 0;
    const outs = Array.from(primaryOut.get(id) ?? []);
    if (
      inCount === 0 &&
      outs.length === 1 &&
      outs[0] !== undefined &&
      entrySet.has(outs[0]) &&
      model.entities[outs[0]]?.kind === 'gateway' &&
      (graph.groupIdOf.get(id) ?? '') === (graph.groupIdOf.get(outs[0]) ?? '')
    ) {
      layerOf.set(id, 0);
      entryIds.push(id);
      entrySet.add(id);
    }
  }

  // 2. 业务服务 / 组件 / 平台域（domain）从入口做 BFS 最短跳数分层（不含 database / cache / queue / 下游 external）
  const distFromEntry = new Map<string, number>();
  const bfs: string[] = [];
  if (entryIds.length > 0) {
    for (const id of entryIds) {
      distFromEntry.set(id, 0);
      bfs.push(id);
    }
  } else {
    const svcSeeds = targetIds
      .filter((id) => {
        const k = model.entities[id]?.kind;
        return (
          (k === 'service' || k === 'component' || k === 'domain') &&
          (primaryIn.get(id)?.size ?? 0) === 0
        );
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
      if (vk === 'database' || vk === 'cache' || vk === 'queue' || vk === 'external') continue;
      if (!distFromEntry.has(v)) {
        distFromEntry.set(v, du + 1);
        bfs.push(v);
      }
    }
  }

  const maxTierCap = graph.groupIdOf.size > 0 ? 3 : 4;
  const serviceIds: string[] = [];
  for (const id of targetIds) {
    if (layerOf.has(id)) continue;
    const kind = model.entities[id]?.kind ?? 'service';
    if (kind === 'service' || kind === 'component' || kind === 'domain') {
      serviceIds.push(id);
      const d = distFromEntry.get(id);
      if (d !== undefined) {
        layerOf.set(id, Math.max(1, Math.min(maxTierCap, d)));
      } else {
        const hasUpstream = (primaryIn.get(id)?.size ?? 0) > 0;
        layerOf.set(id, hasUpstream ? 2 : 1);
      }
    }
  }

  // 仅对“非入口网关直连”的纯下游内部服务/域推进层级
  const directlyCalledByEntry = new Set<string>();
  for (const eid of entryIds) {
    for (const v of primaryOut.get(eid) ?? []) {
      directlyCalledByEntry.add(v);
    }
  }
  for (let pass = 0; pass < 2; pass += 1) {
    for (const u of serviceIds) {
      const lu = layerOf.get(u) ?? 1;
      for (const v of primaryOut.get(u) ?? []) {
        const vk = model.entities[v]?.kind;
        if (vk !== 'service' && vk !== 'component' && vk !== 'domain') continue;
        if (primaryOut.get(v)?.has(u)) continue;
        if (directlyCalledByEntry.has(v)) continue;
        const lv = layerOf.get(v) ?? 1;
        if (lv === lu && lu < maxTierCap) {
          layerOf.set(v, lu + 1);
        }
      }
    }
  }

  let maxServiceTier = 1;
  for (const id of serviceIds) {
    maxServiceTier = Math.max(maxServiceTier, layerOf.get(id) ?? 1);
  }

  // 3. 基础设施骨干层（database / cache / queue / 下游 external 终端）：
  const infraIds = targetIds.filter((id) => !layerOf.has(id));
  const useDedicatedInfraColumn = serviceIds.length >= 2 && maxServiceTier <= 2;
  let maxExternalSinkTier = 0;
  for (const id of infraIds) {
    const callers = Array.from(allIn.get(id) ?? []).filter((c) => layerOf.has(c));
    const consumers = Array.from(allOut.get(id) ?? []).filter((c) => layerOf.has(c));
    let maxCaller = 1;
    for (const c of callers) {
      maxCaller = Math.max(maxCaller, layerOf.get(c) ?? 1);
    }
    let assigned: number;
    if (useDedicatedInfraColumn) {
      assigned = Math.max(maxServiceTier + 1, maxCaller + 1);
    } else if (callers.length > 0) {
      assigned = maxCaller + 1;
    } else if (consumers.length > 0) {
      let minCons = maxServiceTier;
      for (const c of consumers) {
        minCons = Math.min(minCons, layerOf.get(c) ?? maxServiceTier);
      }
      assigned = Math.max(0, minCons - 1);
    } else {
      assigned = maxServiceTier + 1;
    }
    layerOf.set(id, assigned);
    if (model.entities[id]?.kind === 'external' && callers.length > 0 && consumers.length === 0) {
      maxExternalSinkTier = Math.max(maxExternalSinkTier, assigned);
    }
  }
  // 若存在右侧统一的外部目标列（>= 2 个下游 external 终端），将扇出枢纽直连的外部目标（如 Prometheus -> 自建 MinIO）
  // 对齐到同一右侧外部目标列，保持右侧外部系统整齐成列。
  if (maxExternalSinkTier >= 3) {
    const rightmostExtSinks = infraIds.filter(
      (id) => model.entities[id]?.kind === 'external' && layerOf.get(id) === maxExternalSinkTier,
    );
    if (rightmostExtSinks.length >= 2) {
      for (const id of infraIds) {
        if (model.entities[id]?.kind !== 'external') continue;
        if ((allOut.get(id)?.size ?? 0) > 0) continue;
        const callers = Array.from(allIn.get(id) ?? []);
        if (callers.length !== 1) continue;
        const callerId = callers[0];
        if (callerId === undefined) continue;
        const callerLayer = layerOf.get(callerId) ?? 0;
        const callerForwardOut = Array.from(allOut.get(callerId) ?? []).filter(
          (t) => (layerOf.get(t) ?? 0) > callerLayer,
        );
        if (callerLayer >= 2 && callerForwardOut.length >= 3) {
          layerOf.set(id, maxExternalSinkTier);
        }
      }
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
      // 优先将 MQ 置于生产者下游一层，避免与生产者挤在同一列产生垂直绕线
      const consumerLayers = consumers.map((c) => layerOf.get(c) ?? 2);
      const maxCons = consumerLayers.length > 0 ? Math.max(...consumerLayers) : maxProd;
      const targetTier =
        maxProd >= 3 && maxCons <= maxProd ? maxProd : Math.min(4, maxProd + 1);
      layerOf.set(id, targetTier);
    } else if (consumers.length > 0) {
      let minCons = 2;
      for (const c of consumers) {
        minCons = Math.min(minCons, layerOf.get(c) ?? 2);
      }
      layerOf.set(id, Math.max(0, minCons - 1));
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

  // 3. VisualGroup 分组连续性（强力避免同一分组被非成员撕裂）
  const seenGroups = new Set<string>();
  let prevGroup = '';
  for (const id of layer) {
    const g = graph.groupIdOf.get(id) ?? '';
    if (g !== '' && g !== prevGroup && seenGroups.has(g)) {
      cost += 120;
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
function runClusterAutoLayout(
  model: SemanticModel,
  view: ViewDocument,
  direction: LayoutDirection,
  options: AutoLayoutOptions,
): AutoLayoutResult {
  const lod: LodLevel = options.lod ?? resolveViewLayoutLod(view);
  const gridSize = Math.max(1, options.gridSize ?? 20);
  const originX = options.originX ?? 80;
  const originY = options.originY ?? 80;
  const populateMissing = options.populateMissing === true;
  const keepPinned = options.keepPinned === true;
  const resetWaypoints = options.resetWaypoints !== false;
  const innerGapX = Math.max(36, options.nodeGap ?? (view.kind === 'er' ? 56 : 64));
  const innerGapY = Math.max(36, options.nodeGap ?? (view.kind === 'er' ? 52 : 60));
  const clusterGap = Math.max(88, options.layerGap ?? 112);

  const nextNodes: Record<string, NodeProjection> = {};
  for (const [nid, proj] of Object.entries(view.nodes)) {
    nextNodes[nid] = { ...proj };
  }

  let addedCount = 0;
  if (populateMissing) {
    for (const ent of Object.values(model.entities).sort((a, b) => compareAscii(a.id, b.id))) {
      if (nextNodes[ent.id] !== undefined) continue;
      if (isEntityEligibleForView(model, view, ent)) {
        nextNodes[ent.id] = { x: originX, y: originY };
        addedCount += 1;
      }
    }
  }

  const allNodeIds = Object.keys(nextNodes)
    .filter((id) => model.entities[id] !== undefined)
    .sort(compareAscii);
  const pinnedIds = new Set<string>(
    keepPinned ? allNodeIds.filter((id) => nextNodes[id]?.pinned === true) : [],
  );
  const movableIds = allNodeIds.filter((id) => !pinnedIds.has(id));
  if (movableIds.length === 0) {
    return { view: { ...view, nodes: nextNodes }, movedCount: 0, addedCount, layerCount: 0, direction, lod, clusterCount: 0 };
  }

  const relatedMemberIds = collectViewRelatedMemberIds(model, { ...view, nodes: nextNodes });
  const sizeById = new Map<string, { width: number; height: number }>();
  for (const id of allNodeIds) {
    const ent = model.entities[id]!;
    const proj = nextNodes[id];
    const effLod = resolveEffectiveLod(lod, proj?.lodOverride);
    const bounds = measureCardBounds(
      ent,
      0,
      0,
      effLod,
      proj?.collapsed === true,
      view.kind === 'er' && relatedMemberIds.size > 0 ? relatedMemberIds : undefined,
    );
    sizeById.set(id, {
      width: proj?.width ?? bounds.width,
      height: proj?.height ?? bounds.height,
    });
  }

  // 构建无向邻接表，先按真实关系连通分量分簇（ER 按外键/血缘关联聚簇，架构按调用聚簇）
  const movableSet = new Set(movableIds);
  const adj = new Map<string, Set<string>>();
  const degree = new Map<string, number>();
  for (const id of movableIds) {
    adj.set(id, new Set());
    degree.set(id, 0);
  }
  for (const rel of Object.values(model.relations)) {
    const s = rel.source.entityId;
    const t = rel.target.entityId;
    if (s === t || !movableSet.has(s) || !movableSet.has(t)) continue;
    adj.get(s)!.add(t);
    adj.get(t)!.add(s);
    degree.set(s, (degree.get(s) ?? 0) + 1);
    degree.set(t, (degree.get(t) ?? 0) + 1);
  }

  const visited = new Set<string>();
  const rawComponents: string[][] = [];
  for (const id of movableIds) {
    if (visited.has(id)) continue;
    const comp: string[] = [];
    const queue = [id];
    visited.add(id);
    while (queue.length > 0) {
      const cur = queue.shift()!;
      comp.push(cur);
      const neighbors = Array.from(adj.get(cur) ?? []).sort(compareAscii);
      for (const nxt of neighbors) {
        if (!visited.has(nxt)) {
          visited.add(nxt);
          queue.push(nxt);
        }
      }
    }
    rawComponents.push(comp);
  }

  // 将孤立单节点按所属父容器（数据库/业务域）或 schemaName 聚成同类簇，避免孤表四散
  const multiClusters: string[][] = [];
  const isolatedBuckets = new Map<string, string[]>();
  for (const comp of rawComponents) {
    if (comp.length >= 2) {
      multiClusters.push(comp);
    } else {
      const onlyId = comp[0]!;
      const ent = model.entities[onlyId];
      const schemaBucket =
        ent?.kind === 'table' && ent.spec?.schemaName !== undefined
          ? `schema:${ent.spec.schemaName}`
          : undefined;
      const key =
        ent?.parentId !== undefined
          ? `parent:${ent.parentId}`
          : schemaBucket ?? `kind:${ent?.kind ?? 'misc'}`;
      const bucket = isolatedBuckets.get(key) ?? [];
      bucket.push(onlyId);
      isolatedBuckets.set(key, bucket);
    }
  }
  const clusters: string[][] = [
    ...multiClusters.sort((a, b) => b.length - a.length || compareAscii(a[0]!, b[0]!)),
    ...Array.from(isolatedBuckets.entries())
      .sort(([a], [b]) => compareAscii(a, b))
      .map(([, ids]) => ids.sort(compareAscii)),
  ];

  // 为每个簇内部生成紧凑无重叠局部坐标（按枢纽度降序 + BFS 邻近排序）
  interface LaidOutCluster {
    width: number;
    height: number;
    positions: Array<{ id: string; relX: number; relY: number; width: number; height: number }>;
  }
  const laidOutClusters: LaidOutCluster[] = [];

  for (const cluster of clusters) {
    // 按度数最高节点起 BFS 排序，使强关联实体在簇内紧邻
    const seed = [...cluster].sort(
      (a, b) => (degree.get(b) ?? 0) - (degree.get(a) ?? 0) || compareAscii(a, b),
    )[0]!;
    const ordered: string[] = [];
    const seen = new Set<string>([seed]);
    const q = [seed];
    while (q.length > 0) {
      const cur = q.shift()!;
      ordered.push(cur);
      const nexts = Array.from(adj.get(cur) ?? [])
        .filter((n) => !seen.has(n))
        .sort((a, b) => (degree.get(b) ?? 0) - (degree.get(a) ?? 0) || compareAscii(a, b));
      for (const n of nexts) {
        seen.add(n);
        q.push(n);
      }
    }
    for (const id of cluster.sort(compareAscii)) {
      if (!seen.has(id)) ordered.push(id);
    }

    const cols =
      direction === 'TB'
        ? Math.max(1, Math.min(4, Math.ceil(Math.sqrt(ordered.length))))
        : Math.max(1, Math.min(3, Math.ceil(Math.sqrt(ordered.length * 1.25))));
    const rows = Math.ceil(ordered.length / cols);
    const colWidths = new Array<number>(cols).fill(0);
    const rowHeights = new Array<number>(rows).fill(0);

    ordered.forEach((id, idx) => {
      const r = Math.floor(idx / cols);
      const c = idx % cols;
      const sz = sizeById.get(id)!;
      colWidths[c] = Math.max(colWidths[c]!, sz.width);
      rowHeights[r] = Math.max(rowHeights[r]!, sz.height);
    });

    const colOffsets = new Array<number>(cols).fill(0);
    for (let c = 1; c < cols; c += 1) {
      colOffsets[c] = colOffsets[c - 1]! + colWidths[c - 1]! + innerGapX;
    }
    const rowOffsets = new Array<number>(rows).fill(0);
    for (let r = 1; r < rows; r += 1) {
      rowOffsets[r] = rowOffsets[r - 1]! + rowHeights[r - 1]! + innerGapY;
    }

    const positions: LaidOutCluster['positions'] = [];
    let maxW = 0;
    let maxH = 0;
    ordered.forEach((id, idx) => {
      const r = Math.floor(idx / cols);
      const c = idx % cols;
      const sz = sizeById.get(id)!;
      const relX = colOffsets[c]!;
      const relY = rowOffsets[r]!;
      positions.push({ id, relX, relY, width: sz.width, height: sz.height });
      maxW = Math.max(maxW, relX + sz.width);
      maxH = Math.max(maxH, relY + sz.height);
    });
    laidOutClusters.push({ width: maxW, height: maxH, positions });
  }

  // 将所有簇块按目标宽屏比例（~1.5）执行 2D 行货架打包，确保整图紧凑且簇界清晰
  const totalArea = laidOutClusters.reduce(
    (sum, c) => sum + (c.width + clusterGap) * (c.height + clusterGap),
    0,
  );
  const maxSingleClusterW = Math.max(...laidOutClusters.map((c) => c.width), 320);
  const targetRowWidth = Math.max(maxSingleClusterW, Math.round(Math.sqrt(totalArea * 1.45)));

  const occupiedRects: Rect[] = [];
  for (const pid of pinnedIds) {
    const p = nextNodes[pid]!;
    const sz = sizeById.get(pid)!;
    occupiedRects.push({ x: p.x, y: p.y, width: sz.width, height: sz.height });
  }

  let cursorX = originX;
  let cursorY = originY;
  let shelfHeight = 0;
  let movedCount = 0;

  for (const cl of laidOutClusters) {
    if (cursorX > originX && cursorX + cl.width > originX + targetRowWidth) {
      cursorX = originX;
      cursorY += shelfHeight + clusterGap;
      shelfHeight = 0;
    }
    for (const item of cl.positions) {
      let x = snapToGrid(cursorX + item.relX, gridSize);
      let y = snapToGrid(cursorY + item.relY, gridSize);
      if (occupiedRects.length > 0) {
        const slot = findNonOverlappingNodePosition({
          preferredX: x,
          preferredY: y,
          width: item.width,
          height: item.height,
          existingRects: occupiedRects,
          gapX: 24,
          gapY: 24,
          gridSize,
        });
        x = slot.x;
        y = slot.y;
      }
      occupiedRects.push({ x, y, width: item.width, height: item.height });
      const prev = view.nodes[item.id];
      if (prev === undefined || prev.x !== x || prev.y !== y) {
        movedCount += 1;
      }
      nextNodes[item.id] = { ...nextNodes[item.id]!, x, y };
    }
    cursorX += cl.width + clusterGap;
    shelfHeight = Math.max(shelfHeight, cl.height);
  }

  let nextEdges = view.edges;
  if (resetWaypoints && view.edges !== undefined) {
    const cleaned: Record<string, EdgeProjection> = {};
    for (const [eid, ep] of Object.entries(view.edges)) {
      const rest: EdgeProjection = { ...ep };
      delete rest.waypoints;
      if (Object.keys(rest).length > 0) cleaned[eid] = rest;
    }
    nextEdges = Object.keys(cleaned).length > 0 ? cleaned : undefined;
  }

  const nextView: ViewDocument = {
    ...view,
    nodes: nextNodes,
  };
  if (nextEdges !== undefined) {
    nextView.edges = nextEdges;
  } else {
    delete nextView.edges;
  }

  const distinctAxisSlots = new Set<number>();
  for (const id of movableIds) {
    const pos = nextNodes[id];
    if (pos !== undefined) {
      distinctAxisSlots.add(direction === 'LR' ? pos.x : pos.y);
    }
  }

  return {
    view: nextView,
    movedCount,
    addedCount,
    layerCount: Math.max(distinctAxisSlots.size, laidOutClusters.length),
    direction,
    lod,
    clusterCount: laidOutClusters.length,
  };
}

function runConcreteAutoLayout(
  model: SemanticModel,
  view: ViewDocument,
  direction: LayoutDirection,
  strategy: ConcreteStrategy,
  options: AutoLayoutOptions,
): AutoLayoutResult {
  if (strategy === 'cluster') {
    return runClusterAutoLayout(model, view, direction, options);
  }
  if (strategy === 'compact') {
    const compactOpts: AutoLayoutOptions = {
      ...options,
      layerGap: options.layerGap ?? (direction === 'LR' ? 96 : 80),
      nodeGap: options.nodeGap ?? 32,
    };
    return view.kind === 'er'
      ? runClusterAutoLayout(model, view, direction, compactOpts)
      : runConcreteAutoLayout(model, view, direction, 'compact_bfs', compactOpts);
  }
  const lod: LodLevel = options.lod ?? resolveViewLayoutLod(view);
  const defaultLayerGap =
    lod === 'macro'
      ? direction === 'LR'
        ? 110
        : 84
      : direction === 'LR'
        ? 150
        : 120;
  const defaultNodeGap =
    lod === 'macro'
      ? direction === 'LR'
        ? 36
        : 42
      : direction === 'LR'
        ? 56
        : 64;
  const layerGap = Math.max(40, options.layerGap ?? defaultLayerGap);
  const nodeGap = Math.max(24, options.nodeGap ?? defaultNodeGap);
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
  const validSet = new Set(validIds);
  const directConnectedDomainIds = new Set<string>();
  for (const rel of Object.values(model.relations)) {
    const s = rel.source.entityId;
    const t = rel.target.entityId;
    if (!validSet.has(s) || !validSet.has(t) || s === t) continue;
    if (model.entities[s]?.kind === 'domain') directConnectedDomainIds.add(s);
    if (model.entities[t]?.kind === 'domain') directConnectedDomainIds.add(t);
  }
  const hasVisibleChildDomainIds = new Set<string>();
  for (const id of validIds) {
    const p = model.entities[id]?.parentId;
    if (p !== undefined && validSet.has(p) && model.entities[p]?.kind === 'domain') {
      hasVisibleChildDomainIds.add(p);
    }
  }
  // 仅将未直接连线（或作为容器包裹可见子节点）的 domain 节点放入容器/托盘区；
  // 凡直接参与连线的 domain 卡片（如 Prometheus / Alertmanager / Exporter）必须作为一等公民参与主干分层！
  const domainIds = validIds.filter(
    (id) =>
      model.entities[id]?.kind === 'domain' &&
      (!directConnectedDomainIds.has(id) || hasVisibleChildDomainIds.has(id)),
  );
  const domainContainerSet = new Set(domainIds);
  const contentIds = validIds.filter((id) => !domainContainerSet.has(id));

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

  // 0. 分组泳道隔离排版：若视图存在 >= 2 个非空 VisualGroup（如多业务域），或存在 1 个非空分组且画布
  // 同时包含域外节点（如 L1 网关/消息总线 + 单业务域），各分组内部独立执行分层排版，域外节点按上下游方向
  // 贴靠域外侧，从数学上彻底杜绝域外节点被视觉吞并进域框或跨框拉扯重叠。
  if (
    !keepPinned &&
    view.visualGroups !== undefined &&
    view.visualGroups.length >= 1
  ) {
    const nonEmptyGroups = view.visualGroups.filter((g) => {
      const members = (graph.groupMembersByGroupId.get(g.id) ?? []).filter((mid) =>
        graph.targetSet.has(mid),
      );
      return members.length > 0;
    });
    const groupedNodeIds = new Set<string>();
    for (const g of nonEmptyGroups) {
      for (const mid of graph.groupMembersByGroupId.get(g.id) ?? []) {
        if (graph.targetSet.has(mid)) groupedNodeIds.add(mid);
      }
    }
    if (
      nonEmptyGroups.length >= 2 ||
      (nonEmptyGroups.length === 1 && groupedNodeIds.size < targetIds.length)
    ) {
      return runGroupPartitionedAutoLayout(
        model,
        view,
        nextNodes,
        targetIds,
        domainIds,
        contentIds,
        addedCount,
        graph,
        nonEmptyGroups,
        direction,
        strategy,
        options,
      );
    }
  }

  // 1. 混合图拆分主干连通图与孤立/未连线草稿节点：
  // 当图内既有连通主干又有未连线草稿卡时，孤立节点不混入主干拓扑层，杜绝漂浮在空白天空；
  // 若全图均无连线（如初建 L3 组件图 Handler->Domain->Repo 或纯扁平表清单），则仍按语义分层排布。
  const hasEdgeInGraph = (id: string): boolean =>
    (graph.allIn.get(id)?.size ?? 0) > 0 || (graph.allOut.get(id)?.size ?? 0) > 0;
  const rawIsolatedIds = targetIds.filter(
    (id) => !hasEdgeInGraph(id) && !graph.groupIdOf.has(id),
  );
  const rawConnectedIds = targetIds.filter(
    (id) => hasEdgeInGraph(id) || graph.groupIdOf.has(id),
  );
  const separateIsolated = rawConnectedIds.length > 0 && rawIsolatedIds.length > 0;
  const isolatedIds = separateIsolated ? rawIsolatedIds : [];
  const mainLayerIds = separateIsolated ? rawConnectedIds : targetIds;

  // 1b. 按选定策略对主干节点分层
  const layerOf =
    strategy === 'layered'
      ? view.kind === 'er'
        ? assignTopoLayers(model, view, graph)
        : assignArchitecturalLayers(model, graph)
      : strategy === 'architectural' && view.kind !== 'er'
        ? assignArchitecturalLayers(model, graph)
        : strategy === 'semantic' && view.kind !== 'er'
          ? assignSemanticLayers(model, graph)
          : strategy === 'topo'
            ? assignTopoLayers(model, view, graph)
            : assignCompactBfsLayers(model, view, graph);

  // 1c. 纵列卫星折叠（Vertical Satellite Stacking）：
  // 在 LR 架构分层图中，将「单宿主专属存储（DB/Cache）、单宿主回流子系统（如 Alertmanager）、
  // 中游核心服务专属通知出口（external）以及唯一上游前端->网关」折叠至宿主同列上下方，
  // 呈现类似 Stripe / Apple 架构图的清晰纵列结构，大幅减少跨列长绕线。
  interface VerticalSatelliteMeta {
    hostId: string;
    position: 'above' | 'below';
    priority: number;
  }
  const verticalSatellites = new Map<string, VerticalSatelliteMeta>();
  if (
    strategy === 'layered' &&
    direction === 'LR' &&
    view.kind === 'architecture' &&
    graph.groupIdOf.size === 0 &&
    mainLayerIds.length >= 6
  ) {
    const distinctLayers = new Set<number>();
    let maxInitialLayer = 0;
    for (const id of mainLayerIds) {
      const l = layerOf.get(id) ?? 0;
      distinctLayers.add(l);
      if (l > maxInitialLayer) maxInitialLayer = l;
    }

    if (distinctLayers.size >= 3) {
      const belowCountByHost = new Map<string, number>();

      // Case A: 唯一上游入口前端 -> 网关（如 tenant-web ↓ saas-gateway），同列置于网关正上方
      for (const id of mainLayerIds) {
        if ((graph.allIn.get(id)?.size ?? 0) !== 0) continue;
        const outs = Array.from(graph.allOut.get(id) ?? []);
        if (outs.length !== 1) continue;
        const gwId = outs[0];
        if (gwId === undefined || model.entities[gwId]?.kind !== 'gateway') continue;
        const gwIns = Array.from(graph.allIn.get(gwId) ?? []);
        if (gwIns.length === 1 && gwIns[0] === id && (graph.allOut.get(gwId)?.size ?? 0) > 0) {
          const gwLayer = layerOf.get(gwId) ?? 0;
          layerOf.set(id, gwLayer);
          verticalSatellites.set(id, { hostId: gwId, position: 'above', priority: 0 });
        }
      }

      // Case B: 中游节点的专属垂直卫星（DB/Cache、回流子系统、中游通知 external）
      const candidates = [...mainLayerIds].sort((a, b) => {
        const ka = model.entities[a]?.kind ?? 'service';
        const kb = model.entities[b]?.kind ?? 'service';
        const prio = (k: string): number =>
          k === 'database' || k === 'cache' ? 1 : k === 'domain' || k === 'service' ? 2 : 3;
        return prio(ka) - prio(kb) || compareAscii(a, b);
      });

      for (const id of candidates) {
        if (verticalSatellites.has(id)) continue;
        const ent = model.entities[id];
        if (ent === undefined) continue;
        const callers = Array.from(graph.allIn.get(id) ?? []).filter((c) => c !== id);
        if (callers.length !== 1) continue;
        const hostId = callers[0];
        if (hostId === undefined || verticalSatellites.has(hostId)) continue;
        const hostLayer = layerOf.get(hostId);
        if (hostLayer === undefined) continue;
        if ((belowCountByHost.get(hostId) ?? 0) >= 2) continue;

        // 统计宿主除本节点之外的前向出边（确保宿主本身有继续向右推进的下游主干）
        const hostForwardTargets = Array.from(graph.allOut.get(hostId) ?? []).filter((t) => {
          if (t === id) return false;
          const tl = layerOf.get(t);
          return tl !== undefined && tl > hostLayer;
        });
        if (hostForwardTargets.length === 0) continue;

        const outs = Array.from(graph.allOut.get(id) ?? []).filter((o) => o !== id);
        const nonReciprocalOuts = outs.filter((o) => o !== hostId);

        // B1: 专属 database / cache（无外部下游出边，或仅双向连回宿主）
        if ((ent.kind === 'database' || ent.kind === 'cache') && nonReciprocalOuts.length === 0) {
          layerOf.set(id, hostLayer);
          verticalSatellites.set(id, { hostId, position: 'below', priority: 1 });
          belowCountByHost.set(hostId, (belowCountByHost.get(hostId) ?? 0) + 1);
          continue;
        }

        // B2: 回流型辅助子系统（如 Alertmanager：唯一上游为 host，且自身全部出边仅回指 hostLayer 或更早列）
        if (
          nonReciprocalOuts.length > 0 &&
          nonReciprocalOuts.every((o) => {
            const ol = layerOf.get(o);
            return ol !== undefined && ol <= hostLayer;
          })
        ) {
          layerOf.set(id, hostLayer);
          verticalSatellites.set(id, { hostId, position: 'below', priority: 2 });
          belowCountByHost.set(hostId, (belowCountByHost.get(hostId) ?? 0) + 1);
          continue;
        }

        // B3: 中游核心枢纽的专属通知/外呼终端（external 无出边，宿主为上游核心服务而非大扇出采集枢纽，
        //     且宿主右侧至少还有 2 列更深下游，区分「monitor-service -> 通知通道」与「Prometheus -> 自建 MinIO」）
        if (
          ent.kind === 'external' &&
          outs.length === 0 &&
          maxInitialLayer - hostLayer >= 2 &&
          hostForwardTargets.length <= 3
        ) {
          layerOf.set(id, hostLayer);
          verticalSatellites.set(id, { hostId, position: 'below', priority: 3 });
          belowCountByHost.set(hostId, (belowCountByHost.get(hostId) ?? 0) + 1);
        }
      }
    }
  }

  let layers = buildCompactLayers(mainLayerIds, layerOf);

  // 2. 层内排序（交叉最小化 + 同层邻接 + 分组连续）
  orderNodesWithinLayers(model, layers, graph);

  // 3. 精确卡片尺寸
  const relatedMemberIds = collectViewRelatedMemberIds(model, { nodes: nextNodes });
  const sizeById = new Map<string, { width: number; height: number }>();
  for (const id of targetIds) {
    const ent = model.entities[id];
    const np = nextNodes[id];
    if (ent === undefined || np === undefined) continue;
    const effLod = resolveEffectiveLod(lod, np.lodOverride);
    const measured = measureCardBounds(
      ent,
      0,
      0,
      effLod,
      np.collapsed ?? false,
      relatedMemberIds,
    );
    sizeById.set(id, {
      width: np.width ?? measured.width,
      height: np.height ?? measured.height,
    });
  }

  // 4. 自适应边密度 + 标签宽度走廊间距 + Brandes-Köpf 四向主干拉直 / 多轮松弛
  const isLR = direction === 'LR';
  const maxNodesInAnyLayer = layers.reduce((m, l) => Math.max(m, l.length), 0);
  const effectiveNodeGap =
    options.nodeGap !== undefined
      ? nodeGap
      : isLR && layers.length >= 4 && maxNodesInAnyLayer <= 2
        ? Math.max(nodeGap, 116)
        : isLR && layers.length >= 4 && maxNodesInAnyLayer === 3
          ? Math.max(nodeGap, 78)
          : nodeGap;
  const primarySize = (id: string): number =>
    isLR ? (sizeById.get(id)?.width ?? 224) : (sizeById.get(id)?.height ?? 88);
  const secondarySize = (id: string): number =>
    isLR ? (sizeById.get(id)?.height ?? 88) : (sizeById.get(id)?.width ?? 224);

  // 同一层相邻节点跨 VisualGroup / 跨 Domain 时自动增加视觉呼吸分隔
  const extraGroupGap = isLR ? 44 : 48;
  const gapBetweenInLayer = (prevId: string, currId: string): number => {
    const gPrev = graph.groupIdOf.get(prevId) ?? '';
    const gCurr = graph.groupIdOf.get(currId) ?? '';
    if (gPrev !== gCurr && (gPrev !== '' || gCurr !== '')) {
      return effectiveNodeGap + extraGroupGap;
    }
    const pPrev = model.entities[prevId]?.parentId ?? '';
    const pCurr = model.entities[currId]?.parentId ?? '';
    if (pPrev !== pCurr && (pPrev !== '' || pCurr !== '')) {
      return effectiveNodeGap + Math.round(extraGroupGap * 0.75);
    }
    return effectiveNodeGap;
  };

  // ELK-Layered 策略：对跨多层长边注入虚拟占位节点（Dummy Nodes）并执行 Brandes-Köpf 四向平衡中位数对齐
  let bkSecPosOf: Map<string, number> | null = null;
  if (strategy === 'layered' && layers.length >= 2) {
    const bkRes = runSugiyamaDummyAndBrandesKopf({
      layers,
      allOut: graph.allOut,
      nodeSecondarySize: secondarySize,
      gapBetween: gapBetweenInLayer,
      groupKeyOf: (id) => graph.groupIdOf.get(id) ?? model.entities[id]?.parentId ?? '',
      dummyCorridorThickness: isLR ? 28 : 34,
    });
    layers = bkRes.orderedLayers;
    bkSecPosOf = bkRes.secPosOf;

    // 纵列卫星有序紧贴宿主：确保 above 卫星紧贴宿主上方，below 卫星按优先级紧贴宿主下方，避免同列倒置
    if (verticalSatellites.size > 0) {
      const aboveByHost = new Map<string, string[]>();
      const belowByHost = new Map<string, string[]>();
      for (const [satId, meta] of verticalSatellites.entries()) {
        const targetMap = meta.position === 'above' ? aboveByHost : belowByHost;
        const list = targetMap.get(meta.hostId) ?? [];
        list.push(satId);
        targetMap.set(meta.hostId, list);
      }
      for (const list of aboveByHost.values()) {
        list.sort((a, b) => (verticalSatellites.get(a)?.priority ?? 0) - (verticalSatellites.get(b)?.priority ?? 0) || compareAscii(a, b));
      }
      for (const list of belowByHost.values()) {
        list.sort((a, b) => (verticalSatellites.get(a)?.priority ?? 0) - (verticalSatellites.get(b)?.priority ?? 0) || compareAscii(a, b));
      }

      for (let l = 0; l < layers.length; l += 1) {
        const layer = layers[l];
        if (layer === undefined || layer.length <= 1) continue;
        const hasSat = layer.some((id) => verticalSatellites.has(id));
        if (!hasSat) continue;
        const layerSet = new Set(layer);
        const reordered: string[] = [];
        for (const id of layer) {
          if (verticalSatellites.has(id)) continue;
          for (const ab of aboveByHost.get(id) ?? []) {
            if (layerSet.has(ab)) reordered.push(ab);
          }
          reordered.push(id);
          for (const bl of belowByHost.get(id) ?? []) {
            if (layerSet.has(bl)) reordered.push(bl);
          }
        }
        for (const id of layer) {
          if (!reordered.includes(id)) reordered.push(id);
        }
        layers[l] = reordered;

        // 围绕该列主宿主原 Y 位置重新紧致排布同列卡片，保证零重叠且垂直箭距舒朗
        const firstHost = reordered.find((id) => !verticalSatellites.has(id));
        const anchorY =
          firstHost !== undefined ? (bkSecPosOf.get(firstHost) ?? 0) : (bkSecPosOf.get(reordered[0] ?? '') ?? 0);
        const hostIdx = firstHost !== undefined ? reordered.indexOf(firstHost) : 0;
        const satGap = Math.max(effectiveNodeGap, 68);
        bkSecPosOf.set(reordered[hostIdx] ?? '', anchorY);
        // 向上排布 above 卫星
        for (let i = hostIdx - 1; i >= 0; i -= 1) {
          const id = reordered[i];
          const nextId = reordered[i + 1];
          if (id === undefined || nextId === undefined) continue;
          const nextY = bkSecPosOf.get(nextId) ?? 0;
          bkSecPosOf.set(id, nextY - satGap - secondarySize(id));
        }
        // 向下排布 below 卫星与其余节点
        for (let i = hostIdx + 1; i < reordered.length; i += 1) {
          const id = reordered[i];
          const prevId = reordered[i - 1];
          if (id === undefined || prevId === undefined) continue;
          const prevY = bkSecPosOf.get(prevId) ?? 0;
          const gap =
            verticalSatellites.get(id)?.hostId === prevId ||
            (verticalSatellites.get(id)?.hostId !== undefined &&
              verticalSatellites.get(id)?.hostId === verticalSatellites.get(prevId)?.hostId)
              ? satGap
              : gapBetweenInLayer(prevId, id);
          bkSecPosOf.set(id, prevY + secondarySize(prevId) + gap);
        }
      }
    }
  }

  // 记录最终层号（用于跨层边密度统计与动态走廊宽度计算）
  const finalLayerOf = new Map<string, number>();
  layers.forEach((layer, lIdx) => {
    for (const id of layer) {
      finalLayerOf.set(id, lIdx);
    }
  });

  const layerPrimarySpan = layers.map((layer) => {
    let maxS = isLR ? 180 : 84;
    for (const id of layer) {
      maxS = Math.max(maxS, primarySize(id));
    }
    return maxS;
  });

  const layerSecondarySpan = layers.map((layer) => {
    let sum = 0;
    for (let idx = 0; idx < layer.length; idx += 1) {
      const id = layer[idx];
      if (id === undefined) continue;
      sum += secondarySize(id);
      if (idx > 0) {
        const prevId = layer[idx - 1];
        sum += prevId !== undefined ? gapBetweenInLayer(prevId, id) : nodeGap;
      }
    }
    return sum;
  });

  // 按每对相邻层之间的边密度动态扩充走廊宽度（繁忙扇出通道自动留足协议标签空间，简单单边通道保持紧凑）
  const hasExplicitLayerGap = options.layerGap !== undefined;
  const layerPrimaryStart: number[] = [];
  let pCursor = isLR ? originX : originY;
  for (let l = 0; l < layers.length; l += 1) {
    layerPrimaryStart.push(pCursor);
    let adaptiveGap = layerGap;
    if (!hasExplicitLayerGap && l + 1 < layers.length) {
      let directEdges = 0;
      let bypassEdges = 0;
      let maxLabelPx = 0;
      for (const [u, outs] of graph.allOut.entries()) {
        const lu = finalLayerOf.get(u);
        if (lu === undefined) continue;
        for (const v of outs) {
          const lv = finalLayerOf.get(v);
          if (lv === undefined || lu === lv) continue;
          const lo = Math.min(lu, lv);
          const hi = Math.max(lu, lv);
          if (lo === l && hi === l + 1) {
            directEdges += 1;
            const pairKey = u < v ? `${u}\u0000${v}` : `${v}\u0000${u}`;
            const labelW = graph.maxLabelWidthByPair.get(pairKey) ?? 0;
            if (labelW > maxLabelPx) maxLabelPx = labelW;
          } else if (lo <= l && hi >= l + 1) {
            bypassEdges += 1;
          }
        }
      }
      const baseGap = isLR ? 112 : 100;
      const densityBonus = Math.min(
        110,
        Math.max(0, directEdges - 2) * 18 + bypassEdges * 14,
      );
      const labelFloor = isLR && maxLabelPx > 0 ? Math.min(220, maxLabelPx + 58) : 0;
      adaptiveGap = snapToGrid(Math.max(baseGap + densityBonus, labelFloor), gridSize);
    }
    pCursor = snapToGrid(pCursor + (layerPrimarySpan[l] ?? 200) + adaptiveGap, gridSize);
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

  if (bkSecPosOf !== null) {
    for (const [id, pos] of bkSecPosOf.entries()) {
      secPosOf.set(id, pos);
      secCenterOf.set(id, pos + secondarySize(id) / 2);
    }
  } else {
    // 落位锚点层（含分组呼吸间距）
    const anchorLayer = layers[anchorIdx] ?? [];
    let aCursor = 0;
    for (let i = 0; i < anchorLayer.length; i += 1) {
      const id = anchorLayer[i];
      if (id === undefined) continue;
      if (i > 0) {
        const prevId = anchorLayer[i - 1];
        aCursor += prevId !== undefined ? gapBetweenInLayer(prevId, id) : nodeGap;
      }
      const s = secondarySize(id);
      secPosOf.set(id, aCursor);
      secCenterOf.set(id, aCursor + s / 2);
      aCursor += s;
    }

    const placeLayerAligned = (layerIdx: number): void => {
      const layer = layers[layerIdx] ?? [];
      if (layer.length === 0) return;
      const totalSpan = layerSecondarySpan[layerIdx] ?? 0;
      const fallbackStart = Math.max(0, (maxSecSpan - totalSpan) / 2);

      const desiredStarts: number[] = [];
      let fallbackCursor = fallbackStart;
      for (let i = 0; i < layer.length; i += 1) {
        const id = layer[i];
        if (id === undefined) continue;
        if (i > 0) {
          const prevId = layer[i - 1];
          fallbackCursor += prevId !== undefined ? gapBetweenInLayer(prevId, id) : nodeGap;
        }
        const s = secondarySize(id);
        let weightedSum = 0;
        let totalWeight = 0;

        const accumulateNbr = (n: string): void => {
          const c = secCenterOf.get(n);
          const nl = finalLayerOf.get(n);
          if (c === undefined || nl === undefined || nl === layerIdx) return;
          // 紧邻层邻居赋予高权重 1.0，跨多层绕行边降权至 0.35，避免主干被长边拉歪
          const w = Math.abs(nl - layerIdx) === 1 ? 1.0 : 0.35;
          weightedSum += c * w;
          totalWeight += w;
        };

        for (const n of graph.allIn.get(id) ?? []) accumulateNbr(n);
        for (const n of graph.allOut.get(id) ?? []) accumulateNbr(n);

        if (totalWeight > 0) {
          const avgCenter = weightedSum / totalWeight;
          desiredStarts.push(avgCenter - s / 2);
        } else {
          desiredStarts.push(fallbackCursor);
        }
        fallbackCursor += s;
      }

      // 顺序防重叠排布（含分组呼吸间距）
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
          const gap = prevId !== undefined ? gapBetweenInLayer(prevId, id) : nodeGap;
          const prevEnd = prevStart + (prevId !== undefined ? secondarySize(prevId) : 88) + gap;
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

    // 初始由锚点层向两侧展开
    for (let l = anchorIdx - 1; l >= 0; l -= 1) {
      placeLayerAligned(l);
    }
    for (let l = anchorIdx + 1; l < layers.length; l += 1) {
      placeLayerAligned(l);
    }

    // 2 轮全图双向松弛，让所有层（包括锚点层自身）收敛到最对称、拐点最少的平衡态
    for (let relax = 0; relax < 2; relax += 1) {
      for (let l = 0; l < layers.length; l += 1) {
        placeLayerAligned(l);
      }
      for (let l = layers.length - 1; l >= 0; l -= 1) {
        placeLayerAligned(l);
      }
    }
  }

  // 1-to-1 主干直线中轴吸附：
  // 1) 单卡片层精确对齐连接伙伴的中轴；
  // 2) 多卡片下游列（如 4 个 exporter -> 4 个目标平台 + 尾部 MinIO）对每个 1-to-1 水平配对精确锁定相同 Y 中心，
  //    产出 0 拐点纯直水平连线，同时保证列内零重叠。
  for (let l = 0; l < layers.length; l += 1) {
    const layer = layers[l] ?? [];
    if (layer.length === 1) {
      const onlyId = layer[0];
      if (onlyId === undefined) continue;
      const adjNbrs: string[] = [];
      for (const n of graph.allOut.get(onlyId) ?? []) {
        const nl = finalLayerOf.get(n);
        if (nl !== undefined && Math.abs(nl - l) === 1) adjNbrs.push(n);
      }
      for (const n of graph.allIn.get(onlyId) ?? []) {
        const nl = finalLayerOf.get(n);
        if (nl !== undefined && Math.abs(nl - l) === 1) adjNbrs.push(n);
      }
      const uniqueAdj = Array.from(new Set(adjNbrs));
      if (uniqueAdj.length === 1) {
        const partnerId = uniqueAdj[0];
        const partnerCenter = partnerId !== undefined ? secCenterOf.get(partnerId) : undefined;
        if (partnerCenter !== undefined) {
          const s = secondarySize(onlyId);
          secPosOf.set(onlyId, partnerCenter - s / 2);
          secCenterOf.set(onlyId, partnerCenter);
        }
      }
      continue;
    }

    if (l >= 1 && strategy === 'layered' && isLR) {
      let anySnapped = false;
      const desiredStarts = new Map<string, number>();
      for (const id of layer) {
        if (verticalSatellites.has(id)) continue;
        const prevLayerNbrs = Array.from(graph.allIn.get(id) ?? []).filter(
          (src) => finalLayerOf.get(src) === l - 1,
        );
        if (prevLayerNbrs.length === 1) {
          const srcId = prevLayerNbrs[0];
          if (srcId === undefined) continue;
          const srcTargetsInThisLayer = Array.from(graph.allOut.get(srcId) ?? []).filter(
            (dst) => finalLayerOf.get(dst) === l,
          );
          if (srcTargetsInThisLayer.length === 1) {
            const partnerCenter = secCenterOf.get(srcId);
            if (partnerCenter !== undefined) {
              desiredStarts.set(id, partnerCenter - secondarySize(id) / 2);
              anySnapped = true;
            }
          }
        }
      }

      if (anySnapped) {
        let cursor = Number.NEGATIVE_INFINITY;
        for (let i = 0; i < layer.length; i += 1) {
          const id = layer[i];
          if (id === undefined) continue;
          const s = secondarySize(id);
          const basePos = desiredStarts.get(id) ?? (secPosOf.get(id) ?? 0);
          let nextPos = basePos;
          if (i > 0) {
            const prevId = layer[i - 1];
            const gap = prevId !== undefined ? gapBetweenInLayer(prevId, id) : effectiveNodeGap;
            nextPos = Math.max(nextPos, cursor + gap);
          }
          secPosOf.set(id, nextPos);
          secCenterOf.set(id, nextPos + s / 2);
          cursor = nextPos + s;
        }
      }
    }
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

  // 4b. 孤立/未连线节点：整齐收纳在主干连通图正下方托盘行（或全孤立图时按均衡多列网格排布），绝不漂浮与重叠
  if (isolatedIds.length > 0) {
    const sortedIsolated = [...isolatedIds].sort((a, b) => {
      const ka = rolePriorityRank(model.entities[a]?.kind ?? 'service');
      const kb = rolePriorityRank(model.entities[b]?.kind ?? 'service');
      return ka - kb || compareAscii(a, b);
    });

    let anchorMinX = originX;
    let anchorMaxX = originX + 760;
    let anchorMaxY = originY;
    let hasMainNodes = false;
    for (const r of placedRects) {
      if (!hasMainNodes) {
        anchorMinX = r.x;
        anchorMaxX = r.x + r.width;
        anchorMaxY = r.y + r.height;
        hasMainNodes = true;
      } else {
        if (r.x < anchorMinX) anchorMinX = r.x;
        if (r.x + r.width > anchorMaxX) anchorMaxX = r.x + r.width;
        if (r.y + r.height > anchorMaxY) anchorMaxY = r.y + r.height;
      }
    }

    const shelfGapX = snapToGrid(Math.max(32, Math.round(nodeGap * 0.7)), gridSize);
    const shelfGapY = snapToGrid(Math.max(28, Math.round(nodeGap * 0.65)), gridSize);
    const shelfStartX = snapToGrid(anchorMinX, gridSize);
    const shelfStartY = hasMainNodes
      ? snapToGrid(anchorMaxY + Math.max(52, nodeGap), gridSize)
      : originY;
    const maxRowWidth = hasMainNodes
      ? Math.max(anchorMaxX - anchorMinX, 760)
      : Math.max(
          760,
          Math.min(4, Math.max(2, Math.ceil(Math.sqrt(sortedIsolated.length * 1.4)))) *
            (224 + shelfGapX),
        );

    let cursorX = shelfStartX;
    let cursorY = shelfStartY;
    let rowMaxH = 0;

    for (const id of sortedIsolated) {
      const np = nextNodes[id];
      const sz = sizeById.get(id);
      if (np === undefined || sz === undefined) continue;
      if (keepPinned && np.pinned === true) continue;

      if (cursorX > shelfStartX && cursorX + sz.width - shelfStartX > maxRowWidth) {
        cursorX = shelfStartX;
        cursorY = snapToGrid(cursorY + rowMaxH + shelfGapY, gridSize);
        rowMaxH = 0;
      }

      const pos = findNonOverlappingNodePosition({
        preferredX: cursorX,
        preferredY: cursorY,
        width: sz.width,
        height: sz.height,
        existingRects: placedRects,
        gridSize,
        gapX: 24,
        gapY: 20,
      });

      if (np.x !== pos.x || np.y !== pos.y) {
        movedCount += 1;
        nextNodes[id] = { ...np, x: pos.x, y: pos.y };
      }
      placedRects.push({ x: pos.x, y: pos.y, width: sz.width, height: sz.height });
      cursorX = snapToGrid(pos.x + sz.width + shelfGapX, gridSize);
      rowMaxH = Math.max(rowMaxH, sz.height);
    }
  }

  // 5. 若视图中放置了 Domain 实体节点：有子节点时对齐到子孙左上方，空域则归入底部托盘区，统一执行防重叠校验
  if (contentIds.length > 0 && domainIds.length > 0) {
    let allMinX = originX;
    let allMaxY = originY;
    if (placedRects.length > 0) {
      allMinX = Math.min(...placedRects.map((r) => r.x));
      allMaxY = Math.max(...placedRects.map((r) => r.y + r.height));
    }
    for (const domId of domainIds) {
      const np = nextNodes[domId];
      const domEnt = model.entities[domId];
      if (np === undefined || domEnt === undefined || (keepPinned && np.pinned === true)) continue;
      const domBounds = measureCardBounds(
        domEnt,
        0,
        0,
        resolveEffectiveLod(lod, np.lodOverride),
        np.collapsed === true,
        relatedMemberIds,
      );
      const domW = np.width ?? domBounds.width;
      const domH = np.height ?? domBounds.height;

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

      const preferredX = Number.isFinite(minX) ? minX : allMinX;
      const preferredY = Number.isFinite(minY)
        ? Math.max(20, minY - domH - 32)
        : allMaxY + Math.max(40, nodeGap);
      const pos = findNonOverlappingNodePosition({
        preferredX,
        preferredY,
        width: domW,
        height: domH,
        existingRects: placedRects,
        gridSize,
        gapX: 24,
        gapY: 20,
      });
      if (np.x !== pos.x || np.y !== pos.y) {
        movedCount += 1;
        nextNodes[domId] = { ...np, x: pos.x, y: pos.y };
      }
      placedRects.push({ x: pos.x, y: pos.y, width: domW, height: domH });
      allMaxY = Math.max(allMaxY, pos.y + domH);
    }
  }

  // 6. 重排后自动贴合 VisualGroup 分组外框（更充裕的标题与底部留白）
  let nextVisualGroups = view.visualGroups;
  if (view.visualGroups !== undefined && view.visualGroups.length > 0) {
    const padX = 36;
    const padTop = 44;
    const padBottom = 30;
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
    layerCount: layers.length > 0 ? layers.length : isolatedIds.length > 0 ? 1 : 0,
    direction,
    lod,
  };
}

/**
 * 多业务域 / 多视觉分组的泳道隔离排版：
 * - 每个非空 VisualGroup 独立构成封闭子图，内部按选定方向与策略执行完整分层排版，相邻域框齐平等宽/等高；
 * - 未归属分组的节点自动按拓扑方向归位：
 *   - 调用域内节点的上游入口（如 Web 前端、外部客户端）贴靠在域外框上游一侧（LR 居左 / TB 居上），
 *     并按各自调用目标坐标就近对齐（零跨画布飞线）；
 *   - 被域内调用的共享下游设施贴靠在域外框下游一侧（LR 居右 / TB 居下）就近对齐；
 *   - 其余孤立/中性节点排在独立泳道，绝不侵入任何域框。
 */
function runGroupPartitionedAutoLayout(
  model: SemanticModel,
  view: ViewDocument,
  baseNodes: Record<string, NodeProjection>,
  targetIds: string[],
  domainIds: string[],
  contentIds: string[],
  addedCount: number,
  graph: LayoutGraph,
  nonEmptyGroups: NonNullable<ViewDocument['visualGroups']>,
  direction: LayoutDirection,
  strategy: ConcreteStrategy,
  options: AutoLayoutOptions,
): AutoLayoutResult {
  const isSingleGroup = nonEmptyGroups.length === 1;
  const lod: LodLevel = options.lod ?? resolveViewLayoutLod(view);
  const relatedMemberIds = collectViewRelatedMemberIds(model, { nodes: baseNodes });
  const nodeGap = Math.max(
    24,
    options.nodeGap ??
      (lod === 'macro'
        ? direction === 'LR'
          ? 40
          : 44
        : direction === 'LR'
          ? isSingleGroup
            ? 68
            : 56
          : 64),
  );
  const originX = options.originX ?? 80;
  const originY = options.originY ?? 80;
  const gridSize = Math.max(1, options.gridSize ?? 20);
  const resetWaypoints = options.resetWaypoints !== false;
  const isLR = direction === 'LR';

  const padX = 36;
  const padTop = 44;
  const padBottom = 30;
  const laneCorridorGap = snapToGrid(isLR ? 76 : 84, gridSize);
  const sideBandGap = snapToGrid(
    isLR ? (isSingleGroup ? 60 : 136) : isSingleGroup ? 76 : 112,
    gridSize,
  );

  const measureNodeSize = (nid: string, np: NodeProjection | undefined): { width: number; height: number } => {
    const ent = model.entities[nid];
    if (ent === undefined) {
      return { width: np?.width ?? 230, height: np?.height ?? 100 };
    }
    const measured = measureCardBounds(
      ent,
      0,
      0,
      resolveEffectiveLod(lod, np?.lodOverride),
      np?.collapsed === true,
      relatedMemberIds,
    );
    return {
      width: np?.width ?? measured.width,
      height: np?.height ?? measured.height,
    };
  };

  interface GroupCluster {
    groupId: string;
    memberIds: string[];
    orderPrimary: number;
    orderSecondary: number;
  }

  const groupClusters: GroupCluster[] = [];
  const groupedSet = new Set<string>();
  for (const grp of nonEmptyGroups) {
    const members = (graph.groupMembersByGroupId.get(grp.id) ?? []).filter((id) =>
      graph.targetSet.has(id),
    );
    for (const mid of members) groupedSet.add(mid);
    groupClusters.push({
      groupId: grp.id,
      memberIds: members,
      orderPrimary: isLR ? grp.y : grp.x,
      orderSecondary: isLR ? grp.x : grp.y,
    });
  }

  // 严格保留架构师原有的相对域排列顺序（如 PAAS 在上、SAAS 在下）
  groupClusters.sort(
    (a, b) =>
      a.orderPrimary - b.orderPrimary ||
      a.orderSecondary - b.orderSecondary ||
      compareAscii(a.groupId, b.groupId),
  );

  // 将未归属任何分组的节点按与分组间的拓扑流向切分为：上游入口 / 下游共享 / 中性独立
  const ungroupedIds = targetIds.filter((id) => !groupedSet.has(id));
  const upstreamIds: string[] = [];
  const downstreamIds: string[] = [];
  const neutralUngroupedIds: string[] = [];
  for (const uid of ungroupedIds) {
    let outToGroup = 0;
    let inFromGroup = 0;
    for (const tgt of graph.allOut.get(uid) ?? []) {
      if (groupedSet.has(tgt)) outToGroup += 1;
    }
    for (const src of graph.allIn.get(uid) ?? []) {
      if (groupedSet.has(src)) inFromGroup += 1;
    }
    const uKind = model.entities[uid]?.kind;
    if (outToGroup > 0 && inFromGroup === 0) {
      upstreamIds.push(uid);
    } else if (inFromGroup > 0 && outToGroup === 0) {
      downstreamIds.push(uid);
    } else if (inFromGroup > 0 && outToGroup > 0) {
      // 双向交互的域外基础设施（如事件总线 Kafka / 数据库 / 缓存，存在发布与回调消费）优先归入下游设施侧；
      // 双向交互的入口网关优先归入上游入口侧，其余按净流向归位，避免跌入底部中性泳道破坏宽屏 LR 流向
      if (uKind === 'queue' || uKind === 'database' || uKind === 'cache') {
        downstreamIds.push(uid);
      } else if (uKind === 'gateway') {
        upstreamIds.push(uid);
      } else if (inFromGroup >= outToGroup) {
        downstreamIds.push(uid);
      } else {
        upstreamIds.push(uid);
      }
    } else {
      neutralUngroupedIds.push(uid);
    }
  }

  // 预估上游列/行所需的主轴前置偏移，确保所有坐标始终保持正数且无须二次大挪移
  let upstreamMainReserve = 0;
  const upstreamSet = new Set(upstreamIds);
  const upstreamHasInternalEdges = upstreamIds.some((u) =>
    Array.from(graph.allOut.get(u) ?? []).some((v) => upstreamSet.has(v)),
  );
  let prelaidUpstream: AutoLayoutResult | null = null;
  let prelaidUpstreamSpan = { width: 0, height: 0, minX: 0, minY: 0 };
  if (upstreamIds.length > 0) {
    if (upstreamHasInternalEdges) {
      const subNodes: Record<string, NodeProjection> = {};
      for (const uid of upstreamIds) {
        if (baseNodes[uid] !== undefined) subNodes[uid] = { ...baseNodes[uid]! };
      }
      const subView: ViewDocument = { ...view, nodes: subNodes };
      delete subView.visualGroups;
      prelaidUpstream = runConcreteAutoLayout(model, subView, direction, strategy, {
        ...options,
        originX: 0,
        originY: 0,
        populateMissing: false,
        keepPinned: false,
        resetWaypoints: false,
      });
      let uMinX = Number.POSITIVE_INFINITY;
      let uMinY = Number.POSITIVE_INFINITY;
      let uMaxX = Number.NEGATIVE_INFINITY;
      let uMaxY = Number.NEGATIVE_INFINITY;
      for (const uid of upstreamIds) {
        const np = prelaidUpstream.view.nodes[uid];
        if (np === undefined) continue;
        const sz = measureNodeSize(uid, np);
        uMinX = Math.min(uMinX, np.x);
        uMinY = Math.min(uMinY, np.y);
        uMaxX = Math.max(uMaxX, np.x + sz.width);
        uMaxY = Math.max(uMaxY, np.y + sz.height);
      }
      if (Number.isFinite(uMinX)) {
        prelaidUpstreamSpan = {
          width: uMaxX - uMinX,
          height: uMaxY - uMinY,
          minX: uMinX,
          minY: uMinY,
        };
        upstreamMainReserve = snapToGrid(
          (isLR ? prelaidUpstreamSpan.width : prelaidUpstreamSpan.height) + sideBandGap,
          gridSize,
        );
      }
    } else {
      let maxMain = 0;
      for (const uid of upstreamIds) {
        const sz = measureNodeSize(uid, baseNodes[uid]);
        maxMain = Math.max(maxMain, isLR ? sz.width : sz.height);
      }
      upstreamMainReserve = snapToGrid(maxMain + sideBandGap, gridSize);
    }
  }

  const finalNodes: Record<string, NodeProjection> = {};
  for (const [nid, np] of Object.entries(baseNodes)) {
    finalNodes[nid] = { ...np };
  }

  const groupRectById = new Map<string, Rect>();
  let maxLayerCount = 1;
  let cursorCross = isLR ? originY + padTop : originX + padX;
  const baseStartMain = isLR
    ? snapToGrid(originX + upstreamMainReserve + padX, gridSize)
    : snapToGrid(originY + upstreamMainReserve + padTop, gridSize);

  // 1. 逐域执行封闭子图自动布局并沿副轴依次落位
  for (const cluster of groupClusters) {
    const subNodes: Record<string, NodeProjection> = {};
    for (const mid of cluster.memberIds) {
      const np = baseNodes[mid];
      if (np !== undefined) {
        subNodes[mid] = { ...np };
      }
    }
    const subView: ViewDocument = {
      ...view,
      nodes: subNodes,
    };
    delete subView.visualGroups;

    const subResult = runConcreteAutoLayout(model, subView, direction, strategy, {
      ...options,
      nodeGap,
      originX: 0,
      originY: 0,
      populateMissing: false,
      keepPinned: false,
      resetWaypoints: false,
    });
    maxLayerCount = Math.max(maxLayerCount, subResult.layerCount);

    let minX = Number.POSITIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;
    for (const mid of cluster.memberIds) {
      const np = subResult.view.nodes[mid];
      if (np === undefined) continue;
      const sz = measureNodeSize(mid, np);
      if (np.x < minX) minX = np.x;
      if (np.y < minY) minY = np.y;
      if (np.x + sz.width > maxX) maxX = np.x + sz.width;
      if (np.y + sz.height > maxY) maxY = np.y + sz.height;
    }
    if (!Number.isFinite(minX)) continue;

    const shiftX = snapToGrid((isLR ? baseStartMain : cursorCross) - minX, gridSize);
    const shiftY = snapToGrid((isLR ? cursorCross : baseStartMain) - minY, gridSize);

    let placedMinX = Number.POSITIVE_INFINITY;
    let placedMinY = Number.POSITIVE_INFINITY;
    let placedMaxX = Number.NEGATIVE_INFINITY;
    let placedMaxY = Number.NEGATIVE_INFINITY;
    for (const mid of cluster.memberIds) {
      const np = subResult.view.nodes[mid];
      if (np === undefined) continue;
      const nx = snapToGrid(np.x + shiftX, gridSize);
      const ny = snapToGrid(np.y + shiftY, gridSize);
      finalNodes[mid] = { ...np, x: nx, y: ny };

      const sz = measureNodeSize(mid, np);
      if (nx < placedMinX) placedMinX = nx;
      if (ny < placedMinY) placedMinY = ny;
      if (nx + sz.width > placedMaxX) placedMaxX = nx + sz.width;
      if (ny + sz.height > placedMaxY) placedMaxY = ny + sz.height;
    }

    if (Number.isFinite(placedMinX)) {
      const boxRect: Rect = {
        x: Math.round(placedMinX - padX),
        y: Math.round(placedMinY - padTop),
        width: Math.max(160, Math.round(placedMaxX - placedMinX + padX * 2)),
        height: Math.max(110, Math.round(placedMaxY - placedMinY + padTop + padBottom)),
      };
      groupRectById.set(cluster.groupId, boxRect);
      cursorCross = isLR
        ? snapToGrid(boxRect.y + boxRect.height + laneCorridorGap + padTop, gridSize)
        : snapToGrid(boxRect.x + boxRect.width + laneCorridorGap + padX, gridSize);
    }
  }

  // 2. 齐平所有域外框的主轴边界（LR 左右齐平，TB 上下齐平），形成规整架构蓝图
  let groupsMinMain = Number.POSITIVE_INFINITY;
  let groupsMaxMain = Number.NEGATIVE_INFINITY;
  let groupsMinCross = Number.POSITIVE_INFINITY;
  let groupsMaxCross = Number.NEGATIVE_INFINITY;
  for (const rect of groupRectById.values()) {
    if (isLR) {
      groupsMinMain = Math.min(groupsMinMain, rect.x);
      groupsMaxMain = Math.max(groupsMaxMain, rect.x + rect.width);
      groupsMinCross = Math.min(groupsMinCross, rect.y);
      groupsMaxCross = Math.max(groupsMaxCross, rect.y + rect.height);
    } else {
      groupsMinMain = Math.min(groupsMinMain, rect.y);
      groupsMaxMain = Math.max(groupsMaxMain, rect.y + rect.height);
      groupsMinCross = Math.min(groupsMinCross, rect.x);
      groupsMaxCross = Math.max(groupsMaxCross, rect.x + rect.width);
    }
  }
  if (Number.isFinite(groupsMinMain) && Number.isFinite(groupsMaxMain)) {
    for (const [gid, rect] of groupRectById.entries()) {
      if (isLR) {
        groupRectById.set(gid, {
          ...rect,
          x: groupsMinMain,
          width: Math.max(rect.width, groupsMaxMain - groupsMinMain),
        });
      } else {
        groupRectById.set(gid, {
          ...rect,
          y: groupsMinMain,
          height: Math.max(rect.height, groupsMaxMain - groupsMinMain),
        });
      }
    }
  }

  // 通用辅助：沿主轴一侧（上游或下游）将独立未分组节点按其调用目标副轴中心就近精准对齐
  const placeSideBandAligned = (
    ids: string[],
    side: 'upstream' | 'downstream',
    mainAnchor: number,
  ): void => {
    if (ids.length === 0) return;
    const idSet = new Set(ids);
    const hasInternal = ids.some((u) =>
      Array.from(graph.allOut.get(u) ?? []).some((v) => idSet.has(v)),
    );

    if (hasInternal) {
      let subRes = side === 'upstream' ? prelaidUpstream : null;
      let span = side === 'upstream' ? prelaidUpstreamSpan : { width: 0, height: 0, minX: 0, minY: 0 };
      if (subRes === null) {
        const subNodes: Record<string, NodeProjection> = {};
        for (const uid of ids) {
          if (baseNodes[uid] !== undefined) subNodes[uid] = { ...baseNodes[uid]! };
        }
        const subView: ViewDocument = { ...view, nodes: subNodes };
        delete subView.visualGroups;
        subRes = runConcreteAutoLayout(model, subView, direction, strategy, {
          ...options,
          originX: 0,
          originY: 0,
          populateMissing: false,
          keepPinned: false,
          resetWaypoints: false,
        });
        let sMinX = Number.POSITIVE_INFINITY;
        let sMinY = Number.POSITIVE_INFINITY;
        let sMaxX = Number.NEGATIVE_INFINITY;
        let sMaxY = Number.NEGATIVE_INFINITY;
        for (const uid of ids) {
          const np = subRes.view.nodes[uid];
          if (np === undefined) continue;
          const sz = measureNodeSize(uid, np);
          sMinX = Math.min(sMinX, np.x);
          sMinY = Math.min(sMinY, np.y);
          sMaxX = Math.max(sMaxX, np.x + sz.width);
          sMaxY = Math.max(sMaxY, np.y + sz.height);
        }
        if (Number.isFinite(sMinX)) {
          span = { width: sMaxX - sMinX, height: sMaxY - sMinY, minX: sMinX, minY: sMinY };
        }
      }
      // 计算该侧子图在域内的平均目标副轴中心
      let crossSum = 0;
      let crossCnt = 0;
      for (const uid of ids) {
        const nbrs = side === 'upstream' ? graph.allOut.get(uid) : graph.allIn.get(uid);
        for (const n of nbrs ?? []) {
          if (!groupedSet.has(n)) continue;
          const nnp = finalNodes[n];
          if (nnp === undefined) continue;
          const nsz = measureNodeSize(n, nnp);
          crossSum += isLR ? nnp.y + nsz.height / 2 : nnp.x + nsz.width / 2;
          crossCnt += 1;
        }
      }
      const targetCrossCenter =
        crossCnt > 0
          ? crossSum / crossCnt
          : Number.isFinite(groupsMinCross)
            ? (groupsMinCross + groupsMaxCross) / 2
            : isLR
              ? originY
              : originX;
      const crossStart = targetCrossCenter - (isLR ? span.height : span.width) / 2;
      const shiftX = snapToGrid((isLR ? mainAnchor : crossStart) - span.minX, gridSize);
      const shiftY = snapToGrid((isLR ? crossStart : mainAnchor) - span.minY, gridSize);
      for (const uid of ids) {
        const np = subRes.view.nodes[uid];
        if (np === undefined) continue;
        finalNodes[uid] = {
          ...np,
          x: snapToGrid(np.x + shiftX, gridSize),
          y: snapToGrid(np.y + shiftY, gridSize),
        };
      }
      maxLayerCount += subRes.layerCount;
      return;
    }

    // 无内部连线的独立入口/下游列（如 4 个 Web 前端）：按所连目标簇精准对齐其中心，避免跨组拉斜线
    interface SideItem {
      id: string;
      desiredCenter: number;
      origCross: number;
      sizeMain: number;
      sizeCross: number;
      targetKey: string;
    }
    const items: SideItem[] = ids.map((uid) => {
      const sz = measureNodeSize(uid, baseNodes[uid]);
      const nbrs = Array.from(
        (side === 'upstream' ? graph.allOut.get(uid) : graph.allIn.get(uid)) ?? [],
      )
        .filter((n) => groupedSet.has(n))
        .sort(compareAscii);
      let cSum = 0;
      let cCnt = 0;
      for (const n of nbrs) {
        const nnp = finalNodes[n];
        if (nnp === undefined) continue;
        const nsz = measureNodeSize(n, nnp);
        cSum += isLR ? nnp.y + nsz.height / 2 : nnp.x + nsz.width / 2;
        cCnt += 1;
      }
      const fallbackCenter = Number.isFinite(groupsMinCross)
        ? (groupsMinCross + groupsMaxCross) / 2
        : isLR
          ? originY + 80
          : originX + 80;
      const origNp = baseNodes[uid];
      return {
        id: uid,
        desiredCenter: cCnt > 0 ? cSum / cCnt : fallbackCenter,
        origCross: origNp !== undefined ? (isLR ? origNp.y : origNp.x) : 0,
        sizeMain: isLR ? sz.width : sz.height,
        sizeCross: isLR ? sz.height : sz.width,
        targetKey: nbrs.join(','),
      };
    });

    items.sort(
      (a, b) =>
        a.desiredCenter - b.desiredCenter ||
        a.origCross - b.origCross ||
        compareAscii(a.id, b.id),
    );

    // 按相同目标聚类居中展开（例如 3 个租户 Web 围绕 SAAS/gateway 垂直居中排布，1 个平台 Web 与 PAAS/gateway 严格水平齐平）
    const crossStarts: number[] = new Array(items.length).fill(0);
    const localGap = snapToGrid(Math.max(28, Math.round(nodeGap * 0.72)), gridSize);
    let idx = 0;
    while (idx < items.length) {
      let end = idx + 1;
      while (
        end < items.length &&
        items[end]!.targetKey === items[idx]!.targetKey &&
        Math.abs(items[end]!.desiredCenter - items[idx]!.desiredCenter) < 4
      ) {
        end += 1;
      }
      const clusterSize = end - idx;
      let totalSpan = 0;
      for (let k = idx; k < end; k += 1) {
        totalSpan += items[k]!.sizeCross;
        if (k > idx) totalSpan += localGap;
      }
      const center = items[idx]!.desiredCenter;
      let cur = center - totalSpan / 2;
      for (let k = idx; k < end; k += 1) {
        crossStarts[k] = cur;
        cur += items[k]!.sizeCross + localGap;
      }
      if (clusterSize > 0 && idx > 0) {
        // 与上一个簇保持防碰撞间距
        const prevEnd = crossStarts[idx - 1]! + items[idx - 1]!.sizeCross + localGap;
        if (crossStarts[idx]! < prevEnd) {
          const push = prevEnd - crossStarts[idx]!;
          for (let k = idx; k < end; k += 1) {
            crossStarts[k] = (crossStarts[k] ?? 0) + push;
          }
        }
      }
      idx = end;
    }

    let maxBandMain = 0;
    for (const it of items) maxBandMain = Math.max(maxBandMain, it.sizeMain);

    for (let i = 0; i < items.length; i += 1) {
      const it = items[i]!;
      const np = finalNodes[it.id];
      if (np === undefined) continue;
      const crossCoord = snapToGrid(crossStarts[i] ?? 0, gridSize);
      const mainCoord = snapToGrid(mainAnchor + (maxBandMain - it.sizeMain) / 2, gridSize);
      finalNodes[it.id] = {
        ...np,
        x: isLR ? mainCoord : crossCoord,
        y: isLR ? crossCoord : mainCoord,
      };
    }
    maxLayerCount += 1;
  };

  // 3. 落位上游入口列（LR 居左 / TB 居上）与下游共享列（LR 居右 / TB 居下）
  if (upstreamIds.length > 0) {
    placeSideBandAligned(upstreamIds, 'upstream', isLR ? originX : originY);
  }
  if (downstreamIds.length > 0 && Number.isFinite(groupsMaxMain)) {
    const downAnchor = snapToGrid(groupsMaxMain + sideBandGap, gridSize);
    placeSideBandAligned(downstreamIds, 'downstream', downAnchor);
  }

  // 4. 其余中性/孤立未分组节点排在最后一个域泳道之后
  if (neutralUngroupedIds.length > 0) {
    const subNodes: Record<string, NodeProjection> = {};
    for (const uid of neutralUngroupedIds) {
      if (baseNodes[uid] !== undefined) subNodes[uid] = { ...baseNodes[uid]! };
    }
    const subView: ViewDocument = { ...view, nodes: subNodes };
    delete subView.visualGroups;
    const subRes = runConcreteAutoLayout(model, subView, direction, strategy, {
      ...options,
      originX: 0,
      originY: 0,
      populateMissing: false,
      keepPinned: false,
      resetWaypoints: false,
    });
    let nMinX = Number.POSITIVE_INFINITY;
    let nMinY = Number.POSITIVE_INFINITY;
    for (const uid of neutralUngroupedIds) {
      const np = subRes.view.nodes[uid];
      if (np === undefined) continue;
      nMinX = Math.min(nMinX, np.x);
      nMinY = Math.min(nMinY, np.y);
    }
    if (Number.isFinite(nMinX)) {
      const shiftX = snapToGrid((isLR ? baseStartMain : cursorCross) - nMinX, gridSize);
      const shiftY = snapToGrid((isLR ? cursorCross : baseStartMain) - nMinY, gridSize);
      for (const uid of neutralUngroupedIds) {
        const np = subRes.view.nodes[uid];
        if (np === undefined) continue;
        finalNodes[uid] = {
          ...np,
          x: snapToGrid(np.x + shiftX, gridSize),
          y: snapToGrid(np.y + shiftY, gridSize),
        };
      }
    }
  }

  // 5. 若视图整体因上游对齐出现负坐标，统一平移确保最小坐标 >= originX / originY
  let allMinX = Number.POSITIVE_INFINITY;
  let allMinY = Number.POSITIVE_INFINITY;
  for (const np of Object.values(finalNodes)) {
    if (np.x < allMinX) allMinX = np.x;
    if (np.y < allMinY) allMinY = np.y;
  }
  for (const rect of groupRectById.values()) {
    if (rect.x < allMinX) allMinX = rect.x;
    if (rect.y < allMinY) allMinY = rect.y;
  }
  const fixX = Number.isFinite(allMinX) && allMinX < originX ? snapToGrid(originX - allMinX, gridSize) : 0;
  const fixY = Number.isFinite(allMinY) && allMinY < originY ? snapToGrid(originY - allMinY, gridSize) : 0;
  if (fixX !== 0 || fixY !== 0) {
    for (const [nid, np] of Object.entries(finalNodes)) {
      finalNodes[nid] = { ...np, x: np.x + fixX, y: np.y + fixY };
    }
    for (const [gid, rect] of groupRectById.entries()) {
      groupRectById.set(gid, { ...rect, x: rect.x + fixX, y: rect.y + fixY });
    }
  }

  // 若视图中放置了 Domain 实体节点，结合全部已放置节点执行防重叠定位（空域归入底部托盘区）
  if (contentIds.length > 0 && domainIds.length > 0) {
    const occupiedRects: Rect[] = [];
    for (const cid of contentIds) {
      const cnp = finalNodes[cid];
      if (cnp === undefined) continue;
      const sz = measureNodeSize(cid, cnp);
      occupiedRects.push({ x: cnp.x, y: cnp.y, width: sz.width, height: sz.height });
    }
    let fallbackMinX = originX;
    let fallbackMaxY = originY;
    if (occupiedRects.length > 0) {
      fallbackMinX = Math.min(...occupiedRects.map((r) => r.x));
      fallbackMaxY = Math.max(...occupiedRects.map((r) => r.y + r.height));
    }
    for (const domId of domainIds) {
      const np = finalNodes[domId];
      if (np === undefined) continue;
      const domSz = measureNodeSize(domId, np);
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
          const cnp = finalNodes[cid];
          if (cnp !== undefined) {
            if (cnp.x < minX) minX = cnp.x;
            if (cnp.y < minY) minY = cnp.y;
          }
        }
      }
      const preferredX = Number.isFinite(minX) ? minX : fallbackMinX;
      const preferredY = Number.isFinite(minY)
        ? Math.max(20, minY - domSz.height - 32)
        : fallbackMaxY + Math.max(40, nodeGap);
      const pos = findNonOverlappingNodePosition({
        preferredX,
        preferredY,
        width: domSz.width,
        height: domSz.height,
        existingRects: occupiedRects,
        gridSize,
        gapX: 24,
        gapY: 20,
      });
      finalNodes[domId] = { ...np, x: pos.x, y: pos.y };
      occupiedRects.push({ x: pos.x, y: pos.y, width: domSz.width, height: domSz.height });
      fallbackMaxY = Math.max(fallbackMaxY, pos.y + domSz.height);
    }
  }

  let movedCount = 0;
  for (const [nid, np] of Object.entries(finalNodes)) {
    const orig = view.nodes[nid];
    if (orig === undefined || orig.x !== np.x || orig.y !== np.y) {
      movedCount += 1;
    }
  }

  const nextVisualGroups = view.visualGroups?.map((group) => {
    const rect = groupRectById.get(group.id);
    if (rect === undefined) return structuredClone(group);
    return {
      ...structuredClone(group),
      x: rect.x,
      y: rect.y,
      width: rect.width,
      height: rect.height,
    };
  });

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
    nodes: finalNodes,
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
    layerCount: maxLayerCount,
    direction,
    lod,
  };
}

interface CandidateScoreDetail {
  score: number;
  hasRoutingDefect: boolean;
}

function scoreLayoutCandidate(
  model: SemanticModel,
  origView: ViewDocument,
  candidate: AutoLayoutResult,
): CandidateScoreDetail {
  const nodeEntries = Object.entries(candidate.view.nodes).filter(
    ([nid]) => model.entities[nid] !== undefined && model.entities[nid]?.kind !== 'domain',
  );
  const nodeCount = nodeEntries.length;

  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  const rects = new Map<string, Rect>();
  const relatedMemberIds = collectViewRelatedMemberIds(model, candidate.view);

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
            relatedMemberIds,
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
  const idealMinAspect = candidate.view.kind === 'er' ? 1.1 : 1.25;
  const idealMaxAspect = candidate.view.kind === 'er' ? 2.4 : 3.4;
  // 黄金宽屏舒适区（1.25..3.4）仅施加极轻的居中微调；超出舒适区才按幂次惩罚细长竖条或极端拉面条。
  // 对于 2-3 节点的极小图（如 MQ -> Service），自然单链在 LR 下宽高比天然较大，按比例衰减权重避免压过主方向流向。
  let aspectPenalty = 0;
  if (aspectRatio < idealMinAspect) {
    aspectPenalty = Math.pow(Math.log(idealMinAspect / aspectRatio), 1.5) * 320;
  } else if (aspectRatio > idealMaxAspect) {
    aspectPenalty = Math.pow(Math.log(aspectRatio / idealMaxAspect), 1.5) * 260;
  } else {
    const mid = (idealMinAspect + idealMaxAspect) / 2;
    aspectPenalty = Math.abs(Math.log(aspectRatio / mid)) * 22;
  }
  if (nodeCount <= 3) {
    aspectPenalty *= 0.15;
  }
  const areaPenalty = (spanW * spanH) / 180000;

  // 强力惩罚退化的“每层 1 张卡”单列面条链（如 6 节点分成 5-6 层）
  const idealMaxLayers = Math.max(2, Math.ceil(Math.sqrt(nodeCount)) + 1);
  const degenerateChainPenalty =
    nodeCount >= 4 && candidate.layerCount > idealMaxLayers
      ? (candidate.layerCount - idealMaxLayers) * 240
      : 0;

  // 统计每层节点数分布，惩罚失衡的“单列高墙”（如 1-1-4 挤在同一列）
  const isLR = candidate.direction === 'LR';
  const bucketCounts = new Map<number, number>();
  for (const rect of rects.values()) {
    const primaryCoord = Math.round((isLR ? rect.x + rect.width / 2 : rect.y + rect.height / 2) / 140);
    bucketCounts.set(primaryCoord, (bucketCounts.get(primaryCoord) ?? 0) + 1);
  }
  let maxBucketSize = 0;
  for (const cnt of bucketCounts.values()) {
    if (cnt > maxBucketSize) maxBucketSize = cnt;
  }
  const avgBucketSize = bucketCounts.size > 0 ? nodeCount / bucketCounts.size : nodeCount;
  const hasMultiGroups = (origView.visualGroups?.length ?? 0) >= 2;
  const lopsidedWallPenalty =
    !hasMultiGroups && nodeCount >= 5 && maxBucketSize >= 4 && maxBucketSize > avgBucketSize * 1.9
      ? (maxBucketSize - Math.ceil(avgBucketSize * 1.6)) * 120
      : 0;

  // 流向可读性评估：奖励笔直同轴主干边；同列紧邻短边仅计轻微代价，重罚跨卡跳跃同列长边、跨多层绕行边与逆流回退边
  const projected = projectView(model, candidate.view);
  let adjacentSameLayerEdgeCount = 0;
  let jumpingSameLayerEdgeCount = 0;
  let longBypassEdgeCount = 0;
  let backwardPrimaryEdgeCount = 0;
  let alignedStraightEdgeCount = 0;
  for (const edge of projected.edges) {
    if (edge.hidden) continue;
    const sr = rects.get(edge.sourceEntityId);
    const tr = rects.get(edge.targetEntityId);
    if (sr === undefined || tr === undefined) continue;
    const sPrim = isLR ? sr.x + sr.width / 2 : sr.y + sr.height / 2;
    const tPrim = isLR ? tr.x + tr.width / 2 : tr.y + tr.height / 2;
    const sSec = isLR ? sr.y + sr.height / 2 : sr.x + sr.width / 2;
    const tSec = isLR ? tr.y + tr.height / 2 : tr.x + tr.width / 2;
    const dPrim = tPrim - sPrim;
    const dSec = Math.abs(tSec - sSec);
    const primOverlap = isLR
      ? Math.min(sr.x + sr.width, tr.x + tr.width) - Math.max(sr.x, tr.x) > 10
      : Math.min(sr.y + sr.height, tr.y + tr.height) - Math.max(sr.y, tr.y) > 10;

    if (primOverlap) {
      const adjThreshold = isLR
        ? (sr.height + tr.height) / 2 + 92
        : (sr.width + tr.width) / 2 + 110;
      if (dSec <= adjThreshold) {
        adjacentSameLayerEdgeCount += 1;
      } else {
        jumpingSameLayerEdgeCount += 1;
      }
    } else {
      const expectedForward =
        candidate.view.kind === 'er' && edge.kind === 'foreign_key' ? dPrim < -20 : dPrim > 20;
      const isQueueAsync =
        edge.kind === 'async' && model.entities[edge.sourceEntityId]?.kind === 'queue';
      if (!expectedForward && !isQueueAsync) {
        backwardPrimaryEdgeCount += 1;
      }
      if (Math.abs(dPrim) > (isLR ? 560 : 380)) {
        longBypassEdgeCount += 1;
      }
      if (dSec <= 6) {
        alignedStraightEdgeCount += 1;
      }
    }
  }
  const flowAestheticCost =
    adjacentSameLayerEdgeCount * 38 +
    jumpingSameLayerEdgeCount * 170 +
    longBypassEdgeCount * 65 +
    backwardPrimaryEdgeCount * 200 -
    alignedStraightEdgeCount * 36;

  // 检查 VisualGroup 重排后是否意外框住非成员节点，或两个分组框彼此重叠
  let groupIntruderCount = 0;
  let groupOverlapCount = 0;
  if (
    origView.visualGroups !== undefined &&
    candidate.view.visualGroups !== undefined &&
    origView.visualGroups.length > 0
  ) {
    const cGroups = candidate.view.visualGroups;
    for (let i = 0; i < cGroups.length; i += 1) {
      const ga = cGroups[i]!;
      for (let j = i + 1; j < cGroups.length; j += 1) {
        const gb = cGroups[j]!;
        if (rectsCollide(ga, gb, 0)) {
          groupOverlapCount += 1;
        }
      }
    }
    const origMembersByGid = new Map<string, Set<string>>();
    for (const g of origView.visualGroups) {
      const mSet = new Set<string>();
      for (const [nid, onp] of Object.entries(origView.nodes)) {
        const ent = model.entities[nid];
        const b =
          ent !== undefined
            ? measureCardBounds(
                ent,
                onp.x,
                onp.y,
                candidate.lod,
                onp.collapsed === true,
                relatedMemberIds,
              )
            : { x: onp.x, y: onp.y, width: onp.width ?? 230, height: onp.height ?? 100 };
        const cx = onp.x + (onp.width ?? b.width) / 2;
        const cy = onp.y + (onp.height ?? b.height) / 2;
        if (cx >= g.x && cx <= g.x + g.width && cy >= g.y && cy <= g.y + g.height) {
          mSet.add(nid);
        }
      }
      origMembersByGid.set(g.id, mSet);
    }
    for (const cg of cGroups) {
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
    const score =
      lint.overlapCount * 15000 +
      lint.cardPenetrationCount * 3000 +
      lint.labelCollisionCount * 450 +
      lint.crossingCount * 160 +
      lint.totalBends * 14 +
      (lint.totalEdgeLength / 100) * 5 +
      groupOverlapCount * 12000 +
      groupIntruderCount * 6000 +
      flowAestheticCost +
      lopsidedWallPenalty +
      degenerateChainPenalty +
      aspectPenalty +
      areaPenalty;
    return {
      score,
      hasRoutingDefect:
        lint.overlapCount > 0 || lint.cardPenetrationCount > 0 || lint.labelCollisionCount > 0,
    };
  }

  return {
    score:
      groupOverlapCount * 12000 +
      groupIntruderCount * 6000 +
      flowAestheticCost +
      lopsidedWallPenalty +
      degenerateChainPenalty +
      aspectPenalty +
      areaPenalty,
    hasRoutingDefect: false,
  };
}

function getCandidateStrategiesForView(
  view: ViewDocument,
  strategy: LayoutStrategy,
): ConcreteStrategy[] {
  if (strategy !== 'auto') {
    return [strategy];
  }
  if (view.kind === 'er') {
    const nodeCount = Object.keys(view.nodes).length;
    return nodeCount >= 6
      ? ['cluster', 'layered', 'compact_bfs', 'topo']
      : ['layered', 'compact_bfs', 'topo'];
  }
  return ['layered', 'architectural', 'semantic', 'compact_bfs', 'topo'];
}

function maybeRefineWithBreathingSpace(
  model: SemanticModel,
  view: ViewDocument,
  best: AutoLayoutResult,
  bestDetail: CandidateScoreDetail,
  bestStrategy: ConcreteStrategy,
  options: AutoLayoutOptions,
): AutoLayoutResult {
  const nodeCount = Object.keys(best.view.nodes).length;
  if (!bestDetail.hasRoutingDefect || nodeCount > 30 || options.layerGap !== undefined) {
    return best;
  }
  const baseLayerGap = best.direction === 'LR' ? 190 : 148;
  const baseNodeGap = (options.nodeGap ?? (best.direction === 'LR' ? 56 : 64)) + 24;
  const airyCand = runConcreteAutoLayout(model, view, best.direction, bestStrategy, {
    ...options,
    layerGap: baseLayerGap,
    nodeGap: baseNodeGap,
  });
  const airyDetail = scoreLayoutCandidate(model, view, airyCand);
  return airyDetail.score < bestDetail.score ? airyCand : best;
}

const SEQUENCE_STORAGE_KINDS: ReadonlySet<EntityKind> = new Set<EntityKind>([
  'database',
  'cache',
  'queue',
  'table',
  'cache_key',
  'event_schema',
]);

export interface SequenceLifelineOrderResult {
  lifelineOrder: string[];
  blockCount: number;
}

/**
 * 纯函数：为时序图（kind: "flow"）计算确定性最优生命线列序：
 * 1. 同业务域（domainId）的参与者严格聚合成连续原子块，从根源消除 W_CANVAS_SEQ_FRAGMENTED_DOMAIN_LANE；
 * 2. 入口首调方置左，结合调用先后顺序与纯存储节点后置策略，辅以局部相邻块/块内交换优化，
 *    消除 W_CANVAS_SEQ_BACKWARD_FLOW 并缩短总消息跨度。
 */
export function optimizeSequenceLifelineOrder(
  model: SemanticModel,
  flow: Flow,
): SequenceLifelineOrderResult {
  const baseLayout = computeSequenceLayout(model, flow, { includeDomainLanes: true });
  const participantIds = baseLayout.lifelines.map((lf) => lf.entityId);
  if (participantIds.length <= 1) {
    return { lifelineOrder: participantIds, blockCount: participantIds.length };
  }

  const nonSelfMessages = baseLayout.messages.filter((m) => !m.isSelfCall);
  const firstNonSelf = nonSelfMessages[0];

  const outCount = new Map<string, number>();
  const firstRank = new Map<string, number>();
  let nextRank = 0;
  const assignRank = (id: string): void => {
    if (!firstRank.has(id)) {
      firstRank.set(id, nextRank);
      nextRank += 1;
    }
  };

  if (firstNonSelf !== undefined) {
    assignRank(firstNonSelf.fromEntityId);
    assignRank(firstNonSelf.toEntityId);
  } else if (
    flow.entryPoint !== undefined &&
    participantIds.includes(flow.entryPoint.entityId)
  ) {
    assignRank(flow.entryPoint.entityId);
  }

  for (const msg of nonSelfMessages) {
    outCount.set(msg.fromEntityId, (outCount.get(msg.fromEntityId) ?? 0) + 1);
    assignRank(msg.fromEntityId);
    assignRank(msg.toEntityId);
  }
  for (const id of participantIds) {
    assignRank(id);
  }

  const entryCallerId =
    firstNonSelf?.fromEntityId ??
    (flow.entryPoint !== undefined && participantIds.includes(flow.entryPoint.entityId)
      ? flow.entryPoint.entityId
      : participantIds[0]);

  const isPureStorage = (entityId: string): boolean => {
    const ent = model.entities[entityId];
    if (ent === undefined) return false;
    return SEQUENCE_STORAGE_KINDS.has(ent.kind) && (outCount.get(entityId) ?? 0) === 0;
  };

  interface SequenceBlock {
    key: string;
    domainId?: string;
    members: string[];
    containsEntryCaller: boolean;
    isPureStorageBlock: boolean;
    minRank: number;
  }

  const domainGroups = new Map<string, string[]>();
  const ungroupedIds: string[] = [];

  for (const id of participantIds) {
    const domain = resolveEntityDomain(model, id);
    if (domain !== null && domain.domainId !== '') {
      const list = domainGroups.get(domain.domainId) ?? [];
      list.push(id);
      domainGroups.set(domain.domainId, list);
    } else {
      ungroupedIds.push(id);
    }
  }

  const sortMembersInitial = (ids: string[]): string[] =>
    [...ids].sort((a, b) => {
      const aEntry = a === entryCallerId ? 0 : 1;
      const bEntry = b === entryCallerId ? 0 : 1;
      if (aEntry !== bEntry) return aEntry - bEntry;
      const aStor = isPureStorage(a) ? 1 : 0;
      const bStor = isPureStorage(b) ? 1 : 0;
      if (aStor !== bStor) return aStor - bStor;
      const aRank = firstRank.get(a) ?? Number.MAX_SAFE_INTEGER;
      const bRank = firstRank.get(b) ?? Number.MAX_SAFE_INTEGER;
      if (aRank !== bRank) return aRank - bRank;
      return compareAscii(a, b);
    });

  const blocks: SequenceBlock[] = [];
  for (const [domainId, members] of domainGroups.entries()) {
    const sortedMembers = sortMembersInitial(members);
    const minRank = Math.min(
      ...sortedMembers.map((id) => firstRank.get(id) ?? Number.MAX_SAFE_INTEGER),
    );
    blocks.push({
      key: `domain:${domainId}`,
      domainId,
      members: sortedMembers,
      containsEntryCaller: entryCallerId !== undefined && sortedMembers.includes(entryCallerId),
      isPureStorageBlock: sortedMembers.every((id) => isPureStorage(id)),
      minRank,
    });
  }
  for (const id of ungroupedIds) {
    blocks.push({
      key: `single:${id}`,
      members: [id],
      containsEntryCaller: id === entryCallerId,
      isPureStorageBlock: isPureStorage(id),
      minRank: firstRank.get(id) ?? Number.MAX_SAFE_INTEGER,
    });
  }

  blocks.sort((a, b) => {
    const aEntry = a.containsEntryCaller ? 0 : 1;
    const bEntry = b.containsEntryCaller ? 0 : 1;
    if (aEntry !== bEntry) return aEntry - bEntry;
    const aStor = a.isPureStorageBlock ? 1 : 0;
    const bStor = b.isPureStorageBlock ? 1 : 0;
    if (aStor !== bStor) return aStor - bStor;
    if (a.minRank !== b.minRank) return a.minRank - b.minRank;
    return compareAscii(a.key, b.key);
  });

  const evaluateOrderCost = (order: readonly string[]): number => {
    const pos = new Map<string, number>();
    for (let i = 0; i < order.length; i += 1) {
      const id = order[i];
      if (id !== undefined) pos.set(id, i);
    }
    let cost = 0;
    if (firstNonSelf !== undefined) {
      const fromPos = pos.get(firstNonSelf.fromEntityId) ?? 0;
      const toPos = pos.get(firstNonSelf.toEntityId) ?? 0;
      if (toPos < fromPos) {
        cost += 100_000;
      }
    }
    for (const msg of nonSelfMessages) {
      const fromPos = pos.get(msg.fromEntityId);
      const toPos = pos.get(msg.toEntityId);
      if (fromPos === undefined || toPos === undefined) continue;
      if (toPos < fromPos) {
        cost += 1_000;
      }
      cost += Math.abs(toPos - fromPos);
    }
    return cost;
  };

  const flattenBlocks = (curBlocks: readonly SequenceBlock[]): string[] =>
    curBlocks.flatMap((b) => b.members);

  // 局部交换优化：先对块间相邻交换，再对每个多成员域块内部相邻交换，严格保证同域连续不碎片化
  let bestCost = evaluateOrderCost(flattenBlocks(blocks));
  for (let pass = 0; pass < 8; pass += 1) {
    let improved = false;

    for (let i = 0; i < blocks.length - 1; i += 1) {
      const left = blocks[i];
      const right = blocks[i + 1];
      if (left === undefined || right === undefined) continue;
      blocks[i] = right;
      blocks[i + 1] = left;
      const candCost = evaluateOrderCost(flattenBlocks(blocks));
      if (candCost < bestCost) {
        bestCost = candCost;
        improved = true;
      } else {
        blocks[i] = left;
        blocks[i + 1] = right;
      }
    }

    for (const block of blocks) {
      if (block.members.length <= 1) continue;
      for (let j = 0; j < block.members.length - 1; j += 1) {
        const a = block.members[j];
        const b = block.members[j + 1];
        if (a === undefined || b === undefined) continue;
        block.members[j] = b;
        block.members[j + 1] = a;
        const candCost = evaluateOrderCost(flattenBlocks(blocks));
        if (candCost < bestCost) {
          bestCost = candCost;
          improved = true;
        } else {
          block.members[j] = a;
          block.members[j + 1] = b;
        }
      }
    }

    if (!improved) break;
  }

  return {
    lifelineOrder: flattenBlocks(blocks),
    blockCount: blocks.length,
  };
}

function runSequenceAutoLayout(
  model: SemanticModel,
  view: ViewDocument,
  options: AutoLayoutOptions,
): AutoLayoutResult {
  const lod: LodLevel =
    options.lod ??
    (view.displayMode !== undefined ? resolveViewLayoutLod(view) : 'standard');
  const flowId = view.defaultFlowId;
  const flow = flowId !== undefined ? model.flows[flowId] : undefined;
  if (flow === undefined) {
    return {
      view,
      movedCount: 0,
      addedCount: 0,
      layerCount: 0,
      direction: 'LR',
      lod,
    };
  }

  const maxSeqLifelines = Math.max(2, Math.round(options.maxSeqLifelines ?? 8));
  const shouldAutoFold =
    options.autoFoldLifelines === true ||
    options.strategy === 'compact' ||
    options.strategy === 'cluster';

  const beforeLayout = computeSequenceLayout(model, flow, {
    includeDomainLanes: true,
    ...(view.lifelineOrder !== undefined && view.lifelineOrder.length > 0
      ? { participantOrder: view.lifelineOrder }
      : {}),
    ...(view.foldedLifelineGroups !== undefined && view.foldedLifelineGroups.length > 0
      ? { foldedLifelineGroups: view.foldedLifelineGroups }
      : {}),
  });
  const currentOrder = beforeLayout.lifelines.map((lf) => lf.entityId);
  const optimized = optimizeSequenceLifelineOrder(model, flow);
  let nextOrder = optimized.lifelineOrder;
  let nextFoldedGroups: SequenceFoldedLifelineGroup[] | undefined;

  // 若启用 compact / cluster 或 autoFoldLifelines 且生命线数超出阈值，自动将尾部超出参与者收敛为 REF 生命线分组
  if (shouldAutoFold && nextOrder.length > maxSeqLifelines) {
    const keepCount = Math.max(1, maxSeqLifelines - 1);
    const kept = nextOrder.slice(0, keepCount);
    const tail = nextOrder.slice(keepCount);
    if (tail.length >= 2) {
      const tailDomains = new Set<string>();
      for (const eid of tail) {
        const dom = resolveEntityDomain(model, eid);
        if (dom !== null) tailDomains.add(dom.domainName);
      }
      const label =
        tailDomains.size === 1
          ? Array.from(tailDomains)[0]!
          : tailDomains.size > 1
            ? `${Array.from(tailDomains).slice(0, 2).join(' & ')} (${tail.length})`
            : `Downstream (${tail.length})`;
      const groupId = `ref_tail_${flow.id}`;
      nextFoldedGroups = [{ id: groupId, label, entityIds: tail }];
      nextOrder = [...kept, groupId];
    }
  } else if (options.autoFoldLifelines === false) {
    nextFoldedGroups = undefined;
  } else if (!shouldAutoFold && view.foldedLifelineGroups !== undefined && view.foldedLifelineGroups.length > 0) {
    nextFoldedGroups = view.foldedLifelineGroups;
  }

  if (nextOrder.length <= 1) {
    return {
      view,
      movedCount: 0,
      addedCount: 0,
      layerCount: optimized.blockCount,
      direction: 'LR',
      lod,
    };
  }

  let changedSlots = 0;
  for (let i = 0; i < Math.max(currentOrder.length, nextOrder.length); i += 1) {
    if (currentOrder[i] !== nextOrder[i]) {
      changedSlots += 1;
    }
  }
  const existingStored = view.lifelineOrder;
  const storedDiffers =
    existingStored !== undefined &&
    (existingStored.length !== nextOrder.length ||
      existingStored.some((id, idx) => id !== nextOrder[idx]));
  const foldedDiffers =
    JSON.stringify(view.foldedLifelineGroups ?? []) !== JSON.stringify(nextFoldedGroups ?? []);

  if (changedSlots === 0 && !storedDiffers && !foldedDiffers) {
    return {
      view,
      movedCount: 0,
      addedCount: 0,
      layerCount: optimized.blockCount,
      direction: 'LR',
      lod,
      ...(nextFoldedGroups !== undefined ? { foldedLifelineGroups: nextFoldedGroups } : {}),
    };
  }

  const nextView: ViewDocument = {
    ...view,
    lifelineOrder: nextOrder,
  };
  if (nextFoldedGroups !== undefined && nextFoldedGroups.length > 0) {
    nextView.foldedLifelineGroups = nextFoldedGroups;
  } else {
    delete nextView.foldedLifelineGroups;
  }
  return {
    view: nextView,
    movedCount: changedSlots > 0 ? changedSlots : 1,
    addedCount: 0,
    layerCount: optimized.blockCount,
    direction: 'LR',
    lod,
    ...(nextFoldedGroups !== undefined ? { foldedLifelineGroups: nextFoldedGroups } : {}),
  };
}

/**
 * 计算单视图的确定性自动合理布局：
 * - 指定方向（LR / TB）时，自动在经典架构分层 / 语义分层 / 紧致 BFS / 拓扑分层之间择优，彻底杜绝面条链与边穿卡；
 * - 对时序视图（kind: "flow"）执行确定性生命线列序优化（同域聚合 + 左→右调用顺序）；
 * - 严格遵守 Model/View 物理隔离：仅返回新 ViewDocument，绝不修改 SemanticModel。
 */
export function computeAutoLayout(
  model: SemanticModel,
  view: ViewDocument,
  options: AutoLayoutOptions = {},
): AutoLayoutResult {
  if (view.kind === 'flow') {
    return runSequenceAutoLayout(model, view, options);
  }
  const direction: LayoutDirection = options.direction ?? 'LR';
  const strategies = getCandidateStrategiesForView(view, options.strategy ?? 'auto');
  if (strategies.length === 1) {
    return runConcreteAutoLayout(model, view, direction, strategies[0]!, options);
  }

  let best: AutoLayoutResult | null = null;
  let bestDetail: CandidateScoreDetail = {
    score: Number.POSITIVE_INFINITY,
    hasRoutingDefect: false,
  };
  let bestStrat: ConcreteStrategy = 'architectural';

  for (const strat of strategies) {
    const cand = runConcreteAutoLayout(model, view, direction, strat, options);
    const detail = scoreLayoutCandidate(model, view, cand);
    if (detail.score < bestDetail.score) {
      bestDetail = detail;
      best = cand;
      bestStrat = strat;
    }
  }
  if (best === null) {
    return runConcreteAutoLayout(model, view, direction, 'compact_bfs', options);
  }
  return maybeRefineWithBreathingSpace(model, view, best, bestDetail, bestStrat, options);
}

/**
 * 智能最佳布局引擎：
 * 综合评估 LR（左→右）与 TB（上→下）及 4 套架构分层策略的真实路由与美学可读性代价
 *（零重叠、零穿卡、零同列缠绕、直线对齐、最少交叉与折线拐点、动态边密度走廊、黄金宽屏比例与分组紧凑度），
 * 自动挑选视觉最平衡清晰的最优布局返回。
 */
export function computeSmartAutoLayout(
  model: SemanticModel,
  view: ViewDocument,
  options: Omit<AutoLayoutOptions, 'direction'> & { direction?: SmartLayoutDirection } = {},
): AutoLayoutResult {
  if (view.kind === 'flow') {
    const { direction: _ignored, ...baseOptions } = options;
    return runSequenceAutoLayout(model, view, baseOptions);
  }
  const { direction: requestedDir, ...baseOptions } = options;
  if (requestedDir === 'LR' || requestedDir === 'TB') {
    return computeAutoLayout(model, view, { ...baseOptions, direction: requestedDir });
  }

  const strategies = getCandidateStrategiesForView(view, baseOptions.strategy ?? 'auto');
  let bestLr: AutoLayoutResult | null = null;
  let bestLrDetail: CandidateScoreDetail = {
    score: Number.POSITIVE_INFINITY,
    hasRoutingDefect: false,
  };
  let bestLrStrat: ConcreteStrategy = 'architectural';

  let bestTb: AutoLayoutResult | null = null;
  let bestTbDetail: CandidateScoreDetail = {
    score: Number.POSITIVE_INFINITY,
    hasRoutingDefect: false,
  };
  let bestTbStrat: ConcreteStrategy = 'architectural';

  for (const strat of strategies) {
    const lrCand = runConcreteAutoLayout(model, view, 'LR', strat, baseOptions);
    const lrDetail = scoreLayoutCandidate(model, view, lrCand);
    if (lrDetail.score < bestLrDetail.score) {
      bestLrDetail = lrDetail;
      bestLr = lrCand;
      bestLrStrat = strat;
    }

    const tbCand = runConcreteAutoLayout(model, view, 'TB', strat, baseOptions);
    const tbDetail = scoreLayoutCandidate(model, view, tbCand);
    if (tbDetail.score < bestTbDetail.score) {
      bestTbDetail = tbDetail;
      bestTb = tbCand;
      bestTbStrat = strat;
    }
  }

  if (bestLr === null) {
    return bestTb ?? runConcreteAutoLayout(model, view, 'LR', 'compact_bfs', baseOptions);
  }
  if (bestTb === null) {
    return maybeRefineWithBreathingSpace(model, view, bestLr, bestLrDetail, bestLrStrat, baseOptions);
  }

  // 得分明显更优者胜出；相近时优先宽屏阅读更友好的 LR
  if (bestTbDetail.score + 25 < bestLrDetail.score) {
    return maybeRefineWithBreathingSpace(model, view, bestTb, bestTbDetail, bestTbStrat, baseOptions);
  }
  return maybeRefineWithBreathingSpace(model, view, bestLr, bestLrDetail, bestLrStrat, baseOptions);
}

export interface SwitchViewDisplayModeResult {
  view: ViewDocument;
  /** 是否首次切入目标模式并触发了自动适配布局 */
  autoLaidOut: boolean;
  /** 是否命中并恢复了该模式此前保存的布局快照 */
  restored: boolean;
}

function captureModeLayoutSnapshot(view: ViewDocument): ViewModeLayoutSnapshot {
  const nodes: Record<string, NodeProjection> = {};
  for (const [id, np] of Object.entries(view.nodes)) {
    nodes[id] = { ...np };
  }
  const snap: ViewModeLayoutSnapshot = { nodes };
  if (view.edges !== undefined && Object.keys(view.edges).length > 0) {
    const edges: Record<string, EdgeProjection> = {};
    for (const [eid, ep] of Object.entries(view.edges)) {
      edges[eid] = ep.waypoints !== undefined
        ? { ...ep, waypoints: ep.waypoints.map((pt) => ({ x: pt.x, y: pt.y })) }
        : { ...ep };
    }
    snap.edges = edges;
  }
  if (view.visualGroups !== undefined && view.visualGroups.length > 0) {
    snap.visualGroups = view.visualGroups.map((g) => ({ ...g }));
  }
  return snap;
}

/**
 * 纯函数：切换视图显示模式，并按模式独立保存/恢复布局：
 * 1. 先把当前模式的 nodes / edges / visualGroups 存入 `modeLayouts[prevMode]`；
 * 2. 若目标模式已有保存布局，则无损恢复（自动同步期间新增/删除的实体、分组与隐藏边状态，新增实体防重叠落位）；
 * 3. 若首次切入目标模式（架构 / ER 视图且非空），按目标模式的卡片尺寸自动执行合理布局，避免留白或重叠。
 */
export function switchViewDisplayMode(
  model: SemanticModel,
  view: ViewDocument,
  targetMode: ViewDisplayMode,
  options?: { gridSize?: number },
): SwitchViewDisplayModeResult {
  const prevMode: ViewDisplayMode = view.displayMode ?? 'standard';
  if (prevMode === targetMode) {
    return { view, autoLaidOut: false, restored: false };
  }

  const nextModeLayouts: Partial<Record<ViewDisplayMode, ViewModeLayoutSnapshot>> = {};
  if (view.modeLayouts !== undefined) {
    for (const [k, snap] of Object.entries(view.modeLayouts)) {
      if (snap !== undefined) {
        nextModeLayouts[k as ViewDisplayMode] = structuredClone(snap);
      }
    }
  }
  // 保存离开前的当前模式布局（时序图无节点坐标，不写多余空快照）
  if (view.kind !== 'flow' && Object.keys(view.nodes).length > 0) {
    nextModeLayouts[prevMode] = captureModeLayoutSnapshot(view);
  }
  const savedTarget = nextModeLayouts[targetMode];
  delete nextModeLayouts[targetMode];

  const applyModeFields = (target: ViewDocument): ViewDocument => {
    const out: ViewDocument = { ...target };
    if (targetMode === 'standard') {
      delete out.displayMode;
    } else {
      out.displayMode = targetMode;
    }
    if (Object.keys(nextModeLayouts).length > 0) {
      out.modeLayouts = nextModeLayouts;
    } else {
      delete out.modeLayouts;
    }
    return out;
  };

  // 时序图无手动节点坐标，直接切换显示模式
  if (view.kind === 'flow') {
    return { view: applyModeFields(view), autoLaidOut: false, restored: false };
  }

  // 场景 A：目标模式已有保存布局 → 无损恢复并合并期间的实体/分组增删
  if (savedTarget !== undefined) {
    const gridSize = Math.max(1, options?.gridSize ?? 20);
    const targetLod = resolveViewLayoutLod({ kind: view.kind, displayMode: targetMode });
    const relatedMemberIds = collectViewRelatedMemberIds(model, view);
    const restoredNodes: Record<string, NodeProjection> = {};
    const existingRects: Rect[] = [];
    const newEntityIds: string[] = [];

    for (const entityId of Object.keys(view.nodes).sort(compareAscii)) {
      const savedNode = savedTarget.nodes[entityId];
      const liveNode = view.nodes[entityId];
      if (liveNode === undefined) continue;
      if (savedNode !== undefined) {
        restoredNodes[entityId] = { ...savedNode };
        const ent = model.entities[entityId];
        if (ent !== undefined) {
          const b = measureCardBounds(
            ent,
            savedNode.x,
            savedNode.y,
            resolveEffectiveLod(targetLod, savedNode.lodOverride),
            savedNode.collapsed === true,
            relatedMemberIds,
          );
          existingRects.push({
            x: savedNode.x,
            y: savedNode.y,
            width: savedNode.width ?? b.width,
            height: savedNode.height ?? b.height,
          });
        }
      } else {
        newEntityIds.push(entityId);
      }
    }

    // 期间在其他模式下新增的实体：保留并防重叠落位
    for (const entityId of newEntityIds) {
      const liveNode = view.nodes[entityId];
      if (liveNode === undefined) continue;
      const ent = model.entities[entityId];
      const b =
        ent !== undefined
          ? measureCardBounds(
              ent,
              liveNode.x,
              liveNode.y,
              resolveEffectiveLod(targetLod, liveNode.lodOverride),
              liveNode.collapsed === true,
              relatedMemberIds,
            )
          : { x: liveNode.x, y: liveNode.y, width: liveNode.width ?? 224, height: liveNode.height ?? 84 };
      const w = liveNode.width ?? b.width;
      const h = liveNode.height ?? b.height;
      const pos = findNonOverlappingNodePosition({
        preferredX: liveNode.x,
        preferredY: liveNode.y,
        width: w,
        height: h,
        existingRects,
        gridSize,
      });
      restoredNodes[entityId] = { ...liveNode, x: pos.x, y: pos.y };
      existingRects.push({ x: pos.x, y: pos.y, width: w, height: h });
    }

    const restoredView: ViewDocument = {
      ...view,
      nodes: restoredNodes,
    };

    // 恢复视觉分组几何坐标，但保留期间对标题/配色/层级的修改
    if (view.visualGroups !== undefined && view.visualGroups.length > 0) {
      const savedGroupById = new Map<string, VisualGroup>();
      for (const g of savedTarget.visualGroups ?? []) {
        savedGroupById.set(g.id, g);
      }
      restoredView.visualGroups = view.visualGroups.map((liveGrp) => {
        const savedGrp = savedGroupById.get(liveGrp.id);
        return savedGrp !== undefined
          ? {
              ...liveGrp,
              x: savedGrp.x,
              y: savedGrp.y,
              width: savedGrp.width,
              height: savedGrp.height,
            }
          : { ...liveGrp };
      });
    }

    // 恢复边投影（拐点/锚点），同时保留当前边显隐状态
    const nextEdges: Record<string, EdgeProjection> = {};
    if (savedTarget.edges !== undefined) {
      for (const [eid, ep] of Object.entries(savedTarget.edges)) {
        const cloned: EdgeProjection =
          ep.waypoints !== undefined
            ? { ...ep, waypoints: ep.waypoints.map((pt) => ({ x: pt.x, y: pt.y })) }
            : { ...ep };
        delete cloned.hidden;
        nextEdges[eid] = cloned;
      }
    }
    if (view.edges !== undefined) {
      for (const [eid, liveEp] of Object.entries(view.edges)) {
        if (liveEp.hidden === true) {
          nextEdges[eid] = { ...(nextEdges[eid] ?? {}), hidden: true };
        }
      }
    }
    if (Object.keys(nextEdges).length > 0) {
      restoredView.edges = nextEdges;
    } else {
      delete restoredView.edges;
    }

    return { view: applyModeFields(restoredView), autoLaidOut: false, restored: true };
  }

  // 场景 B：首次切入目标模式 → 按目标模式尺寸自动执行合理布局
  const draftView = applyModeFields(view);
  if (Object.keys(draftView.nodes).length === 0) {
    return { view: draftView, autoLaidOut: false, restored: false };
  }

  const targetLod = resolveViewLayoutLod(draftView);
  const laidOut = computeSmartAutoLayout(model, draftView, {
    direction: 'auto',
    lod: targetLod,
    gridSize: options?.gridSize ?? 20,
    resetWaypoints: true,
  });
  return {
    view: applyModeFields(laidOut.view),
    autoLaidOut: true,
    restored: false,
  };
}
