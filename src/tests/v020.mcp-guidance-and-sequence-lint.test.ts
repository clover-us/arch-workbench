import { describe, expect, it } from 'vitest';
import { lintWorkspaceCanvas } from '../core/engine/canvasLint';
import { analyzeArchitectureCompleteness } from '../core/engine/completenessHints';
import { serializeWorkspace } from '../core/engine/serializer';
import { ArchMcpServer } from '../core/mcp/archMcpServer';
import { createDefaultMcpPolicy, parseMcpPolicyConfig } from '../core/mcp/policyEngine';
import {
  MCP_SERVER_INSTRUCTIONS,
  type JsonRpcResponse,
  type McpPromptGetResult,
  type McpToolCallResult,
  type McpWorkspaceHost,
} from '../core/mcp/protocol';
import { MCP_PROMPTS_DEFINITIONS } from '../core/mcp/toolCatalog';
import { buildToolDefinitions } from '../core/mcp/toolDefinitions';
import type { WorkspaceState } from '../core/schema/types';

class MemoryHost implements McpWorkspaceHost {
  public readonly files: Record<string, string>;

  constructor(files: Record<string, string>) {
    this.files = { ...files };
  }

  public async loadWorkspaceFiles(): Promise<{ rootDir: string; files: Record<string, string> }> {
    return { rootDir: '/mem/.arch', files: { ...this.files } };
  }

  public async writeWorkspaceFileAtomic(relativePath: string, content: string): Promise<void> {
    this.files[relativePath] = content;
  }
}

function parseToolResult(resp: JsonRpcResponse | null): {
  isError: boolean;
  data: Record<string, unknown>;
} {
  expect(resp).not.toBeNull();
  expect(resp?.error).toBeUndefined();
  const res = resp?.result as McpToolCallResult;
  return {
    isError: res.isError === true,
    data: JSON.parse(res.content[0]?.text ?? '{}') as Record<string, unknown>,
  };
}

function createBaseWorkspace(): WorkspaceState {
  return {
    config: {
      schemaVersion: '0.2',
      id: 'ws_shop',
      name: 'Shop Platform',
      defaultViewId: 'view_l1_system',
      preferences: { theme: 'dark', styleMode: 'engineering', gridSize: 20 },
    },
    model: {
      schemaVersion: '0.2',
      entities: {},
      relations: {},
      flows: {},
    },
    views: {
      view_l1_system: {
        schemaVersion: '0.2',
        id: 'view_l1_system',
        name: 'L1 System Context',
        kind: 'architecture',
        autoRollupEdges: true,
        consolidateEdges: true,
        nodes: {},
      },
    },
  };
}

describe('v0.20.3 · AI 首轮深度建模引导（instructions / Prompt / Schema / 完整度提示 / 时序图 Lint）', () => {
  it('1. initialize 返回标准 instructions，且内置 arch_bootstrap_architecture Prompt', async () => {
    const ws = createBaseWorkspace();
    const server = new ArchMcpServer(new MemoryHost(serializeWorkspace(ws)));

    const initResp = await server.handleRequest({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {},
    });
    const initResult = initResp?.result as { instructions?: string };
    expect(initResult.instructions).toBe(MCP_SERVER_INSTRUCTIONS);
    expect(initResult.instructions).toContain('L2 Domain View');
    expect(initResult.instructions).toContain('L3 Service Views');
    expect(initResult.instructions).toContain('arch_lint_canvas');
    expect(initResult.instructions).toContain('completeness.hints');

    expect(MCP_PROMPTS_DEFINITIONS.some((p) => p.name === 'arch_bootstrap_architecture')).toBe(true);
    const promptResp = await server.handleRequest({
      jsonrpc: '2.0',
      id: 2,
      method: 'prompts/get',
      params: {
        name: 'arch_bootstrap_architecture',
        arguments: { directory: '/repos/otel-demo', focusScope: 'checkout' },
      },
    });
    const promptResult = promptResp?.result as McpPromptGetResult;
    const promptText = promptResult.messages[0]?.content.text ?? '';
    expect(promptText).toContain('arch_init({ directory: "/repos/otel-demo" })');
    expect(promptText).toContain('rootEntityId: "dom_<domain>"');
    expect(promptText).toContain('rootEntityId: "svc_*"');
    expect(promptText).toContain('loop');
  });

  it('2. arch_manage_view.rootEntityId 明确声明 L2 domain，arch_upsert_flow.steps 具备完整嵌套 Schema', () => {
    const defs = buildToolDefinitions(false);
    const manageView = defs.find((d) => d.name === 'arch_manage_view');
    const rootDesc = String(manageView?.inputSchema.properties['rootEntityId']?.['description'] ?? '');
    expect(rootDesc).toContain('domain');
    expect(rootDesc).toContain('L2');
    expect(rootDesc).toContain('L3');

    const upsertFlow = defs.find((d) => d.name === 'arch_upsert_flow');
    const stepsProp = upsertFlow?.inputSchema.properties['steps'] as {
      items?: {
        properties?: Record<string, Record<string, unknown>>;
        required?: string[];
      };
    };
    expect(stepsProp.items?.required).toEqual(['order', 'relationId']);
    const loopProp = stepsProp.items?.properties?.['loop'] as {
      type?: string;
      required?: string[];
      properties?: Record<string, { enum?: string[] }>;
    };
    expect(loopProp.type).toBe('object');
    expect(loopProp.required).toEqual(['kind']);
    expect(loopProp.properties?.['kind']?.enum).toEqual(['for_each', 'retry', 'while']);
    expect(stepsProp.items?.properties?.['condition']).toBeDefined();
    expect(stepsProp.items?.properties?.['payloadSummary']).toBeDefined();
  });

  it('3. arch_get_summary 与 arch_validate_and_drift 输出精准的架构完整度提示（并在补全后清零）', async () => {
    const ws = createBaseWorkspace();
    ws.model.entities['dom_commerce'] = { id: 'dom_commerce', kind: 'domain', name: 'Commerce' };
    ws.model.entities['dom_fulfillment'] = { id: 'dom_fulfillment', kind: 'domain', name: 'Fulfillment' };
    ws.model.entities['svc_checkout'] = {
      id: 'svc_checkout',
      kind: 'service',
      name: 'Checkout',
      parentId: 'dom_commerce',
      spec: { tier: 'P0' },
      members: [
        { id: 'ep_place_order', name: 'PlaceOrder', kind: 'endpoint' },
        { id: 'ep_cancel_order', name: 'CancelOrder', kind: 'endpoint' },
      ],
    };
    ws.model.entities['svc_shipping'] = {
      id: 'svc_shipping',
      kind: 'service',
      name: 'Shipping',
      parentId: 'dom_fulfillment',
      members: [{ id: 'ep_ship', name: 'ShipOrder', kind: 'endpoint' }],
    };
    ws.model.entities['db_orders'] = {
      id: 'db_orders',
      kind: 'database',
      name: 'Orders DB',
      parentId: 'dom_commerce',
    };
    ws.model.entities['tbl_orders'] = {
      id: 'tbl_orders',
      kind: 'table',
      name: 'orders',
      parentId: 'db_orders',
    };
    ws.model.relations['rel_checkout_ship'] = {
      id: 'rel_checkout_ship',
      kind: 'sync',
      source: { entityId: 'svc_checkout' },
      target: { entityId: 'svc_shipping', memberId: 'ep_ship' },
      protocol: 'gRPC',
    };
    ws.model.flows['flow_place_order'] = {
      id: 'flow_place_order',
      name: 'Place Order',
      criticality: 'P0',
      entryPoint: { entityId: 'svc_checkout', memberId: 'ep_place_order' },
      steps: [{ order: 1, relationId: 'rel_checkout_ship', memberId: 'ep_ship' }],
    };

    // L1 混入 2 个域及其内部服务
    ws.views['view_l1_system']!.nodes = {
      dom_commerce: { x: 40, y: 40 },
      dom_fulfillment: { x: 420, y: 40 },
      svc_checkout: { x: 60, y: 120 },
      svc_shipping: { x: 440, y: 120 },
      db_orders: { x: 60, y: 260 },
    };

    const report = analyzeArchitectureCompleteness(ws);
    expect(report.isComplete).toBe(false);
    const codes = report.hints.map((h) => h.code);
    expect(codes).toContain('HINT_L1_MIXED_OR_OVERCROWDED');
    expect(codes).toContain('HINT_DOMAIN_MISSING_L2_VIEW');
    expect(codes).toContain('HINT_CORE_SERVICE_MISSING_L3_VIEW');
    expect(codes).toContain('HINT_FLOW_MISSING_SEQUENCE_VIEW');
    expect(codes).toContain('HINT_ENDPOINTS_UNCOVERED_BY_FLOWS');
    expect(codes).toContain('HINT_STORAGE_MISSING_DATA_VIEW');
    expect(report.metrics.coveredEndpoints).toBe(2);
    expect(report.metrics.totalEndpoints).toBe(3);

    // 验证 MCP arch_get_summary 与 arch_validate_and_drift 均透出 completeness
    const server = new ArchMcpServer(new MemoryHost(serializeWorkspace(ws)));
    const summaryRes = parseToolResult(
      await server.handleRequest({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'arch_get_summary', arguments: {} },
      }),
    );
    expect((summaryRes.data['completeness'] as { hintCount: number }).hintCount).toBe(report.hintCount);

    const valRes = parseToolResult(
      await server.handleRequest({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'arch_validate_and_drift', arguments: {} },
      }),
    );
    expect((valRes.data['completeness'] as { isComplete: boolean }).isComplete).toBe(false);

    // 补全 L1 瘦身 + L2 + L3 + ER + 时序视图后，recommended 缺口应清零（isComplete === true）
    ws.views['view_l1_system']!.nodes = {
      dom_commerce: { x: 40, y: 40 },
      dom_fulfillment: { x: 420, y: 40 },
    };
    ws.views['view_l2_commerce'] = {
      schemaVersion: '0.2',
      id: 'view_l2_commerce',
      name: 'L2 Commerce',
      kind: 'architecture',
      rootEntityId: 'dom_commerce',
      nodes: { svc_checkout: { x: 80, y: 80 }, db_orders: { x: 360, y: 80 } },
    };
    ws.views['view_l2_fulfillment'] = {
      schemaVersion: '0.2',
      id: 'view_l2_fulfillment',
      name: 'L2 Fulfillment',
      kind: 'architecture',
      rootEntityId: 'dom_fulfillment',
      nodes: { svc_shipping: { x: 80, y: 80 } },
    };
    ws.views['view_l3_checkout'] = {
      schemaVersion: '0.2',
      id: 'view_l3_checkout',
      name: 'L3 Checkout',
      kind: 'architecture',
      rootEntityId: 'svc_checkout',
      nodes: {},
    };
    ws.views['view_er_orders'] = {
      schemaVersion: '0.2',
      id: 'view_er_orders',
      name: 'ER Orders',
      kind: 'er',
      dataModelKind: 'relational',
      rootEntityId: 'db_orders',
      nodes: { tbl_orders: { x: 80, y: 80 } },
    };
    ws.views['view_seq_place_order'] = {
      schemaVersion: '0.2',
      id: 'view_seq_place_order',
      name: 'Seq Place Order',
      kind: 'flow',
      defaultFlowId: 'flow_place_order',
      nodes: {},
    };
    const afterReport = analyzeArchitectureCompleteness(ws);
    expect(afterReport.isComplete).toBe(true);
  });

  it('4. arch_lint_canvas 真实检测 kind: flow 时序图（泳道碎裂、方向倒序、过宽）及 L1 过密', async () => {
    const ws = createBaseWorkspace();
    ws.model.entities['dom_a'] = { id: 'dom_a', kind: 'domain', name: 'Domain A' };
    ws.model.entities['dom_b'] = { id: 'dom_b', kind: 'domain', name: 'Domain B' };
    ws.model.entities['ext_shopper'] = { id: 'ext_shopper', kind: 'external', name: 'Shopper' };
    ws.model.entities['svc_a1'] = { id: 'svc_a1', kind: 'service', name: 'Service A1', parentId: 'dom_a' };
    ws.model.entities['svc_b1'] = { id: 'svc_b1', kind: 'service', name: 'Service B1', parentId: 'dom_b' };
    ws.model.entities['svc_a2'] = { id: 'svc_a2', kind: 'service', name: 'Service A2', parentId: 'dom_a' };

    // 追加额外服务以测试过宽（10 条生命线）
    for (let i = 1; i <= 6; i += 1) {
      ws.model.entities[`svc_extra_${i}`] = {
        id: `svc_extra_${i}`,
        kind: 'service',
        name: `Extra ${i}`,
        parentId: 'dom_b',
      };
    }

    ws.model.relations['rel_1'] = {
      id: 'rel_1',
      kind: 'sync',
      source: { entityId: 'ext_shopper' },
      target: { entityId: 'svc_a1' },
      protocol: 'HTTP',
    };
    ws.model.relations['rel_2'] = {
      id: 'rel_2',
      kind: 'sync',
      source: { entityId: 'svc_a1' },
      target: { entityId: 'svc_b1' },
      protocol: 'gRPC',
    };
    ws.model.relations['rel_3'] = {
      id: 'rel_3',
      kind: 'sync',
      source: { entityId: 'svc_b1' },
      target: { entityId: 'svc_a2' },
      protocol: 'gRPC',
    };
    let prevId = 'svc_a2';
    for (let i = 1; i <= 6; i += 1) {
      const nextId = `svc_extra_${i}`;
      ws.model.relations[`rel_ext_${i}`] = {
        id: `rel_ext_${i}`,
        kind: 'sync',
        source: { entityId: prevId },
        target: { entityId: nextId },
        protocol: 'gRPC',
      };
      prevId = nextId;
    }

    // 链路 1：顺序为 shopper -> a1 -> b1 -> a2，Domain A 被 b1 拆成 2 段重复泳道；再把 svc_a1 放到 ext_shopper 左边制造倒序
    ws.model.flows['flow_bad_seq'] = {
      id: 'flow_bad_seq',
      name: 'Bad Sequence',
      steps: [
        { order: 1, relationId: 'rel_1' },
        { order: 2, relationId: 'rel_2' },
        { order: 3, relationId: 'rel_3' },
      ],
    };
    ws.views['view_seq_bad'] = {
      schemaVersion: '0.2',
      id: 'view_seq_bad',
      name: 'Bad Seq View',
      kind: 'flow',
      defaultFlowId: 'flow_bad_seq',
      lifelineOrder: ['svc_a1', 'ext_shopper', 'svc_b1', 'svc_a2'],
      nodes: {},
    };

    // 链路 2：10 条生命线超宽
    ws.model.flows['flow_wide'] = {
      id: 'flow_wide',
      name: 'Too Wide Flow',
      steps: [
        { order: 1, relationId: 'rel_1' },
        { order: 2, relationId: 'rel_2' },
        { order: 3, relationId: 'rel_3' },
        { order: 4, relationId: 'rel_ext_1' },
        { order: 5, relationId: 'rel_ext_2' },
        { order: 6, relationId: 'rel_ext_3' },
        { order: 7, relationId: 'rel_ext_4' },
        { order: 8, relationId: 'rel_ext_5' },
        { order: 9, relationId: 'rel_ext_6' },
      ],
    };
    ws.views['view_seq_wide'] = {
      schemaVersion: '0.2',
      id: 'view_seq_wide',
      name: 'Wide Seq View',
      kind: 'flow',
      defaultFlowId: 'flow_wide',
      nodes: {},
    };

    // L1 塞进 16 个非域节点触发过密告警
    for (let i = 1; i <= 16; i += 1) {
      const id = `svc_crowd_${i}`;
      ws.model.entities[id] = { id, kind: 'service', name: `Crowd ${i}` };
      ws.views['view_l1_system']!.nodes[id] = { x: (i % 4) * 320, y: Math.floor(i / 4) * 200 };
    }

    const lint = lintWorkspaceCanvas(ws);
    const badViewLint = lint.views.find((v) => v.viewId === 'view_seq_bad');
    expect(badViewLint?.nodeCount).toBe(4);
    expect(badViewLint?.edgeCount).toBe(3);
    expect(badViewLint?.warnings.map((w) => w.code)).toContain('W_CANVAS_SEQ_FRAGMENTED_DOMAIN_LANE');
    expect(badViewLint?.warnings.map((w) => w.code)).toContain('W_CANVAS_SEQ_BACKWARD_FLOW');
    expect(badViewLint?.sequenceMetrics?.fragmentedDomains).toEqual([
      { domainId: 'dom_a', domainName: 'Domain A', laneCount: 2 },
    ]);

    const wideViewLint = lint.views.find((v) => v.viewId === 'view_seq_wide');
    expect(wideViewLint?.nodeCount).toBe(10);
    expect(wideViewLint?.warnings.map((w) => w.code)).toContain('W_CANVAS_SEQ_TOO_WIDE');
    expect((wideViewLint?.sequenceMetrics?.width ?? 0)).toBeGreaterThan(2400);

    const l1Lint = lint.views.find((v) => v.viewId === 'view_l1_system');
    expect(l1Lint?.warnings.map((w) => w.code)).toContain('W_CANVAS_L1_OVERCROWDED');

    // 修正 view_seq_bad 的 lifelineOrder 使入口在最左且同域连续后，时序图告警归零
    ws.views['view_seq_bad']!.lifelineOrder = ['ext_shopper', 'svc_a1', 'svc_a2', 'svc_b1'];
    const fixedSeqLint = lintWorkspaceCanvas(ws, { viewId: 'view_seq_bad' });
    expect(fixedSeqLint.views[0]?.warnings).toEqual([]);
  });

  it('5. 三档建模深度（compact / standard / detailed）联动 policyEngine、instructions、Prompt 与完整度判定', async () => {
    // 策略解析：合法值保留，非法值安全回退 standard
    expect(
      parseMcpPolicyConfig({ runtime: { defaultModelingDepth: 'compact' } }).runtime
        .defaultModelingDepth,
    ).toBe('compact');
    expect(
      parseMcpPolicyConfig({ runtime: { defaultModelingDepth: 'detailed' } }).runtime
        .defaultModelingDepth,
    ).toBe('detailed');
    expect(
      parseMcpPolicyConfig({ runtime: { defaultModelingDepth: 'unknown' } }).runtime
        .defaultModelingDepth,
    ).toBe('standard');

    // 构造一个有 L1 + ER + 1 条 3 步链路（无 loop/condition/rules，无 L2/L3，1 个未覆盖端点）的工作区
    const ws = createBaseWorkspace();
    ws.model.entities['dom_core'] = { id: 'dom_core', kind: 'domain', name: 'Core Domain' };
    ws.model.entities['svc_api'] = {
      id: 'svc_api',
      kind: 'service',
      name: 'API',
      parentId: 'dom_core',
      spec: { tier: 'P0' },
      members: [
        { id: 'ep_create', name: 'CreateOrder', kind: 'endpoint' },
        { id: 'ep_list', name: 'ListOrders', kind: 'endpoint' },
      ],
    };
    ws.model.entities['svc_pay'] = {
      id: 'svc_pay',
      kind: 'service',
      name: 'Payment',
      parentId: 'dom_core',
      spec: { tier: 'P1' },
      members: [{ id: 'ep_charge', name: 'Charge', kind: 'endpoint' }],
    };
    ws.model.entities['db_main'] = {
      id: 'db_main',
      kind: 'database',
      name: 'Main DB',
      parentId: 'dom_core',
    };
    ws.model.entities['tbl_orders'] = {
      id: 'tbl_orders',
      kind: 'table',
      name: 'orders',
      parentId: 'db_main',
    };
    ws.model.relations['rel_api_pay'] = {
      id: 'rel_api_pay',
      kind: 'sync',
      source: { entityId: 'svc_api' },
      target: { entityId: 'svc_pay', memberId: 'ep_charge' },
      protocol: 'gRPC',
    };
    ws.model.relations['rel_api_db'] = {
      id: 'rel_api_db',
      kind: 'data_rw',
      source: { entityId: 'svc_api' },
      target: { entityId: 'db_main' },
      protocol: 'SQL',
    };
    ws.model.relations['rel_pay_db'] = {
      id: 'rel_pay_db',
      kind: 'data_rw',
      source: { entityId: 'svc_pay' },
      target: { entityId: 'db_main' },
      protocol: 'SQL',
    };
    ws.model.flows['flow_main'] = {
      id: 'flow_main',
      name: 'Main Order Flow',
      criticality: 'P0',
      entryPoint: { entityId: 'svc_api', memberId: 'ep_create' },
      steps: [
        { order: 1, relationId: 'rel_api_pay', memberId: 'ep_charge' },
        { order: 2, relationId: 'rel_pay_db' },
        { order: 3, relationId: 'rel_api_db' },
      ],
    };
    ws.views['view_l1_system']!.nodes = {
      dom_core: { x: 40, y: 40 },
      svc_api: { x: 80, y: 120 },
      svc_pay: { x: 360, y: 120 },
      db_main: { x: 640, y: 120 },
    };
    ws.views['view_er_main'] = {
      schemaVersion: '0.2',
      id: 'view_er_main',
      name: 'ER Main',
      kind: 'er',
      dataModelKind: 'relational',
      rootEntityId: 'db_main',
      nodes: { tbl_orders: { x: 80, y: 80 } },
    };
    ws.views['view_seq_main'] = {
      schemaVersion: '0.2',
      id: 'view_seq_main',
      name: 'Seq Main',
      kind: 'flow',
      defaultFlowId: 'flow_main',
      nodes: {},
    };

    // A. compact 策略：不催促 L2/L3/未覆盖端点，当前工作区已直接达标
    const compactPolicy = {
      ...createDefaultMcpPolicy(),
      runtime: { ...createDefaultMcpPolicy().runtime, defaultModelingDepth: 'compact' as const },
    };
    const server = new ArchMcpServer(new MemoryHost(serializeWorkspace(ws)), {
      policy: compactPolicy,
    });

    const initResp = await server.handleRequest({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {},
    });
    expect((initResp?.result as { instructions?: string }).instructions).toContain('compact (精简模式');

    const promptResp = await server.handleRequest({
      jsonrpc: '2.0',
      id: 2,
      method: 'prompts/get',
      params: { name: 'arch_bootstrap_architecture', arguments: {} },
    });
    const compactPromptText = (promptResp?.result as McpPromptGetResult).messages[0]?.content.text ?? '';
    expect(compactPromptText).toContain('精简模式 (compact)');

    const compactSummary = parseToolResult(
      await server.handleRequest({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'arch_get_summary', arguments: {} },
      }),
    );
    const compactComp = compactSummary.data['completeness'] as {
      depth: string;
      isComplete: boolean;
      hints: Array<{ code: string }>;
    };
    expect(compactComp.depth).toBe('compact');
    expect(compactComp.isComplete).toBe(true);
    expect(compactComp.hints).toEqual([]);

    // B. 单次调用传 depth: 'detailed' 覆写：检出 L2、P0+P1 L3、未覆盖端点（升为 recommended）、控制流细节与治理规则
    const detailedVal = parseToolResult(
      await server.handleRequest({
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: { name: 'arch_validate_and_drift', arguments: { depth: 'detailed' } },
      }),
    );
    const detComp = detailedVal.data['completeness'] as {
      depth: string;
      isComplete: boolean;
      hints: Array<{ code: string; severity: string; targetIds: string[] }>;
    };
    expect(detComp.depth).toBe('detailed');
    expect(detComp.isComplete).toBe(false);
    const detCodes = detComp.hints.map((h) => h.code);
    expect(detCodes).toContain('HINT_DOMAIN_MISSING_L2_VIEW');
    expect(detCodes).toContain('HINT_CORE_SERVICE_MISSING_L3_VIEW');
    expect(detCodes).toContain('HINT_ENDPOINTS_UNCOVERED_BY_FLOWS');
    expect(detCodes).toContain('HINT_FLOWS_MISSING_CONTROL_DETAIL');
    expect(detCodes).toContain('HINT_NO_GOVERNANCE_RULES');
    expect(
      detComp.hints.find((h) => h.code === 'HINT_ENDPOINTS_UNCOVERED_BY_FLOWS')?.severity,
    ).toBe('recommended');
    expect(
      detComp.hints.find((h) => h.code === 'HINT_CORE_SERVICE_MISSING_L3_VIEW')?.targetIds,
    ).toEqual(['svc_api', 'svc_pay']);

    // C. 非法 depth 参数立即显式报错
    const badDepth = parseToolResult(
      await server.handleRequest({
        jsonrpc: '2.0',
        id: 5,
        method: 'tools/call',
        params: { name: 'arch_get_summary', arguments: { depth: 'ultra' } },
      }),
    );
    expect(badDepth.isError).toBe(true);
  });
});
