import type { ReactNode } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Download,
  ExternalLink,
  RefreshCw,
  Sparkles,
} from 'lucide-react';
import { useWorkspaceStore } from '../../store/useWorkspaceStore';
import { useI18n } from '../../utils/i18n';
import { parseBooleanFlag } from '../../utils/ime';
import { isTauriDesktopRuntime } from '../../utils/tauriBridge';
import {
  APP_VERSION,
  formatBytes,
  formatDownloadSpeed,
} from '../../utils/updateChecker';

interface AboutTabProps {
  isDark: boolean;
  cardBg: string;
  borderClass: string;
  mutedText: string;
  renderToggle: (checked: boolean, onToggle: () => void, label: string) => ReactNode;
}

export function AboutTab({
  isDark,
  cardBg,
  borderClass,
  mutedText,
  renderToggle,
}: AboutTabProps) {
  const appPreferences = useWorkspaceStore((s) => s.appPreferences);
  const updateCheckStatus = useWorkspaceStore((s) => s.updateCheckStatus);
  const updateInfo = useWorkspaceStore((s) => s.updateInfo);
  const updateError = useWorkspaceStore((s) => s.updateError);
  const updateDownloadProgress = useWorkspaceStore((s) => s.updateDownloadProgress);
  const updateAppPreferences = useWorkspaceStore((s) => s.updateAppPreferences);
  const checkForUpdates = useWorkspaceStore((s) => s.checkForUpdates);
  const installLatestUpdate = useWorkspaceStore((s) => s.installLatestUpdate);
  const openReleasesPage = useWorkspaceStore((s) => s.openReleasesPage);

  const isDesktop = isTauriDesktopRuntime();
  const { tr } = useI18n();

  return (
    <div className="space-y-4">
      <div className={`flex items-center gap-4 rounded-2xl border p-5 ${cardBg}`}>
        <div
          className={`flex h-14 w-14 shrink-0 items-center justify-center overflow-hidden rounded-2xl border ${
            isDark
              ? 'border-white/[0.1] bg-white/[0.04] p-1 shadow-[0_0_24px_rgba(56,189,248,0.2)]'
              : 'border-sky-200/80 bg-white shadow-sm'
          }`}
        >
          <img
            src={isDark ? '/icon.png' : '/icon-light.png'}
            alt="Arch Workbench"
            className={isDark ? 'h-full w-full rounded-xl object-cover' : 'h-full w-full object-cover'}
          />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="text-base font-bold tracking-tight">
              {tr('Arch Workbench · 研构', 'Arch Workbench')}
            </span>
            <span className="rounded-md bg-violet-500/15 px-2 py-0.5 font-mono text-[10.5px] font-semibold text-violet-400">
              v{APP_VERSION}
            </span>
          </div>
          <p className={`mt-1 font-mono text-[11px] italic ${isDark ? 'text-sky-400/90' : 'text-sky-600'}`}>
            Structure first, clarity follows.
          </p>
          <p className={`mt-1 text-[11.5px] ${mutedText}`}>
            {tr(
              '研思成构，让复杂系统清晰可见。',
              'Local-first Architecture-as-Code workbench for engineers and AI agents.',
            )}
          </p>
        </div>
      </div>

      {/* 版本更新与自动更新开关 */}
      <div className={`divide-y rounded-2xl border ${cardBg} ${isDark ? 'divide-white/[0.06]' : 'divide-slate-200/80'}`}>
        <div className="flex flex-wrap items-center justify-between gap-3 p-4">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 font-semibold">
              <span>{tr('版本更新', 'Software Updates')}</span>
              {updateCheckStatus === 'up_to_date' && (
                <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10.5px] font-medium text-emerald-400">
                  <CheckCircle2 className="h-3 w-3" />
                  <span>{tr('已是最新', 'Up to date')}</span>
                </span>
              )}
              {updateCheckStatus === 'available' && updateInfo !== null && (
                <span className="inline-flex items-center gap-1 rounded-full bg-sky-500/15 px-2 py-0.5 font-mono text-[10.5px] font-semibold text-sky-400">
                  <Sparkles className="h-3 w-3" />
                  <span>v{updateInfo.latestVersion}</span>
                </span>
              )}
            </div>

            <div className={`mt-1 text-[11px] leading-relaxed ${mutedText}`}>
              {updateCheckStatus === 'idle' && (
                <span>
                  {tr(
                    `当前版本 v${APP_VERSION}，点击右侧按钮检查 GitHub Releases 最新版本`,
                    `Current version v${APP_VERSION}. Check GitHub Releases for newer builds.`,
                  )}
                </span>
              )}
              {updateCheckStatus === 'checking' && (
                <span>
                  {tr('正在连接 GitHub Releases 检查最新版本…', 'Checking GitHub Releases for updates…')}
                </span>
              )}
              {updateCheckStatus === 'up_to_date' && (
                <span>
                  {tr(
                    `当前已是最新版本（v${updateInfo?.latestVersion ?? APP_VERSION}）`,
                    `You are on the latest version (v${updateInfo?.latestVersion ?? APP_VERSION}).`,
                  )}
                </span>
              )}
              {updateCheckStatus === 'available' && updateInfo !== null && (
                <span className="text-sky-400">
                  {tr(`发现新版本 v${updateInfo.latestVersion}`, `New version v${updateInfo.latestVersion} available`)}
                  {updateInfo.assetName !== null ? ` · ${updateInfo.assetName}` : ''}
                  {updateInfo.assetSize !== null ? ` (${formatBytes(updateInfo.assetSize)})` : ''}
                </span>
              )}
              {updateCheckStatus === 'downloading' && (
                <span className="text-sky-400">
                  {updateDownloadProgress?.phase === 'verifying'
                    ? tr('下载完成，正在校验安装包完整性与 SHA-256 摘要…', 'Download complete. Verifying SHA-256 checksum…')
                    : updateDownloadProgress?.phase === 'launching'
                      ? tr('校验通过，正在启动新版安装向导…', 'Verified! Launching installer…')
                      : updateDownloadProgress?.phase === 'downloading'
                        ? tr('正在后台下载官方安装包…', 'Downloading official installer…')
                        : (updateDownloadProgress?.message ??
                          tr('正在连接 GitHub Releases 并准备下载…', 'Connecting to GitHub Releases…'))}
                </span>
              )}
              {updateCheckStatus === 'error' && (
                <span className="inline-flex items-center gap-1 text-rose-400">
                  <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                  <span>{updateError ?? tr('检查更新失败，请稍后重试', 'Update check failed. Please retry.')}</span>
                </span>
              )}
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            {updateCheckStatus === 'available' && (
              <button
                type="button"
                onClick={() => void installLatestUpdate()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-violet-600 to-sky-500 px-3 py-1.5 text-[11px] font-semibold text-white shadow-sm transition hover:brightness-110"
              >
                <Download className="h-3.5 w-3.5" />
                <span>{isDesktop ? tr('立即更新', 'Update Now') : tr('下载新版', 'Download')}</span>
              </button>
            )}

            <button
              type="button"
              disabled={updateCheckStatus === 'checking' || updateCheckStatus === 'downloading'}
              onClick={() => void checkForUpdates()}
              className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-[11px] font-medium transition disabled:opacity-50 ${borderClass} ${
                isDark ? 'hover:bg-white/[0.06]' : 'hover:bg-white'
              }`}
            >
              <RefreshCw
                className={`h-3.5 w-3.5 text-sky-400 ${
                  updateCheckStatus === 'checking' ? 'animate-spin' : ''
                }`}
              />
              <span>
                {updateCheckStatus === 'checking'
                  ? tr('检查中…', 'Checking…')
                  : tr('获取最新版本', 'Check for Updates')}
              </span>
            </button>

            <button
              type="button"
              onClick={() => void openReleasesPage()}
              className={`inline-flex h-7 w-7 items-center justify-center rounded-xl border transition ${borderClass} ${mutedText} ${
                isDark ? 'hover:bg-white/[0.06] hover:text-slate-100' : 'hover:bg-white hover:text-slate-900'
              }`}
              title={tr('在浏览器中打开 GitHub Releases', 'Open GitHub Releases in browser')}
            >
              <ExternalLink className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        {/* 新版本下载实时进度条 */}
        {updateCheckStatus === 'downloading' && (
          <div
            data-testid="settings-update-progress"
            className={`px-4 py-3.5 ${isDark ? 'bg-sky-500/[0.04]' : 'bg-sky-50/70'}`}
          >
            {(() => {
              const p = updateDownloadProgress;
              const pct =
                p?.phase === 'verifying' ||
                p?.phase === 'launching' ||
                p?.phase === 'done'
                  ? 100
                  : (p?.percent ?? null);
              const phaseLabel =
                p?.phase === 'verifying'
                  ? tr('校验 SHA-256 中', 'Verifying SHA-256')
                  : p?.phase === 'launching'
                    ? tr('正在启动安装程序', 'Launching installer')
                    : p?.phase === 'done'
                      ? tr('已完成', 'Done')
                      : p?.phase === 'downloading'
                        ? tr('下载安装包中', 'Downloading')
                        : tr('正在连接服务器', 'Connecting');
              const speedText = formatDownloadSpeed(p?.speedBps ?? null);
              const downloadedText =
                p !== null && p.downloadedBytes > 0 ? formatBytes(p.downloadedBytes) : '0 B';
              const totalText =
                p?.totalBytes !== null && p?.totalBytes !== undefined
                  ? formatBytes(p.totalBytes)
                  : updateInfo?.assetSize !== null && updateInfo?.assetSize !== undefined
                    ? formatBytes(updateInfo.assetSize)
                    : null;

              return (
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2 text-[11px]">
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="h-2 w-2 shrink-0 animate-pulse rounded-full bg-sky-400" />
                      <span className="font-semibold text-sky-400">{phaseLabel}</span>
                      {p?.fileName && (
                        <span className={`truncate font-mono text-[10.5px] ${mutedText}`}>
                          {p.fileName}
                        </span>
                      )}
                    </div>
                    <div className="flex shrink-0 items-center gap-2 font-mono text-[11px] tabular-nums">
                      <span className={mutedText}>
                        {totalText !== null ? `${downloadedText} / ${totalText}` : downloadedText}
                      </span>
                      {speedText !== '' && <span className="text-emerald-400">{speedText}</span>}
                      {pct !== null && (
                        <span className="min-w-[34px] text-right font-semibold text-sky-400">
                          {pct}%
                        </span>
                      )}
                    </div>
                  </div>

                  <div
                    className={`h-2 w-full overflow-hidden rounded-full ${
                      isDark ? 'bg-slate-800/90' : 'bg-slate-200/90'
                    }`}
                  >
                    <div
                      className={`h-full rounded-full bg-gradient-to-r from-violet-500 via-sky-400 to-cyan-400 transition-[width] duration-200 ease-out ${
                        pct === null ? 'w-1/3 animate-pulse' : ''
                      }`}
                      style={pct !== null ? { width: `${Math.max(2, Math.min(100, pct))}%` } : undefined}
                    />
                  </div>

                  {p?.message && (
                    <div className={`text-[10.5px] ${mutedText}`}>{p.message}</div>
                  )}
                </div>
              );
            })()}
          </div>
        )}

        {/* 新版本更新说明预览 */}
        {updateCheckStatus === 'available' &&
          updateInfo !== null &&
          updateInfo.notes.trim() !== '' && (
            <div className="px-4 py-3">
              <div className={`mb-1.5 text-[11px] font-semibold tracking-wide ${mutedText}`}>
                {tr(`v${updateInfo.latestVersion} 更新说明`, `v${updateInfo.latestVersion} Release Notes`)}
              </div>
              <div
                className={`scroll-stable max-h-40 space-y-1.5 overflow-y-auto break-words rounded-xl border py-3 pl-3 pr-1 font-sans text-[11.5px] leading-relaxed ${borderClass} ${
                  isDark ? 'bg-black/20 text-slate-300' : 'bg-white/80 text-slate-700'
                }`}
              >
                {updateInfo.notes
                  .trim()
                  .split('\n')
                  .map((rawLine, idx) => {
                    const line = rawLine.trim();
                    if (line === '') return null;
                    const cleanInline = (text: string) =>
                      text
                        .replace(/\*\*([^*]+)\*\*/g, '$1')
                        .replace(/`([^`]+)`/g, '$1')
                        .replace(/^\*([^*]+)\*$/, '$1');
                    if (/^#{1,3}\s+/.test(line)) {
                      return (
                        <div
                          key={idx}
                          className={`pt-0.5 text-[11.5px] font-semibold ${
                            isDark ? 'text-slate-100' : 'text-slate-900'
                          }`}
                        >
                          {cleanInline(line.replace(/^#{1,3}\s+/, ''))}
                        </div>
                      );
                    }
                    if (line.startsWith('>')) {
                      return (
                        <div
                          key={idx}
                          className={`border-l-2 pl-2 text-[11px] italic ${
                            isDark
                              ? 'border-indigo-500/40 text-slate-400'
                              : 'border-indigo-400/50 text-slate-500'
                          }`}
                        >
                          {cleanInline(line.replace(/^>\s*/, ''))}
                        </div>
                      );
                    }
                    if (/^[-*]\s+/.test(line)) {
                      return (
                        <div key={idx} className="flex items-start gap-2">
                          <span className="mt-[6px] h-1 w-1 shrink-0 rounded-full bg-indigo-400" />
                          <span className="min-w-0 flex-1">
                            {cleanInline(line.replace(/^[-*]\s+/, ''))}
                          </span>
                        </div>
                      );
                    }
                    return (
                      <p key={idx} className="m-0">
                        {cleanInline(line)}
                      </p>
                    );
                  })}
              </div>
            </div>
          )}

        <div className="flex items-center justify-between gap-4 p-4">
          <div>
            <div className="font-semibold">{tr('自动更新', 'Auto-Check Updates')}</div>
            <div className={`mt-0.5 text-[11px] ${mutedText}`}>
              {tr(
                '启动应用时自动检测 GitHub Releases 新版本，并在主页轻提示一键升级',
                'Check GitHub Releases on startup and surface a non-intrusive upgrade prompt',
              )}
            </div>
          </div>
          {renderToggle(
            parseBooleanFlag(appPreferences.autoUpdate, true),
            () =>
              updateAppPreferences({
                autoUpdate: !parseBooleanFlag(appPreferences.autoUpdate, true),
              }),
            tr('自动更新开关', 'Auto-Check Updates'),
          )}
        </div>
      </div>

      <div className={`divide-y rounded-2xl border ${cardBg} ${isDark ? 'divide-white/[0.06]' : 'divide-slate-200/80'}`}>
        <div className="flex items-center justify-between px-4 py-2.5">
          <span className={mutedText}>{tr('当前运行环境', 'Runtime')}</span>
          <span className="font-mono text-[11px] font-medium">
            {isDesktop
              ? tr('Tauri 2.0 原生桌面端（Rust 文件引擎）', 'Tauri 2.0 Native Desktop (Rust FS Engine)')
              : tr('Web 浏览器沙盒环境', 'Web Browser Sandbox')}
          </span>
        </div>
        <div className="flex items-center justify-between px-4 py-2.5">
          <span className={mutedText}>{tr('存储协议', 'Storage Protocol')}</span>
          <span className="font-mono text-[11px] font-medium">
            {tr(
              'Local-First .arch/ · Model / View 物理隔离',
              'Local-First .arch/ · Physical Model / View Isolation',
            )}
          </span>
        </div>
        <div className="flex items-center justify-between px-4 py-2.5">
          <span className={mutedText}>{tr('画布与路由引擎', 'Canvas & Router')}</span>
          <span className="font-mono text-[11px] font-medium">
            {tr(
              '自研纯 SVG 画布 + 稀疏可见性网格 A* 混合路由',
              'Custom Pure SVG Canvas + Sparse Visibility-Grid A* Router',
            )}
          </span>
        </div>
        <div className="flex items-center justify-between px-4 py-2.5">
          <span className={mutedText}>{tr('MCP 接入协议', 'MCP Transport')}</span>
          <span className="font-mono text-[11px] font-medium">
            Model Context Protocol · stdio & Streamable HTTP (31 Tools)
          </span>
        </div>
        <div className="flex items-center justify-between px-4 py-2.5">
          <span className={mutedText}>{tr('开源协议', 'License')}</span>
          <span className="font-mono text-[11px] font-medium">Apache License 2.0</span>
        </div>
      </div>
    </div>
  );
}
