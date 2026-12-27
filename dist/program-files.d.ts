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
/** Ending of a file that only the tools of a developer ask for. */
export declare const DEVELOPER_FILE: RegExp;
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
export declare function readProgram(publicDir: string): Program;
