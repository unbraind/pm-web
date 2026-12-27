import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Pool } from "pg";
import type { createApp } from "../../src/app.ts";
import { pool } from "../../src/db.ts";
import { authedRequest } from "./ephemeral-server.ts";
import { failedFixtureSetup } from "./fixture-resources.ts";
import { projectAccessRows } from "./project-access-rows.ts";

export const OWNER_USER_ID = "44444444-4444-4441-8444-444444444444";
export const VIEWER_USER_ID = "55555555-5555-4551-8555-555555555555";
export const PROJECT_ID = "66666666-6666-4661-8666-666666666666";
export const PROJECT_SLUG = "schemahist";

export interface Harness {
  root: string;
  pmRoot: string;
  restore: () => Promise<void>;
}

/**
 * Stand up a real pm workspace under a temp `PROJECTS_ROOT`.
 *
 * These two routes dispatch through `runPm`, which serves `schema` and
 * `history-repair` **in-process** via the SDK's `PmClient` rather than spawning
 * the `pm` binary. A fake-binary harness therefore cannot observe them at all, so
 * these are real integration tests: a genuine `pm init` workspace, real effects
 * asserted against the workspace afterwards.
 */
export async function setupHarness(): Promise<Harness> {
  const root = await mkdtemp(path.join(tmpdir(), "pm-web-schema-hist-"));
  try {
  const projectDir = path.join(root, OWNER_USER_ID, PROJECT_SLUG);
  await mkdir(projectDir, { recursive: true });
  const pmRoot = path.join(projectDir, ".agents", "pm");
  execFileSync("pm", ["init", "--pm-path", pmRoot], { stdio: "ignore" });

  const previousRoot = process.env.PROJECTS_ROOT;
  process.env.PROJECTS_ROOT = root;

  return {
    root,
    pmRoot,
    restore: async () => {
      if (previousRoot === undefined) delete process.env.PROJECTS_ROOT;
      else process.env.PROJECTS_ROOT = previousRoot;
      await rm(root, { recursive: true, force: true });
    },
  };
  } catch (error) {
    return failedFixtureSetup(root, error);
  }
}

/** Create a real item in the harness workspace and return its id. */
export function createItem(pmRoot: string, title: string, extraArgs: readonly string[] = []): string {
  const out = execFileSync(
    "pm",
    ["create", "--type", "Task", "--title", title, ...extraArgs, "--pm-path", pmRoot, "--json"],
    { encoding: "utf8" },
  );
  const parsed = JSON.parse(out) as { id?: string; item?: { id?: string } };
  const id = parsed.item?.id ?? parsed.id;
  assert.ok(id, `pm create must return an id, got: ${out.slice(0, 200)}`);
  return id;
}

/**
 * Stub the pg pool so `verifyProjectAccess` resolves without a database.
 *
 * The ownership query returns an `edit` project for {@link OWNER_USER_ID}. When
 * `viewerUserId` is supplied, the shared-access fallback returns the same project
 * with `permission: "view"`, which exercises the real router-level write guard.
 */
export function stubPool(viewerUserId?: string): () => void {
  const realQuery = pool.query.bind(pool) as Pool["query"];
  const ownerRow = {
    id: PROJECT_ID,
    name: "Test",
    slug: PROJECT_SLUG,
    description: "",
    prefix: "sh",
    owner_user_id: OWNER_USER_ID,
  };
  Object.defineProperty(pool, "query", {
    configurable: true,
    writable: true,
    value: async (text: string, params?: unknown[]) => {
      const sql = String(text);
      const p = Array.isArray(params) ? params : [];
      const projected = projectAccessRows(sql, p, ownerRow, viewerUserId ? { id: viewerUserId, permission: 'view' } : undefined);
      if (projected) return { rows: projected, rowCount: projected.length };
      if (sql.includes("user_id = $2") && p[0] === PROJECT_ID && p[1] === OWNER_USER_ID) {
        return { rows: [ownerRow], rowCount: 1 };
      }
      if (
        viewerUserId !== undefined &&
        sql.includes("pm_project_shares") &&
        p[0] === PROJECT_ID &&
        p[1] === viewerUserId
      ) {
        return { rows: [{ ...ownerRow, permission: "view" }], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    },
  });
  return () => {
    Object.defineProperty(pool, "query", { configurable: true, writable: true, value: realQuery });
  };
}

/** Issue a request through a real ephemeral server so the whole stack runs. */
export async function request(
  app: ReturnType<typeof createApp>,
  method: string,
  urlPath: string,
  userId: string,
  body?: unknown,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const { status, text } = await authedRequest(app, method, urlPath, userId, body);
  let parsed: Record<string, unknown> = { raw: text };
  try { parsed = JSON.parse(text) as Record<string, unknown>; } catch { /* keep raw */ }
  return { status, body: parsed };
}
