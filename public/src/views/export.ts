// ═══════════════════════════════════════════════════════════════
// EXPORT / IMPORT VIEW
// ═══════════════════════════════════════════════════════════════
import { state } from '../state.js';
import { api } from '../api.js';
import { escHtml } from '../utils.js';
import { toast } from '../components/toast.js';
import { loadItemsBadge } from './projects.js';
import { parseYamlItems, yamlItems } from '../yaml.js';

/** Renders the export and import panel for the current project: JSON/CSV/YAML export buttons and a file picker for importing a JSON or YAML file. */
export async function renderExportView(): Promise<void> {
  const el = document.getElementById('content-export');
  if (!el) return;
  if (!state.currentProject) { el.innerHTML = '<div class="empty-state"><div class="empty-state-text">No project selected</div></div>'; return; }
  el.innerHTML = `
    <div class="page-header">
      <div><div class="page-title">Export &amp; Import</div><div class="page-subtitle">${escHtml(state.currentProject.name)}</div></div>
    </div>
    <div style="max-width:600px;display:flex;flex-direction:column;gap:16px">
      <div class="export-card">
        <div class="export-card-icon">📥</div>
        <div class="export-card-info">
          <div class="export-card-title">Export as JSON</div>
          <div class="export-card-desc">Download all items with full metadata, body, tags, and all available fields</div>
        </div>
        <button class="btn btn-primary btn-sm" onclick="window.__app.exportData('json')"><span>Export JSON</span></button>
      </div>
      <div class="export-card">
        <div class="export-card-icon">📊</div>
        <div class="export-card-info">
          <div class="export-card-title">Export as CSV</div>
          <div class="export-card-desc">Download items as a spreadsheet-compatible CSV file (includes body, parent, estimate)</div>
        </div>
        <button class="btn btn-secondary btn-sm" onclick="window.__app.exportData('csv')"><span>Export CSV</span></button>
      </div>
      <div class="export-card">
        <div class="export-card-icon">📋</div>
        <div class="export-card-info">
          <div class="export-card-title">Export as YAML</div>
          <div class="export-card-desc">Download items as a human-readable YAML file with all available fields</div>
        </div>
        <button class="btn btn-secondary btn-sm" onclick="window.__app.exportData('yaml')"><span>Export YAML</span></button>
      </div>
      <hr class="section-divider">
      <div class="export-card">
        <div class="export-card-icon">📤</div>
        <div class="export-card-info">
          <div class="export-card-title">Import from JSON or YAML</div>
          <div class="export-card-desc">Upload a previously exported JSON or YAML file to add items to this project (max 500 items)</div>
        </div>
        <label class="btn btn-secondary btn-sm" style="cursor:pointer">
          <span>Choose File</span>
          <input type="file" accept=".json,.yaml,.yml" style="display:none" onchange="window.__app.importData(this.files[0])">
        </label>
      </div>
      <div id="export-status" style="display:none"></div>
    </div>`;
}

/** Exports the current project's items in the given format ("csv" via the server export endpoint, "json" or "yaml" assembled client-side from the full list), then triggers a browser download and reports the count. */
export async function exportData(format: string): Promise<void> {
  const statusEl = document.getElementById('export-status');
  if (!state.currentProject || !statusEl) return;
  statusEl.style.display = '';
  statusEl.innerHTML = '<div class="loading-state" style="padding:16px"><div class="loading-spinner"></div></div>';
  try {
    // Use server-side export endpoint which fetches --full --include-body data
    const projectId = state.currentProject.id;
    const slug = state.currentProject.slug;
    const exportedAt = new Date().toISOString();

    if (format === 'csv') {
      // Fetch via the dedicated server-side export endpoint for CSV
      const resp = await fetch(`/api/projects/${encodeURIComponent(projectId)}/pm/export?format=csv`, {
        credentials: 'include',
      });
      if (!resp.ok) {
        const err = await resp.json().catch(() => ({ error: 'Export failed' })) as { error?: string };
        throw new Error(err.error || `Export failed (${resp.status})`);
      }
      const content = await resp.text();
      const lineCount = content.split('\n').length - 1; // subtract header
      downloadFile(content, `${slug}-items.csv`, 'text/csv');
      statusEl.innerHTML = `<div style="color:var(--app-status-closed);font-size:13px;padding:12px">✓ Exported ${lineCount} items as CSV</div>`;
      toast(`Exported ${lineCount} items as CSV`, 'success');
      return;
    }

    // For JSON/YAML: fetch from list-all with all fields, then format client-side
    const data = await api('GET', `/projects/${projectId}/pm/list-all?limit=9999&fields=all`);
    const items = (data as { items?: unknown[] }).items || [];
    if (items.length === 0) { statusEl.innerHTML = '<div style="color:var(--app-text-muted);font-size:13px;padding:12px">No items to export</div>'; return; }

    let content: string, filename: string, mime: string;

    if (format === 'yaml') {
      const header = `# pm-web export\n# project: ${state.currentProject.name.replace(/\s+/g, ' ')}\n# exported_at: ${exportedAt}\n# version: "2.0"\n`;
      content = header + yamlItems(items as Record<string, unknown>[]);
      filename = `${slug}-items.yaml`;
      mime = 'text/yaml';
    } else {
      content = JSON.stringify({ exportedAt, project: state.currentProject.name, version: '2.0', items }, null, 2);
      filename = `${slug}-items.json`;
      mime = 'application/json';
    }
    downloadFile(content, filename, mime);
    statusEl.innerHTML = `<div style="color:var(--app-status-closed);font-size:13px;padding:12px">✓ Exported ${items.length} items as ${format.toUpperCase()}</div>`;
    toast(`Exported ${items.length} items`, 'success');
  } catch(err: unknown) {
    statusEl.innerHTML = `<div style="color:var(--app-status-blocked);font-size:13px;padding:12px">Export failed. ${escHtml(err instanceof Error ? err.message : String(err))} Try again.</div>`;
  }
}

/** Triggers a browser download of the given text content as a Blob with the supplied filename and MIME type. */
function downloadFile(content: string, filename: string, mime: string): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

// Parse a minimal YAML items list into an array of objects
// Handles the pm-web export YAML format (flat key: value under "- " list items)
/** Reads a JSON or YAML file, parses up to 500 item records, maps recognized fields, POSTs them to the project import endpoint, and reports how many were created versus failed. */
export async function importData(file: File): Promise<void> {
  if (!file || !state.currentProject) return;
  const statusEl = document.getElementById('export-status');
  if (!statusEl) return;
  statusEl.style.display = '';
  statusEl.innerHTML = '<div class="loading-state" style="padding:16px"><div class="loading-spinner"></div></div>';
  try {
    const text = await file.text();
    const name = file.name.toLowerCase();
    let rawItems: unknown[] = [];

    if (name.endsWith('.yaml') || name.endsWith('.yml')) {
      rawItems = parseYamlItems(text);
      if (rawItems.length === 0) throw new Error('No items found in YAML file. Make sure the file has an "items:" list.');
    } else {
      // JSON
      const data = JSON.parse(text) as unknown;
      rawItems = Array.isArray(data) ? data : (Array.isArray((data as { items?: unknown[] }).items) ? (data as { items: unknown[] }).items : []);
      if (rawItems.length === 0) throw new Error('No items found in JSON file');
    }

    if (rawItems.length > 500) { throw new Error(`File contains ${rawItems.length} items — maximum is 500 per import`); }

    const items = rawItems.map((item: unknown) => {
      const i = item as Record<string, unknown>;
      const mapped: Record<string, string> = {
        title: String(i['title'] || 'Imported item'),
        type: String(i['type'] || 'Task'),
        priority: String(i['priority'] ?? 3),
      };
      if (i['description']) mapped['description'] = String(i['description']);
      if (i['status']) mapped['status'] = String(i['status']);
      if (i['tags']) mapped['tags'] = Array.isArray(i['tags']) ? (i['tags'] as string[]).join(',') : String(i['tags']);
      if (i['deadline']) mapped['deadline'] = String(i['deadline']);
      if (i['assignee']) mapped['assignee'] = String(i['assignee']);
      if (i['sprint']) mapped['sprint'] = String(i['sprint']);
      if (i['release']) mapped['release'] = String(i['release']);
      if (i['body']) mapped['body'] = String(i['body']);
      if (i['parent']) mapped['parent'] = String(i['parent']);
      if (i['estimate']) mapped['estimate'] = String(i['estimate']);
      return mapped;
    });

    const result = await api('POST', `/projects/${state.currentProject.id}/pm/import`, { items }) as { created?: string[]; errors?: string[]; total?: number };
    const created = result.created?.length ?? 0;
    const failed = result.errors?.length ?? 0;
    statusEl.innerHTML = `<div style="padding:12px;font-size:13px"><span style="color:var(--app-status-closed)">✓ Imported ${created} items</span>${failed ? `<span style="color:var(--app-status-blocked);margin-left:12px">✗ ${failed} failed</span>` : ''}</div>`;
    toast(`Imported ${created} items`, 'success');
    void loadItemsBadge();
  } catch(err: unknown) {
    statusEl.innerHTML = `<div style="color:var(--app-status-blocked);font-size:13px;padding:12px">Import failed. ${escHtml(err instanceof Error ? err.message : String(err))} Try again.</div>`;
  }
}
