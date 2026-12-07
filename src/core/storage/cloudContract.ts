// ============================================================================
// ArchWeft Cloud Sync, Auth & Share Shared Contract Types (M1)
// Pure TypeScript — ZERO React, Zustand, DOM, or Node.js dependencies.
// Shared across Web/Desktop frontend (`src/**`) and Cloud Backend (`apps/cloud-api/**`).
// ============================================================================

export type EmailOtpPurpose = 'register' | 'login' | 'reset';
export type CloudClientPlatform = 'web' | 'desktop';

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

export interface CloudProjectSummary {
  id: string;
  workspaceId: string;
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
