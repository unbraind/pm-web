import { logError } from "../observability.ts";
// Per-project mutation-event subscription manager.
//
// The primary out-of-band change detector for pm-web. Follows the pm SDK's
// committed facts with a bounded replay window for each active project, reading
// from a persistent derived index of committed mutation facts (NOT a filesystem
// scan). Another process's mutation appears on this follower within `intervalMs`.
//
// Raw file edits that bypass pm (git merge, rsync restore, manual writes) produce
// NO mutation event — the stream is a committed-mutation fact stream derived from
// history. The filesystem sweep in project-watcher.ts is therefore KEPT as a safety
// net for those bypass-pm writes; this module is the primary path for pm-authored
// mutations.
//
// Events are emitted LOCALLY only (deliverProjectEvent, NOT broadcastProjectEvent).
// Every pm-web instance reads the same shared volume and will independently observe
// the same mutation events; publishing to the Postgres bus would duplicate them
// across instances. Each instance dedupes against its own API broadcasts via the
// committed item/version receipt in sse.ts.

import path from "node:path";
import type { MutationEvent } from "@unbrained/pm-cli/sdk";
import { createMutationReplayState, followCommittedMutations, type MutationReplayState } from "./mutation-replay.ts";
import { resolveProjectDir } from "./pm-runner.ts";
import {
  consumeSignaledItemMutation,
  deliverProjectEvent,
  getActiveProjectIds,
  mutationEventIdentity,
  type SSEEvent,
} from "./sse.ts";
import { cachedProjectDir, dropInactive, positiveIntEnv } from "./watcher-utils.ts";
import { onMutationReadSignal } from "./mutation-read-signals.ts";

const DEFAULT_INTERVAL_MS = 250;
const MIN_INTERVAL_MS = 10;
const DEFAULT_RECONCILE_MS = 2_000;
const MIN_RECONCILE_MS = 500;

/** Per-project subscription state held across reconcile cycles. */
interface ProjectSubscription {
  /** AbortController for the detached async loop consuming the generator. */
  controller: AbortController;
  /** Last recovery boundary: inclusive replay timestamp by default, or the injected factory's opaque cursor. */
  cursor: string;
  /** True once the loop has exited (so reconcile knows to replace it). */
  done: boolean;
  /** Bounded item/version receipts retained across read-error restarts. */
  replay: MutationReplayState;
}

/** Options for the async generator subscription seam. Mirrors the SDK's `SubscribeMutationEventsOptions`. */
export interface SubscribeOptions {
  /** Tracker root path (`.agents/pm` under the project directory). */
  pmRoot: string;
  /** Opaque cursor or inclusive ISO timestamp lower bound. */
  since: string;
  /** Delay between empty catch-up reads. */
  intervalMs: number;
  /** Cancellation signal for a long-lived subscription. */
  signal: AbortSignal;
}

/** Result of the subscribe seam — an async generator yielding mutation events. */
export type SubscribeFn = (
  options: SubscribeOptions,
) => AsyncGenerator<MutationEvent, void, void>;

/** Dependencies for `createMutationEventReconciler`, all injectable for testing. */
export interface MutationEventWatcherDeps {
  /** Delay between empty catch-up reads passed to the SDK subscription (default 250, floor 10). */
  intervalMs?: number;
  /** Reconcile interval for the periodic sweep (default 2000, floor 500). */
  reconcileMs?: number;
  /** Returns the currently active (SSE-connected) project ids. */
  getActiveProjectIds?: () => string[];
  /** Resolves a project id to its on-disk directory, or null when the project row is absent. */
  resolveProjectDir?: (projectId: string) => Promise<string | null>;
  /** Subscription factory; defaults to bounded overlap over real committed SDK facts. */
  subscribe?: SubscribeFn;
  /** Checks whether an item mutation was already announced by this instance; returns true and consumes it. */
  consumeSignaledItemMutation?: (projectId: string, itemId: string, eventId?: string) => boolean;
  /** Emits an SSE event to the local clients of one project. */
  emit?: (projectId: string, event: SSEEvent) => void;
  /** Error sink for non-abort errors from a subscription loop. */
  onError?: (err: unknown) => void;
}

// Determine whether an error from the subscription loop is an AbortError caused
// by a deliberate stop (project went inactive or shutdown). Those must NOT be
// reported as errors — only genuine failures are routed to onError.
function isAbortError(err: unknown): boolean {
  if (err instanceof Error) {
    return err.name === "AbortError" || /^aborted/i.test(err.message);
  }
  return false;
}

/** Preserve lifecycle semantics when the durable follower wins the delivery race. */
export function mutationSSEEvent(event: MutationEvent): SSEEvent {
  return {
    id: mutationEventIdentity(event),
    type: event.type === "delete" ? "item-deleted" : event.type === "close" ? "item-closed" : "workspace-changed",
    data: { source: "mutation-events", itemId: event.item_id, operation: event.type, author: event.author },
  };
}

/**
 * Pure, testable reconciler. Holds per-project subscription state across
 * reconcile cycles. Drives the watcher without timers — tests call `reconcile()`
 * directly. Follows the same dependency-injection style as `createProjectWatchCycle`.
 */
export function createMutationEventReconciler(deps: MutationEventWatcherDeps = {}): {
  reconcile: () => Promise<void>;
  stopAll: () => Promise<void>;
} {
  const intervalMs = Math.max(MIN_INTERVAL_MS, deps.intervalMs ?? positiveIntEnv("PM_MUTATION_EVENT_INTERVAL_MS", DEFAULT_INTERVAL_MS));
  const getIds = deps.getActiveProjectIds ?? getActiveProjectIds;
  const resolveDir = deps.resolveProjectDir ?? resolveProjectDir;
  const subscribe = deps.subscribe;
  const consumeSignal = deps.consumeSignaledItemMutation ?? consumeSignaledItemMutation;
  const emit = deps.emit ?? deliverProjectEvent;
  const onError = deps.onError ?? (() => undefined);

  const subs = new Map<string, ProjectSubscription>();
  const dirCache = new Map<string, string | null>();
  const loops = new Set<Promise<void>>();
  let reconciling: Promise<void> | undefined;
  let stopped = false;
  let stopping: Promise<void> | undefined;

  // Start (or restart after error) a detached async loop that consumes the SDK
  // generator for one project. Runs independently of reconcile; errors abort
  // the subscription and the next reconcile re-establishes it from the stored cursor.
  function startLoop(projectId: string, dir: string, since: string, replay = createMutationReplayState()): void {
    const controller = new AbortController();
    const sub: ProjectSubscription = { controller, cursor: since, done: false, replay };
    subs.set(projectId, sub);

    const pmRoot = path.join(dir, ".agents", "pm");
    const releaseSignal = onMutationReadSignal(projectId, () => replay.readGate.invalidate());

    // Detached async loop — intentionally not awaited by reconcile.
    const loop = (async () => {
      try {
        const options = { pmRoot, since, intervalMs, signal: controller.signal };
        const gen = subscribe ? subscribe(options) : followCommittedMutations(options, replay);
        for await (const event of gen) {
          if (controller.signal.aborted) break;
          if (event.cursor !== undefined) sub.cursor = event.cursor;
          // An exact receipt cannot consume a different same-item mutation.
          const id = mutationEventIdentity(event);
          if (consumeSignal(projectId, event.item_id, id)) continue;
          emit(projectId, mutationSSEEvent(event));
        }
      } catch (err) {
        if (!isAbortError(err)) onError(err);
      } finally {
        releaseSignal();
        sub.done = true;
      }
    })().finally(() => { loops.delete(loop); });
    loops.add(loop);
  }

  /** Reconcile active ids without admitting a subscription after shutdown. */
  async function reconcileProjects(): Promise<void> {
    const ids = getIds();
    const active = new Set(ids);

    for (const [id, sub] of subs) {
      if (!active.has(id)) {
        sub.controller.abort();
        subs.delete(id);
        dirCache.delete(id);
      }
    }
    dropInactive(dirCache, active);

    for (const projectId of ids) {
      if (stopped) return;
      try {
        const dir = await cachedProjectDir(projectId, dirCache, resolveDir);
        if (stopped) return;
        if (!dir) continue;

        const existing = subs.get(projectId);
        if (existing?.done) {
          startLoop(projectId, dir, existing.cursor, existing.replay);
        } else if (!existing) {
          // Newly-active project: start at the tail (no history replay).
          startLoop(projectId, dir, new Date().toISOString());
        }
      } catch (err) {
        onError(err);
      }
    }
  }

  /** Ignore overlapping ticks, but retain the admitted tick for shutdown. */
  function reconcile(): Promise<void> {
    if (stopped || reconciling) return Promise.resolve();
    reconciling = reconcileProjects().finally(() => { reconciling = undefined; });
    return reconciling;
  }

  /** Abort active readers and join even previously aborted subscriptions still unwinding. */
  function stopAll(): Promise<void> {
    if (stopping) return stopping;
    stopped = true;
    for (const sub of subs.values()) sub.controller.abort();
    subs.clear();
    stopping = Promise.allSettled([reconciling, ...loops]).then(() => { dirCache.clear(); });
    return stopping;
  }

  return { reconcile, stopAll };
}

/**
 * Start the mutation-event watcher. Returns a stop function, mirroring
 * `startProjectWatcher`. Disabled entirely when `PM_REALTIME_MUTATION_EVENTS=false`.
 */
export function startMutationEventWatcher(deps: MutationEventWatcherDeps = {}): () => Promise<void> {
  if (process.env.PM_REALTIME_MUTATION_EVENTS === "false") return () => Promise.resolve();
  const reconcileMs = Math.max(MIN_RECONCILE_MS, deps.reconcileMs ?? positiveIntEnv("PM_MUTATION_EVENT_RECONCILE_MS", DEFAULT_RECONCILE_MS));
  const onError = deps.onError ?? ((err: unknown) => logError("mutation_watcher_error", err));
  const { reconcile, stopAll } = createMutationEventReconciler({ ...deps, onError });
  const timer = setInterval(() => { void reconcile().catch(onError); }, reconcileMs);
  timer.unref();
  return () => {
    clearInterval(timer);
    return stopAll();
  };
}
