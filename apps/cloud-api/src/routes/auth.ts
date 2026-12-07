import { Hono } from 'hono';
import type {
  CloudAuthSessionPayload,
  CloudClientPlatform,
  EmailOtpPurpose,
} from '../../../../src/core/storage/cloudContract';
import type { CloudApiConfig } from '../config';
import {
  generateNumericOtp,
  hashPassword,
  randomUrlToken,
  sha256Hex,
  signAccessToken,
  verifyAccessToken,
  verifyPassword,
  verifyPkceS256,
} from '../crypto';
import type { EmailSender } from '../services/emailService';
import type { GitHubOAuthClient } from '../services/githubOAuth';
import { toPublicCloudUser, type CloudRepository, type StoredUserRecord } from '../store/types';

export interface AuthDeps {
  config: CloudApiConfig;
  store: CloudRepository;
  emailSender: EmailSender;
  githubOAuth: GitHubOAuthClient;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const VALID_PURPOSES: ReadonlySet<string> = new Set(['register', 'login', 'reset']);

function isAllowedDesktopLoopbackUri(uri: string): boolean {
  try {
    const parsed = new URL(uri);
    return (
      parsed.protocol === 'http:' &&
      (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost') &&
      parsed.port !== '' &&
      parsed.pathname === '/auth/callback'
    );
  } catch {
    return false;
  }
}

export function extractBearerToken(authHeader: string | undefined): string | null {
  if (!authHeader) return null;
  const match = /^Bearer\s+(\S+)$/i.exec(authHeader.trim());
  return match?.[1] ?? null;
}

export async function issueSessionPayload(
  deps: AuthDeps,
  user: StoredUserRecord,
  platform: CloudClientPlatform,
  deviceLabel: string,
): Promise<CloudAuthSessionPayload> {
  const refreshToken = randomUrlToken(36);
  await deps.store.createSession({
    userId: user.id,
    refreshTokenHash: sha256Hex(refreshToken),
    deviceLabel: deviceLabel.slice(0, 80) || 'ArchWeft Client',
    platform,
    ttlSeconds: deps.config.refreshTokenTtlSeconds,
  });
  const accessToken = signAccessToken(
    { sub: user.id, email: user.email },
    deps.config.jwtSecret,
    deps.config.accessTokenTtlSeconds,
  );
  return {
    user: toPublicCloudUser(user),
    accessToken,
    refreshToken,
    expiresInSeconds: deps.config.accessTokenTtlSeconds,
  };
}

export function createAuthRoutes(deps: AuthDeps): Hono {
  const router = new Hono();

  router.get('/providers', (c) => {
    return c.json({
      email: true,
      github: deps.githubOAuth.isConfigured(),
    });
  });

  router.post('/email/send-code', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const email = typeof body['email'] === 'string' ? body['email'].trim().toLowerCase() : '';
    const purposeRaw = typeof body['purpose'] === 'string' ? body['purpose'].trim() : 'login';

    if (!EMAIL_RE.test(email)) {
      return c.json({ error: 'Invalid email address' }, 400);
    }
    if (!VALID_PURPOSES.has(purposeRaw)) {
      return c.json({ error: 'Invalid OTP purpose; expected register | login | reset' }, 400);
    }
    const purpose = purposeRaw as EmailOtpPurpose;

    if (purpose === 'register') {
      const existing = await deps.store.findUserByEmail(email);
      if (existing !== null) {
        return c.json({ error: 'Email is already registered; please sign in instead.' }, 409);
      }
    }

    const allowed = await deps.store.checkAndMarkOtpRateLimit(
      email,
      deps.config.otpRateLimitSeconds,
    );
    if (!allowed) {
      return c.json(
        {
          error: `Please wait ${deps.config.otpRateLimitSeconds}s before requesting another code.`,
          code: 'E_OTP_RATE_LIMITED',
        },
        429,
      );
    }

    const code = generateNumericOtp(6);
    await deps.store.createEmailOtp({
      email,
      purpose,
      codeHash: sha256Hex(`${email}:${purpose}:${code}`),
      ttlSeconds: deps.config.otpTtlSeconds,
    });

    const delivery = await deps.emailSender.sendOtp(email, code, purpose);
    return c.json({
      ok: true,
      expiresInSeconds: deps.config.otpTtlSeconds,
      sentVia: delivery.sentVia,
    });
  });

  router.post('/email/register', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const email = typeof body['email'] === 'string' ? body['email'].trim().toLowerCase() : '';
    const code = typeof body['code'] === 'string' ? body['code'].trim() : '';
    const password = typeof body['password'] === 'string' ? body['password'] : '';
    const displayName =
      typeof body['displayName'] === 'string' ? body['displayName'].trim().slice(0, 64) : '';
    const platform: CloudClientPlatform = body['platform'] === 'desktop' ? 'desktop' : 'web';
    const deviceLabel = typeof body['deviceLabel'] === 'string' ? body['deviceLabel'] : 'ArchWeft';

    if (!EMAIL_RE.test(email)) {
      return c.json({ error: 'Invalid email address' }, 400);
    }
    if (!/^\d{6}$/.test(code)) {
      return c.json({ error: 'Verification code must be 6 digits' }, 400);
    }
    if (password.length < 8 || password.length > 128) {
      return c.json({ error: 'Password must be between 8 and 128 characters' }, 400);
    }

    const existing = await deps.store.findUserByEmail(email);
    if (existing !== null) {
      return c.json({ error: 'Email is already registered' }, 409);
    }

    const otpCheck = await deps.store.verifyAndConsumeEmailOtp({
      email,
      purpose: 'register',
      codeHash: sha256Hex(`${email}:register:${code}`),
      maxAttempts: 5,
    });
    if (!otpCheck.ok) {
      return c.json({ error: `Invalid or expired verification code (${otpCheck.reason})` }, 400);
    }

    const user = await deps.store.createUser({
      email,
      passwordHash: hashPassword(password),
      displayName: displayName || email.split('@')[0] || 'User',
      emailVerified: true,
    });
    const session = await issueSessionPayload(deps, user, platform, deviceLabel);
    return c.json(session, 201);
  });

  router.post('/email/login', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const email = typeof body['email'] === 'string' ? body['email'].trim().toLowerCase() : '';
    const password = typeof body['password'] === 'string' ? body['password'] : undefined;
    const code = typeof body['code'] === 'string' ? body['code'].trim() : undefined;
    const platform: CloudClientPlatform = body['platform'] === 'desktop' ? 'desktop' : 'web';
    const deviceLabel = typeof body['deviceLabel'] === 'string' ? body['deviceLabel'] : 'ArchWeft';

    if (!EMAIL_RE.test(email)) {
      return c.json({ error: 'Invalid email address' }, 400);
    }

    let user = await deps.store.findUserByEmail(email);

    if (code !== undefined && code !== '') {
      const otpCheck = await deps.store.verifyAndConsumeEmailOtp({
        email,
        purpose: 'login',
        codeHash: sha256Hex(`${email}:login:${code}`),
        maxAttempts: 5,
      });
      if (!otpCheck.ok) {
        return c.json({ error: `Invalid or expired login code (${otpCheck.reason})` }, 401);
      }
      if (user === null) {
        // 首次使用邮箱验证码登录自动创建已验证账号，减少摩擦
        user = await deps.store.createUser({
          email,
          passwordHash: null,
          displayName: email.split('@')[0] || 'User',
          emailVerified: true,
        });
      }
    } else if (password !== undefined && password !== '') {
      if (user === null || !verifyPassword(password, user.passwordHash)) {
        return c.json({ error: 'Invalid email or password' }, 401);
      }
    } else {
      return c.json({ error: 'Provide either password or 6-digit login code' }, 400);
    }

    const session = await issueSessionPayload(deps, user, platform, deviceLabel);
    return c.json(session, 200);
  });

  router.post('/refresh', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const refreshToken = typeof body['refreshToken'] === 'string' ? body['refreshToken'].trim() : '';
    if (refreshToken === '') {
      return c.json({ error: 'refreshToken is required' }, 400);
    }

    const currentHash = sha256Hex(refreshToken);
    const active = await deps.store.findActiveSessionByRefreshHash(currentHash);
    if (active === null) {
      return c.json({ error: 'Invalid or expired refresh token' }, 401);
    }
    const user = await deps.store.findUserById(active.userId);
    if (user === null) {
      return c.json({ error: 'User not found' }, 401);
    }

    // 轮换 Refresh Token，旧令牌立即失效防止重放
    const nextRefreshToken = randomUrlToken(36);
    await deps.store.rotateSessionRefreshToken(
      active.id,
      sha256Hex(nextRefreshToken),
      deps.config.refreshTokenTtlSeconds,
    );
    const accessToken = signAccessToken(
      { sub: user.id, email: user.email },
      deps.config.jwtSecret,
      deps.config.accessTokenTtlSeconds,
    );
    return c.json({
      user: toPublicCloudUser(user),
      accessToken,
      refreshToken: nextRefreshToken,
      expiresInSeconds: deps.config.accessTokenTtlSeconds,
    } satisfies CloudAuthSessionPayload);
  });

  router.post('/logout', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const refreshToken = typeof body['refreshToken'] === 'string' ? body['refreshToken'].trim() : '';
    if (refreshToken !== '') {
      await deps.store.revokeSessionByRefreshHash(sha256Hex(refreshToken));
    }
    return c.json({ ok: true });
  });

  router.get('/me', async (c) => {
    const token = extractBearerToken(c.req.header('Authorization'));
    if (token === null) {
      return c.json({ error: 'Missing Authorization Bearer token' }, 401);
    }
    const claims = verifyAccessToken(token, deps.config.jwtSecret);
    if (claims === null) {
      return c.json({ error: 'Invalid or expired access token' }, 401);
    }
    const user = await deps.store.findUserById(claims.sub);
    if (user === null) {
      return c.json({ error: 'User not found' }, 401);
    }
    return c.json({ user: toPublicCloudUser(user) });
  });

  // GitHub OAuth: 统一支持 Web 跳转与 Tauri 桌面端回环端口 + PKCE
  router.get('/github/start', async (c) => {
    if (!deps.githubOAuth.isConfigured()) {
      return c.json({ error: 'GitHub OAuth is not configured on this server.' }, 503);
    }
    const mode = c.req.query('mode') === 'desktop' ? 'desktop' : 'web';
    const redirectUriParam = c.req.query('redirect_uri')?.trim() ?? '';
    const codeChallenge = c.req.query('code_challenge')?.trim();

    let redirectUri = deps.config.publicWebUrl;
    if (mode === 'desktop') {
      if (!isAllowedDesktopLoopbackUri(redirectUriParam)) {
        return c.json({ error: 'Desktop OAuth requires a valid http://127.0.0.1:<port>/auth/callback redirect_uri' }, 400);
      }
      if (codeChallenge === undefined || codeChallenge.length < 32) {
        return c.json({ error: 'Desktop OAuth requires PKCE S256 code_challenge' }, 400);
      }
      redirectUri = redirectUriParam;
    }

    const state = randomUrlToken(24);
    await deps.store.putOAuthState(
      state,
      {
        mode,
        redirectUri,
        ...(codeChallenge !== undefined ? { codeChallenge } : {}),
        createdAt: Date.now(),
      },
      300,
    );

    return c.redirect(deps.githubOAuth.buildAuthorizeUrl(state), 302);
  });

  router.get('/github/callback', async (c) => {
    const code = c.req.query('code')?.trim() ?? '';
    const state = c.req.query('state')?.trim() ?? '';
    if (code === '' || state === '') {
      return c.json({ error: 'Missing GitHub OAuth code or state' }, 400);
    }
    const stateRec = await deps.store.takeOAuthState(state);
    if (stateRec === null) {
      return c.json({ error: 'Invalid or expired OAuth state (CSRF protection)' }, 400);
    }

    const profile = await deps.githubOAuth.exchangeCodeForProfile(code);
    let user = await deps.store.findUserByOAuth('github', profile.providerUserId);
    if (user === null) {
      const byEmail = await deps.store.findUserByEmail(profile.email);
      if (byEmail !== null) {
        user = await deps.store.linkOAuthAccount({
          userId: byEmail.id,
          provider: 'github',
          providerUserId: profile.providerUserId,
          login: profile.login,
          email: profile.email,
          avatarUrl: profile.avatarUrl,
        });
      } else {
        const created = await deps.store.createUser({
          email: profile.email,
          passwordHash: null,
          displayName: profile.displayName,
          avatarUrl: profile.avatarUrl,
          emailVerified: true,
        });
        user = await deps.store.linkOAuthAccount({
          userId: created.id,
          provider: 'github',
          providerUserId: profile.providerUserId,
          login: profile.login,
          email: profile.email,
          avatarUrl: profile.avatarUrl,
        });
      }
    }

    const exchangeCode = randomUrlToken(24);
    await deps.store.putOAuthExchangeCode(
      exchangeCode,
      {
        userId: user.id,
        platform: stateRec.mode,
        ...(stateRec.codeChallenge !== undefined ? { codeChallenge: stateRec.codeChallenge } : {}),
        createdAt: Date.now(),
      },
      120,
    );

    const target = new URL(stateRec.redirectUri);
    target.searchParams.set('auth_code', exchangeCode);
    return c.redirect(target.toString(), 302);
  });

  router.post('/github/exchange', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const code = typeof body['code'] === 'string' ? body['code'].trim() : '';
    const codeVerifier =
      typeof body['codeVerifier'] === 'string' ? body['codeVerifier'].trim() : undefined;
    const deviceLabel = typeof body['deviceLabel'] === 'string' ? body['deviceLabel'] : 'ArchWeft';

    if (code === '') {
      return c.json({ error: 'code is required' }, 400);
    }
    const rec = await deps.store.takeOAuthExchangeCode(code);
    if (rec === null) {
      return c.json({ error: 'Invalid or expired OAuth exchange code' }, 401);
    }
    if (rec.codeChallenge !== undefined) {
      if (codeVerifier === undefined || !verifyPkceS256(codeVerifier, rec.codeChallenge)) {
        return c.json({ error: 'PKCE code_verifier verification failed' }, 401);
      }
    }
    const user = await deps.store.findUserById(rec.userId);
    if (user === null) {
      return c.json({ error: 'User not found' }, 401);
    }
    const session = await issueSessionPayload(deps, user, rec.platform, deviceLabel);
    return c.json(session, 200);
  });

  return router;
}
