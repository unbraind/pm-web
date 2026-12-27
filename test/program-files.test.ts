import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test, { type TestContext } from "node:test";
import { createApp } from "../src/app.ts";
import { readProgramFiles } from "../src/program-files.ts";
import { startEphemeralServer } from "./helpers/ephemeral-server.ts";

const PUBLIC = fileURLToPath(new URL("../public/", import.meta.url));

/** The files that a served worker keeps, and its version. */
function programOf(worker: string): { version: string; files: string[] } {
  return JSON.parse(/JSON\.parse\('([^']+)'\)/.exec(worker)![1]) as { version: string; files: string[] };
}

/** A copy of the application that a test may change. */
function copy(t: TestContext): string {
  const folder = mkdtempSync(path.join(tmpdir(), "pm-web-program-"));
  t.after(() => { rmSync(folder, { recursive: true, force: true }); });
  cpSync(PUBLIC, folder, { recursive: true, filter: source => !/[\\/](?:brand|icons)$|\.(?:ts|map)$/.test(source) });
  return folder;
}

test("every change of a program file gives the page, the worker and all addresses a new version", (t) => {
  const folder = copy(t);
  const first = readProgramFiles(folder);
  assert.deepEqual(readProgramFiles(folder), first);
  for (const file of ["src/views/graph-physics.js", "src/i18n/de.json", "styles.css", "index.html"]) {
    const before = readProgramFiles(folder);
    writeFileSync(path.join(folder, file), "changed", { flag: "a" });
    const after = readProgramFiles(folder);
    assert.notEqual(after.version, before.version, file);
    assert.equal(after.page.includes(before.version) || after.worker.includes(before.version), false, file);
  }
  for (const address of [`src="/v/${first.version}/src/app.js"`, `href="/v/${first.version}/styles.css"`, `src="/v/${first.version}/cookie-consent.js"`]) assert.ok(first.page.includes(address), address);
  assert.doesNotMatch(first.page, /(?:src|href)="\/(?:src\/|styles|cookie-consent)/);
  writeFileSync(path.join(folder, "sw.js"), "no place");
  assert.throws(() => readProgramFiles(folder), /no place for the version/);
});

test("the worker keeps every module and catalog, and the server delivers each of them for good", async (t) => {
  const environment = process.env.NODE_ENV;
  process.env.NODE_ENV = "production";
  t.after(() => { if (environment === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = environment; });
  const server = await startEphemeralServer(createApp());
  t.after(() => server.close());
  const worker = await fetch(server.url(`/sw.js`));
  assert.match(worker.headers.get("content-type") ?? "", /javascript/);
  const { version, files } = programOf(await worker.text());
  const modules = readdirSync(path.join(PUBLIC, "src"), { recursive: true, encoding: "utf8" }).filter(name => name.endsWith(".js") || name.endsWith(".json")).map(name => `/v/${version}/src/${name.split(path.sep).join("/")}`);
  assert.ok(modules.length > 60);
  assert.deepEqual(modules.filter(name => !files.includes(name)), []);
  for (const file of files) {
    const answer = await fetch(server.url(file));
    assert.equal(answer.status, 200, file);
    assert.equal(answer.headers.get("cache-control"), "public, max-age=31536000, immutable", file);
    await answer.arrayBuffer();
  }
  for (const address of ["/", "/index.html", "/items", "/projects/garden"]) {
    const page = await fetch(server.url(address), { headers: { accept: "text/html" } });
    assert.equal(page.headers.get("cache-control"), "no-cache", address);
    assert.ok((await page.text()).includes(`/v/${version}/src/app.js`), address);
  }
  const old = await fetch(server.url(`/v/0123456789abcdef/src/views/graph-settle-worker.js`));
  assert.deepEqual([old.status, old.headers.get("cache-control")], [200, "no-store"], "an open page of an older version gets a file that nobody keeps");
  const missing = await fetch(server.url(`/v/${version}/src/missing.js`));
  assert.equal(missing.status, 404, "a missing file is not the page");
});

test("no module names another by a fixed address, which would leave its version", () => {
  const modules = readdirSync(path.join(PUBLIC, "src"), { recursive: true, encoding: "utf8" }).filter(name => name.endsWith(".js") && !/^sw\.js$/.test(name));
  for (const name of modules) assert.doesNotMatch(readFileSync(path.join(PUBLIC, "src", name), "utf8"), /(?:from|import|import\(|fetch\()\s*[`'"]\/(?:src|v)\//, name);
});
