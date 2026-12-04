# Subscription Quota Configuration Verification

Date: 2026-11-29 (Asia/Shanghai)

## Status and Scope

Implemented and verified locally: administrator configuration of a user's subscription traffic allowance.

Not implemented: trusted per-user proxy traffic accounting and node-side enforcement. The user confirmed that nodes come from third-party subscriptions and SubHub is used only for aggregation and distribution. SubHub currently distributes shared proxy credentials; proxy traffic does not flow through the Worker. A supplier subaccount/quota integration or a controlled relay is required before real accounting and cutoff can be implemented and accepted.

This increment has not been deployed and migration 0004 has not been applied remotely. Existing production access was not changed during this increment. The user has already authorized deployment after completion; the outstanding dependency is an enforceable traffic path, not release permission.

## Behavior

- Administrators can set, change, or clear an allowance for an ordinary user's existing subscription application.
- `POST /api/subscription-requests/quota` requires administrator authentication and accepts `user_id` and `traffic_limit_bytes`.
- `null` clears the allowance; numeric values must be positive safe integers no greater than 1,000,000,000,000,000 bytes.
- UI values use decimal GB, with exact conversion to bytes: 1 GB = 1,000,000,000 bytes.
- Quota changes preserve subscription status, token, application/review notes, and review timestamps.
- Approval, rejection, disablement, reapplication, and inventory backup restore preserve the configured allowance.
- API reports unknown usage and remaining traffic as `null`, `metering_status: unavailable`, and `enforced: false`.
- No fabricated traffic headers or zero-usage claims are emitted. Both administrator and user views explicitly show that the allowance is not active.
- Save failures preserve each user's draft. Duplicate submissions are blocked; stale responses and logout cannot leak state into another session.

## Verification Results

| Check | Result |
| --- | --- |
| Full predeployment check | 400/400 tests passed; typecheck, dependency audit, JavaScript syntax, Wrangler dry-run passed |
| Source snapshot during full check | Unchanged; SHA-256 manifest retained |
| Dedicated quota HTTP integration | 9/9 checks passed against isolated Worker/D1 on port 8810 |
| Existing HTTP regression including large backups | 14/14 checks passed against isolated Worker/D1 on port 8811 |
| Browser administrator workflows | Set/change/clear, blank validation, offline failure, draft preservation, retry passed |
| Browser role and account isolation | User A sees 100.5 GB; user B sees 200 GB; no administrator controls or other-user data; logout clears values and links |
| Browser download | User A downloaded a valid synthetic Clash configuration |
| Layout and screenshots | Administrator/user views checked at 1440x1000, 390x844, and 320x740; no horizontal overflow; screenshots visually reviewed |
| Independent review and diff whitespace | No blocking findings; `git diff --check` passed |

The HTTP tests cover anonymous/user denial, quota boundaries and malformed input, two-user isolation, unchanged approval and tokens, retained quotas across lifecycle transitions, no fabricated usage headers in three output formats, and backup preservation. Existing regression includes self-registration, pending access denial, approval, exports, revocation, and a backup larger than 8 MiB.

These results validate configuration and existing application behavior only. They do not validate actual proxy traffic measurement or cutoff.

## Local Evidence

- `.wrangler/free-qa/subscription-quota-20261129/predeploy-result.json`
- `.wrangler/free-qa/subscription-quota-20261129/predeploy-check.log`
- `.wrangler/free-qa/subscription-quota-20261129/verified-manifest.json`
- `.wrangler/free-qa/subscription-quota-20261129/browser-layout-result.json`
- `.wrangler/free-qa/subscription-quota-20261129/admin-*.png`
- `.wrangler/free-qa/subscription-quota-20261129/user-a-*.png`
- `.wrangler/free-qa/subscription-access-20261129/run-8810/http-quota-result.json`
- `.wrangler/free-qa/subscription-access-20261129/run-8811/http-regression-result.json`

All fixtures use synthetic credentials and `.example.invalid` nodes. No upstream subscription retrieval or proxy traffic was initiated. Local runtime credential files remain ignored by Git and are not release artifacts.

## Release Dependency

Third-party aggregation alone cannot enforce a separate GB limit for each recipient. Personal `uk-` tokens authorize configuration downloads; revoking them does not revoke upstream credentials already imported into clients. Download counts and supplier-wide usage are not personal proxy traffic measurements.

Proceed only after one enforcement path is available: a supplier integration with independent credentials, per-user accounting, and quota/revocation capabilities; or a user-controlled relay through which all user traffic must pass. A relay must authenticate and meter users independently and must not distribute upstream credentials that permit bypassing it. Supplier capabilities and a relay server have not been provided or assumed. Complete actual traffic and cutoff tests before claiming that an administrator-set maximum limits user traffic.

When releasing this schema, apply `migrations/0004_subscription_quota.sql` through the Wrangler migration ledger before deploying code: the administrator list selects the new column explicitly. The added nullable column is compatible with the previous Worker; a code rollback can retain the column. Preserve `REMOTE_HTTP_ENABLED=false` unless separately required and verified.
