import assert from 'node:assert/strict';
import test from 'node:test';
import { PmCliError } from '@unbrained/pm-cli/sdk';
import { incompleteListFailure } from '../src/services/project-read-error.ts';

/** Build the refusal that pm gives for a list with items of an unknown type. */
const refusal = (message: string) => new PmCliError(message, 1, { code: 'list_source_incomplete' });

test('an incomplete list names every folder to people who may edit', () => {
  const body = incompleteListFailure(refusal('List source is incomplete: 3 item(s) have a type that is not registered (plants: 2, old trees: 1).'), true);
  assert.deepEqual(body?.folders, [{ folder: 'plants', items: 2 }, { folder: 'old trees', items: 1 }]);
  assert.match(body.error, /\(2 in the folder plants, 1 in the folder old trees\)/);
});

test('a message in another form still explains the problem, without folders', () => {
  const body = incompleteListFailure(refusal('The list is incomplete.'), true);
  assert.deepEqual(body?.folders, []);
  assert.match(body.error, /^Some items have an item type that is not set up, so /);
});

test('viewers learn no names, and other errors stay with their own handling', () => {
  const viewed = incompleteListFailure(refusal('... not registered (secret-project: 1).'), false);
  assert.equal(viewed?.folders, undefined);
  assert.doesNotMatch(JSON.stringify(viewed), /secret-project/);
  assert.equal(incompleteListFailure(new PmCliError('Not found', 3, { code: 'item_not_found' }), true), undefined);
  assert.equal(incompleteListFailure(new Error('list_source_incomplete'), true), undefined);
});
