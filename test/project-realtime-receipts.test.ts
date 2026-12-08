/** Real compiled HTTP mutations, SDK writes and PostgreSQL grants, with deterministic receipt admission schedules. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createRequire, registerHooks } from 'node:module';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import type * as CapacityTraceModule from '../scripts/capacity-trace.ts';
import type * as BuiltApp from '../dist/app.js';
import type * as BuiltDb from '../dist/db.js';
import type * as BuiltSse from '../dist/services/sse.js';
import type * as BuiltRunner from '../dist/services/pm-runner.js';
import { pool } from '../src/db.ts';
import { createPlainContractTracker } from './helpers/plain-contract-tracker.ts';
import { ProjectFixtureResources, authedFetch, ensureSchema, seedProject, seedUserShare } from './helpers/pg-harness.ts';
import { startEphemeralServer } from './helpers/ephemeral-server.ts';
import { deferred } from './helpers/deferred.ts';
import { waitForProbe } from './helpers/probe.ts';

/** Seed only disposable project storage, a non-Git SDK tracker and synthetic users. */
async function fixture(t: TestContext) {
  await ensureSchema();
  const resources = new ProjectFixtureResources(t);
  const root = await resources.directory('receipt-admission-', true);
  const owner = await resources.user();
  const viewer = await resources.user();
  const project = await seedProject(owner.id);
  const cwd = path.join(root, owner.id, project.slug);
  const { pmRoot, client } = await createPlainContractTracker(cwd);
  const { item } = await client.create({ type: 'Task', title: 'Synthetic receipt fixture' });
  return { cwd, pmRoot, client, item, project, viewer };
}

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
      const receiptCall = 'emitItemEvent(projectId, req.user.userId, project, type, routeParam(req, "itemId"), result)';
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
