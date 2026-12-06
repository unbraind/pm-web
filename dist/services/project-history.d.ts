import { type HistoryEntry } from '@unbrained/pm-cli/sdk';
/** An admitted page or packet must not cover more serialized history than this. */
export declare const PROJECT_HISTORY_MAX_BYTES: number;
/** Legacy SDK entries retain an omitted patch as an absent property for prefix hashing. */
export type ProjectHistoryEntry = Omit<HistoryEntry, 'patch'> & {
    patch?: HistoryEntry['patch'];
};
/** Exact entries and the byte count from one authoritative SDK snapshot. */
export interface ProjectHistorySnapshot {
    entries: ProjectHistoryEntry[];
    bytes: number;
}
/** Malformed authoritative history must never produce a partial page or advance a cursor. */
export declare class ProjectHistoryMalformedError extends Error {
    readonly code = "history_invalid_entry";
    readonly remedy = "Ask a project operator to verify the retained history, then retry.";
    /** Publish only a fixed error category, never source text or tracker coordinates. */
    constructor();
}
/** Read one selected stream through the SDK; this neither provisions a stream nor uses a derived event index. */
export declare function readDirectoryHistory(pmRoot: string, id: string, timeline?: boolean): Promise<ProjectHistorySnapshot>;
