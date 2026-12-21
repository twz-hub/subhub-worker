# Source synchronization contract

`GET /api/subs/status` is an authenticated administrator-only, read-only endpoint. Anonymous callers receive 401 and ordinary users 403. Its response uses `Cache-Control: no-store, private`. It reads at most 100 source metadata rows and the cached settings; it never fetches provider URLs. After the application's existing identity migration has completed, this request does not write D1; the shared authenticated entry point can perform that migration for legacy inventories. Provider URLs, names, body hashes, traffic credentials, node details and raw error messages are excluded.

```json
{
  "ok": true,
  "sources": [{
    "id": "source-id",
    "lastSyncAt": "2026-12-12T12:00:00.000Z",
    "lastContentChangedAt": "2026-12-11T12:00:00.000Z",
    "lastAttemptAt": "2026-12-12T12:00:00.000Z",
    "lastHashHit": 9,
    "lastHashHitAt": "2026-12-12T12:00:00.000Z",
    "attempts": 10,
    "successes": 10,
    "hashHitRate": 0.9,
    "observedSince": "2026-12-11T12:00:00.000Z",
    "lastError": null,
    "nextSyncAt": null,
    "scheduleReason": "remote_disabled",
    "observationAvailable": true
  }]
}
```

## Stable field meanings

All timestamps are UTC ISO strings or `null`; counters are nonnegative integers. Legacy database timestamps without a zone are interpreted as Shanghai time, independent of the host timezone.

| Field | Meaning |
| --- | --- |
| `lastSyncAt` | Last successful synchronization, including an unchanged-body hash hit. Falls back to the legacy D1 successful-content timestamp when no DO success exists. |
| `lastContentChangedAt` | Existing D1 `last_sync`: last accepted body whose hash differed, including the first import. It does not prove the node inventory changed. |
| `lastAttemptAt` | Last observed completed synchronization attempt, success or failure. Initial imports are not counted as synchronization attempts. |
| `lastHashHit` | Number of unchanged-body hits in the observation window, despite the singular historical field name. This is a count, not a timestamp. |
| `lastHashHitAt` | Time of the latest unchanged-body success. |
| `attempts`, `successes` | Completed synchronization attempts and successes since `observedSince`. Rate-limited or invalid input rejected before synchronization is not counted. |
| `hashHitRate` | `lastHashHit / successes`; `null` when no successes have been observed. |
| `observedSince` | Start of this source's DO observation window; `null` for unavailable history. |
| `lastError` | `null`, or `{code, at}` for the most recent failed attempt. Success clears it. Codes are fixed: `parse_failed`, `fetch_failed`, `quota_limited`, `sync_failed`. No upstream error text is stored here. |
| `nextSyncAt` | Earliest estimated eligible automatic synchronization time, accounting for the minimum 60-minute period, scheduler attempt time, the same D1 timestamp used for scheduler ordering, and quota pause. Manual sync observations do not alter the automatic scheduler's eligibility calculation. It is not an execution guarantee; round-robin work and failures may delay it. |
| `scheduleReason` | `remote_disabled`, `auto_sync_disabled`, `quota_paused`, or `scheduled`, in that precedence order. Disabled sources have `nextSyncAt: null`. |
| `observationAvailable` | Whether a DO observation window exists. Zero counters with `false` mean unknown history, not proof that no synchronization occurred. |

Observations live in the existing fixed coordinator DO, capped at 100 recently active sources, and survive DO restart. They do not enter business backups. Restoring a business backup does not rewind these instance observations: a restored source with the same ID retains its observation history, while `lastContentChangedAt` reflects the restored database. Deleting a source clears its observations. Source IDs are opaque; clients must not infer ordering, supplier identity or freshness from them. D1 body hashes remain internal and must not be used as frontend idempotency keys.

## Completed attempt history

The cumulative status above does not identify individual attempts. Administrators can query `GET /api/subs/sync/history?sourceId=<id>&outcome=changed|unchanged|parse_failed|fetch_failed|quota_limited|sync_failed&from=<utc-ms>&through=<utc-ms>&beforeId=<sequence>&limit=32`; every filter is optional, `limit` is 1–64 (default 32), and the descending exclusive cursor must still belong to the filtered retained set or the API returns 409. The ledger includes ordinary/manual and automatic source synchronization outcomes, plus staged synchronization once it reaches a terminal sync result. Cancelling a staged job before it attempts the sync is not an attempt-history event.

The coordinator stores a versioned history of at most 256 events and 96 KiB. IDs are monotonic within the retained history sequence; old prefixes are evicted and `partial` becomes true. `coverage=legacy_observations_not_reconstructed` means attempts summarized before the history feature cannot be recreated; otherwise `coverage=since_history_enabled`. Deleting a source removes its current cumulative observation but intentionally keeps the historical opaque source ID and fixed event outcomes. Each event contains only sequence, source ID, one fixed outcome, UTC millisecond timestamp and optional numeric change counts; it never stores feed content, provider URLs, node details, credentials, traffic headers or raw error strings.

`GET /api/subs/sync/history/export?format=json|ndjson|csv` returns the same filtered page and cursor semantics, up to 64 events and 96 KiB. NDJSON starts with a summary record followed by sync records; CSV has fixed UTF-8 CRLF columns and escapes spreadsheet formula prefixes. All formats return SHA-256, byte count, partial and matched-count headers. Export requests use the recovery-class per-owner/global rate limits and a fixed administrator audit action recording only route and HTTP status; `/api` and `/api/v1` share the same admission bucket. Corrupt or oversized persisted history returns 503 and is never replaced by an empty ledger.

## Manual import and synchronization

The existing `POST /api/nodes/import` accepts `mode: "text"`, string `value`, optional string `source_url`, optional string `subscription_userinfo`, and the existing name/group fields. `source_url` is only a saved source identity and does not authorize fetching. Existing sources produce 409; use synchronization for subsequent bodies. Source-bound imports require a completely valid parse, while standalone import batches keep the existing partial-success behavior.

`POST /api/subs/sync` accepts `{id, value, subscription_userinfo?}` for a manually acquired body. Without `value`, it attempts remote fetching subject to the deployment policy. Passing `value: ""`, a non-string body/header, or a partially invalid feed cannot remove the previous inventory. Requests require JSON, a valid administrator session, and the existing same-origin checks. The total encoded request body is limited to 8 MiB, so the subscription text must leave room for JSON encoding and metadata.

On the formal DO path, all imports, import previews and explicit sync requests share a persistent global allowance of 20 admitted requests per fixed 60-second window. This includes standalone pasted batches and remote-mode imports: previews can incur substantial parsing and fingerprinting work even without D1 writes. A preview followed by an import uses two admissions. A 429 response contains numeric `retry_after` and a `Retry-After` header. Rejections do not extend the window. The coordinator also permits only one buffered large request body; a concurrent request may receive 429 with a short retry instead of joining a memory-heavy queue. Retry after the indicated delay. This is a resource guard for administrators, not a new public authentication mechanism.

Body equality supplies synchronization idempotency. After a successful commit, resubmitting the same exact text returns `unchanged: true` with no D1 writes; whitespace differences can still change the body hash. Concurrent successful submissions are serialized. Hash hits still update small DO observation/limiter state, consume Worker/DO requests and D1 authentication reads, and do not refresh the saved traffic snapshot. No cross-system exactly-once delivery guarantee is claimed for network failures. The non-DO direct application harness retains D1 lease protection and has no DO admission hook.

## Source-bound dry-run and confirmation

`POST /api/subs/sync/preview` accepts the same manually acquired source body shape as manual synchronization: `{id, value, subscription_userinfo?}`. It is an administrator-only dry-run that does not fetch the saved URL or mutate subscription/node business state. Fixed audit and rate-limit admission metadata may still be recorded. It parses the complete feed and runs the same duplicate resolution, source preflight, current-fingerprint matching, shared-node protection, pinned/name-merge policy and node-capacity planning used by apply. A partial parse, invalid/empty replacement, damaged source membership or over-limit inventory is rejected rather than turned into an authoritative removal plan.

The result has `version: 1`, `scope: "saved_subscription_sync_preview"`, `dryRun: true`, `mutationsPerformed: false`, `sourceId`, `kind`, `action`, `expectedFingerprint`, `summary`, `preflight`, and lists `added`, `removed`, `renamed`, `retained`, `linked`, `unlinked`, and `conflicts`. `action` is `apply`, `unchanged`, or `retain-last-good`. Each ordinary diff list contains exact `total`, up to 100 `items`, and `truncated`; `conflicts` contains a stable duplicate-identity/name reason code and selected/ignored feed positions. `summary` counts are exact even where item details are truncated. Inventory scanning is capped at 5,000 nodes and 100 sources; an individual source membership projection is capped at 128 KiB. Preview items may contain internal node IDs and clipped names/types (rename items include before/after names), but never provider URLs, raw feed, node connection details, credentials or raw traffic headers. A retained/unchanged action never advertises candidate changes as applied changes.

For a changed body, `expectedFingerprint` is an opaque 64-character SHA-256 snapshot binding the source identity/state, input body and traffic-header digests, current inventory and relevant subscription membership, and effective preflight/merge policies. Add it to the existing manual `POST /api/subs/sync` request as `{id, value, subscription_userinfo?, expectedFingerprint}` to bind apply to the preview. The handler re-computes the same plan while holding the existing data-write lock. If the saved source, input, inventory/ownership/pinned flags or relevant policy changed, it returns HTTP 409 with zero business writes; callers should preview again. The fingerprint is an optimistic concurrency value, not a signature or authorization token, and omission retains legacy behavior. A hash-identical body remains a no-op; manual traffic-header changes do not update saved traffic on that legacy hash-hit path.

Changed-body results retain `added`, `removed`, `skipped`, `errors`, and `kind`, and now also expose `change.counts` and bounded `change.delta`. `skipped` counts already existing fingerprints, including renamed nodes; it is not an error count. `change.delta` categorizes new, withdrawn, renamed, retained, newly linked and unlinked node IDs. The unchanged result includes `added: 0`, `removed: 0`, `skipped` and `unchanged: true`; clients must treat `kind`, `errors` and `change` as optional on this path.

## Monitoring interpretation

The scheduled monitor reads this endpoint only when supplied an administrator cookie. Automatically scheduled sources with no successful synchronization for 48 hours trigger a stale alert; sources with no timestamp or observation start remain unknown. Disabled automatic synchronization does not trigger an overdue alert. At least ten successful samples are required for high/low hash-hit-rate notices. A high hit rate is expected for stable subscriptions and is informational, not a failure. Webhooks remain disabled by default.
