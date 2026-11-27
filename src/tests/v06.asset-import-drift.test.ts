import { describe, expect, it } from 'vitest';
import { createSeedWorkspace } from '../core/schema/seedWorkspace';
import {
  detectArchitectureDrift,
  importApiContractToEntity,
  importDockerComposeToWorkspace,
} from '../core/engine/assetImport';
import {
  SAMPLE_DOCKER_COMPOSE,
  SAMPLE_OPENAPI_CONTRACT,
  SAMPLE_PROTOBUF_CONTRACT,
} from '../core/engine/assetSamples';
import { validateWorkspace } from '../core/engine/validator';

describe('v0.6 · Docker Compose / OpenAPI / Protobuf 导入与架构漂移检测', () => {
  it('架构漂移检测能精准发现 Compose 新增未登记组件（redis-cache / notification-service）与未登记依赖', () => {
    const ws = createSeedWorkspace();
    const report = detectArchitectureDrift(ws, {
      composeYaml: SAMPLE_DOCKER_COMPOSE,
    });

    expect(report.driftCount).toBeGreaterThanOrEqual(2);
    expect(report.inSyncCount).toBeGreaterThanOrEqual(6);
    expect(
      report.items.some(
        (i) => i.kind === 'DRIFT_MISSING_ENTITY' && i.title.includes('redis-cache'),
      ),
    ).toBe(true);
    expect(
      report.items.some(
        (i) => i.kind === 'DRIFT_MISSING_ENTITY' && i.title.includes('notification-service'),
      ),
    ).toBe(true);
  });

  it('Docker Compose 非破坏性增量导入复用既有 Entity.id 与坐标，导入后漂移清零并通过契约校验', () => {
    const ws = createSeedWorkspace();
    const l1Before = ws.views['view_l1_system'];
    if (l1Before?.nodes['svc_order']) {
      l1Before.nodes['svc_order'].x = 412;
      l1Before.nodes['svc_order'].y = 218;
    }

    const res = importDockerComposeToWorkspace(ws, 'view_l1_system', SAMPLE_DOCKER_COMPOSE);
    expect(res.addedEntities).toContain('Redis Cache');
    expect(res.addedEntities).toContain('Notification Service');
    expect(res.addedRelations).toBeGreaterThanOrEqual(3);

    // 原有实体 ID 与坐标未被破坏
    expect(res.workspace.views['view_l1_system']?.nodes['svc_order']?.x).toBe(412);
    expect(res.workspace.views['view_l1_system']?.nodes['svc_order']?.y).toBe(218);

    // 校验 0 Hard Error / 0 Soft Warning
    const lint = validateWorkspace(res.workspace);
    expect(lint.hasHardErrors).toBe(false);
    expect(lint.warnings).toHaveLength(0);

    // 再次跑漂移检测：不再出现缺失组件或未登记依赖
    const driftAfter = detectArchitectureDrift(res.workspace, {
      composeYaml: SAMPLE_DOCKER_COMPOSE,
    });
    expect(driftAfter.items.filter((i) => i.kind === 'DRIFT_MISSING_ENTITY')).toHaveLength(0);
    expect(
      driftAfter.items.filter((i) => i.kind === 'DRIFT_UNDOCUMENTED_DEPENDENCY'),
    ).toHaveLength(0);
  });

  it('Protobuf 与 OpenAPI 契约能精准检测接口漂移并增量填充 Entity.members（复用既有 member.id）', () => {
    const ws = createSeedWorkspace();

    // 1. Protobuf 漂移检测 -> 检出新增 CancelOrder 与 ListUserOrders
    const protoDrift = detectArchitectureDrift(ws, {
      apiContract: {
        entityId: 'svc_order',
        content: SAMPLE_PROTOBUF_CONTRACT,
      },
    });
    expect(
      protoDrift.items.some(
        (i) => i.kind === 'DRIFT_MISSING_ENDPOINT' && i.title.includes('CancelOrder'),
      ),
    ).toBe(true);

    // 导入 Protobuf -> 复用既有 ep_create_order，新增 CancelOrder / ListUserOrders
    const protoImported = importApiContractToEntity(ws, 'svc_order', SAMPLE_PROTOBUF_CONTRACT);
    expect(protoImported.format).toBe('protobuf');
    expect(protoImported.addedMembers).toEqual(['CancelOrder', 'ListUserOrders']);
    expect(
      protoImported.workspace.model.entities['svc_order']?.members?.find(
        (m) => m.name === 'CreateOrder',
      )?.id,
    ).toBe('ep_create_order');

    // 2. OpenAPI 导入至 API Gateway -> 复用已有路由，新增 DELETE /v1/orders/:id
    const openApiImported = importApiContractToEntity(
      protoImported.workspace,
      'gw_api',
      SAMPLE_OPENAPI_CONTRACT,
    );
    expect(openApiImported.format).toBe('openapi');
    expect(openApiImported.addedMembers).toEqual(['DELETE /v1/orders/:id']);

    const lint = validateWorkspace(openApiImported.workspace);
    expect(lint.hasHardErrors).toBe(false);
    expect(lint.warnings).toHaveLength(0);
  });
});
