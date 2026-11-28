import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { SAMPLE_PROTOBUF_CONTRACT } from '../core/engine/assetSamples';
import { parseK8sManifests, SAMPLE_K8S_MANIFEST } from '../core/engine/k8sImport';
import { serializeWorkspace } from '../core/engine/serializer';
import {
  applyCandidateDecisions,
  matchGlobPath,
  parseStagingDocument,
  scanAssetsToStaging,
  serializeSourcesConfig,
  serializeStagingDocument,
} from '../core/engine/staging';
import { validateWorkspace } from '../core/engine/validator';
import { createSeedWorkspace, SAMPLE_APPEND_DDL } from '../core/schema/seedWorkspace';

const REPO_ROOT = path.resolve(process.cwd());
const CLI_BUNDLE = path.join(REPO_ROOT, 'dist-cli', 'arch-cli.mjs');

function runCli(args: string[]): { status: number | null; stdout: string; stderr: string } {
  const res = spawnSync(process.execPath, [CLI_BUNDLE, ...args], {
    encoding: 'utf8',
    timeout: 45_000,
  });
  return {
    status: res.status,
    stdout: res.stdout ?? '',
    stderr: res.stderr ?? '',
  };
}

describe('v0.8 Phase 8.3 · K8s 导入器、整仓自动扫描、候选模型 Staging 审核与持续漂移闭环', () => {
  it('解析多文档 Kubernetes Manifest 并以校准置信度推断工作负载、命名空间与调用依赖', () => {
    const parsed = parseK8sManifests(SAMPLE_K8S_MANIFEST);
    expect(parsed.namespaces).toContain('commerce');
    expect(parsed.workloads.some((w) => w.name === 'storefront-ingress' && w.inferredKind === 'gateway')).toBe(true);
    expect(parsed.workloads.some((w) => w.name === 'checkout-service' && w.inferredKind === 'service')).toBe(true);
    expect(parsed.workloads.some((w) => w.name === 'redis-cart' && w.inferredKind === 'cache')).toBe(true);

    const ingressDep = parsed.dependencies.find(
      (d) => d.sourceName === 'storefront-ingress' && d.targetName === 'checkout-service',
    );
    expect(ingressDep).toBeDefined();
    expect(ingressDep?.confidence).toBe('high');

    const redisDep = parsed.dependencies.find(
      (d) => d.sourceName === 'checkout-service' && d.targetName === 'redis-cart',
    );
    expect(redisDep).toBeDefined();
    expect(redisDep?.confidence).toBe('high');
    expect(redisDep?.protocol).toBe('Redis');
  });

  it('Staging 候选层保持正式模型洁净，支持拒绝记忆与审阅采纳合并（0 Hard Error）', () => {
    expect(matchGlobPath('deploy/k8s/prod/checkout.yaml', 'deploy/k8s/**/*.yaml')).toBe(true);
    expect(matchGlobPath('src/app.ts', 'deploy/k8s/**/*.yaml')).toBe(false);

    const ws = createSeedWorkspace();
    const scan1 = scanAssetsToStaging(ws, [
      { filePath: 'deploy/k8s/app.yaml', kind: 'kubernetes', content: SAMPLE_K8S_MANIFEST },
      { filePath: 'proto/order.proto', kind: 'protobuf', content: SAMPLE_PROTOBUF_CONTRACT, targetEntityId: 'svc_order' },
      { filePath: 'db/002_shipments.sql', kind: 'sql_ddl', content: SAMPLE_APPEND_DDL, targetDatabaseId: 'db_order' },
    ]);

    expect(scan1.summary.pendingCount).toBeGreaterThan(4);
    expect(scan1.summary.driftCount).toBeGreaterThan(0);

    // 序列化与反序列化往返无损
    const yamlText = serializeStagingDocument(scan1.staging);
    const parsedBack = parseStagingDocument(yamlText);
    expect(parsedBack?.candidates.length).toBe(scan1.staging.candidates.length);

    // 拒绝其中一条候选，再次扫描应保持 rejected 状态不再重复提醒
    const firstCand = scan1.staging.candidates[0]!;
    const rejectedRes = applyCandidateDecisions(ws, scan1.staging, [
      { candidateId: firstCand.id, decision: 'reject' },
    ]);
    expect(rejectedRes.rejectedCount).toBe(1);

    const scan2 = scanAssetsToStaging(
      ws,
      [
        { filePath: 'deploy/k8s/app.yaml', kind: 'kubernetes', content: SAMPLE_K8S_MANIFEST },
      ],
      rejectedRes.staging,
    );
    const stillRejected = scan2.staging.candidates.find((c) => c.id === firstCand.id);
    expect(stillRejected?.status).toBe('rejected');

    // 批量采纳高置信候选 -> 实体、字段、关系无损合入且通过 0 Hard Error 校验
    const highDecisions = scan1.staging.candidates
      .filter((c) => c.confidence === 'high')
      .map((c) => ({ candidateId: c.id, decision: 'accept' as const }));
    const applied = applyCandidateDecisions(ws, scan1.staging, highDecisions, 'view_l1_system');
    expect(applied.acceptedCount).toBeGreaterThan(0);
    expect(applied.workspace.model.entities['svc_checkout_service']).toBeDefined();
    expect(applied.workspace.model.entities['cache_redis_cart']).toBeDefined();
    expect(applied.workspace.model.entities['tbl_shipments']).toBeDefined();

    const report = validateWorkspace(applied.workspace);
    expect(report.errors.length).toBe(0);
  });

  it('CLI arch scan / arch drift --fail-on-drift / arch review --accept high 全链路真实磁盘 E2E', () => {
    const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'arch-phase83-e2e-'));
    try {
      const seed = createSeedWorkspace();
      const seedFiles = serializeWorkspace(seed);
      for (const [rel, content] of Object.entries(seedFiles)) {
        const full = path.join(tmpRepo, '.arch', rel);
        fs.mkdirSync(path.dirname(full), { recursive: true });
        fs.writeFileSync(full, content, 'utf8');
      }

      // 写入 .arch/sources.yaml 绑定真实工程资产
      const sourcesYaml = serializeSourcesConfig({
        schemaVersion: '0.2',
        sources: [
          { id: 'src_k8s', kind: 'kubernetes', paths: ['deploy/k8s/**/*.yaml'] },
          { id: 'src_ddl', kind: 'sql_ddl', paths: ['db/**/*.sql'], targetDatabaseId: 'db_order' },
        ],
      });
      fs.writeFileSync(path.join(tmpRepo, '.arch', 'sources.yaml'), sourcesYaml, 'utf8');

      // 写入真实代码仓库资产文件
      fs.mkdirSync(path.join(tmpRepo, 'deploy', 'k8s'), { recursive: true });
      fs.writeFileSync(path.join(tmpRepo, 'deploy', 'k8s', 'commerce.yaml'), SAMPLE_K8S_MANIFEST, 'utf8');
      fs.mkdirSync(path.join(tmpRepo, 'db'), { recursive: true });
      fs.writeFileSync(path.join(tmpRepo, 'db', '002_shipments.sql'), SAMPLE_APPEND_DDL, 'utf8');

      const entitiesBefore = fs.readFileSync(path.join(tmpRepo, '.arch', 'model', 'entities.yaml'), 'utf8');

      // 1. arch scan：写入 staging/candidates.yaml，正式 model/entities.yaml 必须一字节不动
      const scanRes = runCli(['scan', tmpRepo, '--json']);
      expect(scanRes.status).toBe(0);
      const scanJson = JSON.parse(scanRes.stdout) as { ok: boolean; summary: { pendingCount: number } };
      expect(scanJson.ok).toBe(true);
      expect(scanJson.summary.pendingCount).toBeGreaterThan(3);
      expect(fs.existsSync(path.join(tmpRepo, '.arch', 'staging', 'candidates.yaml'))).toBe(true);
      expect(fs.readFileSync(path.join(tmpRepo, '.arch', 'model', 'entities.yaml'), 'utf8')).toBe(entitiesBefore);

      // 2. arch drift --fail-on-drift：检测到漂移并返回退出码 1
      const driftRes = runCli(['drift', tmpRepo, '--fail-on-drift', '--json']);
      expect(driftRes.status).toBe(1);
      const driftJson = JSON.parse(driftRes.stdout) as { ok: boolean; driftCount: number };
      expect(driftJson.ok).toBe(false);
      expect(driftJson.driftCount).toBeGreaterThan(0);

      // 3. arch review --accept high：合入高置信候选并验证通过 arch validate
      const reviewRes = runCli(['review', tmpRepo, '--accept', 'high', '--json']);
      expect(reviewRes.status).toBe(0);
      const reviewJson = JSON.parse(reviewRes.stdout) as { ok: boolean; acceptedCount: number };
      expect(reviewJson.ok).toBe(true);
      expect(reviewJson.acceptedCount).toBeGreaterThan(3);

      const valRes = runCli(['validate', tmpRepo, '--json']);
      expect(valRes.status).toBe(0);
      const valJson = JSON.parse(valRes.stdout) as { ok: boolean; errorCount: number };
      expect(valJson.ok).toBe(true);
      expect(valJson.errorCount).toBe(0);
    } finally {
      fs.rmSync(tmpRepo, { recursive: true, force: true });
    }
  });
});
