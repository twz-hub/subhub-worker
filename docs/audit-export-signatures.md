# Audit export attachment signatures

Every administrator audit-evidence attachment download carries the UTF-8 byte count and SHA-256 digest
alongside a server-authenticated signature. This covers administrator operation logs, export-template
audit, retention ledgers, audit-alert history, alert-subscription match audit, negotiation archives,
export-validation-rule audit, configuration-rollback audit, and redrive-subscription audit. It does not
cover trend or statistics analysis downloads. The signature is an HMAC-SHA-256
over a versioned, domain-separated tuple of the digest, exact byte count, and
download filename. The signing key is derived from `SESSION_SECRET` with HKDF;
it is never included in a response.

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
size, and filename under the key identified in the response. A signature does
not encrypt the export. It is intentionally server-verifiable rather than
publicly verifiable because the signing key remains secret.

The signature has no expiry and is deterministic for identical metadata while
the signing key stays unchanged. Rotating `SESSION_SECRET` changes the key id
and invalidates server verification for old signatures; retain the signature
headers and do not treat an unverified attachment as trusted evidence.
