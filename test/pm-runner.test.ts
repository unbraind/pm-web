import { testTime } from "../scripts/test-time.ts";
import { singleCommandSlot, singleSlotTests, waitForProbe } from './helpers/probe.ts';
import { deferred } from './helpers/deferred.ts';
import { reportChangedInode } from "./helpers/project-entry-stamp.ts";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createServer, type Socket } from "node:net";
import { spawnSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { listMutationEvents, type AgentSessionContext, type GetResult } from "@unbrained/pm-cli/sdk";

import {
  certifyPmWebCompleteList,
  evictPmClient,
  EXIT_CODE,
  getPmClient,
  initProject,
  PmWebCompleteListReceiptError,
  getProjectDir,
  readCompletePmItems,
  runGetItemAt,
  runPm,
  runSerialized,
  Semaphore,
  type PinnedProjectStorage,
  type PmWebCompleteListReceiptFinding,
} from "../src/services/pm-runner.ts";


/** Restore PROJECTS_ROOT and PM_CLI_BIN to their previous values. */
function restoreEnvVars(previousRoot: string | undefined, previousBin: string | undefined): void {
  if (previousRoot === undefined) delete process.env["PROJECTS_ROOT"];
  else process.env["PROJECTS_ROOT"] = previousRoot;
  if (previousBin === undefined) delete process.env["PM_CLI_BIN"];
  else process.env["PM_CLI_BIN"] = previousBin;
}

test("semaphore hands a released slot directly to the oldest waiter", async () => {
  const semaphore = new Semaphore(1);
  const releaseFirst = await semaphore.acquire();
  let secondAcquired = false;
  let thirdAcquired = false;
  let releaseSecond: (() => void) | undefined;

  const second = semaphore.acquire().then((release) => {
    secondAcquired = true;
    releaseSecond = release;
  });
  releaseFirst();
  const third = semaphore.acquire().then((release) => {
    thirdAcquired = true;
    return release;
  });

  await new Promise<void>((resolve) => { setImmediate(resolve); });
  assert.equal(secondAcquired, true);
  assert.equal(thirdAcquired, false, "a new acquire must not steal a slot handed to a waiter");

  releaseSecond!();
  await second;
  const releaseThird = await third;
  assert.equal(thirdAcquired, true);
  releaseThird();
});

test("spawn fallback stays non-blocking, serializes a workspace, and overlaps independent workspaces", { timeout: testTime(20_000) }, async t => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "pm-web-runner-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const fakePm = path.join(root, "fake-pm.cjs");
  const previousRoot = process.env["PROJECTS_ROOT"];
  const previousBin = process.env["PM_CLI_BIN"];
  const originalRealpath = fs.promises.realpath;
  const same = path.join(root, "user", "same");
  const firstMetadata = deferred<void>();
  const secondMetadata = deferred<void>();
  const secondTracker = deferred<void>();
  let secondAdmitted = false;
  const starts = new Map(["first", "second", "independent"].map(label => [label, deferred<Socket>()]));
  const entries: string[] = [];
  const sockets = new Set<Socket>();
  let cleaning = false;
  const server = createServer(socket => {
    if (cleaning) { socket.destroy(); return; }
    sockets.add(socket);
    socket.once("data", data => {
      const label = data.toString();
      entries.push(`start ${label}`);
      starts.get(label)?.resolve(socket);
    });
  });
  t.after(() => new Promise<void>(resolve => { server.close(() => resolve()); }));
  await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  await writeFile(fakePm, `#!/usr/bin/env node
if (process.execPath !== ${JSON.stringify(process.execPath)}) { process.stderr.write("Fake CLI must use the parent Node executable search path"); process.exit(42); }
const socket = require("node:net").connect(${address.port}, "127.0.0.1", () => socket.write(process.argv[4]));
socket.once("data", () => { process.stdout.write(process.argv[4]); socket.end(); });
`);
  await chmod(fakePm, 0o755);
  process.env["PROJECTS_ROOT"] = root;
  process.env["PM_CLI_BIN"] = fakePm;
  let resolutions = 0;
  Reflect.set(fs.promises, "realpath", new Proxy(originalRealpath, {
    async apply(target, receiver, args) {
      const resolution = String(args[0]) === same ? ++resolutions : 0;
      const result = await Reflect.apply(target, receiver, args);
      if (resolution > 0) {
        if (resolution === 1) await firstMetadata.promise;
        else secondMetadata.resolve();
      }
      if (String(args[0]) === path.join(same, '.agents', 'pm')) secondTracker.resolve();
      return result;
    },
  }));
  const responsive = deferred<void>();
  let eventLoopTicks = 0;
  const ticker = setInterval(() => { if (++eventLoopTicks >= 8) responsive.resolve(); }, 10);
  const pending: Promise<unknown>[] = [];
  try {
    await Promise.all([mkdir(path.join(same, ".agents", "pm"), { recursive: true }), mkdir(path.join(root, "user", "other", ".agents", "pm"), { recursive: true })]);
    /** Submit commands without waiting for admission; children wait for explicit release. */
    const submit = (slug: string, label: string) => runPm({ userId: "user", slug, args: ["calendar", "0", label], onStoragePinned: () => { if (label === "second") secondAdmitted = true; } })
      .then(result => { entries.push(`end ${label}`); assert.equal(result.ok, true, result.stderr); return result; });
    pending.push(submit("same", "first"), submit("same", "second"), submit("other", "independent"));
    const commands = Promise.all(pending);
    /** Surface failed child starts immediately instead of leaving a socket acknowledgement pending. */
    const started = (label: string) => waitForProbe(`command slot for ${label} child`, starts.get(label)!.promise, commands);
    await waitForProbe('second workspace metadata', secondMetadata.promise, commands);
    await waitForProbe('second tracker metadata', secondTracker.promise, commands);
    await responsive.promise;
    assert.ok(eventLoopTicks >= 8, `expected the event loop to remain responsive, observed ${eventLoopTicks} ticks`);
    // Drain callbacks after the second lookup finished while the first is held.
    await new Promise<void>(resolve => { setImmediate(resolve); });
    assert.equal(secondAdmitted, false, "second must not join the physical queue before the earlier invocation");
    assert.equal(entries.includes("start second"), false, entries.join(", "));
    firstMetadata.resolve();
    const first = await started("first");
    if (singleCommandSlot()) {
      first.write("release");
      await Promise.all(["second", "independent"].map(async label => (await started(label)).write("release")));
    } else {
      const independent = await started("independent");
      first.write("release");
      (await started("second")).write("release");
      independent.write("release");
    }
    await commands;
    assert.ok(entries.indexOf("end first") < entries.indexOf("start second"), entries.join(", "));
    const overlapped = entries.indexOf("start independent") < entries.indexOf("end first");
    assert.equal(overlapped, !singleCommandSlot(), entries.join(", "));
    const timedOut = await runPm({ userId: "user", slug: "other", args: ["calendar", "0", "timeout"], timeoutMs: 30 });
    assert.equal(timedOut.ok, false);
    assert.match(timedOut.stderr, /timed out after 30ms/);
  } finally {
    firstMetadata.resolve();
    clearInterval(ticker);
    cleaning = true;
    for (const socket of sockets) socket.destroy();
    await Promise.allSettled(pending);
    Reflect.set(fs.promises, "realpath", originalRealpath);
    restoreEnvVars(previousRoot, previousBin);
  }
});

// The per-workspace serialization guarantee, exercised through the IN-PROCESS
// path specifically.
//
// The sibling spawn-fallback test proves the guarantee only for actions that
// shell out: it drives a fake `pm` via PM_CLI_BIN and uses `calendar`, a
// spawn-fallback action, so it never reaches the SDK dispatch this fix changed.
// `runPmInProcess` used to be invoked OUTSIDE `runSerialized`, so an in-process
// action ignored the workspace queue entirely.
//
// Note on what does NOT work as a test here: asserting that N concurrent
// same-workspace creates all survive passes either way, because the SDK keeps
// its own process-wide queue that already prevents lost writes. Durability
// therefore cannot discriminate — only *mutual exclusion* can.
//
// Both paths share one queue per workspace (`workspaceTails`), so the
// discriminator is an interleave: a slow SPAWN action submitted first must hold
// the workspace, and an in-process action submitted second must not complete
// until the spawn has finished. The spawn remains held until the independent
// SDK mutation completes, so order proves queue isolation without assuming
// either operation's scheduling time.
test("in-process dispatch waits behind the same workspace queue as the spawn path", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "pm-web-sdk-concurrency-"));
  const fakePm = path.join(root, "fake-pm.cjs");
  const previousRoot = process.env["PROJECTS_ROOT"];
  const previousBin = process.env["PM_CLI_BIN"];
  process.env["PROJECTS_ROOT"] = root;

  const releasePath = path.join(root, "release-spawn");

  try {
    await Promise.all([
      mkdir(path.join(root, "user", "busy"), { recursive: true }),
      mkdir(path.join(root, "user", "idle"), { recursive: true }),
    ]);
    // Initialize with the REAL pm before PM_CLI_BIN is redirected, so the
    // in-process SDK has a genuine workspace to write into.
    for (const slug of ["busy", "idle"]) {
      const init = await runPm({ userId: "user", slug, args: ["init", "web"], jsonOutput: true });
      assert.equal(init.ok, true, init.stderr);
    }

    await writeFile(fakePm, `#!/usr/bin/env node
const fs = require("node:fs");
const timer = setInterval(() => {
  if (!fs.existsSync(${JSON.stringify(releasePath)})) return;
  clearInterval(timer);
  process.stdout.write("done");
}, 10);
`);
    await chmod(fakePm, 0o755);
    process.env["PM_CLI_BIN"] = fakePm;

    const order: string[] = [];
    const createIn = (slug: string, title: string) =>
      runPm({
        userId: "user",
        slug,
        args: ["create", "--type", "Task", "--title", title, "--status", "open"],
        jsonOutput: true,
      });

    // `calendar` is a spawn-fallback action, so this one shells out to the slow
    // fake binary and holds `busy` until the independent SDK write completes.
    const slowSpawn = runPm({ userId: "user", slug: "busy", args: ["calendar", "1", "slow"] })
      .then((r) => { order.push("spawn:busy"); return r; });
    const queuedInProcess = createIn("busy", "queued behind the spawn")
      .then((r) => { order.push("in-process:busy"); return r; });
    const independent = createIn("idle", "independent workspace")
      .then(r => { order.push("in-process:idle"); return r; });
    const commands = [slowSpawn, queuedInProcess, independent] as const;
    try {
      if (!singleCommandSlot()) await waitForProbe('independent SDK command slot', independent);
    } finally {
      await writeFile(releasePath, "release");
      await Promise.allSettled(commands);
    }

    const [spawnResult, queuedResult, independentResult] = await Promise.all(commands);

    assert.equal(spawnResult.ok, true, spawnResult.stderr);
    assert.equal(queuedResult.ok, true, queuedResult.stderr);
    assert.equal(independentResult.ok, true, independentResult.stderr);

    assert.ok(
      order.indexOf("spawn:busy") < order.indexOf("in-process:busy"),
      `an in-process action must wait behind the spawn holding its workspace, observed ${order.join(" -> ")}`,
    );
    assert.equal(
      order.indexOf("in-process:idle") < order.indexOf("spawn:busy"), !singleCommandSlot(),
      `independent SDK work must respect available command slots, observed ${order.join(" -> ")}`,
    );
  } finally {
    restoreEnvVars(previousRoot, previousBin);
    await rm(root, { recursive: true, force: true });
  }
});

test("CLI fallbacks persist each invocation's episode and provenance without leaking session environment", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "pm-web-session-"));
  const previousRoot = process.env.PROJECTS_ROOT;
  process.env.PROJECTS_ROOT = root;
  t.after(async () => {
    if (previousRoot === undefined) delete process.env.PROJECTS_ROOT;
    else process.env.PROJECTS_ROOT = previousRoot;
    await rm(root, { recursive: true, force: true });
  });
  const options = { userId: "owner", slug: "session", jsonOutput: true };
  const dir = path.join(root, options.userId, options.slug);
  await mkdir(dir, { recursive: true });
  const initialized = await runPm({ ...options, args: ["init", "session"] });
  assert.equal(initialized.ok, true, initialized.stderr);
  const environmentBefore = { ...process.env };
  const sessions: AgentSessionContext[] = [
    { episode: { id: "plan-episode", label: "Plan write", parent_id: "parent-episode" }, provenance: { role: "implementer", topic: "plan correlation" } },
    { episode: { id: "timeout-episode" }, provenance: { role: "reviewer", topic: "fallback correlation" } },
  ];
  // An intrinsically spawned action and a normally in-process action forced to
  // spawn must use the same session transport, with separate durable identities.
  const calls = [
    { args: ["plan", "create", "--title", "Correlated plan"] },
    { args: ["create", "--title", "Correlated task", "--type", "Task"], timeoutMs: 30_000 },
  ];
  for (const [index, call] of calls.entries()) {
    const session = sessions[index]!;
    const result = await runPm({ ...options, ...call, agentSession: session });
    assert.equal(result.ok, true, result.stderr);
    const id = (result.parsed as { id: string }).id;
    const history = await listMutationEvents({ pmRoot: path.join(dir, ".agents", "pm"), item: id, full: true });
    assert.ok(history.events.length > 0);
    for (const event of history.events) {
      assert.deepEqual(event.entry?.agent_episode, session.episode);
      assert.deepEqual(event.entry?.agent_provenance?.role, { value: session.provenance!.role, source: "session" });
      assert.deepEqual(event.entry?.agent_provenance?.topic, { value: session.provenance!.topic, source: "session" });
    }
  }
  assert.deepEqual({ ...process.env }, environmentBefore, "per-call context must never mutate the parent environment");
});

test("in-process SDK dispatch preserves positionals, camel-case flags, pagination, and expected errors", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "pm-web-sdk-runner-"));
  const previousRoot = process.env["PROJECTS_ROOT"];
  process.env["PROJECTS_ROOT"] = root;
  const projectDir = path.join(root, "user", "sdk");
  const pmRoot = path.join(projectDir, ".agents", "pm");

  try {
    await mkdir(projectDir, { recursive: true });

    const initialized = await runPm({
      userId: "user",
      slug: "sdk",
      args: ["init", "web"],
      jsonOutput: true,
    });
    assert.equal(initialized.ok, true, initialized.stderr);
    assert.equal((await getPmClient(pmRoot)), (await getPmClient(pmRoot)), "workspace clients should be reused");

    const first = await runPm({
      userId: "user",
      slug: "sdk",
      args: [
        "create",
        "--type",
        "Task",
        "--title",
        "First SDK item",
        "--description",
        "created in process",
        "--status",
        "open",
        "--priority",
        "2",
        "--body",
        "body one",
      ],
      jsonOutput: true,
    });
    assert.equal(first.ok, true, first.stderr);
    // `pm create --json` and the in-process SDK dispatcher both return the
    // flat CLI envelope { id, status, changed_field_count } — no `item` wrapper.
    const firstId = (first.parsed as { id?: unknown }).id;
    assert.equal(typeof firstId, "string");

    const leadingFlagValue = await runPm({
      userId: "user",
      slug: "sdk",
      args: ["update", String(firstId), "--description", "--not-a-flag"],
      jsonOutput: true,
    });
    assert.equal(leadingFlagValue.ok, true, leadingFlagValue.stderr);
    // The `pm update` JSON envelope is the flat { id, status,
    // changed_field_count } contract — it does not echo the full item — so verify
    // the description landed by reading the item back. `pm get --json` returns
    // { item: { ... } }, the wrapper shape that read commands keep.
    const afterUpdate = await runPm({
      userId: "user",
      slug: "sdk",
      args: ["get", String(firstId)],
      jsonOutput: true,
    });
    assert.equal(afterUpdate.ok, true, afterUpdate.stderr);
    assert.equal(
      (afterUpdate.parsed as GetResult).item.description,
      "--not-a-flag",
    );

    const negatedBooleanBeforePositional = await runPm({
      userId: "user",
      slug: "sdk",
      args: ["get", "--no-extensions", String(firstId)],
      jsonOutput: true,
    });
    assert.equal(negatedBooleanBeforePositional.ok, true, negatedBooleanBeforePositional.stderr);

    const second = await runPm({
      userId: "user",
      slug: "sdk",
      args: [
        "create",
        "--type",
        "Task",
        "--title",
        "Second SDK item",
        "--description",
        "created in process",
        "--status",
        "open",
        "--priority",
        "2",
      ],
      jsonOutput: true,
    });
    assert.equal(second.ok, true, second.stderr);

    const complete = await readCompletePmItems("user", "sdk", true);
    if (!complete.ok) assert.fail(complete.stderr);
    assert.equal(complete.result.items.length, 2);
    assert.equal(complete.result.complete_list.item_count, 2);
    assert.ok(complete.result.items.every((item) => typeof item.body === "string"));

    // The SDK certificate owns these invariants as of pm CLI 2026.8.31
    // (unbraind/pm-cli#1078). Asserting the SDK — not pm-web — rejects them keeps
    // pm-web from re-adding guards whose branches the SDK makes unreachable, and
    // turns an upstream regression into a failure here rather than a silent gap.
    const sdkOwnedFailures: ReadonlyArray<(candidate: Record<string, unknown>) => void> = [
      (c) => { (c["completeness"] as Record<string, unknown>)["unreadable_item_count"] = 1; },
      (c) => { (c["completeness"] as Record<string, unknown>)["unreadable_directory_count"] = 1; },
      (c) => { (c["completeness"] as Record<string, unknown>)["unreadable_item_count"] = 1.5; },
      (c) => { delete c["omission_receipt"]; },
      (c) => { (c["omission_receipt"] as Record<string, unknown>)["has_omissions"] = true; },
      (c) => { delete c["read_output"]; },
      (c) => { (c["read_output"] as Record<string, unknown>)["contract_version"] = 2; },
      (c) => { (c["read_output"] as Record<string, unknown>)["within_budget"] = false; },
      (c) => { (c["read_output"] as Record<string, unknown>)["requested_dimensions"] = ["include"]; },
      (c) => { c["output_budget_truncation"] = {}; },
    ];
    for (const mutate of sdkOwnedFailures) {
      const candidate = structuredClone(complete.result) as unknown as Record<string, unknown>;
      mutate(candidate);
      assert.throws(
        () => certifyPmWebCompleteList(candidate),
        (error: unknown) =>
          error instanceof Error && !(error instanceof PmWebCompleteListReceiptError),
        "the SDK certificate must reject this shape before pm-web's supplemental checks",
      );
    }

    // The one shape the SDK still accepts: an `output_budget_exceeded` disclosure
    // means the rows may be short of the whole corpus, so pm-web refuses it.
    const budgetFinding: PmWebCompleteListReceiptFinding = "budget_disclosure_present";
    const exceeded = structuredClone(complete.result) as unknown as Record<string, unknown>;
    exceeded["output_budget_exceeded"] = {};
    assert.throws(
      () => certifyPmWebCompleteList(exceeded),
      (error: unknown) =>
        error instanceof PmWebCompleteListReceiptError && error.findings.includes(budgetFinding),
      "supplemental certification must reject budget_disclosure_present",
    );

    const comment = await runPm({
      userId: "user",
      slug: "sdk",
      args: ["comments", String(firstId), "positionally preserved"],
      jsonOutput: true,
    });
    assert.equal(comment.ok, true, comment.stderr);

    const comments = await runPm({
      userId: "user",
      slug: "sdk",
      args: ["comments", String(firstId)],
      jsonOutput: true,
    });
    assert.equal(comments.ok, true, comments.stderr);
    assert.equal(
      (comments.parsed as { comments?: Array<{ text?: string }> }).comments?.[0]?.text,
      "positionally preserved",
    );

    const linkedTest = await runPm({
      userId: "user",
      slug: "sdk",
      args: ["test", String(firstId), "npm test"],
      jsonOutput: true,
    });
    assert.equal(linkedTest.ok, true, linkedTest.stderr);
    assert.equal(
      (linkedTest.parsed as { tests?: Array<{ command?: string }> }).tests?.[0]?.command,
      "npm test",
    );

    const firstPage = await runPm({
      userId: "user",
      slug: "sdk",
      args: ["list", "--all", "--limit", "1", "--include-body"],
      jsonOutput: true,
    });
    assert.equal(firstPage.ok, true, firstPage.stderr);
    const firstPageResult = firstPage.parsed as {
      items?: Array<{ body?: string }>;
      next_cursor?: string | null;
      has_more?: boolean;
    };
    assert.equal(firstPageResult.items?.length, 1);
    assert.equal(firstPageResult.has_more, true);
    assert.equal(typeof firstPageResult.next_cursor, "string");
    assert.equal(typeof firstPageResult.items?.[0]?.body, "string");

    const nextPage = await runPm({
      userId: "user",
      slug: "sdk",
      args: ["list", "--all", "--limit", "1", "--after", String(firstPageResult.next_cursor)],
      jsonOutput: true,
    });
    assert.equal(nextPage.ok, true, nextPage.stderr);
    assert.equal((nextPage.parsed as { items?: unknown[] }).items?.length, 1);

    const closed = await runPm({
      userId: "user",
      slug: "sdk",
      args: ["close", String(firstId), "positionally preserved reason"],
      jsonOutput: true,
    });
    assert.equal(closed.ok, true, closed.stderr);

    const missing = await runPm({
      userId: "user",
      slug: "sdk",
      args: ["get", "web-missing"],
      jsonOutput: true,
    });
    assert.equal(missing.ok, false);
    assert.equal(missing.exitCode, EXIT_CODE.NOT_FOUND);
    assert.match(missing.stderr, /not found/i);
  } finally {
    (await evictPmClient(pmRoot));
    if (previousRoot === undefined) delete process.env["PROJECTS_ROOT"];
    else process.env["PROJECTS_ROOT"] = previousRoot;
    await rm(root, { recursive: true, force: true });
  }
});

test("built in-process runner supports an eval host without a script argv entry", () => {
  const proof = spawnSync(process.execPath, ["--input-type=module", "--eval", `
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { runPm, evictPmClient } from "./dist/services/pm-runner.js";
import { pool } from "./dist/db.js";
import { runPmCli } from "@unbrained/pm-cli/cli";
assert.equal(process.argv[1], undefined);
const argv = [...process.argv];
const exitCode = process.exitCode;
const root = await mkdtemp(path.join(tmpdir(), "pm-web-eval-host-"));
process.env.PROJECTS_ROOT = root;
process.env.PM_CLI_BIN = path.join(root, "nonexistent-cli");
const pmRoot = path.join(root, "fixture", "eval", ".agents", "pm");
try {
  await mkdir(path.dirname(path.dirname(pmRoot)), { recursive: true });
  const call = (args) => runPm({ userId: "fixture", slug: "eval", args, jsonOutput: true });
  const initialized = await call(["init", "eval"]);
  assert.equal(initialized.ok, true, initialized.stderr);
  const created = await call(["create", "--type", "Task", "--title", "Synthetic eval item"]);
  assert.equal(created.ok, true, created.stderr);
  assert.equal(typeof created.parsed.id, "string");
  const read = await call(["get", created.parsed.id]);
  assert.equal(read.ok, true, read.stderr);
  assert.equal(read.parsed.item.title, "Synthetic eval item");
  await runPmCli(["--pm-path", pmRoot, "create", "--type", "Task", "--title", "Synthetic embedded CLI item", "--json"]);
  assert.deepEqual(process.argv, argv);
  assert.equal(process.exitCode, exitCode);
  const listed = await call(["list"]);
  assert.equal(listed.ok, true, listed.stderr);
  assert.match(listed.stdout, /Synthetic embedded CLI item/);
  console.log("built eval-host in-process init/create/get passed");
} finally {
  (await evictPmClient(pmRoot));
  await pool.end();
  await rm(root, { recursive: true, force: true });
}
`], { encoding: "utf8", timeout: testTime(120_000) });
  assert.equal(proof.status, 0, `${proof.stdout}\n${proof.stderr}`);
  assert.match(proof.stdout, /built eval-host in-process init\/create\/get passed/);
});

test("an SDK-unsupported action falls back once to the original CLI argv", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "pm-web-unsupported-runner-"));
  const fakePm = path.join(root, "fake-pm.cjs");
  const previousRoot = process.env["PROJECTS_ROOT"];
  const previousBin = process.env["PM_CLI_BIN"];

  await writeFile(fakePm, `#!/usr/bin/env node
process.stdout.write(JSON.stringify({ argv: process.argv.slice(2) }));
`);
  await chmod(fakePm, 0o755);
  process.env["PROJECTS_ROOT"] = root;
  process.env["PM_CLI_BIN"] = fakePm;

  try {
    const projectDir = path.join(root, "user", "future");
    await mkdir(projectDir, { recursive: true });
    const result = await runPm({
      userId: "user",
      slug: "future",
      args: ["future-command", "--future-value", "--still-a-value"],
      jsonOutput: true,
    });
    assert.equal(result.ok, true, result.stderr);
    assert.deepEqual(
      (result.parsed as { argv?: string[] }).argv,
      ["--json", "future-command", "--future-value", "--still-a-value"],
    );
  } finally {
    (await evictPmClient(path.join(root, "user", "future", ".agents", "pm")));
    restoreEnvVars(previousRoot, previousBin);
    await rm(root, { recursive: true, force: true });
  }
});


test("project initialization selects its own tracker beneath an ancestor tracker", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "pm-web-init-ancestor-"));
  const previousRoot = process.env["PROJECTS_ROOT"];
  const previousBin = process.env["PM_CLI_BIN"];
  const cli = path.resolve("node_modules/@unbrained/pm-cli/dist/cli.js");
  const ancestorSettings = path.join(root, ".agents", "pm", "settings.json");
  try {
    const initialized = spawnSync(process.execPath, [cli, "--pm-path", path.dirname(ancestorSettings),
      "workspace", "init", "--prefix", "ancestor", "--defaults", "--agent-guidance", "skip", "--no-merge-fence"],
    { cwd: root, encoding: "utf8" });
    assert.equal(initialized.status, 0, initialized.stderr);
    const before = await readFile(ancestorSettings, "utf8");
    const wrapper = path.join(root, "pm-fixture.cjs");
    // Only extension discovery is synthetic; init runs the actual pinned CLI.
    await writeFile(wrapper, `#!/usr/bin/env node
const { spawnSync } = require("node:child_process");
if (process.argv[2] === "extension") {
  process.stdout.write(JSON.stringify({details:{extensions:[{name:"pm-graph",active:true,enabled:true}]}}));
} else {
  const result = spawnSync(process.execPath, [${JSON.stringify(cli)}, ...process.argv.slice(2)], {stdio:"inherit"});
  process.exit(result.status ?? 1);
}
`);
    await chmod(wrapper, 0o755);
    process.env["PROJECTS_ROOT"] = root;
    process.env["PM_CLI_BIN"] = wrapper;
    const physicalOwner = path.join(root, "physical-owner");
    await mkdir(physicalOwner);
    await symlink(physicalOwner, path.join(root, "owner"), process.platform === "win32" ? "junction" : "dir");
    let cleanupPin: PinnedProjectStorage | undefined;
    const storage = await initProject("owner", "nested", "child", pin => { cleanupPin = pin; });
    assert.equal(storage?.entry.leaf, "nested", "initialization returns its admission pin");
    assert.equal(storage, cleanupPin, "the returned storage is also the rollback authority");
    assert.equal(storage.entry.parent, await realpath(physicalOwner));
    const childSettings = JSON.parse(await readFile(path.join(root, "owner", "nested", ".agents", "pm", "settings.json"), "utf8")) as { id_prefix: string };
    assert.equal(childSettings.id_prefix, "child-");
    assert.equal(await readFile(ancestorSettings, "utf8"), before, "ancestor settings stay byte-identical");
  } finally {
    restoreEnvVars(previousRoot, previousBin);
    await rm(root, { recursive: true, force: true });
  }
});

/** Exercise both spawned and SDK work when each child must return the sole slot to its successor. */
test('spawn and SDK ordering probes complete with a single command slot', async () => {
  const stdout = await singleSlotTests(import.meta.url, ['--test-name-pattern=^(spawn fallback stays|in-process dispatch waits)'], testTime(60_000));
  assert.match(stdout, /# pass 2\b/);
});

/** The fixture compares physical parent paths without following the project leaf. */
test("project-entry inode fixture normalizes ancestor aliases and preserves leaf aliases", async t => {
  const root = await fs.promises.mkdtemp(path.join(tmpdir(), "pm-web-inode-fixture-"));
  t.after(() => fs.promises.rm(root, { recursive: true, force: true }));
  const parent = path.join(await fs.promises.realpath(root), "physical");
  const alias = path.join(root, "parent-alias");
  const target = path.join(root, "target");
  const entry = path.join(parent, "entry");
  const linkType = process.platform === "win32" ? "junction" : "dir";
  await fs.promises.mkdir(parent);
  await fs.promises.mkdir(target);
  await fs.promises.symlink(parent, alias, linkType);
  await fs.promises.symlink(target, entry, linkType);
  const oldEntry = await fs.promises.lstat(entry, { bigint: true });
  const oldTarget = await fs.promises.lstat(target, { bigint: true });
  reportChangedInode(t, path.join(alias, "entry"), () => true);
  const observed = await fs.promises.lstat(entry, { bigint: true });
  assert.equal(observed.isSymbolicLink(), true);
  assert.equal(observed.ino, oldEntry.ino + 1n);
  assert.equal((await fs.promises.lstat(target, { bigint: true })).ino, oldTarget.ino);
});

/** All queued SDK and subprocess dispatches refuse a different object at the admitted path. */
test("queued SDK and CLI commands refuse changed resolved directories in both output modes", async t => {
  const root = await mkdtemp(path.join(tmpdir(), "pm-web-command-identity-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const priorRoot = process.env.PROJECTS_ROOT, priorBin = process.env.PM_CLI_BIN;
  t.after(() => restoreEnvVars(priorRoot, priorBin));
  process.env.PROJECTS_ROOT = root;
  const workspace = getProjectDir("owner", "physical");
  const alias = getProjectDir("owner", "alias");
  const tracker = path.join(workspace, ".agents", "pm");
  await mkdir(workspace, { recursive: true });
  await symlink(workspace, alias, process.platform === "win32" ? "junction" : "dir");
  const client = await getPmClient(tracker);
  await client.init("pin", { defaults: true, agentGuidance: "skip" });
  const { item } = await client.create({ type: "Task", title: "Synthetic queue identity" });
  for (const [label, target] of [["workspace", workspace], ["tracker", tracker]] as const) {
    await t.test(label, async t => {
      let changed = false;
      reportChangedInode(t, target, () => changed);
      const admission = Array.from({ length: 6 }, () => deferred<void>());
      const release = deferred<void>();
      const hold = runSerialized(alias, () => release.promise);
      const runs = [false, true].flatMap((jsonOutput, index) => [undefined, 30_000].map((timeoutMs, mode) => runPm({
        userId: "owner", slug: "alias", args: ["get", item.id], jsonOutput, timeoutMs,
        onStoragePinned: admission[index * 2 + mode]!.resolve,
      })));
      const historical = assert.rejects(runGetItemAt("owner", "alias", item.id, "1", admission[4]!.resolve), /Project storage changed/);
      const complete = readCompletePmItems("owner", "alias", false, false, false, admission[5]!.resolve);
      const checks = Promise.all([...runs, complete, historical]);
      try {
        await waitForProbe('queued command admissions', Promise.all(admission.map(gate => gate.promise)), checks);
        changed = true;
      } finally { release.resolve(); await Promise.allSettled([hold, checks]); }
      await hold;
      await historical;
      for (const result of await Promise.all([...runs, complete])) {
        if (result.ok) assert.fail("queued command returned data from changed storage");
        assert.match(result.stderr, /Project storage changed/);
      }
    });
  }
});
