import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { PmClient } from "@unbrained/pm-cli/sdk/core";
import { prepareLocalBoard, type PreparedBoard } from "../src/local-board.ts";
import { openLocalBoard, runLocalBoard, type LocalBoardOutcome } from "../src/local-start.ts";

const packageRoot = path.resolve(import.meta.dirname, "..");

/** Run the pinned pm CLI in a folder and return its JSON output. */
function pm(cwd: string, ...args: string[]): unknown {
  const env = { ...process.env, PM_AUTHOR: "somebody", PM_TELEMETRY_DISABLED: "1" };
  return JSON.parse(execFileSync(process.execPath, [path.join(packageRoot, "node_modules/@unbrained/pm-cli/dist/cli.js"), "--pm-path", path.join(cwd, ".agents/pm"), "--json", ...args], { cwd, env, encoding: "utf8" }));
}

/**
 * Install the built package the way pm does it: below the dot folder .agents of a project. Express refuses to send a
 * file whose absolute path contains such a folder, so the location is part of what the test proves.
 */
function installedServer(workspace: string): string {
  const target = path.join(workspace, ".agents/pm/extensions/pm-web");
  fs.mkdirSync(target, { recursive: true });
  for (const entry of ["dist", "public", "package.json"]) fs.cpSync(path.join(packageRoot, entry), path.join(target, entry), { recursive: true });
  fs.symlinkSync(path.join(packageRoot, "node_modules"), path.join(target, "node_modules"), "junction");
  return path.join(target, "dist/server.js");
}

/** A project with one item and the installed package. */
function project(t: TestContext): { workspace: string; server: string; prepared: PreparedBoard } {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "pm-web-start-test-"));
  t.after(() => { fs.rmSync(parent, { recursive: true, force: true }); });
  const workspace = path.join(parent, "demo");
  fs.mkdirSync(workspace);
  fs.writeFileSync(path.join(workspace, "precious.txt"), "keep me");
  pm(workspace, "init", "--defaults", "--agent-guidance", "skip");
  pm(workspace, "create", "task", "Already here");
  const prepared = prepareLocalBoard(path.join(workspace, ".agents/pm"), "Ada");
  t.after(() => { prepared.remove(); });
  return { workspace, server: installedServer(workspace), prepared };
}

test("one command serves the tracker, keeps the project and leaves nothing behind", { timeout: 120_000 }, async (t) => {
  const { workspace, server, prepared } = project(t);
  // A server setting of the shell must not reach the board: this database does not exist.
  const { DATABASE_URL } = process.env;
  process.env.DATABASE_URL = "postgres://nobody:nothing@127.0.0.1:1/none";
  t.after(() => { process.env.DATABASE_URL = DATABASE_URL; });

  const lines: string[] = [];
  let ready!: (address: string) => void;
  const address = new Promise<string>((resolve) => { ready = resolve; });
  const outcome: Promise<LocalBoardOutcome> = runLocalBoard(server, "0", prepared, (line) => {
    lines.push(line);
    const url = /http:\S+/.exec(line)?.[0];
    if (url) ready(url);
  });
  const url = await Promise.race([address, outcome.then(() => { throw new Error("The board stopped before it was ready."); })]);
  const { origin } = new URL(url);

  const entry = await fetch(url, { redirect: "manual" });
  assert.equal(entry.status, 303);
  const cookies = entry.headers.getSetCookie().map((cookie) => cookie.split(";")[0]!);
  const page = await fetch(`${origin}/items`, { headers: { cookie: cookies.join("; ") } });
  assert.equal(page.status, 200, "a page address works although the package lies below a dot folder");
  cookies.push(...page.headers.getSetCookie().map((cookie) => cookie.split(";")[0]!));
  const token = cookies.find((cookie) => cookie.startsWith("csrf_token="))?.slice("csrf_token=".length) ?? "";
  /** Call the API like the page does. */
  const api = async (method: string, target: string, body?: unknown): Promise<{ status: number; body: Record<string, unknown> }> => {
    const response = await fetch(`${origin}/api${target}`, { method, body: body === undefined ? null : JSON.stringify(body), headers: { cookie: cookies.join("; "), "x-csrf-token": token, "content-type": "application/json" } });
    return { status: response.status, body: await response.json() as Record<string, unknown> };
  };

  const me = await api("GET", "/auth/me");
  assert.equal(me.body.localBoard, true);
  assert.equal((me.body.user as { display_name: string }).display_name, "Ada");
  const { projects } = (await api("GET", "/projects")).body as { projects: { id: string; name: string }[] };
  assert.deepEqual(projects.map(({ name }) => name), ["demo"]);
  const { id } = projects[0]!;
  assert.equal((await api("POST", `/projects/${id}/pm/create`, { title: "From the board", type: "Task", description: "d" })).status, 201);

  // More rows than the 4,000 tokens that the SDK gives an agent by default.
  const client = new PmClient({ pmRoot: path.join(workspace, ".agents/pm"), cwd: workspace, author: "somebody" });
  for (let index = 0; index < 118; index++) await client.create({ title: `Row ${index} with a title of an ordinary length`, type: "Chore", description: "d" });
  for (const target of ["list-all?limit=200", "list?status=open&limit=200", "activity?limit=100"]) {
    const { status, body } = await api("GET", `/projects/${id}/pm/${target}`);
    assert.equal(status, 200, target);
    const rows = Object.values(body).find((value) => Array.isArray(value) && value.length > 5) as unknown[];
    assert.equal(rows.length, target.startsWith("activity") ? 100 : 120, `${target} is complete`);
  }
  const marked = await client.create({ title: "Marked", type: "Chore", description: "d", tags: "red,round", priority: "0", assignee: "ada", sprint: "s1", release: "r1" });
  for (const filter of ["tag=red", "priority=0", "assignee=ada", "sprint=s1", "release=r1"]) {
    for (const target of ["list-all", "list?status=open"]) {
      const { body } = await api("GET", `/projects/${id}/pm/${target}${target.includes("?") ? "&" : "?"}limit=200&${filter}`);
      const { items, total } = body as { items: { id: string; tags: string[] }[]; total: number };
      assert.deepEqual(items.map((item) => item.id), [marked.item.id], `${target} applies ${filter}`);
      assert.equal(total, 1, `${target} counts what ${filter} leaves`);
      assert.deepEqual(items[0]!.tags, ["red", "round"], "a card can show the tags");
    }
  }
  const whole = (await api("GET", `/projects/${id}/pm/list-all?limit=9999&fields=all&tag=red`)).body as { items: Record<string, unknown>[] };
  assert.deepEqual(["description", "author", "created_at", "assignee"].filter((name) => !whole.items[0]?.[name]), [], "an export with all fields has them");
  const chosen = (await api("GET", `/projects/${id}/pm/list-all?limit=5&fields=id,description&tag=red`)).body as { items: unknown[] };
  assert.deepEqual(chosen.items, [{ id: marked.item.id, description: "d" }]);
  for (const fields of ["id;drop", "", "a,,b", "ID"]) assert.equal((await api("GET", `/projects/${id}/pm/list-all?fields=${encodeURIComponent(fields)}`)).status, 400, `fields=${fields}`);
  const found = (await api("POST", `/projects/${id}/pm/search`, { query: "Row", limit: 200 })).body as { items: unknown[] };
  assert.equal(found.items.length, 118, "the search is complete");

  const refused = await api("DELETE", `/projects/${id}`);
  assert.equal(refused.status, 403);
  assert.equal(fs.readFileSync(path.join(workspace, "precious.txt"), "utf8"), "keep me");
  assert.equal(fs.existsSync(path.join(workspace, ".agents/pm/settings.json")), true);

  process.emit("SIGTERM", "SIGTERM");
  assert.deepEqual(await outcome, { status: "stopped", port: Number(new URL(url).port) });
  prepared.remove();
  assert.equal(fs.existsSync(prepared.root), false);
  assert.deepEqual(lines, [`Board for demo: ${url}`, "Only this computer can open it. Press Ctrl+C to stop."]);

  const { items } = pm(workspace, "list", "--output-budget", "unbounded") as { items: { id: string; title: string }[] };
  assert.deepEqual(items.map(({ title }) => title).filter((title) => !title.startsWith("Row ") && title !== "Marked").sort(), ["Already here", "From the board"]);
  const made = items.find(({ title }) => title === "From the board")!;
  const history = fs.readFileSync(path.join(workspace, `.agents/pm/history/${made.id}.jsonl`), "utf8");
  assert.match(history, /"author":"Ada"/, "the person at the browser is the author");
});

test("a busy port is named, and without a chosen port the board takes a free one", { timeout: 120_000 }, async (t) => {
  const { server, prepared } = project(t);
  const occupied = createServer().listen(0, "127.0.0.1");
  await once(occupied, "listening");
  t.after(() => { occupied.close(); });
  const busy = String((occupied.address() as AddressInfo).port);
  const silent = (): void => { assert.fail("nothing to announce"); };
  await assert.rejects(openLocalBoard(server, busy, "1", prepared, silent), { message: `Port ${busy} is not available. Choose another one with --port; --port 0 picks a free one.` });

  let address = "";
  const outcome = await openLocalBoard(server, undefined, busy, prepared, (line) => {
    if (!line.startsWith("Board for")) return;
    address = line;
    process.emit("SIGINT", "SIGINT");
  });
  assert.equal(outcome.status, "stopped");
  assert.notEqual(outcome.port, Number(busy));
  assert.ok(address.includes(`:${outcome.port}/local/`));
});

test("any other failure shows the end of the server log, without the secret address", { timeout: 60_000 }, async (t) => {
  const { server, prepared } = project(t);
  await assert.rejects(openLocalBoard(`${server}.missing`, undefined, "0", prepared, () => { assert.fail("nothing to announce"); }), (error: Error) => {
    assert.match(error.message, /The board stopped with exit code 1\.\n[\s\S]*Cannot find module/);
    assert.doesNotMatch(error.message, new RegExp(prepared.board.token));
    return true;
  });
});
