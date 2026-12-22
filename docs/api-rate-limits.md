# API rate limit matrix

`GET /api/rate-limits` is an administrator-only read endpoint with no query parameters. It returns `{ok:true,version:1,scope,windowMs,activeOwners,maxOwners,classes}` using the summary below; `/api/v1/rate-limits` shares authorization and counters. A missing coordinator returns 503. Reading this endpoint itself consumes the normal read allowance.

The coordinator persists sixty-second admission windows in DO storage. These
limits introduce no D1 writes. Authenticated requests are authorized before
generic admission; an unauthenticated protected request first uses the shared
anonymous admission path (`/api/me` public-read, or write for protected
password/account-creation POSTs) and then returns 401. Rejected admission stops
before identity migration, large body buffering or handlers. Preauthorization
and dispatch of the same Request share one admission, while authorization is
still checked again. Limits apply to all composed known API routes and include
a conservative default for future routes.

| Class | Per account/minute | Coordinator/minute | Routes |
| --- | --- | --- | --- |
| public_read | — | 600 | GET `/api/me`, `/api/panel/status` |
| read | 240 | 1200 | Remaining GET APIs, including staged-sync status and history |
| write | 60 | 300 | Remaining POST APIs |
| heavy | 20 | 100 | Import/preview-import, sync/staged sync/preflight, personal subscription compatibility check, test/advance/snapshot, health trends/report, restore, backup/download/protection, preview/export, sample load, Clash sync |
| alert_match | 12 | 120 | GET `/api/health/alerts`, POST `/api/health/alerts/preview` |
| recovery | 30 | 120 | Logout, device list/revoke/revoke-all, security summary/revoke-sessions, token deletion, staged-sync cancellation |
| external_auth | Existing limits; protected POSTs also use write (60) | Existing limits; protected POSTs also use write (300) | Login/register/setup, password changes/resets, account creation |

`external_auth` keeps the existing concurrency and password-work/IP/account
reservations. Login, registration and setup remain outside the generic limiter;
protected password changes and account creation are admitted under the generic
write budget (global and, when authenticated, owner). The generic limiter does
not consume their recovery budget.
`GET /api/me` remains public at dispatch, so its generic budget is coordinator
wide even when the handler later verifies its cookie. Subscription bearer URLs
retain the separate subscription-download limiter (60/token/minute and
600/coordinator/minute); `/healthz` remains an unmetered lightweight probe.
Unknown routes and wrong methods return 404/405 without entering this matrix.

Owner keys are hashes of the authoritative account ID, so changing device sid or
password version does not reset that account's generic allowance. State keeps
at most 128 active accounts and fixed class names, timestamps and counters;
it contains no raw account ID, IP, path, query, Cookie or token. At capacity,
new accounts receive 429 for normal APIs until windows expire. Recovery for an
untracked account continues under its separate global cap, avoiding a normal
traffic flood exhausting the recovery registry. Recovery floods can still
exhaust the recovery cap itself. Denials include a bounded `Retry-After` and
`retry_after`, with no identifying values. Window expiry and restart normalization
strip stale, malformed and unknown fields.

For authenticated requests, the generic gate runs after cookie verification;
unauthenticated protected requests use the bounded anonymous path described
above before returning their authentication error. Worker/body queue limits
and existing authentication controls remain necessary. Standalone local
environments without the coordinator hook retain their existing behavior.
`POST /api/me/sessions/revoke` now uses the same 8 KiB body limit as the other
account-security mutations.

## Phase 2 fairness and inspection

Heavy, write and alert-match classes reserve the final 20% of each coordinator
window for accounts below their computed per-account fairness threshold. Read
classes reserve the final 10% using the same rule. Public-read remains a
coordinator-wide 600-request cap because its routes do not resolve an account
owner before admission. Once a reserve is reached, an account at or above its
threshold receives 429 even when its own full allowance has not been consumed. A new or lightly used account can still
enter until the coordinator cap is reached. Denials neither consume counts nor
extend windows. Recovery and external authentication are unchanged. This is a
bounded fairness safeguard, not guaranteed service under a flood of accounts.

History replay, generated health reports and synchronization conflict previews
are heavy operations, including their API v1 aliases. `apiRateLimitView` exposes
only fixed class counters, remaining coordinator allowance, reset timestamps,
per-account limits, reserved capacity and the active-owner count. The
`fairnessReserved` value is 20% for `heavy`, `write` and `alert_match`, 10% for `read` and zero for
public-read/recovery. It never returns owner hashes. The remaining field is
coordinator capacity, not a
promise that the requesting account can consume it. Normalization across a DO
restart retains admission counts and strips expired state without D1 writes.

Windows begin at the first admitted request and expire after sixty seconds;
this is not a sliding window. Traffic on both sides of an expiry boundary can
consume two allowances in a short interval. Existing body, concurrency and
password-work controls still apply independently. The fairness reserve reduces
contention near the global cap without changing these established window or
retry semantics.

## Phase 4 fairness diagnostics

Each class in the administrator view now includes `fairnessStartsAtGlobalCount`
and `fairnessPerOwnerThreshold`. For classes with a reserve, the first value is
the global count at which an account that has already consumed at least the
second value may be denied to preserve capacity for lighter-use accounts. With
no active owner windows in a class, the threshold is `ceil(perOwnerLimit / 2)`.
Otherwise it is `max(1, min(ceil(perOwnerLimit / 2), ceil(globalCount / activeOwners)
+ burstAllowance))`; the burst allowance is 12 for read, 3 for write, 2 for heavy
and 1 for alert-match. Both fields are `null` when the class has no reserve. This
makes admission fairness observable without exposing owner identity or changing
counters, retry timing, or persistence.

## Phase 6 window diagnostics

Each class also returns `windowStartedAt`, the coordinator-wide fixed-window
anchor, alongside `resetAt`. Both fields are epoch milliseconds and are `null`
until that class receives its first admitted request in the current window.
`resetAt` remains the start plus 60 seconds; per-account window anchors are not
exposed. This makes the documented first-request window semantics explicit to
read-only consumers without revealing account-level activity.

## Phase 7 registry capacity

The administrator summary also returns `ownerSlotsRemaining`, the number of
free entries in the bounded active-owner registry (`maxOwners - activeOwners`).
This helps diagnose when normal requests from new accounts may be held at the
registry cap; it reveals no owner identity and changes neither admission nor
eviction behavior.

## Phase 8 utilization summary

Each class now reports `utilizationPercent`, the rounded-to-one-decimal percentage
of its coordinator-wide fixed-window limit consumed (`count / limit * 100`).
It summarizes global traffic only; account windows remain private, and the
field does not alter admission, fairness, or retry decisions.

## Phase 9 fairness impact summary

Each class reports `fairnessGatedOwners`, a count of active owner windows that
meet the class's current fairness threshold while still below their full
per-owner limit, when the coordinator count has crossed the fairness-reserve
start. The count is zero before that point and for classes without a reserve.
It exposes neither owner identities nor per-owner counters, and is diagnostic
only; admission decisions and persisted state are unchanged.

Phase 10 adds `ownerCappedOwners`, the number of normalized active owners whose
current window for that class has reached its per-owner limit. It is zero when
no active owner is capped and exposes no owner identities or individual
counters; it does not change admission, retry, or persistence behavior.

Phase 11 adds `maxOwnerUtilizationPercent`, the highest active per-owner window
usage as a rounded-to-one-decimal percentage of that class's per-owner limit.
It is `null` when no owner has a positive count for the class. This aggregate
helps distinguish global traffic pressure from one account approaching its
limit without exposing account keys or individual request counts; it does not
change admission, retry, or persistence behavior.

Phase 12 adds a per-class `activeOwners` count for owners with a positive
current-window counter in that class. Owners with no request in the class are
excluded; the count is zero when none are active. It discloses only a bounded
aggregate over the registry and does not change admission, retry, or persistence.

Phase 13 adds `ownersWithMultipleActiveClasses` to the top-level view. It counts
normalized owners with positive counters in more than one class during the
current window. This bounded aggregate can show cross-class traffic overlap but
does not expose identities or counters, and does not change admission, retry,
or persistence.

Phase 14 adds the top-level `ownersCappedInAnyClass` union count. An owner is
counted once if any normalized class window has reached that class's per-owner
limit; using the union avoids double-counting an owner capped in several
classes. It is diagnostic only and exposes no account identity or counter.

Phase 15 adds per-class `ownersAtHalfLimit`, the count of normalized owner
windows at or above `ceil(perOwnerLimit / 2)`. It is zero below the threshold
and exposes neither identities nor individual counters; admission behavior
continues to use the existing class-specific fairness policy.

Phase 16 adds per-class `ownersAtThreeQuarterLimit`, counting normalized owner
windows at or above `ceil(perOwnerLimit * 3 / 4)`. The aggregate is zero when no
owner reaches the threshold and reveals neither identities nor counters. It is
diagnostic only; admission, fairness, retry, and persistence are unchanged.

Phase 17 adds per-class `ownerRemainingRequests`, the sum of remaining
per-owner request slots across owners with a positive counter in that class's
current window. Each owner contributes `max(0, perOwnerLimit - count)`; owners
without activity contribute zero, and over-limit stored counts cannot make the
sum negative. This bounded aggregate describes tracked owner headroom only; it
does not include global or fairness capacity and changes no admission,
fairness, retry, or persistence behavior.

## Phase 19 admission pressure

Each class reports `globalPressure` even when no accounts are active. Its value
is `exhausted` at or above the coordinator limit, `fairness` while the class is
using its reserve, and `normal` otherwise. Recovery and public reads have no
reserve. Public reads can exhaust their coordinator window with zero tracked
accounts.

`activeOwnerAdmission` groups accounts with a positive count in this class
by the outcome of one more request at the time of the report. Each account is
counted once, using the first applicable rule in admission order.

1. `blockedByGlobal` counts every active account if the coordinator limit is exhausted.
2. `blockedByOwner` counts accounts at or above the per-account limit.
3. `blockedByFairness` counts accounts held back by the fairness reserve.
4. `allowed` counts the remaining accounts.

The four counts sum to the class's `activeOwners`. Each hypothetical request
uses the same current counters, so `allowed` can exceed `remaining`. The
existing `ownerCappedOwners` and `fairnessGatedOwners` still report threshold
counts even during global exhaustion. New and inactive accounts are excluded
from this breakdown. These anonymous counts do not change admission, retries
or stored windows.

## Phase 20 recovery estimates

`ownerSlotWaitMs` estimates how long until one slot in the owner registry opens,
assuming no new requests. It is zero when the registry has space. When full,
the first slot opens as soon as all class windows for any one owner expire.
Recovery requests from an untracked owner bypass a full registry.

Each class reports `blockedOwnerRecovery: null` when no active owner is
currently blocked. Otherwise `firstWaitMs` gives the shortest wait among
blocked owners, `firstOwners` counts owners with that wait, and `allWaitMs`
gives the longest wait. An owner at the per-owner cap must wait for its own
window to expire. If the global cap is also exhausted, both windows must expire.
A fairness hold alone ends when either window resets. Public-read traffic has
no identified owners and returns `null`. Denied requests do not create active
owner windows.

Each class also reports `newOwnerAdmission` for a valid owner with no prior
requests. Its `state` is `allowed`, `blockedByGlobal`, or `blockedByRegistry`.
When both limits apply, `state` is `blockedByGlobal` and `waitMs` uses the
later expiry. Recovery bypasses the registry. Public-read returns `null`
because its routes do not resolve or track owner identity.

All waits are in milliseconds from report time. A fixed window becomes
available exactly at its 60-second expiry. Other traffic can change the
estimates. Reading the endpoint consumes the usual read allowance. Computing
the estimates uses existing DO counters without extra D1 writes, admissions,
or changes to `Retry-After`.
