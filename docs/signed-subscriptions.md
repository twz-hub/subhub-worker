# Signed subscription links

The optional signed-link wrapper gives a fixed-format URL a bounded expiry and
an individual revocation handle. It uses the existing `SESSION_SECRET` HMAC key;
it introduces no deployment secret or D1 schema change. TTL is limited to
60–86,400 seconds. The signature binds the original `sk-`/`uk-` bearer token,
format, expiry and random nonce. Verification uses WebCrypto HMAC verification,
rejects duplicate/unknown query fields and never logs the link.

The DO keeps at most 1,024 live registrations and a monotonically increasing
state revision. New v2 entries bind the nonce to an expiry, fixed format, issue
time and SHA-256 digest of the original bearer token; the bearer token itself
is never persisted in this registry. Issuance fails closed at capacity rather
than evicting an unexpired link. Expired entries are pruned during
normalization; a nonce can be explicitly revoked. State is bounded to 256 KiB
and persisted independently of D1.

Persisted v1 `{version:1,active:{nonce:expiry}}` state remains readable and is
upgraded in memory without invalidating its live links. A v1 entry has no
provable relationship to its original token, so it is counted as
`unattributedLegacyActiveCount` in a token-specific preview and is never
silently matched to, or revoked with, a token. Existing nonce revocation and
revoking the underlying bearer token remain available for those legacy links.
Unknown versions, malformed entries, duplicate/invalid nonce keys, or
over-capacity/oversized state fail closed: signed links are denied, management
operations return 503, and the corrupt value is not replaced.

**Important revocation boundary:** signatures are optional wrappers and the
legacy bearer URL remains usable for compatibility. Removing the signature
parameters from a signed URL recovers the original bearer URL. Revoking one
nonce therefore disables that signed URL only; it cannot revoke or rotate the
underlying bearer token. To disable all access, revoke/rotate the original
subscription token using its existing account controls. Signed URLs must still
perform the original subscription authorization query on every request before
ETag handling; a valid signature never replaces token authorization.

Issuance and nonce revocation are intended for authenticated administrator
routes. Signed parameters are `target`, `sv=1`, `exp`, `nonce`, and `sig`.
Only the authenticated issuance response returns the sensitive `urlPath`, nonce,
target and expiresAt needed to share or revoke the link. Treat this response as
a credential; errors, logs and monitoring never echo token, signature or URL.
Legacy `/sub/<token>` links and query-free clients are unchanged.

Administrator `POST /api/subscriptions/signed-link` accepts `{token,target,ttlSeconds}`;
`POST /api/subscriptions/signed-link/revoke` accepts `{nonce}` and is idempotent.
Both require the coordinator; active nonce registration and revocation persist
in DO storage, not D1. A valid HMAC without an active registration fails closed.

An administrator can recover the current registration count for one bearer
token, and revoke that token's registered signed wrappers, with
`POST /api/subscriptions/signed-link/revoke-token`. Preview sends
`{ "action":"preview", "token":"<original bearer token>" }` in the POST
body; it returns only a fixed `activeCount`, per-format counts, earliest/latest
expiry, `stateRevision` and the count of un-attributable legacy v1 entries. It
does not return the bearer token, its digest, or nonce values. Apply sends
`{ "action":"apply", "token":"<same bearer token>", "confirmed":true,
"expectedRevision":<preview stateRevision>, "expectedCount":<preview activeCount> }`.
The coordinator rechecks the whole registry revision and the currently active
match count before changing anything. Any issuance/revocation or expiry since
preview (including an unrelated registry entry expiring) returns 409 with a fresh
preview and makes no partial change. An apply removes all matching v2 wrappers
in one in-memory state transition and increments the revision once; it does not
revoke the underlying bearer URL or another token's wrappers. Explicitly
revoking the bearer token remains necessary to disable all access, including
legacy unsigned URLs and un-attributed v1 wrappers.

The batch endpoint is administrator-only and uses the recovery API quota; both
the batch operation and existing issue/nonce-revoke routes write only their
fixed canonical action and HTTP status to audit. Request bodies and token
digests are never copied into audit, response metadata, or URL query strings.
The personal-token issue/download/304/revoke sequence and token-isolated batch
revocation are regression-tested with no signed-link D1 writes;
administrator-token downloads retain existing sparse hits.
