# Budget-aware source queue

Automatic synchronization still processes one complete source per scheduler step, then advances other due phases through the existing round-robin cursor. A single linear pass over already-loaded source metadata selects the affordable source with the oldest persisted/DO attempt time and stable ID. The selector uses constant working memory and no per-candidate database requests. It does not truncate candidates, so affordable sources behind 100 blocked sources still progress. Failed attempts are recorded before work starts. Attempts for all existing sources survive coordinator restarts; deleted-source entries are pruned during selection.

The coordinator exposes its observed D1 write allowance to the selector. Admission estimates a source as `max(1000, previousNodeCount * 8) + 64` application row mutations. A source whose estimate does not fit is skipped without changing its attempt timestamp, allowing a smaller due source to run. If all due work is deferred, the next opportunity is the next UTC reset margin or an earlier not-yet-due source. After reset the oldest deferred source retains priority. An estimate exceeding the entire allowance is reported by the selector as `oversized`, not as work guaranteed to succeed tomorrow.

This is a conservative admission heuristic, not a reservation or Cloudflare billing prediction. A changed feed may contain many more nodes than its previous membership; a new source has no reliable history. Actual metered D1 quota checks remain authoritative, including indexed writes and competing operations. A hash hit may need zero D1 writes but can still be deferred because the body has not been fetched and hashed yet. No increased synchronization frequency or allowance is introduced.

The admin `pool_fairness_policy` setting chooses `equal_share` (default),
`weighted_share`, `proportional_demand`, or `priority_first`, with per-source
weights from 1 to 100. Fair-share modes compare persisted selection counts,
scaled by weight or source demand; `priority_first` serves the highest-weight
due, affordable source before lower-weight sources, then balances selection
counts within a weight. It never bypasses source interval eligibility or the
D1 write-budget admission above. `POST /api/settings` policy updates are
included in the administrator audit log.

## Large-source partition boundary

Source selection limits execution to one source per step; metadata scanning is linear in the current source count. This release does **not** split one source's HTTP body, parsing, fingerprinting or commit across alarms. Full-body validation and one transactional membership/delta update remain required; committing partial pages could delete valid nodes or publish an incomplete source. A safe future implementation would stage a complete version with a verified body hash and validated full fingerprint set, then atomically activate it; staging itself consumes storage and writes and therefore is not enabled without a measured budget benefit. This boundary is intentional, not an implemented cross-alarm large-feed parser.

The deployment's remote HTTP switch remains disabled. With it disabled, the scheduler skips the sync phase before reading source URLs or invoking this selector. Manual text synchronization keeps its existing atomic path and is not silently queued by this automatic-source heuristic.

`tests/sync-queue.test.ts` covers constrained small-source progress, retained large-source priority after reset, invalid/oversized budgets, 250-source fairness through JSON restarts, affordable work behind 150 blocked sources, production scheduler budget defer paths with malformed persisted memberships that execute only reads and record no attempt or fetch, and a 250-source comparison of 6-hour/12-hour source throttles, write-budget caps and priority-weighted service.
