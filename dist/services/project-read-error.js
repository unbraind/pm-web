import { PmCliError } from "@unbrained/pm-cli/sdk";
/** Safe access refusals contain no backend address or principal identity. */
export class ProjectReadError extends Error {
    /** HTTP status preserved by every scoped read route, including packet and storage conflicts. */
    status;
    /** Distinguish a visible stale packet revision from a grant or provider-binding change. */
    reason;
    /** Retain the distinct revision conflict after a live grant and packet-audience check. */
    constructor(status, reason = 'project_access') {
        super(status === 404 ? 'Project not found' : status === 403 ? 'This project is shared as view-only.'
            : reason === 'packet_revision' ? 'Packet revision changed; refresh the current revision.' : 'Project access changed; retry the read.');
        this.name = 'ProjectReadError';
        this.status = status;
        this.reason = reason;
    }
}
/** Map scoped authorization failures consistently before any route-specific provider fallback. */
export function projectAccessFailure(error) {
    if (!(error instanceof ProjectReadError))
        return undefined;
    return { status: error.status, body: { error: error.message }, reason: error.reason };
}
/** Safe reasons when an observational read cannot establish all configured item folders. */
export class ProjectInventoryPreflightError extends Error {
    /** Machine-readable inventory check, with no warning payloads or extension identities. */
    code;
    /** Preserve the private diagnostic meaning while keeping the message free of tracker metadata. */
    constructor(code) {
        super(code === 'inventory_settings_warning' ? 'Cannot establish the complete item-folder inventory.'
            : 'Cannot establish all item folders without activating extensions.');
        this.name = 'ProjectInventoryPreflightError';
        this.code = code;
    }
}
/** Explain a list that pm refuses since 2026.12.30 instead of leaving items out. Viewers get no names of the tracker. */
export function incompleteListFailure(error, mayEdit) {
    if (!(error instanceof PmCliError) || error.code !== 'list_source_incomplete')
        return undefined;
    if (!mayEdit) {
        return { code: 'project_list_incomplete', error: 'Some items of this project have an item type that is not set up, so its items cannot be shown. People who can edit the project can solve this.' };
    }
    // pm names the folders only in its message: "... not registered (plants: 2, trees: 1)."
    const named = /not registered \((.+)\)\.?$/.exec(error.message)?.[1] ?? '';
    const folders = named.split(', ').map(part => /^(.+): (\d+)$/.exec(part)).filter(match => match !== null)
        .map(([, folder, items]) => ({ folder: folder, items: Number(items) }));
    const where = folders.length ? ` (${folders.map(({ folder, items }) => `${items} in the folder ${folder}`).join(', ')})` : '';
    return {
        code: 'project_list_incomplete', folders,
        error: `Some items have an item type that is not set up${where}, so the items of this project cannot be shown. `
            + 'Add the type again on the Config page under Custom Schema Types with the same folder, or install the package that brings it.',
    };
}
//# sourceMappingURL=project-read-error.js.map