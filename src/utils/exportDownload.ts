import {
  generateViewMermaid,
  type MermaidExportOptions,
} from '../core/engine/mermaidExporter';
import {
  generateArchitectureRfcBundle,
  type RfcSvgMode,
} from '../core/engine/rfcExporter';
import {
  generateStandaloneSvg,
  sanitizeExportFilename,
  type ExportStyleMode,
  type ExportTheme,
  type SvgExportOptions,
} from '../core/engine/svgExporter';
import type { RouterOptions, WorkspaceState } from '../core/schema/types';
import {
  isTauriDesktopRuntime,
  tauriExportFilesToDir,
  tauriRevealInExplorer,
  tauriSaveFileDialog,
  type NativeExportFileEntry,
} from './tauriBridge';
import { trNow } from './localeRuntime';

export type ExportScale = 1 | 2 | 3;
export type ExportFormat = 'png' | 'svg';
export type ExportThemeChoice = 'dark' | 'light' | 'dual';

export interface ExportOperationResult {
  ok: boolean;
  cancelled?: boolean;
  savedPath?: string;
  fileCount?: number;
  message: string;
}

function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * 生成紧凑的本地导出时间戳（YYYYMMDD-HHmmss），避免浏览器重复下载出现 (1)/(2) 后缀
 */
export function formatExportTimestamp(date: Date = new Date()): string {
  const pad2 = (n: number): string => String(n).padStart(2, '0');
  const y = date.getFullYear();
  const m = pad2(date.getMonth() + 1);
  const d = pad2(date.getDate());
  const hh = pad2(date.getHours());
  const mm = pad2(date.getMinutes());
  const ss = pad2(date.getSeconds());
  return `${y}${m}${d}-${hh}${mm}${ss}`;
}

/**
 * 确定性构建单图导出文件名（自动包含主题、手绘风标识 -sketch、倍率与可选时间戳）
 */
export function buildExportImageFilename(params: {
  baseName: string;
  themeLabel: string;
  format: ExportFormat;
  scale?: ExportScale;
  styleMode?: ExportStyleMode;
  timestamp?: string;
}): string {
  const styleSuffix = params.styleMode === 'sketch' ? '-sketch' : '';
  const tsSuffix =
    params.timestamp !== undefined && params.timestamp !== '' ? `-${params.timestamp}` : '';
  if (params.format === 'svg') {
    return `${params.baseName}-${params.themeLabel}${styleSuffix}${tsSuffix}.svg`;
  }
  const scale = params.scale ?? 2;
  return `${params.baseName}-${params.themeLabel}${styleSuffix}@${scale}x${tsSuffix}.png`;
}

/**
 * 确定当前导出目标的可读文件名前缀（优先人类可读视图名/链路名，回退 ID）
 */
export function resolveViewExportBaseName(
  workspace: WorkspaceState,
  viewId: string,
  sequenceFlowId?: string,
): string {
  if (sequenceFlowId !== undefined) {
    const flow = workspace.model.flows[sequenceFlowId];
    if (flow !== undefined) {
      return sanitizeExportFilename(flow.name, sequenceFlowId);
    }
  }
  const view = workspace.views[viewId];
  if (view !== undefined) {
    return sanitizeExportFilename(view.name, view.id);
  }
  return sanitizeExportFilename(viewId, 'diagram');
}

export async function renderSvgToPngBlob(
  svg: string,
  width: number,
  height: number,
  scale: ExportScale = 2,
): Promise<Blob> {
  const svgBlob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });
  const url = URL.createObjectURL(svgBlob);

  try {
    const img = new Image();
    img.decoding = 'async';
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () =>
        reject(new Error(trNow('SVG 渲染为 PNG 位图失败', 'Failed to render SVG to PNG bitmap')));
      img.src = url;
    });

    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const ctx = canvas.getContext('2d');
    if (ctx === null) {
      throw new Error(
        trNow('当前环境无法创建 2D Canvas 上下文', 'Unable to create 2D Canvas context'),
      );
    }
    ctx.scale(scale, scale);
    ctx.drawImage(img, 0, 0, width, height);

    const pngBlob = await new Promise<Blob | null>((resolve) => {
      canvas.toBlob((blob) => resolve(blob), 'image/png');
    });
    if (pngBlob === null) {
      throw new Error(trNow('PNG 编码失败', 'PNG encoding failed'));
    }
    return pngBlob;
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function blobToByteArray(blob: Blob): Promise<number[]> {
  const buf = await blob.arrayBuffer();
  return Array.from(new Uint8Array(buf));
}

async function saveSingleTextFile(params: {
  filename: string;
  filterName: string;
  extensions: string[];
  mimeType: string;
  content: string;
}): Promise<ExportOperationResult> {
  if (isTauriDesktopRuntime()) {
    try {
      const savedPath = await tauriSaveFileDialog({
        defaultName: params.filename,
        filterName: params.filterName,
        extensions: params.extensions,
        text: params.content,
      });
      if (savedPath === null) {
        return { ok: false, cancelled: true, message: trNow('已取消导出', 'Export cancelled') };
      }
      return {
        ok: true,
        savedPath,
        fileCount: 1,
        message: trNow(`已导出至 ${params.filename}`, `Exported to ${params.filename}`),
      };
    } catch (err) {
      return {
        ok: false,
        message:
          err instanceof Error
            ? err.message
            : trNow('原生保存文件失败', 'Failed to save file natively'),
      };
    }
  }

  const blob = new Blob([params.content], { type: params.mimeType });
  triggerBlobDownload(blob, params.filename);
  return {
    ok: true,
    fileCount: 1,
    message: trNow(`已开始下载 ${params.filename}`, `Started download: ${params.filename}`),
  };
}

async function saveSingleBinaryFile(params: {
  filename: string;
  filterName: string;
  extensions: string[];
  blob: Blob;
}): Promise<ExportOperationResult> {
  if (isTauriDesktopRuntime()) {
    try {
      const bytes = await blobToByteArray(params.blob);
      const savedPath = await tauriSaveFileDialog({
        defaultName: params.filename,
        filterName: params.filterName,
        extensions: params.extensions,
        bytes,
      });
      if (savedPath === null) {
        return { ok: false, cancelled: true, message: trNow('已取消导出', 'Export cancelled') };
      }
      return {
        ok: true,
        savedPath,
        fileCount: 1,
        message: trNow(`已导出至 ${params.filename}`, `Exported to ${params.filename}`),
      };
    } catch (err) {
      return {
        ok: false,
        message:
          err instanceof Error
            ? err.message
            : trNow('原生保存图片失败', 'Failed to save image natively'),
      };
    }
  }

  triggerBlobDownload(params.blob, params.filename);
  return {
    ok: true,
    fileCount: 1,
    message: trNow(`已开始下载 ${params.filename}`, `Started download: ${params.filename}`),
  };
}

async function saveFileBundle(params: {
  defaultSubdir?: string;
  files: Array<{
    relPath: string;
    mimeType: string;
    text?: string;
    blob?: Blob;
  }>;
}): Promise<ExportOperationResult> {
  if (params.files.length === 0) {
    return { ok: false, message: trNow('没有可导出的文件', 'No files to export') };
  }

  if (isTauriDesktopRuntime()) {
    try {
      const entries: NativeExportFileEntry[] = [];
      for (const file of params.files) {
        if (file.blob !== undefined) {
          entries.push({
            relPath: file.relPath,
            bytes: await blobToByteArray(file.blob),
          });
        } else if (file.text !== undefined) {
          entries.push({
            relPath: file.relPath,
            text: file.text,
          });
        }
      }
      const savedDir = await tauriExportFilesToDir({
        ...(params.defaultSubdir !== undefined ? { defaultSubdir: params.defaultSubdir } : {}),
        files: entries,
      });
      if (savedDir === null) {
        return { ok: false, cancelled: true, message: trNow('已取消导出', 'Export cancelled') };
      }
      return {
        ok: true,
        savedPath: savedDir,
        fileCount: entries.length,
        message: trNow(
          `已导出 ${entries.length} 个文件至目标目录`,
          `Exported ${entries.length} files to target folder`,
        ),
      };
    } catch (err) {
      return {
        ok: false,
        message:
          err instanceof Error
            ? err.message
            : trNow('批量写入目录失败', 'Failed to batch-write files to directory'),
      };
    }
  }

  // Web 环境降级：按顺序触发下载
  for (let i = 0; i < params.files.length; i += 1) {
    const file = params.files[i]!;
    const flatName = file.relPath.replace(/\//g, '-');
    const blob =
      file.blob ?? new Blob([file.text ?? ''], { type: file.mimeType });
    triggerBlobDownload(blob, flatName);
    if (i < params.files.length - 1) {
      await new Promise<void>((resolve) => setTimeout(resolve, 160));
    }
  }
  return {
    ok: true,
    fileCount: params.files.length,
    message: trNow(
      `已开始下载 ${params.files.length} 个文件`,
      `Started downloading ${params.files.length} files`,
    ),
  };
}

/**
 * 复制文本至系统剪贴板（SVG 源码 / Mermaid 代码 / Markdown）
 */
export async function copyTextToClipboard(
  text: string,
  label = trNow('内容', 'content'),
): Promise<ExportOperationResult> {
  try {
    if (typeof navigator === 'undefined' || navigator.clipboard === undefined) {
      return {
        ok: false,
        message: trNow('当前环境不支持剪贴板写入', 'Clipboard write is not supported here'),
      };
    }
    await navigator.clipboard.writeText(text);
    return {
      ok: true,
      message: trNow(`已复制 ${label} 到剪贴板`, `Copied ${label} to clipboard`),
    };
  } catch (err) {
    return {
      ok: false,
      message:
        err instanceof Error
          ? trNow(`复制失败：${err.message}`, `Copy failed: ${err.message}`)
          : trNow('复制剪贴板失败', 'Failed to copy to clipboard'),
    };
  }
}

/**
 * 一键复制高清 PNG 位图至系统剪贴板（支持直接粘贴进飞书 / 钉钉 / Notion / PPT / PR）
 */
export async function copyViewPngToClipboard(
  workspace: WorkspaceState,
  viewId: string,
  theme: ExportTheme,
  scale: ExportScale = 2,
  options?: SvgExportOptions,
): Promise<ExportOperationResult> {
  try {
    if (
      typeof navigator === 'undefined' ||
      navigator.clipboard === undefined ||
      typeof navigator.clipboard.write !== 'function' ||
      typeof ClipboardItem === 'undefined'
    ) {
      return {
        ok: false,
        message: trNow(
          '当前浏览器环境不支持复制图片到剪贴板，请使用「导出保存」',
          'Image clipboard copy is not supported in this browser; please use Export & Save instead',
        ),
      };
    }
    const { svg, width, height } = generateStandaloneSvg(workspace, viewId, theme, options);
    const pngBlob = await renderSvgToPngBlob(svg, width, height, scale);
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': pngBlob })]);
    return {
      ok: true,
      message: trNow(
        `已复制高清 PNG（${Math.round(width * scale)}×${Math.round(height * scale)}）到剪贴板`,
        `Copied HD PNG (${Math.round(width * scale)}×${Math.round(height * scale)}) to clipboard`,
      ),
    };
  } catch (err) {
    return {
      ok: false,
      message:
        err instanceof Error
          ? trNow(`复制 PNG 失败：${err.message}`, `Failed to copy PNG: ${err.message}`)
          : trNow('复制 PNG 到剪贴板失败', 'Failed to copy PNG to clipboard'),
    };
  }
}

/**
 * 统一图片 / 矢量导出（支持单主题或暗+亮双份、PNG 1x/2x/3x、SVG、透明底、选区裁剪与原生保存）
 */
export async function exportViewImage(params: {
  workspace: WorkspaceState;
  viewId: string;
  format: ExportFormat;
  themeChoice: ExportThemeChoice;
  scale?: ExportScale;
  options?: SvgExportOptions;
}): Promise<ExportOperationResult> {
  const { workspace, viewId, format, themeChoice, options } = params;
  const scale: ExportScale = params.scale ?? 2;
  const styleMode: ExportStyleMode = options?.styleMode ?? 'engineering';
  const baseName = resolveViewExportBaseName(workspace, viewId, options?.sequenceFlowId);
  const ts = formatExportTimestamp();
  const themes: ExportTheme[] =
    themeChoice === 'dual' ? ['dark', 'light'] : [themeChoice];

  try {
    if (themes.length === 1) {
      const theme = themes[0]!;
      const doc = generateStandaloneSvg(workspace, viewId, theme, options);
      const filename = buildExportImageFilename({
        baseName,
        themeLabel: theme,
        format,
        scale,
        styleMode,
        timestamp: ts,
      });
      if (format === 'svg') {
        return await saveSingleTextFile({
          filename,
          filterName: trNow('SVG 矢量图', 'SVG Vector Image'),
          extensions: ['svg'],
          mimeType: 'image/svg+xml;charset=utf-8',
          content: doc.svg,
        });
      }
      const pngBlob = await renderSvgToPngBlob(doc.svg, doc.width, doc.height, scale);
      return await saveSingleBinaryFile({
        filename,
        filterName: trNow('PNG 高清图片', 'PNG Image'),
        extensions: ['png'],
        blob: pngBlob,
      });
    }

    // 双主题（暗 + 亮）：共用同一时间戳便于成对排序，桌面端一次性写入目录
    const files: Array<{ relPath: string; mimeType: string; text?: string; blob?: Blob }> = [];
    for (const theme of themes) {
      const doc = generateStandaloneSvg(workspace, viewId, theme, options);
      const relPath = buildExportImageFilename({
        baseName,
        themeLabel: theme,
        format,
        scale,
        styleMode,
        timestamp: ts,
      });
      if (format === 'svg') {
        files.push({
          relPath,
          mimeType: 'image/svg+xml;charset=utf-8',
          text: doc.svg,
        });
      } else {
        const pngBlob = await renderSvgToPngBlob(doc.svg, doc.width, doc.height, scale);
        files.push({
          relPath,
          mimeType: 'image/png',
          blob: pngBlob,
        });
      }
    }
    return await saveFileBundle({ files });
  } catch (err) {
    return {
      ok: false,
      message:
        err instanceof Error
          ? trNow(`导出失败：${err.message}`, `Export failed: ${err.message}`)
          : trNow('导出失败', 'Export failed'),
    };
  }
}

/**
 * 批量导出项目内多个视图（桌面端写入带时间戳的专属目录，目录内保持干净文件名；Web 端单文件带时间戳防覆盖）
 */
export async function exportBatchViews(params: {
  workspace: WorkspaceState;
  viewIds: readonly string[];
  format: ExportFormat;
  themeChoice: ExportThemeChoice;
  scale?: ExportScale;
  options?: Omit<SvgExportOptions, 'selectedEntityIds' | 'sequenceFlowId' | 'freehandStrokes'>;
}): Promise<ExportOperationResult> {
  const { workspace, viewIds, format, themeChoice, options } = params;
  const scale: ExportScale = params.scale ?? 2;
  const styleMode: ExportStyleMode = options?.styleMode ?? 'engineering';
  const ts = formatExportTimestamp();
  const isDesktop = isTauriDesktopRuntime();
  const themes: ExportTheme[] =
    themeChoice === 'dual' ? ['dark', 'light'] : [themeChoice];

  const files: Array<{ relPath: string; mimeType: string; text?: string; blob?: Blob }> = [];
  const usedNames = new Set<string>();

  try {
    for (const viewId of viewIds) {
      const view = workspace.views[viewId];
      if (view === undefined) continue;
      const base = resolveViewExportBaseName(workspace, viewId);
      const uniqueBase = usedNames.has(base) ? `${base}-${view.id}` : base;
      usedNames.add(uniqueBase);

      for (const theme of themes) {
        const doc = generateStandaloneSvg(workspace, viewId, theme, options);
        const relPath = buildExportImageFilename({
          baseName: uniqueBase,
          themeLabel: theme,
          format,
          scale,
          styleMode,
          ...(isDesktop ? {} : { timestamp: ts }),
        });
        if (format === 'svg') {
          files.push({
            relPath,
            mimeType: 'image/svg+xml;charset=utf-8',
            text: doc.svg,
          });
        } else {
          const pngBlob = await renderSvgToPngBlob(doc.svg, doc.width, doc.height, scale);
          files.push({
            relPath,
            mimeType: 'image/png',
            blob: pngBlob,
          });
        }
      }
    }

    const subdir = `${sanitizeExportFilename(workspace.config.name, workspace.config.id)}-exports-${ts}`;
    return await saveFileBundle({
      defaultSubdir: subdir,
      files,
    });
  } catch (err) {
    return {
      ok: false,
      message:
        err instanceof Error
          ? trNow(`批量导出失败：${err.message}`, `Batch export failed: ${err.message}`)
          : trNow('批量导出失败', 'Batch export failed'),
    };
  }
}

/**
 * 导出交互式单文件 HTML 架构评审文档
 */
export async function exportRfcHtmlDocument(
  workspace: WorkspaceState,
  theme: ExportTheme = 'light',
  routerOptions?: RouterOptions,
): Promise<ExportOperationResult> {
  const bundle = generateArchitectureRfcBundle(workspace, {
    theme,
    svgMode: 'none',
    ...(routerOptions !== undefined ? { routerOptions } : {}),
  });
  const baseName = sanitizeExportFilename(workspace.config.name, workspace.config.id);
  const ts = formatExportTimestamp();
  return saveSingleTextFile({
    filename: trNow(
      `${baseName}-架构评审报告-${theme}-${ts}.html`,
      `${baseName}-architecture-rfc-${theme}-${ts}.html`,
    ),
    filterName: trNow('HTML 架构评审文档', 'HTML Architecture RFC Document'),
    extensions: ['html'],
    mimeType: 'text/html;charset=utf-8',
    content: bundle.html,
  });
}

/**
 * 导出 Markdown RFC 文档：
 * - mode === 'files'：导出带时间戳目录包（<name>-rfc-YYYYMMDD-HHmmss/，内含干净的 ARCHITECTURE.md + assets/*.svg）
 * - mode === 'mermaid'：导出单文件 Markdown（内嵌 Mermaid 代码块，末尾附时间戳）
 * - mode === 'inline_data_uri'：向后兼容的单文件内联 SVG data URI
 */
export async function exportRfcMarkdownBundle(
  workspace: WorkspaceState,
  theme: ExportTheme = 'light',
  svgMode: RfcSvgMode = 'files',
  routerOptions?: RouterOptions,
): Promise<ExportOperationResult> {
  const bundle = generateArchitectureRfcBundle(workspace, {
    theme,
    svgMode,
    ...(routerOptions !== undefined ? { routerOptions } : {}),
  });
  const baseName = sanitizeExportFilename(workspace.config.name, workspace.config.id);
  const ts = formatExportTimestamp();

  if (svgMode === 'files' && Object.keys(bundle.assets).length > 0) {
    const files: Array<{ relPath: string; mimeType: string; text: string }> = [
      {
        relPath: 'ARCHITECTURE.md',
        mimeType: 'text/markdown;charset=utf-8',
        text: bundle.markdown,
      },
      ...Object.entries(bundle.assets).map(([relPath, svg]) => ({
        relPath,
        mimeType: 'image/svg+xml;charset=utf-8',
        text: svg,
      })),
    ];
    return saveFileBundle({
      defaultSubdir: `${baseName}-rfc-${ts}`,
      files,
    });
  }

  const suffix = svgMode === 'mermaid' ? 'mermaid' : theme;
  return saveSingleTextFile({
    filename: `${baseName}-architecture-rfc-${suffix}-${ts}.md`,
    filterName: trNow('Markdown 文档', 'Markdown Document'),
    extensions: ['md'],
    mimeType: 'text/markdown;charset=utf-8',
    content: bundle.markdown,
  });
}

/**
 * 导出当前视图为 .mmd Mermaid 文件
 */
export async function exportViewMermaidFile(
  workspace: WorkspaceState,
  viewId: string,
  options?: MermaidExportOptions,
): Promise<ExportOperationResult> {
  const doc = generateViewMermaid(workspace, viewId, options);
  const baseName = resolveViewExportBaseName(workspace, viewId, options?.sequenceFlowId);
  const ts = formatExportTimestamp();
  return saveSingleTextFile({
    filename: `${baseName}-${ts}.mmd`,
    filterName: trNow('Mermaid 图表源码', 'Mermaid Diagram Source'),
    extensions: ['mmd', 'md'],
    mimeType: 'text/plain;charset=utf-8',
    content: doc.code,
  });
}

/**
 * 在系统文件管理器中定位已导出的文件或目录（桌面端专用）
 */
export async function revealExportedPath(path: string): Promise<void> {
  if (!isTauriDesktopRuntime()) return;
  try {
    await tauriRevealInExplorer(path);
  } catch {
    // 静默忽略定位失败
  }
}

// ============================================================================
// 向后兼容便捷包装（供右键菜单 / 命令面板 / 旧调用点无缝复用）
// ============================================================================

export function downloadThemeSvg(
  workspace: WorkspaceState,
  viewId: string,
  theme: ExportTheme,
  options?: SvgExportOptions,
): Promise<ExportOperationResult> {
  return exportViewImage({
    workspace,
    viewId,
    format: 'svg',
    themeChoice: theme,
    ...(options !== undefined ? { options } : {}),
  });
}

export function downloadDualThemeSvg(
  workspace: WorkspaceState,
  viewId: string,
  options?: SvgExportOptions,
): Promise<ExportOperationResult> {
  return exportViewImage({
    workspace,
    viewId,
    format: 'svg',
    themeChoice: 'dual',
    ...(options !== undefined ? { options } : {}),
  });
}

export function downloadThemePng(
  workspace: WorkspaceState,
  viewId: string,
  theme: ExportTheme,
  options?: SvgExportOptions,
): Promise<ExportOperationResult> {
  return exportViewImage({
    workspace,
    viewId,
    format: 'png',
    themeChoice: theme,
    scale: 2,
    ...(options !== undefined ? { options } : {}),
  });
}

export function downloadDualThemePng(
  workspace: WorkspaceState,
  viewId: string,
  options?: SvgExportOptions,
): Promise<ExportOperationResult> {
  return exportViewImage({
    workspace,
    viewId,
    format: 'png',
    themeChoice: 'dual',
    scale: 2,
    ...(options !== undefined ? { options } : {}),
  });
}

export function downloadRfcHtml(
  workspace: WorkspaceState,
  theme: ExportTheme = 'light',
  routerOptions?: RouterOptions,
): Promise<ExportOperationResult> {
  return exportRfcHtmlDocument(workspace, theme, routerOptions);
}

export function downloadRfcMarkdown(
  workspace: WorkspaceState,
  theme: ExportTheme = 'light',
  svgMode: RfcSvgMode = 'mermaid',
  routerOptions?: RouterOptions,
): Promise<ExportOperationResult> {
  return exportRfcMarkdownBundle(workspace, theme, svgMode, routerOptions);
}
