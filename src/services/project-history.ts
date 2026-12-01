import { createHash } from 'node:crypto';
import { realpath, stat } from 'node:fs/promises';
import { AgentContextError } from '../agent-context.ts';
import { EXIT_CODE, getHistoryPath, getWorkspaceHistoryPath, locateItem, normalizeItemId, PmCliError, readHistoryEntries, readHistorySnapshot, readSettings, resolveItemTypeRegistry, WORKSPACE_HISTORY_ID, type HistoryEntry } from '@unbrained/pm-cli/sdk';

/** Exact selected streams and the opaque grant/storage identity used in resume cursors. */
export interface ProjectHistoryReader {
  readonly historyScope: string;
  entries(item: string): Promise<HistoryEntry[]>;
  assertCurrent?(): Promise<void>;
}

/** Read one exact, publisher-selected stream, including history retained after deleting the item. */
export function directoryHistoryEntries(pmRoot: string, item: string): Promise<HistoryEntry[]> {
  return readHistoryEntries(getHistoryPath(pmRoot, item), item);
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
  const admitted = await capture();
  const assertCurrent = async () => {
    const current = await capture().catch(() => undefined);
    if (current?.identity !== admitted.identity) throw new AgentContextError('reorientation_required', 'The selected tracker changed. Inspect the current sources and admit a fresh baseline.', 409);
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

/** Resolve supported browser aliases with the SDK and read its history without provisioning missing streams. */
export async function directoryTimeline(pmRoot: string, id: string): Promise<HistoryEntry[]> {
  const workspace = id.trim() === WORKSPACE_HISTORY_ID;
  const settings = await readSettings(pmRoot);
  const normalized = workspace ? WORKSPACE_HISTORY_ID : normalizeItemId(id, settings.id_prefix);
  const folders = resolveItemTypeRegistry(settings, null).type_to_folder;
  const located = workspace ? null : await locateItem(pmRoot, normalized, settings.id_prefix, settings.item_format, folders);
  const subject = located?.id ?? normalized;
  const snapshot = await readHistorySnapshot(workspace ? getWorkspaceHistoryPath(pmRoot) : getHistoryPath(pmRoot, subject), subject);
  if (snapshot.raw === null) {
    if (located) throw new Error('Item history stream unavailable');
    throw new PmCliError('Item history not found', EXIT_CODE.NOT_FOUND);
  }
  return snapshot.entries;
}
