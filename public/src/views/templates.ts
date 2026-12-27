import { api } from '../api.js';
import { toast } from '../components/toast.js';
import { state } from '../state.js';
import { setFormValue } from '../utils.js';
import { showView } from './router.js';

/** Which field of the form for new items takes which option of a template. */
const FIELDS: Record<string, string> = {
  type: 'ci-type', priority: 'ci-priority', tags: 'ci-tags', description: 'ci-desc', sprint: 'ci-sprint', release: 'ci-release', assignee: 'ci-assignee', body: 'ci-body',
  acceptanceCriteria: 'ci-acceptance-criteria', expectedResult: 'ci-expected-result', reproSteps: 'ci-repro-steps', environment: 'ci-environment', severity: 'ci-severity', risk: 'ci-risk', goal: 'ci-goal', estimatedMinutes: 'ci-estimate',
};

/** Opens the form for a new item with the options of a template filled in. */
export async function createFromTemplate(name: string): Promise<void> {
  const projectId = state.currentProject?.id;
  try {
    const { options, error } = await api<{ options?: Record<string, string>; error?: string }>('GET', `/projects/${projectId}/pm/templates/${encodeURIComponent(name)}`);
    if (!options) throw new Error(error ?? 'It does not exist any more');
    // The reader may have gone on to another page or project while the template was loading.
    if (state.currentProject?.id !== projectId || state.currentView !== 'templates') return;
    showView('create');
    // The form loads its types first.
    setTimeout(() => {
      for (const [option, field] of Object.entries(FIELDS)) if (options[option]) setFormValue(field, options[option]);
      toast(`The form starts from the template ${name}`, 'success');
      document.getElementById('ci-title')?.focus();
    }, 100);
  } catch (err: unknown) {
    toast(`The template could not be loaded: ${err instanceof Error ? err.message : String(err)}`, 'error');
  }
}
