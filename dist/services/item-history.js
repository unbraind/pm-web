import { createHash } from 'node:crypto';
import { EXIT_CODE } from './pm-runner.js';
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
/** Preserve the history error envelope across the command and bound SDK entry points. */
export function historyReadRefusal(status) {
    if (status === 400)
        return new ItemHistoryError(400, 'invalid_history_item', 'Invalid item id or historical reference', 'Choose a valid item ID or _workspace and retry.');
    if (status === 404)
        return new ItemHistoryError(404, 'history_not_found', 'The item history was not found.', 'Refresh the item list and select an existing item.');
    return new ItemHistoryError(503, 'history_unavailable', 'Item history is temporarily unavailable.', 'Retry after checking tracker availability and history integrity.');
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
export function itemHistoryLimit(value) {
    if (value === undefined)
        return 50;
    if (typeof value !== 'string' || !/^[1-9]\d*$/.test(value) || Number(value) > 100) {
        throw new ItemHistoryError(400, 'invalid_history_limit', 'History limit must be an integer from 1 to 100.', 'Use limit=50 or another integer from 1 to 100.');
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
/** Translate host failures to typed safe refusals rather than silently returning no history. */
async function readRows(run, itemId, limit) {
    // pm-cli GH-1617 (2026.10.30) made display order explicit per projection with
    // a --order option. This route's contract is a chronological page (see
    // ItemHistoryPage.order), so request oldest_first explicitly instead of
    // relying on the --full mode default staying oldest_first across hosts.
    const result = await run(['history', itemId, '--full', '--diff', '--limit', String(limit), '--order', 'oldest_first']);
    if (!result.ok) {
        throw historyReadRefusal(result.exitCode === EXIT_CODE.USAGE ? 400 : result.exitCode === EXIT_CODE.NOT_FOUND ? 404 : 503);
    }
    if (!result.parsed || typeof result.parsed !== 'object')
        return invalidProjection();
    const data = result.parsed;
    if (data.compact !== false || !Array.isArray(data.history) || !Array.isArray(data.diff) || data.diff.length !== data.history.length)
        return invalidProjection();
    return normalizeItemHistory(result.parsed);
}
/** Refuse a changed physical stream rather than skipping or duplicating entries after compaction. */
function staleCursor() {
    throw new ItemHistoryError(409, 'history_cursor_stale', 'History changed since this page was loaded.', 'Restart from the latest history page without a cursor.');
}
/**
 * Read latest entries with a limit and page backwards by physical stream index.
 * Supported hosts have no backwards history cursor: older pages re-read only
 * the required latest suffix. The HTTP response always has at most limit rows
 * with bounded strings and no patches. A head probe only sizes the suffix:
 * the suffix itself must prove complete coverage of the requested interval.
 */
export async function readItemHistoryPage(source, itemId, projectId, query) {
    const limit = itemHistoryLimit(query.limit);
    const scope = digest(typeof source === 'function' ? [projectId, itemId] : [projectId, itemId, source.historyScope]);
    const cursor = decodeCursor(query.cursor, scope);
    // One snapshot serves the head and suffix on the bound SDK path. Keep the existing
    // command-consumer API and its independently changing suffix validation.
    const snapshot = typeof source === 'function' ? undefined : await source.timeline(itemId);
    const latest = (size) => {
        if (typeof source === 'function')
            return readRows(source, itemId, size);
        const entries = snapshot;
        const start = Math.max(0, entries.length - size);
        return normalizeItemHistory({ history: entries.slice(start).map((entry, offset) => ({ ...entry, index: start + offset + 1 })) });
    };
    let readLimit = limit;
    if (cursor) {
        const head = (await latest(1)).at(-1);
        if (!head || head.index < cursor.before)
            return staleCursor();
        readLimit = head.index - cursor.before + 1 + limit;
    }
    let rows = await latest(readLimit);
    if (cursor) {
        const boundary = rows.find(row => row.index === cursor.before);
        if (!boundary || digest(boundary) !== cursor.anchor)
            return staleCursor();
        rows = rows.filter(row => row.index < cursor.before);
        const start = Math.max(1, cursor.before - limit);
        const page = rows.slice(-limit);
        // Appends can leave the boundary present while pushing some or all older
        // rows out of the suffix. Never certify that partial snapshot as a page.
        if (page.length !== cursor.before - start || page.some((row, offset) => row.index !== start + offset))
            return staleCursor();
    }
    const history = rows.slice(-limit);
    const first = history[0];
    const has_more = Boolean(first && first.index > 1);
    return { history, order: 'oldest_first', has_more, next_cursor: has_more ? Buffer.from(JSON.stringify({ scope, before: first.index, anchor: digest(first) })).toString('base64url') : null };
}
//# sourceMappingURL=item-history.js.map