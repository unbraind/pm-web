import { api } from '../api.js';
import { activityMarkup, contextMarkup, dedupeMarkup, healthMarkup, normalizeMarkup, statsMarkup, templatesMarkup, validateMarkup, type Reader } from '../reports.js';
import { isLocalBoard, state } from '../state.js';
import { escHtml } from '../utils.js';
import type { ProjectSchema } from '../types.js';
import { requireMaintenanceCapability } from './maintenance.js';

/** What each report is called, where its answer comes from and how it looks. */
const REPORTS = {
  activity: { title: 'Activity', about: 'What changed in', path: 'activity?limit=50&from=-30d', markup: activityMarkup },
  stats: { title: 'Stats', about: 'Numbers of', path: 'stats', markup: statsMarkup },
  context: { title: 'Context', about: 'What an agent reads first about', path: 'context', markup: contextMarkup },
  validate: { title: 'Validate', about: 'Checks of the items in', path: 'validate', markup: validateMarkup },
  health: { title: 'Project health', about: 'State of the tracker of', path: 'health', markup: healthMarkup },
  dedupe: { title: 'Dedupe audit', about: 'Items with the same title in', path: 'dedupe-audit', needs: 'dedupe-audit', markup: dedupeMarkup },
  normalize: { title: 'Normalize', about: 'What the lifecycle rules would fill in for', path: 'normalize', needs: 'normalize', markup: normalizeMarkup },
  templates: { title: 'Templates', about: 'Starting points for items in', path: 'templates', markup: templatesMarkup },
} as const;

/** Shows a report about the current project, or why it could not be loaded. */
async function renderReport(view: keyof typeof REPORTS): Promise<void> {
  const el = document.getElementById(`content-${view}`);
  if (!el) return;
  const project = state.currentProject;
  if (!project) { el.innerHTML = '<div class="empty-state"><div class="empty-state-text">No project selected</div></div>'; return; }
  const report = REPORTS[view];
  const { title, about, path } = report;
  // The answer is what the server sends for this path; test/reports.test.ts checks both together.
  const markup = report.markup as (answer: unknown, reader: Reader) => string;
  el.innerHTML = `
    <div class="page-header">
      <div><div class="page-title">${title}</div><div class="page-subtitle">${about} ${escHtml(project.name)}</div></div>
      <div class="page-actions"><button class="btn btn-secondary btn-sm" data-report="${view}">↺ Refresh</button></div>
    </div>
    <div class="report" id="${view}-content"><div class="loading-state"><div class="loading-spinner"></div></div></div>`;
  el.querySelector('[data-report]')?.addEventListener('click', () => { void renderReport(view); });
  const content = document.getElementById(`${view}-content`)!;
  try {
    if ('needs' in report && !await requireMaintenanceCapability(content, report.needs)) return;
    // The preview of the lifecycle rules runs a command, so it is a POST although it changes nothing.
    const [answer, schema] = await Promise.all([
      api<{ queued?: boolean }>(view === 'normalize' ? 'POST' : 'GET', `/projects/${project.id}/pm/${path}`),
      // The names of the statuses belong to this project; the schema in the state can still be that of the one before.
      view === 'stats' ? api<ProjectSchema>('GET', `/projects/${project.id}/pm/schema`) : null,
    ]);
    if (answer.queued) throw new Error('There is no connection.');
    content.innerHTML = markup(answer, {
      projectId: project.id, mayEdit: project.permission !== 'view', local: isLocalBoard(), closed: schema?.closeStatus ?? 'closed', canceled: schema?.canceledStatus ?? 'canceled',
    });
  } catch (err: unknown) {
    content.innerHTML = `<div class="empty-state"><div class="empty-state-text">Could not load this view. ${escHtml(err instanceof Error ? err.message : String(err))} Try again.</div></div>`;
  }
}

/** Shows the items that changed in the last 30 days. */
export const renderActivityView = (): Promise<void> => renderReport('activity');
/** Shows how many items there are, by status and by type. */
export const renderStatsView = (): Promise<void> => renderReport('stats');
/** Shows what an agent reads first about the project. */
export const renderContextView = (): Promise<void> => renderReport('context');
/** Shows which checks of the items passed and what they found. */
export const renderValidateView = (): Promise<void> => renderReport('validate');
/** Shows the state of the tracker, with repairs. */
export const renderHealthView = (): Promise<void> => renderReport('health');
/** Shows the templates for new items. */
export const renderTemplatesView = (): Promise<void> => renderReport('templates');
/** Shows items that may exist twice. */
export const renderDedupeAuditView = (): Promise<void> => renderReport('dedupe');
/** Shows a preview of the changes that the lifecycle rules would make. */
export const renderNormalizeView = (): Promise<void> => renderReport('normalize');
