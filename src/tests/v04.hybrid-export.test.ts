import { describe, expect, it } from 'vitest';
import { createSeedWorkspace } from '../core/schema/seedWorkspace';
import { WORKSPACE_FILE_PATHS } from '../core/schema/constants';
import {
  applyAxisGridLock,
  computeDraggedSegmentWaypoints,
  computeSnapGuides,
} from '../core/engine/hybridRouting';
import { projectView } from '../core/engine/projection';
import { routeViewEdges } from '../core/engine/router';
import { serializeWorkspace } from '../core/engine/serializer';
import { generateStandaloneSvg } from '../core/engine/svgExporter';

describe('v0.4 · 混合路由拖拽折线段、磁吸对齐与双主题 SVG 矢量导出', () => {
  it('拖拽水平/垂直边段后生成严格正交的 waypoints，且仅脏标 views/*.view.yaml', () => {
    const ws = createSeedWorkspace();
    const baseFiles = serializeWorkspace(ws);
    const l1 = ws.views['view_l1_system'];
    expect(l1).toBeDefined();
    if (!l1) return;

    const proj = projectView(ws.model, l1);
    const routed = routeViewEdges(ws.model, l1, proj.edges, 'standard');
    const edge = proj.edges[0];
    expect(edge).toBeDefined();
    if (!edge) return;
    const path = routed.paths[edge.id];
    expect(path).toBeDefined();
    if (!path) return;

    const dragged = computeDraggedSegmentWaypoints(path.points, 0, 20, -40);
    expect(dragged.waypoints.length).toBeGreaterThanOrEqual(2);

    // 验证全部线段严格正交
    for (let i = 0; i < dragged.previewPoints.length - 1; i += 1) {
      const a = dragged.previewPoints[i];
      const b = dragged.previewPoints[i + 1];
      if (!a || !b) continue;
      const isOrtho = Math.abs(a.x - b.x) < 0.05 || Math.abs(a.y - b.y) < 0.05;
      expect(isOrtho).toBe(true);
    }

    // 写入 EdgeProjection.waypoints 并重新路由：应仅脏标 view_l1_system.view.yaml
    l1.edges = {
      [edge.id]: { waypoints: dragged.waypoints },
    };
    const nextFiles = serializeWorkspace(ws);
    expect(nextFiles[WORKSPACE_FILE_PATHS.ENTITIES]).toBe(baseFiles[WORKSPACE_FILE_PATHS.ENTITIES]);
    expect(nextFiles[WORKSPACE_FILE_PATHS.RELATIONS]).toBe(baseFiles[WORKSPACE_FILE_PATHS.RELATIONS]);
    expect(nextFiles[WORKSPACE_FILE_PATHS.viewPath('view_l1_system')]).toContain('waypoints:');

    const reRouted = routeViewEdges(ws.model, l1, proj.edges, 'standard');
    const rePath = reRouted.paths[edge.id];
    expect(rePath).toBeDefined();
    if (rePath) {
      for (let i = 0; i < rePath.points.length - 1; i += 1) {
        const a = rePath.points[i];
        const b = rePath.points[i + 1];
        if (!a || !b) continue;
        expect(Math.abs(a.x - b.x) < 0.05 || Math.abs(a.y - b.y) < 0.05).toBe(true);
      }
    }
  });

  it('Shift+Drag 网格轴向锁定与智能磁吸对齐辅助线计算精确', () => {
    const lockedX = applyAxisGridLock(100, 200, 53, 18, 20);
    expect(lockedX).toEqual({ x: 160, y: 200 });

    const lockedY = applyAxisGridLock(100, 200, 12, -47, 20);
    expect(lockedY).toEqual({ x: 100, y: 160 });

    const snap = computeSnapGuides(
      383,
      204,
      224,
      84,
      [{ x: 380, y: 400, width: 224, height: 84 }],
      6,
    );
    expect(snap.x).toBe(380);
    expect(snap.guides.some((g) => g.axis === 'x' && g.coord === 380)).toBe(true);
  });

  it('一键生成暗色与亮色双主题自包含 SVG 矢量图', () => {
    const ws = createSeedWorkspace();
    const dark = generateStandaloneSvg(ws, 'view_l1_system', 'dark');
    const light = generateStandaloneSvg(ws, 'view_l1_system', 'light');

    expect(dark.svg).toContain('<svg xmlns="http://www.w3.org/2000/svg"');
    expect(dark.svg).toContain('#0B0F17');
    expect(dark.svg).toContain('Order Service');
    expect(dark.svg).toContain('HTTP/2 · 3');
    expect(dark.width).toBeGreaterThan(400);
    expect(dark.height).toBeGreaterThan(300);

    expect(light.svg).toContain('#F8FAFC');
    expect(light.svg).toContain('Order Service');
    expect(light.svg).not.toBe(dark.svg);
  });
});
