import { describe, expect, it } from 'vitest';
import { estimateTextDisplayWidth } from '../core/engine/canvasLint';
import { compareCodePoints, stableSortBy } from '../core/engine/deterministicSort';
import {
  evaluateArchitectureRules,
  matchesEntityRuleSelector,
  parseArchitectureRulesYaml,
  serializeArchitectureRulesYaml,
} from '../core/engine/fitnessRules';
import { buildPreChangeBrief } from '../core/engine/preChangeBrief';
import { escapeMd } from '../core/engine/rfcExporter';
import {
  generateStandaloneSvg,
  sanitizeExportFilename,
  truncateByCodePoints,
} from '../core/engine/svgExporter';
import { createSeedWorkspace } from '../core/schema/seedWorkspace';
import type { ArchitectureRule, DiagnosticItem, Flow } from '../core/schema/types';

describe('v0.19 规则校验 / 导出 / 确定性排序', () => {
  it('自环关系也进入 forbid_cycle 规则评估，不再被静默跳过', () => {
    const ws = createSeedWorkspace();
    ws.model.relations['rel_self_loop_order'] = {
      id: 'rel_self_loop_order',
      kind: 'sync',
      source: { entityId: 'svc_order' },
      target: { entityId: 'svc_order' },
      protocol: 'HTTP/2',
      label: '自依赖',
    };
    const rule: ArchitectureRule = {
      id: 'rule_no_self_dependency',
      name: '禁止自依赖',
      severity: 'error',
      kind: 'forbid_cycle',
      scope: { kinds: ['service'] },
    };
    ws.rules = [rule];

    const report = evaluateArchitectureRules(ws);
    const violation = report.violations.find((v) => v.ruleId === rule.id);
    expect(violation).toBeDefined();
    expect(violation?.relatedIds).toEqual(['svc_order', 'svc_order']);
    expect(violation?.message).toContain('成环');
    expect(violation?.message).toContain('Order Service');
    expect(report.errorCount).toBeGreaterThanOrEqual(1);
  });

  it('同一 rules.yaml 重复 rule id 产出 E_DUPLICATE_ID 诊断并保留首次定义', () => {
    const duplicateRules: ArchitectureRule[] = [
      {
        id: 'rule_dup',
        name: 'First Definition',
        severity: 'error',
        kind: 'forbid_relation',
      },
      {
        id: 'rule_dup',
        name: 'Second Definition',
        severity: 'warning',
        kind: 'max_degree',
        max: 3,
      },
    ];
    const yaml = serializeArchitectureRulesYaml(duplicateRules);
    const diagnostics: DiagnosticItem[] = [];
    const parsed = parseArchitectureRulesYaml(yaml, diagnostics);

    expect(parsed).toHaveLength(1);
    expect(parsed[0]?.name).toBe('First Definition');
    expect(diagnostics.some((d) => d.code === 'E_DUPLICATE_ID')).toBe(true);
    expect(diagnostics.find((d) => d.code === 'E_DUPLICATE_ID')?.targetId).toBe('rule_dup');
    expect(diagnostics.find((d) => d.code === 'E_DUPLICATE_ID')?.message).toContain('rule_dup');
  });

  it('超深 / 环状 parent 关系不栈溢出，visited 防环仍然生效', () => {
    const ws = createSeedWorkspace();
    const entities = ws.model.entities;
    const rootId = 'deep_parent_root';
    entities[rootId] = { id: rootId, kind: 'domain', name: 'Deep Root' };

    let previousId = rootId;
    for (let i = 0; i < 20000; i += 1) {
      const id = `deep_parent_${String(i).padStart(5, '0')}`;
      entities[id] = {
        id,
        kind: 'service',
        name: `Deep Parent ${i}`,
        parentId: previousId,
      };
      previousId = id;
    }

    const deepest = entities[previousId];
    if (deepest === undefined) throw new Error('deep parent chain construction failed');
    expect(matchesEntityRuleSelector(deepest, { parentIds: [rootId] }, entities)).toBe(true);

    entities['cyc_parent_a'] = {
      id: 'cyc_parent_a',
      kind: 'domain',
      name: 'Cyclic A',
      parentId: 'cyc_parent_b',
    };
    entities['cyc_parent_b'] = {
      id: 'cyc_parent_b',
      kind: 'domain',
      name: 'Cyclic B',
      parentId: 'cyc_parent_a',
    };
    const cyclic = entities['cyc_parent_a'];
    if (cyclic === undefined) throw new Error('cyclic parent construction failed');
    expect(matchesEntityRuleSelector(cyclic, { parentIds: ['missing_root'] }, entities)).toBe(
      false,
    );
  });

  it('超深依赖图截断为 warning 诊断，不抛 RangeError', () => {
    const ws = createSeedWorkspace();
    const count = 3000;
    for (let i = 0; i < count; i += 1) {
      const id = `deep_rel_${String(i).padStart(4, '0')}`;
      ws.model.entities[id] = {
        id,
        kind: 'service',
        name: `Deep Relation ${i}`,
      };
    }
    for (let i = 0; i < count - 1; i += 1) {
      const source = `deep_rel_${String(i).padStart(4, '0')}`;
      const target = `deep_rel_${String(i + 1).padStart(4, '0')}`;
      const id = `rel_deep_${String(i).padStart(4, '0')}`;
      ws.model.relations[id] = {
        id,
        kind: 'sync',
        source: { entityId: source },
        target: { entityId: target },
      };
    }
    ws.rules = [
      {
        id: 'rule_deep_graph_cycle',
        name: '禁止深层调用成环',
        severity: 'error',
        kind: 'forbid_cycle',
        scope: { namePattern: '^deep_rel_' },
      },
    ];

    const report = evaluateArchitectureRules(ws);
    const degraded = report.violations.find(
      (v) => v.ruleId === 'rule_deep_graph_cycle' && v.severity === 'warning',
    );
    expect(degraded).toBeDefined();
    expect(degraded?.message).toContain('深度超过');
    expect(report.errorCount).toBe(0);
  });

  it('escapeMd 处理竖线、反斜杠、换行与连续空白，不破坏 Markdown 表格', () => {
    expect(escapeMd('订单|服务')).toBe('订单\\|服务');
    expect(escapeMd('C:\\arch\\rules')).toBe('C:\\\\arch\\\\rules');
    expect(escapeMd('line1\nline2\r\nline3')).toBe('line1 line2 line3');
    expect(escapeMd('a   \t  b')).toBe('a b');
    expect(escapeMd('`code` [link]')).toBe('\\`code\\` \\[link\\]');
    expect(escapeMd('  padded  ')).toBe('padded');
  });

  it('空匹配步骤的 Pre-Change Brief 不输出悬空 steps #', () => {
    const ws = createSeedWorkspace();
    const flow: Flow = {
      id: 'flow_entry_only',
      name: 'Entry Point Only Flow',
      entryPoint: { entityId: 'svc_order' },
      steps: [],
    };
    ws.model.flows[flow.id] = flow;

    const brief = buildPreChangeBrief(ws, 'svc_order');
    expect(brief).not.toBeNull();
    const flowLine = brief?.briefMarkdown
      .split('\n')
      .find((line) => line.includes('flow_entry_only'));
    expect(flowLine).toBeDefined();
    expect(flowLine).toContain('steps #1（未命名步骤）');
    expect(flowLine).not.toMatch(/steps #(?=\s|$)/);
  });

  it('按码点截断不会切断代理对，SVG 导出保持合法 UTF-8', () => {
    const emojis = '😀'.repeat(5);
    const truncated = truncateByCodePoints(emojis, 4);
    expect(Array.from(truncated)).toEqual(['😀', '😀', '😀', '…']);
    expect(() => encodeURIComponent(truncated)).not.toThrow();
    expect(truncated).not.toContain('\uFFFD');

    const filename = sanitizeExportFilename(`${'😀'.repeat(100)}-diagram`);
    expect(() => encodeURIComponent(filename)).not.toThrow();
    expect(filename).not.toContain('\uFFFD');
    expect(filename).not.toContain('…');
    expect(Array.from(filename).length).toBeLessThanOrEqual(80);

    const ws = createSeedWorkspace();
    const entity = ws.model.entities['svc_order'];
    if (entity === undefined) throw new Error('seed entity missing');
    entity.name = '😀'.repeat(40);

    const doc = generateStandaloneSvg(ws, 'view_l1_system', 'dark');
    // 孤立代理项会让 encodeURIComponent 抛 URIError；合法 UTF-8 往返不应出现替换符。
    expect(() => encodeURIComponent(doc.svg)).not.toThrow();
    expect(doc.svg).not.toContain('\uFFFD');
  });

  it('compareCodePoints 对中文 / emoji 给出与 Locale 无关的码点序，稳定排序保序', () => {
    expect(compareCodePoints('a', 'b')).toBe(-1);
    expect(compareCodePoints('中', '中')).toBe(0);
    expect(compareCodePoints('中', '😀')).toBe(-1);
    expect(compareCodePoints('😀', '中')).toBe(1);
    // U+10000 的码点大于 U+FFFD，但 UTF-16 code unit 序相反；码点序必须稳定。
    expect(compareCodePoints('\u{10000}', '\uFFFD')).toBe(1);

    const sorted = stableSortBy(['😀', '中', 'a', 'Z'], compareCodePoints);
    expect(sorted).toEqual(['Z', 'a', '中', '😀']);

    const records = [
      { key: 'b', seq: 1 },
      { key: 'a', seq: 2 },
      { key: 'b', seq: 3 },
    ];
    const stable = stableSortBy(records, (a, b) => compareCodePoints(a.key, b.key));
    expect(stable.map((r) => r.seq)).toEqual([2, 1, 3]);
  });

  it('CJK / emoji 按 East Asian Width 近似计为 2 个半角宽度', () => {
    expect(estimateTextDisplayWidth('order')).toBe(5);
    expect(estimateTextDisplayWidth('订单服务')).toBe(8);
    expect(estimateTextDisplayWidth('中A')).toBe(3);
    expect(estimateTextDisplayWidth('😀')).toBe(2);
    expect(estimateTextDisplayWidth('ＡＢ')).toBe(4);
  });
});