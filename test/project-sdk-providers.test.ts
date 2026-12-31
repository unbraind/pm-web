/** Browser and history service contracts over real filesystem SDK and PostgreSQL grant fixtures. */
import assert from 'node:assert/strict';
import { appendFile, cp, readFile, rename, rm, stat, symlink, truncate, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createServer } from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';
import { test, type TestContext } from 'node:test';
import { getHistoryPath, readHistorySnapshot, readSettings, writeSettings } from '@unbrained/pm-cli/sdk';
import { pool } from '../src/db.ts';
import { readAuthorizedProject, ProjectReadError } from '../src/services/authorized-project-reads.ts';
import { buildResumePacketFromHistory } from '../src/services/resume-packets.ts';
import { getAgentContext, publishAgentContext } from '../src/services/agent-context.ts';
import { authedFetch, ensureSchema, ProjectFixtureResources, seedProject, seedUserShare } from './helpers/pg-harness.ts';
import { createPlainContractTracker } from './helpers/plain-contract-tracker.ts';
import { deferred } from './helpers/deferred.ts';

/** Seed literal data exclusively under a disposable non-Git SDK workspace. */
async function setup(t: TestContext) {
  await ensureSchema();
  const resources = new ProjectFixtureResources(t);
  const root = await resources.directory('provider-read-', true);
  const owner = await resources.user();
  const viewer = await resources.user();
  const outsider = await resources.user();
  const project = await seedProject(owner.id);
  const second = await seedProject(owner.id);
  await seedUserShare(project.id, viewer.id, 'view');
  await seedUserShare(second.id, viewer.id, 'view');
  const cwd = path.join(root, owner.id, project.slug);
  const { pmRoot, client } = await createPlainContractTracker(cwd);
  const other = await createPlainContractTracker(path.join(root, owner.id, second.slug));
  const { item } = await client.create({ type: 'Task', title: 'Synthetic orchid alpha' });
  await client.create({ type: 'Task', title: 'Synthetic orchid beta' });
  const secondItem = (await other.client.create({ type: 'Task', title: 'Synthetic magnolia fixture' })).item;
  const server = await resources.server();
  return { owner, viewer, outsider, project, second, secondItem, cwd, pmRoot, client, item, server };
}

/** Submit HTTP JSON through the real authentication and CSRF fixture. */
async function search(f: Awaited<ReturnType<typeof setup>>, input: Record<string, unknown>, user = f.owner, project = f.project.id) {
  return authedFetch(f.server, user, `/api/projects/${project}/pm/search`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ query: 'orchid', mode: 'keyword', ...input }),
  });
}

test('native SDK list and POST search bind continuations to project, principal, effective grant and physical provider', async t => {
  const f = await setup(t);
  const route = (project: string, token?: string) => `/api/projects/${project}/pm/list-all?type=Task&limit=1${token ? `&after=${token}` : ''}`;
  const list = (user = f.viewer, project = f.project.id, token?: string) => authedFetch(f.server, user, route(project, token));
  const first = await list();
  assert.equal(first.status, 200);
  const page = await first.json() as { next_cursor: string; items: Array<{ id: string }> };
  assert.equal(page.items.length, 1);
  assert.ok(page.next_cursor);
  const continuation = await list(f.viewer, f.project.id, page.next_cursor);
  assert.equal(continuation.status, 200);
  assert.notEqual((await continuation.json()).items[0].id, page.items[0].id);
  assert.equal((await list(f.owner, f.project.id, page.next_cursor)).status, 400, 'principal mismatch');
  assert.equal((await list(f.viewer, f.second.id, page.next_cursor)).status, 400, 'project mismatch');
  assert.equal((await list(f.outsider, f.project.id, page.next_cursor)).status, 404, 'no project grant');
  assert.equal((await list(f.viewer, f.project.id, (page.next_cursor[0] === 'A' ? 'B' : 'A') + page.next_cursor.slice(1))).status, 400, 'tampered continuation');
  await pool.query("UPDATE pm_project_shares SET permission='edit' WHERE project_id=$1 AND shared_with_user_id=$2", [f.project.id, f.viewer.id]);
  assert.equal((await list(f.viewer, f.project.id, page.next_cursor)).status, 400, 'effective edit grant changed');

  await f.client.schemaAddField('fixture_marker', { type: 'string' });
  await f.client.run('update', { options: { id: f.item.id, fixtureMarker: 'provider-verified' } });
  const detail = await authedFetch(f.server, f.viewer, `/api/projects/${f.project.id}/pm/get/${f.item.id}`);
  assert.equal(detail.status, 200);
  assert.equal((await detail.json()).item.fixture_marker, 'provider-verified');

  const settings = await readSettings(f.pmRoot);
  await writeSettings(f.pmRoot, { ...settings, search: { ...settings.search, max_results: 1 } });
  const firstSearch = await search(f, {});
  assert.equal(firstSearch.status, 200, await firstSearch.clone().text());
  const hit = await firstSearch.json() as { next_cursor: string; count: number };
  assert.equal(hit.count, 1);
  assert.ok(hit.next_cursor);
  assert.equal((await search(f, { after: hit.next_cursor })).status, 200);
  assert.equal((await search(f, { after: hit.next_cursor }, f.viewer)).status, 400);
  assert.equal((await search(f, { query: 'beta', after: hit.next_cursor })).status, 400);
  assert.equal((await search(f, {}, f.outsider)).status, 404);

  const ownerCursor = (await (await list(f.owner)).json()).next_cursor as string;
  const previous = `${f.cwd}-previous`;
  await rename(f.cwd, previous);
  await cp(previous, f.cwd, { recursive: true });
  assert.equal((await list(f.owner, f.project.id, ownerCursor)).status, 400, 'byte-identical replacement is not the former provider');
  assert.equal((await search(f, { after: hit.next_cursor })).status, 400);
});

/** Hold only the real SDK's loopback embedding request, not the server, SDK API, or tracker. */
test('a slow ranked SDK search does not serialize another project', { timeout: 25_000 }, async t => {
  const f = await setup(t);
  const started = deferred<void>();
  const release = deferred<void>();
  const events: string[] = [];
  const backend = createServer(async (req, res) => {
    req.resume();
    res.setHeader('content-type', 'application/json');
    const endpoint = req.url ?? '';
    events.push(endpoint);
    if (endpoint === '/api/embed') {
      started.resolve();
      await release.promise;
      res.end(JSON.stringify({ embeddings: [[1, 0]] }));
    } else {
      res.end(JSON.stringify({ status: 'ok', result: [] }));
    }
  });
  await new Promise<void>(resolve => { backend.listen(0, '127.0.0.1', resolve); });
  t.after(() => new Promise<void>(resolve => { backend.close(() => resolve()); }));
  const address = backend.address();
  assert.ok(address && typeof address !== 'string');
  const loopback = `http://127.0.0.1:${address.port}`;
  const settings = await readSettings(f.pmRoot);
  await writeSettings(f.pmRoot, {
    ...settings,
    search: { ...settings.search, provider: 'ollama', embedding_timeout_ms: 15_000 },
    providers: { ollama: { base_url: loopback, model: 'synthetic-embedding' }, openai: { base_url: '', api_key: '', model: '' } },
    vector_store: { ...settings.vector_store, adapter: 'qdrant', qdrant: { url: loopback, api_key: '' }, lancedb: { path: '' } },
  });

  const slow = search(f, { mode: 'hybrid' });
  let fast: Promise<void> | undefined;
  const timers = new AbortController();
  /** Bound scheduling without letting a timeout driver outlive the fixture. */
  const deadline = (ms: number, message: string) => sleep(ms, undefined, { signal: timers.signal }).then(() => assert.fail(message));
  try {
    await Promise.race([
      started.promise,
      slow.then(async result => assert.fail(`Ranked search ended before invoking the embedding provider: ${result.status} ${await result.clone().text()} (${events.join(', ')})`)),
      deadline(8_000, 'SDK did not reach the synthetic embedding provider'),
    ]);
    fast = (async () => {
      const [ranked, detail] = await Promise.all([
        search(f, { query: 'magnolia' }, f.owner, f.second.id),
        authedFetch(f.server, f.viewer, `/api/projects/${f.second.id}/pm/get/${f.secondItem.id}`),
      ]);
      assert.equal(ranked.status, 200, await ranked.clone().text());
      assert.equal((await ranked.json()).count, 1);
      assert.equal(detail.status, 200);
      assert.equal((await detail.json()).item.title, 'Synthetic magnolia fixture');
    })();
    await Promise.race([fast, deadline(3_000, 'another project exceeded its 3 s budget while the embedding query was pending')]);
  } finally {
    timers.abort();
    release.resolve();
    await Promise.allSettled([slow, fast]);
  }
  const response = await slow;
  assert.equal(response.status, 200, await response.clone().text());
});

test('one-row history uses physical SDK positions, refuses a rewritten prefix, missing stream and oversized resume', async t => {
  const f = await setup(t);
  const file = getHistoryPath(f.pmRoot, f.item.id);
  const initial = await readHistorySnapshot(file, f.item.id);
  assert.equal(initial.entries.length, 1);
  const entry = { ...initial.entries[0], op: 'update', patch: [], message: 'synthetic activity' };
  const lines = Array.from({ length: 10_000 }, (_, i) => JSON.stringify({ ...entry, message: `synthetic activity ${i + 2}` }));
  await appendFile(file, lines.join('\n') + '\n');
  const url = `/api/projects/${f.project.id}/pm/history/${f.item.id}`;
  const started = performance.now();
  const response = await authedFetch(f.server, f.viewer, `${url}?limit=1`);
  assert.equal(response.status, 200, await response.clone().text());
  const payload = await response.text();
  const latest = JSON.parse(payload) as { history: Array<{ index: number }>; next_cursor: string };
  assert.deepEqual(latest.history.map(row => row.index), [10_001]);
  t.diagnostic(`One-row activity: ${(await stat(file)).size} authoritative bytes, ${Buffer.byteLength(payload)} HTTP bytes, ${Math.round(performance.now() - started)} ms wall`);
  const packet = await publishAgentContext(f.project.id, f.owner.id, {
    agent: 'synthetic-agent', question: 'Synthetic activity?', items: [f.item.id], viewers: [f.viewer.id], consent: true, receipts: [], gaps: [],
  });
  const resumeUrl = `/api/projects/${f.project.id}/pm/agent-context/${packet.id}/resume?revision=${packet.revision}`;
  const resumeStarted = performance.now();
  const oversized = await authedFetch(f.server, f.viewer, resumeUrl);
  const oversizedBody = await oversized.json();
  assert.equal(oversized.status, 503);
  assert.equal(oversizedBody.code, 'unavailable');
  assert.equal('cursor' in oversizedBody, false);
  t.diagnostic(`Oversized resume: 10001 physical events, ${(await stat(file)).size} authoritative bytes, ${Math.round(performance.now() - resumeStarted)} ms wall`);

  await f.client.update(f.item.id, { title: 'Concurrent native append' });
  const olderUrl = `${url}?limit=1&cursor=${latest.next_cursor}`;
  const older = await authedFetch(f.server, f.viewer, olderUrl);
  assert.equal(older.status, 200);
  assert.equal((await older.json()).history[0].index, 10_000);
  const all = await readFile(file, 'utf8');
  await writeFile(file, all.replace('synthetic activity 2', 'rewritten activity 2'));
  assert.equal((await authedFetch(f.server, f.viewer, olderUrl)).status, 409);
  await rm(file);
  assert.equal((await authedFetch(f.server, f.viewer, url)).status, 503);
  await assert.rejects(stat(file), { code: 'ENOENT' }, 'view-only reads cannot create missing history');
});

test('viewer history leaves an absent stream untouched under both history policies', async t => {
  const f = await setup(t);
  const file = getHistoryPath(f.pmRoot, f.item.id);
  const url = `/api/projects/${f.project.id}/pm/history/${f.item.id}`;
  const settings = await readSettings(f.pmRoot);
  assert.equal((await authedFetch(f.server, f.viewer, url)).status, 200);
  await rm(file);
  for (const [missing_stream, status] of [['auto_create', 503], ['strict_error', 404]] as const) {
    await writeSettings(f.pmRoot, { ...settings, history: { ...settings.history, missing_stream } });
    const response = await authedFetch(f.server, f.viewer, url);
    assert.equal(response.status, status);
    assert.equal((await response.json()).code, status === 503 ? 'history_unavailable' : 'history_not_found');
    await assert.rejects(stat(file), { code: 'ENOENT' });
  }
});

test('graph and packet data cannot escape after live admission changes', async t => {
  const f = await setup(t);
  const packet = await publishAgentContext(f.project.id, f.owner.id, {
    agent: 'synthetic-agent', question: 'Synthetic packet?', items: [f.item.id], viewers: [f.viewer.id], consent: true, receipts: [], gaps: [],
  });
  const binding = { project: f.project.id, principal: f.viewer.id, id: packet.id, revision: packet.revision };
  const authorize = () => getAgentContext(binding.project, binding.principal, binding.id, binding.revision);
  await assert.rejects(readAuthorizedProject(f.viewer.id, f.project.id, 'graph', async reader => {
    const { graph } = await reader.graph();
    assert.ok(graph.nodes.some(node => node.id === f.item.id));
    await pool.query('DELETE FROM pm_project_shares WHERE project_id=$1 AND shared_with_user_id=$2', [f.project.id, f.viewer.id]);
    return graph;
  }), error => error instanceof ProjectReadError && error.status === 404);
  await seedUserShare(f.project.id, f.viewer.id, 'view');
  const consent = { id: packet.id, revision: packet.revision };
  await assert.rejects(readAuthorizedProject(f.viewer.id, f.project.id, 'resume', async reader => {
    const resume = await buildResumePacketFromHistory(reader, binding, {}, authorize);
    assert.equal(resume.receipt.baselineEvents, 1);
    // Revoke only the audience after the packet builder's final consent check.
    await pool.query("UPDATE pm_agent_context SET viewers='{}' WHERE id=$1", [packet.id]);
    return resume;
  }, undefined, { packet: consent }), error => error instanceof ProjectReadError && error.status === 404);
  await assert.rejects(readAuthorizedProject(f.viewer.id, f.project.id, 'item-folders', async reader => {
    assert.equal((await reader.get(f.item.id)).item.id, f.item.id);
    await pool.query('DELETE FROM pm_project_shares WHERE project_id=$1 AND shared_with_user_id=$2', [f.project.id, f.viewer.id]);
    // The following provider call would fail on the missing SDK settings rather than the grant.
    await rm(path.join(f.pmRoot, 'settings.json'));
    return reader.graph();
  }), error => error instanceof ProjectReadError && error.status === 404);
});

/** Pause after a real matching SQL read and commit the racing change through real PostgreSQL. */
async function afterQuery<T>(t: TestContext, match: (sql: string) => boolean, write: () => Promise<void>, request: () => Promise<T>): Promise<{ result: T; raced: boolean }> {
  let raced = false;
  const query = t.mock.method(pool, 'query', new Proxy(pool.query, {
    async apply(target, receiver, args) {
      const result = await Reflect.apply(target, receiver, args);
      if (!raced && typeof args[0] === 'string' && match(args[0])) {
        raced = true;
        await write();
      }
      return result;
    },
  }));
  try { return { result: await request(), raced }; }
  finally { query.mock.restore(); }
}

test('legacy patch-less history remains exact and malformed records are typed refusals', async t => {
  const f = await setup(t);
  const ts = '2026-01-01T00:00:00.000Z';
  const file = getHistoryPath(f.pmRoot, f.item.id);
  const legacy = { ts, op: 'create', author: 'fixture' };
  const path = `/api/projects/${f.project.id}/pm`;
  const timeline = `${path}/history/${f.item.id}?limit=1`;
  const packet = await publishAgentContext(f.project.id, f.owner.id, {
    agent: 'synthetic-agent', question: 'Legacy progress?', items: [f.item.id], viewers: [f.viewer.id], consent: true, receipts: [], gaps: [],
  });
  const resume = `${path}/agent-context/${packet.id}/resume?revision=${packet.revision}`;
  const admitted = await authedFetch(f.server, f.viewer, resume);
  assert.equal(admitted.status, 200);
  const baseline = await admitted.json();
  await appendFile(file, JSON.stringify(legacy) + '\n');

  const activity = await authedFetch(f.server, f.viewer, timeline);
  assert.equal(activity.status, 200, await activity.clone().text());
  assert.deepEqual((await activity.json()).history, [{ index: 2, timestamp: ts, action: 'create', author: 'fixture' }]);
  const exact = await readAuthorizedProject(f.viewer.id, f.project.id, 'item-history', reader => reader.history(f.item.id));
  assert.deepEqual(exact.entries[1], legacy, 'must not normalize an omitted patch into an empty property');
  const delta = await authedFetch(f.server, f.viewer, `${resume}&cursor=${baseline.cursor}`);
  assert.equal(delta.status, 200, await delta.clone().text());
  const { changes } = await delta.json();
  assert.equal(changes[0].version, 2);
  assert.deepEqual(changes[0].fields, []);
  const valid = await readFile(file, 'utf8');
  for (const malformed of ['{', 'null', JSON.stringify({ ...legacy, patch: null }),
    JSON.stringify({ ...legacy, author: 5 }), JSON.stringify({ ...legacy, patch: [{ op: 'replace', path: '/title' }] })]) {
    // Even corruption outside the returned one-row page must not be hidden.
    await writeFile(file, malformed + '\n' + valid);
    const refused = await authedFetch(f.server, f.viewer, timeline);
    assert.equal(refused.status, 503);
    assert.equal((await refused.json()).code, 'history_invalid_entry');
  }
  const refused = await authedFetch(f.server, f.viewer, resume);
  assert.equal(refused.status, 503);
  assert.equal((await refused.json()).code, 'history_invalid_entry');
});

test('decision inbox preserves live reader revocation and conflict instead of returning unavailable', async t => {
  const f = await setup(t);
  const route = `/api/projects/${f.project.id}/pm/decision-inbox`;
  assert.equal((await authedFetch(f.server, f.viewer, route)).status, 200);
  for (const action of ['permission', 'revoke'] as const) {
    let grants = 0;
    const { result, raced } = await afterQuery(t, sql => sql.includes('WITH principals AS') && ++grants === 3, async () => {
      if (action === 'permission') await pool.query("UPDATE pm_project_shares SET permission='edit' WHERE project_id=$1 AND shared_with_user_id=$2", [f.project.id, f.viewer.id]);
      else await pool.query('DELETE FROM pm_project_shares WHERE project_id=$1 AND shared_with_user_id=$2', [f.project.id, f.viewer.id]);
    }, () => authedFetch(f.server, f.viewer, route));
    assert.equal(raced, true, 'changed access between admitted binding and complete read');
    assert.equal(result.status, action === 'permission' ? 409 : 404, await result.clone().text());
    assert.equal('code' in await result.json(), false);
  }
});

test('resume distinguishes an in-flight packet republish from lost audience or project access', async t => {
  const f = await setup(t);
  const input = {
    agent: 'synthetic-agent', question: 'What changed?', items: [f.item.id], viewers: [f.viewer.id], consent: true, receipts: [], gaps: [],
  };
  for (const change of ['republish', 'audience', 'project'] as const) {
    const packet = await publishAgentContext(f.project.id, f.owner.id, input);
    const route = `/api/projects/${f.project.id}/pm/agent-context/${packet.id}/resume?revision=${packet.revision}`;
    const { result, raced } = await afterQuery(t, sql => sql.includes('SELECT packet FROM pm_agent_context WHERE project_id=$1 AND id=$2'), async () => {
      await publishAgentContext(f.project.id, f.owner.id, { ...input, question: 'Revised synthetic question', viewers: change === 'audience' ? [] : input.viewers }, packet);
      if (change === 'project') await pool.query('DELETE FROM pm_project_shares WHERE project_id=$1 AND shared_with_user_id=$2', [f.project.id, f.viewer.id]);
    }, () => authedFetch(f.server, f.viewer, route));
    assert.equal(raced, true, 'changed metadata after the real packet preflight returned its old revision');
    assert.equal(result.status, change === 'republish' ? 409 : 404, await result.clone().text());
    const body = await result.json();
    assert.equal(body.code, change === 'republish' ? 'revision_conflict' : 'not_found');
    assert.equal('cursor' in body, false);
    if (change !== 'republish') {
      const hidden = await authedFetch(f.server, f.outsider, route);
      assert.deepEqual(body, await hidden.json(), 'all hidden packets share the same refusal and remedy');
    }
  }
});

test('calendar JSON uses the native agenda from today on and rechecks access before releasing it', async t => {
  const f = await setup(t);
  // The last day of a month: a date without a time is midnight, and by noon it is still the day the work is due.
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-31T12:00:00Z') });
  await f.client.update(f.item.id, { deadline: '2026-12-31' });
  const route = `/api/projects/${f.project.id}/pm/calendar`;
  const control = await authedFetch(f.server, f.viewer, route);
  assert.equal(control.status, 200, await control.clone().text());
  const calendar = await control.json();
  const head = await authedFetch(f.server, f.viewer, route, { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(await head.text(), '');
  let grants = 0;
  const { result, raced } = await afterQuery(t, sql => sql.includes('WITH principals AS') && ++grants === 5, async () => {
    await pool.query('DELETE FROM pm_project_shares WHERE project_id=$1 AND shared_with_user_id=$2', [f.project.id, f.viewer.id]);
  }, () => authedFetch(f.server, f.viewer, route));
  assert.equal(result.status, 404, await result.clone().text());
  assert.equal(raced, true, 'revoked after the provider read but before its final grant check completed');
  assert.equal(result.headers.get('cache-control'), 'no-store, private');
  assert.deepEqual(await result.json(), { error: 'Project not found' });
  assert.equal(calendar.view, 'agenda');
  assert.ok(calendar.events.some((event: { item_id: string; kind: string }) => event.item_id === f.item.id && event.kind === 'deadline'));
});


test('resume rejects a cursor from a byte-identical tracker replacement', async t => {
  const f = await setup(t);
  const packet = await publishAgentContext(f.project.id, f.owner.id, {
    agent: 'synthetic', question: 'What changed?', items: [f.item.id], viewers: [f.viewer.id], consent: true, receipts: [], gaps: [],
  });
  const url = `/api/projects/${f.project.id}/pm/agent-context/${packet.id}/resume?revision=${packet.revision}`;
  const initial = await authedFetch(f.server, f.viewer, url);
  assert.equal(initial.status, 200);
  const baseline = await initial.json();
  const cursorUrl = `${url}&cursor=${baseline.cursor}`;
  assert.equal((await authedFetch(f.server, f.viewer, cursorUrl)).status, 200);
  const replaced = f.pmRoot + '-old';
  await rename(f.pmRoot, replaced);
  await cp(replaced, f.pmRoot, { recursive: true });
  const history = getHistoryPath(f.pmRoot, f.item.id);
  assert.deepEqual(await readFile(history), await readFile(getHistoryPath(replaced, f.item.id)));
  const refused = await authedFetch(f.server, f.viewer, cursorUrl);
  assert.equal(refused.status, 409);
  assert.equal((await refused.json()).code, 'reorientation_required');
  const current = await authedFetch(f.server, f.viewer, url);
  assert.equal(current.status, 200);
  assert.equal((await current.json()).receipt.baselineEvents, baseline.receipt.baselineEvents);
});

test('history and resume refuse a directory switched during the final SQL check', async t => {
  for (const kind of ['workspace-alias', 'tracker-alias', 'resume'] as const) await t.test(kind, async child => {
    const f = await setup(child);
    const packet = kind === 'resume' ? await publishAgentContext(f.project.id, f.owner.id, {
      agent: 'synthetic', question: 'Which tracker?', items: [f.item.id], viewers: [f.viewer.id], consent: true, receipts: [], gaps: [],
    }) : undefined;
    const url = `/api/projects/${f.project.id}/pm/${packet ? `agent-context/${packet.id}/resume?revision=${packet.revision}` : `history/${f.item.id}`}`;
    const directory = kind === 'workspace-alias' ? f.cwd : f.pmRoot;
    const original = directory + '-original', other = directory + '-other';
    const linkKind = process.platform === 'win32' ? 'junction' : 'dir';
    if (!packet) {
      await rename(directory, original);
      await cp(original, other, { recursive: true });
      await symlink(original, directory, linkKind);
    }
    const request = () => authedFetch(f.server, f.viewer, url);
    const marker = packet ? 'JOIN pm_agent_context' : 'WITH principals AS';
    let total = 0;
    const good = await afterQuery(child, sql => { if (sql.includes(marker)) total++; return false; }, async () => {}, request);
    assert.equal(good.result.status, 200);
    assert.ok(total > 1, 'calibrate the successful final SQL grant check');
    let count = 0;
    const { result, raced } = await afterQuery(child, sql => sql.includes(marker) && ++count === total, async () => {
      if (packet) {
        await rename(directory, original);
        await cp(original, directory, { recursive: true });
      } else {
        await rm(directory);
        await symlink(other, directory, linkKind);
      }
    }, request);
    assert.equal(raced, true);
    assert.equal(result.status, 409);
    const body = await result.json();
    assert.equal(body.cursor ?? body.history, undefined);
    if (packet) assert.equal(body.code, 'reorientation_required');
    assert.equal((await request()).status, 200);
  });
});

test('provider refuses excess history bytes and shared events before decoding malformed rows', async t => {
  const f = await setup(t);
  const other = (await f.client.create({ type: 'Task', title: 'Second selected stream' })).item;
  const file = getHistoryPath(f.pmRoot, f.item.id);
  const packet = await publishAgentContext(f.project.id, f.owner.id, {
    agent: 'synthetic', question: 'Bounded source?', items: [f.item.id, other.id], viewers: [f.viewer.id], consent: true, receipts: [], gaps: [],
  });
  const base = `/api/projects/${f.project.id}/pm`;
  const timeline = () => authedFetch(f.server, f.viewer, `${base}/history/${f.item.id}?limit=1`);
  const resume = () => authedFetch(f.server, f.viewer, `${base}/agent-context/${packet.id}/resume?revision=${packet.revision}`);
  assert.equal(packet.items?.length, 2);
  const [first, second] = packet.items!.map(itemId => getHistoryPath(f.pmRoot, itemId));
  const seed = await readFile(file, 'utf8');
  const firstSeed = await readFile(first, 'utf8'), secondSeed = await readFile(second, 'utf8');
  await writeFile(file, '{invalid\n');
  await truncate(file, 16 * 1024 ** 2 + 1);
  const oversized = await timeline();
  assert.equal(oversized.status, 503);
  assert.equal((await oversized.json()).code, 'history_unavailable', 'byte refusal precedes JSONL decoding');
  await writeFile(file, seed);
  await writeFile(second, '{invalid\n');
  await truncate(second, 16 * 1024 ** 2 - Buffer.byteLength(firstSeed) + 1);
  const sharedBytes = await resume();
  assert.equal(sharedBytes.status, 503);
  assert.equal((await sharedBytes.json()).code, 'unavailable', 'remaining bytes, not a fresh per-stream allowance');
  await writeFile(first, firstSeed.repeat(10_000));
  await writeFile(second, '{invalid\n');
  const sharedEvents = await resume();
  assert.equal(sharedEvents.status, 503);
  assert.equal((await sharedEvents.json()).code, 'unavailable', 'remaining events, not a fresh per-stream allowance');
  await writeFile(first, firstSeed);
  await writeFile(second, secondSeed);
  assert.equal((await resume()).status, 200);
});
