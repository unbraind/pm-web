# Authorized project item reads

Item get, point-in-time item, history panel, offline resume, GET search, board,
export and calendar feeds share an authorized SDK binding. Post-commit realtime
announcements use it to identify matching mutation receipts before broadcasting. This is the directory-provider slice of
[roadmap #260](https://github.com/unbraind/pm-web/issues/260). Native database
item storage is not implemented by this slice.

The search UI uses POST search. A fresh POST search checks access before its
queued CLI call and does not recheck access before returning results. That
surface remains outside this directory-reader slice.

`readAuthorizedProject` resolves the current account/share grant before binding
an SDK reader. Its bounded LRU caches only immutable read capabilities, keyed by
the normalized principal, project identity, effective permission and directory
binding. It never caches grants or item values. Routes cannot supply a tracker
root or dispatch arbitrary commands through the reader.

The reader joins the same workspace queue as existing web mutations. The binding
records the physical paths and the device and inode of the project parent,
project entry, resolved workspace and resolved tracker. Workspace and tracker
symlink aliases share that physical tracker queue. SDK and CLI commands keep
their captured workspace and tracker as long as those directory identities
still match. The authorized reader rechecks the logical binding and grant
after waiting and before returning data, and verifies the resolved directories
before each scoped SDK operation. Revocation returns 404. A change to the
effective permission, slug or storage binding returns 409 and requires a fresh
request, including when a directory is replaced at the same path. This also
applies when a scoped SDK operation detects the change during its read.
A retarget while the read is queued or running does not follow the
new target and does not release data from the old target. The reader checks the
logical and physical storage identity again immediately after the final grant
or packet-consent query. That query and the synchronous identity check form the read's
admission point. The final check resolves and stats both directories and checks for
tracker settings. Its filesystem calls can block on slow storage. The reader does not
promise a transaction spanning account grants and item
storage, or a global snapshot across independently written item histories.

Directory-backed panels scan one fixed SDK history file extent, validate every row,
and retain at most the requested page plus its cursor anchor. A panel scan reads at
most 16 MiB. Resume reads at most 16 MiB and 10,000 events across the selected
streams. The HTTP routes return 503 for oversized or changing streams, with
`history_unavailable` for the panel and `unavailable` for resume. The standalone
reader throws when it cannot certify a complete result. Validation time within the ceiling depends on
stream size. A provider with an authoritative paginated read contract can avoid
that scan. [Provider follow-up #380](https://github.com/unbraind/pm-web/issues/380)

The history panel reads an authoritative SDK stream with physical indices. Offline
resume reads only the streams selected by the consented packet. Both readers
refuse structurally damaged streams before returning any rows. Invalid history
subjects return HTTP 400 with `invalid_history_item` and a recovery remedy. Both cursor types
require a fresh baseline or page if the effective grant or storage identity changes.
The active-project background watcher still follows directory-based SDK events.
An acknowledged write can be followed by its realtime receipt after the response.
Advisory publication and its workspace queue do not delay the HTTP acknowledgement.
The advisory receipt scan requires the same effective edit grant that initiated
the mutation. The durable follower can deliver committed events independently.

Every covered GET and HEAD returns `Cache-Control: no-store, private`.
Extension activation is disabled for item and contract reads; point-in-time
reads use the SDK replay kernel. Complete views retain the SDK's complete-list
certificate and pm-web's supplemental output-budget refusal. Scan folders come
from the SDK's live schema registry. If an enabled extension contributes item
types whose folders cannot be established without activating code, reads that
resolve item folders return 503. Exact workspace history, offline resume, and
post-commit mutation receipt reads can use their selected streams without
enumerating these folders. File-backed custom types remain readable without activation. Storage resolution uses asynchronous
filesystem operations before queue admission. Missing or corrupt
trackers fail closed with a safe unavailable response; reads never initialize
a replacement tracker or expose provider exception text. Failure logs retain
only an allowlisted preflight reason (such as missing or unreadable) and the
request middleware's generated request identity.

The public SDK pinned by this package currently accepts `pmRoot`, `cwd`,
`author` and `noExtensions` in `PmClientOptions`. It does not export a native
backend handle injection point. Account and share rows in PostgreSQL remain
access-control metadata, separate from authoritative PM items. Plain-directory
conformance demonstrates no-Git operation, not no-filesystem operation.

Remaining implementation slices:

- [Native provider binding and remaining reads, #380](https://github.com/unbraind/pm-web/issues/380)
- [Durable native subscriptions, retention and resync, #381](https://github.com/unbraind/pm-web/issues/381)
- [Native mutations, decisions and idempotency, #382](https://github.com/unbraind/pm-web/issues/382)

Regression coverage uses actual SDK trackers without Git, actual PostgreSQL
grants, HTTP GET/HEAD, and separate OS processes for concurrent item writes,
revocation, permission changes and project rebinding. Existing graph and resume
tests remain in place; this slice does not replace their contracts.
