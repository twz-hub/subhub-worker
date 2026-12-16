# Data retention and incremental cleanup

The backend policy has two deliberately bounded modes. `standard` is the default;
`compact` is an explicit administrator choice. `normalizeRetentionPolicy` accepts
exactly `{ "mode": "standard" }` or `{ "mode": "compact" }`, rejecting unknown
fields and arbitrary TTLs. Enabling compact mode permanently removes older evidence;
returning to standard mode cannot recreate it. Snapshots and retained histories are
operational samples, not a complete monitoring archive or SLA record.

| Data | Standard | Compact | Existing size cap |
| --- | --- | --- | --- |
| D1 node TCP history | 30 days | 7 days | Existing 40 samples per node |
| DO regional observations | 7 days | 1 day | 500 observations / 100 nodes |
| DO explicit score snapshots | 30 days | 7 days | 500 snapshots / 100 nodes |
| DO administrator audit | 1, 3, or 7 days (default 7) | 1, 3, or 7 days (default 7) | 200 entries |
| Device sessions | Original signed expiry | Original signed expiry | 2,000 global / 20 owner |
| Signed subscription nonces | Original signed expiry | Original signed expiry | 1,024 active |
| Source sync summaries | Source lifetime | Source lifetime | Existing 100-source bound |
| Source labels / business configuration | Until removal | Until removal | Existing metadata caps |

Security expiry is never shortened by selecting compact mode. Removing an expired
managed session or signed nonce keeps authorization closed; cleanup does not rotate
session versions, refresh expiries, clear live limit windows or reactivate access.
Source sync counters and last-success times are intentionally retained while the
source exists: resetting stale summaries would conceal unhealthy synchronization
and invalidate the hash-hit denominator. Audit TTL is separately configurable
by administrators through `GET/POST /api/audit/retention-policy`; the monitoring
mode never changes it. The audit sequence remains monotonic when old records are
removed, and increasing the TTL does not restore previously deleted entries.

管理员通过 `GET /api/retention` 查看当前策略和 TTL，通过 `POST /api/retention` 提交唯一字段 `{policy:{mode:"standard"|"compact"}}`。默认是 `standard`；`compact` 会永久删除更早证据，不能通过切回 standard 恢复。策略写入 DO，不产生 D1 写。

协调器闹钟每天（或额度允许时的下一批次）自动执行 DO 元数据清理，并以最多 50 节点的游标批量清理 D1 历史；暂存正文任务和清理任务会在重启时优先修复闹钟。达到应用预算时保持游标不变并延后，不绕过额度。

`pruneRetainedMetadata` normalizes bounded DO states and returns replacement states
plus aggregate retained counts. It does not mutate the input, make network calls,
query D1 or expose account/endpoint fields in its aggregate counts. The coordinator
persists changes through its existing changed-state batch; repeated cleanup at the
same time is idempotent. Merely reporting status does not need to scan business
history or manufacture a new sample.

`cleanupNodeHistoryBatch` walks primary-key order with a persisted `after` cursor,
reading at most 50 nodes per step. After the last page, a complete new sweep should
wait one day. An exact 50-row last page needs one additional empty page to mark the
sweep complete. Callers must persist the cursor only after success and defer work
when the observed application write budget cannot accommodate the batch. The
helper never raises the application's quota or reserves account-wide capacity.

Only histories containing a parseable timestamp older than the selected TTL cause
an UPDATE. Unchanged histories cause zero D1 writes. UPDATE additionally compares
the previously read serialized history, so a concurrent probe that appends new
evidence wins and the cleanup retries that node on a later sweep. `changed` counts
actual SQL changes, while `plannedExpiredSamples` is only a candidate count and may
exceed actual removals after such a race. Node liveness, last-check fields, health
jobs, node identity and credentials are not modified.

History timestamps follow the existing health-trend convention: explicit timezones
are respected and legacy timestamps without offsets are interpreted as UTC+08:00.
An exact cutoff sample remains. Unparseable samples/JSON and histories over 65,536
characters are preserved for diagnosis rather than silently erased; oversized
history text is excluded from the batch SELECT result to bound memory. These cases
still advance the ID cursor. Cleanup therefore is not a repair of corrupted data.

The maximum normal 5,000-node library requires 100 full 50-row pages plus an empty
completion page per sweep, at most 5,000 returned rows. A sweep with no expired
history makes zero D1 row changes; a sweep where every node has expired evidence
changes at most 5,000 node rows, before platform/index accounting. Budget-aware
deferral can make completion take longer than a day; TTL describes eligibility for
removal rather than a strict deletion deadline. No production migration, outbound
request or deployment is part of cleanup.

Regression coverage uses real SQLite to verify bounded continuation, zero repeated
writes, optimistic concurrency preservation, malformed/oversized history handling,
timezone cutoffs, compact-mode observation expiry and unchanged live security state.
