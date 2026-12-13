# Pool quota fairness simulator

An administrator can submit a bounded dry-run request with `capacity` and one
to 100 `subscriptions`. Each subscription has a unique short `id`, a requested
`demand`, and an optional positive integer `weight` (default 1). Capacity and
demand are node counts from zero through 5,000. Unknown fields, duplicate IDs,
and oversized input are rejected with a fixed error.

The simulator returns three independent allocation strategies:

- `equal_share` gives active subscriptions equal shares, redistributing
  capacity after a subscription reaches its demand.
- `weighted_share` distributes by configured weights and redistributes capped
  shares.
- `proportional_demand` distributes in proportion to each remaining demand.

Allocations are integers. Largest fractional remainders receive indivisible
nodes first, with ASCII subscription ID as a stable tie break. Results refer
to input positions through `index` and do not echo supplied IDs. For each
strategy, `unmet` is the remaining demand, `unused` is capacity not assigned,
and `starvedSubscriptions` counts positive-demand subscriptions assigned no
nodes. `fulfillmentJainIndex` is Jain's fairness index over allocated/demand
ratios for positive-demand subscriptions, rounded to six decimals; it is null
when all demands are zero.

The response has `dryRun: true` and `schedulerChanged: false`. The simulator
does not read or change the node pool, persist quotas, schedule checks, or
perform network requests. It compares hypothetical allocations only.

The administrator settings API also accepts `pool_fairness_policy` with a
strictly validated `strategy` (`equal_share`, `weighted_share`, or
`proportional_demand`) and optional per-subscription `weights` from 1 through
100. Missing or invalid stored policy falls back to `equal_share`; malformed
updates are rejected. The real scheduled subscription selector applies this
policy among due and budget-affordable sources. It tracks bounded per-source
selection counts in the persisted scheduler state, chooses the lowest
selection-count/weight (or demand) ratio, and breaks ties by source ID. Thus
the setting affects contention while all existing due-time and write-budget
guards remain in force. The standalone simulator remains a dry-run comparison
and does not configure the scheduler.
