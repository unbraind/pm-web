import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { activityMarkup, contextMarkup, dedupeMarkup, eventsMarkup, healthMarkup, normalizeMarkup, readWarning, statsMarkup, templatesMarkup, validateMarkup } from "../public/src/reports.ts";
import { createApp } from "../src/app.ts";
import { invalidateMaintenanceCapabilities } from "../src/services/maintenance-providers.ts";
import { OWNER_USER_ID, PROJECT_ID, createItem, request, setupHarness, stubPool } from "./helpers/project-app.ts";

/** The owner of a local board. */
const OWNER = { projectId: PROJECT_ID, mayEdit: true, local: true, closed: "closed", canceled: "canceled" };
/** Every handler that a report may contain. */
const HANDLERS = new Set(["window.__app.openItemDetail(this.dataset.item);return false", "window.__app.createFromTemplate(this.dataset.template)",
  "window.__app.repairItemHistory(this.dataset.project,this.dataset.item,false)", "window.__app.repairItemHistory(this.dataset.project,this.dataset.item,true)"]);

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
  return { ...harness, app, pm, get, words };
}

test("reports of a project in work show its items, numbers, dates and changes", async (t) => {
  const { pmRoot, pm, get, words } = await project(t);
  const water = createItem(pmRoot, "Water the plants", ["--type", "Feature", "--status", "in_progress", "--author", "ada"]);
  const frost = createItem(pmRoot, "Warn before frost", ["--author", "ada"]);
  const done = createItem(pmRoot, "Add a plant", ["--author", "ada"]);
  // Work that is due today is still ahead, and the next dates go beyond the end of the month.
  const started = Date.now();
  const day = (offset: number): string => new Date(started + offset * 86_400_000).toISOString().slice(0, 10);
  createItem(pmRoot, "Count the pots", ["--deadline", day(0), "--author", "ada"]);
  pm("update", water, "--deadline", day(3));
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

  const stats = words(statsMarkup(await get("stats"), OWNER));
  assert.match(stats, /4 Items 2 Open 1 In progress 0 Blocked 1 Closed 25% Done \d+ Changes recorded/);
  assert.match(stats, /By type .*Task 3 .*Feature 1/);

  const context = words(contextMarkup(await get("context")));
  assert.match(context, /4 Items 3 Active 1 In progress 1 Blocked or waiting 1 Closed/);
  assert.match(context, new RegExp(`Water the plants In Progress ${water} · waits for Warn before frost`));
  assert.match(context, /Next dates .*Water the plants \d{4}-\d\d-\d\d · deadline/);
  assert.match(context, /Last changes .*config set definition of done ada · .*project settings/);

  const dates = words(eventsMarkup(await get("calendar")));
  assert.match(dates, new RegExp(`Next dates .*Count the pots ${day(0)} · deadline .*Water the plants ${day(3)} · deadline`));
  pm("update", frost, "--deadline", day(40)); pm("update", water, "--deadline", day(-1));
  const later = words(eventsMarkup(await get("calendar")));
  assert.match(later, new RegExp(`Count the pots ${day(0)} · deadline .*Warn before frost ${day(40)} · deadline`));
  assert.doesNotMatch(later, /Water the plants/, "a date before today is over");
  assert.match(words(validateMarkup(await get("validate"))), /✓ Passed: \d+ of \d+ checks without a remark .*Metadata missing acceptance criteria: \d/);
  assert.match(words(healthMarkup(await get("health"), OWNER)), /✓ The tracker is sound: \d+ checks, 1 hint ⚠ In progress unowned: 1 In the project folder: pm list --status in_progress (?!.*--pm-path)/);
});

test("a damaged item is a problem on the health page and can be repaired there", async (t) => {
  const { pmRoot, get, words } = await project(t);
  const id = createItem(pmRoot, "Untouched", ["--author", "ada"]);
  assert.match(words(healthMarkup(await get("health"), OWNER)), /✓ The tracker is sound: \d+ checks, nothing to report/);
  const file = path.join(pmRoot, "tasks", `${id}.toon`);
  writeFileSync(file, readFileSync(file, "utf8").replace(/^title: .*$/m, "title: Changed by hand"));

  const health = healthMarkup(await get("health"), OWNER);
  assert.match(words(health), new RegExp(`✗ The tracker needs repair: 1 problem ✗ History drift hash mismatch ${id} Repair Preview`));
  assert.match(health, /data-ok="false"/);
  assert.match(health, new RegExp(`data-project="${PROJECT_ID}" data-item="${id}" onclick="window.__app.repairItemHistory\\(this.dataset.project,this.dataset.item,false\\)"`));
  assert.match(words(validateMarkup(await get("validate"))), new RegExp(`The history does not match these items: ${id}`));
});

test("items with the same title are found, and the lifecycle rules show what they would fill in", async (t) => {
  const { pmRoot, pm, app, get, words } = await project(t);
  /** Whether the page may ask for the report; without the package it offers to install it. */
  const available = async () => (await get<{ maintenance: Record<string, { available: boolean }> }>("../extensions")).maintenance["dedupe-audit"].available;
  assert.equal(await available(), false);
  pm("package", "install", "governance-audit", "--project");
  invalidateMaintenanceCapabilities(path.resolve(pmRoot, "../.."));
  assert.equal(await available(), true);
  const first = createItem(pmRoot, "Warn before frost", ["--author", "ada"]);
  assert.match(words(dedupeMarkup(await get("dedupe-audit"), OWNER)), /No two open items have the same title/);
  const second = createItem(pmRoot, "Warn before frost", ["--author", "ada", "--allow-duplicate"]);
  const report = words(dedupeMarkup(await get("dedupe-audit"), OWNER));
  assert.match(report, /2 items with the same title/);
  assert.match(report, new RegExp(`pm close (?:${first} "Duplicate of ${second}"|${second} "Duplicate of ${first}")`));

  /** The preview is a POST, because it runs a command. */
  const preview = async () => {
    const { status, body } = await request(app, "POST", `/api/projects/${PROJECT_ID}/pm/normalize`, OWNER_USER_ID);
    assert.equal(status, 200, JSON.stringify(body).slice(0, 300));
    return words(normalizeMarkup(body as unknown as Parameters<typeof normalizeMarkup>[0], OWNER));
  };
  assert.match(await preview(), /Nothing to change in 2 items/);
  const file = path.join(pmRoot, "tasks", `${second}.toon`);
  writeFileSync(file, readFileSync(file, "utf8").replace(/^status: .*$/m, "status: closed"));
  assert.match(await preview(), new RegExp(`1 item would change .*pm normalize --apply.*${second} .*resolution: nothing → “[^”]+”`));
});

test("the next dates keep what is still ahead today and leave out what is over", () => {
  const noon = Date.parse("2026-12-31T12:00:00Z");
  const entry = (title: string, kind: string, at: string, rest = {}) => ({ at, date: at.slice(0, 10), kind, item_id: title, item_title: title, event_title: null, item_type: "Task", ...rest });
  const markup = eventsMarkup({ events: [
    entry("Due", "deadline", "2026-12-31T00:00:00.000Z"),
    entry("Fair", "event", "2026-12-31T00:00:00.000Z", { event_all_day: true }),
    ...Array.from({ length: 10 }, (_, hour) => entry(`Over ${hour}`, "event", `2026-12-31T0${hour}:00:00.000Z`, { event_end: `2026-12-31T0${hour}:30:00.000Z` })),
    entry("Rang", "reminder", "2026-12-31T11:59:00.000Z"),
    entry("Running", "event", "2026-12-31T11:00:00.000Z", { event_end: "2026-12-31T13:00:00.000Z" }),
    entry("Later", "reminder", "2026-12-31T18:00:00.000Z"),
  ] }, noon);
  assert.deepEqual([...markup.matchAll(/data-item="([^"]+)"/g)].map(([, id]) => id), ["Due", "Fair", "Running", "Later"]);
  assert.equal(eventsMarkup({ events: [entry("Rang", "reminder", "2026-12-31T11:59:00.000Z")] }, noon), "");
});

test("an empty project says so in every report", async (t) => {
  const { get, words } = await project(t);
  assert.match(words(statsMarkup(await get("stats"), OWNER)), /0 Items 0 Open .*No items yet .*No items yet/);
  assert.match(words(contextMarkup(await get("context"))), /0 Items .*No item is open/);
  assert.equal(eventsMarkup(await get("calendar")), "");
  const activity = await get<Parameters<typeof activityMarkup>[0]>("activity");
  assert.match(words(activityMarkup({ ...activity, activity_digest: [] })), /Nothing changed in the last 1 day/);
});

test("a report fits its reader: no repair for viewers, no commands on a server, and the statuses of the project", () => {
  const health = { ok: false, checks: [], findings: [{ warning: "history_drift_hash_mismatch:pm-1", check: "history_drift", severity: "gate_failing", remediation: "pm --pm-path /srv/x history-repair --all" }] };
  assert.match(healthMarkup(health, OWNER), /repairItemHistory/);
  const viewer = healthMarkup(health, { ...OWNER, mayEdit: false, local: false });
  assert.match(viewer, /History drift hash mismatch/);
  assert.doesNotMatch(viewer, /repairItemHistory|<code>|srv/);
  assert.match(healthMarkup(health, { ...OWNER, mayEdit: false }), /<code>pm history-repair --all<\/code>/);
  const item = { id: "pm-1", title: "a", type: "Task", status: "open" };
  assert.match(dedupeMarkup({ available: false }, OWNER), /not active any more/, "the package can go away after the page asked for it");
  assert.match(dedupeMarkup({ clusters: [{ canonical: item, duplicates: [{ ...item, id: "pm-2" }] }] }, { local: false }), /close as a duplicate of pm-1/);
  assert.doesNotMatch(normalizeMarkup({ item_plans: [{ id: "pm-1", changes: [{ field: "a", before: null, after: "b" }] }] }, { local: false }), /<code>/);
  const stats = { totals: { items: 5, history_entries: 5 }, by_status: { done: 3, dropped: 1, open: 1 }, by_type: [] };
  assert.match(statsMarkup(stats, { closed: "done", canceled: "dropped" }).replace(/<[^>]+>/g, " ").replace(/\s+/g, " "), /3 Closed 75% Done/);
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
    statsMarkup({ totals: { items: 1, history_entries: 1 }, by_status: { [nasty]: 1 }, by_type: [{ type: nasty, total: 1 }] }, OWNER),
    contextMarkup({ summary: { total_items: 1, active_items: 1, in_progress: 0, blocked: 0, closed: 0 }, high_level: [item], low_level: [], agenda: { events: [{ date: nasty, kind: nasty, item_id: nasty }] }, activity: [{ id: nasty, op: nasty, ts: nasty, author: nasty, msg: nasty }] }),
    validateMarkup({ ok: true, checks: [{ name: nasty, status: "warn", details: { drifted_items: [nasty] } }], warnings: [`a:${nasty}`] }),
    healthMarkup({ ok: false, checks: [], findings: [{ warning: `a:${nasty}`, check: "history_drift", severity: nasty }, { warning: "b", check: "c", severity: "advisory", remediation: nasty }] }, { ...OWNER, projectId: nasty }),
    templatesMarkup({ templates: [nasty], user_templates: [] }),
    dedupeMarkup({ clusters: [{ canonical: item, duplicates: [item] }] }, OWNER),
    normalizeMarkup({ item_plans: [{ id: nasty, changes: [{ field: nasty, before: { a: nasty }, after: nasty }] }] }, OWNER),
    eventsMarkup({ events: [{ date: nasty, kind: nasty, item_id: nasty, item_title: nasty, event_title: null, item_type: nasty }] }),
  ];
  for (const report of reports) {
    assert.doesNotMatch(report, /<img/);
    for (const [, value] of report.matchAll(/onclick="([^"]*)"/g)) assert.ok(HANDLERS.has(value), `a handler reads names from data attributes only: ${value}`);
  }
});

test("a warning code becomes a sentence with its number or its item", () => {
  assert.deepEqual(readWarning("in_progress_unowned:2"), { text: "In progress unowned: 2", item: null });
  assert.deepEqual(readWarning("history_drift_hash_mismatch:pm-1"), { text: "History drift hash mismatch", item: "pm-1" });
  assert.deepEqual(readWarning("validate_something"), { text: "Something", item: null });
});
