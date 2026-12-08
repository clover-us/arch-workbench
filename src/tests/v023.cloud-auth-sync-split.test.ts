import { afterEach, describe, expect, it, vi } from 'vitest';
import { serializeWorkspace } from '../core/engine/serializer';
import { createSeedWorkspace } from '../core/schema/seedWorkspace';
import { useWorkspaceStore } from '../store/useWorkspaceStore';
import {
  CloudApiClient,
  computeWorkspaceFilesHash,
  OFFICIAL_AUTH_API_URL,
  OFFICIAL_CLOUD_API_URL,
} from '../utils/cloudClient';

describe('CloudApiClient · 官方认证固定与云同步资源平台可替换隔离', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('切换自有同步源并配置自有源令牌后，所有鉴权请求仍只发往官方后端（且绝不泄露同步令牌）', async () => {
    const called: Array<{ url: string; syncToken: string | null }> = [];
    const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const headers = (init?.headers ?? {}) as Record<string, string>;
      called.push({ url, syncToken: headers['X-ArchWeft-Sync-Token'] ?? null });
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
    client.setSyncResourceToken('ent_secret_tok_99');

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

    expect(called).toEqual([
      { url: `${OFFICIAL_AUTH_API_URL}/api/v1/auth/providers`, syncToken: null },
      { url: `${OFFICIAL_AUTH_API_URL}/api/v1/auth/email/login`, syncToken: null },
      { url: `${OFFICIAL_AUTH_API_URL}/api/v1/auth/me`, syncToken: null },
      { url: 'https://sync.enterprise.internal:9443/api/v1/projects', syncToken: 'ent_secret_tok_99' },
      { url: 'https://sync.enterprise.internal:9443/api/v1/share/demo', syncToken: 'ent_secret_tok_99' },
      // 第三方 ?cloud= 分享链接 override 绝不泄露用户的自有源访问令牌
      { url: 'https://partner.sync.example/api/v1/share/demo', syncToken: null },
      { url: `${OFFICIAL_AUTH_API_URL}/api/v1/auth/logout`, syncToken: null },
    ]);
    // 一次性分享 override 不污染已配置的同步源地址
    expect(client.getSyncServerUrl()).toBe('https://sync.enterprise.internal:9443');
  });

  it('computeWorkspaceFilesHash 确定性感知修改，且 409 云端冲突支持直接拉起 Visual Diff', async () => {
    const ws1 = createSeedWorkspace();
    const ws2 = structuredClone(ws1);
    ws2.config.name = 'Remote Cloud Modified';

    const f1 = serializeWorkspace(ws1);
    const f2 = serializeWorkspace(ws2);
    expect(computeWorkspaceFilesHash(f1)).toBe(computeWorkspaceFilesHash({ ...f1 }));
    expect(computeWorkspaceFilesHash(f1)).not.toBe(computeWorkspaceFilesHash(f2));

    // 注入 409 冲突状态并触发 compareCloudConflictVisualDiff
    useWorkspaceStore.setState((prev) => ({
      workspace: ws1,
      cloud: {
        ...prev.cloud,
        syncStatus: 'conflict',
        syncConflict: {
          serverRevision: 7,
          serverFiles: f2,
        },
      },
    }));

    await useWorkspaceStore.getState().compareCloudConflictVisualDiff();
    const vd = useWorkspaceStore.getState().visualDiff;
    expect(vd.active).toBe(true);
    expect(vd.baseRef).toBe('__cloud_conflict__');
    expect(vd.baseWorkspace?.config.name).toBe('Remote Cloud Modified');

    // 清理测试状态
    useWorkspaceStore.getState().closeVisualDiff();
    useWorkspaceStore.setState((prev) => ({
      cloud: { ...prev.cloud, syncStatus: 'idle', syncConflict: null },
    }));
  });
});
