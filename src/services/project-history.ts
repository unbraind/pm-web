import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { EXIT_CODE, getHistoryPath, getWorkspaceHistoryPath, locateItem, normalizeItemId, PmCliError, readSettings, resolveItemTypeRegistry, WORKSPACE_HISTORY_ID, type HistoryEntry } from '@unbrained/pm-cli/sdk';
import { PROJECT_READ_POLICIES } from './project-read-policy.ts';

const CHUNK_BYTES = 64 * 1024;
const PATCH_OPERATIONS = new Set(['add', 'remove', 'replace', 'move', 'copy', 'test']);

/** Legacy SDK entries retain an omitted patch as an absent property for prefix hashing. */
export type ProjectHistoryEntry = Omit<HistoryEntry, 'patch'> & { patch?: HistoryEntry['patch'] };

/** Remaining physical I/O and event allowance for one or more exact streams. */
export interface ProjectHistoryBudget { bytes: number; events: number }

/** Exact entries and the byte count from one authoritative stream. */
export interface ProjectHistorySnapshot { entries: ProjectHistoryEntry[]; bytes: number }

/** The latest window, or the window immediately preceding a physical version. */
export interface HistoryWindowRequest { limit: number; before?: number }

/** The physical offset and bounded entries, plus the hashes for validating and issuing cursors. */
export interface ProjectHistoryWindow {
  entries: ProjectHistoryEntry[];
  start: number;
  anchor?: string;
  nextAnchor?: string;
}

/** Malformed authoritative history must never produce a partial page or advance a cursor. */
export class ProjectHistoryMalformedError extends Error {
  /** Fixed category sent to the browser; it is always this one value so no source text can leak through it. */
  readonly code = 'history_invalid_entry';
  /** Advice addressed to an operator, because the reader of the page cannot repair the history. */
  readonly remedy = 'Ask a project operator to verify the retained history, then retry.';
  /** Publish only a fixed error category, never source text or tracker coordinates. */
  constructor() {
    super('Project history contains an invalid entry.');
    this.name = 'ProjectHistoryMalformedError';
  }
}

/** Refuse an over-budget stream before reading or decoding excess history. */
export class ProjectHistoryLimitError extends Error {
  /** Keep raw storage information out of the refusal. */
  constructor() { super('History exceeds the authoritative read limit'); }
}

/** Accept legacy rows without a patch, but validate any operation-specific operands that are present. */
function decodeEntry(line: string): ProjectHistoryEntry {
  let entry: ProjectHistoryEntry | null;
  try { entry = JSON.parse(line) as ProjectHistoryEntry | null; }
  catch { throw new ProjectHistoryMalformedError(); }
  if (!entry || typeof entry.ts !== 'string' || typeof entry.op !== 'string' || typeof entry.author !== 'string'
    || (Object.hasOwn(entry, 'patch') && (!Array.isArray(entry.patch) || entry.patch.some(part => !part || typeof part.path !== 'string'
      || !PATCH_OPERATIONS.has(part.op)
      || ((part.op === 'move' || part.op === 'copy') ? typeof part.from !== 'string'
        : part.op !== 'remove' && !Object.hasOwn(part, 'value')))))) throw new ProjectHistoryMalformedError();
  return entry;
}

/**
 * Read one fixed extent of the SDK-addressed JSONL stream without invoking application hooks.
 * The SDK materializes the full file. Enforce the remaining allowance before file I/O or row decoding.
 */
async function scanHistory(filePath: string, budget: ProjectHistoryBudget, visit: (entry: ProjectHistoryEntry, index: number) => void): Promise<number | undefined> {
  const file = await open(filePath, constants.O_RDONLY | constants.O_NONBLOCK).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return undefined;
    throw error;
  });
  if (!file) return undefined;
  try {
    const before = await file.stat({ bigint: true });
    if (!before.isFile()) throw new Error('Expected a regular history stream');
    if (before.size > budget.bytes) throw new ProjectHistoryLimitError();
    const extent = Number(before.size);
    let total = 0;
    let pending: Buffer[] = [];
    /** Decode UTF-8 only after assembling a full physical line. */
    function consume(tail: Buffer): void {
      const row = (pending.length ? Buffer.concat([...pending, tail]) : tail).toString('utf8').trim();
      pending = [];
      if (!row) return;
      if (total >= budget.events) throw new ProjectHistoryLimitError();
      visit(decodeEntry(row), ++total);
    }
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
    return extent;
  } finally { await file.close(); }
}

/** Resolve only the requested subject. Exact retained and reserved streams need no item-folder inventory. */
async function readTimeline<T>(pmRoot: string, id: string, read: (file: string) => Promise<T | undefined>): Promise<T> {
  if (id.trim() === WORKSPACE_HISTORY_ID) {
    const snapshot = await read(getWorkspaceHistoryPath(pmRoot));
    if (snapshot !== undefined) return snapshot;
  } else {
    const settings = await readSettings(pmRoot);
    const normalized = normalizeItemId(id, settings.id_prefix);
    const exact = await read(getHistoryPath(pmRoot, normalized));
    if (exact !== undefined) return exact;
    const located = await locateItem(pmRoot, normalized, settings.id_prefix, settings.item_format, resolveItemTypeRegistry(settings, null).type_to_folder);
    if (located && located.id !== normalized) {
      const alias = await read(getHistoryPath(pmRoot, located.id));
      if (alias !== undefined) return alias;
    }
    if (located && settings.history.missing_stream !== 'strict_error') throw new Error('Project history unavailable');
  }
  throw new PmCliError('Item history not found', EXIT_CODE.NOT_FOUND);
}

/** Read exact selected history without activating extensions or materializing another stream. */
export async function readDirectoryHistory(pmRoot: string, id: string, timeline = false, budget: ProjectHistoryBudget = {
  bytes: PROJECT_READ_POLICIES.resume.maxBytes, events: PROJECT_READ_POLICIES.resume.maxEvents,
}): Promise<ProjectHistorySnapshot> {
  if (!Number.isSafeInteger(budget.bytes) || budget.bytes < 0 || budget.bytes > PROJECT_READ_POLICIES.resume.maxBytes
    || !Number.isSafeInteger(budget.events) || budget.events < 0 || budget.events > PROJECT_READ_POLICIES.resume.maxEvents) throw new ProjectHistoryLimitError();
  /** Collect only the selected stream within the caller's remaining allowance. */
  const collect = async (file: string): Promise<ProjectHistorySnapshot | undefined> => {
    const entries: ProjectHistoryEntry[] = [];
    const bytes = await scanHistory(file, budget, entry => { entries.push(entry); });
    return bytes === undefined ? undefined : { bytes, entries };
  };
  if (timeline) return readTimeline(pmRoot, id, collect);
  return await collect(id.trim() === WORKSPACE_HISTORY_ID ? getWorkspaceHistoryPath(pmRoot) : getHistoryPath(pmRoot, id)) ?? { entries: [], bytes: 0 };
}

/** Validate every row while retaining only the requested window and incremental prefix hashes. */
export function readDirectoryHistoryWindow(pmRoot: string, id: string, { limit, before }: HistoryWindowRequest): Promise<ProjectHistoryWindow> {
  const policy = PROJECT_READ_POLICIES['item-history'];
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > policy.maxRows
    || (before !== undefined && (!Number.isSafeInteger(before) || before < 2))) throw new ProjectHistoryLimitError();
  return readTimeline(pmRoot, id, async file => {
    const entries: ProjectHistoryEntry[] = [];
    const omitted = createHash('sha256');
    const prefix = before === undefined ? undefined : createHash('sha256');
    let retained = 0;
    let anchor: string | undefined;
    const bytes = await scanHistory(file, { bytes: policy.maxBytes, events: Infinity }, (entry, index) => {
      if (before !== undefined) {
        if (index > before) return;
        prefix!.update(JSON.stringify(entry)).update('\n');
        if (index === before) { anchor = prefix!.digest('hex'); return; }
      }
      const slot = retained++ % limit;
      if (entries.length === limit) omitted.update(JSON.stringify(entries[slot])).update('\n');
      entries[slot] = entry;
    });
    if (bytes === undefined) return undefined;
    const start = Math.max(0, retained - limit);
    const slot = start > 0 ? retained % limit : 0;
    const nextAnchor = start > 0 ? omitted.update(JSON.stringify(entries[slot])).update('\n').digest('hex') : undefined;
    return { start, entries: entries.slice(slot).concat(entries.slice(0, slot)), anchor, nextAnchor };
  });
}
