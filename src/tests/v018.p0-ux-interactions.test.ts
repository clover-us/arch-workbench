import { describe, expect, it } from 'vitest';
import {
  computeWheelViewportUpdate,
  resolveCanvasEscapeLayer,
} from '../components/canvas/canvasHelpers';
import { useWorkspaceStore } from '../store/useWorkspaceStore';

describe('P0 交互与数据安全回归验证', () => {
  describe('computeWheelViewportUpdate：鼠标滚轮与高精度触控板兼容', () => {
    const baseVp = { x: 100, y: 80, zoom: 1 };
    const opts = { stepFactor: 1.12, minZoom: 0.25, maxZoom: 2.5 };

    it('纯横向触控板滑动（deltaY = 0）必须执行水平平移，严禁误触发缩小', () => {
      const next = computeWheelViewportUpdate(
        baseVp,
        { deltaX: 24, deltaY: 0, deltaMode: 0, ctrlKey: false, clientX: 500, clientY: 400 },
        opts,
      );
      expect(next).not.toBeNull();
      expect(next!.zoom).toBe(1);
      expect(next!.x).toBe(76);
      expect(next!.y).toBe(80);
    });

    it('双指偏横向触控板滑动执行画布平移而非缩放', () => {
      const next = computeWheelViewportUpdate(
        baseVp,
        { deltaX: 20, deltaY: 8, deltaMode: 0, ctrlKey: false, clientX: 500, clientY: 400 },
        opts,
      );
      expect(next).not.toBeNull();
      expect(next!.zoom).toBe(1);
      expect(next!.x).toBe(80);
      expect(next!.y).toBe(72);
    });

    it('高精度触控板微小纵向滚动（deltaY = -4）平滑微幅放大，不会一划顶到 MAX_ZOOM', () => {
      let vp = { ...baseVp };
      for (let i = 0; i < 10; i += 1) {
        const next = computeWheelViewportUpdate(
          vp,
          { deltaX: 0, deltaY: -4, deltaMode: 0, ctrlKey: false, clientX: 500, clientY: 400 },
          opts,
        );
        expect(next).not.toBeNull();
        vp = next!;
      }
      expect(vp.zoom).toBeGreaterThan(1.03);
      expect(vp.zoom).toBeLessThan(1.1);
    });

    it('传统鼠标滚轮单格（deltaY = -100）保持约 stepFactor 倍率缩放并锚定光标世界坐标', () => {
      const clientX = 500;
      const clientY = 400;
      const worldBeforeX = (clientX - baseVp.x) / baseVp.zoom;
      const worldBeforeY = (clientY - baseVp.y) / baseVp.zoom;

      const next = computeWheelViewportUpdate(
        baseVp,
        { deltaX: 0, deltaY: -100, deltaMode: 0, ctrlKey: false, clientX, clientY },
        opts,
      );
      expect(next).not.toBeNull();
      expect(next!.zoom).toBeCloseTo(1.12, 3);
      const worldAfterX = (clientX - next!.x) / next!.zoom;
      const worldAfterY = (clientY - next!.y) / next!.zoom;
      expect(worldAfterX).toBeCloseTo(worldBeforeX, 4);
      expect(worldAfterY).toBeCloseTo(worldBeforeY, 4);
    });

    it('触控板捏合缩放（ctrlKey = true）平滑缩放且受限于 [minZoom, maxZoom]', () => {
      const next = computeWheelViewportUpdate(
        baseVp,
        { deltaX: 0, deltaY: -10, deltaMode: 0, ctrlKey: true, clientX: 400, clientY: 300 },
        opts,
      );
      expect(next).not.toBeNull();
      expect(next!.zoom).toBeGreaterThan(1);
      expect(next!.zoom).toBeLessThan(1.12);
    });

    it('deltaX 与 deltaY 均为 0 时返回 null（零无效视口更新）', () => {
      const next = computeWheelViewportUpdate(
        baseVp,
        { deltaX: 0, deltaY: 0, deltaMode: 0, ctrlKey: false, clientX: 400, clientY: 300 },
        opts,
      );
      expect(next).toBeNull();
    });
  });

  describe('resolveCanvasEscapeLayer：分层 Escape 退栈顺序', () => {
    it('按 rename -> menus -> gesture_or_tool -> panels_or_lens -> selection -> zen -> none 逐层退栈', () => {
      const ctx = {
        hasInlineRename: true,
        hasOpenMenuOrPicker: true,
        hasActiveGestureOrTool: true,
        hasOpenPanelOrLens: true,
        hasSelection: true,
        isZenMode: true,
      };
      expect(resolveCanvasEscapeLayer(ctx)).toBe('rename');
      ctx.hasInlineRename = false;
      expect(resolveCanvasEscapeLayer(ctx)).toBe('menus');
      ctx.hasOpenMenuOrPicker = false;
      expect(resolveCanvasEscapeLayer(ctx)).toBe('gesture_or_tool');
      ctx.hasActiveGestureOrTool = false;
      expect(resolveCanvasEscapeLayer(ctx)).toBe('panels_or_lens');
      ctx.hasOpenPanelOrLens = false;
      expect(resolveCanvasEscapeLayer(ctx)).toBe('selection');
      ctx.hasSelection = false;
      expect(resolveCanvasEscapeLayer(ctx)).toBe('zen');
      ctx.isZenMode = false;
      expect(resolveCanvasEscapeLayer(ctx)).toBe('none');
    });
  });

  describe('多选批量移动与安全视图移除（严守 Model/View 物理隔离与单步撤销）', () => {
    it('commitBatchNodeMove：单条 ViewCommand 移动多个节点，不脏标 model/*.yaml，且一次 Undo 全量回退', async () => {
      const store = useWorkspaceStore.getState();
      await store.resetVfsBaseline();
      const viewId = store.activeViewId;
      const view = store.workspace.views[viewId]!;
      const nodeIds = Object.keys(view.nodes).slice(0, 2);
      expect(nodeIds.length).toBe(2);

      const idA = nodeIds[0]!;
      const idB = nodeIds[1]!;
      const origA = { ...view.nodes[idA]! };
      const origB = { ...view.nodes[idB]! };

      store.commitBatchNodeMove([
        { entityId: idA, x: origA.x + 60, y: origA.y + 40 },
        { entityId: idB, x: origB.x + 60, y: origB.y + 40 },
      ]);
      await useWorkspaceStore.getState().flushPersistNow();

      const afterMove = useWorkspaceStore.getState();
      expect(afterMove.workspace.views[viewId]!.nodes[idA]!.x).toBe(Math.round(origA.x + 60));
      expect(afterMove.workspace.views[viewId]!.nodes[idB]!.y).toBe(Math.round(origB.y + 40));

      // Model 文件必须保持 Clean，仅当前视图文件被脏标
      const dirtyPaths = afterMove.fileStatuses.filter((f) => f.dirty).map((f) => f.path);
      expect(dirtyPaths.some((p) => p.startsWith('model/'))).toBe(false);
      expect(dirtyPaths.some((p) => p.startsWith('views/'))).toBe(true);

      // 单次 Undo 必须同时恢复两个节点原坐标
      afterMove.undo();
      const afterUndo = useWorkspaceStore.getState();
      expect(afterUndo.workspace.views[viewId]!.nodes[idA]!.x).toBe(origA.x);
      expect(afterUndo.workspace.views[viewId]!.nodes[idB]!.y).toBe(origB.y);
    });

    it('removeEntitiesFromActiveView：仅从视图移除并保留语义模型，单次 Undo 可恢复', async () => {
      const store = useWorkspaceStore.getState();
      await store.resetVfsBaseline();
      const viewId = store.activeViewId;
      const view = store.workspace.views[viewId]!;
      const nodeIds = Object.keys(view.nodes).slice(0, 2);
      expect(nodeIds.length).toBe(2);

      const removedCount = store.removeEntitiesFromActiveView(nodeIds);
      expect(removedCount).toBe(2);

      const afterRemove = useWorkspaceStore.getState();
      expect(afterRemove.workspace.views[viewId]!.nodes[nodeIds[0]!]).toBeUndefined();
      expect(afterRemove.workspace.views[viewId]!.nodes[nodeIds[1]!]).toBeUndefined();
      // 语义模型中实体必须完整保留
      expect(afterRemove.workspace.model.entities[nodeIds[0]!]).toBeDefined();
      expect(afterRemove.workspace.model.entities[nodeIds[1]!]).toBeDefined();

      afterRemove.undo();
      const afterUndo = useWorkspaceStore.getState();
      expect(afterUndo.workspace.views[viewId]!.nodes[nodeIds[0]!]).toBeDefined();
      expect(afterUndo.workspace.views[viewId]!.nodes[nodeIds[1]!]).toBeDefined();
    });
  });
});
