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

## Manual import and synchronization

The existing `POST /api/nodes/import` accepts `mode: "text"`, string `value`, optional string `source_url`, optional string `subscription_userinfo`, and the existing name/group fields. `source_url` is only a saved source identity and does not authorize fetching. Existing sources produce 409; use synchronization for subsequent bodies. Source-bound imports require a completely valid parse, while standalone import batches keep the existing partial-success behavior.

`POST /api/subs/sync` accepts `{id, value, subscription_userinfo?}` for a manually acquired body. Without `value`, it attempts remote fetching subject to the deployment policy. Passing `value: ""`, a non-string body/header, or a partially invalid feed cannot remove the previous inventory. Requests require JSON, a valid administrator session, and the existing same-origin checks. The total encoded request body is limited to 8 MiB, so the subscription text must leave room for JSON encoding and metadata.

On the formal DO path, all imports, import previews and explicit sync requests share a persistent global allowance of 20 admitted requests per fixed 60-second window. This includes standalone pasted batches and remote-mode imports: previews can incur substantial parsing and fingerprinting work even without D1 writes. A preview followed by an import uses two admissions. A 429 response contains numeric `retry_after` and a `Retry-After` header. Rejections do not extend the window. The coordinator also permits only one buffered large request body; a concurrent request may receive 429 with a short retry instead of joining a memory-heavy queue. Retry after the indicated delay. This is a resource guard for administrators, not a new public authentication mechanism.

Body equality supplies synchronization idempotency. After a successful commit, resubmitting the same exact text returns `unchanged: true` with no D1 writes; whitespace differences can still change the body hash. Concurrent successful submissions are serialized. Hash hits still update small DO observation/limiter state, consume Worker/DO requests and D1 authentication reads, and do not refresh the saved traffic snapshot. No cross-system exactly-once delivery guarantee is claimed for network failures. The non-DO direct application harness retains D1 lease protection and has no DO admission hook.

Changed-body results retain `added`, `removed`, `skipped`, `errors`, and `kind`. `skipped` counts already existing fingerprints, including renamed nodes; it is not an error count. Renames are applied in batches but currently do not have a separate public count. The unchanged result includes `added: 0`, `removed: 0`, `skipped` and `unchanged: true`; clients must treat `kind` and `errors` as optional on this path. The existing API does not offer a dry-run removal/rename diff, so a panel must not invent those counts from import-preview totals.

## Monitoring interpretation

The scheduled monitor reads this endpoint only when supplied an administrator cookie. Automatically scheduled sources with no successful synchronization for 48 hours trigger a stale alert; sources with no timestamp or observation start remain unknown. Disabled automatic synchronization does not trigger an overdue alert. At least ten successful samples are required for high/low hash-hit-rate notices. A high hit rate is expected for stable subscriptions and is informational, not a failure. Webhooks remain disabled by default.
