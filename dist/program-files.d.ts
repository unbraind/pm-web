/** What the page and its service worker need to load one version of the application. */
export interface ProgramFiles {
    /** Fingerprint of all program files; any change to one of them gives a new one. */
    version: string;
    /** The page, whose addresses carry the version. */
    page: string;
    /** The service worker, which knows its version and the addresses of all its files. */
    worker: string;
}
/**
 * Reads the application and puts one version into every address.
 *
 * Browsers and the service worker keep files for a while, each for its own time. With fixed addresses, a visitor could
 * get a new module together with an old one after a release, and the application would not start. Here the page names its
 * version in the address of its first module, `/v/<version>/src/app.js`. The other modules are imported relative to it,
 * so a page always gets the files that belong to it.
 */
export declare function readProgramFiles(publicDir: string): ProgramFiles;
