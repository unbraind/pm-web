import { createHash } from 'node:crypto';
import { existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { runCalendar, runGuide, runTemplatesList, runTemplatesShow, runTestRunsList, readSettings, assertInitializedTracker, discoverExtensions, getContracts, getItemAt, getSettingsPath, locateItem, resolveItemTypeRegistry, PmClient, PmCliError } from '@unbrained/pm-cli/sdk';
import { inspectEvidence } from './evidence-inspection.js';
import { singleFlightMutationPage } from './history-read-gate.js';
import { readPinnedProjectGraph } from './project-graph.js';
import { readDirectoryHistory, readDirectoryHistoryWindow } from './project-history.js';
import { bindProjectCursor, openProjectCursor } from './project-query-cursor.js';
import { pool } from '../db.js';
import { ProjectInventoryPreflightError, ProjectReadError } from './project-read-error.js';
import { PROJECT_READ_POLICIES } from './project-read-policy.js';
export { ProjectReadError } from './project-read-error.js';
import { readProjectAccess } from './project-access.js';
import { assertPhysicalProjectStorage, assertProjectStorage, ProjectStorageChangedError, getProjectDir, observationalItemFolders, readObservationalCompleteList, runPinnedProjectReport, searchPinnedProject, pinProjectStorage, runOnPinnedStorage } from './pm-runner.js';
import { finishedStatuses } from './finished-statuses.js';
/**
 * The SDK shortens an answer to 4,000 tokens by default, which suits the context of an agent. A page would silently miss
 * rows: a list of 200 items ended after about 105. The size of a response is limited by the read policies of the server.
 */
const WHOLE_ANSWER = { outputBudget: 'unbounded' };
/** What a card, a row or a day of the calendar shows. The default projection of the SDK has neither tags nor deadline. */
const LIST_FIELDS = 'id,title,status,type,priority,parent,updated_at,tags,assignee,sprint,release,deadline';
/** Only fixed SDK preflight categories survive the private provider error boundary. */
export class ProjectReadUnavailableError extends Error {
    /** Category kept for the server log, since the provider's own message is dropped. */
    reason;
    /** Retain an allowlisted category without retaining provider messages, paths or recovery arguments. */
    constructor(error) {
        super('Project tracker unavailable');
        this.name = 'ProjectReadUnavailableError';
        const allowed = ['tracker_root_missing', 'tracker_root_unreadable', 'tracker_not_initialized', 'tracker_root_not_directory'];
        this.reason = error instanceof ProjectInventoryPreflightError ? error.code
            : error instanceof PmCliError && error.code && allowed.includes(error.code) ? error.code : 'tracker_preflight_failed';
    }
}
// Cache immutable SDK bindings only, never grants, item results or authorization decisions.
const readers = new Map();
const MAX_READERS = 256;
/** Compare canonical grant snapshots without performing filesystem work after the final SQL check. */
function grantIdentity(access) {
    return JSON.stringify([access.id, access.ownerUserId, access.slug, access.permission]);
}
/** Report storage changes consistently wherever a scoped read detects them. */
async function withStorageConflict(operation) {
    try {
        return await operation();
    }
    catch (error) {
        if (error instanceof ProjectStorageChangedError)
            throw new ProjectReadError(409);
        throw error;
    }
}
/** Confirm the two logical directory bindings after final SQL, without another asynchronous gap. */
function assertRetainedStorage(storage) {
    const logical = join(storage.entry.logicalParent, storage.entry.leaf);
    const tracker = join(logical, '.agents', 'pm');
    try {
        const directories = [[logical, storage.workspaceStamp], [tracker, storage.trackerStamp]];
        if (directories.every(([file, stamp]) => {
            if (!stamp?.directory)
                return false;
            const current = statSync(file, { bigint: true });
            return current.isDirectory() && current.dev.toString() === stamp.device && current.ino.toString() === stamp.inode;
        }) && existsSync(getSettingsPath(tracker)))
            return;
    }
    catch {
        // Missing storage cannot certify the admitted directories.
    }
    throw new ProjectReadError(409);
}
/** Construct only capabilities supported by the pinned directory SDK, with extension activation disabled. */
function directoryReader(storage, key) {
    let reader = readers.get(key);
    if (reader)
        readers.delete(key);
    else {
        const options = { pmRoot: storage.tracker, cwd: storage.workspace, noExtensions: true };
        const client = new PmClient(options);
        reader = Object.freeze({
            scope: key,
            get: (id) => client.get(id),
            resolveItemId: async (id) => {
                const settings = await readSettings(storage.tracker);
                const folders = resolveItemTypeRegistry(settings, null).type_to_folder;
                const item = await locateItem(storage.tracker, id, settings.id_prefix, settings.item_format, folders);
                return item?.id ?? null;
            },
            complete: (includeBody = false) => readObservationalCompleteList(storage, includeBody),
            at: (id, ref) => getItemAt(id, ref, { pmRoot: storage.tracker, cwd: storage.workspace }),
            contracts: (selection) => getContracts({ ...options, ...selection, runtimeOnly: true }),
            schema: async () => {
                const { runtime_schema: runtime } = await getContracts({ ...options, runtimeOnly: true });
                const settings = await readSettings(storage.tracker);
                const { effective } = await discoverExtensions({ pmRoot: storage.tracker, cwd: storage.workspace, settings });
                const base = Array.isArray(runtime?.types) ? runtime.types : [];
                const types = [...new Set([...base, ...effective.flatMap(extension => extension.contributions?.item_types ?? [])])];
                const unavailable = effective.some(extension => extension.capabilities?.includes('schema') && extension.contributions?.item_types === undefined);
                return { runtime, types, finished: finishedStatuses(settings), ...(unavailable ? { extension_types_unavailable: true } : {}) };
            },
            settings: () => readSettings(storage.tracker),
            graph: () => readPinnedProjectGraph(storage),
            // From the start of today, because a date without a time is midnight and would be over all day, and beyond the end
            // of the month, which would leave the next dates empty on its last days.
            calendar: () => runCalendar({ view: 'agenda', from: new Date().toISOString().slice(0, 10), to: '+90d' }, { path: storage.tracker, noExtensions: true, json: true }),
            history: (id, budget) => readDirectoryHistory(storage.tracker, id, false, budget),
            historyWindow: (id, request) => readDirectoryHistoryWindow(storage.tracker, id, request),
            list: async (action, filters, token) => {
                const query = [action, filters];
                const after = openProjectCursor(key, query, token);
                const result = await client.run(action, { options: { ...(filters.full ? {} : { fields: LIST_FIELDS }), ...filters, ...(after ? { after } : {}), ...WHOLE_ANSWER } });
                return bindProjectCursor(key, query, result);
            },
            search: async (query, options, token) => {
                const identity = ['search', query, options];
                const after = openProjectCursor(key, identity, token);
                return bindProjectCursor(key, identity, await searchPinnedProject(storage, query, { ...options, ...(after ? { after } : {}), ...WHOLE_ANSWER }));
            },
            command: (action, options = {}) => {
                const global = { path: storage.tracker, noExtensions: true, json: true };
                switch (action) {
                    case 'guide': return runGuide({ topic: options.topic }, global);
                    case 'templates': return options.name === undefined ? runTemplatesList(global) : runTemplatesShow(options.name, global);
                    case 'test-runs': return runTestRunsList({ status: options.status, limit: options.limit }, global);
                    case 'comments-audit':
                    case 'dedupe-audit': return runPinnedProjectReport(storage, action);
                    case 'upgrade-preview': return client.upgrade(undefined, { dryRun: true, packagesOnly: true, project: true });
                    case 'comments':
                    case 'notes':
                    case 'deps':
                    case 'learnings':
                    case 'test':
                    case 'files':
                    case 'docs':
                        return client.run(action, { options: { id: options.id, ...WHOLE_ANSWER } });
                    case 'context': return client.run(action, { options: { depth: options.depth, ...WHOLE_ANSWER } });
                    case 'activity': return client.run(action, { options: { limit: options.limit, from: options.from, ...WHOLE_ANSWER } });
                    case 'stats':
                    case 'aggregate':
                    case 'health':
                    case 'validate': return client.run(action, { options: WHOLE_ANSWER });
                }
            },
            config: (key) => client.config('project', key === undefined ? 'list' : 'get', key),
            plan: (id) => client.planShow(id, { depth: 'standard' }),
            evidence: (input) => inspectEvidence({ client, root: storage.workspace, workspace: storage.tracker }, input),
            mutationPage: (item, since) => singleFlightMutationPage({ pmRoot: storage.tracker, item, since, limit: 1000, full: true }),
        });
    }
    readers.set(key, reader);
    if (readers.size > MAX_READERS)
        readers.delete(readers.keys().next().value);
    return reader;
}
/**
 * Bind a live authorized project to observational SDK capabilities, then reauthorize before releasing data.
 * The workspace queue is the physical tracker captured with the binding. Recheck after waiting so a revoked,
 * rebound, or retargeted request never starts a storage read. The reader uses that same pin, so a symlink
 * change cannot move it onto the new target while it holds the old queue. The final grant and storage
 * comparison is the read's authorization linearization point; callers must send the result without further
 * asynchronous work. Reader facades expire in finally when the callback settles, including failures.
 * This is not a cross-store snapshot. The optional observer acknowledges initial
 * authorization for deterministic scheduling; it replaces no SDK or grant operation.
 */
export async function readAuthorizedProject(principal, projectId, kind, read, onAuthorized = () => { }, options = {}) {
    const policy = PROJECT_READ_POLICIES[kind];
    const access = await readProjectAccess(pool, principal, projectId, undefined, options.packet);
    if (!access)
        throw new ProjectReadError(404);
    const storage = await pinProjectStorage(getProjectDir(access.ownerUserId, access.slug));
    const grant = grantIdentity(access);
    const key = createHash('sha256').update(JSON.stringify(['sdk-directory/v1', principal.toLowerCase(), grant, storage])).digest('hex');
    onAuthorized();
    /** Revalidate grant and optional consent after a storage wait, before using their result. */
    const authorizeGrant = async () => {
        const admitted = await readProjectAccess(pool, principal, projectId, undefined, options.packet);
        if (!admitted)
            throw new ProjectReadError(404);
        if (grantIdentity(admitted) !== grant)
            throw new ProjectReadError(409);
    };
    /** A cached SDK object never substitutes for current account/share authorization or storage. */
    const authorize = async () => {
        const current = await readProjectAccess(pool, principal, projectId);
        if (!current)
            throw new ProjectReadError(404);
        if (grantIdentity(current) !== grant)
            throw new ProjectReadError(409);
        await withStorageConflict(() => assertProjectStorage(storage, getProjectDir(current.ownerUserId, current.slug)));
        // Metadata resolution can wait on storage; make the final grant query after that wait.
        await authorizeGrant();
    };
    return runOnPinnedStorage(storage, async () => {
        await authorize();
        try {
            await withStorageConflict(async () => {
                await assertPhysicalProjectStorage(storage);
                await assertInitializedTracker(storage.tracker);
                if (policy.preflight === 'inventory')
                    await observationalItemFolders(storage);
            });
        }
        catch (error) {
            if (error instanceof ProjectReadError)
                throw error;
            throw new ProjectReadUnavailableError(error);
        }
        const cached = directoryReader(storage, key);
        let active = true;
        /** Refuse escaped or detached capabilities after their owning callback settles. */
        const invoke = async (operation) => {
            if (!active)
                throw new ProjectReadError(409);
            const result = await withStorageConflict(async () => {
                await assertPhysicalProjectStorage(storage);
                await authorizeGrant();
                if (!active)
                    throw new ProjectReadError(409);
                return operation();
            });
            if (!active)
                throw new ProjectReadError(409);
            return result;
        };
        const scoped = Object.freeze({
            scope: key,
            get: (id) => invoke(() => cached.get(id)),
            resolveItemId: (id) => invoke(() => cached.resolveItemId(id)),
            complete: (includeBody = false) => invoke(() => cached.complete(includeBody)),
            at: (id, ref) => invoke(() => cached.at(id, ref)),
            contracts: (selection) => invoke(() => cached.contracts(selection)),
            schema: () => invoke(() => cached.schema()),
            settings: () => invoke(() => cached.settings()),
            graph: () => invoke(() => cached.graph()),
            calendar: () => invoke(() => cached.calendar()),
            history: (...args) => invoke(() => cached.history(...args)),
            historyWindow: (...args) => invoke(() => cached.historyWindow(...args)),
            list: (...args) => invoke(() => cached.list(...args)),
            search: (...args) => invoke(() => {
                if (policy.gate !== 'isolated-sdk')
                    throw new Error('Ranked search requires its own read policy');
                return cached.search(...args);
            }),
            command: (...args) => invoke(() => cached.command(...args)),
            config: (key) => invoke(() => cached.config(key)),
            plan: (id) => invoke(() => cached.plan(id)),
            evidence: (input) => invoke(() => cached.evidence(input)),
            mutationPage: (item, since) => invoke(() => cached.mutationPage(item, since)),
        });
        let result;
        try {
            result = await read(scoped, access);
        }
        finally {
            active = false;
        }
        await authorize();
        // Restrict the small final metadata fence to retained history, resume and receipt publication.
        if (kind === 'item-history' || kind === 'workspace-history' || kind === 'resume' || kind === 'mutation-receipts')
            assertRetainedStorage(storage);
        return result;
    });
}
//# sourceMappingURL=authorized-project-reads.js.map