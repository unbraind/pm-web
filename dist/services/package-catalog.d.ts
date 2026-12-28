/**
 * The set of capabilities a pm package can declare, mirrored verbatim from
 * each package's `manifest.json` `capabilities` array. The union is kept
 * open-ended as a string array (not a closed enum) because the pm extension
 * contract may add new capability kinds upstream; pinning a closed list here
 * would reject a future package that uses a capability we have not enumerated.
 */
export type PackageCapability = string;
/**
 * Catalog grouping: product extensions, authoring reference templates,
 * and independent native packages.
 *
 * - `"extension"` — a product extension a user installs for its functionality
 *   (e.g. pm-graph, pm-jira). This is the default and the only category the
 *   catalog originally carried.
 * - `"template"` — a reference/scaffold extension that a user installs to
 *   learn the extension API. It registers real commands (it ships
 *   `manifest.json` + `dist/` and calls `registerCommand`), so installing it
 *   is a genuine operation, but its purpose is to be read and copied — it is
 *   the reference implementation covering every capability type. The UI
 *   badges template entries so a user can tell a learning scaffold from a
 *   product extension.
 */
export type PackageCategory = "extension" | "template" | "native";
/**
 * Whether a catalogued package can actually be installed right now.
 *
 * - `"published"` — the package is on npm and `pm install npm:<name>` works.
 *   This is the default and the state every product extension is in.
 * - `"bundled"` — ships with the pinned CLI and installs by alias without npm.
 * - `"unreleased"` — the package exists in the fleet and is developed in the
 *   open, but is deliberately not published to npm yet, so no install spec can
 *   resolve. It is listed rather than hidden because silently omitting it
 *   would make the catalog look complete while a user reading the fleet on
 *   GitHub can plainly see a package the UI never mentions. The UI must render
 *   these as not-yet-installable and must not offer an install action.
 *
 * A catalogued package must be in exactly one of these states, and the state
 * is asserted against the npm registry metadata in `test/catalog.test.ts` —
 * declaring `"published"` for a package that is not on npm is a failing test,
 * not a broken install button.
 */
export type PackageAvailability = "published" | "unreleased" | "bundled";
/**
 * Honest gating metadata so the UI can tell a user what they must configure
 * before a package is useful. Both fields are OPTIONAL — most packages work
 * with no external setup.
 *
 * - `requiresService`: a backing service the package talks to (e.g. Neo4j for
 *   pm-graph's sync). When set, the UI explains that the package's
 *   service-dependent features will not work until the service is reachable.
 *   `optional: true` means the package is still useful without the service
 *   (e.g. pm-graph's offline export/analyze work without Neo4j).
 *
 * - `requiresCredentials`: human-supplied secrets the package needs for its
 *   network-mutating commands (e.g. JIRA_API_TOKEN, LINEAR_API_KEY,
 *   PM_SLACK_WEBHOOK, GITHUB_TOKEN). Each entry names the env var(s) and a
 *   short human description. The UI must not pretend these are one-click; it
 *   surfaces the variables the user must set.
 */
export interface ServiceRequirement {
    /** Display name of the backing service, e.g. "Neo4j". */
    name: string;
    /** True when the package is useful without the service (best-effort). */
    optional?: boolean;
}
/**
 * Credentials a package reads from the environment. The page shows the variables by name only and never asks for
 * their values; an optional requirement leaves the package partly usable without them.
 */
export interface CredentialRequirement {
    /** Display label for what the credentials unlock, e.g. "Jira sync". */
    label: string;
    /** Environment variable(s) the package reads for the credentials. */
    envVars: string[];
    /**
     * True when the package is partially usable without the credentials (e.g.
     * `--dry-run` paths, unauthenticated reads). When false, the package is
     * inert until the credentials are configured.
     */
    optional?: boolean;
}
/**
 * One package of the catalog as it is known before any project installs it. The fields that depend on a project are
 * added by the route, not kept here.
 */
export interface PackageCatalogEntry {
    /** Runtime manifest identity when it differs from the install alias. */
    readonly extensionName?: string;
    /** Canonical public fleet identity, e.g. `pm-graph` or `pm-rust`. */
    readonly name: string;
    /** The install spec passed to `pm install`; null for native packages. */
    readonly npmSpec: string | null;
    /** npm identity, absent for native packages and bundled-only aliases. */
    readonly npmName: string | null;
    /** Documented CLI command paths, including their executable. */
    readonly commands: readonly string[];
    /** Why project installation is unavailable, when applicable. */
    readonly unavailableReason?: string;
    /** Human-friendly title, e.g. `Graph`. */
    readonly title: string;
    /** One-line description from package metadata or explicitly curated catalog copy. */
    readonly description: string;
    /** Capabilities declared in the package manifest. */
    readonly capabilities: readonly PackageCapability[];
    /**
     * Whether this is a user-facing product extension (`"extension"`) or an
     * authoring reference template (`"template"`). The UI badges template
     * entries so a user can distinguish a learning scaffold from a product
     * extension. See {@link PackageCategory}.
     */
    readonly category: PackageCategory;
    /**
     * Whether the package is installable today. Defaults to `"published"` when
     * absent, because every entry was installable before unreleased packages
     * were representable. See {@link PackageAvailability}.
     */
    readonly availability?: PackageAvailability;
    /** Public links; npm is present only when the registry serves the package. */
    readonly links?: Readonly<Record<"docs" | "repository" | "report", string> & {
        npm?: string;
    }>;
    /** Backing service the package needs (optional). */
    readonly requiresService?: ServiceRequirement;
    /** Credentials the user must configure (optional). */
    readonly requiresCredentials?: readonly CredentialRequirement[];
}
/**
 * The catalog. Order is the display order in the UI. The list is exhaustive
 * over every published pm package except `pm-web` itself (it is the host and
 * cannot install itself). The {@link PackageCategory} field on each entry
 * distinguishes user-facing product extensions from authoring reference
 * templates; the two starter packages sort last so product extensions appear
 * first.
 */
export declare const PACKAGE_CATALOG: readonly PackageCatalogEntry[];
/**
 * Look up a catalog entry by package name. Returns the entry or `undefined`
 * when the name is not in the catalog. This is the security-critical gate:
 * route handlers MUST call this and reject with 400 on a miss BEFORE passing
 * the name to any pm command, so a user-supplied string can never be
 * interpolated into an install target.
 */
export declare function findCatalogEntry(name: string): PackageCatalogEntry | undefined;
/**
 * Resolve a package name to its verified install spec
 * (`npm:<name>` or a bundled alias), or `null` when the name is not in the catalog. Route
 * handlers use this to obtain the spawn argument without ever building an
 * install target from a raw user string.
 */
export declare function resolveNpmSpec(name: string): string | null;
/** The immutable list of catalog package names, in display order. */
export declare function catalogNames(): readonly string[];
