# Independent backup and recovery

## Existing backup scope

SubHub already keeps the latest seven daily automatic business backups in the
same D1 database. A database or account loss can therefore affect both live data
and these backups. Export a business backup from the authenticated settings page
and retain a separate encrypted copy on storage with an independent failure
boundary. This document and the local tool do not configure automatic exports,
external storage, retention, or a production backup schedule.

Business JSON backups include nodes, provider sources, administrator subscription
tokens and supported settings. They can contain provider URLs, node passwords,
and other credentials. They do not include login accounts, password hashes,
personal subscription approvals or personal `uk-` tokens, the session-signing
secret, Durable Object state, or a complete D1 schema/database. Treat a complete
D1 disaster-recovery plan as a separate task. Existing target accounts and
personal approvals are intentionally retained by business restore.

## Archive a downloaded business backup

Use Node 22.12 or later, an explicitly selected downloaded JSON file, and a new
output path. The tool never connects to Cloudflare, discovers backup files,
reads `.dev.vars` files, uploads data, deletes input, or overwrites output.

The archive format `SUBHUB01` uses AES-256-GCM with an authenticated header,
a fresh 16-byte salt and 12-byte IV for every archive, and a 16-byte tag. Scrypt
parameters are fixed (`N=32768`, `r=8`, `p=1`, 64 MiB maximum working memory),
rather than read from untrusted archives. Inputs are bounded to the application's
32 MiB business-backup limit; archive overhead is 52 bytes. The local tool checks
JSON syntax, supported top-level fields and the nodes array, but does not replace
the application's full restore validation.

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
node --import tsx --test tests/backup-archive.test.mjs tests/backup-recovery-drill.test.ts
```

The drill applies the actual `0001` through `0003` migrations to two separate
in-memory SQLite databases, exports synthetic business data with `backupPayload`,
encrypts/decrypts temporary files, and restores with the real `restoreBackup`.
It checks nodes, grouping, health history, provider references, business tokens
and settings, plus retention of target users, session versions, personal
authorizations and the deployment's disabled remote-HTTP policy. It does not
open Wrangler state, read real backups or secrets, contact production, perform
a production restore, or prove a real independent backup exists.
