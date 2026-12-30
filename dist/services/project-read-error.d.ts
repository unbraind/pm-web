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
/** What a request learns about a list that pm refuses because items have a type that is not registered. */
export interface IncompleteListBody {
    /** Explanation for the page, which shows it as it is. */
    error: string;
    /** Tells clients that waiting does not help, unlike `project_read_unavailable`. */
    code: 'project_list_incomplete';
    /** Folders with such items and how many each has. Only for people who may edit the project. */
    folders?: {
        folder: string;
        items: number;
    }[];
}
/**
 * Explain a list that pm refuses since 2026.12.30 instead of leaving items out. Viewers get no names of the tracker.
 * pm uses the same code for files that it cannot read, alone or together with unknown types. Adding a type does not
 * solve that, so only a message about unknown types alone is explained here.
 */
export declare function incompleteListFailure(error: unknown, mayEdit: boolean): IncompleteListBody | undefined;
/**
 * Keep names of the tracker out of the warnings that viewers get with a page of the list. pm reports items that it
 * leaves out as `item_list_type_unregistered:<folder>:<number>`; viewers get their number only.
 */
export declare function listForViewer<T extends {
    warnings?: unknown;
}>(list: T): T;
