import { runCalendar, PmClient, type ContractsResult, type GetItemAtResult, type GetResult, type PmCompleteListResult, type PmSettings, type GetContractsOptions } from '@unbrained/pm-cli/sdk';
import type { EvidenceInspectionInput } from '../evidence-inspection.ts';
import { inspectEvidence } from './evidence-inspection.ts';
import { singleFlightMutationPage } from './history-read-gate.ts';
import { readPinnedProjectGraph } from './project-graph.ts';
import { type HistoryWindowRequest, type ProjectHistoryBudget, type ProjectHistorySnapshot, type ProjectHistoryWindow } from './project-history.ts';
import { type TrackerReadKind } from './project-read-policy.ts';
export { ProjectReadError } from './project-read-error.ts';
import { type ProjectAccess, type ProjectPacketBinding } from './project-access.ts';
/** Fixed, read-only browser command set. Unlisted actions cannot cross this seam. */
export type ProjectListAction = 'list' | 'list-draft' | 'list-open' | 'list-in-progress' | 'list-blocked' | 'list-closed' | 'list-canceled';
/** Read commands with route-controlled argument shapes. */
export type ProjectReadAction = 'comments' | 'notes' | 'context' | 'activity' | 'stats' | 'aggregate' | 'health' | 'deps' | 'learnings' | 'test' | 'validate' | 'files' | 'docs' | 'guide' | 'templates' | 'test-runs' | 'upgrade-preview' | 'comments-audit' | 'dedupe-audit';
/** Narrow SDK read capabilities; neither arbitrary dispatch nor caller-supplied roots cross this boundary. */
export interface ProjectItemReader {
    get(id: string): Promise<GetResult>;
    /** Resolve one item through the SDK locator without reading its contents or loading extensions. */
    resolveItemId(id: string): Promise<string | null>;
    complete(includeBody?: boolean): Promise<PmCompleteListResult>;
    at(id: string, ref: string): Promise<GetItemAtResult>;
    /** Read base runtime schema and manifest declarations without importing project code. */
    schema(): Promise<{
        runtime: ContractsResult['runtime_schema'];
        types: string[];
        finished: string[];
        extension_types_unavailable?: true;
    }>;
    contracts(selection?: Pick<GetContractsOptions, 'availabilityOnly' | 'action' | 'schemaOnly'>): Promise<ContractsResult>;
    settings(): Promise<PmSettings>;
    graph(): ReturnType<typeof readPinnedProjectGraph>;
    calendar(): ReturnType<typeof runCalendar>;
    /** Read one exact selected stream within the caller's remaining allowance. */
    history(id: string, budget?: ProjectHistoryBudget): Promise<ProjectHistorySnapshot>;
    /** Validate one authoritative timeline while retaining a bounded window. */
    historyWindow(id: string, request: HistoryWindowRequest): Promise<ProjectHistoryWindow>;
    list(action: ProjectListAction, filters: Record<string, string | boolean>, after?: string): Promise<unknown>;
    search(query: string, options: NonNullable<Parameters<PmClient['search']>[1]>, after?: string): Promise<unknown>;
    command(action: ProjectReadAction, options?: Record<string, string>): Promise<unknown>;
    config(key?: string): ReturnType<PmClient['config']>;
    plan(id: string): ReturnType<PmClient['planShow']>;
    evidence(input: EvidenceInspectionInput): ReturnType<typeof inspectEvidence>;
    mutationPage(item: string, since?: string): ReturnType<typeof singleFlightMutationPage>;
    readonly scope: string;
}
/** Only fixed SDK preflight categories survive the private provider error boundary. */
export declare class ProjectReadUnavailableError extends Error {
    /** Category kept for the server log, since the provider's own message is dropped. */
    readonly reason: string;
    /** Retain an allowlisted category without retaining provider messages, paths or recovery arguments. */
    constructor(error: unknown);
}
/**
 * Bind a live authorized project to observational SDK capabilities, then reauthorize before releasing data.
 * The workspace queue is the physical tracker captured with the binding. Recheck after waiting so a revoked,
 * rebound, or retargeted request never starts a storage read. The reader uses that same pin, so a symlink
 * change cannot move it onto the new target while it holds the old queue. The final grant and storage
 * comparison is the read's authorization linearization point; callers must send the result without further
 * asynchronous work. Reader facades expire in finally when the callback settles, including failures.
 * This is not a cross-store snapshot. The optional observer acknowledges initial
 * authorization for deterministic scheduling; it replaces no SDK or grant operation.
 */
export declare function readAuthorizedProject<T>(principal: string, projectId: string, kind: TrackerReadKind, read: (reader: ProjectItemReader, access: ProjectAccess) => Promise<T>, onAuthorized?: () => void, options?: {
    packet?: ProjectPacketBinding;
}): Promise<T>;
