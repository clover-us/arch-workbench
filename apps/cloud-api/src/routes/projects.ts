import { Hono } from 'hono';
import {
  deserializeWorkspaceWithDiagnostics,
  serializeWorkspace,
} from '../../../../src/core/engine/serializer';
import { validateWorkspace } from '../../../../src/core/engine/validator';
import type { CloudPushConflictPayload } from '../../../../src/core/storage/cloudContract';
import type { CloudApiConfig } from '../config';
import { verifyAccessToken } from '../crypto';
import type { CloudRepository } from '../store/types';
import { extractBearerToken } from './auth';

export interface ProjectsDeps {
  config: CloudApiConfig;
  store: CloudRepository;
}

const MAX_PROJECT_FILES = 200;
const MAX_TOTAL_BYTES = 8 * 1024 * 1024; // 8 MiB per workspace snapshot

function validateAndCanonicalizeArchFiles(rawFiles: unknown):
  | {
      ok: true;
      files: Record<string, string>;
      workspaceId: string;
      workspaceName: string;
      entityCount: number;
      relationCount: number;
      viewCount: number;
    }
  | { ok: false; status: 400 | 422; error: string; code: string; details?: unknown } {
  if (typeof rawFiles !== 'object' || rawFiles === null || Array.isArray(rawFiles)) {
    return { ok: false, status: 400, error: 'files must be a string map of .arch/ YAML files', code: 'E_INVALID_FILES' };
  }
  const entries = Object.entries(rawFiles as Record<string, unknown>);
  if (entries.length === 0 || entries.length > MAX_PROJECT_FILES) {
    return {
      ok: false,
      status: 400,
      error: `Workspace must contain between 1 and ${MAX_PROJECT_FILES} files`,
      code: 'E_INVALID_FILE_COUNT',
    };
  }

  let totalBytes = 0;
  const inputFiles: Record<string, string> = {};
  for (const [relPath, content] of entries) {
    if (typeof content !== 'string') {
      return { ok: false, status: 400, error: `File "${relPath}" must be UTF-8 text`, code: 'E_INVALID_FILE_CONTENT' };
    }
    const norm = relPath.replace(/\\/g, '/').trim();
    if (
      norm === '' ||
      norm.startsWith('/') ||
      norm.includes('..') ||
      !(norm.endsWith('.yaml') || norm.endsWith('.yml'))
    ) {
      return {
        ok: false,
        status: 400,
        error: `Unsafe or non-YAML workspace path rejected: "${relPath}"`,
        code: 'E_UNSAFE_PATH',
      };
    }
    totalBytes += Buffer.byteLength(content, 'utf8');
    if (totalBytes > MAX_TOTAL_BYTES) {
      return { ok: false, status: 400, error: 'Workspace snapshot exceeds 8 MiB limit', code: 'E_PAYLOAD_TOO_LARGE' };
    }
    inputFiles[norm] = content;
  }

  // 直接复用 src/core 纯 TS 契约引擎：存在任意 Hard Error 时服务端硬阻断入库！
  const parsed = deserializeWorkspaceWithDiagnostics(inputFiles);
  const report = validateWorkspace(parsed.workspace, {
    rawEntityFileSource: parsed.rawEntityFileSource,
    extraDiagnostics: parsed.diagnostics,
  });
  if (report.errors.length > 0) {
    return {
      ok: false,
      status: 422,
      error: `Upload blocked by ${report.errors.length} Hard Validation Error(s)`,
      code: 'E_CONTRACT_HARD_ERROR',
      details: report.errors,
    };
  }

  // 确定性规范化落库，同时保留可选附加配置文件（sources.yaml / staging/candidates.yaml）
  const canonical = serializeWorkspace(parsed.workspace);
  for (const extraKey of ['sources.yaml', 'staging/candidates.yaml']) {
    const extraVal = inputFiles[extraKey];
    if (extraVal !== undefined && canonical[extraKey] === undefined) {
      canonical[extraKey] = extraVal;
    }
  }

  return {
    ok: true,
    files: canonical,
    workspaceId: parsed.workspace.config.id,
    workspaceName: parsed.workspace.config.name,
    entityCount: Object.keys(parsed.workspace.model.entities).length,
    relationCount: Object.keys(parsed.workspace.model.relations).length,
    viewCount: Object.keys(parsed.workspace.views).length,
  };
}

export function createProjectRoutes(deps: ProjectsDeps): Hono {
  const router = new Hono();

  const requireUserId = (authHeader: string | undefined): string | null => {
    const token = extractBearerToken(authHeader);
    if (token === null) return null;
    const claims = verifyAccessToken(token, deps.config.jwtSecret);
    return claims?.sub ?? null;
  };

  router.get('/', async (c) => {
    const userId = requireUserId(c.req.header('Authorization'));
    if (userId === null) return c.json({ error: 'Unauthorized' }, 401);
    const projects = await deps.store.listProjectsByOwner(userId);
    return c.json({ projects });
  });

  router.post('/', async (c) => {
    const userId = requireUserId(c.req.header('Authorization'));
    if (userId === null) return c.json({ error: 'Unauthorized' }, 401);

    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const validated = validateAndCanonicalizeArchFiles(body['files']);
    if (!validated.ok) {
      return c.json(
        { error: validated.error, code: validated.code, errors: validated.details },
        validated.status,
      );
    }

    const requestedName =
      typeof body['name'] === 'string' && body['name'].trim() !== ''
        ? body['name'].trim().slice(0, 120)
        : validated.workspaceName;
    const description =
      typeof body['description'] === 'string' ? body['description'].trim().slice(0, 400) : undefined;

    const snapshot = await deps.store.createProject({
      ownerUserId: userId,
      workspaceId: validated.workspaceId,
      name: requestedName,
      ...(description !== undefined ? { description } : {}),
      files: validated.files,
      entityCount: validated.entityCount,
      relationCount: validated.relationCount,
      viewCount: validated.viewCount,
    });
    return c.json(snapshot, 201);
  });

  router.get('/:id/snapshot', async (c) => {
    const userId = requireUserId(c.req.header('Authorization'));
    if (userId === null) return c.json({ error: 'Unauthorized' }, 401);
    const projectId = c.req.param('id');
    const snapshot = await deps.store.getProjectSnapshot(projectId, userId);
    if (snapshot === null) {
      return c.json({ error: 'Cloud project not found' }, 404);
    }
    c.header('ETag', `"rev-${snapshot.revision}"`);
    return c.json(snapshot, 200);
  });

  router.put('/:id/snapshot', async (c) => {
    const userId = requireUserId(c.req.header('Authorization'));
    if (userId === null) return c.json({ error: 'Unauthorized' }, 401);
    const projectId = c.req.param('id');

    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const baseRevision = body['baseRevision'];
    if (typeof baseRevision !== 'number' || !Number.isInteger(baseRevision) || baseRevision < 1) {
      return c.json({ error: 'baseRevision must be a positive integer' }, 400);
    }

    const validated = validateAndCanonicalizeArchFiles(body['files']);
    if (!validated.ok) {
      return c.json(
        { error: validated.error, code: validated.code, errors: validated.details },
        validated.status,
      );
    }

    const name = typeof body['name'] === 'string' ? body['name'].trim().slice(0, 120) : undefined;
    const description =
      typeof body['description'] === 'string' ? body['description'].trim().slice(0, 400) : undefined;
    const message =
      typeof body['message'] === 'string' ? body['message'].trim().slice(0, 200) : undefined;

    const pushed = await deps.store.pushProjectSnapshot({
      projectId,
      ownerUserId: userId,
      baseRevision,
      ...(name !== undefined ? { name } : {}),
      ...(description !== undefined ? { description } : {}),
      ...(message !== undefined ? { message } : {}),
      files: validated.files,
      entityCount: validated.entityCount,
      relationCount: validated.relationCount,
      viewCount: validated.viewCount,
    });

    if (!pushed.ok) {
      if (pushed.reason === 'not_found') {
        return c.json({ error: 'Cloud project not found' }, 404);
      }
      const conflict: CloudPushConflictPayload = {
        error: `Revision conflict: server is at rev ${pushed.serverRevision}, client sent baseRevision ${baseRevision}`,
        code: 'E_REVISION_CONFLICT',
        serverRevision: pushed.serverRevision,
        serverFiles: pushed.serverFiles,
      };
      return c.json(conflict, 409);
    }

    c.header('ETag', `"rev-${pushed.snapshot.revision}"`);
    return c.json(pushed.snapshot, 200);
  });

  router.delete('/:id', async (c) => {
    const userId = requireUserId(c.req.header('Authorization'));
    if (userId === null) return c.json({ error: 'Unauthorized' }, 401);
    const deleted = await deps.store.softDeleteProject(c.req.param('id'), userId);
    if (!deleted) return c.json({ error: 'Cloud project not found' }, 404);
    return c.json({ ok: true });
  });

  return router;
}
