import {
  createDefaultMcpPolicy,
  normalizeMcpPath,
  parseMcpPolicyConfig,
  type McpPolicyConfig,
  type McpProjectAccessRule,
} from '../core/mcp/policyEngine';
import type { ProjectEntry } from './projectRegistry';
import { isTauriDesktopRuntime, TauriNativeFsTransport } from './tauriBridge';

const WEB_MCP_POLICY_STORAGE_KEY = 'arch_workbench_mcp_policy_v1';

export function generateRandomHexToken(byteLen = 16): string {
  const bytes = new Uint8Array(byteLen);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * 将桌面端项目清单中的本地项目同步合并到 MCP 权限策略中（保留已有单独设置）。
 */
export function mergeProjectsIntoMcpPolicy(
  policy: McpPolicyConfig,
  projects: readonly ProjectEntry[],
): McpPolicyConfig {
  const nextProjects: Record<string, McpProjectAccessRule> = { ...policy.projects };
  const byNormPath = new Map<string, string>();
  for (const [id, rule] of Object.entries(nextProjects)) {
    byNormPath.set(normalizeMcpPath(rule.rootDir), id);
  }

  let changed = false;
  for (const proj of projects) {
    if (proj.kind !== 'local' || proj.rootDir === undefined || proj.rootDir.trim() === '') {
      continue;
    }
    const norm = normalizeMcpPath(proj.rootDir);
    const existingId = nextProjects[proj.id] !== undefined ? proj.id : byNormPath.get(norm);
    if (existingId !== undefined) {
      const existing = nextProjects[existingId];
      if (existing !== undefined && existing.name !== proj.name) {
        nextProjects[existingId] = { ...existing, name: proj.name };
        changed = true;
      }
      continue;
    }
    nextProjects[proj.id] = {
      id: proj.id,
      name: proj.name,
      rootDir: proj.rootDir,
      visible: true,
      permission: 'inherit',
    };
    byNormPath.set(norm, proj.id);
    changed = true;
  }

  const nextToken =
    policy.http.authToken.trim() === ''
      ? generateRandomHexToken(16)
      : policy.http.authToken;
  if (nextToken !== policy.http.authToken) {
    changed = true;
  }

  if (!changed) return policy;
  return {
    ...policy,
    http: {
      ...policy.http,
      authToken: nextToken,
    },
    projects: nextProjects,
  };
}

export async function loadMcpPolicySynced(
  projects: readonly ProjectEntry[],
): Promise<McpPolicyConfig> {
  let loaded: McpPolicyConfig = createDefaultMcpPolicy();
  if (isTauriDesktopRuntime()) {
    try {
      const raw = await new TauriNativeFsTransport().loadMcpPolicyRaw();
      if (raw !== null && raw.trim() !== '') {
        loaded = parseMcpPolicyConfig(JSON.parse(raw));
      }
    } catch {
      // 回退默认策略
    }
  } else if (typeof localStorage !== 'undefined') {
    try {
      const raw = localStorage.getItem(WEB_MCP_POLICY_STORAGE_KEY);
      if (raw !== null && raw.trim() !== '') {
        loaded = parseMcpPolicyConfig(JSON.parse(raw));
      }
    } catch {
      // 回退默认策略
    }
  }
  return mergeProjectsIntoMcpPolicy(loaded, projects);
}

export async function saveMcpPolicySynced(policy: McpPolicyConfig): Promise<McpPolicyConfig> {
  const stamped: McpPolicyConfig = {
    ...policy,
    updatedAt: Date.now(),
  };
  const serialized = JSON.stringify(stamped, null, 2);
  if (isTauriDesktopRuntime()) {
    await new TauriNativeFsTransport().saveMcpPolicyRaw(serialized);
  }
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(WEB_MCP_POLICY_STORAGE_KEY, serialized);
    } catch {
      // ignore storage quota errors
    }
  }
  return stamped;
}
