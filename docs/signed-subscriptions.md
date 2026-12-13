# Signed subscription links

The optional signed-link wrapper gives a fixed-format URL a bounded expiry and
an individual revocation handle. It uses the existing `SESSION_SECRET` HMAC key;
it introduces no deployment secret or D1 schema change. TTL is limited to
60–86,400 seconds. The signature binds the original `sk-`/`uk-` bearer token,
format, expiry and random nonce. Verification uses WebCrypto HMAC verification,
rejects duplicate/unknown query fields and never logs the link.

The DO keeps an allowlist of at most 1,024 live nonce/expiry pairs. Issuance
fails closed at capacity rather than evicting an unexpired link. Expired entries
are pruned during normalization; a nonce can be explicitly revoked. This state
is bounded and persisted independently of D1.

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
The personal-token issue/download/304/revoke sequence is regression-tested with
zero D1 row changes; administrator-token downloads retain existing sparse hits.
