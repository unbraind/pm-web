/**
 * Exchanging pm items and GitHub issues through the production app, Postgres and a real
 * tracker. Only outbound `api.github.com` calls are answered by the test.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { EventEmitter, once } from "node:events";
import { mkdtemp, readdir, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";

import { pool } from "../src/db.ts";
import { authedFetch, initProjectTracker, seedProject, setupOwnerAppTest, uniqueSlug } from "./helpers/pg-harness.ts";

/** One request that the app sent to GitHub. */
interface GithubCall { method: string; path: string; signal: AbortSignal | null | undefined; body: BodyInit | null | undefined }

/** Start the app with a tracker of `count` items linked to octo/one, and answer GitHub with `answer`. */
async function setup(t: TestContext, count: number, answer: (call: GithubCall, creates: number) => Response | Promise<Response>) {
  const { server, owner } = await setupOwnerAppTest(t);
  const root = await mkdtemp(path.join(tmpdir(), "pm-web-"));
  const previousRoot = process.env.PROJECTS_ROOT;
  process.env.PROJECTS_ROOT = root;
  const realFetch = globalThis.fetch;
  t.after(() => rm(root, { recursive: true, force: true }));
  t.after(() => { delete process.env.PROJECTS_ROOT; Object.assign(process.env, previousRoot === undefined ? {} : { PROJECTS_ROOT: previousRoot }); });
  const project = await seedProject(owner.id, uniqueSlug("push"), { prefix: "gp" });
  const pmRoot = await initProjectTracker(root, owner.id, project.slug);
  const items = Array.from({ length: count }, (_, at) => (JSON.parse(execFileSync("pm", [
    "--pm-path", pmRoot, "create", "--json", "--title", `Item ${at}`, "--type", "Task", "--description", "Push fixture",
  ], { encoding: "utf8" })) as { id: string }).id);
  await pool.query(`UPDATE pm_users SET github_token = 'owner-token' WHERE id = $1`, [owner.id]);
  const link = (repo: string | null) => pool.query(`UPDATE pm_projects SET github_owner = 'octo', github_repo = $1 WHERE id = $2`, [repo, project.id]);
  await link("one");

  const calls: GithubCall[] = [];
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.host !== "api.github.com") return realFetch(input, init);
    const call = { method: init?.method ?? "GET", path: url.pathname, signal: init?.signal, body: init?.body };
    calls.push(call);
    return answer(call, calls.filter(({ method }) => method === "POST").length);
  });

  const request = async (method: string, route: string, body?: unknown, key?: string) => {
    const response = await authedFetch(server, owner, `/api/projects/${project.id}/github/${route}`, {
      method, headers: { "content-type": "application/json", ...(key ? { "idempotency-key": key } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, body: await response.json() as Record<string, unknown> };
  };
  const links = async () => (await request("GET", "links")).body.links as { pm_item_id: string; issue_url: string; synced_at: string; current: boolean; imported: boolean }[];
  const importIssues = async (...issueNumbers: number[]) => (await request("POST", "import", { issueNumbers })).body as { created: string[]; errors: string[]; total: number };
  const sources = async () => (await pool.query<{ pm_item_id: string; issue_number: number }>(`SELECT pm_item_id, issue_number FROM pm_github_item_sources WHERE project_id = $1`, [project.id])).rows;
  const pm = (...args: string[]) => execFileSync("pm", ["--pm-path", pmRoot, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  return { projectId: project.id, pmRoot, pm, importIssues, sources, items, calls, link, links, request, push: (itemIds: string[], key?: string) => request("POST", "push", { itemIds }, key) };
}

/** A GitHub with numbered issues per repository, renamed repositories, transferred issues and fixed error answers. */
function fakeGithub() {
  const issues = new Set<string>();
  const redirects = new Map<string, string>();
  const failures = new Map<string, () => Response>();
  /** Answer fields that differ from those of a normal issue. */
  const details = new Map<string, Record<string, unknown>>();
  /** Ids above the range of a 32-bit integer, as GitHub has them. */
  const ids = new Map<string, number>();
  const idOf = (key: string) => ids.get(key) ?? ids.set(key, 3_000_000_001 + ids.size).get(key)!;
  return {
    issues, redirects, failures, details,
    /** Rename a repository, whose issues keep their ids and numbers. */
    rename(from: string, to: string) {
      redirects.set(from, to);
      for (const key of [...issues].filter(name => name.startsWith(`${from}#`))) {
        const renamed = key.replace(from, to);
        ids.set(renamed, idOf(key));
        ids.delete(key);
        issues.delete(key);
        issues.add(renamed);
      }
    },
    /** Move an issue to another repository, where it gets a new id and number. */
    transfer(from: string, to: string) {
      redirects.set(from, to);
      issues.delete(from);
      issues.add(to);
    },
    answer({ method, path: route }: GithubCall): Response {
      const [, , , name, , number] = route.split("/") as [string, string, string, string, string, string?];
      const repo = redirects.get(name) ?? name;
      const failed = failures.get(number ? `${repo}#${number}` : repo);
      if (failed) return failed();
      if (method === "GET" && !number) return Response.json({ full_name: `Octo/${repo}`, has_issues: true });
      const created = `${repo}#${[...issues].filter(key => key.startsWith(`${repo}#`)).length + 1}`;
      if (method === "POST") issues.add(created);
      const key = method === "POST" ? created : redirects.get(`${repo}#${number}`) ?? `${repo}#${number}`;
      if (!issues.has(key)) return Response.json({ message: "Not Found" }, { status: 404 });
      return Response.json({ id: idOf(key), number: Number(key.split("#")[1]), html_url: `https://github.com/Octo/${key.replace("#", "/issues/")}`, state: "open",
        title: `Issue ${key}`, body: "Written on GitHub", labels: [{ name: "Bug" }], assignee: null, ...details.get(key) });
    },
  };
}

/** A GitHub error answer. */
const failure = (status: number, headers: Record<string, string> = {}) => () => Response.json({ message: "Refused" }, { status, headers });

/** Answers about an issue that do not mean that it was deleted. */
const UNCLEAR = [failure(404), failure(502), failure(403, { "x-ratelimit-remaining": "0" })];

/** Start the app with one item and a GitHub that behaves normally. */
async function setupItem(t: TestContext) {
  const github = fakeGithub();
  const f = await setup(t, 1, github.answer);
  return { ...f, github, id: f.items[0]! };
}

/** Check that an item stays the only one of the issue 1 from which it was imported, and that the issue keeps its text. */
async function assertKept(f: Pick<Awaited<ReturnType<typeof setup>>, "importIssues" | "push" | "request" | "calls">, id: string) {
  const before = writes(f.calls);
  assert.deepEqual(await f.importIssues(1), { created: [], errors: [`#1: already linked to ${id}`], total: 1 });
  assert.deepEqual((await f.push([id])).body.errors, [`${id}: imported from #1; a push would create a second issue`]);
  const update = await f.request("PATCH", `push/${id}`);
  assert.equal(update.status, 409);
  assert.match(String(update.body.error), /imported from issue #1\. Update would replace the text that was written on GitHub/);
  assert.deepEqual(writes(f.calls), before);
}

/** Make every insert into one table fail until the mock is restored. */
function failInserts(t: TestContext, table: string) {
  const query = pool.query.bind(pool) as (...args: unknown[]) => unknown;
  return t.mock.method(pool, "query", ((...args: unknown[]) =>
    String(args[0]).includes(`INSERT INTO ${table}`) ? Promise.reject(new Error("no connection")) : query(...args)) as typeof pool.query);
}

/** Wait until the app has released a request key, which happens shortly after its answer. */
async function keyReleased(key: string): Promise<void> {
  while ((await pool.query(`SELECT 1 FROM pm_idempotency_keys WHERE idempotency_key = $1`, [key])).rowCount) await delay(20);
}

/** The changing requests that reached GitHub. */
const writes = (calls: GithubCall[]) => calls.filter(({ method }) => method !== "GET").map(({ method, path: route }) => `${method} ${route}`);

test("an item gets one issue per repository, also for shorthand and repeated ids", async t => {
  const f = await setup(t, 1, fakeGithub().answer);
  const [id] = f.items as [string];
  const shorthand = id.slice(id.indexOf("-") + 1);
  const first = await f.push([shorthand, id, shorthand]);
  assert.deepEqual(first.body, { pushed: [{ pmItemId: id, issueNumber: 1, issueUrl: "https://github.com/Octo/one/issues/1" }], errors: [], unconfirmed: [], total: 3 });
  const [link] = await f.links();
  assert.deepEqual((await f.push([shorthand])).body.errors, [`${id}: already linked to #1; use Update to change that issue`]);
  assert.deepEqual(await f.links(), [link], "a refused push does not count as synced");
  assert.deepEqual(writes(f.calls), ["POST /repos/Octo/one/issues"]);
  assert.ok(f.calls.every(call => call.signal instanceof AbortSignal), "every GitHub request has a time limit");

  // Older versions stored the id as it was sent.
  await pool.query(`UPDATE pm_github_item_links SET pm_item_id = $1 WHERE project_id = $2`, [shorthand, f.projectId]);
  assert.deepEqual((await f.push([id])).body.pushed, []);
  assert.equal((await f.links())[0]!.pm_item_id, id);
  assert.equal((await f.request("PATCH", `push/${shorthand}`)).status, 200);
  assert.equal(writes(f.calls).at(-1), "PATCH /repos/Octo/one/issues/1");
});

test("Update changes an issue only in the repository the project is linked to", async t => {
  const { github, id, ...f } = await setupItem(t);
  const current = async () => (await f.links()).map(link => link.current);
  await f.push([id]);
  assert.deepEqual(await current(), [true]);

  await f.link(null);
  assert.equal((await f.request("PATCH", `push/${id}`)).status, 400, "an unlinked project changes nothing on GitHub");
  await f.link("two");
  assert.deepEqual(await current(), [false]);
  const refused = await f.request("PATCH", `push/${id}`);
  assert.equal(refused.status, 409);
  assert.match(String(refused.body.error), /not in Octo\/two/);
  assert.deepEqual(writes(f.calls), ["POST /repos/Octo/one/issues"]);

  github.failures.set("one#1", failure(403));
  assert.equal(((await f.push([id])).body.pushed as unknown[]).length, 1, "the new repository does not depend on access to the old one");
  assert.deepEqual(await current(), [true]);
  assert.equal(writes(f.calls).at(-1), "POST /repos/Octo/two/issues");
});

test("links follow a renamed repository and a transferred issue", async t => {
  const github = fakeGithub();
  const f = await setup(t, 2, github.answer);
  const [id, other] = f.items as [string, string];
  await f.push(f.items);
  github.redirects.set("one", "renamed");
  github.issues.add("renamed#1");
  assert.equal((await f.request("PATCH", `push/${id}`)).status, 200, "the project may still use the old name");
  assert.deepEqual((await f.links()).map(link => link.issue_url).sort(), [1, 2].map(at => `https://github.com/Octo/renamed/issues/${at}`));
  assert.ok((await f.links()).every(link => link.current), "links of other items follow the new name too");
  // Issue 2 is not shown under the new name, so it must not be created again.
  await f.link("one");
  assert.match(String(((await f.push([id, other])).body.errors as string[])[1]), /GitHub does not show that issue \(HTTP 404\)/);

  github.redirects.set("renamed#1", "two#7");
  github.issues.add("two#7");
  assert.equal((await f.request("PATCH", `push/${id}`)).status, 409);
  assert.equal((await f.links()).find(link => link.pm_item_id === id)!.current, false, "the item can be selected again");
  assert.equal(((await f.push([id])).body.pushed as unknown[]).length, 1);
});

test("an item in a finished status of the project's own closes its issue", async t => {
  const github = fakeGithub(), { items: [id], calls, pmRoot, push, request } = await setup(t, 1, github.answer);
  execFileSync("pm", ["--pm-path", pmRoot, "schema", "add-status", "shipped", "--role", "terminal"]);
  execFileSync("pm", ["--pm-path", pmRoot, "update", id!, "--status", "shipped"]);
  assert.equal((await push([id!])).status, 200);
  assert.equal((await request("PATCH", `push/${id}`)).status, 200);
  const states = calls.filter(({ method }) => method === "PATCH").map(({ body }) => (JSON.parse(String(body)) as { state: string }).state);
  assert.deepEqual(states, ["closed", "closed"], "after creating the issue, and with the update");
});

test("a push says when GitHub did not confirm that a new issue is closed", async t => {
  const github = fakeGithub(), { items: [id], pmRoot, push, links } = await setup(t, 1, github.answer);
  execFileSync("pm", ["--pm-path", pmRoot, "close", id!, "Done"]);
  github.failures.set("one#1", () => Response.json({ message: "Slow down" }, { status: 429 }));
  const { status, body } = await push([id!]);
  assert.equal(status, 200);
  assert.equal((body.pushed as unknown[]).length, 1);
  assert.deepEqual([body.errors, body.unconfirmed], [[], [`${id}: GitHub did not confirm that issue #1 is closed. Use Update to close it.`]], "the item counts once");
  assert.equal((await links()).length, 1, "the item is linked, so that Update finds the issue");
});

test("only a deleted issue loses its link", async t => {
  const { github, id, ...f } = await setupItem(t);
  await f.push([id]);
  for (const answer of UNCLEAR) {
    github.failures.set("one#1", answer);
    assert.match(String(((await f.push([id])).body.errors as string[])[0]), /GitHub does not show that issue/);
    assert.equal((await f.request("PATCH", `push/${id}`)).status, 502);
  }
  github.failures.set("one#1", failure(410, { "x-ratelimit-remaining": "0" }));
  for (const disabled of [failure(404), () => Response.json({ full_name: "Octo/one", has_issues: false })]) {
    github.failures.set("one", disabled);
    assert.equal((await f.push([id])).status, 502);
    assert.equal((await f.request("PATCH", `push/${id}`)).status, 502);
  }
  assert.equal((await f.links()).length, 1);
  github.failures.delete("one");
  assert.equal((await f.request("PATCH", `push/${id}`)).status, 410);
  assert.deepEqual(await f.links(), []);
  assert.equal(((await f.push([id])).body.pushed as unknown[]).length, 1);
  assert.equal(writes(f.calls).length, 2);
});

test("a request that changed nothing can be repeated with the same key", { timeout: 60_000 }, async t => {
  const github = fakeGithub();
  const gate = new EventEmitter();
  const f = await setup(t, 1, async call => {
    if (call.method === "POST") {
      const finish = once(gate, "finish");
      gate.emit("started");
      await finish;
    }
    return github.answer(call);
  });
  const [id] = f.items as [string];
  const started = once(gate, "started");
  const first = f.push([id]);
  await started;
  const again = randomUUID(), update = randomUUID();
  assert.equal((await f.push([id], again)).status, 429, "one push at a time");
  assert.equal((await f.request("PATCH", `push/${id}`, undefined, update)).status, 429, "no update during a push");
  await keyReleased(again);
  await keyReleased(update);
  gate.emit("finish");
  assert.equal(((await first).body.pushed as unknown[]).length, 1);
  assert.deepEqual((await f.push([id], again)).body.errors, [`${id}: already linked to #1; use Update to change that issue`]);
  github.failures.set("one#1", failure(503));
  assert.equal((await f.request("PATCH", `push/${id}`, undefined, update)).status, 502);
  github.failures.clear();
  await keyReleased(update);
  assert.equal((await f.request("PATCH", `push/${id}`, undefined, update)).status, 200);
  assert.equal(writes(f.calls).length, 2);
});

test("a push that cannot take the lock can be repeated with the same key", { timeout: 60_000 }, async t => {
  const { id, ...f } = await setupItem(t);
  const key = randomUUID();
  const failing = failInserts(t, "pm_github_leases");
  assert.equal((await f.push([id], key)).status, 503);
  failing.mock.restore();
  await keyReleased(key);
  assert.equal(((await f.push([id], key)).body.pushed as unknown[]).length, 1);
});

test("a stopped server blocks a project only until its lock expires", async t => {
  const github = fakeGithub();
  const f = await setup(t, 2, async call => {
    // Another server takes over while the first item is created.
    if (call.method === "POST") await pool.query(`UPDATE pm_github_leases SET holder = gen_random_uuid() WHERE project_id = $1`, [f.projectId]);
    return github.answer(call);
  });
  const { body } = await f.push(f.items);
  assert.equal((body.pushed as unknown[]).length, 1);
  assert.deepEqual(body.errors, [`${f.items[1]}: not pushed, because another push of this project has started`]);
  assert.equal((await f.push(f.items)).status, 429);
  await pool.query(`UPDATE pm_github_leases SET expires_at = NOW() - INTERVAL '1 second' WHERE project_id = $1`, [f.projectId]);
  assert.equal(((await f.push(f.items)).body.pushed as unknown[]).length, 1);
});

test("a push says when GitHub may have created an issue without a saved link", async t => {
  const answers = [
    () => { throw new DOMException("The operation was aborted due to timeout", "TimeoutError"); },
    () => new Response("{", { status: 201 }),
    () => Response.json({}, { status: 502 }),
    () => Response.json({ message: "Validation Failed" }, { status: 422 }),
    () => Response.json({ number: 9 }, { status: 201 }),
  ];
  const f = await setup(t, answers.length, (call, creates) => call.method === "POST" ? answers[creates - 1]!() : fakeGithub().answer(call));
  const { body } = await f.push(f.items);
  assert.deepEqual(body.pushed, []);
  const errors = body.errors as string[];
  const uncertain = /GitHub may have created the issue; check there/;
  for (const at of [0, 1, 2]) assert.match(errors[at]!, uncertain);
  assert.equal(errors[3], `${f.items[3]}: Validation Failed`);
  assert.match(errors[4]!, /GitHub issue #9 was created, but its link could not be saved/);
  assert.equal(writes(f.calls).length, answers.length, "no create request is repeated");
});

test("Update refuses unknown items and items without a linked issue", async t => {
  const f = await setup(t, 1, fakeGithub().answer);
  assert.equal((await f.request("PATCH", `push/${f.items[0]}`)).status, 404);
  assert.equal((await f.request("PATCH", "push/unknown")).status, 404);
  assert.match(String(((await f.push(["unknown"])).body.errors as string[])[0]), /unknown: item not found/);
  assert.deepEqual(writes(f.calls), []);
});

test("an issue is imported once, and its text on GitHub is never replaced", async t => {
  const { github, ...f } = await setupItem(t);
  github.issues.add("one#1").add("one#2").add("one#3");
  const first = await f.importIssues(1, 1);
  assert.deepEqual([first.created.length, first.errors, first.total], [1, [], 1]);
  const [id] = first.created as [string];
  assert.match(f.pm("get", id, "--json"), /GitHub: Octo\/one#1\\nURL: https:\/\/github.com\/Octo\/one\/issues\/1\\n\\nWritten on GitHub/);
  assert.deepEqual((await f.links()).map(link => [link.pm_item_id, link.issue_url, link.current, link.imported]),
    [[id, "https://github.com/Octo/one/issues/1", true, true]]);

  await assertKept(f, id);

  const atOnce = await Promise.all([f.importIssues(3), f.importIssues(3)]);
  assert.equal(atOnce.flatMap(({ created }) => created ?? []).length, 1, "two requests at the same time create one item");

  f.pm("close", id, "Done");
  assert.deepEqual((await f.importIssues(1)).created, [], "a finished item still belongs to its issue");
  f.pm("delete", id);
  const again = await f.importIssues(1, 2);
  assert.equal(again.created.length, 2, "a deleted item does not block its issue");
  assert.ok(!(await f.sources()).some(source => source.pm_item_id === id));
  assert.deepEqual((await f.importIssues(1, 2)).created, []);
});

test("an issue created by a push is not imported as a second item", async t => {
  const { id, ...f } = await setupItem(t);
  await f.push([id]);
  assert.deepEqual((await f.importIssues(1)).errors, [`#1: already linked to ${id}`]);
  assert.equal((await f.request("PATCH", `push/${id}`)).status, 200);
  f.pm("delete", id);
  const { created } = await f.importIssues(1);
  assert.equal(created.length, 1, "a deleted item does not block its issue");
  assert.deepEqual((await f.links()).map(link => [link.pm_item_id, link.imported]), [[created[0], true]]);
});

test("an imported item stays with its issue while it is pushed to another repository", async t => {
  const { github, ...f } = await setupItem(t);
  github.issues.add("one#1");
  const [id] = (await f.importIssues(1)).created as [string];
  await f.link("two");
  assert.equal(((await f.push([id])).body.pushed as unknown[]).length, 1);
  assert.equal((await f.request("PATCH", `push/${id}`)).status, 200);
  assert.deepEqual((await f.links()).map(link => [link.issue_url, link.current, link.imported]), [["https://github.com/Octo/two/issues/1", true, false]]);

  await f.link("one");
  await assertKept(f, id);
  assert.deepEqual(writes(f.calls), ["POST /repos/Octo/two/issues", "PATCH /repos/Octo/two/issues/1"]);
});

test("a renamed repository does not make its issues new", async t => {
  const { github, id: pushed, ...f } = await setupItem(t);
  await f.push([pushed]);
  github.issues.add("one#2").add("one#3");
  const [id] = (await f.importIssues(2)).created as [string];
  const known = [`#1: already linked to ${pushed}`, `#2: already linked to ${id}`];

  // The project gets the new name from the user, so the stored addresses still have the old one.
  github.rename("one", "renamed");
  await f.link("renamed");
  assert.deepEqual((await f.importIssues(1, 2)).errors, known);
  assert.deepEqual((await f.push([id])).body.errors, [`${id}: imported from #2; a push would create a second issue`]);
  assert.equal((await f.links()).find(link => link.pm_item_id === pushed)!.current, true, "the link has the new name");

  const [other] = (await f.importIssues(3)).created as [string];
  // The project still has the old name and gets the new one from GitHub, together with its stored addresses.
  github.rename("renamed", "again");
  assert.deepEqual((await f.importIssues(1, 2)).errors, known);
  assert.deepEqual((await f.links()).map(link => link.issue_url).sort(), [1, 2, 3].map(at => `https://github.com/Octo/again/issues/${at}`));
  github.failures.set("again#3", failure(404));
  assert.equal(((await f.push([other])).body.pushed as unknown[]).length, 0, "an issue that GitHub does not show is not replaced");
  assert.equal(writes(f.calls).length, 1);
});

test("an imported item keeps its issue when another repository takes the old name", async t => {
  const { github, ...f } = await setupItem(t);
  github.issues.add("one#1");
  const [id] = (await f.importIssues(1)).created as [string];
  github.rename("one", "renamed");
  github.redirects.delete("one");
  github.issues.add("one#1");
  await f.link("renamed");
  await assertKept(f, id);
  assert.deepEqual((await f.links()).map(link => link.issue_url), ["https://github.com/Octo/renamed/issues/1"]);
});

test("a push follows an imported issue that was transferred", async t => {
  const { github, ...f } = await setupItem(t);
  github.issues.add("one#1").add("one#2");
  const [id, second] = (await f.importIssues(1, 2)).created as [string, string];
  github.transfer("one#1", "two#7");
  github.transfer("one#2", "two#8");
  await f.link("two");
  assert.deepEqual((await f.push([id])).body.errors, [`${id}: imported from #7; a push would create a second issue`]);
  assert.deepEqual((await f.importIssues(7)).errors, [`#7: already linked to ${id}`]);

  // Known limit: GitHub gives a transferred issue a new id, so nothing connects it to the item before a push.
  const { created: [duplicate] } = await f.importIssues(8);
  assert.ok(duplicate);
  assert.deepEqual((await f.push([second, duplicate])).body.errors, [second, duplicate].map(item => `${item}: imported from #8; a push would create a second issue`));
  assert.deepEqual(writes(f.calls), []);
});

test("an item can be pushed to the repository that gave its issue away", async t => {
  const { github, ...f } = await setupItem(t);
  github.issues.add("one#7");
  github.transfer("one#7", "two#7");
  await f.link("two");
  const [id] = (await f.importIssues(7)).created as [string];
  await f.link("one");
  const { body } = await f.push([id]);
  assert.deepEqual([(body.pushed as unknown[]).length, body.errors], [1, []]);
});

test("an imported item becomes a new issue only after its issue was deleted", async t => {
  const { github, ...f } = await setupItem(t);
  github.issues.add("one#1");
  const [id] = (await f.importIssues(1)).created as [string];
  for (const answer of UNCLEAR) {
    github.failures.set("one#1", answer);
    assert.deepEqual((await f.push([id])).body.pushed, []);
  }
  assert.deepEqual([await f.sources(), writes(f.calls)], [[{ pm_item_id: id, issue_number: 1 }], []]);
  github.failures.set("one#1", failure(410));
  const { body } = await f.push([id]);
  assert.deepEqual([(body.pushed as unknown[]).length, body.errors], [1, []]);
  assert.deepEqual([await f.sources(), (await f.links()).map(link => link.imported)], [[], [false]]);
});

test("an import creates no item without its issue and starts again after a failed create", async t => {
  const { github, ...f } = await setupItem(t);
  github.issues.add("one#1");
  const count = () => (JSON.parse(f.pm("list-all", "--json")) as { items: unknown[] }).items.length;
  const before = count();
  const failing = failInserts(t, "pm_github_item_sources");
  assert.deepEqual((await f.importIssues(1)).errors, ["#1: no connection"]);
  failing.mock.restore();
  assert.equal(count(), before);

  github.details.set("one#1", { title: "" });
  const refused = await f.importIssues(1);
  assert.deepEqual([refused.created, refused.errors.length], [[], 1], "pm refuses an empty title");
  assert.deepEqual(await f.sources(), [], "pm says that there is no item");
  github.details.clear();
  const [id] = (await f.importIssues(1)).created as [string];
  assert.equal(count(), before + 1);
  assert.deepEqual(await f.sources(), [{ pm_item_id: id, issue_number: 1 }]);

  // A server that stopped before it created the item leaves only the issue.
  github.issues.add("one#2");
  await f.importIssues(2);
  await pool.query(`UPDATE pm_github_item_sources SET pm_item_id = 'gp-stopped' WHERE project_id = $1 AND issue_number = 2`, [f.projectId]);
  const { created } = await f.importIssues(2);
  assert.equal(created.length, 1);
  assert.deepEqual((await f.sources()).map(source => source.pm_item_id).sort(), [id, ...created].sort());
});

test("an import never guesses about an item that it cannot read", async t => {
  const { github, ...f } = await setupItem(t);
  github.issues.add("one#1");
  const [id] = (await f.importIssues(1)).created as [string];
  const unreadable = { created: [], errors: [`#1: already linked to ${id}, but that item could not be read`], total: 1 };
  await rename(f.pmRoot, `${f.pmRoot}-away`);
  assert.deepEqual(await f.importIssues(1), unreadable, "a missing tracker does not mean that the item was deleted");
  await rename(`${f.pmRoot}-away`, f.pmRoot);

  const files = (await readdir(f.pmRoot, { recursive: true })).filter(file => path.basename(file) === `${id}.toon`);
  assert.equal(files.length, 1);
  await writeFile(path.join(f.pmRoot, files[0]!), "{{{");
  assert.deepEqual(await f.importIssues(1), unreadable);
  assert.deepEqual(await f.sources(), [{ pm_item_id: id, issue_number: 1 }]);
});

test("an import keeps its entry when nobody can say whether the item was created", async t => {
  const { github, ...f } = await setupItem(t);
  github.issues.add("one#1");
  const query = pool.query.bind(pool) as (...args: unknown[]) => Promise<unknown>;
  const stopping = t.mock.method(pool, "query", (async (...args: unknown[]) => {
    const result = await query(...args);
    if (String(args[0]).includes("INSERT INTO pm_github_item_sources")) await rename(f.pmRoot, `${f.pmRoot}-away`);
    return result;
  }) as typeof pool.query);
  const { created, errors } = await f.importIssues(1);
  stopping.mock.restore();
  await rename(`${f.pmRoot}-away`, f.pmRoot);
  assert.deepEqual([created, errors.length, (await f.sources()).length], [[], 1, 1]);
  const again = (await f.importIssues(1)).created;
  assert.deepEqual((await f.sources()).map(source => source.pm_item_id), again);
});

test("a pull request is not imported as an issue", async t => {
  const { github, ...f } = await setupItem(t);
  github.issues.add("one#1");
  github.details.set("one#1", { html_url: "https://github.com/Octo/one/pull/1", pull_request: {} });
  assert.deepEqual(await f.importIssues(1), { created: [], errors: ["#1: is a pull request, not an issue"], total: 1 });
});
