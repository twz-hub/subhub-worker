# Scheduler recovery and fairness

The coordinator persists the scheduler cursor, per-phase due times, failure
counts, quota pauses, health-write reservations and source attempt clocks in
Durable Object storage. D1 remains the authority for health-job progress and
lease fencing. Reconstructing the coordinator does not reset either budget or
job progress.

## Alarm repair

`schedulerAlarmRepairAt` compares an existing alarm with the earliest eligible
persisted due time. Missing, invalid or later alarms are repaired; an already
earlier valid alarm is retained. A lost alarm with no work due for an hour is
restored at that due time rather than repeatedly waking immediately. Quota
pauses apply to every phase, while health pauses apply only to health. Recovery
always chooses a valid JavaScript timestamp at least one second ahead.

The coordinator checks recovery at construction, on normal request completion
and on the existing Cron wake RPC. It does not replace the active alarm while
its handler runs: the handler saves state and schedules its successor after its
bounded phase completes. Cron is still needed for an instance that receives no
requests after an alarm disappears. These checks add no D1 operations and do
not introduce a new production scheduler or deployment.

## Fairness and failure isolation

Each alarm executes at most one phase. Selection walks the six phases from the
persisted round-robin cursor and advances that cursor before work runs. A due
phase receives a turn within six selections even while health has another
batch ready. Disabled remote phases remain cheap no-op turns, without reading
provider settings or performing outbound fetching.

Ordinary failures back off per phase from one minute to one hour; data-lock
contention waits fifteen seconds. The failure cursor, due time and count survive
restart. A failing inventory or provider cannot force selection back to itself
and starve backup or cleanup. Quota exhaustion pauses all phases through the
existing UTC reset margin. The API cannot clear these persisted protections.

Source selection separately orders by the last attempt, including failed or
unchanged attempts, so an unchanged feed does not monopolize synchronization.
Backup failures retain their dedicated fixed-code record until a successful
backup, independent of other phase errors.

## Validation boundary

`tests/scheduler.test.ts` checks lost/late alarm repair, preservation of earlier
alarms, retry/quota pauses, round-robin selection across JSON persistence at
every step, continuously eligible health batches, and failed-phase backoff
across restarts. Existing coordinator tests exercise storage and alarm RPC
integration. This validates application recovery decisions; it does not claim
exactly-once execution across an external service failure. Health token fencing,
incremental subscription writes and existing backup transactions continue to
handle retries conservatively.
