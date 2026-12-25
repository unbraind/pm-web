/**
 * Pushing pm items to GitHub through the production app, Postgres and a real
 * tracker. Only outbound `api.github.com` calls are answered by the test.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { EventEmitter, once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";

import { pool } from "../src/db.ts";
import { authedFetch, initProjectTracker, seedProject, setupOwnerAppTest, uniqueSlug } from "./helpers/pg-harness.ts";

/** One request that the app sent to GitHub. */
interface GithubCall { method: string; path: string; signal: AbortSignal | null | undefined }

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
    const call = { method: init?.method ?? "GET", path: url.pathname, signal: init?.signal };
    calls.push(call);
    return answer(call, calls.filter(({ method }) => method === "POST").length);
  });

  const request = async (method: string, route: string, body?: unknown) => {
    const response = await authedFetch(server, owner, `/api/projects/${project.id}/github/${route}`, {
      method, headers: { "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, body: await response.json() as Record<string, unknown> };
  };
  return { items, calls, link, request, push: (itemIds: string[]) => request("POST", "push", { itemIds }) };
}

/** A GitHub with numbered issues per repository, deleted issues (410) and renamed repositories (redirected). */
function fakeGithub() {
  const issues = new Map<string, "open" | "deleted">();
  const renamed = new Map<string, string>();
  return {
    issues, renamed,
    answer({ method, path: route }: GithubCall): Response {
      const [, , owner, name, , number] = route.split("/") as [string, string, string, string, string, string?];
      const repo = renamed.get(name) ?? name;
      const at = number ?? String([...issues.keys()].filter(key => key.startsWith(`${repo}#`)).length + 1);
      if (method === "POST") issues.set(`${repo}#${at}`, "open");
      const state = issues.get(`${repo}#${at}`);
      if (state !== "open") return Response.json({ message: "No issue" }, { status: state === "deleted" ? 410 : 404 });
      return Response.json({ number: Number(at), html_url: `https://github.com/${owner.toUpperCase()}/${repo}/issues/${at}`, state });
    },
  };
}

/** The changing requests that reached GitHub. */
const writes = (calls: GithubCall[]) => calls.filter(({ method }) => method !== "GET").map(({ method, path: route }) => `${method} ${route}`);

test("an item gets one issue per repository, also for shorthand and repeated ids", async t => {
  const github = fakeGithub();
  const f = await setup(t, 1, github.answer);
  const [id] = f.items as [string];
  const shorthand = id.slice(id.indexOf("-") + 1);
  const first = await f.push([shorthand, id, shorthand]);
  assert.deepEqual(first.body.pushed, [{ pmItemId: id, issueNumber: 1, issueUrl: "https://github.com/OCTO/one/issues/1" }]);
  assert.deepEqual(first.body.errors, []);
  assert.deepEqual((await f.push([shorthand])).body.errors, [`${id}: already linked to #1; use Update to change that issue`]);
  assert.deepEqual(writes(f.calls), ["POST /repos/octo/one/issues"]);
  assert.ok(f.calls.every(call => call.signal instanceof AbortSignal), "every GitHub request has a time limit");
  assert.equal((await f.request("PATCH", `push/${shorthand}`)).status, 200);
  assert.equal(writes(f.calls).at(-1), "PATCH /repos/octo/one/issues/1");
});

test("Update changes an issue only in the repository the project is linked to", async t => {
  const github = fakeGithub();
  const f = await setup(t, 1, github.answer);
  const [id] = f.items as [string];
  const current = async () => ((await f.request("GET", "links")).body.links as { current: boolean }[]).map(link => link.current);
  await f.push([id]);
  assert.deepEqual(await current(), [true]);

  await f.link(null);
  assert.equal((await f.request("PATCH", `push/${id}`)).status, 400, "an unlinked project changes nothing on GitHub");
  await f.link("two");
  assert.deepEqual(await current(), [false]);
  const refused = await f.request("PATCH", `push/${id}`);
  assert.equal(refused.status, 409);
  assert.match(String(refused.body.error), /OCTO\/one\/issues\/1 is not in octo\/two/);
  assert.deepEqual(writes(f.calls), ["POST /repos/octo/one/issues"]);

  assert.equal(((await f.push([id])).body.pushed as unknown[]).length, 1);
  assert.deepEqual(await current(), [true]);
  assert.equal(writes(f.calls).at(-1), "POST /repos/octo/two/issues");
});

test("a renamed repository keeps its links, and a deleted issue can be pushed again", async t => {
  const github = fakeGithub();
  const f = await setup(t, 2, github.answer);
  await f.push(f.items);
  github.renamed.set("one", "new-name");
  for (const at of [1, 2]) github.issues.set(`new-name#${at}`, "open");
  await f.link("new-name");
  const again = await f.push(f.items);
  assert.deepEqual(again.body.pushed, [], "GitHub redirects the old name to the same issues");
  assert.ok(((await f.request("GET", "links")).body.links as { issue_url: string; current: boolean }[]).every(link => link.current && link.issue_url.includes("/new-name/")));

  github.issues.set("new-name#1", "deleted").set("new-name#2", "deleted");
  assert.equal((await f.request("PATCH", `push/${f.items[0]}`)).status, 410);
  assert.equal(((await f.request("GET", "links")).body.links as unknown[]).length, 1, "only the link of the updated item is removed");
  assert.equal(((await f.push(f.items)).body.pushed as unknown[]).length, 2);
});

test("an issue that GitHub does not show is neither replaced nor changed", async t => {
  const github = fakeGithub();
  const f = await setup(t, 1, github.answer);
  const [id] = f.items as [string];
  await f.push([id]);
  github.issues.delete("one#1");
  assert.match(String(((await f.push([id])).body.errors as string[])[0]), /GitHub does not show that issue \(HTTP 404\)/);
  assert.equal((await f.request("PATCH", `push/${id}`)).status, 502);
  assert.equal(writes(f.calls).length, 1);
  await f.link("two");
  assert.equal(((await f.push([id])).body.pushed as unknown[]).length, 1, "a lost old repository does not block the new one");
  await pool.query(`UPDATE pm_github_item_links SET issue_url = 'unknown' WHERE pm_item_id = $1`, [id]);
  assert.equal((await f.request("PATCH", `push/${id}`)).status, 409);
});

test("a second push of the same project is refused while the first one runs", async t => {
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
  const started = once(gate, "started");
  const first = f.push(f.items);
  await started;
  assert.equal((await f.push(f.items)).status, 409);
  gate.emit("finish");
  assert.equal(((await first).body.pushed as unknown[]).length, 1);
  assert.deepEqual((await f.push(f.items)).body.pushed, []);
  assert.equal(writes(f.calls).length, 1);
});

test("a push says when GitHub may have created an issue without a saved link", async t => {
  const answers = [
    () => { throw new DOMException("The operation was aborted due to timeout", "TimeoutError"); },
    () => new Response("{", { status: 201 }),
    () => Response.json({}, { status: 502 }),
    () => Response.json({ message: "Validation Failed" }, { status: 422 }),
    () => Response.json({ number: 9 }, { status: 201 }),
  ];
  const f = await setup(t, answers.length, (_call, creates) => answers[creates - 1]!());
  const { body } = await f.push(f.items);
  assert.deepEqual(body.pushed, []);
  const errors = body.errors as string[];
  const uncertain = /GitHub may have created the issue; check there/;
  for (const at of [0, 1, 2]) assert.match(errors[at]!, uncertain);
  assert.equal(errors[3], `${f.items[3]}: Validation Failed`);
  assert.match(errors[4]!, /GitHub issue #9 was created, but its link could not be saved/);
  assert.equal(f.calls.length, answers.length, "no create request is repeated");
});

test("Update refuses unknown items and items without a linked issue", async t => {
  const f = await setup(t, 1, fakeGithub().answer);
  assert.equal((await f.request("PATCH", `push/${f.items[0]}`)).status, 404);
  assert.equal((await f.request("PATCH", "push/unknown")).status, 404);
  assert.match(String(((await f.push(["unknown"])).body.errors as string[])[0]), /unknown: item not found/);
  assert.equal(f.calls.length, 0);
});
