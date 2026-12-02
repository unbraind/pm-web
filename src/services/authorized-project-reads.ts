import { createHash } from 'node:crypto';
import { existsSync, lstatSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { directoryHistoryEntries, directoryTimeline, directoryTimelineWindow, isWorkspaceTimeline, readDirectoryHistory, type HistoryReadBudget, type ProjectHistoryReader, type TimelineWindow } from './project-history.ts';
import { assertInitializedTracker, listMutationEvents, type HistoryEntry, type MutationEventPage, getContracts, getItemAt, getSettingsPath, PmClient, PmCliError, type ContractsResult, type GetItemAtResult, type GetResult, type PmCompleteListResult } from '@unbrained/pm-cli/sdk';
import { pool } from '../db.ts';
import { readPacketProjectAccess, readProjectAccess, type ProjectAccess } from './project-access.ts';
import { assertPhysicalProjectStorage, assertProjectStorage, ProjectStorageChangedError, getProjectDir, observationalItemFolders, readObservationalCompleteList, pinProjectStorage, runOnPinnedStorage, type PinnedProjectStorage } from './pm-runner.ts';

/** Narrow SDK read capabilities; neither arbitrary dispatch nor caller-supplied roots cross this boundary. */
export interface ProjectItemReader extends ProjectHistoryReader {
  entries(item: string): Promise<HistoryEntry[]>;
  timeline(id: string): Promise<HistoryEntry[]>;
  timelineWindow(id: string, limit: number, before?: number): Promise<TimelineWindow>;
  mutationPage(item: string, since?: string): Promise<MutationEventPage>;
  get(id: string): Promise<GetResult>;
  complete(includeBody?: boolean): Promise<PmCompleteListResult>;
  at(id: string, ref: string): Promise<GetItemAtResult>;
  contracts(): Promise<ContractsResult>;
}

/** Safe access refusals contain no backend address or principal identity. */
export class ProjectReadError extends Error {
  readonly status: 404 | 409;
  /** Bind the transport status to a fixed public message. */
  constructor(status: 404 | 409) {
    super(status === 404 ? 'Project not found' : 'Project access changed; retry the read.');
    this.name = 'ProjectReadError';
    this.status = status;
  }
}

/** Only fixed SDK preflight categories survive the private provider error boundary. */
export class ProjectReadUnavailableError extends Error {
  readonly reason: string;
  /** Retain an allowlisted category without retaining provider messages, paths or recovery arguments. */
  constructor(error: unknown) {
    super('Project tracker unavailable');
    this.name = 'ProjectReadUnavailableError';
    const allowed = ['tracker_root_missing', 'tracker_root_unreadable', 'tracker_not_initialized', 'tracker_root_not_directory'];
    this.reason = error instanceof PmCliError && error.code && allowed.includes(error.code) ? error.code : 'tracker_preflight_failed';
  }
}

// Cache immutable SDK bindings only, never grants, item results or authorization decisions.
const readers = new Map<string, ProjectItemReader>();
const MAX_READERS = 256;

type GrantBinding = Pick<ProjectAccess, 'id' | 'ownerUserId' | 'slug'> & { permission: string };
type ReadAdmission = { packet?: { id: string; revision: string }; initiatingGrant?: GrantBinding };

/** Compare canonical grant snapshots without performing filesystem work after the final SQL check. */
function grantIdentity(access: GrantBinding): string {
  return JSON.stringify([access.id, access.ownerUserId, access.slug, access.permission]);
}

/** Report storage changes consistently wherever a scoped read detects them. */
async function withStorageConflict<T>(operation: () => Promise<T>): Promise<T> {
  try { return await operation(); }
  catch (error) {
    if (error instanceof ProjectStorageChangedError) throw new ProjectReadError(409);
    throw error;
  }
}

/**
 * Check the workspace and tracker paths and inodes immediately after the final grant query.
 * Asynchronous discovery handles preflight. This final check keeps admission in one turn.
 */
function assertAdmissionStorage(storage: PinnedProjectStorage): void {
  const { entry, workspace, workspaceStamp, tracker, trackerStamp } = storage;
  const logicalWorkspace = path.join(entry.logicalParent, entry.leaf);
  const directories = [[workspace, workspaceStamp], [tracker, trackerStamp]] as const;
  try {
    if (realpathSync(logicalWorkspace) === workspace
      && realpathSync(path.join(logicalWorkspace, '.agents', 'pm')) === tracker
      && directories.every(([directory, stamp]) => {
        if (!stamp) return false;
        const actual = lstatSync(directory, { bigint: true });
        return actual.dev.toString() === stamp.device && actual.ino.toString() === stamp.inode
          && actual.isSymbolicLink() === stamp.symlink && actual.isDirectory() === stamp.directory;
      }) && existsSync(getSettingsPath(tracker))) return;
  } catch {
    // An unresolvable or replaced binding cannot admit a result.
  }
  throw new ProjectReadError(409);
}

/** Construct only capabilities supported by the pinned directory SDK, with extension activation disabled. */
function directoryReader(storage: PinnedProjectStorage, key: string): ProjectItemReader {
  let reader = readers.get(key);
  if (reader) readers.delete(key);
  else {
    const options = { pmRoot: storage.tracker, cwd: storage.workspace, noExtensions: true };
    const client = new PmClient(options);
    reader = Object.freeze({
      historyScope: createHash('sha256').update(key).digest('hex'),
      entries: (item: string) => directoryHistoryEntries(storage.tracker, item),
      readEntries: (item: string, budget: HistoryReadBudget) => readDirectoryHistory(storage.tracker, item, budget),
      timeline: (id: string) => directoryTimeline(storage.tracker, id),
      timelineWindow: (id: string, limit: number, before?: number) => directoryTimelineWindow(storage.tracker, id, limit, before),
      mutationPage: (item: string, since?: string) => listMutationEvents({ pmRoot: storage.tracker, item, since, limit: 1000, full: true }),
      get: (id: string) => client.get(id),
      complete: (includeBody = false) => readObservationalCompleteList(storage, includeBody),
      at: (id: string, ref: string) => getItemAt(id, ref, { pmRoot: storage.tracker, cwd: storage.workspace }),
      contracts: () => getContracts({ ...options, runtimeOnly: true }),
    });
  }
  readers.set(key, reader);
  if (readers.size > MAX_READERS) readers.delete(readers.keys().next().value!);
  return reader;
}

type SelectedHistory = Pick<ProjectItemReader, 'historyScope' | 'entries' | 'readEntries' | 'mutationPage'>;

/** Read exact selected streams without enumerating schema folders or activating extension code. */
export function readAuthorizedHistory<T>(principal: string, projectId: string, read: (reader: SelectedHistory) => Promise<T>, packet?: { id: string; revision: string }): Promise<T> {
  return withAuthorizedReader(principal, projectId, reader => read(Object.freeze({
    historyScope: reader.historyScope, entries: reader.entries, readEntries: reader.readEntries, mutationPage: reader.mutationPage,
  })), () => {}, false, { packet });
}

/** Read mutation receipts only under the effective edit grant that initiated the mutation. */
export function readAuthorizedMutationReceipts<T>(principal: string, initiatingGrant: GrantBinding, read: (reader: Pick<ProjectItemReader, 'mutationPage'>) => Promise<T>): Promise<T> {
  return withAuthorizedReader(principal, initiatingGrant.id, reader => read(Object.freeze({
    mutationPage: reader.mutationPage,
  })), () => {}, false, { initiatingGrant });
}

/** Require an item-folder inventory only when resolving an item timeline. */
export function readAuthorizedTimeline<T>(principal: string, projectId: string, item: string, read: (reader: Pick<ProjectItemReader, 'historyScope' | 'timelineWindow'>) => Promise<T>): Promise<T> {
  return withAuthorizedReader(principal, projectId, reader => read(Object.freeze({
    historyScope: reader.historyScope, timelineWindow: (_id: string, limit: number, before?: number) => reader.timelineWindow(item, limit, before),
  })), () => {}, !isWorkspaceTimeline(item));
}

/** Run item lookups only after proving the complete observational folder inventory. */
export function readAuthorizedProject<T>(principal: string, projectId: string, read: (reader: ProjectItemReader, access: ProjectAccess) => Promise<T>, onAuthorized: () => void = () => {}): Promise<T> {
  return withAuthorizedReader(principal, projectId, read, onAuthorized, true);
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
async function withAuthorizedReader<T>(principal: string, projectId: string, read: (reader: ProjectItemReader, access: ProjectAccess) => Promise<T>, onAuthorized: () => void, needsItemFolders: boolean, { packet, initiatingGrant }: ReadAdmission = {}): Promise<T> {
  const currentGrant = () => packet ? readPacketProjectAccess(pool, principal, projectId, packet) : readProjectAccess(pool, principal, projectId);
  const access = await currentGrant();
  if (!access) throw new ProjectReadError(404);
  const grant = grantIdentity(access);
  if (initiatingGrant && (initiatingGrant.permission !== 'edit' || grantIdentity(initiatingGrant) !== grant)) throw new ProjectReadError(409);
  const storage = await pinProjectStorage(getProjectDir(access.ownerUserId, access.slug));
  const key = JSON.stringify([principal.toLowerCase(), grant, storage]);
  onAuthorized();
  /** A cached SDK object never substitutes for current account/share authorization or storage. */
  const authorize = async (): Promise<void> => {
    const current = await currentGrant();
    if (!current) throw new ProjectReadError(404);
    if (grantIdentity(current) !== grant) throw new ProjectReadError(409);
    await withStorageConflict(() => assertProjectStorage(storage, getProjectDir(current.ownerUserId, current.slug)));
    // Metadata resolution can wait on storage; make the final grant query after that wait.
    const admitted = await currentGrant();
    if (!admitted) throw new ProjectReadError(404);
    if (grantIdentity(admitted) !== grant) throw new ProjectReadError(409);
  };
  return runOnPinnedStorage(storage, async () => {
    await authorize();
    try {
      await withStorageConflict(async () => {
        await assertPhysicalProjectStorage(storage);
        await assertInitializedTracker(storage.tracker);
        if (needsItemFolders) await observationalItemFolders(storage);
      });
    } catch (error) {
      if (error instanceof ProjectReadError) throw error;
      throw new ProjectReadUnavailableError(error);
    }
    // Asynchronous discovery, the preflight deadline and the per-operation checks
    // keep the pinned directories valid here; the fence itself runs only at admission.
    const cached = directoryReader(storage, key);
    let active = true;
    /** Refuse escaped or detached capabilities after their owning callback settles. */
    const invoke = async <R>(operation: () => Promise<R>): Promise<R> => {
      if (!active) throw new ProjectReadError(409);
      const result = await withStorageConflict(async () => {
        await assertPhysicalProjectStorage(storage);
        if (!active) throw new ProjectReadError(409);
        return operation();
      });
      if (!active) throw new ProjectReadError(409);
      return result;
    };
    const scoped: ProjectItemReader = Object.freeze({
      historyScope: cached.historyScope,
      entries: (item: string) => invoke(() => cached.entries(item)),
      readEntries: (item: string, budget: HistoryReadBudget) => invoke(() => cached.readEntries(item, budget)),
      timeline: (id: string) => invoke(() => cached.timeline(id)),
      timelineWindow: (id: string, limit: number, before?: number) => invoke(() => cached.timelineWindow(id, limit, before)),
      mutationPage: (item: string, since?: string) => invoke(() => cached.mutationPage(item, since)),
      get: (id: string) => invoke(() => cached.get(id)),
      complete: (includeBody = false) => invoke(() => cached.complete(includeBody)),
      at: (id: string, ref: string) => invoke(() => cached.at(id, ref)),
      contracts: () => invoke(() => cached.contracts()),
    });
    let result: T;
    try { result = await read(scoped, access); }
    finally { active = false; }
    await authorize();
    assertAdmissionStorage(storage);
    return result;
  });
}
