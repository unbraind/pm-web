import assert from "node:assert/strict";
import test from "node:test";
import { parse } from "yaml";
import { parseYamlItems, requestParts, sendParts } from "../public/src/import-file.ts";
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

test("quotes keep a # and a Windows line ending", () => {
  assert.deepEqual(parseYamlItems(`items:
- id: pm-1
  title: 'R&D # roadmap' # quarter
  description: "tab\there # still text" # a note
  body: "first\r\\nsecond\r\\nC:\\\\new \u2028 end"
  note: "says \\"hi\\" # inside"
`), [{ id: "pm-1", title: "R&D # roadmap", description: "tab\there # still text", body: "first\r\nsecond\r\nC:\\new \u2028 end", note: 'says "hi" # inside' }]);
});

test("a large import is sent in parts that the server accepts", () => {
  const items = Array.from({ length: 300 }, (_, index) => ({ title: `Item ${index}`, body: "ü".repeat(4096) }));
  const parts = requestParts(items);
  assert.ok(parts.length > 1);
  assert.deepEqual(parts.flat(), items);
  for (const part of parts) assert.ok(Buffer.byteLength(JSON.stringify({ items: part })) < 1_000_000);
  const large = { title: "large", body: "x".repeat(600_000) }, small = { title: "small", body: "" };
  assert.deepEqual(requestParts([small, large, small]), [[small], [large], [small]], "an item larger than a part goes alone");
  assert.deepEqual(requestParts([]), []);
  const wrapper = Buffer.byteLength(JSON.stringify({ items: [{ title: "huge", body: "" }] }));
  const huge = { title: "huge", body: "x".repeat(1024 * 1024 - wrapper) };
  assert.equal(Buffer.byteLength(JSON.stringify({ items: requestParts([huge])[0] })), 1024 * 1024, "the largest request that the server accepts");
  assert.throws(() => requestParts([small, { ...huge, body: `${huge.body}x` }]), /"huge" is larger than 1 MB, so nothing was imported/);
});

test("an import says what became of every item", async () => {
  const parts = [["a", "b"], ["c"], ["d"]];
  const send = (...answers: (object | Error)[]) => async () => {
    const answer = answers.shift()!;
    if (answer instanceof Error) throw answer;
    return answer;
  };
  const saved = (...created: string[]) => ({ created, errors: [] });
  assert.deepEqual(await sendParts(parts, send(saved("1", "2"), saved("3"), saved("4"))), { complete: true, lines: ["Imported 4 items"] });
  assert.deepEqual(await sendParts([["a", "b"]], send({ created: ["1"], errors: ["no title"] })), { complete: false, lines: ["Imported 1 item", "1 failed"] });
  assert.deepEqual(await sendParts(parts, send(saved("1", "2"), { queued: true }, { queued: true })),
    { complete: false, lines: ["Imported 2 items", "2 wait in this browser until the connection is back. Do not import the file again."] });
  assert.deepEqual(await sendParts(parts, send(saved("1", "2"), new Error("Too large"))), { complete: false, lines: ["Imported 2 items", "The import stopped after 2 of 4 items: Too large"] });
  const lost = "more were on their way. Some of these may exist already, so look at the list before you import the rest.";
  assert.deepEqual(await sendParts(parts, send(new TypeError("Failed to fetch"))), { complete: false, lines: ["Imported 0 items", `The connection broke while 2 ${lost}`] });
  await assert.rejects(sendParts(parts, send(new Error("Forbidden"))), /Forbidden/);
});
