# Scheduled isolated backup recovery drills

`node scripts/scheduled-backup-drill.mjs` runs one isolated synthetic restore drill
and prints one JSON report. Schedule this command with the host's cron or timer.
Optional `--runs 2 --interval-seconds 86400` repeats sequentially; runs are bounded
to 1–100 and intervals to 300–86400 seconds. No scheduler is installed by the script.

The child runs existing archive authentication, backup digest integrity, business
restore, account retention and transaction rollback tests against memory SQLite.
Its timeout is 120 seconds, captured output is bounded to 1 MiB, and only a minimal
environment reaches it. No database identifier, subscription body, production URL
or real backup is accepted. Passing this drill demonstrates the synthetic restore
path, not the freshness or recoverability of a real operational backup.

An exclusive local lock in the OS temporary directory prevents overlapping drills
on the same host. If a lock remains after a crash, stale-owner reclamation checks
the recorded process ID and is serialized by an exclusive `.reclaim` sidecar;
live, unknown or unreadable owners fail closed. If a `.reclaim` sidecar remains
after a crash during reclamation, the script also fails closed. After confirming
no runner remains, remove that sidecar before retrying. This recovery is local to
one host and does not coordinate across hosts. The lock is held during the drill;
notification is sent after its release.
When `--state-file` is used, a companion local lock serializes that state file's
due-time check, completed-run checkpoint and release. The drill lock is released
before notification and checkpoint writing. A schedule-lock cleanup failure is
reported separately as a coordination error; it does not rewrite the persisted
health of a drill that completed successfully.
The companion schedule lock uses the same guarded stale-owner reclamation. Its
sidecar is `<configured-state-file>.schedule.lock.reclaim`.

Persistent successful reports require at least one passing validation test and no
failed, cancelled, skipped or todo tests. A schedule checkpoint is written only
after an actual due run; lock contention and not-yet-due reports do not advance it.

Reports contain a version, timestamp, scope, fixed check identifiers, healthy flag,
fixed error code and notification result. Child stdout/stderr and paths are never
included. A failed drill, lock failure or enabled webhook failure produces exit 1;
success produces exit 0. Multi-run mode retains failure in its final exit status.

Webhook notifications are disabled by default. To enable, set
`SUBHUB_DRILL_WEBHOOK_ENABLED=true` and `SUBHUB_DRILL_WEBHOOK_URL` in the local
scheduler environment. Use an HTTPS endpoint without URL credentials or fragments.
No actual endpoint is supplied. POST sends only the safe report, follows no
redirects and omits credentials. Each attempt has a ten-second deadline;
retryable failures are attempted up to three times with short backoff.
Notification failures are reported using fixed values without printing the
configured URL.

This automation makes no Cloudflare configuration changes, enables no remote
subscription fetching, and never executes production migration or deployment.
