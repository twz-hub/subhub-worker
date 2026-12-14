import assert from 'node:assert/strict';
import test from 'node:test';
import { planHealthProbeBatch, type HealthProbeCandidate } from '../src/health-probe-scheduler.ts';
import { allocateProbes, normalizeProbeFairness, probeFairnessAudit, PROBE_STARVATION_AGE_MS } from '../src/probe-fairness.ts';
import { markManualDisable } from '../src/node-health-history.ts';

const now = 1_800_000_000_000;
const candidate = (id: string, values: Partial<HealthProbeCandidate> = {}): HealthProbeCandidate => ({
  id, status: 'alive', checkedAtMs: now - 60 * 60_000, failStreak: 0, disabled: false, pinned: false, ...values,
});

test('adaptive health cadence backs off failures, isolates them from healthy probes, and admits recovery probes', () => {
  const plan = planHealthProbeBatch([
    candidate('healthy'),
    candidate('recent-failure', { status: 'dead', failStreak: 3, checkedAtMs: now - 30 * 60_000 }),
    candidate('isolated-recovery', { status: 'dead', failStreak: 5, disabled: true, autoIsolated: true, checkedAtMs: now - 7 * 60 * 60_000 }),
  ], 10, now, 3);
  assert.deepEqual(plan.ids, ['isolated-recovery', 'healthy']);
  assert.equal(plan.isolated, 0);
  assert.equal(plan.recovery, 1);
  assert.equal(plan.deferredByBudget, 0);
});

test('probe budget selects bounded fair batches and rotates tied candidates', () => {
  const candidates = Array.from({ length: 6 }, (_, index) => candidate(`node-${index}`, {
    pinned: index === 5,
  }));
  const first = planHealthProbeBatch(candidates, 10, now, 2);
  const next = planHealthProbeBatch(candidates, 10, now + 60_000, 2);
  assert.equal(first.ids[0], 'node-5');
  assert.equal(first.ids.length, 2);
  assert.equal(first.deferredByBudget, 4);
  assert.equal(next.ids[0], 'node-5');
  assert.notDeepEqual(first.ids, next.ids);
});

test('healthy nodes follow base interval while a failure backs off exponentially up to six hours', () => {
  const result = planHealthProbeBatch([
    candidate('healthy', { checkedAtMs: now - 11 * 60_000 }),
    candidate('failed', { status: 'dead', failStreak: 4, checkedAtMs: now - 2 * 60 * 60_000 }),
  ], 10, now, 10);
  assert.deepEqual(result.ids, ['healthy']);
  assert.equal(result.due, 1);
});

test('manual disable provenance overrides an automatic isolation marker', () => {
  const history = markManualDisable([{ t: '2026-12-12', ok: 0, auto_disabled: true }]);
  assert.deepEqual(history, [{ t: '2026-12-12', ok: 0, auto_disabled: true, manual_disabled: true }]);
});

test('recovery probes have a hard per-batch quota and leave capacity for live service', () => {
  const recovery = Array.from({ length: 30 }, (_, index) => candidate(`recovery-${index}`, {
    status: 'dead', disabled: true, autoIsolated: true, failStreak: 5, checkedAtMs: now - 8 * 60 * 60_000,
  }));
  const ordinary = Array.from({ length: 30 }, (_, index) => candidate(`ordinary-${index}`, { checkedAtMs: now - 20 * 60_000 }));
  const plan = planHealthProbeBatch([...recovery, ...ordinary], 10, now, 20);
  assert.equal(plan.recoverySelected, 2);
  assert.equal(plan.recoveryDeferred, 28);
  assert.equal(plan.ids.filter(id => id.startsWith('ordinary-')).length, 18);
});

test('auto-isolated nodes remain eligible for paced recovery after one positive probe', () => {
  const candidateForRecovery = candidate('recovering-alive', { disabled: true, autoIsolated: true,
    status: 'alive', failStreak: 0, checkedAtMs: now - 7 * 60 * 60_000 });
  const plan = planHealthProbeBatch([candidateForRecovery, candidate('normal', { checkedAtMs: now - 20 * 60_000 })], 10, now, 2);
  assert.equal(plan.recovery, 1);
  assert.ok(plan.ids.includes('recovering-alive'));
  assert.ok(plan.recoverySelected <= 1);
});

test('source round robin rotates quota ownership and preserves cursors across plans', () => {
  const candidates = ['a', 'b', 'c'].flatMap(source => [0, 1].map(index => candidate(`${source}-${index}`, {
    sourceId: source, checkedAtMs: now - 2 * 60 * 60_000,
  })));
  const first = planHealthProbeBatch(candidates, 10, now, 2);
  const second = planHealthProbeBatch(candidates, 10, now + 60_000, 2, first.fairness);
  const third = planHealthProbeBatch(candidates, 10, now + 120_000, 2, second.fairness);
  assert.deepEqual(first.ids.map(id => id.slice(0, 1)), ['a', 'b']);
  assert.deepEqual(second.ids.map(id => id.slice(0, 1)), ['c', 'a']);
  assert.deepEqual(third.ids.map(id => id.slice(0, 1)), ['b', 'c']);
  assert.deepEqual(third.fairness.recent.at(-1)?.quotas.map(row => row.selected), [1, 1, 0]);
});

test('lane rotation keeps pinned and recovery work visible while bounding recovery share', () => {
  const candidates = [
    candidate('ordinary', { sourceId: 'source', checkedAtMs: now - 2 * 60 * 60_000 }),
    candidate('pinned', { sourceId: 'source', pinned: true, checkedAtMs: now - 2 * 60 * 60_000 }),
    candidate('recovery', { sourceId: 'source', disabled: true, autoIsolated: true, status: 'dead', failStreak: 5,
      checkedAtMs: now - 8 * 60 * 60_000 }),
    candidate('isolated', { sourceId: 'source', status: 'dead', failStreak: 4, checkedAtMs: now - 8 * 60 * 60_000 }),
  ];
  const plan = planHealthProbeBatch(candidates, 10, now, 3);
  assert.equal(plan.recoverySelected, 1);
  assert.deepEqual(new Set(plan.ids), new Set(['pinned', 'recovery', 'ordinary']));
  assert.equal(plan.fairness.recent.at(-1)?.picks.some(pick => pick.lane === 'pinned'), true);
  assert.equal(plan.fairness.recent.at(-1)?.picks.some(pick => pick.lane === 'recovery'), true);
});

test('probe fairness audit reports proportional service and a bounded Jain index', () => {
  const due = ['source-a', 'source-b'].flatMap(source => [0, 1].map(index => candidate(`${source}-${index}`, {
    sourceId: source, checkedAtMs: now - 60 * 60_000,
  })));
  const plan = planHealthProbeBatch(due, 10, now, 2);
  const report = probeFairnessAudit(plan.fairness, now);
  assert.equal(report.metrics.activeSources, 2);
  assert.equal(report.metrics.servicedSources, 2);
  assert.equal(report.metrics.deferredSources, 2);
  assert.equal(report.metrics.fairnessIndex, 1);
  assert.deepEqual(report.sources.map(row => [row.sourceId, row.selected, row.dueShare, row.serviceRate]), [
    ['source-a', 1, 0.5, 0.5], ['source-b', 1, 0.5, 0.5],
  ]);
  assert.deepEqual(report.alerts, []);
});

test('persistent probe ledger alerts on repeated or age-based source starvation', () => {
  const due = ['source-a', 'source-b'].map(source => candidate(`${source}-node`, {
    sourceId: source, checkedAtMs: now - 60 * 60_000,
  }));
  let fairness = normalizeProbeFairness(undefined);
  for (let round = 0; round < 3; round++) fairness = allocateProbes(due, 0, now + round * 60_000, fairness).fairness;
  const repeated = probeFairnessAudit(fairness, now + 3 * 60_000);
  assert.equal(repeated.metrics.maxConsecutiveDeferredRounds, 3);
  assert.equal(repeated.alerts.length, 2);
  assert.ok(repeated.alerts.every(alert => alert.reason === 'deferred_round_limit'));
  const aged = probeFairnessAudit(fairness, now + PROBE_STARVATION_AGE_MS);
  assert.ok(aged.alerts.every(alert => alert.waitMs >= PROBE_STARVATION_AGE_MS));
  const restarted = normalizeProbeFairness(JSON.parse(JSON.stringify(fairness)));
  assert.deepEqual(probeFairnessAudit(restarted, now + PROBE_STARVATION_AGE_MS).alerts, aged.alerts);

  const served = allocateProbes(due, 2, now + 4 * 60_000, fairness).fairness;
  const cleared = probeFairnessAudit(served, now + 4 * 60_000);
  assert.deepEqual(cleared.alerts, []);
  const noDue = allocateProbes([], 2, now + 5 * 60_000, served).fairness;
  assert.deepEqual(noDue.sourceLedger, []);
});

test('fairness audit retains all sources in a 250-source round-robin sample', () => {
  const due = Array.from({ length: 250 }, (_, index) => candidate(`node-${index}`, {
    sourceId: `source-${String(index).padStart(3, '0')}`, checkedAtMs: now - 60 * 60_000,
  }));
  const plan = planHealthProbeBatch(due, 10, now, due.length);
  const restored = normalizeProbeFairness(JSON.parse(JSON.stringify(plan.fairness)));
  const report = probeFairnessAudit(restored, now);
  assert.equal(report.metrics.activeSources, 250);
  assert.equal(report.metrics.complete, true);
  assert.equal(restored.recent[0].quotas.length, 32);
  const legacy = probeFairnessAudit({ recent: restored.recent }, now);
  assert.equal(legacy.metrics.complete, false);
  assert.equal(legacy.metrics.fairnessIndex, null);
  assert.equal(report.metrics.servicedSources, 250);
  assert.equal(report.metrics.fairnessIndex, 1);
  assert.equal(report.sources.length, 250);
  assert.ok(Math.abs(report.sources.reduce((total, row) => total + (row.dueShare ?? 0), 0) - 1) < 1e-9);
  assert.deepEqual(report.alerts, []);
});

test('24-hour wait triggers independently of the round limit and clears on the next allocation', () => {
  const due = ['alpha', 'beta'].map(sourceId => candidate(sourceId, { sourceId }));
  const initial = allocateProbes(due, 1, now).fairness;
  const deadline = now + PROBE_STARVATION_AGE_MS;
  assert.deepEqual(probeFairnessAudit(initial, deadline - 1).alerts, []);
  assert.deepEqual(probeFairnessAudit(initial, deadline).alerts, [{ code: 'PROBE_SOURCE_STARVATION', sourceId: 'beta',
    reason: 'wait_age_limit', consecutiveDeferredRounds: 1, waitMs: PROBE_STARVATION_AGE_MS, due: 1 }]);
  const resumed = allocateProbes(due, 1, deadline, initial);
  assert.equal(resumed.selected[0].sourceId, 'beta');
  assert.deepEqual(probeFairnessAudit(resumed.fairness, deadline).alerts, []);
});

test('fair probing rotates a 250-source backlog and flags deferred sources across real rounds', () => {
  const due = Array.from({ length: 250 }, (_, index) => candidate(`queued-${index}`, {
    sourceId: `source-${String(index).padStart(3, '0')}`, checkedAtMs: now - 60 * 60_000,
  }));
  let fairness = normalizeProbeFairness(undefined);
  for (let round = 0; round < 3; round++) fairness = allocateProbes(due, 10, now + round * 60_000, fairness).fairness;
  const report = probeFairnessAudit(JSON.parse(JSON.stringify(fairness)), now + 3 * 60_000);
  assert.equal(report.metrics.activeSources, 250);
  assert.equal(report.metrics.servicedSources, 10);
  assert.equal(report.metrics.deferredSources, 240);
  assert.equal(report.alerts.length, 220);
  assert.ok(report.alerts.every(alert => alert.reason === 'deferred_round_limit'));
  assert.equal(report.sources.slice(0, 10).every(row => row.selected === 1), true);
});

test('probe fairness state migrates legacy records and rejects malformed persisted counters', () => {
  const legacy = normalizeProbeFairness({ lastSource: 'source-a', cursors: { 'source-a': 1 }, recent: [] });
  assert.deepEqual(legacy.sourceLedger, []);
  const repaired = normalizeProbeFairness({ sourceLedger: [
    { sourceId: 'source-a', firstDeferredAt: 20, lastSelectedAt: null, consecutiveDeferredRounds: 2,
      serviceRounds: 0, due: 1, selected: 0, deferredNodes: 2 },
    { sourceId: 'source-b', firstDeferredAt: null, lastSelectedAt: null, consecutiveDeferredRounds: 2_000_000,
      serviceRounds: 0, due: 1, selected: 0, deferredNodes: 1 },
  ] });
  assert.equal(repaired.sourceLedger.length, 1);
  assert.equal(repaired.sourceLedger[0].weight, 1);
  assert.equal(probeFairnessAudit(repaired, 30).alerts.length, 0);
});

test('a starved source wins a scarce slot ahead of a newcomer and spends its boost on surplus slots only', () => {
  const backlog = (sourceId: string) => Array.from({ length: 8 }, (_, index) => candidate(`${sourceId}-${index}`, { sourceId }));
  const waiting = backlog('zulu'), due = [...backlog('alpha'), ...waiting];
  let fairness = normalizeProbeFairness(undefined);
  for (let round = 0; round < 5; round++) {
    fairness = allocateProbes(waiting, 0, now + round, fairness).fairness;
    assert.equal(fairness.sourceLedger[0].weight, Math.min(round + 1, 4));
  }
  const prior = normalizeProbeFairness(structuredClone(fairness));
  assert.equal(allocateProbes(due, 1, now + 10, prior).selected[0].sourceId, 'zulu');
  const boosted = allocateProbes(due, 5, now + 10, prior);
  assert.deepEqual(boosted.selected.map(row => row.sourceId), ['zulu', 'alpha', 'zulu', 'zulu', 'zulu']);
  assert.deepEqual(boosted.fairness.recent.at(-1)?.quotas.map(row => [row.weight, row.selected]), [[4, 4], [1, 1]]);
  const reset = allocateProbes(due, 6, now + 20, boosted.fairness);
  assert.deepEqual(reset.fairness.sourceLedger.map(row => [row.weight, row.selected]), [[1, 3], [1, 3]]);
});

test('elapsed wait increases probe weight after restart while recovery and overall budgets stay hard', () => {
  const recovery = Array.from({ length: 16 }, (_, index) => candidate(`return-${index}`, {
    sourceId: 'recovery', disabled: true, autoIsolated: true, checkedAtMs: 0,
  }));
  const ordinary = Array.from({ length: 30 }, (_, index) => candidate(`live-${index}`, { sourceId: 'live' }));
  const saved = allocateProbes(recovery, 0, now).fairness;
  saved.sourceLedger[0].weight = 999;
  assert.equal(normalizeProbeFairness(saved).sourceLedger[0].weight, 1);
  const midway = allocateProbes(recovery, 0, now + 16 * 3600_000, saved);
  assert.equal(midway.fairness.sourceLedger[0].weight, 3);
  const restored = JSON.parse(JSON.stringify(saved));
  const result = planHealthProbeBatch([...ordinary, ...recovery], 10, now + PROBE_STARVATION_AGE_MS, 20, restored);
  assert.equal(result.fairness.sourceLedger[0].weight, 4);
  assert.equal(result.recoverySelected, 2);
  assert.equal(result.recoveryDeferred, 14);
  assert.equal(new Set(result.ids).size, 20);
  assert.equal(allocateProbes(recovery, 20, now + PROBE_STARVATION_AGE_MS, restored).selected.length, 2);
});

test('saturated weights still rotate through a full backlog when new sources keep arriving', () => {
  const due = Array.from({ length: 200 }, (_, index) => candidate(`queued-${index}`, { sourceId: `old-${index}` }));
  const served = new Set<string>();
  let fairness = allocateProbes(due, 0, now).fairness;
  for (let round = 1; round <= 20; round++) {
    due.push(candidate(`arrival-${round}`, { sourceId: `new-${round}` }));
    const result = allocateProbes(due, 10, now + round * 60_000, fairness);
    for (const row of result.selected) served.add(row.id);
    fairness = result.fairness;
  }
  assert.equal(served.size, 200);
  assert.ok([...served].every(id => id.startsWith('queued-')));
});
