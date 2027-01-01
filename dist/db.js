import pg from "pg";
import { databaseConfigIssues, postgresPort } from "./startup-config.js";
import { DATABASE_SCHEMA_VERSION } from "./database-check.js";
import { localBoard } from "./local-board.js";
import { createLocalPool } from "./local-database.js";
const { Pool } = pg;
/**
 * Resolve the PostgreSQL connection config from the environment.
 *
 * pm-web requires a PostgreSQL database. Rather than silently falling back to
 * an opaque default host (which produces a cryptic `getaddrinfo` DNS error
 * several seconds after start), we validate up front and throw a clear,
 * actionable error when no database is configured.
 */
function resolvePoolConfig() {
    if (process.env.DATABASE_URL) {
        return { connectionString: process.env.DATABASE_URL };
    }
    // Allow discrete POSTGRES_* vars as an alternative to DATABASE_URL.
    if (process.env.POSTGRES_HOST && process.env.POSTGRES_DB) {
        return {
            host: process.env.POSTGRES_HOST,
            port: postgresPort(),
            user: process.env.POSTGRES_USER,
            password: process.env.POSTGRES_PASSWORD,
            database: process.env.POSTGRES_DB,
        };
    }
    return {};
}
/**
 * Throw a clear, actionable error when no database is configured.
 *
 * pm-web requires a PostgreSQL database. Without this guard, an unset
 * DATABASE_URL produced a cryptic `getaddrinfo` DNS error several seconds
 * after start (or a silent hang). Call this before using the pool so the
 * server fails fast with guidance instead.
 */
export function assertDbConfigured() {
    const issues = databaseConfigIssues();
    if (issues.length)
        throw new Error(issues.join("\n"));
}
/**
 * Shared PostgreSQL connection pool for all pm-web queries.
 *
 * Configured from {@link resolvePoolConfig} (DATABASE_URL or POSTGRES_* vars)
 * with a generous default `max`; one client is permanently reserved for the
 * LISTEN/NOTIFY channel, and `PM_WEB_DB_POOL_MAX` tunes capacity for larger
 * multi-user deployments. Query code borrows from this pool rather than
 * opening its own connections. A local board uses a database inside this
 * process instead.
 */
export const pool = localBoard() ? createLocalPool() : new Pool({
    ...resolvePoolConfig(),
    // One client is permanently reserved for LISTEN/NOTIFY. Keep request/query
    // capacity separate and configurable for larger multi-user deployments.
    max: Math.max(2, parseInt(process.env.PM_WEB_DB_POOL_MAX || "20", 10) || 20),
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
});
const bootstrapAdminEmail = (process.env.PM_WEB_BOOTSTRAP_ADMIN_EMAIL || "")
    .trim()
    .toLowerCase();
/**
 * Create the pm-web database schema, idempotently.
 *
 * Issues `CREATE TABLE IF NOT EXISTS` for users, projects, groups, group
 * members, project shares, external (OIDC) identities, the admin audit log,
 * GitHub item links and idempotency keys, plus their indexes; runs idempotent
 * `ADD COLUMN IF NOT EXISTS` migrations for later-added columns; and, when
 * `PM_WEB_BOOTSTRAP_ADMIN_EMAIL` is set, promotes that (lower-cased) user to
 * admin. Safe to call on every boot.
 */
export async function initSchema() {
    await pool.query(`
    CREATE TABLE IF NOT EXISTS pm_users (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      email TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      display_name TEXT,
      is_admin BOOLEAN NOT NULL DEFAULT FALSE,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW()
    );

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



CREATE TABLE IF NOT EXISTS pm_agent_context (
  id UUID PRIMARY KEY,
  project_id UUID NOT NULL REFERENCES pm_projects(id) ON DELETE CASCADE,
  publisher UUID NOT NULL REFERENCES pm_users(id) ON DELETE CASCADE,
  viewers UUID[] NOT NULL,
  packet JSONB NOT NULL,
  revision TEXT GENERATED ALWAYS AS (packet->>'revision') STORED,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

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
  `);
    // Indexes and new columns (idempotent). One query per table: the statements of one query share a transaction, and
    // CREATE INDEX and ALTER TABLE lock their table even when nothing changes. Holding pm_users while waiting for
    // pm_projects deadlocks with a request that has written a project and then reads a user.
    await pool.query("CREATE INDEX IF NOT EXISTS pm_projects_user_id ON pm_projects(user_id)");
    await pool.query("CREATE INDEX IF NOT EXISTS pm_agent_context_project ON pm_agent_context(project_id, updated_at DESC)");
    await pool.query(`ALTER TABLE pm_users
    ADD COLUMN IF NOT EXISTS github_token TEXT,
    ADD COLUMN IF NOT EXISTS is_admin BOOLEAN NOT NULL DEFAULT FALSE`);
    await pool.query(`ALTER TABLE pm_projects
    ADD COLUMN IF NOT EXISTS github_owner TEXT,
    ADD COLUMN IF NOT EXISTS github_repo TEXT,
    ADD COLUMN IF NOT EXISTS github_sync_enabled BOOLEAN DEFAULT FALSE`);
    await pool.query(`
    CREATE TABLE IF NOT EXISTS pm_external_identities (
      issuer TEXT NOT NULL,
      subject TEXT NOT NULL,
      user_id UUID NOT NULL REFERENCES pm_users(id) ON DELETE CASCADE,
      email TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (issuer, subject),
      UNIQUE (issuer, user_id)
    );
    CREATE INDEX IF NOT EXISTS pm_external_identities_user_id
      ON pm_external_identities(user_id);
  `);
    await pool.query(`CREATE TABLE IF NOT EXISTS pm_admin_audit (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      actor_id UUID NOT NULL REFERENCES pm_users(id) ON DELETE CASCADE,
      action TEXT NOT NULL,
      description TEXT DEFAULT '',
      created_at TIMESTAMPTZ DEFAULT NOW()
    )`);
    await pool.query(`CREATE INDEX IF NOT EXISTS pm_admin_audit_created_at ON pm_admin_audit(created_at DESC)`);
    await pool.query(`
    CREATE TABLE IF NOT EXISTS pm_github_item_links (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      project_id UUID NOT NULL REFERENCES pm_projects(id) ON DELETE CASCADE,
      pm_item_id TEXT NOT NULL,
      issue_number INTEGER NOT NULL,
      issue_url TEXT NOT NULL,
      synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (project_id, pm_item_id)
    );
  `);
    await pool.query(`CREATE INDEX IF NOT EXISTS pm_github_item_links_project ON pm_github_item_links(project_id)`);
    // The GitHub issue from which an item was imported. A push elsewhere does not change it.
    await pool.query(`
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
  `);
    // One row while a request changes the GitHub issues of a project.
    await pool.query(`
    CREATE TABLE IF NOT EXISTS pm_github_leases (
      project_id UUID PRIMARY KEY REFERENCES pm_projects(id) ON DELETE CASCADE,
      holder UUID NOT NULL,
      expires_at TIMESTAMPTZ NOT NULL
    );
  `);
    // Idempotency keys: one row per (account, key) recording the outcome of a
    // mutating request that carried that key, so a retry after an ambiguous
    // (lost) response replays the stored outcome instead of re-executing. A row
    // with a NULL status_code marks an execution still in flight (or crashed
    // before responding); see src/idempotency.ts for the unknown-outcome policy.
    await pool.query(`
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
  `);
    await pool.query("ALTER TABLE pm_idempotency_keys ADD COLUMN IF NOT EXISTS response_content_type TEXT");
    await pool.query("ALTER TABLE pm_idempotency_keys ADD COLUMN IF NOT EXISTS outcome_state TEXT NOT NULL DEFAULT 'pending' CHECK (outcome_state IN ('pending', 'completed', 'outcome_unknown'))");
    await pool.query("UPDATE pm_idempotency_keys SET outcome_state = 'completed' WHERE outcome_state = 'pending' AND status_code IS NOT NULL");
    await pool.query("CREATE INDEX IF NOT EXISTS idx_pm_idempotency_created_at ON pm_idempotency_keys (created_at) WHERE status_code IS NOT NULL");
    await pool.query("CREATE INDEX IF NOT EXISTS idx_pm_idempotency_settled_at ON pm_idempotency_keys (updated_at) WHERE status_code IS NOT NULL");
    await pool.query("CREATE INDEX IF NOT EXISTS idx_pm_idempotency_pending_at ON pm_idempotency_keys (created_at) WHERE status_code IS NULL");
    await pool.query(`CREATE TABLE IF NOT EXISTS pm_web_schema_version (singleton BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (singleton), version INTEGER NOT NULL)`);
    await pool.query("INSERT INTO pm_web_schema_version (singleton, version) VALUES (TRUE, $1) ON CONFLICT (singleton) DO UPDATE SET version = GREATEST(pm_web_schema_version.version, EXCLUDED.version)", [DATABASE_SCHEMA_VERSION]);
    if (bootstrapAdminEmail) {
        await pool.query(`UPDATE pm_users SET is_admin = TRUE, updated_at = NOW() WHERE lower(email) = lower($1)`, [bootstrapAdminEmail]);
    }
}
//# sourceMappingURL=db.js.map