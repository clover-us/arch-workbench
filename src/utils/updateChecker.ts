export const APP_VERSION = '0.10.0';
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
  publishedAt: string | null;
  notes: string;
  checkedAt: number;
}

function parseSemverTuple(raw: string): [number, number, number] {
  const cleaned = raw.trim().replace(/^v/i, '').split('-')[0] ?? '0.0.0';
  const parts = cleaned.split('.').map((p) => {
    const n = Number.parseInt(p, 10);
    return Number.isFinite(n) && n >= 0 ? n : 0;
  });
  return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0];
}

/**
 * 比较两个语义化版本号：a > b 返回 1，a < b 返回 -1，相等返回 0
 */
export function compareSemver(a: string, b: string): number {
  const [aMaj, aMin, aPat] = parseSemverTuple(a);
  const [bMaj, bMin, bPat] = parseSemverTuple(b);
  if (aMaj !== bMaj) return aMaj > bMaj ? 1 : -1;
  if (aMin !== bMin) return aMin > bMin ? 1 : -1;
  if (aPat !== bPat) return aPat > bPat ? 1 : -1;
  return 0;
}

interface ReleaseAssetItem {
  name: string;
  browser_download_url: string;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function pickPlatformInstallerAsset(
  assets: readonly ReleaseAssetItem[],
): ReleaseAssetItem | null {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent.toLowerCase() : '';
  const isWindows = ua.includes('windows') || ua.includes('win64') || ua.includes('win32');
  const isMac = ua.includes('mac os') || ua.includes('macintosh');

  if (isWindows) {
    return (
      assets.find((a) => a.name.toLowerCase().endsWith('-setup.exe')) ??
      assets.find((a) => a.name.toLowerCase().endsWith('.msi')) ??
      null
    );
  }
  if (isMac) {
    return assets.find((a) => a.name.toLowerCase().endsWith('.dmg')) ?? null;
  }
  return (
    assets.find((a) => a.name.toLowerCase().endsWith('.appimage')) ??
    assets.find((a) => a.name.toLowerCase().endsWith('.deb')) ??
    assets.find((a) => a.name.toLowerCase().endsWith('-setup.exe')) ??
    null
  );
}

export async function checkLatestRelease(): Promise<UpdateCheckResult> {
  const response = await fetch(GITHUB_RELEASES_API, {
    headers: {
      Accept: 'application/vnd.github+json',
    },
  });

  if (!response.ok) {
    if (response.status === 403 || response.status === 429) {
      throw new Error(
        `GitHub API 匿名查询频率已达上限（HTTP ${response.status}），可点击右侧外链直接查看 Releases，或稍后重试`,
      );
    }
    throw new Error(`检查更新失败（HTTP ${response.status}），请检查网络或稍后重试`);
  }

  const raw: unknown = await response.json();
  if (!isRecord(raw)) {
    throw new Error('GitHub Releases 返回数据格式异常');
  }

  const tagName = typeof raw['tag_name'] === 'string' ? raw['tag_name'] : `v${APP_VERSION}`;
  const latestVersion = tagName.replace(/^v/i, '').trim() || APP_VERSION;
  const releaseUrl =
    typeof raw['html_url'] === 'string' && raw['html_url'].startsWith('https://')
      ? raw['html_url']
      : GITHUB_RELEASES_URL;
  const publishedAt =
    typeof raw['published_at'] === 'string' ? raw['published_at'] : null;
  const notes = typeof raw['body'] === 'string' ? raw['body'] : '';

  const assets: ReleaseAssetItem[] = [];
  if (Array.isArray(raw['assets'])) {
    for (const item of raw['assets']) {
      if (
        isRecord(item) &&
        typeof item['name'] === 'string' &&
        typeof item['browser_download_url'] === 'string' &&
        item['browser_download_url'].startsWith('https://')
      ) {
        assets.push({
          name: item['name'],
          browser_download_url: item['browser_download_url'],
        });
      }
    }
  }

  const matched = pickPlatformInstallerAsset(assets);

  return {
    currentVersion: APP_VERSION,
    latestVersion,
    hasUpdate: compareSemver(latestVersion, APP_VERSION) > 0,
    releaseUrl,
    downloadUrl: matched?.browser_download_url ?? null,
    assetName: matched?.name ?? null,
    publishedAt,
    notes,
    checkedAt: Date.now(),
  };
}
