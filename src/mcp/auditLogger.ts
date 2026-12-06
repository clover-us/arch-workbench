import fs from 'node:fs';
import path from 'node:path';
import type { McpAuditEntry } from '../core/mcp/policyEngine';
import { getMcpAuditFilePath } from './policyLoader';

/**
 * 本地 JSONL 环形滚动审计写入器：
 * 写入 `~/.arch-workbench/mcp-audit.jsonl`，不污染任何代码仓库 `.arch/`。
 */
export class McpAuditLogger {
  private readonly filePath: string;
  private readonly getMaxEntries: () => number;
  private writesSinceTrim = 0;

  constructor(options?: {
    filePath?: string;
    getMaxEntries?: () => number;
  }) {
    this.filePath = getMcpAuditFilePath(options?.filePath);
    this.getMaxEntries = options?.getMaxEntries ?? (() => 500);
  }

  public getFilePath(): string {
    return this.filePath;
  }

  public append(entry: McpAuditEntry): void {
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      fs.appendFileSync(this.filePath, `${JSON.stringify(entry)}\n`, 'utf8');
      this.writesSinceTrim += 1;
      if (this.writesSinceTrim >= 50) {
        this.writesSinceTrim = 0;
        this.trimIfNeeded();
      }
    } catch {
      // 审计日志写盘异常绝不阻断 MCP 主流程
    }
  }

  public trimIfNeeded(): void {
    try {
      if (!fs.existsSync(this.filePath)) return;
      const maxEntries = Math.max(50, this.getMaxEntries());
      const content = fs.readFileSync(this.filePath, 'utf8');
      const lines = content.split(/\r?\n/).filter((l) => l.trim() !== '');
      if (lines.length <= maxEntries) return;
      const kept = lines.slice(lines.length - maxEntries);
      const tmp = `${this.filePath}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, `${kept.join('\n')}\n`, 'utf8');
      fs.renameSync(tmp, this.filePath);
    } catch {
      // ignore trim failure
    }
  }
}

export function readMcpAuditLogs(filePath?: string, limit = 200): McpAuditEntry[] {
  const target = getMcpAuditFilePath(filePath);
  if (!fs.existsSync(target)) return [];
  try {
    const content = fs.readFileSync(target, 'utf8');
    const lines = content.split(/\r?\n/).filter((l) => l.trim() !== '');
    const slice = lines.slice(Math.max(0, lines.length - limit));
    const entries: McpAuditEntry[] = [];
    for (const line of slice) {
      try {
        const parsed = JSON.parse(line) as McpAuditEntry;
        if (typeof parsed.ts === 'number' && typeof parsed.tool === 'string') {
          entries.push(parsed);
        }
      } catch {
        // skip malformed line
      }
    }
    return entries.reverse();
  } catch {
    return [];
  }
}
