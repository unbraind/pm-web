# Authorized project reads

The browser binds item details, point-in-time state, lists, search (GET and
POST), settings, activity, resume, schema and contract discovery, graph and
neighbors, evidence, and decision-inbox reads to the current project's SDK
reader. Whole-corpus views such as board, the `/pm/calendar.ics` feed, export and graph require a
certified complete read. The `/pm/calendar` JSON route uses the SDK agenda
from the start of today (UTC) to 90 days ahead through the same grant and storage
checks, with the SDK’s own page and recurrence limits. The account and share database is authorization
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

Every read requires a live grant. Tracker reads also require a pinned
initialized provider, with item-folder certification only when the projection
requires a certified item inventory. Targeted identity resolution uses the
non-activating SDK resolver and does not certify the item corpus. Packet
metadata, SSE admission and presence do not read tracker storage. Only the
projection that enforces a size limit carries it. Regenerate these tables
with `node scripts/project-read-policy-doc.ts`.

<!-- project-read-policy:begin -->
| Read kind | Preflight | Exactness | Size limit | Gate |
| --- | --- | --- | --- | --- |
| `item-identity` | Initialized tracker | SDK-resolved selected item identities without extension activation | up to 20 selected IDs per publication | Per-workspace |
| `item-history` | Initialized tracker | exact item stream | 100 rows per page and 16 MiB per fixed history stream | Per-workspace |
| `workspace-history` | Initialized tracker | exact reserved stream | 100 rows per page and 16 MiB per fixed history stream | Per-workspace |
| `evidence` | Initialized tracker | selected item and approved sources | 256 KiB per approved source plus evidence page budget | Per-workspace |
| `activity` | Initialized tracker + item-folder inventory | SDK history with item metadata | SDK row limits only, no 16 MiB history snapshot cap | Per-workspace |
| `search-complete` | Initialized tracker + item-folder inventory | certified corpus for GET search | no web corpus-size cap | Per-workspace |
| `search-ranked` | Initialized tracker + item-folder inventory | ranked SDK page for POST search | 500 rows and a 32 MiB / 30 s process bound | Per-workspace + isolated SDK process |
| `graph` | Initialized tracker + item-folder inventory | certified corpus and native order | no web corpus-size cap | Per-workspace |
| `resume` | Initialized tracker | exact publisher-selected streams | 10,000 events and 16 MiB across selected streams | Per-workspace |
| `configuration` | Initialized tracker | SDK project configuration | SDK configuration read; no item corpus | Per-workspace |
| `contracts` | Initialized tracker | SDK capability discovery | contract explorer page limits | Per-workspace |
| `reference` | Initialized tracker | SDK guide topics and templates | guide and template output | Per-workspace |
| `mutation-receipts` | Initialized tracker | SDK mutation events under the initiating edit grant | one committed episode | Per-workspace |
| `tracker-artifacts` | Initialized tracker | SDK test-run receipts, package preview, or mutation history | operation-specific SDK limits | Per-workspace |
| `project-metadata` | Project access or consent only | consented packets or realtime session metadata | operation-specific page and session limits | Project service admission |
| `item-folders` | Initialized tracker + item-folder inventory | SDK item and workspace projections | operation-specific SDK or view limits | Per-workspace |

### Routes under `/api/projects/:projectId/pm`

| Methods | Route | Read kind | Preflight |
| --- | --- | --- | --- |
| GET, HEAD | `/activity` | `activity` | Initialized tracker + item-folder inventory |
| GET, HEAD | `/agent-context` | `project-metadata` | Project access or consent only |
| GET, HEAD | `/agent-context/:packetId` | `project-metadata` | Project access or consent only |
| GET, HEAD | `/agent-context/:packetId/resume` | `resume` | Initialized tracker |
| GET, HEAD | `/aggregate` | `item-folders` | Initialized tracker + item-folder inventory |
| GET, HEAD | `/at/:itemId/:ref` | `item-folders` | Initialized tracker + item-folder inventory |
| GET, HEAD | `/board` | `item-folders` | Initialized tracker + item-folder inventory |
| GET, HEAD | `/calendar` | `item-folders` | Initialized tracker + item-folder inventory |
| GET, HEAD | `/calendar.ics` | `item-folders` | Initialized tracker + item-folder inventory |
| GET, HEAD | `/comments-audit` | `item-folders` | Initialized tracker + item-folder inventory |
| GET, HEAD | `/comments/:itemId` | `item-folders` | Initialized tracker + item-folder inventory |
| GET, HEAD | `/config` | `configuration` | Initialized tracker |
| GET, HEAD | `/config/:key` | `configuration` | Initialized tracker |
| GET, HEAD | `/context` | `item-folders` | Initialized tracker + item-folder inventory |
| GET, HEAD | `/contracts` | `contracts` | Initialized tracker |
| GET, HEAD | `/decision-inbox` | `item-folders` | Initialized tracker + item-folder inventory |
| GET, HEAD | `/dedupe-audit` | `item-folders` | Initialized tracker + item-folder inventory |
| GET, HEAD | `/deps/:itemId` | `item-folders` | Initialized tracker + item-folder inventory |
| GET, HEAD | `/docs/:itemId` | `item-folders` | Initialized tracker + item-folder inventory |
| GET, HEAD | `/events` | `project-metadata` | Project access or consent only |
| GET, HEAD | `/evidence/:item` | `evidence` | Initialized tracker |
| GET, HEAD | `/export` | `item-folders` | Initialized tracker + item-folder inventory |
| GET, HEAD | `/files/:itemId` | `item-folders` | Initialized tracker + item-folder inventory |
| GET, HEAD | `/get/:itemId` | `item-folders` | Initialized tracker + item-folder inventory |
| GET, HEAD | `/graph` | `graph` | Initialized tracker + item-folder inventory |
| GET, HEAD | `/graph/neighbors/:nodeId` | `graph` | Initialized tracker + item-folder inventory |
| GET, HEAD | `/guide` | `reference` | Initialized tracker |
| GET, HEAD | `/guide/:topicId` | `reference` | Initialized tracker |
| GET, HEAD | `/health` | `item-folders` | Initialized tracker + item-folder inventory |
| GET, HEAD | `/history/_workspace` | `workspace-history` | Initialized tracker |
| GET, HEAD | `/history/:itemId` | `item-history` | Initialized tracker |
| GET, HEAD | `/learnings/:itemId` | `item-folders` | Initialized tracker + item-folder inventory |
| GET, HEAD | `/list` | `item-folders` | Initialized tracker + item-folder inventory |
| GET, HEAD | `/list-all` | `item-folders` | Initialized tracker + item-folder inventory |
| GET, HEAD | `/list-blocked` | `item-folders` | Initialized tracker + item-folder inventory |
| GET, HEAD | `/list-canceled` | `item-folders` | Initialized tracker + item-folder inventory |
| GET, HEAD | `/list-closed` | `item-folders` | Initialized tracker + item-folder inventory |
| GET, HEAD | `/list-draft` | `item-folders` | Initialized tracker + item-folder inventory |
| GET, HEAD | `/list-in-progress` | `item-folders` | Initialized tracker + item-folder inventory |
| GET, HEAD | `/list-open` | `item-folders` | Initialized tracker + item-folder inventory |
| GET, HEAD | `/notes/:itemId` | `item-folders` | Initialized tracker + item-folder inventory |
| GET, HEAD | `/plan/:planId` | `item-folders` | Initialized tracker + item-folder inventory |
| GET, HEAD | `/presence` | `project-metadata` | Project access or consent only |
| GET, HEAD | `/schema` | `contracts` | Initialized tracker |
| GET, HEAD | `/search` | `search-complete` | Initialized tracker + item-folder inventory |
| GET, HEAD | `/stats` | `item-folders` | Initialized tracker + item-folder inventory |
| GET, HEAD | `/templates` | `reference` | Initialized tracker |
| GET, HEAD | `/templates/:name` | `reference` | Initialized tracker |
| GET, HEAD | `/test-runs` | `tracker-artifacts` | Initialized tracker |
| GET, HEAD | `/tests/:itemId` | `item-folders` | Initialized tracker + item-folder inventory |
| GET, HEAD | `/upgrade` | `tracker-artifacts` | Initialized tracker |
| GET, HEAD | `/validate` | `item-folders` | Initialized tracker + item-folder inventory |
<!-- project-read-policy:end -->

Agent Context publication (`POST /agent-context`) declares `item-identity` for
SDK resolution of the publisher's selections. It checks the initialized tracker
without activating extensions or requiring a complete item inventory. Packets
without selected items do not read the tracker. Resume still reads only the stored
canonical history streams.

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
  whole-project enumeration. Schema adds declared type names from the SDK's
  effective manifest inventory to the non-activating runtime schema. It does not
  present declarations as proof of activation. A schema-capable extension with
  no declarative type inventory sets `extension_types_unavailable: true`.
  Server logs name inventory refusals with `inventory_settings_warning` or
  `inventory_extension_types_unavailable`, without warning details or extension
  identities. Managed installations can supply type inventories through their
  activation receipts. Merely copying a legacy schema-capable extension into
  a tracker does not establish that inventory.
  Activity uses the corpus to attach item metadata to history events. Evidence
  inspects a single SDK-resolved item with its own approved-source policy, and
  does not certify the item corpus. Directory-specific
  optional reports without a matching public SDK result stay on their fixed
  report adapter. Long-lived filesystem watchers are tracked in [#381](https://github.com/unbraind/pm-web/issues/381).

## History and backend limits

History pages scan one fixed extent of the SDK-addressed stream, preserve
one-based physical positions, and reject a changed cursor prefix. The directory
adapter caps reads at 16 MiB per timeline and retains only the requested window
of up to 100 summary rows. It still validates all rows within that extent. Legacy
rows with no patch retain their position and contribute no changed fields. A
malformed record returns 503 `history_invalid_entry`, even outside the requested
page. A missing stream never starts repair or initialization. An existing item
with an absent stream returns 503 under `auto_create` and 404 under `strict_error`.

Resume enforces a shared 16 MiB and 10,000-event allowance across its selected
streams before reading excess bytes or decoding excess rows. An HTTP resume with
an oversized or changed stream returns 503 without an advanced cursor. A timeline
returns its own 503 `history_unavailable` in those cases. The standalone service
raises a typed budget refusal and propagates other storage failures. The pinned
SDK still materializes its exact snapshots. A bounded upstream producer is
tracked in [pm-cli #1830](https://github.com/unbraind/pm-cli/issues/1830) and
[pm-cli #1679](https://github.com/unbraind/pm-cli/issues/1679).

History, resume and request-triggered mutation receipts use asynchronous
storage preflight and compare logical workspace and tracker metadata once after
the final grant query. This narrow synchronous check closes the async gap for
retained data without redoing path discovery on ordinary reads. A same-byte
tracker replacement still requires a fresh resume baseline. Resume checks grant,
packet audience and revision together. A stale revision yields a conflict only
while the caller still has both project access and packet consent.

A successful item mutation acknowledges independently of its advisory receipt
read. The route wakes the durable follower and schedules graph refresh, then
reads only the initiating edit's matching SDK episode receipts under a live
grant. At most eight detached reads per project are pending. The durable follower
can recover committed events when the advisory queue is full or a read is refused.

The pinned SDK (2026.12.2) and the published 2026.12.6 SDK expose directory
options `pmRoot`, `cwd`, `author` and `noExtensions`, but no native database
workspace handle. Both returned `tracker_root_missing` in a synthetic
no-tracker probe. Native backend coverage remains blocked on
[pm-cli #1587](https://github.com/unbraind/pm-cli/issues/1587) and
[pm-cli #1588](https://github.com/unbraind/pm-cli/issues/1588).
Plain-directory conformance is no-Git coverage, not database-backend coverage.
