import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { serializeWorkspace } from '../../../src/core/engine/serializer';
import { createSeedWorkspace } from '../../../src/core/schema/seedWorkspace';
import type {
  CloudAuthSessionPayload,
  CloudOrgInvite,
  CloudOrgMember,
  CloudOrganizationSummary,
  CloudProjectSnapshot,
  CloudProjectSummary,
  CloudReviewComment,
  CloudRevisionSnapshot,
  CloudRevisionSummary,
} from '../../../src/core/storage/cloudContract';
import { createCloudApiApp } from './app';
import { loadCloudApiConfig } from './config';
import type { EmailDelivery, EmailSender } from './services/emailService';
import type { GitHubOAuthClient } from './services/githubOAuth';
import { InMemoryCloudStore } from './store/memoryStore';

function createTestCloudApp() {
  const deliveries: EmailDelivery[] = [];
  const config = loadCloudApiConfig({
    JWT_SECRET: 'test-jwt-secret-m2-minimum-32-chars',
    PUBLIC_API_URL: 'https://api.archweft.test',
    PUBLIC_WEB_URL: 'https://app.archweft.test',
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
    isConfigured: () => false,
    buildAuthorizeUrl: () => '',
    exchangeCodeForProfile: async () => {
      throw new Error('not configured');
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

async function registerUser(
  app: ReturnType<typeof createCloudApiApp>,
  deliveries: EmailDelivery[],
  email: string,
  displayName: string,
): Promise<CloudAuthSessionPayload> {
  await reqJson(app, '/api/v1/auth/email/send-code', {
    method: 'POST',
    body: { email, purpose: 'register' },
  });
  const otp = [...deliveries].reverse().find((d) => d.to === email)!.code;
  const reg = await reqJson<CloudAuthSessionPayload>(app, '/api/v1/auth/email/register', {
    method: 'POST',
    body: {
      email,
      code: otp,
      password: 'Password123!',
      displayName,
      platform: 'web',
    },
  });
  assert.equal(reg.status, 201);
  return reg.data;
}

describe('ArchWeft Cloud M2 API Integration (Teams, RBAC, Revisions, Comments)', () => {
  it('enforces organization invites, role management, last-owner guard, and project RBAC', async () => {
    const { app, deliveries } = createTestCloudApp();
    const owner = await registerUser(app, deliveries, 'owner@team.test', 'Owner Alice');
    const editor = await registerUser(app, deliveries, 'editor@team.test', 'Editor Bob');
    const viewer = await registerUser(app, deliveries, 'viewer@team.test', 'Viewer Carol');

    // 1. Owner creates organization
    const orgCreate = await reqJson<{ org: CloudOrganizationSummary }>(app, '/api/v1/orgs', {
      method: 'POST',
      token: owner.accessToken,
      body: { name: 'Core Platform Team' },
    });
    assert.equal(orgCreate.status, 201);
    const orgId = orgCreate.data.org.id;
    assert.equal(orgCreate.data.org.role, 'owner');

    // Cannot demote or remove last owner
    const demoteSelf = await reqJson<{ code: string }>(
      app,
      `/api/v1/orgs/${orgId}/members/${owner.user.id}`,
      { method: 'PUT', token: owner.accessToken, body: { role: 'editor' } },
    );
    assert.equal(demoteSelf.status, 400);
    assert.equal(demoteSelf.data.code, 'E_LAST_OWNER');

    // 2. Owner creates editor & viewer invites
    const invEditor = await reqJson<{ invite: CloudOrgInvite }>(
      app,
      `/api/v1/orgs/${orgId}/invites`,
      { method: 'POST', token: owner.accessToken, body: { role: 'editor', maxUses: 5 } },
    );
    assert.equal(invEditor.status, 201);

    const invViewer = await reqJson<{ invite: CloudOrgInvite }>(
      app,
      `/api/v1/orgs/${orgId}/invites`,
      {
        method: 'POST',
        token: owner.accessToken,
        body: { role: 'viewer', email: 'viewer@team.test', maxUses: 2 },
      },
    );
    assert.equal(invViewer.status, 201);

    // Email-restricted invite blocks wrong user
    const wrongEmailJoin = await reqJson<{ code: string }>(app, '/api/v1/orgs/invites/accept', {
      method: 'POST',
      token: editor.accessToken,
      body: { code: invViewer.data.invite.code },
    });
    assert.equal(wrongEmailJoin.status, 403);
    assert.equal(wrongEmailJoin.data.code, 'E_INVITE_EMAIL_MISMATCH');

    // Editor & Viewer accept their invites
    const joinEditor = await reqJson<{ org: CloudOrganizationSummary }>(
      app,
      '/api/v1/orgs/invites/accept',
      { method: 'POST', token: editor.accessToken, body: { code: invEditor.data.invite.code } },
    );
    assert.equal(joinEditor.status, 200);
    assert.equal(joinEditor.data.org.role, 'editor');

    const joinViewer = await reqJson<{ org: CloudOrganizationSummary }>(
      app,
      '/api/v1/orgs/invites/accept',
      { method: 'POST', token: viewer.accessToken, body: { code: invViewer.data.invite.code } },
    );
    assert.equal(joinViewer.status, 200);
    assert.equal(joinViewer.data.org.role, 'viewer');

    // Editor cannot manage invites
    const editorCreateInv = await reqJson<{ code: string }>(
      app,
      `/api/v1/orgs/${orgId}/invites`,
      { method: 'POST', token: editor.accessToken, body: { role: 'viewer' } },
    );
    assert.equal(editorCreateInv.status, 403);

    // 3. Create project inside org
    const ws = createSeedWorkspace();
    const files = serializeWorkspace(ws);

    // Viewer cannot create project in org
    const viewerCreateProj = await reqJson<{ code: string }>(app, '/api/v1/projects', {
      method: 'POST',
      token: viewer.accessToken,
      body: { name: 'Forbidden Proj', orgId, files },
    });
    assert.equal(viewerCreateProj.status, 403);

    // Owner creates org project
    const createdProj = await reqJson<CloudProjectSnapshot>(app, '/api/v1/projects', {
      method: 'POST',
      token: owner.accessToken,
      body: { name: 'Payment Core', orgId, files },
    });
    assert.equal(createdProj.status, 201);
    const projectId = createdProj.data.project.id;
    assert.equal(createdProj.data.project.orgId, orgId);

    // Viewer sees project with role 'viewer'
    const viewerList = await reqJson<{ projects: CloudProjectSummary[] }>(
      app,
      `/api/v1/projects?orgId=${encodeURIComponent(orgId)}`,
      { token: viewer.accessToken },
    );
    assert.equal(viewerList.status, 200);
    assert.equal(viewerList.data.projects.length, 1);
    assert.equal(viewerList.data.projects[0]?.role, 'viewer');

    // Viewer can read snapshot, but gets 403 on push & share create
    const viewerSnap = await reqJson<CloudProjectSnapshot>(
      app,
      `/api/v1/projects/${projectId}/snapshot`,
      { token: viewer.accessToken },
    );
    assert.equal(viewerSnap.status, 200);

    const viewerPush = await reqJson<{ code: string }>(
      app,
      `/api/v1/projects/${projectId}/snapshot`,
      { method: 'PUT', token: viewer.accessToken, body: { baseRevision: 1, files } },
    );
    assert.equal(viewerPush.status, 403);
    assert.equal(viewerPush.data.code, 'E_FORBIDDEN_ROLE');

    const viewerShare = await reqJson<{ code: string }>(
      app,
      `/api/v1/projects/${projectId}/shares`,
      { method: 'POST', token: viewer.accessToken, body: { title: 'Blocked' } },
    );
    assert.equal(viewerShare.status, 403);

    // Editor can push & create share, but gets 403 on project delete
    const editorPush = await reqJson<CloudProjectSnapshot>(
      app,
      `/api/v1/projects/${projectId}/snapshot`,
      {
        method: 'PUT',
        token: editor.accessToken,
        body: { baseRevision: 1, message: 'Editor update', files },
      },
    );
    assert.equal(editorPush.status, 200);
    assert.equal(editorPush.data.revision, 2);

    const editorDel = await reqJson<{ code: string }>(app, `/api/v1/projects/${projectId}`, {
      method: 'DELETE',
      token: editor.accessToken,
    });
    assert.equal(editorDel.status, 403);

    // Owner promotes editor to owner, then lists members
    const promote = await reqJson<{ ok: boolean; members: CloudOrgMember[] }>(
      app,
      `/api/v1/orgs/${orgId}/members/${editor.user.id}`,
      { method: 'PUT', token: owner.accessToken, body: { role: 'owner' } },
    );
    assert.equal(promote.status, 200);
    assert.equal(promote.data.members.filter((m) => m.role === 'owner').length, 2);
  });

  it('tracks cloud revision history and executes non-destructive rollback with 409 lock', async () => {
    const { app, deliveries } = createTestCloudApp();
    const owner = await registerUser(app, deliveries, 'hist@archweft.test', 'History Owner');

    const ws1 = createSeedWorkspace();
    ws1.config.name = 'Arch Rev 1';
    const files1 = serializeWorkspace(ws1);

    const created = await reqJson<CloudProjectSnapshot>(app, '/api/v1/projects', {
      method: 'POST',
      token: owner.accessToken,
      body: { name: 'Arch Rev 1', files: files1 },
    });
    assert.equal(created.status, 201);
    const projectId = created.data.project.id;

    const ws2 = createSeedWorkspace();
    ws2.config.name = 'Arch Rev 2';
    const files2 = serializeWorkspace(ws2);
    const push2 = await reqJson<CloudProjectSnapshot>(
      app,
      `/api/v1/projects/${projectId}/snapshot`,
      {
        method: 'PUT',
        token: owner.accessToken,
        body: { baseRevision: 1, message: 'Bump to v2', files: files2 },
      },
    );
    assert.equal(push2.status, 200);
    assert.equal(push2.data.revision, 2);

    const ws3 = createSeedWorkspace();
    ws3.config.name = 'Arch Rev 3';
    const files3 = serializeWorkspace(ws3);
    const push3 = await reqJson<CloudProjectSnapshot>(
      app,
      `/api/v1/projects/${projectId}/snapshot`,
      {
        method: 'PUT',
        token: owner.accessToken,
        body: { baseRevision: 2, message: 'Bump to v3', files: files3 },
      },
    );
    assert.equal(push3.status, 200);
    assert.equal(push3.data.revision, 3);

    // List revisions DESC
    const listRes = await reqJson<{ revisions: CloudRevisionSummary[] }>(
      app,
      `/api/v1/projects/${projectId}/revisions`,
      { token: owner.accessToken },
    );
    assert.equal(listRes.status, 200);
    assert.deepEqual(
      listRes.data.revisions.map((r) => r.revision),
      [3, 2, 1],
    );
    assert.equal(listRes.data.revisions[0]?.message, 'Bump to v3');

    // Fetch revision 1 snapshot
    const rev1Snap = await reqJson<CloudRevisionSnapshot>(
      app,
      `/api/v1/projects/${projectId}/revisions/1`,
      { token: owner.accessToken },
    );
    assert.equal(rev1Snap.status, 200);
    assert.equal(rev1Snap.data.files['workspace.yaml'], files1['workspace.yaml']);

    // Stale baseRevision rollback returns 409
    const staleRollback = await reqJson<{ code: string; serverRevision: number }>(
      app,
      `/api/v1/projects/${projectId}/rollback`,
      {
        method: 'POST',
        token: owner.accessToken,
        body: { targetRevision: 1, baseRevision: 2 },
      },
    );
    assert.equal(staleRollback.status, 409);
    assert.equal(staleRollback.data.serverRevision, 3);

    // Valid non-destructive rollback creates rev 4 matching rev 1 files
    const okRollback = await reqJson<CloudProjectSnapshot>(
      app,
      `/api/v1/projects/${projectId}/rollback`,
      {
        method: 'POST',
        token: owner.accessToken,
        body: { targetRevision: 1, baseRevision: 3 },
      },
    );
    assert.equal(okRollback.status, 200);
    assert.equal(okRollback.data.revision, 4);
    assert.equal(okRollback.data.files['workspace.yaml'], files1['workspace.yaml']);

    // History now has 4 revisions non-destructively preserved
    const listAfter = await reqJson<{ revisions: CloudRevisionSummary[] }>(
      app,
      `/api/v1/projects/${projectId}/revisions`,
      { token: owner.accessToken },
    );
    assert.deepEqual(
      listAfter.data.revisions.map((r) => r.revision),
      [4, 3, 2, 1],
    );
    assert.match(listAfter.data.revisions[0]?.message ?? '', /Rollback to rev 1/);
  });

  it('supports threaded review comments, filtering, resolution, and RBAC delete', async () => {
    const { app, deliveries } = createTestCloudApp();
    const owner = await registerUser(app, deliveries, 'c-owner@archweft.test', 'Lead Arch');
    const viewer = await registerUser(app, deliveries, 'c-viewer@archweft.test', 'Reviewer');

    const orgRes = await reqJson<{ org: CloudOrganizationSummary }>(app, '/api/v1/orgs', {
      method: 'POST',
      token: owner.accessToken,
      body: { name: 'Review Guild' },
    });
    const orgId = orgRes.data.org.id;
    const inv = await reqJson<{ invite: CloudOrgInvite }>(app, `/api/v1/orgs/${orgId}/invites`, {
      method: 'POST',
      token: owner.accessToken,
      body: { role: 'viewer' },
    });
    await reqJson(app, '/api/v1/orgs/invites/accept', {
      method: 'POST',
      token: viewer.accessToken,
      body: { code: inv.data.invite.code },
    });

    const files = serializeWorkspace(createSeedWorkspace());
    const proj = await reqJson<CloudProjectSnapshot>(app, '/api/v1/projects', {
      method: 'POST',
      token: owner.accessToken,
      body: { name: 'Order System', orgId, files },
    });
    const projectId = proj.data.project.id;

    // Viewer posts review comment on an entity
    const c1 = await reqJson<{ comment: CloudReviewComment }>(
      app,
      `/api/v1/projects/${projectId}/comments`,
      {
        method: 'POST',
        token: viewer.accessToken,
        body: {
          targetType: 'entity',
          targetId: 'svc_order',
          targetLabel: 'Order Service',
          body: 'Should this have a circuit breaker?',
        },
      },
    );
    assert.equal(c1.status, 201);
    assert.equal(c1.data.comment.status, 'open');

    // Owner replies to viewer's thread
    const reply = await reqJson<{ comment: CloudReviewComment }>(
      app,
      `/api/v1/projects/${projectId}/comments`,
      {
        method: 'POST',
        token: owner.accessToken,
        body: {
          targetType: 'entity',
          targetId: 'svc_order',
          targetLabel: 'Order Service',
          parentCommentId: c1.data.comment.id,
          body: 'Yes, added retry + circuit breaker in rev 2.',
        },
      },
    );
    assert.equal(reply.status, 201);
    assert.equal(reply.data.comment.parentCommentId, c1.data.comment.id);

    // Viewer cannot edit or delete owner's reply
    const viewerEditOwner = await reqJson<{ code: string }>(
      app,
      `/api/v1/projects/${projectId}/comments/${reply.data.comment.id}`,
      { method: 'PATCH', token: viewer.accessToken, body: { body: 'Tampered' } },
    );
    assert.equal(viewerEditOwner.status, 403);

    const viewerDelOwner = await reqJson<{ code: string }>(
      app,
      `/api/v1/projects/${projectId}/comments/${reply.data.comment.id}`,
      { method: 'DELETE', token: viewer.accessToken },
    );
    assert.equal(viewerDelOwner.status, 403);

    // Owner resolves the root comment
    const resolved = await reqJson<{ comment: CloudReviewComment }>(
      app,
      `/api/v1/projects/${projectId}/comments/${c1.data.comment.id}`,
      { method: 'PATCH', token: owner.accessToken, body: { status: 'resolved' } },
    );
    assert.equal(resolved.status, 200);
    assert.equal(resolved.data.comment.status, 'resolved');
    assert.equal(resolved.data.comment.resolvedByUserId, owner.user.id);

    // Filter by status=resolved returns c1 only
    const filtered = await reqJson<{ comments: CloudReviewComment[] }>(
      app,
      `/api/v1/projects/${projectId}/comments?status=resolved&targetType=entity`,
      { token: viewer.accessToken },
    );
    assert.equal(filtered.status, 200);
    assert.equal(filtered.data.comments.length, 1);
    assert.equal(filtered.data.comments[0]?.id, c1.data.comment.id);

    // Owner deletes root comment -> cascades direct reply
    const delRoot = await reqJson<{ ok: boolean }>(
      app,
      `/api/v1/projects/${projectId}/comments/${c1.data.comment.id}`,
      { method: 'DELETE', token: owner.accessToken },
    );
    assert.equal(delRoot.status, 200);

    const remaining = await reqJson<{ comments: CloudReviewComment[] }>(
      app,
      `/api/v1/projects/${projectId}/comments`,
      { token: owner.accessToken },
    );
    assert.equal(remaining.data.comments.length, 0);
  });
});
