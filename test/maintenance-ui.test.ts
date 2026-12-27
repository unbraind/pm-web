import assert from "node:assert/strict";
import test from "node:test";
import { renderCapabilityWarning, renderMaintenanceRequirement, requireMaintenanceCapability } from "../public/src/views/maintenance.ts";
import { renderDedupeAuditView, renderNormalizeView } from "../public/src/views/reports.ts";
import { renderCommentsAuditView } from "../public/src/views/comments-audit.ts";
import { renderSearchView } from "../public/src/views/search.ts";
import { renderPackageCard } from "../public/src/views/packages.ts";
import { state } from "../public/src/state.js";
import { findCatalogEntry } from "../src/services/package-catalog.ts";

test("disabled maintenance requirements escape text and expose package navigation only to editors", () => {
  const capability = { available: false, provider: "pm-governance-audit", hint: "Ask an editor <safely>" };
  const viewer = renderMaintenanceRequirement(capability);
  assert.match(viewer, /disabled>Requires pm-governance-audit/);
  assert.match(viewer, /&lt;safely&gt;/);
  assert.doesNotMatch(viewer, /showView|Install \/ enable/);
  const editor = renderMaintenanceRequirement({ ...capability, installAction: { method: "POST", url: "/api/projects/fixture/extensions/pm-governance-audit/install" } });
  assert.match(editor, /Install \/ enable in Packages/);
  assert.match(editor, /showView\('packages'\)/);
  const local = renderMaintenanceRequirement({ ...capability, installAction: { method: "POST", url: "/x" } }, true);
  assert.match(local, /<code>pm package install governance-audit --project<\/code>/, "a local board has no Packages page");
  assert.doesNotMatch(local, /showView/);
  assert.equal(renderCapabilityWarning({ status: "available" }), "");
  const warning = renderCapabilityWarning({ status: "unavailable", error: { code: "capabilities_unavailable", message: "Retry <safely>" } });
  assert.match(warning, /role="status"/);
  assert.match(warning, /Retry &lt;safely&gt;/);
  assert.doesNotMatch(warning, /<safely>/);
});

test("maintenance views check capabilities before running and suppress unavailable actions", async (t) => {
  const globals = globalThis as unknown as Record<string, unknown>;
  const previousDocument = globals.document;
  const previousFetch = globalThis.fetch;
  const previousProject = state.currentProject;
  t.after(() => {
    globals.document = previousDocument;
    globalThis.fetch = previousFetch;
    state.currentProject = previousProject;
  });
  const ids = ["content-normalize", "normalize-content", "content-dedupe", "dedupe-content", "content-comments-audit", "comments-audit-content", "content-search", "reindex-capability"];
  const elements = new Map(ids.map((id) => [id, { id, innerHTML: "", querySelector: () => null }]));
  globals.document = { cookie: "", documentElement: { classList: { contains: () => false } }, getElementById: (id: string) => elements.get(id) ?? null };
  state.currentProject = { id: "fixture", name: "Fixture" } as NonNullable<typeof state.currentProject>;
  const requests: string[] = [];
  let available = false;
  let editable = false;
  let fail = false;
  globalThis.fetch = async (input) => {
    requests.push(String(input));
    assert.ok(String(input).endsWith("/extensions"), "no unavailable maintenance command may run");
    if (fail) return new Response(JSON.stringify({ error: "Temporary read failure" }), { status: 503 });
    const capability = { available, provider: "pm-governance-audit", hint: "Ask an editor" };
    return new Response(JSON.stringify({ canManagePackages: editable, maintenance: {
      normalize: capability, "dedupe-audit": capability, "comments-audit": capability, reindex: { ...capability, provider: "pm-search-advanced" },
    } }));
  };
  await renderNormalizeView();
  await renderDedupeAuditView();
  await renderCommentsAuditView();
  renderSearchView();
  await new Promise<void>((resolve) => { setTimeout(resolve, 65); });
  assert.equal(requests.length, 4);
  for (const id of ["normalize-content", "dedupe-content", "comments-audit-content", "reindex-capability"]) {
    assert.match(elements.get(id)!.innerHTML, /disabled>Requires pm-/);
    assert.doesNotMatch(elements.get(id)!.innerHTML, /Install \/ enable|reindexProject|Nothing to change|same title/);
  }
  const target = elements.get("normalize-content")! as unknown as HTMLElement;
  available = true;
  assert.equal(await requireMaintenanceCapability(target, "normalize"), false);
  assert.match(target.innerHTML, /edit permission/);
  assert.equal(await requireMaintenanceCapability(target, "comments-audit"), true);
  assert.equal(await requireMaintenanceCapability(target, "dedupe-audit"), true, "a reader may look for duplicates");
  editable = true;
  assert.equal(await requireMaintenanceCapability(target, "normalize"), true);
  fail = true;
  assert.equal(await requireMaintenanceCapability(target, "normalize"), false);
  assert.match(target.innerHTML, /Cannot check provider availability/);
});

test("bundled catalog cards offer install to managers and omit all package actions for viewers", () => {
  const entry = findCatalogEntry("pm-search-advanced");
  assert.ok(entry);
  const row = { ...entry, installed: false, active: false, enabled: false, runtimeActive: false,
    version: null, activationStatus: null, managed: false, sourceKind: null };
  assert.match(renderPackageCard(row), /data-pkg-action="install"/);
  assert.doesNotMatch(renderPackageCard(row), /npmjs.com|unreleasedBadge/);
  assert.doesNotMatch(renderPackageCard({ ...row, installed: true, active: true, enabled: true }, false), /data-pkg-action/);
});
