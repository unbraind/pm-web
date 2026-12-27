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
  try {
    const { options } = await api<{ options: Record<string, string> }>('GET', `/projects/${state.currentProject!.id}/pm/templates/${encodeURIComponent(name)}`);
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
