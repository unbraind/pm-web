/** A visitor who comes back after a release, or without a connection, gets one whole version of the application. */
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { appendFileSync, cpSync, mkdtempSync, rmSync, statSync, truncateSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { chromium } from 'playwright-core';
import { createApp } from '../src/app.ts';

test('the page starts after a release that adds an export, and later without a server', async (t) => {
  const environment = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  t.after(() => { if (environment === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = environment; });
  const publicDir = mkdtempSync(path.join(tmpdir(), 'pm-web-release-'));
  t.after(() => { rmSync(publicDir, { recursive: true, force: true }); });
  cpSync('public', publicDir, { recursive: true });
  let server: Server | undefined;
  /** Stops the server like a deployment does; its connections do not survive. */
  const stop = async () => { if (!server?.listening) return; server.closeAllConnections(); server.close(); await once(server, 'close'); };
  /** Serves the files as they are now, always at the same address. */
  const start = async (port: number) => { server = createApp({ publicDir }).listen(port, '127.0.0.1'); await once(server, 'listening'); return (server.address() as AddressInfo).port; };
  t.after(stop);
  const port = await start(0);
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH, headless: true, args: ['--no-sandbox'] });
  t.after(() => browser.close());
  const page = await (await browser.newContext()).newPage();
  const errors: string[] = [];
  page.on('pageerror', error => { errors.push(error.message); });
  /** Opens the page, waits for the form to sign in, and returns the versions of the modules that it loaded. */
  const open = async (): Promise<string[]> => {
    await page.goto(`http://127.0.0.1:${port}/`);
    await page.locator('#auth-screen form, #auth-screen input').first().waitFor();
    return page.evaluate(() => [...new Set(performance.getEntriesByType('resource').map(entry => /\/v\/([^/]+)\/src\//.exec(entry.name)?.[1]).filter(version => version !== undefined))]);
  };
  /** Waits until the worker of the last of these versions is active and exactly these versions are kept. */
  const kept = async (...versions: string[]): Promise<void> => {
    let names = '';
    for (let round = 0; names !== versions.map(version => `pm-web-${version}`).join(); round++) {
      assert.ok(round < 150, `the caches are still ${names}`);
      await page.waitForTimeout(100);
      names = await page.evaluate(async () => {
        const worker = await navigator.serviceWorker.getRegistration();
        return worker?.installing || worker?.waiting || worker?.active?.state !== 'activated' ? 'an update' : (await caches.keys()).join();
      });
    }
  };

  const [first, ...others] = await open();
  assert.deepEqual(others, []);
  await kept(first);
  assert.deepEqual(await open(), [first], 'the worker of this version serves the second visit');

  await stop();
  appendFileSync(path.join(publicDir, 'src/views/graph-physics.js'), '\nexport const added = "both files are new";\n');
  appendFileSync(path.join(publicDir, 'src/app.js'), '\nimport { added } from "./views/graph-physics.js";\ndocument.documentElement.dataset.added = added;\n');
  await start(port);
  const after = await open();
  assert.equal(after.length, 1, 'one version, although the old worker still answers');
  assert.notEqual(after[0], first);
  assert.equal(await page.locator('html').getAttribute('data-added'), 'both files are new');

  await kept(first, after[0]);
  const late = await page.evaluate(async address => (await fetch(address)).status, `/v/${first}/src/views/graph-settle-worker.js`);
  assert.equal(late, 200, 'a tab that is still open gets a late file of its own version');
  await stop();
  assert.deepEqual(await open(), after, 'without a server the kept version starts');
  assert.equal(await page.locator('html').getAttribute('data-added'), 'both files are new');

  const secondSize = statSync(path.join(publicDir, 'src/app.js')).size;
  appendFileSync(path.join(publicDir, 'src/app.js'), '\n// a third version\n');
  await start(port);
  const [third] = await open();
  await kept(after[0], third);

  // A rollback: the second version comes back, and the third is now the one before it.
  await stop();
  truncateSync(path.join(publicDir, 'src/app.js'), secondSize);
  await start(port);
  assert.deepEqual(await open().then(([version]) => version), after[0]);
  await kept(third, after[0]);
  assert.deepEqual(errors, []);
});
