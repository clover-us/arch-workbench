import type {
  AdrStatus,
  CacheDataStructure,
  CachePattern,
  EntityKind,
  EventFormat,
} from '../../core/schema/types';
import type { AppLocale } from '../../utils/appPreferences';
import { trLocale } from '../../utils/localeRuntime';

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

export function getServiceComponentPresets(locale: AppLocale): ContextualPresetItem[] {
  return [
    {
      id: 'preset_handler',
      kind: 'component',
      title: trLocale(locale, 'API 接入层 (Handler)', 'API Handler'),
      name: 'API Handler',
      badge: 'Handler',
      responsibility: trLocale(
        locale,
        'HTTP / gRPC 入口校验与路由',
        'HTTP / gRPC ingress validation & routing',
      ),
      keywords: trLocale(
        locale,
        'handler controller api grpc http 接入层 控制器 路由',
        'handler controller api grpc http ingress route 接入层 控制器 路由',
      ),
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
      title: trLocale(locale, '领域业务服务 (Domain)', 'Domain Service'),
      name: 'Domain Service',
      badge: 'Domain',
      responsibility: trLocale(
        locale,
        '核心业务规则与编排',
        'Core business rules & orchestration',
      ),
      keywords: trLocale(
        locale,
        'domain service business core 领域 核心 业务 编排',
        'domain service business core orchestration 领域 核心 业务 编排',
      ),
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
      title: trLocale(locale, '异步工作线程 (Worker)', 'Async Worker'),
      name: 'Async Worker',
      badge: 'Worker',
      responsibility: trLocale(
        locale,
        '消息消费与异步任务',
        'Message consumption & background jobs',
      ),
      keywords: trLocale(
        locale,
        'worker consumer async job cron 异步 消费者 任务',
        'worker consumer async job cron background 异步 消费者 任务',
      ),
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
      title: trLocale(locale, '数据仓储层 (Repository)', 'Repository'),
      name: 'Repository',
      badge: 'Repo',
      responsibility: trLocale(
        locale,
        '持久化查询与事务封装',
        'Persistence queries & transaction boundary',
      ),
      keywords: trLocale(
        locale,
        'repository dao store db 仓储 持久化 数据库',
        'repository dao store db persistence transaction 仓储 持久化 数据库',
      ),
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
}

export function getErTablePresets(locale: AppLocale): ContextualPresetItem[] {
  return [
    {
      id: 'preset_er_entity',
      kind: 'table',
      title: trLocale(locale, '实体主表', 'Entity Table'),
      name: 'entity_table',
      badge: 'Entity',
      tableKind: 'entity',
      keywords: trLocale(
        locale,
        'table entity main 主表 实体表',
        'table entity main primary 主表 实体表',
      ),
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
      title: trLocale(locale, '多对多关联表', 'Junction Table (M:N)'),
      name: 'rel_mapping',
      badge: 'Junction',
      tableKind: 'junction',
      keywords: trLocale(
        locale,
        'table junction mapping relation 关联表 映射表',
        'table junction mapping relation many-to-many 关联表 映射表',
      ),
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
      title: trLocale(locale, '流水 / 审计日志表', 'Audit / Event Log Table'),
      name: 'audit_log',
      badge: 'Log',
      tableKind: 'log',
      keywords: trLocale(
        locale,
        'table log audit event 流水 日志表 审计',
        'table log audit event ledger 流水 日志表 审计',
      ),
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
}

export const getDatabaseTablePresets = getErTablePresets;

export function getCacheKeyPresets(locale: AppLocale): ContextualPresetItem[] {
  return [
    {
      id: 'preset_cache_string',
      kind: 'cache_key',
      title: trLocale(locale, 'String 键值缓存', 'String Cache Key'),
      name: 'Entity Cache',
      badge: 'String',
      keyPattern: 'app:item:{id}',
      dataStructure: 'string',
      ttl: '15m',
      cachePattern: 'cache_aside',
      keywords: trLocale(
        locale,
        'redis cache key string ttl 键值 缓存',
        'redis cache key string ttl kv 键值 缓存',
      ),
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
      title: trLocale(locale, 'Hash 对象键', 'Hash Object Key'),
      name: 'Object Hash',
      badge: 'Hash',
      keyPattern: 'order:detail:{order_id}',
      dataStructure: 'hash',
      ttl: '30m',
      cachePattern: 'cache_aside',
      keywords: trLocale(
        locale,
        'redis cache key hash object 对象 哈希 缓存',
        'redis cache key hash object map 对象 哈希 缓存',
      ),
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
      title: trLocale(locale, 'ZSet 排行 / 延迟队列键', 'Sorted Set (ZSet) Key'),
      name: 'Delay ZSet',
      badge: 'ZSet',
      keyPattern: 'rank:hot:{biz_date}',
      dataStructure: 'zset',
      ttl: '24h',
      cachePattern: 'write_through',
      keywords: trLocale(
        locale,
        'redis cache key zset sorted set rank delay 排行 延迟队列',
        'redis cache key zset sorted set rank delay leaderboard 排行 延迟队列',
      ),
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
      title: trLocale(locale, '分布式锁 Key (Lock)', 'Distributed Lock Key'),
      name: 'Distributed Lock',
      badge: 'Lock',
      keyPattern: 'lock:order:{order_id}',
      dataStructure: 'string',
      ttl: '30s',
      cachePattern: 'distributed_lock',
      keywords: trLocale(
        locale,
        'redis lock mutex redlock 分布式锁 防重 幂等锁',
        'redis lock mutex redlock distributed idempotency 分布式锁 防重 幂等锁',
      ),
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
}

export function getEventSchemaPresets(locale: AppLocale): ContextualPresetItem[] {
  return [
    {
      id: 'preset_event_domain',
      kind: 'event_schema',
      title: trLocale(locale, '领域事件 (Domain Event)', 'Domain Event'),
      name: 'OrderCreated',
      badge: 'Event',
      topicName: 'trade.order.created.v1',
      format: 'json',
      partitionKey: 'order_id',
      dlqTopic: 'trade.order.created.dlq',
      keywords: trLocale(
        locale,
        'kafka mq event domain topic json 领域事件 消息契约',
        'kafka mq event domain topic json schema 领域事件 消息契约',
      ),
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
      title: trLocale(locale, '异步命令 (Async Command)', 'Async Command'),
      name: 'DispatchCommand',
      badge: 'Cmd',
      topicName: 'fulfillment.dispatch.cmd',
      format: 'protobuf',
      partitionKey: 'order_id',
      keywords: trLocale(
        locale,
        'kafka mq command async protobuf 异步命令 指令',
        'kafka mq command async protobuf dispatch 异步命令 指令',
      ),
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
      title: trLocale(locale, '死信契约 (DLQ Schema)', 'Dead-Letter (DLQ) Schema'),
      name: 'OrderDeadLetter',
      badge: 'DLQ',
      topicName: 'trade.order.dlq',
      format: 'avro',
      partitionKey: 'event_id',
      keywords: trLocale(
        locale,
        'kafka dlq dead letter retry avro 死信 补偿 重试',
        'kafka dlq dead letter retry avro compensation 死信 补偿 重试',
      ),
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
}

export function getPaletteTemplates(locale: AppLocale): PaletteTemplateItem[] {
  return [
    {
      kind: 'service',
      title: trLocale(locale, '业务服务', 'Service'),
      badge: 'Service',
      description: trLocale(
        locale,
        '承载核心业务逻辑的独立服务节点（微服务 / Worker）；支持声明接口成员并下钻 L3 内部模块视图。',
        'Independent business service (microservice / worker); declare endpoints and drill down into L3 internal modules.',
      ),
      keywords: trLocale(
        locale,
        'service microservice go java api 微服务 业务服务',
        'service microservice go java api worker 微服务 业务服务',
      ),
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
      title: trLocale(locale, 'API 接入网关', 'API Gateway'),
      badge: 'Gateway',
      description: trLocale(
        locale,
        '系统统一流量入口，负责路由转发、认证鉴权（JWT / mTLS）与限流保护，通常位于架构最上游。',
        'Unified ingress entry point handling routing, authentication (JWT / mTLS), and rate limiting.',
      ),
      keywords: trLocale(
        locale,
        'gateway ingress envoy nginx 网关 接入',
        'gateway ingress envoy nginx proxy 网关 接入',
      ),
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
      title: trLocale(locale, 'PostgreSQL 数据库', 'PostgreSQL Database'),
      badge: 'DB',
      description: trLocale(
        locale,
        '关系型持久化存储容器；双击或在左侧数据视图展开 ER 模型，支持表结构建模与 SQL DDL 双向同步。',
        'Relational persistence container; double-click or open its Data View for ER modeling and bidirectional SQL DDL sync.',
      ),
      keywords: trLocale(
        locale,
        'database postgres mysql sql db 数据库 存储',
        'database postgres mysql sql db storage relational 数据库 存储',
      ),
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
      title: trLocale(locale, '内部核心组件', 'Internal Component'),
      badge: 'Module',
      description: trLocale(
        locale,
        '服务内部代码模块（Handler / Domain / Worker / Repository），用于 L3 服务内部职责拆解。',
        'Service-internal code module (Handler / Domain / Worker / Repository) for L3 responsibility decomposition.',
      ),
      keywords: trLocale(
        locale,
        'component module worker 内部 组件 模块',
        'component module worker internal handler domain 内部 组件 模块',
      ),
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
      title: trLocale(locale, 'Redis 分布式缓存', 'Redis Cache'),
      badge: 'Cache',
      description: trLocale(
        locale,
        '低延迟内存缓存与分布式锁容器；可展开 Cache Key-Space 视图建模键名模式、数据结构与 TTL 策略。',
        'Low-latency in-memory cache and distributed lock store; open Cache Key-Space view to model key patterns, types, and TTL.',
      ),
      keywords: trLocale(
        locale,
        'cache redis memcached 缓存 分布式',
        'cache redis memcached valkey memory 缓存 分布式',
      ),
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
      title: trLocale(locale, '消息队列 (MQ)', 'Message Queue (MQ)'),
      badge: 'Kafka',
      description: trLocale(
        locale,
        '异步解耦、削峰填谷与事件广播总线；可展开 Event 视图建模 Topic 契约、分区键与死信队列。',
        'Async decoupling, load leveling, and event bus; open Event view to model topic schemas, partition keys, and DLQ.',
      ),
      keywords: trLocale(
        locale,
        'queue kafka mq rabbitmq event bus 消息队列 事件总线',
        'queue kafka mq rabbitmq broker event bus 消息队列 事件总线',
      ),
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
      title: trLocale(locale, 'ER 数据表', 'ER Table'),
      badge: 'Table',
      description: trLocale(
        locale,
        '关系型数据库表结构实体，用于建模字段类型、主键/外键约束与表间关联。',
        'Relational table schema entity for modeling column types, PK/FK constraints, and inter-table relationships.',
      ),
      keywords: trLocale(
        locale,
        'table er schema column 数据表 字段',
        'table er schema column entity sql 数据表 字段',
      ),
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
      title: trLocale(locale, '业务域边界', 'Domain Boundary'),
      badge: 'Domain',
      description: trLocale(
        locale,
        '划分限界上下文、VPC 或 K8s 命名空间；支持下钻 L2 域架构图，并在时序图中按业务域自动分泳道。',
        'Bounded context, VPC, or K8s namespace; supports L2 domain drill-down and automatic sequence swimlanes.',
      ),
      keywords: trLocale(
        locale,
        'domain vpc namespace boundary 业务域 边界',
        'domain vpc namespace boundary context 业务域 边界',
      ),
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
      title: trLocale(locale, '第三方外部依赖', 'External Dependency'),
      badge: '3rd',
      description: trLocale(
        locale,
        '外部支付渠道、短信或第三方 SaaS 接口，用于显式标注跨组织边界、SLA 风险与降级策略。',
        'Third-party payment, SMS, or SaaS system for explicit cross-org boundaries, SLA risks, and fallback policies.',
      ),
      keywords: trLocale(
        locale,
        'external third party vendor saas 第三方 外部依赖',
        'external third party vendor saas partner 第三方 外部依赖',
      ),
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
}

export function getEntityKindLabels(locale: AppLocale): Record<EntityKind, string> {
  return {
    domain: trLocale(locale, 'Domain 业务域', 'Domain'),
    gateway: trLocale(locale, 'Gateway 网关', 'Gateway'),
    service: trLocale(locale, 'Service 服务', 'Service'),
    component: trLocale(locale, 'Component 组件', 'Component'),
    database: trLocale(locale, 'Database 数据库', 'Database'),
    cache: trLocale(locale, 'Cache 缓存', 'Cache'),
    queue: trLocale(locale, 'Queue 消息队列', 'Queue'),
    table: trLocale(locale, 'Table 关系表', 'Table'),
    cache_key: trLocale(locale, 'Cache Key 缓存键', 'Cache Key'),
    event_schema: trLocale(locale, 'Event Schema 事件契约', 'Event Schema'),
    external: trLocale(locale, 'External 外部系统', 'External'),
  };
}

export function getAdrStatusStyles(_locale?: AppLocale): Record<AdrStatus, string> {
  return {
    accepted: 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30',
    proposed: 'bg-amber-500/15 text-amber-400 border-amber-500/30',
    deprecated: 'bg-slate-500/15 text-slate-400 border-slate-500/30',
    superseded: 'bg-violet-500/15 text-violet-300 border-violet-500/30',
  };
}

export function getAdrStatusLabels(locale: AppLocale): Record<AdrStatus, string> {
  return {
    accepted: trLocale(locale, '已采纳', 'Accepted'),
    proposed: trLocale(locale, '提议中', 'Proposed'),
    deprecated: trLocale(locale, '已废弃', 'Deprecated'),
    superseded: trLocale(locale, '已替代', 'Superseded'),
  };
}

export const SERVICE_COMPONENT_PRESETS: ContextualPresetItem[] = getServiceComponentPresets('zh');
export const ER_TABLE_PRESETS: ContextualPresetItem[] = getErTablePresets('zh');
export const CACHE_KEY_PRESETS: ContextualPresetItem[] = getCacheKeyPresets('zh');
export const EVENT_SCHEMA_PRESETS: ContextualPresetItem[] = getEventSchemaPresets('zh');
export const PALETTE_TEMPLATES: PaletteTemplateItem[] = getPaletteTemplates('zh');
export const ENTITY_KIND_LABELS: Record<EntityKind, string> = getEntityKindLabels('zh');
export const ADR_STATUS_STYLES: Record<AdrStatus, string> = getAdrStatusStyles('zh');
