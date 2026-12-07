// ============================================================================
// Arch Workbench MCP Policy & Access Control Engine
// Pure TypeScript — ZERO React, Zustand, DOM, or Node.js dependencies.
// ============================================================================

import {
  normalizeModelingDepth,
  type ArchitectureModelingDepth,
} from '../engine/completenessHints';
import {
  getToolMeta,
  type McpPermissionLevel,
  type McpProjectPermissionSetting,
  type McpToolRisk,
} from './toolCatalog';

export type { ArchitectureModelingDepth };

export type McpUnknownProjectPolicy = 'inherit_global' | 'deny';

export type McpInstallSource = 'bundled' | 'github' | 'npm';

export interface McpProjectAccessRule {
  id: string;
  name: string;
  rootDir: string;
  visible: boolean;
  permission: McpProjectPermissionSetting;
}

export interface McpRuntimeConfig {
  /** 单次工具调用超时（秒），0 表示不限时 */
  timeoutSec: number;
  /** 单次响应文本最大字符上限（防止超大输出撑爆上下文） */
  maxResponseChars: number;
  /** 本地审计日志保留条数 */
  auditMaxEntries: number;
  /** 向外部 AI 返回表列/契约时自动遮蔽 sensitive: true 的默认值与示例 */
  maskSensitiveFields: boolean;
  /** 是否开放 MCP Prompts 原语 */
  promptsEnabled: boolean;
  /** 是否开放 arch:// 只读资源 */
  resourcesEnabled: boolean;
  /** 是否向 AI 推荐/提示写操作先使用 dryRun */
  preferDryRunHint: boolean;
  /** AI 建模默认深度档位：compact（精简）| standard（完整，默认）| detailed（详细） */
  defaultModelingDepth: ArchitectureModelingDepth;
}

export interface McpHttpConfig {
  enabled: boolean;
  /** 仅允许本机回环地址，防止局域网越权暴露 */
  host: '127.0.0.1';
  port: number;
  autoStart: boolean;
  authToken: string;
}

export interface McpPolicyConfig {
  schemaVersion: 1;
  updatedAt: number;
  globalPermission: McpPermissionLevel;
  unknownProjectPolicy: McpUnknownProjectPolicy;
  disabledTools: string[];
  disabledToolsets: string[];
  runtime: McpRuntimeConfig;
  http: McpHttpConfig;
  projects: Record<string, McpProjectAccessRule>;
}

export interface EffectiveProjectAccess {
  visible: boolean;
  permission: McpPermissionLevel;
  source:
    | 'cli_readonly'
    | 'project_hidden'
    | 'project_override'
    | 'global_default'
    | 'unknown_blocked';
  matchedRule?: McpProjectAccessRule;
}

export interface ToolAccessDecision {
  allowed: boolean;
  reason?: string;
  blockedBy?:
    | 'unknown_tool'
    | 'disabled_tool'
    | 'disabled_toolset'
    | 'permission_level'
    | 'project_hidden';
}

export interface McpAuditEntry {
  ts: number;
  transport: 'stdio' | 'http';
  projectId: string | null;
  projectName: string | null;
  tool: string;
  risk: McpToolRisk | 'unknown';
  status: 'ok' | 'error' | 'denied';
  durationMs: number;
  summary?: string;
  error?: string;
}

export const DEFAULT_MCP_RUNTIME_CONFIG: McpRuntimeConfig = {
  timeoutSec: 30,
  maxResponseChars: 200_000,
  auditMaxEntries: 500,
  maskSensitiveFields: true,
  promptsEnabled: true,
  resourcesEnabled: true,
  preferDryRunHint: true,
  defaultModelingDepth: 'standard',
};

export const DEFAULT_MCP_HTTP_CONFIG: McpHttpConfig = {
  enabled: false,
  host: '127.0.0.1',
  port: 38410,
  autoStart: false,
  authToken: '',
};

export function createDefaultMcpPolicy(): McpPolicyConfig {
  return {
    schemaVersion: 1,
    updatedAt: 0,
    globalPermission: 'safe_write',
    unknownProjectPolicy: 'inherit_global',
    disabledTools: [],
    disabledToolsets: [],
    runtime: { ...DEFAULT_MCP_RUNTIME_CONFIG },
    http: { ...DEFAULT_MCP_HTTP_CONFIG },
    projects: {},
  };
}

export function normalizeMcpPath(raw: string): string {
  const unified = raw.trim().replace(/\\/g, '/').replace(/\/+$/, '');
  const withoutArch = unified.toLowerCase().endsWith('/.arch')
    ? unified.slice(0, -6)
    : unified;
  return withoutArch.toLowerCase();
}

const PERMISSION_RANK: Record<McpPermissionLevel, number> = {
  deny: 0,
  read_only: 1,
  safe_write: 2,
  full_access: 3,
};

export function minPermissionLevel(
  a: McpPermissionLevel,
  b: McpPermissionLevel,
): McpPermissionLevel {
  return PERMISSION_RANK[a] <= PERMISSION_RANK[b] ? a : b;
}

export function isRiskAllowedByPermission(
  risk: McpToolRisk,
  permission: McpPermissionLevel,
): boolean {
  switch (permission) {
    case 'deny':
      return false;
    case 'read_only':
      return risk === 'read';
    case 'safe_write':
      return risk === 'read' || risk === 'write';
    case 'full_access':
      return true;
  }
}

export function formatPermissionLabel(level: McpPermissionLevel): string {
  switch (level) {
    case 'deny':
      return '禁止访问';
    case 'read_only':
      return '只读';
    case 'safe_write':
      return '安全读写';
    case 'full_access':
      return '完全访问';
  }
}

export function formatRiskLabel(risk: McpToolRisk): string {
  switch (risk) {
    case 'read':
      return '读';
    case 'write':
      return '写';
    case 'high':
      return '高危';
  }
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function parsePermissionLevel(
  raw: unknown,
  fallback: McpPermissionLevel,
): McpPermissionLevel {
  if (
    raw === 'deny' ||
    raw === 'read_only' ||
    raw === 'safe_write' ||
    raw === 'full_access'
  ) {
    return raw;
  }
  return fallback;
}

function parseProjectPermissionSetting(
  raw: unknown,
): McpProjectPermissionSetting {
  if (
    raw === 'inherit' ||
    raw === 'deny' ||
    raw === 'read_only' ||
    raw === 'safe_write' ||
    raw === 'full_access'
  ) {
    return raw;
  }
  return 'inherit';
}

function clampInt(raw: unknown, fallback: number, min: number, max: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return fallback;
  return Math.max(min, Math.min(max, Math.round(raw)));
}

/**
 * 容错解析 `~/.arch-workbench/mcp-policy.json`，任意缺损字段安全回退默认值，永不抛异常。
 */
export function parseMcpPolicyConfig(raw: unknown): McpPolicyConfig {
  const def = createDefaultMcpPolicy();
  if (!isRecord(raw)) return def;

  const disabledTools = Array.isArray(raw['disabledTools'])
    ? Array.from(
        new Set(
          raw['disabledTools'].filter((item): item is string => typeof item === 'string' && item.trim() !== ''),
        ),
      )
    : [];
  const disabledToolsets = Array.isArray(raw['disabledToolsets'])
    ? Array.from(
        new Set(
          raw['disabledToolsets'].filter((item): item is string => typeof item === 'string' && item.trim() !== ''),
        ),
      )
    : [];

  const rawRuntime = isRecord(raw['runtime']) ? raw['runtime'] : {};
  const runtime: McpRuntimeConfig = {
    timeoutSec: clampInt(rawRuntime['timeoutSec'], def.runtime.timeoutSec, 0, 600),
    maxResponseChars: clampInt(
      rawRuntime['maxResponseChars'],
      def.runtime.maxResponseChars,
      10_000,
      2_000_000,
    ),
    auditMaxEntries: clampInt(
      rawRuntime['auditMaxEntries'],
      def.runtime.auditMaxEntries,
      50,
      5_000,
    ),
    maskSensitiveFields:
      typeof rawRuntime['maskSensitiveFields'] === 'boolean'
        ? rawRuntime['maskSensitiveFields']
        : def.runtime.maskSensitiveFields,
    promptsEnabled:
      typeof rawRuntime['promptsEnabled'] === 'boolean'
        ? rawRuntime['promptsEnabled']
        : def.runtime.promptsEnabled,
    resourcesEnabled:
      typeof rawRuntime['resourcesEnabled'] === 'boolean'
        ? rawRuntime['resourcesEnabled']
        : def.runtime.resourcesEnabled,
    preferDryRunHint:
      typeof rawRuntime['preferDryRunHint'] === 'boolean'
        ? rawRuntime['preferDryRunHint']
        : def.runtime.preferDryRunHint,
    defaultModelingDepth: normalizeModelingDepth(
      rawRuntime['defaultModelingDepth'],
      def.runtime.defaultModelingDepth,
    ),
  };

  const rawHttp = isRecord(raw['http']) ? raw['http'] : {};
  const http: McpHttpConfig = {
    enabled: rawHttp['enabled'] === true,
    host: '127.0.0.1',
    port: clampInt(rawHttp['port'], def.http.port, 1024, 65535),
    autoStart: rawHttp['autoStart'] === true,
    authToken:
      typeof rawHttp['authToken'] === 'string' ? rawHttp['authToken'].trim() : '',
  };

  const projects: Record<string, McpProjectAccessRule> = {};
  if (isRecord(raw['projects'])) {
    for (const [key, item] of Object.entries(raw['projects'])) {
      if (!isRecord(item)) continue;
      const id = typeof item['id'] === 'string' && item['id'].trim() !== '' ? item['id'].trim() : key;
      const rootDir =
        typeof item['rootDir'] === 'string' ? item['rootDir'].trim() : '';
      if (id === '' || rootDir === '') continue;
      const name =
        typeof item['name'] === 'string' && item['name'].trim() !== ''
          ? item['name'].trim()
          : id;
      projects[id] = {
        id,
        name,
        rootDir,
        visible: item['visible'] !== false,
        permission: parseProjectPermissionSetting(item['permission']),
      };
    }
  }

  return {
    schemaVersion: 1,
    updatedAt: typeof raw['updatedAt'] === 'number' && Number.isFinite(raw['updatedAt'])
      ? raw['updatedAt']
      : 0,
    globalPermission: parsePermissionLevel(raw['globalPermission'], def.globalPermission),
    unknownProjectPolicy:
      raw['unknownProjectPolicy'] === 'deny' ? 'deny' : 'inherit_global',
    disabledTools,
    disabledToolsets,
    runtime,
    http,
    projects,
  };
}

/**
 * 按项目 ID 或归一化磁盘路径查找匹配的项目权限规则。
 */
export function findProjectAccessRule(
  policy: McpPolicyConfig,
  selector: { projectId?: string | null; rootDir?: string | null },
): McpProjectAccessRule | undefined {
  if (
    selector.projectId !== undefined &&
    selector.projectId !== null &&
    selector.projectId.trim() !== ''
  ) {
    const byId = policy.projects[selector.projectId.trim()];
    if (byId !== undefined) return byId;
  }
  if (
    selector.rootDir !== undefined &&
    selector.rootDir !== null &&
    selector.rootDir.trim() !== ''
  ) {
    const normTarget = normalizeMcpPath(selector.rootDir);
    for (const rule of Object.values(policy.projects)) {
      if (normalizeMcpPath(rule.rootDir) === normTarget) {
        return rule;
      }
    }
  }
  return undefined;
}

/**
 * 解析某项目在当前策略与 CLI `--readonly` Ceiling 下的最终生效权限。
 * `--readonly` 永远作为只收紧不放宽的最高安全上限。
 */
export function resolveEffectiveProjectAccess(
  policy: McpPolicyConfig,
  selector: { projectId?: string | null; rootDir?: string | null },
  cliReadOnlyCeiling = false,
): EffectiveProjectAccess {
  const matched = findProjectAccessRule(policy, selector);
  const ceiling: McpPermissionLevel = cliReadOnlyCeiling ? 'read_only' : 'full_access';

  if (matched === undefined) {
    if (policy.unknownProjectPolicy === 'deny') {
      return {
        visible: false,
        permission: 'deny',
        source: 'unknown_blocked',
      };
    }
    const basePerm = policy.globalPermission;
    const effective = minPermissionLevel(basePerm, ceiling);
    return {
      visible: effective !== 'deny',
      permission: effective,
      source:
        cliReadOnlyCeiling && effective !== basePerm
          ? 'cli_readonly'
          : 'global_default',
    };
  }

  if (!matched.visible) {
    return {
      visible: false,
      permission: 'deny',
      source: 'project_hidden',
      matchedRule: matched,
    };
  }

  const basePerm =
    matched.permission === 'inherit' ? policy.globalPermission : matched.permission;
  const effective = minPermissionLevel(basePerm, ceiling);
  const source: EffectiveProjectAccess['source'] =
    cliReadOnlyCeiling && effective !== basePerm
      ? 'cli_readonly'
      : matched.permission === 'inherit'
        ? 'global_default'
        : 'project_override';

  return {
    visible: effective !== 'deny',
    permission: effective,
    source,
    matchedRule: matched,
  };
}

/**
 * 裁决单个 MCP 工具在当前策略与目标项目有效权限下是否允许调用。
 */
export function evaluateToolAccess(
  policy: McpPolicyConfig,
  toolName: string,
  effectiveAccess: EffectiveProjectAccess,
): ToolAccessDecision {
  const meta = getToolMeta(toolName);
  if (meta === undefined) {
    return {
      allowed: false,
      blockedBy: 'unknown_tool',
      reason: `Unknown tool: ${toolName}`,
    };
  }

  if (policy.disabledToolsets.includes(meta.toolsetId)) {
    return {
      allowed: false,
      blockedBy: 'disabled_toolset',
      reason: `Tool "${toolName}" is disabled because its toolset (${meta.toolsetId}) is turned off in MCP Capabilities.`,
    };
  }

  if (policy.disabledTools.includes(toolName)) {
    return {
      allowed: false,
      blockedBy: 'disabled_tool',
      reason: `Tool "${toolName}" is turned off in MCP Capabilities.`,
    };
  }

  // 全局枚举项目工具不受单项目隐藏影响，但仍要求全局不是 deny
  if (meta.globalScope === true) {
    if (policy.globalPermission === 'deny' && Object.values(policy.projects).every((p) => !p.visible || p.permission === 'deny' || p.permission === 'inherit')) {
      return {
        allowed: false,
        blockedBy: 'permission_level',
        reason: 'MCP access is globally denied.',
      };
    }
    return { allowed: true };
  }

  if (!effectiveAccess.visible || effectiveAccess.permission === 'deny') {
    return {
      allowed: false,
      blockedBy:
        effectiveAccess.source === 'project_hidden' ||
        effectiveAccess.source === 'unknown_blocked'
          ? 'project_hidden'
          : 'permission_level',
      reason:
        effectiveAccess.source === 'project_hidden'
          ? 'Target project is hidden from MCP in Permission Management.'
          : effectiveAccess.source === 'unknown_blocked'
            ? 'Target workspace is not in the authorized MCP project whitelist.'
            : 'Target project permission is set to deny.',
    };
  }

  if (!isRiskAllowedByPermission(meta.risk, effectiveAccess.permission)) {
    const levelLabel = formatPermissionLabel(effectiveAccess.permission);
    const riskLabel = formatRiskLabel(meta.risk);
    return {
      allowed: false,
      blockedBy: 'permission_level',
      reason: `Tool "${toolName}" (${riskLabel}/${meta.risk}) is blocked by current effective permission "${effectiveAccess.permission}" (${levelLabel}).`,
    };
  }

  return { allowed: true };
}
