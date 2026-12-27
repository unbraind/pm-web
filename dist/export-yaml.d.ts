/**
 * Writes items as YAML with one line per field.
 *
 * Each value is JSON, which YAML understands. Without quotes `[draft]` would come back as a list, `true` as a boolean and
 * `2026-12-27` as a date. One line per field also lets the import of the web page read lists and objects again.
 *
 * @param items - Items with the fields to write; fields without a value are left out.
 */
export declare function yamlItems(items: readonly Record<string, unknown>[]): string;
