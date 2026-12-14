# Node pool batch planner

`planNodePoolBatch(candidates, limit, after, wrap = true)` selects a deterministic bounded batch from at most 5,000 existing node summaries. The base priority is never-checked nodes, then pinned nodes, then oldest check time, then node ID. Pinned preference applies within checked/unchecked status; source ownership, endpoint, credentials and node status do not affect selection. Each selected candidate includes a fixed `selectionReason`: `never_checked`, `pinned`, or `oldest_check`, describing the first applicable selection factor without exposing extra input fields. `metrics.priorityBuckets` reports eligible, selected and deferred counts plus `selectedPercent` coverage for each fixed reason. Coverage is selected/eligible rounded to one decimal; empty buckets return `null`, not a fabricated zero-percent observation. These bounded counts never include node details. `cursorStatus` is `initial` when no cursor was requested, `continued` when `after` matched a candidate, and `stale_restart` when the cursor ID is syntactically valid but no longer exists in the snapshot. A stale cursor restarts at base order. With a valid `after` ID from the inventory, selection continues after that candidate in base order and wraps at the end by default. Supply the response's `nextCursorId` as `after` for the next page. The planner never removes or disables candidates.

An optional final `strategy` argument accepts `age_first` to order checked nodes by oldest `lastCheckAt`, using pinned status only as a tie-breaker after equal timestamps. Never-checked nodes remain first. This avoids recently checked pinned nodes continually jumping ahead of older checks while retaining the familiar pinned preference on equal age. The default `priority` strategy preserves the original absolute pinned preference. Cursor continuation and wrap use the selected strategy's ordering; priority reason labels and bucket summaries remain unchanged.

The binary heap scans each supplied summary and retains at most `limit + 1` candidates: the selected batch and one deferred boundary item. With the current health concurrency limit of 3, a 5,000-node pool examines 5,000 lightweight summaries but returns only 3 selections, instead of sorting all 5,000. Selection takes `O(N log(K + 1))` work and `O(K)` heap space for batch size `K`. Duplicate detection holds up to `N` IDs, and the caller loads the inventory on every page. The regression compares the result against a complete-sort oracle and asserts `examined=5000`, `retained=3`. This does not claim fewer D1 reads or writes by itself.

The admin `GET /api/nodes/pool-plan?limit=3&after=<node-id>` endpoint exposes this as a read-only planning preview. It loads a bounded lightweight inventory projection and returns selected IDs/timestamps only, plus `nextCursorId`. Each selected candidate has `cursorWrapped`: `false` means it occurs after the cursor in the selected strategy's order; `true` means selection wrapped to the beginning. Initial and stale-restart plans always report `false`. This makes cross-end-of-inventory pages observable without changing ranking. It does not alter the scheduler or execute probes. `queueChecks` still enqueues all node IDs into `health_items`, while `advanceChecks` consumes persisted rows in ID order. Replacing that durable job with priority resampling requires a DO-owned resumable cursor and preservation of job totals/`skipped` semantics; doing it only at enqueue would not change current probe order. Static UDP/port-25 skips remain in the pool so existing completion summaries are not altered. A future scheduler integration needs restart integration tests.

The endpoint accepts the same optional `strategy=age_first` choice as the
planner. It preserves never-checked-first ordering and uses the strategy for
cursor traversal; omitted or `strategy=priority` retains the legacy order.

Candidates only accept a safe node ID, nullable nonnegative check timestamp and pinned boolean. The planner rejects duplicates, invalid/out-of-range timestamps and pools over 5,000. The API normalizes future persisted checks to unknown before planning. It makes no D1 writes, network calls, or persistent changes. The API is admin-only, limited to `limit=1..100` (default 3), and classified as a heavy read. It does not claim improved production probe order until the persisted scheduler is changed separately.

`metrics.cursorWrappedSelected` counts selected rows that wrapped before the cursor in base order. It is zero on initial and stale-restart pages and summarizes selected candidates only; it does not imply scheduler work was executed.

Phase 10 adds `metrics.cursorEligibleAfter` and `cursorEligibleBefore` for a
matched cursor. They count the current inventory rows strictly after the cursor
and at-or-before it in base priority order, respectively. Both are `null` when
the request has no cursor or the cursor is stale. Counts describe the current
bounded planning snapshot, not durable scheduler queue progress; selection and
probe behavior remain unchanged.

Phase 11 adds `metrics.selectedInventoryPercent`, the selected candidate count
as a percentage of the supplied bounded inventory, rounded to one decimal place.
It is `null` for an empty inventory and does not imply scheduler execution or
probe coverage beyond the current planner response.

Phase 12 adds `metrics.limitReached`, which is true when the plan retains the
requested batch limit and false when fewer candidates are available. It is a
capacity diagnostic for the current snapshot only; it does not change ranking,
queueing, or probe execution.

Phase 13 adds `metrics.cursorWrappedPercent`, the selected rows marked as
wrapped divided by the selected batch size, rounded to one decimal place. It is
zero if no selected rows wrapped and `null` for an empty selection. This
convenience summary does not affect cursor traversal or candidate order.

Phase 14 adds `metrics.deferredCount` and `deferredInventoryPercent` to show
how much of the current inventory snapshot was not retained in this bounded
plan. The count is inventory size minus retained candidates; the percentage
uses the same denominator and one-decimal rounding as selected coverage. Empty
inventories report zero deferred rows and `null` percentage. This does not
represent the durable check queue or change ranking/execution.

Phase 15 adds `deferredPercent` to each fixed priority bucket, reporting the
share of currently eligible candidates in that bucket omitted from this plan,
rounded to one decimal place. Empty buckets report `null`. It complements
`selectedPercent` and does not affect candidate selection.

Phase 16 adds `metrics.deferredPriorityBuckets`, the number of fixed priority
categories with at least one deferred candidate (0–3). This compact summary
does not expose identities or alter selection.

Phase 17 adds `metrics.nextDeferredPriority`, the fixed priority reason for the
first candidate immediately after the selected batch in the current cursor
order. It is `null` when no candidate is deferred; no deferred ID or candidate
fields are returned. The planner retains at most one extra heap item to report
this boundary. Selected candidates, cursor traversal, and scheduling remain
unchanged.

## Phase 18 – finite traversal

Start with `GET /api/nodes/pool-plan?limit=100&wrap=0`. For every subsequent
page, keep `wrap=0` and pass the last `nextCursorId` as `after`. Stop when
`nextCursorId` is `null`, including when the last page is exactly full. A
cursor on the final candidate returns an empty page. The response echoes
`wrap` as a boolean. Omitting `wrap` or specifying `wrap=1` keeps the default
rotation. The API rejects duplicate `wrap` parameters and values other than
`0` and `1`.

With `wrap=0`, `metrics.remainingAfterPage` counts rows still ahead in base
order. `metrics.nextDeferredPriority` describes the first of these or is
`null` when none remain. With rotation, `remainingAfterPage` is `null` because
there is no final page. In both modes `deferredCount`, the inventory percentages
and `priorityBuckets` compare this page with the whole inventory. They include
earlier pages among unselected rows, so `deferredCount` can be positive on the
last page.

An unchanged inventory and ranking give one visit per candidate in a finite
traversal. Each request reads a fresh snapshot. A removed cursor causes a
`stale_restart` from the beginning. Changes to checks, pins or inventory can
move rows across the cursor, causing omissions or repeat visits.

## Phase 19 – filter by priority

To review the unchecked backlog, start with
`GET /api/nodes/pool-plan?priority=never_checked&wrap=0&limit=20`. Keep the
same priority and `wrap=0` while paging with `after=<nextCursorId>`. Stop when
`nextCursorId` is `null`. For rotation, omit `wrap` or use `wrap=1`.

The optional `priority` parameter accepts one exact `selectionReason`.

| Priority | Matching nodes |
| --- | --- |
| `never_checked` | All unchecked nodes, with pinned nodes first |
| `pinned` | Checked and pinned nodes, oldest checks first |
| `oldest_check` | Checked and unpinned nodes, oldest checks first |

Empty, repeated and unknown priorities return 400. The planner accepts the
same priority as the fifth argument of `planNodePoolBatch`, defaulting to
`null`. Omitting the filter preserves the original response. With a filter,
the response adds `filter.priority`, `filter.matchingNodes` and
`filter.excludedNodes`. Both counts cover the inventory before paging.

The planner filters before heap selection. Rotation, `cursorEligibleBefore`,
`cursorEligibleAfter`, `remainingAfterPage` and `nextDeferredPriority` apply
only to matching nodes. A cursor outside the matching set causes a
`stale_restart`, including when a node has since been checked or unpinned.
An empty matching set returns no candidates and a `null` cursor in both modes.

The planner still validates every inventory row. `inventorySize`, `examined`,
`deferredCount`, both inventory percentages, `deferredPriorityBuckets` and
`priorityBuckets` retain their whole-inventory scope. For example, selecting
all 3 pinned checked nodes from a pool of 10 leaves `deferredCount=7` and
`remainingAfterPage=0` in finite mode. Filtering has no effect on scheduling
or the number of inventory reads per request.

## Phase 20 – next-page projection

`metrics.nextPage` projects the next request using this response's
`nextCursorId`, batch limit, wrap mode and priority filter. It contains
`byPriority` counts of selected nodes for each of the three priority reasons
and `cursorWrappedSelected`, the number that would wrap to the beginning.
The projection is `null` whenever `nextCursorId` is `null`, including an empty
match set and the last finite page. A rotating singleton projects one wrapped
selection even though `nextDeferredPriority` is `null`.

The planner uses the three existing bucket counts and the last selected
position in base order. It needs no additional inventory scan or database
query. Changes to the inventory or ranking can affect the actual next page.
The projection does not change selection or scheduling.

## Phase 21 – deferred inventory mix

Each `metrics.priorityBuckets` entry adds `deferredInventoryPercent`. It is the
number of deferred candidates in that bucket divided by the full inventory
snapshot, rounded to one decimal place. Unlike `deferredPercent`, whose
denominator is the bucket's eligible candidates, this shows which priority
category contributes most to the inventory outside this page, including
earlier pages and rows excluded by the filter. Values across the three
fixed buckets sum to the inventory-wide deferred share, subject to rounding.
An empty inventory reports `null`; a non-empty inventory with an empty or
fully selected bucket reports zero. Filtering still affects selection but not
the inventory-wide denominator or bucket scope. This diagnostic does not
change candidate order, pagination, or scheduling.

With `wrap=0`, `metrics.remainingTraversal.pages` estimates how many more
requests are needed at the current page size. `byPriority` counts the
matching candidates on those pages, excluding earlier pages and the current
selection. The three counts sum to `remainingAfterPage`. At the end of a
traversal the counts and page estimate are zero. A stale cursor restarts
the estimate from the first page. With wrapping enabled, `remainingTraversal`
is `null`. Estimates assume unchanged inventory, ordering and query options.

## Phase 22 – selected batch mix

Each `metrics.priorityBuckets` item adds `selectedBatchPercent`, the share of
the current batch selected from that priority bucket. The three non-empty
batch shares sum to exactly 100.0 percent at one-decimal precision. Rounding
uses largest remainders, with the fixed bucket order breaking ties. When no
candidate is selected, all three values are `null`. This helps identify
priority concentration within a batch and does not change candidate order,
selection, pagination or scheduling.

## Phase 23 – check-time ranges

Each `metrics.priorityBuckets` entry adds `checkAtRanges` for `eligible`,
`selected` and `deferred` nodes in the full inventory snapshot. A range reports
the oldest and newest `lastCheckAt` millisecond timestamps in that set; it is
`null` when the set contains no checked node. Never-checked nodes therefore
have `null` ranges. Deferred ranges include items from earlier pages and rows
excluded by a priority filter, matching the existing whole-inventory deferred
counts. This makes the age spread visible without exposing node IDs or details.
It is a snapshot summary, not an age-at-now estimate, and does not alter
selection order, pagination, or scheduling.

## Phase 24 – pages until each priority is covered

`metrics.deferredPageRanges` estimates how many more page requests it takes
to reach and finish each priority bucket. For `never_checked`, `pinned` and
`oldest_check`, `first` and `last` are inclusive page numbers relative to
the current page. The next request is page 1. For example, if `pinned` has
`{ "first": 2, "last": 4 }`, the first pending pinned node appears two
requests from now and the fourth request covers the last pending pinned node.
A bucket with no pending nodes returns `null`.

With `wrap=0`, only matching nodes after this page count. Earlier pages stay
excluded even when `deferredCount` is positive. With rotation, the estimate
covers each matching node outside the current batch once, ending before this
batch repeats. A bucket can span both sides of the cursor, so intermediate
pages need not contain that priority. A stale cursor restarts the estimate
from the first batch. Keep the inventory, ranking, priority filter, wrap mode
and limit fixed when following `nextCursorId`. These estimates describe
preview pages only and imply no actual probe timing. The planner uses bucket
positions without extra inventory reads or changes to selection or scheduling.

## Phase 25 – next-page overlap

`metrics.nextPageOverlap` estimates how many nodes on the next page also
appear in this batch (`repeatedNodes`) and how many are absent from this
batch (`newNodes`). A new node may have appeared on an earlier page. The
estimate assumes the same inventory, order, filter, wrap mode and limit
when following `nextCursorId`. It is `null` when there is no next page.

For three matching nodes and `limit=2`, rotation repeats one node and adds
one. With `wrap=0`, the next page contains only the one remaining node.
Wrapping alone can still yield zero repeats when the pool is large enough
for two disjoint batches. The planner uses existing counts and leaves
candidate selection and scheduling unchanged.

## Phase 26 – preview overdue checks

Use `GET /api/nodes/pool-plan?maxAgeMinutes=1440&wrap=0&limit=100` to
find unchecked nodes and nodes last checked more than 24 hours ago. The
optional `maxAgeMinutes` accepts a decimal integer from 1 through 43200
without leading zeros. A check exactly at the cutoff is still fresh.
Combine with `priority=pinned` to focus on overdue checked pins. Unchecked
pins are in `never_checked`. Omitting the age filter keeps existing behavior.

With an age filter the response includes `filter.maxAgeMinutes` and the
exclusive Unix millisecond boundary `filter.cutoffAt`. `filter.priority` is
`null` unless requested. `matchingNodes` and `excludedNodes` describe the
combined filter. Inventory totals and priority buckets still include all
nodes. Cursors, remaining traversal and page projections use matching nodes
only. A refreshed cursor node that no longer matches triggers `stale_restart`.
Each request computes its cutoff again, so estimates assume no nodes cross
the age boundary between requests. This preview never schedules checks.

With `maxAgeMinutes`, `metrics.ageEligibilityForecast` estimates the next
instant at which currently fresh, checked nodes will enter the stale match
set. `nextAt` is the first strict-stale millisecond, `inMs` is its distance
from this request's clock, and `nodes` / `byPriority` count nodes crossing at
that same instant. A requested priority applies to the forecast too. Nodes
without a check time already match and are not forecast; if no checked node
remains fresh, the field is `null`. This assumes no new measurements and does
not schedule checks.

## Phase 28 – pin-aware batches

The optional `pinned` query parameter accepts `only` or `exclude`. Use
`pinned=exclude` for routine batches that must not repeatedly probe protected
nodes, and `pinned=only` for an explicit maintenance batch. The default (`any`
or omitted) preserves the mixed inventory behavior and response shape. Pin
selection composes with age, priority, cursor, and wrap filters; the cursor
must still refer to a matching node to continue. Invalid or repeated values
are rejected. This only plans a batch and never changes a pin or schedules
checks.

## Phase 29 – bound the stale-age window

`maxAgeMinutes` continues to mean “checked longer ago than this” and preserves
its existing behavior when used alone. Add `maxStaleMinutes` to cap how old a
check may be: the selected window contains checked nodes whose age is strictly
greater than `maxAgeMinutes` and at most `maxStaleMinutes`. For example,
`GET /api/nodes/pool-plan?maxAgeMinutes=10&maxStaleMinutes=30&wrap=0` selects
nodes due for a retry but not yet beyond the 30-minute abandonment boundary.
Never-checked nodes and checks exactly at the `maxAgeMinutes` cutoff are
excluded from this bounded window; checks exactly at the `maxStaleMinutes`
cutoff remain eligible. `maxStaleMinutes` must be an integer greater than
`maxAgeMinutes` and no greater than 43,200. It composes with priority, pinned,
and cursor filters. The response filter reports both cutoffs. The eligibility
forecast continues to project entry into the window at the `maxAgeMinutes`
boundary; already over-age nodes do not re-enter the window. This is a
read-only planning filter and does not change production probe scheduling.
