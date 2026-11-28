import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  detectArchitectureDrift,
  importApiContractToEntity,
  parseProtobufEndpoints,
} from '../core/engine/assetImport';
import {
  applyEnvironmentOverlayToModel,
  applyEnvironmentOverlayToWorkspace,
} from '../core/engine/overlays';
import { computeSemanticDiff } from '../core/engine/semanticDiff';
import {
  deserializeWorkspaceWithDiagnostics,
  serializeWorkspace,
} from '../core/engine/serializer';
import { validateWorkspace } from '../core/engine/validator';
import { ArchMcpServer } from '../core/mcp/archMcpServer';
import type { McpToolCallResult, McpWorkspaceHost } from '../core/mcp/protocol';
import { createSeedWorkspace } from '../core/schema/seedWorkspace';

const REPO_ROOT = path.resolve(process.cwd());
const CLI_BUNDLE = path.join(REPO_ROOT, 'dist-cli', 'arch-cli.mjs');

const RICH_PROTO = `
syntax = "proto3";
package shipping.v1;

message GetQuoteRequest {
  string order_id = 1;
  repeated string item_skus = 2;
  string zip_code = 3;
}

message GetQuoteResponse {
  int64 amount_cents = 1;
  string currency = 2;
}

message ShipOrderRequest {
  string order_id = 1;
  string address = 2;
}

message ShipOrderResponse {
  string tracking_id = 1;
}

service ShippingService {
  rpc GetQuote(GetQuoteRequest) returns (GetQuoteResponse);
  rpc ShipOrder(ShipOrderRequest) returns (ShipOrderResponse);
}
`;

class SimpleMemoryHost implements McpWorkspaceHost {
  constructor(private readonly files: Record<string, string>) {}
  public async loadWorkspaceFiles() {
    return { rootDir: '/mem/.arch', files: { ...this.files } };
  }
  public async writeWorkspaceFileAtomic(rel: string, content: string) {
    this.files[rel] = content;
  }
}

describe('v0.8 Phase 8.4 · Schema v0.3 表达力升级（Flow 调用点/循环、契约载荷、ADR、环境 Overlay）', () => {
  it('FlowStep 精确绑定 memberId / loop / condition / payloadSummary，序列化满足严格幂等律且校验悬空 memberId', () => {
    const ws = createSeedWorkspace();
    ws.model.entities['svc_shipping'] = {
      id: 'svc_shipping',
      kind: 'service',
      name: 'Shipping Service',
      tech: ['Go', 'gRPC'],
      members: [
        { id: 'rpc_get_quote', name: 'GetQuote', kind: 'endpoint' },
        { id: 'rpc_ship_order', name: 'ShipOrder', kind: 'endpoint' },
      ],
    };
    ws.model.relations['rel_order_shipping'] = {
      id: 'rel_order_shipping',
      kind: 'sync',
      source: { entityId: 'svc_order' },
      target: { entityId: 'svc_shipping' },
      protocol: 'gRPC',
    };
    ws.model.flows['flow_place_order'] = {
      id: 'flow_place_order',
      name: 'PlaceOrder 端到端下单',
      criticality: 'P0',
      steps: [
        {
          order: 1,
          relationId: 'rel_order_shipping',
          memberId: 'rpc_get_quote',
          loop: { kind: 'for_each', over: 'cart.items' },
          payloadSummary: 'item_skus + zip_code -> amount_cents',
          note: '按购物车商品逐项询价',
        },
        {
          order: 2,
          relationId: 'rel_order_shipping',
          memberId: 'rpc_ship_order',
          condition: 'payment.status == PAID',
          loop: { kind: 'retry', maxAttempts: 3 },
          note: '支付成功后发起履约发货',
        },
      ],
    };

    // 序列化往返幂等律
    const files1 = serializeWorkspace(ws);
    const parsed = deserializeWorkspaceWithDiagnostics(files1);
    const files2 = serializeWorkspace(parsed.workspace);
    expect(files2).toEqual(files1);
    expect(parsed.workspace.model.flows['flow_place_order']?.steps[0]?.memberId).toBe('rpc_get_quote');
    expect(parsed.workspace.model.flows['flow_place_order']?.steps[0]?.loop?.over).toBe('cart.items');
    expect(parsed.workspace.model.flows['flow_place_order']?.steps[1]?.condition).toBe('payment.status == PAID');

    const okReport = validateWorkspace(parsed.workspace);
    expect(okReport.errors.length).toBe(0);
    expect(okReport.warnings.length).toBe(0);

    // 注入悬空 memberId -> 产生 W_DANGLING_REL_REF 软警告
    parsed.workspace.model.flows['flow_place_order']!.steps[0]!.memberId = 'rpc_deleted';
    const warnReport = validateWorkspace(parsed.workspace);
    expect(warnReport.warnings.some((w) => w.code === 'W_DANGLING_REL_REF' && w.message.includes('rpc_deleted'))).toBe(true);
  });

  it('Protobuf 解析提取 message 请求/响应字段并支持字段级契约漂移检测（DRIFT_CONTRACT_FIELD_MISMATCH）', () => {
    const endpoints = parseProtobufEndpoints(RICH_PROTO);
    const getQuote = endpoints.find((e) => e.name === 'GetQuote');
    expect(getQuote?.contractRef).toBe('#GetQuoteRequest');
    expect(getQuote?.requestFields?.length).toBe(3);
    expect(getQuote?.requestFields?.find((f) => f.name === 'item_skus')?.repeated).toBe(true);
    expect(getQuote?.responseFields?.find((f) => f.name === 'amount_cents')?.type).toBe('int64');

    const ws = createSeedWorkspace();
    const imported = importApiContractToEntity(ws, 'svc_order', RICH_PROTO, 'protobuf');
    const syncedMember = imported.workspace.model.entities['svc_order']?.members?.find(
      (m) => m.name === 'GetQuote',
    );
    expect(syncedMember?.requestFields?.length).toBe(3);

    // 相同契约 -> 0 字段漂移
    const cleanDrift = detectArchitectureDrift(imported.workspace, {
      apiContract: { entityId: 'svc_order', content: RICH_PROTO, format: 'protobuf' },
    });
    expect(cleanDrift.items.some((i) => i.kind === 'DRIFT_CONTRACT_FIELD_MISMATCH')).toBe(false);

    // 修改 .proto 中 amount_cents 字段类型 -> 精准触发 DRIFT_CONTRACT_FIELD_MISMATCH
    const mutatedProto = RICH_PROTO.replace('int64 amount_cents = 1;', 'string amount_decimal = 1;');
    const fieldDrift = detectArchitectureDrift(imported.workspace, {
      apiContract: { entityId: 'svc_order', content: mutatedProto, format: 'protobuf' },
    });
    expect(fieldDrift.items.some((i) => i.kind === 'DRIFT_CONTRACT_FIELD_MISMATCH')).toBe(true);
  });

  it('一等公民 ADR（model/adrs.yaml）支持序列化幂等、Semantic Diff 与 MCP 实体上下文反查', async () => {
    const baseWs = createSeedWorkspace();
    const headWs = createSeedWorkspace();
    headWs.model.adrs = {
      adr_001_outbox: {
        id: 'adr_001_outbox',
        title: '采用 Outbox 模式保证订单与支付事件最终一致',
        status: 'accepted',
        date: '2026-11-28',
        deciders: ['Platform Arch'],
        context: '跨库分布式事务成本高且吞吐受限',
        decision: '在订单库同事务写入 outbox 表并由异步队列投递事件',
        consequences: '消费端必须保证幂等处理',
        entityIds: ['svc_order', 'db_order'],
      },
    };

    const files1 = serializeWorkspace(headWs);
    expect(files1['model/adrs.yaml']).toBeDefined();
    const parsed = deserializeWorkspaceWithDiagnostics(files1);
    expect(serializeWorkspace(parsed.workspace)).toEqual(files1);
    expect(validateWorkspace(parsed.workspace).errors.length).toBe(0);

    const diff = computeSemanticDiff(baseWs, headWs);
    expect(diff.summary.adrsAdded).toBe(1);

    // MCP arch_get_entity_context 必须反查出挂在该实体上的 ADR
    const mcp = new ArchMcpServer(new SimpleMemoryHost(files1));
    const resp = await mcp.handleRequest({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'arch_get_entity_context', arguments: { entityId: 'svc_order' } },
    });
    const payload = JSON.parse(
      ((resp?.result as McpToolCallResult).content[0]?.text ?? '{}'),
    ) as { adrs: Array<{ id: string }> };
    expect(payload.adrs.some((a) => a.id === 'adr_001_outbox')).toBe(true);
  });

  it('环境叠加层（model/overlays/*.yaml）非破坏性覆写规格并支持 CLI arch export --env <id>', () => {
    const ws = createSeedWorkspace();
    ws.model.overlays = {
      prod_k8s: {
        id: 'prod_k8s',
        name: 'Production K8s',
        description: '生产集群高可用部署拓扑',
        entityOverrides: {
          svc_order: {
            replicas: 6,
            tech: ['K8s HPA', 'Go 1.23'],
            spec: { tier: 'P0' },
          },
          db_order: {
            spec: { topology: 'Multi-AZ' },
          },
        },
      },
    };

    const files = serializeWorkspace(ws);
    expect(files['model/overlays/prod_k8s.yaml']).toBeDefined();
    const parsed = deserializeWorkspaceWithDiagnostics(files);
    expect(serializeWorkspace(parsed.workspace)).toEqual(files);

    // 投影后订单服务带上 ×6 副本标签，原基础模型保持不变
    const overlaid = applyEnvironmentOverlayToModel(parsed.workspace.model, 'prod_k8s');
    expect(overlaid.entities['svc_order']?.tech).toContain('×6');
    expect(parsed.workspace.model.entities['svc_order']?.tech).not.toContain('×6');

    const overlaidWs = applyEnvironmentOverlayToWorkspace(parsed.workspace, 'prod_k8s');
    expect(overlaidWs.model.entities['svc_order']?.tech).toContain('×6');

    // 真实 CLI `arch export --env prod_k8s --format svg` 导出验证
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'arch-phase84-env-'));
    try {
      for (const [rel, content] of Object.entries(files)) {
        const full = path.join(tmpDir, '.arch', rel);
        fs.mkdirSync(path.dirname(full), { recursive: true });
        fs.writeFileSync(full, content, 'utf8');
      }
      const outSvg = path.join(tmpDir, 'l1-prod.svg');
      const res = spawnSync(
        process.execPath,
        [CLI_BUNDLE, 'export', tmpDir, '--view', 'view_l1_system', '--env', 'prod_k8s', '--format', 'svg', '--out', outSvg],
        { encoding: 'utf8', timeout: 30_000 },
      );
      expect(res.status).toBe(0);
      const svg = fs.readFileSync(outSvg, 'utf8');
      expect(svg).toContain('K8s HPA');
      expect(svg).toContain('×6');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
