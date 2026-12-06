import React, { useCallback, useRef } from 'react';
import { ChevronDown, GripHorizontal } from 'lucide-react';
import { useWorkspaceStore, type DrawerTab } from '../../store/useWorkspaceStore';
import { useI18n } from '../../utils/i18n';
import type { ArchCanvasStats } from '../canvas/ArchCanvas';
import { AssetDriftTab } from './AssetDriftTab';
import { BottomStatusBar } from './BottomStatusBar';
import { LintDiagnosticsTab } from './LintDiagnosticsTab';
import { SqlSyncTab } from './SqlSyncTab';
import { YamlDiffTab } from './YamlDiffTab';

interface SourceSyncDrawerProps {
  stats: ArchCanvasStats;
}

const TAB_TITLES: Record<DrawerTab, string> = {
  yaml: 'SOURCE & DIFF (.arch/)',
  sql: 'POSTGRESQL DDL SYNC',
  assets: 'ENGINEERING ASSETS & ARCHITECTURE DRIFT',
  lint: 'CONTRACT LINT & SELF-HEAL',
};

export function SourceSyncDrawer({ stats }: SourceSyncDrawerProps) {
  const drawerOpen = useWorkspaceStore((s) => s.drawerOpen);
  const drawerTab = useWorkspaceStore((s) => s.drawerTab);
  const drawerHeight = useWorkspaceStore((s) => s.drawerHeight);
  const theme = useWorkspaceStore((s) => s.theme);
  const zenMode = useWorkspaceStore((s) => s.zenMode);
  const setDrawerHeight = useWorkspaceStore((s) => s.setDrawerHeight);
  const closeDrawer = useWorkspaceStore((s) => s.closeDrawer);
  const { tr } = useI18n();

  const dragStartYRef = useRef<number | null>(null);
  const dragStartHeightRef = useRef<number>(280);

  const handleResizePointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      dragStartYRef.current = e.clientY;
      dragStartHeightRef.current = drawerHeight;
    },
    [drawerHeight],
  );

  const handleResizePointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (dragStartYRef.current === null) return;
      const delta = dragStartYRef.current - e.clientY;
      setDrawerHeight(dragStartHeightRef.current + delta);
    },
    [setDrawerHeight],
  );

  const handleResizePointerUp = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      dragStartYRef.current = null;
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    },
    [],
  );

  if (zenMode) return null;

  const isDark = theme === 'dark';
  const drawerPanelClass = isDark
    ? 'bg-[#111827]/95 border-[#1F2937] text-slate-200'
    : 'bg-white/95 border-slate-200 text-slate-800';
  const headerBarClass = isDark
    ? 'bg-[#0F172A]/95 border-[#1F2937] text-slate-400'
    : 'bg-slate-50/95 border-slate-200 text-slate-500';

  return (
    <section
      data-testid="source-sync-drawer"
      className="fixed inset-x-0 bottom-0 z-30 flex flex-col"
    >
      {/* 展开态抽屉内容（180px - 520px 可拖拽调高；左偏移 44px 避让常驻左侧 Activity Rail） */}
      {drawerOpen && (
        <div
          data-testid="source-sync-drawer-panel"
          style={{ height: `${drawerHeight}px` }}
          className={`ml-[44px] flex w-[calc(100%-44px)] flex-col border-t backdrop-blur-xl shadow-2xl ${drawerPanelClass}`}
        >
          {/* 独立顶部拖拽标题栏：避免收起箭头与子页签右上角按钮重叠 */}
          <div
            onPointerDown={handleResizePointerDown}
            onPointerMove={handleResizePointerMove}
            onPointerUp={handleResizePointerUp}
            onPointerCancel={handleResizePointerUp}
            className={`group flex h-6 shrink-0 cursor-ns-resize items-center justify-between border-b px-3 select-none ${headerBarClass}`}
            title={tr('拖拽调节抽屉高度 (180px - 520px)', 'Drag to resize drawer (180px - 520px)')}
          >
            <span className="font-mono text-[10px] font-semibold tracking-wider opacity-75">
              {TAB_TITLES[drawerTab]}
            </span>

            <div className="flex items-center gap-1 opacity-45 group-hover:text-sky-400 group-hover:opacity-100">
              <GripHorizontal className="h-3.5 w-3.5" />
            </div>

            <button
              type="button"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={closeDrawer}
              className="inline-flex h-5 items-center gap-1 rounded px-1.5 font-sans text-[11px] leading-none opacity-70 transition hover:bg-slate-500/20 hover:opacity-100"
              title={tr('收起底部抽屉', 'Collapse bottom drawer')}
            >
              <span className="leading-none">{tr('收起', 'Collapse')}</span>
              <ChevronDown className="h-3 w-3 shrink-0" />
            </button>
          </div>

          <div className="min-h-0 flex-1 overflow-hidden">
            {drawerTab === 'yaml' && <YamlDiffTab />}
            {drawerTab === 'sql' && <SqlSyncTab />}
            {drawerTab === 'assets' && <AssetDriftTab />}
            {drawerTab === 'lint' && <LintDiagnosticsTab />}
          </div>
        </div>
      )}

      {/* 底部 28px 极细状态条（默认收起） */}
      <BottomStatusBar stats={stats} />
    </section>
  );
}
