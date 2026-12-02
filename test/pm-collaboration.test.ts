import { failedFixtureSetup } from './helpers/fixture-resources.ts';
/**
 * End-to-end collaboration coverage for pm-web's shared pm command surface.
 *
 * Every request crosses a real loopback HTTP server, real PostgreSQL access
 * checks, and a real temporary pm workspace. The scenarios pin the service's
 * central guarantees: one collaborator sees another's mutation over SSE, and
 * concurrent edits to one item are serialized without losing either change.
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { createProjectWatchCycle } from "../src/services/project-watcher.ts";
import { listMutationEvents } from "@unbrained/pm-cli/sdk";
import { capacityPm } from "../scripts/capacity-fixture.ts";
import { mutationSSEEvent } from "../src/services/mutation-event-watcher.ts";
import { configureProjectEventPublisher, mutationEventIdentity, type SSEEvent, deliverProjectEvent } from "../src/services/sse.ts";
import { deferred } from "./helpers/deferred.ts";
import { waitForProbe } from "./helpers/probe.ts";
import { connectLiveSSE } from "./helpers/live-sse.ts";
import { pool } from "../src/db.ts";

import {
  authedFetch,
  ensureSchema,
  seedProject,
  seedUser,
  seedUserShare,
  startApp,
  uniqueEmail,
  uniqueSlug,
  type AppServer,
  type SeedUser,
} from "./helpers/pg-harness.ts";

interface CollaborationHarness {
  readonly root: string;
  readonly pmRoot: string;
  readonly owner: SeedUser;
  readonly editor: SeedUser;
  readonly projectId: string;
}

/** Provision a database project and its matching real pm workspace. */
async function createCollaborationHarness(): Promise<CollaborationHarness> {
  await ensureSchema();
  const root = await mkdtemp(path.join(tmpdir(), "pm-web-"));
  try {
  const owner = await seedUser(uniqueEmail("collab-owner"), { displayName: "Owner" });
  const editor = await seedUser(uniqueEmail("collab-editor"), { displayName: "Editor" });
  const project = await seedProject(owner.id, uniqueSlug("collab"), { prefix: "co" });
  await seedUserShare(project.id, editor.id, "edit");
  const pmRoot = path.join(root, owner.id, project.slug, ".agents", "pm");
  await mkdir(path.dirname(pmRoot), { recursive: true });
  execFileSync("pm", ["init", "--pm-path", pmRoot], { stdio: "ignore" });
  process.env.PROJECTS_ROOT = root;
  return { root, pmRoot, owner, editor, projectId: project.id };
  } catch (error) {
    return failedFixtureSetup(root, error);
  }
}

/** Decode a successful create response and require the real item id. */
async function createdItemId(response: Response): Promise<string> {
  assert.equal(response.status, 201, await response.clone().text());
  const payload = await response.json() as { id?: string; item?: { id?: string } };
  const id = payload.item?.id ?? payload.id;
  assert.ok(id, `create response did not contain an item id: ${JSON.stringify(payload)}`);
  return id;
}

/** Create an item through the production HTTP route. */
async function createItem(server: AppServer, user: SeedUser, projectId: string, title: string): Promise<string> {
  const response = await authedFetch(server, user, `/api/projects/${projectId}/pm/create`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ title, type: "Task", description: "Collaboration fixture" }),
  });
  return createdItemId(response);
}


/** Common setup for collaboration tests: save PROJECTS_ROOT, create harness,
 * start app, register cleanup that closes the server and restores env. */
async function setupCollabTest(t: test.TestContext): Promise<{
  harness: Awaited<ReturnType<typeof createCollaborationHarness>>;
  server: AppServer;
}> {
  const previousRoot = process.env.PROJECTS_ROOT;
  const harness = await createCollaborationHarness();
  // Teardown is registered before startApp() so a rejected start still removes the root and restores env.
  const startedServer: { current?: AppServer } = {};
  t.after(async () => {
    if (startedServer.current) await startedServer.current.close();
    await rm(harness.root, { recursive: true, force: true });
    if (previousRoot === undefined) delete process.env.PROJECTS_ROOT;
    else process.env.PROJECTS_ROOT = previousRoot;
  });
  const server = await startApp();
  startedServer.current = server;
  return { harness, server };
}

test("client B receives client A's item mutation over the real SSE route", async (t) => {
  const { harness, server, streams } = await setupLiveCollabTest(t, "editor");
  const stream = streams[0]!;
  const itemId = await createItem(server, harness.owner, harness.projectId, "SSE shared mutation");
  // The unchanged five-second delivery deadline starts after the write commits;
  // the shared helper already reads the wire while the real CLI performs it.
  await stream.waitFor(events => events.some(event => event.type === "item-created"));
  const created = stream.events.find(event => event.type === "item-created")!;
  assert.equal((created.data.result as { id: string }).id, itemId);
  assert.equal(created.data.userId, harness.owner.id);
});

test("plan fallback mutations retain distinct durable episodes and their manual SSE broadcasts", async (t) => {
  const { harness, server, streams } = await setupLiveCollabTest(t, "owner");
  const base = `/api/projects/${harness.projectId}/pm/plan`;
  const created = await authedFetch(server, harness.owner, base, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: "Correlated plan" }),
  });
  const planId = await createdItemId(created);
  const episodes: string[] = [];
  for (const title of ["First step", "Second step"]) {
    const response = await authedFetch(server, harness.editor, `${base}/${planId}/steps`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title }),
    });
    assert.equal(response.status, 201, await response.text());
    const page = await listMutationEvents({ pmRoot: harness.pmRoot, item: planId, full: true });
    const latest = page.events.reduce((a, b) => a.version > b.version ? a : b);
    const episode = latest.entry?.agent_episode?.id;
    assert.ok(episode, "spawned plan writes must persist the route invocation episode");
    episodes.push(episode);
  }
  assert.notEqual(episodes[0], episodes[1], "each plan mutation must keep its own correlation");
  const observer = streams[0]!;
  await observer.waitFor(events => events.filter(event => event.type === "item-updated" && event.data.itemId === planId).length === 2);
  assert.ok(observer.events.filter(event => event.type === "item-updated" && event.data.itemId === planId).every(event => event.data.userId === harness.editor.id));
});

test("concurrent collaborators update one item without a lost write or malformed history", async (t) => {
  const { harness, server } = await setupCollabTest(t);

  const itemId = await createItem(server, harness.owner, harness.projectId, "Concurrent original");
  const [titleUpdate, descriptionUpdate] = await Promise.all([
    authedFetch(server, harness.owner, `/api/projects/${harness.projectId}/pm/update/${itemId}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Owner title", message: "owner concurrent edit" }),
    }),
    authedFetch(server, harness.editor, `/api/projects/${harness.projectId}/pm/update/${itemId}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ description: "Editor description", message: "editor concurrent edit" }),
    }),
  ]);
  assert.equal(titleUpdate.status, 200, await titleUpdate.clone().text());
  assert.equal(descriptionUpdate.status, 200, await descriptionUpdate.clone().text());

  const current = await authedFetch(server, harness.editor, `/api/projects/${harness.projectId}/pm/get/${itemId}`);
  assert.equal(current.status, 200);
  const payload = await current.json() as {
    item?: { title?: string; description?: string };
    title?: string;
    description?: string;
  };
  const item = payload.item ?? payload;
  assert.equal(item.title, "Owner title");
  assert.equal(item.description, "Editor description");

  const historyText = await readFile(path.join(harness.pmRoot, "history", `${itemId}.jsonl`), "utf8");
  const history = historyText.trim().split("\n").map((line) => JSON.parse(line) as Record<string, unknown>);
  assert.ok(history.length >= 3, `create plus both updates must be recorded: ${historyText}`);
  assert.ok(history.every((entry) => typeof entry === "object" && entry !== null));
  assert.match(historyText, /owner concurrent edit/);
  assert.match(historyText, /editor concurrent edit/);
});

test("item updates clear explicit tags and description while omitted fields survive", async t => {
  const { harness, server } = await setupCollabTest(t);
  const itemId = await createItem(server, harness.owner, harness.projectId, "Clear built-ins");
  for (const patch of [{ tags: "one,two" }, { title: "Preserve omitted fields" }]) {
    const response = await authedFetch(server, harness.owner, `/api/projects/${harness.projectId}/pm/update/${itemId}`, {
      method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(patch),
    });
    assert.equal(response.status, 200, await response.text());
  }
  const readItem = async (): Promise<{ title: string; description: string; tags: string[] }> => {
    const response = await authedFetch(server, harness.owner, `/api/projects/${harness.projectId}/pm/get/${itemId}`);
    const payload = await response.json() as { item: { title: string; description: string; tags: string[] } };
    return payload.item;
  };
  const preserved = await readItem();
  assert.equal(preserved.description, "Collaboration fixture");
  assert.deepEqual(preserved.tags, ["one", "two"]);
  const cleared = await authedFetch(server, harness.editor, `/api/projects/${harness.projectId}/pm/update/${itemId}`, {
    method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ tags: "", description: "" }),
  });
  assert.equal(cleared.status, 200, await cleared.text());
  const item = await readItem();
  assert.equal(item.description, "");
  assert.deepEqual(item.tags, []);
  assert.equal(item.title, "Preserve omitted fields");
});

test("item update SSE adds the authenticated display name while preserving legacy identity fields", async t => {
  const { harness, server, streams } = await setupLiveCollabTest(t, "owner");
  const itemId = await createItem(server, harness.owner, harness.projectId, "Attributed copy");
  const observer = streams[0]!;
  const response = await authedFetch(server, harness.editor, `/api/projects/${harness.projectId}/pm/update/${itemId}`, {
    method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: "Another editor's copy", author: "Untrusted display override" }),
  });
  assert.equal(response.status, 200, await response.text());
  await observer.waitFor(events => events.some(event => event.type === "item-updated" && event.data.itemId === itemId && event.data.author === "Editor"));
  const event = observer.events.find(event => event.type === "item-updated" && event.data.itemId === itemId && event.data.author === "Editor")!;
  assert.deepEqual(event.data, { itemId, userId: harness.editor.id, author: "Editor", surface: "pm-web" });
  await pool.query("UPDATE pm_users SET display_name = NULL WHERE id = $1", [harness.editor.id]);
  const second = await authedFetch(server, harness.editor, `/api/projects/${harness.projectId}/pm/update/${itemId}`, {
    method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ description: "Fallback attribution" }),
  });
  assert.equal(second.status, 200);
  // Deterministically reproduce watcher facts arriving before the observer checks.
  for (let index = 0; index < 3; index++) deliverProjectEvent(harness.projectId, { type: "item-updated", data: { itemId, source: "committed-mutation" } });
  await observer.waitFor(events => events.filter(event => event.data.source === "committed-mutation").length >= 3);
  await observer.waitFor(events => events.some(event => event.type === "item-updated" && event.data.itemId === itemId && event.data.author === "Project member" && event.data.surface === "pm-web"));
  const fallback = observer.events.find(event => event.type === "item-updated" && event.data.itemId === itemId && event.data.author === "Project member" && event.data.surface === "pm-web")!;
  assert.deepEqual(fallback.data, { itemId, userId: harness.editor.id, author: "Project member", surface: "pm-web" });
});

/** Open owner/editor wire streams with their cleanup registered before server teardown. */
async function setupLiveCollabTest(t: test.TestContext, observers: 'both' | 'owner' | 'editor' = 'both'): Promise<{
  harness: CollaborationHarness;
  server: AppServer;
  streams: Awaited<ReturnType<typeof connectLiveSSE>>[];
}> {
  const streams: Awaited<ReturnType<typeof connectLiveSSE>>[] = [];
  t.after(async () => { await Promise.all(streams.map((stream) => stream.close())); });
  const { harness, server } = await setupCollabTest(t);
  const users = observers === 'both' ? [harness.owner, harness.editor] : [harness[observers]];
  for (const user of users) streams.push(await connectLiveSSE(server, user, harness.projectId));
  return { harness, server, streams };
}

test("two live viewers receive one keyed create, replay emits nothing, and competing edits both persist", async (t) => {
  const { harness, server, streams } = await setupLiveCollabTest(t);
  const base = `/api/projects/${harness.projectId}/pm`;
  const key = `collaboration-${harness.projectId}`;
  const body = { title: "Exactly one shared record", type: "Task", description: "Keyed collaboration" };
  const init = {
    method: "POST", headers: { "content-type": "application/json", "idempotency-key": key },
    body: JSON.stringify(body),
  };
  const responses = await Promise.all([
    authedFetch(server, harness.owner, `${base}/create`, init),
    authedFetch(server, harness.owner, `${base}/create`, init),
  ]);
  const ids = await Promise.all(responses.map(createdItemId));
  assert.equal(ids[0], ids[1]);
  assert.equal(responses.filter((response) => response.headers.get("idempotency-replayed") === "true").length, 1);
  const itemId = ids[0];
  await Promise.all(streams.map((stream) => stream.waitFor((events) => events.some((event) => event.type === "item-created"))));
  const replay = await authedFetch(server, harness.owner, `${base}/create`, init);
  assert.equal(await createdItemId(replay), itemId);
  assert.equal(replay.headers.get("idempotency-replayed"), "true");
  const wrongBody = await authedFetch(server, harness.owner, `${base}/create`, {
    ...init, body: JSON.stringify({ ...body, title: "Rejected key reuse" }),
  });
  assert.equal(wrongBody.status, 422);
  const edited = await Promise.all([harness.owner, harness.editor].map((user, index) => authedFetch(
    server, user, `${base}/update/${itemId}`, {
      method: "PATCH", headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: `Competing title ${index}`, message: `competing edit ${index}` }),
    },
  )));
  for (const response of edited) assert.equal(response.status, 200, await response.clone().text());
  await Promise.all(streams.map((stream) => stream.waitFor((events) => events.filter((event) => event.type === "item-updated").length === 2)));
  for (const stream of streams) {
    const creates = stream.events.filter((event) => event.type === "item-created");
    assert.equal(creates.length, 1, "replay must not announce another mutation");
    assert.equal((creates[0].data.result as { id: string }).id, itemId);
    assert.equal(creates[0].data.userId, harness.owner.id);
    const updates = stream.events.filter((event) => event.type === "item-updated");
    assert.deepEqual(new Set(updates.map((event) => event.data.userId)), new Set([harness.owner.id, harness.editor.id]));
    assert.ok(updates.every((event) => event.data.itemId === itemId));
  }
  const history = execFileSync("pm", ["history", itemId, "--pm-path", harness.pmRoot, "--verify", "--strict-exit", "--full", "--json"], {
    cwd: path.dirname(path.dirname(harness.pmRoot)), encoding: "utf8",
  });
  assert.match(history, /competing edit 0/);
  assert.match(history, /competing edit 1/);
  assert.equal((JSON.parse(history) as { verification: { ok: boolean } }).verification.ok, true);
  const fetched = await authedFetch(server, harness.editor, `${base}/get/${itemId}`);
  const payload = await fetched.json() as { item: { title: string } };
  assert.match(payload.item.title, /^Competing title [01]$/);
  const items = await authedFetch(server, harness.owner, `${base}/list-all`);
  assert.equal((await items.json() as { items: unknown[] }).items.length, 1);
});

test("unconfigured graph auto-sync leaves the workspace untouched and reports failure to both viewers", async (t) => {
  const saved = new Map(["NEO4J_URI", "NEO4J_USER", "NEO4J_USERNAME", "NEO4J_PASSWORD"].map((key) => [key, process.env[key]]));
  for (const key of saved.keys()) delete process.env[key];
  t.after(() => {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  const { harness, server, streams } = await setupLiveCollabTest(t);
  const settingsFile = path.join(harness.pmRoot, "settings.json");
  const before = await readFile(settingsFile, "utf8");
  await createItem(server, harness.owner, harness.projectId, "Graph configuration guard");
  await Promise.all(streams.map((stream) => stream.waitFor((events) => events.some((event) => event.type === "graph_sync_failed"))));
  for (const stream of streams) {
    for (const type of ["graph-sync-failed", "graph_sync_failed"]) {
      const event = stream.events.find((candidate) => candidate.type === type);
      assert.ok(event);
      assert.equal(event.data.reason, "item-created");
      assert.equal(event.data.error, "Set NEO4J_URI, NEO4J_USER, and NEO4J_PASSWORD before syncing the graph.");
    }
    assert.ok(!stream.events.some((event) => event.type === "graph-synced"));
  }
  assert.equal(await readFile(settingsFile, "utf8"), before);
  assert.equal(existsSync(path.join(harness.pmRoot, "extensions", "pm-graph")), false);
});

test("real watcher sweep reaches two HTTP streams and presence rejects another user's session", async (t) => {
  const { harness, server, streams } = await setupLiveCollabTest(t);
  const base = `/api/projects/${harness.projectId}/pm`;
  const itemId = await createItem(server, harness.owner, harness.projectId, "Watched record");
  await Promise.all(streams.map((stream) => stream.waitFor((events) => events.some((event) => event.type === "graph_sync_failed"))));
  for (const stream of streams) await stream.waitFor((events) => events.some((event) => event.type === "connected"));
  const clientId = streams[0].events.find((event) => event.type === "connected")?.data.clientId;
  assert.equal(typeof clientId, "string");
  const viewRequest = { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ view: "graph" }) };
  const foreign = await authedFetch(server, harness.editor, `${base}/presence/${String(clientId)}`, viewRequest);
  assert.equal(foreign.status, 404);
  const invalid = await authedFetch(server, harness.owner, `${base}/presence/${String(clientId)}`, {
    ...viewRequest, body: JSON.stringify({ view: "invalid view" }),
  });
  assert.equal(invalid.status, 400);
  const changedView = await authedFetch(server, harness.owner, `${base}/presence/${String(clientId)}`, viewRequest);
  assert.equal(changedView.status, 200);
  const presence = await authedFetch(server, harness.editor, `${base}/presence`);
  const users = (await presence.json() as { users: Array<{ userId: string; currentView: string }> }).users;
  assert.equal(users.length, 2);
  assert.equal(users.find((user) => user.userId === harness.owner.id)?.currentView, "graph");
  const cycle = createProjectWatchCycle({ onError: (error) => { assert.fail(String(error)); } });
  await cycle.tick();
  // Attribute the earlier HTTP write before the external mutation, as production does.
  await delay(20);
  execFileSync("pm", ["update", itemId, "--pm-path", harness.pmRoot, "--title", "External CLI edit", "--message", "external change"], {
    cwd: path.dirname(path.dirname(harness.pmRoot)), stdio: "ignore",
  });
  // A pending API signal can consume one delta. A second raw edit must still be announced.
  await cycle.tick();
  await delay(20);
  const itemFile = path.join(harness.pmRoot, "tasks", `${itemId}.toon`);
  const original = await readFile(itemFile, "utf8");
  await writeFile(itemFile, original.replace("External CLI edit", "Raw restored title"));
  await cycle.tick();
  await Promise.all(streams.map((stream) => stream.waitFor((events) => events.some((event) => event.type === "workspace-changed"))));
  for (const stream of streams) assert.equal(stream.events.filter((event) => event.type === "workspace-changed").length, 1);
  const current = await authedFetch(server, harness.editor, `${base}/get/${itemId}`);
  assert.match(await current.text(), /Raw restored title/);
});

test("the real HTTP command surface preserves an item's lifecycle and related records", async (t) => {
  const { harness, server } = await setupCollabTest(t);

  const base = `/api/projects/${harness.projectId}/pm`;
  const schema = await authedFetch(server, harness.owner, `${base}/schema`);
  assert.equal(schema.status, 200);
  const schemaBody = await schema.json() as { types?: unknown[]; statuses?: unknown[] };
  assert.ok(Array.isArray(schemaBody.types));
  assert.ok(Array.isArray(schemaBody.statuses));

  const missingTitle = await authedFetch(server, harness.owner, `${base}/create`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ description: "no title" }),
  });
  assert.equal(missingTitle.status, 400);

  const parentId = await createItem(server, harness.owner, harness.projectId, "Lifecycle parent");
  const childId = await createItem(server, harness.owner, harness.projectId, "Lifecycle child");
  const richCreate = await authedFetch(server, harness.owner, `${base}/create`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      title: "Rich lifecycle issue",
      type: "Issue",
      priority: "1",
      description: "Every supported create field",
      tags: "coverage,route",
      parent: parentId,
      deadline: "2026-12-31",
      assignee: "route-owner",
      sprint: "sprint-1",
      release: "release-1",
      estimate: "30",
      body: "Detailed issue body",
      acceptanceCriteria: "All fields persist",
      reporter: "route-reporter",
      component: "http",
      severity: "medium",
      risk: "medium",
      goal: "goal-1",
      objective: "objective-1",
      environment: "test",
      "blocked-by": parentId,
      "blocked-reason": "fixture dependency",
      "repro-steps": "Run the route test",
      "expected-result": "Fields persist",
      "actual-result": "Pending assertion",
      reviewer: "route-reviewer",
      confidence: "high",
      "why-now": "Coverage mandate",
      value: "Regression protection",
      impact: "Safer collaboration",
      outcome: "Observable lifecycle",
      "definition-of-ready": "Fixture prepared",
    }),
  });
  const richId = await createdItemId(richCreate);
  const richGet = await authedFetch(server, harness.owner, `${base}/get/${richId}`);
  assert.equal(richGet.status, 200);
  assert.match(await richGet.text(), /Every supported create field/);

  const invalidCursor = await authedFetch(server, harness.owner, `${base}/list?after=not%2Ba%2Bcursor`);
  assert.equal(invalidCursor.status, 400);
  assert.deepEqual(await invalidCursor.json(), {
    error: "Pagination cursor must be a valid base64url token.",
    items: [],
  });
  const oversizedCursor = await authedFetch(
    server,
    harness.owner,
    `${base}/list-all?after=${"x".repeat(2_049)}`,
  );
  assert.equal(oversizedCursor.status, 400);

  const listed = await authedFetch(
    server,
    harness.owner,
    `${base}/list?status=open&type=Task&limit=10&priority=2&sprint=s1&release=r1&assignee=nobody`,
  );
  assert.equal(listed.status, 200);
  const unfiltered = await authedFetch(server, harness.owner, `${base}/list`);
  assert.equal(unfiltered.status, 200);
  const all = await authedFetch(server, harness.owner, `${base}/list-all?type=Task&limit=1`);
  assert.equal(all.status, 200);
  const allBody = await all.json() as { items?: Array<{ id: string }>; next_cursor?: string };
  assert.equal(allBody.items?.length, 1);
  assert.ok(allBody.next_cursor, "two visible Task items with limit=1 must page");
  const nextPage = await authedFetch(
    server,
    harness.owner,
    `${base}/list-all?type=Task&limit=1&after=${encodeURIComponent(allBody.next_cursor)}`,
  );
  assert.equal(nextPage.status, 200, `${allBody.next_cursor}: ${await nextPage.clone().text()}`);
  const nextBody = await nextPage.json() as { items?: Array<{ id: string }> };
  assert.equal(nextBody.items?.length, 1);
  assert.notEqual(nextBody.items?.[0]?.id, allBody.items?.[0]?.id);
  const unfilteredAll = await authedFetch(server, harness.owner, `${base}/list-all`);
  assert.equal(unfilteredAll.status, 200);
  const searched = await authedFetch(server, harness.owner, `${base}/search?q=Lifecycle`);
  assert.equal(searched.status, 200);
  assert.equal((await searched.json() as { count?: number }).count, 3);

  const updated = await authedFetch(server, harness.editor, `${base}/update/${childId}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      title: "Lifecycle updated",
      description: "Updated through HTTP",
      priority: "1",
      tags: "coverage,collaboration",
      body: "Lifecycle body",
      author: "route-test",
      message: "exercise update flags",
    }),
  });
  assert.equal(updated.status, 200, await updated.clone().text());

  const fetched = await authedFetch(server, harness.owner, `${base}/get/${childId}`);
  assert.equal(fetched.status, 200);
  assert.match(await fetched.text(), /Lifecycle updated/);
  const missingGet = await authedFetch(server, harness.owner, `${base}/get/co-does-not-exist`);
  assert.equal(missingGet.status, 404);

  const comment = await authedFetch(server, harness.owner, `${base}/comments/${childId}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ text: "Observable comment" }),
  });
  assert.equal(comment.status, 201, await comment.clone().text());
  const comments = await authedFetch(server, harness.editor, `${base}/comments/${childId}`);
  assert.equal(comments.status, 200);
  assert.match(await comments.text(), /Observable comment/);

  const note = await authedFetch(server, harness.owner, `${base}/notes/${childId}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ text: "Observable note" }),
  });
  assert.equal(note.status, 201, await note.clone().text());
  const notes = await authedFetch(server, harness.editor, `${base}/notes/${childId}`);
  assert.equal(notes.status, 200);
  assert.match(await notes.text(), /Observable note/);

  const append = await authedFetch(server, harness.owner, `${base}/append/${childId}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ text: "Appended body text" }),
  });
  assert.equal(append.status, 200, await append.clone().text());
  const history = await authedFetch(server, harness.editor, `${base}/history/${childId}`);
  assert.equal(history.status, 200);
  assert.match(await history.text(), /exercise update flags/);

  const addDependency = await authedFetch(server, harness.owner, `${base}/deps/${childId}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ targetId: parentId, rel: "depends-on" }),
  });
  assert.equal(addDependency.status, 201, await addDependency.clone().text());
  const dependencies = await authedFetch(server, harness.editor, `${base}/deps/${childId}`);
  assert.equal(dependencies.status, 200);
  assert.match(await dependencies.text(), new RegExp(parentId));
  const removeDependency = await authedFetch(server, harness.owner, `${base}/deps/${childId}`, {
    method: "DELETE",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ targetId: parentId, rel: "depends-on" }),
  });
  assert.equal(removeDependency.status, 200, await removeDependency.clone().text());

  const addRelation = await authedFetch(server, harness.owner, `${base}/rel`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ from: childId, to: parentId, type: "related-to" }),
  });
  assert.equal(addRelation.status, 201, await addRelation.clone().text());
  const removeRelation = await authedFetch(server, harness.owner, `${base}/rel`, {
    method: "DELETE",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ from: childId, to: parentId, type: "related-to" }),
  });
  assert.equal(removeRelation.status, 200, await removeRelation.clone().text());

  for (const route of [
    "context?depth=brief",
    "context?depth=unsupported",
    "activity?limit=5",
    "activity",
    "stats",
    "aggregate",
    "calendar",
    "health",
  ]) {
    const response = await authedFetch(server, harness.editor, `${base}/${route}`);
    assert.equal(response.status, 200, `${route}: ${await response.clone().text()}`);
  }

  const missingReason = await authedFetch(server, harness.owner, `${base}/close/${childId}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({}),
  });
  assert.equal(missingReason.status, 400);
  const closed = await authedFetch(server, harness.owner, `${base}/close/${childId}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ reason: "Lifecycle complete" }),
  });
  assert.equal(closed.status, 200, await closed.clone().text());
  const deleted = await authedFetch(server, harness.owner, `${base}/delete/${parentId}`, { method: "DELETE" });
  assert.equal(deleted.status, 200, await deleted.clone().text());

  const absentBase = "/api/projects/00000000-0000-4000-8000-000000000000/pm";
  const absentRoutes: ReadonlyArray<{ method: string; path: string; body?: Record<string, unknown> }> = [
    { method: "GET", path: "schema" },
    { method: "GET", path: "list" },
    { method: "GET", path: "list-all" },
    { method: "GET", path: "board" },
    { method: "GET", path: "search?q=x" },
    { method: "POST", path: "create", body: { title: "x" } },
    { method: "GET", path: `get/${childId}` },
    { method: "PATCH", path: `update/${childId}`, body: { title: "x" } },
    { method: "POST", path: `close/${childId}`, body: { reason: "x" } },
    { method: "DELETE", path: `delete/${childId}` },
    { method: "POST", path: `comments/${childId}`, body: { text: "x" } },
    { method: "GET", path: `comments/${childId}` },
    { method: "POST", path: `notes/${childId}`, body: { text: "x" } },
    { method: "GET", path: `notes/${childId}` },
    { method: "GET", path: "context" },
    { method: "GET", path: "activity" },
    { method: "GET", path: "stats" },
    { method: "GET", path: "aggregate" },
    { method: "GET", path: "calendar" },
    { method: "GET", path: "calendar.ics" },
    { method: "GET", path: "health" },
    { method: "POST", path: `append/${childId}`, body: { text: "x" } },
    { method: "GET", path: `history/${childId}` },
    { method: "GET", path: `deps/${childId}` },
    { method: "POST", path: `deps/${childId}`, body: { targetId: parentId } },
    { method: "DELETE", path: `deps/${childId}`, body: { targetId: parentId } },
    { method: "POST", path: "rel", body: { from: childId, to: parentId } },
    { method: "DELETE", path: "rel", body: { from: childId, to: parentId } },
    { method: "GET", path: "presence" },
  ];
  for (const route of absentRoutes) {
    const response = await authedFetch(server, harness.owner, `${absentBase}/${route.path}`, {
      method: route.method,
      headers: route.body ? { "content-type": "application/json" } : undefined,
      body: route.body ? JSON.stringify(route.body) : undefined,
    });
    assert.equal(response.status, 404, `${route.method} ${route.path}: ${await response.clone().text()}`);
  }

  const presence = await authedFetch(server, harness.owner, `${base}/presence`);
  assert.equal(presence.status, 200);
  assert.deepEqual(await presence.json(), { users: [] });

  const missingItem = "co-does-not-exist";
  const failedMutations: ReadonlyArray<{ method: string; path: string; body?: Record<string, unknown> }> = [
    { method: "PATCH", path: `update/${missingItem}`, body: { title: "never written" } },
    { method: "POST", path: `close/${missingItem}`, body: { reason: "not found" } },
    { method: "DELETE", path: `delete/${missingItem}` },
    { method: "POST", path: `comments/${missingItem}`, body: { text: "not written" } },
    { method: "POST", path: `notes/${missingItem}`, body: { text: "not written" } },
    { method: "POST", path: `append/${missingItem}`, body: { text: "not written" } },
    { method: "POST", path: `deps/${missingItem}`, body: { targetId: parentId } },
  ];
  for (const mutation of failedMutations) {
    const response = await authedFetch(server, harness.owner, `${base}/${mutation.path}`, {
      method: mutation.method,
      headers: mutation.body ? { "content-type": "application/json" } : undefined,
      body: mutation.body ? JSON.stringify(mutation.body) : undefined,
    });
    assert.ok(response.status >= 400, `${mutation.method} ${mutation.path} must fail for a missing item`);
  }

  for (const invalid of [
    { path: `comments/${childId}`, body: { text: "" } },
    { path: `notes/${childId}`, body: { text: "" } },
    { path: `append/${childId}`, body: { text: "" } },
    { path: `deps/${childId}`, body: {} },
    { path: "rel", body: { from: childId } },
  ]) {
    const response = await authedFetch(server, harness.owner, `${base}/${invalid.path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(invalid.body),
    });
    assert.equal(response.status, 400, `${invalid.path}: ${await response.clone().text()}`);
  }
});

test("a close announcement cannot relabel or receipt another writer's committed version", { timeout: 30_000 }, async (t) => {
  const { harness, server, streams } = await setupLiveCollabTest(t, "owner");
  const itemId = await createItem(server, harness.owner, harness.projectId, "Correlated close");
  const dir = path.dirname(path.dirname(harness.pmRoot));
  const announced: SSEEvent[] = [];
  const closeReceipt = deferred<void>();
  configureProjectEventPublisher(async (projectId, event) => { if (projectId === harness.projectId && event.data !== null && typeof event.data === "object" && "itemId" in event.data && event.data.itemId === itemId) { announced.push(event); if (event.type === "item-closed") closeReceipt.resolve(); } });
  t.after(() => configureProjectEventPublisher(null));
  const query = pool.query.bind(pool);
  let raced = false;
  let racing: Promise<unknown> | undefined;
  // Scheduling seam only: every SQL statement still executes on real PostgreSQL,
  // and the competing writer is a separate pinned CLI process, never an SDK mock.
  t.mock.method(pool, "query", async (sql: string, values: unknown[]) => {
    if (!raced && sql.startsWith("SELECT display_name FROM pm_users")) {
      raced = true;
      racing = capacityPm(dir, ["update", itemId, "--title", "Independent update", "--author", "synthetic-other-writer"]);
      await racing;
    }
    return query(sql, values);
  });
  const response = await authedFetch(server, harness.editor, `/api/projects/${harness.projectId}/pm/close/${itemId}`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ reason: "Synthetic completion" }),
  });
  assert.equal(response.status, 200, await response.text());
  assert.equal(raced, true);
  // The close acknowledgement is detached after the commit, so the competing writer
  // and the receipt scan both settle after the response; await each before reading history.
  await waitForProbe("competing writer commit", racing!);
  await waitForProbe("detached close receipt", closeReceipt.promise);
  const page = await listMutationEvents({ pmRoot: harness.pmRoot, item: itemId, full: true });
  const close = page.events.find((event) => event.type === "close")!;
  const other = page.events.find((event) => event.author === "synthetic-other-writer")!;
  assert.ok(close.entry?.agent_episode?.id, "the command must return a durable invocation correlation");
  assert.ok(other);
  assert.notEqual(mutationEventIdentity(close), mutationEventIdentity(other));
  assert.deepEqual(announced.map((event) => ({ id: event.id, type: event.type })), [{ id: mutationEventIdentity(close), type: "item-closed" }]);
  deliverProjectEvent(harness.projectId, mutationSSEEvent(other));
  const observer = streams[0]!;
  await observer.waitFor((events) => events.some((event) => event.type === "workspace-changed" && event.data.author === "synthetic-other-writer"));
  assert.equal(observer.events.filter((event) => event.type === "item-closed" && event.data.itemId === itemId).length, 1);
});
