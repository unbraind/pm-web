import assert from 'node:assert/strict';
import { cp, mkdtemp, rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { PmClient } from '@unbrained/pm-cli/sdk';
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
    const moved = pmRoot + '-previous';
    await assert.rejects(buildResumePacket(pmRoot, binding, { cursor: direct.cursor }, authorize, async step => {
      if (step === 'before-final-authorization') {
        await rename(pmRoot, moved);
        await cp(moved, pmRoot, { recursive: true });
      }
    }), { code: 'reorientation_required' });
    await assert.rejects(buildResumePacket(pmRoot, binding, { cursor: direct.cursor }, authorize), { code: 'reorientation_required' });
  } finally { await rm(cwd, { force: true, recursive: true }); }
});
