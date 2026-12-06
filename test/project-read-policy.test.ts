/** Route admission rule and its operator-facing documentation must agree. */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { renderProjectReadPolicyDoc, updateProjectReadPolicyDoc } from '../scripts/project-read-policy-doc.ts';
import { PROJECT_READ_POLICIES } from '../src/services/project-read-policy.ts';

const expected = {
  'item-history': ['tracker', 'workspace', 16 * 1024 ** 2, 'exact item stream'],
  'workspace-history': ['tracker', 'workspace', 16 * 1024 ** 2, 'exact reserved stream'],
  evidence: ['tracker', 'workspace', 256 * 1024, 'selected item and approved sources'],
  activity: ['tracker', 'workspace', undefined, 'SDK activity projection'],
  'search-complete': ['inventory', 'workspace', undefined, 'certified corpus for GET search'],
  'search-ranked': ['inventory', 'isolated-sdk', 32 * 1024 ** 2, 'ranked SDK page for POST search'],
  graph: ['inventory', 'workspace', undefined, 'certified corpus and native order'],
  resume: ['tracker', 'workspace', 16 * 1024 ** 2, 'exact publisher-selected streams'],
  configuration: ['tracker', 'workspace', undefined, 'SDK project configuration'],
  contracts: ['tracker', 'workspace', undefined, 'SDK capability discovery'],
  workspace: ['inventory', 'workspace', undefined, 'SDK item and workspace projections'],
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
