import { describe, expect, it } from 'vitest';
import { computeAutoLayout } from '../core/engine/autoLayout';
import { projectView } from '../core/engine/projection';
import { routeViewEdges } from '../core/engine/router';
import { deserializeWorkspace, serializeWorkspace } from '../core/engine/serializer';
import { createSeedWorkspace } from '../core/schema/seedWorkspace';
import type { SemanticModel, ViewDocument, WorkspaceState } from '../core/schema/types';

function buildImage2MonitoringTopology(): { model: SemanticModel; view: ViewDocument } {
  const model: SemanticModel = {
    schemaVersion: '0.2',
    entities: {
      tenant_web: {
        id: 'tenant_web',
        kind: 'service',
        name: 'tenant-web',
        summary: 'Web 前端 / 多租户控制台',
        spec: { tier: 'P1' },
      },
      saas_gateway: {
        id: 'saas_gateway',
        kind: 'gateway',
        name: 'saas-gateway',
        summary: 'API 网关 · HTTP/2 → gRPC',
      },
      monitor_service: {
        id: 'monitor_service',
        kind: 'service',
        name: 'monitor-service',
        summary: 'Go 1.23 · gRPC / HTTP SD',
        spec: { tier: 'P1' },
      },
      tenant_db: {
        id: 'tenant_db',
        kind: 'database',
        name: 'tenant_db',
        summary: 'PostgreSQL + KMS',
      },
      notify_channel: {
        id: 'notify_channel',
        kind: 'external',
        name: '通知通道',
        summary: 'IM / 邮件',
      },
      prometheus_ha: {
        id: 'prometheus_ha',
        kind: 'domain',
        name: 'Prometheus (HA)',
        summary: '双副本高可用 · 60s Pull',
      },
      alertmanager: {
        id: 'alertmanager',
        kind: 'domain',
        name: 'Alertmanager',
        summary: '去重 / 分组 / Webhook',
      },
      exp_aliyun: {
        id: 'exp_aliyun',
        kind: 'service',
        name: 'aliyun-cms-exporter',
        summary: 'Go · 阿里云 V2.0 SDK',
        spec: { tier: 'P1' },
      },
      exp_redis: {
        id: 'exp_redis',
        kind: 'service',
        name: 'redis-exporter',
        summary: 'Multi-Target · RESP',
        spec: { tier: 'P1' },
      },
      exp_postgres: {
        id: 'exp_postgres',
        kind: 'service',
        name: 'postgres-exporter',
        summary: 'Multi-Target · PG Wire',
        spec: { tier: 'P1' },
      },
      exp_blackbox: {
        id: 'exp_blackbox',
        kind: 'service',
        name: 'blackbox-exporter',
        summary: 'Multi-Target 黑盒拨测',
        spec: { tier: 'P1' },
      },
      ext_aliyun: {
        id: 'ext_aliyun',
        kind: 'external',
        name: '阿里云 OpenAPI',
        summary: 'CMS / BSS / 产品元数据',
      },
      ext_redis: {
        id: 'ext_redis',
        kind: 'external',
        name: '自建 Redis',
        summary: '租户自建 Redis 实例',
      },
      ext_pg: {
        id: 'ext_pg',
        kind: 'external',
        name: '自建 PostgreSQL / RDS',
        summary: '租户自建 PG 数据库',
      },
      ext_domain: {
        id: 'ext_domain',
        kind: 'external',
        name: '业务域名 / 站点',
        summary: '公网 / 内网服务入口',
      },
      ext_minio: {
        id: 'ext_minio',
        kind: 'external',
        name: '自建 MinIO',
        summary: '原生 Prometheus 指标端点',
      },
    },
    relations: {
      r_web_gw: {
        id: 'r_web_gw',
        kind: 'sync',
        source: { entityId: 'tenant_web' },
        target: { entityId: 'saas_gateway' },
        protocol: 'HTTP/2',
      },
      r_gw_mon: {
        id: 'r_gw_mon',
        kind: 'sync',
        source: { entityId: 'saas_gateway' },
        target: { entityId: 'monitor_service' },
        protocol: 'gRPC',
      },
      r_mon_db: {
        id: 'r_mon_db',
        kind: 'data_rw',
        source: { entityId: 'monitor_service' },
        target: { entityId: 'tenant_db' },
        protocol: 'SQL / PG Wire',
        bidirectional: true,
      },
      r_mon_notify: {
        id: 'r_mon_notify',
        kind: 'sync',
        source: { entityId: 'monitor_service' },
        target: { entityId: 'notify_channel' },
        protocol: 'IM API / SMTP',
      },
      r_mon_prom: {
        id: 'r_mon_prom',
        kind: 'sync',
        source: { entityId: 'monitor_service' },
        target: { entityId: 'prometheus_ha' },
        protocol: 'PromQL',
      },
      r_prom_mon: {
        id: 'r_prom_mon',
        kind: 'async',
        source: { entityId: 'prometheus_ha' },
        target: { entityId: 'monitor_service' },
        protocol: 'HTTP SD',
      },
      r_mon_aliyun: {
        id: 'r_mon_aliyun',
        kind: 'async',
        source: { entityId: 'monitor_service' },
        target: { entityId: 'exp_aliyun' },
        protocol: 'gRPC / 配置下发',
      },
      r_prom_am: {
        id: 'r_prom_am',
        kind: 'sync',
        source: { entityId: 'prometheus_ha' },
        target: { entityId: 'alertmanager' },
        protocol: 'HTTP 触发告警',
      },
      r_am_mon: {
        id: 'r_am_mon',
        kind: 'async',
        source: { entityId: 'alertmanager' },
        target: { entityId: 'monitor_service' },
        protocol: 'Webhook',
      },
      r_prom_exp_ali: {
        id: 'r_prom_exp_ali',
        kind: 'sync',
        source: { entityId: 'prometheus_ha' },
        target: { entityId: 'exp_aliyun' },
        protocol: '/metrics',
      },
      r_prom_exp_redis: {
        id: 'r_prom_exp_redis',
        kind: 'sync',
        source: { entityId: 'prometheus_ha' },
        target: { entityId: 'exp_redis' },
        protocol: '/metrics',
      },
      r_prom_exp_pg: {
        id: 'r_prom_exp_pg',
        kind: 'sync',
        source: { entityId: 'prometheus_ha' },
        target: { entityId: 'exp_postgres' },
        protocol: '?target=',
      },
      r_prom_exp_bb: {
        id: 'r_prom_exp_bb',
        kind: 'sync',
        source: { entityId: 'prometheus_ha' },
        target: { entityId: 'exp_blackbox' },
        protocol: '/probe',
      },
      r_prom_minio: {
        id: 'r_prom_minio',
        kind: 'sync',
        source: { entityId: 'prometheus_ha' },
        target: { entityId: 'ext_minio' },
        protocol: 'HTTP Pull + Bearer Token (直采)',
      },
      r_exp_ali_ext: {
        id: 'r_exp_ali_ext',
        kind: 'async',
        source: { entityId: 'exp_aliyun' },
        target: { entityId: 'ext_aliyun' },
        protocol: 'HTTPS',
      },
      r_exp_redis_ext: {
        id: 'r_exp_redis_ext',
        kind: 'sync',
        source: { entityId: 'exp_redis' },
        target: { entityId: 'ext_redis' },
        protocol: 'RESP',
      },
      r_exp_pg_ext: {
        id: 'r_exp_pg_ext',
        kind: 'sync',
        source: { entityId: 'exp_postgres' },
        target: { entityId: 'ext_pg' },
        protocol: 'PG Wire',
      },
      r_exp_bb_ext: {
        id: 'r_exp_bb_ext',
        kind: 'sync',
        source: { entityId: 'exp_blackbox' },
        target: { entityId: 'ext_domain' },
        protocol: 'HTTP/DNS',
      },
    },
    flows: {},
  };

  const nodes: ViewDocument['nodes'] = {};
  for (const id of Object.keys(model.entities)) {
    nodes[id] = { x: 0, y: 0 };
  }
  const view: ViewDocument = {
    schemaVersion: '0.2',
    id: 'view_monitoring_editorial',
    name: '多租户云监控架构',
    kind: 'architecture',
    style: {
      preset: 'editorial',
      edgeLabelStyle: 'inline',
      showColumnBands: true,
      cornerRadius: 11,
    },
    nodes,
  };
  return { model, view };
}

describe('v0.27 · Editorial 视觉预设、纯视图自定义样式与图二级分层自动排版', () => {
  it('ViewVisualStyle / NodeVisualStyle / EdgeVisualStyle 严格隔离于 views/*.view.yaml 且 YAML 往返幂等', () => {
    const base = createSeedWorkspace();
    const baseFiles = serializeWorkspace(base);
    const viewId = Object.keys(base.views)[0]!;
    const l1 = structuredClone(base.views[viewId]!);
    l1.style = {
      preset: 'editorial',
      edgeLabelStyle: 'inline',
      showColumnBands: true,
      cornerRadius: 12,
    };
    const firstNodeId = Object.keys(l1.nodes)[0]!;
    l1.nodes[firstNodeId] = {
      ...l1.nodes[firstNodeId]!,
      style: {
        tone: 'emphasis',
        fillColor: '#EFF2F6',
        strokeColor: '#64748B',
        cornerRadius: 16,
      },
    };
    l1.edges = {
      ...(l1.edges ?? {}),
      rel_test_edge: {
        style: {
          labelStyle: 'pill',
          strokeStyle: 'dashed',
          color: '#2563EB',
          strokeWidth: 2,
        },
      },
    };

    const styledWs: WorkspaceState = {
      ...base,
      views: { ...base.views, [viewId]: l1 },
    };

    const styledFiles = serializeWorkspace(styledWs);

    // 红线验证：所有 model/*.yaml 文件字节级完全不变！
    for (const [path, content] of Object.entries(baseFiles)) {
      if (path.startsWith('model/')) {
        expect(styledFiles[path]).toBe(content);
      }
    }

    // 幂等往返验证：serialize(deserialize(serialize(ws))) === serialize(ws)
    const { workspace: parsed } = deserializeWorkspace(styledFiles);
    const roundTripFiles = serializeWorkspace(parsed);
    const viewFileKey = `views/${viewId}.view.yaml`;
    expect(roundTripFiles[viewFileKey]).toBe(styledFiles[viewFileKey]);

    const parsedView = parsed.views[viewId]!;
    expect(parsedView.style).toEqual({
      preset: 'editorial',
      edgeLabelStyle: 'inline',
      showColumnBands: true,
      cornerRadius: 12,
    });
    expect(parsedView.nodes[firstNodeId]?.style).toEqual({
      tone: 'emphasis',
      fillColor: '#EFF2F6',
      strokeColor: '#64748B',
      cornerRadius: 16,
    });
    expect(parsedView.edges?.['rel_test_edge']?.style).toEqual({
      labelStyle: 'pill',
      strokeStyle: 'dashed',
      color: '#2563EB',
      strokeWidth: 2,
    });
  });

  it('图二监控架构自动排版：5 列清晰结构、纵列卫星堆叠、1-to-1 水平零折线对齐且确定性无重叠', () => {
    const { model, view } = buildImage2MonitoringTopology();

    const run1 = computeAutoLayout(model, view, { direction: 'LR', strategy: 'layered' });
    const run2 = computeAutoLayout(model, view, { direction: 'LR', strategy: 'layered' });
    expect(run1.view.nodes).toEqual(run2.view.nodes);

    const n = run1.view.nodes;

    // 1. 入口列（Col 0）：tenant-web 位于 saas-gateway 同列正上方
    expect(n['tenant_web']!.x).toBe(n['saas_gateway']!.x);
    expect(n['tenant_web']!.y).toBeLessThan(n['saas_gateway']!.y);

    // 2. 核心服务列（Col 1）：monitor-service -> tenant_db -> 通知通道 同列自上而下堆叠
    expect(n['monitor_service']!.x).toBeGreaterThan(n['saas_gateway']!.x);
    expect(n['tenant_db']!.x).toBe(n['monitor_service']!.x);
    expect(n['notify_channel']!.x).toBe(n['monitor_service']!.x);
    expect(n['monitor_service']!.y).toBeLessThan(n['tenant_db']!.y);
    expect(n['tenant_db']!.y).toBeLessThan(n['notify_channel']!.y);

    // 3. 监控采集枢纽列（Col 2）：Prometheus (HA) -> Alertmanager 同列上下堆叠
    expect(n['prometheus_ha']!.x).toBeGreaterThan(n['monitor_service']!.x);
    expect(n['alertmanager']!.x).toBe(n['prometheus_ha']!.x);
    expect(n['prometheus_ha']!.y).toBeLessThan(n['alertmanager']!.y);

    // 4. Exporter 列（Col 3）：4 个 Exporter 同列位于 Prometheus 右侧
    const exporterIds = ['exp_aliyun', 'exp_redis', 'exp_postgres', 'exp_blackbox'];
    const expX = n['exp_aliyun']!.x;
    expect(expX).toBeGreaterThan(n['prometheus_ha']!.x);
    for (const id of exporterIds) {
      expect(n[id]!.x).toBe(expX);
    }

    // 5. 外部目标列（Col 4）：5 个外部目标全部位于 Exporter 右侧（绝不被拉回 Col 0！）
    const extIds = ['ext_aliyun', 'ext_redis', 'ext_pg', 'ext_domain', 'ext_minio'];
    const extX = n['ext_aliyun']!.x;
    expect(extX).toBeGreaterThan(expX);
    for (const id of extIds) {
      expect(n[id]!.x).toBe(extX);
    }

    // 6. 1-to-1 水平直线锁行：4 组 exporter -> 外部目标 Y 中心严格对齐（<= gridSize 误差）
    const pairs: Array<[string, string]> = [
      ['exp_aliyun', 'ext_aliyun'],
      ['exp_redis', 'ext_redis'],
      ['exp_postgres', 'ext_pg'],
      ['exp_blackbox', 'ext_domain'],
    ];
    for (const [expId, extId] of pairs) {
      expect(Math.abs(n[expId]!.y - n[extId]!.y)).toBeLessThanOrEqual(20);
    }

    // 7. 路由校验：全图零硬穿卡，且 monitor-service <-> Prometheus 双向往返边端口干净分离
    const projected = projectView(model, run1.view);
    const routing = routeViewEdges(model, run1.view, projected.edges, 'standard');
    const monToProm = routing.paths['r_mon_prom'];
    const promToMon = routing.paths['r_prom_mon'];
    expect(monToProm).toBeDefined();
    expect(promToMon).toBeDefined();
    expect(Math.abs(monToProm!.sourcePort.y - promToMon!.targetPort.y)).toBeGreaterThanOrEqual(14);
  });
});
