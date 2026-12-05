# 2026-12-05 SubHub Worker Release

## Release

- Production Worker `subhub` is serving version `c576fe3b-4fff-433c-9cbc-293ecd9e70fe` at 100%. Previous version and rollback target: `9d28e6da-f728-47aa-837b-1119ea88134d`.
- Uploaded the current workspace on top of source commit `4883a8f9262267af6cf5268ff9c0463692c81708`, including the reviewed auth/registration, personal account security, health analytics, settings-category visibility, session handling, parser pin validation and their static assets. The Wrangler upload changed five static assets: `account-security.js`, `app.js`, `health-analytics.css`, `health-analytics.js` and `style.css`.
- The standard `npm run deploy` gate passed before upload: TypeScript, **693/693** tests, production dependency audit (0 known vulnerabilities), all static JS syntax checks, HTTP/alarm script syntax checks, Wrangler dry-run, remote D1 schema check and the outbound-policy check.
- A first deployment attempt stopped before upload when its read-only remote migration query transiently failed. A direct read-only query then succeeded, and the standard deployment gate was rerun and passed. No gate was bypassed.

## Data And Verification

- Remote D1 reports only migrations `0001_initial.sql`, `0002_free_indexes.sql` and `0003_subscription_access.sql`, matching this release's migration set. The query reported `changed_db=false`; no migration command or business-data write was run.
- Wrangler confirms the new Worker version at 100%. Read-only workers.dev smoke checks returned 200 for `/` (`text/html; charset=utf-8`, title `WZ PROXY · 订阅管家`) and `/api/panel/status`; the API response included `Strict-Transport-Security: max-age=31536000`.
- The custom domain returned Cloudflare's managed challenge to direct shell requests, so this is not recorded as an application response or failure. No browser-based custom-domain verification was performed.
- Production secrets were not printed or intentionally rotated. The established deployment script used its configured production secrets file. No Cloudflare zone TLS, DNS or cache rules were changed.

The workspace remains uncommitted and was not pushed. This release record does not claim verification of live registration side effects; registration contracts are covered by the local suite and isolated Worker tests.
