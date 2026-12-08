// ============================================================================
// ArchWeft Cloud Sync, Auth, Teams, Revisions & Comments Contract Types (M1 + M2)
// Pure TypeScript — ZERO React, Zustand, DOM, or Node.js dependencies.
// Shared across Web/Desktop frontend (`src/**`) and Cloud Backend (`apps/cloud-api/**`).
// ============================================================================

export type EmailOtpPurpose = 'register' | 'login' | 'reset';
export type CloudClientPlatform = 'web' | 'desktop';
export type CloudOrgRole = 'owner' | 'editor' | 'viewer';
export type CloudCommentTargetType = 'entity' | 'relation' | 'flow_step' | 'view' | 'general';
export type CloudCommentStatus = 'open' | 'resolved';

export interface CloudUser {
  id: string;
  email: string;
  displayName: string;
  avatarUrl?: string;
  emailVerified: boolean;
  providers: Array<'email' | 'github'>;
  createdAt: string;
}

export interface CloudAuthSessionPayload {
  user: CloudUser;
  accessToken: string;
  refreshToken: string;
  expiresInSeconds: number;
}

export interface CloudOrganizationSummary {
  id: string;
  name: string;
  slug: string;
  role: CloudOrgRole;
  memberCount: number;
  projectCount: number;
  createdAt: string;
}

export interface CloudOrgMember {
  userId: string;
  email: string;
  displayName: string;
  avatarUrl?: string;
  role: CloudOrgRole;
  joinedAt: string;
}

export interface CloudOrgInvite {
  id: string;
  orgId: string;
  code: string;
  role: Exclude<CloudOrgRole, 'owner'>;
  email: string | null;
  maxUses: number;
  usedCount: number;
  expiresAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}

export interface CloudProjectSummary {
  id: string;
  workspaceId: string;
  orgId?: string | null;
  role?: CloudOrgRole;
  name: string;
  description?: string;
  headRevision: number;
  entityCount: number;
  relationCount: number;
  viewCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface CloudProjectSnapshot {
  project: CloudProjectSummary;
  revision: number;
  files: Record<string, string>;
}

export interface CloudRevisionSummary {
  id: string;
  projectId: string;
  revision: number;
  parentRevision: number | null;
  authorUserId: string;
  authorName: string;
  message: string;
  createdAt: string;
}

export interface CloudRevisionSnapshot {
  projectId: string;
  revision: number;
  authorUserId: string;
  authorName: string;
  message: string;
  createdAt: string;
  files: Record<string, string>;
}

export interface CloudReviewComment {
  id: string;
  projectId: string;
  targetType: CloudCommentTargetType;
  targetId: string;
  targetLabel?: string;
  authorUserId: string;
  authorName: string;
  authorAvatarUrl?: string;
  parentCommentId: string | null;
  body: string;
  status: CloudCommentStatus;
  resolvedByUserId: string | null;
  resolvedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CloudPushConflictPayload {
  error: string;
  code: 'E_REVISION_CONFLICT';
  serverRevision: number;
  serverFiles: Record<string, string>;
}

export interface CloudShareLink {
  id: string;
  slug: string;
  projectId: string;
  title: string;
  pinnedRevision: number | null;
  expiresAt: string | null;
  revokedAt: string | null;
  viewCount: number;
  createdAt: string;
}

export interface CloudPublicSharePayload {
  slug: string;
  title: string;
  projectName: string;
  revision: number;
  pinned: boolean;
  expiresAt: string | null;
  files: Record<string, string>;
}
