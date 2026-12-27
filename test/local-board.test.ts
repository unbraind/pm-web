import assert from "node:assert/strict";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { request } from "node:http";
import type { AddressInfo } from "node:net";
import test, { type TestContext } from "node:test";
import { createApp } from "../src/app.ts";
import { localBoard, localSlug, prepareLocalBoard, type LocalBoard } from "../src/local-board.ts";
import { deleteProjectDir, pinProjectStorage } from "../src/services/pm-runner.ts";
import { databaseConfigIssues } from "../src/startup-config.ts";

/** A project folder with a tracker and a file that must survive everything. */
function project(t: TestContext, settings: string | null = '{"id_prefix":"demo-"}'): { workspace: string; tracker: string } {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "pm-web-board-test-"));
  t.after(() => { fs.rmSync(parent, { recursive: true, force: true }); });
  const workspace = path.join(parent, "My Project");
  const tracker = path.join(workspace, ".agents", "pm");
  fs.mkdirSync(tracker, { recursive: true });
  fs.writeFileSync(path.join(workspace, "precious.txt"), "keep me");
  if (settings !== null) fs.writeFileSync(path.join(tracker, "settings.json"), settings);
  return { workspace, tracker };
}

const board: LocalBoard = { token: "a".repeat(32), cookie: "pm_local_test", userId: "00000000-0000-4000-8000-000000000001", projectId: "00000000-0000-4000-8000-000000000002", email: "a@localhost", displayName: "a", projectName: "p", slug: "p", prefix: "pm-" };

/** Serve the application of {@link board} and return its port. */
async function serve(t: TestContext): Promise<number> {
  const server = createApp({ localBoard: board }).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.close(); server.closeAllConnections(); });
  return (server.address() as AddressInfo).port;
}

test("a prepared board links to the workspace and takes nothing but the link away", async (t) => {
  const { workspace, tracker } = project(t);
  const prepared = prepareLocalBoard(tracker, "Ada Lovelace");
  const { board: made, root } = prepared;
  assert.deepEqual({ ...made, token: made.token.length, userId: made.userId.length, projectId: made.projectId.length, cookie: made.cookie.length },
    { token: 32, userId: 36, projectId: 36, cookie: 17, email: "ada-lovelace@localhost", displayName: "Ada Lovelace", projectName: "My Project", slug: "my-project", prefix: "demo-" });
  const link = path.join(root, made.userId, made.slug);
  assert.equal(fs.realpathSync(link), fs.realpathSync(workspace));

  // Even if every check above it failed, the storage layer must not follow the link.
  await deleteProjectDir(await pinProjectStorage(link));
  assert.equal(fs.existsSync(link), false);
  assert.equal(fs.readFileSync(path.join(workspace, "precious.txt"), "utf8"), "keep me");
  prepared.remove();
  assert.equal(fs.existsSync(root), false);

  const again = prepareLocalBoard(tracker, "Ada");
  fs.writeFileSync(path.join(again.root, "unexpected.txt"), "somebody put this here");
  again.remove();
  assert.deepEqual(fs.readdirSync(again.root), ["unexpected.txt"], "a folder with content stays");
  fs.rmSync(again.root, { recursive: true });
  assert.equal(fs.readFileSync(path.join(workspace, "precious.txt"), "utf8"), "keep me");
});

test("two starts share nothing, not even on the same tracker", (t) => {
  const { tracker } = project(t);
  const [first, second] = [0, 1].map(() => { const prepared = prepareLocalBoard(tracker, "Ada"); prepared.remove(); return prepared.board; }) as [LocalBoard, LocalBoard];
  assert.match(first.cookie, /^pm_local_[0-9a-f]{8}$/);
  for (const key of ["token", "cookie", "userId", "projectId"] as const) assert.notEqual(second[key], first[key], key);
});

test("only an initialized tracker at .agents/pm can be shown", (t) => {
  assert.throws(() => prepareLocalBoard(path.join(project(t, null).tracker), "a"), /No pm tracker at .*Run "pm init"/);
  assert.throws(() => prepareLocalBoard(path.join(os.tmpdir(), "elsewhere"), "a"), /needs a tracker at \.agents\/pm/);
  for (const settings of ["not json", '{"id_prefix":7}', "{}"]) {
    const prepared = prepareLocalBoard(project(t, settings).tracker, "a");
    prepared.remove();
    assert.equal(prepared.board.prefix, "pm-", settings);
  }
  assert.equal(localSlug("  Ünïcode & Co. "), "n-code-co");
  assert.equal(localSlug("日本"), "project");
});

test("the board comes from its variable alone and needs no database setting", () => {
  assert.equal(localBoard({}), null);
  assert.deepEqual(localBoard({ PM_WEB_LOCAL_BOARD: '{"slug":"x"}' }), { slug: "x" });
  assert.deepEqual(databaseConfigIssues({ PM_WEB_LOCAL_BOARD: "{}" }), []);
  assert.ok(databaseConfigIssues({}).length > 0);
});

test("the address signs in, and everything outside the work on items is refused", async (t) => {
  const port = await serve(t);
  /** Send a request without following redirects. */
  const send = (target: string, init: RequestInit = {}): Promise<Response> => fetch(`http://127.0.0.1:${port}${target}`, { redirect: "manual", ...init });

  const entry = await send(`/local/${board.token}`);
  assert.equal(entry.status, 303);
  assert.equal(entry.headers.get("location"), "/items");
  assert.equal(entry.headers.get("referrer-policy"), "no-referrer");
  assert.match(entry.headers.get("set-cookie") ?? "", /pm_token=.*HttpOnly/);
  /** Sign in with cookies of other boards, one per age in hours, and return the names that the answer deletes. */
  const deleted = async (...ages: (number | string)[]): Promise<string[]> => {
    const session = (age: number | string): string => typeof age === "string" ? age : `x.${Buffer.from(JSON.stringify({ iat: Date.now() / 1000 - age * 3600 })).toString("base64url")}.x`;
    const cookie = ages.map((age, index) => `pm_local_${index}=${session(age)}`).join("; ");
    const answer = await send(`/local/${board.token}`, { headers: { cookie: `theme=dark; ${cookie}` } });
    return answer.headers.getSetCookie().filter((value) => value.includes("1970")).map((value) => value.split("=")[0]!);
  };
  assert.deepEqual(await deleted(...Array<number>(10).fill(100)), [], "ten other boards stay signed in");
  assert.deepEqual((await deleted(9, 1, 2, 3, "broken", 4, 5, 6, 7, 8, 1, 2)).sort(), ["pm_local_0", "pm_local_4"], "of more than ten, the oldest go");
  assert.equal((await deleted(...Array<number>(40).fill(0))).length, 30, "many starts in a row cannot pile up either");
  for (const token of ["b".repeat(32), "short"]) {
    const refused = await send(`/local/${token}`);
    assert.equal(refused.status, 403);
    assert.equal(refused.headers.get("set-cookie"), null);
    assert.match(await refused.text(), /not valid any more/);
  }

  const id = "00000000-0000-4000-8000-000000000002";
  for (const [method, target] of [
    ["DELETE", `/api/projects/${id}`], ["PATCH", `/api/projects/${id}`], ["POST", "/api/projects"], ["POST", "/api/auth/register"], ["POST", "/api/auth/login"],
    ["POST", "/api/groups"], ["POST", `/api/projects/${id}/shares`], ["POST", `/api/projects/${id}/extensions/x/install`], ["POST", `/api/projects/${id}/github/import`],
    ["POST", `/api/projects/${id}/pm/upgrade`], ["POST", `/api/projects/${id}/pm/UPGRADE`], ["DELETE", `/API/Projects/${id}`], ["POST", `/api/projects/${id}/pm/graph/provision`], ["POST", `/api/projects/${id}/pm/graph/sync`], ["POST", `/api/projects/${id}/pm/agent-context`], ["DELETE", `/api/projects/${id}/pm/agent-context/x`], ["DELETE", `/api/projects/${id}/pm/../`],
  ] as const) {
    const response = await send(target, { method });
    assert.equal(response.status, 403, `${method} ${target}`);
    assert.match(await response.text(), /Not available on a local board/, `${method} ${target}`);
  }
  // Work on items passes this gate and meets the regular ones: here the missing session.
  assert.doesNotMatch(await (await send(`/api/projects/${id}/pm/create`, { method: "POST" })).text(), /local board/);
  assert.equal((await send("/api/ui-config")).status, 200);
  assert.equal((await send("/sw.js")).status, 404, "no service worker, so no edits wait for a database that forgets them");
});

test("a foreign host name is refused, so that no website can reach the board through DNS", async (t) => {
  const port = await serve(t);
  /** Ask for the sign-in address under a given host name. */
  const status = (host: string): Promise<number | undefined> => new Promise((resolve, reject) => {
    request({ host: "127.0.0.1", port, path: `/local/${board.token}`, headers: { host } }, (response) => { response.resume(); resolve(response.statusCode); }).on("error", reject).end();
  });
  for (const host of ["evil.example", `evil.example:${port}`, "127.0.0.1.evil.example", "localhost.evil.example"]) assert.equal(await status(host), 403, host);
  for (const host of [`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`]) assert.equal(await status(host), 303, host);
});
