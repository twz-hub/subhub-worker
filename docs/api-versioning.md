# API versioning

`/api/v1/<path>` is a bounded alias for the existing `/api/<path>` route. The
rewrite happens before authentication, body buffering, rate admission and DO
dispatch, so aliases cannot bypass limits or authorization. Query strings and
request bodies are preserved, and responses carry `X-Subhub-API-Version: 1`.

Only simple alias path segments are accepted. Encoded slashes and unknown
versions return a fixed 404 without echoing the requested path. `/sub` bearer
paths retain their existing behavior and have no version aliases.
The unversioned `/api` routes remain compatible. There is no version 2 contract.
