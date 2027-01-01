-- pm-web schema
CREATE TABLE IF NOT EXISTS pm_users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  display_name TEXT,
  is_admin BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- Stable mapping from an external OIDC subject to a local pm user. Provider
-- access tokens are never stored here; issuer + subject are the identity key.
CREATE TABLE IF NOT EXISTS pm_external_identities (
  issuer TEXT NOT NULL,
  subject TEXT NOT NULL,
  user_id UUID NOT NULL REFERENCES pm_users(id) ON DELETE CASCADE,
  email TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY(issuer, subject),
  UNIQUE(issuer, user_id)
);

CREATE INDEX IF NOT EXISTS pm_external_identities_user_id
  ON pm_external_identities(user_id);

CREATE TABLE IF NOT EXISTS pm_projects (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES pm_users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  slug TEXT NOT NULL,
  description TEXT DEFAULT '',
  prefix TEXT NOT NULL,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE(user_id, slug)
);

CREATE INDEX IF NOT EXISTS pm_projects_user_id ON pm_projects(user_id);

CREATE TABLE IF NOT EXISTS pm_groups (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id UUID NOT NULL REFERENCES pm_users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT DEFAULT '',
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS pm_group_members (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  group_id UUID NOT NULL REFERENCES pm_groups(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES pm_users(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'member',
  invited_at TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE(group_id, user_id)
);

CREATE TABLE IF NOT EXISTS pm_project_shares (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES pm_projects(id) ON DELETE CASCADE,
  shared_with_user_id UUID REFERENCES pm_users(id) ON DELETE CASCADE,
  shared_with_group_id UUID REFERENCES pm_groups(id) ON DELETE CASCADE,
  permission TEXT NOT NULL DEFAULT 'view',
  shared_at TIMESTAMPTZ DEFAULT NOW(),
  CONSTRAINT share_target CHECK (
    (shared_with_user_id IS NOT NULL AND shared_with_group_id IS NULL) OR
    (shared_with_user_id IS NULL AND shared_with_group_id IS NOT NULL)
  ),
  UNIQUE(project_id, shared_with_user_id),
  UNIQUE(project_id, shared_with_group_id)
);

-- Encrypted GitHub PAT payload: pmweb:v1:<iv>:<tag>:<ciphertext>
ALTER TABLE pm_users ADD COLUMN IF NOT EXISTS github_token TEXT;
ALTER TABLE pm_users ADD COLUMN IF NOT EXISTS is_admin BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE pm_projects ADD COLUMN IF NOT EXISTS github_owner TEXT;
ALTER TABLE pm_projects ADD COLUMN IF NOT EXISTS github_repo TEXT;
ALTER TABLE pm_projects ADD COLUMN IF NOT EXISTS github_sync_enabled BOOLEAN DEFAULT FALSE;

CREATE TABLE IF NOT EXISTS pm_admin_audit (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_id UUID NOT NULL REFERENCES pm_users(id) ON DELETE CASCADE,
  action TEXT NOT NULL,
  description TEXT DEFAULT '',
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS pm_admin_audit_created_at ON pm_admin_audit(created_at DESC);

-- GitHub item links: tracks pm items pushed to GitHub issues for two-way sync
CREATE TABLE IF NOT EXISTS pm_github_item_links (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES pm_projects(id) ON DELETE CASCADE,
  pm_item_id TEXT NOT NULL,
  issue_number INTEGER NOT NULL,
  issue_url TEXT NOT NULL,
  synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (project_id, pm_item_id)
);
CREATE INDEX IF NOT EXISTS pm_github_item_links_project ON pm_github_item_links(project_id);

-- The GitHub issue from which an item was imported. A push elsewhere does not change it.
CREATE TABLE IF NOT EXISTS pm_github_item_sources (
  project_id UUID NOT NULL REFERENCES pm_projects(id) ON DELETE CASCADE,
  pm_item_id TEXT NOT NULL,
  issue_id BIGINT NOT NULL,
  issue_number INTEGER NOT NULL,
  issue_url TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (project_id, pm_item_id),
  UNIQUE (project_id, issue_id)
);

-- One row while a request changes the GitHub issues of a project.
CREATE TABLE IF NOT EXISTS pm_github_leases (
  project_id UUID PRIMARY KEY REFERENCES pm_projects(id) ON DELETE CASCADE,
  holder UUID NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL
);

-- Idempotency keys: one row per (account, key) recording the outcome of a
-- mutating request that carried that key, so a retry after an ambiguous (lost)
-- response replays the stored outcome instead of re-executing. A NULL
-- status_code marks an execution still in flight (or crashed before
-- responding); see src/idempotency.ts for the unknown-outcome policy.
CREATE TABLE IF NOT EXISTS pm_idempotency_keys (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES pm_users(id) ON DELETE CASCADE,
  idempotency_key TEXT NOT NULL,
  method TEXT NOT NULL,
  path TEXT NOT NULL,
  request_fingerprint TEXT NOT NULL,
  outcome_state TEXT NOT NULL DEFAULT 'pending' CHECK (outcome_state IN ('pending', 'completed', 'outcome_unknown')),
  status_code INTEGER,
  response_body TEXT,
  response_content_type TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS idx_pm_idempotency_created_at ON pm_idempotency_keys (created_at) WHERE status_code IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_pm_idempotency_settled_at ON pm_idempotency_keys (updated_at) WHERE status_code IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_pm_idempotency_pending_at ON pm_idempotency_keys (created_at) WHERE status_code IS NULL;

-- Bootstrap admin promotion is now applied at runtime via PM_WEB_BOOTSTRAP_ADMIN_EMAIL (see src/db.ts).

-- Update trigger
CREATE OR REPLACE FUNCTION update_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE TRIGGER pm_users_updated_at
  BEFORE UPDATE ON pm_users
  FOR EACH ROW EXECUTE FUNCTION update_updated_at();

CREATE OR REPLACE TRIGGER pm_projects_updated_at
  BEFORE UPDATE ON pm_projects
  FOR EACH ROW EXECUTE FUNCTION update_updated_at();

-- Revision is recorded after all packaged schema statements have completed.
CREATE TABLE IF NOT EXISTS pm_web_schema_version (
  singleton BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (singleton),
  version INTEGER NOT NULL
);
INSERT INTO pm_web_schema_version (singleton, version) VALUES (TRUE, 3)
  ON CONFLICT (singleton) DO UPDATE SET version = GREATEST(pm_web_schema_version.version, EXCLUDED.version);

CREATE TABLE IF NOT EXISTS pm_agent_context (
  id UUID PRIMARY KEY,
  project_id UUID NOT NULL REFERENCES pm_projects(id) ON DELETE CASCADE,
  publisher UUID NOT NULL REFERENCES pm_users(id) ON DELETE CASCADE,
  viewers UUID[] NOT NULL,
  packet JSONB NOT NULL,
  revision TEXT GENERATED ALWAYS AS (packet->>'revision') STORED,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS pm_agent_context_project ON pm_agent_context(project_id, updated_at DESC);
