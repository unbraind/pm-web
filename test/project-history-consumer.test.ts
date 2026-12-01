import assert from 'node:assert/strict';
import { access, cp, mkdtemp, readFile, rename, rm, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { EXIT_CODE, getHistoryPath, PmClient, readSettings } from '@unbrained/pm-cli/sdk';
import { bindDirectoryHistory, directoryHistoryEntries, directoryTimeline, directoryTimelineWindow, HISTORY_READ_BYTES, HistoryReadLimitError, readDirectoryHistory, RESUME_EVENT_LIMIT } from '../dist/services/project-history.js';
import { buildResumePacket } from '../dist/services/resume-packets.js';
import { readItemHistoryPage } from '../dist/services/item-history.js';

/** Keep the same real no-Git SDK workspace contract across both package managers. */
async function seededHistory(t: TestContext) {
  const cwd = await mkdtemp(path.join(tmpdir(), 'bounded-history-'));
  t.after(() => rm(cwd, { force: true, recursive: true }));
  const pmRoot = path.join(cwd, '.agents', 'pm');
  const pm = new PmClient({ cwd, pmRoot, noExtensions: true });
  await pm.init('pack', { defaults: true, agentGuidance: 'skip' });
  const first = (await pm.create({ type: 'Task', id: 'pack-first', title: 'First' })).item.id;
  const second = (await pm.create({ type: 'Task', id: 'pack-second', title: 'Second' })).item.id;
  const binding = { project: 'project', principal: 'viewer', id: 'packet', revision: 'one' };
  const scope = { ...binding, agent: 'reader', publisher: 'owner', updatedAt: '', consent: true as const, items: [first, second], question: 'What changed?', receipts: [], gaps: [], viewers: ['viewer'] };
  return { pmRoot, pm, first, second, binding, scope };
}

test('installed history reader preserves physical versions and refuses cursors from another binding', async t => {
  const { pmRoot, pm, first, binding, scope: selected } = await seededHistory(t);
  const reader = {
    historyScope: 'first',
    entries: (id: string) => directoryHistoryEntries(pmRoot, id),
    readEntries: (id: string, budget: Parameters<typeof readDirectoryHistory>[2]) => readDirectoryHistory(pmRoot, id, budget),
    timeline: (id: string) => directoryTimeline(pmRoot, id),
    timelineWindow: (id: string, limit: number, before?: number) => directoryTimelineWindow(pmRoot, id, limit, before),
  };
  const scope = { ...selected, items: [first] };
  const authorize = async () => scope;
  const baseline = await buildResumePacket(reader, binding, {}, authorize);
  await pm.update(first, { title: 'Changed' });
  const delta = await buildResumePacket(reader, binding, { cursor: baseline.cursor }, authorize);
  assert.deepEqual(delta.changes.map(row => [row.item, row.version]), [[first, 2]]);
  const page = await readItemHistoryPage(reader, 'first', binding.project, { limit: '1' });
  assert.deepEqual(page.history.map(row => [row.action, row.index]), [['update', 2]]);
  assert.ok(page.next_cursor);
  const previous = await readItemHistoryPage(reader, 'first', binding.project, { cursor: page.next_cursor });
  assert.deepEqual(previous.history.map(row => row.index), [1]);
  const replacement = { ...reader, historyScope: 'replacement' };
  await assert.rejects(readItemHistoryPage(replacement, 'first', binding.project, { cursor: page.next_cursor }), { code: 'invalid_history_cursor' });
  await assert.rejects(buildResumePacket(replacement, binding, { cursor: delta.cursor }, authorize), { code: 'reorientation_required' });
  const direct = await buildResumePacket(pmRoot, binding, {}, authorize);
  assert.equal(direct.receipt.baselineEvents, 2);
  const settings = path.join(pmRoot, 'settings.json');
  await rename(settings, settings + '.retained');
  await assert.rejects(buildResumePacket(pmRoot, binding, {}, authorize), { code: 'tracker_not_initialized' });
  await assert.rejects(reader.entries(first), { code: 'tracker_not_initialized' });
  for (const id of [first, '_workspace']) {
    await assert.rejects(reader.timeline(id), { code: 'tracker_not_initialized' });
  }
  await rename(settings + '.retained', settings);
  const stream = getHistoryPath(pmRoot, first);
  const raw = await readFile(stream, 'utf8');
  const damaged = JSON.stringify({ ts: '2026-01-01T00:00:00Z', op: 'update', author: 'history-fixture', patch: [{ op: 'invented', path: '/title' }] });
  await writeFile(stream, raw + damaged + '\n');
  await assert.rejects(buildResumePacket(pmRoot, binding, {}, authorize), /Invalid history entry/);
  await writeFile(stream, raw);
  let atFinalConsent = false;
  const replaceDuringConsent = async () => {
    if (atFinalConsent) {
      const original = pmRoot + '-at-consent';
      await rename(pmRoot, original);
      await cp(original, pmRoot, { recursive: true });
    }
    return scope;
  };
  await assert.rejects(buildResumePacket(pmRoot, binding, {}, replaceDuringConsent, async step => {
    if (step === 'before-final-authorization') atFinalConsent = true;
  }), { code: 'reorientation_required' });
  const rebound = await buildResumePacket(pmRoot, binding, {}, authorize);
  const moved = pmRoot + '-previous';
  await assert.rejects(buildResumePacket(pmRoot, binding, { cursor: rebound.cursor }, authorize, async step => {
    if (step === 'before-final-authorization') {
      await rename(pmRoot, moved);
      await cp(moved, pmRoot, { recursive: true });
    }
  }), { code: 'reorientation_required' });
  await assert.rejects(buildResumePacket(pmRoot, binding, { cursor: rebound.cursor }, authorize), { code: 'reorientation_required' });
  await assert.rejects(buildResumePacket(pmRoot, binding, {}, authorize, async step => {
    if (step === 'before-final-authorization') await rename(pmRoot, pmRoot + '-removed');
  }), { code: 'reorientation_required' });
});

test('resume refuses a shared event or byte budget before decoding oversized history', async t => {
  const { pmRoot, first, second, binding, scope } = await seededHistory(t);
  const a = getHistoryPath(pmRoot, first), b = getHistoryPath(pmRoot, second);
  const row = JSON.stringify({ ts: '2026-01-01T00:00:00Z', op: 'update', author: 'history-fixture', patch: [] }) + '\n';
  const unavailable = { code: 'unavailable', status: 503 };
  const authorize = async () => scope;
  await writeFile(a, row.repeat(RESUME_EVENT_LIMIT - 1));
  await writeFile(b, row);
  assert.equal((await buildResumePacket(pmRoot, binding, {}, authorize)).receipt.baselineEvents, RESUME_EVENT_LIMIT);
  // The first excess row is corrupt. A full-stream read would decode it and throw a JSON error.
  await writeFile(b, row + 'unread corrupt tail');
  await assert.rejects(buildResumePacket(pmRoot, binding, {}, authorize), unavailable);
  await writeFile(a, row);
  await truncate(b, HISTORY_READ_BYTES - Buffer.byteLength(row) + 1);
  await assert.rejects(buildResumePacket(pmRoot, binding, {}, authorize), unavailable);
});

test('timeline certifies a single bounded window with physical indices and an older anchor', async t => {
  const { pmRoot, first, binding } = await seededHistory(t);
  const stream = getHistoryPath(pmRoot, first);
  const row = (index: number) => JSON.stringify({
    ts: '2026-01-01T00:00:00Z', op: 'update', author: 'history-fixture',
    patch: [{ op: 'add', path: '/note', value: index === 1 ? 'å'.repeat(40_000) : index }],
    message: String(index),
  });
  const extent = 1027;
  await writeFile(stream, Array.from({ length: extent }, (_, i) => row(i + 1)).join('\r\n'));
  const timelineWindow = (id: string, limit: number, before?: number) => directoryTimelineWindow(pmRoot, id, limit, before);
  const reader = { historyScope: 'bounded', timelineWindow };
  const head = await readItemHistoryPage(reader, first, binding.project, { limit: '1' });
  assert.equal(head.history[0].index, extent);
  assert.ok(head.next_cursor);
  await writeFile(stream, '\n' + row(extent + 1), { flag: 'a' });
  const older = await readItemHistoryPage(reader, first, binding.project, { limit: '1', cursor: head.next_cursor });
  assert.deepEqual(older.history.map(({ index, message }) => [index, message]), [[extent - 1, String(extent - 1)]]);
  const snapshot = await timelineWindow(first, 1, extent);
  assert.equal(snapshot.total, extent + 1);
  assert.deepEqual(snapshot.entries.map(({ index }) => index), [extent - 1, extent]);
  const earliest = await timelineWindow(first, 1, 1);
  assert.equal(earliest.entries[0].entry.patch[0].value, 'å'.repeat(40_000));
  // An over-limit extent must refuse before inspecting a deliberately corrupt first byte.
  await writeFile(stream, 'invalid');
  await truncate(stream, HISTORY_READ_BYTES + 1);
  await assert.rejects(readItemHistoryPage(reader, first, binding.project, { limit: '1' }), HistoryReadLimitError);
});

test('all authoritative directory readers require operands for each patch operation', async t => {
  const { pmRoot, first } = await seededHistory(t);
  const stream = getHistoryPath(pmRoot, first);
  const readers = [
    () => directoryHistoryEntries(pmRoot, first),
    () => directoryTimeline(pmRoot, first),
    () => directoryTimelineWindow(pmRoot, first, 1),
  ];
  for (const op of ['copy', 'move', 'add', 'replace', 'test', 'remove']) {
    const row = { ts: '2026-01-01T00:00:00Z', op: 'update', author: 'history-fixture' };
    const operands = op === 'copy' || op === 'move' ? { from: '/previous' } : op === 'remove' ? {} : { value: null };
    await writeFile(stream, JSON.stringify({ ...row, patch: [{ op, path: '/note', ...operands }] }) + '\n');
    for (const read of readers) await read();
    if (op === 'remove') continue;
    await writeFile(stream, JSON.stringify({ ...row, patch: [{ op, path: '/note' }] }) + '\n');
    for (const read of readers) await assert.rejects(read(), /Invalid history entry/, op);
  }
});

test('resume checks consent after asynchronous local storage admission', async t => {
  const { pmRoot, binding, scope } = await seededHistory(t);
  const actual = await bindDirectoryHistory(pmRoot);
  let consent = true;
  const reader = {
    ...actual,
    async assertCurrent() {
      await actual.assertCurrent();
      consent = false;
    },
  };
  await assert.rejects(buildResumePacket(reader, binding, {}, async () => {
    if (!consent) throw new Error('consent revoked during storage admission');
    return scope;
  }), /consent revoked during storage admission/);
});

test('installed timeline readers preserve strict missing-stream classification', async t => {
  const { pmRoot, first } = await seededHistory(t);
  const config = await readSettings(pmRoot);
  config.history.missing_stream = 'strict_error';
  await writeFile(path.join(pmRoot, 'settings.json'), JSON.stringify(config));
  const file = getHistoryPath(pmRoot, first);
  await rename(file, file + '.retained');
  for (const read of [() => directoryTimeline(pmRoot, first), () => directoryTimelineWindow(pmRoot, first, 1)]) {
    await assert.rejects(read(), { exitCode: EXIT_CODE.NOT_FOUND });
    await assert.rejects(access(file), { code: 'ENOENT' });
  }
});
