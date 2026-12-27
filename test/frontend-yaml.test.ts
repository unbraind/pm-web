import assert from "node:assert/strict";
import test from "node:test";
import { parse } from "yaml";
import { parseYamlItems } from "../public/src/yaml.ts";
import { yamlItems } from "../src/export-yaml.ts";

const texts = ["[draft]", "{a: b}", "true", "no", "null", "~", "123", "0x1F", "1e3", "2026-12-27", "- item", "? key", "*alias", "&anchor", "!tag", "| block", "> fold", "%YAML", "@at", "`tick`",
  "a: b", "a #b", "#b", "'single'", '"double"', "back\\slash", " padded ", "", "two\nlines\n", "tab\there", "emoji 🎉 ü", "\u2028", "---", "..."];

test("exported items come back from the import and from any YAML reader exactly as they were", () => {
  const items = [
    { id: "pm-1", description: texts.join("\n"), tags: texts, priority: 0, ready: true, comments: [{ text: "[x]: y", deep: [[], {}, [["z"]]] }] },
    ...texts.map((title, index) => ({ id: `pm-${index}`, title })),
  ];
  const text = `# pm-web export\n${yamlItems(items)}`;
  assert.deepEqual(parseYamlItems(text), items);
  assert.deepEqual(parse(text), { items });
  assert.deepEqual(parseYamlItems(yamlItems([{ id: "a", missing: undefined, empty: null }])), [{ id: "a" }]);
  assert.deepEqual(parse(yamlItems([])), { items: [] });
});

test("the import still reads files of older exports and files written by hand", () => {
  assert.deepEqual(parseYamlItems(`# pm-web export
items:
- id: pm-1
  title: A plain title
  priority: 2
  done: false
  tags: [web, urgent]
  description: "first\\nsecond \\"quoted\\""
  note: 'single'
  empty: null
- id: pm-2
  title: {}
  body: "{}"
`), [
    { id: "pm-1", title: "A plain title", priority: 2, done: false, tags: ["web", "urgent"], description: 'first\nsecond "quoted"', note: "single", empty: null },
    { id: "pm-2", title: "{}", body: "{}" },
  ]);
});

test("comments, edits by hand and backslashes survive the import", () => {
  assert.deepEqual(parseYamlItems(`# values: json
items:
- id: "pm-1" # source item
  title: "a # b" # with "quotes" # twice
  priority: 1 # high
  tags: ["web", "a #b"] # both
  status: open # changed by hand
  description: Just a sentence
`), [{ id: "pm-1", title: "a # b", priority: 1, tags: ["web", "a #b"], status: "open", description: "Just a sentence" }]);
  assert.deepEqual(parseYamlItems(`items:
- id: pm-1 # source item
  description: "C:\\\\new \\"x\\"" # a path
  body: "tab\there C:\\\\new"
  note: 'it''s C:\\new'
`), [{ id: "pm-1", description: 'C:\\new "x"', body: "tab\there C:\\new", note: "it's C:\\new" }]);
});
