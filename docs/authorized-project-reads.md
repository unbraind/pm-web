# Authorized project reads

The browser binds item details, point-in-time state, lists, search (GET and
POST), settings, activity, resume, schema and contract discovery, graph and
neighbors, evidence, and decision-inbox reads to the current project's SDK
reader. Whole-corpus views such as board, the `/pm/calendar.ics` feed, export and graph require a
certified complete read. The `/pm/calendar` JSON route uses the SDK month
projection through the same grant and storage checks, with the SDK’s own page
and recurrence limits. The account and share database is authorization
metadata, not a PM item store.

The directory adapter is the only supported project store today. It pins the
physical workspace and tracker after a live grant check, and joins the same
workspace queue as mutations. It checks the grant and the logical binding after
waiting and before returning data. Each scoped operation checks the resolved
directory identities again. A revoked grant returns 404. A change to effective
permission or to the same-path directory binding returns 409. No scoped reader
can be used after its callback settles. This is not a cross-store transaction
or a global snapshot across independently written streams.

## Read policy

Every read below requires a live grant and the pinned initialized provider. Add
item-folder certification only if the projection depends on the item corpus.
Only the projection that enforces a size limit carries it. Regenerate this table
with `node scripts/project-read-policy-doc.ts`.

<!-- project-read-policy:begin -->
| Read kind | Preflight | Exactness | Size limit | Gate |
| --- | --- | --- | --- | --- |
| `item-history` | Initialized tracker | exact item stream | 100 rows per page and 16 MiB per materialized snapshot | Per-workspace |
| `workspace-history` | Initialized tracker | exact reserved stream | 100 rows per page and 16 MiB per materialized snapshot | Per-workspace |
| `evidence` | Initialized tracker | selected item and approved sources | 256 KiB per approved source plus evidence page budget | Per-workspace |
| `activity` | Initialized tracker | SDK activity projection | SDK row limits only, no 16 MiB history snapshot cap | Per-workspace |
| `search-complete` | Initialized tracker + item-folder inventory | certified corpus for GET search | no web corpus-size cap | Per-workspace |
| `search-ranked` | Initialized tracker + item-folder inventory | ranked SDK page for POST search | 500 rows and a 32 MiB / 30 s process bound | Per-workspace + isolated SDK process |
| `graph` | Initialized tracker + item-folder inventory | certified corpus and native order | no web corpus-size cap | Per-workspace |
| `resume` | Initialized tracker | exact publisher-selected streams | 10,000 events and 16 MiB across materialized snapshots | Per-workspace |
| `configuration` | Initialized tracker | SDK project configuration | SDK configuration read; no item corpus | Per-workspace |
| `contracts` | Initialized tracker | SDK capability discovery | contract explorer page limits | Per-workspace |
| `workspace` | Initialized tracker + item-folder inventory | SDK item and workspace projections | operation-specific SDK or view limits | Per-workspace |
<!-- project-read-policy:end -->

## Query and graph contracts

- The immutable reader key includes adapter scope, project, principal,
  effective permission and physical directory identity. List and POST-search
  continuations authenticate that key and the normalized query around the SDK's
  own cursor. Restart pagination after upgrading, rotating the session
  signing secret, or changing the binding. Search POST stays edit-gated
  because semantic modes can invoke a configured provider. The SDK's explicit
  working directory holds its process-wide write gate for the full query. Ranked
  search runs the same SDK in a child rooted at the pinned workspace, so a slow
  provider cannot hold that gate in the server or in another project's search.
  The per-workspace admission queue still applies. A process-local SDK API that
  keeps the same project scoping is tracked in
  [pm-cli #1832](https://github.com/unbraind/pm-cli/issues/1832).
- The graph adapts the already-bound certified SDK read to pm-graph's
  `ProjectionSource` callback. Its complete single-project export keeps the
  native item ordering and graph fields. The browser substitutes a project
  slug and ID for physical workspace coordinates. SDK discovery controls the
  extension badge without importing or provisioning project code. Explicit
  provisioning and optional Neo4j synchronization are separate operations.
- Observational item reads disable extension activation. If scan folders cannot
  be established without executing an extension, the reader refuses to certify
  the corpus. Exact reads use the preflights in the table rather than requiring
  whole-project enumeration. Evidence still uses its separate approved-source
  policy for project documents. Directory-specific
  optional reports without a matching public SDK result stay on their fixed
  report adapter. Long-lived filesystem watchers are tracked in [#381](https://github.com/unbraind/pm-web/issues/381).

## History and backend limits

History pages use one exact SDK stream snapshot, preserve its one-based physical
positions and reject a changed cursor prefix. The browser gets at most 100 summary
rows with no raw patches. Legacy rows with no patch retain their physical
position and contribute no changed fields. A malformed record refuses the read
with `history_invalid_entry`, even outside the requested page. A missing stream
never starts repair or initialization. Resume checks grant, packet audience and
revision together. A stale revision yields a conflict only while the caller
still has both project access and packet consent. The history page and resume
snapshot limits above are admission limits, not I/O or allocation bounds. The
shipped SDK still materializes the full stream.
A synthetic 10,001-entry stream of about 10.75 MB was consumed for both a
one-row page and an oversized resume refusal. The bounded producer work is
tracked in [pm-cli #1830](https://github.com/unbraind/pm-cli/issues/1830) and
[pm-cli #1679](https://github.com/unbraind/pm-cli/issues/1679).

The pinned SDK (2026.12.2) and the published 2026.12.6 SDK expose directory
options `pmRoot`, `cwd`, `author` and `noExtensions`, but no native database
workspace handle. Both returned `tracker_root_missing` in a synthetic
no-tracker probe. Native backend coverage remains blocked on
[pm-cli #1587](https://github.com/unbraind/pm-cli/issues/1587) and
[pm-cli #1588](https://github.com/unbraind/pm-cli/issues/1588).
Plain-directory conformance is no-Git coverage, not database-backend coverage.
