# Optional DO metadata backup segment

Version 3 business backups remain unchanged by default. An explicitly requested
optional `metadata` segment has `{version:1,sourceLabels,regionalProbes}`. It
contains only the bounded source group/tag state and manually reported regional
observations. It deliberately excludes audit history, signed-link nonces,
sessions, authentication or login attempts, alert suppression, download budgets,
scheduler quotas, sync observations and score snapshots. These operational states are scoped to
the current coordinator and are not portable business data.

Both endpoints are administrator-only. `GET /api/backup` omits metadata;
`GET /api/backup?metadata=1` includes it and requires the cloud coordinator
(503 if unavailable). `POST /api/restore` accepts a complete JSON backup and
validates any included metadata, but does not apply it by default.
`POST /api/restore?metadata=1` additionally requires a valid included segment
and coordinator support (400 otherwise). Any metadata query value other than
one occurrence of `1` is rejected with 400. Unknown metadata versions are
rejected even when metadata restoration is not selected, before business D1
mutations. A successful opt-in restore includes `metadataApplied:true` and
`atomicity:"business-d1-then-coordinator-storage"` in its JSON response.

Metadata uses the existing source-label and regional-probe v1 formats. Before a
restore mutates D1, unknown versions/fields, invalid timestamps, oversized
states and invalid regional samples are rejected. Metadata backups remain valid
after time passes; valid regional observations older than the seven-day
retention are pruned when metadata is restored. The normal backup without a
metadata segment remains valid and does not change DO metadata when restored.
Applying an included segment requires an explicit metadata restore choice; it
replaces only the two supported metadata states after business restore succeeds.
DO and D1 are separate stores, so this two-step operation is not atomic: if DO
metadata application fails after D1 restore, the API returns 503 with
`businessRestored:true,metadataApplied:false`; check state before retrying the
same backup. Final DO storage persistence is performed by the coordinator, so
these stores provide no cross-store atomicity guarantee. The DO segment is not covered by D1 backup-chunk SHA-256 and
is not a substitute for an independent full backup.

`backup-archive.mjs` accepts the optional root key while preserving exact bytes;
the application performs schema validation before restore. Archiving a JSON
file does not validate the metadata against current business IDs. Restored labels
are filtered to extant source IDs and regional entries to extant node IDs by the
coordinator/API integration. No migration, remote request or deployment is
required.
