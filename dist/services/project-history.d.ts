import { type HistoryEntry } from '@unbrained/pm-cli/sdk';
/** Upper bound on serialized authoritative history read per page or resume request. */
export declare const HISTORY_READ_BYTES: number;
/** Existing cap on the total physical events admitted by one resume request. */
export declare const RESUME_EVENT_LIMIT = 10000;
/** Remaining physical read budget, shared by all selected streams in a request. */
export interface HistoryReadBudget {
    events: number;
    bytes: number;
}
/** Complete selected stream and the original byte extent consumed from disk. */
export interface SelectedHistorySnapshot {
    entries: HistoryEntry[];
    bytes: number;
}
/** One physical timeline position. Older windows also retain the cursor anchor. */
export interface TimelineEntry {
    index: number;
    entry: HistoryEntry;
}
/** A bounded window with the physical count observed from the same file descriptor. */
export interface TimelineWindow {
    total: number;
    entries: TimelineEntry[];
}
/** Exact selected streams and the opaque grant/storage identity used in resume cursors. */
export interface ProjectHistoryReader {
    readonly historyScope: string;
    readEntries(item: string, budget: HistoryReadBudget): Promise<SelectedHistorySnapshot>;
    assertCurrent?(): Promise<void>;
    assertIdentity?(): void;
}
/** A read exceeded its declared resource budget before an incomplete result could escape. */
export declare class HistoryReadLimitError extends Error {
    /** Keep paths and command internals out of errors consumed by the web package. */
    constructor();
}
/** Exact workspace history has a reserved stream and requires no item lookup. */
export declare function isWorkspaceTimeline(id: string): boolean;
/** Collect a complete selected stream within the caller's remaining event and byte budgets. */
export declare function readDirectoryHistory(pmRoot: string, item: string, budget: HistoryReadBudget): Promise<SelectedHistorySnapshot>;
/** Read one exact selected stream, including history retained after deleting the item. */
export declare function directoryHistoryEntries(pmRoot: string, item: string): Promise<HistoryEntry[]>;
/** Bind the standalone resume service to a physical directory with a final synchronous identity check. */
export declare function bindDirectoryHistory(root: string): Promise<{
    historyScope: string;
    assertCurrent: () => Promise<void>;
    /** Recheck a few metadata fields after consent without another async suspension. */
    assertIdentity(): void;
    readEntries(item: string, budget: HistoryReadBudget): Promise<SelectedHistorySnapshot>;
}>;
/** Read existing timeline entries for internal consumers that need the full bounded stream. */
export declare function directoryTimeline(pmRoot: string, id: string): Promise<HistoryEntry[]>;
/** Certify the stream and retain only the requested physical window and its optional anchor. */
export declare function directoryTimelineWindow(pmRoot: string, id: string, limit: number, before?: number): Promise<TimelineWindow>;
