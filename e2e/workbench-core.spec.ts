import { expect, test, type Page } from '@playwright/test';
import { serializeWorkspace } from '../src/core/engine/serializer';
import { MCP_TOOLS_META } from '../src/core/mcp/toolCatalog';
import { createSeedWorkspace } from '../src/core/schema/seedWorkspace';

interface ConsoleCollector {
  errors: string[];
  pageErrors: string[];
}

function attachConsoleGuards(page: Page): ConsoleCollector {
  const collector: ConsoleCollector = { errors: [], pageErrors: [] };
  page.on('console', (msg) => {
    const type = msg.type();
    const text = msg.text();
    if (type === 'error') {
      collector.errors.push(text);
    } else if (
      type === 'warning' &&
      (text.includes('Warning:') || text.includes('React does not recognize'))
    ) {
      collector.errors.push(`[React Warning] ${text}`);
    }
  });
  page.on('pageerror', (err) => {
    collector.pageErrors.push(err.message);
  });
  return collector;
}

function assertZeroConsoleErrors(collector: ConsoleCollector): void {
  expect(collector.pageErrors, '页面存在未捕获异常 (pageerror)').toEqual([]);
  expect(collector.errors, '浏览器控制台存在 Error 或 React 警告').toEqual([]);
}

/**
 * 打开应用并进入默认电商微服务示例工作区（L1 系统上下文视图）。
 * 兼容默认进入项目主页（ProjectsHome）或直接进入工作区两种启动路由。
 */
async function enterDemoWorkspace(page: Page): Promise<void> {
  await page.goto('/');
  const projectsHome = page.getByTestId('projects-home');
  const canvas = page.getByTestId('arch-canvas');

  await expect(projectsHome.or(canvas)).toBeVisible({ timeout: 15_000 });

  if (await projectsHome.isVisible()) {
    const firstCard = page.locator('[data-testid^="project-card-"]').first();
    await expect(firstCard).toBeVisible();
    await firstCard.click();
  }

  await expect(canvas).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('[data-entity-id="svc_order"]')).toBeVisible({ timeout: 10_000 });
}

test.describe('Arch Workbench 核心架构工作台回归套件', () => {
  test('1. 纯净画布几何红线：44px 导航栏、28px 底部栏、抽屉避让左栏与 Zen 模式', async ({
    page,
  }) => {
    const guard = attachConsoleGuards(page);
    await enterDemoWorkspace(page);

    // 左侧 Activity Rail 宽度严格为 44px，展开浮层默认收起
    const rail = page.getByTestId('left-nav-rail');
    await expect(rail).toBeVisible();
    const railBox = await rail.boundingBox();
    expect(railBox).not.toBeNull();
    expect(Math.round(railBox!.width)).toBe(44);
    await expect(page.getByTestId('left-nav-panel')).toHaveCount(0);

    // 底部状态条收起态高度严格为 28px
    const statusBar = page.getByTestId('bottom-status-bar');
    await expect(statusBar).toBeVisible();
    const barBox = await statusBar.boundingBox();
    expect(barBox).not.toBeNull();
    expect(Math.round(barBox!.height)).toBe(28);

    // 展开底部「契约校验」抽屉，断言其面板左边距 >= 44px（不遮挡左侧导航栏）
    await statusBar.getByRole('button', { name: /契约校验/ }).click();
    const drawerPanel = page.getByTestId('source-sync-drawer-panel');
    await expect(drawerPanel).toBeVisible();
    const drawerBox = await drawerPanel.boundingBox();
    expect(drawerBox).not.toBeNull();
    expect(drawerBox!.x).toBeGreaterThanOrEqual(44);

    // 按 Z 进入 Zen 模式：左栏与底部抽屉同时隐藏；再按 Z 恢复
    await page.keyboard.press('z');
    await expect(rail).toHaveCount(0);
    await expect(page.getByTestId('source-sync-drawer')).toHaveCount(0);

    await page.keyboard.press('z');
    await expect(rail).toBeVisible();
    await expect(statusBar).toBeVisible();

    // 按 M 唤出概览导航图：必须位于画布右下角（不靠左遮挡）
    await page.keyboard.press('m');
    const minimapBox = await page.getByTestId('canvas-minimap').boundingBox();
    expect(minimapBox).not.toBeNull();
    expect(minimapBox!.x).toBeGreaterThan(700);
    await page.keyboard.press('m');
    await expect(page.getByTestId('canvas-minimap')).toHaveCount(0);

    // 展开左侧导航面板并在较窄窗口（1120x800）下校验顶栏三胶囊绝不挤压变形或重叠
    await page.setViewportSize({ width: 1120, height: 800 });
    await page.getByTestId('left-nav-btn-views').click();
    await expect(page.getByTestId('left-nav-panel')).toBeVisible();

    const leftCap = await page.getByTestId('topbar-left-capsule').boundingBox();
    const centerCap = await page.getByTestId('topbar-center-capsule').boundingBox();
    const rightCap = await page.getByTestId('topbar-right-capsule').boundingBox();
    expect(leftCap).not.toBeNull();
    expect(centerCap).not.toBeNull();
    expect(rightCap).not.toBeNull();
    // 左侧视图切换胶囊必须保持可读宽度（严禁被挤成只剩图标的 32px 细条）
    expect(leftCap!.width).toBeGreaterThanOrEqual(115);

    const caps = [leftCap!, centerCap!, rightCap!];
    for (let i = 0; i < caps.length; i += 1) {
      for (let j = i + 1; j < caps.length; j += 1) {
        const a = caps[i]!;
        const b = caps[j]!;
        const ox = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
        const oy = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
        expect(ox > 1 && oy > 1, `顶栏胶囊 ${i} 与 ${j} 发生视觉重叠`).toBe(false);
      }
    }

    assertZeroConsoleErrors(guard);
  });

  test('2. 视图树与架构实时同步：数据占位按需物化 + 时序按服务/接口树形同步', async ({ page }) => {
    const guard = attachConsoleGuards(page);
    await enterDemoWorkspace(page);

    // 打开左侧「视图树」浮层面板
    await page.getByTestId('left-nav-btn-views').click();
    await expect(page.getByTestId('left-nav-panel')).toBeVisible();

    // 数据区应自动同步出未建模消息队列 Event Bus 的虚线占位
    const mqPlaceholder = page.getByTestId('virtual-data-view-mq_events');
    await expect(mqPlaceholder).toBeVisible();

    // 时序区应按架构 Service 自动同步出 Order Service 分组及未建模接口占位
    await expect(page.getByTestId('seq-service-group-svc_order')).toBeVisible();
    const epPlaceholder = page.getByTestId('virtual-seq-endpoint-ep_create_order');
    await expect(epPlaceholder).toBeVisible();

    // 点击 Event Bus 数据占位：按需物化创建 Event Schema 视图，占位应消失
    await mqPlaceholder.click();
    await expect(mqPlaceholder).toHaveCount(0);
    await expect(page.getByTestId('arch-canvas')).toBeVisible();

    // 点击 Order Service 下 CreateOrder 接口占位：自动生成并打开交互时序图画布
    await epPlaceholder.click();
    await expect(page.getByTestId('sequence-canvas')).toBeVisible({ timeout: 10_000 });
    await expect(epPlaceholder).toHaveCount(0);

    // 校验时序图顶栏居中创作条、左下链路步进栏与右下竖排缩放条均可见且互不重叠
    const zoomBarBox = await page.getByTestId('bottom-zoom-bar').boundingBox();
    const filterBarBox = await page.getByTestId('bottom-filter-bar').boundingBox();
    const seqModeBarBox = await page.getByTestId('sequence-mode-bar').boundingBox();
    expect(zoomBarBox).not.toBeNull();
    expect(filterBarBox).not.toBeNull();
    expect(seqModeBarBox).not.toBeNull();
    expect(filterBarBox!.x + filterBarBox!.width).toBeLessThanOrEqual(zoomBarBox!.x);

    const seqBarIds = ['seq-add-participant-btn', 'seq-quick-add-step-btn'];
    const seqCenters: number[] = [];
    for (const id of seqBarIds) {
      const box = await page.getByTestId(id).boundingBox();
      expect(box, `时序顶栏创作控件 ${id} 不可见`).not.toBeNull();
      seqCenters.push(box!.y + box!.height / 2);
    }
    const seqSpread = Math.max(...seqCenters) - Math.min(...seqCenters);
    expect(seqSpread, `时序顶栏创作控件中心线偏移过大: ${seqSpread.toFixed(2)}px`).toBeLessThanOrEqual(2);

    // 左下链路选择器可正常向上展开并按 Esc 关闭
    await expect(page.getByTestId('seq-flow-select-btn')).toBeVisible();
    await page.getByTestId('seq-flow-select-btn').click();
    await expect(page.getByTestId('seq-flow-dropdown-menu')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('seq-flow-dropdown-menu')).toHaveCount(0);

    assertZeroConsoleErrors(guard);
  });

  test('3. L3 服务内部组件：组件库预设、检查器防误下钻与右键菜单上下文同步', async ({ page }) => {
    const guard = attachConsoleGuards(page);
    await enterDemoWorkspace(page);

    // 单击 Order Service 仅选中节点，不弹出右侧详情抽屉；双击才弹出右侧检查器
    const orderCard = page.locator('[data-entity-id="svc_order"]');
    await orderCard.click();
    const inspector = page.getByTestId('floating-inspector');
    await expect(inspector).toHaveCount(0);

    await orderCard.dblclick();
    await expect(inspector).toBeVisible();
    await page.getByTestId('inspector-create-drilldown-svc_order').click();

    // L3 视图应呈现服务边界上下文层，并支持直接双击边界顶部宿主胶囊原地重命名并实时同步左侧视图树
    await expect(page.getByTestId('service-boundary-layer')).toBeVisible();
    const boundaryHeader = page.getByTestId('boundary-host-header');
    await expect(boundaryHeader).toBeVisible();
    await boundaryHeader.dblclick();
    const boundaryInput = page.getByTestId('boundary-host-rename-input');
    await expect(boundaryInput).toBeVisible();
    await boundaryInput.fill('Order Core');
    await boundaryInput.press('Enter');
    await expect(boundaryHeader).toContainText('Order Core');

    // 打开左侧「视图树」，校验 L3 视图名已实时同步为 Order Core，且可点击视图树重命名按钮直接改名
    await page.getByTestId('left-nav-btn-views').click();
    const l3TreeRow = page.locator('[data-testid^="view-tree-row-"]', { hasText: 'Order Core' });
    await expect(l3TreeRow).toBeVisible();
    await l3TreeRow.locator('[data-testid^="view-tree-rename-"]').click({ force: true });
    const treeRenameInput = page.getByTestId('view-tree-rename-input');
    await expect(treeRenameInput).toBeVisible();
    await treeRenameInput.fill('Order Platform');
    await treeRenameInput.press('Enter');
    await expect(boundaryHeader).toContainText('Order Platform');

    // 打开左侧「组件库」面板：仅允许服务内部 4 类预设模块 + 通用组件
    await page.getByTestId('left-nav-btn-palette').click();
    await expect(page.getByTestId('palette-preset-preset_handler')).toBeVisible();
    await expect(page.getByTestId('palette-preset-preset_domain')).toBeVisible();
    await expect(page.getByTestId('palette-preset-preset_worker')).toBeVisible();
    await expect(page.getByTestId('palette-preset-preset_repo')).toBeVisible();

    // 单击创建 Handler 组件，双击新建组件卡片打开检查器，确认不会为 component 暴露下钻创建按钮
    await page.getByTestId('palette-preset-preset_handler').click();
    const newCompCard = page.locator('[data-entity-id^="cmp_"]').first();
    await expect(newCompCard).toBeVisible();
    await newCompCard.dblclick();
    await expect(inspector).toBeVisible();
    await expect(inspector.locator('[data-testid^="inspector-create-drilldown-"]')).toHaveCount(0);

    // 关闭左侧面板与检查器，右键空白画布：菜单应同步为 L3 专属模块，绝不出现新建 Service
    await page.getByTestId('left-nav-toggle').click();
    await page.keyboard.press('Escape');
    const canvas = page.getByTestId('arch-canvas');
    const canvasBox = await canvas.boundingBox();
    expect(canvasBox).not.toBeNull();
    await page.mouse.click(canvasBox!.x + canvasBox!.width - 140, canvasBox!.y + 120, {
      button: 'right',
    });

    const ctxMenu = page.getByTestId('canvas-context-menu');
    await expect(ctxMenu).toBeVisible();
    await expect(ctxMenu).toContainText('API 接入层 (Handler)');
    await expect(ctxMenu).not.toContainText('新建服务 (Service)');

    assertZeroConsoleErrors(guard);
  });

  test('4. 内置版本管理闭环：保存快照 → 修改模型 → Visual Diff 对齐断言 → 安全回退', async ({
    page,
  }) => {
    const guard = attachConsoleGuards(page);
    await enterDemoWorkspace(page);

    // 双击 Order Service 打开右侧检查器并修改名称为基线版本内容
    const orderCard = page.locator('[data-entity-id="svc_order"]');
    await orderCard.dblclick();
    const nameInput = page.getByTestId('inspector-entity-name-input');
    await expect(nameInput).toBeVisible();
    await nameInput.fill('Order Service V1');
    await expect(orderCard).toContainText('Order Service V1');

    // 打开左侧「版本与快照」面板并保存 v1 快照
    await page.getByTestId('left-nav-btn-versions').click();
    const versionsPane = page.getByTestId('left-nav-versions-pane');
    await expect(versionsPane).toBeVisible();

    const msgInput = versionsPane.locator('input[type="text"]');
    await msgInput.fill('基线版本 V1');
    await page.getByTestId('version-save-btn').click();
    await expect(page.getByTestId('version-compare-v1')).toBeVisible({ timeout: 10_000 });

    // 继续修改名称产生草稿差异
    await nameInput.fill('Order Service Draft');
    await expect(orderCard).toContainText('Order Service Draft');

    // 点击对比：打开悬浮 Visual Diff 胶囊并校验关键控件垂直中心线对齐（偏差 <= 3px）
    await page.getByTestId('version-compare-v1').click();
    const diffBar = page.getByTestId('visual-diff-bar');
    await expect(diffBar).toBeVisible();

    const alignedTestIds = [
      'visual-diff-ref-select',
      'visual-diff-toggle-details',
      'visual-diff-rollback-btn',
      'visual-diff-close-btn',
    ];
    const centers: number[] = [];
    for (const id of alignedTestIds) {
      const box = await page.getByTestId(id).boundingBox();
      expect(box, `Visual Diff 控件 ${id} 不可见`).not.toBeNull();
      centers.push(box!.y + box!.height / 2);
    }
    const maxSpread = Math.max(...centers) - Math.min(...centers);
    expect(maxSpread, `Visual Diff 胶囊中心线偏移过大: ${maxSpread.toFixed(2)}px`).toBeLessThanOrEqual(
      3,
    );

    // 二次确认安全回退到 v1：Order Service 名称恢复为 Order Service V1
    await page.getByTestId('version-rollback-v1').click();
    await page.getByTestId('version-confirm-rollback-v1').click();
    await expect(orderCard).toContainText('Order Service V1', { timeout: 10_000 });

    assertZeroConsoleErrors(guard);
  });

  test('5. 智能自动布局与撤销重做：一键重排无重叠且 Ctrl+Z 可回退', async ({ page }) => {
    const guard = attachConsoleGuards(page);
    await enterDemoWorkspace(page);

    const autoLayoutBtn = page.getByTestId('bottom-auto-layout-btn');
    await expect(autoLayoutBtn).toBeVisible();
    await autoLayoutBtn.click();

    // 校验核心节点全部可见且两两包围盒无实质重叠
    const ids = ['gw_api', 'svc_order', 'svc_inventory', 'svc_payment', 'db_order', 'mq_events'];
    const boxes: Array<{ id: string; x: number; y: number; width: number; height: number }> = [];
    for (const id of ids) {
      const card = page.locator(`[data-entity-id="${id}"]`);
      await expect(card).toBeVisible();
      const box = await card.boundingBox();
      expect(box, `节点 ${id} 不可见`).not.toBeNull();
      boxes.push({ id, ...box! });
    }

    for (let i = 0; i < boxes.length; i += 1) {
      for (let j = i + 1; j < boxes.length; j += 1) {
        const a = boxes[i]!;
        const b = boxes[j]!;
        const overlapX = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
        const overlapY = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
        const overlaps = overlapX > 2 && overlapY > 2;
        expect(overlaps, `自动布局后节点 ${a.id} 与 ${b.id} 出现重叠`).toBe(false);
      }
    }

    // 执行 Ctrl+Z 撤销布局，确认 0 报错且卡片完好
    await page.keyboard.press('Control+z');
    await expect(page.locator('[data-entity-id="svc_order"]')).toBeVisible();

    // 双击 L1 视觉分组/业务域标题胶囊可直接原地改名（不被 pointerCapture 吞掉双击，且保留原大小写）
    const groupHeader = page.locator('[data-testid^="visual-group-header-"]').first();
    await expect(groupHeader).toBeVisible();
    await groupHeader.dblclick();
    const groupRenameInput = page.getByTestId('visual-group-rename-input');
    await expect(groupRenameInput).toBeVisible();
    await groupRenameInput.fill('Trade Core');
    await groupRenameInput.press('Enter');
    await expect(groupHeader).toContainText('Trade Core');

    assertZeroConsoleErrors(guard);
  });

  test('6. 设置中心拆分 AI 协作与 MCP Server：接入方式、能力开关、项目权限与调用记录', async ({
    page,
  }) => {
    const guard = attachConsoleGuards(page);
    await enterDemoWorkspace(page);

    await page.getByTitle('设置中心').click();
    const modal = page.getByTestId('settings-modal');
    await expect(modal).toBeVisible();

    // 1. 左侧导航独立呈现「AI 协作」与「MCP Server」两个页签
    const aiNavBtn = modal.locator('aside nav').getByRole('button', { name: 'AI 协作', exact: true });
    const mcpNavBtn = modal.locator('aside nav').getByRole('button', { name: 'MCP Server', exact: true });
    await expect(aiNavBtn).toBeVisible();
    await expect(mcpNavBtn).toBeVisible();

    // 2. 切入「AI 协作」页签，校验指令模板切换与简报跳数切换
    await aiNavBtn.click();
    await expect(modal).toContainText('仓库 AI 架构协作指令模板');
    await modal.getByRole('button', { name: 'Cursor Rule (.mdc)' }).click();
    await expect(modal.locator('pre')).toContainText('alwaysApply: true');
    await modal.getByRole('button', { name: '3 跳' }).click();
    await expect(modal.locator('pre')).toContainText('maxDepth: 3');

    // 3. 点击快捷入口跳转到独立「MCP Server」控制中心
    await modal.getByRole('button', { name: /前往 MCP Server/ }).click();
    await expect(modal.getByRole('button', { name: '接入方式', exact: true })).toBeVisible();
    await expect(modal.getByRole('button', { name: '能力', exact: true })).toBeVisible();
    await expect(modal.getByRole('button', { name: '权限管理', exact: true })).toBeVisible();

    // 接入方式：切换本地 stdio 与 HTTP 服务，并打开/关闭调用记录弹窗（Esc 仅关调用记录，不关闭设置）
    await modal.getByRole('button', { name: /HTTP 服务/ }).click();
    await expect(modal).toContainText('本地 Streamable HTTP MCP 服务');
    await modal.getByRole('button', { name: /查看 MCP 调用记录/ }).click();
    await expect(page.getByText('MCP 调用记录', { exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByText('MCP 调用记录', { exact: true })).toHaveCount(0);
    await expect(modal).toBeVisible();

    // 4. 能力管理：切换分类管理 / 全局总览，搜索并展示全部已注册 MCP 工具
    await modal.getByRole('button', { name: '能力', exact: true }).click();
    await modal.getByRole('button', { name: '全局总览', exact: true }).click();
    const totalTools = MCP_TOOLS_META.length;
    await expect(modal).toContainText(`${totalTools} / ${totalTools} 个 MCP 工具`);
    await modal.getByPlaceholder('搜索分类、能力或工具...').fill('arch_get_semantic_diff');
    await expect(modal).toContainText('arch_get_semantic_diff');

    // 5. 权限管理：切换全局默认权限并手动添加本地目录规则，断言生效来源变化
    await modal.getByRole('button', { name: '权限管理', exact: true }).click();
    await modal.getByRole('button', { name: '只读', exact: true }).click();
    await modal.getByRole('button', { name: /添加目录/ }).click();
    await modal.getByPlaceholder('项目名称（可选）').fill('Payments Core');
    await modal.getByPlaceholder('本地代码仓库路径（含 .arch/ 目录）').fill('D:/Repos/payments-core');
    await modal.getByRole('button', { name: '添加', exact: true }).click();
    await expect(modal).toContainText('Payments Core');
    await expect(modal).toContainText(/只读\s*·\s*继承/);

    // Esc 关闭设置弹窗
    await page.keyboard.press('Escape');
    await expect(modal).toHaveCount(0);

    assertZeroConsoleErrors(guard);
  });

  test('7. 中英双语切换、规则可视化编辑器与环境叠加层管理器闭环', async ({ page }) => {
    const guard = attachConsoleGuards(page);
    await enterDemoWorkspace(page);

    // 1. 设置页实时切换 English 与简体中文，验证全栈英文界面（设置各 Tab / 顶栏 / 底部栏 / 命令面板）
    await page.getByTitle('设置中心').click();
    const settingsModal = page.getByTestId('settings-modal');
    await expect(settingsModal).toBeVisible();
    await settingsModal.getByTestId('locale-btn-en').click();
    await expect(settingsModal).toContainText('AI Collaboration');
    await expect(settingsModal).toContainText('Interface Language');
    await settingsModal.getByRole('button', { name: 'Workspace & Storage' }).click();
    await expect(settingsModal).toContainText('Default Workspace Root');
    await settingsModal.getByRole('button', { name: 'MCP Server' }).click();
    await expect(settingsModal).toContainText('Connection');
    await settingsModal.getByRole('button', { name: 'Shortcuts' }).click();
    await expect(settingsModal).toContainText('Navigation & Viewport');
    await expect(settingsModal).toContainText('Rapid Modeling & Editing');
    await page.keyboard.press('Escape');
    await expect(settingsModal).toHaveCount(0);

    // 英文态下验证底部栏、命令面板、组件库与右侧属性检查器完整切换为英文
    const statusBarEn = page.getByTestId('bottom-status-bar');
    await expect(statusBarEn).toContainText('Contract Lint');
    await expect(statusBarEn).toContainText('Assets & Drift');
    await expect(statusBarEn).toContainText('YAML & Diff');
    await page.getByTestId('left-nav-btn-palette').click();
    await expect(page.getByTestId('left-nav-panel')).toContainText('Architecture Entities');
    await expect(page.getByTestId('left-nav-panel')).toContainText('API Gateway');
    await expect(page.getByTestId('left-nav-panel')).not.toContainText(/[\u4e00-\u9fff]/);
    await page.getByTestId('left-nav-btn-palette').click();
    await page.locator('[data-entity-id="svc_order"]').click();
    const inspectorEn = page.getByTestId('floating-inspector');
    if ((await inspectorEn.count()) > 0) {
      await expect(inspectorEn).toContainText(/Overview|Impact|Connections/);
    }
    await page.keyboard.press('Escape');
    await page.keyboard.press('Control+k');
    await expect(page.getByPlaceholder(/Search entities/i)).toBeVisible();
    await page.keyboard.press('Escape');

    // 切回简体中文继续验证中文回归
    await page.getByTitle('Settings').click();
    await expect(settingsModal).toBeVisible();
    await settingsModal.getByRole('button', { name: 'Appearance' }).click();
    await settingsModal.getByTestId('locale-btn-zh').click();
    await expect(settingsModal).toContainText('AI 协作');
    await page.keyboard.press('Escape');
    await expect(settingsModal).toHaveCount(0);

    // 2. 底部契约校验抽屉：打开「新建规则」可视化编辑器并创建规则
    const statusBar = page.getByTestId('bottom-status-bar');
    await statusBar.getByRole('button', { name: /契约校验/ }).click();
    await page.getByTestId('lint-new-rule-btn').click();
    const ruleModal = page.getByTestId('rule-editor-modal');
    await expect(ruleModal).toBeVisible();
    await ruleModal.getByPlaceholder('例如：禁止外部系统直连数据库').fill('禁止外部直连数据库');
    await ruleModal.getByTestId('rule-editor-save-btn').click();
    await expect(ruleModal).toHaveCount(0);
    await expect(page.getByTestId('source-sync-drawer-panel')).toContainText('禁止外部直连数据库');

    // 3. 通过命令面板打开「环境叠加层管理器」并新建叠加层
    await page.keyboard.press('Control+k');
    const paletteInput = page.getByPlaceholder(/搜索实体/);
    await expect(paletteInput).toBeVisible();
    await paletteInput.fill('管理环境叠加层');
    await page.keyboard.press('Enter');
    const overlayModal = page.getByTestId('overlay-manager-modal');
    await expect(overlayModal).toBeVisible();
    await overlayModal.getByTestId('overlay-new-btn').click();
    await overlayModal.getByTestId('overlay-save-btn').click();
    await expect(overlayModal).toContainText('已保存环境叠加层');
    await page.keyboard.press('Escape');
    await expect(overlayModal).toHaveCount(0);

    assertZeroConsoleErrors(guard);
  });

  test('8. 冷启动迁移闭环：首页导入 Prisma Schema 与 Mermaid 架构图一键出图', async ({ page }) => {
    const guard = attachConsoleGuards(page);
    await page.goto('/');

    // 1. 首页打开「导入工程资产」，切换 Prisma Tab 一键生成 ER 架构项目
    await page.getByRole('button', { name: '导入工程资产' }).click();
    const importModal = page.getByTestId('home-import-modal');
    await expect(importModal).toBeVisible();
    await importModal.getByTestId('import-tab-prisma').click();
    await expect(importModal).toContainText(/识别 4 个模型表/);
    await importModal.getByRole('button', { name: '导入并进入画布' }).click();
    await expect(page.getByTestId('bottom-status-bar')).toBeVisible();
    await expect(page.locator('[data-entity-id^="tbl_"]').first()).toBeVisible();
    await expect(page.getByTestId('bottom-status-bar')).toContainText(/4 实体/);

    // 2. 返回首页，再次打开「导入工程资产」切换 Mermaid Tab 一键迁移 Flowchart
    await page.getByRole('button', { name: /返回项目主页/ }).click();
    await page.getByRole('button', { name: '导入工程资产' }).click();
    await expect(importModal).toBeVisible();
    await importModal.getByTestId('import-tab-mermaid').click();
    await expect(importModal).toContainText(/Mermaid flowchart/);
    await importModal.getByRole('button', { name: '导入并进入画布' }).click();
    await expect(page.getByTestId('bottom-status-bar')).toBeVisible();
    await expect(page.locator('[data-entity-id]').first()).toBeVisible();

    assertZeroConsoleErrors(guard);
  });

  test('9. 架构完整度一键重构、三档深度切换与 PR 门禁实时预览闭环', async ({ page }) => {
    const guard = attachConsoleGuards(page);
    await enterDemoWorkspace(page);

    // 1. 打开底部契约校验抽屉并切入「完整度」页签
    const statusBar = page.getByTestId('bottom-status-bar');
    await statusBar.getByRole('button', { name: /契约校验/ }).click();
    const drawer = page.getByTestId('source-sync-drawer-panel');
    await expect(drawer).toBeVisible();

    await drawer.getByRole('button', { name: /^完整度/ }).click();
    await expect(drawer).toContainText('建模深度档位：');
    await expect(drawer).toContainText('L2 域视图');

    // 2. 切换精简 / 详细 / 完整三档深度并验证响应正常
    await drawer.getByRole('button', { name: '精简', exact: true }).click();
    await drawer.getByRole('button', { name: '详细', exact: true }).click();
    await drawer.getByRole('button', { name: '完整', exact: true }).click();

    // 3. 若存在一键重构按钮（如拆分 L2 视图 / 生成时序视图 / 生成数据视图），点击触发并验证支持 Ctrl+Z 撤销
    const quickFixBtn = drawer
      .locator('[data-testid^="quickfix-"]')
      .first();
    if ((await quickFixBtn.count()) > 0) {
      await quickFixBtn.click();
      await expect(drawer).toContainText(/仅更新 views\/|已切换至已有/);
      await page.keyboard.press('Control+z');
    }

    // 4. 切入「PR 门禁」页签，验证实时门禁预览卡片与操作按钮
    await drawer.getByRole('button', { name: 'PR 门禁', exact: true }).click();
    const prPanel = page.getByTestId('pr-gate-preview-panel');
    await expect(prPanel).toBeVisible();
    await expect(prPanel).toContainText(/PR 架构门禁预览/);
    await expect(page.getByTestId('pr-gate-copy-md-btn')).toBeVisible();
    await expect(page.getByTestId('pr-gate-install-ci-btn')).toBeVisible();

    assertZeroConsoleErrors(guard);
  });

  test('10. Cloud M1 账号登录弹窗、设置中心自有源配置、云端项目页签与免登录只读分享闭环', async ({
    page,
  }) => {
    const guard = attachConsoleGuards(page);

    // 拦截云端探测接口，保证 E2E 离线确定性且零控制台 CORS / 网络报错
    await page.route('**/api/v1/auth/providers', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ email: true, github: false }),
      });
    });
    await page.route('**/health', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          service: 'archweft-cloud-api',
          version: '0.21.1',
          authAlg: 'RS256',
          jwksEnabled: true,
        }),
      });
    });

    await page.goto('/');

    // 1. 首页点击纯图标账号按钮打开登录弹窗：认证固定为官方后端，不混入同步源切换
    await page.getByTestId('home-cloud-auth-btn').click();
    const authModal = page.getByTestId('cloud-auth-modal');
    await expect(authModal).toBeVisible();
    await expect(authModal).toContainText('账号登录由 ArchWeft 官方认证提供');
    await expect(page.getByTestId('auth-open-source-settings-btn')).toHaveCount(0);
    await authModal.getByRole('button', { name: '验证码登录', exact: true }).click();
    await expect(authModal).toContainText('发送验证码');
    await authModal.getByRole('button', { name: '邮箱注册', exact: true }).click();
    await expect(authModal).toContainText('完成注册并登录');
    await page.keyboard.press('Escape');
    await expect(authModal).toHaveCount(0);

    // 2. 通过设置中心「工作区与存储」切换云同步资源平台（官方平台 <-> 自有源）并测试连通性
    await page.getByTitle('导航菜单').click();
    await page.getByRole('button', { name: '设置', exact: true }).click();
    const settingsModal = page.getByTestId('settings-modal');
    await expect(settingsModal).toBeVisible();
    await settingsModal.getByRole('button', { name: '工作区与存储' }).click();
    await expect(page.getByTestId('settings-cloud-source-card')).toContainText('云同步资源平台');
    await page.getByTestId('settings-cloud-mode-custom').click();
    await page.getByTestId('settings-cloud-custom-url-input').fill('http://localhost:8787');
    await page.getByTestId('settings-cloud-custom-token-input').fill('ent_tok_demo');
    await page.getByTestId('settings-cloud-save-custom-btn').click();
    await page.getByTestId('settings-cloud-test-btn').click();
    await expect(page.getByTestId('settings-cloud-source-card')).toContainText('连通正常');
    await expect(page.getByTestId('settings-cloud-source-card')).toContainText('RS256/JWKS');
    await page.getByTestId('settings-cloud-mode-official').click();
    await page.keyboard.press('Escape');
    await expect(settingsModal).toHaveCount(0);

    // 2. 首页「云端项目」页签未登录时展示引导卡片（零后台报错）
    await page.getByTestId('home-tab-cloud').click();
    await expect(page.getByTestId('home-cloud-projects-panel')).toContainText('连接 ArchWeft 云端空间');

    // 3. 拦截公开分享接口，验证 ?share=<slug> 免登录进入只读画布并支持一键克隆到本地编辑
    const shareFiles = serializeWorkspace(createSeedWorkspace());
    await page.route('**/api/v1/share/demo_share_slug', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          slug: 'demo_share_slug',
          title: 'Shared Commerce Architecture',
          projectName: 'Shared Commerce',
          revision: 3,
          pinned: true,
          expiresAt: null,
          files: shareFiles,
        }),
      });
    });

    await page.goto('/?share=demo_share_slug');
    const sharedBanner = page.getByTestId('shared-view-banner');
    await expect(sharedBanner).toBeVisible();
    await expect(sharedBanner).toContainText('只读分享 · Shared Commerce Architecture (v3)');
    await expect(page.getByTestId('shared-open-desktop-btn')).toHaveAttribute(
      'href',
      'archweft://share/demo_share_slug',
    );
    await expect(page.locator('[data-entity-id]').first()).toBeVisible();

    // 点击「复制到本地编辑」后退出只读分享条并留在本地可编辑画布
    await page.getByTestId('shared-clone-local-btn').click();
    await expect(sharedBanner).toHaveCount(0);

    // 正常闭环全程零控制台 Error / React 警告
    assertZeroConsoleErrors(guard);

    // 4. 失效/已撤销分享链接展示友好错误卡片，点击返回项目主页干净恢复（无未捕获异常）
    await page.route('**/api/v1/share/expired_slug', async (route) => {
      await route.fulfill({
        status: 404,
        contentType: 'application/json',
        body: JSON.stringify({ error: 'Share link not found or expired' }),
      });
    });
    await page.goto('/?share=expired_slug');
    const shareErrCard = page.getByTestId('share-load-error-card');
    await expect(shareErrCard).toBeVisible();
    await expect(shareErrCard).toContainText('无法打开只读分享链接');
    await page.getByTestId('share-error-back-home-btn').click();
    await expect(shareErrCard).toHaveCount(0);
    expect(guard.pageErrors, '失效分享回退流程存在未捕获异常').toEqual([]);
  });

  test('11. Cloud M2 团队空间邀请、云端历史版本 Visual Diff 与异步评审评论闭环', async ({
    page,
  }) => {
    const guard = attachConsoleGuards(page);

    const wsRev1 = createSeedWorkspace();
    wsRev1.config.name = 'Team Payment Arch v1';
    const filesRev1 = serializeWorkspace(wsRev1);

    const wsRev2 = createSeedWorkspace();
    wsRev2.config.name = 'Team Payment Arch v2';
    const filesRev2 = serializeWorkspace(wsRev2);

    const mockUser = {
      id: 'u_e2e_owner',
      email: 'owner@archweft.test',
      displayName: 'Lead Arch',
      emailVerified: true,
      providers: ['email'],
      createdAt: '2026-12-08T00:00:00Z',
    };

    const orgsState: Array<{
      id: string;
      name: string;
      slug: string;
      role: 'owner' | 'editor' | 'viewer';
      memberCount: number;
      projectCount: number;
      createdAt: string;
    }> = [];
    const invitesState: Array<{
      id: string;
      orgId: string;
      code: string;
      role: 'editor' | 'viewer';
      email: string | null;
      maxUses: number;
      usedCount: number;
      expiresAt: string | null;
      revokedAt: string | null;
      createdAt: string;
    }> = [];
    const commentsState: Array<{
      id: string;
      projectId: string;
      targetType: string;
      targetId: string;
      targetLabel?: string;
      authorUserId: string;
      authorName: string;
      parentCommentId: string | null;
      body: string;
      status: 'open' | 'resolved';
      resolvedByUserId: string | null;
      resolvedAt: string | null;
      createdAt: string;
      updatedAt: string;
    }> = [];

    const mockProject = {
      id: 'proj_team_e2e_1',
      workspaceId: wsRev2.config.id,
      orgId: null,
      role: 'owner' as const,
      name: 'Team Payment Arch v2',
      headRevision: 2,
      entityCount: Object.keys(wsRev2.model.entities).length,
      relationCount: Object.keys(wsRev2.model.relations).length,
      viewCount: Object.keys(wsRev2.views).length,
      createdAt: '2026-12-08T00:00:00Z',
      updatedAt: '2026-12-08T01:00:00Z',
    };

    await page.route('**/api/v1/auth/me', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ user: mockUser }),
      });
    });

    await page.route('**/api/v1/orgs**', async (route) => {
      const url = route.request().url();
      const method = route.request().method();
      if (url.endsWith('/api/v1/orgs') && method === 'GET') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ orgs: orgsState }),
        });
        return;
      }
      if (url.endsWith('/api/v1/orgs') && method === 'POST') {
        const body = route.request().postDataJSON() as { name: string };
        const org = {
          id: 'org_e2e_1',
          name: body.name,
          slug: 'core-team-e2e',
          role: 'owner' as const,
          memberCount: 1,
          projectCount: 0,
          createdAt: '2026-12-08T00:00:00Z',
        };
        orgsState.push(org);
        await route.fulfill({
          status: 201,
          contentType: 'application/json',
          body: JSON.stringify({ org }),
        });
        return;
      }
      if (url.includes('/members') && method === 'GET') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            myRole: 'owner',
            members: [
              {
                userId: mockUser.id,
                email: mockUser.email,
                displayName: mockUser.displayName,
                role: 'owner',
                joinedAt: '2026-12-08T00:00:00Z',
              },
            ],
          }),
        });
        return;
      }
      if (url.includes('/invites') && method === 'GET') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ invites: invitesState }),
        });
        return;
      }
      if (url.includes('/invites') && method === 'POST') {
        const body = route.request().postDataJSON() as { role?: 'editor' | 'viewer' };
        const invite = {
          id: 'inv_e2e_1',
          orgId: 'org_e2e_1',
          code: 'aw_inv_e2e_demo_code',
          role: body.role ?? 'editor',
          email: null,
          maxUses: 10,
          usedCount: 0,
          expiresAt: null,
          revokedAt: null,
          createdAt: '2026-12-08T00:00:00Z',
        };
        invitesState.unshift(invite);
        await route.fulfill({
          status: 201,
          contentType: 'application/json',
          body: JSON.stringify({ invite }),
        });
        return;
      }
      await route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' });
    });

    await page.route('**/api/v1/projects**', async (route) => {
      const url = route.request().url();
      const method = route.request().method();
      if (/\/api\/v1\/projects(\?.*)?$/.test(url) && method === 'GET') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ projects: [mockProject] }),
        });
        return;
      }
      if (url.endsWith('/snapshot') && method === 'GET') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ project: mockProject, revision: 2, files: filesRev2 }),
        });
        return;
      }
      if (url.includes('/revisions?')) {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            revisions: [
              {
                id: 'rev_2',
                projectId: mockProject.id,
                revision: 2,
                parentRevision: 1,
                authorUserId: mockUser.id,
                authorName: mockUser.displayName,
                message: 'Add payment ledger',
                createdAt: '2026-12-08T01:00:00Z',
              },
              {
                id: 'rev_1',
                projectId: mockProject.id,
                revision: 1,
                parentRevision: null,
                authorUserId: mockUser.id,
                authorName: mockUser.displayName,
                message: 'Initial upload',
                createdAt: '2026-12-08T00:00:00Z',
              },
            ],
          }),
        });
        return;
      }
      if (url.endsWith('/revisions/1')) {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            projectId: mockProject.id,
            revision: 1,
            authorUserId: mockUser.id,
            authorName: mockUser.displayName,
            message: 'Initial upload',
            createdAt: '2026-12-08T00:00:00Z',
            files: filesRev1,
          }),
        });
        return;
      }
      if (url.endsWith('/comments') && method === 'GET') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ comments: commentsState }),
        });
        return;
      }
      if (url.endsWith('/comments') && method === 'POST') {
        const body = route.request().postDataJSON() as {
          targetType: string;
          targetId: string;
          targetLabel?: string;
          parentCommentId?: string | null;
          body: string;
        };
        const comment = {
          id: `c_e2e_${commentsState.length + 1}`,
          projectId: mockProject.id,
          targetType: body.targetType,
          targetId: body.targetId,
          ...(body.targetLabel ? { targetLabel: body.targetLabel } : {}),
          authorUserId: mockUser.id,
          authorName: mockUser.displayName,
          parentCommentId: body.parentCommentId ?? null,
          body: body.body,
          status: 'open' as const,
          resolvedByUserId: null,
          resolvedAt: null,
          createdAt: '2026-12-08T02:00:00Z',
          updatedAt: '2026-12-08T02:00:00Z',
        };
        commentsState.push(comment);
        await route.fulfill({
          status: 201,
          contentType: 'application/json',
          body: JSON.stringify({ comment }),
        });
        return;
      }
      if (url.includes('/comments/') && method === 'PATCH') {
        const body = route.request().postDataJSON() as { status?: 'open' | 'resolved' };
        const id = url.split('/comments/')[1] ?? '';
        const found = commentsState.find((c) => c.id === id);
        if (found && body.status) {
          found.status = body.status;
          found.resolvedByUserId = body.status === 'resolved' ? mockUser.id : null;
        }
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ comment: found }),
        });
        return;
      }
      await route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' });
    });

    // 预置已登录云会话
    await page.addInitScript((user) => {
      window.localStorage.setItem(
        'archweft_cloud_session_v1',
        JSON.stringify({
          user,
          accessToken: 'e2e_access_token',
          refreshToken: 'e2e_refresh_token',
        }),
      );
    }, mockUser);

    await page.goto('/');

    // 1. 主枢纽切入「云端项目」，打开「团队空间」弹窗新建团队并生成邀请码
    await page.getByTestId('home-tab-cloud').click();
    await page.getByTestId('home-open-team-modal-btn').click();
    const teamModal = page.getByTestId('team-workspace-modal');
    await expect(teamModal).toBeVisible();
    await page.getByTestId('team-create-name-input').fill('Core Platform Team');
    await page.getByTestId('team-create-submit-btn').click();
    await expect(teamModal).toContainText('Core Platform Team');
    await page.getByTestId('team-create-invite-btn').click();
    await expect(teamModal).toContainText('aw_inv_e2e_demo_code');
    await page.keyboard.press('Escape');
    await expect(teamModal).toHaveCount(0);

    // 2. 打开云端项目进入画布，打开「云端历史版本」浮层并一键启动 v1 Visual Diff
    await page.getByRole('button', { name: /Team Payment Arch v2/ }).click();
    await expect(page.getByTestId('cloud-sync-pill')).toBeVisible();
    await page.getByTestId('cloud-open-revisions-btn').click();
    const revDrawer = page.getByTestId('cloud-revisions-drawer');
    await expect(revDrawer).toBeVisible();
    await expect(revDrawer).toContainText('Add payment ledger');
    await page.getByTestId('cloud-rev-diff-1').click();
    await expect(page.getByTestId('visual-diff-bar')).toBeVisible();
    await expect(page.getByTestId('visual-diff-ref-select')).toHaveValue('__cloud_revision__');
    await page.getByTestId('cloud-revisions-close-btn').click();
    await expect(revDrawer).toHaveCount(0);

    // 3. 打开「架构评审评论」浮层，发表评论并标记为已解决
    await page.getByTestId('cloud-open-comments-btn').click();
    const commentsDrawer = page.getByTestId('cloud-comments-drawer');
    await expect(commentsDrawer).toBeVisible();
    await page.getByTestId('cloud-comment-input').fill('Need retry policy on gateway');
    await page.getByTestId('cloud-comment-submit-btn').click();
    await expect(commentsDrawer).toContainText('Need retry policy on gateway');
    await page.getByTestId('cloud-comment-resolve-c_e2e_1').click();
    await expect(commentsDrawer).toContainText('已解决');
    await page.getByTestId('cloud-comments-close-btn').click();
    await expect(commentsDrawer).toHaveCount(0);

    assertZeroConsoleErrors(guard);
  });
});
