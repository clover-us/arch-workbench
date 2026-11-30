// ============================================================================
// Arch Workbench Kubernetes Manifest Importer (v0.8)
// Pure TypeScript — ZERO React, Zustand, DOM, or Node.js dependencies.
// Parses multi-document Kubernetes YAML (Namespace / Deployment / StatefulSet /
// DaemonSet / CronJob / Service / Ingress) into structured workloads & edges
// with calibrated inference confidence.
// ============================================================================

import yaml from 'js-yaml';
import type { EntityKind } from '../schema/types';

export type K8sConfidence = 'high' | 'medium' | 'low';

export type K8sResourceKind =
  | 'Namespace'
  | 'Deployment'
  | 'StatefulSet'
  | 'DaemonSet'
  | 'CronJob'
  | 'Service'
  | 'Ingress'
  | 'ConfigMap'
  | 'ServiceAccount';

export interface ParsedK8sWorkload {
  name: string;
  namespace: string;
  k8sKind: K8sResourceKind;
  inferredKind: EntityKind;
  deployKind?: 'Stateless' | 'Worker' | 'CronJob' | 'Daemon';
  image?: string;
  ports: string[];
  replicas?: number;
  confidence: K8sConfidence;
  rule: string;
}

export interface ParsedK8sDependency {
  sourceName: string;
  targetName: string;
  targetK8sKind?: K8sResourceKind;
  protocol: string;
  label: string;
  confidence: K8sConfidence;
  rule: string;
  evidenceSnippet?: string;
}

export interface ParsedK8sManifest {
  namespaces: string[];
  workloads: ParsedK8sWorkload[];
  dependencies: ParsedK8sDependency[];
}

function isPlainRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function readString(obj: Record<string, unknown> | undefined, key: string): string | undefined {
  if (obj === undefined) return undefined;
  const val = obj[key];
  return typeof val === 'string' && val.trim() !== '' ? val.trim() : undefined;
}

function readNumber(obj: Record<string, unknown> | undefined, key: string): number | undefined {
  if (obj === undefined) return undefined;
  const val = obj[key];
  return typeof val === 'number' && Number.isFinite(val) ? val : undefined;
}

function inferEntityKindFromK8s(name: string, image?: string, k8sKind?: string): EntityKind {
  if (k8sKind === 'Namespace') return 'domain';
  if (k8sKind === 'Ingress') return 'gateway';
  const haystack = `${name} ${image ?? ''}`.toLowerCase();
  if (/(postgres|mysql|mariadb|mongo|clickhouse|tidb|cockroach|oracle|mssql|\bdb\b|-db$|_db$)/.test(haystack)) {
    return 'database';
  }
  if (/(redis|valkey|memcached|dragonfly|cache)/.test(haystack)) {
    return 'cache';
  }
  if (/(kafka|redpanda|rabbitmq|nats|pulsar|rocketmq|event[-_]?bus|\bmq\b)/.test(haystack)) {
    return 'queue';
  }
  if (/(envoy|nginx|traefik|kong|apisix|haproxy|gateway|ingress|\bgw\b)/.test(haystack)) {
    return 'gateway';
  }
  return 'service';
}

function extractPodSpec(doc: Record<string, unknown>): Record<string, unknown> | undefined {
  const spec = isPlainRecord(doc['spec']) ? doc['spec'] : undefined;
  if (spec === undefined) return undefined;

  // CronJob: spec.jobTemplate.spec.template.spec
  const jobTemplate = isPlainRecord(spec['jobTemplate']) ? spec['jobTemplate'] : undefined;
  const jobSpec = jobTemplate !== undefined && isPlainRecord(jobTemplate['spec']) ? jobTemplate['spec'] : undefined;
  const templateObj =
    (jobSpec !== undefined && isPlainRecord(jobSpec['template']) ? jobSpec['template'] : undefined) ??
    (isPlainRecord(spec['template']) ? spec['template'] : undefined);

  return templateObj !== undefined && isPlainRecord(templateObj['spec'])
    ? templateObj['spec']
    : undefined;
}

function extractContainers(doc: Record<string, unknown>): Record<string, unknown>[] {
  const podSpec = extractPodSpec(doc);
  if (podSpec === undefined || !Array.isArray(podSpec['containers'])) return [];

  return podSpec['containers'].filter((c): c is Record<string, unknown> => isPlainRecord(c));
}

function extractConfigMapRefs(
  doc: Record<string, unknown>,
  containers: Record<string, unknown>[],
): Array<{ configMapName: string; rule: string; label: string; snippet: string }> {
  const refs: Array<{ configMapName: string; rule: string; label: string; snippet: string }> = [];
  const seen = new Set<string>();
  const addRef = (cmName: string, rule: string, label: string, snippet: string): void => {
    const key = `${cmName}:${label}`;
    if (seen.has(key)) return;
    seen.add(key);
    refs.push({ configMapName: cmName, rule, label, snippet });
  };

  for (const container of containers) {
    // 1. envFrom[].configMapRef.name
    if (Array.isArray(container['envFrom'])) {
      for (const item of container['envFrom']) {
        if (!isPlainRecord(item)) continue;
        const cmRef = isPlainRecord(item['configMapRef']) ? item['configMapRef'] : undefined;
        const cmName = readString(cmRef, 'name');
        if (cmName !== undefined) {
          addRef(cmName, 'k8s.envFrom.configMapRef', 'envFrom', `envFrom.configMapRef: ${cmName}`);
        }
      }
    }
    // 2. env[].valueFrom.configMapKeyRef.name
    if (Array.isArray(container['env'])) {
      for (const item of container['env']) {
        if (!isPlainRecord(item)) continue;
        const valFrom = isPlainRecord(item['valueFrom']) ? item['valueFrom'] : undefined;
        const cmKeyRef = valFrom !== undefined && isPlainRecord(valFrom['configMapKeyRef'])
          ? valFrom['configMapKeyRef']
          : undefined;
        const cmName = readString(cmKeyRef, 'name');
        if (cmName !== undefined) {
          const envName = readString(item, 'name') ?? 'ENV';
          addRef(cmName, 'k8s.env.configMapKeyRef', 'configMapKeyRef', `${envName} <- ${cmName}`);
        }
      }
    }
  }

  // 3. podSpec.volumes[].configMap.name
  const podSpec = extractPodSpec(doc);
  if (podSpec !== undefined && Array.isArray(podSpec['volumes'])) {
    for (const vol of podSpec['volumes']) {
      if (!isPlainRecord(vol)) continue;
      const cm = isPlainRecord(vol['configMap']) ? vol['configMap'] : undefined;
      const cmName = readString(cm, 'name');
      if (cmName !== undefined) {
        addRef(cmName, 'k8s.volume.configMap', 'mount', `volume.configMap: ${cmName}`);
      }
    }
  }

  return refs;
}

function extractServiceAccountName(doc: Record<string, unknown>): string | undefined {
  const podSpec = extractPodSpec(doc);
  if (podSpec === undefined) return undefined;
  return readString(podSpec, 'serviceAccountName') ?? readString(podSpec, 'serviceAccount');
}

function extractEnvPairs(containers: Record<string, unknown>[]): Array<{ name: string; value: string }> {
  const out: Array<{ name: string; value: string }> = [];
  for (const container of containers) {
    const rawEnv = container['env'];
    if (!Array.isArray(rawEnv)) continue;
    for (const item of rawEnv) {
      if (!isPlainRecord(item)) continue;
      const envName = readString(item, 'name');
      const envVal = readString(item, 'value');
      if (envName !== undefined && envVal !== undefined) {
        out.push({ name: envName, value: envVal });
      }
    }
  }
  return out;
}

function extractContainerPorts(containers: Record<string, unknown>[]): string[] {
  const ports: string[] = [];
  for (const container of containers) {
    const rawPorts = container['ports'];
    if (!Array.isArray(rawPorts)) continue;
    for (const item of rawPorts) {
      if (!isPlainRecord(item)) continue;
      const cp = readNumber(item, 'containerPort');
      if (cp !== undefined) {
        ports.push(String(cp));
      }
    }
  }
  return Array.from(new Set(ports));
}

function inferProtocolFromEnv(envName: string, envValue: string, targetKind: EntityKind): string {
  const lower = `${envName} ${envValue}`.toLowerCase();
  // 优先识别明确的数据存储 / 缓存 / 队列协议，避免 REDIS_ADDR / DB_ADDR 被泛化 _addr 误判为 gRPC
  if (lower.includes('postgres') || lower.includes(':5432')) return 'PostgreSQL';
  if (lower.includes('mysql') || lower.includes(':3306')) return 'MySQL';
  if (lower.includes('redis') || lower.includes(':6379') || targetKind === 'cache') return 'Redis';
  if (
    lower.includes('kafka') ||
    lower.includes(':9092') ||
    lower.includes('amqp') ||
    targetKind === 'queue'
  ) {
    return 'Kafka/MQ';
  }
  if (
    lower.includes('grpc') ||
    lower.includes(':5005') ||
    lower.includes(':9090') ||
    lower.includes('_addr')
  ) {
    return 'gRPC';
  }
  if (lower.includes('http://') || lower.includes('https://') || lower.includes(':8080')) {
    return 'HTTP';
  }
  switch (targetKind) {
    case 'database':
      return 'SQL';
    default:
      return 'gRPC / HTTP';
  }
}

/**
 * 解析单文档或多文档（--- 分隔）Kubernetes Manifest YAML
 */
export function parseK8sManifests(rawYaml: string): ParsedK8sManifest {
  let docs: unknown[] = [];
  try {
    yaml.loadAll(rawYaml, (doc) => {
      if (doc !== null && doc !== undefined) {
        docs.push(doc);
      }
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`Kubernetes Manifest YAML 解析失败：${msg}`);
  }

  // 解包 kubectl get all -o yaml 产出的 kind: List（items: [...]）
  const flatDocs: Record<string, unknown>[] = [];
  for (const rawDoc of docs) {
    if (!isPlainRecord(rawDoc)) continue;
    if (readString(rawDoc, 'kind') === 'List' && Array.isArray(rawDoc['items'])) {
      for (const item of rawDoc['items']) {
        if (isPlainRecord(item)) flatDocs.push(item);
      }
    } else {
      flatDocs.push(rawDoc);
    }
  }

  const namespaceSet = new Set<string>();
  // 以 `${namespace}/${name}` 为主索引，彻底防止跨 Namespace 同名 Workload/ConfigMap/ServiceAccount 互相覆盖
  const workloadMap = new Map<string, ParsedK8sWorkload>();
  const labelToWorkload = new Map<string, string>(); // key: `${ns}/${labelVal}` -> `${ns}/${workloadName}`
  const serviceToWorkload = new Map<string, string>(); // key: `${ns}/${svcName}` -> `${ns}/${workloadName}`
  const envByWorkload = new Map<string, { ns: string; name: string; pairs: Array<{ name: string; value: string }> }>();
  const dependencies: ParsedK8sDependency[] = [];

  const pendingServices: Array<{
    name: string;
    namespace: string;
    selectorApp?: string;
    targetWorkload: string;
    ports: string[];
  }> = [];
  const pendingIngresses: Array<{
    name: string;
    namespace: string;
    routes: Array<{ pathStr: string; backendName: string }>;
  }> = [];

  // Pass 1：先收集全部 Namespace / Deployment / StatefulSet / DaemonSet / CronJob / ConfigMap / ServiceAccount，并暂存 Service 与 Ingress
  for (const rawDoc of flatDocs) {
    const kind = readString(rawDoc, 'kind');
    const apiVersion = readString(rawDoc, 'apiVersion');
    if (kind === undefined || apiVersion === undefined) continue;

    const metadata = isPlainRecord(rawDoc['metadata']) ? rawDoc['metadata'] : undefined;
    const name = readString(metadata, 'name');
    if (name === undefined) continue;
    const namespace = readString(metadata, 'namespace') ?? 'default';

    if (kind === 'Namespace') {
      namespaceSet.add(name);
      workloadMap.set(`ns:${name}`, {
        name,
        namespace: name,
        k8sKind: 'Namespace',
        inferredKind: 'domain',
        ports: [],
        confidence: 'high',
        rule: 'k8s.Namespace',
      });
      continue;
    }

    if (namespace !== 'default') {
      namespaceSet.add(namespace);
    }

    const nsKey = `${namespace}/${name}`;

    if (
      kind === 'Deployment' ||
      kind === 'StatefulSet' ||
      kind === 'DaemonSet' ||
      kind === 'CronJob'
    ) {
      const containers = extractContainers(rawDoc);
      const primaryImage = containers.length > 0 ? readString(containers[0], 'image') : undefined;
      const ports = extractContainerPorts(containers);
      const spec = isPlainRecord(rawDoc['spec']) ? rawDoc['spec'] : undefined;
      const replicas = readNumber(spec, 'replicas');
      const inferredKind = inferEntityKindFromK8s(name, primaryImage, kind);

      const entry: ParsedK8sWorkload = {
        name,
        namespace,
        k8sKind: kind,
        inferredKind,
        deployKind:
          kind === 'CronJob' ? 'CronJob' : kind === 'DaemonSet' ? 'Daemon' : 'Stateless',
        ports,
        confidence: 'high',
        rule: `k8s.${kind}`,
      };
      if (primaryImage !== undefined) entry.image = primaryImage;
      if (replicas !== undefined) entry.replicas = replicas;

      workloadMap.set(nsKey, entry);
      envByWorkload.set(nsKey, { ns: namespace, name, pairs: extractEnvPairs(containers) });

      // 记录 Pod Template 标签（app / app.kubernetes.io/name）到 Workload 的反向索引，确保 Service selector 命中别名 Deployment
      const podTemplate = spec !== undefined && isPlainRecord(spec['template']) ? spec['template'] : undefined;
      const podMeta =
        podTemplate !== undefined && isPlainRecord(podTemplate['metadata'])
          ? podTemplate['metadata']
          : undefined;
      const podLabels =
        podMeta !== undefined && isPlainRecord(podMeta['labels']) ? podMeta['labels'] : undefined;
      const podAppLabel =
        readString(podLabels, 'app') ?? readString(podLabels, 'app.kubernetes.io/name');
      if (podAppLabel !== undefined) {
        labelToWorkload.set(`${namespace}/${podAppLabel}`, nsKey);
      }

      // 提取 ConfigMap 引用（envFrom / configMapKeyRef / volumes）
      for (const cmRef of extractConfigMapRefs(rawDoc, containers)) {
        dependencies.push({
          sourceName: name,
          targetName: cmRef.configMapName,
          targetK8sKind: 'ConfigMap',
          protocol: 'ConfigMap',
          label: cmRef.label,
          confidence: 'high',
          rule: cmRef.rule,
          evidenceSnippet: cmRef.snippet,
        });
      }

      // 提取 ServiceAccount 绑定
      const saName = extractServiceAccountName(rawDoc);
      if (saName !== undefined && saName !== 'default') {
        dependencies.push({
          sourceName: name,
          targetName: saName,
          targetK8sKind: 'ServiceAccount',
          protocol: 'RBAC',
          label: 'serviceAccount',
          confidence: 'high',
          rule: 'k8s.pod.serviceAccountName',
          evidenceSnippet: `serviceAccountName: ${saName}`,
        });
      }
      continue;
    }

    if (kind === 'ConfigMap') {
      workloadMap.set(`cm:${nsKey}`, {
        name,
        namespace,
        k8sKind: 'ConfigMap',
        inferredKind: 'component',
        ports: [],
        confidence: 'high',
        rule: 'k8s.ConfigMap',
      });
      continue;
    }

    if (kind === 'ServiceAccount') {
      workloadMap.set(`sa:${nsKey}`, {
        name,
        namespace,
        k8sKind: 'ServiceAccount',
        inferredKind: 'component',
        ports: [],
        confidence: 'high',
        rule: 'k8s.ServiceAccount',
      });
      continue;
    }

    if (kind === 'Service') {
      const spec = isPlainRecord(rawDoc['spec']) ? rawDoc['spec'] : undefined;
      const selector =
        spec !== undefined && isPlainRecord(spec['selector']) ? spec['selector'] : undefined;
      const appLabel = readString(selector, 'app') ?? readString(selector, 'app.kubernetes.io/name');
      const targetWorkload = appLabel ?? name;

      const svcPorts: string[] = [];
      if (spec !== undefined && Array.isArray(spec['ports'])) {
        for (const p of spec['ports']) {
          if (!isPlainRecord(p)) continue;
          const portNum = readNumber(p, 'port');
          if (portNum !== undefined) svcPorts.push(String(portNum));
        }
      }
      pendingServices.push({
        name,
        namespace,
        ...(appLabel !== undefined ? { selectorApp: appLabel } : {}),
        targetWorkload,
        ports: svcPorts,
      });
      continue;
    }

    if (kind === 'Ingress') {
      workloadMap.set(`ing:${nsKey}`, {
        name,
        namespace,
        k8sKind: 'Ingress',
        inferredKind: 'gateway',
        ports: ['80', '443'],
        confidence: 'high',
        rule: 'k8s.Ingress',
      });

      const routes: Array<{ pathStr: string; backendName: string }> = [];
      const spec = isPlainRecord(rawDoc['spec']) ? rawDoc['spec'] : undefined;
      const rules = spec !== undefined && Array.isArray(spec['rules']) ? spec['rules'] : [];
      for (const ruleObj of rules) {
        if (!isPlainRecord(ruleObj)) continue;
        const http = isPlainRecord(ruleObj['http']) ? ruleObj['http'] : undefined;
        const paths = http !== undefined && Array.isArray(http['paths']) ? http['paths'] : [];
        for (const p of paths) {
          if (!isPlainRecord(p)) continue;
          const pathStr = readString(p, 'path') ?? '/';
          const backend = isPlainRecord(p['backend']) ? p['backend'] : undefined;
          const svc =
            backend !== undefined && isPlainRecord(backend['service'])
              ? backend['service']
              : undefined;
          const backendName = readString(svc, 'name') ?? readString(backend, 'serviceName');
          if (backendName !== undefined) {
            routes.push({ pathStr, backendName });
          }
        }
      }
      pendingIngresses.push({ name, namespace, routes });
    }
  }

  // Pass 2A：绑定全部 Service 端口与目标 Workload（彻底消除 Helm Manifest 中 Service 排在 Deployment 之前的顺序依赖）
  for (const svc of pendingServices) {
    const svcNsKey = `${svc.namespace}/${svc.name}`;
    const targetNsKey =
      (svc.selectorApp !== undefined
        ? labelToWorkload.get(`${svc.namespace}/${svc.selectorApp}`)
        : undefined) ?? `${svc.namespace}/${svc.targetWorkload}`;
    serviceToWorkload.set(svcNsKey, targetNsKey);

    const existing = workloadMap.get(targetNsKey);
    if (existing !== undefined) {
      existing.ports = Array.from(new Set([...existing.ports, ...svc.ports]));
    } else if (!workloadMap.has(svcNsKey)) {
      workloadMap.set(svcNsKey, {
        name: svc.name,
        namespace: svc.namespace,
        k8sKind: 'Service',
        inferredKind: inferEntityKindFromK8s(svc.name, undefined, 'Service'),
        ports: svc.ports,
        confidence: 'medium',
        rule: 'k8s.Service (standalone)',
      });
    }
  }

  // Pass 2B：绑定全部 Ingress 路由后端（彻底消除 Ingress 排在 Service 之前的映射遗漏）
  for (const ing of pendingIngresses) {
    for (const r of ing.routes) {
      const targetNsKey = serviceToWorkload.get(`${ing.namespace}/${r.backendName}`);
      const resolvedWorkload =
        targetNsKey !== undefined ? workloadMap.get(targetNsKey) : undefined;
      const resolvedTarget =
        resolvedWorkload?.name ??
        (targetNsKey !== undefined ? targetNsKey.slice(targetNsKey.indexOf('/') + 1) : r.backendName);
      dependencies.push({
        sourceName: ing.name,
        targetName: resolvedTarget,
        protocol: 'HTTP',
        label: `route ${r.pathStr}`,
        confidence: 'high',
        rule: 'k8s.Ingress.backend',
        evidenceSnippet: `${r.pathStr} -> ${r.backendName}`,
      });
    }
  }

  // Pass 3：解析 Deployment/StatefulSet 环境变量中指向其他 K8s Service / Workload 的依赖关系（外层预编译正则）
  const knownTargets = new Map<string, { canonical: string; kind: EntityKind; re: RegExp }>();
  const registerTarget = (alias: string, canonical: string, kind: EntityKind): void => {
    const aliasLower = alias.toLowerCase();
    if (aliasLower.length < 3 || knownTargets.has(aliasLower)) return;
    const escaped = aliasLower.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    knownTargets.set(aliasLower, {
      canonical,
      kind,
      re: new RegExp(`(^|[^a-z0-9_-])${escaped}([:./]|$|[^a-z0-9_-])`),
    });
  };

  for (const w of workloadMap.values()) {
    if (w.k8sKind === 'Namespace' || w.k8sKind === 'ConfigMap' || w.k8sKind === 'ServiceAccount') {
      continue;
    }
    registerTarget(w.name, w.name, w.inferredKind);
  }
  for (const [svcNsKey, targetNsKey] of serviceToWorkload.entries()) {
    const svcName = svcNsKey.slice(svcNsKey.indexOf('/') + 1);
    const resolved = workloadMap.get(targetNsKey);
    const fallbackName = targetNsKey.slice(targetNsKey.indexOf('/') + 1);
    registerTarget(
      svcName,
      resolved?.name ?? fallbackName,
      resolved?.inferredKind ?? inferEntityKindFromK8s(svcName),
    );
  }

  const seenDepKey = new Set<string>(
    dependencies.map((d) => `${d.sourceName}->${d.targetName}`),
  );

  for (const { name: sourceName, pairs: envPairs } of envByWorkload.values()) {
    for (const pair of envPairs) {
      const valLower = pair.value.toLowerCase();
      for (const targetInfo of knownTargets.values()) {
        if (targetInfo.canonical === sourceName) continue;
        if (!targetInfo.re.test(valLower)) continue;

        const depKey = `${sourceName}->${targetInfo.canonical}`;
        if (seenDepKey.has(depKey)) continue;
        seenDepKey.add(depKey);

        const hasExplicitSchemeOrPort =
          /:\/\//.test(pair.value) || /:\d{2,5}/.test(pair.value) || /_ADDR$|_URL$|_HOST$/i.test(pair.name);
        dependencies.push({
          sourceName,
          targetName: targetInfo.canonical,
          protocol: inferProtocolFromEnv(pair.name, pair.value, targetInfo.kind),
          label: pair.name.toLowerCase().replace(/_(addr|url|host|service)$/i, ''),
          confidence: hasExplicitSchemeOrPort ? 'high' : 'medium',
          rule: hasExplicitSchemeOrPort ? 'k8s.env.endpoint_ref' : 'k8s.env.hostname_hint',
          evidenceSnippet: `${pair.name}=${pair.value}`,
        });
      }
    }
  }

  return {
    namespaces: Array.from(namespaceSet).sort(),
    workloads: Array.from(workloadMap.values()),
    dependencies,
  };
}

export const SAMPLE_K8S_MANIFEST = `apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: storefront-ingress
  namespace: commerce
spec:
  rules:
    - http:
        paths:
          - path: /api/checkout
            backend:
              service:
                name: checkout-service
                port:
                  number: 8080
---
apiVersion: apps/v1
kind: Deployment
metadata:
  name: checkout-service
  namespace: commerce
spec:
  replicas: 3
  template:
    spec:
      containers:
        - name: server
          image: ghcr.io/demo/checkout-service:v1.4
          ports:
            - containerPort: 8080
          env:
            - name: SHIPPING_SERVICE_ADDR
              value: shipping-service:50051
            - name: REDIS_CART_URL
              value: redis://redis-cart:6379
---
apiVersion: apps/v1
kind: Deployment
metadata:
  name: shipping-service
  namespace: commerce
spec:
  replicas: 2
  template:
    spec:
      containers:
        - name: server
          image: ghcr.io/demo/shipping-service:v1.2
          ports:
            - containerPort: 50051
---
apiVersion: apps/v1
kind: StatefulSet
metadata:
  name: redis-cart
  namespace: commerce
spec:
  replicas: 1
  template:
    spec:
      containers:
        - name: redis
          image: redis:7-alpine
          ports:
            - containerPort: 6379
`;
