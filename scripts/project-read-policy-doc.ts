/** Regenerate the authorized-read policy table without editing its surrounding documentation. */
import { readFile, writeFile } from 'node:fs/promises';
import { pmRouter } from '../src/routes/pm.ts';
import { listProjectReadRoutes } from '../src/routes/project-read-routes.ts';
import { PROJECT_READ_POLICIES } from '../src/services/project-read-policy.ts';
import { isMainInvocation } from './main-invocation.ts';

/** Markdown markers delimit the generated block while leaving narrative text editable. */
const begin = '<!-- project-read-policy:begin -->';
const end = '<!-- project-read-policy:end -->';

/** Render the runtime table in a stable order with human-readable admission and gate names. */
export function renderProjectReadPolicyDoc(): string {
  const preflights = { grant: 'Project access or consent only', tracker: 'Initialized tracker', inventory: 'Initialized tracker + item-folder inventory' };
  const gates = { service: 'Project service admission', workspace: 'Per-workspace', 'isolated-sdk': 'Per-workspace + isolated SDK process' };
  const rows = Object.entries(PROJECT_READ_POLICIES).map(([kind, { preflight, exactness, limit, gate }]) =>
    `| \`${kind}\` | ${preflights[preflight]} | ${exactness} | ${limit} | ${gates[gate]} |`);
  const routes = listProjectReadRoutes(pmRouter).map(({ path, methods, kind }) =>
    `| ${methods.join(', ')} | \`${path}\` | \`${kind}\` | ${preflights[PROJECT_READ_POLICIES[kind].preflight]} |`);
  return [begin, '| Read kind | Preflight | Exactness | Size limit | Gate |',
    '| --- | --- | --- | --- | --- |', ...rows, '', '### Routes under `/api/projects/:projectId/pm`', '',
    '| Methods | Route | Read kind | Preflight |', '| --- | --- | --- | --- |', ...routes, end].join('\n');
}

/** Refuse missing markers rather than silently updating the wrong portion of the document. */
export function updateProjectReadPolicyDoc(document: string): string {
  const start = document.indexOf(begin);
  const finish = document.indexOf(end);
  if (start < 0 || finish < start) throw new Error('Missing authorized-read policy markers');
  return document.slice(0, start) + renderProjectReadPolicyDoc() + document.slice(finish + end.length);
}

if (isMainInvocation(process.argv, import.meta.url)) {
  const file = new URL('../docs/authorized-project-reads.md', import.meta.url);
  await writeFile(file, updateProjectReadPolicyDoc(await readFile(file, 'utf8')));
}
