import { PGlite, type Results } from "@electric-sql/pglite";
import { EventEmitter } from "node:events";
import type { Pool } from "pg";

/** The part of a `pg` result that pm-web reads. */
interface QueryOutcome { rows: unknown[]; rowCount: number; }

/** Adapt an in-process result to the `pg` shape; a statement without rows reports the rows it changed. */
function outcome(result: Results | undefined): QueryOutcome {
  const rows = result?.rows ?? [];
  return { rows, rowCount: rows.length || (result?.affectedRows ?? 0) };
}

/**
 * PostgreSQL inside this process and in memory only, behind the interface of the `pg` pool.
 *
 * `pm web local` uses it so that a single person can open a board without a database server. The database holds the
 * local account and the project entry, which are created again at every start; items always live in the tracker.
 *
 * There is one connection. A client that begins a transaction owns it until COMMIT or ROLLBACK, and everybody else
 * waits, which is what separate connections with row locks would amount to for one user.
 */
export function createLocalPool(database: PGlite = new PGlite()): Pool {
  let turn: Promise<void> = Promise.resolve();
  /** Wait for the connection and return the function that passes it on. */
  const acquire = async (): Promise<() => void> => {
    const previous = turn;
    let pass!: () => void;
    turn = new Promise((resolve) => { pass = resolve; });
    await previous;
    return pass;
  };
  /** Run one statement, or several without parameters as `pg` allows. */
  const execute = async (text: string, values?: unknown[]): Promise<QueryOutcome> =>
    outcome(values?.length ? await database.query(text, values) : (await database.exec(text)).at(-1));
  /** Run a statement in its own turn. */
  const query = async (text: string, values?: unknown[]): Promise<QueryOutcome> => {
    const pass = await acquire();
    try { return await execute(text, values); } finally { pass(); }
  };

  /** One borrowed client; it receives notifications like a dedicated connection. */
  class LocalClient extends EventEmitter {
    #pass: (() => void) | null = null;
    readonly #forget = database.onNotification((channel, payload) => { this.emit("notification", { channel, payload }); });

    async query(text: string, values?: unknown[]): Promise<QueryOutcome> {
      if (/^\s*BEGIN\b/i.test(text)) this.#pass = await acquire();
      if (this.#pass === null) return query(text, values);
      try { return await execute(text, values); }
      finally { if (/^\s*(COMMIT|ROLLBACK)\b(?!\s+TO\b)/i.test(text)) this.#finish(); }
    }

    release(): void {
      this.#forget();
      // A client that is given back in the middle of a transaction must not leave it open for the next one.
      if (this.#pass !== null) void database.exec("ROLLBACK").finally(() => { this.#finish(); });
    }

    #finish(): void { this.#pass?.(); this.#pass = null; }
  }

  const pool = Object.assign(new EventEmitter(), {
    query,
    connect: () => Promise.resolve(new LocalClient()),
    end: () => database.close(),
    options: { max: 20 }, totalCount: 1, idleCount: 1, waitingCount: 0,
  });
  return pool as unknown as Pool;
}
