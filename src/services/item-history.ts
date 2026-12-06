/** Bounded browser activity summaries over exact SDK history snapshots. */
import { createHash } from 'node:crypto';
import type { ProjectHistoryEntry, ProjectHistorySnapshot } from './project-history.ts';
import { PROJECT_READ_POLICIES } from './project-read-policy.ts';

/** One patch-free activity row; index is the stable physical stream position. */
export interface ItemHistoryRow {
  index: number;
  timestamp: string;
  action: string;
  author: string;
  message?: string;
}

/** Latest or older page, always chronological within the page. */
export interface ItemHistoryPage {
  history: ItemHistoryRow[];
  order: 'oldest_first';
  has_more: boolean;
  next_cursor: string | null;
}

/** Expected read refusals carry safe messages and a concrete recovery action. */
export class ItemHistoryError extends Error {
  /** HTTP refusal status. */
  readonly status: number;
  /** Machine-readable refusal reason. */
  readonly code: string;
  /** Concrete recovery advice safe for the browser. */
  readonly remedy: string;
  /** Keep tracker internals out of HTTP error messages. */
  constructor(status: number, code: string, message: string, remedy: string) {
    super(message);
    this.status = status;
    this.code = code;
    this.remedy = remedy;
  }
}

/** Reject unsupported upstream shapes instead of presenting an empty timeline. */
function invalidProjection(): never {
  throw new ItemHistoryError(502, 'history_projection_invalid', 'The history response could not be read.', 'Check the pm host version and retry after restoring a supported history projection.');
}

/** Normalize both real compact and full output; legacy output without order is chronological. */
export function normalizeItemHistory(value: unknown): ItemHistoryRow[] {
  if (!value || typeof value !== 'object') return invalidProjection();
  const data = value as Record<string, unknown>;
  const rows = data.compact === true ? data.compact_history : data.history;
  if (!Array.isArray(rows) || (data.order !== undefined && data.order !== 'oldest_first' && data.order !== 'newest_first')) return invalidProjection();
  const ordered = data.order === 'newest_first' ? [...rows].reverse() : rows;
  const indices = Array.isArray(data.diff) ? (data.order === 'newest_first' ? [...data.diff].reverse() : data.diff) : [];
  return ordered.map((value: unknown, offset) => {
    if (!value || typeof value !== 'object') return invalidProjection();
    const row = value as Record<string, unknown>;
    const diff: unknown = indices[offset];
    const index = row.index ?? (diff && typeof diff === 'object' && 'index' in diff ? diff.index : offset + 1);
    if (!Number.isSafeInteger(index) || Number(index) < 1 || typeof row.ts !== 'string' || typeof row.op !== 'string' || typeof row.author !== 'string') return invalidProjection();
    return { index: Number(index), timestamp: row.ts.slice(0, 64), action: row.op.slice(0, 128), author: row.author.slice(0, 128), ...(typeof row.message === 'string' && row.message ? { message: row.message.slice(0, 512) } : {}) };
  });
}

interface HistoryCursor { scope: string; before: number; anchor: string }

/** Hash fixed-size summary values, never raw patches or operator paths. */
function digest(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

/** Require the documented page size before any host read. */
export function itemHistoryLimit(value: unknown, kind: 'item-history' | 'workspace-history' = 'item-history'): number {
  if (value === undefined) return 50;
  const { maxRows } = PROJECT_READ_POLICIES[kind];
  if (typeof value !== 'string' || !/^[1-9]\d*$/.test(value) || Number(value) > maxRows) {
    throw new ItemHistoryError(400, 'invalid_history_limit', `History limit must be an integer from 1 to ${maxRows}.`, `Use limit=50 or another integer from 1 to ${maxRows}.`);
  }
  return Number(value);
}

/** Validate an opaque cursor against this authorized project and item before reads. */
function decodeCursor(value: unknown, scope: string): HistoryCursor | undefined {
  if (value === undefined) return undefined;
  try {
    if (typeof value !== 'string' || value.length > 512 || !/^[A-Za-z0-9_-]+$/.test(value)) throw new Error();
    const decoded = JSON.parse(Buffer.from(value, 'base64url').toString()) as Record<string, unknown>;
    if (decoded.scope !== scope || !Number.isSafeInteger(decoded.before) || Number(decoded.before) < 2 || typeof decoded.anchor !== 'string' || !/^[a-f0-9]{64}$/.test(decoded.anchor)) throw new Error();
    return { scope, before: Number(decoded.before), anchor: decoded.anchor };
  } catch {
    throw new ItemHistoryError(400, 'invalid_history_cursor', 'The history cursor is invalid for this item.', 'Restart from the latest history page without a cursor.');
  }
}

/** Refuse a changed physical stream rather than skipping or duplicating entries after compaction. */
function staleCursor(): never {
  throw new ItemHistoryError(409, 'history_cursor_stale', 'History changed since this page was loaded.', 'Restart from the latest history page without a cursor.');
}

/** Authenticate the entire retained prefix so an unchanged anchor cannot hide a prior rewrite. */
function prefixDigest(entries: ProjectHistoryEntry[], end: number): string {
  const hash = createHash('sha256');
  for (let index = 0; index < end; index++) hash.update(JSON.stringify(entries[index])).update('\n');
  return hash.digest('hex');
}

/** Project one exact SDK snapshot, matching the old chronological patch-free wire shape. */
export async function readNativeItemHistoryPage(read: () => Promise<ProjectHistorySnapshot>, scopeKey: string, itemId: string, query: { limit?: unknown; cursor?: unknown }, kind: 'item-history' | 'workspace-history' = 'item-history'): Promise<ItemHistoryPage> {
  const limit = itemHistoryLimit(query.limit, kind);
  const scope = digest([scopeKey, itemId]);
  const cursor = decodeCursor(query.cursor, scope);
  const { entries, bytes } = await read();
  if (bytes > PROJECT_READ_POLICIES[kind].maxBytes) throw new ItemHistoryError(503, 'history_unavailable', 'Item history exceeds the supported snapshot size.', 'Ask a project operator to review history retention, then retry.');
  if (cursor && (!entries[cursor.before - 1] || prefixDigest(entries, cursor.before) !== cursor.anchor)) return staleCursor();
  const end = cursor ? cursor.before - 1 : entries.length;
  const start = Math.max(0, end - limit);
  const history = entries.slice(start, end).map((entry, offset) => ({
    index: start + offset + 1,
    timestamp: entry.ts.slice(0, 64),
    action: entry.op.slice(0, 128),
    author: entry.author.slice(0, 128),
    ...(typeof entry.message === 'string' && entry.message ? { message: entry.message.slice(0, 512) } : {}),
  }));
  return {
    history, order: 'oldest_first', has_more: start > 0,
    next_cursor: start > 0 ? Buffer.from(JSON.stringify({ scope, before: start + 1, anchor: prefixDigest(entries, start + 1) })).toString('base64url') : null,
  };
}
