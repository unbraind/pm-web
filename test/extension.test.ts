import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  activateExtensionForTest,
  assertRegisteredCommandContract,
} from "@unbrained/pm-cli/sdk/testing";

import extensionDefault, { resolvePort, pidfilePath, shapeStatusResult, nodeVersionMeetsRequirement } from "../src/index.ts";

test("resolvePort prefers the --port flag", () => {
  assert.strictEqual(resolvePort({ port: "8080" }, { PORT: "4000" }), "8080");
});

test("resolvePort falls back to PORT env", () => {
  assert.strictEqual(resolvePort({}, { PORT: "5555" }), "5555");
});

test("resolvePort defaults to 4000", () => {
  assert.strictEqual(resolvePort({}, {}), "4000");
});

test("resolvePort ignores absent values while retaining numeric zero", () => {
  assert.strictEqual(resolvePort({ port: "" }, { PORT: "" }), "4000");
  assert.strictEqual(resolvePort({ port: null }, { PORT: "4555" }), "4555");
  assert.strictEqual(resolvePort({ port: 0 }, { PORT: "4555" }), "0");
});

test("pidfilePath keys by port in the temp dir by default", () => {
  const p = pidfilePath(4555, {}, "/tmp");
  assert.strictEqual(p, path.join("/tmp", "pm-web-4555.pid"));
});

test("pidfilePath honors PM_WEB_STATE_DIR", () => {
  const p = pidfilePath("4000", { PM_WEB_STATE_DIR: "/var/state" }, os.tmpdir());
  assert.strictEqual(p, path.join("/var/state", "pm-web-4000.pid"));
  assert.strictEqual(pidfilePath("4001", { PM_WEB_STATE_DIR: "" }, "/tmp/fallback"), path.join("/tmp/fallback", "pm-web-4001.pid"));
});

test("nodeVersionMeetsRequirement enforces the package engine floor", () => {
  assert.strictEqual(nodeVersionMeetsRequirement("20.19.0"), false);
  assert.strictEqual(nodeVersionMeetsRequirement("22.17.9"), false);
  assert.strictEqual(nodeVersionMeetsRequirement("22.18.0"), true);
  assert.strictEqual(nodeVersionMeetsRequirement("22.19.0"), true);
  assert.strictEqual(nodeVersionMeetsRequirement("23.0.0"), true);
  assert.strictEqual(nodeVersionMeetsRequirement("not-a-version"), false);
  assert.strictEqual(nodeVersionMeetsRequirement("v22.18.0-nightly"), true);
});

test("shapeStatusResult marks a reachable server as up", () => {
  const r = shapeStatusResult({ port: "4000", reachable: true, body: { ok: true, version: "2026.6.2" } });
  assert.strictEqual(r.status, "up");
  assert.strictEqual(r.reachable, true);
  assert.strictEqual(r.port, 4000);
  assert.strictEqual(r.version, "2026.6.2");
  assert.strictEqual(r.url, "http://localhost:4000/healthz");
});

test("shapeStatusResult marks an unreachable server as down without throwing", () => {
  const r = shapeStatusResult({ port: 8080, reachable: false, error: "ECONNREFUSED" });
  assert.strictEqual(r.status, "down");
  assert.strictEqual(r.reachable, false);
  assert.strictEqual(r.version, null);
  assert.strictEqual(r.healthz, null);
  assert.strictEqual(r.error, "ECONNREFUSED");
});

test("shapeStatusResult tolerates a body without a version field", () => {
  const r = shapeStatusResult({ port: "4000", reachable: true, body: { ok: true } });
  assert.strictEqual(r.status, "up");
  assert.strictEqual(r.version, null);
});

test("extension registers web, local, status, stop and doctor commands", async () => {
  const extension = extensionDefault;
  const activation = await activateExtensionForTest(extension, {
    name: "pm-web",
    capabilities: ["commands", "schema"],
  });
  assert.deepEqual(activation.failed, []);
  assert.equal(activation.command_handler_count, 16);
  assertRegisteredCommandContract(activation.registrations, { command: "web local", flags: ["--port"] });
  assertRegisteredCommandContract(activation.registrations, { command: 'web evidence', flags: ['--url', '--project', '--item', '--offset', '--limit', '--budget'] });
  assertRegisteredCommandContract(activation.registrations, { command: 'web permission-impact', flags: ['--url', '--project', '--share', '--permission', '--offset', '--limit'] });
  assertRegisteredCommandContract(activation.registrations, { command: "web contracts", flags: ["--action", "--offset", "--limit", "--input"] });
  for (const suffix of ['', ' get', ' publish', ' revoke', ' resume']) {
    assertRegisteredCommandContract(activation.registrations, { command: `web agent-context${suffix}`, flags: ['--url', '--project', '--id', '--revision', '--input', '--offset', '--cursor', '--budget'] });
  }
  assertRegisteredCommandContract(activation.registrations, {
    command: "web",
    flags: ["--port", "--detach"],
  });
  assertRegisteredCommandContract(activation.registrations, {
    command: "web status",
    flags: ["--port"],
  });
  assertRegisteredCommandContract(activation.registrations, {
    command: "web stop",
    flags: ["--port"],
  });
  assertRegisteredCommandContract(activation.registrations, {
    command: "web doctor",
    flags: ["--port"],
  });
});

test("a server answering 503 is reachable but unhealthy, not down", () => {
  // Conflating the two sends an operator to look for a process that is running.
  // The distinction is the whole reason /healthz reports dependency state.
  const degraded = shapeStatusResult({
    port: "4000",
    reachable: true,
    healthy: false,
    body: { ok: false, version: "2026.8.27", dependencies: { postgres: { ok: false } } },
  });
  assert.equal(degraded.status, "degraded");
  assert.equal(degraded.reachable, true, "the server answered, so it is reachable");
  assert.equal(degraded.healthy, false);
  assert.equal(degraded.version, "2026.8.27", "a degraded server still reports its version");

  const down = shapeStatusResult({ port: "4000", reachable: false, healthy: false, error: "ECONNREFUSED" });
  assert.equal(down.status, "down");
  assert.equal(down.reachable, false);

  // A caller that does not pass `healthy` keeps the previous meaning.
  assert.equal(shapeStatusResult({ port: "4000", reachable: true, body: { ok: true } }).status, "up");
});

test("the extension loads in production without the settings of a server", () => {
  const env: NodeJS.ProcessEnv = { ...process.env, NODE_ENV: "production" };
  for (const name of ["JWT_SECRET", "DATABASE_URL"]) delete env[name];
  // A project that merely has pm-web installed loads this file with every pm command.
  const entry = new URL("../dist/index.js", import.meta.url).href;
  const result = spawnSync(process.execPath, ["--input-type=module", "--eval", `await import(${JSON.stringify(entry)})`], { env, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
});
