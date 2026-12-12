# API security review

This review covers the existing application entry point, session authorization, JSON body handling, import admission and centralized error responses. It does not change deployment policy or enable remote fetching.

## Changes

All node imports and import previews now share the existing coordinator admission limit with explicit source synchronization: 20 admitted requests per fixed 60-second window. Previously only imports carrying `source_url` used that guard; remote-mode and standalone imports, plus previews, could bypass it. Admission happens before feed parsing, fingerprint inventory reads or outbound fetching. Previews are read-only but still incur CPU and D1 read costs. A preview followed by an import uses two admissions; clients should honor `Retry-After`. The direct application harness without the coordinator retains its existing behavior without this admission hook.

Import `value` must be a string. Supplied `mode` must be `text` or `sub`; omitted mode remains compatible with existing pasted-text callers. Invalid fields are rejected without coercion into feed text. Remote mode still passes through the disabled-by-default outbound policy.

## Reviewed boundaries and regression evidence

- Administrative routes use centralized session authorization. Ordinary users cannot import nodes, restore backups or inspect source synchronization status.
- POST requests require JSON and reject an explicitly foreign `Origin` before authentication database reads. Existing non-browser clients without an Origin remain supported.
- Normal JSON requests are bounded at 8 MiB, with the existing larger restore envelope and streaming timeout/complexity guards. Non-object roots and malformed JSON fail at the body boundary.
- Session cookies use the canonical host cookie on HTTPS, signed bounded payloads and database session-version checks. Existing auth tests cover malformed and duplicate cookies and attempt reservations.
- Unexpected exceptions produce a fixed public error and a fixed log event; exception text containing credentials is not logged by the centralized handler. Explicit `PublicError` messages remain developer-controlled client validation text.

`tests/api-security-audit.test.ts` adds regressions for the new admission coverage, typed import inputs, omitted-mode compatibility, outbound disablement, administrative authorization, pre-authentication Origin/content-type rejection, body limits and secret-free unexpected-error logs. This is a focused regression review, not a guarantee against every application or infrastructure threat.
