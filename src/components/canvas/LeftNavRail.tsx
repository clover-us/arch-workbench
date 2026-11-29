import { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  Box,
  Boxes,
  Check,
  ChevronsLeft,
  Cpu,
  Database,
  Eye,
  EyeOff,
  GitCommitHorizontal,
  GitMerge,
  Globe,
  GripVertical,
  Home,
  KeyRound,
  Layers,
  LayoutGrid,
  Lock,
  PanelLeftClose,
  PanelLeftOpen,
  Pencil,
  Plus,
  Radio,
  Route,
  Scale,
  Search,
  Send,
  Server,
  Settings,
  Shapes,
  Shield,
  Table2,
  Trash2,
  X,
  Zap,
} from 'lucide-react';
import { ENTITY_ACCENT_COLORS } from '../../core/schema/constants';
import {
  buildArchitectureViewTree,
  canPlaceEntityInView,
  getViewRuleProfile,
  resolveArchitectureViewLevel,
  resolveDataModelKind,
} from '../../core/engine/viewRules';
import type {
  AdrStatus,
  ArchitectureDecisionRecord,
  CacheDataStructure,
  CachePattern,
  DataModelKind,
  Entity,
  EntityKind,
  EventFormat,
  ViewDocument,
  ViewKind,
} from '../../core/schema/types';
import {
  useWorkspaceStore,
  type EntityCreationPreset,
  type LeftNavTab,
} from '../../store/useWorkspaceStore';

export const DND_ENTITY_KIND_MIME = 'application/x-arch-entity-kind';
export const DND_EXISTING_ENTITY_MIME = 'application/x-arch-existing-entity';
export const DND_COMPONENT_PRESET_MIME = 'application/x-arch-component-preset';

type NewViewTemplateId =
  | 'architecture'
  | 'arch_l2'
  | 'er_relational'
  | 'er_cache'
  | 'er_event'
  | 'er_lineage'
  | 'flow';

interface ContextualPresetItem {
  id: string;
  kind: 'component' | 'table' | 'cache_key' | 'event_schema';
  title: string;
  name: string;
  badge: string;
  keywords: string;
  responsibility?: string;
  tableKind?: 'entity' | 'junction' | 'log' | 'partitioned';
  keyPattern?: string;
  dataStructure?: CacheDataStructure;
  ttl?: string;
  cachePattern?: CachePattern;
  topicName?: string;
  format?: EventFormat;
  partitionKey?: string;
  dlqTopic?: string;
  toneDark: PaletteTemplateItem['toneDark'];
  toneLight: PaletteTemplateItem['toneLight'];
}

const SERVICE_COMPONENT_PRESETS: ContextualPresetItem[] = [
  {
    id: 'preset_handler',
    kind: 'component',
    title: 'API 接入层 (Handler)',
    name: 'API Handler',
    badge: 'Handler',
    responsibility: 'HTTP / gRPC 入口校验与路由',
    keywords: 'handler controller api grpc http 接入层 控制器 路由',
    toneDark: {
      iconBg: 'bg-sky-500/12',
      iconBorder: 'border-sky-500/35',
      iconText: 'text-sky-400',
      badgeBg: 'bg-sky-500/15',
      badgeText: 'text-sky-300',
    },
    toneLight: {
      iconBg: 'bg-sky-50',
      iconBorder: 'border-sky-200',
      iconText: 'text-sky-600',
      badgeBg: 'bg-sky-100/80',
      badgeText: 'text-sky-700',
    },
  },
  {
    id: 'preset_domain',
    kind: 'component',
    title: '领域业务服务 (Domain)',
    name: 'Domain Service',
    badge: 'Domain',
    responsibility: '核心业务规则与编排',
    keywords: 'domain service business core 领域 核心 业务 编排',
    toneDark: {
      iconBg: 'bg-indigo-500/12',
      iconBorder: 'border-indigo-500/35',
      iconText: 'text-indigo-400',
      badgeBg: 'bg-indigo-500/15',
      badgeText: 'text-indigo-300',
    },
    toneLight: {
      iconBg: 'bg-indigo-50',
      iconBorder: 'border-indigo-200',
      iconText: 'text-indigo-600',
      badgeBg: 'bg-indigo-100/80',
      badgeText: 'text-indigo-700',
    },
  },
  {
    id: 'preset_worker',
    kind: 'component',
    title: '异步工作线程 (Worker)',
    name: 'Async Worker',
    badge: 'Worker',
    responsibility: '消息消费与异步任务',
    keywords: 'worker consumer async job cron 异步 消费者 任务',
    toneDark: {
      iconBg: 'bg-amber-500/12',
      iconBorder: 'border-amber-500/35',
      iconText: 'text-amber-400',
      badgeBg: 'bg-amber-500/15',
      badgeText: 'text-amber-300',
    },
    toneLight: {
      iconBg: 'bg-amber-50',
      iconBorder: 'border-amber-200',
      iconText: 'text-amber-600',
      badgeBg: 'bg-amber-100/80',
      badgeText: 'text-amber-700',
    },
  },
  {
    id: 'preset_repo',
    kind: 'component',
    title: '数据仓储层 (Repository)',
    name: 'Repository',
    badge: 'Repo',
    responsibility: '持久化查询与事务封装',
    keywords: 'repository dao store db 仓储 持久化 数据库',
    toneDark: {
      iconBg: 'bg-emerald-500/12',
      iconBorder: 'border-emerald-500/35',
      iconText: 'text-emerald-400',
      badgeBg: 'bg-emerald-500/15',
      badgeText: 'text-emerald-300',
    },
    toneLight: {
      iconBg: 'bg-emerald-50',
      iconBorder: 'border-emerald-200',
      iconText: 'text-emerald-600',
      badgeBg: 'bg-emerald-100/80',
      badgeText: 'text-emerald-700',
    },
  },
];

const ER_TABLE_PRESETS: ContextualPresetItem[] = [
  {
    id: 'preset_er_entity',
    kind: 'table',
    title: '实体主表',
    name: 'entity_table',
    badge: 'Entity',
    tableKind: 'entity',
    keywords: 'table entity main 主表 实体表',
    toneDark: {
      iconBg: 'bg-orange-500/12',
      iconBorder: 'border-orange-500/35',
      iconText: 'text-orange-400',
      badgeBg: 'bg-orange-500/15',
      badgeText: 'text-orange-300',
    },
    toneLight: {
      iconBg: 'bg-orange-50',
      iconBorder: 'border-orange-200',
      iconText: 'text-orange-600',
      badgeBg: 'bg-orange-100/80',
      badgeText: 'text-orange-700',
    },
  },
  {
    id: 'preset_er_junction',
    kind: 'table',
    title: '多对多关联表',
    name: 'rel_mapping',
    badge: 'Junction',
    tableKind: 'junction',
    keywords: 'table junction mapping relation 关联表 映射表',
    toneDark: {
      iconBg: 'bg-violet-500/12',
      iconBorder: 'border-violet-500/35',
      iconText: 'text-violet-400',
      badgeBg: 'bg-violet-500/15',
      badgeText: 'text-violet-300',
    },
    toneLight: {
      iconBg: 'bg-violet-50',
      iconBorder: 'border-violet-200',
      iconText: 'text-violet-600',
      badgeBg: 'bg-violet-100/80',
      badgeText: 'text-violet-700',
    },
  },
  {
    id: 'preset_er_log',
    kind: 'table',
    title: '流水 / 审计日志表',
    name: 'audit_log',
    badge: 'Log',
    tableKind: 'log',
    keywords: 'table log audit event 流水 日志表 审计',
    toneDark: {
      iconBg: 'bg-amber-500/12',
      iconBorder: 'border-amber-500/35',
      iconText: 'text-amber-400',
      badgeBg: 'bg-amber-500/15',
      badgeText: 'text-amber-300',
    },
    toneLight: {
      iconBg: 'bg-amber-50',
      iconBorder: 'border-amber-200',
      iconText: 'text-amber-600',
      badgeBg: 'bg-amber-100/80',
      badgeText: 'text-amber-700',
    },
  },
];

const CACHE_KEY_PRESETS: ContextualPresetItem[] = [
  {
    id: 'preset_cache_string',
    kind: 'cache_key',
    title: 'String 键值缓存',
    name: 'Entity Cache',
    badge: 'String',
    keyPattern: 'app:item:{id}',
    dataStructure: 'string',
    ttl: '15m',
    cachePattern: 'cache_aside',
    keywords: 'redis cache key string ttl 键值 缓存',
    toneDark: {
      iconBg: 'bg-rose-500/12',
      iconBorder: 'border-rose-500/35',
      iconText: 'text-rose-400',
      badgeBg: 'bg-rose-500/15',
      badgeText: 'text-rose-300',
    },
    toneLight: {
      iconBg: 'bg-rose-50',
      iconBorder: 'border-rose-200',
      iconText: 'text-rose-600',
      badgeBg: 'bg-rose-100/80',
      badgeText: 'text-rose-700',
    },
  },
  {
    id: 'preset_cache_hash',
    kind: 'cache_key',
    title: 'Hash 对象键',
    name: 'Object Hash',
    badge: 'Hash',
    keyPattern: 'order:detail:{order_id}',
    dataStructure: 'hash',
    ttl: '30m',
    cachePattern: 'cache_aside',
    keywords: 'redis cache key hash object 对象 哈希 缓存',
    toneDark: {
      iconBg: 'bg-amber-500/12',
      iconBorder: 'border-amber-500/35',
      iconText: 'text-amber-400',
      badgeBg: 'bg-amber-500/15',
      badgeText: 'text-amber-300',
    },
    toneLight: {
      iconBg: 'bg-amber-50',
      iconBorder: 'border-amber-200',
      iconText: 'text-amber-600',
      badgeBg: 'bg-amber-100/80',
      badgeText: 'text-amber-700',
    },
  },
  {
    id: 'preset_cache_zset',
    kind: 'cache_key',
    title: 'ZSet 排行 / 延迟队列键',
    name: 'Delay ZSet',
    badge: 'ZSet',
    keyPattern: 'rank:hot:{biz_date}',
    dataStructure: 'zset',
    ttl: '24h',
    cachePattern: 'write_through',
    keywords: 'redis cache key zset sorted set rank delay 排行 延迟队列',
    toneDark: {
      iconBg: 'bg-violet-500/12',
      iconBorder: 'border-violet-500/35',
      iconText: 'text-violet-400',
      badgeBg: 'bg-violet-500/15',
      badgeText: 'text-violet-300',
    },
    toneLight: {
      iconBg: 'bg-violet-50',
      iconBorder: 'border-violet-200',
      iconText: 'text-violet-600',
      badgeBg: 'bg-violet-100/80',
      badgeText: 'text-violet-700',
    },
  },
  {
    id: 'preset_cache_lock',
    kind: 'cache_key',
    title: '分布式锁 Key (Lock)',
    name: 'Distributed Lock',
    badge: 'Lock',
    keyPattern: 'lock:order:{order_id}',
    dataStructure: 'string',
    ttl: '30s',
    cachePattern: 'distributed_lock',
    keywords: 'redis lock mutex redlock 分布式锁 防重 幂等锁',
    toneDark: {
      iconBg: 'bg-sky-500/12',
      iconBorder: 'border-sky-500/35',
      iconText: 'text-sky-400',
      badgeBg: 'bg-sky-500/15',
      badgeText: 'text-sky-300',
    },
    toneLight: {
      iconBg: 'bg-sky-50',
      iconBorder: 'border-sky-200',
      iconText: 'text-sky-600',
      badgeBg: 'bg-sky-100/80',
      badgeText: 'text-sky-700',
    },
  },
];

const EVENT_SCHEMA_PRESETS: ContextualPresetItem[] = [
  {
    id: 'preset_event_domain',
    kind: 'event_schema',
    title: '领域事件 (Domain Event)',
    name: 'OrderCreated',
    badge: 'Event',
    topicName: 'trade.order.created.v1',
    format: 'json',
    partitionKey: 'order_id',
    dlqTopic: 'trade.order.created.dlq',
    keywords: 'kafka mq event domain topic json 领域事件 消息契约',
    toneDark: {
      iconBg: 'bg-emerald-500/12',
      iconBorder: 'border-emerald-500/35',
      iconText: 'text-emerald-400',
      badgeBg: 'bg-emerald-500/15',
      badgeText: 'text-emerald-300',
    },
    toneLight: {
      iconBg: 'bg-emerald-50',
      iconBorder: 'border-emerald-200',
      iconText: 'text-emerald-600',
      badgeBg: 'bg-emerald-100/80',
      badgeText: 'text-emerald-700',
    },
  },
  {
    id: 'preset_event_command',
    kind: 'event_schema',
    title: '异步命令 (Async Command)',
    name: 'DispatchCommand',
    badge: 'Cmd',
    topicName: 'fulfillment.dispatch.cmd',
    format: 'protobuf',
    partitionKey: 'order_id',
    keywords: 'kafka mq command async protobuf 异步命令 指令',
    toneDark: {
      iconBg: 'bg-sky-500/12',
      iconBorder: 'border-sky-500/35',
      iconText: 'text-sky-400',
      badgeBg: 'bg-sky-500/15',
      badgeText: 'text-sky-300',
    },
    toneLight: {
      iconBg: 'bg-sky-50',
      iconBorder: 'border-sky-200',
      iconText: 'text-sky-600',
      badgeBg: 'bg-sky-100/80',
      badgeText: 'text-sky-700',
    },
  },
  {
    id: 'preset_event_dlq',
    kind: 'event_schema',
    title: '死信契约 (DLQ Schema)',
    name: 'OrderDeadLetter',
    badge: 'DLQ',
    topicName: 'trade.order.dlq',
    format: 'avro',
    partitionKey: 'event_id',
    keywords: 'kafka dlq dead letter retry avro 死信 补偿 重试',
    toneDark: {
      iconBg: 'bg-rose-500/12',
      iconBorder: 'border-rose-500/35',
      iconText: 'text-rose-400',
      badgeBg: 'bg-rose-500/15',
      badgeText: 'text-rose-300',
    },
    toneLight: {
      iconBg: 'bg-rose-50',
      iconBorder: 'border-rose-200',
      iconText: 'text-rose-600',
      badgeBg: 'bg-rose-100/80',
      badgeText: 'text-rose-700',
    },
  },
];

interface PaletteTemplateItem {
  kind: EntityKind;
  title: string;
  badge: string;
  keywords: string;
  toneDark: {
    iconBg: string;
    iconBorder: string;
    iconText: string;
    badgeBg: string;
    badgeText: string;
  };
  toneLight: {
    iconBg: string;
    iconBorder: string;
    iconText: string;
    badgeBg: string;
    badgeText: string;
  };
}

const PALETTE_TEMPLATES: PaletteTemplateItem[] = [
  {
    kind: 'service',
    title: '业务服务',
    badge: 'Service',
    keywords: 'service microservice go java api 微服务 业务服务',
    toneDark: {
      iconBg: 'bg-sky-500/12',
      iconBorder: 'border-sky-500/35',
      iconText: 'text-sky-400',
      badgeBg: 'bg-sky-500/15',
      badgeText: 'text-sky-300',
    },
    toneLight: {
      iconBg: 'bg-sky-50',
      iconBorder: 'border-sky-200',
      iconText: 'text-sky-600',
      badgeBg: 'bg-sky-100/80',
      badgeText: 'text-sky-700',
    },
  },
  {
    kind: 'gateway',
    title: 'API 接入网关',
    badge: 'Gateway',
    keywords: 'gateway ingress envoy nginx 网关 接入',
    toneDark: {
      iconBg: 'bg-violet-500/12',
      iconBorder: 'border-violet-500/35',
      iconText: 'text-violet-400',
      badgeBg: 'bg-violet-500/15',
      badgeText: 'text-violet-300',
    },
    toneLight: {
      iconBg: 'bg-violet-50',
      iconBorder: 'border-violet-200',
      iconText: 'text-violet-600',
      badgeBg: 'bg-violet-100/80',
      badgeText: 'text-violet-700',
    },
  },
  {
    kind: 'database',
    title: 'PostgreSQL 数据库',
    badge: 'DB',
    keywords: 'database postgres mysql sql db 数据库 存储',
    toneDark: {
      iconBg: 'bg-emerald-500/12',
      iconBorder: 'border-emerald-500/35',
      iconText: 'text-emerald-400',
      badgeBg: 'bg-emerald-500/15',
      badgeText: 'text-emerald-300',
    },
    toneLight: {
      iconBg: 'bg-emerald-50',
      iconBorder: 'border-emerald-200',
      iconText: 'text-emerald-600',
      badgeBg: 'bg-emerald-100/80',
      badgeText: 'text-emerald-700',
    },
  },
  {
    kind: 'component',
    title: '内部核心组件',
    badge: 'Module',
    keywords: 'component module worker 内部 组件 模块',
    toneDark: {
      iconBg: 'bg-indigo-500/12',
      iconBorder: 'border-indigo-500/35',
      iconText: 'text-indigo-400',
      badgeBg: 'bg-indigo-500/15',
      badgeText: 'text-indigo-300',
    },
    toneLight: {
      iconBg: 'bg-indigo-50',
      iconBorder: 'border-indigo-200',
      iconText: 'text-indigo-600',
      badgeBg: 'bg-indigo-100/80',
      badgeText: 'text-indigo-700',
    },
  },
  {
    kind: 'cache',
    title: 'Redis 分布式缓存',
    badge: 'Cache',
    keywords: 'cache redis memcached 缓存 分布式',
    toneDark: {
      iconBg: 'bg-amber-500/12',
      iconBorder: 'border-amber-500/35',
      iconText: 'text-amber-400',
      badgeBg: 'bg-amber-500/15',
      badgeText: 'text-amber-300',
    },
    toneLight: {
      iconBg: 'bg-amber-50',
      iconBorder: 'border-amber-200',
      iconText: 'text-amber-600',
      badgeBg: 'bg-amber-100/80',
      badgeText: 'text-amber-700',
    },
  },
  {
    kind: 'queue',
    title: '消息队列 (MQ)',
    badge: 'Kafka',
    keywords: 'queue kafka mq rabbitmq event bus 消息队列 事件总线',
    toneDark: {
      iconBg: 'bg-yellow-500/12',
      iconBorder: 'border-yellow-500/35',
      iconText: 'text-yellow-400',
      badgeBg: 'bg-yellow-500/15',
      badgeText: 'text-yellow-300',
    },
    toneLight: {
      iconBg: 'bg-yellow-50',
      iconBorder: 'border-yellow-200',
      iconText: 'text-yellow-700',
      badgeBg: 'bg-yellow-100/80',
      badgeText: 'text-yellow-800',
    },
  },
  {
    kind: 'table',
    title: 'ER 数据表',
    badge: 'Table',
    keywords: 'table er schema column 数据表 字段',
    toneDark: {
      iconBg: 'bg-orange-500/12',
      iconBorder: 'border-orange-500/35',
      iconText: 'text-orange-400',
      badgeBg: 'bg-orange-500/15',
      badgeText: 'text-orange-300',
    },
    toneLight: {
      iconBg: 'bg-orange-50',
      iconBorder: 'border-orange-200',
      iconText: 'text-orange-600',
      badgeBg: 'bg-orange-100/80',
      badgeText: 'text-orange-700',
    },
  },
  {
    kind: 'domain',
    title: '业务域边界',
    badge: 'Domain',
    keywords: 'domain vpc namespace boundary 业务域 边界',
    toneDark: {
      iconBg: 'bg-rose-500/12',
      iconBorder: 'border-rose-500/35',
      iconText: 'text-rose-400',
      badgeBg: 'bg-rose-500/15',
      badgeText: 'text-rose-300',
    },
    toneLight: {
      iconBg: 'bg-rose-50',
      iconBorder: 'border-rose-200',
      iconText: 'text-rose-600',
      badgeBg: 'bg-rose-100/80',
      badgeText: 'text-rose-700',
    },
  },
  {
    kind: 'external',
    title: '第三方外部依赖',
    badge: '3rd',
    keywords: 'external third party vendor saas 第三方 外部依赖',
    toneDark: {
      iconBg: 'bg-slate-500/15',
      iconBorder: 'border-slate-500/35',
      iconText: 'text-slate-300',
      badgeBg: 'bg-slate-500/20',
      badgeText: 'text-slate-300',
    },
    toneLight: {
      iconBg: 'bg-slate-100',
      iconBorder: 'border-slate-300',
      iconText: 'text-slate-600',
      badgeBg: 'bg-slate-200/80',
      badgeText: 'text-slate-700',
    },
  },
];

function renderKindIcon(kind: EntityKind): React.ReactNode {
  const cls = 'h-4 w-4 shrink-0';
  switch (kind) {
    case 'gateway':
      return <Shield className={cls} />;
    case 'service':
      return <Server className={cls} />;
    case 'component':
      return <Box className={cls} />;
    case 'database':
      return <Database className={cls} />;
    case 'cache':
      return <Zap className={cls} />;
    case 'queue':
      return <Radio className={cls} />;
    case 'table':
      return <Table2 className={cls} />;
    case 'cache_key':
      return <KeyRound className={cls} />;
    case 'event_schema':
      return <Send className={cls} />;
    case 'domain':
      return <LayoutGrid className={cls} />;
    case 'external':
      return <Globe className={cls} />;
  }
}

const ENTITY_KIND_LABELS: Record<EntityKind, string> = {
  domain: 'Domain 业务域',
  gateway: 'Gateway 网关',
  service: 'Service 服务',
  component: 'Component 组件',
  database: 'Database 数据库',
  cache: 'Cache 缓存',
  queue: 'Queue 消息队列',
  table: 'Table 关系表',
  cache_key: 'Cache Key 缓存键',
  event_schema: 'Event Schema 事件契约',
  external: 'External 外部系统',
};

const ADR_STATUS_STYLES: Record<AdrStatus, string> = {
  accepted: 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30',
  proposed: 'bg-amber-500/15 text-amber-400 border-amber-500/30',
  deprecated: 'bg-slate-500/15 text-slate-400 border-slate-500/30',
  superseded: 'bg-violet-500/15 text-violet-300 border-violet-500/30',
};

interface ViewTreeRow {
  view: ViewDocument;
  depth: number;
}

function buildViewTree(views: Record<string, ViewDocument>, entities: Record<string, Entity>): ViewTreeRow[] {
  const allViews = Object.values(views).sort((a, b) => a.name.localeCompare(b.name));
  const rootViews = allViews.filter((v) => v.rootEntityId === undefined);
  const childViews = allViews.filter((v) => v.rootEntityId !== undefined);
  const placed = new Set<string>();
  const rows: ViewTreeRow[] = [];

  const attachChildren = (parentView: ViewDocument, depth: number): void => {
    for (const child of childViews) {
      if (placed.has(child.id)) continue;
      if (child.rootEntityId !== undefined && parentView.nodes[child.rootEntityId] !== undefined) {
        placed.add(child.id);
        rows.push({ view: child, depth });
        attachChildren(child, depth + 1);
      }
    }
  };

  for (const rv of rootViews) {
    if (placed.has(rv.id)) continue;
    placed.add(rv.id);
    rows.push({ view: rv, depth: 0 });
    attachChildren(rv, 1);
  }

  for (const v of allViews) {
    if (!placed.has(v.id)) {
      placed.add(v.id);
      const hasParentEntity = v.rootEntityId !== undefined && entities[v.rootEntityId] !== undefined;
      rows.push({ view: v, depth: hasParentEntity ? 1 : 0 });
    }
  }
  return rows;
}

interface EntityTreeRow {
  entity: Entity;
  depth: number;
}

/** 沿 parentId 构建安全层级树，强制维护 visited 防环 */
function buildEntityTree(entities: Entity[]): EntityTreeRow[] {
  const byId = new Map<string, Entity>();
  for (const e of entities) byId.set(e.id, e);

  const childrenMap = new Map<string, Entity[]>();
  const roots: Entity[] = [];
  for (const e of entities) {
    if (e.parentId !== undefined && byId.has(e.parentId) && e.parentId !== e.id) {
      const list = childrenMap.get(e.parentId) ?? [];
      list.push(e);
      childrenMap.set(e.parentId, list);
    } else {
      roots.push(e);
    }
  }

  const visited = new Set<string>();
  const rows: EntityTreeRow[] = [];
  const visit = (ent: Entity, depth: number): void => {
    if (visited.has(ent.id)) return;
    visited.add(ent.id);
    rows.push({ entity: ent, depth });
    const kids = (childrenMap.get(ent.id) ?? []).sort((a, b) => a.name.localeCompare(b.name));
    for (const k of kids) {
      visit(k, depth + 1);
    }
  };

  for (const r of roots.sort((a, b) => a.name.localeCompare(b.name))) {
    visit(r, 0);
  }
  // 防环兜底：若有成环孤岛实体，仍平铺展示
  for (const e of entities) {
    if (!visited.has(e.id)) {
      visit(e, 0);
    }
  }
  return rows;
}

export function LeftNavRail() {
  const workspace = useWorkspaceStore((s) => s.workspace);
  const activeViewId = useWorkspaceStore((s) => s.activeViewId);
  const activeFlowId = useWorkspaceStore((s) => s.activeFlowId);
  const sequencePreviewMode = useWorkspaceStore((s) => s.sequencePreviewMode);
  const selectedEntityId = useWorkspaceStore((s) => s.selectedEntityId);
  const leftNavOpen = useWorkspaceStore((s) => s.leftNavOpen);
  const leftNavTab = useWorkspaceStore((s) => s.leftNavTab);
  const editingAdrId = useWorkspaceStore((s) => s.editingAdrId);
  const pendingAdrLinkEntityId = useWorkspaceStore((s) => s.pendingAdrLinkEntityId);
  const activeAdrHighlightId = useWorkspaceStore((s) => s.activeAdrHighlightId);
  const drawerOpen = useWorkspaceStore((s) => s.drawerOpen);
  const drawerHeight = useWorkspaceStore((s) => s.drawerHeight);
  const theme = useWorkspaceStore((s) => s.theme);
  const zenMode = useWorkspaceStore((s) => s.zenMode);

  const toggleLeftNav = useWorkspaceStore((s) => s.toggleLeftNav);
  const selectLeftNavTab = useWorkspaceStore((s) => s.selectLeftNavTab);
  const closeLeftNav = useWorkspaceStore((s) => s.closeLeftNav);
  const goHome = useWorkspaceStore((s) => s.goHome);
  const openMcpConfig = useWorkspaceStore((s) => s.openMcpConfig);
  const openSettings = useWorkspaceStore((s) => s.openSettings);

  const setActiveView = useWorkspaceStore((s) => s.setActiveView);
  const createView = useWorkspaceStore((s) => s.createView);
  const deleteView = useWorkspaceStore((s) => s.deleteView);
  const focusEntityInWorkspace = useWorkspaceStore((s) => s.focusEntityInWorkspace);
  const createEntityAtPosition = useWorkspaceStore((s) => s.createEntityAtPosition);
  const addEntityToActiveView = useWorkspaceStore((s) => s.addEntityToActiveView);
  const removeEntityFromActiveView = useWorkspaceStore((s) => s.removeEntityFromActiveView);

  const setActiveFlow = useWorkspaceStore((s) => s.setActiveFlow);
  const setSequencePreviewMode = useWorkspaceStore((s) => s.setSequencePreviewMode);
  const createFlow = useWorkspaceStore((s) => s.createFlow);
  const deleteFlow = useWorkspaceStore((s) => s.deleteFlow);
  const setFlowEditorOpen = useWorkspaceStore((s) => s.setFlowEditorOpen);

  const upsertAdr = useWorkspaceStore((s) => s.upsertAdr);
  const deleteAdr = useWorkspaceStore((s) => s.deleteAdr);
  const openAdrEditor = useWorkspaceStore((s) => s.openAdrEditor);
  const setActiveAdrHighlight = useWorkspaceStore((s) => s.setActiveAdrHighlight);

  const [query, setQuery] = useState('');
  const [entityDisplayMode, setEntityDisplayMode] = useState<'kind' | 'tree'>('kind');
  const [flowGroupMode, setFlowGroupMode] = useState<'endpoint' | 'category'>('endpoint');
  const [newViewName, setNewViewName] = useState('');
  const [newViewTemplate, setNewViewTemplate] = useState<NewViewTemplateId>('architecture');
  const [newL2DomainId, setNewL2DomainId] = useState<string>('');
  const [newFlowName, setNewFlowName] = useState('');
  const [newFlowCrit, setNewFlowCrit] = useState<'P0' | 'P1' | 'P2'>('P1');
  const [adrStatusFilter, setAdrStatusFilter] = useState<'all' | AdrStatus>('all');

  // ADR 表单草稿态
  const [adrId, setAdrId] = useState('');
  const [adrTitle, setAdrTitle] = useState('');
  const [adrStatus, setAdrStatus] = useState<AdrStatus>('proposed');
  const [adrDate, setAdrDate] = useState('');
  const [adrDeciders, setAdrDeciders] = useState('');
  const [adrContext, setAdrContext] = useState('');
  const [adrDecision, setAdrDecision] = useState('');
  const [adrConsequences, setAdrConsequences] = useState('');
  const [adrEntityIds, setAdrEntityIds] = useState<string[]>([]);
  const [adrError, setAdrError] = useState<string | null>(null);

  // 当 editingAdrId 切换时同步填充 ADR 编辑表单
  useEffect(() => {
    setAdrError(null);
    if (editingAdrId === null) return;
    if (editingAdrId === '__new__') {
      const existing = Object.keys(workspace.model.adrs ?? {});
      let seq = existing.length + 1;
      let candidate = `adr_${String(seq).padStart(3, '0')}`;
      while (workspace.model.adrs?.[candidate] !== undefined) {
        seq += 1;
        candidate = `adr_${String(seq).padStart(3, '0')}`;
      }
      setAdrId(candidate);
      setAdrTitle('');
      setAdrStatus('proposed');
      setAdrDate(new Date().toISOString().slice(0, 10));
      setAdrDeciders('');
      setAdrContext('');
      setAdrDecision('');
      setAdrConsequences('');
      setAdrEntityIds(pendingAdrLinkEntityId !== null ? [pendingAdrLinkEntityId] : []);
      return;
    }
    const existingAdr = workspace.model.adrs?.[editingAdrId];
    if (existingAdr !== undefined) {
      setAdrId(existingAdr.id);
      setAdrTitle(existingAdr.title);
      setAdrStatus(existingAdr.status);
      setAdrDate(existingAdr.date);
      setAdrDeciders((existingAdr.deciders ?? []).join(', '));
      setAdrContext(existingAdr.context);
      setAdrDecision(existingAdr.decision);
      setAdrConsequences(existingAdr.consequences ?? '');
      setAdrEntityIds([...(existingAdr.entityIds ?? [])]);
    }
  }, [editingAdrId, pendingAdrLinkEntityId, workspace.model.adrs]);

  const activeView = workspace.views[activeViewId];
  const q = query.trim().toLowerCase();

  const archViewRows = useMemo(() => {
    const rows = buildArchitectureViewTree(workspace.model, workspace.views);
    if (q === '') return rows;
    return rows.filter(
      (r) =>
        r.view.name.toLowerCase().includes(q) ||
        r.view.id.toLowerCase().includes(q) ||
        r.level.includes(q),
    );
  }, [workspace.model, workspace.views, q]);

  const viewRows = useMemo(() => {
    const rows = buildViewTree(workspace.views, workspace.model.entities);
    if (q === '') return rows;
    return rows.filter(
      (r) =>
        r.view.name.toLowerCase().includes(q) ||
        r.view.id.toLowerCase().includes(q) ||
        r.view.kind.toLowerCase().includes(q),
    );
  }, [workspace.views, workspace.model.entities, q]);

  const filteredEntities = useMemo(() => {
    const list = Object.values(workspace.model.entities).sort((a, b) =>
      a.name.localeCompare(b.name),
    );
    if (q === '') return list;
    return list.filter(
      (e) =>
        e.name.toLowerCase().includes(q) ||
        e.id.toLowerCase().includes(q) ||
        e.kind.toLowerCase().includes(q) ||
        (e.tech ?? []).some((t) => t.toLowerCase().includes(q)),
    );
  }, [workspace.model.entities, q]);

  const entityTreeRows = useMemo(() => buildEntityTree(filteredEntities), [filteredEntities]);

  const groupedEntities = useMemo(() => {
    const map = new Map<EntityKind, Entity[]>();
    for (const ent of filteredEntities) {
      const list = map.get(ent.kind) ?? [];
      list.push(ent);
      map.set(ent.kind, list);
    }
    return Array.from(map.entries());
  }, [filteredEntities]);

  const flowGroups = useMemo(() => {
    const map = new Map<string, Array<(typeof workspace.model.flows)[string]>>();
    for (const flow of Object.values(workspace.model.flows)) {
      if (
        q !== '' &&
        !flow.name.toLowerCase().includes(q) &&
        !flow.id.toLowerCase().includes(q) &&
        !(flow.category ?? '').toLowerCase().includes(q)
      ) {
        continue;
      }
      const cat = flow.category ?? '未分组';
      const list = map.get(cat) ?? [];
      list.push(flow);
      map.set(cat, list);
    }
    return Array.from(map.entries());
  }, [workspace.model.flows, q]);

  const allAdrs = useMemo(
    () =>
      Object.values(workspace.model.adrs ?? {}).sort((a, b) =>
        a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
      ),
    [workspace.model.adrs],
  );

  const hasProposedAdr = useMemo(
    () => allAdrs.some((a) => a.status === 'proposed'),
    [allAdrs],
  );

  const filteredAdrs = useMemo(() => {
    return allAdrs.filter((adr) => {
      if (adrStatusFilter !== 'all' && adr.status !== adrStatusFilter) return false;
      if (q === '') return true;
      return (
        adr.id.toLowerCase().includes(q) ||
        adr.title.toLowerCase().includes(q) ||
        adr.decision.toLowerCase().includes(q) ||
        adr.context.toLowerCase().includes(q)
      );
    });
  }, [allAdrs, adrStatusFilter, q]);

  if (zenMode) return null;

  const isDark = theme === 'dark';
  const railClass = isDark
    ? 'bg-[#0D131F]/95 border-[#1F2937] text-slate-400'
    : 'bg-slate-100/95 border-slate-200 text-slate-500';
  const panelClass = isDark
    ? 'bg-[#111827]/95 border-[#1F2937] text-slate-200 shadow-2xl shadow-black/45'
    : 'bg-white/95 border-slate-200 text-slate-800 shadow-xl shadow-slate-900/10';
  const borderClass = isDark ? 'border-[#1F2937]' : 'border-slate-200';
  const mutedText = isDark ? 'text-slate-400' : 'text-slate-500';
  const inputClass = isDark
    ? 'border-[#1F2937] bg-[#0B0F17] text-slate-100 placeholder:text-slate-500 focus:border-sky-500'
    : 'border-slate-300 bg-slate-50 text-slate-900 placeholder:text-slate-400 focus:border-sky-500';

  const navItems: Array<{
    id: LeftNavTab;
    label: string;
    icon: React.ReactNode;
    dot?: boolean;
  }> = [
    { id: 'views', label: '视图树 (Views)', icon: <Layers className="h-4 w-4" /> },
    { id: 'palette', label: '实体模型组件库 (拖入画布)', icon: <Shapes className="h-4 w-4" /> },
    { id: 'entities', label: '已有模型实体 (Entities)', icon: <Boxes className="h-4 w-4" /> },
    { id: 'flows', label: '业务链路 (Flows)', icon: <Route className="h-4 w-4" /> },
    {
      id: 'adrs',
      label: '架构决策 (ADRs)',
      icon: <Scale className="h-4 w-4" />,
      dot: hasProposedAdr,
    },
  ];

  const handleSaveAdr = (): void => {
    const decidersList = adrDeciders
      .split(/[,，]/)
      .map((s) => s.trim())
      .filter((s) => s !== '');
    const payload: ArchitectureDecisionRecord = {
      id: adrId.trim(),
      title: adrTitle.trim(),
      status: adrStatus,
      date: adrDate.trim() || new Date().toISOString().slice(0, 10),
      context: adrContext.trim(),
      decision: adrDecision.trim(),
    };
    if (decidersList.length > 0) payload.deciders = decidersList;
    if (adrConsequences.trim() !== '') payload.consequences = adrConsequences.trim();
    if (adrEntityIds.length > 0) payload.entityIds = adrEntityIds;

    const res = upsertAdr(payload);
    if (!res.ok) {
      setAdrError(res.error ?? '保存失败');
      return;
    }
    setAdrError(null);
    openAdrEditor(null);
    setActiveAdrHighlight(payload.id);
  };

  const activeRuleProfile =
    activeView !== undefined ? getViewRuleProfile(workspace.model, activeView) : null;
  const paletteHeaderTitle =
    sequencePreviewMode || activeRuleProfile?.contextKind === 'flow_sequence'
      ? '时序图组件'
      : activeRuleProfile?.contextKind === 'service_l3'
        ? `服务内部模块 (${SERVICE_COMPONENT_PRESETS.length + 1})`
        : activeRuleProfile?.contextKind === 'er_schema'
          ? `ER 关系表原语 (${ER_TABLE_PRESETS.length})`
          : activeRuleProfile?.contextKind === 'cache_schema'
            ? `Cache 键空间原语 (${CACHE_KEY_PRESETS.length})`
            : activeRuleProfile?.contextKind === 'event_schema'
              ? `Event 契约原语 (${EVENT_SCHEMA_PRESETS.length})`
              : activeRuleProfile?.contextKind === 'data_lineage'
                ? `跨存储数据原语 (${ER_TABLE_PRESETS.length + CACHE_KEY_PRESETS.length + EVENT_SCHEMA_PRESETS.length})`
                : `系统架构实体 (${activeRuleProfile?.allowedEntityKinds.length ?? PALETTE_TEMPLATES.length})`;

  const panelBottomPx = drawerOpen ? drawerHeight + 28 : 28;
  const tabHeaderLabel: Record<LeftNavTab, string> = {
    views: `视图 (${Object.keys(workspace.views).length})`,
    palette: paletteHeaderTitle,
    entities: `实体 (${Object.keys(workspace.model.entities).length})`,
    flows: `链路 (${Object.keys(workspace.model.flows).length})`,
    adrs: `决策 ADR (${allAdrs.length})`,
  };

  return (
    <>
      {/* 左侧一列常驻极窄图标导航栏（44px Activity Rail） */}
      <nav
        data-testid="left-nav-rail"
        aria-label="主导航栏"
        className={`fixed bottom-[28px] left-0 top-0 z-[35] flex w-[44px] flex-col items-center justify-between border-r py-2 select-none backdrop-blur-md ${railClass}`}
      >
        <div className="flex w-full flex-col items-center gap-1">
          <button
            type="button"
            onClick={goHome}
            className={`flex h-8 w-8 items-center justify-center rounded-lg transition ${
              isDark
                ? 'hover:bg-slate-800 hover:text-slate-100'
                : 'hover:bg-slate-200 hover:text-slate-900'
            }`}
            title="返回项目主页 (Projects Hub)"
          >
            <Home className="h-4 w-4" />
          </button>

          <div className={`my-1 h-px w-5 ${isDark ? 'bg-slate-800' : 'bg-slate-300'}`} />

          {navItems.map((item) => {
            const active = leftNavOpen && leftNavTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                data-testid={`left-nav-btn-${item.id}`}
                onClick={() => selectLeftNavTab(item.id)}
                className={`relative flex h-9 w-full items-center justify-center transition ${
                  active
                    ? 'text-sky-400'
                    : isDark
                      ? 'hover:bg-slate-800/70 hover:text-slate-100'
                      : 'hover:bg-slate-200/80 hover:text-slate-900'
                }`}
                title={item.label}
              >
                {active && (
                  <span className="absolute left-0 top-1.5 bottom-1.5 w-[2.5px] rounded-r bg-sky-400" />
                )}
                {item.icon}
                {item.dot === true && (
                  <span className="absolute right-2.5 top-2 h-1.5 w-1.5 rounded-full bg-amber-400" />
                )}
              </button>
            );
          })}
        </div>

        <div className="flex w-full flex-col items-center gap-1">
          <button
            type="button"
            onClick={openMcpConfig}
            className={`flex h-8 w-8 items-center justify-center rounded-lg transition ${
              isDark
                ? 'hover:bg-slate-800 hover:text-slate-100'
                : 'hover:bg-slate-200 hover:text-slate-900'
            }`}
            title="本地 MCP Server 配置"
          >
            <Cpu className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => openSettings('appearance')}
            className={`flex h-8 w-8 items-center justify-center rounded-lg transition ${
              isDark
                ? 'hover:bg-slate-800 hover:text-slate-100'
                : 'hover:bg-slate-200 hover:text-slate-900'
            }`}
            title="设置中心"
          >
            <Settings className="h-4 w-4" />
          </button>
          <div className={`my-0.5 h-px w-5 ${isDark ? 'bg-slate-800' : 'bg-slate-300'}`} />
          <button
            type="button"
            data-testid="left-nav-toggle"
            onClick={toggleLeftNav}
            className={`flex h-8 w-8 items-center justify-center rounded-lg transition ${
              leftNavOpen
                ? 'bg-sky-500/15 text-sky-400'
                : isDark
                  ? 'hover:bg-slate-800 hover:text-slate-100'
                  : 'hover:bg-slate-200 hover:text-slate-900'
            }`}
            title={leftNavOpen ? '收起导航面板 ([)' : '展开导航面板 ([)'}
          >
            {leftNavOpen ? (
              <PanelLeftClose className="h-4 w-4" />
            ) : (
              <PanelLeftOpen className="h-4 w-4" />
            )}
          </button>
        </div>
      </nav>

      {/* 默认收起、点击展开的 260px 毛玻璃悬浮面板（绝不挤压画布 flex 坐标） */}
      {leftNavOpen && (
        <aside
          data-testid="left-nav-panel"
          style={{ bottom: `${panelBottomPx}px` }}
          className={`fixed left-[44px] top-0 z-[34] flex w-[264px] flex-col border-r backdrop-blur-xl ${panelClass}`}
        >
          {/* 面板顶栏 */}
          <div className={`flex h-11 shrink-0 items-center justify-between border-b px-3 ${borderClass}`}>
            <div className="flex min-w-0 items-center gap-2">
              <span className="truncate font-sans text-[12.5px] font-semibold tracking-tight">
                {tabHeaderLabel[leftNavTab]}
              </span>
              {leftNavTab === 'palette' && (
                <span
                  className={`shrink-0 rounded px-1.5 py-0.5 font-mono text-[9.5px] font-medium ${
                    isDark
                      ? 'bg-violet-500/20 text-violet-300'
                      : 'bg-violet-100 text-violet-700'
                  }`}
                >
                  拖放
                </span>
              )}
            </div>
            <div className="flex items-center gap-1">
              {leftNavTab === 'entities' && (
                <button
                  type="button"
                  onClick={() => {
                    const vp = useWorkspaceStore.getState().viewports[activeViewId] ?? {
                      x: 100,
                      y: 80,
                      zoom: 1,
                    };
                    const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
                    const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
                    const wx = (vw / 2 - vp.x) / vp.zoom - 110;
                    const wy = (vh / 2 - vp.y) / vp.zoom - 45;
                    const quickKind: EntityKind =
                      activeRuleProfile?.contextKind === 'cache_schema'
                        ? 'cache_key'
                        : activeRuleProfile?.contextKind === 'event_schema'
                          ? 'event_schema'
                          : activeRuleProfile?.contextKind === 'er_schema' ||
                              activeRuleProfile?.contextKind === 'data_lineage'
                            ? 'table'
                            : activeRuleProfile?.contextKind === 'service_l3'
                              ? 'component'
                              : 'service';
                    createEntityAtPosition(quickKind, wx, wy);
                  }}
                  className="inline-flex items-center gap-1 rounded border border-sky-500/40 bg-sky-500/15 px-1.5 py-0.5 font-mono text-[10px] text-sky-400 hover:bg-sky-500/25"
                  title="在画布中心快速新建实体（也可按 N 选择类型）"
                >
                  <Plus className="h-3 w-3" />
                  <span>新建</span>
                </button>
              )}
              {leftNavTab === 'adrs' && editingAdrId === null && (
                <button
                  type="button"
                  onClick={() => openAdrEditor('__new__')}
                  className="inline-flex items-center gap-1 rounded border border-sky-500/40 bg-sky-500/15 px-1.5 py-0.5 font-mono text-[10px] text-sky-400 hover:bg-sky-500/25"
                  title="新建架构决策记录 ADR"
                >
                  <Plus className="h-3 w-3" />
                  <span>新建</span>
                </button>
              )}
              <button
                type="button"
                onClick={closeLeftNav}
                className="rounded p-1 opacity-60 hover:bg-slate-500/20 hover:opacity-100"
                title="收起面板 ([)"
              >
                <ChevronsLeft className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          {/* 实时过滤输入（ADR 编辑态隐藏） */}
          {!(leftNavTab === 'adrs' && editingAdrId !== null) && (
            <div className={`border-b px-2.5 py-2 ${borderClass}`}>
              <div className="relative flex items-center">
                <Search className={`pointer-events-none absolute left-2.5 h-3.5 w-3.5 ${mutedText}`} />
                <input
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder={leftNavTab === 'palette' ? '筛选实体原语…' : '快速过滤名称 / ID…'}
                  className={`w-full rounded-lg border py-1.5 pl-8 pr-6 text-[11.5px] outline-none ${inputClass}`}
                />
                {query !== '' && (
                  <button
                    type="button"
                    onClick={() => setQuery('')}
                    className="absolute right-1.5 rounded p-0.5 opacity-60 hover:opacity-100"
                  >
                    <X className="h-3 w-3" />
                  </button>
                )}
              </div>
            </div>
          )}

          {/* 主列表 / 编辑器内容区 */}
          <div className="min-h-0 flex-1 overflow-y-auto p-2 text-xs">
            {/* 1. 视图树（按「架构 / 数据 / 时序」三大核心维度清晰分区，架构严格按 L1 -> L2 -> L3 语义三级缩进） */}
            {leftNavTab === 'views' && (() => {
              const archRows: ViewTreeRow[] = archViewRows.map((r) => ({
                view: r.view,
                depth: r.depth,
              }));
              const dataRows = viewRows.filter((r) => r.view.kind === 'er');
              const seqRows = viewRows.filter((r) => r.view.kind === 'flow');
              const firstFlow = Object.values(workspace.model.flows)[0];

              const renderViewRow = (
                { view, depth }: ViewTreeRow,
                preserveIndent: boolean,
              ) => {
                const active = view.id === activeViewId;
                const archLevel =
                  view.kind === 'architecture'
                    ? resolveArchitectureViewLevel(workspace.model, view)
                    : null;
                const isL2 = archLevel === 'l2';
                const isL3 = archLevel === 'l3';
                const isData = view.kind === 'er';
                const dataKind: DataModelKind | null = isData
                  ? resolveDataModelKind(workspace.model, view)
                  : null;
                const isSeq = view.kind === 'flow';

                const boundFlow = isSeq
                  ? (view.defaultFlowId !== undefined
                      ? workspace.model.flows[view.defaultFlowId]
                      : undefined) ?? firstFlow
                  : undefined;

                const nodeCount = Object.keys(view.nodes).length;
                const badgeLabel = isSeq
                  ? `SEQ · ${boundFlow?.steps.length ?? 0}步`
                  : dataKind === 'cache'
                    ? `CACHE · ${nodeCount}键`
                    : dataKind === 'event'
                      ? `EVENT · ${nodeCount}契约`
                      : dataKind === 'lineage'
                        ? `LINEAGE · ${nodeCount}`
                        : isData
                          ? `ER · ${nodeCount}表`
                          : isL3
                            ? `L3 · ${nodeCount}`
                            : isL2
                              ? `L2 · ${nodeCount}`
                              : `L1 · ${nodeCount}`;

                // 树行展示名自动去除与右侧 L2/L3 徽章重复的旧后缀，释放 264px 面板有效可读宽度
                const displayName = isL3
                  ? view.name.replace(/\s*·\s*L3\s*内部组件$/, '')
                  : isL2
                    ? view.name.replace(/\s*·\s*(?:L2\s*域架构|内部架构)$/, '')
                    : view.name;

                const badgeTone = isSeq
                  ? isDark
                    ? 'bg-violet-500/18 text-violet-300'
                    : 'bg-violet-100 text-violet-700'
                  : dataKind === 'cache'
                    ? isDark
                      ? 'bg-rose-500/18 text-rose-300'
                      : 'bg-rose-100 text-rose-700'
                    : dataKind === 'event'
                      ? isDark
                        ? 'bg-emerald-500/18 text-emerald-300'
                        : 'bg-emerald-100 text-emerald-700'
                      : dataKind === 'lineage'
                        ? isDark
                          ? 'bg-teal-500/18 text-teal-300'
                          : 'bg-teal-100 text-teal-700'
                        : isData
                          ? isDark
                            ? 'bg-orange-500/18 text-orange-300'
                            : 'bg-orange-100 text-orange-700'
                          : isL3
                            ? isDark
                              ? 'bg-indigo-500/18 text-indigo-300'
                              : 'bg-indigo-100 text-indigo-700'
                            : isL2
                              ? isDark
                                ? 'bg-purple-500/18 text-purple-300'
                                : 'bg-purple-100 text-purple-700'
                              : isDark
                                ? 'bg-sky-500/15 text-sky-300'
                                : 'bg-sky-100/90 text-sky-700';

                const rowIcon = isSeq ? (
                  <GitCommitHorizontal className="h-3.5 w-3.5 shrink-0 text-violet-400" />
                ) : dataKind === 'cache' ? (
                  <KeyRound className="h-3.5 w-3.5 shrink-0 text-rose-400" />
                ) : dataKind === 'event' ? (
                  <Send className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                ) : dataKind === 'lineage' ? (
                  <GitMerge className="h-3.5 w-3.5 shrink-0 text-teal-400" />
                ) : isData ? (
                  <Table2 className="h-3.5 w-3.5 shrink-0 text-orange-400" />
                ) : isL3 ? (
                  <Box className="h-3.5 w-3.5 shrink-0 text-indigo-400" />
                ) : isL2 ? (
                  <LayoutGrid className="h-3.5 w-3.5 shrink-0 text-purple-400" />
                ) : (
                  <Layers className="h-3.5 w-3.5 shrink-0 text-sky-400" />
                );

                return (
                  <div
                    key={view.id}
                    data-testid={`view-tree-row-${view.id}`}
                    style={{ paddingLeft: `${preserveIndent ? depth * 14 + 4 : 4}px` }}
                    className={`group flex items-center justify-between rounded-lg pr-1 transition ${
                      active
                        ? 'bg-sky-500/15 text-sky-400'
                        : isDark
                          ? 'hover:bg-slate-800/70'
                          : 'hover:bg-slate-100'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => setActiveView(view.id)}
                      className="flex min-w-0 flex-1 items-center gap-1.5 py-1.5 pl-1.5 text-left"
                    >
                      {preserveIndent && depth > 0 && (
                        <span className="font-mono text-[10px] opacity-40">↳</span>
                      )}
                      {rowIcon}
                      <span className="truncate text-[11.5px] font-medium" title={view.name}>
                        {displayName}
                      </span>
                    </button>
                    <div className="flex shrink-0 items-center gap-1">
                      <span
                        className={`rounded px-1.5 py-0.5 font-mono text-[9px] font-medium ${badgeTone}`}
                      >
                        {badgeLabel}
                      </span>
                      {Object.keys(workspace.views).length > 1 && (
                        <button
                          type="button"
                          onClick={() => deleteView(view.id)}
                          className="rounded p-1 opacity-0 transition group-hover:opacity-60 hover:!bg-rose-500/15 hover:!text-rose-400 hover:!opacity-100"
                          title={`删除视图 ${view.name}`}
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      )}
                    </div>
                  </div>
                );
              };

              return (
                <div className="space-y-3">
                  {/* 分组 1：架构视图（L1 系统架构 -> L2 域 -> L3 服务内部组件下钻树） */}
                  {archRows.length > 0 && (
                    <div className="space-y-1">
                      <div className={`px-1 font-mono text-[10px] uppercase tracking-wider ${mutedText}`}>
                        架构 ({archRows.length})
                      </div>
                      <div className="space-y-0.5">
                        {archRows.map((row) => renderViewRow(row, true))}
                      </div>
                    </div>
                  )}

                  {/* 分组 2：数据视图（ER Schema 数据模型） */}
                  {dataRows.length > 0 && (
                    <div className="space-y-1">
                      <div className={`px-1 font-mono text-[10px] uppercase tracking-wider ${mutedText}`}>
                        数据 ({dataRows.length})
                      </div>
                      <div className="space-y-0.5">
                        {dataRows.map((row) => renderViewRow(row, false))}
                      </div>
                    </div>
                  )}

                  {/* 分组 3：时序视图（Sequence 交互时序） */}
                  {seqRows.length > 0 && (
                    <div className="space-y-1">
                      <div className={`px-1 font-mono text-[10px] uppercase tracking-wider ${mutedText}`}>
                        时序 ({seqRows.length})
                      </div>
                      <div className="space-y-0.5">
                        {seqRows.map((row) => renderViewRow(row, false))}
                      </div>
                    </div>
                  )}

                  {/* 内联新建视图 */}
                  {(() => {
                    const domainEntities = Object.values(workspace.model.entities)
                      .filter((e) => e.kind === 'domain')
                      .sort((a, b) => a.name.localeCompare(b.name));
                    const effectiveL2DomainId =
                      newL2DomainId !== '' && workspace.model.entities[newL2DomainId]?.kind === 'domain'
                        ? newL2DomainId
                        : (domainEntities[0]?.id ?? '');
                    return (
                      <div className={`space-y-1.5 border-t pt-2.5 ${borderClass}`}>
                        <div className={`font-mono text-[10px] uppercase tracking-wider ${mutedText}`}>
                          新建视图
                        </div>
                        <input
                          type="text"
                          value={newViewName}
                          onChange={(e) => setNewViewName(e.target.value)}
                          placeholder={
                            newViewTemplate === 'arch_l2'
                              ? '视图名称（可留空自动命名）…'
                              : '视图名称…'
                          }
                          className={`w-full rounded border px-2 py-1 text-[11px] outline-none ${inputClass}`}
                        />
                        {newViewTemplate === 'arch_l2' && domainEntities.length > 0 && (
                          <select
                            data-testid="left-nav-new-l2-domain"
                            value={effectiveL2DomainId}
                            onChange={(e) => setNewL2DomainId(e.target.value)}
                            className={`w-full rounded border px-1.5 py-1 font-mono text-[10.5px] outline-none ${inputClass}`}
                          >
                            {domainEntities.map((dom) => (
                              <option key={dom.id} value={dom.id}>
                                所属业务域：{dom.name}
                              </option>
                            ))}
                          </select>
                        )}
                        <div className="flex items-center gap-1">
                          <select
                            data-testid="left-nav-new-view-template"
                            value={newViewTemplate}
                            onChange={(e) => {
                              const v = e.target.value as NewViewTemplateId;
                              setNewViewTemplate(v);
                            }}
                            className={`min-w-0 flex-1 rounded border px-1.5 py-1 font-mono text-[10.5px] outline-none ${inputClass}`}
                          >
                            <option value="architecture">L1 / 专题架构图 (Arch)</option>
                            <option value="arch_l2">L2 域架构视图 (Domain)</option>
                            <option value="er_relational">ER 关系表模型</option>
                            <option value="er_cache">Cache Key-Space 模型</option>
                            <option value="er_event">Event Topic 契约模型</option>
                            <option value="er_lineage">Data Lineage 跨存储数据流</option>
                            <option value="flow">Sequence 时序图</option>
                          </select>
                          <button
                            type="button"
                            data-testid="left-nav-new-view-submit"
                            onClick={() => {
                              const trimmedName = newViewName.trim();
                              if (newViewTemplate === 'arch_l2') {
                                const domEnt =
                                  effectiveL2DomainId !== ''
                                    ? workspace.model.entities[effectiveL2DomainId]
                                    : undefined;
                                const resolvedName =
                                  trimmedName !== ''
                                    ? trimmedName
                                    : domEnt !== undefined
                                      ? domEnt.name
                                      : 'L2 域架构';
                                const opts: {
                                  name: string;
                                  kind: ViewKind;
                                  rootEntityId?: string;
                                } = {
                                  name: resolvedName,
                                  kind: 'architecture',
                                };
                                if (domEnt !== undefined) {
                                  opts.rootEntityId = domEnt.id;
                                }
                                createView(opts);
                                setNewViewName('');
                                return;
                              }
                              if (trimmedName === '') return;
                              const opts: {
                                name: string;
                                kind: ViewKind;
                                dataModelKind?: DataModelKind;
                                defaultFlowId?: string;
                              } = {
                                name: trimmedName,
                                kind:
                                  newViewTemplate === 'architecture'
                                    ? 'architecture'
                                    : newViewTemplate === 'flow'
                                      ? 'flow'
                                      : 'er',
                              };
                              if (newViewTemplate === 'er_relational') {
                                opts.dataModelKind = 'relational';
                              } else if (newViewTemplate === 'er_cache') {
                                opts.dataModelKind = 'cache';
                              } else if (newViewTemplate === 'er_event') {
                                opts.dataModelKind = 'event';
                              } else if (newViewTemplate === 'er_lineage') {
                                opts.dataModelKind = 'lineage';
                              }
                              if (newViewTemplate === 'flow') {
                                const fallbackFlowId = activeFlowId ?? firstFlow?.id;
                                if (fallbackFlowId !== undefined) {
                                  opts.defaultFlowId = fallbackFlowId;
                                }
                              }
                              createView(opts);
                              setNewViewName('');
                            }}
                            className="inline-flex shrink-0 items-center gap-1 rounded border border-sky-500/40 bg-sky-500/15 px-2.5 py-1 font-mono text-[10.5px] text-sky-400 hover:bg-sky-500/25"
                          >
                            <Plus className="h-3 w-3" />
                            <span>创建</span>
                          </button>
                        </div>
                      </div>
                    );
                  })()}
                </div>
              );
            })()}

            {/* 1B. 视图专属实体原语库（严格遵循 View-Entity 规则约束：不同视图仅呈现允许建模的组件类型） */}
            {leftNavTab === 'palette' && (() => {
              const ruleProfile =
                activeView !== undefined
                  ? getViewRuleProfile(workspace.model, activeView)
                  : null;
              const isSequenceContext =
                sequencePreviewMode || ruleProfile?.contextKind === 'flow_sequence';
              const isServiceL3 = !isSequenceContext && ruleProfile?.contextKind === 'service_l3';
              const isErContext = !isSequenceContext && ruleProfile?.contextKind === 'er_schema';
              const isCacheContext = !isSequenceContext && ruleProfile?.contextKind === 'cache_schema';
              const isEventContext = !isSequenceContext && ruleProfile?.contextKind === 'event_schema';
              const isLineageContext = !isSequenceContext && ruleProfile?.contextKind === 'data_lineage';
              const isAnyDataContext =
                isErContext || isCacheContext || isEventContext || isLineageContext;
              const allowedSet = new Set<EntityKind>(
                isSequenceContext ? [] : (ruleProfile?.allowedEntityKinds ?? []),
              );

              const matchPreset = (p: ContextualPresetItem): boolean =>
                q === '' ||
                p.title.toLowerCase().includes(q) ||
                p.name.toLowerCase().includes(q) ||
                p.badge.toLowerCase().includes(q) ||
                p.keywords.toLowerCase().includes(q);

              const presetGroups: Array<{ label: string; items: ContextualPresetItem[] }> =
                isServiceL3
                  ? [
                      {
                        label: `服务内部模块 · ${ruleProfile?.rootEntityName ?? ''}`,
                        items: SERVICE_COMPONENT_PRESETS.filter(matchPreset),
                      },
                    ]
                  : isErContext
                    ? [
                        {
                          label: `ER 关系表原语${ruleProfile?.rootEntityName !== undefined ? ` · ${ruleProfile.rootEntityName}` : ''}`,
                          items: ER_TABLE_PRESETS.filter(matchPreset),
                        },
                      ]
                    : isCacheContext
                      ? [
                          {
                            label: `Cache 键空间原语${ruleProfile?.rootEntityName !== undefined ? ` · ${ruleProfile.rootEntityName}` : ''}`,
                            items: CACHE_KEY_PRESETS.filter(matchPreset),
                          },
                        ]
                      : isEventContext
                        ? [
                            {
                              label: `Event Topic 契约${ruleProfile?.rootEntityName !== undefined ? ` · ${ruleProfile.rootEntityName}` : ''}`,
                              items: EVENT_SCHEMA_PRESETS.filter(matchPreset),
                            },
                          ]
                        : isLineageContext
                          ? [
                              {
                                label: '关系表 (Table)',
                                items: ER_TABLE_PRESETS.filter(matchPreset),
                              },
                              {
                                label: '缓存键空间 (Cache Key)',
                                items: CACHE_KEY_PRESETS.filter(matchPreset),
                              },
                              {
                                label: '事件契约 (Event Schema)',
                                items: EVENT_SCHEMA_PRESETS.filter(matchPreset),
                              },
                            ]
                          : [];
              const hasContextPresets = presetGroups.some((g) => g.items.length > 0);

              // 严格按当前视图允许的实体类型过滤通用原语（数据视图已有专用预设，无需重复通用原语）
              const allowedGenericTemplates = isAnyDataContext
                ? []
                : PALETTE_TEMPLATES.filter((t) => allowedSet.has(t.kind));

              const filteredTemplates = allowedGenericTemplates.filter(
                (t) =>
                  q === '' ||
                  t.title.toLowerCase().includes(q) ||
                  t.badge.toLowerCase().includes(q) ||
                  t.keywords.toLowerCase().includes(q) ||
                  t.kind.toLowerCase().includes(q),
              );

              const getNextSpawnWorld = (): { wx: number; wy: number } => {
                const existingCount = Object.keys(activeView?.nodes ?? {}).length;
                if (isServiceL3) {
                  // 服务 L3 视图下，单击预设自动在服务边界容器内按 2 列整齐错位排布，避免节点重叠
                  const col = existingCount % 2;
                  const row = Math.floor(existingCount / 2);
                  return {
                    wx: 340 + col * 260,
                    wy: 180 + row * 120,
                  };
                }
                const vp = useWorkspaceStore.getState().viewports[activeViewId] ?? {
                  x: 100,
                  y: 80,
                  zoom: 1,
                };
                const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
                const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
                const offset = (existingCount % 5) * 32;
                return {
                  wx: (vw / 2 - vp.x) / vp.zoom - 110 + offset,
                  wy: (vh / 2 - vp.y) / vp.zoom - 45 + offset,
                };
              };

              const handleQuickClickCreate = (kind: EntityKind): void => {
                const { wx, wy } = getNextSpawnWorld();
                createEntityAtPosition(kind, wx, wy);
              };

              const buildPresetPayload = (preset: ContextualPresetItem): EntityCreationPreset => {
                const opts: EntityCreationPreset = { name: preset.name };
                if (preset.responsibility !== undefined) opts.responsibility = preset.responsibility;
                if (preset.tableKind !== undefined) opts.tableKind = preset.tableKind;
                if (preset.keyPattern !== undefined) opts.keyPattern = preset.keyPattern;
                if (preset.dataStructure !== undefined) opts.dataStructure = preset.dataStructure;
                if (preset.ttl !== undefined) opts.ttl = preset.ttl;
                if (preset.cachePattern !== undefined) opts.cachePattern = preset.cachePattern;
                if (preset.topicName !== undefined) opts.topicName = preset.topicName;
                if (preset.format !== undefined) opts.format = preset.format;
                if (preset.partitionKey !== undefined) opts.partitionKey = preset.partitionKey;
                if (preset.dlqTopic !== undefined) opts.dlqTopic = preset.dlqTopic;
                return opts;
              };

              const handlePresetCreate = (preset: ContextualPresetItem): void => {
                const { wx, wy } = getNextSpawnWorld();
                createEntityAtPosition(preset.kind, wx, wy, buildPresetPayload(preset));
              };

              return (
                <div className="space-y-2.5 py-0.5" data-testid="left-nav-palette">
                  {/* 当前视图规则上下文卡片 */}
                  {ruleProfile !== null && (
                    <div
                      data-testid="palette-view-rule-banner"
                      className={`rounded-xl border px-2.5 py-2 ${
                        isDark
                          ? 'border-sky-500/20 bg-sky-500/[0.06] text-slate-300'
                          : 'border-sky-200 bg-sky-50/70 text-slate-700'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-1">
                        <span className="font-mono text-[10px] font-semibold text-sky-400">
                          {isSequenceContext ? 'Sequence 时序图' : ruleProfile.badge}
                        </span>
                        <span className={`font-mono text-[9.5px] ${mutedText}`}>视图规则约束</span>
                      </div>
                      <p className={`mt-1 text-[10.5px] leading-relaxed ${mutedText}`}>
                        {isSequenceContext
                          ? '时序图生命线由业务链路步骤自动派生，不可手动拖放实体；请通过接口或业务链路编排。'
                          : ruleProfile.ruleSummary}
                      </p>
                    </div>
                  )}

                  {isSequenceContext ? (
                    <div className={`rounded-xl border border-dashed p-3 text-center ${borderClass}`}>
                      <div className={`text-[11px] ${mutedText}`}>
                        前往「业务链路」选择或编排接口时序步骤
                      </div>
                      <button
                        type="button"
                        onClick={() => selectLeftNavTab('flows')}
                        className="mt-2 inline-flex items-center gap-1 rounded-lg border border-sky-500/40 bg-sky-500/15 px-2.5 py-1 font-mono text-[10.5px] text-sky-400 hover:bg-sky-500/25"
                      >
                        <Route className="h-3 w-3" />
                        <span>切换至业务链路</span>
                      </button>
                    </div>
                  ) : (
                    <>
                      {hasContextPresets && (
                        <div className="space-y-2.5" data-testid="palette-contextual-section">
                          {presetGroups
                            .filter((g) => g.items.length > 0)
                            .map((group) => (
                              <div key={group.label} className="space-y-1.5">
                                <div className="flex items-center justify-between px-1">
                                  <span
                                    className={`font-mono text-[10px] font-semibold tracking-wider uppercase ${
                                      isDark ? 'text-sky-400' : 'text-sky-600'
                                    }`}
                                  >
                                    {group.label}
                                  </span>
                                </div>
                                {group.items.map((preset) => {
                                  const tone = isDark ? preset.toneDark : preset.toneLight;
                                  return (
                                    <div
                                      key={preset.id}
                                      data-testid={`palette-preset-${preset.id}`}
                                      draggable
                                      onDragStart={(e) => {
                                        const payload = {
                                          kind: preset.kind,
                                          ...buildPresetPayload(preset),
                                        };
                                        e.dataTransfer.setData(
                                          DND_COMPONENT_PRESET_MIME,
                                          JSON.stringify(payload),
                                        );
                                        e.dataTransfer.setData('text/plain', preset.name);
                                        e.dataTransfer.effectAllowed = 'copy';
                                      }}
                                      onClick={() => handlePresetCreate(preset)}
                                      className={`group flex cursor-grab items-center justify-between gap-2 rounded-xl border px-2 py-2 transition active:cursor-grabbing ${
                                        isDark
                                          ? 'border-sky-500/20 bg-sky-500/[0.06] hover:border-sky-400/45 hover:bg-sky-500/[0.12]'
                                          : 'border-sky-200/90 bg-sky-50/55 hover:border-sky-300 hover:bg-white hover:shadow-sm'
                                      }`}
                                      title={`拖拽「${preset.title}」到画布，或单击创建（自动归属当前上下文）`}
                                    >
                                      <div className="flex min-w-0 items-center gap-2">
                                        <GripVertical className="h-3.5 w-3.5 shrink-0 opacity-30 transition group-hover:opacity-75" />
                                        <span
                                          className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border ${tone.iconBg} ${tone.iconBorder} ${tone.iconText}`}
                                        >
                                          {renderKindIcon(preset.kind)}
                                        </span>
                                        <span className="truncate text-[12px] font-medium">
                                          {preset.title}
                                        </span>
                                      </div>
                                      <span
                                        className={`shrink-0 rounded-md px-1.5 py-0.5 font-mono text-[10px] font-medium ${tone.badgeBg} ${tone.badgeText}`}
                                      >
                                        {preset.badge}
                                      </span>
                                    </div>
                                  );
                                })}
                              </div>
                            ))}
                        </div>
                      )}

                      {filteredTemplates.length > 0 && (
                        <div className="space-y-1.5">
                          {hasContextPresets && (
                            <div className={`border-t pt-1.5 ${borderClass}`}>
                              <span className={`px-1 font-mono text-[10px] uppercase tracking-wider ${mutedText}`}>
                                通用允许实体
                              </span>
                            </div>
                          )}
                          {filteredTemplates.map((tpl) => {
                            const tone = isDark ? tpl.toneDark : tpl.toneLight;
                            return (
                              <div
                                key={tpl.kind}
                                data-testid={`palette-item-${tpl.kind}`}
                                draggable
                                onDragStart={(e) => {
                                  e.dataTransfer.setData(DND_ENTITY_KIND_MIME, tpl.kind);
                                  e.dataTransfer.setData('text/plain', tpl.kind);
                                  e.dataTransfer.effectAllowed = 'copy';
                                }}
                                onClick={() => handleQuickClickCreate(tpl.kind)}
                                className={`group flex cursor-grab items-center justify-between gap-2 rounded-xl border px-2 py-2 transition active:cursor-grabbing ${
                                  isDark
                                    ? 'border-white/[0.05] bg-white/[0.025] hover:border-white/[0.14] hover:bg-white/[0.06]'
                                    : 'border-slate-200/80 bg-slate-50/75 hover:border-slate-300 hover:bg-white hover:shadow-sm'
                                }`}
                                title={`拖拽「${tpl.title}」到画布任意位置，或单击在视口中心创建`}
                              >
                                <div className="flex min-w-0 items-center gap-2">
                                  <GripVertical className="h-3.5 w-3.5 shrink-0 opacity-25 transition group-hover:opacity-70" />
                                  <span
                                    className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border ${tone.iconBg} ${tone.iconBorder} ${tone.iconText}`}
                                  >
                                    {renderKindIcon(tpl.kind)}
                                  </span>
                                  <span className="truncate text-[12px] font-medium">
                                    {tpl.title}
                                  </span>
                                </div>
                                <span
                                  className={`shrink-0 rounded-md px-1.5 py-0.5 font-mono text-[10px] font-medium ${tone.badgeBg} ${tone.badgeText}`}
                                >
                                  {tpl.badge}
                                </span>
                              </div>
                            );
                          })}
                        </div>
                      )}

                      {filteredTemplates.length === 0 && !hasContextPresets && (
                        <div className={`py-6 text-center text-[11px] ${mutedText}`}>
                          未找到当前视图允许的实体原语
                        </div>
                      )}
                    </>
                  )}
                </div>
              );
            })()}

            {/* 2. 全模型实体池（支持一键放入/移出当前视图，并可直接拖入画布） */}
            {leftNavTab === 'entities' && (
              <div className="space-y-2">
                <div className={`flex items-center justify-between text-[10px] ${mutedText}`}>
                  <span>视图内 {Object.keys(activeView?.nodes ?? {}).length} / 模型 {Object.keys(workspace.model.entities).length}</span>
                  <div className={`inline-flex rounded border p-0.5 font-mono ${borderClass}`}>
                    <button
                      type="button"
                      onClick={() => setEntityDisplayMode('kind')}
                      className={`rounded px-1.5 py-0.5 ${
                        entityDisplayMode === 'kind' ? 'bg-sky-500/20 text-sky-400' : ''
                      }`}
                    >
                      类型
                    </button>
                    <button
                      type="button"
                      onClick={() => setEntityDisplayMode('tree')}
                      className={`rounded px-1.5 py-0.5 ${
                        entityDisplayMode === 'tree' ? 'bg-sky-500/20 text-sky-400' : ''
                      }`}
                    >
                      层级
                    </button>
                  </div>
                </div>

                {entityDisplayMode === 'kind' ? (
                  <div className="space-y-2.5">
                    {groupedEntities.map(([kind, ents]) => (
                      <div key={kind}>
                        <div className={`mb-1 flex items-center gap-1.5 px-1 font-mono text-[10px] uppercase tracking-wider ${mutedText}`}>
                          <span
                            className="h-2 w-2 rounded-full"
                            style={{ backgroundColor: ENTITY_ACCENT_COLORS[kind] }}
                          />
                          <span>{ENTITY_KIND_LABELS[kind]}</span>
                          <span className="opacity-60">({ents.length})</span>
                        </div>
                        <div className="space-y-0.5">
                          {ents.map((ent) => {
                            const inView = activeView?.nodes[ent.id] !== undefined;
                            const isSel = selectedEntityId === ent.id;
                            const placement =
                              activeView !== undefined
                                ? canPlaceEntityInView(workspace.model, activeView, ent.kind, ent)
                                : { allowed: false, reason: '未选择有效视图' };
                            const canPlace = inView || placement.allowed;
                            return (
                              <div
                                key={ent.id}
                                draggable={canPlace}
                                onDragStart={(e) => {
                                  if (!canPlace) {
                                    e.preventDefault();
                                    return;
                                  }
                                  e.dataTransfer.setData(DND_EXISTING_ENTITY_MIME, ent.id);
                                  e.dataTransfer.setData('text/plain', ent.id);
                                  e.dataTransfer.effectAllowed = 'copyMove';
                                }}
                                className={`group flex items-center justify-between rounded-md px-1.5 py-1 transition ${
                                  canPlace ? 'cursor-grab active:cursor-grabbing' : 'cursor-not-allowed opacity-50'
                                } ${
                                  isSel
                                    ? 'bg-sky-500/15 text-sky-400'
                                    : isDark
                                      ? 'hover:bg-slate-800/70'
                                      : 'hover:bg-slate-100'
                                }`}
                              >
                                <button
                                  type="button"
                                  onClick={() => {
                                    if (inView) focusEntityInWorkspace(ent.id, false);
                                    else if (placement.allowed) addEntityToActiveView(ent.id);
                                    else focusEntityInWorkspace(ent.id, false);
                                  }}
                                  className={`flex min-w-0 flex-1 items-center gap-1.5 text-left ${
                                    inView ? '' : 'opacity-65'
                                  }`}
                                  title={
                                    inView
                                      ? `点击聚焦 ${ent.name} (${ent.id})`
                                      : placement.allowed
                                        ? `未在当前视图显示，点击放入画布 (${ent.id})`
                                        : `${placement.reason ?? '受当前视图规则限制'}（点击将跳转至对应视图）`
                                  }
                                >
                                  <span
                                    className="h-3 w-[3px] shrink-0 rounded-full"
                                    style={{ backgroundColor: ENTITY_ACCENT_COLORS[ent.kind] }}
                                  />
                                  <span className="truncate text-[11.5px]">{ent.name}</span>
                                </button>
                                <div className="flex shrink-0 items-center gap-0.5">
                                  {inView ? (
                                    <button
                                      type="button"
                                      onClick={() => removeEntityFromActiveView(ent.id)}
                                      className="rounded p-1 opacity-0 transition group-hover:opacity-65 hover:!bg-amber-500/15 hover:!text-amber-400 hover:!opacity-100"
                                      title="仅从当前视图隐藏（不删除模型实体）"
                                    >
                                      <EyeOff className="h-3 w-3" />
                                    </button>
                                  ) : placement.allowed ? (
                                    <button
                                      type="button"
                                      onClick={() => addEntityToActiveView(ent.id)}
                                      className="inline-flex items-center gap-0.5 rounded border border-sky-500/40 bg-sky-500/15 px-1.5 py-0.5 font-mono text-[9.5px] text-sky-400 hover:bg-sky-500/25"
                                      title="放入当前画布视图（仅脏标当前 .view.yaml）"
                                    >
                                      <Plus className="h-2.5 w-2.5" />
                                      <span>放入</span>
                                    </button>
                                  ) : (
                                    <span
                                      className={`inline-flex items-center gap-0.5 rounded px-1 py-0.5 font-mono text-[9px] ${mutedText}`}
                                      title={placement.reason}
                                    >
                                      <Lock className="h-2.5 w-2.5" />
                                    </span>
                                  )}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="space-y-0.5">
                    {entityTreeRows.map(({ entity: ent, depth }) => {
                      const inView = activeView?.nodes[ent.id] !== undefined;
                      const isSel = selectedEntityId === ent.id;
                      const placement =
                        activeView !== undefined
                          ? canPlaceEntityInView(workspace.model, activeView, ent.kind, ent)
                          : { allowed: false, reason: '未选择有效视图' };
                      const canPlace = inView || placement.allowed;
                      return (
                        <div
                          key={ent.id}
                          draggable={canPlace}
                          onDragStart={(e) => {
                            if (!canPlace) {
                              e.preventDefault();
                              return;
                            }
                            e.dataTransfer.setData(DND_EXISTING_ENTITY_MIME, ent.id);
                            e.dataTransfer.setData('text/plain', ent.id);
                            e.dataTransfer.effectAllowed = 'copyMove';
                          }}
                          style={{ paddingLeft: `${depth * 12 + 4}px` }}
                          className={`group flex items-center justify-between rounded-md py-1 pr-1 transition ${
                            canPlace ? 'cursor-grab active:cursor-grabbing' : 'cursor-not-allowed opacity-50'
                          } ${
                            isSel
                              ? 'bg-sky-500/15 text-sky-400'
                              : isDark
                                ? 'hover:bg-slate-800/70'
                                : 'hover:bg-slate-100'
                          }`}
                        >
                          <button
                            type="button"
                            onClick={() => {
                              if (inView) focusEntityInWorkspace(ent.id, false);
                              else if (placement.allowed) addEntityToActiveView(ent.id);
                              else focusEntityInWorkspace(ent.id, false);
                            }}
                            className={`flex min-w-0 flex-1 items-center gap-1.5 text-left ${
                              inView ? '' : 'opacity-65'
                            }`}
                            title={
                              inView
                                ? `点击聚焦 ${ent.name}`
                                : placement.allowed
                                  ? `点击放入当前画布`
                                  : `${placement.reason ?? '受当前视图规则限制'}（点击将跳转至对应视图）`
                            }
                          >
                            <span
                              className="h-3 w-[3px] shrink-0 rounded-full"
                              style={{ backgroundColor: ENTITY_ACCENT_COLORS[ent.kind] }}
                            />
                            <span className="truncate text-[11.5px]">{ent.name}</span>
                          </button>
                          {inView ? (
                            <Eye className="h-3 w-3 shrink-0 text-emerald-400/60" />
                          ) : placement.allowed ? (
                            <button
                              type="button"
                              onClick={() => addEntityToActiveView(ent.id)}
                              className="rounded border border-sky-500/40 bg-sky-500/15 px-1 py-0.5 font-mono text-[9.5px] text-sky-400 hover:bg-sky-500/25"
                            >
                              +放入
                            </button>
                          ) : (
                            <span
                              className={`inline-flex items-center px-1 ${mutedText}`}
                              title={placement.reason}
                            >
                              <Lock className="h-2.5 w-2.5" />
                            </span>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {/* 3. 业务链路与接口时序列表（支持「按服务/接口」与「按业务场景」双维度分组） */}
            {leftNavTab === 'flows' && (() => {
              const displayedGroups: Array<[string, Array<(typeof workspace.model.flows)[string]>]> =
                flowGroupMode === 'category'
                  ? flowGroups
                  : (() => {
                      const map = new Map<string, Array<(typeof workspace.model.flows)[string]>>();
                      const allMatching = flowGroups.flatMap(([, list]) => list);
                      for (const fl of allMatching) {
                        const groupLabel =
                          fl.entryPoint !== undefined
                            ? (workspace.model.entities[fl.entryPoint.entityId]?.name ??
                                fl.entryPoint.entityId)
                            : '跨服务全局场景链路';
                        const list = map.get(groupLabel) ?? [];
                        list.push(fl);
                        map.set(groupLabel, list);
                      }
                      return Array.from(map.entries()).sort(([a], [b]) => {
                        if (a === '跨服务全局场景链路') return 1;
                        if (b === '跨服务全局场景链路') return -1;
                        return a.localeCompare(b);
                      });
                    })();

              return (
              <div className="space-y-3">
                <div className={`flex items-center justify-between text-[10px] ${mutedText}`}>
                  <span>共 {Object.keys(workspace.model.flows).length} 条链路/时序</span>
                  <div className={`inline-flex rounded border p-0.5 font-mono ${borderClass}`}>
                    <button
                      type="button"
                      data-testid="flows-group-endpoint-btn"
                      onClick={() => setFlowGroupMode('endpoint')}
                      className={`rounded px-1.5 py-0.5 ${
                        flowGroupMode === 'endpoint' ? 'bg-sky-500/20 text-sky-400' : ''
                      }`}
                    >
                      按服务/接口
                    </button>
                    <button
                      type="button"
                      data-testid="flows-group-category-btn"
                      onClick={() => setFlowGroupMode('category')}
                      className={`rounded px-1.5 py-0.5 ${
                        flowGroupMode === 'category' ? 'bg-sky-500/20 text-sky-400' : ''
                      }`}
                    >
                      按场景
                    </button>
                  </div>
                </div>

                {displayedGroups.length === 0 ? (
                  <div className={`py-4 text-center text-[11px] ${mutedText}`}>暂无匹配的业务链路</div>
                ) : (
                  displayedGroups.map(([cat, flows]) => (
                    <div key={cat}>
                      <div className={`mb-1 px-1 font-mono text-[10px] uppercase tracking-wider ${mutedText}`}>
                        {cat} ({flows.length})
                      </div>
                      <div className="space-y-1">
                        {flows.map((flow) => {
                          const active = activeFlowId === flow.id;
                          const epEntity =
                            flow.entryPoint !== undefined
                              ? workspace.model.entities[flow.entryPoint.entityId]
                              : undefined;
                          const epMember =
                            flow.entryPoint?.memberId !== undefined
                              ? epEntity?.members?.find((m) => m.id === flow.entryPoint?.memberId)
                              : undefined;
                          return (
                            <div
                              key={flow.id}
                              className={`group flex items-center justify-between rounded-lg border px-2 py-1.5 transition ${
                                active
                                  ? 'border-sky-500/50 bg-sky-500/15 text-sky-400'
                                  : `${borderClass} ${isDark ? 'hover:bg-slate-800/70' : 'hover:bg-slate-100'}`
                              }`}
                            >
                              <button
                                type="button"
                                onClick={() => setActiveFlow(active ? null : flow.id)}
                                className="min-w-0 flex-1 text-left"
                              >
                                <div className="flex items-center gap-1.5">
                                  <span className="truncate text-[11.5px] font-medium">{flow.name}</span>
                                  {flow.criticality !== undefined && (
                                    <span className="shrink-0 rounded bg-amber-500/15 px-1 font-mono text-[9px] text-amber-400">
                                      {flow.criticality}
                                    </span>
                                  )}
                                </div>
                                <div className={`mt-0.5 flex items-center gap-1.5 font-mono text-[10px] ${mutedText}`}>
                                  <span>{flow.steps.length} 步骤</span>
                                  {epMember !== undefined && (
                                    <span className="truncate rounded bg-violet-500/15 px-1 text-[9px] text-violet-400">
                                      {epMember.name}
                                    </span>
                                  )}
                                </div>
                              </button>
                              <div className="flex shrink-0 items-center gap-0.5">
                                <button
                                  type="button"
                                  data-testid={`flow-seq-btn-${flow.id}`}
                                  onClick={() => {
                                    setActiveFlow(flow.id);
                                    setSequencePreviewMode(true);
                                  }}
                                  className="rounded p-1 opacity-70 hover:bg-violet-500/20 hover:text-violet-400 hover:opacity-100"
                                  title="以时序图查看该链路"
                                >
                                  <GitCommitHorizontal className="h-3.5 w-3.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setActiveFlow(flow.id);
                                    setFlowEditorOpen(true);
                                  }}
                                  className="rounded p-1 opacity-70 hover:bg-sky-500/20 hover:text-sky-400 hover:opacity-100"
                                  title="编排/录制链路步骤"
                                >
                                  <Pencil className="h-3 w-3" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => deleteFlow(flow.id)}
                                  className="rounded p-1 opacity-0 transition group-hover:opacity-65 hover:!bg-rose-500/15 hover:!text-rose-400 hover:!opacity-100"
                                  title={`删除链路 ${flow.name}`}
                                >
                                  <Trash2 className="h-3 w-3" />
                                </button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  ))
                )}

                {/* 内联新建链路 */}
                <div className={`space-y-1.5 border-t pt-2.5 ${borderClass}`}>
                  <div className={`font-mono text-[10px] uppercase tracking-wider ${mutedText}`}>
                    新建业务链路
                  </div>
                  <input
                    type="text"
                    value={newFlowName}
                    onChange={(e) => setNewFlowName(e.target.value)}
                    placeholder="链路名称…"
                    className={`w-full rounded border px-2 py-1 text-[11px] outline-none ${inputClass}`}
                  />
                  <div className="flex items-center gap-1">
                    <select
                      value={newFlowCrit}
                      onChange={(e) => {
                        const v = e.target.value;
                        if (v === 'P0' || v === 'P1' || v === 'P2') setNewFlowCrit(v);
                      }}
                      className={`rounded border px-1.5 py-1 font-mono text-[10.5px] outline-none ${inputClass}`}
                    >
                      <option value="P0">P0</option>
                      <option value="P1">P1</option>
                      <option value="P2">P2</option>
                    </select>
                    <button
                      type="button"
                      onClick={() => {
                        if (newFlowName.trim() === '') return;
                        createFlow({
                          name: newFlowName.trim(),
                          category: '自定义链路',
                          criticality: newFlowCrit,
                        });
                        setFlowEditorOpen(true);
                        setNewFlowName('');
                      }}
                      className="flex flex-1 items-center justify-center gap-1 rounded border border-sky-500/40 bg-sky-500/15 py-1 font-mono text-[10.5px] text-sky-400 hover:bg-sky-500/25"
                    >
                      <Plus className="h-3 w-3" />
                      <span>新建并编排</span>
                    </button>
                  </div>
                </div>
              </div>
              );
            })()}

            {/* 4. 架构决策记录 ADR（列表 + 内联 CRUD 编辑器） */}
            {leftNavTab === 'adrs' && editingAdrId === null && (
              <div className="space-y-2">
                <div className="flex flex-wrap gap-1 font-mono text-[9.5px]">
                  {(['all', 'accepted', 'proposed', 'deprecated', 'superseded'] as const).map(
                    (st) => (
                      <button
                        key={st}
                        type="button"
                        onClick={() => setAdrStatusFilter(st)}
                        className={`rounded border px-1.5 py-0.5 uppercase transition ${
                          adrStatusFilter === st
                            ? 'border-sky-500/50 bg-sky-500/20 text-sky-400 font-semibold'
                            : `${borderClass} ${mutedText}`
                        }`}
                      >
                        {st === 'all' ? '全部' : st}
                      </button>
                    ),
                  )}
                </div>

                {filteredAdrs.length === 0 ? (
                  <div className={`rounded-lg border border-dashed p-3 text-center text-[11px] ${borderClass} ${mutedText}`}>
                    暂无架构决策记录（`.arch/model/adrs.yaml`）。点击右上角「新建」记录首条 ADR。
                  </div>
                ) : (
                  <div className="space-y-2">
                    {filteredAdrs.map((adr) => {
                      const highlighted = activeAdrHighlightId === adr.id;
                      return (
                        <div
                          key={adr.id}
                          className={`rounded-lg border p-2 transition ${
                            highlighted
                              ? 'border-sky-500/60 bg-sky-500/10'
                              : `${borderClass} ${isDark ? 'bg-white/[0.02]' : 'bg-slate-50/70'}`
                          }`}
                        >
                          <div className="flex items-center justify-between gap-1">
                            <button
                              type="button"
                              onClick={() => setActiveAdrHighlight(highlighted ? null : adr.id)}
                              className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                              title="点击在画布瞬态高亮该 ADR 关联的实体"
                            >
                              <span className="truncate font-mono text-[10.5px] font-semibold text-sky-400">
                                {adr.id}
                              </span>
                              <span
                                className={`shrink-0 rounded border px-1 py-0.5 font-mono text-[8.5px] uppercase ${ADR_STATUS_STYLES[adr.status]}`}
                              >
                                {adr.status}
                              </span>
                            </button>
                            <div className="flex shrink-0 items-center gap-0.5">
                              <button
                                type="button"
                                onClick={() => openAdrEditor(adr.id)}
                                className="rounded p-1 opacity-65 hover:bg-sky-500/20 hover:text-sky-400 hover:opacity-100"
                                title="编辑 ADR"
                              >
                                <Pencil className="h-3 w-3" />
                              </button>
                              <button
                                type="button"
                                onClick={() => deleteAdr(adr.id)}
                                className="rounded p-1 opacity-65 hover:bg-rose-500/15 hover:text-rose-400 hover:opacity-100"
                                title="删除 ADR"
                              >
                                <Trash2 className="h-3 w-3" />
                              </button>
                            </div>
                          </div>
                          <div className="mt-1 text-[11.5px] font-medium leading-snug">
                            {adr.title}
                          </div>
                          <div className={`mt-1 line-clamp-2 text-[10.5px] leading-snug ${mutedText}`}>
                            {adr.decision}
                          </div>
                          {(adr.entityIds?.length ?? 0) > 0 && (
                            <div className="mt-1.5 flex flex-wrap gap-1">
                              {adr.entityIds!.map((eid) => (
                                <button
                                  key={eid}
                                  type="button"
                                  onClick={() => focusEntityInWorkspace(eid, false)}
                                  className="rounded bg-slate-500/15 px-1.5 py-0.5 font-mono text-[9.5px] hover:bg-sky-500/20 hover:text-sky-400"
                                >
                                  {workspace.model.entities[eid]?.name ?? eid}
                                </button>
                              ))}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {/* ADR 内联结构化编辑器 */}
            {leftNavTab === 'adrs' && editingAdrId !== null && (
              <div className="space-y-2.5">
                <button
                  type="button"
                  onClick={() => openAdrEditor(null)}
                  className={`inline-flex items-center gap-1 text-[11px] hover:text-sky-400 ${mutedText}`}
                >
                  <ArrowLeft className="h-3 w-3" />
                  <span>返回 ADR 列表</span>
                </button>

                {adrError !== null && (
                  <div className="rounded border border-rose-500/40 bg-rose-500/10 px-2 py-1 font-mono text-[10.5px] text-rose-400">
                    {adrError}
                  </div>
                )}

                <label className="block space-y-0.5">
                  <span className={`font-mono text-[10px] ${mutedText}`}>
                    ADR ID {editingAdrId !== '__new__' ? '（已锁定）' : ''}
                  </span>
                  <input
                    type="text"
                    value={adrId}
                    disabled={editingAdrId !== '__new__'}
                    onChange={(e) => setAdrId(e.target.value)}
                    placeholder="adr_001"
                    className={`w-full rounded border px-2 py-1 font-mono text-[11px] outline-none disabled:opacity-60 ${inputClass}`}
                  />
                </label>

                <label className="block space-y-0.5">
                  <span className={`font-mono text-[10px] ${mutedText}`}>标题</span>
                  <input
                    type="text"
                    value={adrTitle}
                    onChange={(e) => setAdrTitle(e.target.value)}
                    placeholder="例如：采用 Outbox 模式保障最终一致性"
                    className={`w-full rounded border px-2 py-1 text-[11px] outline-none ${inputClass}`}
                  />
                </label>

                <div className="grid grid-cols-2 gap-1.5">
                  <label className="space-y-0.5">
                    <span className={`font-mono text-[10px] ${mutedText}`}>状态</span>
                    <select
                      value={adrStatus}
                      onChange={(e) => {
                        const v = e.target.value;
                        if (
                          v === 'proposed' ||
                          v === 'accepted' ||
                          v === 'deprecated' ||
                          v === 'superseded'
                        ) {
                          setAdrStatus(v);
                        }
                      }}
                      className={`w-full rounded border px-1.5 py-1 font-mono text-[10.5px] outline-none ${inputClass}`}
                    >
                      <option value="proposed">proposed</option>
                      <option value="accepted">accepted</option>
                      <option value="deprecated">deprecated</option>
                      <option value="superseded">superseded</option>
                    </select>
                  </label>
                  <label className="space-y-0.5">
                    <span className={`font-mono text-[10px] ${mutedText}`}>日期</span>
                    <input
                      type="text"
                      value={adrDate}
                      onChange={(e) => setAdrDate(e.target.value)}
                      placeholder="YYYY-MM-DD"
                      className={`w-full rounded border px-2 py-1 font-mono text-[10.5px] outline-none ${inputClass}`}
                    />
                  </label>
                </div>

                <label className="block space-y-0.5">
                  <span className={`font-mono text-[10px] ${mutedText}`}>决策背景 (Context)</span>
                  <textarea
                    rows={2}
                    value={adrContext}
                    onChange={(e) => setAdrContext(e.target.value)}
                    placeholder="面临的架构痛点与约束…"
                    className={`w-full resize-y rounded border px-2 py-1 text-[11px] outline-none ${inputClass}`}
                  />
                </label>

                <label className="block space-y-0.5">
                  <span className={`font-mono text-[10px] ${mutedText}`}>决策结论 (Decision)</span>
                  <textarea
                    rows={3}
                    value={adrDecision}
                    onChange={(e) => setAdrDecision(e.target.value)}
                    placeholder="最终选型与约束规则…"
                    className={`w-full resize-y rounded border px-2 py-1 text-[11px] outline-none ${inputClass}`}
                  />
                </label>

                <label className="block space-y-0.5">
                  <span className={`font-mono text-[10px] ${mutedText}`}>影响与权衡 (可选)</span>
                  <textarea
                    rows={2}
                    value={adrConsequences}
                    onChange={(e) => setAdrConsequences(e.target.value)}
                    placeholder="收益、风险与后续演进代价…"
                    className={`w-full resize-y rounded border px-2 py-1 text-[11px] outline-none ${inputClass}`}
                  />
                </label>

                <label className="block space-y-0.5">
                  <span className={`font-mono text-[10px] ${mutedText}`}>决策人 (逗号分隔)</span>
                  <input
                    type="text"
                    value={adrDeciders}
                    onChange={(e) => setAdrDeciders(e.target.value)}
                    placeholder="Alice, Bob"
                    className={`w-full rounded border px-2 py-1 text-[11px] outline-none ${inputClass}`}
                  />
                </label>

                <div className="space-y-1">
                  <span className={`block font-mono text-[10px] ${mutedText}`}>
                    关联实体 ({adrEntityIds.length})
                  </span>
                  <div className={`max-h-32 space-y-0.5 overflow-y-auto rounded border p-1.5 ${borderClass}`}>
                    {Object.values(workspace.model.entities)
                      .sort((a, b) => a.name.localeCompare(b.name))
                      .map((ent) => {
                        const checked = adrEntityIds.includes(ent.id);
                        return (
                          <label
                            key={ent.id}
                            className="flex cursor-pointer items-center gap-1.5 rounded px-1 py-0.5 text-[11px] hover:bg-slate-500/10"
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() =>
                                setAdrEntityIds((prev) =>
                                  checked ? prev.filter((id) => id !== ent.id) : [...prev, ent.id],
                                )
                              }
                              className="h-3 w-3 accent-sky-500"
                            />
                            <span className="truncate">{ent.name}</span>
                          </label>
                        );
                      })}
                  </div>
                </div>

                <div className="flex items-center gap-1.5 pt-1">
                  <button
                    type="button"
                    onClick={handleSaveAdr}
                    className="flex flex-1 items-center justify-center gap-1 rounded-md bg-sky-500 py-1.5 text-[11px] font-semibold text-slate-950 transition hover:bg-sky-400"
                  >
                    <Check className="h-3.5 w-3.5" />
                    <span>保存至 adrs.yaml</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => openAdrEditor(null)}
                    className={`rounded-md border px-3 py-1.5 text-[11px] ${borderClass}`}
                  >
                    取消
                  </button>
                </div>
              </div>
            )}
          </div>
        </aside>
      )}
    </>
  );
}
