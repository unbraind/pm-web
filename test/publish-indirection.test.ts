/** Behavioral provenance regressions through real shell, Git and pm fixtures. */
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import test from "node:test";
import { activateExtensionForTest, runRegisteredCommandForTest } from "@unbrained/pm-cli/sdk/testing";
import type { SourceFile } from "pm-ops/shell-scan";
import extension from "../dist/index.js";
import { auditPublishAttestation, verify } from "../scripts/verify-release-publish-attestation.ts";

/** One shell construction and its conservative acceptance verdict. */
interface IndirectionCase {
  /** Assertion label identifying the construction. */
  name: string;
  /** Shell text after a correctly attested sibling. */
  script: string;
  /** True only when every publish can be proved attested. */
  accepted: boolean;
}

const cases: readonly IndirectionCase[] = [
  { name: "unquoted command variable", script: 'PUB="npm publish"; $PUB --access public', accepted: false },
  { name: "attested unquoted command variable", script: 'PUB="npm publish"; $PUB --access public --provenance', accepted: true },
  { name: "bare scalar", script: 'NPM=npm\n$NPM publish --access public', accepted: false },
  { name: "attested bare scalar", script: 'NPM=npm\n$NPM publish --provenance', accepted: true },
  { name: "quoted assignment", script: 'NPM="npm"\n$NPM publish --access public', accepted: false },
  { name: "attested quoted assignment", script: 'NPM="npm"\n$NPM publish --provenance', accepted: true },
  { name: "quoted executable variable", script: 'PUB="npm publish"; "$PUB" --access public', accepted: false },
  { name: "quoted executable remains unproved with flag", script: 'PUB="npm publish"; "$PUB" --provenance', accepted: false },
  { name: "quoted provenance scalar", script: 'FLAG=--provenance\nnpm publish "$FLAG"', accepted: true },
  { name: "literal eval", script: 'eval "npm publish --access public"', accepted: false },
  { name: "attested literal eval", script: 'eval "npm publish --provenance"', accepted: true },
  { name: "dynamic eval", script: 'PUB="npm publish"\neval "$PUB --access public"', accepted: false },
  { name: "dynamic eval remains unproved with flag", script: 'PUB="npm publish"\neval "$PUB --provenance"', accepted: false },
  { name: "shell evaluator", script: "bash -c 'npm publish --access public'", accepted: false },
  { name: "attested shell evaluator", script: "bash -c 'npm publish --provenance'", accepted: true },
  { name: "unquoted array", script: 'PUB=(npm publish)\n${PUB[@]} --access public', accepted: false },
  { name: "unquoted array remains unproved with flag", script: 'PUB=(npm publish --provenance)\n${PUB[@]}', accepted: false },
  { name: "quoted array", script: 'PUB=(npm publish)\n"${PUB[@]}" --access public', accepted: false },
  { name: "quoted array remains unproved with flag", script: 'PUB=(npm publish --provenance)\n"${PUB[@]}"', accepted: false },
  { name: "alias", script: 'shopt -s expand_aliases\nalias ship="npm publish"\nship --access public', accepted: false },
  { name: "alias remains unproved with flag", script: 'shopt -s expand_aliases\nalias ship="npm publish --provenance"\nship', accepted: false },
  { name: "variable-routed alias", script: 'ALIAS=alias\nshopt -s expand_aliases\n$ALIAS ship="npm publish"\nship --access public', accepted: false },
  { name: "variable-routed alias remains unproved with flag", script: 'ALIAS=alias\nshopt -s expand_aliases\n$ALIAS ship="npm publish --provenance"\nship', accepted: false },
  { name: "variable-routed eval alias", script: 'E=eval\nshopt -s expand_aliases\n$E \'alias ship="npm publish"\'\nship --access public', accepted: false },
  { name: "variable-routed builtin eval", script: 'E="builtin eval"\nshopt -s expand_aliases\n$E \'alias ship="npm publish"\'\nship --access public', accepted: false },
  { name: "variable function forwarding", script: 'ship() { NPM=npm; $NPM "$@"; }; ship publish --access public', accepted: false },
  { name: "variable forwarding remains unproved with flag", script: 'ship() { NPM=npm; $NPM "$@"; }; ship publish --provenance', accepted: false },
  { name: "variable word forwarding", script: 'ship() { NPM=npm; $NPM$@; }; ship "" publish --access public', accepted: false },
  { name: "variable word forwarding with flag", script: 'ship() { NPM=npm; $NPM$@; }; ship "" publish --provenance', accepted: false },
  { name: "evaluator word used as literal tag", script: 'PUB="npm publish --tag eval"\n$PUB --provenance', accepted: true },
  { name: "literal array-looking argument", script: "npm publish --provenance --tag '[@]'", accepted: true },
  { name: "literal function", script: 'ship() { npm publish --access public; }; ship', accepted: false },
  { name: "attested literal function", script: 'ship() { npm publish --provenance; }; ship', accepted: true },
  { name: "forwarded function arguments", script: 'ship() { npm "$@"; }; ship publish --access public', accepted: false },
  { name: "forwarding remains unproved with flag", script: 'ship() { npm "$@"; }; ship publish --provenance', accepted: false },
  { name: "unknown program function", script: 'ship() { "$@"; }; ship npm publish --access public', accepted: false },
  { name: "line continuation", script: 'PUB="npm publish"\n$PUB \\\n --access public', accepted: false },
  { name: "attested line continuation", script: 'PUB="npm publish"\n$PUB \\\n --access public --provenance', accepted: true },
  { name: "partial executable substitution", script: 'n$(printf pm) publish --access public', accepted: false },
  { name: "partial executable substitution with flag", script: 'n$(printf pm) publish --provenance', accepted: false },
  { name: "unresolved publisher path", script: '${BIN}/npm publish --provenance', accepted: false },
  { name: "literal scalar publisher path", script: 'NPM=tools/npm\n$NPM publish --provenance', accepted: true },
  { name: "xargs input can disable provenance", script: 'printf "%s\\n" "publish --no-provenance" | xargs npm --provenance', accepted: false },
  { name: "variable-routed xargs input can disable provenance", script: 'NPM=npm\nprintf "%s\\n" "publish --no-provenance" | xargs $NPM --provenance', accepted: false },
  { name: "parallel input remains unproved with flag", script: 'parallel npm --provenance ::: publish', accepted: false },
  { name: "attested literal npx invocation", script: 'npx npm publish --provenance', accepted: true },
  { name: "unknown trailing flags", script: 'npm publish --provenance $FLAGS', accepted: false },
  { name: "dynamic npm exec", script: 'npm exec "$COMMAND"', accepted: false },
  { name: "unknown subcommand", script: 'npm "$SUBCOMMAND" --provenance', accepted: false },
  { name: "later binding cannot attest earlier use", script: 'npm publish $FLAG\nFLAG=--provenance', accepted: false },
  { name: "comment cannot attest", script: '# FLAG=--provenance\nnpm publish $FLAG', accepted: false },
  { name: "scoped binding cannot attest", script: 'FLAG=--provenance true\nnpm publish $FLAG', accepted: false },
  { name: "substitution binding cannot attest", script: '$(FLAG=--provenance)\nnpm publish $FLAG', accepted: false },
  { name: "disabled flag wins", script: 'PUB="npm publish"\n$PUB --provenance --no-provenance', accepted: false },
  { name: "displayed shell text", script: 'echo \'alias ship="npm publish"\'\necho "$FLAG"', accepted: true },
];

const additionalShellCases: readonly IndirectionCase[] = [
  { name: "builtin alias", script: 'builtin alias ship="npm publish"; ship', accepted: false },
  { name: "exported alias command", script: 'export ALIAS=alias\n$ALIAS ship="npm publish"; ship', accepted: false },
  { name: "alias-looking assignment", script: 'MESSAGE=\'alias ship="npm publish"\'\nprintf "%s\\n" "$MESSAGE"', accepted: true },
  { name: "function with literal tail flags", script: 'ship() { npm publish --provenance "$@"; }; ship --no-provenance', accepted: false },
  { name: "function with readonly program", script: 'ship() { readonly NPM=npm; $NPM publish --provenance; }; ship', accepted: true },
  { name: "literal environment prefix", script: "env CI=true npm publish --provenance", accepted: true },
  { name: "expanded environment prefix", script: 'env CI="$CI" npm publish --provenance', accepted: true },
  { name: "publisher via env split string", script: 'env -S "npm publish --provenance"', accepted: true },
  { name: "unknown env command", script: 'env "$PUBLISHER" publish --provenance', accepted: false },
  { name: "unresolved value of a known publish option", script: 'npm publish --provenance --tag "$TAG"', accepted: false },
  { name: "unresolved npm script name after a global option", script: 'npm --silent run "$TASK"', accepted: false },
  { name: "unknown npm ping operand", script: 'npm ping "$VALUE"', accepted: false },
  { name: "npm view with unknown package", script: 'npm view "$PACKAGE"', accepted: true },
  { name: "xargs with a fixed npm view verb", script: "xargs npm view", accepted: false },
  { name: "scalar program receiving an unresolved operand", script: 'DISPLAY=printf\n$DISPLAY "%s\\n" "$VALUE"', accepted: false },
  { name: "quoted scalar with single-word executable", script: 'NPM=npm\n"$NPM" publish --provenance', accepted: false },
  { name: "scalar executable joined with a literal suffix", script: 'ROOT=tools\n$ROOT/npm publish --provenance', accepted: false },
  { name: "executable assembled from two scalar words", script: 'FIRST=n\nLAST=pm\n$FIRST$LAST publish --provenance', accepted: false },
  { name: "array expansion after a fixed npm view verb", script: 'PACKAGES=(one two)\nnpm view "${PACKAGES[@]}"', accepted: false },
  { name: "literal eval split into arguments", script: "eval npm publish --provenance", accepted: true },
  { name: "dynamic sh command string", script: 'BODY="npm publish --provenance"\nsh -c "$BODY"', accepted: false },
  { name: "resolved non-evaluator scalar", script: 'E=printf\n$E "%s\\n" "npm publish"', accepted: true },
  { name: "readonly evaluator scalar", script: 'readonly E=eval\n$E "npm publish --provenance"', accepted: false },
  { name: "evaluator binding after a redirection", script: '>receipt E=eval\n$E "npm publish --provenance"', accepted: false },
  { name: "builtin evaluator binding after a descriptor redirection", script: '2>receipt E="builtin eval"\n$E "npm publish --provenance"', accepted: false },
  { name: "evaluator binding after a branch keyword", script: 'if true; then E=eval\n$E "npm publish --provenance"\nfi', accepted: false },
  { name: "display command binding after a redirection", script: '>receipt E=printf\n$E "%s\\n" "npm publish"', accepted: true },
  { name: "npx selects npm with an explicit package", script: "npx --package npm -- npm publish --provenance", accepted: true },
  { name: "npx runner receives an unknown verb", script: 'npx npm "$VERB" --provenance', accepted: false },
  { name: "yarn npm publish", script: "yarn npm publish --provenance", accepted: false },
  { name: "yarn run with a publish-looking script name", script: "yarn run publish", accepted: true },
  { name: "pnpm with a global flag", script: "pnpm --tag latest publish --provenance", accepted: false },
  { name: "pnpm with an unknown verb", script: 'pnpm "$VERB" --provenance', accepted: false },
  { name: "bun publish with a provenance-looking flag", script: "bun publish --provenance", accepted: false },
  { name: "bun run with a publish-looking script name", script: "bun run publish", accepted: true },
  { name: "quoted heredoc with a bare publish line is conservatively refused", script: "cat <<'TEXT'\nnpm publish\nTEXT", accepted: false },
  { name: "unquoted heredoc with a command substitution", script: "cat <<TEXT\n$(npm publish --no-provenance)\nTEXT", accepted: false },
  { name: "heredoc feeding a shell", script: "bash <<'SCRIPT'\nnpm publish --no-provenance\nSCRIPT", accepted: false },
  { name: "comment with multiple publish-looking commands", script: '# npm publish; alias ship="npm publish"', accepted: true },
  { name: "quoted semicolon and publish words", script: "printf '%s\\n' 'true; npm publish; true'", accepted: true },
  { name: "quoted provenance in a diagnostic only", script: "npm publish; printf '%s\\n' '--provenance'", accepted: false },
];

const additionalStructuredCases: ReadonlyArray<{ name: string; source: SourceFile; accepted: boolean }> = [
  {
    name: "composite action with an unattested step",
    source: { file: "action.yml", text: "runs:\n  using: composite\n  steps:\n    - shell: bash\n      run: npm publish\n" },
    accepted: false,
  },
  {
    name: "composite action displaying a publish-shaped string",
    source: { file: "action.yaml", text: "runs:\n  using: composite\n  steps:\n    - shell: bash\n      run: echo 'npm publish'\n" },
    accepted: true,
  },
  {
    name: "local reusable workflow caller",
    source: { file: ".github/workflows/caller.yml", text: "jobs:\n  release:\n    uses: ./.github/workflows/worker.yml\n" },
    accepted: true,
  },
  {
    name: "local reusable workflow body",
    source: { file: ".github/workflows/worker.yml", text: "on: workflow_call\njobs:\n  release:\n    steps:\n      - run: npm publish\n" },
    accepted: false,
  },
  {
    name: "matrix expression supplies a publish argument",
    source: { file: ".github/workflows/matrix.yml", text: "jobs:\n  release:\n    strategy:\n      matrix:\n        flag: [--provenance, --no-provenance]\n    steps:\n      - run: npm publish --provenance ${{ matrix.flag }}\n" },
    accepted: false,
  },
  {
    name: "matrix metadata displays an unattested publish",
    source: { file: ".github/workflows/matrix.yml", text: "jobs:\n  release:\n    strategy:\n      matrix:\n        label: ['npm publish']\n    steps:\n      - run: npm publish --provenance\n" },
    accepted: true,
  },
  {
    name: "disabled workflow step retains the quoted executable refusal",
    source: { file: ".github/workflows/disabled.yml", text: 'jobs:\n  release:\n    steps:\n      - if: false\n        run: |\n          NPM=npm\n          "$NPM" publish --provenance\n' },
    accepted: false,
  },
  {
    name: "manifest scripts do not share shell bindings",
    source: { file: "package.json", text: JSON.stringify({ scripts: { setup: "FLAG=--provenance", release: "npm publish $FLAG" } }) },
    accepted: false,
  },
  {
    name: "manifest with array-shaped scripts cannot hide a publish",
    source: { file: "package.json", text: JSON.stringify({ scripts: ["npm publish"] }) },
    accepted: false,
  },
  {
    name: "manifest with a non-string entry in array-shaped scripts",
    source: { file: "package.json", text: JSON.stringify({ scripts: [7] }) },
    accepted: false,
  },
  {
    name: "manifest with null scripts beside an attested sibling",
    source: { file: "package.json", text: JSON.stringify({ scripts: null }) },
    accepted: true,
  },
  {
    name: "nested workflow-shaped shell file still checks individual run bodies",
    source: { file: ".github/workflows/nested/release.yml", text: '#!/bin/sh\njobs:\n  release:\n    steps:\n      - run: npm view "${PACKAGES[@]}"\n' },
    accepted: false,
  },
  {
    name: "compose argv forwards an unresolved publish option",
    source: { file: "compose.yml", text: 'services:\n  release:\n    command: ["npm", "publish", "--provenance", "--tag", "$TAG"]\n' },
    accepted: false,
  },
  {
    name: "supplemental raw compose scan refuses a publish in a multiline scalar",
    source: { file: "compose.yml", text: "x-notes: |\n  npm publish\n" },
    accepted: false,
  },
  {
    name: "supplemental raw compose scan refuses an unresolved tag in a multiline scalar",
    source: { file: "compose.yml", text: 'x-notes: |\n  npm publish --provenance --tag "$TAG"\n' },
    accepted: false,
  },
  {
    name: "isolated compose text still refuses alias definitions",
    source: { file: "compose.yml", text: 'x-notes: |\n  alias ship="npm publish"; ship\n' },
    accepted: false,
  },
  {
    name: "isolated compose text still refuses a routed evaluator",
    source: { file: "compose.yml", text: 'x-notes: |\n  E=eval\n  $E "npm publish --provenance"\n' },
    accepted: false,
  },
  {
    name: "isolated compose text still refuses a dynamic evaluator",
    source: { file: "compose.yml", text: 'x-notes: |\n  eval "$BODY"\n' },
    accepted: false,
  },
];

test("additional fixture corpus guards existing publish verdicts", async (t) => {
  const sibling = { file: "scripts/attested.sh", text: "npm publish --provenance" };
  const scenarios = [
    ...additionalShellCases.map(({ name, script, accepted }) => ({
      name, source: { file: "scripts/release.sh", text: script }, accepted,
    })),
    ...additionalStructuredCases,
  ];
  for (const { name, source, accepted } of scenarios) {
    await t.test(name, () => {
      const { failures } = auditPublishAttestation([sibling, source]);
      assert.equal(failures.length === 0, accepted, failures.join("\n"));
      if (!accepted) assert.ok(failures.some((failure) => failure.startsWith(`${source.file}:`)));
    });
  }
});

/**
 * Initialize a real tracker and staged release source in a disposable Git tree.
 *
 * The fixture runs the built package's real status handler and contains a
 * synthetic issue. CLI environments explicitly discard inherited tracker roots.
 * A copied launcher resolves the installed dependencies but discovers only the
 * fixture's staged files; no publisher is invoked by that launcher.
 *
 * @param use - Assertions to run before the fixture is removed.
 */
async function withReleaseFixture(use: (fixture: string) => Promise<void>): Promise<void> {
  const root = resolve(import.meta.dirname, "..");
  const fixture = mkdtempSync(resolve(tmpdir(), "pm-web-publish-indirection-"));
  const env: NodeJS.ProcessEnv = { ...process.env, PM_AUTHOR: "codex-sol", PM_TELEMETRY_DISABLED: "1", PM_GLOBAL_PATH: resolve(fixture, "global") };
  env.PM_PATH = resolve(fixture, ".agents/pm");
  delete env.PM_SOURCE_PM_PATH;
  delete env.PM_SOURCE_WORKSPACE_ROOT;
  const cli = resolve(root, "node_modules/@unbrained/pm-cli/dist/cli.js");
  try {
    execFileSync("git", ["-c", "init.defaultBranch=main", "init", "-q"], { cwd: fixture });
    writeFileSync(resolve(fixture, "package.json"), JSON.stringify({ type: "module" }));
    execFileSync(process.execPath, [cli, "init", "--pm-path", resolve(fixture, ".agents/pm"), "--defaults", "--agent-guidance", "skip", "--prefix", "attest"], { cwd: fixture, env });
    const created: unknown = JSON.parse(execFileSync(process.execPath, [cli, "create", "Synthetic release evidence", "--type", "Issue", "--json"], { cwd: fixture, env, encoding: "utf8" }));
    assert.ok(created !== null && typeof created === "object" && "id" in created && typeof created.id === "string");
    const readBack = execFileSync(process.execPath, [cli, "get", created.id, "--json"], { cwd: fixture, env, encoding: "utf8" });
    assert.match(readBack, /Synthetic release evidence/u);
    const activation = await activateExtensionForTest(extension, { name: "pm-web", capabilities: ["commands", "schema"] });
    assert.deepEqual(activation.failed, []);
    const status = await runRegisteredCommandForTest(activation.commands, { command: "web status", pmRoot: resolve(fixture, ".agents/pm"), options: { port: "61999" } });
    assert.equal(status.handled, true);
    mkdirSync(resolve(fixture, ".github/workflows"), { recursive: true });
    mkdirSync(resolve(fixture, "scripts"));
    symlinkSync(resolve(root, "node_modules"), resolve(fixture, "node_modules"), "dir");
    for (const name of ["verify-release-publish-attestation.ts", "main-invocation.ts"]) {
      copyFileSync(resolve(root, "scripts", name), resolve(fixture, "scripts", name));
    }
    await use(fixture);
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
}

test("publish indirection verdicts survive an attested sibling through the real entry point", async (t) => {
  await withReleaseFixture(async (fixture) => {
    const file = ".github/workflows/release.yml";
    for (const scenario of cases) {
      await t.test(scenario.name, () => {
        const script = `npm publish --provenance\n${scenario.script}`;
        writeFileSync(resolve(fixture, file), `jobs:\n  release:\n    steps:\n      - run: |\n${script.split("\n").map((line) => `          ${line}`).join("\n")}\n`);
        execFileSync("git", ["add", file], { cwd: fixture });
        const result = verify(fixture);
        assert.equal(result.failures.length === 0, scenario.accepted, `${scenario.name}: ${result.failures.join("\n")}`);
        assert.equal(result.recognition.kind, "recognized", `${scenario.name}: the sibling must be recognized`);
        if (!scenario.accepted) assert.ok(result.failures.some((failure) => failure.startsWith(`${file}:`)), scenario.name);
        const cli = spawnSync(process.execPath, [resolve(fixture, "scripts/verify-release-publish-attestation.ts")], { cwd: fixture, encoding: "utf8" });
        assert.equal(cli.status, scenario.accepted ? 0 : 1, `${scenario.name}: ${cli.stdout}${cli.stderr}`);
        assert.doesNotMatch(cli.stderr, /ERR_MODULE_NOT_FOUND|SyntaxError/u, `${scenario.name}: failure must be behavioral`);
      });
    }
  });
});

test("aliases and forwarded function arguments really reach an unattested inert publisher", async (t) => {
  await withReleaseFixture(async (fixture) => {
    const log = resolve(fixture, "publisher-calls.txt");
    for (const name of ["alias", "forwarded function arguments", "unquoted command variable", "variable-routed alias", "variable-routed eval alias", "variable-routed builtin eval", "variable function forwarding", "variable word forwarding"]) {
      await t.test(name, () => {
        const scenario = cases.find((candidate) => candidate.name === name);
        assert.ok(scenario);
        writeFileSync(log, "");
        const shell = spawnSync("bash", ["--noprofile", "--norc", "-c", `npm() { printf '%s\\n' "$*" >> "$ATTESTATION_CALLS"; }\n${scenario.script}`], {
          cwd: fixture, env: { ...process.env, ATTESTATION_CALLS: log }, encoding: "utf8",
      });
      assert.equal(shell.status, 0, `${name}: ${shell.stderr}`);
      assert.equal(readFileSync(log, "utf8"), "publish --access public\n", `${name}: no provenance reached the publisher`);
      const result = auditPublishAttestation([{ file: "scripts/release.sh", text: `#!/bin/bash\nnpm publish --provenance\n${scenario.script}` }]);
      assert.ok(result.failures.length > 0, `${name}: an attested sibling must not mask this real path`);
      });
    }
  });
});

test("indirection is refused in manifests, inline workflows and executable scripts", () => {
  const script = 'alias ship="npm publish"; ship --access public';
  for (const source of [
    { file: "package.json", text: JSON.stringify({ scripts: { good: "npm publish --provenance", bad: script } }) },
    { file: ".github/workflows/release.yaml", text: `jobs:\n  release:\n    steps:\n      - run: npm publish --provenance\n      - run: '${script}'\n` },
    { file: "scripts/release.sh", text: `#!/bin/bash\nnpm publish --provenance\n${script}` },
  ]) {
    const result = auditPublishAttestation([source]);
    assert.ok(result.failures.some((failure) => failure.startsWith(`${source.file}:`)), source.file);
  }
  for (const source of [
    { file: ".github/workflows/release.yml", text: "jobs:\n  release:\n    steps:\n      - run: FLAG=--provenance\n      - run: npm publish $FLAG\n" },
    { file: "package.json", text: "not JSON" },
    { file: "package.json", text: JSON.stringify({ scripts: { bad: 7 } }) },
    { file: ".github/workflows/release.yml", text: "jobs: [" },
    { file: ".github/workflows/release.yml", text: "jobs:\n  release:\n    steps:\n      - run: 7\n" },
  ]) {
    const result = auditPublishAttestation([source, { file: "scripts/good.sh", text: "#!/bin/bash\nnpm publish --provenance" }]);
    assert.ok(result.failures.some((failure) => failure.startsWith(`${source.file}:`)), source.file);
  }
});


test("workflow prose and cyclic YAML references do not become executable evidence", () => {
  const result = auditPublishAttestation([{
    file: ".github/workflows/release.yml",
    text: `name: 'alias ship="npm publish"'
x-cycle: &cycle {again: *cycle}
jobs:
  release:
    steps:
      - name: display "$UNKNOWN"
        run: npm publish --provenance
`,
  }]);
  assert.deepEqual(result.failures, []);
});


test("workflow shell extraction follows only jobs steps run bodies", async (t) => {
  await withReleaseFixture(async (fixture) => {
    const file = ".github/workflows/release.yml";
    const scenarios = [
      {
        name: "env run keys are data beside an attested publish",
        metadata: `env: { run: 'alias ship="npm publish"' }`,
        jobMetadata: `    env: { run: 'alias ship="npm publish"' }`,
        stepMetadata: `        env: { run: 'alias ship="npm publish"' }`,
        body: "npm publish --provenance",
        accepted: true,
      },
      {
        name: "a real unattested publish step is refused",
        metadata: "",
        jobMetadata: "",
        stepMetadata: "",
        body: "npm publish --access public",
        accepted: false,
      },
      {
        name: "a real alias step remains unprovable",
        metadata: "",
        jobMetadata: "",
        stepMetadata: "",
        body: `alias ship="npm publish"; ship --access public`,
        accepted: false,
      },
      {
        name: "workflow and job defaults run mappings are ignored",
        metadata: "defaults: { run: { shell: bash, working-directory: . } }",
        jobMetadata: "    defaults: { run: { shell: bash, working-directory: . } }",
        stepMetadata: "",
        body: "npm publish --provenance",
        accepted: true,
      },
    ];
    for (const scenario of scenarios) {
      await t.test(scenario.name, () => {
        const workflow = `${scenario.metadata}
jobs:
  release:
${scenario.jobMetadata}
    steps:
      - uses: actions/checkout@v7
      - run: npm publish --provenance
      - run: '${scenario.body}'
${scenario.stepMetadata}
`;
        writeFileSync(resolve(fixture, file), workflow);
        execFileSync("git", ["add", file], { cwd: fixture });
        const result = verify(fixture);
        assert.equal(result.recognition.kind, "recognized");
        assert.equal(result.failures.length === 0, scenario.accepted, result.failures.join("\n"));
        const cli = spawnSync(process.execPath, [resolve(fixture, "scripts/verify-release-publish-attestation.ts")], { cwd: fixture, encoding: "utf8" });
        assert.equal(cli.status, scenario.accepted ? 0 : 1, `${cli.stdout}${cli.stderr}`);
        assert.doesNotMatch(cli.stderr, /ERR_MODULE_NOT_FOUND|SyntaxError/u);
      });
    }
  });
});
