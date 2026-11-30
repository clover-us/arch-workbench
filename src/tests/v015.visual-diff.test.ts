import { describe, expect, it } from 'vitest';
import { projectView } from '../core/engine/projection';
import { serializeWorkspace } from '../core/engine/serializer';
import {
  computeVisualDiffOverlay,
  resolveRenderedEdgeDiffStatus,
} from '../core/engine/visualDiff';
import { createSeedWorkspace } from '../core/schema/seedWorkspace';
import { VirtualFsAdapter } from '../core/storage/virtualFs';
import { useWorkspaceStore } from '../store/useWorkspaceStore';

describe('v0.15 · 画布内 Git / 基线可视化架构 Diff 引擎 (Visual Architecture Diff)', () => {
  it('精准映射新增(added)、修改(modified)与删除残影(removed ghost)节点和边，且支持子表变更向上卷至父容器', () => {
    const base = createSeedWorkspace();
    const current = structuredClone(base);

    // 1. 新增实体 svc_billing 与连线 rel_order_billing（同时投影到 L1 视图）
    current.model.entities['svc_billing'] = {
      id: 'svc_billing',
      kind: 'service',
      name: 'Billing Service',
      tech: ['Go 1.23'],
    };
    current.views['view_l1_system']!.nodes['svc_billing'] = { x: 860, y: 120 };
    current.model.relations['rel_order_billing'] = {
      id: 'rel_order_billing',
      kind: 'sync',
      source: { entityId: 'svc_order' },
      target: { entityId: 'svc_billing' },
      protocol: 'gRPC',
      label: '创建账单',
    };

    // 2. 修改实体 svc_order 的 summary 与一条已有关系的 timeoutMs
    current.model.entities['svc_order']!.summary = '核心交易编排与订单状态机 (v2)';
    const firstRelId = Object.keys(current.model.relations).find(
      (id) =>
        current.model.relations[id]?.source.entityId === 'gw_api' &&
        current.model.relations[id]?.target.entityId === 'svc_order',
    );
    expect(firstRelId).toBeDefined();
    if (firstRelId !== undefined) {
      current.model.relations[firstRelId]!.timeoutMs = 9999;
    }

    // 3. 删除已有实体 svc_payment（及其关联边）
    const removedEntityId = 'svc_payment';
    const removedRelIds = Object.keys(current.model.relations).filter((id) => {
      const r = current.model.relations[id];
      return r?.source.entityId === removedEntityId || r?.target.entityId === removedEntityId;
    });
    expect(removedRelIds.length).toBeGreaterThan(0);
    delete current.model.entities[removedEntityId];
    delete current.views['view_l1_system']!.nodes[removedEntityId];
    for (const rid of removedRelIds) {
      delete current.model.relations[rid];
    }

    // 4. 在 ER 视图中修改 tbl_orders（其 parentId = db_order）：验证在 L1 视图上向上卷标记 db_order 为 modified
    current.model.entities['tbl_orders']!.summary = '新增分区字段';

    const overlay = computeVisualDiffOverlay(base, current, 'view_l1_system');

    // 新增节点与修改节点精准标注
    expect(overlay.nodeStatusById.get('svc_billing')).toBe('added');
    expect(overlay.nodeStatusById.get('svc_order')).toBe('modified');
    expect(overlay.nodeChangesById.get('svc_order')?.length).toBeGreaterThan(0);
    // ER 子表改动向上卷到 L1 的 db_order
    expect(overlay.nodeStatusById.get('db_order')).toBe('modified');
    expect(
      overlay.nodeChangesById.get('db_order')?.some((c) => c.includes('tbl_orders')),
    ).toBe(true);

    // 已删除实体必须产出带历史坐标的红色残影，且 reason === 'deleted_from_model'
    const ghostNode = overlay.removedGhostNodes.find((g) => g.entity.id === removedEntityId);
    expect(ghostNode).toBeDefined();
    expect(ghostNode?.reason).toBe('deleted_from_model');
    expect(ghostNode?.node.x).toBe(base.views['view_l1_system']!.nodes[removedEntityId]!.x);

    // 已删除关系必须产出正交幽灵残影边
    expect(overlay.removedGhostEdges.length).toBeGreaterThan(0);
    expect(
      overlay.removedGhostEdges.every((ge) => ge.points.length >= 2 && ge.labelText.startsWith('- ')),
    ).toBe(true);

    // 跨视图变更导航：ER 视图有 tbl_orders 变更，应出现在 otherViewsWithChanges 中
    expect(overlay.otherViewsWithChanges.some((v) => v.viewId === 'view_er_order_db')).toBe(true);

    // 投影边 Diff 状态解析（兼容同源折叠边与普通边）
    const proj = projectView(current.model, current.views['view_l1_system']!, {
      consolidateEdgesOverride: true,
    });
    const newEdge = proj.edges.find(
      (e) => e.sourceEntityId === 'svc_order' && e.targetEntityId === 'svc_billing',
    );
    expect(newEdge).toBeDefined();
    expect(resolveRenderedEdgeDiffStatus(newEdge!, overlay)).toBe('added');

    const modEdge = proj.edges.find(
      (e) => e.sourceEntityId === 'gw_api' && e.targetEntityId === 'svc_order',
    );
    expect(modEdge).toBeDefined();
    expect(resolveRenderedEdgeDiffStatus(modEdge!, overlay)).toBe('modified');
  });

  it('Visual Diff 为纯只读派生：不修改 WorkspaceState，且 VirtualFsAdapter.getBaselineFiles() 可无损还原会话基线', async () => {
    const base = createSeedWorkspace();
    const baseSnapshotText = JSON.stringify(serializeWorkspace(base));
    const vfs = new VirtualFsAdapter(base);

    const edited = structuredClone(base);
    edited.model.entities['svc_order']!.name = 'Order Service v2';
    await vfs.writeWorkspace(edited);

    const baselineFiles = vfs.getBaselineFiles();
    expect(baselineFiles).toEqual(serializeWorkspace(base));

    const overlay = computeVisualDiffOverlay(base, edited, 'view_l1_system');
    expect(overlay.nodeStatusById.get('svc_order')).toBe('modified');
    expect(overlay.activeViewCounts.modifiedNodes).toBeGreaterThanOrEqual(1);
    // 严格只读：不修改输入对象
    expect(JSON.stringify(serializeWorkspace(base))).toBe(baseSnapshotText);
  });

  it('内置架构版本闭环：保存版本 -> 修改实体 -> 画布对比版本 -> 安全回退版本', async () => {
    const store = useWorkspaceStore.getState();
    await store.refreshVersionHistory();
    const initialEntries = useWorkspaceStore.getState().versionHistory.entries;
    expect(initialEntries.length).toBeGreaterThanOrEqual(1);
    const v0 = initialEntries[0]!;
    const origOrderName = useWorkspaceStore.getState().workspace.model.entities['svc_order']!.name;

    // 1. 修改实体并保存 v1 版本
    useWorkspaceStore.getState().updateEntity('svc_order', (prev) => ({
      ...prev,
      name: 'Order Service V1',
    }));
    const saveV1 = await useWorkspaceStore.getState().saveArchitectureVersion('保存 v1：升级订单服务');
    expect(saveV1.ok).toBe(true);
    expect(saveV1.entry?.shortLabel).toBe('v1');

    // 2. 再次修改实体为 V2（未保存改动），与 v1 做画布对比
    useWorkspaceStore.getState().updateEntity('svc_order', (prev) => ({
      ...prev,
      name: 'Order Service V2 Draft',
    }));
    await useWorkspaceStore.getState().compareWithVersion(saveV1.entry!.id);
    const vdState = useWorkspaceStore.getState().visualDiff;
    expect(vdState.active).toBe(true);
    expect(vdState.baseWorkspace?.model.entities['svc_order']?.name).toBe('Order Service V1');
    const overlay = computeVisualDiffOverlay(
      vdState.baseWorkspace!,
      useWorkspaceStore.getState().workspace,
      'view_l1_system',
    );
    expect(overlay.nodeStatusById.get('svc_order')).toBe('modified');

    // 3. 安全回退回 v1，再回退回 v0 初始基线
    const rbV1 = await useWorkspaceStore.getState().rollbackToVersion(saveV1.entry!.id);
    expect(rbV1.ok).toBe(true);
    expect(useWorkspaceStore.getState().workspace.model.entities['svc_order']?.name).toBe(
      'Order Service V1',
    );

    const rbV0 = await useWorkspaceStore.getState().rollbackToVersion(v0.id);
    expect(rbV0.ok).toBe(true);
    expect(useWorkspaceStore.getState().workspace.model.entities['svc_order']?.name).toBe(
      origOrderName,
    );

    useWorkspaceStore.getState().closeVisualDiff();
  });
});
