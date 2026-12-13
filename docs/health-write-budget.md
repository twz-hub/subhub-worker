# Health-check write audit

Health checks retain the existing three-node batch cap, per-batch job lease, fingerprint fencing, daily allowance and exponential scheduler backoff. The optimization reduces row mutations rather than only combining SQL statements.

## Changes

Successful non-final batches release their job lease in the progress update that already writes the job row. Final batches keep the token through summary persistence and release it only in the fenced completion update. Failure paths retain the conditional `finally` release, so a failed summary can be retried without re-probing completed nodes and cannot clear another owner's token.

Repeated static skips for UDP-only protocols or restricted TCP port 25 no longer rewrite a node already classified with the same `unknown` status, null latency and reason. Initial classification still persists. These skips do not append measured history; preserving `last_check` makes it the time that classification was last saved, rather than inventing fresh TCP evidence for a connection that was never attempted. Real TCP results, DNS failures and other dynamic restrictions keep their existing observation/history writes.

## Measured comparison

`tests/health-budget.test.ts` runs the real `advanceChecks` implementation against in-memory SQLite and counts `total_changes()`. A baseline executes the previous row-mutation sequence for the same six-node, two-batch round. Queue insertion is excluded equally from both sides.

| Six-node round | Previous row changes | Current row changes | Reduction |
| --- | ---: | ---: | ---: |
| First UDP classification, two batches | 20 | 18 | 10% |
| Already-classified UDP skips, two batches | 20 | 12 | 40% |

Every successful batch saves one job-row mutation, including real TCP batches. A 3,000-node round with three nodes per batch therefore avoids 1,000 job-row mutations; an already-classified UDP-only round also avoids 3,000 node-row mutations. Cloudflare may count indexed writes differently from SQLite `total_changes()`, so these figures demonstrate application row changes, not an account-wide billing promise.

The conservative constants in `free-policy.ts` remain unchanged. The saved writes provide headroom rather than automatically increasing probe frequency. The 20,000 estimated health-write allowance and 45,000 observed application-write soft budget continue to protect separate counters. Scheduler failures still use exponential 1–60 minute backoff, contention retries after 15 seconds, and quota errors pause until the next UTC reset margin.

Backup failures now also have a bounded `backupStatus` record in persisted scheduler state. A subsequent error from another phase cannot erase the last backup failure; successful backup execution records its success time and clears the failure. Error values use the existing fixed scheduler codes and never store raw exception text. This metadata stays in the DO and creates no D1 write.
