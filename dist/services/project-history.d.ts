import { type HistoryEntry } from '@unbrained/pm-cli/sdk';
/** Legacy SDK entries retain an omitted patch as an absent property for prefix hashing. */
export type ProjectHistoryEntry = Omit<HistoryEntry, 'patch'> & {
    patch?: HistoryEntry['patch'];
};
/** Remaining physical I/O and event allowance for one or more exact streams. */
export interface ProjectHistoryBudget {
    bytes: number;
    events: number;
}
/** Exact entries and the byte count from one authoritative stream. */
export interface ProjectHistorySnapshot {
    entries: ProjectHistoryEntry[];
    bytes: number;
}
/** The latest window, or the window immediately preceding a physical version. */
export interface HistoryWindowRequest {
    limit: number;
    before?: number;
}
/** The physical offset and bounded entries, plus the hashes for validating and issuing cursors. */
export interface ProjectHistoryWindow {
    entries: ProjectHistoryEntry[];
    start: number;
    anchor?: string;
    nextAnchor?: string;
}
/** Malformed authoritative history must never produce a partial page or advance a cursor. */
export declare class ProjectHistoryMalformedError extends Error {
    /** Fixed category sent to the browser; it is always this one value so no source text can leak through it. */
    readonly code = "history_invalid_entry";
    /** Advice addressed to an operator, because the reader of the page cannot repair the history. */
    readonly remedy = "Ask a project operator to verify the retained history, then retry.";
    /** Publish only a fixed error category, never source text or tracker coordinates. */
    constructor();
}
/** Refuse an over-budget stream before reading or decoding excess history. */
export declare class ProjectHistoryLimitError extends Error {
    /** Keep raw storage information out of the refusal. */
    constructor();
}
/** Read exact selected history without activating extensions or materializing another stream. */
export declare function readDirectoryHistory(pmRoot: string, id: string, timeline?: boolean, budget?: ProjectHistoryBudget): Promise<ProjectHistorySnapshot>;
/** Validate every row while retaining only the requested window and incremental prefix hashes. */
export declare function readDirectoryHistoryWindow(pmRoot: string, id: string, { limit, before }: HistoryWindowRequest): Promise<ProjectHistoryWindow>;
