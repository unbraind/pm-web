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

## Query and graph contracts

- The immutable reader key includes adapter scope, project, principal,
  effective permission and physical directory identity. List and POST-search
  continuations authenticate that key and the normalized query around the SDK's
  own cursor. Restart pagination after upgrading, rotating the session
  signing secret, or changing the binding. Search POST stays edit-gated
  because semantic modes can invoke a configured provider.
- The graph adapts the already-bound certified SDK read to pm-graph's
  `ProjectionSource` callback. Its complete single-project export keeps the
  native item ordering and graph fields. The browser substitutes a project
  slug and ID for physical workspace coordinates. SDK discovery controls the
  extension badge without importing or provisioning project code. Explicit
  provisioning and optional Neo4j synchronization are separate operations.
- Observational item reads disable extension activation. If scan folders cannot
  be established without executing an extension, the reader refuses to certify
  the corpus. File-backed runtime schema remains readable. Exact stream or
  evidence reads do not need whole-project enumeration. Evidence still uses its
  separate approved-source policy for project documents. Directory-specific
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
still has both project access and packet consent. It refuses to admit more than 10,000 selected events or 16 MiB of serialized
history. Activity also refuses snapshots over 16 MiB. These are admission limits,
not I/O or allocation bounds. The shipped SDK still materializes the full stream.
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
