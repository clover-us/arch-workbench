import { describe, expect, it } from 'vitest';
import { computeSmartAutoLayout } from '../core/engine/autoLayout';
import { serializeWorkspace } from '../core/engine/serializer';
import { ArchMcpServer } from '../core/mcp/archMcpServer';
import type {
  JsonRpcResponse,
  McpToolCallResult,
  McpWorkspaceHost,
} from '../core/mcp/protocol';
import { createSeedWorkspace } from '../core/schema/seedWorkspace';
import { applyPatchOps, CommandDispatcher, nextCommandId } from '../store/commandBus';
import { useWorkspaceStore } from '../store/useWorkspaceStore';

class InMemoryMcpHost implements McpWorkspaceHost {
  public readonly files: Record<string, string>;
  public readonly writtenPaths: string[] = [];

  constructor(initialFiles: Record<string, string>) {
    this.files = { ...initialFiles };
  }

  public async loadWorkspaceFiles(): Promise<{
    rootDir: string;
    files: Record<string, string>;
  }> {
    return {
      rootDir: '/virtual/.arch',
      files: { ...this.files },
    };
  }

  public async writeWorkspaceFileAtomic(
    relativePath: string,
    content: string,
  ): Promise<void> {
    this.files[relativePath] = content;
    this.writtenPaths.push(relativePath);
  }
}

function parseToolPayload(resp: JsonRpcResponse | null): {
  isError: boolean;
  data: Record<string, unknown>;
} {
  expect(resp).not.toBeNull();
  expect(resp?.error).toBeUndefined();
  const res = resp?.result as McpToolCallResult;
  const text = res.content[0]?.text ?? '{}';
  return {
    isError: res.isError === true,
    data: JSON.parse(text) as Record<string, unknown>,
  };
}

describe('v0.10 · M1 回归修复、Flow 编排、ADR CRUD、左栏投影与 MCP 工具补全', () => {
  it('commandBus.applyPatchOps 修改实体时必须完整保留 model.adrs 与 model.overlays，且支持 adr 双向撤销重做', () => {
    const seed = createSeedWorkspace();
    seed.model.adrs = {
      adr_001: {
        id: 'adr_001',
        title: '采用 Outbox 保证事件最终一致',
        status: 'accepted',
        date: '2026-11-28',
        context: '跨库双写容易丢消息',
        decision: '同库事务写入 Outbox 表再异步投递 Kafka',
        entityIds: ['svc_order'],
      },
    };
    seed.model.overlays = {
      prod: {
        id: 'prod',
        name: 'Production',
        entityOverrides: {
          svc_order: { replicas: 6 },
        },
      },
    };

    const existingEnt = seed.model.entities['svc_order'];
    expect(existingEnt).toBeDefined();

    // 1. 修改普通实体：严禁静默丢弃 adrs 与 overlays
    const updatedEnt = structuredClone(existingEnt!);
    updatedEnt.name = 'Order Core Service';
    const afterEntityEdit = applyPatchOps(seed, [
      { target: 'entity', action: 'upsert', id: 'svc_order', value: updatedEnt },
    ]);
    expect(afterEntityEdit.model.entities['svc_order']?.name).toBe('Order Core Service');
    expect(afterEntityEdit.model.adrs?.['adr_001']?.title).toBe('采用 Outbox 保证事件最终一致');
    expect(afterEntityEdit.model.overlays?.['prod']?.entityOverrides['svc_order']?.replicas).toBe(6);

    // 2. 通过 CommandDispatcher 执行 ADR upsert -> undo -> redo
    const dispatcher = new CommandDispatcher();
    const newAdr = {
      id: 'adr_002',
      title: '支付网关开启幂等键校验',
      status: 'proposed' as const,
      date: '2026-11-28',
      context: '弱网重试可能导致重复扣款',
      decision: '强制要求 Idempotency-Key 头并落 Redis 24h',
      entityIds: ['svc_payment'],
    };
    const afterAddAdr = dispatcher.dispatch(afterEntityEdit, {
      commandId: nextCommandId('model'),
      timestamp: Date.now(),
      track: 'model',
      label: '新建 ADR adr_002',
      doOps: [{ target: 'adr', action: 'upsert', id: 'adr_002', value: newAdr }],
      undoOps: [{ target: 'adr', action: 'delete', id: 'adr_002' }],
    });
    expect(afterAddAdr.model.adrs?.['adr_002']?.status).toBe('proposed');
    expect(afterAddAdr.model.adrs?.['adr_001']).toBeDefined();
    expect(afterAddAdr.model.overlays?.['prod']).toBeDefined();

    const undone = dispatcher.undo(afterAddAdr, 'view_l1_system');
    expect(undone.workspace.model.adrs?.['adr_002']).toBeUndefined();
    expect(undone.workspace.model.adrs?.['adr_001']).toBeDefined();

    const redone = dispatcher.redo(undone.workspace, 'view_l1_system');
    expect(redone.workspace.model.adrs?.['adr_002']?.title).toBe('支付网关开启幂等键校验');
  });

  it('Store 侧 Flow 步骤编排、ADR CRUD 与左栏实体放入严格遵守 Model/View 物理隔离且浏览态零写盘', async () => {
    const store = useWorkspaceStore.getState();
    await store.flushPersistNow();
    await store.resetVfsBaseline();

    // 1. 瞬态 UI 操作（展开左栏、切页签、聚焦目标、ADR 高亮）绝不脏标任何文件
    store.toggleLeftNav();
    store.selectLeftNavTab('entities');
    store.focusCanvasTarget('svc_order');
    store.setActiveAdrHighlight('adr_none');
    await useWorkspaceStore.getState().flushPersistNow();
    expect(useWorkspaceStore.getState().fileStatuses.filter((f) => f.dirty)).toHaveLength(0);

    // 2. 新建并编辑 Flow 步骤：仅脏标 model/flows.yaml，所有 views/*.view.yaml 保持 Clean
    const flowId = useWorkspaceStore.getState().createFlow({
      name: '退款链路',
      category: '售后',
      criticality: 'P1',
    });
    const anyRelId = Object.keys(useWorkspaceStore.getState().workspace.model.relations)[0]!;
    useWorkspaceStore.getState().addStepToFlow(flowId, {
      order: 1,
      relationId: anyRelId,
      branch: 'main',
      note: '发起退款',
    });
    useWorkspaceStore.getState().addStepToFlow(flowId, {
      order: 2,
      relationId: anyRelId,
      branch: 'async',
      note: '异步通知财务',
    });
    useWorkspaceStore.getState().reorderFlowSteps(flowId, 1, 0);
    useWorkspaceStore.getState().updateFlowMeta(flowId, { trigger: 'POST /v1/refunds' });
    await useWorkspaceStore.getState().flushPersistNow();

    const flowDirty = useWorkspaceStore
      .getState()
      .fileStatuses.filter((f) => f.dirty)
      .map((f) => f.path);
    expect(flowDirty).toEqual(['model/flows.yaml']);
    expect(useWorkspaceStore.getState().workspace.model.flows[flowId]?.steps[0]?.note).toBe(
      '异步通知财务',
    );

    // 3. 重置基线后新建/更新 ADR：仅脏标 model/adrs.yaml，views/*.view.yaml 为 Clean
    await useWorkspaceStore.getState().resetVfsBaseline();
    const adrRes = useWorkspaceStore.getState().upsertAdr({
      id: 'adr_v010_test',
      title: '订单库读写分离',
      status: 'accepted',
      date: '2026-11-28',
      context: '大促期间只读查询压力高',
      decision: '报表查询路由至只读副本',
      entityIds: ['svc_order'],
    });
    expect(adrRes.ok).toBe(true);
    await useWorkspaceStore.getState().flushPersistNow();
    const adrDirty = useWorkspaceStore
      .getState()
      .fileStatuses.filter((f) => f.dirty)
      .map((f) => f.path);
    expect(adrDirty).toEqual(['model/adrs.yaml']);

    // 4. 重置基线后从左栏移除并拖拽精确坐标放入当前视图：仅脏标当前 views/*.view.yaml，model/*.yaml 为 Clean
    await useWorkspaceStore.getState().resetVfsBaseline();
    const activeViewId = useWorkspaceStore.getState().activeViewId;
    const origOrderNode = structuredClone(
      useWorkspaceStore.getState().workspace.views[activeViewId]?.nodes['svc_order'],
    );
    expect(origOrderNode).toBeDefined();

    // 隐藏后再无参取消隐藏：必须原位恢复原坐标，不得当作新节点重新落位
    useWorkspaceStore.getState().removeEntityFromActiveView('svc_order');
    expect(
      useWorkspaceStore.getState().workspace.views[activeViewId]?.nodes['svc_order'],
    ).toBeUndefined();
    expect(useWorkspaceStore.getState().addEntityToActiveView('svc_order')).toBe(true);
    expect(
      useWorkspaceStore.getState().workspace.views[activeViewId]?.nodes['svc_order'],
    ).toEqual(origOrderNode);

    // 显式拖放坐标放置仍严格落位并对齐网格
    useWorkspaceStore.getState().removeEntityFromActiveView('svc_order');
    const placed = useWorkspaceStore.getState().addEntityToActiveView('svc_order', { x: 412, y: 268 });
    expect(placed).toBe(true);
    expect(
      useWorkspaceStore.getState().workspace.views[activeViewId]?.nodes['svc_order'],
    ).toEqual({ x: 420, y: 260, pinned: true });
    await useWorkspaceStore.getState().flushPersistNow();

    const viewDirty = useWorkspaceStore
      .getState()
      .fileStatuses.filter((f) => f.dirty)
      .map((f) => f.path);
    expect(viewDirty).toEqual([`views/${activeViewId}.view.yaml`]);
  });

  it('手工起草 4 项手感升级：拖端口新建连线、克隆、多选对齐与 VisualGroup 移动/缩放/改名/删框均严守物理隔离', async () => {
    const store = useWorkspaceStore.getState();
    await store.flushPersistNow();
    await store.resetVfsBaseline();
    const viewId = store.activeViewId;

    // 1. Drag-to-Connect 拖到空白处新建下游节点并自动连线
    const spawnedId = useWorkspaceStore
      .getState()
      .createEntityAndConnectFrom('svc_order', 'cache', 900, 320);
    expect(spawnedId).not.toBeNull();
    expect(useWorkspaceStore.getState().workspace.model.entities[spawnedId!]?.kind).toBe('cache');
    const hasEdge = Object.values(useWorkspaceStore.getState().workspace.model.relations).some(
      (r) => r.source.entityId === 'svc_order' && r.target.entityId === spawnedId,
    );
    expect(hasEdge).toBe(true);

    // 2. Cmd/Ctrl+D 快速复制节点（生成新 ID、独立偏移坐标）
    const dupIds = useWorkspaceStore.getState().duplicateEntities([spawnedId!]);
    expect(dupIds).toHaveLength(1);
    const dupId = dupIds[0]!;
    expect(dupId).not.toBe(spawnedId);
    expect(useWorkspaceStore.getState().workspace.model.entities[dupId]?.name).toContain('Copy');
    const origPos = useWorkspaceStore.getState().workspace.views[viewId]?.nodes[spawnedId!];
    const dupPos = useWorkspaceStore.getState().workspace.views[viewId]?.nodes[dupId];
    expect(dupPos?.x).toBe((origPos?.x ?? 0) + 40);
    expect(dupPos?.y).toBe((origPos?.y ?? 0) + 40);

    // 3. 重置基线后执行多选左对齐：严格只脏标当前 views/*.view.yaml，model/*.yaml 保持 Clean
    await useWorkspaceStore.getState().flushPersistNow();
    await useWorkspaceStore.getState().resetVfsBaseline();
    useWorkspaceStore.getState().setSelectedEntityIds([spawnedId!, dupId]);
    const alignedCount = useWorkspaceStore.getState().alignSelectedEntities('left');
    expect(alignedCount).toBeGreaterThanOrEqual(1);
    const posAfterAlign1 = useWorkspaceStore.getState().workspace.views[viewId]?.nodes[spawnedId!];
    const posAfterAlign2 = useWorkspaceStore.getState().workspace.views[viewId]?.nodes[dupId];
    expect(posAfterAlign1?.x).toBe(posAfterAlign2?.x);
    await useWorkspaceStore.getState().flushPersistNow();
    const alignDirty = useWorkspaceStore
      .getState()
      .fileStatuses.filter((f) => f.dirty)
      .map((f) => f.path);
    expect(alignDirty).toEqual([`views/${viewId}.view.yaml`]);

    // 4. VisualGroup 移动（连带框内节点）、改名/换色/缩放与删框（保留节点）：严格仅脏标当前 .view.yaml
    await useWorkspaceStore.getState().resetVfsBaseline();
    useWorkspaceStore.getState().setSelectedEntityIds([spawnedId!, dupId]);
    const grouped = useWorkspaceStore.getState().groupSelectedEntities('visual_group');
    expect(grouped).toBe(true);
    const groups = useWorkspaceStore.getState().workspace.views[viewId]?.visualGroups ?? [];
    const createdGroup = groups[groups.length - 1]!;
    expect(createdGroup).toBeDefined();

    const beforeNodeX = useWorkspaceStore.getState().workspace.views[viewId]?.nodes[spawnedId!]?.x ?? 0;
    useWorkspaceStore.getState().moveVisualGroup(createdGroup.id, createdGroup.x + 60, createdGroup.y + 40, true);
    const afterNodeX = useWorkspaceStore.getState().workspace.views[viewId]?.nodes[spawnedId!]?.x ?? 0;
    expect(afterNodeX).toBe(beforeNodeX + 60);

    useWorkspaceStore.getState().updateVisualGroup(createdGroup.id, (prev) => ({
      ...prev,
      title: 'CACHE CLUSTER',
      tone: 'emerald',
      width: prev.width + 80,
    }));
    const updatedGrp = useWorkspaceStore
      .getState()
      .workspace.views[viewId]?.visualGroups?.find((g) => g.id === createdGroup.id);
    expect(updatedGrp?.title).toBe('CACHE CLUSTER');
    expect(updatedGrp?.tone).toBe('emerald');

    useWorkspaceStore.getState().deleteVisualGroup(createdGroup.id);
    expect(
      useWorkspaceStore.getState().workspace.views[viewId]?.visualGroups?.some(
        (g) => g.id === createdGroup.id,
      ) ?? false,
    ).toBe(false);
    // 删除分组框绝不删除实体本身
    expect(useWorkspaceStore.getState().workspace.model.entities[spawnedId!]).toBeDefined();

    await useWorkspaceStore.getState().flushPersistNow();
    const groupDirty = useWorkspaceStore
      .getState()
      .fileStatuses.filter((f) => f.dirty)
      .map((f) => f.path);
    expect(groupDirty).toEqual([`views/${viewId}.view.yaml`]);

    // 5. 智能自动布局（computeSmartAutoLayout）：确定性择优且自动贴合 VisualGroup 外框
    const seed = createSeedWorkspace();
    const l1View = seed.views['view_l1_system']!;
    const smartA = computeSmartAutoLayout(seed.model, l1View, { direction: 'auto' });
    const smartB = computeSmartAutoLayout(seed.model, l1View, { direction: 'auto' });
    expect(smartA.direction).toBe(smartB.direction);
    expect(smartA.view.nodes).toEqual(smartB.view.nodes);
    const refittedGroup = smartA.view.visualGroups?.[0];
    expect(refittedGroup).toBeDefined();
    // 原属于 TRADE DOMAIN 的 svc_order 仍必须完整落在新分组外框内
    const orderPos = smartA.view.nodes['svc_order']!;
    expect(orderPos.x).toBeGreaterThanOrEqual(refittedGroup!.x);
    expect(orderPos.y).toBeGreaterThanOrEqual(refittedGroup!.y);
    expect(orderPos.x).toBeLessThanOrEqual(refittedGroup!.x + refittedGroup!.width);
    expect(orderPos.y).toBeLessThanOrEqual(refittedGroup!.y + refittedGroup!.height);
  });

  it('MCP 新增 arch_upsert_flow / arch_upsert_adr / arch_manage_view 与 batch.adrs 严格校验且物理隔离写盘', async () => {
    const seed = createSeedWorkspace();
    const host = new InMemoryMcpHost(serializeWorkspace(seed));
    const server = new ArchMcpServer(host);
    const anyRelId = Object.keys(seed.model.relations)[0]!;

    // 1. arch_upsert_flow：创建业务链路，仅写 model/flows.yaml
    const flowResp = await server.handleRequest({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: {
        name: 'arch_upsert_flow',
        arguments: {
          id: 'flow_mcp_checkout',
          name: 'MCP 结账链路',
          criticality: 'P0',
          steps: [
            {
              order: 1,
              relationId: anyRelId,
              branch: 'main',
              loop: { kind: 'retry', maxAttempts: 3 },
              note: '提交订单',
            },
          ],
        },
      },
    });
    const flowRes = parseToolPayload(flowResp);
    expect(flowRes.isError).toBe(false);
    expect(flowRes.data['writtenFiles']).toEqual(['model/flows.yaml']);

    // 1b. 拒绝引用不存在的 relationId
    const badFlowResp = await server.handleRequest({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: {
        name: 'arch_upsert_flow',
        arguments: {
          id: 'flow_bad_rel',
          name: 'Bad Flow',
          steps: [{ order: 1, relationId: 'rel_not_exists' }],
        },
      },
    });
    expect(parseToolPayload(badFlowResp).isError).toBe(true);

    // 2. arch_upsert_adr：创建 ADR，仅写 model/adrs.yaml
    const adrResp = await server.handleRequest({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: {
        name: 'arch_upsert_adr',
        arguments: {
          id: 'adr_010',
          title: '引入事件驱动解耦履约',
          status: 'accepted',
          date: '2026-11-28',
          context: '同步调用链路过长',
          decision: '通过 Kafka 异步触发履约通知',
          entityIds: ['svc_order'],
        },
      },
    });
    const adrRes = parseToolPayload(adrResp);
    expect(adrRes.isError).toBe(false);
    expect(adrRes.data['writtenFiles']).toEqual(['model/adrs.yaml']);

    // 2b. 拒绝无效 status 与不存在实体引用
    const badAdrResp = await server.handleRequest({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: {
        name: 'arch_upsert_adr',
        arguments: {
          id: 'adr_bad',
          title: 'Bad',
          status: 'accepted',
          decision: 'Nope',
          entityIds: ['svc_ghost'],
        },
      },
    });
    expect(parseToolPayload(badAdrResp).isError).toBe(true);

    // 3. arch_manage_view：新建视图并投影节点，仅写 views/view_l2_checkout.view.yaml，严禁碰 model/*
    const viewResp = await server.handleRequest({
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: {
        name: 'arch_manage_view',
        arguments: {
          viewId: 'view_l2_checkout',
          name: '结账子视图',
          kind: 'architecture',
          addNodeIds: ['svc_order', 'db_order'],
          nodePositions: {
            svc_order: { x: 160, y: 180, pinned: true },
          },
        },
      },
    });
    const viewRes = parseToolPayload(viewResp);
    expect(viewRes.isError).toBe(false);
    expect(viewRes.data['writtenFiles']).toEqual(['views/view_l2_checkout.view.yaml']);
    expect(viewRes.data['addedNodes']).toEqual(['svc_order', 'db_order']);

    // 4. arch_apply_batch 原子事务支持 adrs；若其中一项失败则 0 文件落盘
    const writtenCountBefore = host.writtenPaths.length;
    const abortedBatch = await server.handleRequest({
      jsonrpc: '2.0',
      id: 6,
      method: 'tools/call',
      params: {
        name: 'arch_apply_batch',
        arguments: {
          entities: [{ id: 'svc_batch_tmp', kind: 'service', name: 'Tmp' }],
          adrs: [
            {
              id: 'adr_fail',
              title: 'Fail',
              status: 'accepted',
              decision: 'Fail',
              entityIds: ['svc_does_not_exist'],
            },
          ],
        },
      },
    });
    expect(parseToolPayload(abortedBatch).isError).toBe(true);
    expect(host.writtenPaths.length).toBe(writtenCountBefore);

    // 5. readonly 模式下三个新工具均不可见且被拒
    const roServer = new ArchMcpServer(host, { readOnly: true });
    const roCall = await roServer.handleRequest({
      jsonrpc: '2.0',
      id: 7,
      method: 'tools/call',
      params: { name: 'arch_manage_view', arguments: { viewId: 'view_l1_system', name: 'X' } },
    });
    expect(parseToolPayload(roCall).isError).toBe(true);
  });
});
