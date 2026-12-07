import fs from 'node:fs';
import path from 'node:path';
import Redis from 'ioredis';
import { Pool } from 'pg';
import type {
  CloudProjectSnapshot,
  CloudProjectSummary,
  CloudPublicSharePayload,
  CloudShareLink,
  EmailOtpPurpose,
} from '../../../../src/core/storage/cloudContract';
import { randomShareSlug, randomUuid, sha256Hex } from '../crypto';
import type {
  CloudRepository,
  OAuthExchangeRecord,
  OAuthStateRecord,
  PushSnapshotResult,
  StoredOtpRecord,
  StoredSessionRecord,
  StoredUserRecord,
} from './types';

interface PgUserRow {
  id: string;
  email: string;
  email_verified_at: Date | null;
  password_hash: string | null;
  display_name: string;
  avatar_url: string | null;
  created_at: Date;
  updated_at: Date;
}

interface PgProjectRow {
  id: string;
  owner_user_id: string;
  workspace_id: string;
  name: string;
  description: string | null;
  head_revision: number;
  entity_count: number;
  relation_count: number;
  view_count: number;
  created_at: Date;
  updated_at: Date;
}

function mapProjectRow(row: PgProjectRow): CloudProjectSummary {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    name: row.name,
    ...(row.description !== null ? { description: row.description } : {}),
    headRevision: row.head_revision,
    entityCount: row.entity_count,
    relationCount: row.relation_count,
    viewCount: row.view_count,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

export class PostgresRedisCloudStore implements CloudRepository {
  private readonly pool: Pool;
  private readonly redis: Redis | null;
  private readonly fallbackEphemeral = new Map<string, { value: string; expiresAtMs: number }>();

  public constructor(databaseUrl: string, redisUrl: string) {
    this.pool = new Pool({ connectionString: databaseUrl });
    this.redis = redisUrl !== '' ? new Redis(redisUrl, { maxRetriesPerRequest: 2 }) : null;
  }

  public async runMigrations(): Promise<void> {
    const candidates = [
      path.resolve(__dirname, '../../migrations/001_m1_init.sql'),
      path.resolve(__dirname, '../../../../migrations/001_m1_init.sql'),
      path.resolve(process.cwd(), 'migrations/001_m1_init.sql'),
    ];
    const migrationPath = candidates.find((p) => fs.existsSync(p));
    if (migrationPath !== undefined) {
      const sql = fs.readFileSync(migrationPath, 'utf8');
      await this.pool.query(sql);
    }
  }

  public async close(): Promise<void> {
    await this.pool.end();
    if (this.redis !== null) {
      this.redis.disconnect();
    }
  }

  private async hydrateUser(row: PgUserRow): Promise<StoredUserRecord> {
    const oauthRes = await this.pool.query<{ provider: string }>(
      'SELECT provider FROM oauth_accounts WHERE user_id = $1',
      [row.id],
    );
    const providers: Array<'email' | 'github'> = [];
    if (row.password_hash !== null) providers.push('email');
    for (const r of oauthRes.rows) {
      if (r.provider === 'github' && !providers.includes('github')) {
        providers.push('github');
      }
    }
    return {
      id: row.id,
      email: row.email,
      emailVerifiedAt: row.email_verified_at ? row.email_verified_at.toISOString() : null,
      passwordHash: row.password_hash,
      displayName: row.display_name,
      avatarUrl: row.avatar_url,
      createdAt: row.created_at.toISOString(),
      updatedAt: row.updated_at.toISOString(),
      providers,
    };
  }

  public async findUserById(id: string): Promise<StoredUserRecord | null> {
    const res = await this.pool.query<PgUserRow>('SELECT * FROM users WHERE id = $1', [id]);
    const row = res.rows[0];
    return row !== undefined ? this.hydrateUser(row) : null;
  }

  public async findUserByEmail(email: string): Promise<StoredUserRecord | null> {
    const res = await this.pool.query<PgUserRow>('SELECT * FROM users WHERE email = $1', [
      email.trim().toLowerCase(),
    ]);
    const row = res.rows[0];
    return row !== undefined ? this.hydrateUser(row) : null;
  }

  public async findUserByOAuth(
    provider: 'github',
    providerUserId: string,
  ): Promise<StoredUserRecord | null> {
    const res = await this.pool.query<PgUserRow>(
      `SELECT u.* FROM users u
       INNER JOIN oauth_accounts oa ON oa.user_id = u.id
       WHERE oa.provider = $1 AND oa.provider_user_id = $2`,
      [provider, providerUserId],
    );
    const row = res.rows[0];
    return row !== undefined ? this.hydrateUser(row) : null;
  }

  public async createUser(input: {
    email: string;
    passwordHash: string | null;
    displayName: string;
    avatarUrl?: string | null;
    emailVerified: boolean;
  }): Promise<StoredUserRecord> {
    const id = randomUuid();
    const normEmail = input.email.trim().toLowerCase();
    const verifiedAt = input.emailVerified ? new Date() : null;
    const res = await this.pool.query<PgUserRow>(
      `INSERT INTO users (id, email, email_verified_at, password_hash, display_name, avatar_url)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING *`,
      [
        id,
        normEmail,
        verifiedAt,
        input.passwordHash,
        input.displayName.trim() || normEmail.split('@')[0] || 'User',
        input.avatarUrl ?? null,
      ],
    );
    return this.hydrateUser(res.rows[0]!);
  }

  public async linkOAuthAccount(input: {
    userId: string;
    provider: 'github';
    providerUserId: string;
    login: string;
    email: string | null;
    avatarUrl?: string | null;
  }): Promise<StoredUserRecord> {
    await this.pool.query(
      `INSERT INTO oauth_accounts (id, user_id, provider, provider_user_id, login, email)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (provider, provider_user_id) DO UPDATE SET login = EXCLUDED.login, email = EXCLUDED.email`,
      [randomUuid(), input.userId, input.provider, input.providerUserId, input.login, input.email],
    );
    await this.pool.query(
      `UPDATE users
       SET email_verified_at = COALESCE(email_verified_at, NOW()),
           avatar_url = COALESCE(NULLIF(avatar_url, ''), $2),
           updated_at = NOW()
       WHERE id = $1`,
      [input.userId, input.avatarUrl ?? null],
    );
    const updated = await this.findUserById(input.userId);
    if (updated === null) throw new Error(`User not found: ${input.userId}`);
    return updated;
  }

  private async setEphemeral(key: string, value: string, ttlSeconds: number): Promise<void> {
    if (this.redis !== null) {
      await this.redis.set(key, value, 'EX', ttlSeconds);
      return;
    }
    this.fallbackEphemeral.set(key, { value, expiresAtMs: Date.now() + ttlSeconds * 1000 });
  }

  private async takeEphemeral(key: string): Promise<string | null> {
    if (this.redis !== null) {
      const val = await this.redis.get(key);
      if (val !== null) await this.redis.del(key);
      return val;
    }
    const hit = this.fallbackEphemeral.get(key);
    this.fallbackEphemeral.delete(key);
    if (hit === undefined || hit.expiresAtMs <= Date.now()) return null;
    return hit.value;
  }

  public async checkAndMarkOtpRateLimit(email: string, windowSeconds: number): Promise<boolean> {
    const key = `archweft:otp_rl:${email.trim().toLowerCase()}`;
    if (this.redis !== null) {
      const res = await this.redis.set(key, '1', 'EX', windowSeconds, 'NX');
      return res === 'OK';
    }
    const existing = this.fallbackEphemeral.get(key);
    if (existing !== undefined && existing.expiresAtMs > Date.now()) return false;
    this.fallbackEphemeral.set(key, { value: '1', expiresAtMs: Date.now() + windowSeconds * 1000 });
    return true;
  }

  public async createEmailOtp(input: {
    email: string;
    purpose: EmailOtpPurpose;
    codeHash: string;
    ttlSeconds: number;
  }): Promise<StoredOtpRecord> {
    const id = randomUuid();
    const expiresAt = new Date(Date.now() + input.ttlSeconds * 1000);
    const res = await this.pool.query<{
      id: string;
      email: string;
      purpose: EmailOtpPurpose;
      code_hash: string;
      attempts: number;
      expires_at: Date;
      consumed_at: Date | null;
      created_at: Date;
    }>(
      `INSERT INTO email_otp_codes (id, email, purpose, code_hash, expires_at)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING *`,
      [id, input.email.trim().toLowerCase(), input.purpose, input.codeHash, expiresAt],
    );
    const row = res.rows[0]!;
    return {
      id: row.id,
      email: row.email,
      purpose: row.purpose,
      codeHash: row.code_hash,
      attempts: row.attempts,
      expiresAt: row.expires_at.toISOString(),
      consumedAt: row.consumed_at ? row.consumed_at.toISOString() : null,
      createdAt: row.created_at.toISOString(),
    };
  }

  public async verifyAndConsumeEmailOtp(input: {
    email: string;
    purpose: EmailOtpPurpose;
    codeHash: string;
    maxAttempts: number;
  }): Promise<
    { ok: true } | { ok: false; reason: 'not_found' | 'expired' | 'too_many_attempts' | 'mismatch' }
  > {
    const res = await this.pool.query<{
      id: string;
      code_hash: string;
      attempts: number;
      expires_at: Date;
    }>(
      `SELECT id, code_hash, attempts, expires_at
       FROM email_otp_codes
       WHERE email = $1 AND purpose = $2 AND consumed_at IS NULL
       ORDER BY created_at DESC LIMIT 1`,
      [input.email.trim().toLowerCase(), input.purpose],
    );
    const row = res.rows[0];
    if (row === undefined) return { ok: false, reason: 'not_found' };
    if (row.expires_at.getTime() <= Date.now()) return { ok: false, reason: 'expired' };
    if (row.attempts >= input.maxAttempts) return { ok: false, reason: 'too_many_attempts' };

    await this.pool.query('UPDATE email_otp_codes SET attempts = attempts + 1 WHERE id = $1', [
      row.id,
    ]);
    if (row.code_hash !== input.codeHash) {
      return { ok: false, reason: 'mismatch' };
    }
    await this.pool.query('UPDATE email_otp_codes SET consumed_at = NOW() WHERE id = $1', [row.id]);
    return { ok: true };
  }

  public async createSession(input: {
    userId: string;
    refreshTokenHash: string;
    deviceLabel: string;
    platform: StoredSessionRecord['platform'];
    ttlSeconds: number;
  }): Promise<StoredSessionRecord> {
    const id = randomUuid();
    const expiresAt = new Date(Date.now() + input.ttlSeconds * 1000);
    const res = await this.pool.query<{
      id: string;
      user_id: string;
      refresh_token_hash: string;
      device_label: string;
      platform: StoredSessionRecord['platform'];
      expires_at: Date;
      revoked_at: Date | null;
      created_at: Date;
    }>(
      `INSERT INTO sessions (id, user_id, refresh_token_hash, device_label, platform, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING *`,
      [id, input.userId, input.refreshTokenHash, input.deviceLabel, input.platform, expiresAt],
    );
    const r = res.rows[0]!;
    return {
      id: r.id,
      userId: r.user_id,
      refreshTokenHash: r.refresh_token_hash,
      deviceLabel: r.device_label,
      platform: r.platform,
      expiresAt: r.expires_at.toISOString(),
      revokedAt: r.revoked_at ? r.revoked_at.toISOString() : null,
      createdAt: r.created_at.toISOString(),
    };
  }

  public async findActiveSessionByRefreshHash(
    refreshTokenHash: string,
  ): Promise<StoredSessionRecord | null> {
    const res = await this.pool.query<{
      id: string;
      user_id: string;
      refresh_token_hash: string;
      device_label: string;
      platform: StoredSessionRecord['platform'];
      expires_at: Date;
      revoked_at: Date | null;
      created_at: Date;
    }>(
      `SELECT * FROM sessions
       WHERE refresh_token_hash = $1 AND revoked_at IS NULL AND expires_at > NOW()`,
      [refreshTokenHash],
    );
    const r = res.rows[0];
    if (r === undefined) return null;
    return {
      id: r.id,
      userId: r.user_id,
      refreshTokenHash: r.refresh_token_hash,
      deviceLabel: r.device_label,
      platform: r.platform,
      expiresAt: r.expires_at.toISOString(),
      revokedAt: null,
      createdAt: r.created_at.toISOString(),
    };
  }

  public async rotateSessionRefreshToken(
    sessionId: string,
    nextHash: string,
    ttlSeconds: number,
  ): Promise<void> {
    const expiresAt = new Date(Date.now() + ttlSeconds * 1000);
    await this.pool.query(
      'UPDATE sessions SET refresh_token_hash = $2, expires_at = $3 WHERE id = $1',
      [sessionId, nextHash, expiresAt],
    );
  }

  public async revokeSessionByRefreshHash(refreshTokenHash: string): Promise<void> {
    await this.pool.query(
      'UPDATE sessions SET revoked_at = NOW() WHERE refresh_token_hash = $1 AND revoked_at IS NULL',
      [refreshTokenHash],
    );
  }

  public async putOAuthState(
    state: string,
    record: OAuthStateRecord,
    ttlSeconds: number,
  ): Promise<void> {
    await this.setEphemeral(`archweft:oauth_state:${state}`, JSON.stringify(record), ttlSeconds);
  }

  public async takeOAuthState(state: string): Promise<OAuthStateRecord | null> {
    const raw = await this.takeEphemeral(`archweft:oauth_state:${state}`);
    return raw !== null ? (JSON.parse(raw) as OAuthStateRecord) : null;
  }

  public async putOAuthExchangeCode(
    code: string,
    record: OAuthExchangeRecord,
    ttlSeconds: number,
  ): Promise<void> {
    await this.setEphemeral(`archweft:oauth_code:${code}`, JSON.stringify(record), ttlSeconds);
  }

  public async takeOAuthExchangeCode(code: string): Promise<OAuthExchangeRecord | null> {
    const raw = await this.takeEphemeral(`archweft:oauth_code:${code}`);
    return raw !== null ? (JSON.parse(raw) as OAuthExchangeRecord) : null;
  }

  public async listProjectsByOwner(ownerUserId: string): Promise<CloudProjectSummary[]> {
    const res = await this.pool.query<PgProjectRow>(
      `SELECT * FROM cloud_projects
       WHERE owner_user_id = $1 AND deleted_at IS NULL
       ORDER BY updated_at DESC`,
      [ownerUserId],
    );
    return res.rows.map(mapProjectRow);
  }

  public async createProject(input: {
    ownerUserId: string;
    workspaceId: string;
    name: string;
    description?: string;
    files: Record<string, string>;
    entityCount: number;
    relationCount: number;
    viewCount: number;
  }): Promise<CloudProjectSnapshot> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const projectId = randomUuid();
      const projRes = await client.query<PgProjectRow>(
        `INSERT INTO cloud_projects
           (id, owner_user_id, workspace_id, name, description, head_revision, entity_count, relation_count, view_count)
         VALUES ($1, $2, $3, $4, $5, 1, $6, $7, $8)
         RETURNING *`,
        [
          projectId,
          input.ownerUserId,
          input.workspaceId,
          input.name,
          input.description ?? null,
          input.entityCount,
          input.relationCount,
          input.viewCount,
        ],
      );
      for (const [relPath, content] of Object.entries(input.files)) {
        await client.query(
          `INSERT INTO cloud_project_files (project_id, rel_path, content, sha256, revision)
           VALUES ($1, $2, $3, $4, 1)`,
          [projectId, relPath, content, sha256Hex(content)],
        );
      }
      await client.query(
        `INSERT INTO cloud_project_revisions
           (id, project_id, revision, parent_revision, author_user_id, message, files_json)
         VALUES ($1, $2, 1, NULL, $3, 'Initial upload', $4::jsonb)`,
        [randomUuid(), projectId, input.ownerUserId, JSON.stringify(input.files)],
      );
      await client.query('COMMIT');
      return {
        project: mapProjectRow(projRes.rows[0]!),
        revision: 1,
        files: { ...input.files },
      };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  private async readProjectFiles(
    projectId: string,
    queryable: { query: Pool['query'] } = this.pool,
  ): Promise<Record<string, string>> {
    const res = await queryable.query<{ rel_path: string; content: string }>(
      'SELECT rel_path, content FROM cloud_project_files WHERE project_id = $1 ORDER BY rel_path ASC',
      [projectId],
    );
    const out: Record<string, string> = {};
    for (const r of res.rows) {
      out[r.rel_path] = r.content;
    }
    return out;
  }

  public async getProjectSnapshot(
    projectId: string,
    ownerUserId: string,
  ): Promise<CloudProjectSnapshot | null> {
    const res = await this.pool.query<PgProjectRow>(
      `SELECT * FROM cloud_projects
       WHERE id = $1 AND owner_user_id = $2 AND deleted_at IS NULL`,
      [projectId, ownerUserId],
    );
    const proj = res.rows[0];
    if (proj === undefined) return null;
    const files = await this.readProjectFiles(projectId);
    return {
      project: mapProjectRow(proj),
      revision: proj.head_revision,
      files,
    };
  }

  public async pushProjectSnapshot(input: {
    projectId: string;
    ownerUserId: string;
    baseRevision: number;
    name?: string;
    description?: string;
    message?: string;
    files: Record<string, string>;
    entityCount: number;
    relationCount: number;
    viewCount: number;
  }): Promise<PushSnapshotResult> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const lockRes = await client.query<PgProjectRow>(
        `SELECT * FROM cloud_projects
         WHERE id = $1 AND owner_user_id = $2 AND deleted_at IS NULL
         FOR UPDATE`,
        [input.projectId, input.ownerUserId],
      );
      const current = lockRes.rows[0];
      if (current === undefined) {
        await client.query('ROLLBACK');
        return { ok: false, reason: 'not_found' };
      }
      if (current.head_revision !== input.baseRevision) {
        const serverFiles = await this.readProjectFiles(input.projectId, client);
        await client.query('ROLLBACK');
        return {
          ok: false,
          reason: 'conflict',
          serverRevision: current.head_revision,
          serverFiles,
        };
      }

      const nextRev = current.head_revision + 1;
      const nextName =
        input.name !== undefined && input.name.trim() !== '' ? input.name.trim() : current.name;
      const nextDesc = input.description !== undefined ? input.description : current.description;
      const updRes = await client.query<PgProjectRow>(
        `UPDATE cloud_projects
         SET head_revision = $2,
             name = $3,
             description = $4,
             entity_count = $5,
             relation_count = $6,
             view_count = $7,
             updated_at = NOW()
         WHERE id = $1
         RETURNING *`,
        [
          input.projectId,
          nextRev,
          nextName,
          nextDesc,
          input.entityCount,
          input.relationCount,
          input.viewCount,
        ],
      );

      await client.query('DELETE FROM cloud_project_files WHERE project_id = $1', [input.projectId]);
      for (const [relPath, content] of Object.entries(input.files)) {
        await client.query(
          `INSERT INTO cloud_project_files (project_id, rel_path, content, sha256, revision)
           VALUES ($1, $2, $3, $4, $5)`,
          [input.projectId, relPath, content, sha256Hex(content), nextRev],
        );
      }
      await client.query(
        `INSERT INTO cloud_project_revisions
           (id, project_id, revision, parent_revision, author_user_id, message, files_json)
         VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)`,
        [
          randomUuid(),
          input.projectId,
          nextRev,
          current.head_revision,
          input.ownerUserId,
          input.message ?? '',
          JSON.stringify(input.files),
        ],
      );
      await client.query('COMMIT');
      return {
        ok: true,
        snapshot: {
          project: mapProjectRow(updRes.rows[0]!),
          revision: nextRev,
          files: { ...input.files },
        },
      };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  public async softDeleteProject(projectId: string, ownerUserId: string): Promise<boolean> {
    const res = await this.pool.query(
      `UPDATE cloud_projects SET deleted_at = NOW()
       WHERE id = $1 AND owner_user_id = $2 AND deleted_at IS NULL`,
      [projectId, ownerUserId],
    );
    if ((res.rowCount ?? 0) === 0) return false;
    await this.pool.query(
      'UPDATE share_links SET revoked_at = NOW() WHERE project_id = $1 AND revoked_at IS NULL',
      [projectId],
    );
    return true;
  }

  public async createShareLink(input: {
    projectId: string;
    ownerUserId: string;
    title: string;
    pinnedRevision: number | null;
    expiresAt: string | null;
  }): Promise<CloudShareLink | null> {
    const owned = await this.pool.query<{ id: string; name: string }>(
      'SELECT id, name FROM cloud_projects WHERE id = $1 AND owner_user_id = $2 AND deleted_at IS NULL',
      [input.projectId, input.ownerUserId],
    );
    const proj = owned.rows[0];
    if (proj === undefined) return null;

    const id = randomUuid();
    const slug = randomShareSlug();
    const res = await this.pool.query<{
      id: string;
      slug: string;
      project_id: string;
      title: string;
      pinned_revision: number | null;
      expires_at: Date | null;
      revoked_at: Date | null;
      view_count: number;
      created_at: Date;
    }>(
      `INSERT INTO share_links (id, slug, project_id, created_by_user_id, title, pinned_revision, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING *`,
      [
        id,
        slug,
        proj.id,
        input.ownerUserId,
        input.title.trim() || proj.name,
        input.pinnedRevision,
        input.expiresAt !== null ? new Date(input.expiresAt) : null,
      ],
    );
    const row = res.rows[0]!;
    return {
      id: row.id,
      slug: row.slug,
      projectId: row.project_id,
      title: row.title,
      pinnedRevision: row.pinned_revision,
      expiresAt: row.expires_at ? row.expires_at.toISOString() : null,
      revokedAt: row.revoked_at ? row.revoked_at.toISOString() : null,
      viewCount: row.view_count,
      createdAt: row.created_at.toISOString(),
    };
  }

  public async listShareLinks(projectId: string, ownerUserId: string): Promise<CloudShareLink[]> {
    const res = await this.pool.query<{
      id: string;
      slug: string;
      project_id: string;
      title: string;
      pinned_revision: number | null;
      expires_at: Date | null;
      revoked_at: Date | null;
      view_count: number;
      created_at: Date;
    }>(
      `SELECT sl.* FROM share_links sl
       INNER JOIN cloud_projects cp ON cp.id = sl.project_id
       WHERE sl.project_id = $1 AND cp.owner_user_id = $2 AND cp.deleted_at IS NULL
       ORDER BY sl.created_at DESC`,
      [projectId, ownerUserId],
    );
    return res.rows.map((row) => ({
      id: row.id,
      slug: row.slug,
      projectId: row.project_id,
      title: row.title,
      pinnedRevision: row.pinned_revision,
      expiresAt: row.expires_at ? row.expires_at.toISOString() : null,
      revokedAt: row.revoked_at ? row.revoked_at.toISOString() : null,
      viewCount: row.view_count,
      createdAt: row.created_at.toISOString(),
    }));
  }

  public async revokeShareLink(
    projectId: string,
    shareId: string,
    ownerUserId: string,
  ): Promise<boolean> {
    const res = await this.pool.query(
      `UPDATE share_links sl
       SET revoked_at = NOW()
       FROM cloud_projects cp
       WHERE sl.id = $1 AND sl.project_id = $2 AND cp.id = sl.project_id
         AND cp.owner_user_id = $3 AND sl.revoked_at IS NULL`,
      [shareId, projectId, ownerUserId],
    );
    return (res.rowCount ?? 0) > 0;
  }

  public async resolvePublicShare(slug: string): Promise<CloudPublicSharePayload | null> {
    const res = await this.pool.query<{
      id: string;
      slug: string;
      title: string;
      project_id: string;
      project_name: string;
      head_revision: number;
      pinned_revision: number | null;
      expires_at: Date | null;
    }>(
      `SELECT sl.id, sl.slug, sl.title, sl.project_id, cp.name AS project_name,
              cp.head_revision, sl.pinned_revision, sl.expires_at
       FROM share_links sl
       INNER JOIN cloud_projects cp ON cp.id = sl.project_id
       WHERE sl.slug = $1
         AND sl.revoked_at IS NULL
         AND (sl.expires_at IS NULL OR sl.expires_at > NOW())
         AND cp.deleted_at IS NULL`,
      [slug],
    );
    const row = res.rows[0];
    if (row === undefined) return null;

    let files: Record<string, string>;
    const targetRevision = row.pinned_revision ?? row.head_revision;
    if (row.pinned_revision !== null) {
      const revRes = await this.pool.query<{ files_json: Record<string, string> }>(
        'SELECT files_json FROM cloud_project_revisions WHERE project_id = $1 AND revision = $2',
        [row.project_id, row.pinned_revision],
      );
      const snap = revRes.rows[0]?.files_json;
      if (snap === undefined) return null;
      files = snap;
    } else {
      files = await this.readProjectFiles(row.project_id);
    }

    await this.pool.query('UPDATE share_links SET view_count = view_count + 1 WHERE id = $1', [
      row.id,
    ]);
    return {
      slug: row.slug,
      title: row.title,
      projectName: row.project_name,
      revision: targetRevision,
      pinned: row.pinned_revision !== null,
      expiresAt: row.expires_at ? row.expires_at.toISOString() : null,
      files,
    };
  }
}
