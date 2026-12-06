# Production Deployment And Visual Verification - 2026-12-06

## Result

The authorized production deployment succeeded. The final browser run passed
40 authentication layout cases, five supplementary layout cases, both client
validation error layouts and all 12 recorded interaction checks. All 16 final
screenshots were visually inspected without identifying a blocking layout
defect. This acceptance covers the anonymous login and registration UI only.

## Deployment Evidence

- Source commit: `67582e9deb3b05a43c5c195bc54b1aa4968b7226`.
- Worker: `subhub`; origin: `https://proxy.tangwz.cn`.
- Version: `d784a71c-98f7-4dfb-a5ea-6f479ec31b86`.
- Deployment ID: `78f84645-b0ba-4509-aeb3-7a74ed6ea9b4`.
- Deployed at `2026-12-06T18:12:52+08:00` (Asia/Shanghai).
- The saved post-deployment queries show the new version receiving 100% of
  traffic. These queries were recorded at deployment time, rather than repeated
  during the subsequent visual checks.
- Previous version: `bc7e93e3-bbf9-4820-b506-8ea4cf95d675`.
- Standard `npm run deploy` completed with no gate bypasses: 755/755 tests,
  TypeScript, syntax checks, production dependency audit with zero reported
  vulnerabilities, Wrangler dry-run, remote schema and outbound-policy checks.
- Deployment reported no changed static assets. No database migration or
  production business-data submission was performed by the verification process.
- The saved version summary confirms ASSETS, D1, SubHubCoordinator,
  `REMOTE_HTTP_ENABLED=false` and `APP_VERSION=3.1.0-cf-free`. The session-secret
  binding was checked only by name and type, without displaying its value.
- Cron `0 * * * *` appears in the deployment log; it was not independently
  confirmed by the saved version response.

## Public HTTP Verification

The saved anonymous HTTP run at 18:14:08 Asia/Shanghai passed 8/8 checks:

- Root HTML, app.js and style.css returned 200 and matched local file hashes.
- index.html returned the expected same-origin canonical 307 redirect.
- Public panel status returned 200 and showed initialization complete.
- Anonymous me and nodes API requests returned 401; an unknown API returned 404.
- CSP, HSTS and nosniff headers were present on all eight checked responses.

The static hash comparison concerns working-tree file bytes. Git manifests
separately hash immutable Git objects, whose newline representation can differ.

## Browser Coverage

The final browser run completed at `2026-12-06T19:06:33+08:00`; the final
screenshot round completed at `2026-12-06T19:10:42+08:00`, using the real
production origin in ego-browser.

- 10 CSS viewports: 320x568, 360x640, 390x667, 390x844, 568x320, 760x600,
  780x700, 781x700, 1365x900 and 1920x1080.
- Login and registration in dark and light themes: 40/40 passed.
- Five additional layout checks covered landscape, both sides of the 780px
  responsive boundary and a taller mobile viewport. All passed.
- Checks cover top and footer reachability, horizontal overflow, available-space
  centering, responsive columns, theme-button hit testing, icon synchronization,
  form-block overlap, input-icon clearance and horizontal text overflow.
- Required-username and mismatched-password errors were exercised without a
  valid submission. Their expanded layouts had no recorded overlap or clipping.
- All 12 interaction results passed: both client validations, username Enter to
  password, registration password Enter to confirmation, Tab to the visibility
  control, Tab to confirmation, synthetic password reveal and conceal,
  keyboard theme activation, visible keyboard focus, reload persistence and
  restoration of the original theme preference.
- Captured page error/unhandled-rejection events: zero. Non-GET/HEAD fetch
  attempts recorded by the final-run guard: zero. The screenshot round also
  recorded zero errors and zero write attempts.

## Screenshot Review

All 16 files listed in `visual-evidence.json` were inspected with an image
viewer. They cover dark/light desktop login, mobile registration at 320px and
390px, landscape top/bottom reachability, 780px/781px layouts, expanded error
messages and visible keyboard focus.

No control overlap, unexpected horizontal clipping, missing primary control or
unreachable footer was observed. Tall cards on short screens scroll vertically
as intended. Supporting text uses a small, muted visual hierarchy but remained
readable in the inspected screenshots; no quantitative contrast or complete
accessibility certification is claimed.

The final screenshot set uses the synthetic username `visual_qa`, blank
passwords or deliberately mismatched synthetic passwords, and no real account
submission. Pointer hover is cleared and CSS transitions have completed before
capture. Earlier `online-*` images are preliminary: some contain browser-filled
account names or transitional colors, so use `visual-final-*` for review or
sharing. The final image set contains no exposed production credentials or
subscription links.

## Scope And Harness Notes

- No real login, registration, business-data submission, migration, restoration
  or remote-HTTP enablement was performed.
- The authenticated dashboard and first-time setup UI are outside this online
  visual acceptance. Physical devices, mobile software keyboards, other browser
  engines, complete console/resource diagnostics and a full accessibility audit
  were not tested.
- Browser metrics simulated CSS viewports and asserted actual inner dimensions;
  the final matrix reported browser zoom 1. Native matchMedia results determine
  responsive expectations at potentially fractional breakpoint dimensions.
- The earlier acceptance TaskSpace was no longer available. The final work used
  TaskSpace 11 and restored the original theme before completion.
- An initial run lost its error collector across a browser round/reload and
  could not write a complete report. It is not counted as a pass. The final
  script explicitly installed the guard and collector in the same execution,
  persisted the matrix, asserted collection before/after reload and completed
  successfully. Stable screenshots supersede earlier transition-state captures.
- This verification changed no deployment source and requires no redeployment.
  The deployment source commit was not pushed to a Git remote during this task.

## Evidence Index

All local evidence is under `../output/release-67582e9-20261206/`:

- `deploy.log`, `deployments-before.json`, `deployments-after.json`.
- `version-summary.json`, `public-smoke.json`.
- `online-browser.json`: authoritative final layout and interaction results.
- `online-browser-matrix.json`: saved matrix before reload checks.
- `visual-evidence.json`: authoritative final screenshot list and round status.
- `visual-style-inspection.json`: stable-theme follow-up inspection.
- `visual-final-*.png`: 16 visually inspected screenshots.
- `browser-06-final.mjs`, `browser-08-evidence.mjs`: final browser procedures.
- `browser-finished.json`: browser cleanup receipt after successful completion.

The companion release manifest maps committed source bytes to operator-supplied
deployment metadata. The manifest tool itself does not query Cloudflare or prove
current production traffic; deployment claims above rely on the saved remote
inspection evidence.
