import type {
  AdrStatus,
  CacheDataStructure,
  CachePattern,
  EntityKind,
  EventFormat,
} from '../../core/schema/types';
export interface ContextualPresetItem {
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

export const SERVICE_COMPONENT_PRESETS: ContextualPresetItem[] = [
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

export const ER_TABLE_PRESETS: ContextualPresetItem[] = [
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

export const CACHE_KEY_PRESETS: ContextualPresetItem[] = [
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

export const EVENT_SCHEMA_PRESETS: ContextualPresetItem[] = [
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

export interface PaletteTemplateItem {
  kind: EntityKind;
  title: string;
  badge: string;
  description: string;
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

export const PALETTE_TEMPLATES: PaletteTemplateItem[] = [
  {
    kind: 'service',
    title: '业务服务',
    badge: 'Service',
    description: '承载核心业务逻辑的独立服务节点（微服务 / Worker）；支持声明接口成员并下钻 L3 内部模块视图。',
    keywords: 'service microservice go java api 微服务 业务服务',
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
    kind: 'gateway',
    title: 'API 接入网关',
    badge: 'Gateway',
    description: '系统统一流量入口，负责路由转发、认证鉴权（JWT / mTLS）与限流保护，通常位于架构最上游。',
    keywords: 'gateway ingress envoy nginx 网关 接入',
    toneDark: {
      iconBg: 'bg-cyan-500/12',
      iconBorder: 'border-cyan-500/35',
      iconText: 'text-cyan-400',
      badgeBg: 'bg-cyan-500/15',
      badgeText: 'text-cyan-300',
    },
    toneLight: {
      iconBg: 'bg-cyan-50',
      iconBorder: 'border-cyan-200',
      iconText: 'text-cyan-600',
      badgeBg: 'bg-cyan-100/80',
      badgeText: 'text-cyan-700',
    },
  },
  {
    kind: 'database',
    title: 'PostgreSQL 数据库',
    badge: 'DB',
    description: '关系型持久化存储容器；双击或在左侧数据视图展开 ER 模型，支持表结构建模与 SQL DDL 双向同步。',
    keywords: 'database postgres mysql sql db 数据库 存储',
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
    kind: 'component',
    title: '内部核心组件',
    badge: 'Module',
    description: '服务内部代码模块（Handler / Domain / Worker / Repository），用于 L3 服务内部职责拆解。',
    keywords: 'component module worker 内部 组件 模块',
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
    kind: 'cache',
    title: 'Redis 分布式缓存',
    badge: 'Cache',
    description: '低延迟内存缓存与分布式锁容器；可展开 Cache Key-Space 视图建模键名模式、数据结构与 TTL 策略。',
    keywords: 'cache redis memcached 缓存 分布式',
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
    kind: 'queue',
    title: '消息队列 (MQ)',
    badge: 'Kafka',
    description: '异步解耦、削峰填谷与事件广播总线；可展开 Event 视图建模 Topic 契约、分区键与死信队列。',
    keywords: 'queue kafka mq rabbitmq event bus 消息队列 事件总线',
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
    kind: 'table',
    title: 'ER 数据表',
    badge: 'Table',
    description: '关系型数据库表结构实体，用于建模字段类型、主键/外键约束与表间关联。',
    keywords: 'table er schema column 数据表 字段',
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
    kind: 'domain',
    title: '业务域边界',
    badge: 'Domain',
    description: '划分限界上下文、VPC 或 K8s 命名空间；支持下钻 L2 域架构图，并在时序图中按业务域自动分泳道。',
    keywords: 'domain vpc namespace boundary 业务域 边界',
    toneDark: {
      iconBg: 'bg-purple-500/12',
      iconBorder: 'border-purple-500/35',
      iconText: 'text-purple-400',
      badgeBg: 'bg-purple-500/15',
      badgeText: 'text-purple-300',
    },
    toneLight: {
      iconBg: 'bg-purple-50',
      iconBorder: 'border-purple-200',
      iconText: 'text-purple-600',
      badgeBg: 'bg-purple-100/80',
      badgeText: 'text-purple-700',
    },
  },
  {
    kind: 'external',
    title: '第三方外部依赖',
    badge: '3rd',
    description: '外部支付渠道、短信或第三方 SaaS 接口，用于显式标注跨组织边界、SLA 风险与降级策略。',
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

export const ENTITY_KIND_LABELS: Record<EntityKind, string> = {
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

export const ADR_STATUS_STYLES: Record<AdrStatus, string> = {
  accepted: 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30',
  proposed: 'bg-amber-500/15 text-amber-400 border-amber-500/30',
  deprecated: 'bg-slate-500/15 text-slate-400 border-slate-500/30',
  superseded: 'bg-violet-500/15 text-violet-300 border-violet-500/30',
};
