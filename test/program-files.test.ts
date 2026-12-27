import assert from "node:assert/strict";
import { appendFileSync, cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test, { type TestContext } from "node:test";
import { createApp } from "../src/app.ts";
import { readProgram } from "../src/program-files.ts";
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
  const first = readProgram(folder);
  assert.deepEqual(readProgram(folder), first);
  for (const file of ["src/views/graph-physics.js", "src/i18n/de.json", "styles.css", "index.html"]) {
    const before = readProgram(folder);
    writeFileSync(path.join(folder, file), "changed", { flag: "a" });
    const after = readProgram(folder);
    assert.notEqual(after.version, before.version, file);
    assert.equal(after.page.includes(before.version) || after.worker!.includes(before.version), false, file);
  }
  for (const address of [`src="/v/${first.version}/src/app.js"`, `href="/v/${first.version}/styles.css"`, `src="/v/${first.version}/cookie-consent.js"`]) assert.ok(first.page.includes(address), address);
  assert.doesNotMatch(first.page, /(?:src|href)="\/(?:src\/|styles|cookie-consent)/);
  writeFileSync(path.join(folder, "sw.js"), "no place");
  assert.throws(() => readProgram(folder), /Run npm run build:frontend/);
  for (const file of ["sw.js", "cookie-consent.js", "src/app.js"]) rmSync(path.join(folder, file));
  const unbuilt = readProgram(folder);
  assert.equal(unbuilt.worker, null, "a fresh checkout has no generated files, and the server starts all the same");
  assert.match(unbuilt.page, /src="\/src\/app\.js/);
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
  // The sources say which modules there are. sw.ts and cookie-consent.ts are built to files next to the page.
  const expected = readdirSync(path.join(PUBLIC, "src"), { recursive: true, encoding: "utf8" })
    .filter(name => /\.(?:ts|json)$/.test(name) && !/^(?:sw|cookie-consent)\.ts$/.test(name))
    .map(name => `/v/${version}/src/${name.split(path.sep).join("/").replace(/\.ts$/, ".js")}`);
  assert.ok(expected.includes(`/v/${version}/src/app.js`));
  assert.deepEqual(expected.filter(name => !files.includes(name)), []);
  for (const file of files) {
    const answer = await fetch(server.url(file));
    assert.equal(answer.status, 200, file);
    assert.equal(answer.headers.get("cache-control"), "public, max-age=31536000, immutable", file);
    await answer.arrayBuffer();
  }
  const map = await fetch(server.url(`/v/${version}/src/app.js.map`));
  const [source] = (await map.json() as { sources: string[] }).sources;
  const typescript = await fetch(new URL(source, map.url));
  for (const answer of [map, typescript]) assert.deepEqual([answer.status, answer.headers.get("cache-control")], [200, "no-cache"], answer.url);
  assert.match(await typescript.text(), /^import |^\/\//m, "the tools of a developer find the source");
  assert.ok(!files.some(file => /\.(?:map|ts)$/.test(file)), "visitors do not load them");
  for (const address of ["/", "/index.html", "/items", "/projects/garden"]) {
    const page = await fetch(server.url(address), { headers: { accept: "text/html" } });
    assert.equal(page.headers.get("cache-control"), "no-cache", address);
    assert.ok((await page.text()).includes(`/v/${version}/src/app.js`), address);
  }
  assert.ok(files.includes(`/v/${version}/index.html`), "the page belongs to the version, so the worker cannot keep another one");
  for (const address of [`/v/0123456789abcdef/src/app.js`, `/v/${version}/src/missing.js`, `/v/${version}/../package.json`, "/v/"]) {
    const answer = await fetch(server.url(address));
    const page = (await answer.text()).includes("<title>");
    assert.ok(answer.status === 404 || page, `${address} gives no file of this version`);
    if (address.endsWith(".js")) assert.deepEqual([answer.status, answer.headers.get("cache-control")], [404, "no-store"], address);
  }
});

test("no module names another by a fixed address, which would leave its version", () => {
  const modules = readdirSync(path.join(PUBLIC, "src"), { recursive: true, encoding: "utf8" }).filter(name => name.endsWith(".js") && !/^sw\.js$/.test(name));
  for (const name of modules) assert.doesNotMatch(readFileSync(path.join(PUBLIC, "src", name), "utf8"), /(?:from|import|import\(|fetch\()\s*[`'"]\/(?:src|v)\//, name);
});

test("a build next to a running server changes no address, and in development the next visit gets it", async (t) => {
  const environment = process.env.NODE_ENV;
  t.after(() => { if (environment === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = environment; });
  for (const production of [true, false]) {
    if (production) process.env.NODE_ENV = "production"; else delete process.env.NODE_ENV;
    const publicDir = copy(t);
    const server = await startEphemeralServer(createApp({ publicDir }));
    t.after(() => server.close());
    const entry = async () => /src="(\/v\/[^"]+\/src\/app\.js)"/.exec(await (await fetch(server.url("/"))).text())![1];
    const text = async (address: string) => (await fetch(server.url(address))).text();
    const first = await entry();
    const before = await text(first);
    appendFileSync(path.join(publicDir, "src/app.js"), "\n// rebuilt\n");
    assert.equal(await text(first), before, "the address still means the same file");
    const second = await entry();
    assert.equal(second === first, production);
    assert.equal((await text(second)).endsWith("// rebuilt\n"), !production);
  }
});
