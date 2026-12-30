import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

const root = resolve(import.meta.dirname, "..");
const pkg: { coverageGate: { sources: string[] } } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));

/** Create a disposable package and run the actual measured launchers. */
function releaseFixture(t: test.TestContext, manifest: Record<string, unknown> = {}) {
  const cwd = mkdtempSync(join(tmpdir(), "pm-web-release-script-"));
  t.after(() => rmSync(cwd, { force: true, recursive: true }));
  writeFileSync(join(cwd, "package.json"), JSON.stringify({ type: "module", ...manifest }));
  /** Launch a release script and check its exit status. */
  const run = (script: string, status = 0) => {
    assert.ok(pkg.coverageGate.sources.includes(script), `${script} must be measured`);
    const result = spawnSync(process.execPath, [join(root, script)], { cwd, encoding: "utf8", timeout: 15_000 });
    assert.ifError(result.error);
    assert.equal(result.status, status, result.stdout + result.stderr);
    return result.stdout + result.stderr;
  };
  return { cwd, run };
}

test("the canvas bundler emits loadable palette JavaScript and rejects missing input", (t) => {
  const script = "scripts/build-canvas.ts";
  const { cwd, run } = releaseFixture(t);
  const source = join(cwd, "public", "src");
  mkdirSync(source, { recursive: true });
  writeFileSync(join(source, "brand.ts"), 'import { stamp } from "./tokens.ts"; export const palette = { stamp };');
  writeFileSync(join(source, "tokens.ts"), 'export const stamp = "#123456";');

  run(script);
  const output = join(source, "brand.js");
  const loaded = spawnSync(process.execPath, ["--input-type=module", "-e",
    'import { palette } from "./public/src/brand.js"; console.log(palette.stamp);'],
  { cwd, encoding: "utf8", timeout: 5_000 });
  assert.ifError(loaded.error);
  assert.equal(loaded.status, 0, loaded.stderr);
  assert.equal(loaded.stdout.trim(), "#123456");
  assert.ok(existsSync(`${output}.map`));

  rmSync(output);
  rmSync(join(source, "tokens.ts"));
  assert.match(run(script, 1), /Could not resolve "\.\/tokens\.ts"/);
  assert.equal(existsSync(output), false);
});

test("the lint launcher accepts clean TypeScript and refuses a debugger statement", (t) => {
  const { cwd, run } = releaseFixture(t);
  const input = join(cwd, "sample.ts");
  writeFileSync(input, "export const value = 42;\n");
  run("scripts/lint.ts");
  writeFileSync(input, "debugger;\n");
  assert.match(run("scripts/lint.ts", 1), /sample\.ts[\s\S]*no-debugger/);
});

test("the duplication launcher refuses a clone and requires an explicit policy", (t) => {
  const { cwd, run } = releaseFixture(t, { duplicationGate: { threshold: 0, minTokens: 25 } });
  const input = [
    "export function numbers(seed: number) {",
    "  const next = seed + 9;",
    "  const product = next * 3;",
    "  const quotient = product / 4;",
    "  const rounded = Math.round(quotient);",
    "  return rounded - 2;",
    "}",
  ].join("\n");
  writeFileSync(join(cwd, "first.ts"), input);
  assert.match(run("scripts/duplication-gate.ts"), /0% duplicated/);
  writeFileSync(join(cwd, "second.ts"), input);
  assert.match(run("scripts/duplication-gate.ts", 1), /duplication.*exceeds|clone/i);
  writeFileSync(join(cwd, "package.json"), '{"type":"module"}');
  assert.match(run("scripts/duplication-gate.ts", 1), /no `duplicationGate` block/);
});
