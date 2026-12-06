import { useMemo } from 'react';
import type { AppLocale } from '../../utils/appPreferences';
import { useI18n } from '../../utils/i18n';
import { trLocale } from '../../utils/localeRuntime';

interface ShortcutsTabProps {
  isDark: boolean;
  cardBg: string;
  borderClass: string;
  mutedText: string;
}

interface ShortcutGroup {
  id: string;
  title: string;
  items: ReadonlyArray<{ keys: string; desc: string }>;
}

function getShortcutGroups(locale: AppLocale): ReadonlyArray<ShortcutGroup> {
  return [
    {
      id: 'navigation',
      title: trLocale(locale, '画布导航与视图', 'Navigation & Viewport'),
      items: [
        {
          keys: 'Cmd/Ctrl + K',
          desc: trLocale(
            locale,
            '打开全局命令面板（搜实体 / 字段 / 链路 / 指令）',
            'Open Command Palette (search entities, fields, flows, commands)',
          ),
        },
        {
          keys: 'Space + Drag',
          desc: trLocale(
            locale,
            '任意工具模式下按住空格临时抓手平移画布',
            'Hold Space to temporarily pan the canvas in any tool mode',
          ),
        },
        {
          keys: '0',
          desc: trLocale(
            locale,
            '自适应缩放并居中当前视图全部节点（含时序画布）',
            'Fit and center all nodes in the current view (including sequence)',
          ),
        },
        {
          keys: '[',
          desc: trLocale(
            locale,
            '展开 / 收起左侧导航抽屉面板',
            'Toggle the left navigation drawer panel',
          ),
        },
        {
          keys: 'M',
          desc: trLocale(
            locale,
            '显隐画布右下角迷你概览导航图',
            'Toggle bottom-right canvas minimap',
          ),
        },
        {
          keys: 'Z',
          desc: trLocale(
            locale,
            '切换 Zen 全屏纯净阅读模式',
            'Toggle Zen distraction-free reading mode',
          ),
        },
        {
          keys: '← / →',
          desc: trLocale(
            locale,
            '在 Flow Lens 或时序画布中单步演进链路步骤',
            'Step backward/forward in Flow Lens or Sequence view',
          ),
        },
        {
          keys: 'Esc',
          desc: trLocale(
            locale,
            '分层退栈：依次关闭重命名 → 菜单 → 工具 → 面板 → 选中 → Zen',
            'Layered dismiss: rename → menu → tool → panel → selection → Zen',
          ),
        },
      ],
    },
    {
      id: 'modeling',
      title: trLocale(locale, '极速建模与编辑', 'Rapid Modeling & Editing'),
      items: [
        {
          keys: 'V / L / P',
          desc: trLocale(
            locale,
            '切换画布模式：选择 (V) / 推演连线 (L) / 自由落绘 (P)',
            'Switch tool mode: Select (V) / Connect (L) / Freehand Sketch (P)',
          ),
        },
        {
          keys: 'N',
          desc: trLocale(
            locale,
            '在画布中心快捷呼出新建节点菜单',
            'Open quick create-node menu at canvas center',
          ),
        },
        {
          keys: 'Tab',
          desc: trLocale(
            locale,
            '选中节点时快速派生下游节点并自动连线',
            'Spawn a connected downstream node from the selected entity',
          ),
        },
        {
          keys: 'F2',
          desc: trLocale(
            locale,
            '原地内联重命名当前选中卡片',
            'Inline rename the selected node card',
          ),
        },
        {
          keys: 'Shift + Drag',
          desc: trLocale(
            locale,
            '空白处追加框选多节点；拖拽节点时轴向 + 网格锁定',
            'Marquee multi-select on blank canvas; axis + grid lock when dragging',
          ),
        },
        {
          keys: 'Cmd/Ctrl + A',
          desc: trLocale(
            locale,
            '全选当前视图全部可见节点',
            'Select all visible nodes in the current view',
          ),
        },
        {
          keys: 'Cmd/Ctrl + D',
          desc: trLocale(
            locale,
            '快速复制当前选中的节点',
            'Duplicate currently selected nodes',
          ),
        },
        {
          keys: 'Cmd/Ctrl + G',
          desc: trLocale(
            locale,
            '将多选节点一键生成视觉分组（VisualGroup）',
            'Group selected nodes into a VisualGroup',
          ),
        },
        {
          keys: 'Delete / Backspace',
          desc: trLocale(
            locale,
            '安全从当前视图移除选中节点或隐藏连线（保留模型，可撤销）',
            'Safely remove selected nodes from view or hide edges (model preserved, undoable)',
          ),
        },
        {
          keys: 'Cmd/Ctrl + Z',
          desc: trLocale(
            locale,
            '语义 / 视图双轨独立撤销（Shift+Z 或 Cmd/Ctrl+Y 重做）',
            'Dual-track Model / View undo (Shift+Z or Cmd/Ctrl+Y to redo)',
          ),
        },
      ],
    },
    {
      id: 'diagnostics',
      title: trLocale(locale, '高级诊断', 'Advanced Diagnostics'),
      items: [
        {
          keys: 'Shift + X',
          desc: trLocale(
            locale,
            '显隐隐藏路由透视层（Routing X-Ray）',
            'Toggle hidden Routing X-Ray debug overlay',
          ),
        },
      ],
    },
  ];
}

export function ShortcutsTab({ isDark, cardBg, borderClass, mutedText }: ShortcutsTabProps) {
  const { tr, locale } = useI18n();
  const shortcutGroups = useMemo(() => getShortcutGroups(locale), [locale]);

  return (
    <div className="space-y-4">
      {shortcutGroups.map((group) => (
        <div key={group.id}>
          <div className={`mb-1.5 text-[11px] font-semibold uppercase tracking-wider ${mutedText}`}>
            {group.title}
          </div>
          <div
            className={`divide-y rounded-2xl border ${cardBg} ${
              isDark ? 'divide-white/[0.06]' : 'divide-slate-200/80'
            }`}
          >
            {group.items.map((item) => (
              <div
                key={item.keys}
                className="flex items-center justify-between gap-4 px-3.5 py-2.5"
              >
                <span className={mutedText}>{item.desc}</span>
                <kbd
                  className={`shrink-0 rounded-md border px-2 py-0.5 font-mono text-[10.5px] font-medium ${borderClass} ${
                    isDark ? 'bg-white/[0.04] text-slate-200' : 'bg-white text-slate-700'
                  }`}
                >
                  {item.keys}
                </kbd>
              </div>
            ))}
          </div>
        </div>
      ))}

      <div className={`rounded-xl border px-3.5 py-2.5 text-[11px] ${cardBg} ${mutedText}`}>
        {tr(
          '提示：当光标位于任意输入框或文本编辑区时，全局快捷键会自动静音，不会误触发画布操作。',
          'Tip: Global shortcuts are automatically muted while typing inside any input or text editor.',
        )}
      </div>
    </div>
  );
}
