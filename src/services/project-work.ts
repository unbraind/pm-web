import { AsyncLocalStorage } from "node:async_hooks";
import type { RequestHandler } from "express";
import { logError, logEvent } from "../observability.ts";
import { isUnsafeMethod } from "../rate-limit.ts";

const scope = new AsyncLocalStorage<ProjectWork>();
const DEFAULT_SETTLE_MS = 5_000;

/** The app that owns work spawned from this request or one of its jobs. */
export function currentProjectWork(): ProjectWork | undefined {
  return scope.getStore();
}

/** Start work on the current app, or independently when no app owns the call. */
export function runProjectWork(task: () => Promise<unknown>, errorEvent: string, owner = currentProjectWork()): boolean {
  if (owner) return owner.start(task, errorEvent);
  void Promise.resolve().then(task).catch(error => logError(errorEvent, error));
  return true;
}

/** Own deferred project work and keep each application's shutdown independent. */
export class ProjectWork {
  private readonly timers = new Map<string, NodeJS.Timeout>();
  private pending = 0;
  private onIdle?: () => void;
  private settling?: Promise<void>;
  private stopping = false;
  private settled = false;
  private readonly timeoutMs: number;

  constructor(timeoutMs = DEFAULT_SETTLE_MS) {
    this.timeoutMs = timeoutMs;
  }

  /** Reject new requests during shutdown and retain already admitted mutations through their response hooks. */
  middleware(): RequestHandler {
    return (req, res, next) => {
      if (this.stopping) {
        res.status(503).json({ error: "Server is shutting down" });
        return;
      }
      if (isUnsafeMethod(req.method)) {
        this.pending++;
        /** Release after all finish/close listeners have had a chance to register their work. */
        const finish = (): void => {
          res.off("finish", finish);
          res.off("close", finish);
          queueMicrotask(() => this.complete());
        };
        res.once("finish", finish);
        res.once("close", finish);
      }
      scope.run(this, next);
    };
  }

  /** Admit a job immediately, including follow-up jobs spawned by an already admitted mutation. */
  start(task: () => Promise<unknown>, errorEvent: string): boolean {
    if (this.settled) return false;
    this.pending++;
    void scope.run(this, () => Promise.resolve().then(task)
      .catch(error => logError(errorEvent, error))
      .finally(() => this.complete()));
    return true;
  }

  /** Restart a project's pending timer. Once fired, its work belongs to the in-flight drain. */
  debounce(projectId: string, delayMs: number, task: () => Promise<unknown>, errorEvent: string): void {
    if (this.stopping) return;
    clearTimeout(this.timers.get(projectId));
    this.timers.set(projectId, setTimeout(() => {
      this.timers.delete(projectId);
      this.start(task, errorEvent);
    }, delayMs));
  }

  /** Stop intake and pending timers, then join active work and any app-owned producer stop within one deadline. */
  settle(stopProducer?: () => Promise<void>): Promise<void> {
    if (this.settling) return this.settling;
    this.stopping = true;
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
    if (stopProducer) this.start(stopProducer, "project_work_stop_error");
    this.settling = this.waitForIdle().finally(() => { this.settled = true; });
    return this.settling;
  }

  /** Release one admitted operation and notify shutdown when the count reaches zero. */
  private complete(): void {
    if (--this.pending === 0) this.onIdle?.();
  }

  /** Bound shutdown without cancelling a running provider or retaining a waiter after the deadline. */
  private async waitForIdle(): Promise<void> {
    if (this.pending === 0) return;
    let timer: NodeJS.Timeout | undefined;
    try {
      await new Promise<void>(resolve => {
        this.onIdle = resolve;
        timer = setTimeout(() => {
          logEvent("project_work_shutdown_timeout", { pending: this.pending, timeout_ms: this.timeoutMs }, "warn");
          resolve();
        }, this.timeoutMs);
      });
    } finally {
      clearTimeout(timer);
      this.onIdle = undefined;
    }
  }
}
