import type { LocalBoard } from "./local-board.ts";
import { type Express } from "express";
import { type HealthProbeDeps } from "./health.ts";
import { createExtensionsRouter } from "./routes/extensions.ts";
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
export declare const LEGAL_PAGES: readonly ["legal-notice", "privacy-policy", "terms", "cookie-settings"];
/** German short-path aliases that 308-redirect to the canonical legal pages. */
export declare const LEGAL_REDIRECTS: Record<string, string>;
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
export declare function resolveLegalPagesDir(env?: NodeJS.ProcessEnv): string;
/**
 * Resolve this package's version from `package.json`, once at boot.
 *
 * Best-effort: returns `"unknown"` if the file is missing or fails to parse so
 * `/healthz` can always report a version string even in a broken checkout.
 * Shared with `server.ts` to avoid duplicating the read-and-parse logic.
 *
 * @returns The package version string, or `"unknown"` on any error.
 */
export declare function readPackageVersion(): string;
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
export declare function createApp(deps?: CreateAppDeps): PmWebApp;
