-- ============================================================================
-- ArchWeft Cloud M2 PostgreSQL Schema Migration
-- Adds Team Workspaces (Organizations + RBAC + Invites) and Review Comments.
-- Idempotent migration: safe to run repeatedly on fresh or existing databases.
-- ============================================================================

CREATE TABLE IF NOT EXISTS organizations (
  id UUID PRIMARY KEY,
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  created_by_user_id UUID NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS organization_members (
  org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('owner', 'editor', 'viewer')),
  joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (org_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_org_members_user_id ON organization_members(user_id);

CREATE TABLE IF NOT EXISTS organization_invites (
  id UUID PRIMARY KEY,
  org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  code TEXT NOT NULL UNIQUE,
  role TEXT NOT NULL CHECK (role IN ('editor', 'viewer')) DEFAULT 'editor',
  email TEXT,
  created_by_user_id UUID NOT NULL REFERENCES users(id),
  max_uses INT NOT NULL DEFAULT 10,
  used_count INT NOT NULL DEFAULT 0,
  expires_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_org_invites_org_id ON organization_invites(org_id, created_at DESC);

ALTER TABLE cloud_projects
  ADD COLUMN IF NOT EXISTS org_id UUID REFERENCES organizations(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_cloud_projects_org_id ON cloud_projects(org_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS project_comments (
  id UUID PRIMARY KEY,
  project_id UUID NOT NULL REFERENCES cloud_projects(id) ON DELETE CASCADE,
  target_type TEXT NOT NULL CHECK (target_type IN ('entity', 'relation', 'flow_step', 'view', 'general')),
  target_id TEXT NOT NULL,
  target_label TEXT,
  author_user_id UUID NOT NULL REFERENCES users(id),
  parent_comment_id UUID REFERENCES project_comments(id) ON DELETE CASCADE,
  body TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('open', 'resolved')) DEFAULT 'open',
  resolved_by_user_id UUID REFERENCES users(id),
  resolved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_project_comments_project_id
  ON project_comments(project_id, status, created_at ASC);
