# Registration And Subscription Approval Verification

## Released Behavior

- Ordinary users self-register, log in, and apply for a subscription. Registration creates only a `user` role and does not create a grant.
- Administrators review requests in Settings > Subscription Requests, with approve, reject, and disable actions.
- Approved users receive their own `uk-` URL for Clash/Mihomo, sing-box, and Base64. Source/import-batch grouping remains available in structured exports.
- Ordinary sessions cannot read node inventory, sources, legacy tokens, exports through management APIs, settings, user lists, or other users' applications.
- Disabling or deleting a user revokes future subscription downloads before the shared export cache is consulted. Reapproval creates a fresh token; old tokens do not revive. Already downloaded client configurations are not remotely removed.
- Existing `sk-` links remain compatible. Inventory backups neither export nor restore personal grants. Public registration and subscription review no longer invalidate node caches or reschedule inventory jobs.

## Local Verification

- Release preflight: 387 tests passed, zero failures; TypeScript, frontend script syntax, production dependency audit, and Wrangler deployment dry-run passed.
- New suites cover registration (13), subscription grants (13), frontend subscription workflow (10), and coordinator cache/scheduling behavior (3).
- Isolated real Worker/D1 HTTP regression: 11 checks passed, including self-registration, ordinary-user restrictions, synthetic node exports, backup preservation, approval, three formats, disable, reject/reapply, token rotation, and deletion.
- Real browser: self-register, apply, administrator approval, user login, format switching, copy, three downloads, administrator disable, hidden/cleared revoked link, and reapplication control.
- Screenshot review: desktop 1440 x 960 and mobile 390 x 844; no horizontal overflow. Ordinary navigation contains only My Subscription.
- One initial HTTP test referenced a nonexistent `/api/logs` route and correctly received 404; the test was corrected to assert actual private routes, then rerun in a fresh isolated database.
- One browser assertion expected a new copy toast while the existing shared clipboard helper emits its own success toast. Copy was confirmed from the existing success feedback; no product change was required.
- Test data used synthetic `.example.invalid` endpoints. No provider fetches or live proxy connectivity checks were performed.

## Production Release

- Site: `https://proxy.tangwz.cn`
- Worker: `subhub`
- Released at: 2026-11-29 18:00:48 Asia/Shanghai (10:00:48 UTC).
- Version: `a12c95fc-a83f-4cf0-8ef4-dcd4fbeab30b`, confirmed at 100% traffic.
- Previous version: `a7ceaa9c-caa5-45ec-9fc5-b4437abe305d`.
- Applied `0003_subscription_access.sql` before publishing. Verified users FK with ON DELETE CASCADE and zero FK violations.
- Release manifest matched before/after checks and deployment. This was a working-tree deployment; source changes remain uncommitted.
- `REMOTE_HTTP_ENABLED=false` preserved. Existing production secrets and administrator credentials were retained.
- Public acceptance: 20 checks passed; seven static resources match local hashes, initialized panel status is correct, and 12 anonymous private API requests are denied.
- Production temporary account passed registration/role checks, application/approval, three download formats, disable and cached-link revocation, rejection/reapplication/token rotation, and deletion revoking the session and subscription.
- Temporary production user and grant were removed. Before and after counts match: 0 nodes, 0 sources, 0 legacy tokens, 1 administrator, 0 personal grants, 0 orphan grants.
- Production administrator UI loaded the new requests section. Generated personal URLs use the production origin, not localhost.
- Production inventory currently contains no nodes. Administrators must import nodes before approved subscriptions contain usable node entries; this verification proves export/access behavior, not proxy connectivity.

## Evidence

- Local QA artifacts: `.wrangler/free-qa/subscription-access-20261129/`.
- HTTP results: `run-8800/http-regression-result.json` inside that directory.
- Browser result and reviewed screenshots: `browser-result.json`, `user-desktop.png`, `user-mobile.png`.
- Release artifacts: `.wrangler/free-qa/subscription-access-release-20261129/`.
- Release results: `predeploy-check-result.json`, `verified-manifest.json`, `migration-result.json`, `release.json`, `deployment-status.json`, `public-check-result.json`, `production-flow-result.json`, `production-ui-result.json`, and inventory before/after counts.
- No production passwords, sessions, or subscription tokens are included in this record.
