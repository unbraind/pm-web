import { ownProjectMutation } from "../services/project-work.ts";
import { logError } from "../observability.ts";
import { Router, type Response as ExpressResponse } from "express";
import { pool } from "../db.ts";
import { requireAuth, type AuthRequest } from "../middleware/auth.ts";
import { verifyProjectAccess } from "./projects.ts";
import { runPm } from "../services/pm-runner.ts";
import { decryptSecret } from "../crypto.ts";
import { routeParam } from "./route-params.ts";

const router = Router({ mergeParams: true });
router.use(requireAuth);

/** The non-null project-access shape returned by {@link verifyProjectAccess}. */
type GithubProjectAccess = NonNullable<Awaited<ReturnType<typeof verifyProjectAccess>>>;

interface GitHubIssue {
  number: number;
  title: string;
  body: string | null;
  state: "open" | "closed";
  labels: Array<{ name: string }>;
  assignee: { login: string } | null;
  html_url: string;
  created_at: string;
}

async function getGitHubToken(userId: string): Promise<string | null> {
  const result = await pool.query(`SELECT github_token FROM pm_users WHERE id = $1`, [userId]);
  return decryptSecret(result.rows[0]?.github_token || null);
}

/**
 * `fetch` wrapper that authenticates to the GitHub REST API.
 *
 * Merges the caller's request options with the headers pm-web must send on
 * every GitHub call: a `Bearer` token, the JSON-plus preview `Accept`, the
 * pinned API version, and a `User-Agent`. Returns the raw `Response` so the
 * caller can inspect status and body.
 *
 * @param url - The GitHub API endpoint URL.
 * @param token - The user's decrypted GitHub access token.
 * @param opts - Extra `fetch` options; caller headers are preserved.
 * @returns The GitHub API response.
 */
async function ghFetch(url: string, token: string, opts: RequestInit = {}): Promise<Response> {
  return fetch(url, {
    signal: AbortSignal.timeout(GITHUB_TIMEOUT_MS),
    ...opts,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "pm-web/1.0",
      ...opts.headers,
    },
  });
}

/** Longest wait for one GitHub answer; without it a silent connection holds the request for minutes. */
const GITHUB_TIMEOUT_MS = 30_000;

/** Added to a failure after which GitHub may still have created the issue. */
const CREATION_UNCERTAIN = "GitHub may have created the issue; check there before you push this item again";

/** Report a lost answer to a create request, which GitHub may still have carried out. */
function creationUncertain(error: unknown): never {
  throw new Error(`${error instanceof Error ? error.message : String(error)}. ${CREATION_UNCERTAIN}`, { cause: error });
}

/** The stored link between a pm item and the GitHub issue it was pushed to. */
interface ItemLink {
  pm_item_id: string;
  issue_number: number;
  issue_url: string;
  synced_at: string;
}

/**
 * Read the repository of a linked issue from its URL.
 *
 * A project can be switched to another repository, where the same issue number
 * is a different issue. Only the URL names the repository of the link.
 *
 * @param link - The stored link.
 * @returns Owner and repository name, or `null` when the URL is not an issue URL.
 */
function linkRepo(link: Pick<ItemLink, "issue_url">): LinkedRepo | null {
  const match = /^https:\/\/github\.com\/([^/]+)\/([^/]+)\/issues\/\d+$/i.exec(link.issue_url);
  return match ? { owner: match[1]!, repo: match[2]! } : null;
}

/** Whether the linked issue is in the given repository; GitHub ignores the case of both names. */
function isLinkIn(link: Pick<ItemLink, "issue_url">, repository: { owner: string | null; repo: string | null }): boolean {
  const linked = linkRepo(link);
  return linked !== null && `${linked.owner}/${linked.repo}`.toLowerCase() === `${repository.owner}/${repository.repo}`.toLowerCase();
}

/** Read every GitHub link of a project, newest first. */
async function projectItemLinks(projectId: string): Promise<ItemLink[]> {
  const result = await pool.query<ItemLink>(
    `SELECT pm_item_id, issue_number, issue_url, synced_at FROM pm_github_item_links WHERE project_id = $1 ORDER BY synced_at DESC`,
    [projectId]
  );
  return result.rows;
}

/** Build the API URL of one issue. */
function issueApiUrl(repository: LinkedRepo, number: number): string {
  return `https://api.github.com/repos/${encodeURIComponent(repository.owner)}/${encodeURIComponent(repository.repo)}/issues/${encodeURIComponent(number)}`;
}

/**
 * Ask GitHub where a linked issue is now.
 *
 * The stored URL can be outdated: GitHub redirects renamed repositories and
 * transferred issues, and answers 410 for a deleted issue. A 404 can also mean
 * that the token lost its access, so it never counts as deleted.
 *
 * @param link - The stored link.
 * @param gh - The repository the project is linked to now, and its token.
 * @returns The issue when it is in that repository, `"deleted"` or `"elsewhere"`.
 * @throws When GitHub does not say where the issue is.
 */
async function locateLinkedIssue(link: ItemLink, gh: RepoAndToken): Promise<{ number: number; html_url: string } | "deleted" | "elsewhere"> {
  const stored = linkRepo(link);
  if (!stored) return "elsewhere";
  const resp = await ghFetch(issueApiUrl(stored, link.issue_number), gh.token);
  if (resp.status === 410) return "deleted";
  if (resp.ok) {
    const issue = (await resp.json()) as { number: number; html_url: string };
    return isLinkIn({ issue_url: issue.html_url }, gh) ? issue : "elsewhere";
  }
  if (resp.status === 404 && !isLinkIn(link, gh)) return "elsewhere";
  throw new Error(`already linked to ${link.issue_url}, but GitHub does not show that issue (HTTP ${resp.status}). Check the access of the GitHub token`);
}

/** Store the issue of a pm item, replacing an earlier link. */
async function saveItemLink(projectId: string, itemId: string, issue: { number: number; html_url: string }): Promise<void> {
  await pool.query(
    `INSERT INTO pm_github_item_links (project_id, pm_item_id, issue_number, issue_url, synced_at)
     VALUES ($1, $2, $3, $4, NOW())
     ON CONFLICT (project_id, pm_item_id) DO UPDATE SET issue_number = EXCLUDED.issue_number, issue_url = EXCLUDED.issue_url, synced_at = NOW()`,
    [projectId, itemId, issue.number, issue.html_url]
  );
}

/**
 * Run a push while no other push of the same project runs, in any server process.
 *
 * Two pushes at once would both find an item without a link and create two issues.
 *
 * @param projectId - The project to lock.
 * @param work - The push.
 * @returns False when another push holds the lock and nothing ran.
 */
async function withPushLock(projectId: string, work: () => Promise<void>): Promise<boolean> {
  const client = await pool.connect();
  // The lock belongs to this connection, so closing it always releases the lock.
  client.on("error", error => { logError("github_push_lock_error", error); });
  try {
    const { rows } = await client.query<{ locked: boolean }>(`SELECT pg_try_advisory_lock(hashtextextended($1, 0)) AS locked`, [`github-push:${projectId}`]);
    if (!rows[0]!.locked) return false;
    await work();
    return true;
  } finally {
    client.release(true);
  }
}

/** Read one pm item with its full id; a caller may pass a shorthand such as `1`. */
async function readPmItem(access: GithubProjectAccess, itemId: string): Promise<{ id: string; item: Record<string, unknown> } | null> {
  const result = await runPm({ args: ["get", itemId, "--json"], userId: access.ownerUserId, slug: access.slug, jsonOutput: true });
  const item = result.ok ? (result.parsed as { item?: Record<string, unknown> } | null)?.item : undefined;
  return item ? { id: String(item["id"]), item } : null;
}

/** The only `state` values the GitHub issues API accepts. */
const GITHUB_ISSUE_STATES = new Set(["open", "closed", "all"]);

/** Largest issue number accepted from an import request. */
const MAX_GITHUB_ISSUE_NUMBER = 2_147_483_647;

/**
 * Build the GitHub issues-list URL for a linked repo from untrusted query
 * parameters, without interpolating any of them into the URL string.
 *
 * `owner` and `repo` come from the database (they were already validated
 * against the user's token when linked), but `state`, `per_page` and `page`
 * come straight from the request query, so interpolating them raw — as the
 * previous template literal did — let a caller inject extra query components
 * or path segments into the `api.github.com` request (the SSRF CodeQL
 * flagged). This constructs the URL with `URL`/`URLSearchParams`, which encode
 * every value, whitelists `state`, and clamps `per_page`/`page` to safe integer
 * ranges, so the request can only ever target the one issues endpoint.
 *
 * @param owner - The linked repository owner (from the database).
 * @param repo - The linked repository name (from the database).
 * @param query - The incoming request's query object.
 * @returns The canonical `https://api.github.com/repos/.../issues?...` URL.
 */
export function buildGitHubIssuesUrl(
  owner: string,
  repo: string,
  query: Record<string, unknown> | undefined,
): string {
  const url = new URL(
    `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues`,
  );
  const params = url.searchParams;
  const rawState = typeof query?.["state"] === "string" ? query["state"] : "open";
  params.set("state", GITHUB_ISSUE_STATES.has(rawState) ? rawState : "open");
  params.set("per_page", String(boundedNumber(query?.["per_page"], 30, 1, 100)));
  params.set("page", String(boundedNumber(query?.["page"], 1, 1, 1000)));
  params.set("pulls", "false");
  return url.href;
}

/**
 * Coerce an untrusted query value into a finite, clamped integer.
 *
 * Non-numeric, missing or out-of-range values fall back to the supplied
 * default, so a caller cannot smuggle `NaN` or a huge number into the URL.
 *
 * @param raw - The raw query value (string, number or undefined).
 * @param fallback - Value used when `raw` is not a usable number.
 * @param min - Inclusive lower bound applied after parsing.
 * @param max - Inclusive upper bound applied after parsing.
 * @returns An integer in `[min, max]`.
 */
function boundedNumber(
  raw: unknown,
  fallback: number,
  min: number,
  max: number,
): number {
  const parsed = typeof raw === "number" ? raw : parseInt(String(raw ?? ""), 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(parsed)));
}

/**
 * Verify project access for a read-only GitHub route, sending 404 on failure.
 *
 * Centralises the `verifyProjectAccess` + 404 pattern repeated by the GET
 * linked-repo, GET issues, and GET links handlers.
 *
 * @returns The project access object, or `null` when access failed (the 404
 *   response has already been sent).
 */
async function requireGithubAccess(
  req: AuthRequest,
  res: ExpressResponse,
): Promise<GithubProjectAccess | null> {
  const access = await verifyProjectAccess(req.user!.userId, routeParam(req, "id"));
  if (!access) {
    res.status(404).json({ error: "Project not found" });
    return null;
  }
  return access;
}

/**
 * Verify project access for a mutating GitHub route, sending 403 on failure.
 *
 * Centralises the `verifyProjectAccess` + edit-permission + 403 pattern
 * repeated by the PATCH link, POST import, POST push, and PATCH push handlers.
 *
 * @returns The project access object, or `null` when access failed (the 403
 *   response has already been sent).
 */
async function requireGithubEditAccess(
  req: AuthRequest,
  res: ExpressResponse,
): Promise<GithubProjectAccess | null> {
  const access = await verifyProjectAccess(req.user!.userId, routeParam(req, "id"));
  if (!access || access.permission !== "edit") {
    res.status(403).json({ error: "Not authorized" });
    return null;
  }
  return access;
}

/** A linked GitHub repository's owner and name, returned by {@link requireLinkedRepo}. */
interface LinkedRepo {
  owner: string;
  repo: string;
}

/**
 * Look up the GitHub repo linked to a project, sending 400 when none is linked.
 *
 * Centralises the `SELECT github_owner, github_repo` query and the "no repo
 * linked" 400 check repeated by the issues, import, push, and patch-push
 * handlers.
 *
 * @param res - The Express response (used to send the 400 on failure).
 * @param projectId - The project id from the route parameter.
 * @param notLinkedMessage - The exact 400 error message to send when no repo
 *   is linked (callers preserve their original wording).
 * @returns The linked repo `{ owner, repo }`, or `null` when none is linked.
 */
async function requireLinkedRepo(
  res: ExpressResponse,
  projectId: string,
  notLinkedMessage: string,
): Promise<LinkedRepo | null> {
  const repoResult = await pool.query(
    `SELECT github_owner, github_repo FROM pm_projects WHERE id = $1`,
    [projectId],
  );
  const { github_owner: owner, github_repo: repo } = repoResult.rows[0] as { github_owner: string | null; github_repo: string | null };
  if (!owner || !repo) {
    res.status(400).json({ error: notLinkedMessage });
    return null;
  }
  return { owner, repo };
}

/**
 * Resolve the user's decrypted GitHub token, sending 400 when none is set.
 *
 * Centralises the `getGitHubToken` + 400 pattern repeated by every GitHub
 * handler that needs to call the API.
 *
 * @param res - The Express response (used to send the 400 on failure).
 * @param userId - The user whose token to retrieve.
 * @returns The decrypted token, or `null` when none is configured.
 */
async function requireGithubToken(
  res: ExpressResponse,
  userId: string,
): Promise<string | null> {
  const token = await getGitHubToken(userId);
  if (!token) {
    res.status(400).json({ error: "No GitHub token configured" });
    return null;
  }
  return token;
}

/** A linked GitHub repository plus the decrypted token used to reach its API. */
interface RepoAndToken {
  owner: string;
  repo: string;
  token: string;
}

/**
 * Resolve the linked GitHub repository and its access token for one request.
 *
 * The issues, import, push, and patch-push handlers all begin with the same
 * pair of guards. The underlying helpers have already answered the response
 * on failure, so `null` means the route should simply return.
 *
 * @param res - The Express response (used for the failure bodies).
 * @param projectId - The project whose linked repository to look up.
 * @param ownerUserId - The user whose GitHub token to decrypt.
 * @param notLinkedMessage - Error text used when no repository is linked.
 * @returns Owner, repository name and token, or `null` after a failure.
 */
async function requireRepoAndToken(
  res: ExpressResponse,
  projectId: string,
  ownerUserId: string,
  notLinkedMessage: string,
): Promise<RepoAndToken | null> {
  const linked = await requireLinkedRepo(res, projectId, notLinkedMessage);
  if (!linked) return null;
  const token = await requireGithubToken(res, ownerUserId);
  if (!token) return null;
  return { owner: linked.owner, repo: linked.repo, token };
}

/** Resolve the GitHub repo and token for the project in the request URL,
 * using the standard "not linked" message. DRY wrapper used by the issues
 * and push routes that share the same error string. */
async function requireProjectRepoAndToken(
  res: ExpressResponse,
  req: AuthRequest,
  ownerUserId: string,
): Promise<RepoAndToken | undefined> {
  const gh = await requireRepoAndToken(res, routeParam(req, "id"), ownerUserId, "No GitHub repo linked to this project");
  return gh ?? undefined;
}

/** Fields extracted from a pm item for GitHub issue body construction. */
interface PmItemFields {
  title: string;
  status: string;
  description: string;
  tags: string[];
  ghState: string;
  assignee: string | null;
  bodyLines: string[];
}

/**
 * Extract the fields needed to build a GitHub issue from a pm item.
 *
 * The push and patch-push handlers both read the same set of fields from a
 * `runPm get --json` result and build the same body-line array. This helper
 * centralises that extraction so the duplication gate does not flag the
 * identical field-reading and body-building block.
 *
 * @param itemId - The pm item id (used as a title fallback).
 * @param item - The parsed pm item object from `runPm get --json`.
 * @returns The extracted fields including pre-built `bodyLines`.
 */
function extractPmItemFields(
  itemId: string,
  item: Record<string, unknown>,
): PmItemFields {
  const title = String(item["title"] || itemId);
  const status = String(item["status"] || "open");
  const description = String(item["description"] || "");
  const tags = Array.isArray(item["tags"]) ? (item["tags"] as string[]) : [];
  const ghState = status === "closed" || status === "canceled" ? "closed" : "open";
  const assignee = item["assignee"] ? String(item["assignee"]) : null;
  const bodyLines = [
    `**pm item:** \`${itemId}\``,
    `**type:** ${String(item["type"] || "Task")}`,
    `**status:** ${status}`,
    `**priority:** ${String(item["priority"] || "3")}`,
    "",
    description || "_No description_",
  ];
  return { title, status, description, tags, ghState, assignee, bodyLines };
}

// GET /api/projects/:id/github — get linked repo info
router.get("/", async (req: AuthRequest, res) => {
  const access = await requireGithubAccess(req, res);
  if (!access) return;

  const result = await pool.query(
    `SELECT github_owner, github_repo, github_sync_enabled FROM pm_projects WHERE id = $1`,
    [routeParam(req, "id")]
  );
  const row = result.rows[0] as { github_owner: string | null; github_repo: string | null; github_sync_enabled: boolean };
  res.json({
    owner: row.github_owner,
    repo: row.github_repo,
    syncEnabled: row.github_sync_enabled,
    linked: !!(row.github_owner && row.github_repo),
  });
});

// PATCH /api/projects/:id/github — link or unlink a repo
router.patch("/", ownProjectMutation(async (req: AuthRequest, res) => {
  const access = await requireGithubEditAccess(req, res);
  if (!access) return;

  const { owner, repo, syncEnabled } = req.body as { owner?: string; repo?: string; syncEnabled?: boolean };

  try {
    if (owner && repo) {
      // Validate the repo is accessible with the user's token
      const token = await getGitHubToken(req.user!.userId);
      if (!token) { res.status(400).json({ error: "No GitHub token configured. Add one in Settings." }); return; }

      const resp = await ghFetch(`https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`, token);
      if (!resp.ok) { res.status(400).json({ error: `GitHub repo not found or not accessible: ${owner}/${repo}` }); return; }
    }

    await pool.query(
      `UPDATE pm_projects SET github_owner = $1, github_repo = $2, github_sync_enabled = $3 WHERE id = $4`,
      [owner?.trim() || null, repo?.trim() || null, syncEnabled ?? false, routeParam(req, "id")]
    );
    res.json({ ok: true });
  } catch (err) {
    logError("github_link_error", err);
    res.status(500).json({ error: "Failed to link GitHub repository" });
  }
}));

// GET /api/projects/:id/github/issues — list GitHub issues
router.get("/issues", async (req: AuthRequest, res) => {
  const access = await requireGithubAccess(req, res);
  if (!access) return;

  const gh = await requireProjectRepoAndToken(res, req, access.ownerUserId);
  if (!gh) return;
  const { owner, repo, token } = gh;

  try {
    const resp = await ghFetch(
      buildGitHubIssuesUrl(owner, repo, req.query),
      token
    );
    if (!resp.ok) {
      const body = await resp.json().catch(() => ({})) as { message?: string };
      res.status(resp.status).json({ error: body.message || "GitHub API error" });
      return;
    }
    const issues = (await resp.json()) as GitHubIssue[];
    // Filter out pull requests (GitHub issues API returns PRs too)
    res.json({ issues: issues.filter(i => !("pull_request" in i)) });
  } catch (err) {
    logError("github_issues_error", err);
    res.status(500).json({ error: "Failed to fetch GitHub issues" });
  }
});

// POST /api/projects/:id/github/import — import selected GitHub issues as pm items
router.post("/import", ownProjectMutation(async (req: AuthRequest, res) => {
  const access = await requireGithubEditAccess(req, res);
  if (!access) return;

  const requestBody: unknown = req.body;
  const rawIssueNumbers: unknown =
    typeof requestBody === "object" && requestBody !== null
      ? (requestBody as Record<string, unknown>)["issueNumbers"]
      : undefined;
  if (!Array.isArray(rawIssueNumbers) || rawIssueNumbers.length === 0) {
    res.status(400).json({ error: "No issue numbers provided" });
    return;
  }
  if (rawIssueNumbers.length > 50) { res.status(400).json({ error: "Cannot import more than 50 issues at once" }); return; }

  const unvalidatedIssueNumbers: unknown[] = rawIssueNumbers;
  const issueNumbers: number[] = [];
  for (const value of unvalidatedIssueNumbers) {
    if (
      typeof value !== "number" ||
      !Number.isInteger(value) ||
      value <= 0 ||
      value > MAX_GITHUB_ISSUE_NUMBER
    ) {
      res.status(400).json({ error: "Issue numbers must be positive integers" });
      return;
    }
    issueNumbers.push(value);
  }

  const gh = await requireRepoAndToken(res, routeParam(req, "id"), access.ownerUserId, "No GitHub repo linked");
  if (!gh) return;
  const { owner, repo, token } = gh;

  const created: string[] = [];
  const errors: string[] = [];

  for (const num of issueNumbers) {
    try {
      const resp = await ghFetch(
        issueApiUrl(gh, num),
        token
      );
      if (!resp.ok) { errors.push(`#${num}: not found`); continue; }
      const issue = (await resp.json()) as GitHubIssue;

      const tags = issue.labels.map(l => l.name.toLowerCase().replace(/[^a-z0-9-]/g, "-")).filter(Boolean).join(",");
      const body = `GitHub: ${owner}/${repo}#${num}\nURL: ${issue.html_url}\n\n${issue.body || ""}`.trim();
      const type = issue.labels.some(l => l.name.toLowerCase().includes("bug")) ? "Bug" : "Issue";

      const args = [
        "create",
        "--title", issue.title,
        "--type", type,
        "--body", body,
      ];
      if (tags) args.push("--tags", tags);
      if (issue.assignee) args.push("--assignee", issue.assignee.login);

      const result = await runPm({ args, userId: access.ownerUserId, slug: access.slug, jsonOutput: true });
      if (result.ok && result.parsed) {
        // `pm create --json` (and the in-process SDK dispatcher) return the flat
        // envelope { id, status, changed_field_count } — no `item` wrapper.
        const parsed = result.parsed as { id?: string };
        created.push(parsed.id || `#${num}`);
      } else {
        errors.push(`#${num}: ${result.stderr || "create failed"}`);
      }
    } catch (err) {
      errors.push(`#${num}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  res.json({ created, errors, total: issueNumbers.length });
}));

// GET /api/projects/:id/github/links — fetch pm-item ↔ GitHub-issue links
router.get("/links", async (req: AuthRequest, res) => {
  const access = await requireGithubAccess(req, res);
  if (!access) return;

  const projectId = routeParam(req, "id");
  const repository = await pool.query<{ owner: string | null; repo: string | null }>(
    `SELECT github_owner AS owner, github_repo AS repo FROM pm_projects WHERE id = $1`, [projectId]
  );
  const links = await projectItemLinks(projectId);
  res.json({ links: links.map(link => ({ ...link, current: isLinkIn(link, repository.rows[0]!) })) });
});

/** Require edit access plus the linked repository and its token, or answer the request and return null. */
async function requireGithubEdit(req: AuthRequest, res: ExpressResponse): Promise<{ access: GithubProjectAccess; gh: RepoAndToken } | null> {
  const access = await requireGithubEditAccess(req, res);
  const gh = access && await requireProjectRepoAndToken(res, req, access.ownerUserId);
  return access && gh ? { access, gh } : null;
}

// POST /api/projects/:id/github/push — push pm items as new GitHub issues; items already linked in this repo are refused
router.post("/push", ownProjectMutation(async (req: AuthRequest, res) => {
  const context = await requireGithubEdit(req, res);
  if (!context) return;
  const { access, gh } = context;
  const { owner, repo, token } = gh;

  const { itemIds } = req.body as { itemIds?: string[] };
  if (!itemIds || itemIds.length === 0) { res.status(400).json({ error: "itemIds array is required" }); return; }
  if (itemIds.length > 50) { res.status(400).json({ error: "Cannot push more than 50 items at once" }); return; }

  const pushed: Array<{ pmItemId: string; issueNumber: number; issueUrl: string }> = [];
  const errors: string[] = [];
  const projectId = routeParam(req, "id");

  /** Push each item once, so that a repeated id never repeats an uncertain request. */
  const pushItems = async () => {
    const links = new Map((await projectItemLinks(projectId)).map(link => [link.pm_item_id, link]));
    const seen = new Set<string>();
    for (const requestedId of itemIds) {
      let itemId = requestedId;
      try {
        const found = await readPmItem(access, requestedId);
        if (!found) { errors.push(`${itemId}: item not found`); continue; }
        itemId = found.id;
        if (seen.has(itemId)) continue;
        seen.add(itemId);

        const link = links.get(itemId);
        const located = link ? await locateLinkedIssue(link, gh) : "elsewhere";
        if (typeof located === "object") {
          await saveItemLink(projectId, itemId, located);
          errors.push(`${itemId}: already linked to #${located.number}; use Update to change that issue`);
          continue;
        }

        const fields = extractPmItemFields(itemId, found.item);

        const issuePayload: Record<string, unknown> = { title: fields.title, body: fields.bodyLines.join("\n") };
        const labels = fields.tags.filter(Boolean);
        if (labels.length > 0) issuePayload["labels"] = labels;
        if (fields.assignee) issuePayload["assignees"] = [fields.assignee];

        const resp = await ghFetch(
          `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues`,
          token,
          { method: "POST", body: JSON.stringify(issuePayload), headers: { "Content-Type": "application/json" } }
        ).catch(creationUncertain);

        if (!resp.ok) {
          const errBody = await resp.json().catch(() => ({})) as { message?: string };
          const reason = errBody.message || `GitHub API error ${resp.status}`;
          errors.push(`${itemId}: ${reason}${resp.status >= 500 ? `. ${CREATION_UNCERTAIN}` : ""}`);
          continue;
        }

        const issue = (await resp.json().catch(creationUncertain)) as { number: number; html_url: string; state: string };

        if (fields.ghState === "closed") {
          await ghFetch(
            issueApiUrl(gh, issue.number),
            token,
            { method: "PATCH", body: JSON.stringify({ state: "closed" }), headers: { "Content-Type": "application/json" } }
          ).catch(() => undefined);
        }

        await saveItemLink(projectId, itemId, issue).catch((error: unknown) => { throw new Error(`GitHub issue #${issue.number} was created, but its link could not be saved. Do not push this item again`, { cause: error }); });

        pushed.push({ pmItemId: itemId, issueNumber: issue.number, issueUrl: issue.html_url });
      } catch (err) {
        errors.push(`${itemId}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  };

  if (!await withPushLock(projectId, pushItems)) {
    res.status(409).json({ error: "Another push of this project is still running. Wait until it is finished, then load the items again." });
    return;
  }
  res.json({ pushed, errors, total: itemIds.length });
}));

// PATCH /api/projects/:id/github/push/:itemId — update an existing linked GitHub issue from pm item
router.patch("/push/:itemId", ownProjectMutation(async (req: AuthRequest, res) => {
  const context = await requireGithubEdit(req, res);
  if (!context) return;
  const { access, gh } = context;

  const found = await readPmItem(access, routeParam(req, "itemId"));
  if (!found) { res.status(404).json({ error: "Item not found" }); return; }
  const { id: itemId, item } = found;
  const projectId = routeParam(req, "id");
  const link = (await projectItemLinks(projectId)).find(row => row.pm_item_id === itemId);
  if (!link) { res.status(404).json({ error: "No linked GitHub issue for this item" }); return; }

  const located = await locateLinkedIssue(link, gh).catch((error: unknown) => {
    res.status(502).json({ error: `${itemId}: ${error instanceof Error ? error.message : String(error)}` });
    return null;
  });
  if (!located) return;
  if (located === "deleted") {
    await pool.query(`DELETE FROM pm_github_item_links WHERE project_id = $1 AND pm_item_id = $2 AND issue_url = $3`, [projectId, itemId, link.issue_url]);
    res.status(410).json({ error: `Issue #${link.issue_number} was deleted on GitHub. Push the item again to create a new one.` });
    return;
  }
  if (located === "elsewhere") {
    res.status(409).json({ error: `The linked issue ${link.issue_url} is not in ${gh.owner}/${gh.repo}. Push the item to create an issue there.` });
    return;
  }

  const fields = extractPmItemFields(itemId, item);

  const updatePayload: Record<string, unknown> = { title: fields.title, body: fields.bodyLines.join("\n"), state: fields.ghState };
  if (fields.tags.length > 0) updatePayload["labels"] = fields.tags.filter(Boolean);

  const resp = await ghFetch(
    issueApiUrl(gh, located.number),
    gh.token,
    { method: "PATCH", body: JSON.stringify(updatePayload), headers: { "Content-Type": "application/json" } }
  );

  if (!resp.ok) {
    const errBody = await resp.json().catch(() => ({})) as { message?: string };
    res.status(resp.status).json({ error: errBody.message || `GitHub API error ${resp.status}` });
    return;
  }

  const issue = (await resp.json()) as { number: number; html_url: string };
  await saveItemLink(projectId, itemId, issue);

  res.json({ ok: true, issueNumber: issue.number, issueUrl: issue.html_url });
}));

// GET /api/projects/:id/github/repo-info — validate and get repo metadata
router.get("/repo-info", async (req: AuthRequest, res) => {
  const { owner, repo } = req.query as { owner?: string; repo?: string };
  if (!owner || !repo) { res.status(400).json({ error: "owner and repo are required" }); return; }

  const token = await requireGithubToken(res, req.user!.userId);
  if (!token) return;

  try {
    const resp = await ghFetch(
      `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`,
      token
    );
    if (!resp.ok) { res.status(resp.status).json({ error: `Repo not found: ${owner}/${repo}` }); return; }
    const data = await resp.json() as { full_name: string; description: string | null; private: boolean; open_issues_count: number };
    res.json({ name: data.full_name, description: data.description, private: data.private, openIssues: data.open_issues_count });
  } catch (err) {
    logError("repo_info_error", err);
    res.status(500).json({ error: "Failed to fetch repo info" });
  }
});

export { router as githubRouter };