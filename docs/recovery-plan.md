# Recovery drill plan preview

The administrator-only `POST /api/backups/recovery-plan` endpoint returns a
bounded dry-run plan for the existing synthetic recovery drill. The request
accepts `{ "version": 1 }` to include every check, or an explicit non-empty
`checks` array containing up to five fixed check IDs. Omitted prerequisite
checks are added automatically. `failAt` can name one planned check to model
where a drill might stop. The five check IDs are `archive_authentication`,
`backup_integrity`, `business_restore`, `account_retention` and
`transaction_rollback`. The planner inserts `target_checkpoint` automatically
when a restore is required. Clients cannot select it as a check or failure point.

The plan orders archive authentication, backup integrity, target checkpoint,
synthetic business restore, account retention and transaction rollback checks.
Dependencies are explicit in each step. The checkpoint records the rollback
boundary immediately before synthetic business restore. A modeled failure in
archive or integrity validation needs no rollback; a restore failure is
contained by its transaction; a later check failure points back to the
synthetic target checkpoint. Steps through the modeled failure remain `planned`.
Later steps are marked `not_reached`, including `target_checkpoint` if the
failure occurs during archive authentication or backup integrity validation.
The `checkpoints` list describes boundaries for the complete plan regardless
of whether the simulated drill would reach them.

For example, `{ "version": 1, "checks": ["account_retention"], "failAt": "backup_integrity" }`
plans authentication and integrity checks. It marks checkpoint capture,
business restore and account retention as `not_reached` and reports a
`rollbackPoint` of `none`.

`POST /api/backups/recovery-drill` creates a persisted run from the same plan.
The returned state starts at `awaiting_confirmation`. Confirm with
`{"action":"confirm","id":"…","confirmed":true}`, then call
`{"action":"advance","id":"…"}` once per step. The administrator can query
`GET /api/backups/recovery-drill?id=…` at any time. The coordinator stores the
latest 16 runs; each advance executes one fixed synthetic operation, updates
the completed-step cursor, and records a fixed rollback point and error code
on failure. The optional `failAt` field intentionally injects a deterministic
synthetic failure for testing failure behavior.

Neither endpoint accesses real backup contents, business D1, paths, credentials
or external services. Even the `business_restore` step only mutates an isolated
synthetic target. Unknown fields, duplicate checks, invalid check IDs, and
failure points outside the selected dependency plan return one fixed
validation error without echoing input.
