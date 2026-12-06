import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Check,
  Code2,
  Copy,
  Download,
  FileCode2,
  FileText,
  FolderDown,
  Image as ImageIcon,
  Layers,
  Loader2,
  Sparkles,
  X,
} from 'lucide-react';
import {
  generateViewMermaid,
  type MermaidExportOptions,
} from '../../core/engine/mermaidExporter';
import { generateArchitectureRfcBundle } from '../../core/engine/rfcExporter';
import {
  generateStandaloneSvg,
  type ExportStyleMode,
  type ExportTheme,
  type SvgExportOptions,
} from '../../core/engine/svgExporter';
import { resolveDataModelKind } from '../../core/engine/viewRules';
import type { ProjectionFilterOptions } from '../../core/schema/types';
import {
  useWorkspaceStore,
  type ExportModalTabId,
} from '../../store/useWorkspaceStore';
import {
  buildExportImageFilename,
  copyTextToClipboard,
  copyViewPngToClipboard,
  exportBatchViews,
  exportRfcHtmlDocument,
  exportRfcMarkdownBundle,
  exportViewImage,
  exportViewMermaidFile,
  formatExportTimestamp,
  resolveViewExportBaseName,
  type ExportFormat,
  type ExportOperationResult,
  type ExportScale,
  type ExportThemeChoice,
} from '../../utils/exportDownload';
import { useI18n } from '../../utils/i18n';
import { isTauriDesktopRuntime } from '../../utils/tauriBridge';

const CHECKERBOARD_DARK: React.CSSProperties = {
  backgroundImage:
    'linear-gradient(45deg, rgba(148,163,184,0.12) 25%, transparent 25%), linear-gradient(-45deg, rgba(148,163,184,0.12) 25%, transparent 25%), linear-gradient(45deg, transparent 75%, rgba(148,163,184,0.12) 75%), linear-gradient(-45deg, transparent 75%, rgba(148,163,184,0.12) 75%)',
  backgroundSize: '16px 16px',
  backgroundPosition: '0 0, 0 8px, 8px -8px, -8px 0px',
  backgroundColor: '#0A0F1A',
};

const CHECKERBOARD_LIGHT: React.CSSProperties = {
  backgroundImage:
    'linear-gradient(45deg, rgba(148,163,184,0.22) 25%, transparent 25%), linear-gradient(-45deg, rgba(148,163,184,0.22) 25%, transparent 25%), linear-gradient(45deg, transparent 75%, rgba(148,163,184,0.22) 75%), linear-gradient(-45deg, transparent 75%, rgba(148,163,184,0.22) 75%)',
  backgroundSize: '16px 16px',
  backgroundPosition: '0 0, 0 8px, 8px -8px, -8px 0px',
  backgroundColor: '#F1F5F9',
};

function OptionSwitch({
  checked,
  disabled,
  label,
  hint,
  onChange,
  isDark,
}: {
  checked: boolean;
  disabled?: boolean;
  label: string;
  hint?: string;
  onChange: (next: boolean) => void;
  isDark: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`flex w-full items-center justify-between gap-2.5 rounded-lg border px-2.5 py-2 text-left transition disabled:cursor-not-allowed disabled:opacity-45 ${
        isDark
          ? 'border-white/10 bg-[#090E18]/80 hover:border-white/20'
          : 'border-slate-200 bg-white hover:border-slate-300'
      }`}
    >
      <div className="min-w-0">
        <div className="text-[11.5px] font-medium leading-tight">{label}</div>
        {hint !== undefined && (
          <div className={`mt-0.5 text-[10px] ${isDark ? 'text-slate-400' : 'text-slate-500'}`}>
            {hint}
          </div>
        )}
      </div>
      <span
        className={`relative inline-flex h-4 w-7 shrink-0 items-center rounded-full transition-colors ${
          checked ? 'bg-sky-500' : isDark ? 'bg-slate-700' : 'bg-slate-300'
        }`}
      >
        <span
          className={`inline-block h-3 w-3 transform rounded-full bg-white shadow transition-transform ${
            checked ? 'translate-x-3.5' : 'translate-x-0.5'
          }`}
        />
      </span>
    </button>
  );
}

export function ExportModal() {
  const workspace = useWorkspaceStore((s) => s.workspace);
  const activeViewId = useWorkspaceStore((s) => s.activeViewId);
  const theme = useWorkspaceStore((s) => s.theme);
  const styleMode = useWorkspaceStore((s) => s.styleMode);
  const routerOptions = useWorkspaceStore((s) => s.routerOptions);
  const enabledChannels = useWorkspaceStore((s) => s.enabledChannels);
  const consolidateEdgesOverride = useWorkspaceStore((s) => s.consolidateEdgesOverride);
  const activeFlowId = useWorkspaceStore((s) => s.activeFlowId);
  const activeFlowStepOrder = useWorkspaceStore((s) => s.activeFlowStepOrder);
  const sequencePreviewMode = useWorkspaceStore((s) => s.sequencePreviewMode);
  const sequenceShowDomainLanes = useWorkspaceStore((s) => s.sequenceShowDomainLanes);
  const activeEnvOverlayId = useWorkspaceStore((s) => s.activeEnvOverlayId);
  const selectedEntityIds = useWorkspaceStore((s) => s.selectedEntityIds);
  const freehandStrokesRaw = useWorkspaceStore(
    (s) => s.freehandStrokesByView[s.activeViewId],
  );
  const freehandStrokes = useMemo(() => freehandStrokesRaw ?? [], [freehandStrokesRaw]);

  const activeTab = useWorkspaceStore((s) => s.exportModalTab);
  const setActiveTab = useWorkspaceStore((s) => s.setExportModalTab);
  const closeExportModal = useWorkspaceStore((s) => s.closeExportModal);
  const showExportToast = useWorkspaceStore((s) => s.showExportToast);
  const { tr } = useI18n();

  const activeView = workspace.views[activeViewId];
  const isSequenceView = activeView?.kind === 'flow';
  const isTransientSequence = !isSequenceView && sequencePreviewMode && activeFlowId !== null;
  const isSequenceContext = isSequenceView || isTransientSequence;
  const effectiveSequenceFlowId = isTransientSequence
    ? activeFlowId
    : isSequenceView
      ? (activeFlowId ?? activeView?.defaultFlowId ?? Object.keys(workspace.model.flows)[0] ?? null)
      : null;

  const selectionCount = !isSequenceContext ? selectedEntityIds.length : 0;

  // Tab 1 状态：图片与矢量
  const [format, setFormat] = useState<ExportFormat>('png');
  const [exportStyleMode, setExportStyleMode] = useState<ExportStyleMode>(styleMode);
  const [themeChoice, setThemeChoice] = useState<ExportThemeChoice>(theme);
  const [dualPreviewTheme, setDualPreviewTheme] = useState<ExportTheme>(theme);
  const [scale, setScale] = useState<ExportScale>(2);
  const [transparentBg, setTransparentBg] = useState(false);
  const [includeGrid, setIncludeGrid] = useState(false);
  const [includeFooter, setIncludeFooter] = useState(false);
  const [wysiwygFilter, setWysiwygFilter] = useState(true);
  const [includeFreehand, setIncludeFreehand] = useState(true);
  const [scope, setScope] = useState<'full' | 'selection'>('full');

  // Tab 2 状态：文档与代码
  const [docTheme, setDocTheme] = useState<ExportTheme>('light');
  const [mdMode, setMdMode] = useState<'files' | 'mermaid'>('mermaid');
  const [mermaidDir, setMermaidDir] = useState<'LR' | 'TD'>('LR');

  // Tab 3 状态：全项目批量导出
  const allViews = useMemo(
    () => Object.values(workspace.views).sort((a, b) => a.name.localeCompare(b.name)),
    [workspace.views],
  );
  const [selectedBatchViewIds, setSelectedBatchViewIds] = useState<Set<string>>(
    () => new Set(Object.keys(workspace.views)),
  );
  const [batchFormat, setBatchFormat] = useState<ExportFormat>('png');
  const [batchStyleMode, setBatchStyleMode] = useState<ExportStyleMode>(styleMode);
  const [batchThemeChoice, setBatchThemeChoice] = useState<ExportThemeChoice>(theme);
  const [batchScale, setBatchScale] = useState<ExportScale>(2);
  const [batchTransparent, setBatchTransparent] = useState(false);
  const [batchIncludeGrid, setBatchIncludeGrid] = useState(false);
  const [batchIncludeFooter, setBatchIncludeFooter] = useState(false);

  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Esc 快捷键关闭弹窗
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        closeExportModal();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [closeExportModal]);

  // 当前导出选项构建（纯所见即所得）
  const currentSvgOptions = useMemo<SvgExportOptions>(() => {
    const filterOptions: ProjectionFilterOptions = {};
    if (wysiwygFilter) {
      filterOptions.enabledChannels = enabledChannels;
      if (consolidateEdgesOverride !== null) {
        filterOptions.consolidateEdgesOverride = consolidateEdgesOverride;
      }
      if (!isSequenceContext && activeFlowId !== null) {
        filterOptions.activeFlowId = activeFlowId;
        if (activeFlowStepOrder !== null) {
          filterOptions.activeFlowStepOrder = activeFlowStepOrder;
        }
      }
    }

    const opts: SvgExportOptions = {
      routerOptions,
      background: transparentBg ? 'transparent' : 'solid',
      includeGrid: !transparentBg && includeGrid,
      includeFooter,
      styleMode: exportStyleMode,
      includeDomainLanes: wysiwygFilter ? sequenceShowDomainLanes : false,
    };

    if (wysiwygFilter) {
      opts.filterOptions = filterOptions;
      if (activeEnvOverlayId !== null) {
        opts.activeEnvOverlayId = activeEnvOverlayId;
      }
    }
    if (isTransientSequence && effectiveSequenceFlowId !== null) {
      opts.sequenceFlowId = effectiveSequenceFlowId;
    }
    if (!isSequenceContext && scope === 'selection' && selectedEntityIds.length > 0) {
      opts.selectedEntityIds = selectedEntityIds;
    }
    if (!isSequenceContext && includeFreehand && freehandStrokes.length > 0) {
      opts.freehandStrokes = freehandStrokes;
    }
    return opts;
  }, [
    activeEnvOverlayId,
    activeFlowId,
    activeFlowStepOrder,
    consolidateEdgesOverride,
    effectiveSequenceFlowId,
    enabledChannels,
    freehandStrokes,
    includeFooter,
    includeFreehand,
    includeGrid,
    isSequenceContext,
    isTransientSequence,
    routerOptions,
    scope,
    selectedEntityIds,
    sequenceShowDomainLanes,
    exportStyleMode,
    transparentBg,
    wysiwygFilter,
  ]);

  const previewTheme: ExportTheme =
    themeChoice === 'dual' ? dualPreviewTheme : themeChoice;

  const previewDoc = useMemo(() => {
    return generateStandaloneSvg(workspace, activeViewId, previewTheme, currentSvgOptions);
  }, [activeViewId, currentSvgOptions, previewTheme, workspace]);

  const previewDataUrl = useMemo(() => {
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(previewDoc.svg)}`;
  }, [previewDoc.svg]);

  const currentMermaidOptions = useMemo<MermaidExportOptions>(() => {
    const opts: MermaidExportOptions = {
      direction: mermaidDir,
    };
    if (isTransientSequence && effectiveSequenceFlowId !== null) {
      opts.sequenceFlowId = effectiveSequenceFlowId;
    }
    if (activeEnvOverlayId !== null) {
      opts.activeEnvOverlayId = activeEnvOverlayId;
    }
    if (wysiwygFilter) {
      opts.filterOptions = {
        enabledChannels,
        ...(consolidateEdgesOverride !== null
          ? { consolidateEdgesOverride }
          : {}),
      };
    }
    return opts;
  }, [
    activeEnvOverlayId,
    consolidateEdgesOverride,
    effectiveSequenceFlowId,
    enabledChannels,
    isTransientSequence,
    mermaidDir,
    wysiwygFilter,
  ]);

  const mermaidDoc = useMemo(
    () => generateViewMermaid(workspace, activeViewId, currentMermaidOptions),
    [activeViewId, currentMermaidOptions, workspace],
  );

  const exportBaseName = resolveViewExportBaseName(
    workspace,
    activeViewId,
    isTransientSequence && effectiveSequenceFlowId !== null ? effectiveSequenceFlowId : undefined,
  );
  const previewTimestamp = useMemo(() => formatExportTimestamp(), []);
  const previewFilename = buildExportImageFilename({
    baseName: exportBaseName,
    themeLabel: themeChoice === 'dual' ? '{dark,light}' : themeChoice,
    format,
    scale,
    styleMode: exportStyleMode,
    timestamp: previewTimestamp,
  });

  const reportResult = useCallback(
    (result: ExportOperationResult, closeOnSuccess = false) => {
      if (result.cancelled === true) return;
      showExportToast({
        type: result.ok ? 'ok' : 'err',
        message: result.message,
        ...(result.savedPath !== undefined ? { savedPath: result.savedPath } : {}),
      });
      if (result.ok && closeOnSuccess) {
        closeExportModal();
      }
    },
    [closeExportModal, showExportToast],
  );

  const handleCopyCurrent = async (): Promise<void> => {
    setBusyAction('copy_current');
    try {
      const res =
        format === 'png'
          ? await copyViewPngToClipboard(
              workspace,
              activeViewId,
              previewTheme,
              scale,
              currentSvgOptions,
            )
          : await copyTextToClipboard(previewDoc.svg, tr('SVG 矢量源码', 'SVG source'));
      reportResult(res);
      if (res.ok) {
        setCopiedKey('image');
        window.setTimeout(() => setCopiedKey(null), 1600);
      }
    } finally {
      setBusyAction(null);
    }
  };

  const handleExportCurrent = async (): Promise<void> => {
    setBusyAction('export_current');
    try {
      const res = await exportViewImage({
        workspace,
        viewId: activeViewId,
        format,
        themeChoice,
        scale,
        options: currentSvgOptions,
      });
      reportResult(res, true);
    } finally {
      setBusyAction(null);
    }
  };

  const handleExportHtml = async (): Promise<void> => {
    setBusyAction('export_html');
    try {
      const res = await exportRfcHtmlDocument(workspace, docTheme, routerOptions);
      reportResult(res, true);
    } finally {
      setBusyAction(null);
    }
  };

  const handleExportMarkdown = async (): Promise<void> => {
    setBusyAction('export_md');
    try {
      const res = await exportRfcMarkdownBundle(workspace, docTheme, mdMode, routerOptions);
      reportResult(res, true);
    } finally {
      setBusyAction(null);
    }
  };

  const handleCopyMarkdownMermaid = async (): Promise<void> => {
    setBusyAction('copy_md');
    try {
      const bundle = generateArchitectureRfcBundle(workspace, {
        theme: docTheme,
        svgMode: 'mermaid',
        routerOptions,
      });
      const res = await copyTextToClipboard(
        bundle.markdown,
        tr('Markdown RFC 文档', 'Markdown RFC document'),
      );
      reportResult(res);
      if (res.ok) {
        setCopiedKey('md');
        window.setTimeout(() => setCopiedKey(null), 1600);
      }
    } finally {
      setBusyAction(null);
    }
  };

  const handleCopyMermaid = async (): Promise<void> => {
    const res = await copyTextToClipboard(mermaidDoc.code, tr('Mermaid 代码', 'Mermaid code'));
    reportResult(res);
    if (res.ok) {
      setCopiedKey('mermaid');
      window.setTimeout(() => setCopiedKey(null), 1600);
    }
  };

  const handleExportMermaidFile = async (): Promise<void> => {
    setBusyAction('export_mmd');
    try {
      const res = await exportViewMermaidFile(workspace, activeViewId, currentMermaidOptions);
      reportResult(res, true);
    } finally {
      setBusyAction(null);
    }
  };

  const handleBatchExport = async (): Promise<void> => {
    const ids = Array.from(selectedBatchViewIds);
    if (ids.length === 0) return;
    setBusyAction('export_batch');
    try {
      const res = await exportBatchViews({
        workspace,
        viewIds: ids,
        format: batchFormat,
        themeChoice: batchThemeChoice,
        scale: batchScale,
        options: {
          routerOptions,
          background: batchTransparent ? 'transparent' : 'solid',
          includeGrid: !batchTransparent && batchIncludeGrid,
          includeFooter: batchIncludeFooter,
          styleMode: batchStyleMode,
          includeDomainLanes: sequenceShowDomainLanes,
          ...(activeEnvOverlayId !== null ? { activeEnvOverlayId } : {}),
        },
      });
      reportResult(res, true);
    } finally {
      setBusyAction(null);
    }
  };

  const groupedBatchViews = useMemo(() => {
    const arch = allViews.filter((v) => v.kind === 'architecture');
    const data = allViews.filter((v) => v.kind === 'er');
    const seq = allViews.filter((v) => v.kind === 'flow');
    return { arch, data, seq };
  }, [allViews]);

  const batchOutputCount =
    selectedBatchViewIds.size * (batchThemeChoice === 'dual' ? 2 : 1);

  const isDark = theme === 'dark';
  const modalSurface = isDark
    ? 'bg-[#0F1623] border-[#1F2937] text-slate-100 shadow-2xl shadow-black/70'
    : 'bg-white border-slate-200 text-slate-800 shadow-2xl shadow-slate-900/15';
  const cardSurface = isDark
    ? 'bg-[#141D2E]/80 border-white/10'
    : 'bg-slate-50/80 border-slate-200/80';
  const dividerClass = isDark ? 'border-white/10' : 'border-slate-200/80';
  const mutedText = isDark ? 'text-slate-400' : 'text-slate-500';
  const segWrap = isDark
    ? 'bg-[#090E18] border-white/10'
    : 'bg-slate-100 border-slate-200';
  const segActive = isDark
    ? 'bg-sky-500/20 text-sky-300 border-sky-500/40 font-semibold'
    : 'bg-white text-sky-700 border-sky-300 shadow-sm font-semibold';
  const segIdle = isDark
    ? 'border-transparent text-slate-400 hover:text-slate-200'
    : 'border-transparent text-slate-600 hover:text-slate-900';

  const tabs: Array<{ id: ExportModalTabId; label: string; icon: React.ReactNode }> = [
    { id: 'image', label: tr('图片与矢量', 'Image & Vector'), icon: <ImageIcon className="h-3.5 w-3.5" /> },
    { id: 'doc', label: tr('文档与 Mermaid', 'Docs & Mermaid'), icon: <FileText className="h-3.5 w-3.5" /> },
    {
      id: 'batch',
      label: tr(`批量切图 (${allViews.length})`, `Batch Export (${allViews.length})`),
      icon: <FolderDown className="h-3.5 w-3.5" />,
    },
  ];

  const isDesktop = isTauriDesktopRuntime();
  const displayWidthPx =
    format === 'png' ? Math.round(previewDoc.width * scale) : previewDoc.width;
  const displayHeightPx =
    format === 'png' ? Math.round(previewDoc.height * scale) : previewDoc.height;

  return (
    <div
      data-testid="export-modal-backdrop"
      onClick={closeExportModal}
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm"
    >
      <div
        data-testid="export-modal"
        onClick={(e) => e.stopPropagation()}
        className={`flex h-[min(680px,88vh)] w-[min(960px,94vw)] flex-col overflow-hidden rounded-2xl border ${modalSurface}`}
      >
        {/* 顶栏：标题 + 三页签 + 关闭（单行不换行，关闭按钮恒定贴右） */}
        <div className={`flex items-center justify-between gap-3 border-b px-5 py-3 ${dividerClass}`}>
          <div className="flex min-w-0 flex-1 items-center gap-2.5">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-sky-500/15 text-sky-400">
              <Download className="h-4 w-4" />
            </span>
            <div className="min-w-0">
              <h2 className="truncate text-[14px] font-semibold leading-tight">
                {tr('导出工作台', 'Export Workbench')}
              </h2>
              <p className={`mt-0.5 truncate font-mono text-[10.5px] ${mutedText}`}>
                {workspace.config.name} · {exportBaseName}
              </p>
            </div>
          </div>

          <div
            className={`inline-flex shrink-0 items-center gap-1 rounded-xl border p-1 ${segWrap}`}
            role="tablist"
          >
            {tabs.map((tab) => {
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  data-testid={`export-tab-${tab.id}`}
                  onClick={() => setActiveTab(tab.id)}
                  className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border px-2.5 py-1 text-[11.5px] transition ${
                    active ? segActive : segIdle
                  }`}
                >
                  {tab.icon}
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </div>

          <button
            type="button"
            onClick={closeExportModal}
            className="shrink-0 rounded-lg p-1.5 opacity-60 transition hover:bg-slate-500/15 hover:opacity-100"
            title={tr('关闭 (Esc)', 'Close (Esc)')}
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* === Tab 1: 图片与矢量 === */}
        {activeTab === 'image' && (
          <div className="flex min-h-0 flex-1 flex-col md:flex-row">
            {/* 左侧实时预览画框 */}
            <div className="flex min-h-0 flex-1 flex-col p-4">
              <div className="mb-2 flex items-center justify-between gap-2 text-[11px]">
                <div className="flex items-center gap-2">
                  <span className={`font-medium ${mutedText}`}>
                    {tr('实时导出预览', 'Live Export Preview')}
                  </span>
                  <span className="rounded-md bg-sky-500/15 px-1.5 py-0.5 font-mono text-[10px] text-sky-400">
                    {displayWidthPx} × {displayHeightPx} px
                    {format === 'png' ? ` @${scale}x` : tr(' (矢量)', ' (Vector)')}
                  </span>
                </div>
                {themeChoice === 'dual' && (
                  <div className={`inline-flex items-center gap-1 rounded-lg border p-0.5 text-[10.5px] ${segWrap}`}>
                    <button
                      type="button"
                      onClick={() => setDualPreviewTheme('dark')}
                      className={`rounded-md border px-2 py-0.5 transition ${
                        dualPreviewTheme === 'dark' ? segActive : segIdle
                      }`}
                    >
                      {tr('预览暗色', 'Dark')}
                    </button>
                    <button
                      type="button"
                      onClick={() => setDualPreviewTheme('light')}
                      className={`rounded-md border px-2 py-0.5 transition ${
                        dualPreviewTheme === 'light' ? segActive : segIdle
                      }`}
                    >
                      {tr('预览亮色', 'Light')}
                    </button>
                  </div>
                )}
              </div>

              <div
                data-testid="export-live-preview"
                style={
                  transparentBg
                    ? isDark
                      ? CHECKERBOARD_DARK
                      : CHECKERBOARD_LIGHT
                    : undefined
                }
                className={`relative flex min-h-0 flex-1 items-center justify-center overflow-hidden rounded-xl border p-4 ${dividerClass} ${
                  transparentBg
                    ? ''
                    : previewTheme === 'dark'
                      ? 'bg-[#090D16]'
                      : 'bg-slate-100'
                }`}
              >
                <img
                  src={previewDataUrl}
                  alt={exportBaseName}
                  className="max-h-full max-w-full rounded-lg object-contain shadow-lg"
                />
              </div>

              <div className={`mt-2 flex items-center justify-between gap-2 font-mono text-[10.5px] ${mutedText}`}>
                <span className="truncate" title={previewFilename}>
                  {tr('文件名：', 'Filename: ')}
                  {previewFilename}
                </span>
                <span className="shrink-0">
                  {isDesktop
                    ? themeChoice === 'dual'
                      ? tr('桌面端原生目录导出', 'Desktop folder export')
                      : tr('桌面端原生另存为', 'Desktop Save As')
                    : tr('浏览器下载', 'Browser download')}
                </span>
              </div>
            </div>

            {/* 右侧导出参数栏 */}
            <div className={`flex w-full shrink-0 flex-col border-t md:w-[320px] md:border-l md:border-t-0 ${dividerClass}`}>
              <div className="scroll-stable flex-1 space-y-4 overflow-y-auto py-4 pl-4 pr-2 text-xs">
                {/* 格式 */}
                <div>
                  <div className={`mb-1.5 text-[11px] font-medium ${mutedText}`}>
                    {tr('导出格式', 'Format')}
                  </div>
                  <div className={`grid grid-cols-2 gap-1 rounded-xl border p-1 ${segWrap}`}>
                    {(
                      [
                        { id: 'png', label: tr('PNG 高清图', 'PNG Image') },
                        { id: 'svg', label: tr('SVG 矢量图', 'SVG Vector') },
                      ] as const
                    ).map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        data-testid={`export-format-${item.id}`}
                        onClick={() => setFormat(item.id)}
                        className={`rounded-lg border py-1.5 text-[11.5px] transition ${
                          format === item.id ? segActive : segIdle
                        }`}
                      >
                        {item.label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* 主题 */}
                <div>
                  <div className={`mb-1.5 text-[11px] font-medium ${mutedText}`}>
                    {tr('配色主题', 'Color Theme')}
                  </div>
                  <div className={`grid grid-cols-3 gap-1 rounded-xl border p-1 ${segWrap}`}>
                    {(
                      [
                        { id: 'dark', label: tr('暗色', 'Dark') },
                        { id: 'light', label: tr('亮色', 'Light') },
                        { id: 'dual', label: tr('暗+亮双份', 'Dark + Light') },
                      ] as const
                    ).map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        data-testid={`export-theme-${item.id}`}
                        onClick={() => setThemeChoice(item.id)}
                        className={`rounded-lg border py-1.5 text-[11px] transition ${
                          themeChoice === item.id ? segActive : segIdle
                        }`}
                      >
                        {item.label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* 绘制风格 */}
                <div>
                  <div className={`mb-1.5 text-[11px] font-medium ${mutedText}`}>
                    {tr('绘制风格', 'Render Style')}
                  </div>
                  <div className={`grid grid-cols-2 gap-1 rounded-xl border p-1 ${segWrap}`}>
                    {(
                      [
                        { id: 'engineering', label: tr('精密工程风', 'Engineering') },
                        { id: 'sketch', label: tr('手绘草图风', 'Sketch') },
                      ] as const
                    ).map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        data-testid={`export-style-${item.id}`}
                        onClick={() => setExportStyleMode(item.id)}
                        className={`rounded-lg border py-1.5 text-[11.5px] transition ${
                          exportStyleMode === item.id ? segActive : segIdle
                        }`}
                      >
                        {item.label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* 分辨率倍率（PNG 模式） */}
                {format === 'png' && (
                  <div>
                    <div className={`mb-1.5 text-[11px] font-medium ${mutedText}`}>
                      {tr('清晰度倍率', 'Resolution Scale')}
                    </div>
                    <div className={`grid grid-cols-3 gap-1 rounded-xl border p-1 font-mono ${segWrap}`}>
                      {([1, 2, 3] as const).map((s) => (
                        <button
                          key={s}
                          type="button"
                          data-testid={`export-scale-${s}x`}
                          onClick={() => setScale(s)}
                          className={`rounded-lg border py-1.5 text-[11.5px] transition ${
                            scale === s ? segActive : segIdle
                          }`}
                        >
                          {s}x
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {/* 选区范围（架构/数据视图且存在选中节点时） */}
                {selectionCount > 0 && (
                  <div>
                    <div className={`mb-1.5 text-[11px] font-medium ${mutedText}`}>
                      {tr('导出范围', 'Export Scope')}
                    </div>
                    <div className={`grid grid-cols-2 gap-1 rounded-xl border p-1 ${segWrap}`}>
                      <button
                        type="button"
                        onClick={() => setScope('full')}
                        className={`rounded-lg border py-1.5 text-[11.5px] transition ${
                          scope === 'full' ? segActive : segIdle
                        }`}
                      >
                        {tr('完整视图', 'Full View')}
                      </button>
                      <button
                        type="button"
                        data-testid="export-scope-selection"
                        onClick={() => setScope('selection')}
                        className={`rounded-lg border py-1.5 text-[11.5px] transition ${
                          scope === 'selection' ? segActive : segIdle
                        }`}
                      >
                        {tr(`仅选中 (${selectionCount})`, `Selection (${selectionCount})`)}
                      </button>
                    </div>
                  </div>
                )}

                {/* 视觉与所见即所得选项 */}
                <div className="space-y-2">
                  <div className={`text-[11px] font-medium ${mutedText}`}>
                    {tr('画面选项', 'Canvas Options')}
                  </div>
                  <OptionSwitch
                    checked={transparentBg}
                    onChange={setTransparentBg}
                    label={tr('透明背景', 'Transparent Background')}
                    hint={tr(
                      '去底色与点阵，直贴 PPT / 白板无边框',
                      'Remove backdrop & grid for slides and whiteboards',
                    )}
                    isDark={isDark}
                  />
                  <OptionSwitch
                    checked={!transparentBg && includeGrid}
                    disabled={transparentBg}
                    onChange={setIncludeGrid}
                    label={tr('显示背景点阵网格', 'Include Dot Grid')}
                    isDark={isDark}
                  />
                  <OptionSwitch
                    checked={includeFooter}
                    onChange={setIncludeFooter}
                    label={tr('显示右下角标信息', 'Include Footer Stamp')}
                    hint={tr(
                      '展示项目名、视图名与主题标识',
                      'Show project name, view name & theme badge',
                    )}
                    isDark={isDark}
                  />
                  <OptionSwitch
                    checked={wysiwygFilter}
                    onChange={setWysiwygFilter}
                    label={tr('保持画布筛选与样式', 'Match Canvas Filters & Style')}
                    hint={tr(
                      '同步通道过滤、Flow 高亮、环境覆写、手绘风与泳道',
                      'Sync channel filters, flow lens, env overlay, sketch mode & lanes',
                    )}
                    isDark={isDark}
                  />
                  {!isSequenceContext && freehandStrokes.length > 0 && (
                    <OptionSwitch
                      checked={includeFreehand}
                      onChange={setIncludeFreehand}
                      label={tr(
                        `包含自由落绘批注 (${freehandStrokes.length} 笔)`,
                        `Include Freehand Ink (${freehandStrokes.length} strokes)`,
                      )}
                      isDark={isDark}
                    />
                  )}
                </div>
              </div>

              {/* 底部固定操作条 */}
              <div className={`flex items-center gap-2 border-t px-4 py-3 ${dividerClass}`}>
                <button
                  type="button"
                  data-testid="export-copy-image-btn"
                  disabled={busyAction !== null}
                  onClick={() => void handleCopyCurrent()}
                  className={`inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl border px-3 py-2 text-[12px] font-medium transition disabled:opacity-50 ${
                    isDark
                      ? 'border-white/15 bg-white/5 text-slate-200 hover:bg-white/10'
                      : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  {copiedKey === 'image' ? (
                    <>
                      <Check className="h-3.5 w-3.5 text-emerald-400" />
                      <span>{tr('已复制', 'Copied')}</span>
                    </>
                  ) : (
                    <>
                      <Copy className="h-3.5 w-3.5" />
                      <span>{format === 'png' ? tr('复制 PNG', 'Copy PNG') : tr('复制 SVG', 'Copy SVG')}</span>
                    </>
                  )}
                </button>
                <button
                  type="button"
                  data-testid="export-save-image-btn"
                  disabled={busyAction !== null}
                  onClick={() => void handleExportCurrent()}
                  className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-sky-500 px-3 py-2 text-[12px] font-semibold text-slate-950 transition hover:bg-sky-400 disabled:opacity-50"
                >
                  {busyAction === 'export_current' ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Download className="h-3.5 w-3.5" />
                  )}
                  <span>
                    {themeChoice === 'dual' ? tr('导出双份…', 'Export Dual…') : tr('导出保存…', 'Export…')}
                  </span>
                </button>
              </div>
            </div>
          </div>
        )}

        {/* === Tab 2: 文档与 Mermaid === */}
        {activeTab === 'doc' && (
          <div className="flex min-h-0 flex-1 flex-col md:flex-row">
            {/* 左侧：全项目架构文档包 */}
            <div className={`scroll-stable flex-1 space-y-3.5 overflow-y-auto py-4 pl-5 pr-3 text-xs md:border-r ${dividerClass}`}>
              <div className="flex items-center justify-between">
                <span className="text-[12.5px] font-semibold">
                  {tr('全项目架构评审文档', 'Project Architecture Review Docs')}
                </span>
                <div className={`inline-flex items-center gap-1 rounded-lg border p-0.5 text-[10.5px] ${segWrap}`}>
                  <button
                    type="button"
                    onClick={() => setDocTheme('light')}
                    className={`rounded-md border px-2 py-0.5 transition ${
                      docTheme === 'light' ? segActive : segIdle
                    }`}
                  >
                    {tr('亮色（适合打印）', 'Light (Print)')}
                  </button>
                  <button
                    type="button"
                    onClick={() => setDocTheme('dark')}
                    className={`rounded-md border px-2 py-0.5 transition ${
                      docTheme === 'dark' ? segActive : segIdle
                    }`}
                  >
                    {tr('暗色', 'Dark')}
                  </button>
                </div>
              </div>

              {/* 交互式 HTML 评审报告 */}
              <div className={`space-y-2.5 rounded-xl border p-3.5 ${cardSurface}`}>
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-1.5 text-[12.5px] font-semibold">
                      <Sparkles className="h-3.5 w-3.5 text-violet-400" />
                      <span>{tr('交互式架构评审报告 (HTML)', 'Interactive Architecture Report (HTML)')}</span>
                    </div>
                    <p className={`mt-1 text-[11px] leading-relaxed ${mutedText}`}>
                      {tr(
                        '单文件自包含全套 L1/L2/L3 架构图、数据模型、时序图、接口契约与 ADR 台账，发给同事双击即看，亦支持浏览器打印为 PDF。',
                        'Self-contained HTML bundle with L1/L2/L3 diagrams, ER schemas, sequences, contracts & ADRs. Open in any browser or print to PDF.',
                      )}
                    </p>
                  </div>
                </div>
                <div className="flex justify-end">
                  <button
                    type="button"
                    data-testid="export-rfc-html-btn"
                    disabled={busyAction !== null}
                    onClick={() => void handleExportHtml()}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-violet-500/40 bg-violet-500/15 px-3 py-1.5 text-[11.5px] font-medium text-violet-300 transition hover:bg-violet-500/25 disabled:opacity-50"
                  >
                    <Download className="h-3.5 w-3.5" />
                    <span>{tr('导出评审 HTML…', 'Export HTML Report…')}</span>
                  </button>
                </div>
              </div>

              {/* Markdown RFC 文档 */}
              <div className={`space-y-3 rounded-xl border p-3.5 ${cardSurface}`}>
                <div>
                  <div className="flex items-center gap-1.5 text-[12.5px] font-semibold">
                    <FileText className="h-3.5 w-3.5 text-amber-400" />
                    <span>{tr('Markdown RFC 文档', 'Markdown RFC Document')}</span>
                  </div>
                  <p className={`mt-1 text-[11px] leading-relaxed ${mutedText}`}>
                    {tr(
                      '告别 data-URI 裂图问题：按使用场景选择内嵌 Mermaid 单文件，或含 `assets/*.svg` 的 Git 仓库文档包。',
                      'Zero broken data-URI images: export a single Mermaid-embedded Markdown file or a Git-ready folder bundle with `assets/*.svg`.',
                    )}
                  </p>
                </div>

                <div className={`grid grid-cols-2 gap-1 rounded-xl border p-1 ${segWrap}`}>
                  <button
                    type="button"
                    data-testid="export-md-mode-mermaid"
                    onClick={() => setMdMode('mermaid')}
                    className={`rounded-lg border px-2 py-1.5 text-[11px] transition ${
                      mdMode === 'mermaid' ? segActive : segIdle
                    }`}
                  >
                    {tr('单文件 (内嵌 Mermaid)', 'Single File (Mermaid)')}
                  </button>
                  <button
                    type="button"
                    data-testid="export-md-mode-files"
                    onClick={() => setMdMode('files')}
                    className={`rounded-lg border px-2 py-1.5 text-[11px] transition ${
                      mdMode === 'files' ? segActive : segIdle
                    }`}
                  >
                    {tr('目录包 (MD + SVG)', 'Folder Bundle (MD + SVG)')}
                  </button>
                </div>

                <div className={`text-[10.5px] ${mutedText}`}>
                  {mdMode === 'mermaid'
                    ? tr(
                        '推荐贴入 GitHub PR、飞书文档、Notion、语雀：单文件自带全部架构 / ER / 时序 Mermaid 代码块。',
                        'Best for GitHub PRs, Notion, and wikis: single file containing Mermaid blocks for all architecture, ER, and sequence views.',
                      )
                    : tr(
                        '推荐归档至代码仓库：输出 ARCHITECTURE.md 与 assets/*.svg 矢量资源目录。',
                        'Best for Git repositories: outputs ARCHITECTURE.md alongside an assets/*.svg vector directory.',
                      )}
                </div>

                <div className="flex items-center justify-end gap-2">
                  {mdMode === 'mermaid' && (
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      onClick={() => void handleCopyMarkdownMermaid()}
                      className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-[11.5px] font-medium transition ${
                        isDark
                          ? 'border-white/15 bg-white/5 text-slate-200 hover:bg-white/10'
                          : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      {copiedKey === 'md' ? (
                        <Check className="h-3.5 w-3.5 text-emerald-400" />
                      ) : (
                        <Copy className="h-3.5 w-3.5" />
                      )}
                      <span>
                        {copiedKey === 'md' ? tr('已复制', 'Copied') : tr('复制 Markdown', 'Copy Markdown')}
                      </span>
                    </button>
                  )}
                  <button
                    type="button"
                    data-testid="export-rfc-md-btn"
                    disabled={busyAction !== null}
                    onClick={() => void handleExportMarkdown()}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/15 px-3 py-1.5 text-[11.5px] font-medium text-amber-300 transition hover:bg-amber-500/25 disabled:opacity-50"
                  >
                    <Download className="h-3.5 w-3.5" />
                    <span>
                      {mdMode === 'files'
                        ? tr('导出文档目录…', 'Export Folder…')
                        : tr('导出 .md 文件…', 'Export .md File…')}
                    </span>
                  </button>
                </div>
              </div>
            </div>

            {/* 右侧：当前视图 Mermaid 实时代码预览 */}
            <div className="flex min-h-0 flex-1 flex-col p-4">
              <div className="mb-2 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Code2 className="h-4 w-4 text-emerald-400" />
                  <span className="text-[12.5px] font-semibold">
                    {tr('当前视图 Mermaid 源码', 'Current View Mermaid Source')}
                  </span>
                  <span className="rounded-md bg-emerald-500/15 px-1.5 py-0.5 font-mono text-[10px] text-emerald-400">
                    {mermaidDoc.diagramType}
                  </span>
                </div>
                {mermaidDoc.diagramType === 'flowchart' && (
                  <div className={`inline-flex items-center gap-1 rounded-lg border p-0.5 font-mono text-[10.5px] ${segWrap}`}>
                    <button
                      type="button"
                      onClick={() => setMermaidDir('LR')}
                      className={`rounded-md border px-2 py-0.5 transition ${
                        mermaidDir === 'LR' ? segActive : segIdle
                      }`}
                    >
                      LR
                    </button>
                    <button
                      type="button"
                      onClick={() => setMermaidDir('TD')}
                      className={`rounded-md border px-2 py-0.5 transition ${
                        mermaidDir === 'TD' ? segActive : segIdle
                      }`}
                    >
                      TD
                    </button>
                  </div>
                )}
              </div>

              <pre
                data-testid="export-mermaid-preview"
                className={`scroll-stable min-h-0 flex-1 overflow-auto rounded-xl border py-3 pl-3.5 pr-1.5 font-mono text-[11px] leading-relaxed ${
                  isDark
                    ? 'border-white/10 bg-[#090E18] text-slate-200'
                    : 'border-slate-200 bg-slate-50 text-slate-800'
                }`}
              >
                {mermaidDoc.code}
              </pre>

              <div className="mt-3 flex items-center justify-end gap-2">
                <button
                  type="button"
                  data-testid="export-copy-mermaid-btn"
                  onClick={() => void handleCopyMermaid()}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-500 px-3.5 py-2 text-[12px] font-semibold text-slate-950 transition hover:bg-emerald-400"
                >
                  {copiedKey === 'mermaid' ? (
                    <>
                      <Check className="h-3.5 w-3.5" />
                      <span>{tr('已复制代码', 'Copied')}</span>
                    </>
                  ) : (
                    <>
                      <Copy className="h-3.5 w-3.5" />
                      <span>{tr('复制 Mermaid', 'Copy Mermaid')}</span>
                    </>
                  )}
                </button>
                <button
                  type="button"
                  data-testid="export-save-mermaid-btn"
                  disabled={busyAction !== null}
                  onClick={() => void handleExportMermaidFile()}
                  className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-2 text-[12px] font-medium transition ${
                    isDark
                      ? 'border-white/15 bg-white/5 text-slate-200 hover:bg-white/10'
                      : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  <FileCode2 className="h-3.5 w-3.5" />
                  <span>{tr('保存 .mmd…', 'Save .mmd…')}</span>
                </button>
              </div>
            </div>
          </div>
        )}

        {/* === Tab 3: 全项目批量切图 === */}
        {activeTab === 'batch' && (
          <div className="flex min-h-0 flex-1 flex-col md:flex-row">
            {/* 左侧：视图勾选清单 */}
            <div className="flex min-h-0 flex-1 flex-col p-4">
              <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-[12px] font-semibold">
                  <Layers className="h-3.5 w-3.5 text-sky-400" />
                  <span>{tr('选择要导出的视图', 'Select Views to Export')}</span>
                  <span className={`font-mono text-[11px] font-normal ${mutedText}`}>
                    {tr(
                      `已选 ${selectedBatchViewIds.size} / ${allViews.length}`,
                      `Selected ${selectedBatchViewIds.size} / ${allViews.length}`,
                    )}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-1 text-[10.5px]">
                  <button
                    type="button"
                    onClick={() => setSelectedBatchViewIds(new Set(allViews.map((v) => v.id)))}
                    className={`rounded-md border px-2 py-0.5 transition ${dividerClass} hover:bg-sky-500/15 hover:text-sky-400`}
                  >
                    {tr('全选', 'All')}
                  </button>
                  <button
                    type="button"
                    onClick={() => setSelectedBatchViewIds(new Set())}
                    className={`rounded-md border px-2 py-0.5 transition ${dividerClass} hover:bg-slate-500/15`}
                  >
                    {tr('清空', 'None')}
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setSelectedBatchViewIds(new Set(groupedBatchViews.arch.map((v) => v.id)))
                    }
                    className={`rounded-md border px-2 py-0.5 transition ${dividerClass} hover:bg-sky-500/15 hover:text-sky-400`}
                  >
                    {tr('仅架构', 'Arch')}
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setSelectedBatchViewIds(new Set(groupedBatchViews.data.map((v) => v.id)))
                    }
                    className={`rounded-md border px-2 py-0.5 transition ${dividerClass} hover:bg-amber-500/15 hover:text-amber-400`}
                  >
                    {tr('仅数据', 'Data')}
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setSelectedBatchViewIds(new Set(groupedBatchViews.seq.map((v) => v.id)))
                    }
                    className={`rounded-md border px-2 py-0.5 transition ${dividerClass} hover:bg-teal-500/15 hover:text-teal-400`}
                  >
                    {tr('仅时序', 'Seq')}
                  </button>
                </div>
              </div>

              <div className={`scroll-stable min-h-0 flex-1 space-y-3 overflow-y-auto rounded-xl border py-3 pl-3 pr-1 ${cardSurface}`}>
                {(
                  [
                    { key: 'arch', label: tr('架构视图', 'Architecture Views'), items: groupedBatchViews.arch, badgeCls: 'bg-sky-500/15 text-sky-400' },
                    { key: 'data', label: tr('数据模型视图', 'Data Model Views'), items: groupedBatchViews.data, badgeCls: 'bg-amber-500/15 text-amber-400' },
                    { key: 'seq', label: tr('时序视图', 'Sequence Views'), items: groupedBatchViews.seq, badgeCls: 'bg-teal-500/15 text-teal-400' },
                  ] as const
                ).map((group) =>
                  group.items.length === 0 ? null : (
                    <div key={group.key} className="space-y-1">
                      <div className={`px-1 font-mono text-[10px] uppercase tracking-wider ${mutedText}`}>
                        {group.label} ({group.items.length})
                      </div>
                      {group.items.map((view) => {
                        const checked = selectedBatchViewIds.has(view.id);
                        const subBadge =
                          view.kind === 'er'
                            ? resolveDataModelKind(workspace.model, view).toUpperCase()
                            : view.kind === 'flow'
                              ? 'SEQ'
                              : view.rootEntityId === undefined
                                ? 'L1'
                                : 'L2/L3';
                        return (
                          <label
                            key={view.id}
                            className={`flex cursor-pointer items-center justify-between gap-2 rounded-lg border px-2.5 py-2 transition ${
                              checked
                                ? isDark
                                  ? 'border-sky-500/40 bg-sky-500/10'
                                  : 'border-sky-400 bg-sky-50/70'
                                : `${dividerClass} hover:bg-slate-500/10`
                            }`}
                          >
                            <div className="flex min-w-0 items-center gap-2">
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={() => {
                                  setSelectedBatchViewIds((prev) => {
                                    const next = new Set(prev);
                                    if (next.has(view.id)) next.delete(view.id);
                                    else next.add(view.id);
                                    return next;
                                  });
                                }}
                                className="h-3.5 w-3.5 rounded accent-sky-500"
                              />
                              <span className="truncate text-[12px] font-medium">{view.name}</span>
                            </div>
                            <span
                              className={`shrink-0 rounded px-1.5 py-0.5 font-mono text-[9.5px] font-semibold ${group.badgeCls}`}
                            >
                              {subBadge}
                            </span>
                          </label>
                        );
                      })}
                    </div>
                  ),
                )}
              </div>
            </div>

            {/* 右侧：批量导出配置 */}
            <div className={`flex w-full shrink-0 flex-col border-t md:w-[320px] md:border-l md:border-t-0 ${dividerClass}`}>
              <div className="scroll-stable flex-1 space-y-4 overflow-y-auto py-4 pl-4 pr-2 text-xs">
                <div>
                  <div className={`mb-1.5 text-[11px] font-medium ${mutedText}`}>
                    {tr('统一格式', 'Format')}
                  </div>
                  <div className={`grid grid-cols-2 gap-1 rounded-xl border p-1 ${segWrap}`}>
                    {(
                      [
                        { id: 'png', label: tr('PNG 高清图', 'PNG Image') },
                        { id: 'svg', label: tr('SVG 矢量图', 'SVG Vector') },
                      ] as const
                    ).map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => setBatchFormat(item.id)}
                        className={`rounded-lg border py-1.5 text-[11.5px] transition ${
                          batchFormat === item.id ? segActive : segIdle
                        }`}
                      >
                        {item.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <div className={`mb-1.5 text-[11px] font-medium ${mutedText}`}>
                    {tr('统一配色主题', 'Color Theme')}
                  </div>
                  <div className={`grid grid-cols-3 gap-1 rounded-xl border p-1 ${segWrap}`}>
                    {(
                      [
                        { id: 'dark', label: tr('暗色', 'Dark') },
                        { id: 'light', label: tr('亮色', 'Light') },
                        { id: 'dual', label: tr('暗+亮双份', 'Dark + Light') },
                      ] as const
                    ).map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => setBatchThemeChoice(item.id)}
                        className={`rounded-lg border py-1.5 text-[11px] transition ${
                          batchThemeChoice === item.id ? segActive : segIdle
                        }`}
                      >
                        {item.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <div className={`mb-1.5 text-[11px] font-medium ${mutedText}`}>
                    {tr('统一绘制风格', 'Render Style')}
                  </div>
                  <div className={`grid grid-cols-2 gap-1 rounded-xl border p-1 ${segWrap}`}>
                    {(
                      [
                        { id: 'engineering', label: tr('精密工程风', 'Engineering') },
                        { id: 'sketch', label: tr('手绘草图风', 'Sketch') },
                      ] as const
                    ).map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => setBatchStyleMode(item.id)}
                        className={`rounded-lg border py-1.5 text-[11.5px] transition ${
                          batchStyleMode === item.id ? segActive : segIdle
                        }`}
                      >
                        {item.label}
                      </button>
                    ))}
                  </div>
                </div>

                {batchFormat === 'png' && (
                  <div>
                    <div className={`mb-1.5 text-[11px] font-medium ${mutedText}`}>
                      {tr('清晰度倍率', 'Resolution Scale')}
                    </div>
                    <div className={`grid grid-cols-3 gap-1 rounded-xl border p-1 font-mono ${segWrap}`}>
                      {([1, 2, 3] as const).map((s) => (
                        <button
                          key={s}
                          type="button"
                          onClick={() => setBatchScale(s)}
                          className={`rounded-lg border py-1.5 text-[11.5px] transition ${
                            batchScale === s ? segActive : segIdle
                          }`}
                        >
                          {s}x
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                <div className="space-y-2">
                  <div className={`text-[11px] font-medium ${mutedText}`}>
                    {tr('画面选项', 'Canvas Options')}
                  </div>
                  <OptionSwitch
                    checked={batchTransparent}
                    onChange={setBatchTransparent}
                    label={tr('透明背景', 'Transparent Background')}
                    isDark={isDark}
                  />
                  <OptionSwitch
                    checked={!batchTransparent && batchIncludeGrid}
                    disabled={batchTransparent}
                    onChange={setBatchIncludeGrid}
                    label={tr('显示背景点阵网格', 'Include Dot Grid')}
                    isDark={isDark}
                  />
                  <OptionSwitch
                    checked={batchIncludeFooter}
                    onChange={setBatchIncludeFooter}
                    label={tr('显示右下角标信息', 'Include Footer Stamp')}
                    isDark={isDark}
                  />
                </div>
              </div>

              <div className={`space-y-2 border-t px-4 py-3 ${dividerClass}`}>
                <div className={`flex items-center justify-between font-mono text-[11px] ${mutedText}`}>
                  <span>{tr('预计生成文件', 'Files to generate')}</span>
                  <span className="font-semibold text-sky-400">
                    {tr(
                      `${batchOutputCount} 个`,
                      `${batchOutputCount} file${batchOutputCount === 1 ? '' : 's'}`,
                    )}
                  </span>
                </div>
                <button
                  type="button"
                  data-testid="export-batch-run-btn"
                  disabled={busyAction !== null || selectedBatchViewIds.size === 0}
                  onClick={() => void handleBatchExport()}
                  className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl bg-sky-500 px-3 py-2 text-[12px] font-semibold text-slate-950 transition hover:bg-sky-400 disabled:opacity-45"
                >
                  {busyAction === 'export_batch' ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <FolderDown className="h-3.5 w-3.5" />
                  )}
                  <span>
                    {isDesktop
                      ? tr('选择目录并批量导出…', 'Choose Folder & Export…')
                      : tr('开始批量导出…', 'Start Batch Export…')}
                  </span>
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
