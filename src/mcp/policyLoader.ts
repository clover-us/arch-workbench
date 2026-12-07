import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  createDefaultMcpPolicy,
  parseMcpPolicyConfig,
  type McpPolicyConfig,
} from '../core/mcp/policyEngine';

export function expandTildePath(rawPath: string): string {
  const trimmed = rawPath.trim();
  if (trimmed === '~') {
    return os.homedir();
  }
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    return path.join(os.homedir(), trimmed.slice(2));
  }
  return trimmed;
}

export function getArchWeftHomeDir(): string {
  const override =
    process.env['ARCHWEFT_HOME']?.trim() ||
    process.env['ARCH_WORKBENCH_HOME']?.trim();
  if (override !== undefined && override !== '') {
    return path.resolve(expandTildePath(override));
  }
  return path.join(os.homedir(), '.archweft');
}

export const getArchWorkbenchHomeDir = getArchWeftHomeDir;

export function getMcpPolicyFilePath(customPath?: string): string {
  if (customPath !== undefined && customPath.trim() !== '') {
    return path.resolve(expandTildePath(customPath));
  }
  const envOverride =
    process.env['ARCHWEFT_MCP_POLICY_PATH']?.trim() ||
    process.env['ARCH_MCP_POLICY_PATH']?.trim();
  if (envOverride !== undefined && envOverride !== '') {
    return path.resolve(expandTildePath(envOverride));
  }
  return path.join(getArchWeftHomeDir(), 'mcp-policy.json');
}

export function getMcpAuditFilePath(customPath?: string): string {
  if (customPath !== undefined && customPath.trim() !== '') {
    return path.resolve(expandTildePath(customPath));
  }
  return path.join(getArchWeftHomeDir(), 'mcp-audit.jsonl');
}

/**
 * 基于文件 mtimeMs 的轻量策略热重载器：
 * 桌面端修改能力开关或项目权限后，运行中的 stdio / HTTP MCP 进程零重启即时生效。
 */
export class McpPolicyHotLoader {
  private readonly policyPath: string;
  private cachedMtimeMs = -1;
  private cachedPolicy: McpPolicyConfig;

  constructor(customPolicyPath?: string) {
    this.policyPath = getMcpPolicyFilePath(customPolicyPath);
    this.cachedPolicy = createDefaultMcpPolicy();
  }

  public getPolicyPath(): string {
    return this.policyPath;
  }

  public load(): McpPolicyConfig {
    try {
      const stat = fs.statSync(this.policyPath);
      if (stat.mtimeMs === this.cachedMtimeMs) {
        return this.cachedPolicy;
      }
      const rawText = fs.readFileSync(this.policyPath, 'utf8');
      const parsed: unknown = JSON.parse(rawText);
      this.cachedPolicy = parseMcpPolicyConfig(parsed);
      this.cachedMtimeMs = stat.mtimeMs;
      return this.cachedPolicy;
    } catch {
      if (this.cachedMtimeMs !== -1) {
        this.cachedMtimeMs = -1;
        this.cachedPolicy = createDefaultMcpPolicy();
      }
      return this.cachedPolicy;
    }
  }
}
