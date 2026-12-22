# Isolated load and daily budget report

Run `npm run load:budget` (or `node scripts/load-budget.mjs`) from a local checkout with installed dependencies. The command accepts no target URL, credentials or deployment arguments. It runs a bounded synthetic fixture in memory SQLite, blocks the application's `fetch` and socket connections, and returns one redacted JSON report. The child process does not inherit application credentials; its stdout and stderr are not forwarded. Failure or timeout returns `LOAD_BUDGET_FAILED` and a nonzero exit status.

## Measured application chain

The fixture executes real `applicationFetch`, subscription authorization, identity-version verification, format-specific export building, conditional responses and `SubscriptionDownloads` admission/statistics. The database contains 25 synthetic Shadowsocks nodes and one administrator business token. All setup writes are excluded. A simulated clock advances one second per request so 100 valid downloads span two admission windows; ten well-formed invalid tokens then exercise authorization rejection against warm caches.

| Measurement | Observed result |
| --- | ---: |
| Application requests | 110 |
| Full 200 outputs | 4 |
| Authenticated 304 outputs | 96 |
| Unauthorized 403 outputs | 10 |
| Format-specific export loads | 4 |
| Executed SQL queries, including sparse hit update | 220 |
| Returned SQL rows | 301 |
| SQLite row changes after fixture setup | 1 |
| Returned UTF-8 body bytes, including error bodies | 19,003 |

Each of the four supported export formats is loaded once and reused for subsequent conditional requests. Authorization still runs on every request. The single row mutation is the existing sparse administrator-token hit update; conditional response observations do not add D1 writes. `tests/load-budget-chain.test.ts` pins the fixture totals of 110 requests, 4 full outputs, 96 conditional outputs, 10 unauthorized outputs, 4 export loads and 1 row change. The SQL-query count, returned-row count and body-byte total are observed fixture measurements, not exact test assertions; the script reports current measurements rather than copying the table. Body bytes can change when export serialization changes.

This is a local application chain exercise, not a live Workers/DO throughput benchmark. Memo storage and elapsed time are synthetic. It does not measure production latency, actual network throughput, concurrent isolates, DO storage operations, Cloudflare CPU, index writes or account-wide billing. SQL returned rows are not D1 rows scanned; SQLite `total_changes()` is not a guarantee of Cloudflare billable rows written. A 304 avoids response body bytes and export rebuilding on a warm cache; it still incurs a Worker request, authorization read and DO observation persistence.

## Daily scenario model

The JSON `model` is separate from `measurement`. Its default scenario is explicitly illustrative: 20,000 inbound Worker requests, 500,000 D1 read rows, 20,000 health write rows and 10,000 other write rows per day. It is not inferred from 110 requests. The exported `budgetModel` function accepts bounded nonnegative integer assumptions for offline comparisons.

| Resource | Free platform daily limit | Application allowance | 80% warning |
| --- | ---: | ---: | --- |
| Worker requests | 100,000 | No separate runtime meter | 80,000 model requests |
| D1 rows read | 5,000,000 | 4,000,000 | 3,200,000 application / 4,000,000 platform |
| D1 rows written | 100,000 | 45,000 | 36,000 application / 80,000 platform |
| Health estimated writes | Included in D1 writes | 20,000 | 16,000 estimated health writes |

Count public, static, authenticated, rejected and conditional inbound requests when estimating Workers usage. Sum health, synchronization, authentication, backup, maintenance and sparse statistics mutations when estimating D1 writes; account for indexed writes and other applications separately. A planning equation is `daily Worker requests = client refreshes + panel/API calls + external probes + other inbound requests`; a warm conditional response does not subtract a request. Automatic synchronization and health work are bounded separately by their existing application guards.

The current scheduled monitor's D1 warning remains 80% of the application's observed soft allowance. Worker and health thresholds in this offline model are planning warnings, not new live account telemetry or deployed alert infrastructure. No budget constant, scheduler frequency, outbound policy, webhook address, Cloudflare configuration or production migration changes as part of this tool.
