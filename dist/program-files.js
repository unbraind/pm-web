import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
/** Placeholder in public/src/sw.ts for the version and the files. */
const WORKER_PROGRAM = '{"version":"none","files":[]}';
/** Files next to the page that belong to the application like the modules below `src`. */
const PAGE_FILES = ["styles.css", "app-tokens.css", "cookie-consent.css", "cookie-consent.js"];
/** Lists the modules and catalogs below `src`, without their sources and maps. */
function modules(publicDir, folder = "src") {
    return fs.readdirSync(path.join(publicDir, folder), { withFileTypes: true }).flatMap((entry) => {
        const name = `${folder}/${entry.name}`;
        if (entry.isDirectory())
            return modules(publicDir, name);
        return /\.(?:js|json)$/.test(name) ? [name] : [];
    });
}
/**
 * Reads the application and puts one version into every address.
 *
 * Browsers and the service worker keep files for a while, each for its own time. With fixed addresses, a visitor could
 * get a new module together with an old one after a release, and the application would not start. Here the page names its
 * version in the address of its first module, `/v/<version>/src/app.js`. The other modules are imported relative to it,
 * so a page always gets the files that belong to it.
 */
export function readProgramFiles(publicDir) {
    const files = [...PAGE_FILES, ...modules(publicDir)].sort();
    const read = (name) => fs.readFileSync(path.join(publicDir, name), "utf8");
    const [page, worker] = [read("index.html"), read("sw.js")];
    const hash = createHash("sha256").update(page).update(worker);
    for (const file of files)
        hash.update(`\n${file}\n`).update(read(file));
    const version = hash.digest("hex").slice(0, 16);
    const base = `/v/${version}`;
    if (!worker.includes(WORKER_PROGRAM))
        throw new Error("public/sw.js has no place for the version of the application");
    return {
        version,
        page: page.replace(/(href|src)="\/([^"?]+)(?:\?[^"]*)?"/g, (match, attribute, file) => files.includes(file) ? `${attribute}="${base}/${file}"` : match),
        worker: worker.replace(WORKER_PROGRAM, JSON.stringify({ version, files: files.map((file) => `${base}/${file}`) })),
    };
}
//# sourceMappingURL=program-files.js.map