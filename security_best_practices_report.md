# Security Review Report

## Executive Summary

This review covered Worker/Durable Object routing, outbound forwarding, D1 usage accounting, cache invalidation, authentication/authorization, frontend sinks, error handling, and security headers. The account-wide login lockout, stale health-view defect, internal exception disclosure, and health-probe DNS check/use race are fixed in code. Worker outbound fetch now avoids same-zone internal routing, and HTTPS redirects cannot downgrade to HTTP. Legacy password hashes still have a conditional PBKDF2 migration path. Subscription HTTP fetching uses a hostname after a separate DNS check, so the app does not pin the validated address; whether Cloudflare's deployed egress blocks non-public destinations still needs a synthetic cloud acceptance test.

No remote resources, production databases, real backups, or secrets were accessed.

## 2026-11-20 remediation follow-up

- **DNS answer normalization (fixed):** `src/fetch.ts` previously trimmed A/AAAA answers for syntax validation but passed the original padded text to the private-address check. DNS answer strings are now normalized before screening. Tests include padded private IPv4/IPv6 and mixed public/private answers and verify that no upstream request occurs.
- **Outbound request resource bounds (fixed):** DNS resolution, redirects, headers and streaming now share a finite operation deadline. Each DNS JSON body is capped at 64 KiB and 64 answer records. Stalled bodies, late responses and non-terminating stream cancellation hooks no longer hold the coordinator request indefinitely. DoH uses Workers-compatible manual redirects and rejects resolver redirects.
- **Export-option rollback (fixed):** both serialized checkbox write queues now retain each successful server-confirmed value, including an older queued success, so a final rejected write restores the actual confirmed setting. Regression and isolated browser tests cover the first-success/last-failure sequence.
- **New batch APIs (reviewed):** group/enable/disable operations require an administrator, validate the complete selection (1–5,000 IDs), use one parameterized update, and retain the existing data lock and cache invalidation path. Reader and unauthenticated denial cases are tested.
- **F-03 remains pending:** these fixes do not pin the checked DNS address to the later hostname connection. `outbound-security.md`, `qa/outbound-egress/`, and `scripts/outbound-egress-check.mjs` provide a separate acceptance fixture. Local rejection tests establish application behavior only; no Cloudflare DNS-rebinding result is claimed. Native platform probes default to disabled and require explicit configuration in a dedicated cloud acceptance Worker.

## Findings

### F-01 — Targeted account lockout (fixed)

- **Severity:** Medium
- **Location:** `src/auth.ts:106-129`; regression coverage in `tests/auth-network.test.ts:152-162`
- **Evidence:** Login now reserves only the source-IP bucket (`const ipKey = 'ip:' ...`; `reserveAttempt(ctx, ipKey)`) and no longer creates a second username bucket.
- **Impact:** The previous username bucket let an attacker who knew a username consume ten failures from different IPs and temporarily deny that account a valid login.
- **Fix:** Removed the username-level reserve/refund path while retaining the atomic per-IP limiter. Added a cross-IP regression test proving a valid login remains available.
- **Status:** Fixed and covered by tests.

### F-02 — Legacy unsalted SHA-256 password hashes (mitigated; residual compatibility path)

- **Severity:** Medium (conditional on legacy rows remaining in D1)
- **Location:** `src/auth.ts:14-23,119-126`; regression coverage in `tests/auth-network.test.ts:189-214`
- **Evidence:** The verifier still recognizes 64-hex legacy hashes for compatibility; a successful verification performs a conditional `UPDATE users SET password_sha=? ... AND password_sha=?` to a salted PBKDF2 hash.
- **Impact:** If a database dump contains a legacy row that has not yet logged in successfully, offline guessing is materially cheaper than against the PBKDF2 format.
- **Fix:** Successful legacy logins now migrate to PBKDF2 (100,000 iterations) without changing `session_version`; the conditional predicate prevents overwriting a concurrent password change. A failed migration is logged with a fixed event name and does not reject a correct login.
- **Recommendation:** Inventory deployed rows for the legacy format and require password reset or a successful re-login for any remaining rows. Keep the compatibility branch only for a bounded migration window.
- **Status:** Mitigated in code; deployment data inventory remains outstanding.

### F-03 — Outbound subscription fetch is not pinned to the checked DNS address (platform verification pending)

- **Severity:** Medium (conditional SSRF)
- **Location:** `src/fetch.ts:67-97,99-129`; regression coverage in `tests/fetch-security.test.ts:33-109`
- **Evidence:** The code validates DoH A/AAAA response shapes, rejects private/special-use answers, and rechecks each redirect destination. It then performs a normal `fetch(url, ...)` by hostname; the validated address is not pinned to the subsequent connection.
- **Impact:** The application does not prove that the address used by the hostname-based connection is the same address returned by its DoH validation. This is a code-level check/use gap; it is not, by itself, proof that a deployed Cloudflare Worker can reach private addresses.
- **Fix:** Added strict DNS response validation, special-use address rejection, a fresh DNS check before each redirect hop, removal of caller-supplied headers on cross-origin redirects, and the `global_fetch_strictly_public` compatibility flag to avoid same-zone internal routing. These controls do not pin the later hostname connection to the DoH address.
- **Mitigation:** Keep the scheme/credential/private-address checks, HTTPS-only restriction for Clash, manual redirects, timeout, body-size limit, and the public-routing compatibility setting. Before importing real subscriptions, validate the actual deployed Worker egress with synthetic DNS-rebinding cases for private, loopback, link-local, and special IPv6 destinations. Only consider a controlled egress proxy or destination policy if the platform boundary is not verified; either choice has compatibility or operations costs.
- **Status:** Application-level IP pinning is absent; exploitability through Cloudflare's deployed network path has not been established here. Production egress behavior remains unverified, so do not describe this as either a proven private-network exploit or a complete application-level SSRF guarantee.

### F-04 — Health-batch views could remain stale (fixed)

- **Severity:** Low (integrity/consistency)
- **Location:** `src/coordinator.ts:112-119`; `src/cloud-runtime.ts:103-135`; tests `tests/cloud-runtime.test.ts:275-289`
- **Evidence:** A health batch updates node rows, while the coordinator now invalidates `settings`, `nodes-list`, `summary`, and export caches when another health batch is due immediately.
- **Impact:** Before the fix, the UI and generated subscriptions could show old node status for up to the cache TTL while a multi-batch health job was still running.
- **Fix:** Added a scoped health-view invalidation helper that fences in-flight loaders and leaves unrelated caches such as `countries` and `preview` intact.
- **Status:** Fixed and covered by tests.

### F-05 — Deprecated unmetered D1 dump API (fixed hardening)

- **Severity:** Low
- **Location:** `src/cloud-runtime.ts:76-99`; test `tests/cloud-runtime.test.ts:188-199`
- **Evidence:** `dump()` is now rejected alongside `raw()`, `exec()`, and `withSession()` with `UNMETERED_D1_OPERATION`.
- **Impact:** A future call site could otherwise bypass the application usage guard. No existing application path was found that invoked `dump()`.
- **Fix:** Fail closed and verify the native database method is never reached.
- **Status:** Fixed hardening; not an observed exploit path.

### F-06 — D1 usage guard is an application soft circuit breaker (accepted residual)

- **Severity:** Low / design limitation
- **Location:** `src/cloud-runtime.ts:18-47,51-99`; persistence in `src/coordinator.ts:60-66,83-88`
- **Evidence:** The guard checks thresholds before each operation and records D1 metadata after success; usage is persisted from the Durable Object in request/alarm finalization.
- **Impact:** A single large operation can cross a soft threshold after the pre-check, and an isolate/DO failure after a successful D1 operation but before state persistence can leave a small amount unrecorded. This is not an exact Cloudflare account quota meter.
- **Recommendation:** If hard quota enforcement is required, add an atomic reservation ledger and reconcile it with platform usage telemetry. Keep the current wording that the value is application-observed usage.
- **Status:** No unauthorized exploit was demonstrated; accepted residual until a hard-quota design is required.

### F-07 — Internal exceptions returned to API callers (fixed)

- **Severity:** Medium
- **Location:** `src/application.ts:53-58`; `src/error-response.ts:3-18`; regression coverage in `tests/application-errors.test.ts:6-31`
- **Evidence:** The old fallback returned any short exception message as an HTTP 400 response. The handler now returns messages only for explicitly marked `PublicError` validation cases and typed `AppSignal` control-flow cases. Other exceptions receive a fixed HTTP 500 response; D1 failures receive a fixed HTTP 503 response. Logs contain fixed event names rather than exception values.
- **Impact:** Database, platform, or programming errors could expose implementation details to API callers and misreport a server failure as a client error.
- **Fix:** Added typed public and internal error classes, sanitized unknown errors, and wrapped D1 `all`, `run`, `first`, and `batch` failures. Platform D1 quota failures retain a typed quota signal so Free scheduling still pauses until the UTC reset.
- **Status:** Fixed and covered by tests for message redaction, validation compatibility, D1 errors, quota status, and lock contention.

### F-08 — Health-probe DNS check/use race (fixed in code; production verification pending)

- **Severity:** Medium (conditional SSRF)
- **Location:** `src/health-probe.ts:74-96,112-150`; `src/health.ts:37-44`; regression coverage in `tests/health-probe.test.ts:30-71`
- **Evidence:** Hostnames are resolved through DoH; every returned A/AAAA address is validated and public-only. TCP probes call the socket connector with a checked numeric address instead of the original hostname, so the socket layer does not need to resolve the configured hostname again.
- **Impact:** A DNS answer changing between hostname validation and socket connection could otherwise direct a health check to an unintended address.
- **Fix:** Validate and bound DNS answers, reject non-public and malformed addresses, cap timeout and port inputs, and connect to the validated address. UDP-only protocols and platform-restricted port 25 remain skipped.
- **Status:** Fixed in code and unit-tested. Real Cloudflare TCP socket behavior and egress policy have not been verified in a deployed Worker.

### F-09 — Same-zone fetch routing (configuration hardening)

- **Severity:** Medium (conditional on an administrator configuring a hostname in the Worker zone)
- **Location:** `wrangler.jsonc:6`; regression coverage in `tests/worker-config.test.ts`
- **Evidence:** Worker outbound `fetch()` calls may use same-zone internal routing unless the strict-public compatibility flag is enabled.
- **Impact:** An administrator-configured URL in the same zone could reach an origin through an internal path rather than the public edge route.
- **Fix:** Enabled `global_fetch_strictly_public` so outbound fetches use the public routing path.
- **Status:** Enabled and guarded by a regression test. The resulting behavior for same-zone subscription/controller URLs still requires deployment verification.

### F-10 — HTTPS subscription redirect could downgrade to HTTP (fixed)

- **Severity:** Low (conditional on an upstream redirect)
- **Location:** `src/fetch.ts:116-119`; regression coverage in `tests/fetch-security.test.ts`
- **Evidence:** Redirects were manually checked for a public destination, but an HTTPS source could redirect to an HTTP URL.
- **Impact:** Subscription contents could be modified in transit after a downgrade redirect.
- **Fix:** Reject HTTPS-to-HTTP redirects while continuing to allow a directly configured HTTP source where existing settings permit it.
- **Status:** Fixed and covered by a regression test.

### F-11 — Oversized subscription text could consume excessive parse resources (fixed)

- **Severity:** Medium (administrative import/compromised-session resource exhaustion)
- **Location:** `src/parser.ts:29-32,145-190,213-233`; regression coverage in `tests/parser-export.test.ts`
- **Evidence:** The previous URI parser used `split()` to allocate an array for every input line and only checked the 5,000-node limit after parsing all entries.
- **Impact:** A request within the 8 MiB body limit could contain millions of tiny lines or more than 5,000 valid nodes, driving unnecessary memory and CPU use before rejection.
- **Fix:** Precheck line-count and semantic line-length bounds before parsing, scan URI lines without an intermediate array, reject the 5,001st valid node immediately, and check YAML proxy sequence length before object expansion. Large Base64 envelopes remain bounded by the request size and decoded text is checked again.
- **Status:** Fixed and covered by boundary, dense-line, 5,000/5,001-node, Base64, and YAML alias tests.

### F-12 — Protocol parameter case handling differed across implementations (fixed)

- **Severity:** Low (import/export correctness)
- **Location:** `src/parser.ts:47-52,120-125`; regression coverage in `tests/parser-export.test.ts`
- **Evidence:** URI transport type and VLESS security values were compared case-sensitively, so valid mixed/uppercase values could lose transport/TLS settings.
- **Impact:** Imported nodes could export with the wrong network or TLS configuration and fail to connect.
- **Fix:** Normalize the relevant values to lowercase before interpreting them.
- **Status:** Fixed and covered by a mixed/uppercase VLESS Reality + WebSocket case.

### F-13 — Frontend async responses could overwrite newer state (fixed)

- **Severity:** Low (UI consistency)
- **Location:** `static/app.js:640-648,1402-1424,1553-1562`; regression coverage in `tests/frontend-races.test.ts`
- **Evidence:** DNS probe results with `status=unknown` were not labeled as skipped, while concurrent preview/token loads applied whichever response arrived last.
- **Impact:** DNS failures appeared as “not tested” with no reason; an older API response could replace a newer preview or token list.
- **Fix:** Display DNS failures as skipped with the `DNS` reason and accept preview/token results only from the most recently issued request.
- **Status:** Fixed and covered by reversed-response-order tests.

## Authorization and Routing Checks With No Confirmed Finding

- `src/index.ts:10-24` uses a fixed Durable Object name and only dispatches `/api/*` and `/sub/*` to it; other paths go to assets. Gateway failures receive the same CSP, referrer, robots, and framing headers as normal API responses.
- `src/coordinator.ts:74-89,118-120` serializes HTTP work and exposes `wake()` only as an internal scheduled-call capability.
- `src/application.ts:19-42` enforces route/method checks, JSON content type, same-origin `Origin` checks for POST, request-size limits, and authorization before handlers.
- `src/auth.ts:50-60` keeps admin-only routes outside the reader allowlist; session signatures, expiry, version checks, HttpOnly/SameSite cookies, and setup-token gating are present.
- `src/api.ts:260-266` validates the subscription-key shape, performs an exact parameterized lookup, increments usage, and returns no-store export responses.

## Additional Hardening

- `src/util.ts:3-12` centralizes CSP, frame/type protections, `Referrer-Policy`, and `X-Robots-Tag`; `static/_headers:1-6` applies matching headers to assets. `script-src` is self-only; inline styles remain allowed for the current UI.
- A source scan found no confirmed attacker-controlled DOM XSS, open redirect, string-to-code execution, or authentication data in browser storage. `localStorage` is used for the non-sensitive theme preference.
- `src/health-probe.ts` validates DNS A/AAAA results and passes numeric public addresses to Cloudflare TCP sockets. Production socket and egress behavior still requires a deployed acceptance check.

## Verification

- `npm run check` passed on 2026-11-19 after the follow-up changes.
- `npm test` passed: 172/172 tests on 2026-11-19 after the parser and frontend follow-up changes.
- `node --check` passed for `static/app.js`, `tests/cloud-alarms.mjs`, and `tests/http-regression.mjs`; `npx wrangler deploy --dry-run` packaged the Worker and assets successfully on 2026-11-19.
- Isolated local Worker HTTP regression passed 14/14 groups in `.wrangler/qa-security-fixes-20261119-verified/`, including the 8 MiB request rejection and an above-8-MiB backup restore/download.
- Ego browser check passed for admin login, loading four synthetic nodes, and no horizontal overflow at 320 CSS pixels.
- Production legacy SHA-256 password-row inventory remains outstanding. `wrangler.jsonc:24` still has the all-zero D1 `database_id` placeholder.
- The initial 2026-11-19 oversized-body integration attempt exposed a test-harness issue: it uploaded the full body before Wrangler terminated the request. The harness now uses `Expect: 100-continue`, and the final isolated rerun passed.
- No Wrangler deployment, remote D1 operation, production migration, production backup access, or production secret inspection was performed.
- Real Cloudflare TCP socket egress behavior, scheduled Cron execution, deployed Free-account usage, and the deployed legacy password-hash inventory remain unverified.
