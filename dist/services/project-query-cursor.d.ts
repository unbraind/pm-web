/** The SDK cursor plus its opaque fixed-width binding authentication. */
export declare const PROJECT_CURSOR_MAX_LENGTH: number;
/** Safe browser refusal for a cursor from another grant, provider binding or query. */
export declare class ProjectQueryCursorError extends Error {
    /** Never disclose which part of the cursor scope differed. */
    constructor();
}
/** Wrap only nonterminal SDK continuations. */
export declare function bindProjectCursor<T extends object>(scope: string, query: unknown, result: T): T;
/** Verify the current grant and query before dispatching any continuation. */
export declare function openProjectCursor(scope: string, query: unknown, token?: string): string | undefined;
