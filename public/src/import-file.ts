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
  // Quotes with something JSON does not allow, such as a tab or a Windows line ending. A comment can follow them.
  const double = /^"((?:[^"\\]|\\.)*)"\s*(?:\s#.*)?$/s.exec(text)?.[1];
  if (double !== undefined) return double.replace(/\\(.)/gs, (_, char: string) => char === 'n' ? '\n' : char);
  const single = /^'((?:[^']|'')*)'\s*(?:\s#.*)?$/s.exec(text)?.[1];
  if (single !== undefined) return single.replace(/''/g, "'");
  const v = text.replace(/\s#.*$/s, '').trim();
  if (!v || v === 'null') return null;
  if (v === 'true') return true;
  if (v === 'false') return false;
  if (/^\d+(\.\d+)?$/.test(v)) return Number(v);
  if (/^\[.*\]$/s.test(v)) return v.slice(1, -1).split(',').map(entry => entry.trim()).filter(Boolean);
  return v;
}

/** Most bytes of JSON in one part of an import. */
const PART_BYTES = 500_000;
/** Most bytes in one request, as the server reads "1mb". */
const REQUEST_BYTES = 1024 * 1024;
/** Bytes around one item in a request: `{"items":[` and `]}`. */
const WRAPPER_BYTES = 12;

/**
 * Splits items into parts that each fit into one request; an item larger than a part goes alone.
 *
 * @throws When an item is too large for any request, so that nothing is sent before the user knows.
 */
export function requestParts<Entry extends { title: string }>(items: readonly Entry[]): Entry[][] {
  const parts: Entry[][] = [];
  let size = Infinity;
  for (const item of items) {
    const bytes = new TextEncoder().encode(JSON.stringify(item)).length;
    if (bytes + WRAPPER_BYTES > REQUEST_BYTES) throw new Error(`"${item.title.slice(0, 80)}" is larger than 1 MB, so nothing was imported.`);
    if (size + bytes > PART_BYTES) { parts.push([]); size = 0; }
    parts.at(-1)!.push(item);
    size += bytes + 1;
  }
  return parts;
}

/** What the server says about one part; `queued` when the browser keeps it until the connection is back. */
export interface PartResult { created?: string[]; errors?: string[]; queued?: boolean }

/**
 * Sends the parts of an import one after the other and describes what became of the items.
 *
 * @param parts - Items from {@link requestParts}.
 * @param send - Sends one part. A TypeError means that no answer arrived, as with `fetch`.
 * @returns One sentence per outcome, and whether all items were saved.
 * @throws What the server answered, if it refused the first part: nothing was saved then.
 */
export async function sendParts<Entry>(parts: readonly Entry[][], send: (items: Entry[]) => Promise<PartResult>): Promise<{ complete: boolean; lines: string[] }> {
  const total = parts.flat().length;
  let created = 0, failed = 0, waiting = 0, stopped = '';
  for (const part of parts) {
    try {
      const result = await send(part);
      created += result.created?.length ?? 0;
      failed += result.errors?.length ?? 0;
      if (result.queued) waiting += part.length;
    } catch (error: unknown) {
      if (error instanceof TypeError) stopped = `The connection broke while ${part.length} more were on their way. Some of these may exist already, so look at the list before you import the rest.`;
      else if (created + failed + waiting === 0) throw error;
      else stopped = `The import stopped after ${created + failed + waiting} of ${total} items: ${error instanceof Error ? error.message : String(error)}`;
      break;
    }
  }
  const lines = [`Imported ${created} item${created === 1 ? '' : 's'}`];
  if (failed > 0) lines.push(`${failed} failed`);
  if (waiting > 0) lines.push(`${waiting} wait in this browser until the connection is back. Do not import the file again.`);
  if (stopped !== '') lines.push(stopped);
  return { complete: created === total, lines };
}
