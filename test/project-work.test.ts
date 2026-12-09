import assert from "node:assert/strict";
import test from "node:test";
import { currentProjectWork, ProjectWork, runProjectWork } from "../src/services/project-work.ts";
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
