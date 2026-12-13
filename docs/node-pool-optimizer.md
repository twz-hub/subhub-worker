# Node pool batch planner

`planNodePoolBatch(candidates, limit, after)` selects a deterministic bounded batch from at most 5,000 existing node summaries. The base priority is never-checked nodes, then pinned nodes, then oldest check time, then node ID. Pinned preference applies within checked/unchecked status; source ownership, endpoint, credentials and node status do not affect selection. Each selected candidate includes a fixed `selectionReason`: `never_checked`, `pinned`, or `oldest_check`, describing the first applicable selection factor without exposing extra input fields. `metrics.priorityBuckets` reports eligible, selected and deferred counts plus `selectedPercent` coverage for each fixed reason. Coverage is selected/eligible rounded to one decimal; empty buckets return `null`, not a fabricated zero-percent observation. These bounded counts never include node details. `cursorStatus` is `initial` when no cursor was requested, `continued` when `after` matched a candidate, and `stale_restart` when the cursor ID is syntactically valid but no longer exists in the snapshot. A stale cursor restarts at base order. With a valid `after` ID from the inventory, selection continues after that candidate in base order and wraps at the end; the response's `nextCursorId` can be supplied as `after` for the next page. The planner never removes or disables candidates.

The binary heap scans each supplied summary and retains at most `limit + 1` candidates: the selected batch and one deferred boundary item. With the current health concurrency limit of 3, a 5,000-node pool examines 5,000 lightweight summaries but returns only 3 selections, instead of sorting all 5,000. Complexity is `O(N log K)` work and `O(K)` selection memory for batch size `K`; input summaries must still be loaded by the caller. The regression compares the result against a complete-sort oracle and asserts `examined=5000`, `retained=3`. This does not claim fewer D1 reads or writes by itself.

The admin `GET /api/nodes/pool-plan?limit=3&after=<node-id>` endpoint exposes this as a read-only planning preview. It loads a bounded lightweight inventory projection and returns selected IDs/timestamps only, plus `nextCursorId`. Each selected candidate has `cursorWrapped`: `false` means it occurs after the cursor in base order; `true` means selection wrapped to the beginning. Initial and stale-restart plans always report `false`. This makes cross-end-of-inventory pages observable without changing ranking. It does not alter the scheduler or execute probes. `queueChecks` still enqueues all node IDs into `health_items`, while `advanceChecks` consumes persisted rows in ID order. Replacing that durable job with priority resampling requires a DO-owned resumable cursor and preservation of job totals/`skipped` semantics; doing it only at enqueue would not change current probe order. Static UDP/port-25 skips remain in the pool so existing completion summaries are not altered. A future scheduler integration needs restart integration tests.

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
