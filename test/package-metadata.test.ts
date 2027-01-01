/** Regression coverage for the npm package links shipped in package.json. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import extension from "../src/index.ts";

const packageJson = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url), "utf8"),
) as Record<string, unknown>;

test("npm homepage points to the package catalog", () => {
  assert.equal(packageJson.homepage, "https://pm-cli.unbrained.dev/packages/pm-web");
});

test("npm author links to the maintainer about page", () => {
  assert.deepEqual(packageJson.author, {
    name: "unbrained",
    url: "https://unbrained.dev/about",
  });
});

test("npm repository points to the package repository", () => {
  assert.deepEqual(packageJson.repository, {
    "type": "git",
    "url": "git+https://github.com/unbraind/pm-web.git"
  });
});

test("npm bugs points to the package issue tracker", () => {
  assert.deepEqual(packageJson.bugs, {
    "url": "https://github.com/unbraind/pm-web/issues"
  });
});

test("the manifest and the extension have the version of the package", () => {
  const manifest = JSON.parse(readFileSync(new URL("../manifest.json", import.meta.url), "utf8")) as { version: string };
  assert.deepEqual([manifest.version, extension.version], [packageJson.version, packageJson.version]);
});
