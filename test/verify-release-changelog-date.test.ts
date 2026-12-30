/** Consumer contract for the shared verifier and the pm-web release hooks. */
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import {
  DATE_FLAG,
  VERSION_INPUTS,
  auditHeadings,
  auditInvocations,
  generateHeading,
  invocationsIn,
  report,
  resolveGenerator,
  stripComment,
  verify,
} from "pm-ops/release-changelog-date";
import { bashArrays, expandArrays, joinContinuations } from "pm-ops/shell-scan";

const root = resolve(import.meta.dirname, "..");
const launcher = "scripts/verify-release-changelog-date.ts";
const workflows = [".github/workflows/ci.yml", ".github/workflows/ci-deep.yml"];

const FLAGGED = `pm-changelog --pm-root .agents/pm --release-version-from-package ${DATE_FLAG}`;

/** Wrap shell text in the manifest format consumed by the shared auditor. */
function manifest(command: string): { file: string; text: string } {
  return { file: "package.json", text: JSON.stringify({ scripts: { changelog: command } }) };
}

/** Wrap shell text in a workflow step, using Bash for its array syntax. */
function workflowRun(command: string): { file: string; text: string } {
  return {
    file: ".github/workflows/release.yml",
    text: ["jobs:", "  release:", "    steps:", "      - shell: bash", "        run: |",
      ...command.split("\n").map((line) => `          ${line}`)].join("\n"),
  };
}

test("every version-input spelling is recognised, because pm-changelog accepts all three", () => {
  for (const input of VERSION_INPUTS) {
    const found = invocationsIn(manifest(`pm-changelog ${input} v2026.1.2`));
    assert.equal(found.length, 1, `${input} must be recognised as a version input`);
  }
});

test("an invocation naming the pending tag is caught, not skipped", () => {
  // The regression Greptile found: the scan matched only the package-derived
  // spelling, so a workflow passing --version "$RELEASE_TAG" was invisible and
  // its missing flag went unreported.
  const result = auditInvocations([workflowRun('pm-changelog --pm-root .agents/pm --all-release-tags --version "$RELEASE_TAG" --mode replace')]);
  assert.equal(result.failures.length, 1);
  assert.match(result.failures[0], /Unresolved --version operand/);
});

test("one line holding two invocations is judged per invocation, spaced or not", () => {
  const unflagged = "pm-changelog --pm-root . --release-version-from-package";
  for (const separator of [" && ", "&&", " || ", "||", "; ", ";"]) {
    const result = auditInvocations([manifest(`${FLAGGED}${separator}${unflagged}`)]);
    assert.equal(
      result.failures.length,
      1,
      `the unflagged half must be reported across ${JSON.stringify(separator)}`,
    );
  }
});

test("an unspaced pipe is treated as part of an argument, not as a separator", () => {
  // Splitting there would separate a version input from its own flag and
  // report a defect that is not present.
  const piped = `pm-changelog --release-version-from-package ${DATE_FLAG} --tag-pattern "^v(2026|2027)"`;
  assert.deepEqual(auditInvocations([manifest(piped)]).failures, []);
});

test("a mention of the flag on a non-invoking line cannot cover for an unflagged invocation", () => {
  const result = auditInvocations([manifest(`pm-changelog --release-version-from-package\necho "the date comes from ${DATE_FLAG}"`)]);
  assert.equal(result.failures.length, 1);
});

test("a mention inside a comment is not an invocation", () => {
  const result = auditInvocations([
    workflowRun("# pm-changelog --release-version-from-package explains the flag"),
    manifest(FLAGGED),
  ]);
  assert.deepEqual(result.failures, []);
  assert.equal(result.notes.length, 1, "the comment-only file must not be reported as verified");
});

test("finding no invocation anywhere is a failure, not a silent pass", () => {
  const result = auditInvocations([{ file: "package.json", text: "{}" }]);
  assert.equal(result.failures.length, 1);
  assert.match(result.failures[0], /looking in the wrong place/);
});

test("the generator is resolved from node_modules, then dist, then the registry", () => {
  const root = mkdtempSync(join(tmpdir(), "verify-generator-"));
  try {
    // Nothing to find: fall back to the registry rather than silently doing
    // nothing, so the failure names a missing generator.
    assert.deepEqual(resolveGenerator(root), { bin: "npx", lead: ["pm-changelog"] });

    // pm-changelog's own repository builds the generator it verifies with, so
    // the built entry point is used when there is no installed dependency.
    mkdirSync(join(root, "dist"), { recursive: true });
    writeFileSync(join(root, "dist/cli.js"), "");
    writeFileSync(join(root, "package.json"), '{"name":"@unbrained/pm-web"}');
    assert.deepEqual(resolveGenerator(root), { bin: "npx", lead: ["pm-changelog"] },
      "pm-web must not run its unrelated build output as pm-changelog");
    writeFileSync(join(root, "package.json"), '{"name":"pm-changelog"}');
    assert.deepEqual(resolveGenerator(root), { bin: process.execPath, lead: [join(root, "dist/cli.js")] });

    // An installed dependency wins over the pm-changelog checkout's own build.
    mkdirSync(join(root, "node_modules/.bin"), { recursive: true });
    writeFileSync(join(root, "node_modules/.bin/pm-changelog"), "");
    assert.deepEqual(resolveGenerator(root), { bin: join(root, "node_modules/.bin/pm-changelog"), lead: [] });
    writeFileSync(join(root, "package.json"), '{"name":"@unbrained/pm-web"}');
    assert.deepEqual(resolveGenerator(root), { bin: join(root, "node_modules/.bin/pm-changelog"), lead: [] });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a shell segment that runs something else is not judged as a generator invocation", () => {
  // The release workflow pipes the generator's output through awk and sed; only
  // the segment that runs the generator carries the contract this gate audits.
  const text = `pm-changelog --release-version-from-package ${DATE_FLAG} --stdout | awk '/^## /' | sed -n '1p'`;
  assert.deepEqual(auditInvocations([workflowRun(text)]).failures, []);
  assert.equal(auditInvocations([workflowRun(text)]).notes.length, 1);
});

test("the behavioural half passes only when the flag changes the heading", () => {
  const good = auditHeadings("2026.1.2", "2026-08-27", (flagged) =>
    ({ ok: true, text: flagged ? "## 2026.1.2 - 2026-01-02" : "## 2026.1.2 - 2026-08-27" }));
  assert.deepEqual(good.failures, []);
  assert.equal(good.notes.length, 2);
});

test("a control that fails is a failure, not a note", () => {
  // Previously `|| true` swallowed this and the script exited 0 having never
  // made the comparison that gives it meaning.
  const result = auditHeadings("2026.1.2", "2026-08-27", (flagged) =>
    flagged ? { ok: true, text: "## 2026.1.2 - 2026-01-02" } : { ok: false, text: "the run failed: exit 2" });
  assert.equal(result.failures.length, 1);
  assert.match(result.failures[0], /so the comparison proves nothing/);
});

test("a control identical to the flagged run fails, because then the flag discriminates nothing", () => {
  const result = auditHeadings("2026.1.2", "2026-08-27", () => ({ ok: true, text: "## 2026.1.2 - 2026-01-02" }));
  assert.equal(result.failures.length, 1);
  assert.match(result.failures[0], /the flag is changing nothing/);
});

test("a control derived some other way still passes, because the contract is that the flag changes the heading", () => {
  // Deliberately NOT today's date. Asserting the control equals today would pin
  // the generator's current default -- a compatible dependency update that
  // changed it would fail this gate with no defect -- and today's date is
  // sampled once for two subprocess runs, so a run crossing UTC midnight would
  // fail for no defect either.
  const result = auditHeadings("2026.1.2", "2026-08-27", (flagged) =>
    ({ ok: true, text: flagged ? "## 2026.1.2 - 2026-01-02" : "## 2026.1.2 - 2030-12-31" }));
  assert.deepEqual(result.failures, []);
  assert.match(result.notes[1], /derived some other way/);
});

test("a flagged run that fails, or that derives the wrong date, both fail", () => {
  const failed = auditHeadings("2026.1.2", "2026-08-27", (flagged) =>
    flagged ? { ok: false, text: "the run failed: exit 1" } : { ok: true, text: "## 2026.1.2 - 2026-08-27" });
  assert.equal(failed.failures.length, 1);

  const wrong = auditHeadings("2026.1.2", "2026-08-27", (flagged) =>
    ({ ok: true, text: flagged ? "## 2026.1.2 - 2020-01-02" : "## 2026.1.2 - 2026-08-27" }));
  assert.equal(wrong.failures.length, 1);
  assert.match(wrong.failures[0], /expected '## 2026\.1\.2 - 2026-01-02'/);
});

test("verify runs both halves against this checkout and reports through the process streams", () => {
  const pkg: { coverageGate: { sources: string[] } } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  assert.ok(pkg.coverageGate.sources.includes(launcher), "the release changelog launcher must be measured");
  const result = spawnSync(process.execPath, [join(root, launcher)], {
    cwd: tmpdir(), encoding: "utf8", timeout: 120_000,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /each carrying a release date policy/);
  assert.match(result.stdout, /the flag changes the heading/);
  const previous = process.exitCode;
  report({ failures: ["a failure"], notes: [] });
  assert.equal(process.exitCode, 1);
  process.exitCode = previous;
});

test("a generator that cannot run is reported as a failed run, not as a missing heading", () => {
  const failed = generateHeading(process.execPath, ["-e", "process.exit(2)"], import.meta.dirname);
  assert.equal(failed.ok, false);
  assert.match(failed.text, /^the run failed: /);

  const silent = generateHeading(process.execPath, ["-e", "console.log('no heading here')"], import.meta.dirname);
  assert.equal(silent.ok, false);
  assert.match(silent.text, /produced no '## ' heading/);

  const good = generateHeading(process.execPath, ["-e", "console.log('## 1.2.3 - 2026-01-02')"], import.meta.dirname);
  assert.deepEqual(good, { ok: true, text: "## 1.2.3 - 2026-01-02" });
});

test("importing the launcher through a different entry script does not run the gate", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "verify-import-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const entry = join(dir, "entry.mjs");
  writeFileSync(entry, `import ${JSON.stringify(import.meta.resolve(`../${launcher}`))};
`);
  const result = spawnSync(process.execPath, [entry], { cwd: dir, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
});

test("the release gate launches the shared verifier through the package script", () => {
  const pkg: { scripts: Record<string, string> } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  assert.equal(pkg.scripts["verify:release-changelog-date"], `node ${launcher}`);
  assert.ok(pkg.scripts["release:check"].split(" && ").includes("npm run verify:release-changelog-date"));
  assert.deepEqual(resolveGenerator(root), { bin: join(root, "node_modules/.bin/pm-changelog"), lead: [] });
  assert.ok(readFileSync(join(root, launcher), "utf8").includes('import { main } from "pm-ops/release-changelog-date"'));
});

test("quick and deep release gates can reach the audited changelog check", () => {
  const sources = ["package.json", ...workflows].map((file) => ({ file, text: readFileSync(join(root, file), "utf8") }));
  assert.deepEqual(auditInvocations(sources).failures, []);
  for (const [file, managers] of [[workflows[0], ["npm"]], [workflows[1], ["npm", "bun"]]] as const) {
    const workflow = readFileSync(join(root, file), "utf8");
    for (const manager of managers) {
      assert.ok(workflow.includes(`env HOME="$gate_home" GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 ${manager} run release:check`),
        `${file} must run the ${manager} gate with an isolated Git identity`);
    }
  }
});

test("the launcher accepts pm-web's re-prepared Daily Release hooks", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "verify-release-hooks-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const pkg: { version: string; scripts: Record<string, string> } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const headingDay = "2026-12-16";
  // The pinned Daily Release caller rewrites these configured hooks.
  for (const hook of ["changelog:full", "changelog:check", "release:notes"]) {
    assert.ok(pkg.scripts[hook].includes(DATE_FLAG), hook);
    pkg.scripts[hook] = pkg.scripts[hook].replace(DATE_FLAG, `--date-fallback ${headingDay}`);
  }
  writeFileSync(join(dir, "package.json"), JSON.stringify(pkg));
  mkdirSync(join(dir, ".github/workflows"), { recursive: true });
  for (const file of workflows) copyFileSync(join(root, file), join(dir, file));
  mkdirSync(join(dir, "scripts"));
  for (const file of [launcher, "scripts/main-invocation.ts"]) copyFileSync(join(root, file), join(dir, file));
  symlinkSync(join(root, "node_modules"), join(dir, "node_modules"), "dir");
  execFileSync("git", ["init", "--quiet", dir]);
  execFileSync("git", ["-C", dir, "add", "package.json", ...workflows]);

  const env = { ...process.env, PM_TELEMETRY_DISABLED: "1", PM_SENTRY_DISABLED: "1" };
  const pm = ["--no-install", "pm", "--pm-path", ".agents/pm"];
  // Seed the real tracker so the pinned generator can produce untagged headings.
  execFileSync("npx", [...pm, "init", "--defaults", "--prefix", "demo", "--agent-guidance", "skip",
    "--no-merge-fence"], { cwd: dir, env });
  execFileSync("npx", [...pm, "create", "--title", "Synthetic release fixture", "--type", "Task",
    "--status", "closed", "--close-reason", "Synthetic fixture evidence."], { cwd: dir, env });

  const options = { cwd: tmpdir(), encoding: "utf8" as const, env };
  const result = spawnSync(process.execPath, [join(dir, launcher)], options);
  assert.equal(result.status, 0, result.stderr);

  pkg.scripts["changelog:check"] = pkg.scripts["changelog:check"].replace(`--date-fallback ${headingDay}`, "--date-fallback");
  writeFileSync(join(dir, "package.json"), JSON.stringify(pkg));
  const invalid = spawnSync(process.execPath, [join(dir, launcher)], options);
  assert.equal(invalid.status, 1, invalid.stdout);
  assert.match(invalid.stderr, /every --date-fallback must pin an explicit YYYY-MM-DD day/);
  assert.match(result.stdout, /package\.json: .*each carrying a release date policy/);
  assert.match(result.stdout, /with the flag the heading is version-derived/);
});

test("an unquoted trailing comment cannot supply the flag the command is missing", () => {
  // A substring check cannot tell a comment from an argument, so a comment
  // mentioning the flag satisfies the very check it complains about.
  const commented = `pm-changelog --release-version-from-package --stdout  # ${DATE_FLAG} belongs here`;
  const result = auditInvocations([manifest(commented)]);
  assert.equal(result.failures.length, 1, "the comment must not stand in for the flag");

  // A `#` inside quotes is an argument: these invocations pass URLs with one.
  const quoted = `pm-changelog --release-version-from-package ${DATE_FLAG} --item-url-base "https://example.test/#anchor"`;
  assert.deepEqual(auditInvocations([manifest(quoted)]).failures, []);

  assert.equal(stripComment('cmd --flag "a # b" # trailing'), 'cmd --flag "a # b" ');
  assert.equal(stripComment("cmd --flag 'a # b'"), "cmd --flag 'a # b'");
  assert.equal(stripComment("cmd --flag\\# not-a-comment"), "cmd --flag\\# not-a-comment");
  assert.equal(stripComment("#leading"), "");
});

test("array expansion preserves each invocation's policy and the workflow audit refuses a raw array", () => {
  const declaration = [
    "common=(",
    "  --pm-root .agents/pm",
    '  --version "$RELEASE_TAG"',
    `  ${DATE_FLAG}`,
    ")",
  ].join("\n");
  const calls = [
    './node_modules/.bin/pm-changelog "${common[@]}" --mode replace',
    './node_modules/.bin/pm-changelog "${common[@]}" --stdout',
  ];
  const arrays = bashArrays(declaration);
  const expanded = calls.map((call) => expandArrays(call, arrays)).join("\n").replaceAll("$RELEASE_TAG", "v2026.1.2");
  const result = auditInvocations([workflowRun(expanded)]);
  assert.deepEqual(result.failures, []);
  assert.equal(invocationsIn(workflowRun(expanded)).length, calls.length);
  assert.equal(auditInvocations([workflowRun(expanded.replace(DATE_FLAG, ""))]).failures.length, 1);

  const raw = auditInvocations([workflowRun([declaration, ...calls].join("\n"))]);
  assert.equal(raw.failures.length, 1);
  assert.match(raw.failures[0], /release_hook_unsupported_construct: shell array assignment/);
});

test("a backslash continuation is one logical command, not fragments", () => {
  const text = `pm-changelog \\\n  --release-version-from-package \\\n  ${DATE_FLAG}`;
  assert.equal(joinContinuations(text).split("\n").length, 1);
  assert.deepEqual(auditInvocations([manifest(text)]).failures, []);
});

for (const [runtime, command] of [
  ["Node", 'node "$CHANGELOG_CLI" --release-version-from-package'],
  ["Bun", 'bun "$(pick-cli)" --until-release-tag'],
]) {
  test(`the shared auditor refuses an opaque ${runtime} entry beside a valid hook`, () => {
    const result = auditInvocations([{ file: "package.json", text: JSON.stringify({ scripts: {
      changelog: FLAGGED,
      opaque: command,
    } }) }]);
    assert.equal(result.failures.length, 1, JSON.stringify(result));
    assert.match(result.failures[0], /opaque|literal path/i);
  });
}

test("literal Node and Bun generator entries retain their own date policy", () => {
  for (const command of [
    `node ./node_modules/pm-changelog/dist/cli.js --release-version-from-package ${DATE_FLAG}`,
    'bun ./node_modules/pm-changelog/dist/cli.js --release-version-from-package --date-fallback 2026-12-16',
  ]) {
    const result = auditInvocations([manifest(command)]);
    assert.deepEqual(result.failures, []);
    assert.equal(result.notes.length, 1);
  }
});

test("inherited generator bindings diagnose the actual variable expansion", () => {
  for (const [entry, reason] of [
    ['"$GEN"', /generator binding through variable assignment GEN/i],
    ['"$GEN_SUFFIX"', /opaque|literal path/i],
  ] as const) {
    const result = auditInvocations([{ file: "package.json", text: JSON.stringify({ scripts: {
      "changelog:full": "GEN=entrypoint npm run writer",
      writer: `node ${entry} --release-version-from-package`,
    } }) }]);
    assert.ok(result.failures.length > 0, JSON.stringify(result));
    assert.ok(result.failures.every((failure) => reason.test(failure)), JSON.stringify(result));
  }
});

test("a control that changes only the release suffix fails the exact heading check", () => {
  const result = auditHeadings("2026.1.2-2", "2026-12-15", (flagged) =>
    ({ ok: true, text: `## 2026.1.2-2${flagged ? "" : "-3"} - 2026-01-02` }));
  assert.equal(result.failures.length, 1);
  assert.match(result.failures[0], /expected a heading for 2026\.1\.2-2 in a recognised form/);
});

test("daily tags and a UTC rollover trigger a fresh base and follow-up probe", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "verify-utc-rollover-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "package.json"), JSON.stringify({ scripts: { changelog: FLAGGED } }));
  execFileSync("git", ["init", "--quiet", dir]);
  execFileSync("git", ["-C", dir, "add", "package.json"]);
  execFileSync("git", [
    "-C", dir, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.test",
    "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", "commit", "--quiet", "-m", "Seed daily tags",
  ]);
  for (const day of [2, 3, 4]) execFileSync("git", ["-C", dir, "tag", `v2026.01.0${day}`]);

  mkdirSync(join(dir, "node_modules/.bin"), { recursive: true });
  writeFileSync(join(dir, "node_modules/.bin/pm-changelog"), [
    "#!/usr/bin/env node",
    'const version = process.argv[process.argv.indexOf("--release-version") + 1];',
    'const [year, month, day] = version.split("-")[0].split(".");',
    'const date = process.argv.includes("--date-from-version")',
    '  ? year + "-" + month.padStart(2, "0") + "-" + day.padStart(2, "0")',
    '  : "2026-01-06";',
    'console.log("## " + version + " - " + date);',
  ].join("\n"), { mode: 0o755 });

  const result = verify(dir, "2026-01-05", () => "2026-01-06");
  assert.deepEqual(result.failures, []);
  assert.ok(result.notes.some((note) => note.includes("UTC reached probe day 2026-01-06")));
  assert.ok(result.notes.some((note) => note.includes("2026.1.5 and 2026.1.5-2")));
});
