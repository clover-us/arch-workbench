import { useEffect, useState } from 'react';
import { Check, Copy, Laptop, Link2, Share2, Trash2, X } from 'lucide-react';
import { useWorkspaceStore } from '../../store/useWorkspaceStore';
import { OFFICIAL_CLOUD_API_URL } from '../../utils/cloudClient';
import { useI18n } from '../../utils/i18n';
import { isTauriDesktopRuntime } from '../../utils/tauriBridge';

export function ShareLinkModal() {
  const cloud = useWorkspaceStore((s) => s.cloud);
  const workspace = useWorkspaceStore((s) => s.workspace);
  const theme = useWorkspaceStore((s) => s.theme);
  const closeShareModal = useWorkspaceStore((s) => s.closeShareModal);
  const createActiveProjectShare = useWorkspaceStore((s) => s.createActiveProjectShare);
  const revokeActiveProjectShare = useWorkspaceStore((s) => s.revokeActiveProjectShare);
  const { tr } = useI18n();

  const [title, setTitle] = useState(workspace.config.name);
  const [expiresInDays, setExpiresInDays] = useState<number | null>(30);
  const [pinCurrentRevision, setPinCurrentRevision] = useState(false);
  const [busy, setBusy] = useState(false);
  const [copiedSlug, setCopiedSlug] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        closeShareModal();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [closeShareModal]);

  const isDark = theme === 'dark';
  const borderClass = isDark ? 'border-white/[0.1]' : 'border-slate-200';
  const mutedText = isDark ? 'text-slate-400' : 'text-slate-500';
  const inputClass = isDark
    ? 'border-white/[0.1] bg-white/[0.04] text-slate-100'
    : 'border-slate-300 bg-white text-slate-900';

  const buildShareUrl = (slug: string): string => {
    const origin = typeof window !== 'undefined' ? window.location.origin : '';
    const isRealWebOrigin =
      !isTauriDesktopRuntime() &&
      origin.startsWith('http') &&
      !origin.includes('tauri.localhost');
    const base = isRealWebOrigin ? origin : OFFICIAL_CLOUD_API_URL;
    const customSuffix =
      cloud.sourceMode === 'custom' && cloud.serverUrl !== ''
        ? `&cloud=${encodeURIComponent(cloud.serverUrl)}`
        : '';
    return `${base}/?share=${encodeURIComponent(slug)}${customSuffix}`;
  };

  const buildDesktopDeepLink = (slug: string): string => {
    const customSuffix =
      cloud.sourceMode === 'custom' && cloud.serverUrl !== ''
        ? `?cloud=${encodeURIComponent(cloud.serverUrl)}`
        : '';
    return `archweft://share/${encodeURIComponent(slug)}${customSuffix}`;
  };

  const handleCopy = async (key: string, url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      setCopiedSlug(key);
      window.setTimeout(() => setCopiedSlug((prev) => (prev === key ? null : prev)), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  const handleCreate = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await createActiveProjectShare({
        title: title.trim() || workspace.config.name,
        pinCurrentRevision,
        expiresInDays,
      });
      if (res !== null) {
        const shareUrl =
          cloud.sourceMode === 'custom' ? buildShareUrl(res.share.slug) : res.shareUrl || buildShareUrl(res.share.slug);
        await handleCopy(res.share.slug, shareUrl);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[90] flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) closeShareModal();
      }}
    >
      <div
        data-testid="cloud-share-modal"
        className={`w-full max-w-lg rounded-2xl border p-5 shadow-2xl ${
          isDark
            ? 'border-white/[0.12] bg-[#0F1320] text-slate-100'
            : 'border-slate-200 bg-white text-slate-900'
        }`}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Share2 className="h-4 w-4 text-sky-400" />
            <h2 className="text-sm font-semibold">
              {tr('只读分享链接', 'Read-Only Share Links')}
            </h2>
          </div>
          <button
            type="button"
            aria-label={tr('关闭', 'Close')}
            onClick={closeShareModal}
            className="rounded-lg p-1 opacity-65 transition hover:bg-slate-500/20 hover:opacity-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className={`mt-4 space-y-3 rounded-xl border p-3 ${borderClass}`}>
          <div>
            <label className={`mb-1 block text-[11px] ${mutedText}`}>
              {tr('分享标题', 'Share Title')}
            </label>
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              className={`h-8 w-full rounded-lg border px-2.5 text-xs outline-none ${inputClass}`}
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-1.5">
              <span className={mutedText}>{tr('有效期：', 'Expires:')}</span>
              {(
                [
                  { days: 7, label: tr('7 天', '7 days') },
                  { days: 30, label: tr('30 天', '30 days') },
                  { days: null, label: tr('永久', 'Never') },
                ] as const
              ).map((opt) => (
                <button
                  key={String(opt.days)}
                  type="button"
                  onClick={() => setExpiresInDays(opt.days)}
                  className={`rounded-lg border px-2 py-1 text-[11px] transition ${
                    expiresInDays === opt.days
                      ? 'border-sky-500/50 bg-sky-500/20 text-sky-400'
                      : `${borderClass} ${mutedText}`
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px]">
              <input
                type="checkbox"
                checked={pinCurrentRevision}
                onChange={(e) => setPinCurrentRevision(e.target.checked)}
                className="accent-sky-500"
              />
              <span>
                {tr(
                  `锁定当前快照 v${cloud.activeCloudRevision ?? 1}`,
                  `Pin rev v${cloud.activeCloudRevision ?? 1}`,
                )}
              </span>
            </label>
          </div>

          {error !== null && (
            <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-2.5 py-1.5 text-[11px] text-rose-400">
              {error}
            </div>
          )}

          <button
            type="button"
            disabled={busy || cloud.activeCloudProjectId === null}
            onClick={() => void handleCreate()}
            className="flex w-full items-center justify-center gap-1.5 rounded-xl bg-sky-500 py-2 text-xs font-semibold text-slate-950 transition hover:bg-sky-400 disabled:opacity-45"
          >
            <Link2 className="h-3.5 w-3.5" />
            <span>{tr('生成并复制只读链接', 'Create & Copy Read-Only Link')}</span>
          </button>
        </div>

        <div className="mt-4 space-y-2">
          <div className={`text-[11px] font-medium ${mutedText}`}>
            {tr(`已创建链接 (${cloud.activeShares.length})`, `Existing Links (${cloud.activeShares.length})`)}
          </div>
          {cloud.activeShares.length === 0 ? (
            <div className={`rounded-xl border p-3 text-center text-xs ${borderClass} ${mutedText}`}>
              {tr('尚未创建分享链接', 'No share links created yet')}
            </div>
          ) : (
            <div className="max-h-52 space-y-1.5 overflow-y-auto">
              {cloud.activeShares.map((item) => {
                const revoked = item.revokedAt !== null;
                return (
                  <div
                    key={item.id}
                    className={`flex items-center justify-between gap-2 rounded-xl border px-3 py-2 text-xs ${borderClass} ${
                      revoked ? 'opacity-45' : ''
                    }`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="truncate font-medium">{item.title}</div>
                      <div className={`truncate font-mono text-[10px] ${mutedText}`}>
                        {item.pinnedRevision !== null ? `v${item.pinnedRevision}` : tr('实时跟随', 'Live')} ·{' '}
                        {tr(`${item.viewCount} 次访问`, `${item.viewCount} views`)}
                        {revoked ? ` · ${tr('已撤销', 'Revoked')}` : ''}
                      </div>
                    </div>
                    {!revoked && (
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => void handleCopy(item.slug, buildShareUrl(item.slug))}
                          title={tr('复制 Web 只读链接', 'Copy Web Read-Only Link')}
                          className="inline-flex items-center gap-1 rounded-lg border border-sky-500/40 bg-sky-500/15 px-2 py-1 text-[10.5px] text-sky-400 hover:bg-sky-500/25"
                        >
                          {copiedSlug === item.slug ? (
                            <Check className="h-3 w-3" />
                          ) : (
                            <Copy className="h-3 w-3" />
                          )}
                          <span>{copiedSlug === item.slug ? tr('已复制', 'Copied') : tr('复制', 'Copy')}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            void handleCopy(`desktop:${item.slug}`, buildDesktopDeepLink(item.slug))
                          }
                          title={tr('复制桌面端深链 (archweft://share/...)', 'Copy Desktop Deep Link (archweft://share/...)')}
                          aria-label={tr('复制桌面端深链', 'Copy Desktop Deep Link')}
                          className={`inline-flex h-6 w-6 items-center justify-center rounded-lg border transition ${borderClass} ${
                            copiedSlug === `desktop:${item.slug}`
                              ? 'border-emerald-500/50 bg-emerald-500/15 text-emerald-400'
                              : `${mutedText} hover:border-sky-500/40 hover:text-sky-400`
                          }`}
                        >
                          {copiedSlug === `desktop:${item.slug}` ? (
                            <Check className="h-3 w-3" />
                          ) : (
                            <Laptop className="h-3 w-3" />
                          )}
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            void revokeActiveProjectShare(item.projectId, item.id)
                          }
                          title={tr('撤销分享链接', 'Revoke share link')}
                          className="rounded-lg p-1.5 text-rose-400 transition hover:bg-rose-500/15"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
