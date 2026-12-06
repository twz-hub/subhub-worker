# 2026-12-06 Release safeguards

## Completed

- Archived the previously deployed authentication viewport/theme fix in source commit `edb6fb792a2337e3ebe0d623f50e6df83300ce3b`. The original release report's uncommitted-state statements describe its earlier verification time.
- Added `releases/20261206-auth-viewport.json`: 56 source-file hashes from that immutable Git commit, Worker version `bc7e93e3-bbf9-4820-b506-8ea4cf95d675`, previous version `c576fe3b-4fff-433c-9cbc-293ecd9e70fe`, and the original deployment evidence reference. Deployment metadata is explicitly operator-supplied; the record tool does not claim remote verification.
- Added repeatable local browser regression: `npm run test:auth-viewport` provisions a fresh local QA Worker and D1 state, runs layouts and actual synthetic account interactions, closes its browser task and verifies preview termination. It never targets an existing or production instance.
- Added encrypted local business-backup archives and a real restore-path rehearsal: `npm run test:recovery`. The CLI accepts explicit local files, refuses output overwrites and takes its passphrase from an environment variable. Synthetic archive/decrypt/restore checks preserve destination accounts and personal authorizations.
- Added `npm run monitor:public`: eight anonymous, read-only checks, security-header checks and optional static SHA-256 verification, with bounded requests and sanitized reports.
- Added `npm run verify`, all-JavaScript syntax checks, a GitHub verification workflow and `npm run verify:isolated`. The isolated gate retains the existing dependency audit and Wrangler dry-run with synthetic configuration and secrets.
- Updated README with entry points and linked operating instructions. No dependency was added.

## Verification

- Original pre-change tests were rerun: 693 passed.
- The working-tree `npm run verify` passed 754 tests before the final Windows isolation regression was added. The final complete isolated gate passed **755/755**, with zero failures, cancellations or skips.
- Final isolated gate: `.wrangler/local-verification/run-jiquuh/verification-result.json`; full log: `.wrangler/local-verification/run-jiquuh/deploy-check.log`. Type checking, all tests, production dependency audit with zero reported vulnerabilities, existing syntax gates and Wrangler dry-run passed.
- Final whole-script syntax check passed 43 JavaScript files. Final targeted authentication/runner tests passed 10/10 after the cleanup logging order was tightened. `git diff --check` passed.
- Browser evidence: `.wrangler/auth-viewport-qa/run-Jtl3Bz/viewport-matrix.json`, `interactions.json` and `cleanup.json`. All 60 layout cases and setup/registration/validation/Enter-to-login/logout/theme/keyboard/reload checks passed, with no runtime errors. Invalid registration submissions made zero registration requests. Cleanup recorded `stopped: true`; the browser TaskSpace was finished.
- Layout cases cover 320x568, 360x640, 390x667, 390x844, 568x320, 760x600, 780x700, 781x700, 1365x900 and 1920x1080; setup/login/register; dark/light. The 75% browser zoom is compensated and actual CSS viewport sizes are asserted. Screenshot capture can include host padding, so DOM viewport assertions are authoritative. Short-screen registration screenshots were visually inspected at the top and bottom.
- Public production evidence: `../output/ops-hardening-20261206/public-smoke-final.json`. All 8 checks passed. Home-page, app.js and style.css hashes match the local published assets. Anonymous protected endpoints returned 401; an unknown API returned 404; CSP, HSTS and nosniff were present.
- The first public probe incorrectly rejected Cloudflare's normal `/index.html` to `/` canonical redirect. The corrected probe validates the home-page hash and accepts only a 307/308 to the exact same-origin root without following redirects. Negative redirect/hash cases are covered by synthetic tests; the final report supersedes the initial probe result.
- The first isolated gate exposed a local Windows Node v24.13.0 `rmSync` problem on non-ASCII temporary paths. Preparation now uses a fresh ASCII OS temporary directory for that case; the source snapshot and logs stay in the checkout. A real write/delete regression was added. No existing deployment-schema test or required gate was weakened.
- Workflow YAML and expected events/permissions/steps were checked locally. Official checkout/setup-node action references were resolved and pinned to v6 commit hashes. The workflow has not been pushed or run on GitHub.
- Independent code review covered backup isolation, browser assertions, user-controlled browser-space handling, preview termination, command wiring and CI integration. Identified validation/cleanup issues were corrected.

## Scope and remaining external work

- This follow-up changes local tooling, tests, documentation, release records and CI configuration. It does not change application source, static assets, migrations or the production Wrangler configuration; no new Worker deployment or Git push was performed.
- No production login, registration, migration, restore or business-data submission was performed. Production dotenv files, real backup contents and real node data were not read. Isolated runs generate their own random credentials.
- Continuous monitoring, a notification recipient and Workers log collection have not been enabled. The probe is ready for a separately configured trusted scheduler; adding its source does not create a standing monitor.
- No actual production backup was downloaded or copied to independent storage. The archive tool and synthetic recovery drill are ready; actual storage, key custody and full-D1/DO disaster recovery remain separate operational work. Business JSON does not contain login accounts or personal subscription authorizations.
- Physical mobile keyboards and Safari were not tested. Remote HTTP remains disabled; secure-egress cloud acceptance and feature re-enablement were not attempted.
