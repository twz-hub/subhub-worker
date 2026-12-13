# Subscription source failover (phase 2)

## Phase 20 eligibility recovery estimate

Each decision's `primary` and `backups[]` now includes
`consecutiveSuccessesToEligibility`. It is the smallest number of consecutive
successful syncs at the report time after which that source meets the same
attempt, failure-rate, success-timestamp, freshness and active-error rules used
by the current eligibility decision. An already eligible source reports `0`.
The projection advances attempts and successes, updates successful-sync time,
and clears an active sync error for each hypothetical success. It reports
`eligibilityRecoveryUnavailableReason: "failure_rate_zero"` when failures
cannot be cleared under a zero failure-rate limit, and
`eligibilityRecoveryUnavailableReason: "counter_limit"` when the maximum safe
cumulative attempt counter is insufficient. Otherwise that reason is `null`.

`recoverySummary` counts unique sources visible across the plan's configured
groups, avoiding duplicate totals when a source is shared between groups. It
includes already eligible sources, those needing one or multiple successes,
and the two distinct unreachable conditions. It is diagnostic only: a
projected success never clears observed errors or changes selection, cooldown,
notification, subscription ownership or active traffic. `automaticSwitching`
remains false.

`src/source-failover-v2.ts` produces a bounded, deterministic administrator advisory from retained sync observations. A policy declares a primary source and up to eight ordered backup source IDs per group. A backup is eligible only when it has enough attempts, a bounded failure rate, a recent successful sync, and no active sync error.

Phase 28 adds the optional policy field `backupSelection`. The default
`configured_order` preserves first-eligible selection in the configured list.
Set `freshest_success` to select the eligible backup with the greatest
remaining success-evidence freshness window; ties preserve configured order.
The choice applies to both the recommendation and the projected next
replacement if that selected source becomes unavailable. `backupPriorityIndex`
continues to identify the original configured position. This changes only the
advisory candidate, not eligibility, cooldown, subscription ownership, or
traffic. Older policies that omit the field retain configured-order behavior.

Phase 29 adds `backupSelection: "lowest_failure_rate"`. Among currently
eligible backups, the planner prefers the lowest observed cumulative failure
rate. Equal rates prefer the source with more remaining success-evidence
freshness, then the earlier configured backup. This policy is applied
consistently to both initial recommendations and single-source-loss replacement
scenarios. The existing `minAttempts` gate still applies before ranking, so a
low rate from too few observations cannot become a candidate. Omitted policy
and `configured_order` behavior remain unchanged. This remains advisory and
does not switch traffic or alter cooldown state.

The planner never fetches a source, mutates subscriptions, changes node ownership, or switches traffic. It returns `automaticSwitching: false`; `failover_recommended` is a notification/selection suggestion for a separately authorized workflow. `quota_limited` and `parse_failed` primary errors are held rather than switching automatically, because they do not prove a provider outage. A cooldown suppresses duplicate notifications but retains the candidate in the decision.

Each decision exposes a fixed `primaryReason` in addition to the overall `reason`, which may describe a backup recommendation or cooldown. Primary active errors map to distinct fixed values (`PRIMARY_QUOTA_LIMITED`, `PRIMARY_PARSE_FAILED`, `PRIMARY_FETCH_FAILED`, or `PRIMARY_SYNC_FAILED`) without changing the existing decision flow.

Each source health record also reports `lastAttemptAt` and `attemptAgeMs` when the latest attempt timestamp is a valid non-future millisecond timestamp. Missing, invalid, or future timestamps produce `null` for both fields. These are diagnostic values only; attempt recency does not change eligibility or recommendation behavior.

Each source health record also reports `lastErrorAgeMs`, the elapsed time since its most recent valid non-future error timestamp, or `null` when no such timestamp exists. It does not expose error text or alter active-error handling, eligibility, or recommendation behavior.

Each decision reports `cooldownRemainingMs` while a repeated recommendation is suppressed. It is `null` outside the active cooldown and otherwise counts down to zero based on the selected backup's prior recommendation timestamp. This is advisory timing only and does not extend or alter the configured cooldown.

Each decision also reports `backupPriorityIndex`: the zero-based position of the selected backup in the configured ordered list, for both a new recommendation and an active cooldown. It is `null` when the primary is selected or no eligible backup exists. This exposes which fallback tier won without changing first-eligible selection.

`timestampOrder` provides a fixed diagnostic comparing the valid last-attempt and last-success timestamps: `consistent` when the attempt is at or after the success, `attempt_before_success` when the timestamps contradict that expected ordering, and `unknown` when either timestamp is unavailable or invalid. It is informational only and does not alter eligibility, cooldowns, or recommendation behavior.

Each primary and backup health record includes a bounded `eligibilityReasons` array of fixed codes: `INSUFFICIENT_ATTEMPTS`, `NO_SUCCESS`, `FAILURE_RATE_EXCEEDED`, `SUCCESS_TIME_UNKNOWN`, `SUCCESS_STALE`, and `ACTIVE_SYNC_ERROR`. An empty array means the source is eligible. Multiple blockers may be reported together; for example, a source can have too few attempts and no successful sync. This makes a `no_eligible_backup` result diagnosable without exposing raw error text, URLs, or credentials. The codes describe the configured policy check, not a provider-side root cause.

Phase 10 adds `attemptsBelowMinimum` to each primary and backup health record.
It is the non-negative number of additional attempts needed to reach the
configured `minAttempts` gate, or zero when that gate is met. It is diagnostic
only; other eligibility requirements and failover decisions remain unchanged.

Phase 11 adds `successStaleRemainingMs` to each primary and backup health
record. It counts down from the configured successful-sync freshness limit,
returns zero once the observation is stale, and is `null` when the success
timestamp is unavailable or invalid. This is a diagnostic countdown only and
does not change eligibility or recommendation behavior.
Phase 12 adds `successStaleOverdueMs`, which reports how long valid successful
sync evidence has exceeded the configured freshness limit. It is zero at or
before the boundary and `null` when the success timestamp is unavailable or
invalid. It does not change eligibility or recommendation behavior.

Phase 13 adds `failureCountHeadroom` to each primary and backup health record.
It is the integer difference between the failures allowed at the current
attempt count (`floor(maxFailureRate × attempts)`) and observed failures. It is
`null` with no attempts and negative when observations exceed that allowance.
It is diagnostic only and does not change eligibility or recommendation
behavior.

Phase 14 adds `eligibleBackupCount` and `eligibleBackupPercent` to each group
decision. They summarize the configured backup list that currently passes all
existing eligibility checks; the percentage is rounded to one decimal place
and is `null` when no backups are configured. These bounded group-level
diagnostics do not change first-eligible selection, recommendation, or
scheduling behavior.

Administrators can submit `{policy}` to `POST /api/subs/failover/preview`; it is a heavy-rate-limited read-only report and does not persist cooldown state. Repeated preview calls may therefore repeat a recommendation. Caller policy is not saved or treated as an instruction to change active subscriptions.

Policy and state are strict, bounded, and sanitized. IDs are opaque safe identifiers; raw source URLs, credentials, error text, and node data are not accepted or emitted. The feature remains compatible with the remote-fetch safety gate: it consumes only existing observations and does not enable outbound fetching.

Phase 15 adds `failureRateMarginPercentagePoints` to each primary and backup
health record. It is the configured maximum failure rate minus the observed
failure rate, expressed in percentage points and rounded to two decimal places.
It is `null` when no attempts are available and may be negative when the
observed rate exceeds policy. This diagnostic does not alter eligibility or
recommendation behavior.

Phase 16 adds `successStaleAt` to each primary and backup health record. It is
the absolute millisecond timestamp at which the configured successful-sync
freshness boundary is reached, or `null` when no valid past success timestamp is
available. The existing stale rule remains strictly greater-than this boundary;
this field is explanatory only.

Phase 18 adds `decisions[].backupBlockerCounts`. For each of the six fixed
`eligibilityReasons` codes, the count is the number of configured backups in
that group reporting the code. Each count ranges from zero to the group's
backup count (at most eight). A backup can report several blockers, so the sum
can exceed the number of ineligible backups. The primary is excluded. All six
keys are present even when the backup list is empty or every backup qualifies,
in which case all counts are zero. These counts leave selection, notifications
and cooldown state unchanged.

Phase 19 adds `eligibleBackupAlternativesAfterSelection`. When an eligible
backup is selected (including during cooldown), this reports how many eligible
backups remain after it in the configured priority order. A value of zero means
the selected backup is the last currently eligible fallback; a positive value
counts later candidates only. It is `null` when the primary is selected, no
backup qualifies, the primary decision is held, or failover is disabled. The
count ranges from zero to seven, exposes no additional source data, and does
not change candidate selection or cooldown state.

`cooldownEndProjection` estimates how many options will remain if there are
no new sync observations. It is `null` unless a backup is selected. `afterMs`
is the full cooldown for a new recommendation or the remaining time for a
suppressed one. `selectedBackupFresh` says whether the selected backup's
last success will still meet the freshness limit then. `eligibleAlternatives`
counts other currently eligible backups whose last success will still meet
that limit. An observation exactly at the age limit still qualifies. These
values help flag a fallback that may go stale before another notification
can be sent. The preview does not schedule checks or save the returned state.

## Phase 21 shared selection dependencies

`selectionDependencies` shows how many groups rely on each selected source.
`selectedAsPrimary` counts healthy primary selections. `selectedAsBackup`
counts recommendations, including those in cooldown. Disabled groups and
groups with no selection contribute nothing. The same source can have both
roles across groups and appears only once, with at most 100 entries per plan.

`groupsWithoutAlternative` counts groups that would have no eligible source
left if this source became unavailable and every other observation stayed
unchanged. A selected primary has an alternative if any backup qualifies.
A selected backup needs at least one other eligible backup. The list sorts by
groups without alternatives descending, then by total selections descending,
then by source ID in ascending ASCII order. These counts describe the current
preview. They do not measure traffic or change selection or notification state.

## Phase 22 selection concentration

`selectionConcentration` summarizes how concentrated current primary and
backup selections are. `selectedGroups` counts enabled groups with a selected
source, counting each group once. `distinctSelectedSources` is the number of
selected sources. `largestSourceSharePercent` is the share of groups assigned
to the most-used source, rounded to one decimal place. `herfindahlIndex` is the
Herfindahl concentration index on a 0–10,000 scale, rounded to one decimal;
it sums the squared source shares. No selected groups returns zero counts and
`null` percentages/index. This supplements per-source dependency detail with
one bounded concentration signal. It does not measure traffic or change
selection, cooldown, notifications, or state.

## Phase 23 single-source loss scenarios

`selectionLossScenarios` considers each selected source unavailable in turn,
in `selectionDependencies` order. Each scenario holds all other observations
fixed. For each group currently selecting `unavailableSourceId`, it picks the
first eligible backup other than that source, in the group's configured order.
This includes groups with a recommendation in cooldown. Disabled groups and
groups without a selection are excluded.

Each `replacements` entry shows the `sourceId`, the number of affected groups
that would redirect to it (`redirectedGroups`) and its resulting group count
including current selections in either role (`totalSelectedGroups`). Entries
sort by redirected count descending, then source ID in ascending ASCII order.
The redirected counts plus `groupsWithoutAlternative` account for every group
currently selecting the unavailable source. At most 100 groups contribute
across all scenarios. This preview estimates group counts only. It neither
predicts traffic or provider capacity nor changes recommendations or state.

## Phase 24 post-loss concentration

Each loss scenario adds `projectedSelectionConcentration`, recomputed from
the surviving selections plus the scenario's replacement counts. Groups with
no eligible alternative are unselected in this projection. The object reports
the projected selected group count, distinct selected sources, largest source
share percentage and Herfindahl index using the same rounding and empty-pool
conventions as the current `selectionConcentration`. This shows whether a
fallback plan increases dependency on one remaining provider; it holds every
other observation fixed and does not predict traffic, capacity, or perform a
switch.

## Phase 25 remaining selection coverage

Each loss scenario adds `projectedSelectionCoverage`, describing the remaining
eligible choices for all currently selected groups after removing the failed
source. `unselectedGroups` have no choices left; `singleSourceGroups` have
exactly one; `redundantGroups` still have at least two. These three counts sum
to current `selectionConcentration.selectedGroups`. The last two sum to the
scenario's projected selected groups, and `unselectedGroups` equals the
scenario's `groupsWithoutAlternative`.

The counts include unaffected selections whose unselected standby is the
failed source. Held groups with no selection and disabled groups are excluded.
Eligible primaries and backups use the existing checks, including current
freshness, and every other observation stays fixed. The summary can reveal
that successful redirection leaves no further backup; it does not estimate
provider capacity or a later failure's effects, and changes no recommendation,
cooldown, notification, or state.

## Phase 26 exposure to a second source loss

For each entry in `selectionLossScenarios`, `worstAdditionalLoss` identifies
the remaining source whose loss would leave the most additional groups
without an eligible option. The planner counts groups that have exactly one
eligible source left after the first loss, including groups that kept their
original selection. It holds all other observations fixed.

`additionalUnselectedGroups` excludes groups already stranded by the first
loss. Add it to `groupsWithoutAlternative` to get the combined impact.
`tiedSources` counts all sources with that maximum impact, including the
reported `sourceId`, which comes first in ascending ASCII order. If no group
depends on a sole remaining source, `worstAdditionalLoss` is `null`. This
diagnostic does not trigger a switch or update cooldowns.

## Phase 27 replacement depth

Each replacement in `selectionLossScenarios[].replacements` includes
`deepestBackupPriorityIndex`, the greatest zero-based backup-list index needed
by any redirected group using that replacement source. It shows how deep the
current fallback path reaches, not a probability or a change to selection
order.
