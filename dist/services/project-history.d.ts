import { type HistoryEntry } from '@unbrained/pm-cli/sdk';
/** Exact selected streams and the opaque grant/storage identity used in resume cursors. */
export interface ProjectHistoryReader {
    readonly historyScope: string;
    entries(item: string): Promise<HistoryEntry[]>;
    assertCurrent?(): Promise<void>;
}
/** Exact workspace history has a reserved stream and requires no item lookup. */
export declare function isWorkspaceTimeline(id: string): boolean;
/** Read one exact, publisher-selected stream, including history retained after deleting the item. */
export declare function directoryHistoryEntries(pmRoot: string, item: string): Promise<HistoryEntry[]>;
/**
 * Bind the legacy explicit-root service entry point to a physical directory too.
 * Native dev/inode values can exceed JavaScript's safe integer range.
 */
export declare function bindDirectoryHistory(root: string): Promise<{
    historyScope: string;
    assertCurrent: () => Promise<void>;
    entries(item: string): Promise<HistoryEntry[]>;
}>;
/** Resolve supported browser aliases only when the history subject is an item. */
export declare function directoryTimeline(pmRoot: string, id: string): Promise<HistoryEntry[]>;
