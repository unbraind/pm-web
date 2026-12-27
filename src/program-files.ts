import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

/** One version of the web page with everything that belongs to it, as it was on the disk at one moment. */
export interface Program {
  /** Fingerprint of all files; any change to one of them gives a new one. */
  version: string;
  /** The page, whose addresses carry the version. */
  page: string;
  /** The service worker, which knows its version and the addresses of all its files; null before the first build. */
  worker: string | null;
  /** Contents by the address below `/v/`, such as `<version>/src/app.js`. */
  files: ReadonlyMap<string, Buffer | string>;
}

/** Placeholder in public/src/sw.ts for the version and the files. */
const WORKER_PROGRAM = '{"version":"none","files":[]}';

/** Ending of a file that only the tools of a developer ask for. */
export const DEVELOPER_FILE = /\.(?:js\.map|ts)$/;

/** Files next to the page that belong to the application like the modules below `src`. */
const PAGE_FILES = ["styles.css", "app-tokens.css", "cookie-consent.css", "cookie-consent.js"];

/** Lists the files below `src` whose names end in one of the given ways. */
function filesBelow(publicDir: string, ending: RegExp, folder = "src"): string[] {
  return fs.readdirSync(path.join(publicDir, folder), { withFileTypes: true }).flatMap((entry) => {
    const name = `${folder}/${entry.name}`;
    if (entry.isDirectory()) return filesBelow(publicDir, ending, name);
    return ending.test(name) ? [name] : [];
  });
}

/**
 * Reads the application and puts one version into every address.
 *
 * Browsers and the service worker keep files for a while, each for its own time. With fixed addresses, a visitor could
 * get a new module together with an old one after a release, and the application would not start. Here the page names its
 * version in the address of its first module, `/v/<version>/src/app.js`. The other modules are imported relative to it,
 * so a page gets the files that belong to it, or none.
 *
 * The contents stay in memory, so a build next to a running server cannot change what an address means.
 */
export function readProgram(publicDir: string): Program {
  const contents = new Map([...PAGE_FILES, ...filesBelow(publicDir, /\.(?:js|json)$/)].sort()
    // The generated files are missing in a fresh checkout until the first build.
    .filter((name) => fs.existsSync(path.join(publicDir, name)))
    .map((name) => [name, fs.readFileSync(path.join(publicDir, name))]));
  const page = fs.readFileSync(path.join(publicDir, "index.html"), "utf8");
  const workerFile = path.join(publicDir, "sw.js");
  const worker = fs.existsSync(workerFile) ? fs.readFileSync(workerFile, "utf8") : null;
  if (worker?.includes(WORKER_PROGRAM) === false) throw new Error("public/sw.js is older than its source. Run npm run build:frontend.");
  const hash = createHash("sha256").update(page).update(worker ?? "");
  for (const [name, content] of contents) hash.update(`\n${name}\n`).update(content);
  const version = hash.digest("hex").slice(0, 16);
  /** Returns the address of a file of this version. */
  const address = (name: string): string => `/v/${version}/${name.split("/").map(encodeURIComponent).join("/")}`;
  const ownPage = page.replace(/(href|src)="\/([^"?]+)(?:\?[^"]*)?"/g, (match, attribute: string, name: string) => contents.has(name) ? `${attribute}="${address(name)}"` : match);
  return {
    version,
    page: ownPage,
    worker: worker?.replace(WORKER_PROGRAM, JSON.stringify({ version, files: ["index.html", ...contents.keys()].map(address) })) ?? null,
    files: new Map<string, Buffer | string>([
      [`${version}/index.html`, ownPage],
      ...[...contents].map(([name, content]) => [`${version}/${name}`, content] as const),
      // Only the tools of a developer ask for sources and maps, so neither the version nor the worker depends on them.
      ...filesBelow(publicDir, DEVELOPER_FILE).map((name) => [`${version}/${name}`, fs.readFileSync(path.join(publicDir, name))] as const),
    ]),
  };
}
