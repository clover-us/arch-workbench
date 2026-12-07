import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CloudApiClient,
  OFFICIAL_AUTH_API_URL,
  OFFICIAL_CLOUD_API_URL,
} from '../utils/cloudClient';

describe('CloudApiClient · 官方认证固定与云同步资源平台可替换隔离', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('切换自有同步源后，所有账号登录/鉴权请求仍严格发往官方认证后端，仅项目与分享请求发往自有资源源', async () => {
    const calledUrls: string[] = [];
    const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      calledUrls.push(url);
      if (url.endsWith('/api/v1/auth/providers')) {
        return new Response(JSON.stringify({ email: true, github: true }), { status: 200 });
      }
      if (url.endsWith('/api/v1/auth/email/login')) {
        return new Response(
          JSON.stringify({
            user: {
              id: 'u_1',
              email: 'dev@archweft.dev',
              displayName: 'Dev',
              avatarUrl: null,
              emailVerified: true,
              githubLinked: false,
            },
            accessToken: 'tok_access_1',
            refreshToken: 'tok_refresh_1',
            expiresInSeconds: 900,
          }),
          { status: 200 },
        );
      }
      if (url.endsWith('/api/v1/auth/me')) {
        return new Response(
          JSON.stringify({
            user: {
              id: 'u_1',
              email: 'dev@archweft.dev',
              displayName: 'Dev',
              avatarUrl: null,
              emailVerified: true,
              githubLinked: false,
            },
          }),
          { status: 200 },
        );
      }
      if (url.endsWith('/api/v1/projects')) {
        return new Response(JSON.stringify({ projects: [] }), { status: 200 });
      }
      if (url.includes('/api/v1/share/')) {
        return new Response(
          JSON.stringify({
            slug: 'demo',
            title: 'Demo',
            projectName: 'Demo',
            revision: 1,
            pinned: true,
            expiresAt: null,
            files: {},
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });
    vi.stubGlobal('fetch', mockFetch);

    const client = new CloudApiClient(OFFICIAL_CLOUD_API_URL);
    client.setSyncServerUrl('https://sync.enterprise.internal:9443');

    expect(client.getAuthServerUrl()).toBe(OFFICIAL_AUTH_API_URL);
    expect(client.getSyncServerUrl()).toBe('https://sync.enterprise.internal:9443');

    await client.getAuthProviders();
    await client.loginWithEmail({
      email: 'dev@archweft.dev',
      password: 'Password#2026',
      platform: 'desktop',
    });
    await client.getMe();
    await client.listProjects();
    await client.fetchPublicShare('demo');
    await client.fetchPublicShare('demo', 'https://partner.sync.example');
    await client.logout();

    expect(calledUrls).toEqual([
      `${OFFICIAL_AUTH_API_URL}/api/v1/auth/providers`,
      `${OFFICIAL_AUTH_API_URL}/api/v1/auth/email/login`,
      `${OFFICIAL_AUTH_API_URL}/api/v1/auth/me`,
      'https://sync.enterprise.internal:9443/api/v1/projects',
      'https://sync.enterprise.internal:9443/api/v1/share/demo',
      'https://partner.sync.example/api/v1/share/demo',
      `${OFFICIAL_AUTH_API_URL}/api/v1/auth/logout`,
    ]);
    // 一次性分享 override 不污染已配置的同步源地址
    expect(client.getSyncServerUrl()).toBe('https://sync.enterprise.internal:9443');
  });
});
