# Source synchronization SLA

`evaluateSourceSla(rows, policy?, nowMs?)` is a deterministic report-only evaluator over existing Durable Object sync observations. It performs no remote fetch, database write, source disablement, retry, or scheduling change. The application API layer owns authentication and selecting current source IDs.

The default version-1 policy requires at least five observed attempts, allows a failure rate up to 50%, and marks the last successful sync stale after seven days. A failure rate strictly above the allowed threshold or a last successful sync strictly older than the stale bound is a breach. Policy bounds are 60 seconds through 30 days, one through 100 attempts, and a failure rate between zero and one. Unknown keys and malformed policies are rejected.

`enabled:false` sources and sources below the minimum attempt count remain `unknown`; this avoids treating absent or sparse observations as healthy or failing. A source with no successful observation cannot be declared stale because there is no reliable retained start boundary for its service expectation. Hash-hit ratios do not affect SLA. Output contains source IDs, bounded counters, fixed finding codes, and policy; provider URLs, names, error text, traffic headers and credentials are omitted.

If retained observations report successes but have no usable `lastSyncAt` (including a timestamp later than report generation), the source is also `unknown` with `dataQuality: "missing_success_timestamp"`; it is not silently counted as within SLA. Independently observable failure-rate breaches still take precedence and remain `breached`. This is a conservative compatibility rule for incomplete/legacy telemetry; it does not rewrite observation state.

Each source also reports additive `latestAttempt: { at, ageMs, outcome, errorCode }` evidence. `outcome` is `success` only when the retained latest attempt and latest successful sync timestamps agree, and `failure` only when a supported fixed error code is timestamped at the latest attempt; inconsistent, missing, or future attempt evidence is `unknown` (with `at` and `ageMs` null for a future/missing attempt). `ageMs` is the non-negative elapsed age at report generation for valid evidence. The optional error code is limited to the existing fixed sync error codes. This field is diagnostic only: a recent failed attempt does not bypass the minimum-attempt threshold or change cumulative SLA status/findings.

The underlying counters are cumulative over retained DO observations, not a reconstructed rolling SLA window. Each source reports additive `observationWindowMs`, the elapsed time from a valid non-future `observedSince` to report generation; missing or future start evidence yields `null`. It describes the age of retained cumulative evidence, not a rolling measurement window, and does not affect eligibility or findings. This is an operational summary for triage, not a contractual uptime guarantee or platform availability measurement. Alerts never imply automatic remediation.

Each source also reports `attemptsBelowMinimum`, the non-negative gap between its retained attempts and the policy's `minimumAttempts`. A value of zero means only that the attempt-count gate is met; it does not imply that the source is enabled, has usable timestamps, or meets the SLA. The field is diagnostic and does not change status or findings.

Each source also reports `staleInMs`, the non-negative time remaining before its last successful sync crosses the configured stale threshold. It is `null` when no usable success timestamp exists and zero both at the exact boundary and after it; consumers must use the finding/status to distinguish those cases. The stale breach remains strict (`staleMs > staleAfterMs`), and this countdown does not change evaluation or scheduling.

Each source also reports `lastHashHitAgeMs`, the elapsed age of the latest unchanged-body sync hit. It is `null` when no valid non-future hit timestamp exists. This diagnostic does not alter cumulative attempts, success rate, SLA status, or findings.

Phase 10 adds `failureRateMarginPercentagePoints`: the configured maximum failure
rate minus the observed cumulative failure rate, expressed in percentage points
and rounded to one decimal place. A negative value means the observed rate is
above the policy threshold; exactly zero remains within SLA because the breach
comparison is strict. It is `null` when there are no attempts. The margin is a
diagnostic only and does not change the SLA decision.

Phase 11 adds `successAgeMs`, the elapsed age of a valid latest-success timestamp
at report generation. It is `null` when no usable non-future success timestamp
exists. This mirrors existing freshness evidence in a direct numeric form and
does not alter stale findings or status.

Phase 12 adds `staleOverdueMs`, the non-negative elapsed time beyond the
configured stale threshold. It is zero before or exactly at the boundary and
positive only after the strict stale breach; it is `null` without a usable
success timestamp. Use the finding/status to distinguish a zero from a breach;
this diagnostic does not change evaluation or scheduling.

Phase 13 adds `failureCountHeadroom`, the integer difference between failures
allowed at the current attempt count (`floor(maximumFailureRate × attempts)`)
and observed failures. It is `null` with no attempts and negative when current
observations exceed the allowance. It does not project future attempts or alter
SLA evaluation.

Phase 14 adds `hashHitPercent`, the percentage of successful syncs that matched
an unchanged body, rounded to one decimal place. It is `null` when there are no
successful syncs and is bounded to 0–100% by the normalized observation counts.
It is diagnostic only and does not affect failure-rate calculation, SLA status,
or findings.

Phase 15 adds `staleThresholdAt`, the absolute timestamp at which the latest
usable successful sync reaches the configured stale threshold. It is `null`
when no usable non-future success timestamp exists. The existing breach remains
strictly after this instant; the timestamp is display/planning context only and
does not change findings, scheduling, or SLA status.

Phase 16 adds `summary.staleSuccesses`, the count of sources with the fixed
`SLA_SYNC_SUCCESS_STALE` finding. It is a bounded subset of `summary.breached`
and separates freshness breaches from failure-rate breaches without exposing
additional source data or changing per-source evaluation.

Phase 17 adds `summary.failureRateBreaches`, the count of sources with the
fixed `SLA_SYNC_FAILURE_RATE_EXCEEDED` finding. A source may be counted in both
breach summaries when both findings apply; the fields are diagnostic and do
not change per-source evaluation.

Phase 18 adds `summary.sourcesMissingSuccessTimestamp`. It counts sources
with at least one retained success and no usable non-future `lastSyncAt`.
The count includes disabled sources and sources below the minimum attempt
count. It can overlap with `failureRateBreaches` and does not change
per-source status or findings.

# API 接入

`GET /api/subs/sla` 为管理员只读摘要。启用状态仅在部署远程开关精确为 `true` 且 `auto_sync_min>0` 时成立；这不会打开开关。响应提供累计窗口及 fixed finding code，不返回来源名称、地址或错误正文。
