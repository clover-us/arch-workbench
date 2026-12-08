import { Hono } from 'hono';
import type { CloudAuthVerifier } from '../authGuard';
import type { CloudApiConfig } from '../config';
import type { CloudRepository } from '../store/types';

export interface SharesDeps {
  config: CloudApiConfig;
  store: CloudRepository;
  authVerifier: CloudAuthVerifier;
}

export function createProjectShareRoutes(deps: SharesDeps): Hono {
  const router = new Hono();

  const requireUserId = async (
    authHeader: string | undefined,
    syncTokenHeader: string | undefined,
  ): Promise<string | null> => {
    const claims = await deps.authVerifier.verifyForResource(authHeader, syncTokenHeader);
    return claims?.sub ?? null;
  };

  router.get('/:id/shares', async (c) => {
    const userId = await requireUserId(
      c.req.header('Authorization'),
      c.req.header('X-ArchWeft-Sync-Token'),
    );
    if (userId === null) return c.json({ error: 'Unauthorized' }, 401);
    const projectId = c.req.param('id');
    const shares = await deps.store.listShareLinks(projectId, userId);
    return c.json({ shares });
  });

  router.post('/:id/shares', async (c) => {
    const userId = await requireUserId(
      c.req.header('Authorization'),
      c.req.header('X-ArchWeft-Sync-Token'),
    );
    if (userId === null) return c.json({ error: 'Unauthorized' }, 401);
    const projectId = c.req.param('id');
    const role = await deps.store.resolveProjectRole(projectId, userId);
    if (role === null) return c.json({ error: 'Cloud project not found' }, 404);
    if (role === 'viewer') {
      return c.json(
        { error: 'Viewers cannot create share links', code: 'E_FORBIDDEN_ROLE' },
        403,
      );
    }
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;

    const title = typeof body['title'] === 'string' ? body['title'].trim().slice(0, 120) : '';
    const pinCurrent = body['pinCurrentRevision'] === true;
    const expiresInDays =
      typeof body['expiresInDays'] === 'number' &&
      Number.isFinite(body['expiresInDays']) &&
      body['expiresInDays'] > 0
        ? Math.min(365, Math.floor(body['expiresInDays']))
        : null;

    const snapshot = await deps.store.getProjectSnapshot(projectId, userId);
    if (snapshot === null) {
      return c.json({ error: 'Cloud project not found' }, 404);
    }

    const expiresAt =
      expiresInDays !== null
        ? new Date(Date.now() + expiresInDays * 24 * 60 * 60 * 1000).toISOString()
        : null;

    const share = await deps.store.createShareLink({
      projectId,
      ownerUserId: userId,
      title: title || snapshot.project.name,
      pinnedRevision: pinCurrent ? snapshot.revision : null,
      expiresAt,
    });
    if (share === null) {
      return c.json({ error: 'Cloud project not found' }, 404);
    }

    return c.json(
      {
        share,
        shareUrl: `${deps.config.publicWebUrl}/?share=${encodeURIComponent(share.slug)}`,
      },
      201,
    );
  });

  router.delete('/:id/shares/:shareId', async (c) => {
    const userId = await requireUserId(
      c.req.header('Authorization'),
      c.req.header('X-ArchWeft-Sync-Token'),
    );
    if (userId === null) return c.json({ error: 'Unauthorized' }, 401);
    const projectId = c.req.param('id');
    const role = await deps.store.resolveProjectRole(projectId, userId);
    if (role === null) return c.json({ error: 'Cloud project not found' }, 404);
    if (role === 'viewer') {
      return c.json(
        { error: 'Viewers cannot revoke share links', code: 'E_FORBIDDEN_ROLE' },
        403,
      );
    }
    const ok = await deps.store.revokeShareLink(projectId, c.req.param('shareId'), userId);
    if (!ok) {
      return c.json({ error: 'Share link not found or already revoked' }, 404);
    }
    return c.json({ ok: true });
  });

  return router;
}

export function createPublicShareRoutes(deps: SharesDeps): Hono {
  const router = new Hono();

  router.get('/:slug', async (c) => {
    const slug = c.req.param('slug').trim();
    if (slug === '' || slug.length > 64) {
      return c.json({ error: 'Invalid share slug' }, 400);
    }
    const payload = await deps.store.resolvePublicShare(slug);
    if (payload === null) {
      return c.json({ error: 'Share link not found, expired, or revoked' }, 404);
    }
    return c.json(payload, 200);
  });

  return router;
}
