# Subscription source preflight

`source_preflight_policy` is an optional administrator setting. Its default is disabled. When enabled, the manual-body synchronization path compares the number of unique parsed incoming connection identities with the source's previous node count. It only flags large reductions when the previous source has at least `minExistingNodes`; a configured `maxDropPercent` threshold is exceeded strictly, not met. The whole body must parse successfully first. Partial parses and empty/unrecognized content remain rejected by the existing parser and never become authoritative removals.

Policy shape:

```json
{"enabled":true,"minExistingNodes":10,"maxDropPercent":80,"onAnomaly":"retain-last-good"}
```

`onAnomaly` is `retain-last-good` or `reject`. Retain keeps the existing node membership, content hash, traffic snapshot and sync success time untouched; only bounded DO observation records the fixed parse-failure outcome. Reject returns fixed validation failure. Unknown fields, coerced booleans, unsafe bounds and unknown actions are invalid. The feature is conservative: detections cannot prove upstream corruption, so administrators may leave it disabled, raise the threshold, or use rejection.

The ratio is a heuristic for unexpectedly partial feeds. The parser still rejects a syntactically valid empty body under existing behavior; this policy does not introduce a “delete all” semantic. A nonempty feed can legitimately replace all old identities when the resulting drop does not cross the configured threshold or the threshold is set to 100%. No credentials, URLs or raw input are retained in preflight results. This feature accepts manually supplied text only; it performs no fetch, does not enable outbound access, and does not change TLS policy.

`tests/source-preflight.test.ts` covers strict policy bounds, sample floors, reduction behavior, safe actions and redacted reason codes. Integration keeps the existing transactional sync path and last-good behavior.

Administrators can call `POST /api/subs/preflight` with `{id,value}` to evaluate manually supplied text against the saved source membership and current policy. It shares the existing 20/minute admission guard, performs no writes and returns only the bounded assessment. A retained sync returns `retained:true` rather than `unchanged:true`; the scheduler does not treat retention as an inventory change or successful source update.
