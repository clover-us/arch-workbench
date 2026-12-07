import { trNow } from './localeRuntime';

export const APP_VERSION = '0.20.3';
export const GITHUB_REPO = 'clover-us/arch-workbench';
export const GITHUB_RELEASES_API = `https://api.github.com/repos/${GITHUB_REPO}/releases/latest`;
export const GITHUB_RELEASES_URL = `https://github.com/${GITHUB_REPO}/releases/latest`;

export interface UpdateCheckResult {
  currentVersion: string;
  latestVersion: string;
  hasUpdate: boolean;
  releaseUrl: string;
  downloadUrl: string | null;
  assetName: string | null;
  assetSize: number | null;
  expectedSha256: string | null;
  publishedAt: string | null;
  notes: string;
  checkedAt: number;
}

export type UpdateDownloadPhase =
  | 'connecting'
  | 'downloading'
  | 'verifying'
  | 'launching'
  | 'done'
  | 'error';

export interface UpdateDownloadProgress {
  phase: UpdateDownloadPhase;
  downloadedBytes: number;
  totalBytes: number | null;
  percent: number | null;
  speedBps: number | null;
  fileName: string;
  message: string | null;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(kb >= 100 ? 0 : 1)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(mb >= 100 ? 1 : 2)} MB`;
  return `${(mb / 1024).toFixed(2)} GB`;
}

export function formatDownloadSpeed(bps: number | null): string {
  if (bps === null || !Number.isFinite(bps) || bps <= 0) return '';
  return `${formatBytes(bps)}/s`;
}

interface ParsedSemver {
  major: number;
  minor: number;
  patch: number;
  prerelease: string[];
}

function parseSemver(raw: string): ParsedSemver {
  const cleaned = raw.trim().replace(/^v/i, '').split('+')[0] ?? '0.0.0';
  const dashIdx = cleaned.indexOf('-');
  const corePart = dashIdx >= 0 ? cleaned.slice(0, dashIdx) : cleaned;
  const prePart = dashIdx >= 0 ? cleaned.slice(dashIdx + 1) : '';
  const parts = corePart.split('.').map((p) => {
    const n = Number.parseInt(p, 10);
    return Number.isFinite(n) && n >= 0 ? n : 0;
  });
  return {
    major: parts[0] ?? 0,
    minor: parts[1] ?? 0,
    patch: parts[2] ?? 0,
    prerelease: prePart ? prePart.split('.').filter(Boolean) : [],
  };
}

/**
 * 比较两个语义化版本号（兼容 pre-release：0.14.0 > 0.14.0-rc.1）：a > b 返回 1，a < b 返回 -1，相等返回 0
 */
export function compareSemver(a: string, b: string): number {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (pa.major !== pb.major) return pa.major > pb.major ? 1 : -1;
  if (pa.minor !== pb.minor) return pa.minor > pb.minor ? 1 : -1;
  if (pa.patch !== pb.patch) return pa.patch > pb.patch ? 1 : -1;

  const aHasPre = pa.prerelease.length > 0;
  const bHasPre = pb.prerelease.length > 0;
  if (!aHasPre && !bHasPre) return 0;
  if (!aHasPre && bHasPre) return 1;
  if (aHasPre && !bHasPre) return -1;

  const maxLen = Math.max(pa.prerelease.length, pb.prerelease.length);
  for (let i = 0; i < maxLen; i += 1) {
    const ai = pa.prerelease[i];
    const bi = pb.prerelease[i];
    if (ai === undefined) return -1;
    if (bi === undefined) return 1;
    if (ai === bi) continue;
    const aNum = /^\d+$/.test(ai) ? Number.parseInt(ai, 10) : null;
    const bNum = /^\d+$/.test(bi) ? Number.parseInt(bi, 10) : null;
    if (aNum !== null && bNum !== null) {
      return aNum > bNum ? 1 : -1;
    }
    if (aNum !== null) return -1;
    if (bNum !== null) return 1;
    return ai > bi ? 1 : -1;
  }
  return 0;
}

interface ReleaseAssetItem {
  name: string;
  browser_download_url: string;
  size?: number;
  digest?: string;
}

export function sanitizeReleaseNotes(rawBody: string): string {
  const withoutComments = rawBody.replace(/<!--[\s\S]*?-->/g, '');
  return withoutComments
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t]+$/g, ''))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function parseSha256SumsText(text: string, targetFileName: string): string | null {
  const normalizedTarget = targetFileName.trim().toLowerCase();
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === '' || line.startsWith('#')) continue;
    const match = /^([a-fA-F0-9]{64})\s+\*?(.+)$/.exec(line);
    if (match?.[1] !== undefined && match[2] !== undefined) {
      const candidateName = match[2].trim().replace(/^\.\//, '').toLowerCase();
      if (candidateName === normalizedTarget) {
        return match[1].toLowerCase();
      }
    }
  }
  return null;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

const TRUSTED_RELEASE_DOWNLOAD_PREFIX = `https://github.com/${GITHUB_REPO}/releases/download/`;

function pickPlatformInstallerAsset(
  assets: readonly ReleaseAssetItem[],
): ReleaseAssetItem | null {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent.toLowerCase() : '';
  const platform = typeof navigator !== 'undefined' ? (navigator.platform ?? '').toLowerCase() : '';
  const isWindows = ua.includes('windows') || ua.includes('win64') || ua.includes('win32');
  const isMac = ua.includes('mac os') || ua.includes('macintosh');
  const isArm =
    ua.includes('arm64') ||
    ua.includes('aarch64') ||
    platform.includes('arm') ||
    platform.includes('aarch64');

  if (isWindows) {
    return (
      assets.find((a) => a.name.toLowerCase().endsWith('-setup.exe')) ??
      assets.find((a) => a.name.toLowerCase().endsWith('.msi')) ??
      null
    );
  }
  if (isMac) {
    const dmgs = assets.filter((a) => a.name.toLowerCase().endsWith('.dmg'));
    if (isArm) {
      return (
        dmgs.find((a) => /aarch64|arm64/i.test(a.name)) ??
        dmgs[0] ??
        null
      );
    }
    return (
      dmgs.find((a) => /x64|x86_64|intel/i.test(a.name)) ??
      dmgs.find((a) => !/aarch64|arm64/i.test(a.name)) ??
      dmgs[0] ??
      null
    );
  }
  return (
    assets.find((a) => a.name.toLowerCase().endsWith('.appimage')) ??
    assets.find((a) => a.name.toLowerCase().endsWith('.deb')) ??
    null
  );
}

const UPDATE_FETCH_TIMEOUT_MS = 12_000;

export async function checkLatestRelease(): Promise<UpdateCheckResult> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), UPDATE_FETCH_TIMEOUT_MS);
  let response: Response;
  try {
    response = await fetch(GITHUB_RELEASES_API, {
      headers: {
        Accept: 'application/vnd.github+json',
      },
      signal: controller.signal,
    });
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new Error(
        trNow(
          '检查更新请求超时（12s），请检查网络连接或稍后重试',
          'Update check timed out (12s). Please check your network connection and try again.',
        ),
      );
    }
    throw err;
  } finally {
    clearTimeout(timeoutId);
  }

  if (!response.ok) {
    if (response.status === 403 || response.status === 429) {
      throw new Error(
        trNow(
          `GitHub API 匿名查询频率已达上限（HTTP ${response.status}），可点击右侧外链直接查看 Releases，或稍后重试`,
          `GitHub API anonymous rate limit reached (HTTP ${response.status}). Open Releases directly or try again later.`,
        ),
      );
    }
    throw new Error(
      trNow(
        `检查更新失败（HTTP ${response.status}），请检查网络或稍后重试`,
        `Update check failed (HTTP ${response.status}). Please check your network or try again later.`,
      ),
    );
  }

  const raw: unknown = await response.json();
  if (!isRecord(raw)) {
    throw new Error(
      trNow(
        'GitHub Releases 返回数据格式异常',
        'Unexpected response format from GitHub Releases',
      ),
    );
  }

  const tagName = typeof raw['tag_name'] === 'string' ? raw['tag_name'] : `v${APP_VERSION}`;
  const latestVersion = tagName.replace(/^v/i, '').trim() || APP_VERSION;
  const releaseUrl =
    typeof raw['html_url'] === 'string' && raw['html_url'].startsWith('https://')
      ? raw['html_url']
      : GITHUB_RELEASES_URL;
  const publishedAt =
    typeof raw['published_at'] === 'string' ? raw['published_at'] : null;
  const notes = typeof raw['body'] === 'string' ? sanitizeReleaseNotes(raw['body']) : '';

  const assets: ReleaseAssetItem[] = [];
  if (Array.isArray(raw['assets'])) {
    for (const item of raw['assets']) {
      if (
        isRecord(item) &&
        typeof item['name'] === 'string' &&
        typeof item['browser_download_url'] === 'string' &&
        item['browser_download_url'].startsWith(TRUSTED_RELEASE_DOWNLOAD_PREFIX)
      ) {
        const entry: ReleaseAssetItem = {
          name: item['name'],
          browser_download_url: item['browser_download_url'],
        };
        if (typeof item['size'] === 'number' && Number.isFinite(item['size']) && item['size'] > 0) {
          entry.size = Math.round(item['size']);
        }
        if (typeof item['digest'] === 'string') {
          entry.digest = item['digest'];
        }
        assets.push(entry);
      }
    }
  }

  const matched = pickPlatformInstallerAsset(assets);
  let expectedSha256: string | null = null;
  if (matched?.digest !== undefined) {
    const m = /^sha256:([a-fA-F0-9]{64})$/i.exec(matched.digest.trim());
    if (m?.[1] !== undefined) {
      expectedSha256 = m[1].toLowerCase();
    }
  }
  if (expectedSha256 === null && matched !== null) {
    const sumsAsset = assets.find((a) => /^sha256sums(\.txt)?$/i.test(a.name));
    if (sumsAsset !== undefined) {
      const sumController = new AbortController();
      const sumTimer = setTimeout(() => sumController.abort(), 6000);
      try {
        const sumResp = await fetch(sumsAsset.browser_download_url, {
          signal: sumController.signal,
        });
        if (sumResp.ok) {
          expectedSha256 = parseSha256SumsText(await sumResp.text(), matched.name);
        }
      } catch {
        // 摘要文件可选拉取失败时保留 null，Rust 侧仍执行魔数与官方路径校验
      } finally {
        clearTimeout(sumTimer);
      }
    }
  }

  return {
    currentVersion: APP_VERSION,
    latestVersion,
    hasUpdate: compareSemver(latestVersion, APP_VERSION) > 0,
    releaseUrl,
    downloadUrl: matched?.browser_download_url ?? null,
    assetName: matched?.name ?? null,
    assetSize: matched?.size ?? null,
    expectedSha256,
    publishedAt,
    notes,
    checkedAt: Date.now(),
  };
}
