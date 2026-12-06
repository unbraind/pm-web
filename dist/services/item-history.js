/** Bounded browser activity summaries over exact SDK history snapshots. */
import { createHash } from 'node:crypto';
import { PROJECT_READ_POLICIES } from './project-read-policy.js';
/** Expected read refusals carry safe messages and a concrete recovery action. */
export class ItemHistoryError extends Error {
    /** HTTP refusal status. */
    status;
    /** Machine-readable refusal reason. */
    code;
    /** Concrete recovery advice safe for the browser. */
    remedy;
    /** Keep tracker internals out of HTTP error messages. */
    constructor(status, code, message, remedy) {
        super(message);
        this.status = status;
        this.code = code;
        this.remedy = remedy;
    }
}
/** Reject unsupported upstream shapes instead of presenting an empty timeline. */
function invalidProjection() {
    throw new ItemHistoryError(502, 'history_projection_invalid', 'The history response could not be read.', 'Check the pm host version and retry after restoring a supported history projection.');
}
/** Normalize both real compact and full output; legacy output without order is chronological. */
export function normalizeItemHistory(value) {
    if (!value || typeof value !== 'object')
        return invalidProjection();
    const data = value;
    const rows = data.compact === true ? data.compact_history : data.history;
    if (!Array.isArray(rows) || (data.order !== undefined && data.order !== 'oldest_first' && data.order !== 'newest_first'))
        return invalidProjection();
    const ordered = data.order === 'newest_first' ? [...rows].reverse() : rows;
    const indices = Array.isArray(data.diff) ? (data.order === 'newest_first' ? [...data.diff].reverse() : data.diff) : [];
    return ordered.map((value, offset) => {
        if (!value || typeof value !== 'object')
            return invalidProjection();
        const row = value;
        const diff = indices[offset];
        const index = row.index ?? (diff && typeof diff === 'object' && 'index' in diff ? diff.index : offset + 1);
        if (!Number.isSafeInteger(index) || Number(index) < 1 || typeof row.ts !== 'string' || typeof row.op !== 'string' || typeof row.author !== 'string')
            return invalidProjection();
        return { index: Number(index), timestamp: row.ts.slice(0, 64), action: row.op.slice(0, 128), author: row.author.slice(0, 128), ...(typeof row.message === 'string' && row.message ? { message: row.message.slice(0, 512) } : {}) };
    });
}
/** Hash fixed-size summary values, never raw patches or operator paths. */
function digest(value) {
    return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}
/** Require the documented page size before any host read. */
export function itemHistoryLimit(value, kind = 'item-history') {
    if (value === undefined)
        return 50;
    const { maxRows } = PROJECT_READ_POLICIES[kind];
    if (typeof value !== 'string' || !/^[1-9]\d*$/.test(value) || Number(value) > maxRows) {
        throw new ItemHistoryError(400, 'invalid_history_limit', `History limit must be an integer from 1 to ${maxRows}.`, `Use limit=50 or another integer from 1 to ${maxRows}.`);
    }
    return Number(value);
}
/** Validate an opaque cursor against this authorized project and item before reads. */
function decodeCursor(value, scope) {
    if (value === undefined)
        return undefined;
    try {
        if (typeof value !== 'string' || value.length > 512 || !/^[A-Za-z0-9_-]+$/.test(value))
            throw new Error();
        const decoded = JSON.parse(Buffer.from(value, 'base64url').toString());
        if (decoded.scope !== scope || !Number.isSafeInteger(decoded.before) || Number(decoded.before) < 2 || typeof decoded.anchor !== 'string' || !/^[a-f0-9]{64}$/.test(decoded.anchor))
            throw new Error();
        return { scope, before: Number(decoded.before), anchor: decoded.anchor };
    }
    catch {
        throw new ItemHistoryError(400, 'invalid_history_cursor', 'The history cursor is invalid for this item.', 'Restart from the latest history page without a cursor.');
    }
}
/** Refuse a changed physical stream rather than skipping or duplicating entries after compaction. */
function staleCursor() {
    throw new ItemHistoryError(409, 'history_cursor_stale', 'History changed since this page was loaded.', 'Restart from the latest history page without a cursor.');
}
/** Authenticate the entire retained prefix so an unchanged anchor cannot hide a prior rewrite. */
function prefixDigest(entries, end) {
    const hash = createHash('sha256');
    for (let index = 0; index < end; index++)
        hash.update(JSON.stringify(entries[index])).update('\n');
    return hash.digest('hex');
}
/** Project one exact SDK snapshot, matching the old chronological patch-free wire shape. */
export async function readNativeItemHistoryPage(read, scopeKey, itemId, query, kind = 'item-history') {
    const limit = itemHistoryLimit(query.limit, kind);
    const scope = digest([scopeKey, itemId]);
    const cursor = decodeCursor(query.cursor, scope);
    const { entries, bytes } = await read();
    if (bytes > PROJECT_READ_POLICIES[kind].maxBytes)
        throw new ItemHistoryError(503, 'history_unavailable', 'Item history exceeds the supported snapshot size.', 'Ask a project operator to review history retention, then retry.');
    if (cursor && (!entries[cursor.before - 1] || prefixDigest(entries, cursor.before) !== cursor.anchor))
        return staleCursor();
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
//# sourceMappingURL=item-history.js.map