import { assertInitializedTracker, getContracts, getItemAt, PmClient, PmCliError, type ContractsResult, type GetItemAtResult, type GetResult, type PmCompleteListResult } from '@unbrained/pm-cli/sdk';
import { pool } from '../db.ts';
import { readProjectAccess, type ProjectAccess } from './project-access.ts';
import { assertPhysicalProjectStorage, assertProjectStorage, ProjectStorageChangedError, getProjectDir, observationalItemFolders, readObservationalCompleteList, pinProjectStorage, runOnPinnedStorage, type PinnedProjectStorage } from './pm-runner.ts';

/** Narrow SDK read capabilities; neither arbitrary dispatch nor caller-supplied roots cross this boundary. */
export interface ProjectItemReader {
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

/** Compare canonical grant snapshots without performing filesystem work after the final SQL check. */
function grantIdentity(access: ProjectAccess): string {
  return JSON.stringify([access.id, access.ownerUserId, access.slug, access.permission]);
}

/** Translate a changed filesystem binding into the public read conflict. */
async function assertReadStorage(storage: PinnedProjectStorage, access: ProjectAccess): Promise<void> {
  try { await assertProjectStorage(storage, getProjectDir(access.ownerUserId, access.slug)); }
  catch (error) {
    if (error instanceof ProjectStorageChangedError) throw new ProjectReadError(409);
    throw error;
  }
}

/** Construct only capabilities supported by the pinned directory SDK, with extension activation disabled. */
function directoryReader(storage: PinnedProjectStorage, key: string): ProjectItemReader {
  let reader = readers.get(key);
  if (reader) readers.delete(key);
  else {
    const options = { pmRoot: storage.tracker, cwd: storage.workspace, noExtensions: true };
    const client = new PmClient(options);
    reader = Object.freeze({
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
export async function readAuthorizedProject<T>(principal: string, projectId: string, read: (reader: ProjectItemReader, access: ProjectAccess) => Promise<T>, onAuthorized: () => void = () => {}): Promise<T> {
  const access = await readProjectAccess(pool, principal, projectId);
  if (!access) throw new ProjectReadError(404);
  const storage = await pinProjectStorage(getProjectDir(access.ownerUserId, access.slug));
  const grant = grantIdentity(access);
  const key = JSON.stringify([principal.toLowerCase(), grant, storage]);
  onAuthorized();
  /** A cached SDK object never substitutes for current account/share authorization or storage. */
  const authorize = async (): Promise<void> => {
    const current = await readProjectAccess(pool, principal, projectId);
    if (!current) throw new ProjectReadError(404);
    if (grantIdentity(current) !== grant) throw new ProjectReadError(409);
    await assertReadStorage(storage, current);
    // Metadata resolution can wait on storage; make the final grant query after that wait.
    const admitted = await readProjectAccess(pool, principal, projectId);
    if (!admitted) throw new ProjectReadError(404);
    if (grantIdentity(admitted) !== grant) throw new ProjectReadError(409);
  };
  return runOnPinnedStorage(storage, async () => {
    await authorize();
    try {
      await assertPhysicalProjectStorage(storage);
      await assertInitializedTracker(storage.tracker);
      await observationalItemFolders(storage);
    }
    catch (error) {
      if (error instanceof ProjectStorageChangedError) throw new ProjectReadError(409);
      throw new ProjectReadUnavailableError(error);
    }
    const cached = directoryReader(storage, key);
    let active = true;
    /** Refuse escaped or detached capabilities after their owning callback settles. */
    const invoke = async <R>(operation: () => Promise<R>): Promise<R> => {
      if (!active) throw new ProjectReadError(409);
      try { await assertPhysicalProjectStorage(storage); }
      catch (error) {
        if (error instanceof ProjectStorageChangedError) throw new ProjectReadError(409);
        throw error;
      }
      if (!active) throw new ProjectReadError(409);
      const result = await operation();
      if (!active) throw new ProjectReadError(409);
      return result;
    };
    const scoped: ProjectItemReader = Object.freeze({
      get: (id: string) => invoke(() => cached.get(id)),
      complete: (includeBody = false) => invoke(() => cached.complete(includeBody)),
      at: (id: string, ref: string) => invoke(() => cached.at(id, ref)),
      contracts: () => invoke(() => cached.contracts()),
    });
    let result: T;
    try { result = await read(scoped, access); }
    finally { active = false; }
    await authorize();
    return result;
  });
}
