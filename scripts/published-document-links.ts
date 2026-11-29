import { posix } from 'node:path';
import { parse, postprocess, preprocess } from 'micromark';
import { gfm } from 'micromark-extension-gfm';
// The GFM bundle does not expose the autolink extension's token types.
import type {} from 'micromark-extension-gfm-autolink-literal';
import { decodeString } from 'micromark-util-decode-string';

/** Whether a repository object can be checked in this checkout. */
export type RevisionPresence = 'present' | 'absent' | 'unresolved';

const blobPrefix = 'https://github.com/unbraind/pm-web/blob/';

/** Tokenize GitHub Flavored Markdown, including nested block and inline content. */
function markdownEvents(document: string) {
  const parser = parse({ extensions: [gfm()] });
  return postprocess(parser.document().write(preprocess()(document, 'utf8', true)));
}

/** Remove fenced examples by their source lines, including unclosed fences and nested containers. */
export function stripFencedCode(document: string): string {
  const lines: Array<string | undefined> = document.split(/\r\n?|\n/);
  for (const [phase, token] of markdownEvents(document)) {
    if (phase === 'enter' && token.type === 'codeFenced') lines.fill(undefined, token.start.line - 1, token.end.line);
  }
  return lines.filter(line => line !== undefined).join('\n');
}

/**
 * Audit a legacy compact reference followed immediately by its matching definition.
 * A standalone parse can add the definition's destination. All rendered links
 * still come from the original source, where a definition cannot interrupt a paragraph.
 */
function compactReferenceDestination(paragraph: string): string | undefined {
  const use = /^!?\[[^[\]\r\n]*\]\[(?<label>[^\]\r\n]+)\][ \t]*(?:\r\n?|\n)(?= {0,3}\[\k<label>\]:)/i.exec(paragraph);
  if (!use) return undefined;
  for (const [phase, token, context] of markdownEvents(paragraph.slice(use[0].length))) {
    if (phase === 'enter' && token.type === 'definitionDestinationString') {
      return decodeString(context.sliceSerialize(token));
    }
    if (phase === 'exit' && (token.type === 'definition' || token.type === 'paragraph')) break;
  }
  return undefined;
}

/** Read link and image destinations, including unused reference definitions and prose blob URLs. */
export function markdownDestinations(document: string): string[] {
  const destinations = new Set<string>();
  for (const [phase, token, context] of markdownEvents(document)) {
    if (phase !== 'enter') continue;
    if (token.type === 'paragraph') {
      const destination = compactReferenceDestination(document.slice(token.start.offset, token.end.offset));
      if (destination !== undefined) destinations.add(destination);
    } else if (token.type === 'resourceDestinationString' || token.type === 'definitionDestinationString') {
      destinations.add(decodeString(context.sliceSerialize(token)));
    } else if (token.type === 'autolinkProtocol' || token.type === 'literalAutolinkHttp') {
      const url = context.sliceSerialize(token);
      if (url.startsWith(blobPrefix)) destinations.add(url);
    }
  }
  return [...destinations];
}

/**
 * Select Markdown files from a pack inventory.
 *
 * Manifest entries are directories and names. Nested and mandatory packed
 * Markdown, including a different extension case, is not visible there.
 *
 * @param files - Paths actually present in the package, using pack separators.
 * @returns Packed Markdown paths, in inventory order.
 */
export function packedMarkdownFiles(files: readonly string[]): string[] {
  return files.filter(file => /(?:^|\/)[^/]+\.md$/i.test(file));
}

/** Compare the installed Markdown bytes for every file in the actual package inventory. */
export function assertPackedMarkdownMatches(files: readonly string[], readInstalled: (file: string) => string, readSource: (file: string) => string): void {
  for (const file of packedMarkdownFiles(files)) {
    if (readInstalled(file) !== readSource(file)) throw new Error(`Packed documentation differs: ${file}`);
  }
}

/**
 * Read the file list from `npm pack --json`, including a receipt with leading non-JSON text.
 *
 * @param stdout - Pack command stdout.
 * @returns Packed paths.
 * @throws {Error} When the receipt has no usable file inventory.
 */
export function packedFileInventory(stdout: string): string[] {
  const line = stdout.search(/^\s*\[/m);
  const start = line >= 0 ? line : stdout.indexOf('[');
  if (start < 0) throw new Error('npm pack --json returned no file inventory');
  let parsed: unknown;
  try { parsed = JSON.parse(stdout.slice(start)); }
  catch { throw new Error('npm pack --json returned no file inventory'); }
  if (!Array.isArray(parsed) || parsed.length === 0 || parsed[0] === null || typeof parsed[0] !== 'object' || !Array.isArray((parsed[0] as { files?: unknown }).files)) {
    throw new Error('npm pack --json returned no file inventory');
  }
  return (parsed[0] as { files: unknown[] }).files.map(file => {
    if (file === null || typeof file !== 'object' || typeof (file as { path?: unknown }).path !== 'string') {
      throw new Error('npm pack --json returned no file inventory');
    }
    return (file as { path: string }).path;
  });
}

/** Decode a link path, or report it missing when percent-encoding is malformed. */
function destinationPath(destination: string): string | undefined {
  let raw = destination.split(/[?#]/, 1)[0] ?? '';
  try { raw = decodeURIComponent(raw); }
  catch { return undefined; }
  return raw;
}

/** Resolve every relative destination against the actual package inventory, never the source tree. */
export function missingPackedDocumentLinks(files: readonly string[], readDocument: (file: string) => string): string[] {
  const inventory = new Set(files);
  const missing: string[] = [];
  for (const file of packedMarkdownFiles(files)) {
    for (const destination of markdownDestinations(readDocument(file))) {
      if (/^(?:[a-z][a-z\d+.-]*:|\/\/|#)/i.test(destination)) continue;
      const pathname = destinationPath(destination);
      if (pathname === undefined) { missing.push(`${file}: ${destination}`); continue; }
      const target = pathname.startsWith('/') ? pathname.slice(1) : posix.normalize(posix.join(posix.dirname(file), pathname));
      if (!inventory.has(target)) missing.push(`${file}: ${destination}`);
    }
  }
  return missing;
}

/** Resolve one blob URL's decoded revision/path boundary using locally resolvable revisions. */
function githubBlobTarget(destination: string, resolves: (revision: string) => boolean): { revision: string; file: string } | 'invalid' | undefined {
  const suffix = destinationPath(destination.slice(blobPrefix.length));
  if (suffix === undefined || suffix.includes('\\') || suffix.includes('\0')) return 'invalid';
  const segments = suffix.split('/');
  if (segments.length < 2 || !segments[0] || !segments.at(-1)) return 'invalid';
  for (let boundary = segments.length - 1; boundary > 0; boundary--) {
    const revisionParts = segments.slice(0, boundary);
    if (revisionParts.some(part => !part || part === '.' || part === '..')) continue;
    const revision = revisionParts.join('/');
    if (!resolves(revision)) continue;
    const rawFile = segments.slice(boundary).join('/');
    const file = posix.normalize(rawFile);
    if (!rawFile || posix.isAbsolute(rawFile) || file === '.' || file === '..' || file.startsWith('../')) return 'invalid';
    return { revision, file };
  }
  return undefined;
}

/**
 * Classify blob URLs after resolving the revision, decoding and containing their file paths.
 *
 * @param document - Markdown that may contain blob URLs.
 * @param lookup - Checkout-specific object check; an empty path checks the revision's root tree.
 * @returns Missing or invalid links and links whose revision cannot be resolved locally.
 */
export function missingRevisionLinks(document: string, lookup: (revision: string, file: string) => RevisionPresence): { missing: string[]; unresolved: string[] } {
  const missing: string[] = [];
  const unresolved: string[] = [];
  for (const destination of markdownDestinations(document)) {
    if (!destination.startsWith(blobPrefix)) continue;
    const target = githubBlobTarget(destination, revision => lookup(revision, '') !== 'unresolved');
    if (target === 'invalid') { missing.push(destination); continue; }
    if (!target) { unresolved.push(destination); continue; }
    const presence = lookup(target.revision, target.file);
    if (presence === 'absent') missing.push(destination);
    else if (presence === 'unresolved') unresolved.push(destination);
  }
  return { missing, unresolved };
}
