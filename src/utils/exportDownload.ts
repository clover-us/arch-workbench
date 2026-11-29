import {
  generateArchitectureRfcBundle,
  type RfcSvgMode,
} from '../core/engine/rfcExporter';
import {
  generateStandaloneSvg,
  type ExportTheme,
  type SvgExportOptions,
} from '../core/engine/svgExporter';
import type { RouterOptions, WorkspaceState } from '../core/schema/types';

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

export function downloadThemeSvg(
  workspace: WorkspaceState,
  viewId: string,
  theme: ExportTheme,
  options?: SvgExportOptions,
): void {
  const { svg } = generateStandaloneSvg(workspace, viewId, theme, options);
  const blob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });
  triggerBlobDownload(blob, `${viewId}-${theme}.svg`);
}

export function downloadDualThemeSvg(
  workspace: WorkspaceState,
  viewId: string,
  options?: SvgExportOptions,
): void {
  downloadThemeSvg(workspace, viewId, 'dark', options);
  setTimeout(() => {
    downloadThemeSvg(workspace, viewId, 'light', options);
  }, 160);
}

async function renderSvgToPngBlob(
  svg: string,
  width: number,
  height: number,
  scale = 2,
): Promise<Blob> {
  const svgBlob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });
  const url = URL.createObjectURL(svgBlob);

  try {
    const img = new Image();
    img.decoding = 'async';
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error('Failed to render SVG into PNG image'));
      img.src = url;
    });

    const canvas = document.createElement('canvas');
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
    const ctx = canvas.getContext('2d');
    if (ctx === null) {
      throw new Error('2D canvas context unavailable');
    }
    ctx.scale(scale, scale);
    ctx.drawImage(img, 0, 0, width, height);

    const pngBlob = await new Promise<Blob | null>((resolve) => {
      canvas.toBlob((blob) => resolve(blob), 'image/png');
    });
    if (pngBlob === null) {
      throw new Error('Failed to encode PNG blob');
    }
    return pngBlob;
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function downloadThemePng(
  workspace: WorkspaceState,
  viewId: string,
  theme: ExportTheme,
  options?: SvgExportOptions,
): Promise<void> {
  const { svg, width, height } = generateStandaloneSvg(workspace, viewId, theme, options);
  const blob = await renderSvgToPngBlob(svg, width, height, 2);
  triggerBlobDownload(blob, `${viewId}-${theme}@2x.png`);
}

export async function downloadDualThemePng(
  workspace: WorkspaceState,
  viewId: string,
  options?: SvgExportOptions,
): Promise<void> {
  await downloadThemePng(workspace, viewId, 'dark', options);
  await new Promise<void>((resolve) => setTimeout(resolve, 180));
  await downloadThemePng(workspace, viewId, 'light', options);
}

export function downloadRfcHtml(
  workspace: WorkspaceState,
  theme: ExportTheme = 'light',
  routerOptions?: RouterOptions,
): void {
  const bundle = generateArchitectureRfcBundle(workspace, {
    theme,
    svgMode: 'none',
    ...(routerOptions !== undefined ? { routerOptions } : {}),
  });
  const blob = new Blob([bundle.html], { type: 'text/html;charset=utf-8' });
  triggerBlobDownload(blob, `${workspace.config.id}-architecture-rfc-${theme}.html`);
}

export function downloadRfcMarkdown(
  workspace: WorkspaceState,
  theme: ExportTheme = 'light',
  svgMode: RfcSvgMode = 'inline_data_uri',
  routerOptions?: RouterOptions,
): void {
  const bundle = generateArchitectureRfcBundle(workspace, {
    theme,
    svgMode,
    ...(routerOptions !== undefined ? { routerOptions } : {}),
  });
  const blob = new Blob([bundle.markdown], { type: 'text/markdown;charset=utf-8' });
  triggerBlobDownload(blob, `${workspace.config.id}-architecture-rfc.md`);
}
