/** Safe access refusals contain no backend address or principal identity. */
export declare class ProjectReadError extends Error {
    /** HTTP status preserved by every scoped read route, including packet and storage conflicts. */
    readonly status: 403 | 404 | 409;
    /** Distinguish a visible stale packet revision from a grant or provider-binding change. */
    readonly reason: 'project_access' | 'packet_revision';
    /** Retain the distinct revision conflict after a live grant and packet-audience check. */
    constructor(status: 403 | 404 | 409, reason?: 'project_access' | 'packet_revision');
}
/** Map scoped authorization failures consistently before any route-specific provider fallback. */
export declare function projectAccessFailure(error: unknown): {
    status: 403 | 404 | 409;
    body: {
        error: string;
    };
    reason: "packet_revision" | "project_access";
} | undefined;
