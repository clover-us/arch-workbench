import { describe, expect, it } from 'vitest';
import {
  computeBottomFilterReservedPx,
  computeRightOverlayOffsetPx,
  computeVisibleCanvasRect,
} from '../components/canvas/canvasHelpers';
import { computeSequenceLayout } from '../core/engine/sequenceLayout';
import { useWorkspaceStore } from '../store/useWorkspaceStore';

describe('P1 时序画布对齐与浮层防重叠回归验证', () => {
  describe('可视画布几何与浮层防撞纯函数', () => {
    it('computeVisibleCanvasRect：展开左侧栏与右侧面板时，中心点自动避让面板宽度', () => {
      const collapsed = computeVisibleCanvasRect(1280, 800, {
        zenMode: false,
        leftNavOpen: false,
        inspectorOpen: false,
        flowEditorOpen: false,
        drawerOpen: false,
        drawerHeight: 240,
      });
      expect(collapsed.leftInset).toBe(44);
      expect(collapsed.rightInset).toBe(0);
      expect(collapsed.centerX).toBe(Math.round(44 + (1280 - 44) / 2));

      const expanded = computeVisibleCanvasRect(1280, 800, {
        zenMode: false,
        leftNavOpen: true,
        inspectorOpen: false,
        flowEditorOpen: true,
        drawerOpen: true,
        drawerHeight: 240,
      });
      expect(expanded.leftInset).toBe(308);
      expect(expanded.rightInset).toBe(320);
      expect(expanded.bottomInset).toBe(268);
      expect(expanded.centerX).toBe(Math.round(308 + (1280 - 308 - 320) / 2));
      expect(expanded.centerY).toBeLessThan(collapsed.centerY);

      const zen = computeVisibleCanvasRect(1280, 800, {
        zenMode: true,
        leftNavOpen: true,
        inspectorOpen: true,
        flowEditorOpen: true,
        drawerOpen: true,
        drawerHeight: 240,
      });
      expect(zen.leftInset).toBe(0);
      expect(zen.rightInset).toBe(0);
      expect(zen.centerX).toBe(640);
    });

    it('computeRightOverlayOffsetPx：FlowEditorPanel (308px) 比 Inspector (280px) 多预留 28px 防止 16px 压边', () => {
      expect(computeRightOverlayOffsetPx({ flowEditorVisible: false, inspectorVisible: false })).toBe(
        16,
      );
      expect(computeRightOverlayOffsetPx({ flowEditorVisible: false, inspectorVisible: true })).toBe(
        304,
      );
      expect(computeRightOverlayOffsetPx({ flowEditorVisible: true, inspectorVisible: false })).toBe(
        332,
      );
      expect(computeRightOverlayOffsetPx({ flowEditorVisible: true, inspectorVisible: true })).toBe(
        332,
      );
      expect(
        computeRightOverlayOffsetPx({
          flowEditorVisible: false,
          inspectorVisible: true,
          inspectorWidth: 420,
        }),
      ).toBe(436);
      expect(
        computeRightOverlayOffsetPx({
          flowEditorVisible: true,
          inspectorVisible: false,
          inspectorWidth: 400,
        }),
      ).toBe(416);

      const flowCustomRect = computeVisibleCanvasRect(1280, 800, {
        zenMode: false,
        leftNavOpen: false,
        inspectorOpen: false,
        inspectorWidth: 460,
        flowEditorOpen: true,
        drawerOpen: false,
        drawerHeight: 240,
      });
      expect(flowCustomRect.rightInset).toBe(460);
    });

    it('computeSequenceLayout：includeDomainLanes=false 时隐藏业务域泳道且回收顶部 38px 留白', () => {
      const store = useWorkspaceStore.getState();
      const flows = Object.values(store.workspace.model.flows);
      const flowWithDomains =
        flows.find((f) => computeSequenceLayout(store.workspace.model, f).domainLanes.length > 0) ??
        flows[0];
      expect(flowWithDomains).toBeDefined();

      const withLanes = computeSequenceLayout(store.workspace.model, flowWithDomains!, {
        topMargin: 58,
        includeDomainLanes: true,
      });
      const withoutLanes = computeSequenceLayout(store.workspace.model, flowWithDomains!, {
        topMargin: 58,
        includeDomainLanes: false,
      });
      expect(withLanes.domainLanes.length).toBeGreaterThan(0);
      expect(withoutLanes.domainLanes).toHaveLength(0);
      expect(withoutLanes.lifelines[0]?.headerRect.y).toBe(58);
      expect(withLanes.lifelines[0]?.headerRect.y).toBe(58 + 38);
    });

    it('computeBottomFilterReservedPx：开启左栏 + 右栏 + 小地图时，左下筛选栏与右下缩放条严格零重叠', () => {
      const vw = 1280;
      const rightOverlayPx = computeRightOverlayOffsetPx({
        flowEditorVisible: true,
        inspectorVisible: false,
      });
      const reserved = computeBottomFilterReservedPx({
        leftNavOpen: true,
        rightOverlayPx,
        showMinimapOffset: true,
      });
      const leftEdge = 320;
      const maxWidth = vw - reserved;
      const zoomBarLeftEdge = vw - (rightOverlayPx + 214) - 36;
      expect(leftEdge + maxWidth).toBeLessThanOrEqual(zoomBarLeftEdge);
    });
  });

  describe('独立时序视图步进回退与跨视图状态清理', () => {
    it('stepActiveFlow：在独立 flow 视图中 activeFlowId 为 null 时自动回退 defaultFlowId 正常步进', () => {
      const store = useWorkspaceStore.getState();
      const firstFlowId = Object.keys(store.workspace.model.flows)[0];
      expect(firstFlowId).toBeDefined();

      // 创建一个绑定 defaultFlowId 的独立 flow 视图，并确保 activeFlowId = null
      const seqViewId = store.createView({
        name: 'P1 时序步进测试视图',
        kind: 'flow',
        defaultFlowId: firstFlowId!,
      });
      useWorkspaceStore.getState().setActiveView(seqViewId);
      useWorkspaceStore.getState().setActiveFlow(null);
      expect(useWorkspaceStore.getState().activeFlowId).toBeNull();
      expect(useWorkspaceStore.getState().activeFlowStepOrder).toBeNull();

      // 步进 +1 必须命中第一步而非静默失效
      useWorkspaceStore.getState().stepActiveFlow(1);
      const afterFirstStep = useWorkspaceStore.getState().activeFlowStepOrder;
      expect(afterFirstStep).not.toBeNull();

      // 步进 -1 应退出单步聚焦或回到上一步
      useWorkspaceStore.getState().stepActiveFlow(-1);
      expect(useWorkspaceStore.getState().activeFlowStepOrder).toBeNull();
    });

    it('setActiveView：切到 ER 视图时清理 impactFocus / activeAdrHighlightId / flowEditorOpen，防止跨视图泄漏', () => {
      const store = useWorkspaceStore.getState();
      const views = Object.values(store.workspace.views);
      const archView = views.find((v) => v.kind === 'architecture');
      const erView = views.find((v) => v.kind === 'er');
      const firstFlowId = Object.keys(store.workspace.model.flows)[0];
      const firstEntityId = Object.keys(store.workspace.model.entities)[0];
      expect(archView).toBeDefined();
      expect(erView).toBeDefined();
      expect(firstFlowId).toBeDefined();
      expect(firstEntityId).toBeDefined();

      store.setActiveView(archView!.id);
      store.setActiveFlow(firstFlowId!);
      store.setFlowEditorOpen(true);
      store.setImpactFocus({ entityId: firstEntityId!, maxDepth: 2, direction: 'both' });

      useWorkspaceStore.getState().setActiveView(erView!.id);
      const afterSwitch = useWorkspaceStore.getState();
      expect(afterSwitch.impactFocus).toBeNull();
      expect(afterSwitch.activeAdrHighlightId).toBeNull();
      expect(afterSwitch.activeFlowId).toBeNull();
      expect(afterSwitch.flowEditorOpen).toBe(false);
    });
  });
});
