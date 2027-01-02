import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import type { ExtensionManifest } from "@unbrained/pm-cli/sdk";

/**
 * Shape of the fields this suite asserts on. Only the dependency maps matter
 * here; the rest of the manifest is deliberately not modelled so an unrelated
 * field addition cannot fail this suite.
 */
interface DependencyManifest {
  readonly scripts?: Readonly<Record<string, string>>;
  readonly dependencies?: Readonly<Record<string, string>>;
  readonly devDependencies?: Readonly<Record<string, string>>;
  readonly peerDependencies?: Readonly<Record<string, string>>;
  readonly optionalDependencies?: Readonly<Record<string, string>>;
}

/** The published manifest, read from disk rather than imported so the assertions run against the same bytes npm publishes. */
const manifest = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url), "utf8"),
) as DependencyManifest;

/** The extension manifest loaded by a pm host. */
const extensionManifest = JSON.parse(
  readFileSync(new URL("../manifest.json", import.meta.url), "utf8"),
) as ExtensionManifest;

/** The host CLI package whose placement in the manifest this suite governs. */
const HOST_CLI = "@unbrained/pm-cli";

/**
 * An exact version: digits and dots only, with no range operator, so npm
 * resolves one version rather than "whatever is newest and still matching".
 */
const EXACT_VERSION = /^\d+\.\d+\.\d+$/;

test("each package is declared in exactly one dependency section", () => {
  const owners = new Map<string, string>();
  for (const section of ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"] as const) {
    for (const name of Object.keys(manifest[section] ?? {})) {
      assert.equal(owners.get(name), undefined, `${name} is declared in both ${owners.get(name)} and ${section}`);
      owners.set(name, section);
    }
  }
});

/**
 * This package is dual-mode, and that is what decides the CLI's placement.
 *
 * It is a pm extension — it ships a manifest, calls `defineExtension`, and the
 * host can load it — but it is ALSO a standalone server: `npm start` runs
 * `node dist/server.js`, and the Docker image installs its runtime layer with
 * `npm ci --omit=dev`. In that mode no host CLI is present to satisfy a peer
 * range, and `dist/services/pm-runner.js` both imports the SDK and executes the
 * packaged `node_modules/@unbrained/pm-cli/dist/cli.js` directly.
 *
 * So the CLI is a genuine runtime dependency here, unlike the extension-only
 * siblings (pm-beads, pm-brief, pm-slack-standup) where declaring it as a
 * dependency let npm resolve a second nested copy alongside the host's. Moving
 * it to devDependencies in this package would omit it from the production image
 * and the server would fail to start on its first SDK import.
 *
 * It must not ALSO be a peer: two separately satisfiable ranges are exactly what
 * lets npm install one copy at the tree root and a different one underneath.
 */
test("the host CLI is a runtime dependency because the server runs standalone, and is never also a peer", () => {
  assert.ok(
    manifest.dependencies?.[HOST_CLI],
    `${HOST_CLI} must stay in dependencies: the Docker runtime installs with --omit=dev and dist/server.js resolves the SDK at startup`,
  );
  assert.equal(
    manifest.peerDependencies?.[HOST_CLI],
    undefined,
    `${HOST_CLI} must not be a peer as well as a dependency: two separately satisfiable ranges let npm resolve one copy at the tree root and a different one nested under this package`,
  );
  assert.match(
    String(manifest.scripts?.start),
    /dist\/server\.js/,
    "the standalone server entry point is the reason the CLI is a runtime dependency; if this changes, revisit the placement above",
  );
});

/**
 * The pinned version is what both CI and the production image install, so it
 * decides the verdict the gates report and the code the server actually runs.
 *
 * A caret range is not a pin: it admits any later release, and three
 * consecutive CLI releases disagreed about whether the same bytes on disk are
 * fatal, a warning, or invisible. Pinning exactly keeps the gate reproducible
 * and the deployed runtime predictable.
 *
 * The assertion is on the shape rather than today's literal version: hardcoding
 * the number would turn every Dependabot bump into a test failure needing a
 * second, lockstep edit, without buying any safety.
 */
test("the host CLI is pinned to an exact version rather than a range", () => {
  const declared = manifest.dependencies?.[HOST_CLI];
  assert.ok(declared, `${HOST_CLI} must be declared for the server to resolve the SDK`);
  assert.match(
    declared,
    EXACT_VERSION,
    `${HOST_CLI} must be pinned exactly, not declared as the range "${declared}": both the gate verdict and the deployed server depend on which CLI version resolves`,
  );
});

test("the standalone runtime SDK meets the separately certified extension host floor", () => {
  const runtimeVersion = manifest.dependencies?.[HOST_CLI];
  assert.ok(runtimeVersion, `${HOST_CLI} must be declared for the standalone server`);
  const floor = extensionManifest.pm_min_version;
  assert.ok(floor, "manifest.json must declare the minimum extension host exercised by packed acceptance");
  assert.match(floor, EXACT_VERSION, "the certified extension host floor must be an exact version");
  assert.match(runtimeVersion, EXACT_VERSION);
  // 2026.11.23 is the first version in which a command that PmClient.run starts can
  // read the tracker. Packed acceptance exercises it as the minimum host.
  // Lowering both pins together must not silently erase that certified baseline.
  const apiMinimum = [2026, 11, 23];
  const floorParts = floor.split(".").map(Number);
  const minimumDifference = floorParts.map((part, index) => part - apiMinimum[index]!)
    .find((part) => part !== 0) ?? 0;
  assert.ok(minimumDifference >= 0, "the extension host floor cannot precede the certified SDK API minimum 2026.11.23");
  const difference = runtimeVersion.split(".").map(Number)
    .map((part, index) => part - floorParts[index]!)
    .find((part) => part !== 0) ?? 0;
  assert.ok(
    difference >= 0,
    "the standalone SDK cannot be older than the minimum supported extension host; packed acceptance must exercise both versions",
  );
});

test("the release gate exercises the packed npm and Bun launchers", () => {
  assert.match(
    String(manifest.scripts?.["accept:packed"]),
    /scripts\/accept-packed\.ts/u,
    "accept:packed must execute the real packed-install acceptance script",
  );
  assert.match(
    String(manifest.scripts?.["release:check"]),
    /npm run accept:packed/u,
    "release:check must not publish without packed npm and Bun launcher acceptance",
  );
});
