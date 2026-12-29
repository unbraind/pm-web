import { state } from './state.js';
import type { SchemaResponse } from './api-types.js';

/** The project that each loaded workflow belongs to. */
const owners = new WeakMap<object, string>();

/**
 * Loads the workflow of the selected project. Until it is there, or when it cannot be read, views use the built-in types
 * and statuses and never those of the project before. An answer that comes after another project was selected is dropped.
 * Selecting the same project again keeps its workflow while the new answer is on its way.
 *
 * @param projectId - identifier of the project that was selected.
 * @param read - asks the server for the workflow.
 * @param loaded - brings what is already on the screen up to date.
 */
export async function loadProjectSchema(projectId: string, read: () => Promise<SchemaResponse>, loaded: () => void): Promise<void> {
  if (state.schema && owners.get(state.schema) !== projectId) state.schema = null;
  const schema = await read().catch(() => null);
  if (state.currentProject?.id !== projectId || !schema || !Array.isArray(schema.types) || !schema.types.length) return;
  owners.set(schema, projectId);
  state.schema = schema;
  loaded();
}
