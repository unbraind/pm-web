import assert from "node:assert/strict";
import test from "node:test";
import { once } from "node:events";
import { setImmediate as nextTurn } from "node:timers/promises";
import express from "express";
import { currentProjectWork, ownProjectMutation, ProjectWork, runProjectWork } from "../src/services/project-work.ts";
import { deferred } from "./helpers/deferred.ts";

test("shutdown cancels pending graph timers and joins each fired sync and its follow-up", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const owner = new ProjectWork();
  const otherApp = new ProjectWork();
  const running = deferred<void>();
  const followUp = deferred<void>();
  const started = deferred<void>();
  const childStarted = deferred<void>();
  const calls: string[] = [];

  owner.debounce("project", 10, async () => { calls.push("superseded"); }, "graph_error");
  owner.debounce("project", 10, async () => {
    assert.equal(currentProjectWork(), owner);
    calls.push("fired");
    started.resolve();
    await running.promise;
    runProjectWork(async () => {
      childStarted.resolve();
      await followUp.promise;
      calls.push("follow-up");
    }, "graph_error");
  }, "graph_error");
  t.mock.timers.tick(10);
  await started.promise;

  owner.debounce("project", 10, async () => { calls.push("cancelled"); }, "graph_error");
  otherApp.debounce("project", 10, async () => { calls.push("other app"); }, "graph_error");
  let settled = false;
  const closing = owner.settle().then(() => { settled = true; });
  owner.debounce("project", 10, async () => { calls.push("late"); }, "graph_error");
  t.mock.timers.tick(10);
  await otherApp.settle();
  assert.equal(settled, false);
  assert.deepEqual(calls, ["fired", "other app"]);

  running.resolve();
  await childStarted.promise;
  assert.equal(settled, false);
  followUp.resolve();
  await closing;
  assert.equal(owner.start(async () => { calls.push("after close"); }, "graph_error"), false);
  assert.deepEqual(calls, ["fired", "other app", "follow-up"]);
});

test("shutdown joins an admitted project handler after the client disconnects", async t => {
  const started = deferred<void>();
  const disconnected = deferred<void>();
  const release = deferred<void>();
  const work = new ProjectWork();
  const app = express();
  let finished = false;
  app.use(work.middleware());
  app.delete("/project", ownProjectMutation(async (_req, res) => {
    res.once("close", () => disconnected.resolve());
    started.resolve();
    await release.promise;
    finished = true;
    res.end();
  }));
  const server = app.listen(0, "127.0.0.1");
  t.after(() => new Promise<void>(resolve => { server.close(() => resolve()); }));
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");

  const controller = new AbortController();
  const connection = fetch(`http://127.0.0.1:${address.port}/project`, { method: "DELETE", signal: controller.signal }).catch(error => error);
  await started.promise;
  controller.abort();
  await disconnected.promise;
  assert.equal((await connection as Error).name, "AbortError");

  let settled = false;
  const closing = work.settle().then(() => { settled = true; });
  try {
    await nextTurn();
    assert.equal(settled, false, "closing the socket must not finish the mutation");
  } finally {
    release.resolve();
    await closing;
  }
  assert.equal(finished, true);
});
