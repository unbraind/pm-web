/** Browser and history service contracts over real filesystem SDK and PostgreSQL grant fixtures. */
import assert from 'node:assert/strict';
import { appendFile, cp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { getHistoryPath, readHistorySnapshot, readSettings, writeSettings } from '@unbrained/pm-cli/sdk';
import { pool } from '../src/db.ts';
import { readAuthorizedProject, ProjectReadError } from '../src/services/authorized-project-reads.ts';
import { buildResumePacketFromHistory } from '../src/services/resume-packets.ts';
import { getAgentContext, publishAgentContext } from '../src/services/agent-context.ts';
import { authedFetch, ensureSchema, ProjectFixtureResources, seedProject, seedUserShare } from './helpers/pg-harness.ts';
import { createPlainContractTracker } from './helpers/plain-contract-tracker.ts';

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
  await other.client.create({ type: 'Task', title: 'Unrelated private-project fixture' });
  const server = await resources.server();
  return { owner, viewer, outsider, project, second, cwd, pmRoot, client, item, server };
}

/** Submit HTTP JSON through the real authentication and CSRF fixture. */
async function search(f: Awaited<ReturnType<typeof setup>>, input: Record<string, unknown>, user = f.owner) {
  return authedFetch(f.server, user, `/api/projects/${f.project.id}/pm/search`, {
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

test('graph and packet data cannot escape after live admission changes', async t => {
  const f = await setup(t);
  const packet = await publishAgentContext(f.project.id, f.owner.id, {
    agent: 'synthetic-agent', question: 'Synthetic packet?', items: [f.item.id], viewers: [f.viewer.id], consent: true, receipts: [], gaps: [],
  });
  const binding = { project: f.project.id, principal: f.viewer.id, id: packet.id, revision: packet.revision };
  const authorize = () => getAgentContext(binding.project, binding.principal, binding.id, binding.revision);
  await assert.rejects(readAuthorizedProject(f.viewer.id, f.project.id, async reader => {
    const { graph } = await reader.graph();
    assert.ok(graph.nodes.some(node => node.id === f.item.id));
    await pool.query('DELETE FROM pm_project_shares WHERE project_id=$1 AND shared_with_user_id=$2', [f.project.id, f.viewer.id]);
    return graph;
  }), error => error instanceof ProjectReadError && error.status === 404);
  await seedUserShare(f.project.id, f.viewer.id, 'view');
  const consent = { id: packet.id, revision: packet.revision };
  await assert.rejects(readAuthorizedProject(f.viewer.id, f.project.id, async reader => {
    const resume = await buildResumePacketFromHistory(reader, binding, {}, authorize);
    assert.equal(resume.receipt.baselineEvents, 1);
    // Revoke only the audience after the packet builder's final consent check.
    await pool.query("UPDATE pm_agent_context SET viewers='{}' WHERE id=$1", [packet.id]);
    return resume;
  }, undefined, { packet: consent }), error => error instanceof ProjectReadError && error.status === 404);
  await assert.rejects(readAuthorizedProject(f.viewer.id, f.project.id, async reader => {
    assert.equal((await reader.get(f.item.id)).item.id, f.item.id);
    await pool.query('DELETE FROM pm_project_shares WHERE project_id=$1 AND shared_with_user_id=$2', [f.project.id, f.viewer.id]);
    // The following provider call would fail on the missing SDK settings rather than the grant.
    await rm(path.join(f.pmRoot, 'settings.json'));
    return reader.graph();
  }), error => error instanceof ProjectReadError && error.status === 404);
});
