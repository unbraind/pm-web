import { AsyncLocalStorage } from "node:async_hooks";
import { logError, logEvent } from "../observability.js";
import { isUnsafeMethod } from "../rate-limit.js";
const scope = new AsyncLocalStorage();
const DEFAULT_SETTLE_MS = 5_000;
/** The app that owns work spawned from this request or one of its jobs. */
export function currentProjectWork() {
    return scope.getStore();
}
/** Start work on the current app, or independently when no app owns the call. */
export function runProjectWork(task, errorEvent, owner = currentProjectWork()) {
    if (owner)
        return owner.start(task, errorEvent);
    void Promise.resolve().then(task).catch(error => logError(errorEvent, error));
    return true;
}
/** Own deferred project work and keep each application's shutdown independent. */
export class ProjectWork {
    timers = new Map();
    pending = 0;
    onIdle;
    settling;
    stopping = false;
    settled = false;
    timeoutMs;
    constructor(timeoutMs = DEFAULT_SETTLE_MS) {
        this.timeoutMs = timeoutMs;
    }
    /** Reject new requests during shutdown and retain already admitted mutations through their response hooks. */
    middleware() {
        return (req, res, next) => {
            if (this.stopping) {
                res.status(503).json({ error: "Server is shutting down" });
                return;
            }
            if (isUnsafeMethod(req.method)) {
                this.pending++;
                /** Release after all finish/close listeners have had a chance to register their work. */
                const finish = () => {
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
    start(task, errorEvent) {
        if (this.settled)
            return false;
        this.pending++;
        void scope.run(this, () => Promise.resolve().then(task)
            .catch(error => logError(errorEvent, error))
            .finally(() => this.complete()));
        return true;
    }
    /** Restart a project's pending timer. Once fired, its work belongs to the in-flight drain. */
    debounce(projectId, delayMs, task, errorEvent) {
        if (this.stopping)
            return;
        clearTimeout(this.timers.get(projectId));
        this.timers.set(projectId, setTimeout(() => {
            this.timers.delete(projectId);
            this.start(task, errorEvent);
        }, delayMs));
    }
    /** Stop intake and pending timers, then join active work and any app-owned producer stop within one deadline. */
    settle(stopProducer) {
        if (this.settling)
            return this.settling;
        this.stopping = true;
        for (const timer of this.timers.values())
            clearTimeout(timer);
        this.timers.clear();
        if (stopProducer)
            this.start(stopProducer, "project_work_stop_error");
        this.settling = this.waitForIdle().finally(() => { this.settled = true; });
        return this.settling;
    }
    /** Release one admitted operation and notify shutdown when the count reaches zero. */
    complete() {
        if (--this.pending === 0)
            this.onIdle?.();
    }
    /** Bound shutdown without cancelling a running provider or retaining a waiter after the deadline. */
    async waitForIdle() {
        if (this.pending === 0)
            return;
        let timer;
        try {
            await new Promise(resolve => {
                this.onIdle = resolve;
                timer = setTimeout(() => {
                    logEvent("project_work_shutdown_timeout", { pending: this.pending, timeout_ms: this.timeoutMs }, "warn");
                    resolve();
                }, this.timeoutMs);
            });
        }
        finally {
            clearTimeout(timer);
            this.onIdle = undefined;
        }
    }
}
//# sourceMappingURL=project-work.js.map