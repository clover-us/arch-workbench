import type {
  CloudClientPlatform,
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
  CloudUser,
  EmailOtpPurpose,
} from '../../../../src/core/storage/cloudContract';

export interface StoredUserRecord {
  id: string;
  email: string;
  emailVerifiedAt: string | null;
  passwordHash: string | null;
  displayName: string;
  avatarUrl: string | null;
  createdAt: string;
  updatedAt: string;
  providers: Array<'email' | 'github'>;
}

export interface StoredOtpRecord {
  id: string;
  email: string;
  purpose: EmailOtpPurpose;
  codeHash: string;
  attempts: number;
  expiresAt: string;
  consumedAt: string | null;
  createdAt: string;
}

export interface StoredSessionRecord {
  id: string;
  userId: string;
  refreshTokenHash: string;
  deviceLabel: string;
  platform: CloudClientPlatform;
  expiresAt: string;
  revokedAt: string | null;
  createdAt: string;
}

export interface OAuthStateRecord {
  mode: 'web' | 'desktop';
  redirectUri: string;
  codeChallenge?: string;
  createdAt: number;
}

export interface OAuthExchangeRecord {
  userId: string;
  platform: CloudClientPlatform;
  codeChallenge?: string;
  createdAt: number;
}

export type PushSnapshotResult =
  | { ok: true; snapshot: CloudProjectSnapshot }
  | { ok: false; reason: 'not_found' }
  | { ok: false; reason: 'forbidden' }
  | { ok: false; reason: 'conflict'; serverRevision: number; serverFiles: Record<string, string> };

export type OrgMutationResult =
  | { ok: true }
  | { ok: false; reason: 'not_found' | 'forbidden' | 'last_owner' };

export type AcceptInviteResult =
  | { ok: true; org: CloudOrganizationSummary }
  | { ok: false; reason: 'not_found' | 'revoked' | 'expired' | 'max_uses_reached' | 'email_mismatch' };

export type CommentMutationResult =
  | { ok: true; comment: CloudReviewComment }
  | { ok: false; reason: 'not_found' | 'forbidden' };

export function toPublicCloudUser(rec: StoredUserRecord): CloudUser {
  return {
    id: rec.id,
    email: rec.email,
    displayName: rec.displayName,
    ...(rec.avatarUrl !== null && rec.avatarUrl !== '' ? { avatarUrl: rec.avatarUrl } : {}),
    emailVerified: rec.emailVerifiedAt !== null,
    providers: rec.providers,
    createdAt: rec.createdAt,
  };
}

export interface CloudRepository {
  // Users & OAuth
  findUserById(id: string): Promise<StoredUserRecord | null>;
  findUserByEmail(email: string): Promise<StoredUserRecord | null>;
  findUserByOAuth(provider: 'github', providerUserId: string): Promise<StoredUserRecord | null>;
  createUser(input: {
    email: string;
    passwordHash: string | null;
    displayName: string;
    avatarUrl?: string | null;
    emailVerified: boolean;
  }): Promise<StoredUserRecord>;
  /** 自有同步资源节点通过官方 JWKS 验签后，幂等创建影子用户记录以维护 projects.owner_user_id 外键约束 */
  ensureExternalUser(input: { id: string; email: string }): Promise<StoredUserRecord>;
  linkOAuthAccount(input: {
    userId: string;
    provider: 'github';
    providerUserId: string;
    login: string;
    email: string | null;
    avatarUrl?: string | null;
  }): Promise<StoredUserRecord>;

  // Email OTP + rate limit
  checkAndMarkOtpRateLimit(email: string, windowSeconds: number): Promise<boolean>;
  createEmailOtp(input: {
    email: string;
    purpose: EmailOtpPurpose;
    codeHash: string;
    ttlSeconds: number;
  }): Promise<StoredOtpRecord>;
  verifyAndConsumeEmailOtp(input: {
    email: string;
    purpose: EmailOtpPurpose;
    codeHash: string;
    maxAttempts: number;
  }): Promise<{ ok: true } | { ok: false; reason: 'not_found' | 'expired' | 'too_many_attempts' | 'mismatch' }>;

  // Sessions
  createSession(input: {
    userId: string;
    refreshTokenHash: string;
    deviceLabel: string;
    platform: CloudClientPlatform;
    ttlSeconds: number;
  }): Promise<StoredSessionRecord>;
  findActiveSessionByRefreshHash(refreshTokenHash: string): Promise<StoredSessionRecord | null>;
  rotateSessionRefreshToken(sessionId: string, nextHash: string, ttlSeconds: number): Promise<void>;
  revokeSessionByRefreshHash(refreshTokenHash: string): Promise<void>;

  // Ephemeral OAuth state & one-time exchange codes (Redis in prod, Map in memory)
  putOAuthState(state: string, record: OAuthStateRecord, ttlSeconds: number): Promise<void>;
  takeOAuthState(state: string): Promise<OAuthStateRecord | null>;
  putOAuthExchangeCode(code: string, record: OAuthExchangeRecord, ttlSeconds: number): Promise<void>;
  takeOAuthExchangeCode(code: string): Promise<OAuthExchangeRecord | null>;

  // Organizations & Team RBAC (M2)
  listOrganizations(userId: string): Promise<CloudOrganizationSummary[]>;
  createOrganization(input: {
    name: string;
    ownerUserId: string;
  }): Promise<CloudOrganizationSummary>;
  getOrgMemberRole(orgId: string, userId: string): Promise<CloudOrgRole | null>;
  listOrgMembers(orgId: string): Promise<CloudOrgMember[]>;
  updateOrgMemberRole(
    orgId: string,
    targetUserId: string,
    role: CloudOrgRole,
  ): Promise<OrgMutationResult>;
  removeOrgMember(orgId: string, targetUserId: string): Promise<OrgMutationResult>;
  listOrgInvites(orgId: string): Promise<CloudOrgInvite[]>;
  createOrgInvite(input: {
    orgId: string;
    createdByUserId: string;
    role: Exclude<CloudOrgRole, 'owner'>;
    email: string | null;
    maxUses: number;
    expiresAt: string | null;
  }): Promise<CloudOrgInvite>;
  revokeOrgInvite(orgId: string, inviteId: string): Promise<boolean>;
  acceptOrgInvite(input: {
    code: string;
    userId: string;
    userEmail: string;
  }): Promise<AcceptInviteResult>;

  // Cloud Projects & RBAC
  resolveProjectRole(projectId: string, userId: string): Promise<CloudOrgRole | null>;
  listProjectsByOwner(
    userId: string,
    options?: { orgId?: string | 'personal' | 'all' },
  ): Promise<CloudProjectSummary[]>;
  createProject(input: {
    ownerUserId: string;
    orgId?: string | null;
    workspaceId: string;
    name: string;
    description?: string;
    files: Record<string, string>;
    entityCount: number;
    relationCount: number;
    viewCount: number;
  }): Promise<CloudProjectSnapshot>;
  getProjectSnapshot(
    projectId: string,
    userId: string,
  ): Promise<CloudProjectSnapshot | null>;
  pushProjectSnapshot(input: {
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
  }): Promise<PushSnapshotResult>;
  softDeleteProject(projectId: string, userId: string): Promise<'deleted' | 'not_found' | 'forbidden'>;

  // Cloud Revision History (M2)
  listProjectRevisions(
    projectId: string,
    userId: string,
    limit?: number,
  ): Promise<CloudRevisionSummary[] | null>;
  getProjectRevisionSnapshot(
    projectId: string,
    revision: number,
    userId: string,
  ): Promise<CloudRevisionSnapshot | null>;

  // Review Comments (M2)
  listProjectComments(
    projectId: string,
    userId: string,
    filters?: { status?: CloudCommentStatus; targetType?: CloudCommentTargetType; targetId?: string },
  ): Promise<CloudReviewComment[] | null>;
  createProjectComment(input: {
    projectId: string;
    authorUserId: string;
    targetType: CloudCommentTargetType;
    targetId: string;
    targetLabel?: string;
    parentCommentId: string | null;
    body: string;
  }): Promise<CommentMutationResult>;
  updateProjectComment(input: {
    projectId: string;
    commentId: string;
    actorUserId: string;
    actorRole: CloudOrgRole;
    status?: CloudCommentStatus;
    body?: string;
  }): Promise<CommentMutationResult>;
  deleteProjectComment(
    projectId: string,
    commentId: string,
    actorUserId: string,
    actorRole: CloudOrgRole,
  ): Promise<'deleted' | 'not_found' | 'forbidden'>;

  // Read-only Share Links
  createShareLink(input: {
    projectId: string;
    ownerUserId: string;
    title: string;
    pinnedRevision: number | null;
    expiresAt: string | null;
  }): Promise<CloudShareLink | null>;
  listShareLinks(projectId: string, userId: string): Promise<CloudShareLink[]>;
  revokeShareLink(projectId: string, shareId: string, userId: string): Promise<boolean>;
  resolvePublicShare(slug: string): Promise<CloudPublicSharePayload | null>;
}
