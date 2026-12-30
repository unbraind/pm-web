import assert from 'node:assert/strict';
import test from 'node:test';
import { PmCliError } from '@unbrained/pm-cli/sdk';
import { hiddenItemsNote } from '../public/src/hidden-items.ts';
import { incompleteListFailure, listForViewer } from '../src/services/project-read-error.ts';

/** Build the refusal that pm gives for a list with items of an unknown type. */
const refusal = (message: string) => new PmCliError(message, 1, { code: 'list_source_incomplete' });

/** The part of the message about unknown types. */
const unknownTypes = (folders: string) => `List source is incomplete: 3 item(s) have a type that is not registered (${folders}).`;

test('an incomplete list names every folder to people who may edit', () => {
  const body = incompleteListFailure(refusal(unknownTypes('plants: 2, planning, archived: 1')), true);
  assert.deepEqual(body?.folders, [{ folder: 'plants', items: 2 }, { folder: 'planning, archived', items: 1 }]);
  assert.deepEqual(incompleteListFailure(refusal(unknownTypes('two\nlines: 3')), true)?.folders, [{ folder: 'two\nlines', items: 3 }]);
  assert.match(body.error, /\(2 in the folder "plants", 1 in the folder "planning, archived"\)/);
});

test('files that cannot be read are not mistaken for a missing type', () => {
  const unread = '2 item document(s) and 1 item directory/directories could not be read';
  for (const message of [`List source is incomplete: ${unread}.`, `List source is incomplete: ${unread}; 1 item(s) have a type that is not registered (plants: 1).`, 'The list is incomplete.']) {
    assert.equal(incompleteListFailure(refusal(message), true), undefined, message);
  }
});

test('viewers learn no names, and other errors stay with their own handling', () => {
  const viewed = incompleteListFailure(refusal(unknownTypes('secret-project: 3')), false);
  assert.equal(viewed?.code, 'project_list_incomplete');
  assert.equal(viewed.folders, undefined);
  assert.doesNotMatch(JSON.stringify(viewed), /secret-project/);
  assert.equal(incompleteListFailure(new PmCliError(unknownTypes('a: 1'), 3, { code: 'item_not_found' }), true), undefined);
  assert.equal(incompleteListFailure(new Error(unknownTypes('a: 1')), true), undefined);
});

test('the note of the item list counts the items that are left out', () => {
  assert.equal(hiddenItemsNote(['item_list_type_unregistered:plants:2', 'something_else:3', 'item_list_type_unregistered:old: trees:1']).split('.')[0],
    '3 items are not shown, because the item type of the folders "plants" (2), "old: trees" (1) is not set up');
  for (const nothing of [undefined, [], ['something_else:3'], 'item_list_type_unregistered:plants:2']) assert.equal(hiddenItemsNote(nothing), '');
});

test('viewers get the number of left-out items and every other warning', () => {
  const list = { items: [], warnings: ['item_list_type_unregistered:secret:\nplants:2', 'other:1', 'item_list_type_unregistered:trees:1'] };
  assert.deepEqual(listForViewer(list), { items: [], warnings: ['other:1', 'item_list_type_unregistered:3'] });
  assert.match(hiddenItemsNote(listForViewer(list).warnings), /^3 items are not shown, because their item type is not set up\. People/);
  assert.deepEqual(listForViewer({ warnings: ['other:1'] }), { warnings: ['other:1'] });
  assert.deepEqual(listForViewer({ total: 1 } as { warnings?: unknown }), { total: 1 });
});
