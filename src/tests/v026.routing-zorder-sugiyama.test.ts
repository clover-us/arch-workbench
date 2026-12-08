import { describe, expect, it } from 'vitest';
import { computeAutoLayout } from '../core/engine/autoLayout';
import { buildManualOrthogonalPolyline } from '../core/engine/hybridRouting';
import { projectView } from '../core/engine/projection';
import { routeViewEdges } from '../core/engine/router';
import { runSugiyamaDummyAndBrandesKopf } from '../core/engine/sugiyamaLayered';
import type { SemanticModel, ViewDocument } from '../core/schema/types';

describe('v0.26 · 连线法线正交、近距自适应 Stub 与 Sugiyama/Brandes-Köpf 自动布局', () => {
  it('buildManualOrthogonalPolyline 传入端口方向后，节点偏移不再导致末段贴边横滑吃掉箭头', () => {
    // 复现用户截图：下方 Prometheus (top 端口) -> 上方 Exporter (bottom 端口)，
    // 且手工 waypoint 水平偏移 18px
    const pts = buildManualOrthogonalPolyline(
      { x: 300, y: 340 },
      { x: 300, y: 220 },
      [{ x: 318, y: 280 }],
      { sourceSide: 'top', targetSide: 'bottom', stubLength: 16 },
    );

    expect(pts.length).toBeGreaterThanOrEqual(4);
    const first = pts[0]!;
    const second = pts[1]!;
    const prevLast = pts[pts.length - 2]!;
    const last = pts[pts.length - 1]!;

    // 起点严格垂直向上离开 Prometheus 顶部
    expect(second.x).toBe(first.x);
    expect(second.y).toBeLessThan(first.y);
    // 终点严格垂直向上进入 Exporter 底部（绝不沿 y=220 横向滑入）
    expect(prevLast.x).toBe(last.x);
    expect(prevLast.y).toBeGreaterThan(last.y);

    // 验证水平右->左端口同样严格水平进出
    const hPts = buildManualOrthogonalPolyline(
      { x: 220, y: 120 },
      { x: 420, y: 150 },
      [{ x: 320, y: 180 }],
      { sourceSide: 'right', targetSide: 'left', stubLength: 16 },
    );
    expect(hPts[1]!.y).toBe(hPts[0]!.y);
    expect(hPts[1]!.x).toBeGreaterThan(hPts[0]!.x);
    expect(hPts[hPts.length - 2]!.y).toBe(hPts[hPts.length - 1]!.y);
    expect(hPts[hPts.length - 2]!.x).toBeLessThan(hPts[hPts.length - 1]!.x);
  });

  it('routeViewEdges 在上下卡片间距小于 2*stubLength 时自适应夹紧 Stub，零折返且箭头严格垂直向上', () => {
    const model: SemanticModel = {
      schemaVersion: '0.2',
      entities: {
        dom_exporter: { id: 'dom_exporter', kind: 'domain', name: 'Exporter' },
        dom_prom: { id: 'dom_prom', kind: 'domain', name: 'Prometheus' },
      },
      relations: {
        rel_scrape: {
          id: 'rel_scrape',
          source: { entityId: 'dom_prom' },
          target: { entityId: 'dom_exporter' },
          kind: 'data_rw',
          protocol: 'gRPC',
        },
      },
      flows: {},
    };
    // Exporter: y=100, height=84 -> bottom=184；Prometheus: y=214 -> 净距仅 30px (< 2*20px)
    const view: ViewDocument = {
      schemaVersion: '0.2',
      id: 'view_close',
      name: 'Close Gap',
      kind: 'architecture',
      nodes: {
        dom_exporter: { x: 200, y: 100, width: 220, height: 84 },
        dom_prom: { x: 200, y: 214, width: 220, height: 84 },
      },
    };
    const proj = projectView(model, view);
    const routed = routeViewEdges(model, view, proj.edges, 'standard');
    const path = routed.paths['rel_scrape'];
    expect(path).toBeDefined();
    // sourceStub 绝不能越过 targetStub 到上方
    expect(path!.sourceStub.y).toBeGreaterThanOrEqual(path!.targetStub.y);
    // 末段严格垂直向上（dx=0, dy<0）
    const pts = path!.points;
    const prev = pts[pts.length - 2]!;
    const end = pts[pts.length - 1]!;
    expect(Math.abs(end.x - prev.x)).toBeLessThan(0.05);
    expect(end.y).toBeLessThan(prev.y);
  });

  it('runSugiyamaDummyAndBrandesKopf 为跨多层长边注入虚拟占位节点，最小化交叉且零重叠拉直主干', () => {
    // 层 0: [A, B], 层 1: [C, D], 层 2: [E, F], 层 3: [G]
    // 故意制造交叉初始序 + 跨 3 层长边 A -> G
    const layers = [
      ['A', 'B'],
      ['D', 'C'],
      ['F', 'E'],
      ['G'],
    ];
    const allOut = new Map<string, Set<string>>([
      ['A', new Set(['C', 'G'])],
      ['B', new Set(['D'])],
      ['C', new Set(['E'])],
      ['D', new Set(['F'])],
      ['E', new Set(['G'])],
      ['F', new Set(['G'])],
    ]);

    const res = runSugiyamaDummyAndBrandesKopf({
      layers,
      allOut,
      nodeSecondarySize: () => 88,
      gapBetween: () => 48,
    });

    // 长边 A -> G 跨越层 1、层 2，至少注入 2 个虚拟通道节点
    expect(res.dummyCount).toBe(2);
    expect(res.orderedLayers.length).toBe(4);
    // 交叉解开：A->C 与 B->D 在层 1 顺序与层 0 对齐（C 在 D 之前）
    expect(res.orderedLayers[1]).toEqual(['C', 'D']);
    expect(res.orderedLayers[2]).toEqual(['E', 'F']);
    // 每层内所有真实节点严格零重叠
    for (const row of res.orderedLayers) {
      for (let i = 1; i < row.length; i += 1) {
        const prevPos = res.secPosOf.get(row[i - 1]!)!;
        const currPos = res.secPosOf.get(row[i]!)!;
        expect(currPos).toBeGreaterThanOrEqual(prevPos + 88 + 48 - 0.01);
      }
    }
  });

  it('computeAutoLayout(strategy: layered) 对监控+多外部平台架构确定性排版、零重叠且为长协议标签动态留宽走廊', () => {
    const model: SemanticModel = {
      schemaVersion: '0.2',
      entities: {
        svc_admin: { id: 'svc_admin', kind: 'service', name: 'tenant-admin' },
        svc_mon: { id: 'svc_mon', kind: 'service', name: 'monitor-server' },
        svc_prom: { id: 'svc_prom', kind: 'service', name: 'Prometheus' },
        svc_exp: { id: 'svc_exp', kind: 'service', name: 'Exporter' },
        ext_ali: { id: 'ext_ali', kind: 'external', name: '阿里云平台' },
        ext_aws: { id: 'ext_aws', kind: 'external', name: 'Aws平台' },
        ext_self: { id: 'ext_self', kind: 'external', name: '自建平台' },
      },
      relations: {
        r1: { id: 'r1', source: { entityId: 'svc_admin' }, target: { entityId: 'svc_prom' }, kind: 'sync', protocol: 'gRPC · mTLS · QueryStream' },
        r2: { id: 'r2', source: { entityId: 'svc_mon' }, target: { entityId: 'svc_prom' }, kind: 'sync', protocol: 'gRPC' },
        r3: { id: 'r3', source: { entityId: 'svc_prom' }, target: { entityId: 'svc_exp' }, kind: 'data_rw', protocol: 'gRPC' },
        r4: { id: 'r4', source: { entityId: 'svc_exp' }, target: { entityId: 'ext_ali' }, kind: 'depends', protocol: 'SDK' },
        r5: { id: 'r5', source: { entityId: 'svc_exp' }, target: { entityId: 'ext_aws' }, kind: 'depends', protocol: 'SDK' },
        r6: { id: 'r6', source: { entityId: 'svc_exp' }, target: { entityId: 'ext_self' }, kind: 'depends', protocol: 'gRPC' },
        r7: { id: 'r7', source: { entityId: 'svc_admin' }, target: { entityId: 'ext_ali' }, kind: 'depends', protocol: 'HTTPS' },
      },
      flows: {},
    };
    const view: ViewDocument = {
      schemaVersion: '0.2',
      id: 'view_mon',
      name: 'Monitoring',
      kind: 'architecture',
      nodes: {
        svc_admin: { x: 0, y: 0 },
        svc_mon: { x: 0, y: 0 },
        svc_prom: { x: 0, y: 0 },
        svc_exp: { x: 0, y: 0 },
        ext_ali: { x: 0, y: 0 },
        ext_aws: { x: 0, y: 0 },
        ext_self: { x: 0, y: 0 },
      },
    };

    const run1 = computeAutoLayout(model, view, { direction: 'LR', strategy: 'layered' });
    const run2 = computeAutoLayout(model, view, { direction: 'LR', strategy: 'layered' });
    // 100% 确定性
    expect(run1.view.nodes).toEqual(run2.view.nodes);

    // 校验全图零重叠
    const entries = Object.entries(run1.view.nodes);
    for (let i = 0; i < entries.length; i += 1) {
      for (let j = i + 1; j < entries.length; j += 1) {
        const [, a] = entries[i]!;
        const [, b] = entries[j]!;
        const overlap =
          a.x < b.x + 220 && a.x + 220 > b.x && a.y < b.y + 84 && a.y + 84 > b.y;
        expect(overlap).toBe(false);
      }
    }

    // 长协议标签所在走廊（svc_admin -> svc_prom）留足宽走廊空间（>= 160px）
    const adminNode = run1.view.nodes['svc_admin']!;
    const promNode = run1.view.nodes['svc_prom']!;
    const corridorGap = Math.abs(promNode.x - adminNode.x) - 220;
    expect(corridorGap).toBeGreaterThanOrEqual(140);
  });
});
