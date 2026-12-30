/** A server that starts must not deadlock with requests that are being served. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';
import { initSchema, pool } from '../src/db.ts';

/** Lock modes of schema changes. Each of them stops writers of the table. */
const EXCLUSIVE = "('ShareLock', 'ShareRowExclusiveLock', 'ExclusiveLock', 'AccessExclusiveLock')";

test('the schema setup holds no table while it waits for another', async t => {
  // A database of its own: schema changes on the shared one would hold up the tests of other files.
  const shared = process.env.DATABASE_URL;
  assert.ok(shared, 'run this through scripts/with-test-db.ts');
  const name = `schema_locks_${process.pid}`;
  const url = new URL(shared);
  url.pathname = `/${name}`;
  const admin = new pg.Pool({ connectionString: shared, max: 1 });
  await admin.query(`CREATE DATABASE ${name}`);
  // The pool of the server connects on its first query, so it can still be pointed at that database.
  assert.ok(pool instanceof pg.Pool);
  assert.equal(pool.totalCount, 0);
  pool.options.connectionString = url.href;
  // The request and the look at the locks have their own connections, however small the pool of the server is.
  const own = new pg.Pool({ connectionString: url.href, max: 2 });
  t.after(async () => {
    await Promise.allSettled([own.end(), pool.end()]);
    // The pools report their end before the last connection is closed.
    for (let i = 0; i < 200; i++) {
      if ((await admin.query('SELECT 1 FROM pg_stat_activity WHERE datname = $1', [name])).rowCount === 0) break;
      await delay(25);
    }
    await admin.query(`DROP DATABASE ${name}`);
    await admin.end();
  });
  await initSchema();

  /** Start the schema setup while a request writes `table`, and return what the setup held each time it had to wait. */
  async function heldWhileWaiting(table: string): Promise<string[][]> {
    const request = await own.connect();
    const waits: string[][] = [];
    const setup = { done: false };
    try {
      await request.query(`BEGIN; LOCK TABLE ${table} IN ROW EXCLUSIVE MODE`);
      const running = initSchema().finally(() => { setup.done = true; });
      running.catch(() => undefined);
      const deadline = Date.now() + 20_000;
      while (!setup.done) {
        assert.ok(Date.now() < deadline, `the setup did not finish while ${table} was in use`);
        const { rows } = await own.query<{ held: string[] }>(`
          SELECT ARRAY(
            SELECT other.relation::regclass::text FROM pg_locks other
            WHERE other.pid = waiting.pid AND other.granted AND other.relation IS NOT NULL AND other.mode IN ${EXCLUSIVE}
              AND other.relation <> waiting.relation
          ) AS held
          FROM pg_locks waiting
          WHERE waiting.relation = '${table}'::regclass AND NOT waiting.granted AND waiting.mode IN ${EXCLUSIVE}`);
        if (rows.length === 0) {
          await delay(5);
          continue;
        }
        waits.push(rows[0]!.held);
        // Let the waiting statement pass, and be back in line before the next one.
        await request.query(`COMMIT; BEGIN; LOCK TABLE ${table} IN ROW EXCLUSIVE MODE`);
      }
      await running;
      return waits;
    } finally {
      await request.query('ROLLBACK').catch(() => undefined);
      request.release();
    }
  }

  for (const [table, statements] of [['pm_projects', 2], ['pm_agent_context', 1], ['pm_users', 1], ['pm_idempotency_keys', 5]] as const) {
    const waits = await heldWhileWaiting(table);
    assert.ok(waits.length >= statements, `${table}: waited ${waits.length} times`);
    assert.deepEqual(waits.filter(held => held.length > 0), [], `${table}: held other tables while waiting`);
  }
});
