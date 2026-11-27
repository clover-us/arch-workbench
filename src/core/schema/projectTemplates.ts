// ============================================================================
// Project Templates & Pure Project Sorting Helpers
// Pure TypeScript — ZERO framework, DOM, or localStorage dependencies.
// ============================================================================

import { ID_PATTERN } from './constants';
import { createSeedWorkspace } from './seedWorkspace';
import type { WorkspaceState } from './types';

export type ProjectTemplateId =
  | 'blank'
  | 'commerce_microservices'
  | 'saas_multi_tenant';

export interface ProjectTemplateMeta {
  id: ProjectTemplateId;
  name: string;
  badge: string;
  description: string;
  defaultProjectName: string;
  tags: string[];
  previewStats: string;
}

export const PROJECT_TEMPLATES: readonly ProjectTemplateMeta[] = [
  {
    id: 'commerce_microservices',
    name: '电商核心微服务 + ER 模型',
    badge: 'RECOMMENDED',
    description: '包含 API 网关、订单/库存/支付服务、Kafka 事件总线、PostgreSQL 订单库及 L3 ER 表结构与两条核心业务链路。',
    defaultProjectName: 'Commerce Core Architecture',
    tags: ['microservices', 'er', 'kafka'],
    previewStats: '10 实体 · 2 视图 · 2 链路',
  },
  {
    id: 'saas_multi_tenant',
    name: 'SaaS 多租户平台架构',
    badge: 'SAAS',
    description: '包含接入网关、身份认证、租户中心、计费引擎、Redis 缓存与多租户主库 ER 表结构及租户开通链路。',
    defaultProjectName: 'SaaS Platform Architecture',
    tags: ['saas', 'multi-tenant', 'auth'],
    previewStats: '8 实体 · 2 视图 · 1 链路',
  },
  {
    id: 'blank',
    name: '空白架构画布',
    badge: 'BLANK',
    description: '极简起点：内置 1 个架构视图与 1 个初始服务节点，选中按 Tab 即可快速派生下游节点与连线。',
    defaultProjectName: 'New Architecture Project',
    tags: ['blank'],
    previewStats: '1 实体 · 1 视图',
  },
];

function toWorkspaceId(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48);
  const candidate = slug !== '' ? `ws_${slug}` : 'ws_project';
  return ID_PATTERN.test(candidate) ? candidate : 'ws_project';
}

function createBlankWorkspace(name: string, description?: string): WorkspaceState {
  const ws: WorkspaceState = {
    config: {
      schemaVersion: '0.2',
      id: toWorkspaceId(name),
      name,
      defaultViewId: 'view_l1_system',
      preferences: {
        theme: 'dark',
        styleMode: 'engineering',
        gridSize: 20,
      },
    },
    model: {
      schemaVersion: '0.2',
      entities: {
        svc_core: {
          id: 'svc_core',
          kind: 'service',
          name: 'Core Service',
          summary: '选中后按 Tab 快速派生下游节点，或右键空白处新建实体',
          tech: ['TypeScript'],
          spec: {
            runtime: 'Node.js',
            deployKind: 'Stateless',
            tier: 'P1',
          },
          members: [
            { id: 'ep_health', name: 'GET /health', kind: 'endpoint', idempotent: true },
          ],
        },
      },
      relations: {},
      flows: {},
    },
    views: {
      view_l1_system: {
        schemaVersion: '0.2',
        id: 'view_l1_system',
        name: 'L1 系统上下文',
        kind: 'architecture',
        consolidateEdges: true,
        nodes: {
          svc_core: { x: 420, y: 240 },
        },
      },
    },
  };

  if (description !== undefined && description.trim() !== '') {
    ws.config.description = description.trim();
  }
  return ws;
}

function createSaasMultiTenantWorkspace(
  name: string,
  description?: string,
): WorkspaceState {
  const ws: WorkspaceState = {
    config: {
      schemaVersion: '0.2',
      id: toWorkspaceId(name),
      name,
      defaultViewId: 'view_l1_platform',
      preferences: {
        theme: 'dark',
        styleMode: 'engineering',
        gridSize: 20,
      },
    },
    model: {
      schemaVersion: '0.2',
      entities: {
        dom_saas: {
          id: 'dom_saas',
          kind: 'domain',
          name: 'SaaS Control Plane',
          summary: '多租户控制面、认证鉴权与订阅计费域',
          spec: {
            boundaryType: 'business_domain',
            owner: 'platform-team',
            securityZone: 'internal',
          },
        },
        gw_edge: {
          id: 'gw_edge',
          kind: 'gateway',
          name: 'Edge API Gateway',
          summary: '租户子域名路由、JWT 校验与按租户限流',
          tech: ['Kong 3.8', 'HTTP/2'],
          spec: {
            runtime: 'Kong 3.8',
            authMode: 'JWT',
            rateLimit: '50k req/s',
            sla: '99.99%',
          },
          members: [
            { id: 'ep_edge_onboard', name: 'POST /v1/tenants', kind: 'endpoint', idempotent: true },
            { id: 'ep_edge_token', name: 'POST /v1/auth/token', kind: 'endpoint', idempotent: false },
          ],
        },
        svc_auth: {
          id: 'svc_auth',
          kind: 'service',
          name: 'Auth Service',
          parentId: 'dom_saas',
          summary: 'OIDC / SSO 单点登录与 RBAC 令牌签发',
          tech: ['Go 1.23', 'gRPC'],
          spec: {
            runtime: 'Go 1.23',
            deployKind: 'Stateless',
            tier: 'P0',
            sla: '99.99%',
          },
          members: [
            { id: 'ep_auth_verify', name: 'VerifyToken', kind: 'endpoint', idempotent: true },
            { id: 'ep_auth_issue', name: 'IssueTenantAdmin', kind: 'endpoint', idempotent: true },
          ],
        },
        svc_tenant: {
          id: 'svc_tenant',
          kind: 'service',
          name: 'Tenant Service',
          parentId: 'dom_saas',
          summary: '租户生命周期管理、配额分配与隔离路由',
          tech: ['Go 1.23', 'gRPC'],
          spec: {
            runtime: 'Go 1.23',
            deployKind: 'Stateless',
            tier: 'P0',
            sla: '99.95%',
          },
          members: [
            { id: 'ep_tenant_create', name: 'ProvisionTenant', kind: 'endpoint', idempotent: true },
            { id: 'ep_tenant_quota', name: 'GetQuota', kind: 'endpoint', idempotent: true },
          ],
        },
        svc_billing: {
          id: 'svc_billing',
          kind: 'service',
          name: 'Billing Service',
          parentId: 'dom_saas',
          summary: '订阅套餐、用量计量与发票对账',
          tech: ['TypeScript', 'REST'],
          spec: {
            runtime: 'Node.js 22',
            deployKind: 'Stateless',
            tier: 'P1',
            sla: '99.9%',
          },
          members: [
            { id: 'ep_bill_sub', name: 'CreateSubscription', kind: 'endpoint', idempotent: true },
          ],
        },
        cache_session: {
          id: 'cache_session',
          kind: 'cache',
          name: 'Session & Policy Cache',
          parentId: 'dom_saas',
          summary: '热点租户配额与会话令牌缓存',
          tech: ['Redis 7'],
          spec: {
            engine: 'Redis 7',
            topology: 'Cluster',
            evictionPolicy: 'allkeys-lru',
          },
        },
        db_control_pg: {
          id: 'db_control_pg',
          kind: 'database',
          name: 'Control Plane DB',
          parentId: 'dom_saas',
          summary: '租户元数据、套餐与订阅关系型主库',
          tech: ['PostgreSQL 16'],
          spec: {
            engine: 'PostgreSQL 16',
            topology: 'Multi-AZ',
            backupPolicy: 'PITR 30d',
          },
        },
        tbl_tenants: {
          id: 'tbl_tenants',
          kind: 'table',
          name: 'tenants',
          parentId: 'db_control_pg',
          summary: '多租户主表',
          spec: {
            schemaName: 'public',
            tableKind: 'entity',
          },
          members: [
            { id: 'col_t_id', name: 'id', kind: 'column', dataType: 'uuid', constraints: ['PK'] },
            { id: 'col_t_slug', name: 'slug', kind: 'column', dataType: 'varchar(64)', constraints: ['UQ', 'NN'] },
            { id: 'col_t_status', name: 'status', kind: 'column', dataType: 'varchar(24)', constraints: ['NN'], defaultValue: "'ACTIVE'" },
            { id: 'col_t_created', name: 'created_at', kind: 'column', dataType: 'timestamptz', constraints: ['NN'], defaultValue: 'now()' },
          ],
        },
        tbl_subscriptions: {
          id: 'tbl_subscriptions',
          kind: 'table',
          name: 'subscriptions',
          parentId: 'db_control_pg',
          summary: '租户订阅套餐表',
          spec: {
            schemaName: 'public',
            tableKind: 'entity',
          },
          members: [
            { id: 'col_sub_id', name: 'id', kind: 'column', dataType: 'uuid', constraints: ['PK'] },
            { id: 'col_sub_tenant_id', name: 'tenant_id', kind: 'column', dataType: 'uuid', constraints: ['FK', 'NN', 'IDX'] },
            { id: 'col_sub_plan', name: 'plan_code', kind: 'column', dataType: 'varchar(32)', constraints: ['NN'] },
            { id: 'col_sub_seats', name: 'seat_limit', kind: 'column', dataType: 'integer', constraints: ['NN'], defaultValue: '10' },
          ],
        },
      },
      relations: {
        rel_gw_auth: {
          id: 'rel_gw_auth',
          kind: 'sync',
          source: { entityId: 'gw_edge' },
          target: { entityId: 'svc_auth', memberId: 'ep_auth_verify' },
          protocol: 'gRPC',
          label: 'JWT 鉴权',
        },
        rel_gw_tenant: {
          id: 'rel_gw_tenant',
          kind: 'sync',
          source: { entityId: 'gw_edge', memberId: 'ep_edge_onboard' },
          target: { entityId: 'svc_tenant', memberId: 'ep_tenant_create' },
          protocol: 'gRPC',
          label: '开通租户',
        },
        rel_tenant_billing: {
          id: 'rel_tenant_billing',
          kind: 'sync',
          source: { entityId: 'svc_tenant' },
          target: { entityId: 'svc_billing', memberId: 'ep_bill_sub' },
          protocol: 'REST',
          label: '初始化订阅',
        },
        rel_auth_cache: {
          id: 'rel_auth_cache',
          kind: 'data_rw',
          source: { entityId: 'svc_auth' },
          target: { entityId: 'cache_session' },
          protocol: 'Redis',
          label: '会话缓存',
        },
        rel_tenant_db: {
          id: 'rel_tenant_db',
          kind: 'data_rw',
          source: { entityId: 'svc_tenant' },
          target: { entityId: 'tbl_tenants' },
          protocol: 'SQL',
          label: '读写租户',
        },
        rel_billing_db: {
          id: 'rel_billing_db',
          kind: 'data_rw',
          source: { entityId: 'svc_billing' },
          target: { entityId: 'tbl_subscriptions' },
          protocol: 'SQL',
          label: '写入订阅',
        },
        rel_fk_sub_tenant: {
          id: 'rel_fk_sub_tenant',
          kind: 'foreign_key',
          source: { entityId: 'tbl_subscriptions', memberId: 'col_sub_tenant_id' },
          target: { entityId: 'tbl_tenants', memberId: 'col_t_id' },
          cardinality: 'N:1',
          label: 'belongs_to',
        },
      },
      flows: {
        flow_tenant_onboarding: {
          id: 'flow_tenant_onboarding',
          name: '新租户开通主链路',
          category: 'Onboarding',
          criticality: 'P0',
          trigger: 'POST /v1/tenants',
          steps: [
            { order: 1, relationId: 'rel_gw_tenant', note: '网关校验并转发租户开通请求' },
            { order: 2, relationId: 'rel_tenant_db', note: '持久化租户主记录与隔离标识' },
            { order: 3, relationId: 'rel_tenant_billing', note: '触发初始套餐订阅开通' },
            { order: 4, relationId: 'rel_billing_db', note: '写入订阅配额记录' },
          ],
        },
      },
    },
    views: {
      view_l1_platform: {
        schemaVersion: '0.2',
        id: 'view_l1_platform',
        name: 'L1 平台控制面',
        kind: 'architecture',
        consolidateEdges: true,
        nodes: {
          gw_edge: { x: 80, y: 200 },
          svc_auth: { x: 380, y: 80 },
          svc_tenant: { x: 380, y: 280 },
          cache_session: { x: 700, y: 80 },
          svc_billing: { x: 700, y: 280 },
          db_control_pg: { x: 1020, y: 280 },
        },
      },
      view_l3_er_control: {
        schemaVersion: '0.2',
        id: 'view_l3_er_control',
        name: 'Control Plane DB · ER 模型',
        kind: 'er',
        rootEntityId: 'db_control_pg',
        consolidateEdges: false,
        nodes: {
          tbl_tenants: { x: 160, y: 180 },
          tbl_subscriptions: { x: 560, y: 180 },
        },
      },
    },
  };

  if (description !== undefined && description.trim() !== '') {
    ws.config.description = description.trim();
  }
  return ws;
}

export function createWorkspaceFromTemplate(
  templateId: ProjectTemplateId,
  projectName?: string,
  description?: string,
): WorkspaceState {
  const trimmedName = projectName?.trim();
  switch (templateId) {
    case 'blank':
      return createBlankWorkspace(
        trimmedName !== undefined && trimmedName !== ''
          ? trimmedName
          : 'New Architecture Project',
        description,
      );
    case 'saas_multi_tenant':
      return createSaasMultiTenantWorkspace(
        trimmedName !== undefined && trimmedName !== ''
          ? trimmedName
          : 'SaaS Platform Architecture',
        description,
      );
    case 'commerce_microservices': {
      const ws = createSeedWorkspace();
      if (trimmedName !== undefined && trimmedName !== '') {
        ws.config.name = trimmedName;
        ws.config.id = toWorkspaceId(trimmedName);
      }
      if (description !== undefined && description.trim() !== '') {
        ws.config.description = description.trim();
      }
      return ws;
    }
  }
}

export interface SortableProjectSummary {
  pinned: boolean;
  lastOpenedAt: number;
  name: string;
}

/**
 * 确定性项目列表排序：置顶优先 -> 最近打开降序 -> 名称 ASCII 升序
 */
export function sortProjectSummaries<T extends SortableProjectSummary>(
  items: readonly T[],
): T[] {
  return [...items].sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    if (a.lastOpenedAt !== b.lastOpenedAt) return b.lastOpenedAt - a.lastOpenedAt;
    if (a.name < b.name) return -1;
    if (a.name > b.name) return 1;
    return 0;
  });
}
