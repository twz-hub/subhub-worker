# Expansion integration review

API v1 aliases are canonicalized before coordinator queue selection, small JSON
body handling, authorization and generic admission. Legacy and versioned aliases
share the same authoritative account allowance; changing the prefix cannot create
a second rate window. A real coordinator/SQLite regression alternates both forms,
restarts the coordinator, verifies recovery paths after normal saturation and
checks that single-device revocation keeps its 8 KiB prequeue limit. These access
and policy operations add no D1 writes.

The scheduled backup drill invokes only the existing synthetic in-memory SQLite
recovery tests. It accepts no production URL, database binding or backup path.
Its local exclusive lock prevents overlapping runs and is removed only when its
random ownership token still matches. The child has the existing 120-second
timeout; webhook notification is disabled unless explicitly enabled and supplied
an HTTPS destination. Notifications use a ten-second deadline, omit credentials
and reject redirects. Reports expose fixed checks and error categories, not child
output, credentials or backup contents.

A crash can leave the local lock behind. Operators must verify that no drill is
running before manually removing that lock; automatic age-based lock stealing is
intentionally absent. This tool verifies synthetic restore behavior, not the
freshness or recoverability of a production backup.
