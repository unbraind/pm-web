import { api } from '../api.js';
import { toast } from '../components/toast.js';
import type { HistoryRepairResponse } from '../api-types.js';
import { renderHealthView } from './reports.js';

/** Runs item history repair (or a dry-run preview) via the project's history-repair endpoint and toasts a summary of entries scanned, rehashed, and patched, including verification failures. */
export async function repairItemHistory(projectId: string, itemId: string, dryRun: boolean): Promise<void> {
  try {
    const data = await api<HistoryRepairResponse & { queued?: boolean }>('POST', `/projects/${projectId}/pm/items/${encodeURIComponent(itemId)}/history-repair`, { dryRun });
    if (data.queued) {
      toast(`No connection: ${itemId} was not checked yet. ${dryRun ? 'Ask for the preview again later.' : 'The repair starts when the connection is back.'}`, 'info');
      return;
    }
    // `pm history-repair --json` carries no prose field, so summarise the counts
    // it does return rather than dumping the whole payload into the toast.
    const h = data.history;
    const parts = [
      `${h?.entries_scanned ?? 0} scanned`,
      ...(h?.entries_rehashed ? [`${h.entries_rehashed} rehashed`] : []),
      ...(h?.entries_patch_repaired ? [`${h.entries_patch_repaired} patched`] : []),
      ...(h?.reconciled_with_item ? ['reconciled with item'] : []),
    ];
    if (dryRun) {
      toast(
        data.changed
          ? `Dry run for ${itemId}: drift found — ${parts.join(', ')}`
          : `Dry run for ${itemId}: no drift (${parts.join(', ')})`,
        'info',
      );
    } else if (h?.verify_ok === false) {
      toast(`History repaired for ${itemId} but verification failed: ${(h.verify_errors ?? []).join('; ') || 'unknown error'}`, 'error');
    } else {
      toast(`History repaired for ${itemId} — ${parts.join(', ')}`, 'success');
    }
    if (!dryRun) void renderHealthView();
  } catch(err: unknown) {
    toast(`Repair failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
  }
}
