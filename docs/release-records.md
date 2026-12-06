# Release records

`scripts/release-record.mjs` creates a local, reviewable mapping between a Git
source commit and deployment metadata supplied by the operator. It does not
deploy, contact Cloudflare, read dotenv files, read credentials, or establish
which Worker version currently receives traffic.

## Archive a verified release

Commit the deployment sources before capture. Supply the Worker version,
previous version, timestamp with a timezone, and the report containing the
deployment evidence:

```powershell
node scripts/release-record.mjs create --worker subhub --version VERSION_UUID --previous-version PREVIOUS_UUID --deployed-at 2026-12-06T04:18:38+08:00 --evidence verification-20261206-auth-viewport.md --output releases/20261206-auth-viewport.json
```

Replace both UUID placeholders with actual recorded values. The command rejects
missing or invalid metadata, missing committed source files, modified/deleted or
untracked deployment sources, and an output that already exists. Documentation,
tests and tooling changes outside the source scope do not block a capture.

For a release that was already deployed, use `--commit` with its full 40-character
Git commit ID. This explicitly captures that historical committed source, even
when the current working tree has moved on:

```powershell
node scripts/release-record.mjs create --commit FULL_SOURCE_COMMIT --worker subhub --version VERSION_UUID --previous-version PREVIOUS_UUID --deployed-at 2026-12-06T04:18:38+08:00 --evidence verification-20261206-auth-viewport.md --output releases/20261206-auth-viewport.json
```

The manifest records SHA-256 and byte length for committed files under `src/`,
`static/`, and `migrations/`, plus `wrangler.jsonc`, `package.json`,
`package-lock.json`, and `tsconfig.json`. It rejects symlink source entries and
unsafe paths. Other files, including `.dev.vars*`, `.env*`, local databases and
backup contents, are outside the source scope. Git object bytes are hashed, not
the working-tree representation; checkout newline conversion can therefore
produce a different byte hash for local files without changing the commit.

Deployment fields are labeled `operator-supplied`, and remote verification is
explicitly `not-performed-by-this-tool`. Associate them only with evidence that
actually supports the claimed release. A manifest is not a signed attestation,
a deployment confirmation, a database backup, or proof that every Git byte was
uploaded to Cloudflare. Retain the source commit and deployment evidence.

## Check an archived record

```powershell
node scripts/release-record.mjs check --record releases/20261206-auth-viewport.json
```

The JSON result separates two questions:

- `committedSourceMatches`: the source commit exists locally and every recorded
  file, size and hash matches its immutable Git object. Missing/extra files or
  changed hashes fail verification and return a nonzero exit status.
- `workingTreeMatchesSource`: current committed deployment sources and local
  source changes still match the archived commit. A later intentional change,
  including a package script change, can make this false while the archive
  remains valid. This result alone is not a production drift finding.

The record itself must be a JSON file inside the selected project directory,
outside deployment source paths. Output is created exclusively and never
overwrites an existing file. `--project-root` selects another local repository
for either command. Verification requires the archived Git commit to remain
available locally; no network fetch is attempted.

For an operational rollback, inspect the current Cloudflare deployment and
database compatibility separately, then use the normal reviewed release
workflow. This tool never performs a rollback or a database operation.
