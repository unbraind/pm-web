/** Marks a file whose values are JSON. Files without it come from older exports or were written by hand. */
const JSON_VALUES = '# values: json';

/**
 * Writes items as YAML with one line per field.
 *
 * Each value is JSON, which YAML understands. Without quotes `[draft]` would come back as a list, `true` as a boolean and
 * `2026-12-27` as a date. One line per field also lets {@link parseYamlItems} read lists and objects again.
 *
 * @param items - Items with the fields to write; fields without a value are left out.
 */
export function yamlItems(items: readonly Record<string, unknown>[]): string {
  if (items.length === 0) return `${JSON_VALUES}\nitems: []\n`;
  return `${JSON_VALUES}\nitems:\n${items.map(item => `- ${Object.entries(item).filter(([, value]) => value !== null && value !== undefined).map(([key, value]) => `${key}: ${JSON.stringify(value)}`).join('\n  ')}`).join('\n')}\n`;
}

/** Parses the pm-web YAML export format into an array of item records, recognizing only the flat `key: value` entries under an `items:` list. */
export function parseYamlItems(text: string): Record<string, unknown>[] {
  const items: Record<string, unknown>[] = [];
  // Strip comment lines and find items block
  const lines = text.split('\n');
  const json = lines.some(line => line.trimEnd() === JSON_VALUES);
  let inItems = false;
  let current: Record<string, unknown> | null = null;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const stripped = line.trimEnd();

    // Skip comments and empty lines before items block
    if (!inItems) {
      if (stripped.match(/^items\s*:/)) { inItems = true; }
      continue;
    }

    // List item start
    if (stripped.match(/^- /)) {
      if (current) items.push(current);
      current = {};
      const rest = stripped.slice(2).trim();
      if (rest) {
        const colonIdx = rest.indexOf(':');
        if (colonIdx > 0) {
          const k = rest.slice(0, colonIdx).trim();
          const v = rest.slice(colonIdx + 1).trim();
          current[k] = json ? JSON.parse(v) : parseYamlValue(v);
        }
      }
    } else if (current && stripped.match(/^ {2}[a-zA-Z_"]/)) {
      // Continuation key under current item
      const inner = stripped.slice(2);
      const colonIdx = inner.indexOf(':');
      if (colonIdx > 0) {
        const k = inner.slice(0, colonIdx).trim();
        const v = inner.slice(colonIdx + 1).trim();
        if (v) {
          current[k] = json ? JSON.parse(v) : parseYamlValue(v);
        }
      }
    }
  }
  if (current) items.push(current);
  return items;
}

/** Converts a single YAML scalar string into its JavaScript value, handling null, booleans, numbers, quoted strings, and inline `[a, b]` lists. */
function parseYamlValue(v: string): unknown {
  if (!v || v === 'null') return null;
  if (v === 'true') return true;
  if (v === 'false') return false;
  if (/^\d+(\.\d+)?$/.test(v)) return Number(v);
  // Quoted string
  if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
    return v.slice(1, -1).replace(/\\n/g, '\n').replace(/\\"/g, '"').replace(/\\\\/g, '\\');
  }
  // Inline list
  if (v.startsWith('[') && v.endsWith(']')) {
    return v.slice(1, -1).split(',').map(s => s.trim()).filter(Boolean);
  }
  return v;
}
