import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import fs, { access, appendFile, mkdir, readFile, rename, symlink, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { pool } from '../src/db.ts';
import { ItemHistoryError, itemHistoryLimit, normalizeItemHistory, readItemHistoryPage, type ItemHistoryPage } from '../src/services/item-history.ts';
import { ItemHistoryError as BuiltHistoryError, readItemHistoryPage as readBuiltHistoryPage } from '../dist/services/item-history.js';
import { authedRequest, startEphemeralServer } from './helpers/ephemeral-server.ts';
import { itemHistoryHarness } from './helpers/item-history-harness.ts';
import { runPm, EXIT_CODE, type PmRunResult } from '../src/services/pm-runner.ts';
import { signToken } from '../src/auth.ts';

after(() => pool.end());

test('production history harness blocks cookie CSRF and accepts a token bootstrapped by the real client path', async () => {
  const h = await itemHistoryHarness();
  const server = await startEphemeralServer(h.app);
  try {
    const session = `pm_token=${signToken({ userId: h.owner, email: 'history@example.test' })}`;
    const before = await readFile(path.join(h.pmRoot, 'history', `${h.itemId}.jsonl`), 'utf8');
    const missing = await fetch(server.url(`/api/projects/${h.project}/pm/comments/${h.itemId}`), { method: 'POST', headers: { cookie: session, 'content-type': 'application/json' }, body: JSON.stringify({ text: 'Must not be written' }) });
    assert.equal(missing.status, 403);
    assert.equal(await readFile(path.join(h.pmRoot, 'history', `${h.itemId}.jsonl`), 'utf8'), before);
    const bootstrap = await fetch(server.url('/api/auth/me'), { headers: { cookie: session } });
    assert.equal(bootstrap.status, 200);
    const csrfCookie = bootstrap.headers.getSetCookie().find(cookie => cookie.startsWith('csrf_token='))?.split(';')[0];
    const token = bootstrap.headers.get('x-csrf-token');
    assert.ok(csrfCookie && token); assert.equal(csrfCookie, `csrf_token=${token}`);
    const cookie = `${session}; ${csrfCookie}`;
    const refusals: Record<string, string>[] = [
      { cookie, 'x-csrf-token': 'wrong-token' },
      { cookie, 'x-csrf-token': token, 'sec-fetch-site': 'cross-site', origin: 'https://foreign.example.test' },
      { cookie, 'x-csrf-token': token, 'sec-fetch-site': 'same-site', origin: 'https://sibling.example.test' },
    ];
    for (const headers of refusals) {
      const refused = await fetch(server.url(`/api/projects/${h.project}/pm/comments/${h.itemId}`), { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify({ text: 'Must not be written' }) });
      assert.equal(refused.status, 403);
      assert.equal(await readFile(path.join(h.pmRoot, 'history', `${h.itemId}.jsonl`), 'utf8'), before);
    }
    const accepted = await fetch(server.url(`/api/projects/${h.project}/pm/comments/${h.itemId}`), { method: 'POST', headers: { cookie, 'x-csrf-token': token, 'content-type': 'application/json', origin: server.url('/') }, body: JSON.stringify({ text: 'Comment through production CSRF protection' }) });
    assert.equal(accepted.status, 201, await accepted.text());
    const comments = await fetch(server.url(`/api/projects/${h.project}/pm/comments/${h.itemId}`), { headers: { cookie } });
    assert.equal(comments.status, 200); assert.match(await comments.text(), /Comment through production CSRF protection/);
  } finally { await server.close(); await h.cleanup(); }
});

test('authorized real non-git route returns chronological panel data ending in close without git on PATH', async () => {
  const h = await itemHistoryHarness();
  const previousPath = process.env.PATH;
  try {
    await assert.rejects(access(path.join(h.cwd, '.git')));
    const bin = path.join(h.root, 'bin'); await mkdir(bin); await symlink(process.execPath, path.join(bin, 'node'));
    process.env.PATH = bin;
    const response = await authedRequest(h.app, 'GET', `/api/projects/${h.project}/pm/history/${h.itemId}`, h.owner);
    assert.equal(response.status, 200);
    const page = JSON.parse(response.text) as ItemHistoryPage;
    assert.equal(page.history.length, 4);
    assert.deepEqual(page.history.map(row => row.action), ['create', 'update', 'update', 'close']);
    assert.equal(page.order, 'oldest_first');
    assert.equal(page.history[1].message, 'exercise update flags');
    assert.ok(page.history.every(row => row.timestamp && row.author && row.index));
    assert.equal(page.history.at(-1)?.action, 'close');
    assert.equal(page.has_more, false); assert.equal(page.next_cursor, null);
    const denied = await authedRequest(h.app, 'GET', `/api/projects/${h.project}/pm/history/${h.itemId}`, '55555555-5555-4551-8555-555555555555');
    assert.equal(denied.status, 404);
    const server = await startEphemeralServer(h.app);
    try { assert.equal((await fetch(server.url(`/api/projects/${h.project}/pm/history/${h.itemId}`))).status, 401); }
    finally { await server.close(); }
  } finally { if (previousPath === undefined) delete process.env.PATH; else process.env.PATH = previousPath; await h.cleanup(); }
});

test('bounded route pages cover older entries without duplicates while new writes append', async () => {
  const h = await itemHistoryHarness();
  try {
    const base = `/api/projects/${h.project}/pm/history/${h.itemId}`;
    const first = JSON.parse((await authedRequest(h.app, 'GET', `${base}?limit=2`, h.owner)).text) as ItemHistoryPage;
    assert.deepEqual(first.history.map(row => row.index), [3, 4]); assert.equal(first.has_more, true); assert.ok(first.next_cursor);
    await h.client.update(h.itemId, { title: 'A later append' });
    const second = JSON.parse((await authedRequest(h.app, 'GET', `${base}?limit=2&cursor=${first.next_cursor}`, h.owner)).text) as ItemHistoryPage;
    assert.deepEqual(second.history.map(row => row.index), [1, 2]); assert.equal(second.has_more, false); assert.equal(second.next_cursor, null);
    for (const query of ['limit=0', 'limit=101', 'limit=1.5', 'limit=2&limit=3', 'cursor=invalid', `cursor=${first.next_cursor}&cursor=duplicate`]) {
      const result = await authedRequest(h.app, 'GET', `${base}?${query}`, h.owner);
      assert.equal(result.status, 400, query); assert.ok(JSON.parse(result.text).remedy);
    }
    const other = await h.client.create({ type: 'Task', title: 'Different history' });
    assert.equal((await authedRequest(h.app, 'GET', `/api/projects/${h.project}/pm/history/${other.item.id}?cursor=${first.next_cursor}`, h.owner)).status, 400);
    const missing = await authedRequest(h.app, 'GET', `/api/projects/${h.project}/pm/history/demo-missing`, h.owner);
    assert.equal(missing.status, 404); assert.equal(JSON.parse(missing.text).code, 'history_not_found');
    for (const id of ['task:typo', 'task%2Ftypo', 'task%5Ctypo', 'task%00typo']) {
      const invalid = await authedRequest(h.app, 'GET', `/api/projects/${h.project}/pm/history/${id}`, h.owner);
      assert.equal(invalid.status, 400, id);
      assert.deepEqual(JSON.parse(invalid.text), {
        error: 'Invalid item id or historical reference', code: 'invalid_history_item',
        remedy: 'Choose a valid item ID or _workspace and retry.',
      });
    }
  } finally { await h.cleanup(); }
});

test('a missing item stream returns an unavailable receipt without initializing a replacement', async () => {
  const h = await itemHistoryHarness();
  try {
    const file = path.join(h.pmRoot, 'history', h.itemId + '.jsonl');
    await rename(file, file + '.original');
    const page = await authedRequest(h.app, 'GET', `/api/projects/${h.project}/pm/history/${h.itemId}`, h.owner);
    assert.equal(page.status, 503);
    assert.equal(JSON.parse(page.text).code, 'history_unavailable');
    await assert.rejects(access(file), { code: 'ENOENT' });
  } finally { await h.cleanup(); }
});

test('missing history honors strict_error without provisioning on HTTP', async () => {
  const h = await itemHistoryHarness();
  try {
    const settings = path.join(h.pmRoot, 'settings.json');
    const config = JSON.parse(await readFile(settings, 'utf8')) as Record<string, unknown>;
    await writeFile(settings, JSON.stringify({ ...config, history: { missing_stream: 'strict_error' } }));
    const history = path.join(h.pmRoot, 'history', h.itemId + '.jsonl');
    await rename(history, history + '.retained');
    const route = `/api/projects/${h.project}/pm/history/${h.itemId}`;
    const response = await authedRequest(h.app, 'GET', route, h.owner);
    assert.equal(response.status, 404);
    assert.equal(JSON.parse(response.text).code, 'history_not_found');
    await assert.rejects(access(history), { code: 'ENOENT' });
  } finally { await h.cleanup(); }
});

test('history refuses damaged entries anywhere in a retained stream even outside the requested page', async () => {
  const h = await itemHistoryHarness();
  try {
    const file = path.join(h.pmRoot, 'history', h.itemId + '.jsonl');
    const before = await readFile(file, 'utf8');
    const [first, ...rest] = before.trimEnd().split('\n');
    const entry = JSON.parse(first) as Record<string, unknown>;
    const { patch: _patch, ...withoutPatch } = entry;
    const url = `/api/projects/${h.project}/pm/history/${h.itemId}?limit=1`;
    assert.equal((await authedRequest(h.app, 'GET', url, h.owner)).status, 200);
    for (const damaged of [withoutPatch, { ...entry, patch: {} }, { ...entry, patch: [null] }, { ...entry, patch: [{ op: 'update' }] }, { ...entry, author: 1 }, null]) {
      const raw = [JSON.stringify(damaged), ...rest].join('\n') + '\n';
      await writeFile(file, raw);
      const response = await authedRequest(h.app, 'GET', url, h.owner);
      assert.equal(response.status, 503, JSON.stringify(damaged));
      assert.equal(JSON.parse(response.text).code, 'history_unavailable');
      assert.equal(await readFile(file, 'utf8'), raw);
    }
    await writeFile(file, before);
    assert.equal((await authedRequest(h.app, 'GET', url, h.owner)).status, 200);
  } finally { await h.cleanup(); }
});

test('a changing history extent cannot certify an otherwise valid page', async t => {
  const h = await itemHistoryHarness();
  try {
    const file = path.join(h.pmRoot, 'history', h.itemId + '.jsonl');
    const url = `/api/projects/${h.project}/pm/history/${h.itemId}?limit=1`;
    let appended = false;
    const wrapped = t.mock.method(fs, 'open', new Proxy(fs.open, {
      async apply(target, receiver, args) {
        const handle = await Reflect.apply(target, receiver, args) as Awaited<ReturnType<typeof fs.open>>;
        if (args[0] === file) {
          handle.read = new Proxy(handle.read, {
            async apply(read, receiver, args) {
              const chunk = await Reflect.apply(read, receiver, args);
              if (!appended) {
                appended = true;
                await appendFile(file, '\n');
              }
              return chunk;
            },
          });
        }
        return handle;
      },
    }));
    syncBuiltinESMExports();
    try {
      const response = await authedRequest(h.app, 'GET', url, h.owner);
      assert.equal(appended, true, 'append after reading from the pinned descriptor');
      assert.equal(response.status, 503);
      assert.equal(JSON.parse(response.text).code, 'history_unavailable');
    } finally {
      wrapped.mock.restore();
      syncBuiltinESMExports();
    }
    assert.equal((await authedRequest(h.app, 'GET', url, h.owner)).status, 200);
  } finally { await h.cleanup(); }
});

test('latest default response remains bounded on a longer real timeline', async () => {
  const h = await itemHistoryHarness();
  try {
    for (let index = 0; index < 52; index++) await h.client.update(h.itemId, { title: `Synthetic change ${index}` });
    const response = await authedRequest(h.app, 'GET', `/api/projects/${h.project}/pm/history/${h.itemId}`, h.owner);
    const page = JSON.parse(response.text) as ItemHistoryPage;
    assert.equal(page.history.length, 50); assert.equal(page.has_more, true); assert.ok(page.next_cursor);
    assert.ok(response.text.length < 25_000); assert.ok(!response.text.includes('patch'));
  } finally { await h.cleanup(); }
});

test('normalizer validates refusals and retains older full and compact data, including timestamp ties', async () => {
  const h = await itemHistoryHarness();
  try {
    const run = (args: string[]) => runPm({ userId: h.owner, slug: 'history-proof', args, jsonOutput: true });
    const compact = (await run(['history', h.itemId, '--compact'])).parsed as { compact_history: Record<string, unknown>[]; order?: string };
    // GH-1617 (pm-cli 2026.10.30) made display order explicit: compact output
    // now arrives newest-first with an order label instead of the legacy
    // unlabeled oldest-first stream, so the fixture must be built from the
    // delivered contract rather than the pre-2026.10.30 ordering.
    assert.equal(compact.order, 'newest_first');
    const expected = normalizeItemHistory(compact);
    assert.equal(expected.length, 4);
    assert.deepEqual(expected.map(row => row.index), [1, 2, 3, 4]);
    // Rows already delivered oldest-first under an honest oldest_first label
    // must be retained exactly as delivered, never re-reversed.
    const oldest = { ...compact, compact_history: [...compact.compact_history].reverse(), order: 'oldest_first' };
    assert.deepEqual(normalizeItemHistory(oldest), expected);
    const full = (await run(['history', h.itemId, '--full'])).parsed;
    const fullRows = normalizeItemHistory(full);
    assert.deepEqual(fullRows.map(({ index, timestamp, action, author }) => ({ index, timestamp, action, author })), expected);
    assert.equal(fullRows[1].message, 'exercise update flags');
    // Timestamp ties stay deterministic: the delivered order survives
    // normalization even when every row shares one timestamp.
    const tied = { ...oldest, compact_history: oldest.compact_history.map(row => ({ ...row, ts: '2026-10-28T00:00:00Z' })) };
    assert.deepEqual(normalizeItemHistory(tied).map(row => row.action), ['create', 'update', 'update', 'close']);
    for (const bad of [null, 5, {}, { history: [] , order: 'unknown' }, { history: [null] }, { history: [{}] }, { history: [{ ts: 'x', op: 'x', author: 5 }] }, { compact: true, compact_history: [{ ts: 'x', op: 'x', author: 'x', index: 0 }] }]) {
      assert.throws(() => normalizeItemHistory(bad), ItemHistoryError);
    }
    assert.deepEqual(normalizeItemHistory({ history: [] }), []);
    assert.equal(itemHistoryLimit(undefined), 50); assert.equal(itemHistoryLimit('100'), 100);
    for (const invalid of ['', '-1', '1e2', 'Infinity', ' 5 ', [], '0']) assert.throws(() => itemHistoryLimit(invalid), ItemHistoryError);
    await assert.rejects(readItemHistoryPage(run, 'task:typo', h.project, {}), {
      status: 400, code: 'invalid_history_item', remedy: 'Choose a valid item ID or _workspace and retry.',
    });
    const limited = await readItemHistoryPage(run, h.itemId, h.project, { limit: '2' });
    assert.ok(limited.next_cursor);
    const cursor = JSON.parse(Buffer.from(limited.next_cursor, 'base64url').toString()) as { anchor: string; before: number };
    for (const changed of [{ ...cursor, anchor: 'f'.repeat(64) }, { ...cursor, before: 100 }]) {
      await assert.rejects(readItemHistoryPage(run, h.itemId, h.project, { cursor: Buffer.from(JSON.stringify(changed)).toString('base64url') }), (error: unknown) => error instanceof ItemHistoryError && error.code === 'history_cursor_stale');
    }
    let cursorReads = 0;
    const racingRun = async (args: string[]) => {
      const result = await run(args);
      if (++cursorReads === 1) {
        for (let index = 0; index < 5; index++) await h.client.update(h.itemId, { title: `Concurrent append ${index}` });
      }
      return result;
    };
    await assert.rejects(readItemHistoryPage(racingRun, h.itemId, h.project, { limit: '2', cursor: limited.next_cursor }), (error: unknown) => error instanceof ItemHistoryError && error.code === 'history_cursor_stale');
    // These are transport failures, never SDK mocks: the real runner above supplies all successful history reads.
    for (const result of [{ ok: false, stdout: '', stderr: 'private detail', exitCode: EXIT_CODE.NOT_FOUND }, { ok: false, stdout: '', stderr: 'private detail' }]) {
      await assert.rejects(readItemHistoryPage(async () => result, h.itemId, h.project, {}), (error: unknown) => error instanceof ItemHistoryError && !error.message.includes('private detail') && Boolean(error.remedy));
    }
    assert.ok((await readFile(path.join(h.pmRoot, 'history', `${h.itemId}.jsonl`), 'utf8')).split('\n').length >= 4);
  } finally { await h.cleanup(); }
});

test('history pages request the explicit oldest_first order from the host', async () => {
  // GH-1617 (pm-cli 2026.10.30) made display order an explicit host choice with
  // per-projection defaults. The page route must pin its chronological
  // contract with --order instead of inheriting the --full mode default.
  const invocations: string[][] = [];
  const rows = Array.from({ length: 4 }, (_, offset) => ({ index: offset + 1, ts: `2026-10-28T00:00:0${offset}Z`, op: 'update', author: 'history-test' }));
  const run = async (args: string[]): Promise<PmRunResult> => {
    invocations.push(args);
    const parsed = { compact: false, history: rows, diff: rows.map(row => ({ index: row.index })), order: 'oldest_first' };
    return { ok: true, stdout: JSON.stringify(parsed), stderr: '', parsed };
  };
  const page = await readItemHistoryPage(run, 'history-proof', 'proj', {});
  assert.ok(invocations.length >= 1);
  for (const args of invocations) {
    const order = args.indexOf('--order');
    assert.ok(order > 0, `expected an explicit --order request in ${JSON.stringify(args)}`);
    assert.equal(args[order + 1], 'oldest_first');
  }
  assert.equal(page.order, 'oldest_first');
  assert.deepEqual(page.history.map(row => row.index), [1, 2, 3, 4]);
});

test('every older page proves complete coverage despite adversarial appends between history reads', async t => {
  const h = await itemHistoryHarness();
  try {
    // Six entries, limit=2 and two inter-read appends is the original false-end case.
    await h.client.update(h.itemId, { title: 'Fifth entry' });
    await h.client.update(h.itemId, { title: 'Sixth entry' });
    const run = (args: string[]) => runPm({ userId: h.owner, slug: 'history-proof', args, jsonOutput: true });
    let schedules = 0;
    for (const readPage of [readItemHistoryPage, readBuiltHistoryPage]) {
      for (const limit of [2, 1, 3]) {
        for (const appends of [2, 1, 3, 4, 0]) {
          for (const afterRead of [1, 2]) {
            const latest = await readPage(run, h.itemId, h.project, { limit: String(limit) });
            assert.ok(latest.next_cursor);
            const before = latest.history[0].index;
            // Independent oracle: physical JSONL positions, never the paginator's output.
            const lines = (await readFile(path.join(h.pmRoot, 'history', `${h.itemId}.jsonl`), 'utf8')).trim().split('\n');
            const expected = lines.map((_, offset) => offset + 1).filter(index => index < before).slice(-limit);
            let reads = 0;
            const scheduledRun = async (args: string[]) => {
              const result = await run(args);
              if (++reads === afterRead) {
                for (let append = 0; append < appends; append++) await h.client.update(h.itemId, { title: `Schedule ${schedules}, append ${append}` });
              }
              return result;
            };
            const request = readPage(scheduledRun, h.itemId, h.project, { limit: String(limit), cursor: latest.next_cursor });
            if (afterRead === 1 && appends > 0) {
              await assert.rejects(request, (error: unknown) => (error instanceof ItemHistoryError || error instanceof BuiltHistoryError) && error.status === 409 && error.code === 'history_cursor_stale' && Boolean(error.remedy));
            } else {
              const page = await request;
              assert.deepEqual(page.history.map(row => row.index), expected);
              assert.equal(page.has_more, expected[0] > 1);
              assert.equal(Boolean(page.next_cursor), page.has_more);
            }
            assert.equal(reads, 2);
            // Restarting always permits complete, duplicate-free traversal to entry one.
            const seen: number[] = [];
            let page = await readPage(run, h.itemId, h.project, { limit: '100' });
            seen.unshift(...page.history.map(row => row.index));
            while (page.has_more) {
              page = await readPage(run, h.itemId, h.project, { limit: '100', cursor: page.next_cursor });
              seen.unshift(...page.history.map(row => row.index));
            }
            assert.deepEqual(seen, Array.from({ length: seen.at(-1)! }, (_, index) => index + 1));
            schedules++;
          }
        }
      }
    }
    t.diagnostic(`${schedules} real non-git schedules: source and packed build, 3 page sizes, 5 append counts, 2 interleavings; every successful page complete`);
  } finally { await h.cleanup(); }
});
