import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { validateSafeGitRef } from '../cli/gitLoader';
import { parseProtobufEndpoints } from '../core/engine/assetImport';
import { exportDatabaseToSqlDdl, syncSqlDdlToWorkspace } from '../core/engine/ddlSync';
import { parseK8sManifests } from '../core/engine/k8sImport';
import { computeSemanticDiff, formatSemanticDiffMarkdown, formatSemanticDiffText } from '../core/engine/semanticDiff';
import { deserializeWorkspaceWithDiagnostics, serializeWorkspace } from '../core/engine/serializer';
import {
  applyCandidateDecisions,
  classifyRepoAssetFile,
  parseSourcesConfig,
  scanAssetsToStaging,
} from '../core/engine/staging';
import { generateStandaloneSvg } from '../core/engine/svgExporter';
import { healWorkspace, validateWorkspace } from '../core/engine/validator';
import { ArchMcpServer } from '../core/mcp/archMcpServer';
import type { McpWorkspaceHost } from '../core/mcp/protocol';
import { createSeedWorkspace } from '../core/schema/seedWorkspace';
import type { WorkspaceState } from '../core/schema/types';
import {
  NativeFsAdapter,
  type ExternalFileChangeEvent,
  type GitStatusInfo,
  type NativeFsTransport,
} from '../core/storage/nativeFs';
import { sha256Hex } from '../core/storage/virtualFs';
import { NodeMcpWorkspaceHost } from '../mcp/nodeHost';
import { CommandDispatcher, nextCommandId } from '../store/commandBus';
import {
  compareSemver,
  parseSha256SumsText,
  sanitizeReleaseNotes,
} from '../utils/updateChecker';

function createInMemoryMcpHost(initialFiles: Record<string, string>): {
  host: McpWorkspaceHost;
  files: Record<string, string>;
} {
  const files: Record<string, string> = { ...initialFiles };
  const host: McpWorkspaceHost = {
    async loadWorkspaceFiles() {
      return { rootDir: '/mem/.arch', files: { ...files } };
    },
    async writeWorkspaceFileAtomic(relPath: string, content: string) {
      files[relPath] = content;
    },
    async deleteWorkspaceFile(relPath: string) {
      delete files[relPath];
    },
  };
  return { host, files };
}

describe('v0.13.x P0 安全、状态机与一致性热修复回归测试', () => {
  it('双轨 CommandDispatcher：跨轨 Redo 按原始执行正序重做，且 view_node 原子补丁不覆盖后续视图排版', () => {
    const dispatcher = new CommandDispatcher();
    let ws: WorkspaceState = createSeedWorkspace();
    const view1 = 'view_l1_system';
    const view2 = 'view_er_order_db';

    // 1. ModelCommand：在 view1 创建实体 svc_pay + 原子放节点（使用 view_node 而非整份 view 快照）
    ws = dispatcher.dispatch(ws, {
      commandId: nextCommandId('model'),
      timestamp: 1000,
      track: 'model',
      viewId: view1,
      label: '新建 svc_pay',
      doOps: [
        {
          target: 'entity',
          action: 'upsert',
          id: 'svc_pay',
          value: { id: 'svc_pay', kind: 'service', name: 'Pay Service' },
        },
        {
          target: 'view_node',
          action: 'upsert',
          viewId: view1,
          id: 'svc_pay',
          value: { x: 100, y: 100 },
        },
      ],
      undoOps: [
        { target: 'view_node', action: 'delete', viewId: view1, id: 'svc_pay' },
        { target: 'entity', action: 'delete', id: 'svc_pay' },
      ],
    });

    // 2. ViewCommand：在 view1 移动已有节点 svc_order
    const prevOrderNode = structuredClone(ws.views[view1]!.nodes['svc_order']!);
    const movedOrderNode = { ...prevOrderNode, x: 777, y: 333 };
    ws = dispatcher.dispatch(ws, {
      commandId: nextCommandId('view'),
      timestamp: 1000, // 故意使用同毫秒时间戳验证单调 seq 排序
      track: 'view',
      viewId: view1,
      label: '移动 svc_order',
      doOps: [
        { target: 'view_node', action: 'upsert', viewId: view1, id: 'svc_order', value: movedOrderNode },
      ],
      undoOps: [
        { target: 'view_node', action: 'upsert', viewId: view1, id: 'svc_order', value: prevOrderNode },
      ],
    });

    // 切到 view2 按 Undo：撤销 modelStack 的新建 svc_pay，不应丢失 view1 中 svc_order 的新坐标 (777, 333)
    const crossViewUndo = dispatcher.undo(ws, view2);
    ws = crossViewUndo.workspace;
    expect(ws.model.entities['svc_pay']).toBeUndefined();
    expect(ws.views[view1]?.nodes['svc_pay']).toBeUndefined();
    expect(ws.views[view1]?.nodes['svc_order']?.x).toBe(777);
    expect(ws.views[view1]?.nodes['svc_order']?.y).toBe(333);

    // 切回 view1 再按 Undo，撤销移动 svc_order；再连按两次 Redo：必须先重做较早的 M1，再重做较晚的 V1
    const undo2 = dispatcher.undo(ws, view1);
    ws = undo2.workspace;
    expect(ws.views[view1]?.nodes['svc_order']?.x).toBe(prevOrderNode.x);

    const redo1 = dispatcher.redo(ws, view1);
    ws = redo1.workspace;
    expect(redo1.redone?.label).toBe('新建 svc_pay');
    expect(ws.model.entities['svc_pay']).toBeDefined();

    const redo2 = dispatcher.redo(ws, view1);
    ws = redo2.workspace;
    expect(redo2.redone?.label).toBe('移动 svc_order');
    expect(ws.views[view1]?.nodes['svc_order']?.x).toBe(777);
  });

  it('NativeFsAdapter：外部回滚到曾自写版本不被旧哈希吞掉，且自身删文件不触发外部 deleted 回声', async () => {
    const seed = createSeedWorkspace();
    const disk = new Map<string, string>(Object.entries(serializeWorkspace(seed)));
    let listener: ((e: ExternalFileChangeEvent) => void) | null = null;
    const emitExternal = (e: ExternalFileChangeEvent): void => {
      listener?.(e);
    };

    const transport: NativeFsTransport = {
      async openWorkspace(rootDir) {
        return { rootDir, files: Object.fromEntries(disk.entries()) };
      },
      async listFiles() {
        return Array.from(disk.keys()).sort();
      },
      async readFile(rel) {
        return disk.get(rel) ?? null;
      },
      async writeFileAtomic(rel, content) {
        disk.set(rel, content);
        return { sha256: sha256Hex(content) };
      },
      async deleteFile(rel) {
        disk.delete(rel);
      },
      async getGitStatus(): Promise<GitStatusInfo> {
        return { isGitRepo: false, branch: null, dirtyFiles: {} };
      },
      async getGitBaseline() {
        return null;
      },
      subscribeExternalChange(handler) {
        listener = handler;
        return () => {
          listener = null;
        };
      },
    };

    const adapter = new NativeFsAdapter(transport);
    await adapter.openWorkspace('/repo/.arch');

    const received: Array<{ path: string; content: string }> = [];
    adapter.onExternalChange((p, c) => received.push({ path: p, content: c }));

    // 1. 自写 V1
    const v1 = disk.get('model/entities.yaml')! + '\n# v1\n';
    await adapter.writeFiles({ 'model/entities.yaml': v1 });
    // 回声事件被抑制
    emitExternal({ path: 'model/entities.yaml', content: v1, sha256: sha256Hex(v1) });
    expect(received).toHaveLength(0);

    // 2. 外部修改为 V2
    const v2 = disk.get('model/entities.yaml')! + '\n# external-v2\n';
    emitExternal({ path: 'model/entities.yaml', content: v2, sha256: sha256Hex(v2) });
    expect(received).toHaveLength(1);

    // 3. 外部 git restore 回滚回 V1：必须再次触发外部变更，不能被旧哈希吞掉！
    emitExternal({ path: 'model/entities.yaml', content: v1, sha256: sha256Hex(v1) });
    expect(received).toHaveLength(2);
    expect(received[1]?.content).toBe(v1);

    // 4. 自身删除视图文件后，紧随而来的 deleted:true 事件必须被静默抑制
    const nextWs = structuredClone(seed);
    delete nextWs.views['view_er_order_db'];
    await adapter.writeWorkspace(nextWs);
    emitExternal({ path: 'views/view_er_order_db.view.yaml', content: '', deleted: true });
    expect(received).toHaveLength(2);
  });

  it('MCP Server：阻断 E_YAML_SYNTAX 覆写清空、删除最后一条 ADR 真正删文件、--readonly 拦截扫描工具', async () => {
    const seed = createSeedWorkspace();
    const baseFiles = serializeWorkspace(seed);

    // A. 存在 E_YAML_SYNTAX 损坏文件时，写盘必须被硬阻断，原文件纹丝不动
    const brokenRaw = 'schemaVersion: "0.2"\nentities:\n  bad: [unterminated\n';
    const brokenMem = createInMemoryMcpHost({
      ...baseFiles,
      'model/entities.yaml': brokenRaw,
    });
    const brokenServer = new ArchMcpServer(brokenMem.host);
    const writeRes = await brokenServer.handleRequest({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: {
        name: 'arch_upsert_entity',
        arguments: { id: 'svc_new', kind: 'service', name: 'New Service' },
      },
    });
    const toolResA = writeRes?.result as {
      isError?: boolean;
      content: Array<{ text: string }>;
    };
    const payloadA = JSON.parse(toolResA.content[0]!.text) as {
      error?: string;
      lint?: { errors?: Array<{ code: string }> };
    };
    expect(toolResA.isError).toBe(true);
    expect(payloadA.error).toContain('Write blocked');
    expect(payloadA.lint?.errors?.some((e) => e.code === 'E_YAML_SYNTAX')).toBe(true);
    expect(brokenMem.files['model/entities.yaml']).toBe(brokenRaw);

    // B. 删除最后一条 ADR 时，model/adrs.yaml 必须从宿主被删除，防止复活
    const adrMem = createInMemoryMcpHost(baseFiles);
    const adrServer = new ArchMcpServer(adrMem.host);
    await adrServer.handleRequest({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: {
        name: 'arch_upsert_adr',
        arguments: {
          id: 'adr_001',
          title: 'Use Rust',
          status: 'accepted',
          date: '2026-03-01',
          context: 'Need native fs',
          decision: 'Adopt Rust Tauri 2',
        },
      },
    });
    expect(adrMem.files['model/adrs.yaml']).toBeDefined();

    await adrServer.handleRequest({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: {
        name: 'arch_upsert_adr',
        arguments: { id: 'adr_001', delete: true },
      },
    });
    expect(adrMem.files['model/adrs.yaml']).toBeUndefined();

    // C. --readonly 模式下调用 arch_scan_repo 必须被统一拦截
    const roServer = new ArchMcpServer(adrMem.host, { readOnly: true });
    const roRes = await roServer.handleRequest({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'arch_scan_repo', arguments: {} },
    });
    expect((roRes?.result as { isError?: boolean }).isError).toBe(true);
  });

  it('安全边界：validateSafeGitRef 阻断 flag 注入，svgExporter 转义非法 ID 并做视图命名空间隔离', () => {
    expect(() => validateSafeGitRef('--output=/tmp/evil')).toThrow();
    expect(() => validateSafeGitRef('-n')).toThrow();
    expect(validateSafeGitRef('HEAD~1')).toBe('HEAD~1');
    expect(validateSafeGitRef('origin/main')).toBe('origin/main');

    // SVG clipPath 视图命名空间隔离与非法字符清洗（防 HTML RFC Stored XSS 与跨视图裁切冲突）
    const ws = createSeedWorkspace();
    ws.model.entities['svc_xss"><script>alert(1)</script>'] = {
      id: 'svc_xss"><script>alert(1)</script>',
      kind: 'service',
      name: 'Unsafe ID',
    };
    ws.views['view_l1_system']!.nodes['svc_xss"><script>alert(1)</script>'] = { x: 40, y: 40 };

    const svgDoc = generateStandaloneSvg(ws, 'view_l1_system', 'dark');
    expect(svgDoc.svg).not.toContain('<script>');
    // 卡片色条改用纯几何圆弧路径（零 clipPath 依赖，避免外部 SVG 阅读器直角溢出），网格 pattern 仍保留视图命名空间隔离
    expect(svgDoc.svg).not.toContain('<clipPath');
    expect(svgDoc.svg).toContain('export-grid-view_l1_system-dark');
  });

  it('内核一致性：无引号 ADR 日期不丢失、semanticDiff 完整输出 ADR/Overlay、healWorkspace 清理悬空 ADR/Overlay 引用', () => {
    const seed = createSeedWorkspace();
    const files = serializeWorkspace(seed);
    files['model/adrs.yaml'] = [
      'schemaVersion: "0.2"',
      'adrs:',
      '  adr_001:',
      '    title: Unquoted Date ADR',
      '    status: accepted',
      '    date: 2026-03-15',
      '    context: Test unquoted YAML timestamp',
      '    decision: Preserve as ISO date string',
      '    entityIds:',
      '      - svc_order',
      '      - svc_nonexistent',
      '',
    ].join('\n');

    const parsed = deserializeWorkspaceWithDiagnostics(files);
    expect(parsed.workspace.model.adrs?.['adr_001']?.date).toBe('2026-03-15');

    // semanticDiff 格式化器必须输出 ADR 明细
    const diff = computeSemanticDiff(seed, parsed.workspace);
    expect(diff.summary.adrsAdded).toBe(1);
    expect(formatSemanticDiffText(diff, 'HEAD')).toContain('adr_001');
    expect(formatSemanticDiffMarkdown(diff, 'HEAD')).toContain('### ADRs');

    // healWorkspace 清理悬空 ADR entityIds 后 0 警告
    const healed = healWorkspace(parsed.workspace);
    expect(healed.workspace.model.adrs?.['adr_001']?.entityIds).toEqual(['svc_order']);
    const afterReport = validateWorkspace(healed.workspace);
    expect(afterReport.warnings).toHaveLength(0);
  });

  it('updateChecker semver pre-release 比较与 NodeMcpWorkspaceHost 路径越界阻断', async () => {
    expect(compareSemver('0.14.0', '0.14.0-rc.1')).toBe(1);
    expect(compareSemver('0.14.0-rc.2', '0.14.0-rc.1')).toBe(1);
    expect(compareSemver('0.14.0-rc.1', '0.14.0')).toBe(-1);

    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'arch-host-sec-'));
    try {
      const archDir = path.join(tmpRoot, '.arch');
      fs.mkdirSync(path.join(archDir, 'model'), { recursive: true });
      fs.writeFileSync(path.join(archDir, 'workspace.yaml'), 'schemaVersion: "0.2"\n', 'utf8');
      const host = new NodeMcpWorkspaceHost(tmpRoot);
      await expect(host.readRepoFile('../outside.txt')).rejects.toThrow();
      await expect(host.writeWorkspaceFileAtomic('../escape.yaml', 'x')).rejects.toThrow();
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('CommandDispatcher：mergeKey 600ms 合并连续输入为单条 Undo，且 view_group 原子补丁不覆盖后续节点排版', () => {
    const dispatcher = new CommandDispatcher();
    let ws: WorkspaceState = createSeedWorkspace();
    const viewId = 'view_l1_system';

    const orig = structuredClone(ws.model.entities['svc_order']!);
    const step1 = { ...structuredClone(orig), name: 'Order S' };
    const step2 = { ...structuredClone(orig), name: 'Order Svc' };

    ws = dispatcher.dispatch(ws, {
      commandId: nextCommandId('model'),
      timestamp: 2000,
      track: 'model',
      mergeKey: 'ent:svc_order',
      label: '重命名 Order S',
      doOps: [{ target: 'entity', action: 'upsert', id: 'svc_order', value: step1 }],
      undoOps: [{ target: 'entity', action: 'upsert', id: 'svc_order', value: orig }],
    });
    ws = dispatcher.dispatch(ws, {
      commandId: nextCommandId('model'),
      timestamp: 2300,
      track: 'model',
      mergeKey: 'ent:svc_order',
      label: '重命名 Order Svc',
      doOps: [{ target: 'entity', action: 'upsert', id: 'svc_order', value: step2 }],
      undoOps: [{ target: 'entity', action: 'upsert', id: 'svc_order', value: step1 }],
    });

    // 两次 300ms 内连续编辑合并为 1 次 Undo，一次 Undo 直接回到原始名称且撤销栈清空
    expect(dispatcher.getSnapshot(viewId).canUndo).toBe(true);
    const undone = dispatcher.undo(ws, viewId);
    ws = undone.workspace;
    expect(ws.model.entities['svc_order']?.name).toBe(orig.name);
    expect(dispatcher.getSnapshot(viewId).canUndo).toBe(false);

    // view_group 原子增删不会覆盖并发的节点拖拽坐标
    ws = dispatcher.dispatch(ws, {
      commandId: nextCommandId('model'),
      timestamp: 3000,
      track: 'model',
      viewId,
      label: '添加原子分组',
      doOps: [
        {
          target: 'view_group',
          action: 'upsert',
          viewId,
          id: 'vg_atomic',
          value: { id: 'vg_atomic', title: 'Atomic Group', x: 10, y: 10, width: 200, height: 150 },
        },
      ],
      undoOps: [{ target: 'view_group', action: 'delete', viewId, id: 'vg_atomic' }],
    });
    const prevNode = structuredClone(ws.views[viewId]!.nodes['svc_order']!);
    ws = dispatcher.dispatch(ws, {
      commandId: nextCommandId('view'),
      timestamp: 3100,
      track: 'view',
      viewId,
      label: '移动节点',
      doOps: [
        {
          target: 'view_node',
          action: 'upsert',
          viewId,
          id: 'svc_order',
          value: { ...prevNode, x: 999, y: 888 },
        },
      ],
      undoOps: [{ target: 'view_node', action: 'upsert', viewId, id: 'svc_order', value: prevNode }],
    });

    // 跨视图撤销 modelStack 的 view_group，必须保留 view1 中 svc_order 的新坐标 (999, 888)
    ws = dispatcher.undo(ws, 'view_er_order_db').workspace;
    expect(ws.views[viewId]?.visualGroups?.some((g) => g.id === 'vg_atomic')).toBeFalsy();
    expect(ws.views[viewId]?.nodes['svc_order']?.x).toBe(999);
  });

  it('parseSha256SumsText：准确提取匹配安装包的 64 位 SHA-256 哈希', () => {
    const hashA = 'a'.repeat(64);
    const hashB = 'b'.repeat(64);
    const sums = [
      `${hashA}  Arch.Workbench_0.13.0_x64-setup.exe`,
      `${hashB} *arch-cli.mjs`,
      'invalid-line',
    ].join('\n');
    expect(parseSha256SumsText(sums, 'Arch.Workbench_0.13.0_x64-setup.exe')).toBe(hashA);
    expect(parseSha256SumsText(sums, 'arch-cli.mjs')).toBe(hashB);
    expect(parseSha256SumsText(sums, 'missing.exe')).toBeNull();
  });

  it('sanitizeReleaseNotes：剥离草稿占位 HTML 注释并规范化换行', () => {
    expect(
      sanitizeReleaseNotes(
        '<!-- auto-created draft; will be published once all platform installers and CLI/MCP bundles finish -->',
      ),
    ).toBe('');
    expect(
      sanitizeReleaseNotes(
        '<!-- internal -->\r\n## 本次更新\r\n\r\n\r\n- 修复发布说明\r\n<!-- multi\nline -->\r\n- 增强预览  \r\n',
      ),
    ).toBe('## 本次更新\n\n- 修复发布说明\n\n- 增强预览');
  });

  it('validator 与 healWorkspace：深度校验并自愈 Flow entryPoint/subFlowId 与 View defaultFlowId/lifelineOrder', () => {
    const ws = createSeedWorkspace();
    const firstFlow = Object.values(ws.model.flows)[0]!;
    firstFlow.entryPoint = { entityId: 'svc_ghost', memberId: 'ep_ghost' };
    firstFlow.steps.push({
      order: 99,
      relationId: firstFlow.steps[0]!.relationId,
      subFlowId: firstFlow.id, // 自递归 subFlowId
    });
    ws.views['view_seq_broken'] = {
      schemaVersion: '0.2',
      id: 'view_seq_broken',
      name: 'Broken Seq',
      kind: 'flow',
      defaultFlowId: 'flow_nonexistent',
      lifelineOrder: ['svc_order', 'svc_ghost'],
      nodes: {},
    };
    ws.config.defaultViewId = 'view_missing_default';

    const report = validateWorkspace(ws);
    expect(report.warnings.some((w) => w.message.includes('entryPoint'))).toBe(true);
    expect(report.warnings.some((w) => w.message.includes('subFlowId'))).toBe(true);
    expect(report.warnings.some((w) => w.message.includes('defaultFlowId'))).toBe(true);
    expect(report.warnings.some((w) => w.message.includes('lifelineOrder'))).toBe(true);
    expect(report.warnings.some((w) => w.message.includes('defaultViewId'))).toBe(true);

    const healed = healWorkspace(ws);
    const healedFlow = healed.workspace.model.flows[firstFlow.id]!;
    expect(healedFlow.entryPoint).toBeUndefined();
    expect(healedFlow.steps.every((s) => s.subFlowId === undefined)).toBe(true);
    expect(healed.workspace.views['view_seq_broken']?.defaultFlowId).toBeUndefined();
    expect(healed.workspace.views['view_seq_broken']?.lifelineOrder).toEqual(['svc_order']);
  });

  it('parseK8sManifests：两阶段解析支持 Service/Ingress 声明在 Deployment 之前、跨命名空间隔离与 kind: List 展平', () => {
    const yamlText = `
apiVersion: v1
kind: List
items:
  - apiVersion: networking.k8s.io/v1
    kind: Ingress
    metadata:
      name: shop-ingress
      namespace: prod-a
    spec:
      rules:
        - http:
            paths:
              - path: /
                backend:
                  service:
                    name: api-svc
                    port:
                      number: 80
  - apiVersion: v1
    kind: Service
    metadata:
      name: api-svc
      namespace: prod-a
    spec:
      selector:
        app: api-a
  - apiVersion: apps/v1
    kind: Deployment
    metadata:
      name: api-deploy
      namespace: prod-a
    spec:
      template:
        metadata:
          labels:
            app: api-a
        spec:
          containers:
            - name: api
              image: myorg/api:1.0
  - apiVersion: apps/v1
    kind: Deployment
    metadata:
      name: api-deploy
      namespace: prod-b
    spec:
      template:
        metadata:
          labels:
            app: api-b
        spec:
          containers:
            - name: api
              image: myorg/api:2.0
`;
    const parsed = parseK8sManifests(yamlText);
    // 跨命名空间同名 Deployment 不应相互覆盖
    const deploys = parsed.workloads.filter((w) => w.name === 'api-deploy');
    expect(deploys).toHaveLength(2);
    expect(deploys.map((d) => d.namespace).sort()).toEqual(['prod-a', 'prod-b']);
    // Ingress 先于 Service 先于 Deployment 仍能精确解析 Ingress -> Deployment 依赖
    expect(
      parsed.dependencies.some(
        (d) => d.sourceName === 'shop-ingress' && d.targetName === 'api-deploy',
      ),
    ).toBe(true);
  });

  it('parseProtobufEndpoints：支持嵌套 message/oneof 且不误删字符串内的 https:// 链接', () => {
    const proto = `
syntax = "proto3";
package shop.v1;

// line comment
message CreateOrderRequest {
  string order_id = 1;
  message ShippingAddress {
    string city = 1;
    string zip = 2;
  }
  oneof payment_method {
    string card_token = 2;
    string wallet_id = 3;
  }
  ShippingAddress address = 4;
}

message CreateOrderResponse {
  string status = 1;
}

service OrderService {
  rpc CreateOrder(CreateOrderRequest) returns (CreateOrderResponse) {
    option (google.api.http) = {
      post: "https://api.example.com/v1/orders"
    };
  }
}
`;
    const eps = parseProtobufEndpoints(proto);
    expect(eps).toHaveLength(1);
    expect(eps[0]?.name).toBe('CreateOrder');
    const reqNames = (eps[0]?.requestFields ?? []).map((f) => f.name);
    expect(reqNames).toContain('order_id');
    expect(reqNames).toContain('address');
    expect(reqNames).toContain('card_token');
    expect(reqNames).toContain('wallet_id');
  });

  it('SQL DDL 解析与导出：隔离字符串 DEFAULT 字面量、ON DELETE SET DEFAULT、反引号、ALTER TABLE FK 与非 public schema', () => {
    const ws = createSeedWorkspace();
    const ddl = `
CREATE TABLE \`billing\`.\`invoices\` (
  \`id\` uuid PRIMARY KEY,
  \`order_id\` uuid NOT NULL,
  \`note\` varchar(64) DEFAULT 'NOT NULL UNIQUE',
  \`parent_id\` uuid REFERENCES \`billing\`.\`invoices\`(\`id\`) ON DELETE SET DEFAULT
);
ALTER TABLE \`billing\`.\`invoices\`
  ADD CONSTRAINT fk_invoices_orders FOREIGN KEY (\`order_id\`) REFERENCES orders(id);
CREATE UNIQUE INDEX idx_invoices_order_id ON \`billing\`.\`invoices\` (\`order_id\`);
`;
    const res = syncSqlDdlToWorkspace(ws, 'db_order', 'view_er_order_db', ddl);
    expect(res.addedTables).toEqual(['invoices']);
    const invoices = Object.values(res.workspace.model.entities).find(
      (e) => e.kind === 'table' && e.name === 'invoices',
    );
    expect(invoices?.kind).toBe('table');
    const noteCol = invoices?.members?.find((m) => m.name === 'note');
    expect(noteCol?.defaultValue).toBe("'NOT NULL UNIQUE'");
    expect(noteCol?.constraints ?? []).not.toContain('NN');
    expect(noteCol?.constraints ?? []).not.toContain('UQ');

    const parentCol = invoices?.members?.find((m) => m.name === 'parent_id');
    expect(parentCol?.defaultValue).toBeUndefined();
    expect(parentCol?.constraints).toContain('FK');

    const orderIdCol = invoices?.members?.find((m) => m.name === 'order_id');
    expect(orderIdCol?.constraints).toContain('FK');
    expect(orderIdCol?.constraints).toContain('IDX');
    expect(orderIdCol?.constraints).toContain('UQ');

    const exported = exportDatabaseToSqlDdl(res.workspace, 'db_order');
    expect(exported).toContain('CREATE TABLE billing.invoices (');
    expect(exported).toContain('CREATE UNIQUE INDEX idx_invoices_order_id ON billing.invoices (order_id);');
  });

  it('Staging：损坏 sources.yaml 降级不崩溃、识别 ConfigMap/List、多文件 SQL 跨文件外键且 L1 视图不落地 component', () => {
    expect(parseSourcesConfig('sources: [unterminated')).toEqual({
      schemaVersion: '0.2',
      sources: [],
    });
    expect(
      classifyRepoAssetFile('k8s/cm.yaml', 'apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: app-cfg\n'),
    ).toBe('kubernetes');

    const ws = createSeedWorkspace();
    const scan = scanAssetsToStaging(ws, [
      {
        filePath: 'k8s/cm.yaml',
        kind: 'kubernetes',
        content: 'apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: app-cfg\n',
      },
      {
        filePath: 'sql/01_tenants.sql',
        kind: 'sql_ddl',
        content: 'CREATE TABLE tenants (id uuid PRIMARY KEY, name text NOT NULL);',
      },
      {
        filePath: 'sql/02_projects.sql',
        kind: 'sql_ddl',
        content: 'CREATE TABLE projects (id uuid PRIMARY KEY, tenant_id uuid REFERENCES tenants(id));',
      },
    ]);

    // 跨文件 SQL 外键必须被识别为候选关系
    expect(
      scan.staging.candidates.some(
        (c) => c.itemKind === 'relation' && c.relation?.kind === 'foreign_key',
      ),
    ).toBe(true);

    // 采纳 ConfigMap (component) 候选时，写入 model 但不得违反视图规则落在 L1 系统架构视图上
    const cmCand = scan.staging.candidates.find(
      (c) => c.itemKind === 'entity' && c.entity?.kind === 'component',
    );
    expect(cmCand).toBeDefined();
    const applied = applyCandidateDecisions(ws, scan.staging, [
      { candidateId: cmCand!.id, decision: 'accept' },
    ]);
    expect(applied.workspace.model.entities[cmCand!.entity!.id]).toBeDefined();
    expect(applied.workspace.views['view_l1_system']?.nodes[cmCand!.entity!.id]).toBeUndefined();
  });
});
