import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createSeedWorkspace } from '../core/schema/seedWorkspace';
import { serializeWorkspace } from '../core/engine/serializer';
import { createDefaultMcpPolicy } from '../core/mcp/policyEngine';
import { McpAuditLogger, readMcpAuditLogs } from '../mcp/auditLogger';
import { startHttpMcpServer, type RunningHttpMcpServer } from '../mcp/httpServer';
import { MultiProjectMcpWorkspaceHost } from '../mcp/nodeHost';
import { McpPolicyHotLoader } from '../mcp/policyLoader';

function writeTempWorkspace(baseDir: string, folderName: string, wsName: string): string {
  const repoDir = path.join(baseDir, folderName);
  const archDir = path.join(repoDir, '.arch');
  const seed = createSeedWorkspace();
  seed.config.name = wsName;
  const files = serializeWorkspace(seed);
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(archDir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, 'utf8');
  }
  return repoDir;
}

describe('v0.20 · Node MCP 运行时（多项目 Hub、策略热重载、Streamable HTTP 与审计日志）', () => {
  const cleanupDirs: string[] = [];
  const runningServers: RunningHttpMcpServer[] = [];

  afterEach(async () => {
    while (runningServers.length > 0) {
      const s = runningServers.pop();
      if (s !== undefined) await s.close();
    }
    while (cleanupDirs.length > 0) {
      const dir = cleanupDirs.pop();
      if (dir !== undefined) {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  it('支持本地 Streamable HTTP 鉴权、防跨站、多项目 Hub 切换、策略热重载与 JSONL 审计', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'arch-mcp-http-'));
    cleanupDirs.push(tmp);

    const repoA = writeTempWorkspace(tmp, 'repo-alpha', 'Alpha Repo');
    const repoB = writeTempWorkspace(tmp, 'repo-beta', 'Beta Repo');

    const policyPath = path.join(tmp, 'mcp-policy.json');
    const auditPath = path.join(tmp, 'mcp-audit.jsonl');

    const initialPolicy = {
      ...createDefaultMcpPolicy(),
      globalPermission: 'read_only' as const,
      http: {
        enabled: true,
        host: '127.0.0.1' as const,
        port: 0,
        autoStart: false,
        authToken: 'secret-token-xyz',
      },
      projects: {
        proj_alpha: {
          id: 'proj_alpha',
          name: 'Alpha Repo',
          rootDir: repoA,
          visible: true,
          permission: 'inherit' as const,
        },
        proj_beta: {
          id: 'proj_beta',
          name: 'Beta Repo',
          rootDir: repoB,
          visible: true,
          permission: 'safe_write' as const,
        },
      },
    };
    fs.writeFileSync(policyPath, JSON.stringify(initialPolicy, null, 2), 'utf8');

    const loader = new McpPolicyHotLoader(policyPath);
    const auditLogger = new McpAuditLogger({
      filePath: auditPath,
      getMaxEntries: () => 200,
    });
    const host = new MultiProjectMcpWorkspaceHost({
      policyProvider: () => loader.load(),
    });

    const httpSrv = await startHttpMcpServer(host, {
      port: 0,
      policyProvider: () => loader.load(),
      onAudit: (entry) => auditLogger.append(entry),
    });
    runningServers.push(httpSrv);

    // 1. /health 探活
    const healthRes = await fetch(`http://127.0.0.1:${httpSrv.port}/health`);
    expect(healthRes.status).toBe(200);
    const healthJson = (await healthRes.json()) as { status: string };
    expect(healthJson.status).toBe('ok');

    // 2. 缺 Token 返回 401
    const unauthRes = await fetch(httpSrv.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
    });
    expect(unauthRes.status).toBe(401);

    // 3. 跨站 Origin 返回 403
    const evilOriginRes = await fetch(httpSrv.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer secret-token-xyz',
        Origin: 'https://evil.example',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
    });
    expect(evilOriginRes.status).toBe(403);

    // 4. 合法 Token 调用 arch_list_projects 与跨项目 arch_get_summary
    const listRes = await fetch(httpSrv.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer secret-token-xyz',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'arch_list_projects', arguments: {} },
      }),
    });
    expect(listRes.status).toBe(200);
    const listRpc = (await listRes.json()) as { result: { content: Array<{ text: string }> } };
    const listPayload = JSON.parse(listRpc.result.content[0]?.text ?? '{}') as { count: number };
    expect(listPayload.count).toBe(2);

    // 5. proj_alpha 继承 read_only -> 写操作被拒
    const writeBlockedRes = await fetch(httpSrv.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer secret-token-xyz',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: {
          name: 'arch_upsert_entity',
          arguments: {
            project: 'proj_alpha',
            id: 'svc_new_alpha',
            kind: 'service',
            name: 'New Alpha',
            dryRun: true,
          },
        },
      }),
    });
    const writeBlockedRpc = (await writeBlockedRes.json()) as {
      result: { isError?: boolean; content: Array<{ text: string }> };
    };
    expect(writeBlockedRpc.result.isError).toBe(true);

    // 6. 策略热重载：将 proj_alpha 改为 safe_write（无需重启 HTTP Server！）
    const updatedPolicy = {
      ...initialPolicy,
      updatedAt: Date.now() + 1000,
      projects: {
        ...initialPolicy.projects,
        proj_alpha: {
          ...initialPolicy.projects.proj_alpha,
          permission: 'safe_write' as const,
        },
      },
    };
    fs.writeFileSync(policyPath, JSON.stringify(updatedPolicy, null, 2), 'utf8');
    // 显式推进 mtime 避免部分文件系统毫秒粒度相同
    const futureTime = new Date(Date.now() + 5000);
    fs.utimesSync(policyPath, futureTime, futureTime);

    const writeAllowedRes = await fetch(httpSrv.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer secret-token-xyz',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: {
          name: 'arch_upsert_entity',
          arguments: {
            project: 'proj_alpha',
            id: 'svc_new_alpha',
            kind: 'service',
            name: 'New Alpha',
            dryRun: true,
          },
        },
      }),
    });
    const writeAllowedRpc = (await writeAllowedRes.json()) as {
      result: { isError?: boolean };
    };
    expect(writeAllowedRpc.result.isError).not.toBe(true);

    // 7. 审计日志已完整记录
    const logs = readMcpAuditLogs(auditPath, 50);
    expect(logs.length).toBeGreaterThanOrEqual(3);
    expect(logs.some((l) => l.status === 'denied' && l.projectId === 'proj_alpha')).toBe(true);
    expect(logs.some((l) => l.status === 'ok' && l.tool === 'arch_upsert_entity')).toBe(true);
  });
});
