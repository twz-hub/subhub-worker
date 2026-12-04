# Client Source and Import Batch Groups

Verified on 2026-11-29 (Asia/Shanghai), against the uncommitted working tree based on `a484990`.

## Behavior

- Clash / Mihomo YAML and sing-box JSON group nodes by subscription source or manual import batch. Explicit custom groups take priority.
- Subscription membership is read from each source's node IDs. A shared node appears in each source group while its proxy definition is emitted once. An existing manual batch membership is retained alongside subscription memberships.
- Newly inserted manual nodes receive a persistent batch identifier. The default label contains Beijing time and a short identifier. Naming the import uses the existing custom-group behavior; equal custom names merge deliberately.
- Reimported duplicate nodes retain their original ownership. A later manual batch contains only newly inserted nodes. Historical nodes without batch metadata use safe historical labels.
- Format selection updates the preview, authenticated download, displayed subscription URL, and copied subscription URL together. Base64 contains node links, without native client strategy groups.
- sing-box removes unsupported nodes, empty source groups, and Auto groups with fewer than two supported nodes. Group counts match actual exported memberships.
- Structured exports reject more than 20,000 distinct active group memberships before YAML serialization. Base64 remains available when that limit blocks structured formats. Unknown sing-box conversion counts display as unavailable.
- Backup/restore retains valid batch identifiers; raw provider URLs are not used as group labels.

## Verification

| Check | Result |
| --- | --- |
| Full Node test suite | 348 passed, 0 failed, 0 skipped |
| TypeScript | `tsc --noEmit` passed |
| Script syntax | All static JS, HTTP regression script, and cloud alarm script passed |
| Production dependency audit | `npm audit --omit=dev --audit-level=low`: 0 vulnerabilities |
| Wrangler dry-run | Passed with synthetic D1/Worker configuration; 416.31 KiB upload, 96.46 KiB gzip |
| Diff whitespace | `git diff --check` passed |
| Isolated HTTP checks | 8 assertion groups passed |
| Native client configuration checks | 10 configurations accepted; services were not started |
| Browser | Desktop 1440x1000 and mobile 390x844 passed |

The full suite was run with the package's `node --import tsx --test` entry point and every `tests/*.test.ts` / `tests/*.test.mjs` file. Deployment packaging used the isolated configuration instead of the production secrets/configuration consumed by `deploy:check`. No deployment was performed.

The local fixture contains 12 synthetic nodes, two subscription sources with one shared node, two UI-created manual batches, an unsupported protocol, a long group name, and disabled/dead nodes. Clash exports 10 nodes in 6 source/batch/custom groups and 13 total strategy groups. sing-box exports 9 nodes in 5 such groups and 12 total strategy groups. Base64 exports 9 node links.

Browser checks covered named and automatic imports, all three format selections, actual download events, matching token URLs, long-name wrapping, and group text without horizontal overflow or column overlap. The copy handler was checked with a temporary clipboard writer to preserve the user's clipboard; this verifies the supplied URL rather than operating-system clipboard contents.

HTTP checks compared authenticated exports, browser downloads, and unauthenticated token downloads byte for byte. They also checked preview counts, shared source membership, unique names, absence of dangling group references, and absence of the synthetic provider-secret marker. Restoring the same synthetic backup retained batch identifiers and byte-identical exports.

Mihomo `v1.19.32` accepted the actual downloaded YAML with `-t`. sing-box `1.14.6` accepted the actual downloaded JSON with `check`. Both also accepted grouped, empty, unsupported-only, and single-node fixtures. This establishes native core configuration acceptance; no proxy-client GUI import or real network connectivity was tested.

## Evidence and Scope

Ignored local evidence is under `.wrangler/free-qa/client-groups-20261129/`:

- `final-checks.json` and `final-*.log`: full checks and packaging results.
- `http-final-results.json`: isolated HTTP assertions.
- `http-client-validation.json` and `client-config-validation.json`: native validators, versions, output, and SHA-256 hashes.
- `browser-results.json`, `mobile-layout.json`, `desktop-groups.png`, `mobile-top.png`, and `mobile-groups.png`: browser checks and screenshots.
- `http-clash.yaml`, `http-singbox.json`, `http-base64.txt`: actual synthetic export artifacts.

All data mutations occurred in the isolated local QA D1 store on `127.0.0.1:8799`, with remote HTTP disabled and scheduled jobs off. No production inventory or Cloudflare resource was changed. Production deployment, real provider fetching, and proxy connectivity remain untested for this change.

The 20,000-membership limit is an export guard, not a universal Cloudflare memory-capacity guarantee. Synthetic Node measurements are not Worker measurements. Existing unrelated verification notes were preserved.

## Production Release After Explicit Authorization

The user subsequently authorized production deployment and an administrator username/password reset. The earlier local-only status above describes the implementation verification stage.

- Deployed to `https://proxy.tangwz.cn` on 2026-11-29 at 16:56 Beijing time.
- Worker version: `a7ceaa9c-caa5-45ec-9fc5-b4437abe305d`; deployment `c76690b0-2bb6-46c3-8fb3-67c7e6166269` routes 100% of traffic to it.
- Previous version: `3d22509e-c04d-4d4c-8ffd-c053364e53df`.
- Ran the actual `deploy:check` entry point against the production configuration: 348/348 tests, type and script checks, dependency audit, and Wrangler dry-run all passed. A source SHA-256 manifest was checked again immediately before deployment. Production upload was 414.65 KiB, 96.41 KiB gzip.
- Reused existing production secrets. No database migration or binding change was needed. `REMOTE_HTTP_ENABLED=false` remains in effect.
- At the user's request, renamed the existing administrator to `Tangwz` and reset its password using the existing PBKDF2-HMAC-SHA256 format with 100,000 iterations and a new salt. Rotated `session_version` to invalidate older sessions. The explicit one-account password reset used D1 and did not lower the application's 12-character password creation/change rule. The supplied password is omitted from scripts, artifacts, and this report.
- The first D1 update succeeded, but the local result parser encountered a Wrangler progress prefix. A read-only check and successful browser login confirmed completion; the password mutation was not replayed. The temporary SQL file was removed.
- Successfully logged in through the live browser using the requested credentials. Verified administrator identity, all three format previews/downloads, and generated URL origin `https://proxy.tangwz.cn` using an unissued synthetic token argument without creating a real key.
- The live import preview parsed one synthetic node and displayed the batch-name field. It was cancelled without inserting data.
- Fifteen public checks passed: six static responses matched local SHA-256 hashes and security/cache headers, setup remained initialized, and eight anonymous protected API requests were rejected with 401.
- Before and after inventory counts matched: 0 nodes, 0 subscriptions, 0 tokens, and 1 user. The administrator record was intentionally changed as authorized. Full source/batch membership and core compatibility remain established by the earlier populated isolated fixture; production itself is still empty.
- Deployment used the verified working tree; no Git commit or push was performed.

Release evidence: `.wrangler/free-qa/client-groups-release-20261129/`, including `verified-manifest.json`, `predeploy-check.log`, `deploy.log`, `release.json`, `deployment-status.json`, `administrator-reset-result.json`, `public-check-result.json`, `production-browser-result.json`, and before/after inventory counts. No passwords are included in these records.
