import { Hono } from 'hono';
import type {
  CloudCommentStatus,
  CloudCommentTargetType,
} from '../../../../src/core/storage/cloudContract';
import type { CloudAuthVerifier } from '../authGuard';
import type { CloudApiConfig } from '../config';
import type { CloudRepository } from '../store/types';

export interface CommentsDeps {
  config: CloudApiConfig;
  store: CloudRepository;
  authVerifier: CloudAuthVerifier;
}

const VALID_TARGET_TYPES = new Set<CloudCommentTargetType>([
  'entity',
  'relation',
  'flow_step',
  'view',
  'general',
]);
const VALID_STATUSES = new Set<CloudCommentStatus>(['open', 'resolved']);

export function createProjectCommentRoutes(deps: CommentsDeps): Hono {
  const router = new Hono();

  const requireUserId = async (
    authHeader: string | undefined,
    syncTokenHeader: string | undefined,
  ): Promise<string | null> => {
    const claims = await deps.authVerifier.verifyForResource(authHeader, syncTokenHeader);
    return claims?.sub ?? null;
  };

  router.get('/:id/comments', async (c) => {
    const userId = await requireUserId(
      c.req.header('Authorization'),
      c.req.header('X-ArchWeft-Sync-Token'),
    );
    if (userId === null) return c.json({ error: 'Unauthorized' }, 401);

    const projectId = c.req.param('id');
    const rawStatus = c.req.query('status');
    const rawTargetType = c.req.query('targetType');
    const rawTargetId = c.req.query('targetId');

    const filters: {
      status?: CloudCommentStatus;
      targetType?: CloudCommentTargetType;
      targetId?: string;
    } = {};
    if (rawStatus !== undefined && VALID_STATUSES.has(rawStatus as CloudCommentStatus)) {
      filters.status = rawStatus as CloudCommentStatus;
    }
    if (rawTargetType !== undefined && VALID_TARGET_TYPES.has(rawTargetType as CloudCommentTargetType)) {
      filters.targetType = rawTargetType as CloudCommentTargetType;
    }
    if (rawTargetId !== undefined && rawTargetId.trim() !== '') {
      filters.targetId = rawTargetId.trim();
    }

    const comments = await deps.store.listProjectComments(projectId, userId, filters);
    if (comments === null) {
      return c.json({ error: 'Cloud project not found' }, 404);
    }
    return c.json({ comments });
  });

  router.post('/:id/comments', async (c) => {
    const userId = await requireUserId(
      c.req.header('Authorization'),
      c.req.header('X-ArchWeft-Sync-Token'),
    );
    if (userId === null) return c.json({ error: 'Unauthorized' }, 401);

    const projectId = c.req.param('id');
    const role = await deps.store.resolveProjectRole(projectId, userId);
    if (role === null) return c.json({ error: 'Cloud project not found' }, 404);

    const bodyJson = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const rawTargetType = bodyJson['targetType'];
    const targetType: CloudCommentTargetType =
      typeof rawTargetType === 'string' && VALID_TARGET_TYPES.has(rawTargetType as CloudCommentTargetType)
        ? (rawTargetType as CloudCommentTargetType)
        : 'general';
    const targetId =
      typeof bodyJson['targetId'] === 'string' && bodyJson['targetId'].trim() !== ''
        ? bodyJson['targetId'].trim().slice(0, 128)
        : 'workspace';
    const targetLabel =
      typeof bodyJson['targetLabel'] === 'string' && bodyJson['targetLabel'].trim() !== ''
        ? bodyJson['targetLabel'].trim().slice(0, 120)
        : undefined;
    const parentCommentId =
      typeof bodyJson['parentCommentId'] === 'string' && bodyJson['parentCommentId'].trim() !== ''
        ? bodyJson['parentCommentId'].trim()
        : null;
    const body = typeof bodyJson['body'] === 'string' ? bodyJson['body'].trim().slice(0, 4000) : '';
    if (body === '') {
      return c.json({ error: 'Comment body cannot be empty' }, 400);
    }

    const created = await deps.store.createProjectComment({
      projectId,
      authorUserId: userId,
      targetType,
      targetId,
      ...(targetLabel !== undefined ? { targetLabel } : {}),
      parentCommentId,
      body,
    });
    if (!created.ok) {
      return c.json({ error: 'Cloud project or parent comment not found' }, 404);
    }
    return c.json({ comment: created.comment }, 201);
  });

  router.patch('/:id/comments/:commentId', async (c) => {
    const userId = await requireUserId(
      c.req.header('Authorization'),
      c.req.header('X-ArchWeft-Sync-Token'),
    );
    if (userId === null) return c.json({ error: 'Unauthorized' }, 401);

    const projectId = c.req.param('id');
    const commentId = c.req.param('commentId');
    const role = await deps.store.resolveProjectRole(projectId, userId);
    if (role === null) return c.json({ error: 'Cloud project not found' }, 404);

    const bodyJson = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const rawStatus = bodyJson['status'];
    const status =
      typeof rawStatus === 'string' && VALID_STATUSES.has(rawStatus as CloudCommentStatus)
        ? (rawStatus as CloudCommentStatus)
        : undefined;
    const body =
      typeof bodyJson['body'] === 'string' && bodyJson['body'].trim() !== ''
        ? bodyJson['body'].trim().slice(0, 4000)
        : undefined;

    if (status === undefined && body === undefined) {
      return c.json({ error: 'Must specify status or body to update' }, 400);
    }

    const updated = await deps.store.updateProjectComment({
      projectId,
      commentId,
      actorUserId: userId,
      actorRole: role,
      ...(status !== undefined ? { status } : {}),
      ...(body !== undefined ? { body } : {}),
    });
    if (!updated.ok) {
      if (updated.reason === 'forbidden') {
        return c.json({ error: 'Insufficient permission to update comment', code: 'E_FORBIDDEN_ROLE' }, 403);
      }
      return c.json({ error: 'Comment not found' }, 404);
    }
    return c.json({ comment: updated.comment });
  });

  router.delete('/:id/comments/:commentId', async (c) => {
    const userId = await requireUserId(
      c.req.header('Authorization'),
      c.req.header('X-ArchWeft-Sync-Token'),
    );
    if (userId === null) return c.json({ error: 'Unauthorized' }, 401);

    const projectId = c.req.param('id');
    const commentId = c.req.param('commentId');
    const role = await deps.store.resolveProjectRole(projectId, userId);
    if (role === null) return c.json({ error: 'Cloud project not found' }, 404);

    const deleted = await deps.store.deleteProjectComment(projectId, commentId, userId, role);
    if (deleted === 'forbidden') {
      return c.json({ error: 'Only comment author or project owner can delete', code: 'E_FORBIDDEN_ROLE' }, 403);
    }
    if (deleted === 'not_found') {
      return c.json({ error: 'Comment not found' }, 404);
    }
    return c.json({ ok: true });
  });

  return router;
}
