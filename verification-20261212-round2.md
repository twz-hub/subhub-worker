# 2026-12-12 Second follow-up review

Baseline: clean `b0f834a`. This round reproduced remaining defects with
synthetic regressions before repairing their implementation.

## Fixes

| Area | Reproduced defect | Repair |
| --- | --- | --- |
| Structured node import | Boolean and array ports were coerced to real endpoint numbers (`true` became `1`, `[443]` became `443`). | Only number/string inputs reach the existing integer/range validator; valid numeric strings remain compatible. |
| Backup and identity merge | Raw timestamp ordering could retain older health, failure streak, Clash delay and history when Shanghai, UTC and offset formats were mixed. | Compare normalized UTC order while retaining original values; zone-less timestamps mean Shanghai. SQL and JS cover lowercase ISO and midnight rollover consistently. |
| Large duplicate restore | Sorting 200,000 histories repeatedly parsed timestamps over 6.3 million times in a synthetic maximum duplicate group. | Retain only the top 40 distinct candidates with precomputed keys; latest observations use one linear scan. Regression checks the exact last 40 and bounds parsing work without timing thresholds. |
| Administrator actions | Delayed confirmations or successful responses could continue under a new session; old cleanup could unlock current creation buttons or erase newly edited inputs. | Recheck session/admin access after awaits; block duplicate creation, preserve newer drafts, reset persistent controls on logout, and let only their current session restore controls. Covers tokens, managed users, password resets and backup deletion. |
| Node actions and selection | Delayed rename/delete/clear confirmations could cross sessions. Bulk deletion read the selection again after confirmation. | Capture confirmed IDs, preserve later selections, check session/admin access after every asynchronous boundary and suppress stale completion feedback. |
| Health polling | An old request could block or repaint a newer session, release its poll, or announce an earlier round while a new round ran. | Poll requests own their busy state; stopped/session-expired work loses ownership, and later awaits recheck both ownership and authorization. |
| Release checks | Git index flags could hide modified regular source files from `git status`, producing a false clean-source result. | Reject `assume-unchanged` / `skip-worktree` on scoped release and verification inputs. Keep unrelated documentation and historical Git-object records supported; explain flag clearing in deployment/migration failures. |

## Verification

- Final `npm run verify:isolated`: **886/886 passed**, zero failures,
  cancellations or skips; TypeScript, production dependency audit (**0
  vulnerabilities**), syntax gates and Wrangler dry-run passed.
- Isolated gate evidence:
  `.wrangler/local-verification/run-Sd8FBn/verification-result.json` and
  `deploy-check.log`.
- All frontend regressions: **288/288 passed**. Independent backend checks
  passed in UTC and America/Los_Angeles, including mixed timestamp formats and
  a synthetic 5,000-node / 200,000-history duplicate group.
- `npm run check:scripts`: **50 JavaScript files passed**; `git diff --check`
  passed.
- Ego browser: **60/60 layouts** plus setup/registration/login/logout, focus,
  password visibility and themes passed. Added real UI operations create/delete
  a synthetic token and managed user and reset the managed user's password.
  No browser runtime errors; desktop/mobile screenshots inspected. Evidence:
  `.wrangler/auth-viewport-qa/run-FeyNx5/`; `cleanup.json` confirms
  `stopped:true`.
- Session races use the actual frontend functions and API wrapper with deferred
  synthetic responses, including a 200 validated immediately before a 401
  invalidates the session. These deterministic cases complement browser QA.
- All **20 changed executable/test/source inputs** match the final isolated
  snapshot by SHA-256. Documentation-only evidence was completed afterwards.
- Existing production anonymous smoke: **8/8 passed**, including expected
  unauthenticated API status and security headers. Evidence:
  `.wrangler/public-review-20261212-round2.json`. This checks the current
  deployment's availability and access boundary, not deployment of these fixes.

## Scope

Local gates used synthetic credentials/resources, an independent copy and
loopback Cloudflare control-plane access. No production secrets, real nodes,
business backups or inventory were read. Dependencies, migrations and deployment
configuration are unchanged. This round does not deploy the Worker or modify
remote D1. Remote subscription HTTP remains disabled with its connection-boundary
acceptance requirement unchanged. GitHub upload and cross-platform CI are
reported separately after pushing the final commit.
