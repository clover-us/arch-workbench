// ============================================================================
// Pure TypeScript Application Manifest & Dependency Scanner
// ZERO React, Zustand, DOM, or Node.js dependencies.
// Extracts backend services, tech stacks & inferred infra dependencies from:
//   - Node.js / TypeScript: package.json
//   - Go: go.mod
//   - Java / Maven: pom.xml
//   - Python: pyproject.toml & requirements.txt
// Strictly noise-filtered: skips pure frontend/tooling manifests without
// backend frameworks or datastore/cache/queue drivers.
// ============================================================================

import type { EntityKind, RelationKind } from '../schema/types';

export type AppManifestEcosystem = 'nodejs' | 'go' | 'java' | 'python';

export interface InferredInfraDependency {
  id: string;
  kind: EntityKind;
  name: string;
  tech: string[];
  relationKind: RelationKind;
  protocol: string;
  matchedPackage: string;
}

export interface ParsedAppManifest {
  filePath: string;
  ecosystem: AppManifestEcosystem;
  serviceName: string;
  serviceSlug: string;
  tech: string[];
  frameworks: string[];
  dependencies: InferredInfraDependency[];
}

interface PackageSignature {
  pattern: RegExp;
  label: string;
}

interface InfraSignature {
  pattern: RegExp;
  id: string;
  kind: EntityKind;
  name: string;
  tech: string[];
  relationKind: RelationKind;
  protocol: string;
}

const BACKEND_FRAMEWORK_SIGNATURES: readonly PackageSignature[] = [
  // Node.js / TS
  { pattern: /^@nestjs\/core$/i, label: 'NestJS' },
  { pattern: /^express$/i, label: 'Express' },
  { pattern: /^fastify$/i, label: 'Fastify' },
  { pattern: /^koa$/i, label: 'Koa' },
  { pattern: /^hono$/i, label: 'Hono' },
  { pattern: /^@trpc\/server$/i, label: 'tRPC' },
  { pattern: /^@grpc\/grpc-js$/i, label: 'gRPC' },
  { pattern: /^@apollo\/server$/i, label: 'GraphQL' },
  { pattern: /^graphql-yoga$/i, label: 'GraphQL' },
  // Go
  { pattern: /github\.com\/gin-gonic\/gin/i, label: 'Gin' },
  { pattern: /github\.com\/labstack\/echo/i, label: 'Echo' },
  { pattern: /github\.com\/gofiber\/fiber/i, label: 'Fiber' },
  { pattern: /google\.golang\.org\/grpc/i, label: 'gRPC' },
  { pattern: /github\.com\/go-kratos\/kratos/i, label: 'Kratos' },
  { pattern: /github\.com\/zeromicro\/go-zero/i, label: 'go-zero' },
  { pattern: /github\.com\/cloudwego\/hertz/i, label: 'Hertz' },
  { pattern: /github\.com\/cloudwego\/kitex/i, label: 'Kitex' },
  // Java
  { pattern: /spring-boot-starter-web|spring-boot-starter-webflux/i, label: 'Spring Boot' },
  { pattern: /spring-cloud-starter-gateway/i, label: 'Spring Cloud Gateway' },
  { pattern: /spring-cloud-starter-openfeign/i, label: 'OpenFeign' },
  { pattern: /dubbo/i, label: 'Apache Dubbo' },
  { pattern: /quarkus-resteasy|quarkus-rest/i, label: 'Quarkus' },
  { pattern: /grpc-netty|grpc-spring-boot/i, label: 'gRPC' },
  // Python
  { pattern: /^fastapi$/i, label: 'FastAPI' },
  { pattern: /^django$/i, label: 'Django' },
  { pattern: /^flask$/i, label: 'Flask' },
  { pattern: /^starlette$/i, label: 'Starlette' },
  { pattern: /^tornado$/i, label: 'Tornado' },
  { pattern: /^grpcio$/i, label: 'gRPC' },
];

const ORM_SIGNATURES: readonly PackageSignature[] = [
  { pattern: /^@prisma\/client$|^prisma$/i, label: 'Prisma' },
  { pattern: /^typeorm$/i, label: 'TypeORM' },
  { pattern: /^drizzle-orm$/i, label: 'Drizzle' },
  { pattern: /^sequelize$/i, label: 'Sequelize' },
  { pattern: /gorm\.io\/gorm/i, label: 'GORM' },
  { pattern: /entgo\.io\/ent/i, label: 'Ent' },
  { pattern: /mybatis|spring-boot-starter-data-jpa/i, label: 'JPA/MyBatis' },
  { pattern: /^sqlalchemy$|^sqlmodel$/i, label: 'SQLAlchemy' },
];

const INFRA_SIGNATURES: readonly InfraSignature[] = [
  // Databases
  {
    pattern: /^(pg|postgres|@prisma\/adapter-pg|psycopg|psycopg2|psycopg2-binary|asyncpg)$|jackc\/pgx|lib\/pq|gorm\.io\/driver\/postgres|org\.postgresql|postgresql/i,
    id: 'db_postgres',
    kind: 'database',
    name: 'PostgreSQL',
    tech: ['PostgreSQL'],
    relationKind: 'data_rw',
    protocol: 'SQL',
  },
  {
    pattern: /^(mysql|mysql2|pymysql|aiomysql)$|go-sql-driver\/mysql|gorm\.io\/driver\/mysql|mysql-connector/i,
    id: 'db_mysql',
    kind: 'database',
    name: 'MySQL',
    tech: ['MySQL'],
    relationKind: 'data_rw',
    protocol: 'SQL',
  },
  {
    pattern: /^(mongodb|mongoose|pymongo|motor)$|go\.mongodb\.org\/mongo-driver|spring-boot-starter-data-mongodb/i,
    id: 'db_mongodb',
    kind: 'database',
    name: 'MongoDB',
    tech: ['MongoDB'],
    relationKind: 'data_rw',
    protocol: 'MongoDB',
  },
  {
    pattern: /^(@clickhouse\/client|clickhouse-connect)$|ClickHouse\/clickhouse-go|clickhouse-jdbc/i,
    id: 'db_clickhouse',
    kind: 'database',
    name: 'ClickHouse',
    tech: ['ClickHouse'],
    relationKind: 'data_rw',
    protocol: 'SQL',
  },
  {
    pattern: /^(@elastic\/elasticsearch|elasticsearch)$|elastic\/go-elasticsearch|spring-boot-starter-data-elasticsearch/i,
    id: 'db_elasticsearch',
    kind: 'database',
    name: 'Elasticsearch',
    tech: ['Elasticsearch'],
    relationKind: 'data_rw',
    protocol: 'HTTP',
  },
  // Caches
  {
    pattern: /^(ioredis|redis|@upstash\/redis|aioredis)$|redis\/go-redis|go-redis\/redis|spring-boot-starter-data-redis|redisson|lettuce-core/i,
    id: 'cache_redis',
    kind: 'cache',
    name: 'Redis',
    tech: ['Redis'],
    relationKind: 'data_rw',
    protocol: 'Redis',
  },
  // Message Queues
  {
    pattern: /^(kafkajs|@confluentinc\/kafka-javascript|confluent-kafka|aiokafka|kafka-python)$|segmentio\/kafka-go|IBM\/sarama|Shopify\/sarama|spring-kafka|kafka-clients/i,
    id: 'mq_kafka',
    kind: 'queue',
    name: 'Kafka',
    tech: ['Kafka'],
    relationKind: 'async',
    protocol: 'Kafka',
  },
  {
    pattern: /^(amqplib|amqp-connection-manager|pika|aio-pika|celery)$|rabbitmq\/amqp091-go|streadway\/amqp|spring-boot-starter-amqp/i,
    id: 'mq_rabbitmq',
    kind: 'queue',
    name: 'RabbitMQ',
    tech: ['RabbitMQ'],
    relationKind: 'async',
    protocol: 'AMQP',
  },
  {
    pattern: /^nats$|nats-io\/nats\.go|nats-py/i,
    id: 'mq_nats',
    kind: 'queue',
    name: 'NATS',
    tech: ['NATS'],
    relationKind: 'async',
    protocol: 'NATS',
  },
  {
    pattern: /^(bullmq|bull)$|rocketmq|apache\/rocketmq/i,
    id: 'mq_job_queue',
    kind: 'queue',
    name: 'Message Queue',
    tech: ['Queue'],
    relationKind: 'async',
    protocol: 'Queue',
  },
];

function sanitizeServiceSlug(raw: string): string {
  const slug = raw
    .replace(/^@[^/]+\//, '')
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '');
  if (slug === '') return 'app';
  return /^[a-z]/.test(slug) ? slug : `svc_${slug}`;
}

function inferServiceNameFromPath(filePath: string): string {
  const parts = filePath.replace(/\\/g, '/').split('/').filter((s) => s !== '');
  if (parts.length >= 2) {
    const parent = parts[parts.length - 2]!;
    if (parent !== '.' && parent !== 'src' && parent !== 'backend' && parent !== 'server') {
      return parent;
    }
    if (parts.length >= 3) {
      return parts[parts.length - 3]!;
    }
    return parent;
  }
  return 'app-service';
}

function collectMatchedSignals(
  packages: readonly string[],
  ecosystemLabel: string,
): {
  tech: string[];
  frameworks: string[];
  dependencies: InferredInfraDependency[];
} {
  const frameworks: string[] = [];
  const tech: string[] = [ecosystemLabel];
  const depsById = new Map<string, InferredInfraDependency>();

  for (const pkg of packages) {
    for (const sig of BACKEND_FRAMEWORK_SIGNATURES) {
      if (sig.pattern.test(pkg) && !frameworks.includes(sig.label)) {
        frameworks.push(sig.label);
        if (!tech.includes(sig.label)) tech.push(sig.label);
      }
    }
    for (const orm of ORM_SIGNATURES) {
      if (orm.pattern.test(pkg) && !tech.includes(orm.label)) {
        tech.push(orm.label);
      }
    }
    for (const infra of INFRA_SIGNATURES) {
      if (infra.pattern.test(pkg) && !depsById.has(infra.id)) {
        depsById.set(infra.id, {
          id: infra.id,
          kind: infra.kind,
          name: infra.name,
          tech: [...infra.tech],
          relationKind: infra.relationKind,
          protocol: infra.protocol,
          matchedPackage: pkg,
        });
      }
    }
  }

  return {
    tech,
    frameworks,
    dependencies: Array.from(depsById.values()),
  };
}

function parsePackageJson(filePath: string, content: string): ParsedAppManifest | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
  const record = parsed as Record<string, unknown>;

  const depsObj =
    typeof record['dependencies'] === 'object' && record['dependencies'] !== null
      ? (record['dependencies'] as Record<string, unknown>)
      : {};
  const pkgs = Object.keys(depsObj);
  if (pkgs.length === 0) return null;

  const isTs =
    typeof record['devDependencies'] === 'object' &&
    record['devDependencies'] !== null &&
    'typescript' in (record['devDependencies'] as Record<string, unknown>);
  const signals = collectMatchedSignals(pkgs, isTs ? 'TypeScript' : 'Node.js');

  // Strict noise filter: ignore pure frontend/CLI/tooling packages with zero backend frameworks & zero infra drivers
  if (signals.frameworks.length === 0 && signals.dependencies.length === 0) {
    return null;
  }

  const rawName =
    typeof record['name'] === 'string' && record['name'].trim() !== ''
      ? record['name'].trim()
      : inferServiceNameFromPath(filePath);

  return {
    filePath,
    ecosystem: 'nodejs',
    serviceName: rawName.replace(/^@[^/]+\//, ''),
    serviceSlug: sanitizeServiceSlug(rawName),
    tech: signals.tech,
    frameworks: signals.frameworks,
    dependencies: signals.dependencies,
  };
}

function parseGoMod(filePath: string, content: string): ParsedAppManifest | null {
  const modMatch = /^\s*module\s+([^\s]+)/m.exec(content);
  const modulePath = modMatch?.[1]?.trim() ?? inferServiceNameFromPath(filePath);
  const serviceName = modulePath.split('/').filter((s) => s !== '').pop() ?? 'go-service';

  const pkgs: string[] = [];
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.replace(/\/\/.*$/, '').trim();
    if (line === '' || line.startsWith('module ') || line.startsWith('go ') || line === '(' || line === ')') {
      continue;
    }
    const req = line.replace(/^require\s+/, '').trim();
    const pkgName = req.split(/\s+/)[0];
    if (pkgName !== undefined && pkgName.includes('.')) {
      pkgs.push(pkgName);
    }
  }

  const signals = collectMatchedSignals(pkgs, 'Go');
  if (signals.frameworks.length === 0 && signals.dependencies.length === 0) {
    return null;
  }

  return {
    filePath,
    ecosystem: 'go',
    serviceName,
    serviceSlug: sanitizeServiceSlug(serviceName),
    tech: signals.tech,
    frameworks: signals.frameworks,
    dependencies: signals.dependencies,
  };
}

function parsePomXml(filePath: string, content: string): ParsedAppManifest | null {
  // Strip <parent>...</parent> when locating the project's own <artifactId>
  const withoutParent = content.replace(/<parent>[\s\S]*?<\/parent>/gi, '');
  const withoutDeps = withoutParent.replace(/<dependencies>[\s\S]*?<\/dependencies>/gi, '');
  const artifactMatch = /<artifactId>\s*([^<\s]+)\s*<\/artifactId>/i.exec(withoutDeps);
  const serviceName = artifactMatch?.[1]?.trim() ?? inferServiceNameFromPath(filePath);

  const pkgs: string[] = [];
  const depBlockRe = /<dependency>([\s\S]*?)<\/dependency>/gi;
  let dm: RegExpExecArray | null = depBlockRe.exec(content);
  while (dm !== null) {
    const block = dm[1] ?? '';
    const g = /<groupId>\s*([^<\s]+)\s*<\/groupId>/i.exec(block)?.[1] ?? '';
    const a = /<artifactId>\s*([^<\s]+)\s*<\/artifactId>/i.exec(block)?.[1] ?? '';
    if (a !== '') pkgs.push(g !== '' ? `${g}:${a}` : a);
    dm = depBlockRe.exec(content);
  }

  const signals = collectMatchedSignals(pkgs, 'Java');
  if (signals.frameworks.length === 0 && signals.dependencies.length === 0) {
    return null;
  }

  return {
    filePath,
    ecosystem: 'java',
    serviceName,
    serviceSlug: sanitizeServiceSlug(serviceName),
    tech: signals.tech,
    frameworks: signals.frameworks,
    dependencies: signals.dependencies,
  };
}

function parsePythonManifest(filePath: string, content: string): ParsedAppManifest | null {
  const lowerBase = filePath.replace(/\\/g, '/').toLowerCase().split('/').pop() ?? '';
  let serviceName = inferServiceNameFromPath(filePath);
  const pkgs: string[] = [];

  if (lowerBase === 'pyproject.toml') {
    const nameMatch = /^\s*name\s*=\s*["']([^"']+)["']/m.exec(content);
    if (nameMatch?.[1] !== undefined && nameMatch[1].trim() !== '') {
      serviceName = nameMatch[1].trim();
    }
    const quotedDeps = content.match(/["']([A-Za-z0-9_.-]+)(?:\[[^\]]+\])?(?:[<>!=~]=?[^"']*)?["']/g) ?? [];
    for (const token of quotedDeps) {
      const m = /^["']([A-Za-z0-9_.-]+)/.exec(token);
      if (m?.[1] !== undefined) pkgs.push(m[1]);
    }
    // Poetry-style `fastapi = "^0.115"` lines
    const kvRe = /^\s*([A-Za-z][A-Za-z0-9_-]*)\s*=\s*(?:["'][^"']+["']|\{)/gm;
    let km: RegExpExecArray | null = kvRe.exec(content);
    while (km !== null) {
      if (km[1] !== undefined) pkgs.push(km[1]);
      km = kvRe.exec(content);
    }
  } else {
    for (const rawLine of content.split(/\r?\n/)) {
      const line = rawLine.replace(/#.*$/, '').trim();
      if (line === '' || line.startsWith('-')) continue;
      const m = /^([A-Za-z0-9_.-]+)/.exec(line);
      if (m?.[1] !== undefined) pkgs.push(m[1]);
    }
  }

  const signals = collectMatchedSignals(pkgs, 'Python');
  if (signals.frameworks.length === 0 && signals.dependencies.length === 0) {
    return null;
  }

  return {
    filePath,
    ecosystem: 'python',
    serviceName,
    serviceSlug: sanitizeServiceSlug(serviceName),
    tech: signals.tech,
    frameworks: signals.frameworks,
    dependencies: signals.dependencies,
  };
}

/**
 * 统一解析主流后端应用清单（package.json / go.mod / pom.xml / pyproject.toml / requirements.txt）。
 * 纯前端或工具包清单在无后端框架与数据基础设施驱动时返回 null，杜绝误报噪声。
 */
export function parseAppManifest(filePath: string, content: string): ParsedAppManifest | null {
  const base = filePath.replace(/\\/g, '/').toLowerCase().split('/').pop() ?? '';
  if (base === 'package.json') return parsePackageJson(filePath, content);
  if (base === 'go.mod') return parseGoMod(filePath, content);
  if (base === 'pom.xml') return parsePomXml(filePath, content);
  if (base === 'pyproject.toml' || base === 'requirements.txt') {
    return parsePythonManifest(filePath, content);
  }
  return null;
}
