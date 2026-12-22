# Isolated local verification

Run the normal deployment-check gate without loading the working repository's
production dotenv file:

```powershell
node scripts/verify-isolated.mjs
node scripts/verify-isolated.mjs --help
```

`--project-root PATH` selects another local checkout. Each run creates a fresh
`.wrangler/local-verification/run-*` directory inside that checkout. Existing
Wrangler state, production configuration, source files and dotenv files are
left unchanged. No automatic cleanup or installation is performed.

The tool copies current files from the explicit `src`, `static`, `migrations`,
`scripts`, `tests`, and `qa` directories, plus `package.json`,
`package-lock.json`, `tsconfig.json`, and `README.md`. It also copies `docs/` and
`.github/workflows/verify.yml` when present because regression tests read those
files directly; if either is absent, those tests fail rather than skip. It excludes hidden entries,
dotenv files, dependency/state directories, private-key and database files,
common secrets/credentials documents, and nested symlinks. `README.md` is needed
by the existing documentation regression tests. Source roots and required root
files must be regular, non-symlink entries. The installed `node_modules` is
borrowed through one explicit junction/symlink; packages are not installed.

The copied Wrangler configuration uses a synthetic Worker name, account ID,
database name and database ID. Its routes are removed and `workers_dev` is
false. Existing runtime flags, exports and other supported behavior remain
unchanged. Unsupported configuration keys, external source paths and an
enabled or invalid remote HTTP policy cause preparation to stop; the tool does
not silently turn an enabled source policy off to pass tests.

Only a newly generated pair of independent random `SESSION_SECRET` and
`SETUP_TOKEN` values is written to the copy's `.dev.vars.production`. Neither
value is printed or included in the result manifest. The original repository's
`.dev.vars*` and `.env*` files are not opened or copied.

The gate's child environment preserves a narrow set of operating-system
variables and removes inherited credentials, Cloudflare account overrides,
`NODE_OPTIONS`, and npm authentication/config overrides. Home, temporary,
Wrangler configuration/log and npm cache/config locations are redirected to
the new run directory. npm user and global config files use different paths.
On Windows, a checkout path containing non-ASCII characters uses a separate,
fresh `subhub-verification-temp-*` directory under the OS temporary directory
for `TEMP`/`TMP`. This avoids the observed Windows Node runtime behavior where
`fs.rmSync` silently leaves files behind on Unicode paths, invalidating tests
that depend on deletion. This fallback requires an ASCII OS temporary path;
otherwise preparation fails with `ASCII_TEMP_DIRECTORY_REQUIRED`. Its location
is included as `temporaryDirectory` in the result. It contains synthetic test
fixtures, not a copied production database. Source and evidence stay in the
checkout's `.wrangler/local-verification/run-*` directory.
Wrangler metrics/error reporting and optional dotenv loading are disabled with
the installed runtime's actual environment flags. The Cloudflare API base is
fixed to loopback, so an accidental control-plane request fails locally rather
than contacting the production account.

The copied `scripts/predeploy-check.mjs` then runs unchanged: TypeScript,
automatic tests, production dependency audit, script syntax checks and Wrangler
`deploy --dry-run` all remain required. npm audit still contacts the npm
registry. This is local verification, not an offline check, a Cloudflare
deployment, remote D1 migration verification, production acceptance, or an OS
sandbox for untrusted tests.

The console first shows the log path, then emits a final JSON result. Inspect
`deploy-check.log`, `wrangler.log` when generated, and
`verification-result.json` in the run directory. The result preserves the gate
exit code and marks success only when every required step exits successfully.
A timeout, startup error, test failure, unavailable audit registry or failed
dry-run is a failure, not a partial pass. Retained artifacts contain only the
copied source, synthetic credentials, local logs and verification evidence;
they do not constitute a production backup.
