/** Synthetic browser-review data. This server never opens a database or tracker. */
import type { Item, Comment, HistoryEntry } from '../public/src/types.ts';

/** Synthetic signed-in editor used only by browser review. */
export const fixtureUser = { id: 'fixture-owner', email: 'editor@example.test', display_name: 'Morgan', is_admin: true, created_at: '2026-10-01T10:00:00Z' };
/** Synthetic project shown in the screenshot matrix. */
export const fixtureProject = { id: 'fixture-project', slug: 'field-notes', name: 'Field notes', prefix: 'note', description: 'A shared workspace for the next release.', created_at: '2026-10-01T10:00:00Z' };
/** One synthetic record per lifecycle state for repeatable screen coverage. */
export const fixtureItems: Item[] = ['open', 'in_progress', 'blocked', 'closed', 'canceled'].map((status, index) => ({
  id: `note-${index + 1}`, type: ['Feature', 'Task', 'Bug', 'Task', 'Chore'][index], status, priority: index,
  title: ['Make the next step clear', 'Review the field notes', 'Resolve the export permission', 'Link the release evidence', 'Retire the old checklist'][index],
  description: 'Keep the work, decisions and evidence together. Every collaborator works from the same record.',
  assignee: 'Morgan', tags: ['release'], deadline: '2026-10-22', created_at: '2026-10-16T10:00:00Z', updated_at: '2026-10-17T09:00:00Z',
  ...(status === 'blocked' ? { blockedReason: 'Waiting for the permission review. Ask the project owner to confirm access.' } : {}),
}));

/** Mutable synthetic comments let the browser verify arrivals without touching real work. */
export const fixtureComments: Comment[] = [{ text: 'The review is ready. Link the checks before closing this item.', timestamp: '2026-10-17T09:00:00Z' }];
/** Synthetic append-only history displayed by the detail sheet. */
export const fixtureHistory: HistoryEntry[] = [{ action: 'Created the item', timestamp: '2026-10-16T10:00:00Z' }, { action: 'Linked the release checklist', timestamp: '2026-10-17T09:00:00Z' }];
/** Requests captured by the synthetic server to prove that stale fields are omitted. */
export const fixturePatches: Record<string, unknown>[] = [];

/** Apply a synchronous fixture change before emitting its associated SSE notification. */
export function updateFixtureItem(id: string, patch: Partial<Item>): void {
  const item = fixtureItems.find(item => item.id === id);
  if (item) Object.assign(item, patch);
}

/** Return only synthetic responses for the UI evidence harness. */
export function fixtureResponse(pathname: string): unknown {
  if (pathname === '/api/auth/me') return { user: fixtureUser };
  if (pathname.endsWith('/oidc/config')) return { enabled: false, label: '' };
  if (pathname === '/api/projects') return { projects: [fixtureProject] };
  if (pathname.endsWith('/schema')) return { types: ['Task', 'Feature', 'Bug', 'Chore'], statuses: ['open', 'in_progress', 'blocked', 'closed', 'canceled'] };
  if (/\/list(-all)?$/.test(pathname)) return { items: fixtureItems };
  if (pathname.includes('/get/')) return { item: fixtureItems.find(item => item.id === pathname.split('/').at(-1)) };
  if (pathname.endsWith('/calendar')) return { events: fixtureItems.slice(0, 3).map(item => ({ item_id: item.id, item_title: item.title, event_title: null, item_type: item.type, kind: 'deadline', date: item.deadline })) };
  if (pathname.endsWith('/activity')) return { activity_digest: fixtureItems.map(item => ({ ...item, last_ts: '2026-10-16T10:00:00Z', operations: 'update:2,create:1' })), activity_summary: { event_count: fixtureItems.length * 3, item_count: fixtureItems.length, author_count: 2 }, window: { from: '2026-09-16T10:00:00Z', to: '2026-10-16T10:00:00Z' }, has_more: false };
  if (pathname.endsWith('/stats')) return { totals: { items: 4, history_entries: 12 }, by_status: { open: 1, in_progress: 1, blocked: 1, closed: 1 }, by_type: [{ type: 'Task', total: 3 }, { type: 'Bug', total: 1 }] };
  if (pathname.endsWith('/context')) return { summary: { total_items: 4, active_items: 3, in_progress: 1, blocked: 1, closed: 1 }, high_level: [], low_level: fixtureItems.slice(0, 3), activity: [] };
  if (pathname.endsWith('/validate')) return { ok: true, checks: [{ name: 'metadata', status: 'warn' }], warnings: ['validate_metadata_missing_estimate:2'] };
  if (pathname.endsWith('/health')) return { ok: false, checks: [{ name: 'history_drift', status: 'warn' }], findings: [{ warning: 'history_drift_hash_mismatch:note-1', check: 'history_drift', severity: 'gate_failing' }] };
  if (pathname.endsWith('/templates')) return { templates: ['bug', 'feature'], user_templates: [] };
  if (pathname.endsWith('/dedupe-audit')) return { clusters: [{ canonical: fixtureItems[0], duplicates: [fixtureItems[1]] }] };
  if (pathname.endsWith('/normalize')) return { item_plans: [{ id: 'note-1', changes: [{ field: 'resolution', before: null, after: 'Finished' }] }] };
  if (pathname.includes('/graph')) return { graph: { nodes: fixtureItems.map(item => ({ id: item.id, labels: ['Item'], properties: item })), relationships: [{ from: 'note-2', to: 'note-3', type: 'BLOCKED_BY' }, { from: 'note-1', to: 'note-2', type: 'DEPENDS_ON' }] } };
  const maintenance = { available: true, provider: 'pm-governance-audit', hint: '' };
  if (pathname.endsWith('/extensions')) return { canManagePackages: true, maintenance: { normalize: maintenance, 'dedupe-audit': maintenance, 'comments-audit': maintenance, reindex: maintenance }, packages: [
    { name: 'pm-graph', title: 'pm-graph', description: 'Explore relationships between items and their evidence.', commands: ['graph'], capabilities: ['Relationships'], category: 'extension', installed: true, version: '2026.10.14', active: true, enabled: true, runtimeActive: true, availability: 'published' },
    { name: 'pm-calendar', title: 'pm-calendar', description: 'Keep deadlines and scheduled work in view.', commands: ['calendar'], capabilities: ['Calendar'], category: 'extension', installed: false, version: null, availability: 'published' },
  ] };
  if (pathname.endsWith('/shares')) return { shares: [{ id: 'fixture-share', user_display_name: 'Alex', user_email: 'reviewer@example.test', permission: 'edit', shared_at: '2026-10-16T10:00:00Z' }] };
  if (pathname === '/api/admin/overview') return { users: [fixtureUser], projects: [{ ...fixtureProject, owner_email: fixtureUser.email }], groups: [], stats: { users: 1, admins: 1, projects: 1, sharedProjects: 1, groups: 0 }, serverVersion: 'fixture' };
  if (pathname.includes('/comments/')) return { comments: fixtureComments };
  if (pathname.includes('/history/')) return { history: fixtureHistory, order: 'oldest_first', has_more: false, next_cursor: null };
  return { notes: [], deps: [], learnings: [], tests: [], files: [], entries: [], groups: [], items: [] };
}
