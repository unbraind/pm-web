/** Says which items a list leaves out. */

/**
 * Explain the items that pm leaves out of a page of the list, because their item type is not set up, for example after
 * the package of the type was removed. People who may edit get `item_list_type_unregistered:<folder>:<number>` for each
 * folder, viewers get one entry with the number only.
 */
export function hiddenItemsNote(warnings: unknown): string {
  const entries = (Array.isArray(warnings) ? warnings : [])
    .map(warning => /^item_list_type_unregistered:(?:(.+):)?(\d+)$/s.exec(String(warning)))
    .filter(match => match !== null);
  if (entries.length === 0) return '';
  const count = entries.reduce((sum, [, , items]) => sum + Number(items), 0);
  const folders = entries.flatMap(([, folder, items]) => folder === undefined ? [] : [`"${folder}"${entries.length > 1 ? ` (${items})` : ''}`]);
  const start = `${count} ${count === 1 ? 'item is' : 'items are'} not shown, because `;
  if (folders.length === 0) return `${start}${count === 1 ? 'its' : 'their'} item type is not set up. People who can edit the project can solve this.`;
  return `${start}the item type of the folder${folders.length === 1 ? '' : 's'} ${folders.join(', ')} is not set up. `
    + 'Add the type again on the Config page under Custom Schema Types with the same folder.';
}
