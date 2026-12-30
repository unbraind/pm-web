import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFile, lstat, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

/** Run the actual coverage gate against a disposable package with genuine c8 counters. */
async function gateFixture(t: test.TestContext, measureInventory = false): Promise<{
  root: string;
  configure: (thresholds?: Record<string, number>, sources?: string[], classifications?: Record<string, unknown>) => Promise<void>;
  run: (nodeOptions?: string) => { status: number | null; output: string };
}> {
  const root = await mkdtemp(path.join(tmpdir(), "pm-web-gate-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const dir of ["src", "scripts", "test", "coverage"]) await mkdir(path.join(root, dir));
  await copyFile(new URL("../scripts/coverage-gate.ts", import.meta.url), path.join(root, "scripts", "coverage-gate.ts"));
  const inventory = "scripts/coverage-script-inventory.ts";
  await writeFile(path.join(root, inventory), `export * from ${JSON.stringify(import.meta.resolve(`../${inventory}`))};\n`);
  await symlink(path.resolve(import.meta.dirname, "..", "node_modules"), path.join(root, "node_modules"), "junction");
  await writeFile(path.join(root, "src", "value.ts"), "export const value = 42;\n");
  await writeFile(path.join(root, "test", "value.test.ts"),
    'import assert from "node:assert/strict";\nimport test from "node:test";\nimport { value } from "../src/value.ts";\ntest("value", () => assert.equal(value, 42));\n');
  return {
    root,
    /** Write the fixture's public coverage configuration. */
    configure: async (thresholds = { statements: 100, lines: 100, functions: 100, branches: 100 }, sources = ["src"], classifications = {}) => {
      await writeFile(path.join(root, "package.json"), JSON.stringify({
        type: "module", coverageGate: {
          sources, tests: ["test/*.test.ts"], thresholds, ignore: [],
          pendingScripts: { "scripts/coverage-gate.ts": "Fixture gate entry point." },
          manualScripts: { [inventory]: "Shared inventory implementation for the fixture." }, ...classifications,
        },
      }));
    },
    /** Execute the gate; it isolates its own test runner's coverage counters. */
    run: (nodeOptions) => {
      const env = { ...process.env };
      if (nodeOptions) env.NODE_OPTIONS = [env.NODE_OPTIONS, nodeOptions].filter(Boolean).join(" ");
      if (!measureInventory) delete env.NODE_V8_COVERAGE;
      delete env.NODE_TEST_CONTEXT;
      const result = spawnSync(process.execPath, ["scripts/coverage-gate.ts"], {
        cwd: root, encoding: "utf8", env, timeout: 60_000,
      });
      assert.ifError(result.error);
      return { status: result.status, output: result.stdout + result.stderr };
    },
  };
}

test("the gate measures scripts and refuses new files without a classification", async (t) => {
  const fixture = await gateFixture(t, true);
  const script = "scripts/nested/release.ts";
  const shell = "scripts/nested/new.sh";
  await mkdir(path.join(fixture.root, "scripts", "nested"));
  await writeFile(path.join(fixture.root, script), 'console.log("release fixture");\n');
  await writeFile(path.join(fixture.root, shell), "#!/bin/sh\nexit 0\n");
  const scriptTest = path.join(fixture.root, "test", "release.test.ts");
  await writeFile(scriptTest, [
    'import assert from "node:assert/strict";',
    'import { execFileSync } from "node:child_process";',
    `assert.equal(execFileSync(process.execPath, [${JSON.stringify(script)}], { encoding: "utf8", timeout: 5000 }).trim(), "release fixture");`,
  ].join("\n"));
  const classifications = { pendingScripts: {
    "scripts/coverage-gate.ts": "Fixture gate entry point.", [shell]: "Shell coverage fixture.",
  } };
  await fixture.configure(undefined, ["src", script], classifications);
  const passing = fixture.run();
  assert.equal(passing.status, 0, passing.output);
  const reports = path.join(fixture.root, "coverage");
  const lcov = await readFile(path.join(reports, "lcov.info"), "utf8");
  assert.match(lcov, /SF:scripts\/nested\/release\.ts/);
  assert.doesNotMatch(lcov, /SF:scripts\/nested\/new\.sh/);
  await fixture.configure(undefined, ["src", script]);
  const unclassified = fixture.run();
  assert.equal(unclassified.status, 1, unclassified.output);
  assert.match(unclassified.output, /Unclassified script: scripts\/nested\/new\.sh/);
  assert.deepEqual(await readdir(reports), []);
  await fixture.configure(undefined, ["src", script], classifications);
  await rm(scriptTest);
  const unloaded = fixture.run();
  assert.equal(unloaded.status, 1, unloaded.output);
  assert.match(unloaded.output, /does not meet global threshold/);
});

test("script classifications require one nonempty reason for an existing unmeasured file", async (t) => {
  const fixture = await gateFixture(t, true);
  assert.ok((await lstat(path.join(fixture.root, "scripts", "coverage-script-inventory.ts"))).isFile(),
    "the fixture must run without privileges for file symlinks");
  const entry = "scripts/coverage-gate.ts";
  for (const [file, reason, message] of [
    ["scripts/missing.ts", "Old tool", /Missing classified script/],
    [entry, " \t", /Script needs a reason/],
    [entry, true, /Script needs a reason/],
  ] as const) {
    await fixture.configure(undefined, ["src"], { pendingScripts: { [file]: reason } });
    const result = fixture.run();
    assert.equal(result.status, 1, result.output);
    assert.match(result.output, message);
  }
  await fixture.configure(undefined, ["src", entry], { manualScripts: { [entry]: "An old classification." } });
  const measured = fixture.run();
  assert.equal(measured.status, 1, measured.output);
  assert.match(measured.output, /Multiple classifications: scripts\/coverage-gate\.ts/);
  await fixture.configure(undefined, ["src"], { manualScripts: { [entry]: "A second classification." } });
  const listed = fixture.run();
  assert.equal(listed.status, 1, listed.output);
  assert.match(listed.output, /Multiple classifications: scripts\/coverage-gate\.ts/);
});

test("covered release scripts cannot hide a server coverage regression", async (t) => {
  const fixture = await gateFixture(t);
  const script = "scripts/release.ts";
  await writeFile(path.join(fixture.root, script), [
    'export function choose(left: boolean) {',
    '  if (left) return 1;',
    '  return 2;',
    '}',
    '',
  ].join("\n"));
  await writeFile(path.join(fixture.root, "test", "release.test.ts"), [
    'import assert from "node:assert/strict";',
    'import { choose } from "../scripts/release.ts";',
    'assert.equal(choose(true), 1);',
    'assert.equal(choose(false), 2);',
  ].join("\n"));
  await fixture.configure({ statements: 75, lines: 75, functions: 50, branches: 60 }, ["src", script]);
  const passing = fixture.run();
  assert.equal(passing.status, 0, passing.output);
  await writeFile(path.join(fixture.root, "src", "unloaded.ts"), "export const unused = 1;\n");
  const regressed = fixture.run();
  assert.equal(regressed.status, 1, regressed.output);
  assert.match(regressed.output, /server coverage for statements \(50%\).*75%/);
  assert.match(regressed.output, /server coverage for lines \(50%\).*75%/);
  assert.match(regressed.output, /server coverage for branches \(50%\).*60%/);
  assert.match(regressed.output, /server coverage for functions \(0%\).*50%/);
  assert.deepEqual(await readdir(path.join(fixture.root, "coverage")), []);
});

test("coverage gate publishes fresh reports, counts unloaded sources, and invalidates failed runs", async (t) => {
  const fixture = await gateFixture(t);
  await fixture.configure();
  const passing = fixture.run();
  assert.equal(passing.status, 0, passing.output);
  const summary = JSON.parse(await readFile(path.join(fixture.root, "coverage", "coverage-summary.json"), "utf8")) as {
    total: { statements: { pct: number } };
  };
  assert.equal(summary.total.statements.pct, 100);
  assert.match(await readFile(path.join(fixture.root, "coverage", "lcov.info"), "utf8"), /SF:src\/value.ts/);
  // A new module cannot disappear from the denominator just because no test imports it.
  await writeFile(path.join(fixture.root, "src", "unloaded.ts"), "export const unloaded = 17;\n");
  const failed = fixture.run();
  assert.notEqual(failed.status, 0, failed.output);
  assert.match(failed.output, /unloaded.ts/);
  assert.deepEqual(await readdir(path.join(fixture.root, "coverage")), []);
  // At zero thresholds the same untouched module is reported explicitly at zero.
  await fixture.configure({ statements: 0, lines: 0, functions: 0, branches: 0 });
  const zero = fixture.run();
  assert.equal(zero.status, 0, zero.output);
  const counters = JSON.parse(await readFile(path.join(fixture.root, "coverage", "coverage-final.json"), "utf8")) as Record<string, {
    s: Record<string, number>;
  }>;
  const untouched = Object.entries(counters).find(([file]) => file.endsWith("unloaded.ts"));
  assert.ok(untouched);
  assert.ok(Object.values(untouched[1].s).every((count) => count === 0));
});

test("statements are enforced independently and malformed configuration clears accepted evidence", async (t) => {
  const fixture = await gateFixture(t);
  await writeFile(path.join(fixture.root, "src", "unused.ts"), "export const unused = 1;\n");
  await fixture.configure({ statements: 100, lines: 0, branches: 0, functions: 0 });
  const statements = fixture.run();
  assert.notEqual(statements.status, 0);
  assert.match(statements.output, /statements/);
  await fixture.configure({ statements: 0, lines: 0, branches: 0, functions: 0 });
  assert.equal(fixture.run().status, 0);
  await fixture.configure({ statements: 0, lines: 0, branches: 0, functions: 0 }, ["absent-source"]);
  const absent = fixture.run();
  assert.notEqual(absent.status, 0);
  assert.match(absent.output, /absent-source/);
  assert.deepEqual(await readdir(path.join(fixture.root, "coverage")), []);
  await fixture.configure({ lines: 0, branches: 0, functions: 0 });
  const missingMetric = fixture.run();
  assert.notEqual(missingMetric.status, 0);
  assert.match(missingMetric.output, /thresholds.statements/);
});

test("coverage gate merges split process coverage within a constrained reporter heap", async (t) => {
  const fixture = await gateFixture(t);
  await fixture.configure();
  // Excluded runtime counters make the batch loader exceed the reporter heap.
  const ranges = Array.from({ length: 80_000 }, (_, offset) => ({
    startOffset: offset, endOffset: offset + 1, count: offset % 2,
  }));
  const noise = JSON.stringify({ result: [{
    scriptId: "1", url: "node:coverage-fixture-unmeasured",
    functions: [{ functionName: "unmeasured", isBlockCoverage: true, ranges: [
      { startOffset: 0, endOffset: ranges.length, count: 1 }, ...ranges,
    ] }],
  }] });
  const source = [
    "export function choose(left: boolean): number {",
    "  if (left) return 1;",
    "  return 2;",
    "}",
    "",
  ].join("\n");
  const imports = [
    'import assert from "node:assert/strict";',
    'import test from "node:test";',
    'import { choose } from "../src/choose.ts";',
  ];
  const left = [
    ...imports,
    'import { linkSync } from "node:fs";',
    'import { join } from "node:path";',
    'test("left branch", () => assert.equal(choose(true), 1));',
    'const counters = process.env.NODE_V8_COVERAGE;',
    'assert.ok(counters);',
    'for (let index = 0; index < 24; index++) {',
    '  linkSync(new URL("../noise.json", import.meta.url), join(counters, `noise-${index}.json`));',
    '}',
    '',
  ].join("\n");
  const right = [...imports, 'test("right branch", () => assert.equal(choose(false), 2));', ''].join("\n");
  const rightPath = path.join(fixture.root, "test", "right.test.ts");
  await writeFile(path.join(fixture.root, "src", "choose.ts"), source);
  await writeFile(path.join(fixture.root, "noise.json"), noise);
  await writeFile(path.join(fixture.root, "test", "left.test.ts"), left);
  await writeFile(rightPath, right);
  const reports = path.join(fixture.root, "coverage");
  const expected = ["coverage-final.json", "coverage-summary.json", "lcov.info"];
  const passing = fixture.run("--max-old-space-size=64");
  assert.equal(passing.status, 0, passing.output);
  assert.deepEqual((await readdir(reports)).sort(), expected);

  await rm(rightPath);
  try {
    const failing = fixture.run("--max-old-space-size=64");
    assert.equal(failing.status, 1, failing.output);
    assert.match(failing.output, /Coverage for branches .* does not meet global threshold/);
    assert.deepEqual(await readdir(reports), []);
  } finally {
    await writeFile(rightPath, right);
  }
  const restored = fixture.run("--max-old-space-size=64");
  assert.equal(restored.status, 0, restored.output);
  assert.deepEqual((await readdir(reports)).sort(), expected);
});
