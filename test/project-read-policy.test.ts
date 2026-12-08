/** Route admission rule and its operator-facing documentation must agree. */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { Router } from 'express';
import { pmRouter } from '../src/routes/pm.ts';
import { listProjectReadRoutes, registerProjectRead } from '../src/routes/project-read-routes.ts';
import { renderProjectReadPolicyDoc, updateProjectReadPolicyDoc } from '../scripts/project-read-policy-doc.ts';
import { PROJECT_READ_POLICIES } from '../src/services/project-read-policy.ts';

const expected = {
  'item-identity': ['tracker', 'workspace', undefined, 'SDK-resolved selected item identities without extension activation'],
  'item-history': ['tracker', 'workspace', 16 * 1024 ** 2, 'exact item stream'],
  'workspace-history': ['tracker', 'workspace', 16 * 1024 ** 2, 'exact reserved stream'],
  evidence: ['tracker', 'workspace', 256 * 1024, 'selected item and approved sources'],
  activity: ['inventory', 'workspace', undefined, 'SDK history with item metadata'],
  'search-complete': ['inventory', 'workspace', undefined, 'certified corpus for GET search'],
  'search-ranked': ['inventory', 'isolated-sdk', 32 * 1024 ** 2, 'ranked SDK page for POST search'],
  graph: ['inventory', 'workspace', undefined, 'certified corpus and native order'],
  resume: ['tracker', 'workspace', 16 * 1024 ** 2, 'exact publisher-selected streams'],
  configuration: ['tracker', 'workspace', undefined, 'SDK project configuration'],
  contracts: ['tracker', 'workspace', undefined, 'SDK capability discovery'],
  reference: ['tracker', 'workspace', undefined, 'SDK guide topics and templates'],
  'mutation-receipts': ['tracker', 'workspace', undefined, 'SDK mutation events under the initiating edit grant'],
  'tracker-artifacts': ['tracker', 'workspace', undefined, 'SDK test-run receipts, package preview, or mutation history'],
  'project-metadata': ['grant', 'service', undefined, 'consented packets or realtime session metadata'],
  'item-folders': ['inventory', 'workspace', undefined, 'SDK item and workspace projections'],
} as const satisfies Record<keyof typeof PROJECT_READ_POLICIES, readonly unknown[]>;

for (const [kind, policy] of Object.entries(PROJECT_READ_POLICIES)) {
  test(`read policy for ${kind} selects its precise preflight, gate, byte cap and exactness`, () => {
    assert.deepEqual([policy.preflight, policy.gate, 'maxBytes' in policy ? policy.maxBytes : undefined, policy.exactness],
      expected[kind as keyof typeof expected]);
  });
}

test('authorized-read documentation matches the generated read policy', async () => {
  const actual = await readFile(new URL('../docs/authorized-project-reads.md', import.meta.url), 'utf8');
  assert.ok(actual.includes(renderProjectReadPolicyDoc()), 'preflights and size limits must match the generated policy table');
  assert.equal(updateProjectReadPolicyDoc(actual), actual);
  assert.throws(() => updateProjectReadPolicyDoc('# No policy block'), /Missing authorized-read policy markers/);
  assert.doesNotMatch(actual, /Activity also refuses snapshots over 16 MiB/i);
});

test('the Express pm read stack assigns reference, schema and non-tracker routes explicitly', () => {
  const routes = listProjectReadRoutes(pmRouter);
  const expected = {
    '/guide': 'reference', '/guide/:topicId': 'reference', '/templates': 'reference', '/templates/:name': 'reference',
    '/schema': 'contracts', '/contracts': 'contracts', '/config': 'configuration', '/config/:key': 'configuration',
    '/board': 'item-folders', '/get/:itemId': 'item-folders', '/search': 'search-complete', '/graph': 'graph',
    '/test-runs': 'tracker-artifacts', '/evidence/:item': 'evidence', '/history/:itemId': 'item-history',
    '/agent-context/:packetId/resume': 'resume', '/agent-context': 'project-metadata', '/presence': 'project-metadata', '/events': 'project-metadata',
  };
  for (const [path, kind] of Object.entries(expected)) {
    assert.deepEqual(routes.filter(row => row.path === path), [{ path, methods: ['GET', 'HEAD'], kind }]);
  }
  assert.equal(routes.filter(row => row.kind === 'workspace-history').length, 1);
});

test('Express read inventory rejects an undeclared GET, HEAD, or all-method route', () => {
  for (const method of ['get', 'head', 'all'] as const) {
    const router = Router();
    router[method]('/not-declared', (_req, res) => res.sendStatus(200));
    assert.throws(() => listProjectReadRoutes(router), /Missing read kind for \/not-declared/);
  }
});

test('read inventory rejects duplicate patterns and unreviewed nested route mounts', () => {
  const router = Router();
  registerProjectRead(router, '/one', 'contracts', (_req, res) => res.sendStatus(200));
  registerProjectRead(router, '/ONE', 'reference', (_req, res) => res.sendStatus(200));
  assert.throws(() => listProjectReadRoutes(router), /Duplicate read kind/);
  const outer = Router();
  outer.use('/nested', router);
  assert.throws(() => listProjectReadRoutes(outer), /Declare nested project reads/);
});
