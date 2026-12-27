import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Request, RequestHandler } from "express";
import type { Pool } from "pg";
import { setSessionCookie } from "./auth.ts";
import { isUnsafeMethod } from "./rate-limit.ts";

/** Everything the server needs to show one tracker to the person who started it. */
export interface LocalBoard {
  /** Secret part of the address that signs the browser in. */
  token: string;
  userId: string;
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
  const board: LocalBoard = {
    token: randomBytes(24).toString("base64url"), userId: randomUUID(),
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
  await pool.query("INSERT INTO pm_projects (user_id, name, slug, prefix) VALUES ($1, $2, $3, $4)", [board.userId, board.projectName, board.slug, board.prefix]);
}

/** Whether a request names this computer, so that a foreign website cannot reach the board through its own domain name. */
function namesThisComputer(req: Request): boolean {
  return /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(req.headers.host ?? "");
}

/** Writing requests that a local board accepts: work on items and signing out. Express ignores the case of a path, so this does too. */
const LOCAL_WRITES = /^\/api\/(projects\/[^/]+\/pm\/(?!upgrade\b|graph\/provision\b)|auth\/logout$)/i;

/**
 * Turn the application into a board for one person.
 *
 * `/local/<token>` signs the browser in. Everything that manages accounts, projects, shares, extensions or GitHub links
 * is refused, because the database forgets it at the end and the workspace belongs to the user.
 */
export function localBoardAccess(board: LocalBoard): RequestHandler {
  const expected = Buffer.from(board.token);
  return (req, res, next) => {
    if (!namesThisComputer(req)) { res.status(403).json({ error: "This board answers only on this computer." }); return; }
    const token = /^\/local\/([\w-]+)$/.exec(req.path)?.[1];
    if (token !== undefined) {
      const given = Buffer.from(token);
      if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
        res.status(403).type("text/plain").send("This address is not valid any more. Use the one that pm web local printed last.\n");
        return;
      }
      setSessionCookie(res, { userId: board.userId, email: board.email });
      res.setHeader("Referrer-Policy", "no-referrer");
      res.redirect(303, "/items");
      return;
    }
    if (isUnsafeMethod(req.method) && !LOCAL_WRITES.test(req.path)) {
      res.status(403).json({ error: "Not available on a local board. It shows one tracker; accounts, projects, shares, extensions and GitHub links need a pm-web server." });
      return;
    }
    next();
  };
}
