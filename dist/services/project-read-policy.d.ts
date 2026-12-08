/** All reads need a live grant. Tracker reads require initialization, with folder certification only for folder-dependent reads. */
export declare const PROJECT_READ_POLICIES: {
    readonly 'item-identity': {
        readonly preflight: 'tracker';
        readonly exactness: 'SDK-resolved selected item identities without extension activation';
        readonly limit: 'up to 20 selected IDs per publication';
        readonly gate: 'workspace';
    };
    readonly 'item-history': {
        readonly maxRows: 100;
        readonly maxBytes: number;
        readonly preflight: 'tracker';
        readonly exactness: 'exact item stream';
        readonly limit: string;
        readonly gate: 'workspace';
    };
    readonly 'workspace-history': {
        readonly maxRows: 100;
        readonly maxBytes: number;
        readonly preflight: 'tracker';
        readonly exactness: 'exact reserved stream';
        readonly limit: string;
        readonly gate: 'workspace';
    };
    readonly evidence: {
        readonly maxBytes: number;
        readonly preflight: 'tracker';
        readonly exactness: 'selected item and approved sources';
        readonly limit: `${number} KiB per approved source plus evidence page budget`;
        readonly gate: 'workspace';
    };
    readonly activity: {
        readonly preflight: 'inventory';
        readonly exactness: 'SDK history with item metadata';
        readonly limit: 'SDK row limits only, no 16 MiB history snapshot cap';
        readonly gate: 'workspace';
    };
    readonly 'search-complete': {
        readonly preflight: 'inventory';
        readonly exactness: 'certified corpus for GET search';
        readonly limit: 'no web corpus-size cap';
        readonly gate: 'workspace';
    };
    readonly 'search-ranked': {
        readonly maxRows: 500;
        readonly maxBytes: number;
        readonly timeoutMs: 30000;
        readonly preflight: 'inventory';
        readonly exactness: 'ranked SDK page for POST search';
        readonly limit: `500 rows and a ${number} MiB / ${number} s process bound`;
        readonly gate: 'isolated-sdk';
    };
    readonly graph: {
        readonly preflight: 'inventory';
        readonly exactness: 'certified corpus and native order';
        readonly limit: 'no web corpus-size cap';
        readonly gate: 'workspace';
    };
    readonly resume: {
        readonly maxEvents: 10000;
        readonly maxBytes: number;
        readonly preflight: 'tracker';
        readonly exactness: 'exact publisher-selected streams';
        readonly limit: `${string} events and ${number} MiB across selected streams`;
        readonly gate: 'workspace';
    };
    readonly configuration: {
        readonly preflight: 'tracker';
        readonly exactness: 'SDK project configuration';
        readonly limit: 'SDK configuration read; no item corpus';
        readonly gate: 'workspace';
    };
    readonly contracts: {
        readonly preflight: 'tracker';
        readonly exactness: 'SDK capability discovery';
        readonly limit: 'contract explorer page limits';
        readonly gate: 'workspace';
    };
    readonly reference: {
        readonly preflight: 'tracker';
        readonly exactness: 'SDK guide topics and templates';
        readonly limit: 'guide and template output';
        readonly gate: 'workspace';
    };
    readonly 'mutation-receipts': {
        readonly preflight: 'tracker';
        readonly exactness: 'SDK mutation events under the initiating edit grant';
        readonly limit: 'one committed episode';
        readonly gate: 'workspace';
    };
    readonly 'tracker-artifacts': {
        readonly preflight: 'tracker';
        readonly exactness: 'SDK test-run receipts, package preview, or mutation history';
        readonly limit: 'operation-specific SDK limits';
        readonly gate: 'workspace';
    };
    readonly 'project-metadata': {
        readonly preflight: 'grant';
        readonly exactness: 'consented packets or realtime session metadata';
        readonly limit: 'operation-specific page and session limits';
        readonly gate: 'service';
    };
    readonly 'item-folders': {
        readonly preflight: 'inventory';
        readonly exactness: 'SDK item and workspace projections';
        readonly limit: 'operation-specific SDK or view limits';
        readonly gate: 'workspace';
    };
};
/** A route chooses its read kind, never a caller-controlled preflight flag. */
export type ProjectReadKind = keyof typeof PROJECT_READ_POLICIES;
/** A tracker-backed capability always opens an initialized provider, unlike project metadata routes. */
export type TrackerReadKind = Exclude<ProjectReadKind, 'project-metadata'>;
