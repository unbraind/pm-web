import type { HistoryWindowRequest, ProjectHistoryWindow } from './project-history.ts';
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
export declare class ItemHistoryError extends Error {
    /** HTTP status the route answers with: 400 for a bad limit, 502 when the history could not be read. */
    readonly status: number;
    /** Machine-readable refusal reason. */
    readonly code: string;
    /** Concrete recovery advice safe for the browser. */
    readonly remedy: string;
    /** Keep tracker internals out of HTTP error messages. */
    constructor(status: number, code: string, message: string, remedy: string);
}
/** Normalize both real compact and full output; legacy output without order is chronological. */
export declare function normalizeItemHistory(value: unknown): ItemHistoryRow[];
/** Require the documented page size before any host read. */
export declare function itemHistoryLimit(value: unknown, kind: 'item-history' | 'workspace-history'): number;
/** Project a bounded exact stream window into the chronological patch-free wire shape. */
export declare function readNativeItemHistoryPage(read: (request: HistoryWindowRequest) => Promise<ProjectHistoryWindow>, scopeKey: string, itemId: string, query: {
    limit?: unknown;
    cursor?: unknown;
}, kind: 'item-history' | 'workspace-history'): Promise<ItemHistoryPage>;
