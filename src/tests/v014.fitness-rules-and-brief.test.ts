import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  BUILTIN_ARCHITECTURE_RULE_PRESETS,
  evaluateArchitectureRules,
  formatFitnessReportMarkdown,
  parseArchitectureRulesYaml,
  serializeArchitectureRulesYaml,
} from '../core/engine/fitnessRules';
import { buildPreChangeBrief } from '../core/engine/preChangeBrief';
import {
  deserializeWorkspaceWithDiagnostics,
  serializeWorkspace,
} from '../core/engine/serializer';
import { validateWorkspace } from '../core/engine/validator';
import { ArchMcpServer } from '../core/mcp/archMcpServer';
import type { McpToolCallResult, McpWorkspaceHost } from '../core/mcp/protocol';
import { WORKSPACE_FILE_PATHS } from '../core/schema/constants';
import { createSeedWorkspace } from '../core/schema/seedWorkspace';
import type { ArchitectureRule } from '../core/schema/types';
import { CommandDispatcher, nextCommandId } from '../store/commandBus';

function createMemoryHost(initialFiles: Record<string, string>): {
  host: McpWorkspaceHost;
  files: Record<string, string>;
  written: string[];
  deleted: string[];
} {
  const files: Record<string, string> = { ...initialFiles };
  const written: string[] = [];
  const deleted: string[] = [];
  const host: McpWorkspaceHost = {
    async loadWorkspaceFiles() {
      return { rootDir: '/mem/.arch', files: { ...files } };
    },
    async writeWorkspaceFileAtomic(relPath: string, content: string) {
      files[relPath] = content;
      written.push(relPath);
    },
    async deleteWorkspaceFile(relPath: string) {
      delete files[relPath];
      deleted.push(relPath);
    },
  };
  return { host, files, written, deleted };
}

describe('v0.14 · AI 治理中枢与架构契约规则引擎 (.arch/rules.yaml + Pre-Change Brief)', () => {
  it('确定性 rules.yaml 序列化满足幂等律，且编辑规则严格物理隔离不脏写 model/ 与 views/', () => {
    const ws = createSeedWorkspace();
    const baseFiles = serializeWorkspace(ws);
    expect(baseFiles[WORKSPACE_FILE_PATHS.RULES]).toBeUndefined();

    const withRules = structuredClone(ws);
    withRules.rules = [...BUILTIN_ARCHITECTURE_RULE_PRESETS];
    const files1 = serializeWorkspace(withRules);
    expect(files1[WORKSPACE_FILE_PATHS.RULES]).toBeDefined();

    // 与无规则版本对比：除 rules.yaml 外，所有 model/*.yaml 与 views/*.view.yaml 字节完全一致
    for (const [k, v] of Object.entries(baseFiles)) {
      expect(files1[k]).toBe(v);
    }

    // 幂等律：serialize(parse(serialize(x))) === serialize(x)
    const reparsed = deserializeWorkspaceWithDiagnostics(files1);
    expect(reparsed.diagnostics).toHaveLength(0);
    const files2 = serializeWorkspace(reparsed.workspace);
    expect(files2).toEqual(files1);

    // CommandDispatcher 执行普通实体编辑时必须完整保留 workspace.rules，且 rule PatchOp 支持原子 Undo
    const dispatcher = new CommandDispatcher();
    const afterAdd = dispatcher.dispatch(ws, {
      commandId: nextCommandId('model'),
      timestamp: Date.now(),
      track: 'model',
      label: '载入规则',
      doOps: [
        {
          target: 'rule',
          action: 'upsert',
          id: BUILTIN_ARCHITECTURE_RULE_PRESETS[0]!.id,
          value: structuredClone(BUILTIN_ARCHITECTURE_RULE_PRESETS[0]!),
        },
      ],
      undoOps: [
        {
          target: 'rule',
          action: 'delete',
          id: BUILTIN_ARCHITECTURE_RULE_PRESETS[0]!.id,
        },
      ],
    });
    expect(afterAdd.rules).toHaveLength(1);

    const entOrig = structuredClone(afterAdd.model.entities['svc_order']!);
    const afterEntEdit = dispatcher.dispatch(afterAdd, {
      commandId: nextCommandId('model'),
      timestamp: Date.now() + 1000,
      track: 'model',
      label: '更新实体',
      doOps: [
        {
          target: 'entity',
          action: 'upsert',
          id: 'svc_order',
          value: { ...structuredClone(entOrig), summary: 'Updated' },
        },
      ],
      undoOps: [{ target: 'entity', action: 'upsert', id: 'svc_order', value: entOrig }],
    });
    expect(afterEntEdit.rules).toHaveLength(1);
    expect(validateWorkspace(afterEntEdit).hasHardErrors).toBe(false);
  });

  it('5 类声明式架构规则引擎（forbid_relation / require_fields / forbid_cycle / max_degree / require_relation_policy）精准检测违规', () => {
    const ws = createSeedWorkspace();
    // 构造 5 类典型架构违规
    ws.model.entities['dom_other'] = {
      id: 'dom_other',
      kind: 'domain',
      name: 'Other Domain',
      spec: { boundaryType: 'business_domain', securityZone: 'restricted' },
    };
    ws.model.entities['svc_b'] = {
      id: 'svc_b',
      kind: 'service',
      name: 'Service B',
      parentId: 'dom_other',
      spec: { tier: 'P0' }, // 缺少 owner 和 sla
    };
    ws.model.relations['rel_gw_db_illegal'] = {
      id: 'rel_gw_db_illegal',
      kind: 'data_rw',
      source: { entityId: 'gw_api' },
      target: { entityId: 'db_order' },
      protocol: 'SQL',
    };
    // 制造同步调用环：svc_order -> svc_b -> svc_order（同时跨业务域）
    ws.model.relations['rel_order_to_b'] = {
      id: 'rel_order_to_b',
      kind: 'sync',
      source: { entityId: 'svc_order' },
      target: { entityId: 'svc_b' },
      protocol: 'HTTP', // 未声明 timeoutMs 且非允许的 async
    };
    ws.model.relations['rel_b_to_order'] = {
      id: 'rel_b_to_order',
      kind: 'sync',
      source: { entityId: 'svc_b' },
      target: { entityId: 'svc_order' },
      protocol: 'gRPC',
      timeoutMs: 8000,
    };

    const rules: ArchitectureRule[] = [
      ...BUILTIN_ARCHITECTURE_RULE_PRESETS,
      {
        id: 'rule_max_out_degree',
        name: '服务出度不超过 2',
        severity: 'warning',
        kind: 'max_degree',
        target: { kinds: ['service'] },
        direction: 'out',
        max: 2,
      },
      {
        id: 'rule_cross_domain_policy',
        name: '跨业务域调用须用 gRPC 且超时 <= 3000ms',
        severity: 'error',
        kind: 'require_relation_policy',
        crossDomainOnly: true,
        from: { kinds: ['service'] },
        to: { kinds: ['service'] },
        allowedProtocols: ['gRPC'],
        requireTimeoutMs: true,
        maxTimeoutMs: 3000,
      },
    ];
    ws.rules = rules;

    const report = evaluateArchitectureRules(ws);
    expect(report.passed).toBe(false);
    expect(report.errorCount).toBeGreaterThanOrEqual(3);
    expect(report.violations.some((v) => v.ruleId === 'rule_no_external_to_db' && v.targetId === 'rel_gw_db_illegal')).toBe(true);
    expect(report.violations.some((v) => v.ruleId === 'rule_p0_require_owner_sla' && v.targetId === 'svc_b')).toBe(true);
    const cycleViolation = report.violations.find(
      (v) => v.ruleId === 'rule_no_sync_cycle' && (v.relatedIds?.includes('svc_b') ?? false),
    );
    expect(cycleViolation).toBeDefined();
    // 循环依赖消息必须使用人类可读的实体名称而非原始机器 ID
    expect(cycleViolation?.message).toContain('Order Service');
    expect(cycleViolation?.message).toContain('Service B');
    expect(cycleViolation?.message).not.toContain('svc_b');
    expect(report.violations.some((v) => v.ruleId === 'rule_max_out_degree' && v.targetId === 'svc_order')).toBe(true);
    expect(report.violations.some((v) => v.ruleId === 'rule_cross_domain_policy' && v.targetId === 'rel_order_to_b')).toBe(true);
    expect(report.violations.some((v) => v.ruleId === 'rule_cross_domain_policy' && v.targetId === 'rel_b_to_order')).toBe(true);
    expect(formatFitnessReportMarkdown(report)).toContain('rule_no_external_to_db');

    // 验证畸形规则 YAML 返回明确 E_YAML_SYNTAX 诊断不崩溃
    const badDiags: ReturnType<typeof validateWorkspace>['errors'] = [];
    expect(parseArchitectureRulesYaml('rules: [bad', badDiags)).toEqual([]);
    expect(badDiags.some((d) => d.code === 'E_YAML_SYNTAX')).toBe(true);
  });

  it('Pre-Change Architecture Brief 单次聚合返回拓扑、数据契约/PII、影响面、P0 链路、ADR、规则与检查清单', () => {
    const ws = createSeedWorkspace();
    ws.rules = [...BUILTIN_ARCHITECTURE_RULE_PRESETS];
    ws.model.adrs = {
      adr_001: {
        id: 'adr_001',
        title: 'Order Service Owns Orders DB',
        status: 'accepted',
        date: '2026-03-01',
        context: 'Avoid shared database coupling',
        decision: 'Only svc_order writes to db_order',
        entityIds: ['svc_order', 'db_order'],
      },
    };
    ws.model.overlays = {
      prod: {
        id: 'prod',
        name: 'Production',
        entityOverrides: {
          svc_order: { replicas: 12, summary: 'Prod Order Core' },
        },
      },
    };

    const brief = buildPreChangeBrief(ws, 'svc_order', { envOverlayId: 'prod', maxDepth: 2 });
    expect(brief).not.toBeNull();
    expect(brief?.envOverlayId).toBe('prod');
    expect(brief?.target.summary).toBe('Prod Order Core');
    expect(brief?.neighborhood.outgoing.length).toBeGreaterThan(0);
    // 自动捕获 svc_order 访问的 db_order 下属表与 PII 字段（buyer_phone）
    expect(brief?.dataConstraints.some((d) => d.entityId === 'tbl_orders')).toBe(true);
    expect(
      brief?.dataConstraints.some((d) => d.piiColumns.includes('buyer_phone')),
    ).toBe(true);
    expect(brief?.adrs.some((a) => a.id === 'adr_001')).toBe(true);
    expect(brief?.governance.applicableRules.length).toBeGreaterThan(0);
    expect(brief?.checklist.some((c) => c.includes('PII'))).toBe(true);
    expect(brief?.briefMarkdown).toContain('# Pre-Change Architecture Brief');
    expect(brief?.briefMarkdown).toContain('## Actionable Pre-Change Checklist');
  });

  it('MCP 治理中枢：动态 overlays/views/rules 资源、arch_pre_change_brief、arch_check_rules、arch_upsert_rule 与 RFC --env', async () => {
    const ws = createSeedWorkspace();
    ws.model.overlays = {
      prod: {
        id: 'prod',
        name: 'Production',
        entityOverrides: {
          svc_order: { summary: 'Prod Order Service' },
        },
      },
    };
    const mem = createMemoryHost(serializeWorkspace(ws));
    const server = new ArchMcpServer(mem.host);

    // 1. resources/list 包含动态 overlays 与 views 资源以及 arch://rules.yaml
    const resList = await server.handleRequest({
      jsonrpc: '2.0',
      id: 1,
      method: 'resources/list',
    });
    const uris = ((resList?.result as { resources: Array<{ uri: string }> }).resources).map(
      (r) => r.uri,
    );
    expect(uris).toContain('arch://rules.yaml');
    expect(uris).toContain('arch://model/overlays/prod.yaml');
    expect(uris).toContain('arch://views/view_l1_system.view.yaml');

    // 2. resources/read 可读取动态 overlay 与 view
    const readOverlay = await server.handleRequest({
      jsonrpc: '2.0',
      id: 2,
      method: 'resources/read',
      params: { uri: 'arch://model/overlays/prod.yaml' },
    });
    expect(
      (readOverlay?.result as { contents: Array<{ text: string }> }).contents[0]?.text,
    ).toContain('Prod Order Service');

    const readView = await server.handleRequest({
      jsonrpc: '2.0',
      id: 3,
      method: 'resources/read',
      params: { uri: 'arch://views/view_l1_system.view.yaml' },
    });
    expect(
      (readView?.result as { contents: Array<{ text: string }> }).contents[0]?.text,
    ).toContain('view_l1_system');

    // 3. arch_upsert_rule 载入预设仅写 rules.yaml，不碰 model/ 与 views/
    const upsertRes = await server.handleRequest({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'arch_upsert_rule', arguments: { loadPresets: true } },
    });
    const upsertPayload = JSON.parse(
      (upsertRes?.result as McpToolCallResult).content[0]!.text,
    ) as { writtenFiles: string[]; evaluation: { ruleCount: number } };
    expect(upsertPayload.writtenFiles).toEqual(['rules.yaml']);
    expect(mem.written).toEqual(['rules.yaml']);
    expect(upsertPayload.evaluation.ruleCount).toBe(BUILTIN_ARCHITECTURE_RULE_PRESETS.length);

    // 4. arch_pre_change_brief 单次调用返回完整简报
    const briefRes = await server.handleRequest({
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: {
        name: 'arch_pre_change_brief',
        arguments: { entityId: 'svc_order', env: 'prod', includeMarkdown: true },
      },
    });
    const briefPayload = JSON.parse(
      (briefRes?.result as McpToolCallResult).content[0]!.text,
    ) as { envOverlayId: string; markdown: string; governance: { ruleCount: number } };
    expect(briefPayload.envOverlayId).toBe('prod');
    expect(briefPayload.governance.ruleCount).toBe(BUILTIN_ARCHITECTURE_RULE_PRESETS.length);
    expect(briefPayload.markdown).toContain('svc_order');

    // 5. arch_export_rfc 支持 env overlay
    const rfcRes = await server.handleRequest({
      jsonrpc: '2.0',
      id: 6,
      method: 'tools/call',
      params: {
        name: 'arch_export_rfc',
        arguments: { env: 'prod', svgMode: 'none' },
      },
    });
    const rfcPayload = JSON.parse(
      (rfcRes?.result as McpToolCallResult).content[0]!.text,
    ) as { envOverlayId: string; markdown: string };
    expect(rfcPayload.envOverlayId).toBe('prod');
    expect(rfcPayload.markdown).toContain('Prod Order Service');

    // 6. --readonly 模式拦截 arch_upsert_rule，但允许 arch_pre_change_brief 与 arch_check_rules
    const roServer = new ArchMcpServer(mem.host, { readOnly: true });
    const roWrite = await roServer.handleRequest({
      jsonrpc: '2.0',
      id: 7,
      method: 'tools/call',
      params: { name: 'arch_upsert_rule', arguments: { loadPresets: true } },
    });
    expect((roWrite?.result as McpToolCallResult).isError).toBe(true);

    const roCheck = await roServer.handleRequest({
      jsonrpc: '2.0',
      id: 8,
      method: 'tools/call',
      params: { name: 'arch_check_rules', arguments: {} },
    });
    expect((roCheck?.result as McpToolCallResult).isError).not.toBe(true);
  });

  it('CLI 真实子进程 E2E：arch rules --init / arch validate 规则门禁 / arch brief 输出简报', () => {
    const cliPath = path.resolve(process.cwd(), 'dist-cli/arch-cli.mjs');
    if (!fs.existsSync(cliPath)) return;

    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'arch-v014-cli-'));
    try {
      const ws = createSeedWorkspace();
      // 添加一条违规直连边：gw_api -> db_order
      ws.model.relations['rel_bad_gw_db'] = {
        id: 'rel_bad_gw_db',
        kind: 'data_rw',
        source: { entityId: 'gw_api' },
        target: { entityId: 'db_order' },
        protocol: 'SQL',
      };
      const files = serializeWorkspace(ws);
      const archDir = path.join(tmpRoot, '.arch');
      for (const [rel, content] of Object.entries(files)) {
        const abs = path.join(archDir, rel);
        fs.mkdirSync(path.dirname(abs), { recursive: true });
        fs.writeFileSync(abs, content, 'utf8');
      }

      // 1. arch rules --init 初始化 .arch/rules.yaml
      const initRun = spawnSync(process.execPath, [cliPath, 'rules', tmpRoot, '--init'], {
        encoding: 'utf8',
      });
      expect(initRun.status).toBe(0);
      expect(fs.existsSync(path.join(archDir, 'rules.yaml'))).toBe(true);
      expect(serializeArchitectureRulesYaml(BUILTIN_ARCHITECTURE_RULE_PRESETS).length).toBeGreaterThan(20);

      // 2. arch validate 必须因规则 error 违规返回退出码 1（CI 门禁拦截），而 --no-rules 返回 0
      const valFail = spawnSync(process.execPath, [cliPath, 'validate', tmpRoot, '--json'], {
        encoding: 'utf8',
      });
      expect(valFail.status).toBe(1);
      const valJson = JSON.parse(valFail.stdout) as { ok: boolean; ruleErrorCount: number };
      expect(valJson.ok).toBe(false);
      expect(valJson.ruleErrorCount).toBeGreaterThanOrEqual(1);

      const valSkip = spawnSync(process.execPath, [cliPath, 'validate', tmpRoot, '--no-rules'], {
        encoding: 'utf8',
      });
      expect(valSkip.status).toBe(0);

      // 3. arch brief svc_order 输出完整 Markdown 简报
      const briefRun = spawnSync(process.execPath, [cliPath, 'brief', 'svc_order', tmpRoot], {
        encoding: 'utf8',
      });
      expect(briefRun.status).toBe(0);
      expect(briefRun.stdout).toContain('# Pre-Change Architecture Brief');
      expect(briefRun.stdout).toContain('## Actionable Pre-Change Checklist');
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
