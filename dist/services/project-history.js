import { EXIT_CODE, getHistoryPath, getWorkspaceHistoryPath, locateItem, normalizeItemId, PmCliError, readHistorySnapshot, readSettings, resolveItemTypeRegistry, WORKSPACE_HISTORY_ID } from '@unbrained/pm-cli/sdk';
/** An admitted page or packet must not cover more serialized history than this. */
export const PROJECT_HISTORY_MAX_BYTES = 16 * 1024 * 1024;
/** The SDK tolerates legacy objects. Web consumers require a complete, usable physical stream. */
function validateEntries(entries) {
    for (const entry of entries) {
        if (typeof entry.ts !== 'string' || typeof entry.op !== 'string' || typeof entry.author !== 'string'
            || !Array.isArray(entry.patch) || entry.patch.some(part => !part || typeof part.path !== 'string'
            || !['add', 'remove', 'replace', 'move', 'copy', 'test'].includes(part.op)
            || ((part.op === 'move' || part.op === 'copy') ? typeof part.from !== 'string'
                : part.op !== 'remove' && !Object.hasOwn(part, 'value'))))
            throw new Error('Invalid project history entry');
    }
}
/** Read one selected stream through the SDK; this neither provisions a stream nor uses a derived event index. */
export async function readDirectoryHistory(pmRoot, id, timeline = false) {
    const workspace = id.trim() === WORKSPACE_HISTORY_ID;
    if (timeline && !workspace) {
        const settings = await readSettings(pmRoot);
        const normalized = normalizeItemId(id, settings.id_prefix);
        const located = await locateItem(pmRoot, normalized, settings.id_prefix, settings.item_format, resolveItemTypeRegistry(settings, null).type_to_folder);
        id = located?.id ?? normalized;
        const snapshot = await readExactHistory(pmRoot, id);
        if (snapshot)
            return snapshot;
        if (located && settings.history.missing_stream !== 'strict_error')
            throw new Error('Project history unavailable');
    }
    else {
        const snapshot = await readExactHistory(pmRoot, workspace ? WORKSPACE_HISTORY_ID : id);
        if (snapshot)
            return snapshot;
        if (!timeline)
            return { entries: [], bytes: 0 };
    }
    throw new PmCliError('Item history not found', EXIT_CODE.NOT_FOUND);
}
/** Defer path resolution, JSONL parsing and physical entry order to the published SDK. */
async function readExactHistory(pmRoot, id) {
    const file = id === WORKSPACE_HISTORY_ID ? getWorkspaceHistoryPath(pmRoot) : getHistoryPath(pmRoot, id);
    const snapshot = await readHistorySnapshot(file, id);
    if (!snapshot.raw_bytes)
        return undefined;
    validateEntries(snapshot.entries);
    return { entries: snapshot.entries, bytes: snapshot.raw_bytes.byteLength };
}
//# sourceMappingURL=project-history.js.map