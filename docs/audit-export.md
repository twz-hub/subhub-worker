# Audit export

Administrators can download the retained, redacted operation log with
`GET /api/audit/export`. The default JSON response is an object containing
`version`, `generatedAt`, `scope`, `count`, `completeHistory:false`, and an
`entries` array. `?format=ndjson` emits one metadata record followed by one
entry per line for streaming consumers. `since` selects entries at or after a
timestamp and `until` selects entries at or before a timestamp. Either bound
can be used alone. Both require `YYYY-MM-DDTHH:mm:ss.sssZ` in UTC and cannot
be in the future. Equal bounds select one millisecond. Reversed bounds return
400. Export metadata retains `since: null` when no lower bound is supplied and
includes `until` only when supplied.

`idFrom` and `idThrough` optionally constrain the inclusive audit sequence
range with positive safe-integer IDs. They compose with time, action, status,
outcome, and expiry filters before the export is paged or summarized. The
matching `GET /api/audit` endpoint applies the same bounds before computing
`matchingEntries` and selecting a page. Reversed, zero, unsafe, repeated, or
malformed IDs are rejected. These bounds only select currently retained rows;
they do not recover expired or evicted history.

`scope=full` (the default) includes metadata, bounded statistics and entries;
`scope=summary` omits entry rows; `scope=entries` omits summaries;
`scope=statistics` emits aggregate rows without entry rows or an embedded
summary object. All four scopes are supported by JSON, NDJSON and CSV. The
statistics projection includes sorted rows for action counts, action/outcome
cross-tabs, HTTP status counts, outcome counts, and UTC-day counts. JSON places
these in a `statistics` array; NDJSON emits one `type: "statistic"` record per
row after metadata; CSV emits corresponding `record_type=statistic` rows in
fixed `stat_*` columns. CSV exports use a UTF-8 BOM, stable fixed columns, CRLF
rows, and JSON-encoded `filters`/`summary` cells where present. Entry columns
contain only the fixed redacted audit fields. Download checksum headers cover
the exact bytes, including CSV BOM/line endings.

For `scope=statistics`, optional `groupBy` accepts one to three unique values
from `action,status,outcome,day,hour`. Dimensions are normalized to that
canonical order and grouped together (for example `groupBy=action,status,hour`);
each row contains only its selected dimensions and `count`. The `day` dimension
is the UTC calendar date. The `hour` dimension is the normalized UTC hour with
the minute, second and millisecond set to zero (for example
`2026-12-13T01:00:00.000Z`). JSON, NDJSON and CSV represent the same groups, and
the download cursor binds the grouping and ID/time filters so a later page
cannot change its projection. CSV appends a `stat_hour` column only when the
requested grouping contains `hour`, preserving the established columns for
existing groupings. Without `groupBy`, the existing statistics projection is
unchanged. The option is invalid for other scopes.

For grouped statistics that do not include the `outcome` dimension, add
`includeOutcomeRates=true` to return `success`, `rejected`, and `failed` counts
and their percentages for each group. Percentages use the group's full count as
denominator and are rounded to two decimals. The response metadata identifies
the opt-in projection; CSV appends fixed `stat_*_rate_percentage` columns.
The switch is invalid without grouped `scope=statistics`, when grouping by
`outcome`, or when set to anything other than a single `true`/`false` value.
Cursor fingerprints include this option, so pages cannot resume with a
different report projection. The default grouped row and CSV shapes remain
unchanged.

`failureRunMin`/`failureRunMax` select retained 5xx records that belong to a
contiguous failure run. Segment detection happens against the full retained
sequence before the other selectors are applied; 4xx and sequence gaps break a
segment. The minimum defaults to two when only a maximum is given. The same
filters and bounds apply to `GET /api/audit`, and are echoed in the export.

`scope=proof` is a separate chain-evidence projection for offline verification.
The coordinator verifies the persisted SHA-256 chain, its retention anchor, and
the correspondence between retained log entries and the chain before exporting.
The result contains only fixed entry fields (`id`, timestamp, action, status,
actor, outcome, predecessor hash and hash), the segment anchor/head, the global
head, retained/chain counts, and `integrity` (`verified` or `invalid`). JSON
contains an `entries` array; NDJSON has one metadata line followed by entry
lines; CSV uses fixed metadata and entry columns. A damaged but structurally
readable chain is exported with `integrity: "invalid"` so operators can archive
the evidence without mistaking it for proof. Malformed entries, unsupported
selectors, and any additional audit filters are rejected. `completeRetainedSet`
only says that the exported entries cover the current retained sample; it is not
a claim that events outside the retention window never existed.

To download evidence due to expire within 24 hours, read `retention.expiringThrough`
from `GET /api/audit`. If present, use this event time as `until`, for example
`GET /api/audit/export?format=ndjson&until=2026-12-07T12:00:00.000Z`. With an
unchanged retained log, `summary.byAction` matches `retention.expiringByAction`.
An export request records its own audit event after the download is prepared.

Optional `action=<fixed audited action>`, `outcome=success|rejected|failed`, and
`status=<HTTP status>` filters compose with both time bounds and all scopes.
`status` accepts one exact three-digit status from 100 through 599. Action and
outcome are validated against fixed allowlists; status is range-checked. All
supplied filters are included in the export metadata. The summary and
statistics rows reflect exactly the filtered entry set. With the same retained
records and filters, `count` equals
`matchingEntries` from [GET /api/audit](audit-log-api.md), independently of
the page size and cursor. The export lists entries in ascending audit ID order,
while the query returns the highest IDs first.

Use `expiring=24h` to export every retained entry that will age out under the
currently configured audit TTL within the next 24 hours. It composes with
`since`, `until`, `action` and `outcome`; its selection boundary is inclusive
at `maxAgeDays - 1` days old and excludes entries already past the configured
retention boundary. The
parameter is export-only and does not change retention or query pagination.
Because this coordinator retains at most 200 entries, archive externally if
the evidence must outlive the local window.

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
timezone or actor data. The summary covers the same filtered records without
adding any writes.
`byActionOutcome` adds one sorted row per action present in the selection, with
`success`, `rejected`, `failed`, and `total` counts. Each row's outcome counts
sum to its total; the columns sum to `byOutcome`, and row totals sum to `count`.
This cross-tab is bounded by the retained audit sample and exposes no request
details or identities.
`summary.longestFailureRunByAction` lists the longest run of `failed` outcomes
for each action with at least one failure, sorted by action name. Each row
contains `action`, `count`, `from`, and `through`. The calculation follows
ascending audit IDs after filtering. A success or rejection interrupts the
run for its own action only. Ties keep the first run. With `outcome=failed`,
all failures for the same action in the selection form a single run.

`summary.failureRunOutcomesByAction` uses the same order and selection. For
each action with failures, `followedBySuccess` and `followedByRejection`
count runs ended by a success or rejection of that action. If the last
matching entry for that action failed, `trailing` gives the final run's
`count`, `from` and `through`. Otherwise it is null. With `outcome=failed`,
only trailing runs remain. A later success alone cannot establish that the
same request was retried or that an incident was resolved.

`summary.longestFailureRunElapsedByAction` selects the failure run with the
widest time span for each action. `from` and `through` are the earliest and
latest timestamps in that run, even if they occur out of order. `elapsedMs`
is their difference, and `count` covers the whole run. Ties keep the first
run in audit ID order. This span cannot establish incident duration.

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
