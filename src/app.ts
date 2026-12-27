import { DEVELOPER_FILE, readProgram, type Program } from "./program-files.ts";
import { localBoardAccess } from "./local-access.ts";
import type { LocalBoard } from "./local-board.ts";
import { authorizeStoredReplay } from './idempotency-access.ts';
import express, { type Express } from "express";
import cookieParser from "cookie-parser";
import path from "node:path";
import { accessSync, constants, lstatSync, readFileSync, realpathSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createHealthHandler, type HealthProbeDeps } from "./health.ts";
import { authRouter } from "./routes/auth.ts";
import { oidcRouter } from "./routes/oidc.ts";
import { projectsRouter } from "./routes/projects.ts";
import { pmRouter } from "./routes/pm.ts";
import { createExtensionsRouter } from "./routes/extensions.ts";
import { groupsRouter } from "./routes/groups.ts";
import { sharesRouter, sharedWithMeRouter } from "./routes/sharing.ts";
import { githubRouter } from "./routes/github.ts";
import { adminRouter } from "./routes/admin.ts";
import { uiConfigRouter } from "./routes/ui-config.ts";
import { createTierLimiters, resolveTrustProxy } from "./rate-limit.ts";
import { csrfProtection } from "./csrf.ts";
import { requestLogging, logRoutePrefix, unhandledErrorLogging } from "./observability.ts";
import { idempotencyGuard } from "./idempotency.ts";
import { ProjectWork } from "./services/project-work.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, "..", "public");

/**
 * Legal pages served as standalone HTML (not part of the SPA bundle).
 *
 * LOCALIZATION NOTE (i18n): These pages are operator-overlay templates.
 * In production an operator supplies their own versions via PM_WEB_LEGAL_DIR
 * (which must provide all four files). The package templates in public/*.html
 * are English placeholders shown only when no overlay is configured. Localizing
 * the legal pages themselves is an OPERATOR concern, not handled by the SPA
 * i18n module (public/src/i18n.ts): the standalone legal HTML does not load the
 * SPA bundle, so the SPA t()/catalog plumbing cannot reach it. The SPA
 * language selector deliberately does NOT promise translated legal pages (see
 * settings.languageHint), and a German disclaimer string (legal.disclaimer) is
 * provided for any translated legal-adjacent UI. Operators wanting localized
 * legal pages should supply a localized overlay directory.
 */
export const LEGAL_PAGES = [
  "legal-notice",
  "privacy-policy",
  "terms",
  "cookie-settings",
] as const;

/** German short-path aliases that 308-redirect to the canonical legal pages. */
export const LEGAL_REDIRECTS: Record<string, string> = {
  "/impressum": "/legal-notice",
  "/datenschutz": "/privacy-policy",
  "/agb": "/terms",
  "/cookies": "/cookie-settings",
};

/**
 * Resolve the directory that serves the standalone legal-page HTML.
 *
 * With no `PM_WEB_LEGAL_DIR` configured (or a blank value) the bundled
 * `public/` directory is returned, whose placeholder templates are English.
 * When an operator overlay is set it is validated strictly before use: the path
 * must be absolute, must `realpath`-resolve to a real directory, and every one
 * of the {@link LEGAL_PAGES} must exist there as a regular (non-symlink) file
 * whose real path stays inside the overlay root and is readable. Any failure
 * throws with a specific message, so a half-configured overlay never silently
 * falls back to the placeholders.
 *
 * @param env - Environment to read `PM_WEB_LEGAL_DIR` from; defaults to
 *   `process.env` so callers (and tests) can inject a controlled environment.
 * @returns The real, resolved directory path holding the legal HTML files.
 */
export function resolveLegalPagesDir(env: NodeJS.ProcessEnv = process.env): string {
  const configured = env.PM_WEB_LEGAL_DIR?.trim();
  if (!configured) return PUBLIC_DIR;
  if (!path.isAbsolute(configured)) {
    throw new Error("PM_WEB_LEGAL_DIR must be an absolute path.");
  }

  const root = realpathSync(configured);
  if (!statSync(root).isDirectory()) {
    throw new Error("PM_WEB_LEGAL_DIR must resolve to a directory.");
  }
  for (const page of LEGAL_PAGES) {
    const candidate = path.join(root, `${page}.html`);
    try {
      if (lstatSync(candidate).isSymbolicLink()) {
        throw new Error(`PM_WEB_LEGAL_DIR file ${page}.html must not be a symbolic link.`);
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        throw new Error(`PM_WEB_LEGAL_DIR is missing required file ${page}.html.`);
      }
      throw error;
    }
    const resolved = realpathSync(candidate);
    if (!resolved.startsWith(`${root}${path.sep}`) || !statSync(resolved).isFile()) {
      throw new Error(`PM_WEB_LEGAL_DIR file ${page}.html must be a regular file inside the overlay.`);
    }
    accessSync(resolved, constants.R_OK);
  }
  return root;
}

/**
 * Resolve this package's version from `package.json`, once at boot.
 *
 * Best-effort: returns `"unknown"` if the file is missing or fails to parse so
 * `/healthz` can always report a version string even in a broken checkout.
 * Shared with `server.ts` to avoid duplicating the read-and-parse logic.
 *
 * @returns The package version string, or `"unknown"` on any error.
 */
export function readPackageVersion(): string {
  try {
    const pkg = JSON.parse(
      readFileSync(path.resolve(__dirname, "..", "package.json"), "utf8"),
    ) as { version?: string };
    return pkg.version ?? "unknown";
  } catch {
    return "unknown";
  }
}

/**
 * Optional dependencies `createApp` can wire into the application.
 *
 * Wires health probes and the independent maintenance capability reader.
 */
export interface CreateAppDeps {
  /** Independent command-capability reader; package inventory always uses its real runner. */
  readonly readMaintenanceCapabilities?: Parameters<typeof createExtensionsRouter>[0];
  /**
   * Health-probe dependencies for the real `/healthz` handler. When supplied,
   * `createApp` mounts {@link createHealthHandler}, which probes PostgreSQL and
   * the projects volume and answers 200/503 accordingly. When omitted, the
   * route answers 503 `ok:false` (see the comment at the route) so a
   * misconfigured deployment can never report healthy while its dependencies
   * are down — the exact failure this handler was written to close.
   */
  readonly health?: HealthProbeDeps;
  /** Serve one local tracker to the person who started the server, see {@link localBoardAccess}. */
  readonly localBoard?: LocalBoard | null;
  /** Folder with the web page, for a test that serves two versions one after the other. */
  readonly publicDir?: string;
  /** Override the project-work deadline for a controlled embedding. */
  readonly projectWorkTimeoutMs?: number;
}

/** An Express application that owns detached project work until its listener shuts down. */
export interface PmWebApp extends Express {
  /** Stop admitting requests, cancel debounced work, and wait within the app's deadline. */
  settleProjectWork(stopProducer?: () => Promise<void>): Promise<void>;
  /** Give a callback from a runtime producer this application's work owner. */
  withProjectWork<T>(callback: () => T): T;
}

/**
 * Build the Express application with all middleware, static assets, legal
 * page routes, API routes and the SPA fallback — but WITHOUT touching the
 * database or binding a port. Splitting this out from server.ts keeps the
 * HTTP surface unit-testable without a running PostgreSQL instance.
 *
 * @param deps - Optional production wiring. Pass `health` to mount the real
 *   probing `/healthz` handler; omit it for tests that only need the HTTP
 *   surface (the route then answers 503 `ok:false`, never `ok:true`).
 * @returns The configured Express application, not yet listening on a port.
 */
export function createApp(deps?: CreateAppDeps): PmWebApp {
  const projectWork = new ProjectWork(deps?.projectWorkTimeoutMs);
  const app = Object.assign(express(), {
    settleProjectWork: projectWork.settle.bind(projectWork),
    withProjectWork: projectWork.inScope.bind(projectWork),
  });
  const legalPagesDir = resolveLegalPagesDir();

  // Direct launches trust no proxy. Proxied deployments explicitly configure
  // PM_WEB_TRUST_PROXY with their hop count or an address such as loopback;
  // trusting every hop would let callers forge the rate-limit client identity.
  app.set("trust proxy", resolveTrustProxy(process.env));

  // One set of tier limiters for this app instance; each owns an independent
  // in-memory store so the tiers never steal each other's quota. See
  // src/rate-limit.ts for the per-tier limits and the abuse each protects
  // against.
  const limiters = createTierLimiters(process.env);

  // First, so that the secret address of a local board never reaches the request log.
  if (deps?.localBoard) app.use(localBoardAccess(deps.localBoard));
  app.use(requestLogging());
  app.use(projectWork.middleware());
  app.use(express.json({ limit: "1mb" }));
  app.use(cookieParser());

  const publicDir = deps?.publicDir ?? PUBLIC_DIR;
  const production = process.env.NODE_ENV === "production";
  let program = readProgram(publicDir);
  /** Returns the version to load now; during development that is the one of the last build. */
  const currentProgram = (): Program => production ? program : program = readProgram(publicDir);
  app.get("/sw.js", limiters.staticAssets, (_req, res) => {
    const { worker } = currentProgram();
    if (worker === null) { res.status(404).end(); return; }
    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate");
    res.setHeader("Pragma", "no-cache");
    res.setHeader("Expires", "0");
    res.type("js").send(worker);
  });

  /** Sends the page; browsers ask each time, because it decides which version of the application they load. */
  const sendPage = (_req: express.Request, res: express.Response): void => {
    res.setHeader("Cache-Control", "no-cache");
    res.type("html").send(currentProgram().page);
  };
  app.get(["/", "/index.html"], limiters.staticAssets, sendPage);

  // Only the files of this version exist. A file of another one would not fit the page that asks for it.
  app.get("/v/{*file}", (req, res) => {
    const name = req.path.slice("/v/".length);
    const content = program.files.get(name);
    if (content === undefined) { res.setHeader("Cache-Control", "no-store"); res.status(404).end(); return; }
    // A source or a map can change without the program, so its address does not say which one it is.
    const developer = DEVELOPER_FILE.test(name);
    res.setHeader("Cache-Control", developer ? "no-cache" : "public, max-age=31536000, immutable");
    res.type(developer ? "text/plain" : path.extname(name)).send(content);
  });

  app.use(
    express.static(publicDir, {
      maxAge: process.env.NODE_ENV === "production" ? "1h" : 0,
      /** Cache exact-commit assets immutably while revalidating the version pointer. */
      setHeaders(res, file) {
        if (/[\\/]brand[\\/][a-f0-9]{40}[\\/]/.test(file)) res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
        else if (/[\\/]brand[\\/][^\\/]+$/.test(file)) res.setHeader("Cache-Control", "no-cache");
      },
    })
  );

  // Security headers
  app.use((_req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "SAMEORIGIN");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    next();
  });

  // Health check — includes the running pm-web version so `pm web status` can
  // report it. Version is resolved once at boot from package.json (best-effort).
  const PM_WEB_VERSION = readPackageVersion();
  if (deps?.health) {
    // Production wiring: probe PostgreSQL and the projects volume before
    // answering. `server.ts` always supplies these dependencies, so the
    // deployed service reports healthy only when its hard dependencies are
    // actually reachable.
    app.get("/healthz", createHealthHandler(deps.health));
  } else {
    // No health-probe dependencies were supplied, so this route cannot probe
    // PostgreSQL or the projects volume. Answering `ok:true` here would
    // reproduce the original bug this handler exists to close: pm-web has
    // previously served frozen data for two days while `/healthz` reported
    // healthy. A route that cannot probe must not claim `ok:true`, so the
    // unconfigured default answers 503 with the version only. Production
    // (`server.ts`) always supplies the real dependencies; this branch is
    // reached only by tests that exercise the HTTP surface without a database
    // and by misconfigured deployments, which must fail loud rather than lie.
    app.get("/healthz", (_req, res) =>
      res.status(503).json({ ok: false, version: PM_WEB_VERSION }),
    );
  }

  const legalPages = new Set<string>(LEGAL_PAGES);

  Object.entries(LEGAL_REDIRECTS).forEach(([from, to]) => {
    app.get(from, (_req, res) => {
      res.redirect(308, to);
    });
  });

  app.get(["/legal-notice", "/privacy-policy", "/terms", "/cookie-settings"], limiters.staticAssets, (req, res) => {
    // Non-strict routing also matches trailing-slash variants (/terms/), so
    // normalize before the whitelist lookup instead of 404ing on them.
    const page = req.path.replace(/\/+$/, "").slice(1);
    if (!legalPages.has(page)) {
      res.status(404).end();
      return;
    }
    res.setHeader("Cache-Control", "no-store");
    res.sendFile(`${page}.html`, { root: legalPagesDir });
  });

  // CSRF guard: issued after cookie-parser (it reads/sets the csrf cookie) and
  // before the API routers so every cookie-authenticated state-changing route
  // is guarded. See src/csrf.ts.
  app.use(csrfProtection());

  // API routes. Each mount sits behind the tier that matches its abuse profile:
  //   - /api/auth  → auth tier (tightest): credential brute-force / account abuse.
  //   - /api/admin → admin tier (tight): privileged operations, rare in normal use.
  //   - every other /api mount → read tier (GET/HEAD/OPTIONS) + write tier
  //     (POST/PATCH/PUT/DELETE), split by method via the limiters' `skip`
  //     predicates so reads and writes carry separate per-minute budgets.
  // Real-time collaborative editing generates many requests per user, but a
  // single human stays well under 300 writes/min and 600 reads/min; the limits
  // stop scripted floods without throttling normal collaboration.
  // A limiter counts every request that traverses it, so it must be mounted at
  // exactly one point per path. Repeating it on a prefix and again on a nested
  // mount charged one request twice and silently halved the published budget:
  // /api/auth fell through oidcRouter into authRouter, and every
  // /api/projects/... request matched the /api/projects prefix before its own
  // nested mount. Each shared prefix therefore carries its limiters once, and
  // the routers mount behind them.
  // Charge every attempt (including replays) before touching the idempotency store.
  const keyedWrites = idempotencyGuard(authorizeStoredReplay);
  app.use("/api/auth", limiters.auth, keyedWrites);
  app.use("/api/auth", logRoutePrefix("/api/auth"), oidcRouter);
  app.use("/api/auth", logRoutePrefix("/api/auth"), authRouter);
  app.use("/api/projects", limiters.read, limiters.write, keyedWrites);
  app.use("/api/projects", logRoutePrefix("/api/projects"), projectsRouter);
  app.use("/api/projects/:projectId/pm", logRoutePrefix("/api/projects/:projectId/pm"), pmRouter);
  app.use("/api/projects/:projectId/extensions", logRoutePrefix("/api/projects/:projectId/extensions"), createExtensionsRouter(deps?.readMaintenanceCapabilities));
  app.use("/api/projects/:id/shares", logRoutePrefix("/api/projects/:id/shares"), sharesRouter);
  app.use("/api/projects/:id/github", logRoutePrefix("/api/projects/:id/github"), githubRouter);
  app.use("/api/groups", limiters.read, limiters.write, keyedWrites, logRoutePrefix("/api/groups"), groupsRouter);
  app.use("/api/shared", limiters.read, limiters.write, keyedWrites, logRoutePrefix("/api/shared"), sharedWithMeRouter);
  app.use("/api/admin", limiters.admin, keyedWrites, logRoutePrefix("/api/admin"), adminRouter);

  // Unauthenticated UI configuration for the storage notice (and any future
  // client-side switches). Mounted on the static-asset tier because every
  // page — SPA and standalone legal pages — fetches it once per load. The
  // route carries no private data: it answers one boolean. See
  // src/routes/ui-config.ts for the operator-facing PM_WEB_STORAGE_NOTICE
  // setting it exposes.
  app.use("/api/ui-config", limiters.staticAssets, logRoutePrefix("/api/ui-config"), uiConfigRouter);

  // Unknown API routes get a JSON 404 instead of falling through to the SPA
  // shell, which would hand HTML to API clients expecting JSON.
  app.all("/api/{*splat}", (_req, res) => {
    res.status(404).json({ error: "Not found" });
  });

  // SPA fallback — serve index.html for all non-API routes
  app.get("/{*splat}", limiters.staticAssets, (_req, res) => {
    // With a root, Express checks only the file name for dot folders. pm installs packages below .agents, so an
    // absolute path there would be refused with 404.
    sendPage(_req, res);
  });

  app.use(unhandledErrorLogging);
  return app;
}
