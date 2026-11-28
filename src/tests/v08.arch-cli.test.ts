import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  computeSemanticDiff,
  formatSemanticDiffMarkdown,
  formatSemanticDiffText,
} from '../core/engine/semanticDiff';
import { serializeWorkspace } from '../core/engine/serializer';
import { createSeedWorkspace } from '../core/schema/seedWorkspace';

const REPO_ROOT = path.resolve(process.cwd());
const CLI_BUNDLE = path.join(REPO_ROOT, 'dist-cli', 'arch-cli.mjs');

function writeWorkspaceToTempDir(
  prefix: string,
  files: Record<string, string>,
): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const archDir = path.join(dir, '.arch');
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(archDir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, 'utf8');
  }
  return dir;
}

function runCli(args: string[]): {
  status: number | null;
  stdout: string;
  stderr: string;
} {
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

describe('v0.8 · 独立 arch CLI、语义级 Diff 与 Headless 确定性导出', () => {
  it('纯内核 computeSemanticDiff 精确识别实体、字段、关系、链路与视图变更并输出 PR Markdown', () => {
    const base = createSeedWorkspace();
    const head = createSeedWorkspace();

    // 1. 新增实体 + 关系
    head.model.entities['svc_shipping'] = {
      id: 'svc_shipping',
      kind: 'service',
      name: 'Shipping Service',
      tech: ['Go', 'gRPC'],
    };
    head.model.relations['rel_order_shipping'] = {
      id: 'rel_order_shipping',
      kind: 'sync',
      source: { entityId: 'svc_order' },
      target: { entityId: 'svc_shipping' },
      protocol: 'gRPC',
      label: '创建履约运单',
    };

    // 2. 修改已有表字段
    const ordersTable = head.model.entities['tbl_orders'];
    if (ordersTable !== undefined && ordersTable.kind === 'table') {
      ordersTable.members = [
        ...(ordersTable.members ?? []),
        {
          id: 'col_coupon_id',
          name: 'coupon_id',
          kind: 'column',
          dataType: 'uuid',
          constraints: ['IDX'],
        },
      ];
    }

    const diff = computeSemanticDiff(base, head);
    expect(diff.hasChanges).toBe(true);
    expect(diff.summary.entitiesAdded).toBe(1);
    expect(diff.summary.entitiesModified).toBe(1);
    expect(diff.summary.relationsAdded).toBe(1);
    expect(diff.entities.added[0]?.id).toBe('svc_shipping');
    expect(diff.entities.modified[0]?.changes.some((c) => c.includes('+column coupon_id'))).toBe(true);

    const md = formatSemanticDiffMarkdown(diff, 'origin/main');
    expect(md).toContain('## Architecture Semantic Diff');
    expect(md).toContain('`svc_shipping`');
    expect(md).toContain('`rel_order_shipping`');
    expect(md).toContain('+column coupon_id');

    const text = formatSemanticDiffText(diff, 'HEAD');
    expect(text).toContain('Entities: +1 -0 ~1');
  });

  it('arch validate 在合法工作区返回 0，存在 Hard Error 返回 1，--strict 遇到 Soft Warning 返回 1', () => {
    expect(fs.existsSync(CLI_BUNDLE)).toBe(true);

    // 1. 校验本仓库内置 .arch/
    const okRes = runCli(['validate', REPO_ROOT, '--json']);
    expect(okRes.status).toBe(0);
    const okJson = JSON.parse(okRes.stdout) as { ok: boolean; errorCount: number };
    expect(okJson.ok).toBe(true);
    expect(okJson.errorCount).toBe(0);

    // 2. 构造含 Hard Error（E_INVALID_ID + E_PARENT_CYCLE）的工作区 -> 必须返回退出码 1
    const brokenWs = createSeedWorkspace();
    brokenWs.model.entities['Bad-Entity-ID!'] = {
      id: 'Bad-Entity-ID!',
      kind: 'service',
      name: 'Invalid ID Service',
    };
    const brokenDir = writeWorkspaceToTempDir('arch-cli-err-', serializeWorkspace(brokenWs));
    try {
      const errRes = runCli(['validate', brokenDir, '--json']);
      expect(errRes.status).toBe(1);
      const errJson = JSON.parse(errRes.stdout) as { ok: boolean; errorCount: number };
      expect(errJson.ok).toBe(false);
      expect(errJson.errorCount).toBeGreaterThan(0);
    } finally {
      fs.rmSync(brokenDir, { recursive: true, force: true });
    }

    // 3. 构造含悬空视图节点 Soft Warning 的工作区 -> 默认通过，--strict 失败
    const warnWs = createSeedWorkspace();
    const l1View = warnWs.views['view_l1_system'];
    if (l1View !== undefined) {
      l1View.nodes['svc_ghost_node'] = { x: 100, y: 100 };
    }
    const warnDir = writeWorkspaceToTempDir('arch-cli-warn-', serializeWorkspace(warnWs));
    try {
      const normalRes = runCli(['validate', warnDir, '--json']);
      expect(normalRes.status).toBe(0);
      const strictRes = runCli(['validate', warnDir, '--strict', '--json']);
      expect(strictRes.status).toBe(1);
      const strictJson = JSON.parse(strictRes.stdout) as { ok: boolean; warningCount: number };
      expect(strictJson.ok).toBe(false);
      expect(strictJson.warningCount).toBeGreaterThan(0);
    } finally {
      fs.rmSync(warnDir, { recursive: true, force: true });
    }
  });

  it('arch summary / diff --base-dir / export --format svg 全链路确定性通过（两次 SVG 字节一致）', () => {
    const baseWs = createSeedWorkspace();
    const headWs = createSeedWorkspace();
    headWs.model.entities['svc_notify'] = {
      id: 'svc_notify',
      kind: 'service',
      name: 'Notification Service',
      tech: ['TypeScript'],
    };

    const baseDir = writeWorkspaceToTempDir('arch-cli-base-', serializeWorkspace(baseWs));
    const headDir = writeWorkspaceToTempDir('arch-cli-head-', serializeWorkspace(headWs));
    const exportDir1 = fs.mkdtempSync(path.join(os.tmpdir(), 'arch-cli-exp1-'));
    const exportDir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'arch-cli-exp2-'));

    try {
      // summary --json
      const sumRes = runCli(['summary', headDir, '--json']);
      expect(sumRes.status).toBe(0);
      const sumJson = JSON.parse(sumRes.stdout) as {
        entityCount: number;
        views: Array<{ id: string }>;
      };
      expect(sumJson.entityCount).toBe(Object.keys(headWs.model.entities).length);
      expect(sumJson.views.length).toBe(Object.keys(headWs.views).length);

      // diff --base-dir --format markdown
      const diffRes = runCli(['diff', headDir, '--base-dir', baseDir, '--format', 'markdown']);
      expect(diffRes.status).toBe(0);
      expect(diffRes.stdout).toContain('`svc_notify`');
      expect(diffRes.stdout).toContain('| **Entities** | +1 | -0 | ~0 |');

      // export --view all --format svg (两次导出字节级完全一致)
      const exp1 = runCli([
        'export',
        headDir,
        '--view',
        'all',
        '--format',
        'svg',
        '--theme',
        'dark',
        '--out',
        exportDir1,
        '--json',
      ]);
      expect(exp1.status).toBe(0);
      const exp2 = runCli([
        'export',
        headDir,
        '--view',
        'all',
        '--format',
        'svg',
        '--theme',
        'dark',
        '--out',
        exportDir2,
        '--json',
      ]);
      expect(exp2.status).toBe(0);

      const exp1Json = JSON.parse(exp1.stdout) as {
        ok: boolean;
        exported: Array<{ viewId: string; path: string; width: number; height: number }>;
      };
      expect(exp1Json.ok).toBe(true);
      expect(exp1Json.exported.length).toBe(Object.keys(headWs.views).length);

      for (const item of exp1Json.exported) {
        const svg1 = fs.readFileSync(item.path, 'utf8');
        const svg2 = fs.readFileSync(path.join(exportDir2, `${item.viewId}.svg`), 'utf8');
        expect(svg1.startsWith('<svg ')).toBe(true);
        expect(svg1).toBe(svg2);
      }
    } finally {
      fs.rmSync(baseDir, { recursive: true, force: true });
      fs.rmSync(headDir, { recursive: true, force: true });
      fs.rmSync(exportDir1, { recursive: true, force: true });
      fs.rmSync(exportDir2, { recursive: true, force: true });
    }
  });
});
