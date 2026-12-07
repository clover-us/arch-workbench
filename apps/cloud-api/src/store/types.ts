import type {
  CloudClientPlatform,
  CloudProjectSnapshot,
  CloudProjectSummary,
  CloudPublicSharePayload,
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
  | { ok: false; reason: 'conflict'; serverRevision: number; serverFiles: Record<string, string> };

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

  // Cloud Projects
  listProjectsByOwner(ownerUserId: string): Promise<CloudProjectSummary[]>;
  createProject(input: {
    ownerUserId: string;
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
    ownerUserId: string,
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
  softDeleteProject(projectId: string, ownerUserId: string): Promise<boolean>;

  // Read-only Share Links
  createShareLink(input: {
    projectId: string;
    ownerUserId: string;
    title: string;
    pinnedRevision: number | null;
    expiresAt: string | null;
  }): Promise<CloudShareLink | null>;
  listShareLinks(projectId: string, ownerUserId: string): Promise<CloudShareLink[]>;
  revokeShareLink(projectId: string, shareId: string, ownerUserId: string): Promise<boolean>;
  resolvePublicShare(slug: string): Promise<CloudPublicSharePayload | null>;
}
