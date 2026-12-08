// ============================================================================
// Pure-TS Sugiyama / ELK-Layered Core:
// 1. Multi-layer Dummy Node Expansion (dedicated highway corridors for long edges)
// 2. Weighted-Median + Adjacent Transpose Crossing Minimization
// 3. Brandes-Köpf (2001) 4-Direction Vertical Alignment & Balanced Median
// Zero external dependencies — 100% deterministic pure TypeScript.
// ============================================================================

export interface SugiyamaLayeredInput {
  layers: string[][];
  allOut: ReadonlyMap<string, ReadonlySet<string>>;
  nodeSecondarySize: (id: string) => number;
  gapBetween: (prevId: string, currId: string) => number;
  groupKeyOf?: (id: string) => string;
  dummyCorridorThickness?: number;
}

export interface SugiyamaLayeredOutput {
  /** 去除虚拟节点后、按交叉最小化排好序的每层真实节点列表 */
  orderedLayers: string[][];
  /** 每个真实节点的次轴起始坐标（LR 下为 y，TB 下为 x），已保证零重叠且主干对齐拉直 */
  secPosOf: Map<string, number>;
  /** 注入并参与通道预留的虚拟节点数量 */
  dummyCount: number;
}

const DUMMY_PREFIX = '__aw_dummy__';

function isDummyId(id: string): boolean {
  return id.startsWith(DUMMY_PREFIX);
}

function compareAscii(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

interface AugmentedGraph {
  layers: string[][];
  layerOf: Map<string, number>;
  /** 正向单层邻接（l -> l + 1） */
  downAdj: Map<string, string[]>;
  /** 反向单层邻接（l -> l - 1） */
  upAdj: Map<string, string[]>;
  dummyCount: number;
}

/**
 * 将跨多层边（|l(v) - l(u)| > 1）拆分为相邻层之间的单层链，并在每个中间层注入虚拟占位节点。
 */
function buildDummyAugmentedGraph(
  inputLayers: string[][],
  allOut: ReadonlyMap<string, ReadonlySet<string>>,
): AugmentedGraph {
  const layers: string[][] = inputLayers.map((l) => [...l]);
  const layerOf = new Map<string, number>();
  const downAdj = new Map<string, string[]>();
  const upAdj = new Map<string, string[]>();

  const ensureNode = (id: string): void => {
    if (!downAdj.has(id)) downAdj.set(id, []);
    if (!upAdj.has(id)) upAdj.set(id, []);
  };

  for (let l = 0; l < layers.length; l += 1) {
    for (const id of layers[l] ?? []) {
      layerOf.set(id, l);
      ensureNode(id);
    }
  }

  // 收集去重后的无向层间边（统一方向为低层 -> 高层，供交叉计算与 BK 块对齐使用）
  const edgePairs: Array<{ u: string; v: string; lu: number; lv: number }> = [];
  const seenUndirected = new Set<string>();
  const sortedSources = Array.from(allOut.keys()).sort(compareAscii);
  for (const rawU of sortedSources) {
    const lu = layerOf.get(rawU);
    if (lu === undefined) continue;
    const targets = Array.from(allOut.get(rawU) ?? []).sort(compareAscii);
    for (const rawV of targets) {
      const lv = layerOf.get(rawV);
      if (lv === undefined || lu === lv) continue;
      const u = lu < lv ? rawU : rawV;
      const v = lu < lv ? rawV : rawU;
      const key = `${u}\u0000${v}`;
      if (seenUndirected.has(key)) continue;
      seenUndirected.add(key);
      edgePairs.push({ u, v, lu: Math.min(lu, lv), lv: Math.max(lu, lv) });
    }
  }

  let dummySeq = 0;
  for (const { u, v, lu, lv } of edgePairs) {
    if (lv - lu === 1) {
      downAdj.get(u)?.push(v);
      upAdj.get(v)?.push(u);
      continue;
    }
    let prev = u;
    for (let midL = lu + 1; midL < lv; midL += 1) {
      dummySeq += 1;
      const dummyId = `${DUMMY_PREFIX}${dummySeq}`;
      ensureNode(dummyId);
      layers[midL]?.push(dummyId);
      layerOf.set(dummyId, midL);
      downAdj.get(prev)?.push(dummyId);
      upAdj.get(dummyId)?.push(prev);
      prev = dummyId;
    }
    downAdj.get(prev)?.push(v);
    upAdj.get(v)?.push(prev);
  }

  return { layers, layerOf, downAdj, upAdj, dummyCount: dummySeq };
}

/**
 * 统计相邻两层（upperLayer -> lowerLayer）之间的边交叉总数（含虚拟长边高权重）。
 */
function countCrossingsBetween(
  upperLayer: readonly string[],
  lowerLayer: readonly string[],
  downAdj: ReadonlyMap<string, readonly string[]>,
): number {
  const lowerPos = new Map<string, number>();
  for (let i = 0; i < lowerLayer.length; i += 1) {
    const id = lowerLayer[i];
    if (id !== undefined) lowerPos.set(id, i);
  }

  const segs: Array<{ uPos: number; vPos: number; isInner: boolean }> = [];
  for (let i = 0; i < upperLayer.length; i += 1) {
    const u = upperLayer[i];
    if (u === undefined) continue;
    const nbrs = downAdj.get(u);
    if (nbrs === undefined) continue;
    const uDummy = isDummyId(u);
    for (const v of nbrs) {
      const vp = lowerPos.get(v);
      if (vp !== undefined) {
        segs.push({ uPos: i, vPos: vp, isInner: uDummy && isDummyId(v) });
      }
    }
  }

  let crossings = 0;
  for (let i = 0; i < segs.length; i += 1) {
    const a = segs[i];
    if (a === undefined) continue;
    for (let j = i + 1; j < segs.length; j += 1) {
      const b = segs[j];
      if (b === undefined) continue;
      if ((a.uPos < b.uPos && a.vPos > b.vPos) || (a.uPos > b.uPos && a.vPos < b.vPos)) {
        // 两条内部虚拟通道交叉施加更高权重，迫使长边通道彻底解开
        crossings += a.isInner && b.isInner ? 3 : 1;
      }
    }
  }
  return crossings;
}

function weightedMedianPosition(positions: number[]): number | null {
  if (positions.length === 0) return null;
  positions.sort((a, b) => a - b);
  const m = positions.length >> 1;
  if (positions.length % 2 === 1) {
    return positions[m] ?? null;
  }
  if (positions.length === 2) {
    return ((positions[0] ?? 0) + (positions[1] ?? 0)) / 2;
  }
  const leftSpan = (positions[m - 1] ?? 0) - (positions[0] ?? 0);
  const rightSpan = (positions[positions.length - 1] ?? 0) - (positions[m] ?? 0);
  const denom = leftSpan + rightSpan;
  if (denom <= 1e-6) {
    return ((positions[m - 1] ?? 0) + (positions[m] ?? 0)) / 2;
  }
  return ((positions[m - 1] ?? 0) * rightSpan + (positions[m] ?? 0) * leftSpan) / denom;
}

/**
 * 标准 Gansner-ELK 交叉最小化：加权中位数正反多趟扫描 + 局部相邻交换精调。
 */
function minimizeCrossings(
  aug: AugmentedGraph,
  groupKeyOf?: (id: string) => string,
): void {
  const { layers, downAdj, upAdj } = aug;
  const layerCount = layers.length;
  if (layerCount <= 1) return;

  const reorderLayer = (
    layerIdx: number,
    refLayer: readonly string[],
    adj: ReadonlyMap<string, readonly string[]>,
  ): void => {
    const layer = layers[layerIdx];
    if (layer === undefined || layer.length <= 1) return;
    const refPos = new Map<string, number>();
    for (let i = 0; i < refLayer.length; i += 1) {
      const id = refLayer[i];
      if (id !== undefined) refPos.set(id, i);
    }

    const medianByNode = new Map<string, number>();
    const origIdx = new Map<string, number>();
    for (let i = 0; i < layer.length; i += 1) {
      const id = layer[i];
      if (id === undefined) continue;
      origIdx.set(id, i);
      const nbrPositions: number[] = [];
      for (const n of adj.get(id) ?? []) {
        const p = refPos.get(n);
        if (p !== undefined) nbrPositions.push(p);
      }
      const med = weightedMedianPosition(nbrPositions);
      medianByNode.set(id, med ?? i);
    }

    layer.sort((a, b) => {
      const ma = medianByNode.get(a) ?? 0;
      const mb = medianByNode.get(b) ?? 0;
      if (Math.abs(ma - mb) > 1e-4) return ma - mb;
      if (groupKeyOf !== undefined) {
        const ga = isDummyId(a) ? '' : groupKeyOf(a);
        const gb = isDummyId(b) ? '' : groupKeyOf(b);
        if (ga !== '' && gb !== '' && ga !== gb) return compareAscii(ga, gb);
      }
      return (origIdx.get(a) ?? 0) - (origIdx.get(b) ?? 0);
    });
  };

  const layerLocalCost = (l: number): number => {
    let c = 0;
    const prev = layers[l - 1];
    const curr = layers[l];
    const next = layers[l + 1];
    if (prev !== undefined && curr !== undefined) {
      c += countCrossingsBetween(prev, curr, downAdj);
    }
    if (curr !== undefined && next !== undefined) {
      c += countCrossingsBetween(curr, next, downAdj);
    }
    return c;
  };

  // 6 趟正反加权中位数扫描
  for (let pass = 0; pass < 3; pass += 1) {
    for (let l = 1; l < layerCount; l += 1) {
      reorderLayer(l, layers[l - 1] ?? [], upAdj);
    }
    for (let l = layerCount - 2; l >= 0; l -= 1) {
      reorderLayer(l, layers[l + 1] ?? [], downAdj);
    }
  }

  // 相邻交换（Transpose）局部精调，彻底消除中位数启发式的残余局部交叉
  for (let sweep = 0; sweep < 4; sweep += 1) {
    let improved = false;
    for (let l = 0; l < layerCount; l += 1) {
      const layer = layers[l];
      if (layer === undefined || layer.length <= 1) continue;
      let bestCost = layerLocalCost(l);
      for (let i = 0; i < layer.length - 1; i += 1) {
        const a = layer[i];
        const b = layer[i + 1];
        if (a === undefined || b === undefined) continue;
        layer[i] = b;
        layer[i + 1] = a;
        const candCost = layerLocalCost(l);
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
 * 标记 Type-1 冲突（非内部边与内部虚拟长边段交叉时，禁止非内部边参与垂直块对齐，优先保直长边）。
 */
function markType1Conflicts(aug: AugmentedGraph): Set<string> {
  const conflicts = new Set<string>();
  const { layers, downAdj } = aug;

  for (let l = 1; l < layers.length - 2; l += 1) {
    const upper = layers[l] ?? [];
    const lower = layers[l + 1] ?? [];
    const lowerPos = new Map<string, number>();
    lower.forEach((id, idx) => lowerPos.set(id, idx));

    let k0 = 0;
    let scanIdx = 0;
    for (let i = 0; i < lower.length; i += 1) {
      const v = lower[i];
      if (v === undefined) continue;
      const isLast = i === lower.length - 1;
      let innerUpperIdx = -1;
      if (isDummyId(v)) {
        const ups = aug.upAdj.get(v) ?? [];
        const onlyUp = ups[0];
        if (onlyUp !== undefined && isDummyId(onlyUp)) {
          innerUpperIdx = upper.indexOf(onlyUp);
        }
      }
      if (isLast || innerUpperIdx >= 0) {
        const k1 = innerUpperIdx >= 0 ? innerUpperIdx : upper.length - 1;
        while (scanIdx <= i) {
          const w = lower[scanIdx];
          if (w !== undefined) {
            for (const u of aug.upAdj.get(w) ?? []) {
              const uIdx = upper.indexOf(u);
              if (uIdx >= 0 && (uIdx < k0 || uIdx > k1)) {
                conflicts.add(`${u}\u0000${w}`);
              }
            }
          }
          scanIdx += 1;
        }
        k0 = k1;
      }
    }
    // 消除 unused lowerPos 警告，确保编译器严格通过
    void lowerPos;
    void downAdj;
  }

  return conflicts;
}

/**
 * Brandes-Köpf 单方向对齐与块压缩（支持 4 种象限方向：上/下 × 左/右）。
 */
function runBrandesKopfPass(
  aug: AugmentedGraph,
  conflicts: ReadonlySet<string>,
  verticalDir: 'down' | 'up',
  horizontalDir: 'left' | 'right',
  sizeOf: (id: string) => number,
  gapBetween: (prevId: string, currId: string) => number,
): Map<string, number> {
  const { layers, upAdj, downAdj } = aug;
  const allNodes: string[] = [];
  const layerOrder: string[][] = [];

  for (let l = 0; l < layers.length; l += 1) {
    const src = layers[l] ?? [];
    const ordered = horizontalDir === 'left' ? [...src] : [...src].reverse();
    layerOrder.push(ordered);
    for (const id of ordered) allNodes.push(id);
  }

  const posInLayer = new Map<string, number>();
  const predInLayer = new Map<string, string>();
  for (const row of layerOrder) {
    for (let i = 0; i < row.length; i += 1) {
      const id = row[i];
      if (id === undefined) continue;
      posInLayer.set(id, i);
      if (i > 0) {
        const prev = row[i - 1];
        if (prev !== undefined) predInLayer.set(id, prev);
      }
    }
  }

  const root = new Map<string, string>();
  const align = new Map<string, string>();
  for (const id of allNodes) {
    root.set(id, id);
    align.set(id, id);
  }

  // Step 1: 垂直块对齐（沿 verticalDir 扫描每层，连接中位数邻居）
  const lStart = verticalDir === 'down' ? 1 : layerOrder.length - 2;
  const lEnd = verticalDir === 'down' ? layerOrder.length : -1;
  const lStep = verticalDir === 'down' ? 1 : -1;

  for (let l = lStart; l !== lEnd; l += lStep) {
    const row = layerOrder[l] ?? [];
    let r = -1;
    for (const v of row) {
      const rawNbrs = verticalDir === 'down' ? (upAdj.get(v) ?? []) : (downAdj.get(v) ?? []);
      if (rawNbrs.length === 0) continue;
      const sortedNbrs = [...rawNbrs].sort(
        (a, b) => (posInLayer.get(a) ?? 0) - (posInLayer.get(b) ?? 0),
      );
      const d = sortedNbrs.length;
      const lowMid = Math.floor((d - 1) / 2);
      const highMid = Math.ceil((d - 1) / 2);
      const mids = lowMid === highMid ? [lowMid] : [lowMid, highMid];

      for (const m of mids) {
        if (align.get(v) !== v) break;
        const u = sortedNbrs[m];
        if (u === undefined) continue;
        const conflictKey = verticalDir === 'down' ? `${u}\u0000${v}` : `${v}\u0000${u}`;
        const uPos = posInLayer.get(u) ?? -1;
        if (!conflicts.has(conflictKey) && r < uPos) {
          align.set(u, v);
          const uRoot = root.get(u) ?? u;
          root.set(v, uRoot);
          align.set(v, uRoot);
          r = uPos;
        }
      }
    }
  }

  // Step 2: 水平紧凑排布（按真实卡片中心对齐，保留动态卡片宽高与分组间距）
  const sink = new Map<string, string>();
  const shift = new Map<string, number>();
  const centerCoord = new Map<string, number>();

  for (const id of allNodes) {
    sink.set(id, id);
    shift.set(id, Number.POSITIVE_INFINITY);
  }

  const placeBlock = (v: string): void => {
    if (centerCoord.has(v)) return;
    centerCoord.set(v, 0);
    let w = v;
    let guard = 0;
    do {
      guard += 1;
      const pred = predInLayer.get(w);
      if (pred !== undefined) {
        const u = root.get(pred) ?? pred;
        placeBlock(u);
        if (sink.get(v) === v) {
          sink.set(v, sink.get(u) ?? u);
        }
        // 在水平镜像（right）方向下，原始左右邻接关系互换
        const leftNode = horizontalDir === 'left' ? pred : w;
        const rightNode = horizontalDir === 'left' ? w : pred;
        const requiredCenterDist =
          sizeOf(pred) / 2 + gapBetween(leftNode, rightNode) + sizeOf(w) / 2;

        if (sink.get(v) !== sink.get(u)) {
          const uSink = sink.get(u) ?? u;
          const delta = (centerCoord.get(v) ?? 0) - (centerCoord.get(u) ?? 0) - requiredCenterDist;
          shift.set(uSink, Math.min(shift.get(uSink) ?? Number.POSITIVE_INFINITY, delta));
        } else {
          centerCoord.set(
            v,
            Math.max(centerCoord.get(v) ?? 0, (centerCoord.get(u) ?? 0) + requiredCenterDist),
          );
        }
      }
      w = align.get(w) ?? v;
    } while (w !== v && guard <= allNodes.length + 2);
  };

  for (const id of allNodes) {
    if (root.get(id) === id) {
      placeBlock(id);
    }
  }

  const finalCenter = new Map<string, number>();
  for (const id of allNodes) {
    const r = root.get(id) ?? id;
    let c = centerCoord.get(r) ?? 0;
    const s = sink.get(r) ?? r;
    const sh = shift.get(s) ?? Number.POSITIVE_INFINITY;
    if (Number.isFinite(sh)) {
      c += sh;
    }
    // 右向扫描镜像回标准递增坐标系
    finalCenter.set(id, horizontalDir === 'left' ? c : -c);
  }

  return finalCenter;
}

/**
 * 执行完整 Sugiyama（Dummy Nodes + 交叉最小化 + Brandes-Köpf 四向平衡中位数）次轴坐标计算。
 */
export function runSugiyamaDummyAndBrandesKopf(
  input: SugiyamaLayeredInput,
): SugiyamaLayeredOutput {
  const dummyThickness = input.dummyCorridorThickness ?? 26;
  const aug = buildDummyAugmentedGraph(input.layers, input.allOut);
  minimizeCrossings(aug, input.groupKeyOf);
  const conflicts = markType1Conflicts(aug);

  const sizeOf = (id: string): number =>
    isDummyId(id) ? dummyThickness : input.nodeSecondarySize(id);

  const gapBetween = (a: string, b: string): number => {
    if (isDummyId(a) || isDummyId(b)) {
      return 24;
    }
    return input.gapBetween(a, b);
  };

  // 运行 4 象限 Brandes-Köpf 对齐
  const passes: Array<{ dir: 'left' | 'right'; centers: Map<string, number> }> = [
    {
      dir: 'left',
      centers: runBrandesKopfPass(aug, conflicts, 'down', 'left', sizeOf, gapBetween),
    },
    {
      dir: 'right',
      centers: runBrandesKopfPass(aug, conflicts, 'down', 'right', sizeOf, gapBetween),
    },
    {
      dir: 'left',
      centers: runBrandesKopfPass(aug, conflicts, 'up', 'left', sizeOf, gapBetween),
    },
    {
      dir: 'right',
      centers: runBrandesKopfPass(aug, conflicts, 'up', 'right', sizeOf, gapBetween),
    },
  ];

  // 计算每趟跨度，并向最紧凑的一趟对齐边界
  const bounds = passes.map((p) => {
    let minVal = Number.POSITIVE_INFINITY;
    let maxVal = Number.NEGATIVE_INFINITY;
    for (const [id, c] of p.centers.entries()) {
      const half = sizeOf(id) / 2;
      if (c - half < minVal) minVal = c - half;
      if (c + half > maxVal) maxVal = c + half;
    }
    if (!Number.isFinite(minVal)) {
      return { minVal: 0, maxVal: 0, width: 0 };
    }
    return { minVal, maxVal, width: maxVal - minVal };
  });

  let refIdx = 0;
  for (let i = 1; i < bounds.length; i += 1) {
    if ((bounds[i]?.width ?? Number.POSITIVE_INFINITY) < (bounds[refIdx]?.width ?? Number.POSITIVE_INFINITY)) {
      refIdx = i;
    }
  }
  const refBounds = bounds[refIdx] ?? { minVal: 0, maxVal: 0, width: 0 };

  const alignedPasses: Array<Map<string, number>> = passes.map((p, idx) => {
    const b = bounds[idx] ?? { minVal: 0, maxVal: 0, width: 0 };
    const delta =
      p.dir === 'left' ? refBounds.minVal - b.minVal : refBounds.maxVal - b.maxVal;
    const shifted = new Map<string, number>();
    for (const [id, c] of p.centers.entries()) {
      shifted.set(id, c + delta);
    }
    return shifted;
  });

  // 取 4 趟中间两值的平均（Brandes-Köpf Balanced Median），兼顾对称性与主干直线度
  const combinedCenter = new Map<string, number>();
  for (const row of aug.layers) {
    for (const id of row) {
      const vals = alignedPasses
        .map((m) => m.get(id) ?? 0)
        .sort((a, b) => a - b);
      const midAvg = ((vals[1] ?? vals[0] ?? 0) + (vals[2] ?? vals[1] ?? 0)) / 2;
      combinedCenter.set(id, midAvg);
    }
  }

  // 剥离虚拟节点，保留每层真实节点顺序并强制执行单调防重叠校核（零重叠保证）
  const orderedLayers: string[][] = [];
  const secPosOf = new Map<string, number>();

  for (const row of aug.layers) {
    const realRow = row.filter((id) => !isDummyId(id));
    orderedLayers.push(realRow);
    let prevEnd = Number.NEGATIVE_INFINITY;
    for (let i = 0; i < realRow.length; i += 1) {
      const id = realRow[i];
      if (id === undefined) continue;
      const sz = input.nodeSecondarySize(id);
      let start = (combinedCenter.get(id) ?? 0) - sz / 2;
      if (i > 0) {
        const prevId = realRow[i - 1];
        const minGap = prevId !== undefined ? input.gapBetween(prevId, id) : 32;
        if (start < prevEnd + minGap) {
          start = prevEnd + minGap;
        }
      }
      secPosOf.set(id, start);
      prevEnd = start + sz;
    }
  }

  return {
    orderedLayers,
    secPosOf,
    dummyCount: aug.dummyCount,
  };
}
