# Audit retention simulation

The administrator audit-retention dry-run includes a bounded 30-day simulation
for the proposed 1-, 3-, or 7-day TTL. Each daily point shows the UTC timestamp,
the number of currently retained entries that would remain at that point, the
newly expired entries since the preceding point, and cumulative expiry. Point
zero describes the immediate effect already shown by `entriesToPrune`.

The simulation uses the current retained audit log as its only input. It assumes
that no new audit entries arrive during the horizon and explicitly identifies
that assumption as `existing_entries_only`. It neither mutates the log nor
recovers entries deleted under an earlier, shorter policy. Entry expiry uses
the same exclusive cutoff as policy application. Stale-preview protection,
revision checks, and the confirmation transaction remain required before an
administrator can apply a policy.

On `GET /api/audit/retention-policy?maxAgeDays=3`, optional `horizonDays=1..30`
controls the number of simulated days (default 30). Add `format=json|ndjson|csv`
to download the same projection: JSON contains the complete response, NDJSON
contains one summary followed by one projection record per day, and CSV has a
manifest row and daily projection rows. Export is read-only and does not apply
the proposed policy.
