import { useEffect, useState } from 'react';
import { Cloud, Github, KeyRound, LogOut, Mail, ShieldCheck, X } from 'lucide-react';
import { useWorkspaceStore } from '../../store/useWorkspaceStore';
import { useI18n } from '../../utils/i18n';

type AuthMode = 'login_password' | 'login_otp' | 'register';

export function AuthModal() {
  const cloud = useWorkspaceStore((s) => s.cloud);
  const theme = useWorkspaceStore((s) => s.theme);
  const closeAuthModal = useWorkspaceStore((s) => s.closeAuthModal);
  const sendCloudEmailOtp = useWorkspaceStore((s) => s.sendCloudEmailOtp);
  const registerCloudEmail = useWorkspaceStore((s) => s.registerCloudEmail);
  const loginCloudEmail = useWorkspaceStore((s) => s.loginCloudEmail);
  const loginCloudGitHub = useWorkspaceStore((s) => s.loginCloudGitHub);
  const logoutCloud = useWorkspaceStore((s) => s.logoutCloud);
  const { tr } = useI18n();

  const [mode, setMode] = useState<AuthMode>('login_password');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [otpCode, setOtpCode] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [busy, setBusy] = useState(false);
  const [otpCooldown, setOtpCooldown] = useState(0);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  useEffect(() => {
    if (otpCooldown <= 0) return;
    const timer = window.setTimeout(() => setOtpCooldown((c) => Math.max(0, c - 1)), 1000);
    return () => window.clearTimeout(timer);
  }, [otpCooldown]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        closeAuthModal();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [closeAuthModal]);

  const isDark = theme === 'dark';
  const borderClass = isDark ? 'border-white/[0.1]' : 'border-slate-200';
  const inputClass = isDark
    ? 'border-white/[0.1] bg-white/[0.04] text-slate-100 placeholder:text-slate-500 focus:border-sky-400/60'
    : 'border-slate-300 bg-white text-slate-900 placeholder:text-slate-400 focus:border-sky-500';
  const mutedText = isDark ? 'text-slate-400' : 'text-slate-500';

  const handleSendOtp = async () => {
    const trimmedEmail = email.trim();
    if (trimmedEmail === '') {
      setFeedback({ type: 'err', text: tr('请输入邮箱地址。', 'Please enter your email.') });
      return;
    }
    setBusy(true);
    setFeedback(null);
    try {
      await sendCloudEmailOtp(trimmedEmail, mode === 'register' ? 'register' : 'login');
      setOtpCooldown(60);
      setFeedback({
        type: 'ok',
        text: tr(
          '6 位验证码已发送，请查收邮箱。',
          '6-digit verification code sent. Please check your inbox.',
        ),
      });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusy(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setFeedback(null);
    try {
      if (mode === 'register') {
        await registerCloudEmail({
          email: email.trim(),
          code: otpCode.trim(),
          password,
          ...(displayName.trim() !== '' ? { displayName: displayName.trim() } : {}),
        });
      } else if (mode === 'login_otp') {
        await loginCloudEmail({ email: email.trim(), code: otpCode.trim() });
      } else {
        await loginCloudEmail({ email: email.trim(), password });
      }
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusy(false);
    }
  };

  const handleGitHub = async () => {
    setBusy(true);
    setFeedback(null);
    try {
      await loginCloudGitHub();
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[90] flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) closeAuthModal();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        data-testid="cloud-auth-modal"
        className={`w-full max-w-sm rounded-2xl border p-5 shadow-2xl ${
          isDark
            ? 'border-white/[0.12] bg-[#0F1320] text-slate-100'
            : 'border-slate-200 bg-white text-slate-900'
        }`}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Cloud className="h-4 w-4 text-sky-400" />
            <h2 className="text-sm font-semibold">
              {cloud.user !== null
                ? tr('账号信息', 'Account')
                : tr('登录 ArchWeft', 'Sign in to ArchWeft')}
            </h2>
          </div>
          <button
            type="button"
            aria-label={tr('关闭', 'Close')}
            onClick={closeAuthModal}
            className="rounded-lg p-1 opacity-65 transition hover:bg-slate-500/20 hover:opacity-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {cloud.user !== null ? (
          <div className="mt-4 space-y-3">
            <div className={`rounded-xl border p-3 ${borderClass}`}>
              <div className="text-sm font-semibold">{cloud.user.displayName}</div>
              <div className={`text-xs ${mutedText}`}>{cloud.user.email}</div>
              <div className="mt-2 flex flex-wrap gap-1.5 text-[10px]">
                {cloud.user.providers.map((p) => (
                  <span
                    key={p}
                    className="rounded-full bg-sky-500/15 px-2 py-0.5 font-mono uppercase text-sky-400"
                  >
                    {p}
                  </span>
                ))}
              </div>
            </div>
            <button
              type="button"
              onClick={() => void logoutCloud()}
              className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-rose-500/40 bg-rose-500/10 py-2 text-xs font-medium text-rose-400 transition hover:bg-rose-500/20"
            >
              <LogOut className="h-3.5 w-3.5" />
              <span>{tr('退出登录', 'Sign Out')}</span>
            </button>
          </div>
        ) : (
          <div className="mt-4 space-y-3">
            <div className={`grid grid-cols-3 gap-1 rounded-xl border p-1 text-[11px] ${borderClass}`}>
              {(
                [
                  { id: 'login_password', label: tr('密码登录', 'Password') },
                  { id: 'login_otp', label: tr('验证码登录', 'Email Code') },
                  { id: 'register', label: tr('邮箱注册', 'Sign Up') },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => {
                    setMode(tab.id);
                    setFeedback(null);
                  }}
                  className={`rounded-lg py-1.5 font-medium transition ${
                    mode === tab.id
                      ? 'bg-sky-500/20 text-sky-400'
                      : `${mutedText} hover:text-slate-200`
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <form onSubmit={(e) => void handleSubmit(e)} className="space-y-2.5">
              <div>
                <label className={`mb-1 block text-[11px] ${mutedText}`}>
                  {tr('邮箱地址', 'Email Address')}
                </label>
                <div className="relative">
                  <Mail className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 opacity-50" />
                  <input
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="architect@company.com"
                    className={`h-9 w-full rounded-lg border pl-8 pr-2.5 text-xs outline-none ${inputClass}`}
                  />
                </div>
              </div>

              {(mode === 'login_otp' || mode === 'register') && (
                <div>
                  <label className={`mb-1 block text-[11px] ${mutedText}`}>
                    {tr('6 位邮箱验证码', '6-Digit Code')}
                  </label>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      inputMode="numeric"
                      maxLength={6}
                      required
                      value={otpCode}
                      onChange={(e) => setOtpCode(e.target.value)}
                      placeholder="123456"
                      className={`h-9 flex-1 rounded-lg border px-2.5 font-mono text-xs tracking-widest outline-none ${inputClass}`}
                    />
                    <button
                      type="button"
                      disabled={busy || otpCooldown > 0}
                      onClick={() => void handleSendOtp()}
                      className="shrink-0 rounded-lg border border-sky-500/40 bg-sky-500/15 px-3 text-[11px] font-medium text-sky-400 transition hover:bg-sky-500/25 disabled:opacity-40"
                    >
                      {otpCooldown > 0
                        ? tr(`${otpCooldown}s 后重试`, `${otpCooldown}s`)
                        : tr('发送验证码', 'Send Code')}
                    </button>
                  </div>
                </div>
              )}

              {(mode === 'login_password' || mode === 'register') && (
                <div>
                  <label className={`mb-1 block text-[11px] ${mutedText}`}>
                    {tr('密码（至少 8 位）', 'Password (min 8 chars)')}
                  </label>
                  <div className="relative">
                    <KeyRound className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 opacity-50" />
                    <input
                      type="password"
                      required
                      minLength={8}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="••••••••"
                      className={`h-9 w-full rounded-lg border pl-8 pr-2.5 text-xs outline-none ${inputClass}`}
                    />
                  </div>
                </div>
              )}

              {mode === 'register' && (
                <div>
                  <label className={`mb-1 block text-[11px] ${mutedText}`}>
                    {tr('昵称（可选）', 'Display Name (Optional)')}
                  </label>
                  <input
                    type="text"
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    placeholder={tr('例如：架构师张三', 'e.g. Alex Chen')}
                    className={`h-9 w-full rounded-lg border px-2.5 text-xs outline-none ${inputClass}`}
                  />
                </div>
              )}

              {feedback !== null && (
                <div
                  className={`rounded-lg border px-2.5 py-2 text-[11px] ${
                    feedback.type === 'err'
                      ? 'border-rose-500/40 bg-rose-500/10 text-rose-400'
                      : 'border-emerald-500/40 bg-emerald-500/10 text-emerald-400'
                  }`}
                >
                  {feedback.text}
                </div>
              )}

              <button
                type="submit"
                disabled={busy}
                className="w-full rounded-xl bg-sky-500 py-2 text-xs font-semibold text-slate-950 transition hover:bg-sky-400 disabled:opacity-45"
              >
                {busy
                  ? tr('处理中…', 'Working…')
                  : mode === 'register'
                    ? tr('完成注册并登录', 'Create Account & Sign In')
                    : tr('登录', 'Sign In')}
              </button>
            </form>

            <div className="flex items-center gap-2 text-[10px] opacity-55">
              <div className={`h-px flex-1 ${isDark ? 'bg-white/15' : 'bg-slate-200'}`} />
              <span>{tr('或', 'OR')}</span>
              <div className={`h-px flex-1 ${isDark ? 'bg-white/15' : 'bg-slate-200'}`} />
            </div>

            <button
              type="button"
              disabled={busy}
              onClick={() => void handleGitHub()}
              className={`flex w-full items-center justify-center gap-2 rounded-xl border py-2 text-xs font-medium transition ${borderClass} ${
                isDark ? 'bg-white/[0.04] hover:bg-white/[0.08]' : 'bg-slate-50 hover:bg-slate-100'
              }`}
            >
              <Github className="h-4 w-4" />
              <span>{tr('使用 GitHub 登录', 'Continue with GitHub')}</span>
            </button>
          </div>
        )}

        {/* 底部官方认证说明：登录始终使用官方账号后端，云同步资源平台可在设置中按需替换 */}
        <div
          className={`mt-4 flex items-center gap-1.5 border-t pt-2.5 text-[10.5px] ${borderClass} ${mutedText}`}
        >
          <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
          <span>
            {tr(
              '账号登录由 ArchWeft 官方认证提供；云同步资源平台可在设置中自定义。',
              'Sign-in always uses Official ArchWeft Auth; sync resource platform can be customized in Settings.',
            )}
          </span>
        </div>
      </div>
    </div>
  );
}
