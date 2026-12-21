# Independent backup and recovery

## Verify and rotate an encrypted archive

`node scripts/backup-archive.mjs verify --input FILE` authenticates and validates an existing `SUBHUB01` archive without writing plaintext. Supply the existing passphrase through `SUBHUB_BACKUP_PASSPHRASE`; the command returns only fixed metadata and `verified:true`. It does not prove that the backup can be restored against a future schema; continue to run the isolated recovery drill.

`node scripts/backup-archive.mjs rekey --input FILE --output NEW_FILE` decrypts in memory and creates a fresh v01 archive with a new salt and IV. Supply the old passphrase through `SUBHUB_BACKUP_PASSPHRASE` and the distinct new passphrase through `SUBHUB_BACKUP_NEW_PASSPHRASE`, each 32–4096 UTF-8 bytes. Both values belong in a local private environment supplied by a password manager, never command arguments or committed files. Remove them from the environment after use. The original archive remains unchanged and existing destinations are rejected. Verify the new archive with its new passphrase and retain the original until recovery and independent storage checks pass.

All file-producing operations now write a private 0600 temporary file beside the destination, flush it, and publish the complete file using an exclusive hard link. The destination is never partially visible or overwritten; filesystems without hard-link support fail closed. Ordinary failures remove temporary files. A process or machine crash can leave a private temporary file (including plaintext for an explicit decrypt operation), so use a private directory and inspect stale `.subhub-archive-*.tmp` files after a crash. Verification and rekey do not create plaintext temporary files. JavaScript strings and crypto-internal allocations cannot be guaranteed erased; the tool clears its directly held plaintext and derived-key buffers where possible. Worker backups and Cloudflare secrets are unchanged.

## Existing backup scope

The authenticated `POST /api/backups/compare` endpoint provides a read-only
consistency report for two retained recovery points. The request contains two
different bounded backup names, `left` and `right`; both points are loaded
through the same ordered chunk, UTF-8 size, content SHA-256 and JSON parser
checks used by restore. Restore-compatible normalization is also run before a
comparison is produced, so malformed node, token, subscription or settings
sections fail closed instead of producing a misleading diff.

The report includes only each point's name, creation time, bounded byte size,
integrity mode and content digest. Node, subscription and token collections are
matched by a stable identity (node fingerprints when available, otherwise a
bounded record identity); settings and metadata are compared by aggregate map
entries. Every section reports left/right counts, added, removed, changed,
unchanged and duplicate counts. No node ID, endpoint, subscription URL, token,
setting value, metadata value or backup body is returned. The JSON response is
preview-only (`dryRun:true`, `mutationsPerformed:false`) and performs no D1 or
Durable Object writes. `format=json|ndjson|csv` projects the exact same report
for offline review and supplies SHA-256 and UTF-8 byte headers on downloads.

SubHub already keeps the latest seven daily automatic business backups in the
same D1 database. A database or account loss can therefore affect both live data
and these backups. Export a business backup from the authenticated settings page
and retain a separate encrypted copy on storage with an independent failure
boundary. This document and the local tool do not configure automatic exports,
external storage, retention, or a production backup schedule.

Migration `0005_backup_integrity.sql` adds a nullable SHA-256 digest to automatic
backup metadata. New backups store the digest in the same transaction as their
UTF-8 size and ordered chunks of at most 100,000 JavaScript characters (at most
`ceil(32 MiB / 100,000)` chunks). Download bounds the number of fetched chunks
and rejects oversized individual chunks before joining them, then checks
consecutive chunk indexes, size, valid bounded backup JSON (a top-level object
with a `nodes` array) and the digest before releasing the body. UTF-8 size is
counted directly from UTF-16 code units, avoiding a second full-size encoded
buffer during integrity checks. The same root shape is enforced before
serialization so malformed internal payloads are not emitted as downloadable
backups. Serialization also validates its produced JSON against that bounded
parser, so inherited or custom `toJSON` hooks cannot emit a malformed root or
omit the backup body. Exceptions from custom serialization hooks map to the
same fixed invalid-backup error without exposing implementation details.
Versionless backups remain accepted as legacy input. If `version` is present,
it must be a safe integer from 1 through 3; malformed or newer versions are
rejected before restore rather than being interpreted with older semantics.
Phase 18 also checks the optional sections when parsing and serializing a
backup. A present `tokens` array can contain up to 500 entries and a present
`subs` array up to 100. Each must be an array even when empty. Omit either
field to keep the corresponding target records on restore. An explicit empty
array clears those records. `settings` accepts an object, `null` or omission.
The last two use the existing restore defaults. A malformed section fails
before the restore reads the target business inventory. Automatic backup
downloads apply the same checks even if the stored size and digest match.
Restore responses retain the aggregate `skipped_bad` count and also report
`skipped_invalid_nodes`, `skipped_id_conflicts`, and `merged_duplicate_nodes`.
These disjoint counts explain whether records were rejected as malformed,
discarded because one backup ID named different node identities, or folded
into an equivalent node. Duplicate folding remains part of `skipped_bad` for
backwards compatibility; it is not itself a restore failure.

Phase 21 adds `skipped_invalid_node_reasons` to successful restore responses.
`malformed_record` counts nulls, primitives and arrays. `missing_required_fields`
counts objects where either `name` or `detail` fails the existing truthiness
check. `invalid_detail` covers failures during node normalization, fingerprint
calculation or record conversion. These counts sum to `skipped_invalid_nodes`.
They contain no node IDs, names, endpoints or exception messages. Restore still
rejects a nonempty list with no valid nodes before loading the target inventory.

Phase 22 adds `skipped_id_conflict_reasons` with the fixed key
`backup_id_reused_with_different_identity`. Its count equals the existing
`skipped_id_conflicts` total: an input record reused an ID already associated
with a different normalized node identity. Equivalent nodes continue to be
reported as `merged_duplicate_nodes`. The summary does not expose the
conflicting ID, identity or record data and does not change conflict handling
or restore atomicity.

Phase 23 adds `subscription_node_references` to a successful restore response.
It summarizes node links in the restored subscription list (or the existing
list when the backup omits that section): `total` is the input link count;
`restored` counts unique links that resolve to a restored node;
`missing_nodes` counts links with no node after normalization;
`duplicates_removed` counts extra links after different old IDs map to the
same restored node or the same link is repeated. These disjoint counts sum to
`total`. The 5,000-node backup limit bounds unique resolved links, so the
existing per-subscription cap cannot discard a further unique restored link.
An older retained subscription can still contain more than 5,000 references;
references with no node in the restored inventory are counted as missing.
The aggregate reveals no subscription or node identifiers and does not change
link repair or restore transactionality.

Phase 24 adds `subscription_reference_coverage` to distinguish subscriptions
that lost all their links during restore from those already empty. Its `total`
counts subscriptions in the backup, or retained subscriptions if `subs` was
omitted. Each contributes to exactly one of four counts.

- `empty_input` counts subscriptions with no input links. Missing, null or
  non-array `node_ids` in the backup still normalize to an empty list.
- `fully_resolved` counts nonempty lists where every link resolved. Repeated
  links and links to equivalent nodes folded into one keeper qualify.
- `partially_missing` counts lists with both resolved and missing links.
- `all_missing` counts nonempty lists where no link resolved.

The four counts sum to `total`. An explicit `subs: []` returns all zeros.
The summary contains no identifiers, URLs or node details. It adds no reads
or writes and uses the same mapping that repairs subscription links.

Phase 25 adds `restored_node_subscription_coverage` to successful restore
responses. It counts each restored node once under `unreferenced`,
`one_subscription` or `multiple_subscriptions`. These three counts sum to
`restored_nodes`. `max_subscriptions_per_node` gives the highest number of
distinct subscriptions linking to any one node, or zero when no links remain.
Each subscription contributes at most once per node after equivalent nodes
merge and missing or duplicate links are removed. The counts reveal no IDs
and require no additional database operations. A node without links may be
manually managed, so check ownership before removing it.

### Phase 26 — Preview a stored business backup

An administrator can send `POST /api/backups/restore-preview` with the JSON
body `{"name":"subhub-auto-20261214.json"}`. Select an existing backup name
from `GET /api/backups`. The preview verifies the stored chunks, size and
available digest, then uses the same record normalization, identity merging,
reference repair and settings validation as business restore. A missing or
damaged backup or invalid business data cannot produce a successful preview.

`dryRun` is true and `mutationsPerformed` is false. `impact` projects the
restore counts and fixed warnings described above. `sections` identifies
`replace` or `clear` for nodes, and `replace`, `clear` or `preserve` for
tokens and subscriptions. Settings are rebuilt from defaults plus the
supported overrides (`replace`), or `defaults` if no overrides survive.
When `subs` is absent, restore retains and repairs the target subscriptions.
Preview does not analyze those target subscriptions, so all three subscription
coverage and link summaries are `null` and `TARGET_SUBSCRIPTIONS_UNCHECKED`
requires review.

Check `reviewReasons` for explicit clears, skipped or merged records,
missing or duplicate links, subscriptions losing all nodes, settings resets
and removal of invalid local controller addresses. `LEGACY_SIZE_ONLY` marks
a stored backup without a digest. The response also includes `targetSha256`,
a stable digest of the current sections that restore can replace: nodes,
tokens, subscriptions, settings and running health jobs. This target projection
is used only for the digest; no target rows or identifiers are returned. Even
an empty list of reasons cannot guarantee a successful transaction. Preview
does not exercise database writes, apply optional metadata or replace an
isolated drill.

Parsing enforces the same 32 MiB UTF-8 limit before JSON allocation. A damaged
backup is rejected with a fixed validation error; its content is never
returned.
`X-Backup-Integrity: sha256` identifies full digest verification. Older records
with no digest remain readable with `X-Backup-Integrity: legacy-size`; their
size, chunk sequence and JSON are checked, but same-size valid JSON tampering
cannot be detected. The digest detects corruption, not malicious database edits
that also replace the digest. No migration is run by the archive or drill tools.
An existing backup for today's date is verified before automatic backup reports
success; corruption is reported as failure rather than silently accepted.

Migration `0006_backup_chunk_integrity.sql` adds a nullable digest to each
chunk. Newly written recovery points record and verify both per-chunk and full
body SHA-256 values, so partial or inconsistent chunk alterations are rejected
before restore. These unkeyed digests detect corruption, not a database editor
who rewrites both content and every related digest. Pre-migration points remain
readable with `chunkIntegrity: "legacy"` when their existing size/body checks
pass; their next changed daily snapshot receives chunk digests. The
administrator backup-list inspection pages the retained recovery points and
classifies each as ready, requiring review, or damaged using the same
restore-preview normalization and integrity checks as actual restore. By default
it returns up to 14 entries, covering the retention policy's seven unprotected
points plus up to seven active protected points. If a legacy database contains
more rows, request another page with the opaque `nextBefore` cursor; page order
is `created DESC,name DESC`, and deleting a cursor row does not invalidate later
pages. A page is a keyset view rather than a database snapshot: start again from
the first page to include newer backups created after pagination began.
Migration `0014_backup_recovery_point_page_index.sql` adds the matching D1 index
so continuation reads can follow the ordered keyset without sorting the entire
legacy inventory on each page.

Versionless and versions 1–3 remain accepted. Restore canonicalizes the legacy
version marker to version 3 before applying current normalization, while
preserving omitted `tokens` and `subs` sections as “retain the target section”
and explicit empty arrays as “clear it.” This avoids turning an older partial
backup into an unintended clear during compatibility upgrades.

Business JSON backups include nodes, provider sources, administrator subscription
tokens and supported settings. They can contain provider URLs, node passwords,
and other credentials. They do not include login accounts, password hashes,
personal subscription approvals or personal `uk-` tokens, the session-signing
secret, Durable Object state, or a complete D1 schema/database. Treat a complete
D1 disaster-recovery plan as a separate task. Existing target accounts and
personal approvals are intentionally retained by business restore.

### Phase 28 — Refresh changed daily snapshots

The automatic backup for the current date is a rolling daily snapshot, not a
first-write-of-the-day snapshot. The scheduler keeps its existing daily
cadence; an administrator can also call `POST /api/backups/refresh` with
`{"confirmed":true}` after an important same-day change. Either run replaces
that day's chunks, size, creation time and SHA-256 in one D1 batch only when
business data changed. An unchanged, verified snapshot performs no writes.
The seven-date retention policy is unchanged. Existing corruption still fails
closed instead of being overwritten, so a damaged same-day backup must be
investigated rather than silently discarded. This improves recovery point
freshness without retaining multiple copies for one date; keep independent
encrypted exports for protection against same-database loss.

### Phase 30 — Bind stored restore to its preview

Stored restore previews include `contentSha256`, a SHA-256 digest over the
exact verified backup body, and `targetSha256`, a digest over the current
restore-owned target state. To restore that stored backup, send
`POST /api/backups/restore` with
`{"name":"subhub-auto-20261214.json","confirmed":true,"expectedSha256":"<contentSha256>","expectedTargetSha256":"<targetSha256>"}`.
The worker re-reads and validates the named backup and target while holding the
data-write lock. A changed source or target fails closed before any business
write; target drift returns 409 and requires a fresh preview. Both digests
bind confirmation to their snapshots; they are not authorization tokens or a
substitute for restore audit and data-lock controls.

Raw upload restore through `POST /api/restore` remains an immediate explicit
operation, not a two-step preview. Its optional `?metadata=1` path captures the
business rollback point under the same data-write lock, compares the current
allowlisted Durable Object metadata to the captured pre-restore snapshot, and
writes both metadata sections in one storage transaction. On failure, D1
compensation and health-job restoration share one D1 batch and run only if the
restored target still matches its post-restore fingerprint. This prevents both
the metadata apply and its compensation from overwriting a concurrent change.

## Protect recovery points from retention cleanup

An administrator can inspect protected recovery points with
`GET /api/backups/protections`. The bounded response includes the global state
revision and each entry revision. To protect an already stored, fully verified
backup, send `POST /api/backups/protections` with
`{"action":"protect","name":"subhub-auto-20261221.json","expiresInDays":30,"confirmed":true,"expectedStateRevision":0,"expectedRevision":0}`.
The first entry uses `expectedRevision:0`; a re-protection or extension uses
the currently listed entry revision. To release a protection, send the same
confirmation and both expected revisions with `action:"release"` and omit
`expiresInDays`. Stale global or entry revisions return 409. Protection is
limited to seven active recovery points and 90 days per operation.

Each protection stores the exact body SHA-256 and is only created after
verifying the backup. The list re-verifies active entries; missing, damaged or
changed content and malformed retention state fail closed. Manual deletion
returns 409 while protection is active. Daily cleanup keeps the newest seven
unprotected points in addition to active protections; expired entries are
removed during cleanup. If the current day's rolling point is protected and
business content changes, refresh stores a separate digest-suffixed backup
instead of replacing the protected bytes. The refresh response returns its
actual name. D1 keeps at most seven active protections; older unprotected
recovery points remain subject to ordinary retention, so download and archive
independent copies for database-loss recovery.

Both protection endpoints use the heavy per-account/coordinator rate budget.
The fixed-path administrator audit records method and HTTP status, but never
the selected backup name, digest, expiration or backup contents.

## Archive a downloaded business backup

Use Node 22.12 or later, an explicitly selected downloaded JSON file, and a new
output path. The tool never connects to Cloudflare, discovers backup files,
reads `.dev.vars` files, uploads data, deletes input, or overwrites output.

The archive format `SUBHUB01` uses AES-256-GCM with an authenticated header,
a fresh 16-byte salt and 12-byte IV for every archive, and a 16-byte tag. Scrypt
parameters are fixed (`N=32768`, `r=8`, `p=1`, 64 MiB maximum working memory),
rather than read from untrusted archives. Inputs are bounded to the application's
32 MiB business-backup limit. Archive overhead is 52 bytes. `encrypt`, `verify`
and `rekey` check the business version and optional section types and counts
described above, along with JSON syntax, supported top-level fields and the
5,000-node limit. Keep `src/json-structure.mjs` with the checkout when running
the CLI offline. The CLI and Worker use this same scan before parsing the full
JSON document. They reject duplicate top-level keys even when encoded with
Unicode escapes. Both enforce a depth of 32, 250,000 containers, 2,500,000
values including property names, 512 properties per object, 5,000 items per
array, and 2,048 distinct property names of up to 256 UTF-16 units each.
The scan checks duplicates only at the root. The Worker also validates metadata
and individual records during restore. Use the isolated drill to test recovery.

Older versions of the tool could archive JSON with an unsupported business
version, malformed optional sections, duplicate root keys or excessive JSON
complexity. If verification fails for one of these reasons,
`decrypt` still authenticates the archive and can extract its original bytes
under the previous format checks for local repair. Keep the original archive
and verify the repaired copy separately before attempting a restore.

Supply `SUBHUB_BACKUP_PASSPHRASE` through the process environment. Use a strong,
random, unique passphrase stored in a password manager, kept separately from the
archive. The tool requires 32 to 4096 UTF-8 bytes; length validation alone cannot
measure entropy. Do not place a real passphrase in command arguments, scripts,
shell history, repository files, chat, or logs.

PowerShell example with a masked prompt (replace the two explicit file paths):

```powershell
$previous = $env:SUBHUB_BACKUP_PASSPHRASE
$secure = Read-Host 'Backup passphrase from your password manager' -AsSecureString
try {
  $env:SUBHUB_BACKUP_PASSPHRASE = [System.Net.NetworkCredential]::new('', $secure).Password
  node scripts/backup-archive.mjs encrypt --input 'D:\private-backups\downloaded.json' --output 'E:\independent-backups\subhub-20261206.subhub'
  if ($LASTEXITCODE -ne 0) { throw 'Backup encryption failed.' }
} finally {
  $env:SUBHUB_BACKUP_PASSPHRASE = $previous
  $secure.Dispose()
}
```

Choose an independently protected location appropriate to the actual machine;
using another directory or drive letter alone does not establish independence.
Output files request mode `0600` on systems that support POSIX permissions.
Windows access control still depends on the destination directory's ACLs.
Check the storage copy and retain multiple dated versions before considering
manual export complete. Avoid syncing the decrypted JSON or passphrase with the
encrypted archive.

## Decrypt and verify before restore

Use the same masked environment setup and a new private output filename:

```powershell
node scripts/backup-archive.mjs decrypt --input 'E:\independent-backups\subhub-20261206.subhub' --output 'D:\private-backups\recovery-check.json'
```

The tool authenticates before creating decrypted output. A wrong passphrase,
tampered or truncated archive, unsupported format, or existing output fails with
a nonzero exit status. It prints operation/format/byte-count metadata only.
An encrypted archive is not itself proof that a copy reached independent storage
or that business restore will succeed.

Perform restores only in an explicitly chosen isolated instance with synthetic
or otherwise authorized data first. Verify the target, count nodes and sources,
check group/flags/history and administrator business tokens, then verify that
target accounts and personal subscription approvals remain intact. Business
restore replaces the target business inventory; do not point a rehearsal at
production or a daily preview instance. Protect and remove rehearsal plaintext
according to the storage owner's policy after verification.

## Repeatable synthetic recovery drill

```powershell
npm run backup:drill
```

The command prints one redacted JSON report with `healthy`, timestamps, scope,
check names and a fixed error code. It returns nonzero on failure or timeout;
child test output is excluded. It accepts no backup path, deployment URL or
credentials and does not inherit application secrets into the test process.
The drill applies the actual `0001` through `0005` migrations to two separate
in-memory SQLite databases, exports synthetic business data with `backupPayload`,
encrypts/decrypts temporary files, and restores with the real `restoreBackup`.
It checks nodes, grouping, health history, provider references, business tokens
and settings, plus retention of target users, session versions, personal
authorizations and the deployment's disabled remote-HTTP policy. It does not
open Wrangler state, read real backups or secrets, contact production, perform
a production restore, or prove a real independent backup exists.

Archive tests reject wrong passwords, tampering and truncation. Integrity tests
reject missing/reordered chunks, size mismatches and digest corruption. A
transaction failure injected during restore verifies that the previous business
inventory survives rollback. For detailed local test diagnostics, run
`node --import tsx --test tests/backup-archive.test.mjs tests/backup-integrity.test.ts tests/backup-recovery-drill.test.ts`.

## Restore observation coverage

Restore previews and restore results include aggregate
`impact.restored_node_observation_coverage`: node status counts, presence of a
last-check timestamp, presence of retained history, and retained history-entry
count. Status counts partition restored nodes; timestamp and history presence
each partition them independently. Evidence is counted after normalization,
deduplication and invalid-node filtering. This does not validate that a
measurement is fresh or usable and includes no node identity or measurements.

When equivalent node identities collapse, restore keeps the normal deterministic
keeper (manual/oldest/ID precedence) and merges health evidence as before. If
that keeper has country `OTHER`, it inherits the first known country in that
same deterministic order; if its node group is empty, it inherits the first
nonempty group. Existing keeper country and group values are never overwritten.
This avoids discarding useful labels without changing keeper identity or
automatically merging node connection details.
