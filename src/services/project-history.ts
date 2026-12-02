import { createHash } from 'node:crypto';
import { constants, existsSync, realpathSync, statSync } from 'node:fs';
import { open, realpath, stat } from 'node:fs/promises';
import { AgentContextError } from '../agent-context.ts';
import { assertInitializedTracker, EXIT_CODE, getHistoryPath, getSettingsPath, getWorkspaceHistoryPath, locateItem, normalizeItemId, PmCliError, readSettings, resolveItemTypeRegistry, WORKSPACE_HISTORY_ID, type HistoryEntry } from '@unbrained/pm-cli/sdk';

const PATCH_OPERATIONS = new Set(['add', 'remove', 'replace', 'move', 'copy', 'test']);
const CHUNK_BYTES = 64 * 1024;
/** Upper bound on serialized authoritative history read per page or resume request. */
export const HISTORY_READ_BYTES = 16 * 1024 * 1024;
/** Existing cap on the total physical events admitted by one resume request. */
export const RESUME_EVENT_LIMIT = 10_000;
const FULL_HISTORY_BUDGET = Object.freeze({ events: RESUME_EVENT_LIMIT, bytes: HISTORY_READ_BYTES });

/** Remaining physical read budget, shared by all selected streams in a request. */
export interface HistoryReadBudget { events: number; bytes: number }
/** Complete selected stream and the original byte extent consumed from disk. */
export interface SelectedHistorySnapshot { entries: HistoryEntry[]; bytes: number }
/** One physical timeline position. Older windows also retain the cursor anchor. */
export interface TimelineEntry { index: number; entry: HistoryEntry }
/** A bounded window with the physical count observed from the same file descriptor. */
export interface TimelineWindow { total: number; entries: TimelineEntry[] }
/** Exact selected streams and the opaque grant/storage identity used in resume cursors. */
export interface ProjectHistoryReader {
  readonly historyScope: string;
  readEntries(item: string, budget: HistoryReadBudget): Promise<SelectedHistorySnapshot>;
  assertCurrent?(): Promise<void>;
  assertIdentity?(): void;
}

/** A read exceeded its declared resource budget before an incomplete result could escape. */
export class HistoryReadLimitError extends Error {
  /** Keep paths and command internals out of errors consumed by the web package. */
  constructor() { super('History exceeds the authoritative read limit'); }
}

/** Exact workspace history has a reserved stream and requires no item lookup. */
export function isWorkspaceTimeline(id: string): boolean {
  return id.trim() === WORKSPACE_HISTORY_ID;
}

/** Check the operation-specific members of a persisted SDK patch, including explicit null values. */
function validPatch(part: HistoryEntry['patch'][number]): boolean {
  if (!part || !PATCH_OPERATIONS.has(part.op) || typeof part.path !== 'string'
    || (part.from !== undefined && typeof part.from !== 'string')) return false;
  if (part.op === 'move' || part.op === 'copy') return Object.hasOwn(part, 'from') && typeof part.from === 'string';
  return part.op === 'remove' || Object.hasOwn(part, 'value');
}

/** Decode the JSONL record without projecting or reordering native SDK fields. */
function decodeEntry(line: string): HistoryEntry {
  const entry = JSON.parse(line) as HistoryEntry | null;
  if (!entry || typeof entry.ts !== 'string' || typeof entry.op !== 'string' || typeof entry.author !== 'string'
    || !Array.isArray(entry.patch) || !entry.patch.every(validPatch)) {
    throw new Error('Invalid history entry in the selected stream');
  }
  return entry;
}

/**
 * Scan one fixed extent of the SDK's authoritative JSONL file. The pinned SDK
 * exact read allocates the whole file, so keep its paths and record contract
 * and decode one line at a time here. Visitors decide how much they retain.
 */
async function scanHistory(historyPath: string, maxBytes: number, visit: (entry: HistoryEntry, index: number) => void, maxEvents = Infinity): Promise<{ total: number; bytes: number } | undefined> {
  const file = await open(historyPath, constants.O_RDONLY | constants.O_NONBLOCK).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  });
  if (!file) return undefined;
  try {
    const before = await file.stat({ bigint: true });
    if (!before.isFile()) throw new Error('Expected a regular history stream');
    if (before.size > maxBytes) throw new HistoryReadLimitError();
    const extent = Number(before.size);
    let total = 0;
    let pending: Buffer[] = [];
    /** Preserve JSONL line boundaries and decode UTF-8 only after assembling a complete line. */
    const consume = (tail: Buffer): void => {
      const row = (pending.length ? Buffer.concat([...pending, tail]) : tail).toString('utf8').trim();
      pending = [];
      if (!row) return;
      if (total >= maxEvents) throw new HistoryReadLimitError();
      visit(decodeEntry(row), ++total);
    };
    for (let offset = 0; offset < extent;) {
      const chunk = Buffer.allocUnsafe(Math.min(CHUNK_BYTES, extent - offset));
      const { bytesRead } = await file.read(chunk, 0, chunk.length, offset);
      if (bytesRead === 0) throw new Error('History stream changed during read');
      offset += bytesRead;
      const data = chunk.subarray(0, bytesRead);
      let start = 0;
      for (let end = data.indexOf(10); end !== -1; end = data.indexOf(10, start)) {
        consume(data.subarray(start, end));
        start = end + 1;
      }
      if (start < data.length) pending.push(data.subarray(start));
    }
    if (pending.length) consume(Buffer.alloc(0));
    const after = await file.stat({ bigint: true });
    if (before.size !== after.size || before.mtimeNs !== after.mtimeNs || before.ctimeNs !== after.ctimeNs) {
      throw new Error('History stream changed during read');
    }
    return { total, bytes: extent };
  } finally { await file.close(); }
}

/** Collect a complete selected stream within the caller's remaining event and byte budgets. */
export async function readDirectoryHistory(pmRoot: string, item: string, budget: HistoryReadBudget): Promise<SelectedHistorySnapshot> {
  await assertInitializedTracker(pmRoot);
  return await collectHistory(getHistoryPath(pmRoot, item), budget) ?? { entries: [], bytes: 0 };
}

/** Apply the event ceiling at the scan boundary, before retaining another entry. */
async function collectHistory(historyPath: string, budget: HistoryReadBudget): Promise<SelectedHistorySnapshot | undefined> {
  if (!Number.isSafeInteger(budget.events) || budget.events < 0 || budget.events > RESUME_EVENT_LIMIT
    || !Number.isSafeInteger(budget.bytes) || budget.bytes < 0 || budget.bytes > HISTORY_READ_BYTES) throw new HistoryReadLimitError();
  const entries: HistoryEntry[] = [];
  const snapshot = await scanHistory(historyPath, budget.bytes, entry => { entries.push(entry); }, budget.events);
  return snapshot ? { entries, bytes: snapshot.bytes } : undefined;
}

/** Read one exact selected stream, including history retained after deleting the item. */
export async function directoryHistoryEntries(pmRoot: string, item: string): Promise<HistoryEntry[]> {
  return (await readDirectoryHistory(pmRoot, item, FULL_HISTORY_BUDGET)).entries;
}

/** Compare directory identity using exact native device and inode numbers. */
function directoryIdentity(tracker: string, { dev, ino }: { dev: bigint; ino: bigint }): string {
  return JSON.stringify([tracker, dev.toString(), ino.toString()]);
}

/** Refuse a standalone root that changed while the caller authorized a response. */
function trackerChanged(): never {
  throw new AgentContextError('reorientation_required', 'The selected tracker changed. Inspect the current sources and admit a fresh baseline.', 409);
}

/** Bind the standalone resume service to a physical directory with a final synchronous identity check. */
export async function bindDirectoryHistory(root: string) {
  const capture = async () => {
    const tracker = await realpath(root);
    return { tracker, identity: directoryIdentity(tracker, await stat(tracker, { bigint: true })) };
  };
  await assertInitializedTracker(root);
  const admitted = await capture();
  const assertCurrent = async () => {
    const unavailable = await assertInitializedTracker(admitted.tracker).then(() => undefined, (error: unknown) => ({ error }));
    const current = await capture().catch(() => undefined);
    if (current?.identity !== admitted.identity) trackerChanged();
    if (unavailable) throw unavailable.error;
  };
  return {
    historyScope: createHash('sha256').update(admitted.identity).digest('hex'),
    assertCurrent,
    /** Recheck a few metadata fields after consent without another async suspension. */
    assertIdentity() {
      try {
        const tracker = realpathSync(root);
        if (directoryIdentity(tracker, statSync(tracker, { bigint: true })) === admitted.identity
          && existsSync(getSettingsPath(tracker))) return;
      } catch {
        // Missing or unreadable storage cannot certify the admitted identity.
      }
      trackerChanged();
    },
    async readEntries(item: string, budget: HistoryReadBudget) {
      await assertCurrent();
      return readDirectoryHistory(admitted.tracker, item, budget);
    },
  };
}

/** Resolve supported browser aliases only when the history subject is an item. */
async function timelineTarget(pmRoot: string, id: string): Promise<{ file: string; missing: 'unavailable' | 'not_found' }> {
  await assertInitializedTracker(pmRoot);
  if (isWorkspaceTimeline(id)) return { file: getWorkspaceHistoryPath(pmRoot), missing: 'not_found' };
  const settings = await readSettings(pmRoot);
  const normalized = normalizeItemId(id, settings.id_prefix);
  const historyPath = getHistoryPath(pmRoot, normalized);
  const folders = resolveItemTypeRegistry(settings, null).type_to_folder;
  const located = await locateItem(pmRoot, normalized, settings.id_prefix, settings.item_format, folders);
  const file = located && located.id !== normalized ? getHistoryPath(pmRoot, located.id) : historyPath;
  // Match the SDK strict refusal without invoking its auto-creation path.
  const missing = located && settings.history.missing_stream !== 'strict_error' ? 'unavailable' : 'not_found';
  return { file, missing };
}

/** Distinguish an unavailable stream from a genuinely missing history subject. */
function missingTimeline(missing: 'unavailable' | 'not_found'): never {
  if (missing === 'unavailable') throw new Error('Item history stream unavailable');
  throw new PmCliError('Item history not found', EXIT_CODE.NOT_FOUND);
}

/** Read existing timeline entries for internal consumers that need the full bounded stream. */
export async function directoryTimeline(pmRoot: string, id: string): Promise<HistoryEntry[]> {
  const target = await timelineTarget(pmRoot, id);
  const result = await collectHistory(target.file, FULL_HISTORY_BUDGET);
  return result?.entries ?? missingTimeline(target.missing);
}

/** Certify the stream and retain only the requested physical window and its optional anchor. */
export async function directoryTimelineWindow(pmRoot: string, id: string, limit: number, before?: number): Promise<TimelineWindow> {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new HistoryReadLimitError();
  const target = await timelineTarget(pmRoot, id);
  const capacity = before === undefined ? limit : limit + 1;
  const entries: TimelineEntry[] = [];
  let retained = 0;
  const snapshot = await scanHistory(target.file, HISTORY_READ_BYTES, (entry, index) => {
    if (before === undefined || index <= before) entries[retained++ % capacity] = { index, entry };
  });
  if (!snapshot) return missingTimeline(target.missing);
  const start = retained > capacity ? retained % capacity : 0;
  return { total: snapshot.total, entries: entries.slice(start).concat(entries.slice(0, start)) };
}
