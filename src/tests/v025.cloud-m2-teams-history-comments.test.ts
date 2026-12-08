import { afterEach, describe, expect, it, vi } from 'vitest';
import { serializeWorkspace } from '../core/engine/serializer';
import { createSeedWorkspace } from '../core/schema/seedWorkspace';
import { useWorkspaceStore } from '../store/useWorkspaceStore';
import {
  CloudApiClient,
  OFFICIAL_AUTH_API_URL,
  OFFICIAL_CLOUD_API_URL,
} from '../utils/cloudClient';

describe('Cloud M2 · 团队空间、历史版本 Visual Diff 与评审评论契约', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('所有 M2 团队/历史/回滚/评论接口严格路由到自有同步资源平台并携带同步令牌，绝不触碰官方认证后端', async () => {
    const called: Array<{ method: string; url: string; syncToken: string | null }> = [];
    const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      const headers = (init?.headers ?? {}) as Record<string, string>;
      called.push({ method, url, syncToken: headers['X-ArchWeft-Sync-Token'] ?? null });

      if (url.endsWith('/api/v1/orgs') && method === 'GET') {
        return new Response(JSON.stringify({ orgs: [] }), { status: 200 });
      }
      if (url.endsWith('/api/v1/orgs') && method === 'POST') {
        return new Response(
          JSON.stringify({
            org: {
              id: 'org_1',
              name: 'Platform',
              slug: 'platform-abc',
              role: 'owner',
              memberCount: 1,
              projectCount: 0,
              createdAt: '2026-12-08T00:00:00Z',
            },
          }),
          { status: 201 },
        );
      }
      if (url.includes('/invites') && method === 'POST') {
        return new Response(
          JSON.stringify({
            invite: {
              id: 'inv_1',
              orgId: 'org_1',
              code: 'aw_inv_demo',
              role: 'editor',
              email: null,
              maxUses: 10,
              usedCount: 0,
              expiresAt: null,
              revokedAt: null,
              createdAt: '2026-12-08T00:00:00Z',
            },
          }),
          { status: 201 },
        );
      }
      if (url.includes('/revisions?')) {
        return new Response(JSON.stringify({ revisions: [] }), { status: 200 });
      }
      if (url.endsWith('/rollback')) {
        return new Response(
          JSON.stringify({
            error: 'Revision conflict',
            code: 'E_REVISION_CONFLICT',
            serverRevision: 5,
            serverFiles: {},
          }),
          { status: 409 },
        );
      }
      if (url.includes('/comments') && method === 'POST') {
        return new Response(
          JSON.stringify({
            comment: {
              id: 'c_1',
              projectId: 'p_1',
              targetType: 'entity',
              targetId: 'svc_order',
              authorUserId: 'u_1',
              authorName: 'Architect',
              parentCommentId: null,
              body: 'Add circuit breaker',
              status: 'open',
              resolvedByUserId: null,
              resolvedAt: null,
              createdAt: '2026-12-08T00:00:00Z',
              updatedAt: '2026-12-08T00:00:00Z',
            },
          }),
          { status: 201 },
        );
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });
    vi.stubGlobal('fetch', mockFetch);

    const client = new CloudApiClient(
      'https://sync.team.internal:8443',
      {
        user: {
          id: 'u_1',
          email: 'arch@team.internal',
          displayName: 'Architect',
          emailVerified: true,
          providers: ['email'],
          createdAt: '2026-12-08T00:00:00Z',
        },
        accessToken: 'tok_rs256_demo',
        refreshToken: 'ref_1',
      },
      OFFICIAL_AUTH_API_URL,
      'team_sync_secret_2026',
    );
    expect(client.getAuthServerUrl()).toBe(OFFICIAL_AUTH_API_URL);
    expect(client.getSyncServerUrl()).not.toBe(OFFICIAL_CLOUD_API_URL);

    await client.listOrgs();
    await client.createOrg('Platform');
    await client.createOrgInvite('org_1', { role: 'editor' });
    await client.listProjectRevisions('p_1');
    const rb = await client.rollbackProject({
      projectId: 'p_1',
      targetRevision: 1,
      baseRevision: 3,
    });
    expect(rb.ok).toBe(false);
    if (!rb.ok) {
      expect(rb.conflict.serverRevision).toBe(5);
    }
    await client.createProjectComment({
      projectId: 'p_1',
      targetType: 'entity',
      targetId: 'svc_order',
      body: 'Add circuit breaker',
    });

    for (const c of called) {
      expect(c.url.startsWith('https://sync.team.internal:8443/api/v1/')).toBe(true);
      expect(c.syncToken).toBe('team_sync_secret_2026');
    }
  });

  it('__cloud_revision__ 合成基线支持将任意云端历史版本注入画布 Visual Diff 引擎', async () => {
    const wsCur = createSeedWorkspace();
    const wsOld = structuredClone(wsCur);
    wsOld.config.name = 'Cloud Historical Rev 1';

    const oldFiles = serializeWorkspace(wsOld);
    useWorkspaceStore.setState((prev) => ({
      workspace: wsCur,
      cloud: {
        ...prev.cloud,
        diffCloudRevisionSnapshot: {
          projectId: 'proj_1',
          revision: 1,
          authorUserId: 'u_1',
          authorName: 'Alice',
          message: 'Initial upload',
          createdAt: '2026-12-08T00:00:00Z',
          files: oldFiles,
        },
      },
    }));

    await useWorkspaceStore.getState().openVisualDiff('__cloud_revision__');
    const vd = useWorkspaceStore.getState().visualDiff;
    expect(vd.active).toBe(true);
    expect(vd.baseRef).toBe('__cloud_revision__');
    expect(vd.baseWorkspace?.config.name).toBe('Cloud Historical Rev 1');

    // 清理测试状态
    useWorkspaceStore.getState().closeVisualDiff();
    useWorkspaceStore.setState((prev) => ({
      cloud: { ...prev.cloud, diffCloudRevisionSnapshot: null },
    }));
  });

  it('并发 401 响应仅触发单飞刷新（single-flight），绝不竞态轮换误清官方登录态', async () => {
    let refreshCount = 0;
    const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const headers = (init?.headers ?? {}) as Record<string, string>;
      if (url.endsWith('/api/v1/auth/refresh')) {
        refreshCount += 1;
        await new Promise((r) => setTimeout(r, 15));
        return new Response(
          JSON.stringify({
            user: {
              id: 'u_1',
              email: 'arch@team.internal',
              displayName: 'Architect',
              emailVerified: true,
              providers: ['email'],
              createdAt: '2026-12-08T00:00:00Z',
            },
            accessToken: 'tok_new_2',
            refreshToken: 'ref_new_2',
            expiresInSeconds: 900,
          }),
          { status: 200 },
        );
      }
      if (headers['Authorization'] === 'Bearer tok_expired_1') {
        return new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401 });
      }
      if (url.endsWith('/api/v1/orgs')) {
        return new Response(JSON.stringify({ orgs: [] }), { status: 200 });
      }
      return new Response(JSON.stringify({ projects: [] }), { status: 200 });
    });
    vi.stubGlobal('fetch', mockFetch);

    const client = new CloudApiClient(
      'https://sync.team.internal:8443',
      {
        user: {
          id: 'u_1',
          email: 'arch@team.internal',
          displayName: 'Architect',
          emailVerified: true,
          providers: ['email'],
          createdAt: '2026-12-08T00:00:00Z',
        },
        accessToken: 'tok_expired_1',
        refreshToken: 'ref_1',
      },
      OFFICIAL_AUTH_API_URL,
    );

    const [projects, orgs] = await Promise.all([client.listProjects(), client.listOrgs()]);
    expect(projects).toEqual([]);
    expect(orgs).toEqual([]);
    expect(refreshCount).toBe(1);
    expect(client.getSession()?.accessToken).toBe('tok_new_2');
  });
});
