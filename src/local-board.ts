/**
 * Prepare a local board. The extension entry imports this file for every pm command, so it must not import the server:
 * its modules read secrets and settings when they load, and refuse to load without them in production.
 */
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Pool } from "pg";

/** Everything the server needs to show one tracker to the person who started it. */
export interface LocalBoard {
  /** Secret part of the address that signs the browser in. */
  token: string;
  /** Name of the session cookie. Cookies ignore the port, so the boards of two trackers need two names. */
  cookie: string;
  /** Account and project keep their IDs across starts, so that the browser can deliver edits it queued while the board was closed. */
  userId: string;
  projectId: string;
  email: string;
  displayName: string;
  projectName: string;
  slug: string;
  prefix: string;
}

/** Environment variable that carries a {@link LocalBoard} from the command to the server process. */
export const LOCAL_BOARD_VARIABLE = "PM_WEB_LOCAL_BOARD";

/** Read the local board that this server process was started for, or `null` for a regular server. */
export function localBoard(env: NodeJS.ProcessEnv = process.env): LocalBoard | null {
  const value = env[LOCAL_BOARD_VARIABLE];
  return value ? JSON.parse(value) as LocalBoard : null;
}

/** Turn a folder name into the slug of its project. */
export function localSlug(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48) || "project";
}

/** Derive an ID that is the same for every start of the same person on the same tracker. */
function stableId(...parts: string[]): string {
  const hex = createHash("sha256").update(parts.join("\0")).digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/** Read the item prefix of a tracker; the server only displays it. */
function trackerPrefix(tracker: string): string {
  try {
    const { id_prefix: prefix } = JSON.parse(fs.readFileSync(path.join(tracker, "settings.json"), "utf8")) as { id_prefix?: unknown };
    return typeof prefix === "string" && prefix ? prefix : "pm-";
  } catch { return "pm-"; }
}

/** A prepared board and the way to take it down again. */
export interface PreparedBoard {
  board: LocalBoard;
  /** Projects root of the server: it holds nothing but a link to the workspace. */
  root: string;
  remove(): void;
}

/**
 * Prepare a projects root for a tracker that stays where it is.
 *
 * pm-web owns the folders of its projects and deletes them with the project. The workspace of a local board belongs to
 * the user, so the root contains only a link to it. The storage layer removes such a link without following it, and
 * {@link PreparedBoard.remove} deletes no folder that has content.
 *
 * @param tracker - Resolved tracker folder; it has to be `<workspace>/.agents/pm`.
 * @param author - Name for the changes made on the board.
 */
export function prepareLocalBoard(tracker: string, author: string): PreparedBoard {
  const absolute = path.resolve(tracker);
  const workspace = path.dirname(path.dirname(absolute));
  if (path.relative(workspace, absolute) !== path.join(".agents", "pm")) {
    throw new Error(`pm web local needs a tracker at .agents/pm inside a project folder; this one is at ${absolute}.`);
  }
  if (!fs.existsSync(path.join(absolute, "settings.json"))) {
    throw new Error(`No pm tracker at ${absolute}. Run "pm init" in the project folder first.`);
  }
  const projectName = path.basename(workspace) || "project";
  const real = fs.realpathSync(workspace);
  const userId = stableId("account", real, author);
  const board: LocalBoard = {
    token: randomBytes(24).toString("base64url"), cookie: `pm_local_${userId.slice(0, 8)}`,
    userId, projectId: stableId("project", real),
    email: `${localSlug(author)}@localhost`, displayName: author,
    projectName, slug: localSlug(projectName), prefix: trackerPrefix(absolute),
  };
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pm-web-local-"));
  const owner = path.join(root, board.userId);
  const link = path.join(owner, board.slug);
  fs.mkdirSync(owner);
  // A junction needs no privilege on Windows; other systems ignore the type.
  fs.symlinkSync(workspace, link, "junction");
  return {
    board, root,
    remove() {
      for (const step of [() => { fs.unlinkSync(link); }, () => { fs.rmdirSync(owner); }, () => { fs.rmdirSync(root); }]) {
        try { step(); } catch { /* Already gone, or not empty: leave it, never delete content. */ }
      }
    },
  };
}

/** Enter the account and the project of a local board into its fresh database. */
export async function registerLocalBoard(pool: Pick<Pool, "query">, board: LocalBoard): Promise<void> {
  // "!" is no bcrypt hash, so no password matches.
  await pool.query("INSERT INTO pm_users (id, email, password_hash, display_name) VALUES ($1, $2, '!', $3)", [board.userId, board.email, board.displayName]);
  await pool.query("INSERT INTO pm_projects (id, user_id, name, slug, prefix) VALUES ($1, $2, $3, $4, $5)", [board.projectId, board.userId, board.projectName, board.slug, board.prefix]);
}
