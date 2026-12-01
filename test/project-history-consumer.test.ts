import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { getHistoryPath, PmClient } from '@unbrained/pm-cli/sdk';
import { directoryHistoryEntries, directoryTimeline } from '../dist/services/project-history.js';
import { buildResumePacket } from '../dist/services/resume-packets.js';
import { readItemHistoryPage } from '../dist/services/item-history.js';

test('installed history reader preserves physical versions and refuses cursors from another binding', async () => {
  const cwd = await mkdtemp(path.join(tmpdir(), 'history-consumer-'));
  try {
    const pmRoot = path.join(cwd, '.agents', 'pm');
    const pm = new PmClient({ cwd, pmRoot, noExtensions: true });
    await pm.init('pack', { defaults: true, agentGuidance: 'skip' });
    const { item } = await pm.create({ type: 'Task', id: 'pack-selected', title: 'Selected' });
    const reader = { historyScope: 'first', entries: (id: string) => directoryHistoryEntries(pmRoot, id), timeline: (id: string) => directoryTimeline(pmRoot, id) };
    const binding = { project: 'project', principal: 'viewer', id: 'packet', revision: 'one' };
    const scope = { ...binding, agent: 'reader', publisher: 'owner', updatedAt: '', consent: true as const, items: [item.id], question: 'What changed?', receipts: [], gaps: [], viewers: ['viewer'] };
    const authorize = async () => scope;
    const baseline = await buildResumePacket(reader, binding, {}, authorize);
    await pm.update(item.id, { title: 'Changed' });
    const delta = await buildResumePacket(reader, binding, { cursor: baseline.cursor }, authorize);
    assert.deepEqual(delta.changes.map(row => [row.item, row.version]), [[item.id, 2]]);
    const page = await readItemHistoryPage(reader, 'selected', binding.project, { limit: '1' });
    assert.deepEqual(page.history.map(row => [row.action, row.index]), [['update', 2]]);
    assert.ok(page.next_cursor);
    const previous = await readItemHistoryPage(reader, 'selected', binding.project, { cursor: page.next_cursor });
    assert.deepEqual(previous.history.map(row => row.index), [1]);
    const replacement = { ...reader, historyScope: 'replacement' };
    await assert.rejects(readItemHistoryPage(replacement, 'selected', binding.project, { cursor: page.next_cursor }), { code: 'invalid_history_cursor' });
    await assert.rejects(buildResumePacket(replacement, binding, { cursor: delta.cursor }, authorize), { code: 'reorientation_required' });
    const direct = await buildResumePacket(pmRoot, binding, {}, authorize);
    assert.equal(direct.receipt.baselineEvents, 2);
    const settings = path.join(pmRoot, 'settings.json');
    await rename(settings, settings + '.retained');
    await assert.rejects(buildResumePacket(pmRoot, binding, {}, authorize), { code: 'tracker_not_initialized' });
    await assert.rejects(reader.entries(item.id), { code: 'tracker_not_initialized' });
    for (const id of [item.id, '_workspace']) {
      await assert.rejects(reader.timeline(id), { code: 'tracker_not_initialized' });
    }
    await rename(settings + '.retained', settings);
    const stream = getHistoryPath(pmRoot, item.id);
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
  } finally { await rm(cwd, { force: true, recursive: true }); }
});
