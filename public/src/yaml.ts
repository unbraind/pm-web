/** Parses the pm-web YAML export format into an array of item records, recognizing only the flat `key: value` entries under an `items:` list. */
export function parseYamlItems(text: string): Record<string, unknown>[] {
  const items: Record<string, unknown>[] = [];
  // Strip comment lines and find items block
  const lines = text.split('\n');
  const json = lines.some(line => line.trimEnd() === '# values: json');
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
          current[k] = parseYamlValue(v, json);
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
          current[k] = parseYamlValue(v, json);
        }
      }
    }
  }
  if (current) items.push(current);
  return items;
}

/** Reads the JSON value at the start of a text that may end with a YAML comment; undefined if there is none. */
function jsonValue(text: string): unknown {
  // A # can also be part of the value, so the longest text comes first and then each place where a comment can start.
  for (const end of [text.length, ...[...text.matchAll(/\s#/g)].map(match => match.index)]) {
    try { return JSON.parse(text.slice(0, end)); } catch { /* the comment starts somewhere else */ }
  }
  return undefined;
}

/**
 * Converts one YAML value into its JavaScript value.
 *
 * @param text - What follows the name of the field.
 * @param json - The file has JSON values, so `{}` and `[]` are an object and a list. Older exports wrote the text `{}` that way.
 */
function parseYamlValue(text: string, json: boolean): unknown {
  const known = json || text.startsWith('"') ? jsonValue(text) : undefined;
  if (known !== undefined) return known;
  const v = text.replace(/\s#.*$/, '').trim();
  if (!v || v === 'null') return null;
  if (v === 'true') return true;
  if (v === 'false') return false;
  if (/^\d+(\.\d+)?$/.test(v)) return Number(v);
  // Quotes with something JSON does not allow, such as a tab
  if (/^".*"$/.test(v)) return v.slice(1, -1).replace(/\\(.)/g, (_, char: string) => char === 'n' ? '\n' : char);
  if (/^'.*'$/.test(v)) return v.slice(1, -1).replace(/''/g, "'");
  if (/^\[.*\]$/.test(v)) return v.slice(1, -1).split(',').map(entry => entry.trim()).filter(Boolean);
  return v;
}
