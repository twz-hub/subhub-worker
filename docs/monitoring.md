# Public availability checks

`scripts/public-smoke.mjs` is a reusable one-shot anonymous probe. It does not create a schedule, enable Workers logs, send a notification, log in, or write application data. The existing settings screen already displays background-task status and application-budget warnings. Those features and this probe have different coverage.

```powershell
node scripts/public-smoke.mjs --url https://proxy.tangwz.cn --assets-from ./static --output ./public-smoke-report.json
```

The command checks eight fixed paths: the home page, `index.html`, `app.js`, `style.css`, panel initialization status, anonymous identity and node requests, and an unknown API path. It expects the initialized application to report that setup is complete, anonymous protected endpoints to return 401, and the unknown API to return 404. An uninitialized instance fails the production-readiness check. The sole accepted redirect is `index.html` returning 307 or 308 with a Location pointing exactly to the same origin's root, without userinfo, query or fragment. This Cloudflare asset canonicalization may have an empty body and is recorded as `canonicalRoot: true`; it is never followed. All other redirects fail.

Every request is a GET with credentials omitted and redirects disabled. There is a 10-second per-request deadline by default, adjustable from 250 to 30,000 milliseconds with `--timeout-ms`. API bodies are capped at 64 KiB and page/asset bodies at 2 MiB. The probe checks CSP and `nosniff`; HTTPS responses must also include a positive HSTS max-age. These presence checks are not a full audit of policy correctness.

`--assets-from` accepts an explicitly selected local static directory and compares the three fixed asset files by SHA-256. The home page `/` is always compared to local `index.html`; an `index.html` HTTP 200 response is also compared, while a valid canonical redirect is not mistaken for HTML content. This means a successful canonical redirect cannot hide an incorrect home page. The tool refuses symlinked asset files and static directories whose own path or ancestor is a symlink or Windows junction. The report includes status codes, timings, safe error codes, header booleans and optional asset digests. It excludes response bodies, raw exceptions, cookies and secret response headers. Reports are created exclusively and existing output files are never overwritten. Without `--output`, JSON goes to standard output.

Exit code 0 means all eight checks passed; exit code 1 means a failed check, invalid configuration or report-write error. A trusted external scheduler can later run this command and notify on nonzero exit. No continuous monitoring or notification destination has been configured by adding this tool. Keep any future notification credential in the scheduler's secret store, outside command arguments and reports. Do not use a personal subscription URL or token as the target: only a root HTTPS origin is accepted. Literal HTTP `127.0.0.1` and `[::1]` origins are allowed solely for isolated local tests.

The checked-in Workers configuration currently has observability disabled. Enabling a log sink or a notification integration is a separate production change and should account for redaction, retention and the project's free-resource constraints.

Run the probe's synthetic tests without accessing production:

```powershell
node --test tests/public-smoke.test.mjs
```
