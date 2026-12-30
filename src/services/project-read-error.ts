import { PmCliError } from "@unbrained/pm-cli/sdk";

/** Safe access refusals contain no backend address or principal identity. */
export class ProjectReadError extends Error {
  /** HTTP status preserved by every scoped read route, including packet and storage conflicts. */
  readonly status: 403 | 404 | 409;
  /** Distinguish a visible stale packet revision from a grant or provider-binding change. */
  readonly reason: 'project_access' | 'packet_revision';

  /** Retain the distinct revision conflict after a live grant and packet-audience check. */
  constructor(status: 403 | 404 | 409, reason: 'project_access' | 'packet_revision' = 'project_access') {
    super(status === 404 ? 'Project not found' : status === 403 ? 'This project is shared as view-only.'
      : reason === 'packet_revision' ? 'Packet revision changed; refresh the current revision.' : 'Project access changed; retry the read.');
    this.name = 'ProjectReadError';
    this.status = status;
    this.reason = reason;
  }
}

/** Map scoped authorization failures consistently before any route-specific provider fallback. */
export function projectAccessFailure(error: unknown) {
  if (!(error instanceof ProjectReadError)) return undefined;
  return { status: error.status, body: { error: error.message }, reason: error.reason };
}

/** Safe reasons when an observational read cannot establish all configured item folders. */
export class ProjectInventoryPreflightError extends Error {
  /** Machine-readable inventory check, with no warning payloads or extension identities. */
  readonly code: 'inventory_settings_warning' | 'inventory_extension_types_unavailable';

  /** Preserve the private diagnostic meaning while keeping the message free of tracker metadata. */
  constructor(code: ProjectInventoryPreflightError['code']) {
    super(code === 'inventory_settings_warning' ? 'Cannot establish the complete item-folder inventory.'
      : 'Cannot establish all item folders without activating extensions.');
    this.name = 'ProjectInventoryPreflightError';
    this.code = code;
  }
}

/** What a request learns about a list that pm refuses because items have a type that is not registered. */
export interface IncompleteListBody {
  /** Explanation for the page, which shows it as it is. */
  error: string;
  /** Tells clients that waiting does not help, unlike `project_read_unavailable`. */
  code: 'project_list_incomplete';
  /** Folders with such items and how many each has. Only for people who may edit the project. */
  folders?: { folder: string; items: number }[];
}

/**
 * Explain a list that pm refuses since 2026.12.30 instead of leaving items out. Viewers get no names of the tracker.
 * pm uses the same code for files that it cannot read, alone or together with unknown types. Adding a type does not
 * solve that, so only a message about unknown types alone is explained here.
 */
export function incompleteListFailure(error: unknown, mayEdit: boolean): IncompleteListBody | undefined {
  if (!(error instanceof PmCliError) || error.code !== 'list_source_incomplete') return undefined;
  // pm names the folders only in its message: "... not registered (plants: 2, trees: 1)."
  const named = /^List source is incomplete: \d+ item\(s\) have a type that is not registered \((.+)\)\.$/s.exec(error.message)?.[1];
  if (named === undefined) return undefined;
  if (!mayEdit) {
    return { code: 'project_list_incomplete', error: 'Some items of this project have an item type that is not set up, so its items cannot be shown. People who can edit the project can solve this.' };
  }
  // A folder name may contain a comma, so an entry ends at its number.
  const folders = [...named.matchAll(/(.+?): (\d+)(?:, |$)/gs)].map(([, folder, items]) => ({ folder: folder!, items: Number(items) }));
  return {
    code: 'project_list_incomplete', folders,
    error: `Some items have an item type that is not set up (${folders.map(({ folder, items }) => `${items} in the folder "${folder}"`).join(', ')}), `
      + 'so the items of this project cannot be shown. Add the type again on the Config page under Custom Schema Types with the same folder.',
  };
}

/**
 * Keep names of the tracker out of the warnings that viewers get with a page of the list. pm reports items that it
 * leaves out as `item_list_type_unregistered:<folder>:<number>`; viewers get their number only.
 */
export function listForViewer<T extends { warnings?: unknown }>(list: T): T {
  if (!Array.isArray(list.warnings)) return list;
  const counts = list.warnings.map(warning => /^item_list_type_unregistered:.+:(\d+)$/s.exec(String(warning))?.[1]);
  const hidden = counts.reduce((sum, count) => sum + Number(count ?? 0), 0);
  const others = list.warnings.filter((_warning, index) => counts[index] === undefined);
  return { ...list, warnings: hidden === 0 ? others : [...others, `item_list_type_unregistered:${hidden}`] };
}
