/** A server that starts must not deadlock with requests that are being served. */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';
import { initSchema, pool } from '../src/db.ts';

/** Lock modes of schema changes. Each of them stops writers of the table. */
const EXCLUSIVE = "('ShareLock', 'ShareRowExclusiveLock', 'ExclusiveLock', 'AccessExclusiveLock')";

test('the schema setup holds no table while it waits for another', async t => {
  // Tables of its own: schema changes on the shared ones would hold up the tests of other files.
  assert.ok(pool instanceof pg.Pool);
  assert.equal(pool.totalCount, 0, 'the pool of the server must not have connected yet');
  // Read each field: pg hides the password from a copy of the options.
  const { connectionString, host, port, user, password, database } = pool.options;
  const schema = `schema_locks_${randomUUID().replaceAll('-', '')}`;
  const options = `-c search_path=${schema}`;
  pool.options.options = options;
  // The request and the look at the locks have their own connections, however small the pool of the server is.
  const own = new pg.Pool({ connectionString, host, port, user, password, database, options, max: 2 });
  t.after(async () => {
    await own.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await Promise.all([own.end(), pool.end()]);
  });
  await own.query(`CREATE SCHEMA ${schema}`);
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
