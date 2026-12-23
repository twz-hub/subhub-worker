# Single-source synchronization across alarms

An administrator can opt into staged synchronization for one manually supplied
subscription body. It never enables HTTP fetching. The ordinary synchronous
import/sync path remains available; staging does not change that API's response
semantics or publish partial source memberships.

The coordinator owns one job globally. The optional API is
`POST /api/subs/sync/staged` with `{id,value,subscription_userinfo?}` and
`GET /api/subs/sync/staged` for the current/last job. `GET
/api/subs/sync/staged/history?limit=20&beforeId=<job-id>&sourceId=<source-id>`
pages recent terminal jobs. An optional `sourceId` filter is applied before the
exclusive cursor; a cursor outside the selected source or evicted from the
bounded history returns 409. Requests without `sourceId` retain the legacy
`{beforeId,limit}` shape. Cancellation is exposed by
`POST /api/subs/sync/staged/cancel` with an empty object. These routes require an
administrator and the coordinator. The stage engine accepts a source already
loaded and checked by the API. Duplicate submissions while any job is active
are rejected; clients should poll the existing job instead of resubmitting.

The engine serializes status, enqueue, cancel, history reads and alarm advances
on its coordinator instance. A concurrent second enqueue therefore observes the
first active job and is rejected; a cancel cannot race an alarm into publishing
partial staged data. This lock is local to the Durable Object, which owns the
staged job storage.

The status contains only `active` and a `job` projection: `id`, `sourceId`,
`phase`, `processed`, `total`, `createdAt`, `expiresAt`, `nextAt`, optional fixed
`error` and a result containing added/removed/skipped/unchanged/retained counts.
The internal fingerprinting phase is projected as `processing` so the status
cannot disclose fingerprint or credential-related implementation details.
Times are Unix milliseconds. It excludes source URLs, node names, hosts,
credentials, raw subscription bodies, traffic headers and fingerprints.

## Durable phases

1. Enqueue accepts at most 8 MiB UTF-8 and a traffic header of at most 4096
   characters. It writes 16,000-character raw pieces, in batches of 64 storage
   keys. A durable `receiving` header comes first. A crash before all pieces
   arrive fails closed on the next alarm rather than parsing a partial body.
2. The first alarm joins the pieces, hashes the exact original body, and checks
   the current source hash. A hit finishes without parsing or D1 writes. A
   changed body is parsed and fully validated once. All existing formats are
   supported, including YAML/JSON and Base64 envelopes. This full-document
   decoding/parse phase is still bounded by existing parser limits; it is not a
   streaming YAML parser.
3. Validated nodes are persisted in pages of at most 100 nodes and 96 KiB
   including reserved fingerprint space. Every later alarm fingerprints only
   one page, persists its result and advances a durable cursor. The source is
   still unchanged. A single node whose staged representation exceeds a page
   is rejected before publication. All individual DO values remain below the
   platform's 128 KiB limit. Input is at most 5000 nodes, and the job expires
   after 48 hours; there is no user-controlled lifetime extension.
4. The final alarm joins the validated, fingerprinted pages and uses the
   existing complete-membership differential planner. It reuses fingerprints,
   so it does not reparse or re-fingerprint the whole body. Preflight policy,
   shared-node protection, configurable rename/country merge policy, the
   inventory cap and subscription-userinfo handling remain in the same store
   implementation. One transactional D1 batch atomically publishes inserts,
   renames, removals and source metadata. This final database transaction is
   intentionally not split across alarms.

The source's initial content hash, URL and membership are represented by a
fixed-size version digest. If they changed while the job was being prepared,
the final alarm reports `STAGED_SYNC_SOURCE_CHANGED` and preserves the newer
version. A deleted source similarly cannot be recreated. The only exception is
the exact staged body hash already being committed: it is recognized as an
idempotent completion, including a process interruption between D1 commit and
DO completion persistence. No source details enter status or error messages.

Before commit, estimated writes `max(1000,totalNodes*8)+64` must fit the
coordinator's observed remaining budget. Insufficient budget defers until the
next UTC reset; an estimate above the total allowance fails as
`STAGED_SYNC_OVERSIZED`. The estimate is an admission heuristic, not a write
reservation or a Cloudflare billing guarantee. Actual metered D1 checks remain
authoritative. Quota errors defer without dropping prepared pages.

On success, failure, cancellation or expiry, raw pieces and prepared pages are
deleted in bounded storage batches. The last projected result is retained as a
small header; it is replaced by the next job. A versioned terminal history
keeps the newest 32 redacted results, so later jobs do not erase recent
completion, failure or cancellation evidence. `partial` indicates an older
entry was evicted. A page cursor is the last returned job ID; if that ID has
since been evicted, the API returns 409 and the client must restart at the
newest retained page. The history contains no source URL, body, node data,
traffic header or credentials. Missing pre-feature history reads as empty;
invalid or over-capacity history fails closed and blocks writes that would
replace it. DO storage failures propagate and terminal cleanup is retried on
subsequent alarms. D1 and DO storage do not share a transaction, so consumers
must check status after interruption. There are no new D1 writes before final
commit, and no partial nodes or references are visible between fingerprinting
alarms.

`GET /api/subs/sync/staged/history/export?format=json|ndjson|csv&limit=32&beforeId=<job-id>&sourceId=<source-id>`
exports the same bounded, filtered page. JSON, NDJSON and CSV use fixed
redacted fields; the response includes SHA-256, UTF-8 byte count, `partial` and
matching-total headers. Export is read-only, capped at 128 KiB, and never
contains the body, nodes, source URL, traffic header, credentials or checkpoint
hashes. Corrupt history returns 503 and an evicted cursor returns 409.

The coordinator schedules the next stage opportunity, runs ordinary scheduler
phases fairly, invalidates data/inventory caches after a changed commit, and
resumes the persisted job on startup. Ordinary source mutations remain
protected by the data lock. No deployment, production migration or outbound
policy change is part of this feature.

## Remote source circuit integrity

For a ranged response, the first accepted `Content-Range` total is pinned for
the lifetime of that resumable checkpoint. Every later range must report the
same total as well as a matching offset and representation validator; a changed
total is treated as a mixed-representation response even when an upstream
reuses its ETag or `Last-Modified`. The checkpoint is discarded, the existing
source membership is left untouched, and the normal per-source failure circuit
records the rejected response. The body hash is not used as a substitute for
this check because hashing an assembled mixed body only proves that the mixed
bytes are internally stable, not that they came from one representation.

Scheduled resumable source fetches keep a versioned circuit per source. A
missing value means the circuit has never recorded a failure. A present value
must match the complete v1 shape and its counter, cooldown, probe lease and
last-result fields must agree. Invalid or extended values fail closed before
the engine clears or creates a resumable checkpoint and before it calls the
remote source. The invalid value is preserved for review. A checkpoint already
in the `committing` phase can still finish because it does not make another
remote request.

An administrator can call `POST /api/subs/sync/circuit/repair` with
`{ "action":"preview", "sourceId":"source-id" }`. For a corrupt record,
the response returns only a SHA-256 bound to the source ID and current
persisted value. A second
request with `action:"apply"`, `confirmed:true` and that
`expectedStateSha256` resets the circuit only if the record remains corrupt
and its digest is unchanged. The repair and scheduled advance share one
coordinator queue, so a repair cannot race a half-open probe. Missing and
valid circuits cannot be reset through this endpoint; a stale or already
repaired preview returns 409. Repair records only its fixed action and HTTP
status in the admin audit log.
