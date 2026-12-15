import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";

const root = resolve(import.meta.dirname, "..");
const displacedItem = "pm-web-github-ec206b5ea075-369.toon";

/** Read the changelog carried by the release using Git's checkout line endings. */
function taggedChangelog(tag: string): string {
  return execFileSync("git", ["cat-file", "--filters", `refs/tags/${tag}:CHANGELOG.md`], {
    cwd: root,
    encoding: "utf8",
  });
}

/** Extract a release block through the next version heading, including spacing. */
function section(markdown: string, version: string): string {
  const headings = [...markdown.matchAll(/^## (\d+\.\d+\.\d+(?:-\d+)?)(?= - |\r?$)/gmu)];
  const index = headings.findIndex((heading) => heading[1] === version);
  assert.notEqual(index, -1, `missing release ${version}`);
  return markdown.slice(headings[index]!.index, headings[index + 1]?.index);
}

for (const version of ["2026.11.15", "2026.11.29"]) {
  test(`${version} matches its release tag byte for byte`, () => {
    const current = readFileSync(resolve(root, "CHANGELOG.md"), "utf8");
    assert.equal(section(current, version), section(taggedChangelog(`v${version}`), version));
  });
}

test("2026.12.3 preserves its original block and carries the exact old #369 close once", () => {
  const current = readFileSync(resolve(root, "CHANGELOG.md"), "utf8");
  const carrier = taggedChangelog("v2026.12.03");
  const oldEntries = section(carrier, "2026.11.29").split(/\r?\n/u)
    .filter((line) => line.startsWith("- Closed: ") && line.includes(displacedItem));
  assert.equal(oldEntries.length, 1, "the release must supply the original close bullet");
  assert.ok(!taggedChangelog("v2026.11.29").includes(displacedItem));
  const destination = section(carrier, "2026.12.3");
  const newline = destination.includes("\r\n") ? "\r\n" : "\n";
  const correction = ["### Published corrections", "", oldEntries[0], "", ""].join(newline);
  assert.equal(section(current, "2026.12.3"), destination + correction);
  assert.equal(current.split(/\r?\n/u).filter((line) => line === oldEntries[0]).length, 1);
});
