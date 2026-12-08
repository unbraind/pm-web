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
/** Safe reasons when an observational read cannot establish all configured item folders. */
export declare class ProjectInventoryPreflightError extends Error {
    /** Machine-readable inventory check, with no warning payloads or extension identities. */
    readonly code: 'inventory_settings_warning' | 'inventory_extension_types_unavailable';
    /** Preserve the private diagnostic meaning while keeping the message free of tracker metadata. */
    constructor(code: ProjectInventoryPreflightError['code']);
}
