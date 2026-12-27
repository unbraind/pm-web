import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import bcrypt from "bcryptjs";
import { registerLocalBoard, type LocalBoard } from "../src/local-board.ts";
import { createLocalPool } from "../src/local-database.ts";

test("the in-process database answers like the pg pool", async (t) => {
  const pool = createLocalPool();
  t.after(() => pool.end());
  await pool.query("CREATE TABLE a (id INTEGER PRIMARY KEY, note TEXT); CREATE TABLE b (id INTEGER)");
  const inserted = await pool.query("INSERT INTO a VALUES ($1, $2), ($3, $4)", [1, "one", 2, null]);
  assert.equal(inserted.rowCount, 2, "a statement without rows reports what it changed");
  assert.deepEqual(inserted.rows, []);
  const read = await pool.query("SELECT id, note FROM a ORDER BY id");
  assert.deepEqual(read.rows, [{ id: 1, note: "one" }, { id: 2, note: null }]);
  assert.equal(read.rowCount, 2);
  assert.equal((await pool.query("UPDATE a SET note = 'x' WHERE id = 9")).rowCount, 0);
  await assert.rejects(pool.query("INSERT INTO a VALUES (1, 'again')"), { code: "23505" });
  assert.deepEqual((await pool.query("SELECT 1 AS ok")).rows, [{ ok: 1 }], "a failed statement does not block the next one");
});

test("a transaction keeps everybody else waiting and a given-back client leaves none open", async (t) => {
  const pool = createLocalPool();
  t.after(() => pool.end());
  await pool.query("CREATE TABLE a (id INTEGER)");
  const client = await pool.connect();
  await client.query("BEGIN");
  await client.query("INSERT INTO a VALUES (1)");
  let seen: unknown;
  const other = pool.query("SELECT count(*)::int AS n FROM a").then(({ rows }) => { seen = rows[0]; });
  await client.query("SAVEPOINT s");
  await client.query("INSERT INTO a VALUES (2)");
  await client.query("ROLLBACK TO SAVEPOINT s");
  assert.equal(seen, undefined, "a savepoint does not end the transaction");
  await client.query("COMMIT");
  await other;
  assert.deepEqual(seen, { n: 1 });

  await client.query("BEGIN");
  await client.query("INSERT INTO a VALUES (3)");
  client.release();
  assert.deepEqual((await pool.query("SELECT count(*)::int AS n FROM a")).rows, [{ n: 1 }], "the open transaction was rolled back");
});

test("a listening client gets notifications until it is given back", async (t) => {
  const pool = createLocalPool();
  t.after(() => pool.end());
  const client = await pool.connect();
  await client.query("LISTEN news");
  const received = once(client, "notification");
  await pool.query("SELECT pg_notify('news', 'hello')");
  assert.deepEqual(await received, [{ channel: "news", payload: "hello" }]);
  client.release();
  let late = 0;
  client.on("notification", () => { late++; });
  await pool.query("SELECT pg_notify('news', 'again')");
  assert.equal(late, 0);
});

test("the board enters one account that no password opens, and its project", async (t) => {
  const pool = createLocalPool();
  t.after(() => pool.end());
  for (const file of readdirSync("sql").filter(name => name.endsWith(".sql")).sort()) await pool.query(readFileSync(join("sql", file), "utf8"));
  const board: LocalBoard = { token: "t", cookie: "c", userId: "00000000-0000-4000-8000-000000000001", projectId: "00000000-0000-4000-8000-000000000002", email: "ada@localhost", displayName: "ada", projectName: "Garden", slug: "garden", prefix: "garden-" };
  await registerLocalBoard(pool, board);
  const { rows: [user] } = await pool.query("SELECT * FROM pm_users");
  assert.equal(user.display_name, "ada");
  for (const password of ["", "!", "ada"]) assert.equal(await bcrypt.compare(password, user.password_hash), false);
  const { rows: projects } = await pool.query("SELECT user_id, name, slug, prefix FROM pm_projects");
  assert.deepEqual(projects, [{ user_id: board.userId, name: "Garden", slug: "garden", prefix: "garden-" }]);
});
