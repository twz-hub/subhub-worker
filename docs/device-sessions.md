# Device sessions

Authenticated owners (including ordinary users) can manage only their own devices:

| Method | Path | Input | Response |
| --- | --- | --- | --- |
| GET | `/api/me/sessions` | none | `sessions`, `managed`, `currentSessionManaged`, `legacySessions`, `limit` |
| POST | `/api/me/sessions/revoke` | JSON `{ "id": "32 lowercase hex characters" }` | `{ "ok": true, "revoked": true }` |

Each session exposes `id`, coarse `device` (`desktop`, `mobile`, `tablet`, `unknown`),
`createdAt`, `lastSeenAt`, `expiresAt` (Unix milliseconds), and `current`.
No raw User-Agent, IP address, token, cookie, account identifier, or session version is exposed.
Device category is an untrusted display hint, not authentication evidence.

The coordinator stores a bounded registry: 2,000 live devices globally, 20 per owner,
seven-day expiry, and last-seen updates at most once per 15 minutes per device.
Device operations add no D1 writes. Registry capacity rejects new login with 503,
rather than silently evicting valid sessions. Revoke returns 404 for unknown sessions,
including sessions belonging to another owner; malformed IDs return 400.
Revoking the current device also expires the browser cookie.

New cookies carry a signed `sid` only when the coordinator registry is available.
Managed cookies fail closed if registry access is unavailable or their entry was revoked.
Legacy cookies without `sid` remain supported until expiry or session-version rotation.
`legacySessions` is always `not_enumerable_use_revoke_all`: legacy sessions cannot be
individually listed or revoked. `managed: false` means the registry is unavailable;
`currentSessionManaged` distinguishes the current cookie type.
The existing `/api/me/sessions/revoke-all`, logout, password changes and administrator
resets still rotate the authoritative D1 `session_version`, invalidating all devices.

Login reservations retain their existing concurrency-safe limits: 100 attempts per IP
per five minutes, 10 per IP/account per five minutes, and 60 password-work requests
globally per minute. Success refunds only the request's IP/account reservations, not
the global password-work reservation. `/api/security/summary` provides aggregate
lockout audit counts without account or network identifiers. Its additive `login_audit`
object reports `scope: active_reservation_windows`, `password_work_window_seconds: 60`,
`password_work_limit: 60`, active `password_work_reserved`, and `password_work_throttled`.
`stores_rejected_request_history: false` makes clear these are live aggregate reservation
counts, not a durable count of rejected attempts. No new per-attempt log
contains username, password, IP, User-Agent, cookie or token.
