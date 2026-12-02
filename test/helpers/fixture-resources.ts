import fs from 'node:fs';
import { rm } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { deferred } from './deferred.ts';
import type { TestContext } from 'node:test';

/** Register one teardown before setup, acquiring resources with immediate LIFO cleanup. */
export class FixtureResources {
  private readonly cleanups: Array<() => void | Promise<unknown>> = [];

  private readonly pending = new Set<Promise<void>>();
  private state: 'open' | 'closing' | 'closed' = 'open';
  private closing?: Promise<void>;

  constructor(t?: Pick<TestContext, 'after'>) {
    t?.after(() => this.close());
  }

  /** Register restoration, including nested disposers added while the cleanup stack drains. */
  defer(cleanup: () => void | Promise<unknown>): void {
    if (this.state === 'closed') throw new Error('Fixture scope is closed');
    this.cleanups.push(cleanup);
  }

  /** Acquire one atomic resource and register disposal before returning it to setup. */
  async acquire<T>(create: () => Promise<T>, dispose: (value: T) => void | Promise<unknown>): Promise<T> {
    if (this.state !== 'open') throw new Error('Fixture scope is closed');
    const finished = deferred<void>();
    this.pending.add(finished.promise);
    try {
      const value = await create();
      this.cleanups.push(() => dispose(value));
      if (this.closing) throw new Error('Fixture teardown interrupted acquisition');
      return value;
    } finally {
      this.pending.delete(finished.promise);
      finished.resolve();
    }
  }

  /** Restore every acquired resource even when an earlier cleanup fails; repeat calls are safe. */
  close(): Promise<void> {
    if (this.state === 'open') {
      this.state = 'closing';
      this.closing = this.disposeAll().finally(() => { this.closing = undefined; });
    }
    return this.closing ?? Promise.resolve();
  }

  /** Wait for admitted setup to register its disposers before draining in reverse order. */
  private async disposeAll(): Promise<void> {
    await Promise.all(this.pending);
    const errors: unknown[] = [];
    for (let cleanup = this.cleanups.pop(); cleanup; cleanup = this.cleanups.pop()) {
      try { await cleanup(); } catch (error) { errors.push(error); }
    }
    this.state = 'closed';
    if (errors.length) throw new AggregateError(errors, 'Fixture cleanup failed');
  }
}

/** Remove a root-only fixture when setup rejects before its cleanup handle can be returned. */
export async function failedFixtureSetup(root: string, error: unknown): Promise<never> {
  await rm(root, { recursive: true, force: true });
  throw error;
}

/**
 * Remove a fixture root, retrying while in-flight advisory work still holds transient
 * SDK workspace locks inside it. Detached receipt reads outlive the HTTP response by
 * design; they release their lock file within milliseconds, so a bounded retry keeps
 * teardown deterministic while genuine removal failures still surface.
 */
export async function removeFixtureRoot(root: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await fs.promises.rm(root, { recursive: true, force: true });
      return;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOTEMPTY' || attempt === 20) throw error;
      await delay(100);
    }
  }
}
