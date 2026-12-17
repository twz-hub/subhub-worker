# Audit export attachment signatures

Every administrator audit-evidence attachment download carries the UTF-8 byte count and SHA-256 digest
alongside a server-authenticated signature. This covers administrator operation logs, export-template
audit, retention ledgers, audit-alert history, alert-subscription match audit, rate-limit report-subscription
delivery audit, negotiation archives,
export-validation-rule audit, configuration-rollback audit, and redrive-subscription audit. It does not
cover trend or statistics analysis downloads. The signature is an HMAC-SHA-256
over a versioned, domain-separated tuple of the digest, exact byte count, and
download filename. By default the signing key is derived from `SESSION_SECRET`
with HKDF; it is never included in a response. A dedicated keyring configured
with `AUDIT_EXPORT_SIGNING_KEYS` supports controlled rotation.

The response headers are:

| Header | Meaning |
| --- | --- |
| `X-Subhub-Audit-SHA256` | SHA-256 of the exact UTF-8 attachment bytes |
| `X-Subhub-Audit-Bytes` | Exact UTF-8 attachment size |
| `X-Subhub-Audit-Signature` | Base64url HMAC signature of the digest, size, and filename |
| `X-Subhub-Audit-Signature-Algorithm` | `HMAC-SHA-256` |
| `X-Subhub-Audit-Signature-Version` | Signature envelope version `1` |
| `X-Subhub-Audit-Key-Id` | Short identifier for the active signing key |

To verify a saved attachment, first compute its SHA-256 and UTF-8 byte count
locally and compare both values with the headers. Then submit the exact header
values as JSON to `POST /api/audit/export/signature/verify` using an administrator
session. A `valid: true` result confirms that the server signed that digest,
size, and filename under the key identified in the response. `keyDisposition`
reports whether the key remains configured as `current`, retained as `grace`,
or is no longer configured as `unknown`; it does not replace `valid` and does
not establish that a supplied signature is valid. A signature does not encrypt
the export. It is intentionally server-verifiable rather than publicly
verifiable because the signing key remains secret.

For a one-step server-assisted body check, submit
`{"signature":<the header metadata object>,"content":"<exact UTF-8 text>"}`.
The response returns `contentIntegrity: "verified"|"mismatch"` and the
declared/actual digest and UTF-8 byte count independently of the HMAC `valid`
result. Omitting `content` preserves metadata-only verification and returns
`contentIntegrity: "not_provided"`; it must not be treated as a body check.
An authentic signature can still have a mismatched supplied body, and a body
whose digest matches unauthenticated metadata does not make `valid` true.

Signing and verification events persist only the key fingerprint, disposition,
operation, HMAC result, body-check result, and timestamp; body text and secrets
are never recorded. The bounded 256-event ledger feeds the admin-only
`GET /api/audit/export/signature/rotation-report` endpoint, which groups usage
and key disposition by UTC day or week. Truncated history is marked partial.

The signature has no expiry and is deterministic for identical metadata while
the signing key stays unchanged. Configure a keyring as
`{"current":{"id":"<fingerprint>","secret":"<random secret>"},"grace":[{"id":"<old fingerprint>","secret":"<old random secret>"}]}`.
Each key ID is the first 16 lowercase hexadecimal characters of
`SHA-256("subhub-audit-export-signature-v1" + NUL + secret)`. Use independent,
cryptographically random secrets of at least 32 UTF-8 bytes; do not use human
passwords. The `current` key signs new attachments; the current key and up to
four `grace` keys can verify signatures. Since the public fingerprint can
assist offline guessing, all configured secrets need high entropy.

For rotation from the legacy default, calculate IDs for the replacement and
existing `SESSION_SECRET`; configure the replacement as `current` and the
former secret as a `grace` entry. Keep it for the required evidence-verification
period, then remove it when those signatures should stop verifying. Retired
signatures return `valid: false` and `keyDisposition: "unknown"`. A configured
keyring takes precedence over `SESSION_SECRET` and works without it; invalid
configuration fails closed with HTTP 503. Rotating only `SESSION_SECRET`
invalidates legacy-default signatures unless a keyring retains their derived
key.
