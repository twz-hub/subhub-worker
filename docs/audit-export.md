# Audit export

Administrators can download the retained, redacted operation log with
`GET /api/audit/export`. The default JSON response is an object containing
`version`, `generatedAt`, `scope`, `count`, `completeHistory:false`, and an
`entries` array. `?format=ndjson` emits one metadata record followed by one
entry per line for streaming consumers. `?since=<UTC ISO millisecond>` filters
entries at or after the supplied timestamp. The timestamp must use the exact
UTC millisecond format `YYYY-MM-DDTHH:mm:ss.sssZ` and cannot be in the future.
Optional `action=<fixed audited action>` and `outcome=success|rejected|failed`
filters compose with `since`; all filters are validated against fixed allowlists
and are included in the export metadata. The summary reflects exactly the
filtered entry set. With the same retained records and filters, `count` equals
`matchingEntries` from [GET /api/audit](audit-log-api.md), independently of
the page size and cursor. The export lists entries in ascending audit ID order,
while the query returns the highest IDs first.

Metadata `timeRange.from` and `timeRange.through` identify the oldest and newest
timestamps in the filtered entries; both are null when no retained entry
matches. This is evidence coverage only, not a claim that no omitted event
occurred between those timestamps.
`timeRangeAgeMs.oldest` and `.newest` give their non-negative ages relative to
`generatedAt`, or null for an empty result, so consumers can assess evidence
recency without deriving it from timestamps. They are not an alert or a
completeness claim.
`largestGapMs` reports the largest interval between adjacent timestamps in the
filtered retained entries, or null with fewer than two entries. It is computed
only over the bounded exported evidence and is not proof that an event was
missing during a gap.
`ageDistribution` classifies those same filtered entries relative to
`generatedAt` into `underOneHour`, `oneToTwentyFourHours`, and
`atLeastTwentyFourHours` counts. Empty results return zero counts. The buckets
are descriptive only and do not affect retention or alerting.
Phase 10 adds `medianAgeMs`, the median age of those same filtered entries,
rounded to the nearest millisecond; it is null when no entry matches. Like the
age buckets, this measures only the exported retained evidence and makes no
claim about events outside that bounded set.
`p90AgeMs` reports the nearest-rank 90th-percentile age over those filtered
entries (rank `ceil(count × 0.9)` in ascending age order); it is null for an
empty result. It is a bounded recency diagnostic, not an alert threshold or a
completeness claim.

The export is deliberately bounded to the existing 200-entry and seven-day
retention policy. It is not a complete audit archive. Metadata also contains a
deterministic `summary`: `byAction` is a sorted list of fixed audited action
names and counts, `byStatus` contains sorted HTTP status/count pairs,
`byOutcome` always contains `success`, `rejected`, and `failed` counters, and
`byUtcDay` groups the same filtered entries by UTC calendar date with
per-outcome counts. Daily buckets are sorted by date and do not expose local
timezone or actor data. The summary follows the `since` filter and is bounded
by the same retained entries; it does not add a database or coordinator write.
`summary.longestFailureRun` reports the longest sequence of consecutive
`failed` outcomes in the filtered retained entries, with its count and first/
last timestamps; it is null when the selection contains no failures. Sequence
ordering follows retained audit IDs. It describes only this filtered evidence,
not an incident classification or complete history.
Entries contain only the
fixed action, status, actor, outcome, sequence and timestamp fields; request
bodies, credentials, cookies, IP addresses, usernames and internal errors are
never exported. Invalid, duplicate, unknown or future query parameters return
400 without echoing their values. The endpoint is authenticated as an admin,
does not mutate D1, and is not a backup substitute.
