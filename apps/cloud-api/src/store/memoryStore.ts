import type {
  CloudProjectSnapshot,
  CloudProjectSummary,
  CloudPublicSharePayload,
  CloudShareLink,
} from '../../../../src/core/storage/cloudContract';
import { randomShareSlug, randomUuid } from '../crypto';
import type {
  CloudRepository,
  OAuthExchangeRecord,
  OAuthStateRecord,
  PushSnapshotResult,
  StoredOtpRecord,
  StoredSessionRecord,
  StoredUserRecord,
} from './types';

interface StoredProject {
  id: string;
  ownerUserId: string;
  workspaceId: string;
  name: string;
  description?: string;
  headRevision: number;
  entityCount: number;
  relationCount: number;
  viewCount: number;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
  files: Record<string, string>;
  revisions: Map<number, Record<string, string>>;
}

interface StoredShare extends CloudShareLink {
  createdByUserId: string;
}

export class InMemoryCloudStore implements CloudRepository {
  private readonly users = new Map<string, StoredUserRecord>();
  private readonly userIdByEmail = new Map<string, string>();
  private readonly userIdByOAuth = new Map<string, string>();
  private readonly otps: StoredOtpRecord[] = [];
  private readonly otpRateLimit = new Map<string, number>();
  private readonly sessions = new Map<string, StoredSessionRecord>();
  private readonly oauthStates = new Map<string, { record: OAuthStateRecord; expiresAtMs: number }>();
  private readonly oauthCodes = new Map<string, { record: OAuthExchangeRecord; expiresAtMs: number }>();
  private readonly projects = new Map<string, StoredProject>();
  private readonly shares = new Map<string, StoredShare>();
  private readonly shareIdBySlug = new Map<string, string>();

  public async findUserById(id: string): Promise<StoredUserRecord | null> {
    const u = this.users.get(id);
    return u !== undefined ? structuredClone(u) : null;
  }

  public async findUserByEmail(email: string): Promise<StoredUserRecord | null> {
    const id = this.userIdByEmail.get(email.trim().toLowerCase());
    return id !== undefined ? this.findUserById(id) : null;
  }

  public async findUserByOAuth(
    provider: 'github',
    providerUserId: string,
  ): Promise<StoredUserRecord | null> {
    const id = this.userIdByOAuth.get(`${provider}:${providerUserId}`);
    return id !== undefined ? this.findUserById(id) : null;
  }

  public async createUser(input: {
    email: string;
    passwordHash: string | null;
    displayName: string;
    avatarUrl?: string | null;
    emailVerified: boolean;
  }): Promise<StoredUserRecord> {
    const normEmail = input.email.trim().toLowerCase();
    const now = new Date().toISOString();
    const user: StoredUserRecord = {
      id: randomUuid(),
      email: normEmail,
      emailVerifiedAt: input.emailVerified ? now : null,
      passwordHash: input.passwordHash,
      displayName: input.displayName.trim() || normEmail.split('@')[0] || 'User',
      avatarUrl: input.avatarUrl ?? null,
      createdAt: now,
      updatedAt: now,
      providers: input.passwordHash !== null ? ['email'] : [],
    };
    this.users.set(user.id, user);
    this.userIdByEmail.set(normEmail, user.id);
    return structuredClone(user);
  }

  public async linkOAuthAccount(input: {
    userId: string;
    provider: 'github';
    providerUserId: string;
    login: string;
    email: string | null;
    avatarUrl?: string | null;
  }): Promise<StoredUserRecord> {
    const user = this.users.get(input.userId);
    if (user === undefined) {
      throw new Error(`User not found: ${input.userId}`);
    }
    this.userIdByOAuth.set(`${input.provider}:${input.providerUserId}`, user.id);
    if (!user.providers.includes(input.provider)) {
      user.providers.push(input.provider);
    }
    if (user.emailVerifiedAt === null) {
      user.emailVerifiedAt = new Date().toISOString();
    }
    if ((user.avatarUrl === null || user.avatarUrl === '') && input.avatarUrl) {
      user.avatarUrl = input.avatarUrl;
    }
    user.updatedAt = new Date().toISOString();
    return structuredClone(user);
  }

  public async checkAndMarkOtpRateLimit(email: string, windowSeconds: number): Promise<boolean> {
    const key = email.trim().toLowerCase();
    const now = Date.now();
    const until = this.otpRateLimit.get(key) ?? 0;
    if (until > now) {
      return false;
    }
    this.otpRateLimit.set(key, now + windowSeconds * 1000);
    return true;
  }

  public async createEmailOtp(input: {
    email: string;
    purpose: StoredOtpRecord['purpose'];
    codeHash: string;
    ttlSeconds: number;
  }): Promise<StoredOtpRecord> {
    const now = Date.now();
    const rec: StoredOtpRecord = {
      id: randomUuid(),
      email: input.email.trim().toLowerCase(),
      purpose: input.purpose,
      codeHash: input.codeHash,
      attempts: 0,
      expiresAt: new Date(now + input.ttlSeconds * 1000).toISOString(),
      consumedAt: null,
      createdAt: new Date(now).toISOString(),
    };
    this.otps.push(rec);
    return structuredClone(rec);
  }

  public async verifyAndConsumeEmailOtp(input: {
    email: string;
    purpose: StoredOtpRecord['purpose'];
    codeHash: string;
    maxAttempts: number;
  }): Promise<
    { ok: true } | { ok: false; reason: 'not_found' | 'expired' | 'too_many_attempts' | 'mismatch' }
  > {
    const normEmail = input.email.trim().toLowerCase();
    const latest = [...this.otps]
      .reverse()
      .find((o) => o.email === normEmail && o.purpose === input.purpose && o.consumedAt === null);
    if (latest === undefined) {
      return { ok: false, reason: 'not_found' };
    }
    if (Date.parse(latest.expiresAt) <= Date.now()) {
      return { ok: false, reason: 'expired' };
    }
    if (latest.attempts >= input.maxAttempts) {
      return { ok: false, reason: 'too_many_attempts' };
    }
    latest.attempts += 1;
    if (latest.codeHash !== input.codeHash) {
      return { ok: false, reason: 'mismatch' };
    }
    latest.consumedAt = new Date().toISOString();
    return { ok: true };
  }

  public async createSession(input: {
    userId: string;
    refreshTokenHash: string;
    deviceLabel: string;
    platform: StoredSessionRecord['platform'];
    ttlSeconds: number;
  }): Promise<StoredSessionRecord> {
    const now = Date.now();
    const rec: StoredSessionRecord = {
      id: randomUuid(),
      userId: input.userId,
      refreshTokenHash: input.refreshTokenHash,
      deviceLabel: input.deviceLabel,
      platform: input.platform,
      expiresAt: new Date(now + input.ttlSeconds * 1000).toISOString(),
      revokedAt: null,
      createdAt: new Date(now).toISOString(),
    };
    this.sessions.set(rec.id, rec);
    return structuredClone(rec);
  }

  public async findActiveSessionByRefreshHash(
    refreshTokenHash: string,
  ): Promise<StoredSessionRecord | null> {
    const now = Date.now();
    for (const s of this.sessions.values()) {
      if (
        s.refreshTokenHash === refreshTokenHash &&
        s.revokedAt === null &&
        Date.parse(s.expiresAt) > now
      ) {
        return structuredClone(s);
      }
    }
    return null;
  }

  public async rotateSessionRefreshToken(
    sessionId: string,
    nextHash: string,
    ttlSeconds: number,
  ): Promise<void> {
    const s = this.sessions.get(sessionId);
    if (s === undefined) return;
    s.refreshTokenHash = nextHash;
    s.expiresAt = new Date(Date.now() + ttlSeconds * 1000).toISOString();
  }

  public async revokeSessionByRefreshHash(refreshTokenHash: string): Promise<void> {
    for (const s of this.sessions.values()) {
      if (s.refreshTokenHash === refreshTokenHash && s.revokedAt === null) {
        s.revokedAt = new Date().toISOString();
      }
    }
  }

  public async putOAuthState(
    state: string,
    record: OAuthStateRecord,
    ttlSeconds: number,
  ): Promise<void> {
    this.oauthStates.set(state, {
      record: structuredClone(record),
      expiresAtMs: Date.now() + ttlSeconds * 1000,
    });
  }

  public async takeOAuthState(state: string): Promise<OAuthStateRecord | null> {
    const hit = this.oauthStates.get(state);
    this.oauthStates.delete(state);
    if (hit === undefined || hit.expiresAtMs <= Date.now()) return null;
    return hit.record;
  }

  public async putOAuthExchangeCode(
    code: string,
    record: OAuthExchangeRecord,
    ttlSeconds: number,
  ): Promise<void> {
    this.oauthCodes.set(code, {
      record: structuredClone(record),
      expiresAtMs: Date.now() + ttlSeconds * 1000,
    });
  }

  public async takeOAuthExchangeCode(code: string): Promise<OAuthExchangeRecord | null> {
    const hit = this.oauthCodes.get(code);
    this.oauthCodes.delete(code);
    if (hit === undefined || hit.expiresAtMs <= Date.now()) return null;
    return hit.record;
  }

  private toProjectSummary(p: StoredProject): CloudProjectSummary {
    return {
      id: p.id,
      workspaceId: p.workspaceId,
      name: p.name,
      ...(p.description !== undefined ? { description: p.description } : {}),
      headRevision: p.headRevision,
      entityCount: p.entityCount,
      relationCount: p.relationCount,
      viewCount: p.viewCount,
      createdAt: p.createdAt,
      updatedAt: p.updatedAt,
    };
  }

  public async listProjectsByOwner(ownerUserId: string): Promise<CloudProjectSummary[]> {
    return Array.from(this.projects.values())
      .filter((p) => p.ownerUserId === ownerUserId && p.deletedAt === null)
      .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
      .map((p) => this.toProjectSummary(p));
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
    const now = new Date().toISOString();
    const clonedFiles = { ...input.files };
    const revisions = new Map<number, Record<string, string>>();
    revisions.set(1, { ...clonedFiles });
    const proj: StoredProject = {
      id: randomUuid(),
      ownerUserId: input.ownerUserId,
      workspaceId: input.workspaceId,
      name: input.name,
      ...(input.description !== undefined ? { description: input.description } : {}),
      headRevision: 1,
      entityCount: input.entityCount,
      relationCount: input.relationCount,
      viewCount: input.viewCount,
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
      files: clonedFiles,
      revisions,
    };
    this.projects.set(proj.id, proj);
    return {
      project: this.toProjectSummary(proj),
      revision: 1,
      files: { ...clonedFiles },
    };
  }

  public async getProjectSnapshot(
    projectId: string,
    ownerUserId: string,
  ): Promise<CloudProjectSnapshot | null> {
    const proj = this.projects.get(projectId);
    if (proj === undefined || proj.deletedAt !== null || proj.ownerUserId !== ownerUserId) {
      return null;
    }
    return {
      project: this.toProjectSummary(proj),
      revision: proj.headRevision,
      files: { ...proj.files },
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
    const proj = this.projects.get(input.projectId);
    if (proj === undefined || proj.deletedAt !== null || proj.ownerUserId !== input.ownerUserId) {
      return { ok: false, reason: 'not_found' };
    }
    if (proj.headRevision !== input.baseRevision) {
      return {
        ok: false,
        reason: 'conflict',
        serverRevision: proj.headRevision,
        serverFiles: { ...proj.files },
      };
    }

    const nextRev = proj.headRevision + 1;
    const clonedFiles = { ...input.files };
    proj.headRevision = nextRev;
    if (input.name !== undefined && input.name.trim() !== '') {
      proj.name = input.name.trim();
    }
    if (input.description !== undefined) {
      proj.description = input.description;
    }
    proj.entityCount = input.entityCount;
    proj.relationCount = input.relationCount;
    proj.viewCount = input.viewCount;
    proj.updatedAt = new Date().toISOString();
    proj.files = clonedFiles;
    proj.revisions.set(nextRev, { ...clonedFiles });

    return {
      ok: true,
      snapshot: {
        project: this.toProjectSummary(proj),
        revision: nextRev,
        files: { ...clonedFiles },
      },
    };
  }

  public async softDeleteProject(projectId: string, ownerUserId: string): Promise<boolean> {
    const proj = this.projects.get(projectId);
    if (proj === undefined || proj.deletedAt !== null || proj.ownerUserId !== ownerUserId) {
      return false;
    }
    const now = new Date().toISOString();
    proj.deletedAt = now;
    // 自动失效该项目所有分享链接
    for (const share of this.shares.values()) {
      if (share.projectId === projectId && share.revokedAt === null) {
        share.revokedAt = now;
      }
    }
    return true;
  }

  public async createShareLink(input: {
    projectId: string;
    ownerUserId: string;
    title: string;
    pinnedRevision: number | null;
    expiresAt: string | null;
  }): Promise<CloudShareLink | null> {
    const proj = this.projects.get(input.projectId);
    if (proj === undefined || proj.deletedAt !== null || proj.ownerUserId !== input.ownerUserId) {
      return null;
    }
    const slug = randomShareSlug();
    const rec: StoredShare = {
      id: randomUuid(),
      slug,
      projectId: proj.id,
      createdByUserId: input.ownerUserId,
      title: input.title.trim() || proj.name,
      pinnedRevision: input.pinnedRevision,
      expiresAt: input.expiresAt,
      revokedAt: null,
      viewCount: 0,
      createdAt: new Date().toISOString(),
    };
    this.shares.set(rec.id, rec);
    this.shareIdBySlug.set(slug, rec.id);
    const { createdByUserId: _omit, ...pub } = rec;
    return { ...pub };
  }

  public async listShareLinks(projectId: string, ownerUserId: string): Promise<CloudShareLink[]> {
    const proj = this.projects.get(projectId);
    if (proj === undefined || proj.deletedAt !== null || proj.ownerUserId !== ownerUserId) {
      return [];
    }
    return Array.from(this.shares.values())
      .filter((s) => s.projectId === projectId)
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
      .map(({ createdByUserId: _omit, ...pub }) => ({ ...pub }));
  }

  public async revokeShareLink(
    projectId: string,
    shareId: string,
    ownerUserId: string,
  ): Promise<boolean> {
    const proj = this.projects.get(projectId);
    if (proj === undefined || proj.ownerUserId !== ownerUserId) return false;
    const share = this.shares.get(shareId);
    if (share === undefined || share.projectId !== projectId || share.revokedAt !== null) {
      return false;
    }
    share.revokedAt = new Date().toISOString();
    return true;
  }

  public async resolvePublicShare(slug: string): Promise<CloudPublicSharePayload | null> {
    const shareId = this.shareIdBySlug.get(slug);
    if (shareId === undefined) return null;
    const share = this.shares.get(shareId);
    if (share === undefined || share.revokedAt !== null) return null;
    if (share.expiresAt !== null && Date.parse(share.expiresAt) <= Date.now()) {
      return null;
    }
    const proj = this.projects.get(share.projectId);
    if (proj === undefined || proj.deletedAt !== null) return null;

    const targetRevision = share.pinnedRevision ?? proj.headRevision;
    const files =
      share.pinnedRevision !== null
        ? proj.revisions.get(share.pinnedRevision)
        : proj.files;
    if (files === undefined) return null;

    share.viewCount += 1;
    return {
      slug: share.slug,
      title: share.title,
      projectName: proj.name,
      revision: targetRevision,
      pinned: share.pinnedRevision !== null,
      expiresAt: share.expiresAt,
      files: { ...files },
    };
  }
}
