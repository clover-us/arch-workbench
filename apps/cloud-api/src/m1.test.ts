import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { describe, it } from 'node:test';
import { serializeWorkspace } from '../../../src/core/engine/serializer';
import { createSeedWorkspace } from '../../../src/core/schema/seedWorkspace';
import type {
  CloudAuthSessionPayload,
  CloudProjectSnapshot,
  CloudPublicSharePayload,
  CloudPushConflictPayload,
  CloudShareLink,
} from '../../../src/core/storage/cloudContract';
import { createCloudApiApp } from './app';
import { loadCloudApiConfig } from './config';
import type { EmailDelivery, EmailSender } from './services/emailService';
import type { GitHubOAuthClient } from './services/githubOAuth';
import { InMemoryCloudStore } from './store/memoryStore';

function createTestCloudApp() {
  const deliveries: EmailDelivery[] = [];
  const config = loadCloudApiConfig({
    JWT_SECRET: 'test-jwt-secret-minimum-32-chars-ok',
    PUBLIC_API_URL: 'https://api.archweft.test',
    PUBLIC_WEB_URL: 'https://app.archweft.test',
    GITHUB_CLIENT_ID: 'gh_test_id',
    GITHUB_CLIENT_SECRET: 'gh_test_secret',
  });
  const store = new InMemoryCloudStore();
  const emailSender: EmailSender = {
    async sendOtp(to, code, purpose) {
      const rec: EmailDelivery = { to, code, purpose, sentVia: 'console' };
      deliveries.push(rec);
      return rec;
    },
  };
  const githubOAuth: GitHubOAuthClient = {
    isConfigured: () => true,
    buildAuthorizeUrl: (state) =>
      `https://github.com/login/oauth/authorize?client_id=gh_test_id&state=${encodeURIComponent(state)}`,
    exchangeCodeForProfile: async (code) => {
      if (code !== 'gh_valid_code') {
        throw new Error('Invalid GitHub code');
      }
      return {
        providerUserId: '424242',
        login: 'octo-architect',
        displayName: 'Octo Architect',
        email: 'octo@archweft.dev',
        avatarUrl: 'https://avatars.githubusercontent.com/u/424242',
      };
    },
  };

  const app = createCloudApiApp({ config, store, emailSender, githubOAuth });
  return { app, deliveries, store };
}

async function reqJson<T>(
  app: ReturnType<typeof createCloudApiApp>,
  path: string,
  options: { method?: string; token?: string; body?: unknown } = {},
): Promise<{ status: number; data: T }> {
  const headers: Record<string, string> = {};
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  if (options.token !== undefined) headers['Authorization'] = `Bearer ${options.token}`;
  const res = await app.request(path, {
    method: options.method ?? 'GET',
    headers,
    ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
  });
  const data = (await res.json()) as T;
  return { status: res.status, data };
}

describe('ArchWeft Cloud M1 API Integration', () => {
  it('email OTP rate-limit, registration, password login, refresh rotation & logout', async () => {
    const { app, deliveries } = createTestCloudApp();

    const send1 = await reqJson<{ ok: boolean }>(app, '/api/v1/auth/email/send-code', {
      method: 'POST',
      body: { email: 'alice@example.com', purpose: 'register' },
    });
    assert.equal(send1.status, 200);
    assert.equal(deliveries.length, 1);
    const otpCode = deliveries[0]!.code;

    const send2 = await reqJson<{ code: string }>(app, '/api/v1/auth/email/send-code', {
      method: 'POST',
      body: { email: 'alice@example.com', purpose: 'register' },
    });
    assert.equal(send2.status, 429);
    assert.equal(send2.data.code, 'E_OTP_RATE_LIMITED');

    const reg = await reqJson<CloudAuthSessionPayload>(app, '/api/v1/auth/email/register', {
      method: 'POST',
      body: {
        email: 'alice@example.com',
        code: otpCode,
        password: 'StrongPassword#2026',
        displayName: 'Alice Architect',
      },
    });
    assert.equal(reg.status, 201);
    assert.equal(reg.data.user.email, 'alice@example.com');
    assert.equal(reg.data.user.emailVerified, true);

    const me = await reqJson<{ user: { email: string } }>(app, '/api/v1/auth/me', {
      token: reg.data.accessToken,
    });
    assert.equal(me.status, 200);
    assert.equal(me.data.user.email, 'alice@example.com');

    const login = await reqJson<CloudAuthSessionPayload>(app, '/api/v1/auth/email/login', {
      method: 'POST',
      body: { email: 'alice@example.com', password: 'StrongPassword#2026' },
    });
    assert.equal(login.status, 200);

    const oldRefresh = login.data.refreshToken;
    const rotated = await reqJson<CloudAuthSessionPayload>(app, '/api/v1/auth/refresh', {
      method: 'POST',
      body: { refreshToken: oldRefresh },
    });
    assert.equal(rotated.status, 200);
    assert.notEqual(rotated.data.refreshToken, oldRefresh);

    const replay = await reqJson<{ error: string }>(app, '/api/v1/auth/refresh', {
      method: 'POST',
      body: { refreshToken: oldRefresh },
    });
    assert.equal(replay.status, 401);

    await reqJson(app, '/api/v1/auth/logout', {
      method: 'POST',
      body: { refreshToken: rotated.data.refreshToken },
    });
    const afterLogout = await reqJson(app, '/api/v1/auth/refresh', {
      method: 'POST',
      body: { refreshToken: rotated.data.refreshToken },
    });
    assert.equal(afterLogout.status, 401);
  });

  it('GitHub OAuth desktop loopback PKCE flow verifies code_verifier and one-time exchange code', async () => {
    const { app } = createTestCloudApp();
    const verifier = crypto.randomBytes(32).toString('base64url');
    const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');

    const startRes = await app.request(
      `/api/v1/auth/github/start?mode=desktop&redirect_uri=${encodeURIComponent('http://127.0.0.1:45123/auth/callback')}&code_challenge=${encodeURIComponent(challenge)}`,
    );
    assert.equal(startRes.status, 302);
    const state = new URL(startRes.headers.get('location') ?? '').searchParams.get('state') ?? '';
    assert.ok(state.length > 10);

    const cbRes = await app.request(
      `/api/v1/auth/github/callback?code=gh_valid_code&state=${encodeURIComponent(state)}`,
    );
    assert.equal(cbRes.status, 302);
    const loopbackUrl = new URL(cbRes.headers.get('location') ?? '');
    assert.equal(loopbackUrl.origin, 'http://127.0.0.1:45123');
    const authCode = loopbackUrl.searchParams.get('auth_code') ?? '';
    assert.ok(authCode.length > 10);

    const badExchange = await reqJson<{ error: string }>(app, '/api/v1/auth/github/exchange', {
      method: 'POST',
      body: { code: authCode, codeVerifier: 'wrong-verifier-1234567890' },
    });
    assert.equal(badExchange.status, 401);

    const start2 = await app.request(
      `/api/v1/auth/github/start?mode=desktop&redirect_uri=${encodeURIComponent('http://127.0.0.1:45123/auth/callback')}&code_challenge=${encodeURIComponent(challenge)}`,
    );
    const state2 = new URL(start2.headers.get('location') ?? '').searchParams.get('state') ?? '';
    const cb2 = await app.request(
      `/api/v1/auth/github/callback?code=gh_valid_code&state=${encodeURIComponent(state2)}`,
    );
    const authCode2 = new URL(cb2.headers.get('location') ?? '').searchParams.get('auth_code') ?? '';

    const okExchange = await reqJson<CloudAuthSessionPayload>(app, '/api/v1/auth/github/exchange', {
      method: 'POST',
      body: { code: authCode2, codeVerifier: verifier },
    });
    assert.equal(okExchange.status, 200);
    assert.equal(okExchange.data.user.email, 'octo@archweft.dev');
    assert.ok(okExchange.data.user.providers.includes('github'));
  });

  it('cloud project sync enforces src/core Hard Error block, 409 optimistic lock, and read-only share lifecycle', async () => {
    const { app, deliveries } = createTestCloudApp();

    await reqJson(app, '/api/v1/auth/email/send-code', {
      method: 'POST',
      body: { email: 'bob@example.com', purpose: 'register' },
    });
    const reg = await reqJson<CloudAuthSessionPayload>(app, '/api/v1/auth/email/register', {
      method: 'POST',
      body: {
        email: 'bob@example.com',
        code: deliveries[0]!.code,
        password: 'BobPassword#2026',
      },
    });
    const token = reg.data.accessToken;

    // 1. Cyclic parentId Hard Error -> 422 blocked
    const brokenWs = createSeedWorkspace();
    brokenWs.model.entities['dom_trade']!.parentId = 'svc_order';
    const brokenRes = await reqJson<{ code: string }>(app, '/api/v1/projects', {
      method: 'POST',
      token,
      body: { name: 'Broken Cycle', files: serializeWorkspace(brokenWs) },
    });
    assert.equal(brokenRes.status, 422);
    assert.equal(brokenRes.data.code, 'E_CONTRACT_HARD_ERROR');

    // 2. Valid workspace upload -> rev 1
    const ws1 = createSeedWorkspace();
    const created = await reqJson<CloudProjectSnapshot>(app, '/api/v1/projects', {
      method: 'POST',
      token,
      body: { name: 'Commerce Cloud', files: serializeWorkspace(ws1) },
    });
    assert.equal(created.status, 201);
    assert.equal(created.data.revision, 1);
    const projectId = created.data.project.id;

    // 3. Create pinned (rev 1) and live shares
    const pinnedShare = await reqJson<{ share: CloudShareLink; shareUrl: string }>(
      app,
      `/api/v1/projects/${projectId}/shares`,
      {
        method: 'POST',
        token,
        body: { title: 'Frozen v1 Snapshot', pinCurrentRevision: true, expiresInDays: 7 },
      },
    );
    assert.equal(pinnedShare.status, 201);
    assert.equal(pinnedShare.data.share.pinnedRevision, 1);

    const liveShare = await reqJson<{ share: CloudShareLink }>(
      app,
      `/api/v1/projects/${projectId}/shares`,
      {
        method: 'POST',
        token,
        body: { title: 'Live Architecture', pinCurrentRevision: false },
      },
    );
    assert.equal(liveShare.status, 201);

    // 4. Push rev 2
    const ws2 = structuredClone(ws1);
    ws2.config.name = 'Commerce Cloud v2';
    const pushed = await reqJson<CloudProjectSnapshot>(
      app,
      `/api/v1/projects/${projectId}/snapshot`,
      {
        method: 'PUT',
        token,
        body: { baseRevision: 1, name: 'Commerce Cloud v2', files: serializeWorkspace(ws2) },
      },
    );
    assert.equal(pushed.status, 200);
    assert.equal(pushed.data.revision, 2);

    // 5. Stale baseRevision: 1 -> 409 Conflict
    const conflict = await reqJson<CloudPushConflictPayload>(
      app,
      `/api/v1/projects/${projectId}/snapshot`,
      {
        method: 'PUT',
        token,
        body: { baseRevision: 1, files: serializeWorkspace(ws1) },
      },
    );
    assert.equal(conflict.status, 409);
    assert.equal(conflict.data.code, 'E_REVISION_CONFLICT');
    assert.equal(conflict.data.serverRevision, 2);

    // 6. Public shares: pinned stays rev 1, live follows rev 2, zero owner email leakage
    const pubPinned = await reqJson<CloudPublicSharePayload>(
      app,
      `/api/v1/share/${pinnedShare.data.share.slug}`,
    );
    assert.equal(pubPinned.status, 200);
    assert.equal(pubPinned.data.revision, 1);
    assert.ok(!JSON.stringify(pubPinned.data).includes('bob@example.com'));

    const pubLive = await reqJson<CloudPublicSharePayload>(
      app,
      `/api/v1/share/${liveShare.data.share.slug}`,
    );
    assert.equal(pubLive.status, 200);
    assert.equal(pubLive.data.revision, 2);

    // 7. Revoke live share -> 404
    const revoked = await reqJson(
      app,
      `/api/v1/projects/${projectId}/shares/${liveShare.data.share.id}`,
      { method: 'DELETE', token },
    );
    assert.equal(revoked.status, 200);
    const afterRevoke = await reqJson(app, `/api/v1/share/${liveShare.data.share.slug}`);
    assert.equal(afterRevoke.status, 404);
  });

  it('RS256 Official Auth exposes /.well-known/jwks.json and self-hosted sync node verifies without shared secret', async () => {
    const noopGithub: GitHubOAuthClient = {
      isConfigured: () => false,
      buildAuthorizeUrl: () => '',
      exchangeCodeForProfile: async () => {
        throw new Error('unused');
      },
    };
    const officialDeliveries: EmailDelivery[] = [];
    const officialEmail: EmailSender = {
      async sendOtp(to, code, purpose) {
        const rec: EmailDelivery = { to, code, purpose, sentVia: 'console' };
        officialDeliveries.push(rec);
        return rec;
      },
    };

    // 1. 官方认证节点启用 RS256（独立密钥，绝不共享给自有源）
    const officialConfig = loadCloudApiConfig({
      JWT_ALG: 'RS256',
      JWT_SECRET: 'official-only-secret-never-shared',
    });
    const officialApp = createCloudApiApp({
      config: officialConfig,
      store: new InMemoryCloudStore(),
      emailSender: officialEmail,
      githubOAuth: noopGithub,
    });

    const jwksRes = await reqJson<{ keys: Array<{ kty: string; alg: string; kid: string }> }>(
      officialApp,
      '/.well-known/jwks.json',
    );
    assert.equal(jwksRes.status, 200);
    assert.equal(jwksRes.data.keys.length, 1);
    assert.equal(jwksRes.data.keys[0]?.alg, 'RS256');

    // 在官方节点完成注册拿到 RS256 accessToken
    await reqJson(officialApp, '/api/v1/auth/email/send-code', {
      method: 'POST',
      body: { email: 'corp@example.com', purpose: 'register' },
    });
    const otp = officialDeliveries[0]!.code;
    const reg = await reqJson<CloudAuthSessionPayload>(officialApp, '/api/v1/auth/email/register', {
      method: 'POST',
      body: { email: 'corp@example.com', code: otp, password: 'CorpPassword#2026' },
    });
    assert.equal(reg.status, 201);
    const officialToken = reg.data.accessToken;

    // 2. 独立部署的企业自有同步资源节点：完全不同的 JWT_SECRET，仅配置 AUTH_JWKS_URL + SYNC_RESOURCE_TOKEN
    const selfHostedConfig = loadCloudApiConfig({
      JWT_ALG: 'HS256',
      JWT_SECRET: 'totally-different-self-hosted-secret',
      AUTH_JWKS_URL: 'https://cloud.archweft.com/.well-known/jwks.json',
      SYNC_RESOURCE_TOKEN: 'ent_sync_token_2026',
    });
    const selfHostedApp = createCloudApiApp({
      config: selfHostedConfig,
      store: new InMemoryCloudStore(),
      emailSender: officialEmail,
      githubOAuth: noopGithub,
      jwksFetchImpl: async () => {
        const res = await officialApp.request('/.well-known/jwks.json');
        return new Response(await res.text(), {
          status: res.status,
          headers: { 'Content-Type': 'application/json' },
        });
      },
    });

    // 缺少 X-ArchWeft-Sync-Token -> 401
    const noSyncTok = await selfHostedApp.request('/api/v1/projects', {
      headers: { Authorization: `Bearer ${officialToken}` },
    });
    assert.equal(noSyncTok.status, 401);

    // 携带官方 RS256 Token + 自有源同步令牌 -> 自动通过 JWKS 验签并创建影子用户与云端项目
    const ws = createSeedWorkspace();
    const createOnCustom = await selfHostedApp.request('/api/v1/projects', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${officialToken}`,
        'X-ArchWeft-Sync-Token': 'ent_sync_token_2026',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ name: 'Self-Hosted Enterprise Arch', files: serializeWorkspace(ws) }),
    });
    assert.equal(createOnCustom.status, 201);
    const createdSnap = (await createOnCustom.json()) as CloudProjectSnapshot;
    assert.equal(createdSnap.project.name, 'Self-Hosted Enterprise Arch');

    const listOnCustom = await selfHostedApp.request('/api/v1/projects', {
      headers: {
        Authorization: `Bearer ${officialToken}`,
        'X-ArchWeft-Sync-Token': 'ent_sync_token_2026',
      },
    });
    assert.equal(listOnCustom.status, 200);
    const listed = (await listOnCustom.json()) as { projects: Array<{ id: string }> };
    assert.equal(listed.projects.length, 1);
    assert.equal(listed.projects[0]?.id, createdSnap.project.id);
  });
});
