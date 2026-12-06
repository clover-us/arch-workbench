import type { Cardinality, EntityKind, RelationKind } from '../../core/schema/types';
import type { AppLocale } from '../../utils/appPreferences';
import { getActiveLocale, trLocale } from '../../utils/localeRuntime';

export interface QuickRelationPreset {
  label: string;
  kind: RelationKind;
  protocol?: string;
  cardinality?: Cardinality;
}

/**
 * 连线完成后弹出快选胶囊：按起点/终点实体类型智能推荐最常用的协议与关系类型。
 */
export function getQuickRelationPresets(
  srcKind: EntityKind | undefined,
  tgtKind: EntityKind | undefined,
  locale: AppLocale = getActiveLocale(),
): QuickRelationPreset[] {
  if (srcKind === 'table' && tgtKind === 'table') {
    return [
      { label: trLocale(locale, 'N:1 外键', 'N:1 FK'), kind: 'foreign_key', cardinality: 'N:1' },
      { label: trLocale(locale, '1:N 外键', '1:N FK'), kind: 'foreign_key', cardinality: '1:N' },
      { label: trLocale(locale, '1:1 外键', '1:1 FK'), kind: 'foreign_key', cardinality: '1:1' },
      { label: trLocale(locale, 'N:M 关联', 'N:M Rel'), kind: 'foreign_key', cardinality: 'N:M' },
    ];
  }

  if (tgtKind === 'database' || tgtKind === 'table') {
    return [
      { label: 'SQL', kind: 'data_rw', protocol: 'SQL' },
      { label: 'PostgreSQL', kind: 'data_rw', protocol: 'PostgreSQL' },
      { label: 'MySQL', kind: 'data_rw', protocol: 'MySQL' },
      { label: 'MongoDB', kind: 'data_rw', protocol: 'MongoDB' },
      { label: trLocale(locale, '只读查询', 'Read-Only'), kind: 'data_rw', protocol: 'SQL (Read)' },
    ];
  }

  if (tgtKind === 'cache' || tgtKind === 'cache_key') {
    return [
      { label: 'Redis', kind: 'data_rw', protocol: 'Redis' },
      { label: 'Cache-Aside', kind: 'data_rw', protocol: 'Redis Cache' },
      { label: trLocale(locale, '分布式锁', 'Dist. Lock'), kind: 'data_rw', protocol: 'Redis Lock' },
    ];
  }

  if (tgtKind === 'queue' || srcKind === 'queue' || tgtKind === 'event_schema') {
    return [
      { label: 'Kafka', kind: 'async', protocol: 'Kafka' },
      { label: 'RabbitMQ', kind: 'async', protocol: 'RabbitMQ' },
      { label: 'RocketMQ', kind: 'async', protocol: 'RocketMQ' },
      { label: 'Event', kind: 'async', protocol: 'Event' },
    ];
  }

  if (tgtKind === 'external') {
    return [
      { label: 'HTTPS / REST', kind: 'sync', protocol: 'HTTPS' },
      { label: 'Webhook', kind: 'async', protocol: 'Webhook' },
      { label: 'OAuth2', kind: 'sync', protocol: 'OAuth2' },
      { label: 'SDK', kind: 'depends', protocol: 'SDK' },
    ];
  }

  if (srcKind === 'component' && tgtKind === 'component') {
    return [
      { label: trLocale(locale, '方法调用', 'Method Call'), kind: 'sync', protocol: 'In-Process' },
      { label: trLocale(locale, '领域事件', 'Domain Event'), kind: 'async', protocol: 'Event' },
      { label: trLocale(locale, '依赖', 'Depends'), kind: 'depends', protocol: 'Import' },
    ];
  }

  return [
    { label: 'gRPC', kind: 'sync', protocol: 'gRPC' },
    { label: 'HTTP/2', kind: 'sync', protocol: 'HTTP/2' },
    { label: 'REST', kind: 'sync', protocol: 'REST' },
    { label: 'GraphQL', kind: 'sync', protocol: 'GraphQL' },
    { label: 'Kafka', kind: 'async', protocol: 'Kafka' },
  ];
}

/**
 * 右侧关系详情抽屉：根据当前关系类型与目标实体类型推荐常用协议胶囊。
 */
export function getProtocolSuggestionsForRelation(
  kind: RelationKind,
  tgtKind?: EntityKind,
): string[] {
  if (kind === 'foreign_key') return [];
  if (kind === 'data_rw') {
    if (tgtKind === 'cache' || tgtKind === 'cache_key') {
      return ['Redis', 'Valkey', 'Memcached'];
    }
    return ['SQL', 'PostgreSQL', 'MySQL', 'Redis', 'MongoDB', 'Elasticsearch', 'S3'];
  }
  if (kind === 'async') {
    return ['Kafka', 'RabbitMQ', 'RocketMQ', 'Webhook', 'Event', 'NATS'];
  }
  if (kind === 'depends') {
    return ['SDK', 'Library', 'Config', 'In-Process'];
  }
  // sync
  return ['gRPC', 'HTTP/2', 'REST', 'HTTPS', 'GraphQL', 'WebSocket', 'RPC'];
}
