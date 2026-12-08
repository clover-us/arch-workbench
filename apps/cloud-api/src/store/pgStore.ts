import fs from 'node:fs';
import path from 'node:path';
import Redis from 'ioredis';
import { Pool } from 'pg';
import type {
  CloudCommentStatus,
  CloudCommentTargetType,
  CloudOrgInvite,
  CloudOrgMember,
  CloudOrgRole,
  CloudOrganizationSummary,
  CloudProjectSnapshot,
  CloudProjectSummary,
  CloudPublicSharePayload,
  CloudReviewComment,
  CloudRevisionSnapshot,
  CloudRevisionSummary,
  CloudShareLink,
  EmailOtpPurpose,
} from '../../../../src/core/storage/cloudContract';
import { randomShareSlug, randomUuid, sha256Hex } from '../crypto';
import type {
  AcceptInviteResult,
  CloudRepository,
  CommentMutationResult,
  OAuthExchangeRecord,
  OAuthStateRecord,
  OrgMutationResult,
  PushSnapshotResult,
  StoredOtpRecord,
  StoredSessionRecord,
  StoredUserRecord,
} from './types';

function makeOrgSlug(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
  const suffix = randomShareSlug().slice(0, 6).toLowerCase();
  return `${base || 'team'}-${suffix}`;
}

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
  org_id: string | null;
  workspace_id: string;
  name: string;
  description: string | null;
  head_revision: number;
  entity_count: number;
  relation_count: number;
  view_count: number;
  created_at: Date;
  updated_at: Date;
  member_role?: CloudOrgRole | null;
}

function mapProjectRow(row: PgProjectRow, explicitRole?: CloudOrgRole): CloudProjectSummary {
  const resolvedRole = explicitRole ?? row.member_role ?? undefined;
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    orgId: row.org_id ?? null,
    ...(resolvedRole !== undefined ? { role: resolvedRole } : {}),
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
    const dirCandidates = [
      path.resolve(__dirname, '../../migrations'),
      path.resolve(__dirname, '../../../../migrations'),
      path.resolve(process.cwd(), 'migrations'),
    ];
    const migrationsDir = dirCandidates.find((d) => fs.existsSync(d) && fs.statSync(d).isDirectory());
    if (migrationsDir === undefined) return;
    const files = fs
      .readdirSync(migrationsDir)
      .filter((f) => f.endsWith('.sql'))
      .sort((a, b) => a.localeCompare(b));
    for (const file of files) {
      const sql = fs.readFileSync(path.join(migrationsDir, file), 'utf8');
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

  public async ensureExternalUser(input: { id: string; email: string }): Promise<StoredUserRecord> {
    const existing = await this.findUserById(input.id);
    if (existing !== null) return existing;
    const normEmail = input.email.trim().toLowerCase();
    const displayName = normEmail.split('@')[0] || 'User';
    await this.pool.query(
      `INSERT INTO users (id, email, email_verified_at, password_hash, display_name, avatar_url)
       VALUES ($1, $2, NOW(), NULL, $3, NULL)
       ON CONFLICT (id) DO NOTHING`,
      [input.id, normEmail, displayName],
    );
    const loaded = await this.findUserById(input.id);
    if (loaded !== null) return loaded;
    const byEmail = await this.findUserByEmail(normEmail);
    if (byEmail !== null) return byEmail;
    throw new Error(`Failed to ensure external shadow user ${input.id}`);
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

  // --- Organizations & Team RBAC (M2) ---

  private async readOrgSummary(orgId: string, role: CloudOrgRole): Promise<CloudOrganizationSummary | null> {
    const res = await this.pool.query<{
      id: string;
      name: string;
      slug: string;
      created_at: Date;
      member_count: string;
      project_count: string;
    }>(
      `SELECT o.id, o.name, o.slug, o.created_at,
              (SELECT COUNT(*) FROM organization_members om WHERE om.org_id = o.id)::text AS member_count,
              (SELECT COUNT(*) FROM cloud_projects cp WHERE cp.org_id = o.id AND cp.deleted_at IS NULL)::text AS project_count
       FROM organizations o
       WHERE o.id = $1`,
      [orgId],
    );
    const row = res.rows[0];
    if (row === undefined) return null;
    return {
      id: row.id,
      name: row.name,
      slug: row.slug,
      role,
      memberCount: Number(row.member_count) || 0,
      projectCount: Number(row.project_count) || 0,
      createdAt: row.created_at.toISOString(),
    };
  }

  public async listOrganizations(userId: string): Promise<CloudOrganizationSummary[]> {
    const res = await this.pool.query<{
      id: string;
      name: string;
      slug: string;
      role: CloudOrgRole;
      created_at: Date;
      member_count: string;
      project_count: string;
    }>(
      `SELECT o.id, o.name, o.slug, om.role, o.created_at,
              (SELECT COUNT(*) FROM organization_members m2 WHERE m2.org_id = o.id)::text AS member_count,
              (SELECT COUNT(*) FROM cloud_projects cp WHERE cp.org_id = o.id AND cp.deleted_at IS NULL)::text AS project_count
       FROM organizations o
       INNER JOIN organization_members om ON om.org_id = o.id
       WHERE om.user_id = $1
       ORDER BY o.created_at DESC`,
      [userId],
    );
    return res.rows.map((r) => ({
      id: r.id,
      name: r.name,
      slug: r.slug,
      role: r.role,
      memberCount: Number(r.member_count) || 0,
      projectCount: Number(r.project_count) || 0,
      createdAt: r.created_at.toISOString(),
    }));
  }

  public async createOrganization(input: {
    name: string;
    ownerUserId: string;
  }): Promise<CloudOrganizationSummary> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const orgId = randomUuid();
      const slug = makeOrgSlug(input.name);
      const orgRes = await client.query<{ id: string; name: string; slug: string; created_at: Date }>(
        `INSERT INTO organizations (id, name, slug, created_by_user_id)
         VALUES ($1, $2, $3, $4)
         RETURNING id, name, slug, created_at`,
        [orgId, input.name.trim(), slug, input.ownerUserId],
      );
      await client.query(
        `INSERT INTO organization_members (org_id, user_id, role)
         VALUES ($1, $2, 'owner')`,
        [orgId, input.ownerUserId],
      );
      await client.query('COMMIT');
      const row = orgRes.rows[0]!;
      return {
        id: row.id,
        name: row.name,
        slug: row.slug,
        role: 'owner',
        memberCount: 1,
        projectCount: 0,
        createdAt: row.created_at.toISOString(),
      };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  public async getOrgMemberRole(orgId: string, userId: string): Promise<CloudOrgRole | null> {
    const res = await this.pool.query<{ role: CloudOrgRole }>(
      'SELECT role FROM organization_members WHERE org_id = $1 AND user_id = $2',
      [orgId, userId],
    );
    return res.rows[0]?.role ?? null;
  }

  public async listOrgMembers(orgId: string): Promise<CloudOrgMember[]> {
    const res = await this.pool.query<{
      user_id: string;
      email: string;
      display_name: string;
      avatar_url: string | null;
      role: CloudOrgRole;
      joined_at: Date;
    }>(
      `SELECT om.user_id, u.email, u.display_name, u.avatar_url, om.role, om.joined_at
       FROM organization_members om
       INNER JOIN users u ON u.id = om.user_id
       WHERE om.org_id = $1
       ORDER BY CASE om.role WHEN 'owner' THEN 0 WHEN 'editor' THEN 1 ELSE 2 END, om.joined_at ASC`,
      [orgId],
    );
    return res.rows.map((r) => ({
      userId: r.user_id,
      email: r.email,
      displayName: r.display_name,
      ...(r.avatar_url ? { avatarUrl: r.avatar_url } : {}),
      role: r.role,
      joinedAt: r.joined_at.toISOString(),
    }));
  }

  public async updateOrgMemberRole(
    orgId: string,
    targetUserId: string,
    role: CloudOrgRole,
  ): Promise<OrgMutationResult> {
    const currentRes = await this.pool.query<{ role: CloudOrgRole }>(
      'SELECT role FROM organization_members WHERE org_id = $1 AND user_id = $2',
      [orgId, targetUserId],
    );
    const current = currentRes.rows[0];
    if (current === undefined) return { ok: false, reason: 'not_found' };
    if (current.role === 'owner' && role !== 'owner') {
      const ownersRes = await this.pool.query<{ cnt: string }>(
        `SELECT COUNT(*)::text AS cnt FROM organization_members WHERE org_id = $1 AND role = 'owner'`,
        [orgId],
      );
      if ((Number(ownersRes.rows[0]?.cnt) || 0) <= 1) {
        return { ok: false, reason: 'last_owner' };
      }
    }
    await this.pool.query(
      'UPDATE organization_members SET role = $3 WHERE org_id = $1 AND user_id = $2',
      [orgId, targetUserId, role],
    );
    return { ok: true };
  }

  public async removeOrgMember(orgId: string, targetUserId: string): Promise<OrgMutationResult> {
    const currentRes = await this.pool.query<{ role: CloudOrgRole }>(
      'SELECT role FROM organization_members WHERE org_id = $1 AND user_id = $2',
      [orgId, targetUserId],
    );
    const current = currentRes.rows[0];
    if (current === undefined) return { ok: false, reason: 'not_found' };
    if (current.role === 'owner') {
      const ownersRes = await this.pool.query<{ cnt: string }>(
        `SELECT COUNT(*)::text AS cnt FROM organization_members WHERE org_id = $1 AND role = 'owner'`,
        [orgId],
      );
      if ((Number(ownersRes.rows[0]?.cnt) || 0) <= 1) {
        return { ok: false, reason: 'last_owner' };
      }
    }
    await this.pool.query('DELETE FROM organization_members WHERE org_id = $1 AND user_id = $2', [
      orgId,
      targetUserId,
    ]);
    return { ok: true };
  }

  public async listOrgInvites(orgId: string): Promise<CloudOrgInvite[]> {
    const res = await this.pool.query<{
      id: string;
      org_id: string;
      code: string;
      role: Exclude<CloudOrgRole, 'owner'>;
      email: string | null;
      max_uses: number;
      used_count: number;
      expires_at: Date | null;
      revoked_at: Date | null;
      created_at: Date;
    }>(
      `SELECT id, org_id, code, role, email, max_uses, used_count, expires_at, revoked_at, created_at
       FROM organization_invites
       WHERE org_id = $1
       ORDER BY created_at DESC`,
      [orgId],
    );
    return res.rows.map((r) => ({
      id: r.id,
      orgId: r.org_id,
      code: r.code,
      role: r.role,
      email: r.email,
      maxUses: r.max_uses,
      usedCount: r.used_count,
      expiresAt: r.expires_at ? r.expires_at.toISOString() : null,
      revokedAt: r.revoked_at ? r.revoked_at.toISOString() : null,
      createdAt: r.created_at.toISOString(),
    }));
  }

  public async createOrgInvite(input: {
    orgId: string;
    createdByUserId: string;
    role: Exclude<CloudOrgRole, 'owner'>;
    email: string | null;
    maxUses: number;
    expiresAt: string | null;
  }): Promise<CloudOrgInvite> {
    const id = randomUuid();
    const code = `aw_inv_${randomShareSlug()}`;
    const res = await this.pool.query<{
      id: string;
      org_id: string;
      code: string;
      role: Exclude<CloudOrgRole, 'owner'>;
      email: string | null;
      max_uses: number;
      used_count: number;
      expires_at: Date | null;
      revoked_at: Date | null;
      created_at: Date;
    }>(
      `INSERT INTO organization_invites
         (id, org_id, code, role, email, created_by_user_id, max_uses, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING id, org_id, code, role, email, max_uses, used_count, expires_at, revoked_at, created_at`,
      [
        id,
        input.orgId,
        code,
        input.role,
        input.email ? input.email.trim().toLowerCase() : null,
        input.createdByUserId,
        input.maxUses,
        input.expiresAt !== null ? new Date(input.expiresAt) : null,
      ],
    );
    const r = res.rows[0]!;
    return {
      id: r.id,
      orgId: r.org_id,
      code: r.code,
      role: r.role,
      email: r.email,
      maxUses: r.max_uses,
      usedCount: r.used_count,
      expiresAt: r.expires_at ? r.expires_at.toISOString() : null,
      revokedAt: r.revoked_at ? r.revoked_at.toISOString() : null,
      createdAt: r.created_at.toISOString(),
    };
  }

  public async revokeOrgInvite(orgId: string, inviteId: string): Promise<boolean> {
    const res = await this.pool.query(
      `UPDATE organization_invites SET revoked_at = NOW()
       WHERE id = $1 AND org_id = $2 AND revoked_at IS NULL`,
      [inviteId, orgId],
    );
    return (res.rowCount ?? 0) > 0;
  }

  public async acceptOrgInvite(input: {
    code: string;
    userId: string;
    userEmail: string;
  }): Promise<AcceptInviteResult> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const invRes = await client.query<{
        id: string;
        org_id: string;
        role: Exclude<CloudOrgRole, 'owner'>;
        email: string | null;
        max_uses: number;
        used_count: number;
        expires_at: Date | null;
        revoked_at: Date | null;
      }>('SELECT * FROM organization_invites WHERE code = $1 FOR UPDATE', [input.code.trim()]);
      const inv = invRes.rows[0];
      if (inv === undefined) {
        await client.query('ROLLBACK');
        return { ok: false, reason: 'not_found' };
      }
      if (inv.revoked_at !== null) {
        await client.query('ROLLBACK');
        return { ok: false, reason: 'revoked' };
      }
      if (inv.expires_at !== null && inv.expires_at.getTime() <= Date.now()) {
        await client.query('ROLLBACK');
        return { ok: false, reason: 'expired' };
      }
      if (inv.used_count >= inv.max_uses) {
        await client.query('ROLLBACK');
        return { ok: false, reason: 'max_uses_reached' };
      }
      if (inv.email !== null && inv.email !== input.userEmail.trim().toLowerCase()) {
        await client.query('ROLLBACK');
        return { ok: false, reason: 'email_mismatch' };
      }

      const existingRes = await client.query<{ role: CloudOrgRole }>(
        'SELECT role FROM organization_members WHERE org_id = $1 AND user_id = $2',
        [inv.org_id, input.userId],
      );
      let effectiveRole: CloudOrgRole = inv.role;
      if (existingRes.rows[0] !== undefined) {
        effectiveRole = existingRes.rows[0].role;
      } else {
        await client.query(
          `INSERT INTO organization_members (org_id, user_id, role)
           VALUES ($1, $2, $3)`,
          [inv.org_id, input.userId, inv.role],
        );
        await client.query(
          'UPDATE organization_invites SET used_count = used_count + 1 WHERE id = $1',
          [inv.id],
        );
      }
      await client.query('COMMIT');
      const summary = await this.readOrgSummary(inv.org_id, effectiveRole);
      if (summary === null) return { ok: false, reason: 'not_found' };
      return { ok: true, org: summary };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  // --- Cloud Projects & RBAC ---

  public async resolveProjectRole(projectId: string, userId: string): Promise<CloudOrgRole | null> {
    const res = await this.pool.query<{
      owner_user_id: string;
      org_id: string | null;
      member_role: CloudOrgRole | null;
    }>(
      `SELECT cp.owner_user_id, cp.org_id, om.role AS member_role
       FROM cloud_projects cp
       LEFT JOIN organization_members om ON om.org_id = cp.org_id AND om.user_id = $2
       WHERE cp.id = $1 AND cp.deleted_at IS NULL`,
      [projectId, userId],
    );
    const row = res.rows[0];
    if (row === undefined) return null;
    if (row.org_id === null) {
      return row.owner_user_id === userId ? 'owner' : null;
    }
    return row.member_role ?? null;
  }

  public async listProjectsByOwner(
    userId: string,
    options?: { orgId?: string | 'personal' | 'all' },
  ): Promise<CloudProjectSummary[]> {
    const filter = options?.orgId ?? 'all';
    const params: unknown[] = [userId];
    let scopeClause = `( (cp.org_id IS NULL AND cp.owner_user_id = $1) OR (cp.org_id IS NOT NULL AND om.role IS NOT NULL) )`;
    if (filter === 'personal') {
      scopeClause = `(cp.org_id IS NULL AND cp.owner_user_id = $1)`;
    } else if (filter !== 'all') {
      params.push(filter);
      scopeClause = `(cp.org_id = $2 AND om.role IS NOT NULL)`;
    }

    const res = await this.pool.query<PgProjectRow>(
      `SELECT cp.*,
              CASE WHEN cp.org_id IS NULL THEN 'owner' ELSE om.role END AS member_role
       FROM cloud_projects cp
       LEFT JOIN organization_members om ON om.org_id = cp.org_id AND om.user_id = $1
       WHERE cp.deleted_at IS NULL AND ${scopeClause}
       ORDER BY cp.updated_at DESC`,
      params,
    );
    return res.rows.map((r) => mapProjectRow(r));
  }

  public async createProject(input: {
    ownerUserId: string;
    orgId?: string | null;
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
      const orgId = input.orgId ?? null;
      const projRes = await client.query<PgProjectRow>(
        `INSERT INTO cloud_projects
           (id, owner_user_id, org_id, workspace_id, name, description, head_revision, entity_count, relation_count, view_count)
         VALUES ($1, $2, $3, $4, $5, $6, 1, $7, $8, $9)
         RETURNING *`,
        [
          projectId,
          input.ownerUserId,
          orgId,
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
      const role =
        orgId !== null ? ((await this.getOrgMemberRole(orgId, input.ownerUserId)) ?? 'editor') : 'owner';
      return {
        project: mapProjectRow(projRes.rows[0]!, role),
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
    userId: string,
  ): Promise<CloudProjectSnapshot | null> {
    const role = await this.resolveProjectRole(projectId, userId);
    if (role === null) return null;
    const res = await this.pool.query<PgProjectRow>(
      `SELECT * FROM cloud_projects WHERE id = $1 AND deleted_at IS NULL`,
      [projectId],
    );
    const proj = res.rows[0];
    if (proj === undefined) return null;
    const files = await this.readProjectFiles(projectId);
    return {
      project: mapProjectRow(proj, role),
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
    const role = await this.resolveProjectRole(input.projectId, input.ownerUserId);
    if (role === null) {
      return { ok: false, reason: 'not_found' };
    }
    if (role === 'viewer') {
      return { ok: false, reason: 'forbidden' };
    }

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const lockRes = await client.query<PgProjectRow>(
        `SELECT * FROM cloud_projects
         WHERE id = $1 AND deleted_at IS NULL
         FOR UPDATE`,
        [input.projectId],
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
          project: mapProjectRow(updRes.rows[0]!, role),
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

  public async softDeleteProject(
    projectId: string,
    userId: string,
  ): Promise<'deleted' | 'not_found' | 'forbidden'> {
    const role = await this.resolveProjectRole(projectId, userId);
    if (role === null) return 'not_found';
    if (role !== 'owner') return 'forbidden';

    const res = await this.pool.query(
      `UPDATE cloud_projects SET deleted_at = NOW()
       WHERE id = $1 AND deleted_at IS NULL`,
      [projectId],
    );
    if ((res.rowCount ?? 0) === 0) return 'not_found';
    await this.pool.query(
      'UPDATE share_links SET revoked_at = NOW() WHERE project_id = $1 AND revoked_at IS NULL',
      [projectId],
    );
    return 'deleted';
  }

  // --- Cloud Revision History (M2) ---

  public async listProjectRevisions(
    projectId: string,
    userId: string,
    limit = 50,
  ): Promise<CloudRevisionSummary[] | null> {
    const role = await this.resolveProjectRole(projectId, userId);
    if (role === null) return null;
    const safeLimit = Math.max(1, Math.min(200, limit));
    const res = await this.pool.query<{
      id: string;
      project_id: string;
      revision: number;
      parent_revision: number | null;
      author_user_id: string;
      author_name: string | null;
      author_email: string | null;
      message: string;
      created_at: Date;
    }>(
      `SELECT r.id, r.project_id, r.revision, r.parent_revision, r.author_user_id,
              u.display_name AS author_name, u.email AS author_email, r.message, r.created_at
       FROM cloud_project_revisions r
       LEFT JOIN users u ON u.id = r.author_user_id
       WHERE r.project_id = $1
       ORDER BY r.revision DESC
       LIMIT $2`,
      [projectId, safeLimit],
    );
    return res.rows.map((r) => ({
      id: r.id,
      projectId: r.project_id,
      revision: r.revision,
      parentRevision: r.parent_revision,
      authorUserId: r.author_user_id,
      authorName: r.author_name || r.author_email || 'Member',
      message: r.message,
      createdAt: r.created_at.toISOString(),
    }));
  }

  public async getProjectRevisionSnapshot(
    projectId: string,
    revision: number,
    userId: string,
  ): Promise<CloudRevisionSnapshot | null> {
    const role = await this.resolveProjectRole(projectId, userId);
    if (role === null) return null;
    const res = await this.pool.query<{
      project_id: string;
      revision: number;
      author_user_id: string;
      author_name: string | null;
      author_email: string | null;
      message: string;
      files_json: Record<string, string>;
      created_at: Date;
    }>(
      `SELECT r.project_id, r.revision, r.author_user_id,
              u.display_name AS author_name, u.email AS author_email,
              r.message, r.files_json, r.created_at
       FROM cloud_project_revisions r
       LEFT JOIN users u ON u.id = r.author_user_id
       WHERE r.project_id = $1 AND r.revision = $2`,
      [projectId, revision],
    );
    const row = res.rows[0];
    if (row === undefined) return null;
    return {
      projectId: row.project_id,
      revision: row.revision,
      authorUserId: row.author_user_id,
      authorName: row.author_name || row.author_email || 'Member',
      message: row.message,
      createdAt: row.created_at.toISOString(),
      files: row.files_json,
    };
  }

  // --- Review Comments (M2) ---

  private mapCommentRow(row: {
    id: string;
    project_id: string;
    target_type: CloudCommentTargetType;
    target_id: string;
    target_label: string | null;
    author_user_id: string;
    author_name: string | null;
    author_email: string | null;
    author_avatar_url: string | null;
    parent_comment_id: string | null;
    body: string;
    status: CloudCommentStatus;
    resolved_by_user_id: string | null;
    resolved_at: Date | null;
    created_at: Date;
    updated_at: Date;
  }): CloudReviewComment {
    return {
      id: row.id,
      projectId: row.project_id,
      targetType: row.target_type,
      targetId: row.target_id,
      ...(row.target_label !== null ? { targetLabel: row.target_label } : {}),
      authorUserId: row.author_user_id,
      authorName: row.author_name || row.author_email || 'Member',
      ...(row.author_avatar_url ? { authorAvatarUrl: row.author_avatar_url } : {}),
      parentCommentId: row.parent_comment_id,
      body: row.body,
      status: row.status,
      resolvedByUserId: row.resolved_by_user_id,
      resolvedAt: row.resolved_at ? row.resolved_at.toISOString() : null,
      createdAt: row.created_at.toISOString(),
      updatedAt: row.updated_at.toISOString(),
    };
  }

  public async listProjectComments(
    projectId: string,
    userId: string,
    filters?: { status?: CloudCommentStatus; targetType?: CloudCommentTargetType; targetId?: string },
  ): Promise<CloudReviewComment[] | null> {
    const role = await this.resolveProjectRole(projectId, userId);
    if (role === null) return null;
    const params: unknown[] = [projectId];
    const clauses: string[] = ['c.project_id = $1'];
    if (filters?.status !== undefined) {
      params.push(filters.status);
      clauses.push(`c.status = $${params.length}`);
    }
    if (filters?.targetType !== undefined) {
      params.push(filters.targetType);
      clauses.push(`c.target_type = $${params.length}`);
    }
    if (filters?.targetId !== undefined) {
      params.push(filters.targetId);
      clauses.push(`c.target_id = $${params.length}`);
    }
    const res = await this.pool.query<{
      id: string;
      project_id: string;
      target_type: CloudCommentTargetType;
      target_id: string;
      target_label: string | null;
      author_user_id: string;
      author_name: string | null;
      author_email: string | null;
      author_avatar_url: string | null;
      parent_comment_id: string | null;
      body: string;
      status: CloudCommentStatus;
      resolved_by_user_id: string | null;
      resolved_at: Date | null;
      created_at: Date;
      updated_at: Date;
    }>(
      `SELECT c.*, u.display_name AS author_name, u.email AS author_email, u.avatar_url AS author_avatar_url
       FROM project_comments c
       LEFT JOIN users u ON u.id = c.author_user_id
       WHERE ${clauses.join(' AND ')}
       ORDER BY c.created_at ASC`,
      params,
    );
    return res.rows.map((r) => this.mapCommentRow(r));
  }

  public async createProjectComment(input: {
    projectId: string;
    authorUserId: string;
    targetType: CloudCommentTargetType;
    targetId: string;
    targetLabel?: string;
    parentCommentId: string | null;
    body: string;
  }): Promise<CommentMutationResult> {
    const role = await this.resolveProjectRole(input.projectId, input.authorUserId);
    if (role === null) return { ok: false, reason: 'not_found' };
    if (input.parentCommentId !== null) {
      const parentCheck = await this.pool.query<{ id: string }>(
        'SELECT id FROM project_comments WHERE id = $1 AND project_id = $2',
        [input.parentCommentId, input.projectId],
      );
      if (parentCheck.rows.length === 0) return { ok: false, reason: 'not_found' };
    }

    const id = randomUuid();
    await this.pool.query(
      `INSERT INTO project_comments
         (id, project_id, target_type, target_id, target_label, author_user_id, parent_comment_id, body, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'open')`,
      [
        id,
        input.projectId,
        input.targetType,
        input.targetId,
        input.targetLabel ?? null,
        input.authorUserId,
        input.parentCommentId,
        input.body,
      ],
    );
    const loaded = await this.pool.query<{
      id: string;
      project_id: string;
      target_type: CloudCommentTargetType;
      target_id: string;
      target_label: string | null;
      author_user_id: string;
      author_name: string | null;
      author_email: string | null;
      author_avatar_url: string | null;
      parent_comment_id: string | null;
      body: string;
      status: CloudCommentStatus;
      resolved_by_user_id: string | null;
      resolved_at: Date | null;
      created_at: Date;
      updated_at: Date;
    }>(
      `SELECT c.*, u.display_name AS author_name, u.email AS author_email, u.avatar_url AS author_avatar_url
       FROM project_comments c
       LEFT JOIN users u ON u.id = c.author_user_id
       WHERE c.id = $1`,
      [id],
    );
    return { ok: true, comment: this.mapCommentRow(loaded.rows[0]!) };
  }

  public async updateProjectComment(input: {
    projectId: string;
    commentId: string;
    actorUserId: string;
    actorRole: CloudOrgRole;
    status?: CloudCommentStatus;
    body?: string;
  }): Promise<CommentMutationResult> {
    const existingRes = await this.pool.query<{ author_user_id: string }>(
      'SELECT author_user_id FROM project_comments WHERE id = $1 AND project_id = $2',
      [input.commentId, input.projectId],
    );
    const existing = existingRes.rows[0];
    if (existing === undefined) return { ok: false, reason: 'not_found' };
    const isAuthor = existing.author_user_id === input.actorUserId;
    if (input.body !== undefined && !isAuthor && input.actorRole !== 'owner') {
      return { ok: false, reason: 'forbidden' };
    }
    if (
      input.status !== undefined &&
      !isAuthor &&
      input.actorRole !== 'editor' &&
      input.actorRole !== 'owner'
    ) {
      return { ok: false, reason: 'forbidden' };
    }

    const sets: string[] = ['updated_at = NOW()'];
    const params: unknown[] = [input.commentId, input.projectId];
    if (input.body !== undefined) {
      params.push(input.body);
      sets.push(`body = $${params.length}`);
    }
    if (input.status !== undefined) {
      params.push(input.status);
      sets.push(`status = $${params.length}`);
      if (input.status === 'resolved') {
        params.push(input.actorUserId);
        sets.push(`resolved_by_user_id = $${params.length}`, 'resolved_at = NOW()');
      } else {
        sets.push('resolved_by_user_id = NULL', 'resolved_at = NULL');
      }
    }

    await this.pool.query(
      `UPDATE project_comments SET ${sets.join(', ')} WHERE id = $1 AND project_id = $2`,
      params,
    );
    const loaded = await this.pool.query<{
      id: string;
      project_id: string;
      target_type: CloudCommentTargetType;
      target_id: string;
      target_label: string | null;
      author_user_id: string;
      author_name: string | null;
      author_email: string | null;
      author_avatar_url: string | null;
      parent_comment_id: string | null;
      body: string;
      status: CloudCommentStatus;
      resolved_by_user_id: string | null;
      resolved_at: Date | null;
      created_at: Date;
      updated_at: Date;
    }>(
      `SELECT c.*, u.display_name AS author_name, u.email AS author_email, u.avatar_url AS author_avatar_url
       FROM project_comments c
       LEFT JOIN users u ON u.id = c.author_user_id
       WHERE c.id = $1`,
      [input.commentId],
    );
    return { ok: true, comment: this.mapCommentRow(loaded.rows[0]!) };
  }

  public async deleteProjectComment(
    projectId: string,
    commentId: string,
    actorUserId: string,
    actorRole: CloudOrgRole,
  ): Promise<'deleted' | 'not_found' | 'forbidden'> {
    const existingRes = await this.pool.query<{ author_user_id: string }>(
      'SELECT author_user_id FROM project_comments WHERE id = $1 AND project_id = $2',
      [commentId, projectId],
    );
    const existing = existingRes.rows[0];
    if (existing === undefined) return 'not_found';
    if (existing.author_user_id !== actorUserId && actorRole !== 'owner') {
      return 'forbidden';
    }
    await this.pool.query('DELETE FROM project_comments WHERE id = $1 AND project_id = $2', [
      commentId,
      projectId,
    ]);
    return 'deleted';
  }

  // --- Read-only Share Links ---

  public async createShareLink(input: {
    projectId: string;
    ownerUserId: string;
    title: string;
    pinnedRevision: number | null;
    expiresAt: string | null;
  }): Promise<CloudShareLink | null> {
    const role = await this.resolveProjectRole(input.projectId, input.ownerUserId);
    if (role !== 'owner' && role !== 'editor') return null;

    const owned = await this.pool.query<{ id: string; name: string }>(
      'SELECT id, name FROM cloud_projects WHERE id = $1 AND deleted_at IS NULL',
      [input.projectId],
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

  public async listShareLinks(projectId: string, userId: string): Promise<CloudShareLink[]> {
    const role = await this.resolveProjectRole(projectId, userId);
    if (role === null) return [];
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
       WHERE sl.project_id = $1
       ORDER BY sl.created_at DESC`,
      [projectId],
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
    userId: string,
  ): Promise<boolean> {
    const role = await this.resolveProjectRole(projectId, userId);
    if (role !== 'owner' && role !== 'editor') return false;
    const res = await this.pool.query(
      `UPDATE share_links
       SET revoked_at = NOW()
       WHERE id = $1 AND project_id = $2 AND revoked_at IS NULL`,
      [shareId, projectId],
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
