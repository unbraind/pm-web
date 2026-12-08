const historyBudget = { maxRows: 100, maxBytes: 16 * 1024 * 1024 } as const;
const resumeBudget = { maxEvents: 10_000, maxBytes: 16 * 1024 * 1024 } as const;
const searchBudget = { maxRows: 500, maxBytes: 32 * 1024 * 1024, timeoutMs: 30_000 } as const;
const sourceBudget = { maxBytes: 256 * 1024 } as const;

const historyLimit = `${historyBudget.maxRows} rows per page and ${historyBudget.maxBytes / 1024 ** 2} MiB per fixed history stream`;

/** All reads need a live grant. Tracker reads require initialization, with folder certification only for folder-dependent reads. */
export const PROJECT_READ_POLICIES = {
  'item-identity': { preflight: 'tracker', exactness: 'SDK-resolved selected item identities without extension activation', limit: 'up to 20 selected IDs per publication', gate: 'workspace' },
  'item-history': { preflight: 'tracker', exactness: 'exact item stream', ...historyBudget, limit: historyLimit, gate: 'workspace' },
  'workspace-history': { preflight: 'tracker', exactness: 'exact reserved stream', ...historyBudget, limit: historyLimit, gate: 'workspace' },
  evidence: { preflight: 'tracker', exactness: 'selected item and approved sources', ...sourceBudget, limit: `${sourceBudget.maxBytes / 1024} KiB per approved source plus evidence page budget`, gate: 'workspace' },
  activity: { preflight: 'inventory', exactness: 'SDK history with item metadata', limit: 'SDK row limits only, no 16 MiB history snapshot cap', gate: 'workspace' },
  'search-complete': { preflight: 'inventory', exactness: 'certified corpus for GET search', limit: 'no web corpus-size cap', gate: 'workspace' },
  'search-ranked': { preflight: 'inventory', exactness: 'ranked SDK page for POST search', ...searchBudget, limit: `${searchBudget.maxRows} rows and a ${searchBudget.maxBytes / 1024 ** 2} MiB / ${searchBudget.timeoutMs / 1000} s process bound`, gate: 'isolated-sdk' },
  graph: { preflight: 'inventory', exactness: 'certified corpus and native order', limit: 'no web corpus-size cap', gate: 'workspace' },
  resume: { preflight: 'tracker', exactness: 'exact publisher-selected streams', ...resumeBudget, limit: `${resumeBudget.maxEvents.toLocaleString('en-US')} events and ${resumeBudget.maxBytes / 1024 ** 2} MiB across selected streams`, gate: 'workspace' },
  configuration: { preflight: 'tracker', exactness: 'SDK project configuration', limit: 'SDK configuration read; no item corpus', gate: 'workspace' },
  contracts: { preflight: 'tracker', exactness: 'SDK capability discovery', limit: 'contract explorer page limits', gate: 'workspace' },
  reference: { preflight: 'tracker', exactness: 'SDK guide topics and templates', limit: 'guide and template output', gate: 'workspace' },
  'mutation-receipts': { preflight: 'tracker', exactness: 'SDK mutation events under the initiating edit grant', limit: 'one committed episode', gate: 'workspace' },
  'tracker-artifacts': { preflight: 'tracker', exactness: 'SDK test-run receipts, package preview, or mutation history', limit: 'operation-specific SDK limits', gate: 'workspace' },
  'project-metadata': { preflight: 'grant', exactness: 'consented packets or realtime session metadata', limit: 'operation-specific page and session limits', gate: 'service' },
  'item-folders': { preflight: 'inventory', exactness: 'SDK item and workspace projections', limit: 'operation-specific SDK or view limits', gate: 'workspace' },
} as const;

/** A route chooses its read kind, never a caller-controlled preflight flag. */
export type ProjectReadKind = keyof typeof PROJECT_READ_POLICIES;

/** A tracker-backed capability always opens an initialized provider, unlike project metadata routes. */
export type TrackerReadKind = Exclude<ProjectReadKind, 'project-metadata'>;
