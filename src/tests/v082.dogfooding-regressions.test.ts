import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseK8sManifests } from '../core/engine/k8sImport';
import {
  deserializeWorkspaceWithDiagnostics,
  serializeWorkspace,
} from '../core/engine/serializer';
import {
  applyCandidateDecisions,
  scanAssetsToStaging,
} from '../core/engine/staging';
import { validateWorkspace } from '../core/engine/validator';
import { ArchMcpServer } from '../core/mcp/archMcpServer';
import type { McpWorkspaceHost } from '../core/mcp/protocol';
import { createSeedWorkspace } from '../core/schema/seedWorkspace';
import type { WorkspaceState } from '../core/schema/types';
import { NodeMcpWorkspaceHost } from '../mcp/nodeHost';

function createInMemoryHost(ws: WorkspaceState): {
  host: McpWorkspaceHost;
  files: Record<string, string>;
  writeCount: () => number;
} {
  const files = { ...serializeWorkspace(ws) };
  let writes = 0;
  const host: McpWorkspaceHost = {
    async loadWorkspaceFiles() {
      return { rootDir: '/mem/.arch', files: { ...files } };
    },
    async writeWorkspaceFileAtomic(relPath, content) {
      writes += 1;
      files[relPath] = content;
    },
  };
  return { host, files, writeCount: () => writes };
}

async function callMcpTool(
  server: ArchMcpServer,
  name: string,
  args: Record<string, unknown>,
): Promise<{ isError: boolean; payload: Record<string, unknown> }> {
  const resp = await server.handleRequest({
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name, arguments: args },
  });
  const result = resp?.result as
    | { isError?: boolean; content?: Array<{ text?: string }> }
    | undefined;
  const text = result?.content?.[0]?.text ?? '{}';
  return {
    isError: result?.isError === true,
    payload: JSON.parse(text) as Record<string, unknown>,
  };
}

describe('v0.8.2 · 真实开源仓压测回归（P0 零静默丢弃 + P2 扫描降噪与批量事务）', () => {
  it('P0-1 & P0-2：arch_upsert_entity 持久化 spec/meta、默认增量合并 members，且未知字段硬报错', async () => {
    const ws = createSeedWorkspace();
    const { host, files } = createInMemoryHost(ws);
    const server = new ArchMcpServer(host);

    // 1. 传入未知入参必须报错，严禁静默丢弃
    const badArg = await callMcpTool(server, 'arch_upsert_entity', {
      id: 'svc_ledger',
      kind: 'service',
      name: 'Ledger Writer',
      nonExistentParam: true,
    });
    expect(badArg.isError).toBe(true);
    expect(String(badArg.payload['error'])).toContain('Unknown argument');

    // 2. 传入合法 spec + meta + member（含 v0.3 contractRef/requestFields）完整落盘
    const created = await callMcpTool(server, 'arch_upsert_entity', {
      id: 'svc_ledger',
      kind: 'service',
      name: 'Ledger Writer',
      spec: { deployKind: 'Stateless', tier: 'P0', owner: 'core-banking' },
      meta: { k8sName: 'ledgerwriter', k8sKind: 'Deployment' },
      members: [
        {
          id: 'ep_post_tx',
          name: 'POST /transactions',
          kind: 'endpoint',
          contractRef: 'proto/ledger.proto#PostTx',
          requestFields: [{ name: 'amount', type: 'int64', required: true }],
        },
      ],
    });
    expect(created.isError).toBe(false);
    expect(files['model/entities.yaml']).toContain('core-banking');
    expect(files['model/entities.yaml']).toContain('k8sName: ledgerwriter');
    expect(files['model/entities.yaml']).toContain('contractRef: proto/ledger.proto#PostTx');

    // 3. 再次 upsert 新增第 2 个 member（不传 replaceMembers）必须保留原有 ep_post_tx
    const merged = await callMcpTool(server, 'arch_upsert_entity', {
      id: 'svc_ledger',
      kind: 'service',
      name: 'Ledger Writer',
      members: [{ id: 'ep_health', name: 'GET /ready', kind: 'endpoint' }],
    });
    expect(merged.isError).toBe(false);
    const parsedAfter = deserializeWorkspaceWithDiagnostics(files);
    const ledger = parsedAfter.workspace.model.entities['svc_ledger'];
    expect(ledger?.members?.map((m) => m.id)).toEqual(['ep_post_tx', 'ep_health']);
    expect(ledger?.meta?.['k8sName']).toBe('ledgerwriter');

    // 4. 显式 replaceMembers: true 才全量覆盖
    const replaced = await callMcpTool(server, 'arch_upsert_entity', {
      id: 'svc_ledger',
      kind: 'service',
      name: 'Ledger Writer',
      members: [{ id: 'ep_only', name: 'GET /only', kind: 'endpoint' }],
      replaceMembers: true,
    });
    expect(replaced.isError).toBe(false);
    const parsedReplaced = deserializeWorkspaceWithDiagnostics(files);
    expect(parsedReplaced.workspace.model.entities['svc_ledger']?.members?.map((m) => m.id)).toEqual([
      'ep_only',
    ]);
  });

  it('P0-2：arch_upsert_relation 更新时默认保留既有 sourceMemberId/targetMemberId/protocol/label', async () => {
    const ws = createSeedWorkspace();
    const { host, files } = createInMemoryHost(ws);
    const server = new ArchMcpServer(host);

    const r1 = await callMcpTool(server, 'arch_upsert_relation', {
      id: 'rel_custom_api',
      kind: 'sync',
      sourceEntityId: 'gw_api',
      targetEntityId: 'svc_order',
      targetMemberId: 'ep_create_order',
      protocol: 'gRPC',
      label: 'Create Order',
      description: 'Original description',
    });
    expect(r1.isError).toBe(false);

    // 仅补充 label，不传 targetMemberId / protocol / description -> 绝不清空已有字段
    const r2 = await callMcpTool(server, 'arch_upsert_relation', {
      id: 'rel_custom_api',
      kind: 'sync',
      sourceEntityId: 'gw_api',
      targetEntityId: 'svc_order',
      label: 'Create Order v2',
    });
    expect(r2.isError).toBe(false);

    const parsed = deserializeWorkspaceWithDiagnostics(files);
    const rel = parsed.workspace.model.relations['rel_custom_api'];
    expect(rel?.target.memberId).toBe('ep_create_order');
    expect(rel?.protocol).toBe('gRPC');
    expect(rel?.label).toBe('Create Order v2');
    expect(rel?.description).toBe('Original description');
  });

  it('P0-3 / P0-4 / P0-5：YAML 非法 branch、edges 列表形态与未知字段均产出精确诊断', () => {
    const ws = createSeedWorkspace();
    const files = serializeWorkspace(ws);

    // 1. flow step 写入非法 branch: alt -> 产出 E_INVALID_ENUM
    files['model/flows.yaml'] = `schemaVersion: "0.2"
flows:
  flow_bad_branch:
    name: Bad Branch Flow
    steps:
      - order: 1
        relationId: rel_gw_order
        branch: alt
`;

    // 2. view 的 edges 写成 YAML 列表 + 包含未知字段 -> 产出 E_EDGES_SHAPE + W_UNKNOWN_FIELD
    files['views/view_bad.view.yaml'] = `schemaVersion: "0.2"
id: view_bad
name: Bad View
kind: architecture
extraBogusFlag: true
nodes:
  gw_api:
    x: 100
    y: 100
edges:
  - id: rel_gw_order
    hidden: true
`;

    const res = deserializeWorkspaceWithDiagnostics(files);
    const report = validateWorkspace(res.workspace, {
      rawEntityFileSource: res.rawEntityFileSource,
      extraDiagnostics: res.diagnostics,
    });

    const errCodes = report.errors.map((e) => e.code);
    const warnCodes = report.warnings.map((w) => w.code);
    expect(errCodes).toContain('E_INVALID_ENUM');
    expect(errCodes).toContain('E_EDGES_SHAPE');
    expect(warnCodes).toContain('W_UNKNOWN_FIELD');
  });

  it('P2-4：arch_apply_batch 支持单次事务批量写入，任一项非法则全量回滚零写盘', async () => {
    const ws = createSeedWorkspace();
    const { host, files, writeCount } = createInMemoryHost(ws);
    const server = new ArchMcpServer(host);

    // 1. 包含非法 flow branch: alt -> 整批回滚，0 次写盘
    const badBatch = await callMcpTool(server, 'arch_apply_batch', {
      entities: [
        { id: 'cmp_cm_env', kind: 'component', name: 'Env Config' },
      ],
      relations: [
        {
          id: 'rel_svc_cm',
          kind: 'depends',
          sourceEntityId: 'svc_order',
          targetEntityId: 'cmp_cm_env',
          label: 'envFrom',
        },
      ],
      flows: [
        {
          id: 'flow_tx',
          name: 'Tx Flow',
          steps: [{ order: 1, relationId: 'rel_svc_cm', branch: 'alt' }],
        },
      ],
    });
    expect(badBatch.isError).toBe(true);
    expect(writeCount()).toBe(0);

    // 2. 全部合法 -> 一次事务写入 entities + relations + flows
    const okBatch = await callMcpTool(server, 'arch_apply_batch', {
      entities: [
        { id: 'cmp_cm_env', kind: 'component', name: 'Env Config', meta: { k8sKind: 'ConfigMap' } },
      ],
      relations: [
        {
          id: 'rel_svc_cm',
          kind: 'depends',
          sourceEntityId: 'svc_order',
          targetEntityId: 'cmp_cm_env',
          label: 'envFrom',
        },
      ],
      flows: [
        {
          id: 'flow_tx',
          name: 'Tx Flow',
          steps: [{ order: 1, relationId: 'rel_svc_cm', branch: 'main' }],
        },
      ],
    });
    expect(okBatch.isError).toBe(false);
    expect(writeCount()).toBeGreaterThan(0);

    const parsed = deserializeWorkspaceWithDiagnostics(files);
    expect(parsed.workspace.model.entities['cmp_cm_env']?.meta?.['k8sKind']).toBe('ConfigMap');
    expect(parsed.workspace.model.relations['rel_svc_cm']?.kind).toBe('depends');
    expect(parsed.workspace.model.flows['flow_tx']?.steps[0]?.branch).toBe('main');
  });

  it('P2-1 / P2-2 / P2-3：K8s ConfigMap/SA 跨文件扫描、SQL 零悬空 db_main、默认排除 extras/ 与 .archignore', async () => {
    // 1. K8s ConfigMap + ServiceAccount 跨文件解析 + 重复扫描稳定 ID
    const frontendYaml = `apiVersion: apps/v1
kind: Deployment
metadata:
  name: frontend
spec:
  template:
    spec:
      serviceAccountName: boa-sa
      containers:
        - name: front
          image: boa/frontend:v1
          envFrom:
            - configMapRef:
                name: environment-config
          env:
            - name: LEDGER_ADDR
              value: ledgerwriter:8080
`;
    const configYaml = `apiVersion: v1
kind: ConfigMap
metadata:
  name: environment-config
data:
  ENV: prod
---
apiVersion: v1
kind: ServiceAccount
metadata:
  name: boa-sa
`;
    const ledgerYaml = `apiVersion: apps/v1
kind: Deployment
metadata:
  name: ledgerwriter
spec:
  template:
    spec:
      containers:
        - name: server
          image: boa/ledgerwriter:v1
`;
    const sqlDdl = `CREATE TABLE transactions (
  tx_id BIGINT PRIMARY KEY,
  amount BIGINT NOT NULL
);`;

    const parsedSingle = parseK8sManifests(`${frontendYaml}\n---\n${configYaml}`);
    expect(parsedSingle.workloads.some((w) => w.k8sKind === 'ConfigMap' && w.name === 'environment-config')).toBe(true);
    expect(parsedSingle.workloads.some((w) => w.k8sKind === 'ServiceAccount' && w.name === 'boa-sa')).toBe(true);

    // 空白工作区（不含任何 database 实体）执行扫描
    const emptyWs: WorkspaceState = {
      config: {
        schemaVersion: '0.2',
        id: 'ws_boa',
        name: 'Bank of Anthos',
        defaultViewId: 'view_l1',
        preferences: { theme: 'dark', styleMode: 'engineering', gridSize: 20 },
      },
      model: { schemaVersion: '0.2', entities: {}, relations: {}, flows: {} },
      views: {
        view_l1: { schemaVersion: '0.2', id: 'view_l1', name: 'L1', kind: 'architecture', nodes: {} },
      },
    };

    const scan1 = scanAssetsToStaging(emptyWs, [
      { filePath: 'k8s/frontend.yaml', kind: 'kubernetes', content: frontendYaml },
      { filePath: 'k8s/config.yaml', kind: 'kubernetes', content: configYaml },
      { filePath: 'k8s/ledgerwriter.yaml', kind: 'kubernetes', content: ledgerYaml },
      { filePath: 'db/schema.sql', kind: 'sql_ddl', content: sqlDdl },
    ]);

    const candIds = scan1.staging.candidates.map((c) => c.id);
    expect(candIds).toContain('cand_ent_svc_frontend');
    expect(candIds).toContain('cand_ent_svc_ledgerwriter');
    expect(candIds).toContain('cand_ent_cmp_cm_environment_config');
    expect(candIds).toContain('cand_ent_cmp_sa_boa_sa');
    // 跨文件依赖全部自动连边
    expect(candIds).toContain('cand_rel_rel_svc_frontend_cmp_cm_environment_config');
    expect(candIds).toContain('cand_rel_rel_svc_frontend_cmp_sa_boa_sa');
    expect(candIds).toContain('cand_rel_rel_svc_frontend_svc_ledgerwriter');

    // SQL 候选表不得带悬空 parentId: db_main
    const tblCand = scan1.staging.candidates.find((c) => c.id === 'cand_ent_tbl_transactions');
    expect(tblCand?.entity?.parentId).toBeUndefined();

    // 全部采纳后：0 Hard Error、0 W_DANGLING_PARENT，且再次扫描 0 新增重复候选
    const applied = applyCandidateDecisions(
      emptyWs,
      scan1.staging,
      scan1.staging.candidates.map((c) => ({ candidateId: c.id, decision: 'accept' as const })),
    );
    const report = validateWorkspace(applied.workspace);
    expect(report.errors).toHaveLength(0);
    expect(report.warnings.filter((w) => w.code === 'W_DANGLING_PARENT')).toHaveLength(0);

    const scan2 = scanAssetsToStaging(applied.workspace, [
      { filePath: 'k8s/frontend.yaml', kind: 'kubernetes', content: frontendYaml },
      { filePath: 'k8s/config.yaml', kind: 'kubernetes', content: configYaml },
      { filePath: 'k8s/ledgerwriter.yaml', kind: 'kubernetes', content: ledgerYaml },
      { filePath: 'db/schema.sql', kind: 'sql_ddl', content: sqlDdl },
    ]);
    expect(scan2.staging.candidates).toHaveLength(0);

    // 2. NodeMcpWorkspaceHost 默认忽略 extras/、examples/ 且支持 .archignore + CLI `arch init`
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'arch-v082-'));
    try {
      const cliEntry = path.resolve(process.cwd(), 'dist-cli/arch-cli.mjs');
      if (fs.existsSync(cliEntry)) {
        const initOut = execFileSync(process.execPath, [cliEntry, 'init', tmpDir, '--name', 'Demo Repo'], {
          encoding: 'utf8',
        });
        expect(initOut).toContain('[INIT]');

        const valOut = execFileSync(process.execPath, [cliEntry, 'validate', tmpDir, '--strict'], {
          encoding: 'utf8',
        });
        expect(valOut).toContain('[PASS]');
      } else {
        fs.mkdirSync(path.join(tmpDir, '.arch'), { recursive: true });
      }

      fs.mkdirSync(path.join(tmpDir, 'kubernetes-manifests'), { recursive: true });
      fs.mkdirSync(path.join(tmpDir, 'extras', 'postgres-hpa'), { recursive: true });
      fs.mkdirSync(path.join(tmpDir, 'examples', 'demo'), { recursive: true });
      fs.mkdirSync(path.join(tmpDir, 'custom-ignored'), { recursive: true });

      fs.writeFileSync(path.join(tmpDir, 'kubernetes-manifests', 'frontend.yaml'), frontendYaml);
      fs.writeFileSync(path.join(tmpDir, 'extras', 'postgres-hpa', 'blackbox.yaml'), frontendYaml);
      fs.writeFileSync(path.join(tmpDir, 'examples', 'demo', 'sample.yaml'), frontendYaml);
      fs.writeFileSync(path.join(tmpDir, 'custom-ignored', 'skip.yaml'), frontendYaml);
      fs.writeFileSync(path.join(tmpDir, '.archignore'), '# custom ignore\ncustom-ignored/\n');

      const nodeHost = new NodeMcpWorkspaceHost(tmpDir);
      const listed = await nodeHost.listRepoFiles();
      expect(listed).toContain('kubernetes-manifests/frontend.yaml');
      expect(listed.some((p) => p.startsWith('extras/'))).toBe(false);
      expect(listed.some((p) => p.startsWith('examples/'))).toBe(false);
      expect(listed.some((p) => p.startsWith('custom-ignored/'))).toBe(false);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
