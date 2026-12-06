import { type HistoryEntry } from '@unbrained/pm-cli/sdk';
/** An admitted page or packet must not cover more serialized history than this. */
export declare const PROJECT_HISTORY_MAX_BYTES: number;
/** Exact entries and the byte count from one authoritative SDK snapshot. */
export interface ProjectHistorySnapshot {
    entries: HistoryEntry[];
    bytes: number;
}
/** Read one selected stream through the SDK; this neither provisions a stream nor uses a derived event index. */
export declare function readDirectoryHistory(pmRoot: string, id: string, timeline?: boolean): Promise<ProjectHistorySnapshot>;
