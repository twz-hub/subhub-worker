# Subscription source quality prediction

`sourceQualityReport` derives a bounded, conservative prediction from existing
Durable Object synchronization observations. It never fetches a provider URL,
reads node details, stores credentials, or claims a transport-level health SLA.
At most 100 source IDs are returned. Fewer than three observations have low
confidence; ten or more have high confidence. Empty sources are `unknown` with
no score. A successful sync older than seven days is stale and receives a
recency penalty. Failure rate is completed attempts minus successful attempts;
hash-hit rate is unchanged successful syncs divided by successful syncs.

The score is a planning signal only: healthy is at least 80, degraded is below
80, and stale data cannot become healthy merely because no new failures arrived.
Source identifiers are the only source identity exposed; URLs, names, hashes,
traffic headers and error text are excluded. Persistence, API routing and any
alert threshold remain owned by the coordinator/application layer.

Phase 9 adds `attemptAgeMs` and `successAgeMs` alongside their existing
timestamps. They are elapsed milliseconds relative to `generatedAt` and are
null when the corresponding timestamp is absent, invalid, or in the future.
These convenience diagnostics do not change freshness classification,
confidence, scores, or synchronization behavior.

Phase 10 adds `attemptsToNextConfidence`: the number of additional observed
attempts needed to reach the next confidence tier (3 for medium, 10 for high),
or null when confidence is already high. With no attempts it reports 3. This
is a sample-count distance only; it does not promise that future observations
will be successful and does not alter confidence, scores, status, or scheduling.

Phase 11 adds `attemptsToHighConfidence`, the non-negative attempt-count gap to
the existing 10-attempt high-confidence threshold. It is 10 when there are no
observations and zero once that threshold is met. This progress diagnostic does
not represent sample independence or outcome quality and does not alter the
existing confidence tier or any score/status decision.

Phase 12 adds `assessment.conservativeHealthyMarginPoints`, the conservative
score minus the existing healthy threshold of 80. Negative values are the
point gap below that threshold; positive values are the point margin above it.
It is null when there are no attempts. This comparison does not alter status,
which continues to use the legacy score, and is not an alert or control signal.
# API 接入

`GET /api/subs/quality` 为管理员只读接口，最多读取 100 个现存来源 ID；响应 `{ok:true,version:1,generatedAt,scope,sources}`，每来源字段遵循 `SourceQualityPrediction`，不含地址、名称或凭据。依据 DO 当前观测作确定性启发式评分，无训练模型；少量或缺失观测必须结合 confidence 判断。不发出探测，也不自动停用来源。

## Phase 3 evidence assessment

Each source now includes an additive `assessment`; existing `score`, `status`,
confidence and version 1 semantics remain stable. `method` is fixed to
`wilson_95_lower_bound_with_recency`. `reliabilityLowerBoundPercent` is the
95% Wilson lower bound for cumulative successful sync attempts, rounded down
to one decimal place. `conservativeScore` is that unrounded lower bound times
100 and `recencyMultiplier`, rounded down to an integer. The multiplier is 1
for fresh evidence, 0.35 for stale evidence and 0.5 when the success time is
unknown. With no attempts, both values are null. One successful attempt thus
has legacy score 100 but conservative score 20; 100 successful attempts yield
96. Unchanged successful bodies count as successes, without awarding extra
quality for a high hash hit rate.

Phase 6 adds `sampleUncertaintyPoints`, the observed cumulative success
percentage minus the unadjusted Wilson lower bound, rounded to one decimal
place. It estimates how much the finite sample widens the conservative
evidence gap; it is null without attempts. It is not a calibrated confidence
interval, does not include recency/error multipliers, and does not change any
score or status.

`reasons` contains only fixed codes: `no_observations`, `limited_observations`
(1–9 attempts), `stale_success`, `missing_success_time`, `observed_failures`,
and `attempt_after_last_success`. The last code means a newer attempt exists;
it does not assert a consecutive failure count or expose error text. Counters
are cumulative, so this assessment cannot detect recent recovery hidden by
old failures or promise future performance. The Wilson value is an evidence
ranking heuristic: synchronization outcomes may be correlated, so it is not
a calibrated uptime confidence guarantee. Assessment performs no reads,
writes, scheduling changes, automatic failover or outbound requests.

## Phase 4 unresolved failures

The additive assessment exposes `activeSyncError` only as one of the existing
fixed synchronization codes (`parse_failed`, `fetch_failed`, `quota_limited`,
or `sync_failed`). It is active only when the valid error timestamp is newer
than the latest successful sync, and a later success clears it. Invalid or
future errors are ignored. Active errors add the fixed `active_sync_error`
reason and apply an additional `unresolvedFailureMultiplier` of `0.5` to the
conservative score; otherwise the multiplier is `1`. The legacy `score`,
`status`, `confidence`, and version remain unchanged. This is a triage signal,
not an automatic source disablement or proof that the provider is unavailable.
Phase 13 adds `assessment.activeSyncErrorAgeMs`, the age of that unresolved
fixed-code error in milliseconds. It is null when no active synchronization
error exists and does not alter the conservative or legacy score.

## Phase 5 evidence integrity

The additive `assessment.dataQuality` array reports fixed codes when stored
counters or timestamps contradict one another: `successes_exceed_attempts`,
`hash_hits_exceed_successes`, and `attempt_before_success`. Existing
normalization still clamps successes and hash hits to their parent counters;
these flags make that correction visible without exposing raw input. The
assessment also adds `inconsistent_counters` or `inconsistent_timestamps` to
its fixed `reasons` list. Valid observations return an empty array. This does
not change legacy score/status or the conservative score calculation, and it
does not imply source failure or change synchronization behavior.

## Phase 7 timestamp consistency

The additive `assessment.dataQuality` array also reports
`success_before_observation_start` when the latest successful sync predates the
observation window, and `error_after_last_attempt` when the stored latest error
is newer than the latest attempt. Both are included in the fixed
`inconsistent_timestamps` reason. Missing or invalid timestamps remain unknown
and are not treated as contradictions. These diagnostics do not alter either
score, status, confidence, or synchronization behavior, and expose no raw error
content.

## Phase 8 hash-hit ordering

The fixed `assessment.dataQuality` code `hash_hit_after_last_attempt` flags a
last unchanged-body sync timestamp later than the latest recorded source
attempt. It is included in `inconsistent_timestamps`; absent timestamps remain
unknown. This additive integrity diagnostic does not change scores, status,
confidence, or synchronization behavior and exposes no source content.

