/** Says which items a list leaves out. */

/**
 * Explain the items that pm leaves out of a page of the list, because their item type is not set up, for example after
 * the package of the type was removed. pm reports each folder as `item_list_type_unregistered:<folder>:<number>`.
 */
export function hiddenItemsNote(warnings: unknown): string {
  const folders = (Array.isArray(warnings) ? warnings : [])
    .map(warning => /^item_list_type_unregistered:(.+):(\d+)$/.exec(String(warning)))
    .filter(match => match !== null)
    .map(([, folder, items]) => ({ folder: folder!, items: Number(items) }));
  if (folders.length === 0) return '';
  const count = folders.reduce((sum, { items }) => sum + items, 0);
  const names = folders.map(({ folder }) => `"${folder}"`).join(', ');
  return `${count} ${count === 1 ? 'item is' : 'items are'} not shown, because the item type of the folder${folders.length === 1 ? '' : 's'} ${names} is not set up. `
    + 'Add the type again on the Config page under Custom Schema Types with the same folder.';
}
