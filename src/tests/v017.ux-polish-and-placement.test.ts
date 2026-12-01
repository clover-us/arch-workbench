import { describe, expect, it } from 'vitest';
import { computeSmartAutoLayout } from '../core/engine/autoLayout';
import { projectView } from '../core/engine/projection';
import { routeViewEdges } from '../core/engine/router';
import {
  findNonOverlappingNodePosition,
  measureCardBounds,
} from '../core/engine/utils/cardMetrics';
import { createSeedWorkspace } from '../core/schema/seedWorkspace';
import type { Rect, SemanticModel, ViewDocument } from '../core/schema/types';

function rectsOverlap(a: Rect, b: Rect, pad = 0): boolean {
  return (
    a.x < b.x + b.width + pad &&
    a.x + a.width + pad > b.x &&
    a.y < b.y + b.height + pad &&
    a.y + a.height + pad > b.y
  );
}

describe('v0.17.x · 起草体验打磨（防重叠落位、边标签防穿线、单业务域隔离自动布局）', () => {
  it('findNonOverlappingNodePosition：连续在同一点新建 6 个节点时零重叠，空位放点严格对齐原坐标', () => {
    const first = findNonOverlappingNodePosition({
      preferredX: 403,
      preferredY: 237,
      width: 224,
      height: 84,
      existingRects: [],
      gridSize: 20,
    });
    expect(first).toEqual({ x: 400, y: 240 });

    const placed: Rect[] = [{ x: first.x, y: first.y, width: 224, height: 84 }];
    for (let i = 0; i < 5; i += 1) {
      const next = findNonOverlappingNodePosition({
        preferredX: 400,
        preferredY: 240,
        width: 224,
        height: 84,
        existingRects: placed,
        gridSize: 20,
      });
      const candidate: Rect = { x: next.x, y: next.y, width: 224, height: 84 };
      for (const prev of placed) {
        expect(rectsOverlap(candidate, prev, 12)).toBe(false);
      }
      placed.push(candidate);
    }
    expect(placed).toHaveLength(6);
  });

  it('routeViewEdges：同节点多出边时，协议标签胶囊主动避让兄弟边线段（零穿线切割）', () => {
    const model: SemanticModel = {
      schemaVersion: '0.2',
      entities: {
        svc_a: { id: 'svc_a', kind: 'service', name: 'Draft Service 1' },
        cache_a: { id: 'cache_a', kind: 'cache', name: 'Redis Cache 1' },
        db_a: { id: 'db_a', kind: 'database', name: 'Orders DB' },
      },
      relations: {
        rel_cache: {
          id: 'rel_cache',
          kind: 'data_rw',
          source: { entityId: 'svc_a' },
          target: { entityId: 'cache_a' },
          protocol: 'Redis',
        },
        rel_db: {
          id: 'rel_db',
          kind: 'data_rw',
          source: { entityId: 'svc_a' },
          target: { entityId: 'db_a' },
          protocol: 'SQL',
        },
      },
      flows: {},
    };
    const view: ViewDocument = {
      schemaVersion: '0.2',
      id: 'view_l1',
      name: 'L1',
      kind: 'architecture',
      consolidateEdges: true,
      nodes: {
        svc_a: { x: 420, y: 120 },
        cache_a: { x: 420, y: 300 },
        db_a: { x: 420, y: 480 },
      },
    };

    const proj = projectView(model, view);
    const routed = routeViewEdges(model, view, proj.edges, 'standard');
    const cacheEdge = proj.edges.find((e) => e.targetEntityId === 'cache_a');
    const dbEdge = proj.edges.find((e) => e.targetEntityId === 'db_a');
    expect(cacheEdge).toBeDefined();
    expect(dbEdge).toBeDefined();

    const cachePath = routed.paths[cacheEdge!.id]!;
    const dbPath = routed.paths[dbEdge!.id]!;
    const pillRect: Rect = {
      x: cachePath.labelPoint.x - 24,
      y: cachePath.labelPoint.y - 10,
      width: 48,
      height: 20,
    };

    // 验证 SQL 边的任何一段均不切割 Redis 标签胶囊
    for (let i = 0; i < dbPath.points.length - 1; i += 1) {
      const a = dbPath.points[i]!;
      const b = dbPath.points[i + 1]!;
      const minX = Math.min(a.x, b.x);
      const maxX = Math.max(a.x, b.x);
      const minY = Math.min(a.y, b.y);
      const maxY = Math.max(a.y, b.y);
      const cutsPill =
        maxX >= pillRect.x &&
        minX <= pillRect.x + pillRect.width &&
        maxY >= pillRect.y &&
        minY <= pillRect.y + pillRect.height;
      expect(cutsPill).toBe(false);
    }
  });

  it('computeSmartAutoLayout：单业务域 + 域外节点（Trade Domain + gw_api / mq_events）执行泳道隔离，域框绝不吞并域外节点', () => {
    const ws = createSeedWorkspace();
    const view = ws.views['view_l1_system']!;
    const res = computeSmartAutoLayout(ws.model, view, { direction: 'auto' });
    const grp = res.view.visualGroups?.find((g) => g.id === 'vg_trade_zone');
    expect(grp).toBeDefined();

    const domainMembers = ['svc_order', 'svc_inventory', 'svc_payment', 'db_order'];
    for (const id of domainMembers) {
      const np = res.view.nodes[id]!;
      const rect = measureCardBounds(ws.model.entities[id]!, np.x, np.y, 'standard');
      expect(rect.x).toBeGreaterThanOrEqual(grp!.x);
      expect(rect.y).toBeGreaterThanOrEqual(grp!.y);
      expect(rect.x + rect.width).toBeLessThanOrEqual(grp!.x + grp!.width);
      expect(rect.y + rect.height).toBeLessThanOrEqual(grp!.y + grp!.height);
    }

    const outsideNodes = ['gw_api', 'mq_events'];
    const grpRect: Rect = { x: grp!.x, y: grp!.y, width: grp!.width, height: grp!.height };
    for (const id of outsideNodes) {
      const np = res.view.nodes[id]!;
      const rect = measureCardBounds(ws.model.entities[id]!, np.x, np.y, 'standard');
      expect(rectsOverlap(rect, grpRect, 0)).toBe(false);
    }
  });
});
