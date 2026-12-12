# Health budget projection (phase three)

`healthBudgetReport(nodeCount, intervalMinutes, batchSize)` is a pure, bounded
projection for operator dashboards and tests. It does not reserve quota, run a
probe, change scheduler frequency, or write D1. Inputs are clamped to the
5,000-node inventory and a three-node batch (the production cap).

`GET /api/health/budget` is administrator-only, takes no query parameters, reads
the inventory count and existing settings, and returns `policy` plus `projection`.
It uses the scheduler's effective interval, while keeping actual metered usage
and reservations authoritative. This is a model, not a new reduction claim.

The estimate uses the existing conservative accounting constants: eight node
rows plus eight batch overhead rows per batch, multiplied by complete batches
plus queue insertion allowance (three rows per node and sixteen overhead rows),
and the ceiling of rounds in 24 hours. Disabled interval zero produces zero
automatic daily writes; intervals longer than one day still budget one round
on a day it runs. It intentionally overestimates partial
batches and does not claim to model Cloudflare's account-wide billing. The
existing runtime guard and health queue reservation remain authoritative.

Measurements from the real SQLite suite remain the actionable optimization:
static UDP-only/restricted-port classifications avoid repeated node updates,
and completed batches release their lease in the progress update. The phase
three report makes the remaining headroom explicit instead of increasing probe
frequency; no remote HTTP or UDP probing is enabled by this helper.
