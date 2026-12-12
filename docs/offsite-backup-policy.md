# Offline offsite backup policy planner

`scripts/offsite-backup-policy.mjs POLICY.json INVENTORY.json` evaluates two bounded local JSON files and prints a summary. It does not upload, download, delete, encrypt, verify archive contents, contact a service, or read credentials. Both paths must be ordinary local files; symlinks are refused. Inputs are limited to 1 MiB each and output contains identifiers and counts only.

The version-1 policy has an explicit `enabled` flag, a minimum number of distinct failure domains, target descriptions (`id`, `label`, `kind`, `failureDomain`), and GFS counts (`daily`, `weekly`, `monthly`). The default pattern is disabled. Target labels are descriptive plain text only; URLs, credentials and arbitrary destination settings are not accepted. `remote` is a descriptive target kind, not a configured transport or permission to upload.

The inventory accepts only successful metadata for encrypted, already verified archives: `archiveId`, `snapshotId`, `targetId`, UTC `createdAt`, `encrypted:true`, `verified:true`, and a 64-character SHA-256 digest. Replicas with the same `snapshotId` must carry the same digest before they can count as independent copies. Maximums are 20 targets and 2,000 archives. The planner rejects unknown fields, duplicate archive IDs, unconfigured targets, future/invalid dates, plaintext or unverified copies. It trusts the operator-supplied `verified` flag and digest; it does not authenticate or inspect the archive file.

Retention is advisory: for each target it retains the newest archive in each selected UTC day, ISO week and calendar month bucket, then returns the union of archive IDs to retain and review candidates. `retention.byTarget` summarizes retained archive, distinct retained snapshot, and review-candidate counts per configured target in policy order. `retainedSnapshots` counts each retained snapshot only once on that target, so multiple archives of one snapshot do not imply wider snapshot coverage; empty targets return zero. Archive counts reconcile with the global identifier lists without duplicating archive metadata. If timestamps tie, the lexicographically smaller archive ID wins, so inventory ordering cannot change the report. It never deletes anything. When enabled, it checks that replicas of the newest snapshot occupy the configured minimum distinct failure domains and reports missing target IDs; snapshots tied at the newest timestamp use the same stable archive-ID tie break. Labels and domain names remain configuration input and are not returned in the report.

Target coverage also reports archive freshness using a fixed advisory window of 30 days: `current` is at most 30 whole days old, `stale` is older, and `unknown` means no archive is present. `staleTargetIds` contains only configured target IDs. This warning does not change readiness, retention, or deletion decisions and is not a durability guarantee.

This local planner does not provide remote storage credentials, transport, scheduling, durability evidence, or actual failure-domain verification. A distinct label is only an operator assertion; separate directories or drives do not by themselves prove geographic/provider independence. Keep encrypted copies and credentials independently protected, and perform restore drills separately. It does not change Worker behavior, D1, Cloudflare configuration, or automatic backup schedules.

## Example policy

```json
{"version":1,"enabled":false,"minimumFailureDomains":2,"retention":{"daily":7,"weekly":4,"monthly":12},"targets":[{"id":"removable","label":"Offline drive","kind":"removable","failureDomain":"physical-drive-a"},{"id":"vault","label":"Independent vault","kind":"offline","failureDomain":"vault-b"}]}
```
