import { Hono } from 'hono';
import type { CloudOrgRole } from '../../../../src/core/storage/cloudContract';
import type { CloudAuthVerifier } from '../authGuard';
import type { CloudApiConfig } from '../config';
import type { CloudRepository } from '../store/types';

export interface OrgsDeps {
  config: CloudApiConfig;
  store: CloudRepository;
  authVerifier: CloudAuthVerifier;
}

const VALID_ROLES = new Set<CloudOrgRole>(['owner', 'editor', 'viewer']);

export function createOrgRoutes(deps: OrgsDeps): Hono {
  const router = new Hono();

  const requireClaims = async (
    authHeader: string | undefined,
    syncTokenHeader: string | undefined,
  ): Promise<{ sub: string; email: string } | null> => {
    const claims = await deps.authVerifier.verifyForResource(authHeader, syncTokenHeader);
    return claims !== null ? { sub: claims.sub, email: claims.email } : null;
  };

  router.get('/', async (c) => {
    const claims = await requireClaims(
      c.req.header('Authorization'),
      c.req.header('X-ArchWeft-Sync-Token'),
    );
    if (claims === null) return c.json({ error: 'Unauthorized' }, 401);
    const orgs = await deps.store.listOrganizations(claims.sub);
    return c.json({ orgs });
  });

  router.post('/', async (c) => {
    const claims = await requireClaims(
      c.req.header('Authorization'),
      c.req.header('X-ArchWeft-Sync-Token'),
    );
    if (claims === null) return c.json({ error: 'Unauthorized' }, 401);
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const name = typeof body['name'] === 'string' ? body['name'].trim().slice(0, 80) : '';
    if (name.length < 2) {
      return c.json({ error: 'Organization name must be at least 2 characters' }, 400);
    }
    const org = await deps.store.createOrganization({
      name,
      ownerUserId: claims.sub,
    });
    return c.json({ org }, 201);
  });

  // 接受邀请加入团队（必须在 /:orgId 动态路由之前匹配）
  router.post('/invites/accept', async (c) => {
    const claims = await requireClaims(
      c.req.header('Authorization'),
      c.req.header('X-ArchWeft-Sync-Token'),
    );
    if (claims === null) return c.json({ error: 'Unauthorized' }, 401);
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const code = typeof body['code'] === 'string' ? body['code'].trim() : '';
    if (code === '') {
      return c.json({ error: 'Invite code is required' }, 400);
    }

    const res = await deps.store.acceptOrgInvite({
      code,
      userId: claims.sub,
      userEmail: claims.email,
    });
    if (!res.ok) {
      const statusMap: Record<typeof res.reason, 400 | 403 | 404 | 410> = {
        not_found: 404,
        revoked: 410,
        expired: 410,
        max_uses_reached: 410,
        email_mismatch: 403,
      };
      return c.json(
        { error: `Invite cannot be accepted (${res.reason})`, code: `E_INVITE_${res.reason.toUpperCase()}` },
        statusMap[res.reason],
      );
    }
    return c.json({ org: res.org }, 200);
  });

  router.get('/:orgId/members', async (c) => {
    const claims = await requireClaims(
      c.req.header('Authorization'),
      c.req.header('X-ArchWeft-Sync-Token'),
    );
    if (claims === null) return c.json({ error: 'Unauthorized' }, 401);
    const orgId = c.req.param('orgId');
    const role = await deps.store.getOrgMemberRole(orgId, claims.sub);
    if (role === null) return c.json({ error: 'Organization not found' }, 404);
    const members = await deps.store.listOrgMembers(orgId);
    return c.json({ members, myRole: role });
  });

  router.put('/:orgId/members/:userId', async (c) => {
    const claims = await requireClaims(
      c.req.header('Authorization'),
      c.req.header('X-ArchWeft-Sync-Token'),
    );
    if (claims === null) return c.json({ error: 'Unauthorized' }, 401);
    const orgId = c.req.param('orgId');
    const targetUserId = c.req.param('userId');
    const actorRole = await deps.store.getOrgMemberRole(orgId, claims.sub);
    if (actorRole === null) return c.json({ error: 'Organization not found' }, 404);
    if (actorRole !== 'owner') {
      return c.json({ error: 'Only organization owners can update member roles', code: 'E_FORBIDDEN_ROLE' }, 403);
    }

    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const nextRole = body['role'];
    if (typeof nextRole !== 'string' || !VALID_ROLES.has(nextRole as CloudOrgRole)) {
      return c.json({ error: 'Invalid role (expected owner, editor, or viewer)' }, 400);
    }

    const updated = await deps.store.updateOrgMemberRole(orgId, targetUserId, nextRole as CloudOrgRole);
    if (!updated.ok) {
      if (updated.reason === 'last_owner') {
        return c.json(
          { error: 'Cannot demote the last owner of the organization', code: 'E_LAST_OWNER' },
          400,
        );
      }
      return c.json({ error: 'Member not found' }, 404);
    }
    const members = await deps.store.listOrgMembers(orgId);
    return c.json({ ok: true, members });
  });

  router.delete('/:orgId/members/:userId', async (c) => {
    const claims = await requireClaims(
      c.req.header('Authorization'),
      c.req.header('X-ArchWeft-Sync-Token'),
    );
    if (claims === null) return c.json({ error: 'Unauthorized' }, 401);
    const orgId = c.req.param('orgId');
    const targetUserId = c.req.param('userId');
    const actorRole = await deps.store.getOrgMemberRole(orgId, claims.sub);
    if (actorRole === null) return c.json({ error: 'Organization not found' }, 404);
    if (actorRole !== 'owner' && targetUserId !== claims.sub) {
      return c.json({ error: 'Only owners can remove other members', code: 'E_FORBIDDEN_ROLE' }, 403);
    }

    const removed = await deps.store.removeOrgMember(orgId, targetUserId);
    if (!removed.ok) {
      if (removed.reason === 'last_owner') {
        return c.json(
          { error: 'Cannot remove the last owner of the organization', code: 'E_LAST_OWNER' },
          400,
        );
      }
      return c.json({ error: 'Member not found' }, 404);
    }
    return c.json({ ok: true });
  });

  router.get('/:orgId/invites', async (c) => {
    const claims = await requireClaims(
      c.req.header('Authorization'),
      c.req.header('X-ArchWeft-Sync-Token'),
    );
    if (claims === null) return c.json({ error: 'Unauthorized' }, 401);
    const orgId = c.req.param('orgId');
    const actorRole = await deps.store.getOrgMemberRole(orgId, claims.sub);
    if (actorRole === null) return c.json({ error: 'Organization not found' }, 404);
    if (actorRole !== 'owner') {
      return c.json({ error: 'Only owners can view invites', code: 'E_FORBIDDEN_ROLE' }, 403);
    }
    const invites = await deps.store.listOrgInvites(orgId);
    return c.json({ invites });
  });

  router.post('/:orgId/invites', async (c) => {
    const claims = await requireClaims(
      c.req.header('Authorization'),
      c.req.header('X-ArchWeft-Sync-Token'),
    );
    if (claims === null) return c.json({ error: 'Unauthorized' }, 401);
    const orgId = c.req.param('orgId');
    const actorRole = await deps.store.getOrgMemberRole(orgId, claims.sub);
    if (actorRole === null) return c.json({ error: 'Organization not found' }, 404);
    if (actorRole !== 'owner') {
      return c.json({ error: 'Only owners can create invites', code: 'E_FORBIDDEN_ROLE' }, 403);
    }

    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const rawRole = body['role'];
    const inviteRole: 'editor' | 'viewer' = rawRole === 'viewer' ? 'viewer' : 'editor';
    const email =
      typeof body['email'] === 'string' && body['email'].trim() !== ''
        ? body['email'].trim().toLowerCase().slice(0, 160)
        : null;
    const maxUses =
      typeof body['maxUses'] === 'number' && Number.isInteger(body['maxUses']) && body['maxUses'] > 0
        ? Math.min(100, body['maxUses'])
        : 10;
    const expiresInDays =
      typeof body['expiresInDays'] === 'number' &&
      Number.isFinite(body['expiresInDays']) &&
      body['expiresInDays'] > 0
        ? Math.min(90, Math.floor(body['expiresInDays']))
        : 7;
    const expiresAt = new Date(Date.now() + expiresInDays * 24 * 60 * 60 * 1000).toISOString();

    const invite = await deps.store.createOrgInvite({
      orgId,
      createdByUserId: claims.sub,
      role: inviteRole,
      email,
      maxUses,
      expiresAt,
    });
    return c.json({ invite }, 201);
  });

  router.delete('/:orgId/invites/:inviteId', async (c) => {
    const claims = await requireClaims(
      c.req.header('Authorization'),
      c.req.header('X-ArchWeft-Sync-Token'),
    );
    if (claims === null) return c.json({ error: 'Unauthorized' }, 401);
    const orgId = c.req.param('orgId');
    const actorRole = await deps.store.getOrgMemberRole(orgId, claims.sub);
    if (actorRole === null) return c.json({ error: 'Organization not found' }, 404);
    if (actorRole !== 'owner') {
      return c.json({ error: 'Only owners can revoke invites', code: 'E_FORBIDDEN_ROLE' }, 403);
    }
    const ok = await deps.store.revokeOrgInvite(orgId, c.req.param('inviteId'));
    if (!ok) return c.json({ error: 'Invite not found or already revoked' }, 404);
    return c.json({ ok: true });
  });

  return router;
}
