import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { useWorkspaceStore } from '../store/useWorkspaceStore';
import { translate, type I18nKey } from '../utils/i18n';
import { getActiveLocale, trNow } from '../utils/localeRuntime';
import { joinWorkspacePreviewPath, sanitizeProjectFolderName } from '../utils/workspacePaths';

describe('v0.20 · 中英双语 i18n、规则可视化 CRUD 与环境叠加层 CRUD', () => {
  it('i18n 中英文词条完整返回非空文案且支持实时切换偏好', () => {
    const sampleKeys: I18nKey[] = [
      'home.myProjects',
      'settings.tab.appearance',
      'settings.tab.ai',
      'settings.tab.mcp',
      'onboarding.title',
      'rules.newRule',
      'overlays.title',
    ];
    for (const k of sampleKeys) {
      expect(translate('zh', k).trim().length).toBeGreaterThan(0);
      expect(translate('en', k).trim().length).toBeGreaterThan(0);
    }

    const store = useWorkspaceStore.getState();
    store.updateAppPreferences({ locale: 'en' });
    expect(useWorkspaceStore.getState().appPreferences.locale).toBe('en');
    store.updateAppPreferences({ locale: 'zh' });
    expect(useWorkspaceStore.getState().appPreferences.locale).toBe('zh');
  });

  it('upsertArchitectureRule / toggleArchitectureRule / deleteArchitectureRule 严格支持撤销并保持视图洁净', () => {
    const store = useWorkspaceStore.getState();
    const viewSnapshotBefore = JSON.stringify(store.workspace.views);

    store.upsertArchitectureRule({
      id: 'rule_test_no_ext_db',
      name: '禁止外部直连数据库',
      severity: 'error',
      kind: 'forbid_relation',
      from: { kinds: ['external'] },
      to: { kinds: ['database'] },
    });
    expect(
      (useWorkspaceStore.getState().workspace.rules ?? []).some(
        (r) => r.id === 'rule_test_no_ext_db',
      ),
    ).toBe(true);

    store.toggleArchitectureRule('rule_test_no_ext_db');
    expect(
      (useWorkspaceStore.getState().workspace.rules ?? []).find(
        (r) => r.id === 'rule_test_no_ext_db',
      )?.enabled,
    ).toBe(false);

    store.deleteArchitectureRule('rule_test_no_ext_db');
    expect(
      (useWorkspaceStore.getState().workspace.rules ?? []).some(
        (r) => r.id === 'rule_test_no_ext_db',
      ),
    ).toBe(false);

    // 视图文件未受任何污染
    expect(JSON.stringify(useWorkspaceStore.getState().workspace.views)).toBe(viewSnapshotBefore);
  });

  it('upsertEnvironmentOverlay / deleteEnvironmentOverlay 严格支持新建、预览与删除且不脏改视图', () => {
    const store = useWorkspaceStore.getState();
    const viewSnapshotBefore = JSON.stringify(store.workspace.views);

    store.upsertEnvironmentOverlay({
      id: 'prod_cn',
      name: '中国区生产环境',
      entityOverrides: {
        svc_order: {
          replicas: 8,
          spec: { sla: '99.99%' },
        },
      },
    });
    expect(useWorkspaceStore.getState().workspace.model.overlays?.['prod_cn']?.name).toBe(
      '中国区生产环境',
    );

    store.setActiveEnvOverlay('prod_cn');
    expect(useWorkspaceStore.getState().activeEnvOverlayId).toBe('prod_cn');

    // 删除当前正在预览的叠加层应自动重置 activeEnvOverlayId 为 null
    store.deleteEnvironmentOverlay('prod_cn');
    expect(useWorkspaceStore.getState().workspace.model.overlays?.['prod_cn']).toBeUndefined();
    expect(useWorkspaceStore.getState().activeEnvOverlayId).toBeNull();
    expect(JSON.stringify(useWorkspaceStore.getState().workspace.views)).toBe(viewSnapshotBefore);
  });

  it('默认工作空间路径规整与预览与偏好设置一致', () => {
    expect(sanitizeProjectFolderName('  电商订单 / 核心:*系统  ')).toBe('电商订单-核心-系统');
    expect(sanitizeProjectFolderName('CON')).toBe('proj-CON');
    expect(sanitizeProjectFolderName('...')).toBe('arch-project');
    expect(joinWorkspacePreviewPath('C:\\Users\\Dev\\Documents\\ArchWorkbench\\', 'Order Service')).toBe(
      'C:\\Users\\Dev\\Documents\\ArchWorkbench\\Order-Service\\.arch',
    );
    expect(joinWorkspacePreviewPath('/Users/dev/Documents/ArchWorkbench', '支付网关')).toBe(
      '/Users/dev/Documents/ArchWorkbench/支付网关/.arch',
    );

    const store = useWorkspaceStore.getState();
    store.updateAppPreferences({ defaultWorkspaceRoot: 'D:\\ArchSpace' });
    expect(useWorkspaceStore.getState().appPreferences.defaultWorkspaceRoot).toBe('D:\\ArchSpace');
    store.updateAppPreferences({ defaultWorkspaceRoot: '' });
    expect(useWorkspaceStore.getState().appPreferences.defaultWorkspaceRoot).toBe('');
  });

  it('全量 UI / Store / Utils 源码 AST 零漏翻门禁：除语言自称外不允许出现未包裹双语的裸中文字符串', () => {
    const store = useWorkspaceStore.getState();
    store.updateAppPreferences({ locale: 'en' });
    expect(getActiveLocale()).toBe('en');
    expect(trNow('中文', 'English')).toBe('English');
    store.updateAppPreferences({ locale: 'zh' });
    expect(getActiveLocale()).toBe('zh');
    expect(trNow('中文', 'English')).toBe('中文');

    const rootDir = path.resolve(process.cwd(), 'src');
    const walk = (dir: string, out: string[] = []): string[] => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full, out);
        else if (/\.(tsx?|jsx?)$/.test(entry.name)) out.push(full);
      }
      return out;
    };

    const targetFiles = [
      path.join(rootDir, 'App.tsx'),
      ...walk(path.join(rootDir, 'components')),
      ...walk(path.join(rootDir, 'store')),
      ...walk(path.join(rootDir, 'utils')),
    ].filter(
      (f) => fs.existsSync(f) && !f.endsWith('i18n.ts') && !f.endsWith('localeRuntime.ts'),
    );

    const isAllowedChineseNode = (node: ts.Node): boolean => {
      let cur: ts.Node | undefined = node.parent;
      while (cur) {
        if (ts.isCallExpression(cur)) {
          const expr = cur.expression;
          const name = ts.isIdentifier(expr)
            ? expr.text
            : ts.isPropertyAccessExpression(expr)
              ? expr.name.text
              : '';
          if ((name === 'tr' || name === 'trNow' || name === 'tBi') && cur.arguments.length >= 2) {
            const arg0 = cur.arguments[0];
            if (arg0 && node.pos >= arg0.pos && node.end <= arg0.end) return true;
          }
          if ((name === 'trLocale' || name === 'pickLocaleText') && cur.arguments.length >= 3) {
            const arg1 = cur.arguments[1];
            if (arg1 && node.pos >= arg1.pos && node.end <= arg1.end) return true;
          }
        }
        if (ts.isPropertyAssignment(cur) && ts.isIdentifier(cur.name)) {
          if (cur.name.text === 'zh' && ts.isObjectLiteralExpression(cur.parent)) {
            const hasEn = cur.parent.properties.some(
              (p) =>
                ts.isPropertyAssignment(p) &&
                ts.isIdentifier(p.name) &&
                p.name.text === 'en',
            );
            if (hasEn) return true;
          }
          if (cur.name.text === 'keywords') return true;
        }
        if (ts.isConditionalExpression(cur)) {
          const condText = cur.condition.getText();
          if (/locale|isEn|language/.test(condText)) return true;
        }
        cur = cur.parent;
      }
      return false;
    };

    const violations: string[] = [];
    for (const file of targetFiles) {
      const content = fs.readFileSync(file, 'utf8');
      const sf = ts.createSourceFile(
        file,
        content,
        ts.ScriptTarget.Latest,
        true,
        file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
      );
      const visit = (node: ts.Node): void => {
        if (
          ts.isStringLiteral(node) ||
          ts.isNoSubstitutionTemplateLiteral(node) ||
          ts.isTemplateHead(node) ||
          ts.isTemplateMiddle(node) ||
          ts.isTemplateTail(node) ||
          ts.isJsxText(node)
        ) {
          const text = node.text.trim();
          if (/[\u4e00-\u9fff]/.test(text) && text !== '简体中文' && !isAllowedChineseNode(node)) {
            const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
            const rel = path.relative(process.cwd(), file).replace(/\\/g, '/');
            violations.push(`${rel}:${line + 1} -> ${text.slice(0, 60)}`);
          }
        }
        ts.forEachChild(node, visit);
      };
      visit(sf);
    }

    expect(violations).toEqual([]);
  });
});
