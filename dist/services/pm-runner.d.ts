import { PmClient, PmCliError, isPmCliExpectedError, EXIT_CODE, type GetItemAtResult, type PmCompleteListResult, type ExtensionDescribeResult, type AgentSessionContext } from "@unbrained/pm-cli/sdk";
export { PmCliError, isPmCliExpectedError, EXIT_CODE, type GetItemAtResult };
/**
 * Async semaphore bounding concurrent work to a fixed `limit`.
 *
 * Used to cap how many pm commands run at once: callers {@link Semaphore.acquire}
 * before work and invoke the returned release function after, so at most `limit`
 * critical sections execute concurrently.
 */
export declare class Semaphore {
    private active;
    private readonly waiting;
    private readonly limit;
    constructor(limit: number);
    /**
     * Reserve a slot, waiting when the limit is reached, and return a release fn.
     *
     * When fewer than `limit` slots are active, this increments the count
     * immediately; otherwise it awaits until a prior release wakes this caller.
     * The returned function releases exactly once (subsequent calls are no-ops):
     * if a waiter exists it is resumed, otherwise the active count is decremented.
     *
     * @returns A function that releases the acquired slot.
     */
    acquire(): Promise<() => void>;
}
/** Maximum storage-metadata wait before a lookup refuses and releases any admission ticket. */
export declare const STORAGE_DISCOVERY_TIMEOUT_MS = 5000;
/** A fixed, typed refusal that retains no filesystem path or provider message. */
export declare class StorageDiscoveryTimeoutError extends Error {
    /** Safe refusal category for admission handling and diagnostics. */
    readonly reason = "storage_discovery_timeout";
    /** Machine-readable code for callers that classify storage failures. */
    readonly code = "storage_discovery_timeout";
    /** Identify the bounded discovery failure independently of command execution timeouts. */
    constructor();
}
/**
 * Resolve the filesystem root under which every project workspace lives.
 *
 * Reads `PROJECTS_ROOT`, defaulting to `/app/projects` (the in-container
 * location). Each project is stored at `<root>/<userId>/<slug>`.
 *
 * @returns The projects root directory.
 */
export declare function projectsRoot(): string;
/**
 * Resolve the on-disk directory for one project workspace.
 *
 * @param userId - The owning user's id.
 * @param slug - The project slug.
 * @returns `<projectsRoot>/<userId>/<slug>`.
 */
export declare function getProjectDir(userId: string, slug: string): string;
/**
 * Resolve a project id to its on-disk directory, or `null` when the project row
 * is genuinely absent.
 *
 * Shared by both out-of-band change detectors (the mutation-event subscription
 * and the filesystem safety-net sweep), which each cache the result per active
 * SSE session. It lives here because this module already owns the
 * project-id → path mapping via {@link getProjectDir}.
 *
 * Database errors are deliberately **not** swallowed: a transient `pool.query`
 * failure must reach the caller's per-project error handling so the lookup is
 * retried. Returning `null` on failure would let a caller cache "no such
 * project" for the whole session and permanently stop watching it. `null`
 * therefore means "the row is absent", which is safe to cache.
 */
export declare function resolveProjectDir(projectId: string): Promise<string | null>;
/** Run the public ranked search SDK in a process rooted at the pinned workspace, outside the server SDK gate. */
export declare function searchPinnedProject(storage: PinnedProjectStorage, query: string, options: NonNullable<Parameters<PmClient['search']>[1]>): ReturnType<PmClient['search']>;
/** These report commands have no equivalent public read result in the pinned SDK. */
export declare function runPinnedProjectReport(storage: PinnedProjectStorage, report: "comments-audit" | "dedupe-audit"): Promise<unknown>;
/** Exact filesystem object identity; decimal strings preserve 64-bit inode values in serializable pins. */
interface StorageEntryStamp {
    readonly device: string;
    readonly inode: string;
    readonly symlink: boolean;
    readonly directory: boolean;
}
/** A directory entry anchored below its captured physical parent, never a later logical mutation path. */
interface CapturedProjectEntry {
    readonly logicalParent: string;
    readonly parent: string;
    readonly leaf: string;
    readonly parentStamp: StorageEntryStamp | null | undefined;
    readonly leafStamp: StorageEntryStamp | null | undefined;
}
/** Refuse a changed or unprovable storage binding before touching project data. */
export declare class ProjectStorageChangedError extends Error {
    /** Report only a fixed refusal, without retaining paths or provider diagnostics. */
    constructor();
}
/** Physical workspace and tracker captured before a queued operation may wait. */
export interface PinnedProjectStorage {
    /** Workspace directory after resolving aliases, including a missing leaf under an existing ancestor. */
    readonly workspace: string;
    /** Tracker directory after resolving a tracker symlink independently of the workspace alias. */
    readonly tracker: string;
    /** Identity of the resolved workspace object, independent of the project entry. */
    readonly workspaceStamp: StorageEntryStamp | null | undefined;
    /** Identity of the resolved tracker object, independent of its path or any aliases. */
    readonly trackerStamp: StorageEntryStamp | null | undefined;
    /** Physical parent and lstat identity of the project entry selected before queue admission. */
    readonly entry: CapturedProjectEntry;
}
/**
 * Capture the storage a queued operation must keep using.
 *
 * Both identities are resolved once. A later symlink retarget must not move
 * work that already joined this pin's queue onto the new target.
 *
 * @param workspace - Logical or relative project directory.
 * @returns The physical workspace and tracker selected at this instant.
 */
export declare function pinProjectStorage(workspace: string): Promise<PinnedProjectStorage>;
/**
 * Run async work for one workspace after all prior work there finishes.
 *
 * Chains `work` onto the workspace's tail promise so calls against the SAME
 * workspace run one at a time, while also acquiring a global command slot so
 * calls across independent workspaces overlap only up to the concurrency limit.
 * The pin passed to `work` is the storage captured at admission. Callers must
 * use that pin rather than resolving the logical path again after waiting.
 * Returns whatever `work` resolves to, and prunes the workspace's tail once the
 * chain settles.
 *
 * @param workspace - Logical project directory whose current physical tracker selects the queue.
 * @param work - Operation that must execute against the admitted pin.
 * @param onStoragePinned - Optional acknowledgement after storage resolution and queue admission.
 * @returns The operation result.
 */
export declare function runSerialized<T>(workspace: string, work: (storage: PinnedProjectStorage) => Promise<T>, onStoragePinned?: () => void): Promise<T>;
/**
 * Serialize against storage that was already captured by an access check.
 *
 * Re-resolving the logical path here would let a symlink retarget move the
 * operation onto another queue while the access check still names the old one.
 *
 * @param storage - Workspace and tracker identities selected before waiting.
 * @param work - Operation pinned to those identities.
 * @returns The operation result.
 */
export declare function runOnPinnedStorage<T>(storage: PinnedProjectStorage, work: (storage: PinnedProjectStorage) => Promise<T>): Promise<T>;
/**
 * Create and initialize a project workspace on disk.
 *
 * Makes the project directory, explicitly initializes its own tracker serialized against the
 * workspace, configures local Ollama search, and ensures the graph extension is
 * installed. Throws when `pm init` fails.
 *
 * @param userId - The owning user's id.
 * @param slug - The project slug.
 * @param prefix - The pm item-id prefix for the workspace.
 * @param onCreatedStorage - Receives verified cleanup authority for a directory created by this call.
 * @returns The storage used for initialization and both follow-ups.
 */
export declare function initProject(userId: string, slug: string, prefix: string, onCreatedStorage?: (storage: PinnedProjectStorage) => void): Promise<PinnedProjectStorage>;
/**
 * Write local Ollama search settings into a project's `settings.json`.
 *
 * A no-op when settings do not exist. Applies only the Ollama/LanceDB delta to
 * an SDK read snapshot; the SDK preserves opaque keys, serializes concurrent
 * writes and appends verified workspace history under its workspace lock.
 *
 * @param projectDir - The admitted storage or a workspace to pin for a standalone settings update.
 */
export declare function configureLocalOllamaSearch(projectDir: string | PinnedProjectStorage): Promise<void>;
/**
 * Report whether a project workspace is already initialized on disk.
 *
 * Uses the SDK preflight against this project's explicit tracker root. Missing,
 * non-directory and unreadable roots return false without exposing their paths.
 *
 * @param userId - The owning user's id.
 * @param slug - The project slug.
 * @returns True when the SDK admits the workspace as initialized and readable.
 */
export declare function projectExists(userId: string, slug: string): Promise<boolean>;
/**
 * Options for {@link runPm}: the pm arguments to run, the project owner/slug
 * that locate the workspace, optional stdin, a JSON-output request, and an
 * optional per-call timeout.
 */
export interface PmRunOptions {
    args: string[];
    userId: string;
    slug: string;
    input?: string;
    jsonOutput?: boolean;
    timeoutMs?: number;
    /** Acknowledge resolved storage and queue admission without replacing any operation. */
    onStoragePinned?: () => void;
    /** Session declaration serialized for commands that fall back to the CLI. */
    agentSession?: AgentSessionContext;
    /** Require the runtime winner for this command, and for every path its positional args extend it to, to be the catalog package. */
    commandOwner?: {
        command: string;
        name: string;
        args?: readonly string[];
    };
}
/** Transport-neutral result shared by in-process SDK and child-process calls. */
export interface PmRunResult {
    /** Request boundary used to read committed identities, never inferred from the latest item version. */
    mutationSince?: string;
    /** Exact invocation correlation recorded on immutable committed history entries. */
    mutationEpisodeId?: string;
    stdout: string;
    stderr: string;
    ok: boolean;
    parsed?: unknown;
    /** pm CLI exit code from either the SDK dispatcher or spawned CLI fallback. */
    exitCode?: number;
    /** Ownership could not be established or belonged to another package; no command ran. */
    ownershipRefused?: boolean;
}
/** Stable pm-web checks that supplement the pm CLI SDK complete-list certificate. */
export declare const PM_WEB_COMPLETE_LIST_RECEIPT_FINDINGS: readonly ["budget_disclosure_present"];
/** A stable reason pm-web refused an otherwise SDK-certified complete list. */
export type PmWebCompleteListReceiptFinding = (typeof PM_WEB_COMPLETE_LIST_RECEIPT_FINDINGS)[number];
/** Fail-closed error carrying every supplemental complete-read receipt defect. */
export declare class PmWebCompleteListReceiptError extends Error {
    /** Stable findings suitable for route diagnostics and regression assertions. */
    readonly findings: readonly PmWebCompleteListReceiptFinding[];
    /** Build an immutable receipt error from independently detected defects. */
    constructor(findings: readonly PmWebCompleteListReceiptFinding[]);
}
/** Result of a fail-closed whole-workspace read through the public pm SDK. */
export type PmCompleteListRunResult = {
    readonly ok: true;
    readonly result: PmCompleteListResult;
} | {
    readonly ok: false;
    readonly stderr: string;
    readonly exitCode?: number;
};
/** Installation and activation state returned by the pm-graph provisioner. */
export interface EnsureGraphExtensionResult {
    ok: boolean;
    installed: boolean;
    active: boolean;
    error?: string;
}
/**
 * The per-extension state shape emitted by `pm extension --json`. Only the
 * fields consumers read are typed; the command emits far more (triage, policy,
 * diagnostics) which is deliberately dropped.
 */
export interface ExtensionState {
    name: string;
    version?: string;
    active?: boolean;
    enabled?: boolean;
    runtime_active?: boolean;
    activation_status?: string;
    managed?: boolean;
    source?: {
        kind?: string;
        input?: string;
    };
}
/**
 * Outcome of reading per-project extension state.
 *
 * `ok` distinguishes "the command ran and this is the state" from "the command
 * failed, so we know nothing" — a distinction both previous copies of this
 * parser collapsed, reporting a failed `pm extension --json` identically to a
 * project with nothing installed.
 */
export interface ExtensionStatesResult {
    ok: boolean;
    states: Map<string, ExtensionState>;
    error?: string;
}
/**
 * Read the per-project extension state from `pm extension --json`, returning a
 * map keyed by extension name. Used both by {@link ensureGraphExtension} and
 * the extensions routes' catalog join.
 */
export declare function readProjectExtensionStates(projectDir: string): Promise<ExtensionStatesResult>;
/**
 * Timeout for package installs, which resolve and download from the npm
 * registry rather than only touching local state.
 *
 * The 30s default is sized for local commands and leaves too thin a margin
 * here. Measured on this host: a warm-cache install is ~2s, and a cold-cache
 * install of the heaviest catalog package (pm-graph, which pulls
 * `neo4j-driver`) is ~10s. That is only a 3x margin on a fast connection,
 * before accounting for a container sharing bandwidth or a slow registry —
 * and the failure mode is a project create or package install that dies
 * mid-download. A hung install still terminates, just later.
 */
export declare const INSTALL_COMMAND_TIMEOUT_MS = 180000;
/** @internal Pause after real inventory so regressions can retarget a tracker before installation. */
export declare function setGraphProvisionInventoryHookForTest(hook: (() => Promise<void>) | undefined): void;
/**
 * Ensure the pm-graph package is installed and active for a project.
 *
 * This used to install a *vendored* copy of pm-graph from
 * `extensions/pm-graph/` (a stale fork pinned to pm-cli `^2026.7.5`). The
 * vendored fork is gone; pm-graph is now installed from npm through the same
 * generic catalog path as every other pm package
 * (src/services/package-catalog.ts). The npm spec is resolved from the catalog
 * — never built from a user-supplied string — so the install target is always
 * the verified `npm:pm-graph` constant.
 *
 * Explicit editor provisioning and graph sync call this; GET routes must never do so.
 * Graph sync calls this before `pm pm-graph export`. Project initialization
 * uses the same provisioning routine inside its existing queue reservation.
 */
export declare function ensureGraphExtension(userId: string, slug: string): Promise<EnsureGraphExtensionResult>;
/**
 * Return a cached {@link PmClient} for a workspace pm-root, creating one on
 * first use. The SDK owns extension activation internally; per-workspace
 * serialization of mutating calls is enforced by {@link runPm}'s
 * {@link runSerialized} wrapper (the SDK's own queue is process-wide, not
 * per-workspace). Caching avoids reconstructing the immutable workspace
 * defaults while each call still receives the SDK's current extension
 * snapshot. Author identity is resolved by the SDK's default detection,
 * preserving prior CLI behaviour.
 *
 * @param pmRoot - Logical or physical tracker directory.
 * @returns The cached client for that tracker's current physical identity and workspace.
 */
export declare function getPmClient(pmRoot: string): Promise<PmClient>;
/** Drop a cached client when its workspace is deleted. */
export declare function evictPmClient(pmRoot: string | PinnedProjectStorage): Promise<void>;
/** Read SDK command ownership for the project layer used by isolated maintenance processes. */
export declare function readProjectCommandOwners(projectDir: string): Promise<ExtensionDescribeResult["command_ownership"]>;
/**
 * Apply pm-web's supplemental truthfulness checks to a complete-list candidate.
 *
 * The public SDK certificate owns the shared corpus invariants. pm CLI 2026.8.31
 * closed unbraind/pm-cli#1078, so `certifyCompleteListResult` now rejects absent
 * or contradictory source counters (`source_incomplete`, `source_unchecked`),
 * omission receipts (`omission_receipt_missing`, `omission_receipt_invalid`),
 * universal-output receipts (`read_output_missing`, `read_output_invalid`,
 * `read_output_dimensions_incomplete`), and a truncation disclosure
 * (`budget_compaction`) on its own. pm-web no longer duplicates those checks:
 * duplicating them would leave branches the SDK makes unreachable, which cannot
 * be honestly covered.
 *
 * One gap remains. The SDK rejects an `output_budget_truncation` disclosure but
 * still accepts `output_budget_exceeded`, even though either one means the rows
 * may be short of the whole corpus. The hosted multi-tenant reader must not serve
 * a partial list as complete, so that single check stays here.
 *
 * @param candidate - Unknown result produced by the pm SDK.
 * @returns The SDK-certified full list when every supplemental receipt agrees.
 * @throws {PmWebCompleteListReceiptError} when supplemental proof is absent or contradictory.
 */
export declare function certifyPmWebCompleteList(candidate: unknown): PmCompleteListResult;
/** Reject every inventory warning except the SDK's explicitly harmless legacy format coercion. */
export declare function assertObservationalInventoryWarnings(warnings: readonly string[]): void;
/**
 * Establish the SDK's scan folders without executing extensions; refuse unprovable dynamic schemas.
 * Static contribution inventories with no item types remain compatible with observational reads.
 */
export declare function observationalItemFolders(storage: PinnedProjectStorage): Promise<string[]>;
/** Certify an observational corpus only while the SDK/schema folder inventory remains proven and unchanged. */
export declare function readObservationalCompleteList(storage: PinnedProjectStorage, includeBody?: boolean): Promise<PmCompleteListResult>;
/**
 * Read and certify every item in a project through the public high-level SDK.
 *
 * The SDK's `listAllComplete` operation supplies all lifecycle states, full
 * metadata, strict source reads, and unbounded output. The same per-workspace
 * queue used by {@link runPm} prevents a whole-workspace read from racing a
 * mutation in this process, while independent projects can still overlap.
 *
 * @param userId - The project owner's user id.
 * @param slug - The project slug.
 * @param includeBody - Whether complete rows must include item bodies.
 * @param noExtensions - Disable extension activation for a strictly observational read.
 * @param sourceOrder - Preserve native store ordering under the same workspace lock.
 * @param onStoragePinned - Optional acknowledgement after asynchronous queue admission.
 * @returns A discriminated success result with certified rows, or a failure.
 */
export declare function readCompletePmItems(userId: string, slug: string, includeBody?: boolean, noExtensions?: boolean, sourceOrder?: boolean, onStoragePinned?: () => void): Promise<PmCompleteListRunResult>;
/** Preserve SDK store order for the graph without using light rows as authoritative content. */
export declare function orderCertifiedProjectItems(storage: PinnedProjectStorage, result: PmCompleteListResult): Promise<PmCompleteListResult>;
/**
 * Run a pm command against a project workspace.
 *
 * Resolves the workspace directory and dispatches supported actions in-process
 * through the cached SDK client (no spawn) when there is no stdin input or
 * custom timeout; otherwise spawns the pm binary as a fallback. Both paths run
 * inside {@link runSerialized}, so same-workspace calls never overlap. When
 * `jsonOutput` is set and the command succeeds with stdout, the output is parsed
 * as JSON (a parse failure yields `{ raw: stdout }`). Never throws: errors are
 * returned in the {@link PmRunResult}.
 *
 * @param opts - The command, project, and I/O options.
 * @returns The stdout/stderr, success flag, parsed JSON (when requested), and exit code.
 */
export declare function runPm(opts: PmRunOptions): Promise<PmRunResult>;
/**
 * Choose an unused item id of a project, so that it can be stored before the item exists.
 *
 * @param userId - The owner of the project.
 * @param slug - The slug of the project.
 * @returns The full id, with the prefix of the project.
 * @throws When the settings of the project cannot be read.
 */
export declare function newItemId(userId: string, slug: string): Promise<string>;
/**
 * Reconstruct a single item at a one-based version or ISO timestamp using the
 * pm CLI SDK's mutation-free `getItemAt` projection (the same verified replay
 * kernel that powers `pm get --at` and `pm restore`).
 *
 * Unlike {@link runPm}, this calls the SDK in-process — there is no history
 * write, lock acquisition, or derived-index mutation. It still joins the
 * physical workspace queue to avoid overlapping local mutations.
 *
 * @throws {PmCliError} with `exitCode` {@link EXIT_CODE}.NOT_FOUND when the item
 *   does not exist (or has no history), and {@link EXIT_CODE}.USAGE for an
 *   invalid ref or a version/timestamp outside the available history range.
 */
export declare function runGetItemAt(userId: string, slug: string, itemId: string, ref: string, onStoragePinned?: () => void): Promise<GetItemAtResult>;
/** A command may keep using its original alias target only while the captured objects still exist there. */
export declare function assertPhysicalProjectStorage(storage: PinnedProjectStorage): Promise<void>;
/** Revalidate the captured physical parent, leaf stamps and tracker binding within the discovery deadline. */
export declare function assertProjectStorage(storage: PinnedProjectStorage, directory?: string): Promise<void>;
/**
 * Remove only the admitted project entry after eviction succeeds and its identity is revalidated.
 * Every mutation uses the captured physical parent plus leaf. A leaf symlink is unlinked without
 * recursing into its target. A captured missing entry needs no filesystem mutation.
 *
 * @param storage - Admission-time path and directory identities for the parent, leaf, workspace and tracker.
 */
export declare function deleteProjectDir(storage: PinnedProjectStorage): Promise<void>;
