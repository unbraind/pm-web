/**
 * Writes items as YAML with one line per field.
 *
 * Each value is JSON, which YAML understands. Without quotes `[draft]` would come back as a list, `true` as a boolean and
 * `2026-12-27` as a date. One line per field also lets the import of the web page read lists and objects again.
 *
 * @param items - Items with the fields to write; fields without a value are left out.
 */
export function yamlItems(items) {
    // The import reads files with this line as JSON; files without it come from older exports or were written by hand.
    const start = '# values: json\nitems:';
    if (items.length === 0)
        return `${start} []\n`;
    return `${start}\n${items.map(item => `- ${Object.entries(item).filter(([, value]) => value !== null && value !== undefined).map(([key, value]) => `${key}: ${JSON.stringify(value)}`).join('\n  ')}`).join('\n')}\n`;
}
//# sourceMappingURL=export-yaml.js.map