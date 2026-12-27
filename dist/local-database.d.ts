import { PGlite } from "@electric-sql/pglite";
import type { Pool } from "pg";
/**
 * PostgreSQL inside this process and in memory only, behind the interface of the `pg` pool.
 *
 * `pm web local` uses it so that a single person can open a board without a database server. The database holds the
 * local account and the project entry, which are created again at every start; items always live in the tracker.
 *
 * There is one connection. A client that begins a transaction owns it until COMMIT or ROLLBACK, and everybody else
 * waits, which is what separate connections with row locks would amount to for one user.
 */
export declare function createLocalPool(database?: PGlite): Pool;
