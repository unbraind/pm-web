// ═══════════════════════════════════════════════════════════════
// GITHUB VIEW
// ═══════════════════════════════════════════════════════════════
import { state } from '../state.js';
import { api } from '../api.js';
import { escHtml, resetButton, showError } from '../utils.js';
import { confirmDialog } from '../components/modals.js';
import { toast } from '../components/toast.js';
import { loadItemsBadge } from './projects.js';
import type { GitHubImportResponse, GitHubIssuesResponse, GitHubIssueRow, GitHubItemLink, GitHubPushResponse, GitHubRepoResponse, ListResponse } from '../api-types.js';

/** Renders a styled result box with a title header and inner HTML body, used
 * by the push and import result displays. */
function githubResultBox(title: string, bodyHtml: string): string {
  return `<div style="background:var(--app-bg-card2);border:1px solid var(--app-border);border-radius:var(--app-radius);padding:12px">
    <div style="font-size:12px;font-weight:600;color:var(--app-text-muted);text-transform:uppercase;letter-spacing:0.5px;margin-bottom:8px">${title}</div>
    ${bodyHtml}
  </div>`;
}

/** Toast the result of a GitHub push or import operation with a count and any
 * errors, matching the pluralisation and error-count format both share. Issues
 * that GitHub did not confirm as closed are named, too. */
function githubOpToast(verb: string, noun: string, count: number, errors: string[], unconfirmed: string[] = []): void {
  const remarks = [...(errors.length ? [`${errors.length} error${errors.length !== 1 ? 's' : ''}`] : []), ...(unconfirmed.length ? [`${unconfirmed.length} not confirmed as closed`] : [])];
  toast(`${verb} ${count} ${noun}${count!==1?'s':''}${remarks.length?` (${remarks.join(', ')})`:''}`, remarks.length ? 'info' : 'success');
}

/** Show result HTML in a result element, making it visible. No-op when null. */
function showResultEl(el: HTMLElement | null, html: string): void {
  if (el) { el.style.display = ''; el.innerHTML = html; }
}

/**
 * Renders the GitHub integration page for the current project: a header, a
 * token-required prompt when the user has no GitHub token, and otherwise the
 * linked-repository content fetched from the API.
 */
export async function renderGitHubView(): Promise<void> {
  const el = document.getElementById('content-github');
  if (!el) return;
  if (!state.currentProject) { el.innerHTML = '<div class="empty-state"><div class="empty-state-text">No project selected</div></div>'; return; }

  el.innerHTML = `
    <div class="page-header">
      <div><div class="page-title">GitHub Integration</div><div class="page-subtitle">${escHtml(state.currentProject.name)}</div></div>
      <div class="page-actions"><button class="btn btn-secondary btn-sm" onclick="window.__app.renderGitHubView()">↺ Refresh</button></div>
    </div>
    <div id="github-content"><div class="loading-state"><div class="loading-spinner"></div></div></div>`;

  if (!state.user?.has_github_token) {
    const contentEl = document.getElementById('github-content');
    if (contentEl) contentEl.innerHTML = `
      <div class="card">
        <div class="card-body">
          <div style="display:flex;align-items:center;gap:10px;padding:12px;background:var(--pm-stamp-wash);border:1px solid var(--pm-stamp-wash);border-radius:var(--app-radius);margin-bottom:16px">
            <span style="font-size:16px">⚠</span>
            <div>
              <div style="font-size:13px;font-weight:500;color:var(--pm-stamp)">GitHub token required</div>
              <div style="font-size:12px;color:var(--app-text-secondary);margin-top:2px">Add a GitHub token in <a href="#" onclick="window.__app.showView('settings');return false" style="color:var(--app-accent)">Settings</a> first to use GitHub integration.</div>
            </div>
          </div>
        </div>
      </div>`;
    return;
  }

  try {
    const data = await api<GitHubRepoResponse>('GET',`/projects/${state.currentProject.id}/github`);
    renderGitHubContent(data);
  } catch(err: unknown) {
    const contentEl = document.getElementById('github-content');
    if (contentEl) contentEl.innerHTML = `<div class="empty-state"><div class="empty-state-text">Could not load this view. ${escHtml(err instanceof Error ? err.message : String(err))} Try again.</div></div>`;
  }
}

/**
 * Builds the HTML for the integration page from the repository response: a
 * link panel with owner and repo inputs (plus an unlink control when linked),
 * and import/export panels shown only while a repository is linked.
 *
 * @param data - repository link response describing the current integration
 *   state.
 */
function renderGitHubContent(data: GitHubRepoResponse): void {
  const linked = data.linked;
  const owner = data.owner || '';
  const repo = data.repo || '';

  const tokenBanner = !state.user?.has_github_token ? `
    <div style="display:flex;align-items:center;gap:10px;padding:12px;background:var(--pm-stamp-wash);border:1px solid var(--pm-stamp-wash);border-radius:var(--app-radius);margin-bottom:16px">
      <span style="font-size:16px">⚠</span>
      <div style="font-size:13px;color:var(--app-text-secondary)">Add a GitHub token in <a href="#" onclick="window.__app.showView('settings');return false" style="color:var(--app-accent)">Settings</a> first</div>
    </div>` : '';

  const linkPanel = `
    <div class="card" style="margin-bottom:16px">
      <div class="card-header"><div class="card-title">${linked ? 'Linked Repository' : 'Link GitHub Repository'}</div></div>
      <div class="card-body">
        ${tokenBanner}
        ${linked ? `
          <div style="display:flex;align-items:center;gap:10px;margin-bottom:16px">
            <span style="font-size:20px">⊙</span>
            <div>
              <div style="font-size:14px;font-weight:600">${escHtml(owner)}/${escHtml(repo)}</div>
              <div style="font-size:12px;color:var(--app-text-muted)">Linked GitHub repository</div>
            </div>
            <button class="btn btn-danger btn-sm" style="margin-left:auto" onclick="window.__app.unlinkGitHubRepo()">Unlink</button>
          </div>
          <hr class="section-divider">` : ''}
        <div class="two-col" style="margin-bottom:12px">
          <div class="form-group" style="margin-bottom:0">
            <label class="form-label">Owner / Organization</label>
            <input class="form-input" id="gh-owner" type="text" placeholder="octocat" value="${escHtml(owner)}">
          </div>
          <div class="form-group" style="margin-bottom:0">
            <label class="form-label">Repository Name</label>
            <input class="form-input" id="gh-repo" type="text" placeholder="hello-world" value="${escHtml(repo)}">
          </div>
        </div>
        <div class="form-error" id="gh-link-error" style="display:none"></div>
        <button class="btn btn-primary btn-sm" id="gh-link-btn" onclick="window.__app.linkGitHubRepo()"><span>${linked ? 'Update Link' : 'Link repository'}</span></button>
      </div>
    </div>`;

  const syncPanels = linked ? `
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:16px;margin-bottom:16px" class="github-sync-grid">
      <div class="card">
        <div class="card-header">
          <div class="card-title">↓ Import from GitHub</div>
          <button class="btn btn-secondary btn-sm" onclick="window.__app.loadGitHubIssues()">↺ Load Issues</button>
        </div>
        <div class="card-body">
          <div id="github-issues-list">
            <div style="color:var(--app-text-muted);font-size:13px">Click "Load Issues" to fetch open GitHub issues.</div>
          </div>
          <div id="github-import-result" style="margin-top:12px;display:none"></div>
        </div>
      </div>
      <div class="card">
        <div class="card-header">
          <div class="card-title">↑ Export to GitHub</div>
          <button class="btn btn-secondary btn-sm" onclick="window.__app.loadItemsForPush()">↺ Load Items</button>
        </div>
        <div class="card-body">
          <div id="github-push-list">
            <div style="color:var(--app-text-muted);font-size:13px">Click "Load Items" to select pm items to push as GitHub issues.</div>
          </div>
          <div id="github-push-result" style="margin-top:12px;display:none"></div>
        </div>
      </div>
    </div>` : '';

  const contentEl = document.getElementById('github-content');
  if (contentEl) contentEl.innerHTML = linkPanel + syncPanels;
}

/**
 * Reads the owner and repo inputs, validates both, and PATCHes them onto the
 * current project's link, then refreshes the view. Surfaces validation and
 * server errors inline.
 */
export async function linkGitHubRepo(): Promise<void> {
  const owner = (document.getElementById('gh-owner') as HTMLInputElement | null)?.value?.trim() || '';
  const repo = (document.getElementById('gh-repo') as HTMLInputElement | null)?.value?.trim() || '';
  const errEl = document.getElementById('gh-link-error') as HTMLElement | null;
  const btn = document.getElementById('gh-link-btn') as HTMLButtonElement | null;
  if (errEl) errEl.style.display = 'none';
  if (!owner || !repo) { if (errEl) { errEl.textContent = 'Owner and repository name are required'; errEl.style.display = 'block'; } return; }
  if (btn) { btn.disabled = true; const sp = btn.querySelector('span'); if (sp) sp.textContent = 'Linking…'; }
  try {
    await api('PATCH',`/projects/${state.currentProject!.id}/github`,{owner,repo});
    toast('Repository linked','success');
    renderGitHubView();
  } catch(err: unknown) {
    showError(errEl, err);
    resetButton(btn, 'Link repository');
  }
}

/**
 * Confirms, then disables the integration for the current project by
 * clearing the linked owner and repo, and refreshes the view.
 */
export function unlinkGitHubRepo(): void {
  confirmDialog('Unlink Repository?', 'GitHub integration will be disabled for this project.', async () => {
    try {
      await api('PATCH',`/projects/${state.currentProject!.id}/github`,{owner:'',repo:''});
      toast('Repository unlinked','success');
      renderGitHubView();
    } catch(err: unknown) { toast(err instanceof Error ? err.message : String(err),'error'); }
  });
}

/**
 * Fetches the repository's open issues and renders them as selectable
 * checkboxes with select-all and import controls, or an empty message when
 * none are found.
 */
export async function loadGitHubIssues(): Promise<void> {
  const el = document.getElementById('github-issues-list');
  if (!el) return;
  el.innerHTML = '<div class="loading-state"><div class="loading-spinner"></div></div>';
  try {
    const data = await api<GitHubIssuesResponse>('GET',`/projects/${state.currentProject!.id}/github/issues`);
    const issues: GitHubIssueRow[] = data.issues || [];
    if (issues.length === 0) {
      el.innerHTML = '<div style="color:var(--app-text-muted);font-size:13px">No open issues found in this repository.</div>';
      return;
    }
    el.innerHTML = `
      <div style="margin-bottom:12px;display:flex;align-items:center;justify-content:space-between">
        <div style="font-size:12px;color:var(--app-text-muted)">${issues.length} open issue${issues.length!==1?'s':''} — select to import</div>
        <div style="display:flex;gap:8px">
          <button class="btn btn-ghost btn-sm" onclick="window.__app.selectAllIssues(true)">Select All</button>
          <button class="btn btn-ghost btn-sm" onclick="window.__app.selectAllIssues(false)">None</button>
        </div>
      </div>
      <div style="display:flex;flex-direction:column;gap:4px;max-height:360px;overflow-y:auto;margin-bottom:12px">
        ${issues.map((i)=>`
          <label style="display:flex;align-items:flex-start;gap:10px;padding:8px 10px;background:var(--app-bg-card2);border:1px solid var(--app-border);border-radius:var(--app-radius);cursor:pointer;transition:none" onmouseover="this.style.borderColor='var(--app-border-light)'" onmouseout="this.style.borderColor='var(--app-border)'">
            <input type="checkbox" class="gh-issue-cb" data-number="${escHtml(String(i.number))}" style="margin-top:2px;accent-color:var(--app-accent)">
            <div style="flex:1;min-width:0">
              <div style="font-size:13px;font-weight:500">${escHtml(i.title||'')}</div>
              <div style="font-size:11px;color:var(--app-text-muted);margin-top:2px">#${escHtml(String(i.number))}${i.labels?.length?` · ${i.labels.map((l)=>escHtml(l.name)).join(', ')}`:''}</div>
            </div>
          </label>`).join('')}
      </div>
      <button class="btn btn-primary btn-sm" id="gh-import-btn" onclick="window.__app.importGitHubIssues()"><span>Import Selected</span></button>`;
  } catch(err: unknown) {
    el.innerHTML = `<div style="color:var(--app-status-blocked);font-size:13px">Could not load this view. ${escHtml(err instanceof Error ? err.message : String(err))} Try again.</div>`;
  }
}

/**
 * Checks or unchecks every issue checkbox in the import list.
 *
 * @param checked - whether to check or clear the boxes.
 */
export function selectAllIssues(checked: boolean): void {
  document.querySelectorAll('.gh-issue-cb').forEach(cb => { (cb as HTMLInputElement).checked = checked; });
}

/**
 * Fetches the project's items and their existing issue links, then renders
 * each item as a selectable checkbox annotated with a link to any
 * already-pushed issue and a per-row update control.
 *
 * @param keepSelection - whether items that are selected now stay selected.
 */
export async function loadItemsForPush(keepSelection = false): Promise<void> {
  const el = document.getElementById('github-push-list');
  if (!el) return;
  const selected = new Set(keepSelection ? Array.from(el.querySelectorAll<HTMLInputElement>('.gh-push-cb:checked'), cb => cb.dataset['itemId']) : []);
  el.innerHTML = '<div class="loading-state"><div class="loading-spinner"></div></div>';
  try {
    const [itemsData, linksData] = await Promise.all([
      api<ListResponse>('GET', `/projects/${state.currentProject!.id}/pm/list-all?limit=200`),
      api('GET', `/projects/${state.currentProject!.id}/github/links`) as Promise<{ links?: GitHubItemLink[] }>,
    ]);
    const items = itemsData.items || [];
    const links = linksData.links || [];
    const linkMap = new Map(links.map(l => [l.pm_item_id, l]));

    if (items.length === 0) {
      el.innerHTML = '<div style="color:var(--app-text-muted);font-size:13px">No open items in this project.</div>';
      return;
    }
    el.innerHTML = `
      <div style="margin-bottom:12px;display:flex;align-items:center;justify-content:space-between">
        <div style="font-size:12px;color:var(--app-text-muted)">${items.length} item${items.length!==1?'s':''} — select to push as issues</div>
        <div style="display:flex;gap:8px">
          <button class="btn btn-ghost btn-sm" onclick="window.__app.selectAllPushItems(true)">All</button>
          <button class="btn btn-ghost btn-sm" onclick="window.__app.selectAllPushItems(false)">None</button>
        </div>
      </div>
      <div style="display:flex;flex-direction:column;gap:4px;max-height:300px;overflow-y:auto;margin-bottom:12px">
        ${items.map((i) => {
          const link = linkMap.get(i.id);
          const linkedBadge = link ? `<a href="${escHtml(link.issue_url)}" target="_blank" rel="noopener" style="font-size:10px;color:var(--app-accent);margin-top:2px;display:block">#${link.issue_number} ↗</a>` : '';
          const updateBtn = link && !link.imported ? `<button class="btn btn-ghost btn-sm" style="font-size:10px;padding:2px 6px" onclick="window.__app.updateGitHubIssue('${escHtml(i.id)}')">Update</button>` : '';
          const hint = !link?.current ? ''
            : link.imported ? ' data-imported title="Imported from this repository. It can be pushed only after the original issue was deleted or moved."'
            : ' disabled title="Already on GitHub. Use Update to change the issue."';
          return `
          <label style="display:flex;align-items:flex-start;gap:10px;padding:8px 10px;background:var(--app-bg-card2);border:1px solid ${link ? 'var(--pm-graphite,var(--pm-stamp))' : 'var(--app-border)'};border-radius:var(--app-radius);cursor:pointer;transition:none">
            <input type="checkbox" class="gh-push-cb" data-item-id="${escHtml(i.id)}"${hint} style="margin-top:2px;accent-color:var(--app-accent)">
            <div style="flex:1;min-width:0">
              <div style="font-size:13px;font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${escHtml(i.title||i.id)}</div>
              <div style="font-size:11px;color:var(--app-text-muted);margin-top:1px">${escHtml(i.id)} · ${escHtml(i.type||'Task')} · ${escHtml(i.status||'open')}${linkedBadge}</div>
            </div>
            ${updateBtn}
          </label>`;
        }).join('')}
      </div>
      <button class="btn btn-primary btn-sm" id="gh-push-btn" onclick="window.__app.pushItemsToGitHub()"><span>Push to GitHub</span></button>`;
    el.querySelectorAll<HTMLInputElement>('.gh-push-cb:not(:disabled)').forEach(cb => { cb.checked = selected.has(cb.dataset['itemId']); });
  } catch(err: unknown) {
    el.innerHTML = `<div style="color:var(--app-status-blocked);font-size:13px">Could not load this view. ${escHtml(err instanceof Error ? err.message : String(err))} Try again.</div>`;
  }
}

/**
 * Checks or unchecks every push-candidate item checkbox in the export list,
 * leaving out items that already have an issue in the linked repository. A box
 * of such an item that was checked by hand stays checked.
 *
 * @param checked - whether to check or clear the boxes.
 */
export function selectAllPushItems(checked: boolean): void {
  document.querySelectorAll<HTMLInputElement>('.gh-push-cb:not(:disabled)').forEach(cb => {
    if (!checked || cb.dataset['imported'] === undefined) cb.checked = checked;
  });
}

/**
 * Pushes the checked items to GitHub as issues, toasts the count of created
 * and failed items, renders a results summary, and reloads the push list;
 * re-enables the button afterwards.
 */
export async function pushItemsToGitHub(): Promise<void> {
  const checked = Array.from(document.querySelectorAll('.gh-push-cb:checked'));
  if (checked.length === 0) { toast('Select at least one item to push', 'info'); return; }
  const itemIds = checked.map(cb => (cb as HTMLInputElement).dataset['itemId'] || '').filter(Boolean);
  const btn = document.getElementById('gh-push-btn') as HTMLButtonElement | null;
  if (btn) { btn.disabled = true; const sp = btn.querySelector('span'); if (sp) sp.textContent = `Pushing ${itemIds.length}…`; }
  const resultEl = document.getElementById('github-push-result');
  if (resultEl) resultEl.style.display = 'none';
  try {
    const data = await api<GitHubPushResponse>('POST', `/projects/${state.currentProject!.id}/github/push`, { itemIds });
    const pushed = data.pushed || [];
    const errors = data.errors || [];
    const unconfirmed = data.unconfirmed || [];
    githubOpToast('Pushed', 'item', pushed.length, errors, unconfirmed);
    showResultEl(resultEl, githubResultBox('Push Results',
      `${pushed.length > 0 ? `<div style="color:var(--app-status-closed);font-size:13px;margin-bottom:6px">✓ Pushed ${pushed.length}: ${pushed.map((p)=>`<a href="${escHtml(p.issueUrl)}" target="_blank" style="color:var(--app-accent)">#${p.issueNumber}</a>`).join(', ')}</div>` : ''}
      ${unconfirmed.length > 0 ? `<div style="font-size:13px;margin-bottom:6px">${unconfirmed.map(escHtml).join('<br>')}</div>` : ''}
      ${errors.length > 0 ? `<div style="color:var(--app-status-blocked);font-size:13px">✗ ${errors.length} failed: ${errors.map((e)=>escHtml(String(e))).join('; ')}</div>` : ''}`));
    loadItemsForPush();
  } catch(err: unknown) {
    toast(`Push failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
  } finally {
    resetButton(btn, 'Push to GitHub');
  }
}

/**
 * Re-pushes a single item to its linked issue to refresh it, toasts the
 * result, and reloads the push list.
 *
 * @param itemId - identifier of the pm item to refresh on GitHub.
 */
export async function updateGitHubIssue(itemId: string): Promise<void> {
  try {
    const data = await api('PATCH', `/projects/${state.currentProject!.id}/github/push/${encodeURIComponent(itemId)}`) as { ok?: boolean; issueNumber?: number; issueUrl?: string };
    toast(`Updated GitHub issue #${data.issueNumber}`, 'success');
  } catch(err: unknown) {
    toast(`Update failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
  }
  // A failed update can also change the list, for example when the issue was deleted.
  await loadItemsForPush(true);
}

/**
 * Imports the checked issues as new pm items, toasts the count of created and
 * failed imports, renders a results summary, refreshes the items badge, and
 * re-enables the button.
 */
export async function importGitHubIssues(): Promise<void> {
  const checked = Array.from(document.querySelectorAll('.gh-issue-cb:checked'));
  if (checked.length === 0) { toast('Select at least one issue to import','info'); return; }
  const issueNumbers = checked.map(cb => parseInt((cb as HTMLInputElement).dataset.number || '0', 10));
  const btn = document.getElementById('gh-import-btn') as HTMLButtonElement | null;
  if (btn) { btn.disabled = true; const sp = btn.querySelector('span'); if (sp) sp.textContent = `Importing ${issueNumbers.length}…`; }
  const resultEl = document.getElementById('github-import-result');
  if (resultEl) resultEl.style.display = 'none';
  try {
    const data = await api<GitHubImportResponse>('POST',`/projects/${state.currentProject!.id}/github/import`,{issueNumbers});
    const created = data.created || [];
    const errors = data.errors || [];
    githubOpToast('Imported', 'issue', created.length, errors);
    showResultEl(resultEl, githubResultBox('Import Results',
      `${created.length > 0 ? `<div style="color:var(--app-status-closed);font-size:13px;margin-bottom:6px">✓ Created ${created.length} item${created.length!==1?'s':''}: ${created.map((id)=>`<span class="mono" style="font-size:11px">${escHtml(String(id))}</span>`).join(', ')}</div>` : ''}
      ${errors.length > 0 ? `<div style="color:var(--app-status-blocked);font-size:13px">✗ ${errors.length} error${errors.length!==1?'s':''}: ${errors.map((e)=>escHtml(String(e))).join('; ')}</div>` : ''}`));
    void loadItemsBadge();
  } catch(err: unknown) {
    toast(`Import failed: ${err instanceof Error ? err.message : String(err)}`,'error');
  } finally {
    resetButton(btn, 'Import Selected');
  }
}
