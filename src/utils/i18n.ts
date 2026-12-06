import { useCallback } from 'react';
import { useWorkspaceStore } from '../store/useWorkspaceStore';
import type { AppLocale } from './appPreferences';
import { setActiveLocale } from './localeRuntime';

const ZH_MESSAGES = {
  // ProjectsHome
  'home.myProjects': '我的项目',
  'home.archivedProjects': '归档项目',
  'home.openLocalDir': '打开本地目录',
  'home.importAssets': '导入工程资产',
  'home.newFromTemplate': '从模板新建',
  'home.newBlankProject': '新建空白项目',
  'home.projectsCount': '项目',
  'home.searchPlaceholder': '搜索项目、本地目录或架构标签…',
  'home.localProject': '本地项目',
  'home.sandboxProject': '沙盒项目',
  'home.aboutAndUpdates': '关于与检查更新',

  // SettingsModal
  'settings.brandTitle': '织构 · 设置',
  'settings.resetDefaults': '恢复默认设置',
  'settings.resetDone': '已恢复默认',
  'settings.tab.appearance': '外观与主题',
  'settings.tab.appearance.sub': '界面语言、明暗主题、双套品牌图标与画布视觉风格',
  'settings.tab.canvas': '画布与交互',
  'settings.tab.canvas.sub': '对齐网格、滚轮缩放灵敏度与正交连线细节',
  'settings.tab.workspace': '工作区与存储',
  'settings.tab.workspace.sub': '启动落地页、落盘防抖策略与项目清单管理',
  'settings.tab.ai': 'AI 协作',
  'settings.tab.ai.sub': '仓库 AI 指令生成、变更简报策略与敏感字段脱敏边界',
  'settings.tab.mcp': 'MCP Server',
  'settings.tab.mcp.sub': '自定义安装与卸载、本地 stdio / HTTP 服务、能力开关与项目权限管控',
  'settings.tab.shortcuts': '快捷键',
  'settings.tab.shortcuts.sub': '键盘优先极速建模与画布导航速查表',
  'settings.tab.about': '关于',
  'settings.tab.about.sub': '版本信息、运行环境与核心架构特性',
  'settings.language.title': '界面语言',
  'settings.language.desc': '实时切换简体中文与 English 界面文案（偏好自动保存）',
  'settings.theme.title': '色彩主题',
  'settings.theme.desc': '自动同步切换明暗双套品牌图标与画布配色',
  'settings.theme.system': '跟随系统',
  'settings.theme.dark': '暗色',
  'settings.theme.light': '亮色',

  // MCP Sub-tabs
  'mcp.tab.connection': '接入方式',
  'mcp.tab.capabilities': '能力',
  'mcp.tab.permissions': '权限管理',

  // Empty Canvas 3-Step Onboarding
  'onboarding.badge': '3 步快速开启架构即代码',
  'onboarding.title': '让系统架构与 AI 代理共用同一张地图',
  'onboarding.subtitle': '当前视图暂无节点。选择下方任一步骤，3 分钟内自动出图并接入你的 AI 编程助手。',
  'onboarding.step1.title': '1. 一键扫描代码仓库',
  'onboarding.step1.desc': '自动解析 K8s、Docker Compose、OpenAPI、Protobuf 与 SQL DDL，产出可审阅的架构候选。',
  'onboarding.step1.ctaLocal': '一键扫描当前仓库',
  'onboarding.step1.ctaPaste': '打开资产扫描面板',
  'onboarding.step1.scanning': '正在扫描仓库…',
  'onboarding.step2.title': '2. 接入 AI 编程助手 (MCP)',
  'onboarding.step2.desc': '一键部署本地 MCP Server，将服务、表结构、影响面与架构规则暴露给 Claude Code / Cursor / Antigravity。',
  'onboarding.step2.cta': '配置 MCP Server',
  'onboarding.step3.title': '3. 快速起稿或体验模板',
  'onboarding.step3.desc': '直接放上第一张服务/数据库卡片，或一键载入电商微服务 / 多租户 SaaS 完整架构示例。',
  'onboarding.step3.addService': '+ 添加首个服务',
  'onboarding.step3.addDatabase': '+ 添加数据库',
  'onboarding.step3.loadDemo': '载入示例架构',
  'onboarding.dismiss': '先自己画',

  // Rules & Overlays (Track B)
  'rules.newRule': '新建规则',
  'rules.editRule': '编辑规则',
  'rules.saveRule': '保存规则',
  'rules.deleteRule': '删除',
  'rules.manageTitle': '架构治理规则编辑器 (.arch/rules.yaml)',
  'overlays.manage': '管理叠加层…',
  'overlays.title': '环境叠加层管理 (model/overlays/*.yaml)',
  'overlays.newOverlay': '新建叠加层',
  'overlays.saveOverlay': '保存叠加层',
} as const;

export type I18nKey = keyof typeof ZH_MESSAGES;

const EN_MESSAGES: Record<I18nKey, string> = {
  // ProjectsHome
  'home.myProjects': 'My Projects',
  'home.archivedProjects': 'Archived',
  'home.openLocalDir': 'Open Local Repo',
  'home.importAssets': 'Import Assets',
  'home.newFromTemplate': 'From Template',
  'home.newBlankProject': 'New Blank Project',
  'home.projectsCount': 'Projects',
  'home.searchPlaceholder': 'Search projects, local paths, or tags…',
  'home.localProject': 'Local Repo',
  'home.sandboxProject': 'Sandbox',
  'home.aboutAndUpdates': 'About & Updates',

  // SettingsModal
  'settings.brandTitle': 'Settings',
  'settings.resetDefaults': 'Reset Defaults',
  'settings.resetDone': 'Defaults Restored',
  'settings.tab.appearance': 'Appearance',
  'settings.tab.appearance.sub': 'Interface language, dark/light themes, brand icons & canvas style',
  'settings.tab.canvas': 'Canvas & Input',
  'settings.tab.canvas.sub': 'Snap grid, wheel zoom sensitivity & orthogonal routing details',
  'settings.tab.workspace': 'Workspace & Storage',
  'settings.tab.workspace.sub': 'Startup entry, persist debounce & project registry backup',
  'settings.tab.ai': 'AI Collaboration',
  'settings.tab.ai.sub': 'Repo AI guide templates, pre-change brief defaults & PII masking',
  'settings.tab.mcp': 'MCP Server',
  'settings.tab.mcp.sub': 'Custom install/uninstall, stdio & HTTP transports, tool toggles & project permissions',
  'settings.tab.shortcuts': 'Shortcuts',
  'settings.tab.shortcuts.sub': 'Keyboard-first modeling & canvas navigation reference',
  'settings.tab.about': 'About',
  'settings.tab.about.sub': 'Version info, runtime environment & core architecture',
  'settings.language.title': 'Interface Language',
  'settings.language.desc': 'Switch live between Simplified Chinese and English (persisted automatically)',
  'settings.theme.title': 'Color Theme',
  'settings.theme.desc': 'Syncs dual dark/light brand icons and canvas palettes automatically',
  'settings.theme.system': 'System',
  'settings.theme.dark': 'Dark',
  'settings.theme.light': 'Light',

  // MCP Sub-tabs
  'mcp.tab.connection': 'Connection',
  'mcp.tab.capabilities': 'Capabilities',
  'mcp.tab.permissions': 'Permissions',

  // Empty Canvas 3-Step Onboarding
  'onboarding.badge': '3-Step Quick Start · Architecture as Code',
  'onboarding.title': 'Give your team and AI agents one shared map',
  'onboarding.subtitle': 'This view is empty. Pick any step below to generate your diagram and connect your AI coding agent in minutes.',
  'onboarding.step1.title': '1. Scan Local Repository',
  'onboarding.step1.desc': 'Auto-discover K8s, Docker Compose, OpenAPI, Protobuf & SQL DDL into reviewable staging candidates.',
  'onboarding.step1.ctaLocal': 'Scan This Repo',
  'onboarding.step1.ctaPaste': 'Open Asset Scanner',
  'onboarding.step1.scanning': 'Scanning repo…',
  'onboarding.step2.title': '2. Connect AI Agent (MCP)',
  'onboarding.step2.desc': 'Deploy local MCP Server to expose services, ER schemas, blast radius & fitness rules to Claude Code / Cursor / Antigravity.',
  'onboarding.step2.cta': 'Configure MCP Server',
  'onboarding.step3.title': '3. Start Modeling or Load Demo',
  'onboarding.step3.desc': 'Drop your first service or database card, or explore a complete microservices + ER blueprint.',
  'onboarding.step3.addService': '+ Add First Service',
  'onboarding.step3.addDatabase': '+ Add Database',
  'onboarding.step3.loadDemo': 'Open Templates',
  'onboarding.dismiss': 'Start from scratch',

  // Rules & Overlays (Track B)
  'rules.newRule': 'New Rule',
  'rules.editRule': 'Edit Rule',
  'rules.saveRule': 'Save Rule',
  'rules.deleteRule': 'Delete',
  'rules.manageTitle': 'Architecture Fitness Rules (.arch/rules.yaml)',
  'overlays.manage': 'Manage Overlays…',
  'overlays.title': 'Environment Overlays (model/overlays/*.yaml)',
  'overlays.newOverlay': 'New Overlay',
  'overlays.saveOverlay': 'Save Overlay',
};

export function translate(locale: AppLocale, key: I18nKey): string {
  return locale === 'en' ? EN_MESSAGES[key] : ZH_MESSAGES[key];
}

export function pickLocaleText(locale: AppLocale, zh: string, en: string): string {
  return locale === 'en' ? en : zh;
}

export function useI18n(): {
  locale: AppLocale;
  isEn: boolean;
  t: (key: I18nKey) => string;
  tr: (zh: string, en: string) => string;
  setLocale: (next: AppLocale) => void;
} {
  const locale = useWorkspaceStore((s) => s.appPreferences.locale);
  const updateAppPreferences = useWorkspaceStore((s) => s.updateAppPreferences);

  const t = useCallback((key: I18nKey): string => translate(locale, key), [locale]);
  const tr = useCallback(
    (zh: string, en: string): string => (locale === 'en' ? en : zh),
    [locale],
  );
  const setLocale = useCallback(
    (next: AppLocale): void => {
      setActiveLocale(next);
      updateAppPreferences({ locale: next });
      if (typeof document !== 'undefined') {
        document.documentElement.lang = next === 'en' ? 'en' : 'zh-CN';
      }
    },
    [updateAppPreferences],
  );

  return { locale, isEn: locale === 'en', t, tr, setLocale };
}
