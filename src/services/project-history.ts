import { createHash } from 'node:crypto';
import { realpath, stat } from 'node:fs/promises';
import { AgentContextError } from '../agent-context.ts';
import { assertInitializedTracker, EXIT_CODE, getHistoryPath, getWorkspaceHistoryPath, locateItem, normalizeItemId, PmCliError, readHistoryEntries, readHistorySnapshot, readSettings, resolveItemTypeRegistry, WORKSPACE_HISTORY_ID, type HistoryEntry } from '@unbrained/pm-cli/sdk';

const PATCH_OPERATIONS = new Set(['add', 'remove', 'replace', 'move', 'copy', 'test']);

/** Exact selected streams and the opaque grant/storage identity used in resume cursors. */
export interface ProjectHistoryReader {
  readonly historyScope: string;
  entries(item: string): Promise<HistoryEntry[]>;
  assertCurrent?(): Promise<void>;
}

/** Exact workspace history has a reserved stream and requires no item lookup. */
export function isWorkspaceTimeline(id: string): boolean {
  return id.trim() === WORKSPACE_HISTORY_ID;
}

/** Validate every decoded row before projecting or hashing any portion of a stream. */
function checkedEntries(entries: HistoryEntry[]): HistoryEntry[] {
  for (const entry of entries) {
    if (!entry || typeof entry.ts !== 'string' || typeof entry.op !== 'string' || typeof entry.author !== 'string'
      || !Array.isArray(entry.patch) || entry.patch.some(part => !part || !PATCH_OPERATIONS.has(part.op) || typeof part.path !== 'string'
        || (part.from !== undefined && typeof part.from !== 'string'))) {
      throw new Error('Invalid history entry in the selected stream');
    }
  }
  return entries;
}

/** Read one exact, publisher-selected stream, including history retained after deleting the item. */
export async function directoryHistoryEntries(pmRoot: string, item: string): Promise<HistoryEntry[]> {
  await assertInitializedTracker(pmRoot);
  return checkedEntries(await readHistoryEntries(getHistoryPath(pmRoot, item), item));
}

/**
 * Bind the legacy explicit-root service entry point to a physical directory too.
 * Native dev/inode values can exceed JavaScript's safe integer range.
 */
export async function bindDirectoryHistory(root: string) {
  const capture = async () => {
    const tracker = await realpath(root);
    const { dev, ino } = await stat(tracker, { bigint: true });
    return { tracker, identity: JSON.stringify([tracker, dev.toString(), ino.toString()]) };
  };
  await assertInitializedTracker(root);
  const admitted = await capture();
  const assertCurrent = async () => {
    const unavailable = await assertInitializedTracker(admitted.tracker).then(() => undefined, (error: unknown) => ({ error }));
    const current = await capture().catch(() => undefined);
    if (current?.identity !== admitted.identity) throw new AgentContextError('reorientation_required', 'The selected tracker changed. Inspect the current sources and admit a fresh baseline.', 409);
    if (unavailable) throw unavailable.error;
  };
  return {
    historyScope: createHash('sha256').update(admitted.identity).digest('hex'),
    assertCurrent,
    async entries(item: string) {
      await assertCurrent();
      return directoryHistoryEntries(admitted.tracker, item);
    },
  };
}

/** Read an existing timeline without provisioning a missing stream. */
async function readTimeline(historyPath: string, subject: string, itemExists: boolean): Promise<HistoryEntry[]> {
  const snapshot = await readHistorySnapshot(historyPath, subject);
  if (snapshot.raw === null) {
    if (itemExists) throw new Error('Item history stream unavailable');
    throw new PmCliError('Item history not found', EXIT_CODE.NOT_FOUND);
  }
  return checkedEntries(snapshot.entries);
}

/** Resolve supported browser aliases only when the history subject is an item. */
export async function directoryTimeline(pmRoot: string, id: string): Promise<HistoryEntry[]> {
  await assertInitializedTracker(pmRoot);
  if (isWorkspaceTimeline(id)) return readTimeline(getWorkspaceHistoryPath(pmRoot), WORKSPACE_HISTORY_ID, false);
  const settings = await readSettings(pmRoot);
  const normalized = normalizeItemId(id, settings.id_prefix);
  const historyPath = getHistoryPath(pmRoot, normalized);
  const folders = resolveItemTypeRegistry(settings, null).type_to_folder;
  const located = await locateItem(pmRoot, normalized, settings.id_prefix, settings.item_format, folders);
  if (located && located.id !== normalized) return readTimeline(getHistoryPath(pmRoot, located.id), located.id, true);
  return readTimeline(historyPath, normalized, located !== null);
}
