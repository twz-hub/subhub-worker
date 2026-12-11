# 2026-12-12 Follow-up review

Reviewed the clean `31eaec2` baseline after the Ubuntu CI fix. Eight confirmed
problems were reproduced with synthetic data, given failing regressions, and
fixed without changing dependencies, migrations or deployment configuration.

## Fixes

| Area | Reproduced problem | Result |
| --- | --- | --- |
| Session lookup | A metered D1 failure became a 401 and caused the browser to clear a valid session. Invalid signing configuration was also swallowed. | Application signals reach the existing 503 error handler; restoring the database/configuration lets the same signed cookie work again. Malformed/expired cookies still fail authentication. |
| Account creation | Administrator-created accounts bypassed the documented total limit of 500. | Conditional SQL enforces the limit atomically for administrator creation as well as public registration. Concurrent requests share the last slot; deletion releases capacity. |
| TCP health DNS | Address validation trimmed whitespace, but address screening, deduplication and socket connection used the original value. | Validated numeric answers are trimmed before screening and connection. Mixed public/private IPv4 and IPv6 answers remain rejected before any socket opens. |
| CI failure logs | Bearer/Basic credentials, later Cookie values and JSON header fields could survive redaction; cutting a long line first could remove its field name. | ANSI removal and complete-value redaction precede bounded output. Tests cover JSON escapes, arrays, nested fields, multiline cookies and truncation boundaries. |
| Source mutations | An edit could show an old source URL or submit after account switching; old cleanup could release a newer operation. | Editing, synchronization and deletion capture operation ownership and check the authentication epoch after every await. |
| Backup restore | A concurrent 401 could leave a stale success message or reload timer; old cleanup could clear a newer file selection. | Confirmation, response handling, cleanup and delayed reload check the owning session. Upload still streams the original File. |
| Source refresh | An old refresh completion could enable a button currently occupied by the next session's refresh or synchronization. | Refresh cleanup checks the captured epoch and preserves the current mutation's disabled state. |
| Release evidence | Ignored deployment files and replaced directory links could leave `workingTreeMatchesSource` incorrectly true. | Source-scoped Git ignore metadata and non-following filesystem checks reject these mismatches. Historical Git-object records and unrelated documentation remain supported. |

## Verification

- Final `npm run verify:isolated`: **830/830 tests passed**, zero failures,
  cancellations or skips. TypeScript, production dependency audit with zero
  reported vulnerabilities, syntax gates and Wrangler dry-run all passed.
- Final evidence: `.wrangler/local-verification/run-wRNcLs/verification-result.json`;
  detailed log: `.wrangler/local-verification/run-wRNcLs/deploy-check.log`.
- `npm run check:scripts`: **50 JavaScript files passed**. `git diff --check`
  passed.
- Ego browser: **60/60 authentication layout cases** plus setup, registration,
  login, logout, keyboard focus, password visibility, theme and synthetic node
  redraw interactions passed, with no browser runtime errors. Desktop and
  narrow-screen screenshots were visually inspected. Evidence is under
  `.wrangler/auth-viewport-qa/run-dvPk8Y/`; `cleanup.json` confirms the owned
  preview stopped. The final additional refresh-button guard was covered by
  deferred-response behavior tests and the final isolated suite; authentication
  layout code did not change after browser acceptance.
- Source/restore race tests use the actual frontend functions and API wrapper
  in a VM, including an HTTP 200 passing API validation immediately before a
  concurrent 401 performs session cleanup. These are deterministic synthetic
  timing regressions, not claims of physical-device or production-session QA.
- Anonymous public smoke against the existing production origin: **8/8 passed**.
  Evidence: `.wrangler/public-review-20261212.json`. This verifies availability,
  anonymous access control and security headers of the existing deployment;
  it does not establish that these new fixes were deployed.

## Scope

Local gates used a fresh source copy, synthetic secrets and deployment IDs,
isolated home/npm configuration, and a loopback Cloudflare API base. npm audit
remained enabled. No production secrets, actual backup contents or business
inventory were read. No remote D1 change or Worker deployment was performed.
Remote subscription HTTP remains disabled; the existing connection-boundary
acceptance requirement is unchanged. GitHub CI results apply to the pushed
commit and are reported separately from this local evidence record.
