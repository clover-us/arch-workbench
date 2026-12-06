import type { WorkspaceState } from '../core/schema/types';
import { getActiveLocale, trLocale } from '../utils/localeRuntime';

export type CommandItemCategory = 'entity' | 'member' | 'flow' | 'view' | 'action';

export interface CommandPaletteItem {
  id: string;
  category: CommandItemCategory;
  title: string;
  subtitle: string;
  keywords: string;
  badge?: string;
  entityId?: string;
  memberId?: string;
  flowId?: string;
  viewId?: string;
  actionId?:
    | 'toggle_xray'
    | 'toggle_visual_diff'
    | 'toggle_version_history'
    | 'toggle_theme'
    | 'toggle_style'
    | 'toggle_zen'
    | 'fit_view'
    | 'open_yaml'
    | 'open_sql'
    | 'open_assets'
    | 'open_lint'
    | 'clear_flow'
    | 'open_export_modal'
    | 'copy_png_clipboard'
    | 'export_dual_svg'
    | 'export_dual_png'
    | 'reset_all_routes'
    | 'auto_layout_smart'
    | 'auto_layout_lr'
    | 'auto_layout_tb'
    | 'open_local_workspace'
    | 'scan_local_repo'
    | 'open_ai_collab'
    | 'open_overlay_manager'
    | 'open_mcp_config'
    | 'open_settings'
    | 'toggle_left_nav'
    | 'open_adr_manager'
    | 'go_home';
}

/**
 * 简单高效的不区分大小写子串/子序列模糊打分（返回 >0 表示命中，分数越高越靠前）
 */
export function fuzzyScore(query: string, target: string): number {
  const q = query.trim().toLowerCase();
  if (q === '') return 1;
  const t = target.toLowerCase();

  if (t === q) return 1000;
  if (t.startsWith(q)) return 800;

  const subIdx = t.indexOf(q);
  if (subIdx >= 0) {
    return 600 - Math.min(subIdx, 200);
  }

  // 多词全部子串命中（如 "order db"、"x ray"）
  const tokens = q.split(/\s+/).filter((tok) => tok !== '');
  if (tokens.length > 1 && tokens.every((tok) => t.includes(tok))) {
    return 500;
  }

  // 字符子序列匹配
  let qi = 0;
  let consecutive = 0;
  let score = 0;
  for (let ti = 0; ti < t.length && qi < q.length; ti += 1) {
    if (t[ti] === q[qi]) {
      qi += 1;
      consecutive += 1;
      score += 10 + consecutive * 4;
    } else {
      consecutive = 0;
    }
  }
  return qi === q.length ? score : 0;
}

export function buildCommandPaletteItems(
  workspace: WorkspaceState,
  activeFlowId: string | null,
  routingXRayEnabled: boolean,
  locale: 'zh' | 'en' = getActiveLocale(),
): CommandPaletteItem[] {
  const tr = (zh: string, en: string): string => trLocale(locale, zh, en);
  const items: CommandPaletteItem[] = [];

  // 1. 动作指令（含隐藏路由透视层 Routing X-Ray）
  items.push(
    {
      id: 'action:go_home',
      category: 'action',
      title: tr('返回项目主页 (Projects Hub)', 'Back to Projects Hub'),
      subtitle: tr(
        '管理与切换多个本地仓库及沙盒架构项目',
        'Manage and switch between local repos and sandbox projects',
      ),
      keywords: 'home projects hub workspace list 返回 主页 项目 切换 管理',
      badge: 'HOME',
      actionId: 'go_home',
    },
    {
      id: 'action:open_local_workspace',
      category: 'action',
      title: tr(
        '打开本地代码仓库 / 初始化 .arch/ 工作区',
        'Open Local Repository / Initialize .arch/ Workspace',
      ),
      subtitle: tr(
        '桌面端直接选择本地目录挂载（空目录自动初始化 .arch/ 骨架）',
        'Mount a local directory on desktop (empty folders auto-init .arch/ skeleton)',
      ),
      keywords: 'open folder directory local repo init arch 打开 本地 目录 仓库 工作区',
      badge: 'LOCAL',
      actionId: 'open_local_workspace',
    },
    {
      id: 'action:toggle_xray',
      category: 'action',
      title: routingXRayEnabled
        ? tr('关闭路由透视层 (Routing X-Ray)', 'Hide Routing X-Ray')
        : tr('开启路由透视层 (Routing X-Ray)', 'Show Routing X-Ray'),
      subtitle: tr(
        '显示膨胀障碍框、稀疏可见性网格、端口 Stub 与跨线探测环 (Shift+X)',
        'Show inflated obstacles, sparse visibility grid, port stubs & crossing rings (Shift+X)',
      ),
      keywords: 'routing x-ray xray 透视 调试 路由 网格 障碍 clearance bend penalty shift+x',
      badge: 'Shift+X',
      actionId: 'toggle_xray',
    },
    {
      id: 'action:toggle_visual_diff',
      category: 'action',
      title: tr(
        '切换画布可视化架构 Diff (Visual Architecture Diff)',
        'Toggle Visual Architecture Diff',
      ),
      subtitle: tr(
        '在当前画布叠加展示与 Git 分支/提交或会话基线的增删改视觉差异（零写盘）',
        'Overlay added, modified & removed architecture diffs against a Git ref or baseline (read-only)',
      ),
      keywords: 'git diff visual architecture review compare branch commit 对比 差异 评审 架构变更',
      badge: 'DIFF',
      actionId: 'toggle_visual_diff',
    },
    {
      id: 'action:toggle_version_history',
      category: 'action',
      title: tr(
        '架构版本管理（保存版本 / 历史时间线 / 安全回退）',
        'Version History (Save / Timeline / Rollback)',
      ),
      subtitle: tr(
        '仅提交 .arch/ 创建 Git 版本或本地快照，支持一键对比与安全回退',
        'Commit .arch/ snapshots to Git or local history with one-click diff & safe rollback',
      ),
      keywords: 'version history save commit snapshot rollback revert 版本 保存 提交 快照 回退 历史',
      badge: 'VER',
      actionId: 'toggle_version_history',
    },
    {
      id: 'action:fit_view',
      category: 'action',
      title: tr('自适应画布 (Fit to View)', 'Fit to View'),
      subtitle: tr(
        '自动缩放并居中当前视图内所有节点',
        'Zoom and center all nodes in the current view',
      ),
      keywords: 'fit view zoom center 自适应 居中 缩放 0',
      badge: '0',
      actionId: 'fit_view',
    },
    {
      id: 'action:auto_layout_smart',
      category: 'action',
      title: tr('自动合理布局当前视图 (智能选优)', 'Auto-Layout Current View (Smart)'),
      subtitle: tr(
        '综合评估零重叠、最少交叉线与宽屏画幅比例自动选出最优布局，仅更新视图坐标',
        'Pick the best overlap-free, low-crossing layout; updates view coordinates only',
      ),
      keywords: 'auto layout smart arrange best lr tb 自动 排版 布局 合理 整理 避让',
      badge: 'AUTO',
      actionId: 'auto_layout_smart',
    },
    {
      id: 'action:toggle_theme',
      category: 'action',
      title: tr('切换暗色 / 亮色主题', 'Toggle Dark / Light Theme'),
      subtitle: tr(
        '无损切换画布与悬浮面板色彩主题',
        'Switch canvas and panel color themes without modifying model files',
      ),
      keywords: 'theme dark light 主题 暗色 亮色',
      actionId: 'toggle_theme',
    },
    {
      id: 'action:toggle_style',
      category: 'action',
      title: tr('切换精密工程风 / 手绘草图风', 'Toggle Engineering / Sketch Style'),
      subtitle: tr(
        'SVG 滤镜无损切换渲染风格，不改动坐标',
        'Switch rendering style via SVG filter without changing coordinates',
      ),
      keywords: 'style engineering sketch 工程 草图 手绘 风格',
      actionId: 'toggle_style',
    },
    {
      id: 'action:toggle_left_nav',
      category: 'action',
      title: tr(
        '展开 / 收起左侧导航面板 (视图 · 实体 · 链路 · ADR)',
        'Toggle Left Navigation (Views · Entities · Flows · ADRs)',
      ),
      subtitle: tr(
        '浏览层级视图树、全模型实体池、业务链路与架构决策记录',
        'Browse view hierarchy, model entities, business flows & ADRs',
      ),
      keywords: 'left nav sidebar explorer views entities flows adr 左侧 导航 栏 面板 视图 实体 [',
      badge: '[',
      actionId: 'toggle_left_nav',
    },
    {
      id: 'action:open_adr_manager',
      category: 'action',
      title: tr('管理架构决策记录 (ADR)', 'Manage Architecture Decision Records (ADRs)'),
      subtitle: tr(
        '查看、新建或编辑 .arch/model/adrs.yaml 中的架构决策',
        'View, create, or edit architecture decisions in .arch/model/adrs.yaml',
      ),
      keywords: 'adr decision record 架构 决策 记录 新建 编辑',
      badge: 'ADR',
      actionId: 'open_adr_manager',
    },
    {
      id: 'action:toggle_zen',
      category: 'action',
      title: tr('切换 Zen 纯净画布模式', 'Toggle Zen Mode'),
      subtitle: tr(
        '隐藏全部悬浮栏与底部状态条，专注架构阅读',
        'Hide all toolbars and status bar for distraction-free viewing',
      ),
      keywords: 'zen focus mode 纯净 禅模式 z',
      badge: 'Z',
      actionId: 'toggle_zen',
    },
    {
      id: 'action:open_yaml',
      category: 'action',
      title: tr('打开源码与 Diff 抽屉 (YAML & Diff)', 'Open Source & Diff Drawer (YAML & Diff)'),
      subtitle: tr(
        '查看 .arch/ 虚拟文件树与 Model/View 隔离行级 Diff',
        'Inspect .arch/ virtual file tree and isolated Model/View line diffs',
      ),
      keywords: 'yaml diff git source 源码 对比 抽屉',
      actionId: 'open_yaml',
    },
    {
      id: 'action:open_sql',
      category: 'action',
      title: tr('打开 PostgreSQL SQL DDL 同步抽屉', 'Open PostgreSQL SQL DDL Sync Drawer'),
      subtitle: tr(
        '从 PostgreSQL DDL 解析生成/更新 ER 表与外键，或按拓扑排序反向导出 SQL',
        'Parse PostgreSQL DDL into ER tables & foreign keys, or export SQL in topological order',
      ),
      keywords: 'sql ddl postgres er sync 同步 数据库 表结构 生成',
      actionId: 'open_sql',
    },
    {
      id: 'action:open_assets',
      category: 'action',
      title: tr('打开工程资产导入与架构漂移检测', 'Open Asset Import & Architecture Drift'),
      subtitle: tr(
        '解析 Docker Compose / OpenAPI / Protobuf 并比对 .arch/ 架构漂移',
        'Parse Docker Compose / OpenAPI / Protobuf and detect drift against .arch/',
      ),
      keywords: 'docker compose openapi swagger protobuf proto drift 漂移 导入 工程资产',
      badge: 'ASSETS',
      actionId: 'open_assets',
    },
    {
      id: 'action:scan_local_repo',
      category: 'action',
      title: tr('一键扫描当前本地仓库工程资产', 'Scan Local Repository Assets'),
      subtitle: tr(
        '自动遍历 K8s / Compose / OpenAPI / Protobuf / SQL 并生成待审 Staging 候选',
        'Scan K8s, Compose, OpenAPI, Protobuf & SQL into reviewable staging candidates',
      ),
      keywords: 'scan repo staging discover k8s compose openapi proto sql 扫描 仓库 整仓',
      badge: 'SCAN',
      actionId: 'scan_local_repo',
    },
    {
      id: 'action:open_ai_collab',
      category: 'action',
      title: tr('打开 AI 协作设置', 'Open AI Collaboration Settings'),
      subtitle: tr(
        '生成 CLAUDE.md / Cursor 架构引导规则、配置简报跳数与 PII 脱敏',
        'Generate CLAUDE.md / Cursor rules, configure brief depth & PII masking',
      ),
      keywords: 'ai claude cursor agents brief pii 协作 引导 指令',
      badge: 'AI',
      actionId: 'open_ai_collab',
    },
    {
      id: 'action:open_overlay_manager',
      category: 'action',
      title: tr('管理环境叠加层 (Overlays)', 'Manage Environment Overlays'),
      subtitle: tr(
        '可视化新建、编辑与预览 prod / staging 部署差异覆写 (model/overlays/*.yaml)',
        'Create, edit & preview prod / staging deployment overrides (model/overlays/*.yaml)',
      ),
      keywords: 'overlay env prod staging dr 环境 叠加层 覆写',
      badge: 'ENV',
      actionId: 'open_overlay_manager',
    },
    {
      id: 'action:open_mcp_config',
      category: 'action',
      title: tr('打开 MCP Server 控制中心', 'Open MCP Server Control Center'),
      subtitle: tr(
        '自定义安装/卸载、stdio & HTTP 服务、31 个工具开关与项目权限管控',
        'Install/uninstall, stdio & HTTP transports, 31 tool toggles & project permissions',
      ),
      keywords: 'mcp server ai agent claude cursor antigravity stdio http 权限 控制中心',
      badge: 'MCP',
      actionId: 'open_mcp_config',
    },
    {
      id: 'action:open_settings',
      category: 'action',
      title: tr('打开工作台设置 (Settings)', 'Open Workbench Settings'),
      subtitle: tr(
        '配置外观主题、画布网格、连线交叉样式、启动页与快捷键',
        'Configure theme, canvas grid, edge bridges, startup page & shortcuts',
      ),
      keywords: 'settings preferences config theme grid startup 设置 偏好 选项 配置',
      actionId: 'open_settings',
    },
    {
      id: 'action:open_lint',
      category: 'action',
      title: tr('打开契约校验与自愈面板 (Lint)', 'Open Lint & Auto-Heal Panel'),
      subtitle: tr(
        '检查 Hard Errors / Soft Warnings 并执行一键自愈',
        'Inspect hard errors & soft warnings and run one-click auto-heal',
      ),
      keywords: 'lint validate heal 校验 诊断 自愈',
      actionId: 'open_lint',
    },
    {
      id: 'action:open_export_modal',
      category: 'action',
      title: tr(
        '打开导出工作台（预览 / 透明底 / Mermaid / 批量切图）',
        'Open Export Workbench (Preview / Transparent / Mermaid / Batch)',
      ),
      subtitle: tr(
        '自定义 PNG/SVG 倍率、透明背景、选区裁剪、评审文档与全项目批量导出',
        'Customize PNG/SVG scale, transparent background, selection crop, RFC docs & batch export',
      ),
      keywords: 'export modal png svg mermaid html markdown batch 导出 工作台 预览 透明 批量',
      badge: 'EXPORT',
      actionId: 'open_export_modal',
    },
    {
      id: 'action:copy_png_clipboard',
      category: 'action',
      title: tr('复制当前视图高清 PNG 到剪贴板', 'Copy Current View as Retina PNG'),
      subtitle: tr(
        '按当前画布主题与筛选生成 2x 高清图，直贴飞书 / Notion / PPT (Ctrl+Shift+C)',
        'Generate a 2x PNG matching current theme & filters for pasting anywhere (Ctrl+Shift+C)',
      ),
      keywords: 'copy png clipboard image screenshot 复制 图片 剪贴板 截图',
      badge: '⇧⌘C',
      actionId: 'copy_png_clipboard',
    },
    {
      id: 'action:export_dual_svg',
      category: 'action',
      title: tr('导出双主题矢量 SVG (Dark + Light)', 'Export Dual-Theme SVG (Dark + Light)'),
      subtitle: tr(
        '一键生成暗色/亮色双主题高锐度 SVG，直贴 README / RFC',
        'Export crisp dark & light SVGs ready for READMEs and RFCs',
      ),
      keywords: 'export svg dark light dual 导出 矢量 图片 readme',
      badge: 'SVG×2',
      actionId: 'export_dual_svg',
    },
    {
      id: 'action:export_dual_png',
      category: 'action',
      title: tr(
        '导出双主题高清 PNG (Dark + Light @2x)',
        'Export Dual-Theme Retina PNG (Dark + Light @2x)',
      ),
      subtitle: tr(
        '一键生成 2x Retina 暗色与亮色双主题 PNG',
        'Export 2x Retina PNGs in both dark and light themes',
      ),
      keywords: 'export png dark light dual retina 导出 图片',
      badge: 'PNG×2',
      actionId: 'export_dual_png',
    },
    {
      id: 'action:reset_all_routes',
      category: 'action',
      title: tr('重置当前视图全部手动拐点为自动路由', 'Reset All Manual Edge Waypoints to Auto'),
      subtitle: tr(
        '清除本视图所有 EdgeProjection.waypoints，恢复 A* 自动避障',
        'Clear all EdgeProjection.waypoints in this view to restore A* auto-routing',
      ),
      keywords: 'reset route auto waypoints 重置 路由 拐点 自动',
      actionId: 'reset_all_routes',
    },
  );

  if (activeFlowId !== null) {
    items.push({
      id: 'action:clear_flow',
      category: 'action',
      title: tr('退出当前链路切片 (Clear Flow Lens)', 'Clear Flow Lens'),
      subtitle: tr('恢复全图所有节点与连线可见性', 'Restore visibility of all nodes and edges'),
      keywords: 'clear reset flow lens 退出 重置 链路',
      actionId: 'clear_flow',
    });
  }

  // 2. 视图跳转
  for (const view of Object.values(workspace.views)) {
    items.push({
      id: `view:${view.id}`,
      category: 'view',
      title: view.name,
      subtitle: tr(`切换画布视图 · ${view.id}`, `Switch to view · ${view.id}`),
      keywords: `${view.name} ${view.id} ${view.kind} view 视图`,
      badge: view.kind.toUpperCase(),
      viewId: view.id,
    });
  }

  // 3. 业务链路（Flow Lens）
  for (const flow of Object.values(workspace.model.flows)) {
    const flowItem: CommandPaletteItem = {
      id: `flow:${flow.id}`,
      category: 'flow',
      title: flow.name,
      subtitle: tr(
        `${flow.category ?? '业务链路'} · ${flow.steps.length} 步${flow.trigger !== undefined ? ` · ${flow.trigger}` : ''}`,
        `${flow.category ?? 'Business Flow'} · ${flow.steps.length} steps${flow.trigger !== undefined ? ` · ${flow.trigger}` : ''}`,
      ),
      keywords: `${flow.name} ${flow.id} ${flow.category ?? ''} ${flow.criticality ?? ''} ${flow.trigger ?? ''} flow 链路`,
      flowId: flow.id,
    };
    if (flow.criticality !== undefined) {
      flowItem.badge = flow.criticality;
    }
    items.push(flowItem);
  }

  // 4. 全工作区实体 + 成员/表字段
  for (const entity of Object.values(workspace.model.entities)) {
    items.push({
      id: `entity:${entity.id}`,
      category: 'entity',
      title: entity.name,
      subtitle: `${entity.id}${entity.summary !== undefined ? ` · ${entity.summary}` : ''}`,
      keywords: `${entity.name} ${entity.id} ${entity.kind} ${entity.summary ?? ''} ${(entity.tech ?? []).join(' ')}`,
      badge: entity.kind.toUpperCase(),
      entityId: entity.id,
    });

    for (const member of entity.members ?? []) {
      const badge =
        member.kind === 'column'
          ? (member.constraints?.join('/') || 'COL')
          : member.kind.toUpperCase();
      items.push({
        id: `member:${entity.id}:${member.id}`,
        category: 'member',
        title: `${entity.name}.${member.name}`,
        subtitle: tr(
          `${member.dataType ?? member.kind} · 所属 ${entity.name} (${entity.id})`,
          `${member.dataType ?? member.kind} · in ${entity.name} (${entity.id})`,
        ),
        keywords: `${entity.name} ${member.name} ${member.id} ${member.dataType ?? ''} ${member.kind} ${(member.constraints ?? []).join(' ')}`,
        badge,
        entityId: entity.id,
        memberId: member.id,
      });
    }
  }

  return items;
}

export function searchCommandPalette(
  items: CommandPaletteItem[],
  query: string,
  limit = 24,
): CommandPaletteItem[] {
  const q = query.trim();
  if (q === '') {
    // 空查询时优先展示常用动作、链路与视图
    const priorityOrder: Record<CommandItemCategory, number> = {
      action: 0,
      flow: 1,
      view: 2,
      entity: 3,
      member: 4,
    };
    return [...items]
      .sort((a, b) => priorityOrder[a.category] - priorityOrder[b.category])
      .slice(0, limit);
  }

  const scored: Array<{ item: CommandPaletteItem; score: number }> = [];
  for (const item of items) {
    const titleScore = fuzzyScore(q, item.title) * 2;
    const kwScore = fuzzyScore(q, item.keywords);
    const subScore = fuzzyScore(q, item.subtitle);
    const total = Math.max(titleScore, kwScore, subScore);
    if (total > 0) {
      scored.push({ item, score: total });
    }
  }

  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, limit).map((entry) => entry.item);
}

/**
 * 快捷键静音判定纯函数（AGENTS.md 第 4 节）：
 * 焦点位于 input / textarea / select / contentEditable 时必须返回 true
 */
export function shouldSilenceGlobalShortcut(target: {
  tagName?: string;
  isContentEditable?: boolean;
  insideContentEditable?: boolean;
} | null): boolean {
  if (target === null) return false;
  const tag = (target.tagName ?? '').toUpperCase();
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (target.isContentEditable === true || target.insideContentEditable === true) return true;
  return false;
}
