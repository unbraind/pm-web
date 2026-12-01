import { type ProjectHistoryReader } from './project-history.ts';
import { type HistoryEntry, type MutationEventPage, type ContractsResult, type GetItemAtResult, type GetResult, type PmCompleteListResult } from '@unbrained/pm-cli/sdk';
import { type ProjectAccess } from './project-access.ts';
/** Narrow SDK read capabilities; neither arbitrary dispatch nor caller-supplied roots cross this boundary. */
export interface ProjectItemReader extends ProjectHistoryReader {
    timeline(id: string): Promise<HistoryEntry[]>;
    mutationPage(item: string, since?: string): Promise<MutationEventPage>;
    get(id: string): Promise<GetResult>;
    complete(includeBody?: boolean): Promise<PmCompleteListResult>;
    at(id: string, ref: string): Promise<GetItemAtResult>;
    contracts(): Promise<ContractsResult>;
}
/** Safe access refusals contain no backend address or principal identity. */
export declare class ProjectReadError extends Error {
    readonly status: 404 | 409;
    /** Bind the transport status to a fixed public message. */
    constructor(status: 404 | 409);
}
/** Only fixed SDK preflight categories survive the private provider error boundary. */
export declare class ProjectReadUnavailableError extends Error {
    readonly reason: string;
    /** Retain an allowlisted category without retaining provider messages, paths or recovery arguments. */
    constructor(error: unknown);
}
type SelectedHistory = Pick<ProjectItemReader, 'historyScope' | 'entries' | 'mutationPage'>;
/** Read exact selected streams without enumerating schema folders or activating extension code. */
export declare function readAuthorizedHistory<T>(principal: string, projectId: string, read: (reader: SelectedHistory) => Promise<T>, packet?: {
    id: string;
    revision: string;
}): Promise<T>;
/** Require an item-folder inventory only when resolving an item timeline. */
export declare function readAuthorizedTimeline<T>(principal: string, projectId: string, item: string, read: (reader: Pick<ProjectItemReader, 'historyScope' | 'timeline'>) => Promise<T>): Promise<T>;
/** Run item lookups only after proving the complete observational folder inventory. */
export declare function readAuthorizedProject<T>(principal: string, projectId: string, read: (reader: ProjectItemReader, access: ProjectAccess) => Promise<T>, onAuthorized?: () => void): Promise<T>;
export {};
