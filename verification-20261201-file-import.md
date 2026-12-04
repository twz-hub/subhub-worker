# Local File Import Release

Date: 2026-12-01 (Asia/Shanghai). Site: `proxy.tangwz.cn`.

- Cloudflare Worker `subhub`: `ee7651e3-4d2d-416b-8df0-9cbf94cc5e64`, serving 100% after release. Previous version: `e97314df-2f56-4955-99ec-e1b2dd5ea93f`.
- The release was built from the previous production snapshot. Only `static/index.html`, `static/app.js`, `static/style.css` and `tests/frontend-file-import.test.ts` changed. No backend changes, quota changes or database migrations were deployed.
- Administrators can select a local UTF-8 Clash YAML, node-link list or Base64 subscription file. The existing text parser handles the preview; only explicit confirmation writes nodes. File and serialized request limits are 8 MiB.
- Frozen release: 402/402 automated tests, type and syntax checks, dependency audit and Wrangler dry-run passed. Isolated local HTTP regression: 11/11 checks passed.
- Real browser, remote fetch disabled locally: the file picker opened from the visible button. Cancel left 4 local nodes; repeating the selection and confirming added exactly one. Selecting again reported one duplicate. Unsupported text could not be confirmed. The paste draft survived, keyboard navigation worked, and the tabs and file chooser fit at 320 CSS pixels.
- Production browser: verified URL, paste and file tabs; picked a synthetic file, previewed one node and cancelled. No production import was confirmed. All 20 public asset and access checks passed. Read-only inventory checks found 97 nodes and 5 subscriptions before and after, with all other checked counts unchanged.
- Evidence: `.wrangler/free-qa/file-import-20261201/` contains the frozen manifest, predeploy result, Cloudflare deployment status, read-only inventory checks and browser QA results. The local QA server was stopped after testing.
