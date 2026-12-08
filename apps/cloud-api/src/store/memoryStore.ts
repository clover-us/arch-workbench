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
} from '../../../../src/core/storage/cloudContract';
import { randomShareSlug, randomUuid } from '../crypto';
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

interface StoredRevision {
  id: string;
  revision: number;
  parentRevision: number | null;
  authorUserId: string;
  message: string;
  files: Record<string, string>;
  createdAt: string;
}

interface StoredProject {
  id: string;
  ownerUserId: string;
  orgId: string | null;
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
  revisions: Map<number, StoredRevision>;
}

interface StoredOrg {
  id: string;
  name: string;
  slug: string;
  createdByUserId: string;
  createdAt: string;
  members: Map<string, { role: CloudOrgRole; joinedAt: string }>;
}

interface StoredInvite extends CloudOrgInvite {
  createdByUserId: string;
}

interface StoredComment {
  id: string;
  projectId: string;
  targetType: CloudCommentTargetType;
  targetId: string;
  targetLabel?: string;
  authorUserId: string;
  parentCommentId: string | null;
  body: string;
  status: CloudCommentStatus;
  resolvedByUserId: string | null;
  resolvedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

interface StoredShare extends CloudShareLink {
  createdByUserId: string;
}

function makeOrgSlug(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
  const suffix = randomShareSlug().slice(0, 6).toLowerCase();
  return `${base || 'team'}-${suffix}`;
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
  private readonly orgs = new Map<string, StoredOrg>();
  private readonly invites = new Map<string, StoredInvite>();
  private readonly inviteIdByCode = new Map<string, string>();
  private readonly projects = new Map<string, StoredProject>();
  private readonly comments = new Map<string, StoredComment>();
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

  public async ensureExternalUser(input: { id: string; email: string }): Promise<StoredUserRecord> {
    const existing = this.users.get(input.id);
    if (existing !== undefined) return structuredClone(existing);
    const normEmail = input.email.trim().toLowerCase();
    const now = new Date().toISOString();
    const user: StoredUserRecord = {
      id: input.id,
      email: normEmail,
      emailVerifiedAt: now,
      passwordHash: null,
      displayName: normEmail.split('@')[0] || 'User',
      avatarUrl: null,
      createdAt: now,
      updatedAt: now,
      providers: [],
    };
    this.users.set(user.id, user);
    if (!this.userIdByEmail.has(normEmail)) {
      this.userIdByEmail.set(normEmail, user.id);
    }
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

  // --- Organizations & Team RBAC (M2) ---

  private toOrgSummary(org: StoredOrg, role: CloudOrgRole): CloudOrganizationSummary {
    let projectCount = 0;
    for (const p of this.projects.values()) {
      if (p.orgId === org.id && p.deletedAt === null) {
        projectCount += 1;
      }
    }
    return {
      id: org.id,
      name: org.name,
      slug: org.slug,
      role,
      memberCount: org.members.size,
      projectCount,
      createdAt: org.createdAt,
    };
  }

  public async listOrganizations(userId: string): Promise<CloudOrganizationSummary[]> {
    const out: CloudOrganizationSummary[] = [];
    for (const org of this.orgs.values()) {
      const m = org.members.get(userId);
      if (m !== undefined) {
        out.push(this.toOrgSummary(org, m.role));
      }
    }
    return out.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  }

  public async createOrganization(input: {
    name: string;
    ownerUserId: string;
  }): Promise<CloudOrganizationSummary> {
    const now = new Date().toISOString();
    const members = new Map<string, { role: CloudOrgRole; joinedAt: string }>();
    members.set(input.ownerUserId, { role: 'owner', joinedAt: now });
    const org: StoredOrg = {
      id: randomUuid(),
      name: input.name.trim(),
      slug: makeOrgSlug(input.name),
      createdByUserId: input.ownerUserId,
      createdAt: now,
      members,
    };
    this.orgs.set(org.id, org);
    return this.toOrgSummary(org, 'owner');
  }

  public async getOrgMemberRole(orgId: string, userId: string): Promise<CloudOrgRole | null> {
    const org = this.orgs.get(orgId);
    if (org === undefined) return null;
    return org.members.get(userId)?.role ?? null;
  }

  public async listOrgMembers(orgId: string): Promise<CloudOrgMember[]> {
    const org = this.orgs.get(orgId);
    if (org === undefined) return [];
    const roleRank: Record<CloudOrgRole, number> = { owner: 0, editor: 1, viewer: 2 };
    const out: CloudOrgMember[] = [];
    for (const [userId, m] of org.members.entries()) {
      const u = this.users.get(userId);
      out.push({
        userId,
        email: u?.email ?? 'unknown@archweft.local',
        displayName: u?.displayName ?? 'Member',
        ...(u?.avatarUrl ? { avatarUrl: u.avatarUrl } : {}),
        role: m.role,
        joinedAt: m.joinedAt,
      });
    }
    return out.sort(
      (a, b) => roleRank[a.role] - roleRank[b.role] || Date.parse(a.joinedAt) - Date.parse(b.joinedAt),
    );
  }

  public async updateOrgMemberRole(
    orgId: string,
    targetUserId: string,
    role: CloudOrgRole,
  ): Promise<OrgMutationResult> {
    const org = this.orgs.get(orgId);
    if (org === undefined) return { ok: false, reason: 'not_found' };
    const member = org.members.get(targetUserId);
    if (member === undefined) return { ok: false, reason: 'not_found' };
    if (member.role === 'owner' && role !== 'owner') {
      let ownerCount = 0;
      for (const m of org.members.values()) {
        if (m.role === 'owner') ownerCount += 1;
      }
      if (ownerCount <= 1) {
        return { ok: false, reason: 'last_owner' };
      }
    }
    member.role = role;
    return { ok: true };
  }

  public async removeOrgMember(orgId: string, targetUserId: string): Promise<OrgMutationResult> {
    const org = this.orgs.get(orgId);
    if (org === undefined) return { ok: false, reason: 'not_found' };
    const member = org.members.get(targetUserId);
    if (member === undefined) return { ok: false, reason: 'not_found' };
    if (member.role === 'owner') {
      let ownerCount = 0;
      for (const m of org.members.values()) {
        if (m.role === 'owner') ownerCount += 1;
      }
      if (ownerCount <= 1) {
        return { ok: false, reason: 'last_owner' };
      }
    }
    org.members.delete(targetUserId);
    return { ok: true };
  }

  public async listOrgInvites(orgId: string): Promise<CloudOrgInvite[]> {
    return Array.from(this.invites.values())
      .filter((inv) => inv.orgId === orgId)
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
      .map(({ createdByUserId: _omit, ...pub }) => ({ ...pub }));
  }

  public async createOrgInvite(input: {
    orgId: string;
    createdByUserId: string;
    role: Exclude<CloudOrgRole, 'owner'>;
    email: string | null;
    maxUses: number;
    expiresAt: string | null;
  }): Promise<CloudOrgInvite> {
    const code = `aw_inv_${randomShareSlug()}`;
    const rec: StoredInvite = {
      id: randomUuid(),
      orgId: input.orgId,
      code,
      role: input.role,
      email: input.email ? input.email.trim().toLowerCase() : null,
      createdByUserId: input.createdByUserId,
      maxUses: input.maxUses,
      usedCount: 0,
      expiresAt: input.expiresAt,
      revokedAt: null,
      createdAt: new Date().toISOString(),
    };
    this.invites.set(rec.id, rec);
    this.inviteIdByCode.set(code, rec.id);
    const { createdByUserId: _omit, ...pub } = rec;
    return { ...pub };
  }

  public async revokeOrgInvite(orgId: string, inviteId: string): Promise<boolean> {
    const inv = this.invites.get(inviteId);
    if (inv === undefined || inv.orgId !== orgId || inv.revokedAt !== null) return false;
    inv.revokedAt = new Date().toISOString();
    return true;
  }

  public async acceptOrgInvite(input: {
    code: string;
    userId: string;
    userEmail: string;
  }): Promise<AcceptInviteResult> {
    const inviteId = this.inviteIdByCode.get(input.code.trim());
    if (inviteId === undefined) return { ok: false, reason: 'not_found' };
    const inv = this.invites.get(inviteId);
    if (inv === undefined) return { ok: false, reason: 'not_found' };
    if (inv.revokedAt !== null) return { ok: false, reason: 'revoked' };
    if (inv.expiresAt !== null && Date.parse(inv.expiresAt) <= Date.now()) {
      return { ok: false, reason: 'expired' };
    }
    if (inv.usedCount >= inv.maxUses) {
      return { ok: false, reason: 'max_uses_reached' };
    }
    if (inv.email !== null && inv.email !== input.userEmail.trim().toLowerCase()) {
      return { ok: false, reason: 'email_mismatch' };
    }
    const org = this.orgs.get(inv.orgId);
    if (org === undefined) return { ok: false, reason: 'not_found' };

    const existing = org.members.get(input.userId);
    if (existing !== undefined) {
      return { ok: true, org: this.toOrgSummary(org, existing.role) };
    }
    org.members.set(input.userId, { role: inv.role, joinedAt: new Date().toISOString() });
    inv.usedCount += 1;
    return { ok: true, org: this.toOrgSummary(org, inv.role) };
  }

  // --- Cloud Projects & RBAC ---

  private getProjectRoleSync(proj: StoredProject, userId: string): CloudOrgRole | null {
    if (proj.deletedAt !== null) return null;
    if (proj.orgId === null) {
      return proj.ownerUserId === userId ? 'owner' : null;
    }
    const org = this.orgs.get(proj.orgId);
    return org?.members.get(userId)?.role ?? null;
  }

  public async resolveProjectRole(projectId: string, userId: string): Promise<CloudOrgRole | null> {
    const proj = this.projects.get(projectId);
    if (proj === undefined) return null;
    return this.getProjectRoleSync(proj, userId);
  }

  private toProjectSummary(p: StoredProject, role?: CloudOrgRole): CloudProjectSummary {
    return {
      id: p.id,
      workspaceId: p.workspaceId,
      orgId: p.orgId,
      ...(role !== undefined ? { role } : {}),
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

  public async listProjectsByOwner(
    userId: string,
    options?: { orgId?: string | 'personal' | 'all' },
  ): Promise<CloudProjectSummary[]> {
    const filter = options?.orgId ?? 'all';
    const out: Array<{ proj: StoredProject; role: CloudOrgRole }> = [];
    for (const p of this.projects.values()) {
      const role = this.getProjectRoleSync(p, userId);
      if (role === null) continue;
      if (filter === 'personal' && p.orgId !== null) continue;
      if (filter !== 'all' && filter !== 'personal' && p.orgId !== filter) continue;
      out.push({ proj: p, role });
    }
    return out
      .sort((a, b) => Date.parse(b.proj.updatedAt) - Date.parse(a.proj.updatedAt))
      .map(({ proj, role }) => this.toProjectSummary(proj, role));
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
    const now = new Date().toISOString();
    const clonedFiles = { ...input.files };
    const revisions = new Map<number, StoredRevision>();
    revisions.set(1, {
      id: randomUuid(),
      revision: 1,
      parentRevision: null,
      authorUserId: input.ownerUserId,
      message: 'Initial upload',
      files: { ...clonedFiles },
      createdAt: now,
    });
    const proj: StoredProject = {
      id: randomUuid(),
      ownerUserId: input.ownerUserId,
      orgId: input.orgId ?? null,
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
    const role = this.getProjectRoleSync(proj, input.ownerUserId) ?? 'owner';
    return {
      project: this.toProjectSummary(proj, role),
      revision: 1,
      files: { ...clonedFiles },
    };
  }

  public async getProjectSnapshot(
    projectId: string,
    userId: string,
  ): Promise<CloudProjectSnapshot | null> {
    const proj = this.projects.get(projectId);
    if (proj === undefined) return null;
    const role = this.getProjectRoleSync(proj, userId);
    if (role === null) return null;
    return {
      project: this.toProjectSummary(proj, role),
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
    if (proj === undefined || proj.deletedAt !== null) {
      return { ok: false, reason: 'not_found' };
    }
    const role = this.getProjectRoleSync(proj, input.ownerUserId);
    if (role === null) {
      return { ok: false, reason: 'not_found' };
    }
    if (role === 'viewer') {
      return { ok: false, reason: 'forbidden' };
    }
    if (proj.headRevision !== input.baseRevision) {
      return {
        ok: false,
        reason: 'conflict',
        serverRevision: proj.headRevision,
        serverFiles: { ...proj.files },
      };
    }

    const parentRev = proj.headRevision;
    const nextRev = parentRev + 1;
    const clonedFiles = { ...input.files };
    const now = new Date().toISOString();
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
    proj.updatedAt = now;
    proj.files = clonedFiles;
    proj.revisions.set(nextRev, {
      id: randomUuid(),
      revision: nextRev,
      parentRevision: parentRev,
      authorUserId: input.ownerUserId,
      message: input.message ?? '',
      files: { ...clonedFiles },
      createdAt: now,
    });

    return {
      ok: true,
      snapshot: {
        project: this.toProjectSummary(proj, role),
        revision: nextRev,
        files: { ...clonedFiles },
      },
    };
  }

  public async softDeleteProject(
    projectId: string,
    userId: string,
  ): Promise<'deleted' | 'not_found' | 'forbidden'> {
    const proj = this.projects.get(projectId);
    if (proj === undefined || proj.deletedAt !== null) {
      return 'not_found';
    }
    const role = this.getProjectRoleSync(proj, userId);
    if (role === null) return 'not_found';
    if (role !== 'owner') return 'forbidden';

    const now = new Date().toISOString();
    proj.deletedAt = now;
    for (const share of this.shares.values()) {
      if (share.projectId === projectId && share.revokedAt === null) {
        share.revokedAt = now;
      }
    }
    return 'deleted';
  }

  // --- Cloud Revision History (M2) ---

  private getAuthorName(userId: string): string {
    const u = this.users.get(userId);
    return u?.displayName || u?.email || 'Member';
  }

  public async listProjectRevisions(
    projectId: string,
    userId: string,
    limit = 50,
  ): Promise<CloudRevisionSummary[] | null> {
    const proj = this.projects.get(projectId);
    if (proj === undefined) return null;
    if (this.getProjectRoleSync(proj, userId) === null) return null;
    return Array.from(proj.revisions.values())
      .sort((a, b) => b.revision - a.revision)
      .slice(0, Math.max(1, Math.min(200, limit)))
      .map((r) => ({
        id: r.id,
        projectId: proj.id,
        revision: r.revision,
        parentRevision: r.parentRevision,
        authorUserId: r.authorUserId,
        authorName: this.getAuthorName(r.authorUserId),
        message: r.message,
        createdAt: r.createdAt,
      }));
  }

  public async getProjectRevisionSnapshot(
    projectId: string,
    revision: number,
    userId: string,
  ): Promise<CloudRevisionSnapshot | null> {
    const proj = this.projects.get(projectId);
    if (proj === undefined) return null;
    if (this.getProjectRoleSync(proj, userId) === null) return null;
    const rev = proj.revisions.get(revision);
    if (rev === undefined) return null;
    return {
      projectId: proj.id,
      revision: rev.revision,
      authorUserId: rev.authorUserId,
      authorName: this.getAuthorName(rev.authorUserId),
      message: rev.message,
      createdAt: rev.createdAt,
      files: { ...rev.files },
    };
  }

  // --- Review Comments (M2) ---

  private toPublicComment(c: StoredComment): CloudReviewComment {
    const u = this.users.get(c.authorUserId);
    return {
      id: c.id,
      projectId: c.projectId,
      targetType: c.targetType,
      targetId: c.targetId,
      ...(c.targetLabel !== undefined ? { targetLabel: c.targetLabel } : {}),
      authorUserId: c.authorUserId,
      authorName: u?.displayName || u?.email || 'Member',
      ...(u?.avatarUrl ? { authorAvatarUrl: u.avatarUrl } : {}),
      parentCommentId: c.parentCommentId,
      body: c.body,
      status: c.status,
      resolvedByUserId: c.resolvedByUserId,
      resolvedAt: c.resolvedAt,
      createdAt: c.createdAt,
      updatedAt: c.updatedAt,
    };
  }

  public async listProjectComments(
    projectId: string,
    userId: string,
    filters?: { status?: CloudCommentStatus; targetType?: CloudCommentTargetType; targetId?: string },
  ): Promise<CloudReviewComment[] | null> {
    const proj = this.projects.get(projectId);
    if (proj === undefined || this.getProjectRoleSync(proj, userId) === null) return null;
    return Array.from(this.comments.values())
      .filter((c) => {
        if (c.projectId !== projectId) return false;
        if (filters?.status !== undefined && c.status !== filters.status) return false;
        if (filters?.targetType !== undefined && c.targetType !== filters.targetType) return false;
        if (filters?.targetId !== undefined && c.targetId !== filters.targetId) return false;
        return true;
      })
      .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))
      .map((c) => this.toPublicComment(c));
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
    const proj = this.projects.get(input.projectId);
    if (proj === undefined || this.getProjectRoleSync(proj, input.authorUserId) === null) {
      return { ok: false, reason: 'not_found' };
    }
    if (input.parentCommentId !== null) {
      const parent = this.comments.get(input.parentCommentId);
      if (parent === undefined || parent.projectId !== input.projectId) {
        return { ok: false, reason: 'not_found' };
      }
    }
    const now = new Date().toISOString();
    const rec: StoredComment = {
      id: randomUuid(),
      projectId: input.projectId,
      targetType: input.targetType,
      targetId: input.targetId,
      ...(input.targetLabel !== undefined ? { targetLabel: input.targetLabel } : {}),
      authorUserId: input.authorUserId,
      parentCommentId: input.parentCommentId,
      body: input.body,
      status: 'open',
      resolvedByUserId: null,
      resolvedAt: null,
      createdAt: now,
      updatedAt: now,
    };
    this.comments.set(rec.id, rec);
    return { ok: true, comment: this.toPublicComment(rec) };
  }

  public async updateProjectComment(input: {
    projectId: string;
    commentId: string;
    actorUserId: string;
    actorRole: CloudOrgRole;
    status?: CloudCommentStatus;
    body?: string;
  }): Promise<CommentMutationResult> {
    const rec = this.comments.get(input.commentId);
    if (rec === undefined || rec.projectId !== input.projectId) {
      return { ok: false, reason: 'not_found' };
    }
    const isAuthor = rec.authorUserId === input.actorUserId;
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

    const now = new Date().toISOString();
    if (input.body !== undefined) {
      rec.body = input.body;
    }
    if (input.status !== undefined) {
      rec.status = input.status;
      if (input.status === 'resolved') {
        rec.resolvedByUserId = input.actorUserId;
        rec.resolvedAt = now;
      } else {
        rec.resolvedByUserId = null;
        rec.resolvedAt = null;
      }
    }
    rec.updatedAt = now;
    return { ok: true, comment: this.toPublicComment(rec) };
  }

  public async deleteProjectComment(
    projectId: string,
    commentId: string,
    actorUserId: string,
    actorRole: CloudOrgRole,
  ): Promise<'deleted' | 'not_found' | 'forbidden'> {
    const rec = this.comments.get(commentId);
    if (rec === undefined || rec.projectId !== projectId) return 'not_found';
    if (rec.authorUserId !== actorUserId && actorRole !== 'owner') {
      return 'forbidden';
    }
    this.comments.delete(commentId);
    // 级联移除直接回复
    for (const [id, child] of this.comments.entries()) {
      if (child.parentCommentId === commentId) {
        this.comments.delete(id);
      }
    }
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
    const proj = this.projects.get(input.projectId);
    if (proj === undefined) return null;
    const role = this.getProjectRoleSync(proj, input.ownerUserId);
    if (role !== 'owner' && role !== 'editor') return null;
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

  public async listShareLinks(projectId: string, userId: string): Promise<CloudShareLink[]> {
    const proj = this.projects.get(projectId);
    if (proj === undefined || this.getProjectRoleSync(proj, userId) === null) {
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
    userId: string,
  ): Promise<boolean> {
    const proj = this.projects.get(projectId);
    if (proj === undefined) return false;
    const role = this.getProjectRoleSync(proj, userId);
    if (role !== 'owner' && role !== 'editor') return false;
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
        ? proj.revisions.get(share.pinnedRevision)?.files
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
