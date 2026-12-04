# Interaction feedback release verification

Completed on 2026-11-30 (Asia/Shanghai).

## Published release

- Site: https://proxy.tangwz.cn
- Worker: `subhub`
- Version: `4417e62b-6e3c-4ecd-8699-997ae7ec97fa`
- Published: 2026-11-30 23:31:09 Asia/Shanghai.
- Deployment verified at 100% traffic.
- Previous version: `a12c95fc-a83f-4cf0-8ef4-dcd4fbeab30b`.

## Scope

- Button hover/press feedback, selected navigation, page and modal entry, and toast transitions.
- Copy success feedback, repeated-copy timer recovery, stale completion protection, and accessible loading indicators.
- Stable button dimensions during loading/copy, including a fix for desktop-to-320px login resizing.
- Keyboard focus feedback and reduced-motion support.
- Only `static/app.js`, `static/style.css`, and `static/subscription-access.js` changed in the deployed assets.
- `tests/frontend-copy.test.ts` carries the corresponding behavior tests.

The isolated release stage contains 26 backend source files identical to the previous production manifest and only migrations 0001 through 0003. No database migration was applied. The deferred quota feature and migration 0004 remain local and were not published. Existing remote HTTP fetching remains disabled; no provider fetch or real proxy connection was used for QA.

## Verification

- Final stage predeploy: 392/392 tests, TypeScript checks, frontend syntax, dependency audit (0 vulnerabilities), and Wrangler dry-run passed.
- Final manifest hash: `0c817f730d2731da623f372dec6ad469580b0c525c389b26d20e538581d39a85`.
- Stage HTTP regression: 14/14 passed on 2026-11-29, including registration, permission boundaries, approval/revocation, format exports, and large backup boundaries. Subsequent product changes were confined to two CSS responsive rules.
- Final browser QA: 320px login loading fits the viewport; desktop dimensions remain stable; loading state clears after login completes; repeated subscription copy returns to the original button; reader page has no horizontal overflow or quota controls.
- Modal focus, Escape focus restoration, mobile sheet layout, and reduced-motion behavior verified. Desktop/mobile screenshots visually reviewed.
- Production: 20/20 public checks passed; all 7 static resources match the frozen release stage; anonymous private routes remain blocked.
- Production authenticated read-only browser checks passed for refresh restoration, settings page animation, mobile import layout, reduced motion, and runtime errors during the checked interactions (none observed).
- Production inventory before/after unchanged: 1 user; 0 nodes, sources, tokens, grants, or orphan grants.

## QA setup and recovery

The initial isolated stage required its outbound test fixture and a shorter Windows persistence path. Both environment issues were corrected before the successful predeploy and HTTP checks. A later local server interruption was recovered without changing production. Browser automation was adjusted to scroll content clear of fixed navigation and wait for login cleanup after the authentication overlay closes. The final narrow-screen fix was reviewed in real screenshots.

The temporary `qa_effects` account was deleted from the local QA database after verification. Production QA used the existing administrator session and made no business-data changes. The working tree remains uncommitted; unrelated and deferred changes were preserved.

## Evidence

Evidence root: `.wrangler/free-qa/interaction-effects-20261129/`

- `scope-refresh-2026-11-30T15-06-56-875Z-d2ec7055.json`
- `stage-manifest.json`, `predeploy-result.json`, `predeploy-check.log`
- `stage/.wrangler/free-qa/subscription-access-20261129/run-8813/http-regression-result.json`
- `browser-busy-result.json`, `browser-final-local-result-20261130.json`, `browser-login-final-result-20261130.json`
- `release.json`, `deployment-status.json`
- `public-check-2026-11-30T15-34-07-660Z-f7119009.json`
- `inventory-before-2026-11-30T15-30-06-842Z-67ae6110.json`
- `inventory-after-2026-11-30T15-34-07-582Z-15457c6e.json`
- `browser-production-result-20261130.json`
- Final screenshots: `login-320-final-20261130.png`, `reader-320-final-20261130.png`, `modal-mobile-final-20261130.png`, `nodes-desktop-final-20261130.png`, `production-mobile-20261130.png`, `production-desktop-20261130.png`.
