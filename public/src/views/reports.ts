import { api } from '../api.js';
import { activityMarkup, contextMarkup, healthMarkup, statsMarkup, templatesMarkup, validateMarkup } from '../reports.js';
import { state } from '../state.js';
import { escHtml } from '../utils.js';

/** What each report is called, where its answer comes from and how it looks. */
const REPORTS = {
  activity: { title: 'Activity', about: 'What changed in', path: 'activity?limit=50&from=-30d', markup: activityMarkup },
  stats: { title: 'Stats', about: 'Numbers of', path: 'stats', markup: statsMarkup },
  context: { title: 'Context', about: 'What an agent reads first about', path: 'context', markup: contextMarkup },
  validate: { title: 'Validate', about: 'Checks of the items in', path: 'validate', markup: validateMarkup },
  health: { title: 'Project health', about: 'State of the tracker of', path: 'health', markup: healthMarkup },
  templates: { title: 'Templates', about: 'Starting points for items in', path: 'templates', markup: templatesMarkup },
} as const;

/** Shows a report about the current project, or why it could not be loaded. */
async function renderReport(view: keyof typeof REPORTS): Promise<void> {
  const el = document.getElementById(`content-${view}`);
  if (!el) return;
  const project = state.currentProject;
  if (!project) { el.innerHTML = '<div class="empty-state"><div class="empty-state-text">No project selected</div></div>'; return; }
  const { title, about, path } = REPORTS[view];
  // The answer is what the server sends for this path; test/reports.test.ts checks both together.
  const markup = REPORTS[view].markup as (answer: unknown, projectId: string) => string;
  el.innerHTML = `
    <div class="page-header">
      <div><div class="page-title">${title}</div><div class="page-subtitle">${about} ${escHtml(project.name)}</div></div>
      <div class="page-actions"><button class="btn btn-secondary btn-sm" data-report="${view}">↺ Refresh</button></div>
    </div>
    <div class="report"><div class="loading-state"><div class="loading-spinner"></div></div></div>`;
  el.querySelector('[data-report]')?.addEventListener('click', () => { void renderReport(view); });
  const report = el.querySelector('.report')!;
  try {
    report.innerHTML = markup(await api('GET', `/projects/${project.id}/pm/${path}`), project.id);
  } catch (err: unknown) {
    report.innerHTML = `<div class="empty-state"><div class="empty-state-text">Could not load this view. ${escHtml(err instanceof Error ? err.message : String(err))} Try again.</div></div>`;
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
