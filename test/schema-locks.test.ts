/** A server that starts must not deadlock with requests that are being served. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { initSchema, pool } from '../src/db.ts';
import { ensureSchema } from './helpers/pg-harness.ts';

/** Lock modes of schema changes. Each of them stops writers of the table. */
const EXCLUSIVE = "('ShareLock', 'ShareRowExclusiveLock', 'ExclusiveLock', 'AccessExclusiveLock')";

/** Start the schema setup while a request writes `table`, and return what the setup held each time it had to wait. */
async function heldWhileWaiting(table: string): Promise<string[][]> {
  const request = await pool.connect();
  const waits: string[][] = [];
  const setup = { done: false };
  try {
    await request.query(`BEGIN; LOCK TABLE ${table} IN ROW EXCLUSIVE MODE`);
    const running = initSchema().finally(() => { setup.done = true; });
    running.catch(() => undefined);
    const deadline = Date.now() + 20_000;
    while (!setup.done) {
      assert.ok(Date.now() < deadline, `the setup did not finish while ${table} was in use`);
      const { rows } = await pool.query<{ held: string[] }>(`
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

test('the schema setup holds no table while it waits for another', async () => {
  await ensureSchema();
  for (const [table, statements] of [['pm_projects', 2], ['pm_agent_context', 1], ['pm_users', 1], ['pm_idempotency_keys', 5]] as const) {
    const waits = await heldWhileWaiting(table);
    assert.ok(waits.length >= statements, `${table}: waited ${waits.length} times`);
    assert.deepEqual(waits.filter(held => held.length > 0), [], `${table}: held other tables while waiting`);
  }
});
