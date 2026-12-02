import assert from 'node:assert/strict';
import fs, { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { deferred } from './helpers/deferred.ts';
import { FixtureResources, removeFixtureRoot } from './helpers/fixture-resources.ts';

test('resource ownership survives every acquisition and cleanup failure boundary', async t => {
  for (let failure = 0; failure <= 8; failure++) {
    const scope = new FixtureResources(t);
    const acquired: number[] = [], disposed: number[] = [];
    for (let index = 0; index < failure; index++) {
      await scope.acquire(async () => { acquired.push(index); return index; }, value => {
        disposed.push(value);
        if (value % 2 === 0) throw new Error('synthetic cleanup failure');
      });
    }
    await assert.rejects(scope.acquire(async () => { throw new Error('synthetic acquisition failure'); }, () => assert.fail('unacquired resource disposed')));
    if (failure === 0) await assert.doesNotReject(scope.close());
    else await assert.rejects(scope.close(), error => {
      assert.ok(error instanceof AggregateError);
      assert.equal(error.errors.length, Math.ceil(failure / 2));
      assert.ok(error.errors.every((entry: unknown) => entry instanceof Error && entry.message === 'synthetic cleanup failure'));
      return true;
    });
    assert.deepEqual(disposed, acquired.reverse());
    await scope.close();
    assert.equal(disposed.length, failure, 'no resource is disposed twice');
  }
});

test('teardown waits for concurrent acquisitions and refuses to return a disposed resource', async () => {
  const scope = new FixtureResources();
  const late = deferred<string>(), unavailable = deferred<string>();
  const disposed: string[] = [];
  await scope.acquire(async () => 'first', value => { disposed.push(value); });
  const interrupted = scope.acquire(() => late.promise, value => { disposed.push(value); });
  const failed = scope.acquire(async () => { await unavailable.promise; throw new Error('creation failed'); }, () => assert.fail());
  const closing = scope.close(), concurrent = scope.close();
  let closed = false;
  void concurrent.then(() => { closed = true; });
  unavailable.resolve('ready');
  await assert.rejects(failed, /creation failed/);
  assert.equal(closed, false, 'close returned before the pending acquisition');
  late.resolve('late');
  await assert.rejects(interrupted, /teardown interrupted acquisition/);
  await Promise.all([closing, concurrent, scope.close()]);
  assert.deepEqual(disposed, ['late', 'first']);
  await assert.rejects(scope.acquire(() => assert.fail('create ran after close'), () => assert.fail()), /scope is closed/);
  assert.throws(() => scope.defer(() => {}), /scope is closed/);
});

test('teardown drains disposers registered by another cleanup before closing the server', async () => {
  const scope = new FixtureResources();
  const disposed: string[] = [];
  scope.defer(() => { disposed.push('server'); });
  scope.defer(async () => {
    await Promise.resolve();
    scope.defer(() => { disposed.push('first connection'); });
    scope.defer(() => { disposed.push('second connection'); });
  });
  await scope.close();
  assert.deepEqual(disposed, ['second connection', 'first connection', 'server']);
  assert.throws(() => scope.defer(() => {}), /scope is closed/);
});

/** A transient SDK lock inside a fixture root must not fail its teardown; the removal retries until the lock drains. */
test('fixture root removal retries while a transient SDK lock drains', async t => {
  const original = fs.promises.rm;
  let transientRaces = 0;
  const observed = t.mock.method(fs.promises, 'rm', new Proxy(original, {
    async apply(target, thisArg, args) {
      if (String(args[0]).includes('fixture-root-retry') && transientRaces === 0) {
        transientRaces += 1;
        throw Object.assign(new Error('ENOTEMPTY: directory not empty, rmdir .../.agents/pm/locks'), { code: 'ENOTEMPTY' });
      }
      return Reflect.apply(target, thisArg, args);
    },
  }));
  syncBuiltinESMExports();
  const root = await mkdtemp(path.join(tmpdir(), 'fixture-root-retry-'));
  try {
    await mkdir(path.join(root, '.agents', 'pm', 'locks'), { recursive: true });
    await writeFile(path.join(root, '.agents', 'pm', 'locks', 'workspace.lock'), 'transient lock');
    await removeFixtureRoot(root);
    assert.equal(transientRaces, 1, 'the removal observed exactly one transient lock race');
    assert.equal(existsSync(root), false, 'the fixture root is removed after the lock drains');
  } finally {
    observed.mock.restore();
    syncBuiltinESMExports();
    await rm(root, { recursive: true, force: true });
  }
});
