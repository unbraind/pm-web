/** The browser shows the statuses of the selected project, and never those of the project before. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { isFinished } from '../public/src/constants.ts';
import { loadProjectSchema } from '../public/src/project-schema.ts';
import { state } from '../public/src/state.js'; // The module that the built views share.
import type { SchemaResponse } from '../public/src/api-types.ts';

/** A workflow in which one more status ends the work. */
const workflow = (finished: string) => ({ types: ['Task'], statuses: ['open', finished], finishedStatuses: ['closed', finished] }) as unknown as SchemaResponse;
/** Select a project as the views do. */
const select = (id: string) => { state.currentProject = { id } as unknown as typeof state.currentProject; };

test('a project uses its own finished statuses, and the built-in ones until they are known', async t => {
  t.after(() => { state.currentProject = null; state.schema = null; });
  let refreshed = 0;
  select('one');
  await loadProjectSchema('one', async () => workflow('shipped'), () => { refreshed++; });
  assert.deepEqual([isFinished('shipped', state.schema), isFinished('open', state.schema), refreshed], [true, false, 1]);

  const again = loadProjectSchema('one', async () => workflow('delivered'), () => { refreshed++; });
  assert.equal(isFinished('shipped', state.schema), true, 'the same project keeps its workflow meanwhile');
  await again;
  assert.deepEqual([isFinished('delivered', state.schema), refreshed], [true, 2]);

  select('two');
  const failing = loadProjectSchema('two', async () => { throw new Error('offline'); }, () => { refreshed++; });
  assert.equal(isFinished('delivered', state.schema), false, 'the statuses of the project before are gone at once');
  await failing;
  assert.deepEqual([isFinished('delivered', state.schema), isFinished('canceled', state.schema), refreshed], [false, true, 2]);
});

test('an answer that comes after another project was selected is dropped', async t => {
  t.after(() => { state.currentProject = null; state.schema = null; });
  let answer!: (schema: SchemaResponse) => void;
  select('slow');
  const slow = loadProjectSchema('slow', () => new Promise(resolve => { answer = resolve; }), () => assert.fail('nothing to refresh'));
  select('fast');
  await loadProjectSchema('fast', async () => workflow('done'), () => {});
  answer(workflow('shipped'));
  await slow;
  assert.deepEqual([isFinished('done', state.schema), isFinished('shipped', state.schema)], [true, false]);
});
