/**
 * Pushing pm items to GitHub through the production app, Postgres and a real
 * tracker. Only outbound `api.github.com` calls are answered by the test.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";

import { pool } from "../src/db.ts";
import { authedFetch, initProjectTracker, seedProject, setupOwnerAppTest, uniqueSlug } from "./helpers/pg-harness.ts";

/** One request that the app sent to GitHub. */
interface GithubCall { method: string; path: string; signal: AbortSignal | null | undefined }

/** Start the app with a tracker of `count` items linked to octo/one, and answer GitHub with `answer`. */
async function setup(t: TestContext, count: number, answer: (call: GithubCall, creates: number) => Response) {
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
  const link = (repo: string) => pool.query(`UPDATE pm_projects SET github_owner = 'octo', github_repo = $1 WHERE id = $2`, [repo, project.id]);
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

/** GitHub's answer to a created or changed issue. */
const issue = (repo: string, number: number) => Response.json({ number, html_url: `https://github.com/Octo/${repo}/issues/${number}`, state: "open" }, { status: 201 });

test("an item is pushed once per repository, and Update changes the linked issue", async t => {
  const f = await setup(t, 1, ({ path: route }, creates) => issue(route.split("/")[3]!, creates));
  const [id] = f.items as [string];
  const first = await f.push([id, id]);
  assert.deepEqual(first.body.pushed, [{ pmItemId: id, issueNumber: 1, issueUrl: "https://github.com/Octo/one/issues/1" }]);
  assert.deepEqual(first.body.errors, [`${id}: already linked to #1; use Update to change that issue`]);
  assert.deepEqual((await f.push([id])).body.pushed, []);
  assert.deepEqual(f.calls.map(call => `${call.method} ${call.path}`), ["POST /repos/octo/one/issues"]);
  assert.ok(f.calls.every(call => call.signal instanceof AbortSignal), "every GitHub request has a time limit");

  await f.link("two");
  const [other] = (await f.request("GET", "links")).body.links as { current: boolean }[];
  assert.equal(other!.current, false);
  assert.equal((await f.request("PATCH", `push/${id}`)).status, 200);
  assert.equal(f.calls.at(-1)!.path, "/repos/Octo/one/issues/1", "Update keeps to the repository of the linked issue");

  assert.equal(((await f.push([id])).body.pushed as unknown[]).length, 1);
  const [moved] = (await f.request("GET", "links")).body.links as { current: boolean; issue_number: number }[];
  assert.deepEqual([moved!.current, moved!.issue_number], [true, 2]);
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

test("Update refuses an item without a linked issue", async t => {
  const f = await setup(t, 1, () => issue("one", 1));
  assert.equal((await f.request("PATCH", `push/${f.items[0]}`)).status, 404);
  assert.equal(f.calls.length, 0);
});
