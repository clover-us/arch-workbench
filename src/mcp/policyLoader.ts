import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  createDefaultMcpPolicy,
  parseMcpPolicyConfig,
  type McpPolicyConfig,
} from '../core/mcp/policyEngine';

export function getArchWorkbenchHomeDir(): string {
  const override = process.env['ARCH_WORKBENCH_HOME']?.trim();
  if (override !== undefined && override !== '') {
    return path.resolve(override);
  }
  return path.join(os.homedir(), '.arch-workbench');
}

export function getMcpPolicyFilePath(customPath?: string): string {
  if (customPath !== undefined && customPath.trim() !== '') {
    return path.resolve(customPath.trim());
  }
  const envOverride = process.env['ARCH_MCP_POLICY_PATH']?.trim();
  if (envOverride !== undefined && envOverride !== '') {
    return path.resolve(envOverride);
  }
  return path.join(getArchWorkbenchHomeDir(), 'mcp-policy.json');
}

export function getMcpAuditFilePath(customPath?: string): string {
  if (customPath !== undefined && customPath.trim() !== '') {
    return path.resolve(customPath.trim());
  }
  return path.join(getArchWorkbenchHomeDir(), 'mcp-audit.jsonl');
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
