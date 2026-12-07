// ============================================================================
// ArchWeft Lightweight Source-Code Architecture Scanner (v0.21)
// Pure TypeScript — ZERO React, Zustand, DOM, Node.js, or AST-parser dependencies.
// Extracts high-signal HTTP routes (Spring Boot / NestJS / FastAPI / Flask /
// Gin / Echo / Fiber / Express), MQ topics (Kafka / RabbitMQ), and Redis key
// patterns from backend source files into reviewable staging candidates.
// ============================================================================

import type { CacheDataStructure } from '../schema/types';

export interface ParsedSourceEndpoint {
  method: string;
  path: string;
  framework: string;
  snippet: string;
}

export interface ParsedSourceMqTopic {
  topic: string;
  role: 'produce' | 'consume';
  brokerHint: 'Kafka' | 'RabbitMQ' | 'MQ';
  snippet: string;
}

export interface ParsedSourceRedisKey {
  keyPattern: string;
  dataStructure: CacheDataStructure;
  snippet: string;
}

export interface ParsedSourceSignals {
  endpoints: ParsedSourceEndpoint[];
  mqTopics: ParsedSourceMqTopic[];
  redisKeys: ParsedSourceRedisKey[];
}

const SOURCE_EXTS = ['.java', '.kt', '.go', '.py', '.ts', '.js', '.mjs'];

const EXCLUDED_SOURCE_PATH_SEGMENTS = [
  '/test/',
  '/tests/',
  '/__tests__/',
  '/__mocks__/',
  '/spec/',
  '/fixtures/',
  '/testdata/',
  '/generated/',
  '/gen/',
  '/pb/',
  '/migrations/',
];

/**
 * 判断仓库相对路径是否为适合轻量语义扫描的后端业务源码文件（自动过滤测试/声明/构建产物）。
 */
export function isScannableSourceFile(relPath: string): boolean {
  const norm = `/${relPath.replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase()}`;
  const base = norm.split('/').pop() ?? '';
  if (base === '' || base.endsWith('.d.ts') || base.endsWith('.min.js') || base.endsWith('.min.mjs')) {
    return false;
  }
  if (!SOURCE_EXTS.some((ext) => base.endsWith(ext))) {
    return false;
  }
  if (EXCLUDED_SOURCE_PATH_SEGMENTS.some((seg) => norm.includes(seg))) {
    return false;
  }
  if (
    /\.test\.[a-z]+$/.test(base) ||
    /\.spec\.[a-z]+$/.test(base) ||
    /_test\.(go|py)$/.test(base) ||
    /^test_.*\.py$/.test(base) ||
    /(test|tests|spec)\.(java|kt)$/.test(base)
  ) {
    return false;
  }
  return true;
}

/**
 * 快速预过滤：判断源码文本是否包含可识别的路由、MQ Topic 或 Redis Key 架构信号。
 */
export function hasSourceCodeArchitectureSignals(content: string): boolean {
  return (
    /@(?:Get|Post|Put|Delete|Patch|Request)Mapping\b/.test(content) ||
    /@(?:Controller|Get|Post|Put|Delete|Patch)\s*\(/.test(content) ||
    /@(?:app|router|bp|blueprint)\.(?:get|post|put|delete|patch|route)\s*\(/i.test(content) ||
    /\.(?:GET|POST|PUT|DELETE|PATCH)\s*\(\s*["'`]\//.test(content) ||
    /\b(?:app|router|fastify|server)\.(?:get|post|put|delete|patch)\s*\(\s*["'`]\//.test(content) ||
    /@(?:KafkaListener|RabbitListener|Cacheable)\b/.test(content) ||
    /\b(?:kafkaTemplate|rabbitTemplate|producer|consumer|channel)\.(?:send|convertAndSend|subscribe|assertQueue|sendToQueue)\b/.test(
      content,
    ) ||
    /\b(?:redisTemplate\.opsFor(?:Value|Hash|List|Set|ZSet)|(?:redis|rdb|redisClient|cacheClient)\.(?:get|set|setex|del|hget|hset|lpush|rpush|sadd|zadd))\b/i.test(
      content,
    )
  );
}

function joinRoutePath(prefix: string, subPath: string): string {
  const normPrefix = prefix.trim().replace(/\/+$/, '');
  const normSub = subPath.trim().replace(/^\/+/, '');
  let joined: string;
  if (normPrefix === '' && normSub === '') {
    joined = '/';
  } else if (normPrefix === '') {
    joined = `/${normSub}`;
  } else if (normSub === '') {
    joined = normPrefix.startsWith('/') ? normPrefix : `/${normPrefix}`;
  } else {
    const p = normPrefix.startsWith('/') ? normPrefix : `/${normPrefix}`;
    joined = `${p}/${normSub}`;
  }
  return joined.replace(/\/{2,}/g, '/');
}

function normalizeRedisKeyPattern(raw: string): string {
  return raw
    .trim()
    .replace(/\$\{[^}]+\}/g, '{id}')
    .replace(/%[sdvf]/g, '{id}')
    .replace(/\{[^}]+\}/g, (m) => m)
    .replace(/:+$/, ':{id}');
}

function isReasonableTopicOrQueueName(name: string): boolean {
  const trimmed = name.trim();
  if (trimmed.length < 2 || trimmed.length > 96) return false;
  if (/\s/.test(trimmed) || trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
    return false;
  }
  return /^[A-Za-z0-9][A-Za-z0-9._:/-]*$/.test(trimmed);
}

function isReasonableRedisKey(key: string): boolean {
  const trimmed = key.trim();
  if (trimmed.length < 3 || trimmed.length > 96) return false;
  if (/\s/.test(trimmed) || trimmed.includes('://')) return false;
  return /^[A-Za-z0-9][A-Za-z0-9._:{}$-]*$/.test(trimmed);
}

/**
 * 字符串字面量感知的单遍注释剥离器：
 * - 精准移除 // 行注释、/* 块注释 *\/（Java/Kotlin/Go/TS/JS）或 # 行注释（Python），
 * - 完整保留单引号/双引号/反引号字符串字面量（避免误伤字符串中的 "https://..."）。
 */
export function stripSourceComments(content: string, isPython: boolean): string {
  const out: string[] = [];
  let i = 0;
  const len = content.length;

  while (i < len) {
    const ch = content[i]!;
    const next = content[i + 1];

    // 字符串字面量原样保留
    if (ch === '"' || ch === "'" || (!isPython && ch === '`')) {
      const quote = ch;
      out.push(ch);
      i += 1;
      while (i < len) {
        const sc = content[i]!;
        out.push(sc);
        if (sc === '\\' && i + 1 < len) {
          out.push(content[i + 1]!);
          i += 2;
          continue;
        }
        i += 1;
        if (sc === quote) break;
      }
      continue;
    }

    if (isPython) {
      if (ch === '#') {
        while (i < len && content[i] !== '\n') i += 1;
        continue;
      }
      out.push(ch);
      i += 1;
      continue;
    }

    // C-style 行注释 //
    if (ch === '/' && next === '/') {
      i += 2;
      while (i < len && content[i] !== '\n') i += 1;
      continue;
    }

    // C-style 块注释 /* ... */
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < len) {
        if (content[i] === '*' && content[i + 1] === '/') {
          i += 2;
          break;
        }
        if (content[i] === '\n') out.push('\n');
        i += 1;
      }
      continue;
    }

    out.push(ch);
    i += 1;
  }

  return out.join('');
}

/**
 * 轻量静态扫描单个源码文件，提取 HTTP 端点、MQ Topic 与 Redis Key 候选信号。
 */
export function parseSourceCodeSignals(
  filePath: string,
  rawContent: string,
): ParsedSourceSignals {
  const lower = filePath.replace(/\\/g, '/').toLowerCase();
  const isJavaOrKt = lower.endsWith('.java') || lower.endsWith('.kt');
  const isGo = lower.endsWith('.go');
  const isPy = lower.endsWith('.py');
  const isTsOrJs = lower.endsWith('.ts') || lower.endsWith('.js') || lower.endsWith('.mjs');
  const content = stripSourceComments(rawContent, isPy);

  const endpoints: ParsedSourceEndpoint[] = [];
  const seenEndpoints = new Set<string>();
  const addEndpoint = (method: string, routePath: string, framework: string, snippet: string) => {
    const upperMethod = method.toUpperCase();
    const cleanedPath = routePath.startsWith('/') ? routePath : `/${routePath}`;
    if (cleanedPath.length > 140 || /\s/.test(cleanedPath)) return;
    const key = `${upperMethod} ${cleanedPath}`;
    if (seenEndpoints.has(key)) return;
    seenEndpoints.add(key);
    endpoints.push({
      method: upperMethod,
      path: cleanedPath,
      framework,
      snippet: snippet.trim().slice(0, 120),
    });
  };

  // 1. HTTP 路由提取
  if (isJavaOrKt) {
    // Spring Boot 类级 @RequestMapping 前缀
    let classPrefix = '';
    const classPrefixMatch =
      /@RequestMapping\s*\(\s*(?:(?:value|path)\s*=\s*)?["']([^"']+)["'][^)]*\)\s*(?:@\w+(?:\([^)]*\))?\s*)*(?:public\s+)?(?:class|interface)\b/.exec(
        content,
      );
    if (classPrefixMatch?.[1] !== undefined) {
      classPrefix = classPrefixMatch[1];
    }

    const springMappingRe =
      /@(Get|Post|Put|Delete|Patch)Mapping(?:\s*\(\s*(?:(?:value|path)\s*=\s*)?(?:["']([^"']*)["'])?[^)]*\))?/g;
    let m: RegExpExecArray | null;
    while ((m = springMappingRe.exec(content)) !== null) {
      const verb = m[1];
      if (verb === undefined) continue;
      const sub = m[2] ?? '';
      addEndpoint(verb, joinRoutePath(classPrefix, sub), 'Spring Boot', m[0]);
    }

    const reqMappingMethodRe =
      /@RequestMapping\s*\(([^)]*method\s*=\s*RequestMethod\.(GET|POST|PUT|DELETE|PATCH)[^)]*)\)/g;
    while ((m = reqMappingMethodRe.exec(content)) !== null) {
      const inner = m[1] ?? '';
      const verb = m[2];
      if (verb === undefined) continue;
      const pathMatch = /(?:(?:value|path)\s*=\s*)?["']([^"']+)["']/.exec(inner);
      const sub = pathMatch?.[1] ?? '';
      addEndpoint(verb, joinRoutePath(classPrefix, sub), 'Spring Boot', m[0]);
    }
  }

  if (isTsOrJs) {
    // NestJS @Controller + @Get/@Post...
    const controllerMatch = /@Controller\s*\(\s*(?:["'`]([^"'`]*)["'`])?\s*\)/.exec(content);
    if (controllerMatch !== null) {
      const prefix = controllerMatch[1] ?? '';
      const nestRouteRe = /@(Get|Post|Put|Delete|Patch)\s*\(\s*(?:["'`]([^"'`]*)["'`])?\s*\)/g;
      let m: RegExpExecArray | null;
      while ((m = nestRouteRe.exec(content)) !== null) {
        const verb = m[1];
        if (verb === undefined) continue;
        const sub = m[2] ?? '';
        addEndpoint(verb, joinRoutePath(prefix, sub), 'NestJS', m[0]);
      }
    }

    // Express / Fastify: router.get('/orders/:id', ...) / app.post('/api/v1/pay', ...)
    const expressRe =
      /\b(?:app|router|fastify|server)\.(get|post|put|delete|patch)\s*\(\s*["'`](\/[^"'`\s]*)["'`]/g;
    let m: RegExpExecArray | null;
    while ((m = expressRe.exec(content)) !== null) {
      const verb = m[1];
      const route = m[2];
      if (verb === undefined || route === undefined) continue;
      addEndpoint(verb, route, 'Express/Fastify', m[0]);
    }
  }

  if (isPy) {
    // FastAPI / Flask: @app.get("/items/{item_id}"), @router.post("/orders"), @app.route("/pay", methods=["POST"])
    const pyFastApiRe =
      /@(?:app|router|api_router|bp|blueprint)\.(get|post|put|delete|patch)\s*\(\s*["'](\/[^"'\s]*)["']/gi;
    let m: RegExpExecArray | null;
    while ((m = pyFastApiRe.exec(content)) !== null) {
      const verb = m[1];
      const route = m[2];
      if (verb === undefined || route === undefined) continue;
      addEndpoint(verb, route, 'FastAPI/Flask', m[0]);
    }

    const pyFlaskRouteRe =
      /@(?:app|bp|blueprint)\.route\s*\(\s*["'](\/[^"'\s]*)["']([^)]*)\)/gi;
    while ((m = pyFlaskRouteRe.exec(content)) !== null) {
      const route = m[1];
      const rest = m[2] ?? '';
      if (route === undefined) continue;
      const methodsMatch = /methods\s*=\s*\[([^\]]+)\]/.exec(rest);
      if (methodsMatch?.[1] !== undefined) {
        const verbs = Array.from(methodsMatch[1].matchAll(/["'](GET|POST|PUT|DELETE|PATCH)["']/gi)).map(
          (vm) => vm[1] ?? 'GET',
        );
        for (const v of verbs.length > 0 ? verbs : ['GET']) {
          addEndpoint(v, route, 'Flask', m[0]);
        }
      } else {
        addEndpoint('GET', route, 'Flask', m[0]);
      }
    }
  }

  if (isGo) {
    // Gin / Echo / Fiber: r.GET("/orders/:id", handler) + optional group prefix
    const groupPrefixes = new Map<string, string>();
    const groupRe = /\b([A-Za-z_][A-Za-z0-9_]*)\s*:=\s*[A-Za-z0-9_.]+\.Group\s*\(\s*["'](\/[^"'\s]*)["']/g;
    let gm: RegExpExecArray | null;
    while ((gm = groupRe.exec(content)) !== null) {
      if (gm[1] !== undefined && gm[2] !== undefined) {
        groupPrefixes.set(gm[1], gm[2]);
      }
    }

    const goRouteRe =
      /\b([A-Za-z_][A-Za-z0-9_]*)\.(GET|POST|PUT|DELETE|PATCH)\s*\(\s*["'](\/[^"'\s]*)["']/g;
    let m: RegExpExecArray | null;
    while ((m = goRouteRe.exec(content)) !== null) {
      const receiver = m[1] ?? '';
      const verb = m[2];
      const route = m[3];
      if (verb === undefined || route === undefined) continue;
      const prefix = groupPrefixes.get(receiver) ?? '';
      addEndpoint(verb, joinRoutePath(prefix, route), 'Go HTTP (Gin/Echo)', m[0]);
    }
  }

  // 2. MQ Topic / Queue 信号提取（Kafka / RabbitMQ）
  const mqTopics: ParsedSourceMqTopic[] = [];
  const seenTopics = new Set<string>();
  const addTopic = (
    topic: string,
    role: 'produce' | 'consume',
    brokerHint: 'Kafka' | 'RabbitMQ' | 'MQ',
    snippet: string,
  ) => {
    if (!isReasonableTopicOrQueueName(topic)) return;
    const key = `${role}:${topic.toLowerCase()}`;
    if (seenTopics.has(key)) return;
    seenTopics.add(key);
    mqTopics.push({ topic: topic.trim(), role, brokerHint, snippet: snippet.trim().slice(0, 120) });
  };

  let m: RegExpExecArray | null;
  const kafkaListenerRe = /@KafkaListener\s*\([^)]*topics\s*=\s*\{?\s*["']([^"']+)["']/g;
  while ((m = kafkaListenerRe.exec(content)) !== null) {
    if (m[1] !== undefined) addTopic(m[1], 'consume', 'Kafka', m[0]);
  }
  const kafkaSendRe = /\b(?:kafkaTemplate|kafkaProducer)\.send\s*\(\s*["']([^"']+)["']/g;
  while ((m = kafkaSendRe.exec(content)) !== null) {
    if (m[1] !== undefined) addTopic(m[1], 'produce', 'Kafka', m[0]);
  }
  const genericProducerSendObjRe =
    /\bproducer\.send\s*\(\s*\{\s*[^}]*\btopic\s*:\s*["'`]([^"'`]+)["'`]/g;
  while ((m = genericProducerSendObjRe.exec(content)) !== null) {
    if (m[1] !== undefined) addTopic(m[1], 'produce', 'Kafka', m[0]);
  }
  const genericConsumerSubObjRe =
    /\bconsumer\.subscribe\s*\(\s*\{\s*[^}]*\btopic\s*:\s*["'`]([^"'`]+)["'`]/g;
  while ((m = genericConsumerSubObjRe.exec(content)) !== null) {
    if (m[1] !== undefined) addTopic(m[1], 'consume', 'Kafka', m[0]);
  }
  const rabbitListenerRe = /@RabbitListener\s*\([^)]*queues\s*=\s*\{?\s*["']([^"']+)["']/g;
  while ((m = rabbitListenerRe.exec(content)) !== null) {
    if (m[1] !== undefined) addTopic(m[1], 'consume', 'RabbitMQ', m[0]);
  }
  const rabbitSendRe =
    /\b(?:rabbitTemplate\.convertAndSend|channel\.(?:sendToQueue|assertQueue))\s*\(\s*["'`]([^"'`]+)["'`]/g;
  while ((m = rabbitSendRe.exec(content)) !== null) {
    if (m[1] !== undefined) addTopic(m[1], 'produce', 'RabbitMQ', m[0]);
  }

  // 3. Redis Key Pattern 信号提取
  const redisKeys: ParsedSourceRedisKey[] = [];
  const seenRedisKeys = new Set<string>();
  const addRedisKey = (
    rawPattern: string,
    dataStructure: CacheDataStructure,
    snippet: string,
  ) => {
    const normalized = normalizeRedisKeyPattern(rawPattern);
    if (!isReasonableRedisKey(normalized)) return;
    const key = normalized.toLowerCase();
    if (seenRedisKeys.has(key)) return;
    seenRedisKeys.add(key);
    redisKeys.push({
      keyPattern: normalized,
      dataStructure,
      snippet: snippet.trim().slice(0, 120),
    });
  };

  const cacheableRe = /@Cacheable\s*\([^)]*(?:value|cacheNames)\s*=\s*\{?\s*["']([^"']+)["']/g;
  while ((m = cacheableRe.exec(content)) !== null) {
    if (m[1] !== undefined) addRedisKey(`${m[1]}:{id}`, 'string', m[0]);
  }

  const redisTemplateRe =
    /\bredisTemplate\.opsFor(Value|Hash|List|Set|ZSet)\s*\(\s*\)\.(?:get|set|put|leftPush|rightPush|add)\s*\(\s*["']([^"']+:[^"']*)["']/g;
  while ((m = redisTemplateRe.exec(content)) !== null) {
    const ops = m[1];
    const pat = m[2];
    if (ops === undefined || pat === undefined) continue;
    const ds: CacheDataStructure =
      ops === 'Hash'
        ? 'hash'
        : ops === 'List'
          ? 'list'
          : ops === 'Set'
            ? 'set'
            : ops === 'ZSet'
              ? 'zset'
              : 'string';
    addRedisKey(pat, ds, m[0]);
  }

  const redisClientRe =
    /\b(?:redis|rdb|redisClient|cacheClient)\.(get|set|setex|del|hget|hset|lpush|rpush|sadd|zadd)\s*\(\s*(?:ctx\s*,\s*)?["'`]([^"'`\s]+:[^"'`\s]*)["'`]/gi;
  while ((m = redisClientRe.exec(content)) !== null) {
    const cmd = (m[1] ?? '').toLowerCase();
    const pat = m[2];
    if (pat === undefined) continue;
    const ds: CacheDataStructure =
      cmd.startsWith('h')
        ? 'hash'
        : cmd.startsWith('l') || cmd.startsWith('r')
          ? 'list'
          : cmd.startsWith('s') && cmd !== 'set' && cmd !== 'setex'
            ? 'set'
            : cmd.startsWith('z')
              ? 'zset'
              : 'string';
    addRedisKey(pat, ds, m[0]);
  }

  return { endpoints, mqTopics, redisKeys };
}
