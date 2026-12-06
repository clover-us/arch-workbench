import { describe, expect, it } from 'vitest';
import { useWorkspaceStore } from '../store/useWorkspaceStore';
import { translate, type I18nKey } from '../utils/i18n';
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
});
