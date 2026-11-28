import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export interface RasterizeSvgOptions {
  svg: string;
  width: number;
  height: number;
  outPngPath: string;
  scale?: number;
}

export interface RasterizeResult {
  engine: string;
  outPngPath: string;
}

function commandExists(bin: string): boolean {
  try {
    execFileSync(bin, ['--version'], { stdio: 'ignore', timeout: 4000 });
    return true;
  } catch {
    return false;
  }
}

function findHeadlessBrowser(): string | null {
  const candidates: string[] = [];
  if (process.platform === 'win32') {
    const pf = process.env['PROGRAMFILES'] ?? 'C:\\Program Files';
    const pf86 = process.env['PROGRAMFILES(X86)'] ?? 'C:\\Program Files (x86)';
    const localApp = process.env['LOCALAPPDATA'] ?? '';
    candidates.push(
      path.join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      path.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      path.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    );
    if (localApp !== '') {
      candidates.push(path.join(localApp, 'Google', 'Chrome', 'Application', 'chrome.exe'));
    }
  } else if (process.platform === 'darwin') {
    candidates.push(
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
    );
  } else {
    candidates.push('google-chrome', 'chromium', 'chromium-browser', 'microsoft-edge');
  }

  for (const bin of candidates) {
    if (bin.includes(path.sep) || bin.includes('/')) {
      if (fs.existsSync(bin)) return bin;
    } else if (commandExists(bin)) {
      return bin;
    }
  }
  return null;
}

/**
 * 零额外 npm 依赖的 Headless SVG -> PNG 光栅化桥接：
 * 按优先级自动探测宿主环境中的 resvg -> rsvg-convert -> inkscape -> Headless Edge/Chrome。
 */
export function rasterizeSvgToPng(options: RasterizeSvgOptions): RasterizeResult {
  const scale = options.scale ?? 2;
  const targetWidth = Math.max(1, Math.round(options.width * scale));
  const targetHeight = Math.max(1, Math.round(options.height * scale));
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'arch-cli-png-'));
  const tmpSvg = path.join(tmpDir, 'diagram.svg');

  try {
    fs.mkdirSync(path.dirname(path.resolve(options.outPngPath)), { recursive: true });
    fs.writeFileSync(tmpSvg, options.svg, 'utf8');

    // 1. resvg (纯 Rust 高性能 SVG 光栅化器)
    if (commandExists('resvg')) {
      execFileSync(
        'resvg',
        ['--width', String(targetWidth), '--height', String(targetHeight), tmpSvg, options.outPngPath],
        { stdio: 'ignore', timeout: 30_000 },
      );
      if (fs.existsSync(options.outPngPath)) {
        return { engine: 'resvg', outPngPath: options.outPngPath };
      }
    }

    // 2. rsvg-convert (Linux/macOS librsvg 标准工具)
    if (commandExists('rsvg-convert')) {
      execFileSync(
        'rsvg-convert',
        ['-w', String(targetWidth), '-h', String(targetHeight), '-o', options.outPngPath, tmpSvg],
        { stdio: 'ignore', timeout: 30_000 },
      );
      if (fs.existsSync(options.outPngPath)) {
        return { engine: 'rsvg-convert', outPngPath: options.outPngPath };
      }
    }

    // 3. Inkscape CLI
    if (commandExists('inkscape')) {
      execFileSync(
        'inkscape',
        [
          tmpSvg,
          `--export-type=png`,
          `--export-filename=${options.outPngPath}`,
          `--export-width=${targetWidth}`,
          `--export-height=${targetHeight}`,
        ],
        { stdio: 'ignore', timeout: 45_000 },
      );
      if (fs.existsSync(options.outPngPath)) {
        return { engine: 'inkscape', outPngPath: options.outPngPath };
      }
    }

    // 4. Headless Chromium / Chrome / Microsoft Edge
    const browserBin = findHeadlessBrowser();
    if (browserBin !== null) {
      const tmpHtml = path.join(tmpDir, 'diagram.html');
      const html = [
        '<!doctype html><html><head><meta charset="utf-8" />',
        `<style>html,body{margin:0;padding:0;overflow:hidden;width:${options.width}px;height:${options.height}px;background:transparent;}svg{display:block;width:${options.width}px;height:${options.height}px;}</style>`,
        `</head><body>${options.svg}</body></html>`,
      ].join('');
      fs.writeFileSync(tmpHtml, html, 'utf8');
      const htmlUrl = pathToFileURL(tmpHtml).toString();

      execFileSync(
        browserBin,
        [
          '--headless',
          '--disable-gpu',
          '--no-sandbox',
          '--hide-scrollbars',
          `--force-device-scale-factor=${scale}`,
          `--window-size=${Math.ceil(options.width)},${Math.ceil(options.height)}`,
          `--screenshot=${path.resolve(options.outPngPath)}`,
          htmlUrl,
        ],
        { stdio: 'ignore', timeout: 45_000 },
      );
      if (fs.existsSync(options.outPngPath)) {
        return { engine: path.basename(browserBin), outPngPath: options.outPngPath };
      }
    }

    throw new Error(
      '当前环境未检测到可用的 SVG→PNG 光栅化引擎（resvg / rsvg-convert / inkscape / Chromium / Edge）。' +
        '建议先使用 --format svg（零外部依赖、字节级确定性），或在 CI 中安装 resvg / librsvg2-bin。',
    );
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // ignore temp cleanup errors
    }
  }
}
