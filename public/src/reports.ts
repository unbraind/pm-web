import { escHtml, relTime, statusBadge, typeIcon } from './utils.js';

/**
 * Markup of the reports about a project, written against what pm really answers.
 *
 * test/reports.test.ts feeds these functions with answers of the server for a real tracker, so a renamed field
 * breaks a test and not a page.
 */

/** An item as the reports name it. */
interface ReportItem { id: string; title: string; type: string; status: string; blocker_ids?: string[] }

/** Answer of `pm activity`: one entry per item that changed. */
export interface ActivityAnswer {
  activity_digest: { id: string; type: string; status: string; title: string; last_ts: string; operations: string }[];
  activity_summary: { event_count: number; item_count: number; author_count: number };
  window: { from: string; to: string };
  has_more: boolean;
}

/** Answer of `pm stats`. `by_status` is keyed by status name, and a status it does not list counts as zero. */
export interface StatsAnswer {
  totals: { items: number; history_entries: number };
  by_status: Record<string, number>;
  by_type: { type: string; total: number }[];
}

/**
 * Answer of `pm context`. The items come in two groups, `high_level` and `low_level`; `agenda` and `activity`
 * are present only while the project has dated events and recent changes.
 */
export interface ContextAnswer {
  summary: { total_items: number; active_items: number; in_progress: number; blocked: number; closed: number };
  high_level: ReportItem[];
  low_level: ReportItem[];
  agenda?: { events: { date: string; kind: string; item_id: string }[] };
  activity?: { id: string; op: string; ts: string; author: string; msg?: string }[];
}

/** One check of `pm validate` or `pm health`. */
interface Check { name: string; status: string; details?: { drifted_items?: string[] } }

/**
 * Answer of `pm validate`. Each warning is a code of the form `check:item-id` that the page turns into a sentence and
 * an item link; a check may also name the `drifted_items` whose history no longer matches them.
 */
export interface ValidateAnswer { ok: boolean; checks: Check[]; warnings: string[] }

/**
 * Answer of `pm health`. A finding is a problem only when its `severity` is `gate_failing`; every other one is a hint,
 * and the page lists problems first.
 */
export interface HealthAnswer {
  ok: boolean;
  checks: Check[];
  findings: { warning: string; check: string; severity: string; remediation?: string }[];
}

/** Answer of `pm templates`. `templates` lists every name; `user_templates` names those made in the project, the rest come with pm. */
export interface TemplatesAnswer { templates: string[]; user_templates: string[] }

/** Answer of `pm calendar`: one entry per dated event. `event_title` replaces the item's title as link text; `null` means the date alone is shown. */
export interface CalendarAnswer { now?: string; events: { at?: string; event_end?: string | null; event_all_day?: boolean | null; date: string; kind: string; item_id: string; item_title: string | null; event_title: string | null; item_type: string }[] }

/** Answer of `pm dedupe-audit`: items with the same title, the one to keep first. */
export type DedupeAnswer = { clusters: { canonical: ReportItem; duplicates: ReportItem[] }[] } | { available: false }

/** Answer of `pm normalize` without `--apply`. */
export interface NormalizeAnswer { item_plans: { id: string; changes: { field: string; before: unknown; after: unknown }[] }[] }

/** Who reads a report, and what the project calls the end of its work. */
export interface Reader {
  projectId: string;
  /** Whether the reader may change the project; others see no repair. */
  mayEdit: boolean;
  /** Whether the tracker lies in a folder of the reader, so that a command in a terminal reaches it. */
  local: boolean;
  /** Status of finished items. */
  closed: string;
  /** Status of items that were given up. */
  canceled: string;
}

/** Returns a number with its noun, such as "1 item" or "1,200 items". */
function amount(count: number, noun: string): string {
  return `${count.toLocaleString('en-US')} ${noun}${count === 1 ? '' : 's'}`;
}

/** Returns a link that opens an item. */
function itemLink(id: string, text: string): string {
  return `<a href="#" data-item="${escHtml(id)}" onclick="window.__app.openItemDetail(this.dataset.item);return false">${escHtml(text)}</a>`;
}

/** Returns a card with a title. */
function card(title: string, body: string): string {
  return `<div class="card report-card"><div class="card-header"><h2 class="card-title">${title}</h2></div><div class="card-body">${body}</div></div>`;
}

/** Returns the note of a report that has nothing to list. */
function nothing(text: string): string {
  return `<div class="empty-state"><div class="empty-state-text">${text}</div></div>`;
}

/** Returns one row: an icon, what it says, and a line below it. */
function row(icon: string, text: string, below: string): string {
  return `<div class="activity-item"><div class="activity-icon">${icon}</div><div class="activity-body"><div class="activity-desc">${text}</div><div class="activity-time">${below}</div></div></div>`;
}

/** Returns big numbers with their labels. */
function numbers(entries: [string, number | string][]): string {
  return `<div class="stats-grid">${entries.map(([label, value]) => `<div class="stat-card"><div class="stat-value">${value}</div><div class="stat-label">${label}</div></div>`).join('')}</div>`;
}

/** Turns `create:1,comment_add:2` into "create, comment add ×2". */
function operationText(operations: string): string {
  return operations.split(',').map(entry => {
    const at = entry.lastIndexOf(':');
    const times = entry.slice(at + 1);
    return entry.slice(0, at).replace(/[_:]/g, ' ') + (times === '1' ? '' : ` ×${times}`);
  }).join(', ');
}

/** Turns a code such as `history_drift_hash_mismatch:garden-frost` or `in_progress_unowned:2` into a sentence and the item it names. */
export function readWarning(warning: string): { text: string; item: string | null } {
  const [code = '', subject = ''] = warning.split(/:(.*)/s);
  const words = code.replace(/^validate_/, '').replace(/_/g, ' ');
  const text = words.charAt(0).toUpperCase() + words.slice(1);
  if (/^\d+$/.test(subject)) return { text: `${text}: ${subject}`, item: null };
  return { text, item: subject === '' ? null : subject };
}

/** Returns the items that changed, the last one first. */
export function activityMarkup(data: ActivityAnswer): string {
  const { event_count: changes, item_count: items, author_count: authors } = data.activity_summary;
  const days = Math.round((Date.parse(data.window.to) - Date.parse(data.window.from)) / 86_400_000);
  if (data.activity_digest.length === 0) return nothing(`Nothing changed in the last ${amount(days, 'day')}`);
  const rows = data.activity_digest.map(entry => {
    // The settings and deleted items have changes too, but no page.
    const text = entry.id === '_workspace' ? 'Project settings' : entry.status === 'unknown' ? `Deleted item ${escHtml(entry.id)}` : itemLink(entry.id, entry.title);
    const id = text.startsWith('<a') ? ` · <span class="mono">${escHtml(entry.id)}</span>` : '';
    return row(typeIcon(entry.type), text, `${relTime(entry.last_ts)}${id} · ${escHtml(operationText(entry.operations))}`);
  });
  return `<p class="report-note">${amount(changes, 'change')} to ${amount(items, 'item')} by ${amount(authors, 'author')} in the last ${amount(days, 'day')}${data.has_more ? `. The list shows the ${amount(rows.length, 'item')} that changed last.` : ''}</p>${rows.join('')}`;
}

/** Returns the numbers of a project and how its items spread over statuses and types. */
export function statsMarkup(data: StatsAnswer, reader: Pick<Reader, 'closed' | 'canceled'>): string {
  const count = (status: string): number => data.by_status[status] ?? 0;
  const closed = count(reader.closed);
  const relevant = data.totals.items - count(reader.canceled);
  const bars = (entries: [string, number][]): string => {
    const most = Math.max(...entries.map(([, value]) => value));
    return entries.sort((a, b) => b[1] - a[1]).map(([label, value]) => `<div class="breakdown-row"><span class="breakdown-label">${label}</span><div class="breakdown-bar-wrap"><div class="breakdown-bar" style="width:${Math.round(value / most * 100)}%"></div></div><span class="breakdown-count">${value}</span></div>`).join('') || nothing('No items yet');
  };
  return numbers([['Items', data.totals.items], ['Open', count('open')], ['In progress', count('in_progress')], ['Blocked', count('blocked')], ['Closed', closed],
    ...(relevant > 0 ? [['Done', `${Math.round(closed / relevant * 100)}%`] as [string, string]] : []), ['Changes recorded', data.totals.history_entries.toLocaleString('en-US')]])
    + `<div class="report-columns">${card('By status', bars(Object.entries(data.by_status).map(([status, value]) => [statusBadge(status), value])))}${card('By type', bars(data.by_type.map(({ type, total }) => [`${typeIcon(type)} ${escHtml(type)}`, total])))}</div>`;
}

/** Returns what an agent reads first: the numbers, the items in focus, the next dates and the last changes. */
export function contextMarkup(data: ContextAnswer): string {
  const focus = [...data.high_level, ...data.low_level];
  const titles = new Map(focus.map(item => [item.id, item.title]));
  const link = (id: string): string => itemLink(id, titles.get(id) ?? id);
  const events = data.agenda?.events ?? [];
  const changes = data.activity ?? [];
  const { total_items: total, active_items: active, in_progress: started, blocked, closed } = data.summary;
  return numbers([['Items', total], ['Active', active], ['In progress', started], ['Blocked or waiting', blocked], ['Closed', closed]])
    + card('In focus', focus.map(item => row(typeIcon(item.type), `${itemLink(item.id, item.title)} ${statusBadge(item.status)}`, `<span class="mono">${escHtml(item.id)}</span>${item.blocker_ids?.length ? ` · waits for ${item.blocker_ids.map(link).join(', ')}` : ''}`)).join('') || nothing('No item is open'))
    + (events.length === 0 ? '' : card('Next dates', events.map(event => row('◷', link(event.item_id), `${escHtml(event.date)} · ${escHtml(event.kind)}`)).join('')))
    + (changes.length === 0 ? '' : card('Last changes', changes.slice(0, 10).map(change => row('◎', escHtml(change.msg || operationText(`${change.op}:1`)), `${escHtml(change.author)} · ${relTime(change.ts)} · ${change.id === '_workspace' ? 'project settings' : link(change.id)}`)).join('')));
}

/** Returns the result of the validation: each warning in words, and the items whose history does not match. */
export function validateMarkup(data: ValidateAnswer): string {
  const passed = data.checks.filter(check => check.status === 'ok').length;
  const drifted = data.checks.flatMap(check => check.details?.drifted_items ?? []);
  const verdict = `<p class="report-verdict" data-ok="${data.ok}">${data.ok ? '✓ Passed' : '✗ Failed'}: ${passed} of ${amount(data.checks.length, 'check')} without a remark</p>`;
  return card('Validation results', verdict + data.warnings.map(warning => {
    const { text, item } = readWarning(warning);
    return `<div class="health-issue-item">⚠ ${escHtml(text)}${item === null ? '' : ` ${itemLink(item, item)}`}</div>`;
  }).join('') + (drifted.length === 0 ? '' : `<p class="report-note">The history does not match these items: ${drifted.map(id => itemLink(id, id)).join(', ')}. The Health page can repair them.</p>`));
}

/** Returns the state of the tracker, problems first, with a repair for each item whose history does not match. */
export function healthMarkup(data: HealthAnswer, reader: Pick<Reader, 'projectId' | 'mayEdit' | 'local'>): string {
  const failing = (finding: HealthAnswer['findings'][number]): boolean => finding.severity === 'gate_failing';
  const problems = data.findings.filter(failing).length;
  const hints = data.findings.length - problems;
  const verdict = data.ok ? `✓ The tracker is sound: ${amount(data.checks.length, 'check')}${hints > 0 ? `, ${amount(hints, 'hint')}` : ', nothing to report'}` : `✗ The tracker needs repair: ${amount(problems, 'problem')}${hints > 0 ? ` and ${amount(hints, 'hint')}` : ''}`;
  const repair = (item: string, preview: boolean): string => `<button class="btn ${preview ? 'btn-ghost' : 'btn-secondary'} btn-sm" data-project="${escHtml(reader.projectId)}" data-item="${escHtml(item)}" onclick="window.__app.repairItemHistory(this.dataset.project,this.dataset.item,${preview})">${preview ? 'Preview' : 'Repair'}</button>`;
  return card('Project health', `<p class="report-verdict" data-ok="${data.ok}">${verdict}</p>` + [...data.findings].sort((a, b) => Number(failing(b)) - Number(failing(a))).map(finding => {
    const { text, item } = readWarning(finding.warning);
    const repairable = reader.mayEdit && item !== null && finding.check === 'history_drift';
    // Only a local board has a folder in which the command finds the same tracker, and there it needs no path.
    const command = reader.local ? finding.remediation?.replace(/ --pm-path (?:"[^"]*"|'[^']*'|\S+)/, '') : undefined;
    return `<div class="health-issue-item" data-severity="${escHtml(finding.severity)}">${failing(finding) ? '✗' : '⚠'} ${escHtml(text)}${item === null ? '' : ` ${itemLink(item, item)}`}${repairable ? ` ${repair(item, false)} ${repair(item, true)}` : command ? `<div class="activity-time">In the project folder: <code>${escHtml(command)}</code></div>` : ''}</div>`;
  }).join(''));
}

/** Returns groups of items with the same title, and how to close the later ones. */
export function dedupeMarkup(data: DedupeAnswer, reader: Pick<Reader, 'local'>): string {
  if ('available' in data) return nothing('The package for this report is not active any more. Refresh the page.');
  if (data.clusters.length === 0) return nothing('No two open items have the same title');
  return data.clusters.map(({ canonical, duplicates }) => {
    const rows = [canonical, ...duplicates].map(item => row(typeIcon(item.type), `${itemLink(item.id, item.title)} ${statusBadge(item.status)}`, `<span class="mono">${escHtml(item.id)}</span>${item === canonical ? ' · keep this one' : reader.local ? ` · in the project folder: <code>pm close ${escHtml(item.id)} "Duplicate of ${escHtml(canonical.id)}"</code>` : ` · close as a duplicate of ${escHtml(canonical.id)}`}`));
    return card(amount(rows.length, 'item') + ' with the same title', rows.join(''));
  }).join('');
}

/** Returns the fields that the lifecycle rules would fill in, item by item. */
export function normalizeMarkup(data: NormalizeAnswer, reader: Pick<Reader, 'local'>): string {
  const plans = data.item_plans.filter(plan => plan.changes.length > 0);
  if (plans.length === 0) return nothing(`Nothing to change in ${amount(data.item_plans.length, 'item')}`);
  const value = (text: unknown): string => text === null || text === undefined || text === '' ? 'nothing' : `“${escHtml(typeof text === 'string' ? text : JSON.stringify(text))}”`;
  return card(`${amount(plans.length, 'item')} would change`, `<p class="report-note">This is a preview; nothing was changed.${reader.local ? ' To make the changes, run <code>pm normalize --apply</code> in the project folder.' : ''}</p>`
    + plans.map(plan => row('◎', itemLink(plan.id, plan.id), plan.changes.map(change => `${escHtml(change.field.replace(/_/g, ' '))}: ${value(change.before)} → ${value(change.after)}`).join('<br>'))).join(''));
}

/** Returns a card for each template. */
export function templatesMarkup(data: TemplatesAnswer): string {
  if (data.templates.length === 0) return nothing('This project has no templates');
  const own = new Set(data.user_templates);
  return `<div class="report-cards">${data.templates.map(name => card(escHtml(name), `<p class="report-note">${own.has(name) ? 'Made in this project' : 'Comes with pm'}</p><button class="btn btn-secondary btn-sm" data-template="${escHtml(name)}" onclick="window.__app.createFromTemplate(this.dataset.template)">+ New item from ${escHtml(name)}</button>`)).join('')}</div>`;
}

/**
 * Returns the next dates below the calendar. The answer starts with the beginning of today: a deadline and an all-day event
 * count until the day is over, a meeting until its end and a reminder until its time. The time is the one of the answer,
 * because the clock of the device can be wrong.
 */
export function eventsMarkup(data: CalendarAnswer): string {
  const now = Date.parse(data.now ?? '');
  const ahead = data.events.filter(event => event.kind === 'deadline' || event.event_all_day === true || !(Date.parse(event.event_end ?? event.at ?? '') < now));
  if (ahead.length === 0) return '';
  return card('Next dates', ahead.slice(0, 10).map(event => row(typeIcon(event.item_type), itemLink(event.item_id, event.event_title || event.item_title || event.item_id), `${escHtml(event.date)} · ${escHtml(event.kind)}`)).join(''));
}
