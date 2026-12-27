import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { activityMarkup, contextMarkup, eventsMarkup, healthMarkup, readWarning, statsMarkup, templatesMarkup, validateMarkup } from "../public/src/reports.ts";
import { createApp } from "../src/app.ts";
import { OWNER_USER_ID, PROJECT_ID, createItem, request, setupHarness, stubPool } from "./helpers/project-app.ts";

/** A real tracker behind the real routes, and a reader for the text of a report made from the answer of a route. */
async function project(t: TestContext) {
  const harness = await setupHarness();
  const restorePool = stubPool();
  t.after(async () => { restorePool(); await harness.restore(); });
  const app = createApp();
  const pm = (...args: string[]) => execFileSync("pm", [...args, "--pm-path", harness.pmRoot, "--json", "--author", "ada"], { encoding: "utf8" });
  const get = async <Answer>(address: string): Promise<Answer> => {
    const { status, body } = await request(app, "GET", `/api/projects/${PROJECT_ID}/pm/${address}`, OWNER_USER_ID);
    assert.equal(status, 200, JSON.stringify(body).slice(0, 300));
    return body as Answer;
  };
  /** The words a reader sees; no report may show a value that has no text. */
  const words = (markup: string): string => {
    const text = markup.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    assert.doesNotMatch(text, /undefined|null|NaN|\[object|[{}]/);
    return text;
  };
  return { ...harness, pm, get, words };
}

test("reports of a project in work show its items, numbers, dates and changes", async (t) => {
  const { pmRoot, pm, get, words } = await project(t);
  const water = createItem(pmRoot, "Water the plants", ["--type", "Feature", "--status", "in_progress", "--deadline", "+3d", "--author", "ada"]);
  const frost = createItem(pmRoot, "Warn before frost", ["--author", "ada"]);
  const done = createItem(pmRoot, "Add a plant", ["--author", "ada"]);
  pm("update", water, "--dep", `id=${frost},kind=blocked_by`);
  pm("comments", water, "--add", "first"); pm("comments", water, "--add", "second");
  pm("close", done, "Works", "--resolution", "r", "--expected", "e", "--actual", "a");
  pm("config", "project", "set", "definition-of-done", "--criterion", "It works");

  const activity = activityMarkup(await get("activity?limit=50&from=-30d"));
  assert.match(words(activity), /\d+ changes to \d items by \d authors? in the last 30 days/);
  assert.match(words(activity), new RegExp(`Water the plants .*${water}.*comment add ×2`));
  assert.match(words(activity), /Project settings/);
  assert.match(activity, new RegExp(`data-item="${water}"`));
  assert.match(words(activityMarkup(await get("activity?limit=2&from=-30d"))), /The list shows the 2 items that changed last/);

  const stats = words(statsMarkup(await get("stats")));
  assert.match(stats, /3 Items 1 Open 1 In progress 0 Blocked 1 Closed 33% Done \d+ Changes recorded/);
  assert.match(stats, /By type .*Task 2 .*Feature 1/);

  const context = words(contextMarkup(await get("context")));
  assert.match(context, /3 Items 2 Active 1 In progress 1 Blocked or waiting 1 Closed/);
  assert.match(context, new RegExp(`Water the plants In Progress ${water} · waits for Warn before frost`));
  assert.match(context, /Next dates .*Water the plants \d{4}-\d\d-\d\d · deadline/);
  assert.match(context, /Last changes .*config set definition of done ada · .*project settings/);

  assert.match(words(eventsMarkup(await get("calendar"))), /Next dates .*Water the plants \d{4}-\d\d-\d\d · deadline/);
  assert.match(words(validateMarkup(await get("validate"))), /✓ Passed: \d+ of \d+ checks without a remark .*Metadata missing acceptance criteria: \d/);
  assert.match(words(healthMarkup(await get("health"), PROJECT_ID)), /✓ The tracker is sound: \d+ checks, 1 hint ⚠ In progress unowned: 1 In a terminal: pm list --status in_progress (?!.*--pm-path)/);
});

test("a damaged item is a problem on the health page and can be repaired there", async (t) => {
  const { pmRoot, get, words } = await project(t);
  const id = createItem(pmRoot, "Untouched", ["--author", "ada"]);
  assert.match(words(healthMarkup(await get("health"), PROJECT_ID)), /✓ The tracker is sound: \d+ checks, nothing to report/);
  const file = path.join(pmRoot, "tasks", `${id}.toon`);
  writeFileSync(file, readFileSync(file, "utf8").replace(/^title: .*$/m, "title: Changed by hand"));

  const health = healthMarkup(await get("health"), PROJECT_ID);
  assert.match(words(health), new RegExp(`✗ The tracker needs repair: 1 problem ✗ History drift hash mismatch ${id} Repair Preview`));
  assert.match(health, /data-ok="false"/);
  assert.match(health, new RegExp(`data-project="${PROJECT_ID}" data-item="${id}" onclick="window.__app.repairItemHistory\\(this.dataset.project,this.dataset.item,false\\)"`));
  assert.match(words(validateMarkup(await get("validate"))), new RegExp(`The history does not match these items: ${id}`));
});

test("an empty project says so in every report", async (t) => {
  const { get, words } = await project(t);
  assert.match(words(statsMarkup(await get("stats"))), /0 Items 0 Open .*No items yet .*No items yet/);
  assert.match(words(contextMarkup(await get("context"))), /0 Items .*No item is open/);
  assert.equal(eventsMarkup(await get("calendar")), "");
  const activity = await get<Parameters<typeof activityMarkup>[0]>("activity");
  assert.match(words(activityMarkup({ ...activity, activity_digest: [] })), /Nothing changed in the last 1 day/);
});

test("templates are named, and one gives the options for a new item", async (t) => {
  const { get, words } = await project(t);
  const answer = await get<Parameters<typeof templatesMarkup>[0]>("templates");
  assert.match(words(templatesMarkup(answer)), /bug Comes with pm \+ New item from bug/);
  const { options } = await get<{ options: Record<string, string> }>("templates/bug");
  assert.equal(options.type, "Issue");
  assert.match(words(templatesMarkup({ templates: ["mine"], user_templates: ["mine"] })), /mine Made in this project/);
  assert.match(words(templatesMarkup({ templates: [], user_templates: [] })), /This project has no templates/);
});

test("names from a tracker cannot leave their place in the page", async () => {
  const nasty = `"><img src=x onerror=alert(1)>'`;
  const item = { id: nasty, title: nasty, type: nasty, status: nasty, blocker_ids: [nasty] };
  const reports = [
    activityMarkup({ activity_digest: [{ ...item, last_ts: "2026-12-27T00:00:00Z", operations: `${nasty}:1` }, { ...item, status: "unknown", last_ts: "2026-12-27T00:00:00Z", operations: "a:1" }], activity_summary: { event_count: 1, item_count: 1, author_count: 1 }, window: { from: "2026-12-26T00:00:00Z", to: "2026-12-27T00:00:00Z" }, has_more: false }),
    statsMarkup({ totals: { items: 1, history_entries: 1 }, by_status: { [nasty]: 1 }, by_type: [{ type: nasty, total: 1 }] }),
    contextMarkup({ summary: { total_items: 1, active_items: 1, in_progress: 0, blocked: 0, closed: 0 }, high_level: [item], low_level: [], agenda: { events: [{ date: nasty, kind: nasty, item_id: nasty }] }, activity: [{ id: nasty, op: nasty, ts: nasty, author: nasty, msg: nasty }] }),
    validateMarkup({ ok: true, checks: [{ name: nasty, status: "warn", details: { drifted_items: [nasty] } }], warnings: [`a:${nasty}`] }),
    healthMarkup({ ok: false, checks: [], findings: [{ warning: `a:${nasty}`, check: "history_drift", severity: nasty }, { warning: "b", check: "c", severity: "advisory", remediation: nasty }] }, nasty),
    templatesMarkup({ templates: [nasty], user_templates: [] }),
    eventsMarkup({ events: [{ date: nasty, kind: nasty, item_id: nasty, item_title: nasty, event_title: null, item_type: nasty }] }),
  ];
  for (const report of reports) {
    assert.doesNotMatch(report, /<img/);
    for (const [, value] of report.matchAll(/onclick="([^"]*)"/g)) assert.match(value, /^window\.__app\.[A-Za-z]+\((?:this\.dataset\.[a-z]+|true|false|,)+\)(?:;return false)?$/, "a handler reads names from data attributes only");
  }
});

test("a warning code becomes a sentence with its number or its item", () => {
  assert.deepEqual(readWarning("in_progress_unowned:2"), { text: "In progress unowned: 2", item: null });
  assert.deepEqual(readWarning("history_drift_hash_mismatch:pm-1"), { text: "History drift hash mismatch", item: "pm-1" });
  assert.deepEqual(readWarning("validate_something"), { text: "Something", item: null });
});
