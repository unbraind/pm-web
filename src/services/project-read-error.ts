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
