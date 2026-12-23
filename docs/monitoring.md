# Public availability checks

`GET /healthz` (also `HEAD`) is a Worker liveness endpoint. It returns `{"ok":true,"service":"subhub-worker","scope":"worker"}` with security headers and `Cache-Control: no-store, private`. It does not access D1, Durable Objects, assets or the network. It confirms that the Worker can respond; database availability, inventory freshness and backup recovery need separate checks. Other methods receive 405 with `Allow: GET, HEAD`. Each probe still consumes a Worker request.

`scripts/public-smoke.mjs` remains the full anonymous readiness probe. `scripts/scheduled-monitor.mjs` adds a one-shot or continuous low-frequency monitor, optional authenticated business summaries, and an opt-in webhook. No production schedule, credential, webhook address or Cloudflare configuration is installed by these scripts.

## Scheduled monitor

```sh
# One low-cost request, JSON report to stdout; suitable for an external cron.
node scripts/scheduled-monitor.mjs --url https://sub.example.invalid

# Continuous process, 15 minutes between completed runs, text reports.
node scripts/scheduled-monitor.mjs --url https://sub.example.invalid --runs 0 --interval-seconds 900 --format text

# Optional full eight-path readiness check in addition to healthz.
node scripts/scheduled-monitor.mjs --url https://sub.example.invalid --full-smoke true
```

The default is one run; `--runs 0` continues until SIGINT/SIGTERM. Intervals range from 300 to 86,400 seconds, default 900, and requests never overlap. Each response has a 10-second deadline and a 1 MiB body cap. Redirects are disabled. JSON uses one complete object per line. Text reports use the same summary. Exit 1 means at least one run had an alert, notification failure or configuration error; continuous runs keep checking after an alert. A trusted external scheduler can run the default one-shot command, for example every 15 minutes, and capture stdout in its own private log. This requires no Worker Cron changes. Do not run the continuous process inside a cron invocation.

Without credentials, `metrics.status` is `not_configured`: a healthy report then covers Worker liveness only. To include the node pool, application-observed D1 budget and latest in-D1 backup, inject an existing administrator session cookie through the scheduler's secret store as `SUBHUB_MONITOR_COOKIE`. Do not pass a password, cookie, personal subscription URL or token in command arguments. The monitor does not log in or refresh cookies; an expired/revoked session produces `METRICS_UNAVAILABLE` and exit 1. This reuses an existing privileged session and is optional; protect the scheduler host accordingly.

With a valid administrator cookie, the monitor makes read-only requests to `/api/summary`, `/api/backups` and `/api/subs/status`. These existing endpoints return privileged business data; the monitor extracts only an allowlist of summary fields for its report. Existing authentication and application reads consume some D1 read budget; cached summary data can lag by up to five minutes. Reports retain only counts, the alive percentage among nodes measured alive or dead (`null` if none measured), observed D1 read/write counts and soft limits, backup count and latest timestamp, plus aggregate sync health. They exclude node IDs/names, connection details, provider URLs, cookies, backup names, raw exceptions and response bodies. Database backup timestamps without an explicit zone use the application's Shanghai time (`+08:00`), independent of the scheduler host timezone; reports normalize them to UTC. Alive rate below 50%, either application soft budget at or above 80%, or no backup in the last 48 hours produces an alert. Unknown/checking nodes are excluded from the alive-rate denominator. The D1 figures are this application's observed usage, **not** Cloudflare account quota or remaining platform allowance. Backup presence is not proof of a successful restore or an independent off-site archive.

`sync` is evaluated independently from the node/budget/backup metrics. `GET /api/subs/status` supplies per-source ISO timestamps or `null`, counters, a success-based hash hit rate, a redacted error code, schedule reason and observation availability. The monitor does not include per-source identifiers or error text in its output. It alerts when a source whose schedule reason is `scheduled` or `quota_paused` has no successful sync for more than 48 hours; if neither a successful timestamp nor an observation start exists, it counts the source as unknown rather than stale. Sources with remote or automatic sync disabled are not treated as overdue. A hash-hit rate at or above 95% is an informational notice only after at least 10 successes; it does not make the monitor unhealthy. A sync-status request failure adds `SYNC_STATUS_UNAVAILABLE` without discarding otherwise available metrics. Without a cookie no sync-status request is made, so anonymous monitoring remains a single `/healthz` request.

Webhook delivery is disabled by default. To enable it, inject `SUBHUB_MONITOR_WEBHOOK_ENABLED=true`, `SUBHUB_MONITOR_WEBHOOK_URL` and `SUBHUB_MONITOR_WEBHOOK_QUEUE_FILE` from the scheduler secret store/configuration. The queue path must be absolute inside a private writable directory; enabled delivery fails closed if it is missing. No real destination is supplied in this repository. The target must be HTTPS without URL userinfo or a fragment; provider secrets in its path/query never enter reports. Each POST sends JSON `{ "report": ..., "text": ... }`, without redirects and with a 10-second deadline. A monitor run processes at most four due queue entries, one POST per entry. Delivery can be `queued` while retries remain pending; both `queued` and `failed` produce exit 1. The persistent queue enforces same-code merging, cooldown and fixed severity escalation before alert sends; see `webhook-retry-queue.md`. Raw errors and destination URLs are excluded. Leaving the enable flag unset guarantees no notification request, even if a URL is present.

## Full anonymous readiness probe

Authenticated reports also inspect the dedicated automatic-backup outcome in
`runtime.cloud.backup`. A pending `lastError` emits `BACKUP_LAST_ATTEMPT_FAILED`
even if a recent backup exists. The report retains only its timestamp and the
fixed code `backup_failed`; success clears the pending failure. This state lives
in the coordinator Durable Object and survives unrelated scheduler phases,
without D1 writes. Legacy instances without the field still use backup age.
Neither this outcome nor backup age proves restore integrity. Run the isolated
`npm run backup:drill` separately and let the external scheduler alert on its
nonzero exit status. Webhooks remain disabled unless explicitly configured.

The administrator-only consistency auditor has a separate explicit repair
flow. `POST /api/ops/consistency-repair` with `{"action":"plan"}` returns an
encrypted five-minute dry-run token and aggregate impact only. To apply, send
that token back with `{"action":"apply","confirmed":true,"planToken":"…"}`.
The operation removes only references to node IDs absent from inventory,
rechecks exact original subscription snapshots under the data-write lock,
uses conditional updates, and records the admin operation in the coordinator
audit log. A changed snapshot, malformed references, oversize plan or expired
token fails without applying; regenerate the plan after reviewing the latest
audit. It does not reconstruct subscriptions, delete nodes, or alter SLA,
alert, backup or health records.

The stateful recovery drill API is distinct from the read-only plan preview.
Create with `POST /api/backups/recovery-drill` and
`{"action":"create","plan":{"version":1}}`; explicitly confirm the returned
drill ID, then call `advance` once per step. `GET /api/backups/recovery-drill?id=…`
returns current state, completed steps and a fixed rollback point on failure.
It runs only synthetic in-memory steps and cannot restore a real backup or
write business D1 data. Durable Object storage retains at most 16 drill runs.

```powershell
node scripts/public-smoke.mjs --url https://proxy.tangwz.cn --assets-from ./static --output ./public-smoke-report.json
```

The command checks eight fixed paths: the home page, `index.html`, `app.js`, `style.css`, panel initialization status, anonymous identity and node requests, and an unknown API path. It expects the initialized application to report that setup is complete, anonymous protected endpoints to return 401, and the unknown API to return 404. An uninitialized instance fails the production-readiness check. The sole accepted redirect is `index.html` returning 307 or 308 with a Location pointing exactly to the same origin's root, without userinfo, query or fragment. This Cloudflare asset canonicalization may have an empty body and is recorded as `canonicalRoot: true`; it is never followed. All other redirects fail.

Every request is a GET with credentials omitted and redirects disabled. There is a 10-second per-request deadline by default, adjustable from 250 to 30,000 milliseconds with `--timeout-ms`. API bodies are capped at 64 KiB and page/asset bodies at 2 MiB. The probe checks CSP and `nosniff`; HTTPS responses must also include a positive HSTS max-age. These presence checks are not a full audit of policy correctness.

`--assets-from` accepts an explicitly selected local static directory and compares the three fixed asset files by SHA-256. The home page `/` is always compared to local `index.html`; an `index.html` HTTP 200 response is also compared, while a valid canonical redirect is not mistaken for HTML content. This means a successful canonical redirect cannot hide an incorrect home page. The tool refuses symlinked asset files and static directories whose own path or ancestor is a symlink or Windows junction. The report includes status codes, timings, safe error codes, header booleans and optional asset digests. It excludes response bodies, raw exceptions, cookies and secret response headers. Reports are created exclusively and existing output files are never overwritten. Without `--output`, JSON goes to standard output.

Exit code 0 means all eight checks passed; exit code 1 means a failed check, invalid configuration or report-write error. Keep notification credentials in the scheduler's secret store, outside command arguments and reports. Do not use a personal subscription URL or token as the target: only a root HTTPS origin is accepted. Literal HTTP `127.0.0.1` and `[::1]` origins are allowed solely for isolated local tests.

The checked-in Workers configuration currently has observability disabled. Enabling a log sink or a notification integration is a separate production change and should account for redaction, retention and the project's free-resource constraints.

Run the probe's synthetic tests without accessing production:

```powershell
node --test tests/public-smoke.test.mjs tests/scheduled-monitor.test.mjs
node --import tsx --test tests/healthz.test.ts
```
