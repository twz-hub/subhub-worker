# Authentication browser regression

Run from the repository with Node 22.12 or later, installed dependencies, and a
working ego-browser installation:

```powershell
npm run test:auth-viewport
```

The runner creates a new `.wrangler/auth-viewport-qa/run-*` directory and local
D1 state for each run. It copies the current static assets, generates independent
QA credentials, applies only local migrations and runs an owned foreground
Wrangler preview on an available IPv4 loopback port. It verifies a random static
instance marker before any setup or registration. No existing preview, production
resource, `.dev.vars` file, real backup or real node is used. A fresh configuration
and working directory isolate local bindings; inherited Cloudflare credentials
are removed and remote HTTP remains disabled.

The browser checks 10 CSS viewport sizes, three authentication presentations and
both themes, for 60 layout cases. It checks top/footer reachability, horizontal
overflow, responsive columns, centering, theme-button hit testing and synchronized
icons. Native media-query results handle fractional CSS widths caused by browser
zoom. Setup is submitted once against the new local database; subsequent setup
layout cases invoke the actual application's `showAuthMask(true)` presentation.

Interaction checks cover required fields, mismatched confirmation without a
registration request, successful synthetic registration returning to login,
Enter-to-login, authenticated theme switching, logout, keyboard theme activation
and persistence after reload. The isolated administrator also creates and deletes
a synthetic subscription token and managed account, resets that account's
password through the masked prompt, and verifies that creation controls recover.
Runtime errors fail the run. Browser viewport
emulation does not test a physical phone keyboard, Safari or installed-app mode.

Results include `viewport-matrix.json`, `interactions.json`, selected screenshots,
`browser-context.json`, logs, and `cleanup.json`. Each browser invocation uses a
fresh module; after an error the next run reuses this goal's existing agent-owned
TaskSpace. User-controlled spaces cause a stop and are never silently reclaimed.
Successful checks close the browser TaskSpace and verify that the owned preview
has stopped. A failure returns a nonzero exit status and retains evidence.

Node-level regression tests for both theme controls, layout assertions and runner
isolation are part of `npm test`. The GitHub workflow runs type, unit, syntax and
dependency checks; it does not claim to run ego-browser. The real browser command
remains a separate local check requiring the installed browser.
