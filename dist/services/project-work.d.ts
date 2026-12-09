import type { RequestHandler, Response } from "express";
import type { AuthRequest } from "../middleware/auth.ts";
/** The app that owns work spawned from this request or one of its jobs. */
export declare function currentProjectWork(): ProjectWork | undefined;
/** Start work on the current app, or independently when no app owns the call. */
export declare function runProjectWork(task: () => Promise<unknown>, errorEvent: string, owner?: ProjectWork | undefined): boolean;
/** Keep an admitted project handler owned even if its client closes the HTTP response early. */
export declare function ownProjectMutation(handler: (req: AuthRequest, res: Response) => Promise<unknown>): RequestHandler;
/** Own deferred project work and keep each application's shutdown independent. */
export declare class ProjectWork {
    private readonly timers;
    private pending;
    private onIdle?;
    private settling?;
    private stopping;
    private settled;
    private readonly timeoutMs;
    constructor(timeoutMs?: number);
    /** Report whether request and stream admission has stopped. */
    get isClosing(): boolean;
    /** Bind an out-of-band producer callback to this app before it schedules work. */
    inScope<T>(callback: () => T): T;
    /** Retain the handler until its actual work returns, without changing its failure semantics. */
    join<T>(operation: () => Promise<T>): Promise<T>;
    /** Reject new requests during shutdown and retain already admitted mutations through their response hooks. */
    middleware(): RequestHandler;
    /** Admit a job immediately, including follow-up jobs spawned by an already admitted mutation. */
    start(task: () => Promise<unknown>, errorEvent: string): boolean;
    /** Restart a project's pending timer. Once fired, its work belongs to the in-flight drain. */
    debounce(projectId: string, delayMs: number, task: () => Promise<unknown>, errorEvent: string): void;
    /** Stop intake and pending timers, then join active work and any app-owned producer stop within one deadline. */
    settle(stopProducer?: () => Promise<void>): Promise<void>;
    /** Release one admitted operation and notify shutdown when the count reaches zero. */
    private complete;
    /** Bound shutdown without cancelling a running provider or retaining a waiter after the deadline. */
    private waitForIdle;
}
