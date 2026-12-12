# Explicit region and carrier ordering

Ordering is disabled by default. Administrators manage the coordinator policy at
`GET /api/distribution/order` and `POST /api/distribution/order` with JSON
`{"policy":{"version":1,"enabled":true,"nodeAffinities":{"node-id":{"regions":["US"],"carriers":["carrier-a"]}}}}`.
The policy is a bounded operator assertion, not a measured network property.
It contains node IDs and affinity identifiers, never node names, addresses,
credentials, client IPs or raw request headers. It is DO operational metadata
and is not included in business backups.

An ordinary bearer subscription URL may opt into ordering with `region=US`
and/or `carrier=carrier-a`. Regions are exactly two uppercase ASCII letters;
carriers are lowercase ASCII slugs of 1–32 characters. Duplicate parameters,
empty values and invalid encodings return a fixed input error. The parameters
are untrusted preferences and grant no access. Carrier affinity is supplied
explicitly by an administrator; the server does not infer carriers from node
names, domains, IPs, request headers or Cloudflare geolocation.

After ordinary token authorization, enabled ordering keeps pinned nodes first.
Within pinned and unpinned partitions, both matches rank first, then region,
then carrier, then unmatched nodes. Region matches the node's existing country
or an administrator-declared region affinity. Country itself may be heuristic
metadata, so a match does not prove physical location or routing quality.
Existing input order breaks ties. No nodes are removed and no measured health
score changes. With no hint or with a disabled policy, existing order is kept.
Exporters retain their existing grouping behavior; ordering controls candidate
order within that behavior, not client runtime selection or measured latency.

Each policy allows at most 100 node entries, eight unique regions and eight
unique carriers per entry, and 64 KiB serialized data. Unknown policy versions,
unknown fields and malformed values are rejected; invalid persisted state
falls back to disabled ordering. The read endpoint exposes only this bounded
configuration. POST also requires every configured node ID to exist in the
current inventory; unknown IDs return 400. Policy reads and changes require an
administrator session, and missing coordinator support returns 503. Mutation
and persistence are handled by the serialized DO, with no D1 writes.

Hinted variants bypass the shared format cache to avoid creating unlimited
cache entries from arbitrary preferences. Their ETag still hashes the actual
format and body; identical representations may correctly share an ETag.
Authorization precedes conditional requests on every access. No region or
carrier request history is persisted. Existing download limits still apply.

Signed subscription v1 URLs do not permit additional query fields. Appending
region or carrier invalidates the signed wrapper; this release does not expand
signature scope or silently accept unsigned preferences on a signed URL.

`tests/backend-policies-api.test.ts` exercises the real coordinator with an
isolated SQLite database: anonymous/user denial, policy persistence across
restart, invalid configurations, zero D1 policy mutations, region-dependent
body ordering and ETags, 304 separation, and token revocation checked before
serving an otherwise matching representation.
