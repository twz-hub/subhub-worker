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

This endpoint only describes the checks and rollback boundary. It does not run
the drill, mutate D1, access a backup, accept paths or credentials, or contact
an external service. It is a preview of the existing memory-SQLite drill, not
a production recovery plan. Unknown fields, duplicate checks, invalid check
IDs, and failure points outside the selected dependency plan return one fixed
validation error without echoing input.
