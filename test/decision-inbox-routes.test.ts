import assert from 'node:assert/strict';
import { copyFile, mkdtemp, mkdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { PmClient } from '@unbrained/pm-cli/sdk';
import { pool } from '../src/db.ts';
import { authedFetch, ensureSchema, seedUser, seedProject, seedUserShare, startApp } from './helpers/pg-harness.ts';
import type { DecisionRequest } from '../src/services/decision-inbox.ts';
import { installFixtureGraph } from './helpers/fixture-graph.ts';
import { captureLogs, setLogLevel } from './helpers/stdout-logs.ts';

/** Seed real PostgreSQL permissions and a plain tracker; no hosted workspace participates. */
async function setup(t: TestContext) {
  await ensureSchema();
  const root = await mkdtemp(path.join(os.tmpdir(), 'inbox-http-'));
  const previous = process.env.PROJECTS_ROOT;
  process.env.PROJECTS_ROOT = root;
  const owner = await seedUser(); const viewer = await seedUser(); const editor = await seedUser(); const stranger = await seedUser();
  const project = await seedProject(owner.id, undefined, { name: 'Decision workspace', prefix: 'inbox' });
  await seedUserShare(project.id, viewer.id, 'view');
  await seedUserShare(project.id, editor.id, 'edit');
  const cwd = path.join(root, owner.id, project.slug);
  await mkdir(cwd, { recursive: true });
  const pmRoot = path.join(cwd, '.agents', 'pm');
  const client = new PmClient({ pmRoot, cwd, noExtensions: true });
  await client.init('inbox', { defaults: true, agentGuidance: 'skip' });
  const plan = await client.planCreate({ title: 'Delivery strategy' });
  const server = await startApp();
  t.after(async () => {
    await server.close();
    await rm(root, { recursive: true, force: true });
    if (previous === undefined) delete process.env.PROJECTS_ROOT; else process.env.PROJECTS_ROOT = previous;
  });
  const base = `/api/projects/${project.id}/pm/decision-inbox`;
  const input = { planId: plan.plan.id, question: 'Which strategy?', alternatives: ['Local', 'Remote'], evidence: 'Synthetic capacity receipt' };
  return { server, owner, viewer, editor, stranger, base, input, client, cwd, pmRoot };
}

/** Build a JSON mutation crossing the real CSRF middleware. */
function post(body: unknown): RequestInit {
  return { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) };
}

test('real HTTP enforces membership, editor capability and revision checks without lifecycle approval', async t => {
  const f = await setup(t);
  const create = await authedFetch(f.server, f.owner, `${f.base}/requests`, post(f.input));
  assert.equal(create.status, 201, await create.clone().text());
  const request = await create.json() as DecisionRequest;
  assert.equal(request.author, f.owner.id);
  const viewerPage = await authedFetch(f.server, f.viewer, f.base);
  assert.equal(viewerPage.status, 200);
  assert.equal((await viewerPage.json() as { total: number }).total, 1);
  for (const user of [f.viewer, f.stranger]) {
    const attempt = await authedFetch(f.server, user, `${f.base}/responses`, post({ planId: f.input.planId, requestId: request.id, revision: request.revision, action: 'approve', alternative: 0, reason: 'Unauthorized' }));
    assert.equal(attempt.status, user.id === f.viewer.id ? 403 : 404);
    if (attempt.status === 403) assert.match(await attempt.text(), /view_only.*remedy/);
  }
  const response = { planId: f.input.planId, requestId: request.id, revision: request.revision, action: 'approve', alternative: 0, reason: 'Explicit editor choice' };
  const replies = await Promise.all([f.owner, f.editor].map(user => authedFetch(f.server, user, `${f.base}/responses`, post(response))));
  assert.deepEqual(replies.map(reply => reply.status).sort(), [200, 409]);
  const success = await replies.find(reply => reply.status === 200)!.json() as { codeReview: boolean; taskCompletion: boolean };
  assert.equal(success.codeReview, false); assert.equal(success.taskCompletion, false);
  const conflict = await replies.find(reply => reply.status === 409)!.json() as { code: string; remedy: string };
  assert.equal(conflict.code, 'revision_conflict'); assert.match(conflict.remedy, /Refresh/);
  const plan = await f.client.planShow(f.input.planId, { depth: 'deep' });
  assert.equal(plan.plan.mode, 'draft'); assert.equal(plan.plan.status, 'open');
  assert.equal(plan.plan.decisions?.length, 2);
});

test('HTTP reports actionable validation, missing project/request and unavailable storage failures', async t => {
  const f = await setup(t);
  for (const [suffix, body] of [['requests', {}], ['responses', {}]] as const) {
    const bad = await authedFetch(f.server, f.owner, `${f.base}/${suffix}`, post(body));
    assert.equal(bad.status, 400); assert.match(await bad.text(), /invalid_input.*remedy/);
  }
  const badLimit = await authedFetch(f.server, f.owner, `${f.base}?limit=500`);
  assert.equal(badLimit.status, 400);
  const unknown = await authedFetch(f.server, f.stranger, f.base);
  assert.equal(unknown.status, 404);
  await rm(f.pmRoot, { recursive: true, force: true });
  const unavailable = await authedFetch(f.server, f.owner, f.base);
  assert.equal(unavailable.status, 503); assert.match(await unavailable.text(), /unavailable.*remedy/);
});


test('HTTP inbox pagination rejects blank and repeated values and keeps absent defaults', async t => {
  const f = await setup(t);
  await authedFetch(f.server, f.owner, `${f.base}/requests`, post(f.input));
  for (const query of ['offset=', 'offset=%20%20', 'limit=', 'limit=%20', 'offset=0&offset=1', 'limit=1&limit=2', 'offset=no', 'limit=1.5', 'offset=-1']) {
    const result = await authedFetch(f.server, f.owner, `${f.base}?${query}`);
    assert.equal(result.status, 400, query);
    const body = await result.json() as { code: string; remedy: string };
    assert.equal(body.code, 'invalid_input'); assert.ok(body.remedy);
  }
  for (const query of ['', '?limit=1&offset=0', '?offset=1']) {
    const result = await authedFetch(f.server, f.owner, `${f.base}${query}`);
    assert.equal(result.status, 200, query);
    const page = await result.json() as { requests: DecisionRequest[]; total: number };
    assert.equal(page.total, 1); assert.equal(page.requests.length, query === '?offset=1' ? 0 : 1);
  }
});

test('HTTP distinguishes malformed stored decisions from invalid caller input', async t => {
  const f = await setup(t);
  await f.client.planDecision(f.input.planId, { decisionText: 'Malformed stored envelope', decisionRationale: 'pm-web:decision-inbox:v1:{' });
  const result = await authedFetch(f.server, f.owner, f.base);
  assert.equal(result.status, 503);
  const body = await result.json() as { code: string; remedy: string };
  assert.equal(body.code, 'invalid_record'); assert.match(body.remedy, /repair/); assert.ok(body.remedy.includes(f.input.planId));
});

/** The browser's offline seed must preserve the same inventory guarantee a managed install provides. */
test('decision inbox admits the graph seed only with a proven item-folder inventory', async t => {
  const f = await setup(t);
  const created = await authedFetch(f.server, f.owner, `${f.base}/requests`, post(f.input));
  assert.equal(created.status, 201);
  const directory = await installFixtureGraph(f.cwd);
  await f.client.packageActivate('pm-graph', { project: true });
  const ready = await authedFetch(f.server, f.owner, f.base);
  assert.equal(ready.status, 200, await ready.clone().text());
  const page = await ready.json() as { requests: DecisionRequest[]; total: number };
  assert.equal(page.total, 1);
  assert.equal(page.requests[0].planId, f.input.planId);

  // Drop the declaration at the provider's grant recheck, after admission but before reading the corpus.
  setLogLevel(t, 'error');
  const logs = captureLogs(t);
  let grants = 0;
  const query = t.mock.method(pool, 'query', new Proxy(pool.query, {
    async apply(target, receiver, args) {
      const result = await Reflect.apply(target, receiver, args);
      if (typeof args[0] === 'string' && args[0].includes('WITH principals AS') && ++grants === 4) {
        await copyFile(path.join('node_modules', 'pm-graph', 'manifest.json'), path.join(directory, 'manifest.json'));
      }
      return result;
    },
  }));
  const raced = await authedFetch(f.server, f.owner, f.base).finally(() => query.mock.restore());
  assert.equal(grants, 4, 'manifest changed after the initial inventory check');
  assert.equal(raced.status, 503);
  assert.deepEqual(await raced.json(), {
    code: 'unavailable', error: 'unavailable', remedy: 'Inspect tracker health and availability before refreshing the inbox.',
  });

  // The next request meets the original copy-and-activate shape during admission.
  const refused = await authedFetch(f.server, f.owner, f.base);
  assert.equal(refused.status, 503);
  assert.deepEqual(await refused.json(), {
    code: 'unavailable', error: 'Decision inbox unavailable', remedy: 'Retry after checking tracker availability and writer locks.',
  });
  const records = logs.map(line => {
    const { timestamp: _timestamp, ...fields } = JSON.parse(line) as Record<string, unknown>;
    return fields;
  });
  assert.deepEqual(records, [raced, refused].map(response => ({
    level: 'error', event: 'decision_inbox_failed', request_id: response.headers.get('x-request-id'),
    reason: 'inventory_extension_types_unavailable',
  })));
});
