import { EXIT_CODE, getHistoryPath, getWorkspaceHistoryPath, locateItem, normalizeItemId, PmCliError, readHistorySnapshot, readSettings, resolveItemTypeRegistry, WORKSPACE_HISTORY_ID, type HistoryEntry } from '@unbrained/pm-cli/sdk';

/** Legacy SDK entries retain an omitted patch as an absent property for prefix hashing. */
export type ProjectHistoryEntry = Omit<HistoryEntry, 'patch'> & { patch?: HistoryEntry['patch'] };

/** Exact entries and the byte count from one authoritative SDK snapshot. */
export interface ProjectHistorySnapshot {
  entries: ProjectHistoryEntry[];
  bytes: number;
}

/** Malformed authoritative history must never produce a partial page or advance a cursor. */
export class ProjectHistoryMalformedError extends Error {
  readonly code = 'history_invalid_entry';
  readonly remedy = 'Ask a project operator to verify the retained history, then retry.';
  /** Publish only a fixed error category, never source text or tracker coordinates. */
  constructor() {
    super('Project history contains an invalid entry.');
    this.name = 'ProjectHistoryMalformedError';
  }
}

/** Accept an absent legacy patch, but validate any diff that the SDK returned. */
function validateEntries(entries: ProjectHistoryEntry[]): void {
  for (const entry of entries) {
    if (typeof entry.ts !== 'string' || typeof entry.op !== 'string' || typeof entry.author !== 'string'
      || (Object.hasOwn(entry, 'patch') && (!Array.isArray(entry.patch) || entry.patch.some(part => !part || typeof part.path !== 'string'
        || !['add', 'remove', 'replace', 'move', 'copy', 'test'].includes(part.op)
        || ((part.op === 'move' || part.op === 'copy') ? typeof part.from !== 'string'
          : part.op !== 'remove' && !Object.hasOwn(part, 'value')))))) throw new ProjectHistoryMalformedError();
  }
}

/** Read one selected stream through the SDK; this neither provisions a stream nor uses a derived event index. */
export async function readDirectoryHistory(pmRoot: string, id: string, timeline = false): Promise<ProjectHistorySnapshot> {
  const workspace = id.trim() === WORKSPACE_HISTORY_ID;
  if (timeline && !workspace) {
    const settings = await readSettings(pmRoot);
    const normalized = normalizeItemId(id, settings.id_prefix);
    const exact = await readExactHistory(pmRoot, normalized);
    if (exact) return exact;
    // Resolve only the requested alias and missing-stream policy. A known stream never needs item folders.
    const located = await locateItem(pmRoot, normalized, settings.id_prefix, settings.item_format, resolveItemTypeRegistry(settings, null).type_to_folder);
    if (located && located.id !== normalized) {
      const alias = await readExactHistory(pmRoot, located.id);
      if (alias) return alias;
    }
    if (located && settings.history.missing_stream !== 'strict_error') throw new Error('Project history unavailable');
  } else {
    const snapshot = await readExactHistory(pmRoot, workspace ? WORKSPACE_HISTORY_ID : id);
    if (snapshot) return snapshot;
    if (!timeline) return { entries: [], bytes: 0 };
  }
  throw new PmCliError('Item history not found', EXIT_CODE.NOT_FOUND);
}

/** Defer path resolution, JSONL parsing and physical entry order to the published SDK. */
async function readExactHistory(pmRoot: string, id: string): Promise<ProjectHistorySnapshot | undefined> {
  const file = id === WORKSPACE_HISTORY_ID ? getWorkspaceHistoryPath(pmRoot) : getHistoryPath(pmRoot, id);
  const snapshot = await readHistorySnapshot(file, id).catch((error: unknown) => {
    if (error instanceof PmCliError && ['history_json_invalid', 'history_record_invalid', 'history_merge_conflict_markers_detected'].includes(error.code ?? '')) {
      throw new ProjectHistoryMalformedError();
    }
    throw error;
  });
  if (!snapshot.raw_bytes) return undefined;
  validateEntries(snapshot.entries);
  return { entries: snapshot.entries, bytes: snapshot.raw_bytes.byteLength };
}
