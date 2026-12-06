# 2026-12-06 Authentication Viewport Fix

## Changes

- The authentication mask now starts overflowing panels at the top. Automatic block margins keep panels centered when the viewport has sufficient height.
- A theme button is available beside the authentication logo. It shares the existing theme preference and updates both authentication and navigation icons.
- Authentication, registration, initialization, desktop columns and responsive breakpoints otherwise retain their existing behavior.

## Verification

- `npm run check`, `node --check static/app.js` and `git diff --check` passed.
- `npm test`: 693 passed, zero failed, skipped or cancelled.
- Actual browser checks against a local Wrangler Worker with a separate data directory passed 60 layout cases: 10 viewport sizes, three authentication modes and both themes.
- Viewports: 320x568, 360x640, 390x667, 390x844, 568x320, 760x600, 780x700, 781x700, 1365x900 and 1920x1080.
- Checks cover top and footer reachability, horizontal overflow, theme-button hit testing, synchronized icons, available-space centering and responsive columns. No runtime errors were recorded during the layout matrix.
- Local interaction checks passed: required-field errors, mismatched confirmation passwords, registration returning to login without authentication, Enter to log in, logout, theme changes before and after login, keyboard activation and persistence after reload.
- Initialization was exercised on the isolated local Worker. Its subsequent layout cases invoke the application's initialization presentation directly; they do not repeat setup requests.

## Evidence And Scope

- Final layout results: `../output/auth-viewport-fix-20261206/viewport-matrix-final.json`.
- Interaction results: `../output/auth-viewport-fix-20261206/interaction-checks.json`.
- Focused screenshots: `../output/auth-viewport-fix-20261206/register-320x568-top-crop.png` and `register-320x568-bottom-crop.png`.
- The browser retained 75% page zoom. The harness compensates for that zoom and asserts actual CSS viewport dimensions. The nominal 780px cases use native `matchMedia` results because the CSS viewport can be fractional while `innerWidth` is rounded. The final JSON supersedes the initial matrix's breakpoint-expectation failures.
- Screenshots are cropped to the asserted CSS viewport because browser capture included extra padding. Layout and reachability checks use DOM geometry, not image dimensions.
- Test users and migrations exist only in `../output/auth-viewport-fix-20261206/state`. The local-verification phase did not change production data or deploy production code. Small viewports simulate constrained space; physical mobile keyboards were not tested.
- The local preview server was stopped after verification. An attempt to retain a hidden background preview process was blocked by automatic approval review, so no running preview is claimed. Source changes remain uncommitted.

## Production Release

- After explicit approval to publish, `npm run deploy` completed successfully on 2026-12-06. Its full standard gate passed, including 693/693 tests, production dependency audit with zero reported vulnerabilities, script syntax checks, Wrangler dry-run, remote D1 migration-record checks and outbound-policy checks. No gate was bypassed.
- Published Worker `subhub` version `bc7e93e3-bbf9-4820-b506-8ea4cf95d675`. Independent read-only deployment inspection confirmed this version at 100%; deployment ID `001ebc0b-e48e-4edd-bead-fd16ee912df6`, created at 04:18:38 Asia/Shanghai.
- Previous version and rollback reference: `c576fe3b-4fff-433c-9cbc-293ecd9e70fe`.
- The upload changed exactly three static resources: `/index.html`, `/style.css` and `/app.js`. All three resources returned HTTP 200 on `https://proxy.tangwz.cn/` and their SHA-256 hashes matched the verified local files.
- Independent read-only version inspection confirmed the dedicated DB binding, `SubHubCoordinator`, ASSETS, `REMOTE_HTTP_ENABLED=false` and the `SESSION_SECRET` binding name. No secret values were displayed.
- Production browser checks passed 16/16 combinations of login/registration, dark/light themes and 320x568, 390x667, 568x320 and 1365x900 viewports. Top/footer reachability, horizontal overflow, theme-button interaction, synchronized icons and available-space centering passed. Theme persisted across reload; the original theme preference was restored. No runtime errors were recorded during these checks.
- Public status returned 200 with setup already complete; anonymous `/api/me` and `/api/nodes` returned 401; an unknown API path returned 404. HSTS, CSP and `nosniff` headers were present on these responses.
- No production login, registration, database migration or business-data submission was performed during release verification. Source changes remain uncommitted.
- Release evidence: `../output/auth-viewport-release-20261206/deploy.log`, `public-smoke.json` and `online-visual.json`; production screenshots are in the same directory.
