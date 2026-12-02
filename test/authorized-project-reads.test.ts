import assert from 'node:assert/strict';
import { deferred } from './helpers/deferred.ts';
import { copyAdmissionFixture } from './helpers/admission-fixture.ts';
import test, { type TestContext } from 'node:test';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import fs, { existsSync, readFileSync } from 'node:fs';
import { createRequire, registerHooks, syncBuiltinESMExports } from 'node:module';
import { chmod, cp, mkdir, mkdtemp, readFile, rename, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PmClient, readSettingsWithMetadata, writeWorkspaceJsonWithHistory } from '@unbrained/pm-cli/sdk';
import { pool } from '../src/db.ts';
import { publishAgentContext } from '../src/services/agent-context.ts';
import { reportChangedInode } from "./helpers/project-entry-stamp.ts";
import { ProjectReadError, readAuthorizedProject, type ProjectItemReader } from '../src/services/authorized-project-reads.ts';
import { assertObservationalInventoryWarnings, pinProjectStorage, readCompletePmItems, runGetItemAt, runOnPinnedStorage, runPm, runSerialized } from '../src/services/pm-runner.ts';
import { readAcrossStorageSwitch } from './helpers/workspace-alias-probe.ts';
import { waitForProbe } from './helpers/probe.ts';
import { createPlainContractTracker } from './helpers/plain-contract-tracker.ts';
import { ProjectFixtureResources, authedFetch, ensureSchema, seedProject, seedUser, seedUserShare, startApp } from './helpers/pg-harness.ts';
import { captureLogs, setLogLevel } from './helpers/stdout-logs.ts';
import { configureProjectEventPublisher } from '../src/services/sse.ts';
import type * as CapacityTraceModule from '../scripts/capacity-trace.ts';
import { startEphemeralServer } from './helpers/ephemeral-server.ts';
import type * as BuiltApp from '../dist/app.js';
import type * as BuiltDb from '../dist/db.js';
import type * as BuiltRunner from '../dist/services/pm-runner.js';
import type * as BuiltSse from '../dist/services/sse.js';

/** Own one isolated real tracker, grant set and HTTP server through test teardown. */
async function fixture(t: Pick<TestContext, 'after'>, checkpoint: (stage: string, value?: string) => void = () => undefined) {
  const resources = new ProjectFixtureResources(t);
  await ensureSchema();
  const root = await resources.directory('authorized-reads-', true);
  checkpoint('directory', root);
  const owner = await resources.user(); checkpoint('owner', owner.id);
  const viewer = await resources.user(); checkpoint('viewer', viewer.id);
  const outsider = await resources.user(); checkpoint('outsider', outsider.id);
  const project = await seedProject(owner.id); checkpoint('project', project.id);
  await seedUserShare(project.id, viewer.id, 'view'); checkpoint('share');
  const cwd = path.join(root, owner.id, project.slug);
  const { client, pmRoot } = await createPlainContractTracker(cwd); checkpoint('tracker');
  const { item } = await client.create({ type: 'Task', title: 'Authorized native item', description: 'Synthetic read fixture', body: 'full body needle' }); checkpoint('item');
  const server = await resources.server(); checkpoint('server', server.url('/'));
  return { root, cwd, pmRoot, client, item, server, owner, viewer, outsider, project };
}

/** Inject a failure after every real acquisition, without replacing the SDK, SQL or HTTP server. */
test('partial fixture acquisition cleans every resource and restores the previous project root', async t => {
  const previous = process.env.PROJECTS_ROOT;
  for (const failure of ['directory', 'owner', 'viewer', 'outsider', 'project', 'share', 'tracker', 'item', 'server']) {
    let cleanup: () => Promise<void> = async () => { assert.fail('teardown was not registered before setup'); };
    const observed = new Map<string, string>();
    try {
      await assert.rejects(fixture({ after: fn => { cleanup = async () => { await fn?.(t, () => undefined); }; } }, (stage, value) => {
        if (value) observed.set(stage, value);
        if (stage === failure) throw new Error('synthetic setup failure');
      }), /synthetic setup failure/);
    } finally { await cleanup(); }
    assert.equal(process.env.PROJECTS_ROOT, previous, failure);
    assert.equal(existsSync(observed.get('directory')!), false, failure);
    const users = ['owner', 'viewer', 'outsider'].flatMap(key => observed.has(key) ? [observed.get(key)!] : []);
    assert.equal((await pool.query('SELECT id FROM pm_users WHERE id=ANY($1::uuid[])', [users])).rowCount, 0, failure);
    if (observed.has('server')) await assert.rejects(fetch(observed.get('server')!));
  }
});

/** Run fixture changes in an independent process with only the synthetic database configuration. */
async function change(action: string, project: string, principal: string): Promise<void> {
  await promisify(execFile)(process.execPath, [fileURLToPath(new URL('./helpers/authorized-read-worker.ts', import.meta.url)), action, project, principal], {
    env: { DATABASE_URL: process.env.DATABASE_URL }, timeout: 30000,
  });
}

/** Real plain-directory items, real grants and an activated extension with a visible side effect. */
test('authorized item GET and HEAD reads never activate workspace extensions', async t => {
  const { cwd, pmRoot, item, server, viewer, outsider, project } = await fixture(t);
  const extension = path.join(pmRoot, 'extensions', 'read-marker'), marker = path.join(pmRoot, 'extensions', 'activated');
  await mkdir(extension, { recursive: true });
  await writeFile(path.join(extension, 'manifest.json'), JSON.stringify({ name: 'read-marker', version: '1.0.0', entry: './index.mjs', capabilities: ['commands'] }));
  await writeFile(path.join(extension, 'index.mjs'), "import { writeFileSync } from 'node:fs'; export function activate() { writeFileSync(new URL('../activated', import.meta.url), 'activated'); }");
  await new PmClient({ pmRoot, cwd }).get(item.id);
  assert.equal(existsSync(marker), true, 'control proves the actual SDK activates the extension');
  await rm(marker);
  const settings = await readFile(path.join(pmRoot, 'settings.json'));
  const history = await readFile(path.join(pmRoot, 'history', `${item.id}.jsonl`));
  assert.equal(existsSync(path.join(cwd, '.git')), false);
  for (const endpoint of [`history/${item.id}`, `get/${item.id}`, `at/${item.id}/1`, 'search?q=needle', 'board', 'export', 'calendar.ics']) {
    await t.test(endpoint, async () => {
      await rm(marker, { force: true });
      const response = await authedFetch(server, viewer, `/api/projects/${project.id}/pm/${endpoint}`);
      assert.equal(response.status, 200, await response.clone().text());
      assert.equal(existsSync(marker), false, `${endpoint} activated an extension for a viewer`);
      assert.match(response.headers.get('cache-control') ?? '', /no-store/);
      if (endpoint === 'board') {
        const board = await response.json() as { count: number; columns: Array<{ items: Array<{ id: string }> }> };
        assert.equal(board.count, 1);
        assert.ok(board.columns.some(column => column.items.some(row => row.id === item.id)));
      }
      if (endpoint.startsWith('search')) assert.equal((await response.json()).items[0].id, item.id);
      const head = await authedFetch(server, viewer, `/api/projects/${project.id}/pm/${endpoint}`, { method: 'HEAD' });
      assert.equal(head.status, 200);
      assert.equal(existsSync(marker), false);
    });
  }
  const denied = await authedFetch(server, outsider, `/api/projects/${project.id}/pm/get/${item.id}`);
  assert.equal(denied.status, 404);
  assert.deepEqual(await readFile(path.join(pmRoot, 'settings.json')), settings);
  assert.deepEqual(await readFile(path.join(pmRoot, 'history', `${item.id}.jsonl`)), history);
});

/** Returning cached capabilities never returns cached authorization or item values. */
test('read bindings isolate principals and grants while observing independent SDK writes', async t => {
  const { viewer, owner, outsider, project, pmRoot, item, client } = await fixture(t);
  const capture = (principal: string) => readAuthorizedProject(principal, project.id, async reader => {
    assert.equal((await reader.get(item.id)).item.id, item.id);
    return reader;
  });
  const first = await capture(viewer.id);
  assert.notEqual(await capture(viewer.id.toUpperCase()), first, 'each callback owns a fresh scoped facade for the normalized principal');
  await seedUserShare(project.id, outsider.id, 'view');
  assert.notEqual(await capture(outsider.id), first, 'equal permissions do not make principals interchangeable');
  assert.notEqual(await capture(owner.id), first, 'different principals never share a capability handle');
  await pool.query("UPDATE pm_project_shares SET permission='edit' WHERE project_id=$1", [project.id]);
  const editor = await capture(viewer.id);
  assert.notEqual(editor, first, 'a changed effective grant must select a different binding');
  await readAuthorizedProject(viewer.id, project.id, async reader => {
    await change('update-item', pmRoot, item.id);
    assert.equal((await reader.get(item.id)).item.title, 'Changed by independent writer');
    assert.equal((await reader.at(item.id, '1')).document.metadata.title, item.title);
    assert.equal((await reader.complete(true)).items[0].body, 'full body needle');
  });
  assert.notEqual(first.historyScope, editor.historyScope);
  await readAuthorizedProject(viewer.id, project.id, async reader => {
    assert.equal(reader.historyScope, editor.historyScope);
    const entries = await reader.entries(item.id);
    assert.deepEqual(await reader.timeline(item.id), entries);
    const facts = await reader.mutationPage(item.id);
    assert.deepEqual(facts.events.map(event => event.entry), entries);
  });
  assert.equal((await client.get(item.id)).item.title, 'Changed by independent writer');
  await change('revoke', project.id, viewer.id);
  let readCalled = false;
  await assert.rejects(readAuthorizedProject(viewer.id, project.id, async () => { readCalled = true; }), error => error instanceof ProjectReadError && error.status === 404);
  assert.equal(readCalled, false, 'cached bindings must never bypass revoked access');
});

/** Escaped readers, including extracted methods, expire on success, failure and final admission refusal. */
test('reader capabilities expire when their owning callback settles', async t => {
  const { viewer, project, item } = await fixture(t);
  for (const outcome of ['success', 'failure', 'revoked']) {
    await seedUserShare(project.id, viewer.id, 'view');
    let captured!: ProjectItemReader;
    const pending = readAuthorizedProject(viewer.id, project.id, async reader => {
      captured = reader;
      assert.equal((await reader.get(item.id)).item.id, item.id);
      await reader.complete();
      await reader.at(item.id, '1');
      await reader.contracts();
      if (outcome === 'failure') throw new Error('synthetic callback failure');
      if (outcome === 'revoked') await change('revoke', project.id, viewer.id);
      return reader;
    });
    if (outcome === 'success') assert.equal(await pending, captured);
    else await assert.rejects(pending);
    await change('revoke', project.id, viewer.id);
    const { get, complete, at, contracts, entries, readEntries, timeline, timelineWindow, mutationPage } = captured;
    for (const operation of [() => get(item.id), () => complete(true), () => at(item.id, '1'), () => contracts(), () => entries(item.id), () => readEntries(item.id, { events: 1, bytes: 8192 }), () => timeline(item.id), () => timelineWindow(item.id, 1), () => mutationPage(item.id)]) {
      await assert.rejects(operation(), error => error instanceof ProjectReadError && error.status === 409);
    }
  }
});

/** A separate process changes the grant or storage mapping after the SDK read and before admission. */
test('reads discard results when authorization or storage binding changes in flight', async t => {
  const { viewer, project, item } = await fixture(t);
  for (const action of ['downgrade', 'rebind', 'revoke']) {
    await t.test(action, async () => {
      await pool.query("UPDATE pm_project_shares SET permission='edit' WHERE project_id=$1", [project.id]);
      await assert.rejects(readAuthorizedProject(viewer.id, project.id, async reader => {
        const result = await reader.get(item.id);
        await change(action, project.id, viewer.id);
        return result;
      }), error => error instanceof ProjectReadError && error.status === (action === 'revoke' ? 404 : 409));
      if (action === 'rebind') await pool.query('UPDATE pm_projects SET slug=$2 WHERE id=$1', [project.id, project.slug]);
    });
  }
});

/** Provider failures and invalid references remain distinct from absent authority, without leaking paths. */
test('authorized reads fail closed for corrupt or absent trackers and invalid historical references', async t => {
  const { server, viewer, outsider, project, pmRoot, item, cwd } = await fixture(t);
  const base = `/api/projects/${project.id}/pm`;
  const invalid = await authedFetch(server, viewer, `${base}/at/${item.id}/invalid-ref`);
  assert.equal(invalid.status, 400);
  assert.equal((await authedFetch(server, viewer, `${base}/get/contract-missing`)).status, 404);
  const file = path.join(pmRoot, 'tasks', `${item.id}.toon`);
  await writeFile(file, 'invalid tracker bytes: [');
  const refused = await authedFetch(server, viewer, `${base}/export`);
  assert.equal(refused.status, 503);
  assert.doesNotMatch(await refused.text(), new RegExp(cwd.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  await rm(pmRoot, { recursive: true });
  assert.equal((await authedFetch(server, viewer, `${base}/search?q=needle`)).status, 503);
  assert.equal((await authedFetch(server, outsider, `${base}/search?q=needle`)).status, 404);
  assert.equal(existsSync(pmRoot), false, 'a read must not bootstrap an absent tracker');
});

/** Relative deployment roots and resolved SDK bindings must share one local mutation queue. */
test('directory bindings serialize physical, relative and symlink aliases of a non-git tracker', async t => {
  const { cwd, pmRoot, item, client } = await fixture(t);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const alias = path.join(path.dirname(cwd), 'workspace-alias');
  await symlink(cwd, alias, process.platform === 'win32' ? 'junction' : 'dir');
  const held = runOnPinnedStorage(await pinProjectStorage(alias), () => gate);
  let entered = false;
  const directories = [cwd, path.relative(process.cwd(), cwd), path.join(alias, '.')];
  const admissions = directories.map(() => deferred<void>());
  const metadataReady = deferred<void>(), releaseMetadata = deferred<void>();
  const original = fs.promises.realpath;
  let lookups = 0, metadataReleased = false, admittedEarly = false;
  Reflect.set(fs.promises, 'realpath', new Proxy(original, {
    async apply(target, receiver, args) {
      const result = await Reflect.apply(target, receiver, args);
      if ([cwd, alias].includes(path.resolve(String(args[0])))) {
        if (++lookups === directories.length) metadataReady.resolve();
        await releaseMetadata.promise;
      }
      return result;
    },
  }));
  const queued = Promise.all(directories.map((directory, index) =>
    runSerialized(directory, async () => { entered = true; return client.get(item.id); }, () => {
      if (!metadataReleased) admittedEarly = true;
      admissions[index]!.resolve();
    })));
  try {
    await waitForProbe('alias metadata discovery', metadataReady.promise, queued);
    await new Promise<void>(resolve => { setImmediate(resolve); });
    assert.equal(admittedEarly, false, 'no alias may be admitted while its metadata resolution is held');
    metadataReleased = true;
    releaseMetadata.resolve();
    await waitForProbe('directory alias admissions', Promise.all(admissions.map(a => a.promise)), queued);
    await change('update-item', pmRoot, item.id);
    assert.equal(entered, false, 'resolved read binding overtook the existing relative-root queue');
  } finally {
    releaseMetadata.resolve();
    release();
    try { await held; await queued; }
    finally { Reflect.set(fs.promises, 'realpath', original); }
  }
});

/** Queue one read behind its physical tracker, change its fixture, and verify the callback stayed blocked. */
async function assertQueuedStorageRefusal(cwd: string, principal: string, projectId: string, changeStamp: () => void): Promise<void> {
  let called = false;
  const release = deferred<void>(), selected = deferred<void>();
  const hold = runOnPinnedStorage(await pinProjectStorage(cwd), () => release.promise);
  const result = readAuthorizedProject(principal, projectId, async () => { called = true; }, selected.resolve);
  const refused = assert.rejects(result, error => error instanceof ProjectReadError && error.status === 409);
  try {
    await waitForProbe('authorized read admission', selected.promise, refused);
    changeStamp();
  } finally { release.resolve(); await Promise.allSettled([hold, refused]); }
  await hold;
  await refused;
  assert.equal(called, false);
}

/** Recreated directory metadata invalidates queued authority even when both path strings stay identical. */
test('authorized reads refuse changed admission stamps before invoking the reader', async t => {
  const { viewer, project, cwd } = await fixture(t);
  let admitted = false;
  reportChangedInode(t, cwd, () => admitted);
  await assertQueuedStorageRefusal(cwd, viewer.id, project.id, () => { admitted = true; });
});

/** An unchanged alias is valid, but neither of its resolved directories may change identity while queued. */
test('authorized reads refuse changed identities behind unchanged directory aliases', async t => {
  const { root, cwd, viewer, project, item } = await fixture(t);
  const workspace = path.join(root, 'workspace-target');
  const tracker = path.join(root, 'tracker-target');
  const linkType = process.platform === 'win32' ? 'junction' : 'dir';
  await rename(cwd, workspace);
  await symlink(workspace, cwd, linkType);
  const trackerLink = path.join(workspace, '.agents', 'pm');
  await rename(trackerLink, tracker);
  await symlink(tracker, trackerLink, linkType);
  assert.equal(await readAuthorizedProject(viewer.id, project.id, async reader => (await reader.get(item.id)).item.id), item.id);

  for (const [label, directory] of [['workspace', workspace], ['tracker', tracker]] as const) {
    await t.test(label, async t => {
      let changed = false;
      reportChangedInode(t, directory, () => changed);
      await assertQueuedStorageRefusal(cwd, viewer.id, project.id, () => { changed = true; });
      changed = false;
      await assert.rejects(readAuthorizedProject(viewer.id, project.id, async reader => {
        const id = (await reader.get(item.id)).item.id;
        changed = true;
        return id;
      }), error => error instanceof ProjectReadError && error.status === 409);
    });
  }
});

/** Verify the transport maps a pin conflict to the documented status with no item body. */
test('GET reports changed admission stamps as HTTP 409', async t => {
  const { viewer, project, cwd, server, item } = await fixture(t);
  let observations = 0;
  reportChangedInode(t, cwd, () => ++observations > 1);
  const response = await authedFetch(server, viewer, `/api/projects/${project.id}/pm/get/${item.id}`);
  assert.equal(response.status, 409);
  assert.deepEqual(await response.json(), { error: 'Project access changed; retry the read.' });
});

/** Simulate a changed tracker only after the scoped complete read reaches settings metadata. */
test('complete reads report tracker changes during the scoped operation as HTTP 409', async t => {
  const { viewer, project, pmRoot, server } = await fixture(t);
  const settings = path.join(fs.realpathSync(pmRoot), 'settings.json');
  // The board also reads contracts before calling complete().
  for (const [endpoint, precedingReads] of [['search?q=needle', 1], ['board', 2], ['export', 1], ['calendar.ics', 1]] as const) {
    for (const method of ['GET', 'HEAD']) {
      await t.test(`${method} ${endpoint}`, async t => {
        let settingsObserved = false;
        let completedSettingsReads = 0;
        let changed = false;
        reportChangedInode(t, pmRoot, () => {
          if (settingsObserved) {
            completedSettingsReads++;
            settingsObserved = false;
          }
          return changed;
        });
        const observedStat = t.mock.method(fs.promises, 'stat', new Proxy(fs.promises.stat, {
          async apply(target, receiver, args) {
            const result = await Reflect.apply(target, receiver, args);
            if (String(args[0]) === settings) {
              if (completedSettingsReads === precedingReads) changed = true;
              settingsObserved = true;
            }
            return result;
          },
        }));
        // SDK cache validation samples the settings stat even on a cache hit.
        syncBuiltinESMExports();
        try {
          const response = await authedFetch(server, viewer, `/api/projects/${project.id}/pm/${endpoint}`, { method });
          assert.equal(changed, true, 'both the preflight and the scoped settings reads ran');
          assert.equal(response.status, 409);
          assert.equal(response.headers.get('cache-control'), 'no-store, private');
          if (method === 'GET') assert.deepEqual(await response.json(), { error: 'Project access changed; retry the read.' });
          else assert.equal(await response.text(), '');
        } finally {
          observedStat.mock.restore();
          syncBuiltinESMExports();
        }
      });
    }
  }
});

/** Initial authorization does not permit storage reads after a separately committed queued revocation. */
test('revocation while an authorized read is queued prevents its storage callback', async t => {
  const { viewer, project, cwd, item } = await fixture(t);
  let selected!: () => void;
  const gate = deferred<void>();
  const held = runOnPinnedStorage(await pinProjectStorage(cwd), () => gate.promise);
  const authorized = new Promise<void>(resolve => { selected = resolve; });
  let called = false;
  const pending = readAuthorizedProject(viewer.id, project.id, async reader => { called = true; return reader.get(item.id); }, selected);
  const refused = assert.rejects(pending, error => error instanceof ProjectReadError && error.status === 404);
  try {
    await waitForProbe('authorized read admission', authorized, refused);
    await change('revoke', project.id, viewer.id);
  } finally { gate.resolve(); await Promise.allSettled([held, refused]); }
  await held;
  await refused;
  assert.equal(called, false, 'final authorization alone must not allow the storage callback to run');
});

/** Exercise the same real diagnostic requests for the supplied platform's permission semantics. */
async function failedReadReasons(t: TestContext, platform: NodeJS.Platform): Promise<unknown[]> {
  const { server, viewer, project, pmRoot, cwd } = await fixture(t);
  setLogLevel(t, 'error');
  const lines = captureLogs(t);
  const endpoint = `/api/projects/${project.id}/pm/search?q=needle`;
  const requests: Array<{ reason: string; requestId: string | null }> = [];
  // Windows chmod cannot remove read access; missing-root coverage still runs there.
  if (platform !== 'win32') {
    const mode = (await stat(pmRoot)).mode & 0o7777;
    try {
      await chmod(pmRoot, 0);
      const response = await authedFetch(server, viewer, endpoint);
      assert.equal(response.status, 503);
      requests.push({ reason: 'tracker_root_unreadable', requestId: response.headers.get('x-request-id') });
      assert.deepEqual(await response.json(), { error: 'Project items are temporarily unavailable', code: 'project_read_unavailable' });
    } finally { await chmod(pmRoot, mode); }
  }
  await rm(pmRoot, { recursive: true });
  const missing = await authedFetch(server, viewer, endpoint);
  assert.equal(missing.status, 503);
  requests.push({ reason: 'tracker_root_missing', requestId: missing.headers.get('x-request-id') });
  const records = lines.map(line => JSON.parse(line) as Record<string, unknown>).filter(row => row.event === 'project_read_unavailable');
  assert.deepEqual(records.map(row => ({ reason: row.reason, requestId: row.request_id })), requests);
  assert.ok(requests.every(row => row.requestId));
  for (const secret of [cwd, viewer.id, project.id, 'needle']) assert.equal(JSON.stringify(records).includes(secret), false);
  return records.map(row => row.reason);
}

/** Log only SDK reason categories and the middleware's generated request identity, never provider paths. */
test('failed project reads log distinct safe reasons with the response request identity', async t => {
  const reasons = await failedReadReasons(t, process.platform);
  assert.deepEqual(reasons, process.platform === 'win32'
    ? ['tracker_root_missing'] : ['tracker_root_unreadable', 'tracker_root_missing']);
});

/** Exercise Windows scheduling on every host without mocking SDK storage, grants or HTTP responses. */
test('Windows diagnostics retain missing-root coverage without POSIX unreadability', async t => {
  assert.deepEqual(await failedReadReasons(t, 'win32'), ['tracker_root_missing']);
});

/** Replace a directory symlink without removing the storage it currently names. */
async function retarget(link: string, target: string): Promise<void> {
  await rm(link);
  await symlink(target, link, process.platform === 'win32' ? 'junction' : 'dir');
}

/** A queued or running read must keep the storage captured at admission and refuse a later symlink switch. */
test('storage switches cannot escape authorized reads or queued SDK and CLI commands', async t => {
  const { root, cwd, owner, viewer, project, item } = await fixture(t);
  assert.equal(existsSync(path.join(cwd, '.git')), false);
  const storageA = path.join(root, 'storage-a');
  const storageB = path.join(root, 'storage-b');
  await rename(cwd, storageA);
  await symlink(storageA, cwd, process.platform === 'win32' ? 'junction' : 'dir');
  const other = await createPlainContractTracker(storageB);
  await other.client.create({ type: 'Task', title: 'SWITCHED-TARGET', description: 'Retargeted storage', body: 'must not be released' });
  const link = process.platform === 'win32' ? 'junction' : 'dir';

  for (const method of ['get', 'at', 'complete'] as const) {
    await retarget(cwd, storageA);
    let seen = '';
    let ready!: () => void;
    const started = new Promise<void>(resolve => { ready = resolve; });
    let continueRead!: () => void;
    const switched = new Promise<void>(resolve => { continueRead = resolve; });
    const pending = readAuthorizedProject(viewer.id, project.id, async reader => {
      ready();
      await switched;
      if (method === 'get') seen = (await reader.get(item.id)).item.title ?? '';
      else if (method === 'at') seen = (await reader.at(item.id, '1')).document.metadata.title ?? '';
      else seen = (await reader.complete()).items.find(row => row.id === item.id)?.title ?? '';
      return seen;
    });
    try {
      await waitForProbe(`authorized ${method} read`, started, pending);
      await retarget(cwd, storageB);
    } finally { continueRead(); await Promise.allSettled([pending]); }
    await assert.rejects(pending, error => error instanceof ProjectReadError && error.status === 409, method);
    assert.equal(seen, item.title, method);
    assert.notEqual(seen, 'SWITCHED-TARGET', method);
  }

  await retarget(cwd, storageA);
  const admitted = (await pinProjectStorage(cwd));
  const gate = deferred<void>();
  const held = runOnPinnedStorage(admitted, () => gate.promise);
  let entered = false;
  let selected!: () => void;
  const authorized = new Promise<void>(resolve => { selected = resolve; });
  const queued = readAuthorizedProject(viewer.id, project.id, async () => { entered = true; return 1; }, selected);
  const refused = assert.rejects(queued, error => error instanceof ProjectReadError && error.status === 409);
  try {
    await waitForProbe('authorized read admission', authorized, refused);
    await retarget(cwd, storageB);
    await new Promise<void>(resolve => { setImmediate(resolve); });
    assert.equal(entered, false, 'queued read followed the new target while holding the old tracker queue');
  } finally { gate.resolve(); await Promise.allSettled([held, refused]); }
  await held;
  await refused;
  assert.equal(entered, false);

  const trackerA = path.join(root, 'tracker-a');
  const trackerB = path.join(root, 'tracker-b');
  await retarget(cwd, storageA);
  await rename(path.join(storageA, '.agents', 'pm'), trackerA);
  await symlink(trackerA, path.join(storageA, '.agents', 'pm'), link);
  const trackerWorkspace = path.join(root, 'tracker-b-workspace');
  await mkdir(trackerB, { recursive: true });
  await mkdir(trackerWorkspace, { recursive: true });
  const switchedTracker = new PmClient({ pmRoot: trackerB, cwd: trackerWorkspace, noExtensions: true, author: 'contract-test' });
  await switchedTracker.init('contract', { defaults: true, agentGuidance: 'skip' });
  await switchedTracker.create({ type: 'Task', title: 'SWITCHED-TARGET', description: 'Retargeted tracker' });
  let trackerSeen = '';
  let trackerReady!: () => void;
  const trackerStarted = new Promise<void>(resolve => { trackerReady = resolve; });
  let trackerContinue!: () => void;
  const trackerSwitched = new Promise<void>(resolve => { trackerContinue = resolve; });
  const trackerRead = readAuthorizedProject(viewer.id, project.id, async reader => {
    trackerReady();
    await trackerSwitched;
    trackerSeen = (await reader.get(item.id)).item.title ?? '';
    return trackerSeen;
  });
  try {
    await waitForProbe('authorized tracker read', trackerStarted, trackerRead);
    await retarget(path.join(storageA, '.agents', 'pm'), trackerB);
  } finally { trackerContinue(); await Promise.allSettled([trackerRead]); }
  await assert.rejects(trackerRead, error => error instanceof ProjectReadError && error.status === 409);
  assert.equal(trackerSeen, item.title);
  await retarget(path.join(storageA, '.agents', 'pm'), trackerA);

  for (const timeoutMs of [undefined, 30_000]) for (const jsonOutput of [false, true]) {
    await retarget(cwd, storageA);
    const result = await readAcrossStorageSwitch(cwd, `${timeoutMs ? 'CLI' : 'SDK'} ${jsonOutput ? 'JSON' : 'TOON'}`,
      onStoragePinned => runPm({ userId: owner.id, slug: project.slug, args: ['get', item.id], jsonOutput, timeoutMs, onStoragePinned }),
      () => retarget(cwd, storageB));
    assert.equal(result.ok, true, result.stderr);
    assert.match(result.stdout, new RegExp(item.title));
    assert.doesNotMatch(result.stdout, /SWITCHED-TARGET/);
  }
  await retarget(cwd, storageA);
  const historical = await readAcrossStorageSwitch(cwd, 'historical read',
    admitted => runGetItemAt(owner.id, project.slug, item.id, '1', admitted), () => retarget(cwd, storageB));
  assert.equal(historical.document.metadata.title, item.title);
  await retarget(cwd, storageA);
  const complete = await readAcrossStorageSwitch(cwd, 'complete read',
    admitted => readCompletePmItems(owner.id, project.slug, false, true, false, admitted), () => retarget(cwd, storageB));
  assert.equal(complete.ok, true, complete.ok ? '' : complete.stderr);
  assert.equal(complete.ok && complete.result.items.some(row => row.title === 'SWITCHED-TARGET'), false);
  assert.equal(complete.ok && complete.result.items.some(row => row.id === item.id), true);
});


/** An enabled schema extension cannot silently hide its items behind a no-extensions certificate. */
test('observational reads refuse extension-defined item folders without activating extension code', async t => {
  const { cwd, pmRoot, client, server, viewer, outsider, project } = await fixture(t);
  const directory = path.join(pmRoot, 'extensions', 'custom-type');
  const marker = path.join(directory, 'activated');
  await mkdir(directory, { recursive: true });
  await writeFile(path.join(directory, 'manifest.json'), JSON.stringify({ name: 'custom-type', version: '1.0.0', entry: './index.mjs', capabilities: ['schema'], contributions: { schema_version: 1, item_types: ['HiddenRecord'] } }));
  await writeFile(path.join(directory, 'index.mjs'), "import { writeFileSync } from 'node:fs'; export function activate(api) { api.registerItemTypes([{ name: 'HiddenRecord', folder: 'extension-records' }]); writeFileSync(new URL('./activated', import.meta.url), 'activated'); }");
  const active = new PmClient({ cwd, pmRoot });
  const hidden = await active.create({ type: 'HiddenRecord', title: 'Extension-only record', description: 'Synthetic schema completeness proof' });
  assert.equal(existsSync(marker), true, 'the control extension really registered the item type');
  const complete = await active.listAllComplete();
  assert.ok(complete.items.some(item => item.id === hidden.item.id));
  await rm(marker);
  const incomplete = await client.listAllComplete();
  assert.equal(incomplete.complete_list.source_complete, true, 'the SDK control certifies its narrower no-extensions scan');
  assert.equal(incomplete.items.some(item => item.id === hidden.item.id), false);
  for (const endpoint of ['board', 'search?q=Extension-only', 'export', 'calendar.ics', `get/${hidden.item.id}`, `at/${hidden.item.id}/1`]) {
    const response = await authedFetch(server, viewer, `/api/projects/${project.id}/pm/${endpoint}`);
    assert.equal(response.status, 503, `${endpoint}: ${await response.clone().text()}`);
    assert.deepEqual(await response.json(), { error: 'Project items are temporarily unavailable', code: 'project_read_unavailable' });
    const head = await authedFetch(server, viewer, `/api/projects/${project.id}/pm/${endpoint}`, { method: 'HEAD' });
    assert.equal(head.status, 503, endpoint);
    assert.equal(existsSync(marker), false, 'the viewer must not activate code to discover its schema');
  }
  await writeWorkspaceJsonWithHistory({
    pmRoot, filePath: path.join(pmRoot, 'workspace-proof.json'), raw: JSON.stringify({ proof: true }),
    op: 'workspace-proof', author: 'history-fixture', lockTtlSeconds: 30, lockWaitMs: 2000, recordCreation: true,
  });
  const workspace = `/api/projects/${project.id}/pm/history/_workspace?limit=1`;
  for (const method of ['GET', 'HEAD']) {
    const response = await authedFetch(server, viewer, workspace, { method });
    assert.equal(response.status, 200, method);
    assert.match(response.headers.get('cache-control') ?? '', /no-store/);
    if (method === 'GET') assert.deepEqual((await response.json()).history.map((row: { action: string }) => row.action), ['workspace-proof']);
    const denied = await authedFetch(server, outsider, workspace, { method });
    assert.equal(denied.status, 404, method);
  }
  assert.equal((await authedFetch(server, viewer, `/api/projects/${project.id}/pm/history/${hidden.item.id}`)).status, 503);
  assert.equal(existsSync(marker), false, 'exact workspace history must not activate schema code');
  // File-backed custom types are safe because the SDK can establish their actual folders without activation.
  await rm(directory, { recursive: true });
  await client.schemaAddType('PersistedRecord', { folder: 'custom-persisted-folder' });
  const persisted = await client.create({ type: 'PersistedRecord', title: 'Safe configured record' });
  const board = await authedFetch(server, viewer, `/api/projects/${project.id}/pm/board`);
  assert.equal(board.status, 200);
  const rows = await board.json() as { columns: { items: { id: string }[] }[] };
  assert.ok(rows.columns.some(column => column.items.some(item => item.id === persisted.item.id)));
});


test('final SQL admission refuses a workspace or tracker change', async t => {
  for (const surface of ['resume', 'timeline', 'item', 'workspace-inode', 'workspace-alias'] as const) {
    await t.test(surface, async child => {
      const { pmRoot, cwd, project, owner, viewer, item, server } = await fixture(child);
      const packet = surface === 'resume' ? await publishAgentContext(project.id, owner.id, {
        agent: 'synthetic', question: 'What changed?', items: [item.id], viewers: [viewer.id],
        consent: true, receipts: [], gaps: [],
      }) : undefined;
      // Preserve the pinned physical target in the alias cases. A stat of that
      // target alone cannot tell that the project now resolves somewhere else.
      const workspaceOnly = surface === 'workspace-inode' || surface === 'workspace-alias';
      const replaceDirectory = surface === 'resume' || surface === 'workspace-inode';
      const logical = surface === 'item' || workspaceOnly ? cwd : pmRoot;
      const original = logical + '-original';
      const other = logical + '-other';
      const linkKind = process.platform === 'win32' ? 'junction' : 'dir';
      if (workspaceOnly) {
        const sharedTracker = path.join(path.dirname(cwd), 'shared-tracker');
        await rename(pmRoot, sharedTracker);
        await symlink(sharedTracker, pmRoot, linkKind);
      }
      if (!replaceDirectory) {
        await rename(logical, original);
        await cp(original, other, { recursive: true, verbatimSymlinks: true });
        await symlink(original, logical, linkKind);
      }
      const match = surface === 'resume' ? 'LEFT JOIN pm_agent_context' : 'WITH principals AS';
      let grants = 0;
      let finalGrant = 0;
      let replaced = false;
      const proxy = child.mock.method(pool, 'query', new Proxy(pool.query, {
        async apply(target, receiver, args) {
          const selected = typeof args[0] === 'string' && args[0].includes(match)
            && args[1]?.[0] === project.id && args[1]?.[1]?.[0] === viewer.id;
          const result = await Reflect.apply(target, receiver, args);
          if (!selected) return result;
          grants += 1;
          if (finalGrant && grants === finalGrant) {
            if (replaceDirectory) {
              await rename(logical, original);
              await cp(original, logical, { recursive: true, verbatimSymlinks: true });
            } else {
              await rm(logical);
              await symlink(other, logical, linkKind);
            }
            replaced = true;
          }
          return result;
        },
      }));
      try {
        const endpoint = packet ? `agent-context/${packet.id}/resume?revision=${packet.revision}`
          : `${surface === 'timeline' ? 'history' : 'get'}/${item.id}`;
        const url = `/api/projects/${project.id}/pm/${endpoint}`;
        // Derive the final grant's position instead of hard-coding the route's grant-query
        // count: a calibration request counts the matching queries against the aliased
        // storage, and the real request swaps storage at exactly that count.
        const calibration = await authedFetch(server, viewer, url);
        assert.equal(calibration.status, 200, 'the aliased storage still serves the calibrated read');
        finalGrant = grants;
        assert.ok(finalGrant > 0, 'the route performed at least one matching grant query');
        grants = 0;
        const response = await authedFetch(server, viewer, url);
        assert.equal(grants, finalGrant, 'the real request repeats the calibrated grant count');
        assert.equal(replaced, true, 'replace storage after PostgreSQL has returned its final grant');
        assert.equal(response.status, 409);
        const body = await response.json() as { code?: string; cursor?: string; item?: unknown; history?: unknown };
        if (packet) assert.equal(body.code, 'reorientation_required');
        assert.equal(body.cursor ?? body.item ?? body.history, undefined);
        assert.equal((await authedFetch(server, viewer, url)).status, 200, 'a new request can bind the replacement');
      } finally { proxy.mock.restore(); }
    });
  }
});

/** Count just the final synchronous workspace, tracker and settings probes. */
test('final admission fences both directories with a bounded synchronous probe count', async t => {
  const { viewer, project, item } = await fixture(t);
  const counted = { realpath: 0, lstat: 0, exists: 0 };
  const probes = [['realpathSync', 'realpath'], ['lstatSync', 'lstat'], ['existsSync', 'exists']] as const;
  let mocks: { mock: { restore: () => void } }[] = [];
  try {
    await readAuthorizedProject(viewer.id, project.id, async reader => {
      assert.equal((await reader.get(item.id)).item.id, item.id);
      // Only the synchronous admission fence runs between this point and the result's release.
      mocks = probes.map(([name, key]) => t.mock.method(fs, name, new Proxy(fs[name], {
        apply(target, thisArg, args) { counted[key] += 1; return Reflect.apply(target, thisArg, args); },
      })));
      syncBuiltinESMExports();
    });
  } finally {
    for (const probe of mocks) probe.mock.restore();
    syncBuiltinESMExports();
  }
  assert.deepEqual(counted, { realpath: 2, lstat: 2, exists: 1 });
});

/** Pipelined mutations cap detached receipt reads per project; dropped scans defer to the durable follower. */
test('pipelined mutations cap detached receipt reads per project', { timeout: 60_000 }, async t => {
  const { project, item, owner, server } = await fixture(t);
  setLogLevel(t, 'info');
  const logs = captureLogs(t);
  const announced: string[] = [];
  const settled = deferred<void>();
  const query = pool.query.bind(pool);
  let held = 0;
  const release = deferred<void>();
  t.mock.method(pool, 'query', async (sql: string, values: unknown[]) => {
    if (typeof sql === 'string' && sql.startsWith('SELECT display_name FROM pm_users')) {
      held += 1;
      await release.promise;
    }
    return query(sql, values);
  });
  configureProjectEventPublisher(async (projectId, event) => {
    if (projectId === project.id && event.type === 'item-updated' && typeof event.id === 'string') {
      announced.push(event.id);
      if (announced.length === 8) settled.resolve();
    }
  });
  t.after(() => configureProjectEventPublisher(null));
  for (const [index, title] of Array.from({ length: 9 }, (_, position) => `Pipelined receipt cap ${position}`).entries()) {
    const response = await authedFetch(server, owner, `/api/projects/${project.id}/pm/update/${item.id}`, {
      method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title }),
    });
    assert.equal(response.status, 200, `update ${index}`);
  }
  assert.equal(held, 8, 'the ninth pipelined mutation drops its detached receipt read');
  assert.equal(logs.filter(line => line.includes('"event":"mutation_delivery_read_capped"')).length, 1, 'the dropped scan is observable');
  release.resolve();
  await waitForProbe('eight admitted receipt scans', settled.promise);
  assert.equal(announced.length, 8, 'every reserved scan still receipts its committed episode');
});

test('post-commit announcements require the initiating grant throughout receipt lookup', async t => {
  const { client, cwd, pmRoot, item, project, viewer } = await fixture(t);
  const requireFixture = createRequire(import.meta.url);
  // Admission's source-only copied fixtures never execute this compiled-server test.
  const { instrumentCapacityModule } = requireFixture('../scripts/capacity-trace.ts') as typeof CapacityTraceModule;
  const route = new URL('../dist/routes/pm.js', import.meta.url).href;
  const trace = Symbol.for('pm-web.capacity.trace');
  const committed = Symbol.for('pm-web.test.committed');
  const finished = Symbol.for('pm-web.test.receipt-finished');
  const hooks = registerHooks({
    load(url, context, next) {
      const loaded = next(url, context);
      if (url !== route) return loaded;
      const source = instrumentCapacityModule(url, readFileSync(new URL(url), 'utf8'));
      const probe = 'globalThis[Symbol.for("pm-web.capacity.trace")]("route-classified"';
      const committedReturn = 'return { ...result, mutationSince, mutationEpisodeId };';
      const receiptCall = 'emitItemEvent(projectId, req.user.userId, project, type, { mutationSince, mutationEpisodeId }, itemId)';
      const legacyFinish = 'scheduleGraphSync(routeParam(req, "projectId"), project, type);';
      const finish = source.includes(receiptCall) ? receiptCall : legacyFinish;
      const notify = 'globalThis[Symbol.for("pm-web.test.receipt-finished")]?.()';
      const callback = finish === receiptCall ? `${receiptCall}.finally(() => ${notify})` : `${legacyFinish} ${notify};`;
      for (const anchor of [probe, committedReturn, finish]) assert.equal(source.split(anchor).length, 2, anchor);
      return { ...loaded, source: source.replace(probe, 'await ' + probe)
        .replace(committedReturn, 'await globalThis[Symbol.for("pm-web.test.committed")]?.(); ' + committedReturn)
        .replace(finish, callback) };
    },
  });
  const built = (() => {
    try { return requireFixture('../dist/app.js') as typeof BuiltApp; }
    finally { hooks.deregister(); }
  })();
  const { pool: builtPool } = requireFixture('../dist/db.js') as typeof BuiltDb;
  t.after(() => builtPool.end());
  const sse = requireFixture('../dist/services/sse.js') as typeof BuiltSse;
  const server = await startEphemeralServer(built.createApp());
  t.after(() => server.close());
  const broadcasts: (string | undefined)[] = [];
  sse.configureProjectEventPublisher(async (destination, event) => {
    if (destination === project.id && event.type === 'item-updated') broadcasts.push(event.id);
  });
  const originalTrace = Object.getOwnPropertyDescriptor(globalThis, trace);
  t.after(() => {
    sse.configureProjectEventPublisher(null);
    if (originalTrace) Object.defineProperty(globalThis, trace, originalTrace);
    else Reflect.deleteProperty(globalThis, trace);
    Reflect.deleteProperty(globalThis, committed);
    Reflect.deleteProperty(globalThis, finished);
  });

  // The actual publisher swallows rejected callbacks. Prove the observer counts even an id-less event.
  sse.broadcastProjectEvent(project.id, { type: 'item-updated', data: {} });
  assert.deepEqual(broadcasts, [undefined], 'an id-less publication must be visible to the test');

  for (const [action, expected] of [['keep', 1], ['downgrade', 0], ['revoke', 0], ['early downgrade', 0]] as const) {
    await seedUserShare(project.id, viewer.id, 'edit');
    broadcasts.length = 0;
    let receiptCheck: Promise<void> | undefined;
    const title = `Committed before ${action}`;
    const delivery = deferred<void>();
    Reflect.set(globalThis, finished, delivery.resolve);
    const changeGrant = async () => {
      assert.equal((await client.get(item.id)).item.title, title, 'the edit has already committed');
      if (action === 'downgrade' || action === 'early downgrade') await seedUserShare(project.id, viewer.id, 'view');
      if (action === 'revoke') {
        const revoked = await pool.query('DELETE FROM pm_project_shares WHERE project_id=$1 AND shared_with_user_id=$2', [project.id, viewer.id]);
        assert.equal(revoked.rowCount, 1, 'revoke the grant held by the writer');
      }
    };
    Reflect.set(globalThis, trace, (_stage: string, id: string) => {
      if (id !== item.id || action === 'early downgrade') return;
      receiptCheck ??= changeGrant();
      return receiptCheck;
    });
    const attribution = t.mock.method(builtPool, 'query', new Proxy(builtPool.query, {
      async apply(target, receiver, args) {
        if (action === 'early downgrade' && typeof args[0] === 'string'
          && args[0].startsWith('SELECT display_name FROM pm_users') && args[1]?.[0] === viewer.id) {
          receiptCheck = changeGrant();
          await receiptCheck;
        }
        return Reflect.apply(target, receiver, args);
      },
    }));
    try {
      const response = await authedFetch(server, viewer, `/api/projects/${project.id}/pm/update/${item.id}`, {
        method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title }),
      });
      assert.equal(response.status, 200, action);
      await waitForProbe('receipt admission finished', delivery.promise);
      assert.ok(receiptCheck, `the route must reach the requested receipt stage: ${action}`);
      await receiptCheck;
      assert.equal((await client.get(item.id)).item.title, title, action);
      assert.equal(broadcasts.length, expected, action);
      for (const id of broadcasts) assert.ok(id, 'a successful control carries a durable SDK event identity');
    } finally { attribution.mock.restore(); }
  }

  await seedUserShare(project.id, viewer.id, 'edit');
  const runner = requireFixture('../dist/services/pm-runner.js') as typeof BuiltRunner;
  const released = deferred<void>();
  const entered = deferred<void>();
  const delivery = deferred<void>();
  let block: Promise<void> | undefined;
  Reflect.set(globalThis, trace, () => undefined);
  Reflect.set(globalThis, finished, delivery.resolve);
  Reflect.set(globalThis, committed, async () => {
    const pin = await runner.pinProjectStorage(cwd);
    block = runner.runOnPinnedStorage(pin, async () => {
      entered.resolve();
      await released.promise;
    });
    await entered.promise;
  });
  const comment = 'A committed comment acknowledges independently of queued work';
  const request = authedFetch(server, viewer, `/api/projects/${project.id}/pm/comments/${item.id}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: comment }),
  });
  try {
    await waitForProbe('unrelated work takes the queue after the comment commits', entered.promise, request);
    assert.match(await readFile(path.join(pmRoot, 'history', item.id + '.jsonl'), 'utf8'), new RegExp(comment));
    assert.equal((await waitForProbe('HTTP acknowledgement while the workspace queue is held', request)).status, 201);
  } finally {
    released.resolve();
    await block;
    await request;
    await waitForProbe('comment receipt after releasing the queue', delivery.promise);
  }
});

/** The last SQL grant check must follow storage awaits so a paused lookup cannot release stale authority. */
test('revocation during the final asynchronous storage check refuses the read result', async t => {
  const { viewer, project, item } = await fixture(t);
  // Connect independently before holding discovery so process startup does not
  // consume the storage deadline this test deliberately runs under.
  const writer = await pool.connect();
  t.after(() => writer.release());
  const original = fs.promises.realpath;
  let release!: () => void, entered!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const paused = new Promise<void>(resolve => { entered = resolve; });
  const pending = readAuthorizedProject(viewer.id, project.id, async reader => {
    const result = await reader.get(item.id);
    fs.promises.realpath = new Proxy(original, { async apply(target, receiver, args) { entered(); await gate; return Reflect.apply(target, receiver, args); } });
    return result;
  });
  const refused = assert.rejects(pending, error => error instanceof ProjectReadError && error.status === 404);
  try {
    await waitForProbe('final read metadata', paused, refused);
    const removed = await writer.query('DELETE FROM pm_project_shares WHERE project_id=$1 AND shared_with_user_id=$2', [project.id, viewer.id]);
    assert.equal(removed.rowCount, 1, 'revoke the grant from an independent SQL session during storage discovery');
  }
  finally {
    release();
    try { await refused; } finally { Reflect.set(fs.promises, 'realpath', original); }
  }
});

/** A legacy format warning changes neither the folder registry nor observational access. */
test('legacy json_markdown trackers remain readable without rewriting their settings', async t => {
  const { viewer, project, pmRoot, item, server } = await fixture(t);
  const settingsPath = path.join(pmRoot, 'settings.json');
  const settings = JSON.parse(await readFile(settingsPath, 'utf8')) as Record<string, unknown>;
  const legacy = JSON.stringify({ ...settings, item_format: 'json_markdown' });
  await writeFile(settingsPath, legacy);
  assert.deepEqual((await readSettingsWithMetadata(pmRoot)).warnings, ['settings_item_format_legacy_json_markdown_coerced_to_toon']);
  await readAuthorizedProject(viewer.id, project.id, async reader => {
    assert.equal((await reader.get(item.id)).item.id, item.id);
    assert.ok((await reader.complete(true)).items.some(row => row.id === item.id));
  });
  const response = await authedFetch(server, viewer, `/api/projects/${project.id}/pm/board`);
  assert.equal(response.status, 200, await response.clone().text());
  assert.equal(await readFile(settingsPath, 'utf8'), legacy, 'an observational read must not migrate legacy settings');
});

/** Unknown warning codes never inherit the legacy format exception, even when both are present. */
test('unknown inventory warnings still refuse complete-read certification', () => {
  const legacy = 'settings_item_format_legacy_json_markdown_coerced_to_toon';
  assert.doesNotThrow(() => assertObservationalInventoryWarnings([]));
  assert.doesNotThrow(() => assertObservationalInventoryWarnings([legacy]));
  for (const warnings of [['synthetic_future_settings_warning'], [legacy, 'synthetic_future_settings_warning'], [`${legacy}:unknown_variant`]]) {
    assert.throws(() => assertObservationalInventoryWarnings(warnings), /Cannot establish the complete item-folder inventory/);
  }
});

/** The admission assertion must reject a single premature alias acknowledgement using real SDK/SQL fixtures. */
test('alias admission assertion detects a premature acknowledgement from only one alias', async t => {
  const sandbox = await mkdtemp(path.join(tmpdir(), 'admission-assertion-'));
  t.after(() => rm(sandbox, { recursive: true, force: true }));
  const repo = fileURLToPath(new URL('../', import.meta.url));
  await copyAdmissionFixture(repo, sandbox);
  const runner = path.join(sandbox, 'src', 'services', 'pm-runner.ts');
  const source = await readFile(runner, 'utf8');
  const signature = 'export async function runSerialized<T>(workspace: string, work: (storage: PinnedProjectStorage) => Promise<T>, onStoragePinned: () => void = () => {}): Promise<T> {';
  assert.ok(source.includes(signature));
  await writeFile(runner, source.replace(signature, signature + `
    if (path.basename(workspace) === 'workspace-alias') {
      onStoragePinned();
      return admitStorage(() => pinProjectStorage(workspace), work);
    }
  `));
  const result = await promisify(execFile)(process.execPath, ['--test', '--test-concurrency=1',
    '--test-name-pattern=^directory bindings serialize', path.join(sandbox, 'test', 'authorized-project-reads.test.ts')], {
    cwd: sandbox, env: { PATH: process.env.PATH, DATABASE_URL: process.env.DATABASE_URL, PM_WEB_TEST_SCHEMA_READY: process.env.PM_WEB_TEST_SCHEMA_READY, PM_AUTHOR: 'admission-assertion-test' }, timeout: 30_000,
  }).then(value => ({ code: 0, output: value.stdout }), error => ({ code: (error as { code?: number }).code, output: String((error as { stdout?: string }).stdout ?? '') }));
  assert.equal(result.code, 1, 'the regression must reject one early alias acknowledgement');
  assert.match(result.output, /no alias may be admitted while its metadata resolution is held/);
});

/** Prepared-schema children must avoid DDL even from a checkout nested below excluded ancestor names. */
test('admission fixture supports hidden checkout ancestors and forwards prepared schema under a real table lock', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'admission-location-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const sandbox = path.join(root, '.local', '.agents', 'checkout');
  await mkdir(sandbox, { recursive: true });
  const repo = fileURLToPath(new URL('../', import.meta.url));
  await copyAdmissionFixture(repo, sandbox);
  const schema = 'admission_fixture_' + (await pool.query<{ id: string }>('SELECT gen_random_uuid() AS id')).rows[0]!.id.replaceAll('-', '');
  const database = new URL(process.env.DATABASE_URL!);
  database.searchParams.set('options', `-c search_path=${schema},public -c lock_timeout=1000`);
  const environment = { PATH: process.env.PATH, DATABASE_URL: database.href, PM_WEB_TEST_SCHEMA_READY: 'true', PM_AUTHOR: 'admission-location-test' };
  const controller = await pool.connect();
  try {
    await controller.query(`CREATE SCHEMA ${schema}`);
    // Run the real initializer once in this test-owned schema; other workers keep their own tables.
    await promisify(execFile)(process.execPath, ['scripts/init-test-schema.ts'], { cwd: repo, env: environment, timeout: 30_000 });
    await controller.query('BEGIN');
    await controller.query(`LOCK TABLE ${schema}.pm_projects IN ROW EXCLUSIVE MODE`);
    const result = await promisify(execFile)(process.execPath, ['--test', '--test-concurrency=1',
      '--test-name-pattern=^alias admission assertion', path.join(sandbox, 'test', 'authorized-project-reads.test.ts')], {
      cwd: sandbox, env: environment, timeout: 30_000,
    });
    assert.match(result.stdout, /pass 1/);
  } finally {
    try { await controller.query('ROLLBACK'); await controller.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`); }
    finally { controller.release(); }
  }
});
