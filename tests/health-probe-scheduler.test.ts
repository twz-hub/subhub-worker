import assert from 'node:assert/strict';
import test from 'node:test';
import { planHealthProbeBatch, type HealthProbeCandidate } from '../src/health-probe-scheduler.ts';
import { allocateProbes, authorizeProbeRecovery, normalizeProbeFairness, probeFairnessAudit, PROBE_STARVATION_AGE_MS,
  PROBE_WEIGHT_ROLLBACK_COOLDOWN_MS, PROBE_WEIGHT_SHADOW_RECOVERY_ROUNDS } from '../src/probe-fairness.ts';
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

test('future persisted check times are due immediately instead of suppressing probes', () => {
  const plan = planHealthProbeBatch([candidate('future', { checkedAtMs: now + 60 * 60_000 })], 10, now, 1);
  assert.deepEqual(plan.ids, ['future']);
  assert.equal(plan.due, 1);
  assert.equal(plan.nextDueAt, now);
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

test('future persisted fairness timestamps are discarded at the operational clock', () => {
  const due = ['alpha', 'beta'].map(source => candidate(source, { sourceId: source }));
  const initial = allocateProbes(due, 1, now).fairness;
  const corrupted = structuredClone(initial);
  corrupted.recent[0].at = now + 1;
  for (const row of corrupted.sourceLedger) {
    if (row.firstDeferredAt !== null) row.firstDeferredAt = now + 1;
    if (row.lastSelectedAt !== null) row.lastSelectedAt = now + 1;
  }
  const report = probeFairnessAudit(corrupted, now);
  assert.equal(report.metrics.decisionsRetained, 0);
  assert.equal(report.waiting.length, 0);
  const next = allocateProbes(due, 1, now, corrupted).fairness;
  assert.equal(next.recent.length, 1);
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
  let state = boosted.fairness;
  for (const [index, expected] of [3, 2, 1].entries()) {
    state = allocateProbes(due, 6, now + 20 + index, JSON.parse(JSON.stringify(state))).fairness;
    const recovering = state.sourceLedger.find(row => row.sourceId === 'zulu')!;
    assert.equal(recovering.targetWeight, 1);
    assert.equal(recovering.weight, expected);
    assert.equal(recovering.selected, expected === 1 ? 3 : 4);
  }
  const expired = allocateProbes(due, 6, now + 10 + PROBE_STARVATION_AGE_MS, boosted.fairness);
  assert.deepEqual(expired.fairness.sourceLedger.map(row => [row.weight, row.selected]), [[1, 3], [1, 3]]);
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

test('one-slot turns hold weights steady during alternating service, then settle after sustained service', () => {
  const due = ['alpha', 'beta'].flatMap(sourceId => [0, 1, 2, 3].map(index => candidate(`${sourceId}-${index}`, { sourceId })));
  let fairness = normalizeProbeFairness(undefined);
  for (let round = 0; round < 24; round++) {
    const result = allocateProbes(due, 1, now + round, fairness);
    assert.equal(result.selected[0].sourceId, round % 2 === 0 ? 'alpha' : 'beta');
    fairness = normalizeProbeFairness(structuredClone(result.fairness));
    if (round >= 2) assert.deepEqual(fairness.sourceLedger.map(source => source.weight), [2, 2]);
  }
  assert.deepEqual(probeFairnessAudit(fairness, now + 24).weightStability, {
    sourceTransitions: 8, targetMovement: 8, appliedMovement: 0, waitingTransitions: 4, waitingServed: 4, waitingServiceRate: 1,
  });
  for (let round = 0; round < 3; round++) fairness = allocateProbes(due, 6, now + 24 + round, fairness).fairness;
  assert.deepEqual(fairness.sourceLedger.map(row => [row.targetWeight, row.weight, row.selected]), [[1, 1, 3], [1, 1, 3]]);
});

test('a decaying surplus weight never takes first service from a waiting source or defeats recovery limits', () => {
  const recovering = Array.from({ length: 10 }, (_, index) => candidate(`recover-${index}`, {
    sourceId: 'stale', disabled: true, autoIsolated: true, checkedAtMs: 0,
  }));
  const live = Array.from({ length: 30 }, (_, index) => candidate(`live-${index}`, { sourceId: 'active' }));
  const initial = allocateProbes(recovering, 0, now);
  const deadline = now + PROBE_STARVATION_AGE_MS;
  const boosted = allocateProbes([...recovering, ...live], 1, deadline, initial.fairness);
  assert.equal(boosted.recoverySelected, 1);
  const scarce = allocateProbes([...recovering, ...live], 1, deadline + 1, boosted.fairness);
  assert.equal(scarce.selected[0].sourceId, 'active');
  assert.deepEqual(scarce.fairness.sourceLedger.map(row => [row.targetWeight, row.weight]), [[2, 2], [1, 3]]);
  const abundant = allocateProbes([...recovering, ...live], 20, deadline + 1, boosted.fairness);
  assert.equal(abundant.recoverySelected, 2);
  assert.equal(abundant.selected.length, 20);
});

test('stability uses all 256 sources over four rounds regardless of sample size, preserving fair rotation and storage limits', () => {
  const due = Array.from({ length: 256 }, (_, index) => candidate(String(index).padStart(128, 'n'), {
    sourceId: String(index).padStart(128, 's'),
  }));
  let fairness = normalizeProbeFairness(undefined);
  for (let round = 0; round < 64; round++) {
    fairness = allocateProbes(due, 16, now + round * 60_000, fairness).fairness;
  }
  const { sourceLedger, ...history } = fairness;
  assert.ok(sourceLedger.every(source => source.serviceRounds === 4));
  assert.ok(Buffer.byteLength(JSON.stringify(sourceLedger)) < 128 * 1024);
  assert.ok(Buffer.byteLength(JSON.stringify(history)) < 128 * 1024);
  const report = probeFairnessAudit(JSON.parse(JSON.stringify(fairness)), now + 64 * 60_000);
  assert.equal(report.weightStability.sourceTransitions, 4 * 256);
  assert.equal(report.weightStability.waitingTransitions, 4 * 240);
  assert.equal(report.weightStability.waitingServed, 4 * 16);
  assert.equal(report.weightStability.waitingServiceRate, 0.0667);
  assert.ok(report.weightStability.appliedMovement < report.weightStability.targetMovement);
  assert.equal(report.weightRollback.nextWeighting, 'adaptive_starvation');
  assert.deepEqual(report.weightRollback.latest, { weighting: 'adaptive_starvation', appliedFairnessIndex: 0.0625,
    equalFairnessIndex: 0.0625, regressionRounds: 0, rollbackRoundsRemaining: 0,
    adaptiveShadowFairnessIndex: null, rollbackCooldownUntil: 0, shadowRecoveryRounds: 0 });
});

test('old weights remain valid while malformed evaluations cannot fabricate improved service', () => {
  const due = [candidate('waiting', { sourceId: 'alpha' })];
  const first = allocateProbes(due, 0, now);
  const second = allocateProbes(due, 0, now + 1, first.fairness);
  const legacy = JSON.parse(JSON.stringify(second.fairness));
  delete legacy.sourceLedger[0].targetWeight;
  delete legacy.recent[0].evaluation;
  legacy.recent[1].quotas[0].targetWeight = 100;
  legacy.recent[1].evaluation.waitingServed = 100;
  const corrected = normalizeProbeFairness(legacy);
  assert.equal(corrected.sourceLedger[0].targetWeight, 2);
  assert.equal(corrected.recent[1].quotas[0].targetWeight, 2);
  assert.equal(probeFairnessAudit(corrected).weightStability.waitingServiceRate, null);
  assert.equal(allocateProbes(due, 1, now + 2, corrected).fairness.sourceLedger[0].weight, 3);
});

test('probe fairness drops impossible persisted decision budgets', () => {
  const base = allocateProbes([candidate('node')], 1, now).fairness;
  const forged = structuredClone(base);
  forged.recent[0].selected = forged.recent[0].budget + 1;
  assert.equal(normalizeProbeFairness(forged, now).recent.length, 0);
  const forgedRecovery = structuredClone(base);
  forgedRecovery.recent[0].recoveryLimit = forgedRecovery.recent[0].budget + 1;
  assert.equal(normalizeProbeFairness(forgedRecovery, now).recent.length, 0);
});

function unbalancedProbeRounds() {
  const backlog = (sourceId: string) => Array.from({ length: 8 }, (_, index) => candidate(`${sourceId}-${index}`, { sourceId }));
  const waiting = backlog('zulu');
  const due = [...backlog('alpha'), ...waiting];
  const deferred = allocateProbes(waiting, 0, now);
  const deadline = now + PROBE_STARVATION_AGE_MS;
  const first = allocateProbes(due, 5, deadline, deferred.fairness);
  const second = allocateProbes(due, 5, deadline + 1, JSON.parse(JSON.stringify(first.fairness)));
  return { first, second, due, deadline };
}

test('two losses roll back probe picks across restarts until both the minimum rounds and cooldown expire', () => {
  const { first, second, due, deadline } = unbalancedProbeRounds();
  const firstReport = probeFairnessAudit(first.fairness, deadline);
  assert.equal(firstReport.weightRollback.nextWeighting, 'adaptive_starvation');
  assert.deepEqual(firstReport.weightRollback.latest, { weighting: 'adaptive_starvation',
    appliedFairnessIndex: 0.7353, equalFairnessIndex: 0.9615, regressionRounds: 1, rollbackRoundsRemaining: 0,
    adaptiveShadowFairnessIndex: null, rollbackCooldownUntil: 0, shadowRecoveryRounds: 0 });
  const triggered = probeFairnessAudit(second.fairness, deadline + 1);
  assert.equal(triggered.weightRollback.nextWeighting, 'equal_surplus');
  assert.equal(triggered.weightRollback.latest?.regressionRounds, 2);
  assert.equal(triggered.weightRollback.latest?.rollbackRoundsRemaining, 3);
  const cooldownUntil = deadline + 1 + PROBE_WEIGHT_ROLLBACK_COOLDOWN_MS;
  assert.equal(triggered.weightRollback.latest?.rollbackCooldownUntil, cooldownUntil);
  assert.equal(triggered.weightRollback.cooldownMs, 30 * 60_000);
  assert.equal(triggered.weightRollback.requiredShadowRounds, 2);
  assert.equal(second.selected.filter(node => node.sourceId === 'zulu').length, 4);

  const control = structuredClone(second.fairness);
  delete control.recent.at(-1)!.weightEffect;
  const adaptive = allocateProbes(due, 6, deadline + 2, control);
  assert.equal(adaptive.selected.filter(node => node.sourceId === 'zulu').length, 4);
  let fairness = second.fairness;
  for (let round = 0; round < 3; round++) {
    const result = allocateProbes(due, 6, deadline + 2 + round, JSON.parse(JSON.stringify(fairness)));
    const report = probeFairnessAudit(result.fairness, deadline + 2 + round);
    assert.equal(result.selected.filter(node => node.sourceId === 'zulu').length, 3);
    assert.equal(report.weighting, 'equal_surplus');
    assert.equal(report.metrics.fairnessIndex, 1);
    assert.equal(report.weightRollback.latest?.rollbackRoundsRemaining, 2 - round);
    assert.equal(report.weightRollback.latest?.rollbackCooldownUntil, cooldownUntil);
    assert.equal(report.weightRollback.latest?.adaptiveShadowFairnessIndex, round === 0 ? 0.9 : 1);
    assert.equal(report.weightRollback.latest?.shadowRecoveryRounds, Math.min(round + 1, PROBE_WEIGHT_SHADOW_RECOVERY_ROUNDS));
    assert.equal(report.weightRollback.nextWeighting, 'equal_surplus');
    if (round < 2) assert.equal(probeFairnessAudit(result.fairness, cooldownUntil).weightRollback.nextWeighting, 'equal_surplus');
    fairness = result.fairness;
  }
  const held = allocateProbes(due, 6, cooldownUntil - 1, fairness);
  assert.equal(held.fairness.recent.at(-1)?.weightEffect?.weighting, 'equal_surplus');
  assert.equal(probeFairnessAudit(held.fairness, cooldownUntil).weightRollback.nextWeighting, 'adaptive_starvation');
  const resumed = allocateProbes(due, 6, cooldownUntil, JSON.parse(JSON.stringify(held.fairness)));
  const effect = resumed.fairness.recent.at(-1)?.weightEffect;
  assert.equal(effect?.weighting, 'adaptive_starvation');
  assert.equal(effect?.rollbackCooldownUntil, 0);
  assert.equal(effect?.shadowRecoveryRounds, 0);
  assert.equal(effect?.adaptiveShadowFairnessIndex, null);
});

test('emergency approval waives only the remaining cooldown and cannot be replayed across a fresh regression', () => {
  const { second, due, deadline } = unbalancedProbeRounds();
  const cooldownUntil = deadline + 1 + PROBE_WEIGHT_ROLLBACK_COOLDOWN_MS;
  let fairness = second.fairness;
  for (let round = 0; round < 4; round++) {
    const at = deadline + 2 + round;
    fairness = allocateProbes(due, 6, at, fairness).fairness;
    const audit = probeFairnessAudit(fairness, at).weightRollback;
    assert.equal(audit.decisionAt, at);
    assert.equal(audit.emergencyEligible, round >= 2);
    if (round < 2) assert.equal(authorizeProbeRecovery(fairness, at, cooldownUntil, at), null);
  }
  const waiting = due.filter(node => node.sourceId === 'zulu');
  for (let round = 0; round < 3; round++) fairness = allocateProbes(waiting, 0, deadline + 6 + round, fairness).fairness;
  const at = deadline + 8;
  assert.equal(authorizeProbeRecovery(fairness, at - 1, cooldownUntil, at), null);
  assert.equal(authorizeProbeRecovery(fairness, at, cooldownUntil - 1, at), null);
  assert.equal(authorizeProbeRecovery(fairness, at, cooldownUntil, at - 1), null);
  assert.equal(authorizeProbeRecovery(fairness, at, cooldownUntil, cooldownUntil), null);
  const approved = authorizeProbeRecovery(fairness, at, cooldownUntil, at + 1);
  assert.ok(approved);
  assert.equal(authorizeProbeRecovery(approved, at, cooldownUntil, at + 2), null);
  const restarted = normalizeProbeFairness(JSON.parse(JSON.stringify(approved)));
  const audit = probeFairnessAudit(restarted, at + 2).weightRollback;
  assert.equal(audit.emergencyEligible, false);
  assert.equal(audit.latest?.emergencyApprovedAt, at + 1);
  assert.equal(audit.latest?.rollbackCooldownUntil, cooldownUntil);
  assert.equal(audit.nextWeighting, 'adaptive_starvation');
  assert.equal(probeFairnessAudit(restarted, at).weightRollback.nextWeighting, 'equal_surplus');
  const control = allocateProbes(due, 5, at + 2, fairness);
  const resumed = allocateProbes(due, 5, at + 2, restarted);
  assert.equal(control.selected.filter(node => node.sourceId === 'zulu').length, 3);
  assert.equal(resumed.selected.filter(node => node.sourceId === 'zulu').length, 4);
  const retriggered = allocateProbes(due, 5, at + 3, resumed.fairness);
  const rollback = probeFairnessAudit(retriggered.fairness, at + 3).weightRollback;
  assert.equal(rollback.latest?.rollbackCooldownUntil, at + 3 + PROBE_WEIGHT_ROLLBACK_COOLDOWN_MS);
  assert.equal(rollback.latest?.emergencyApprovedAt, undefined);
  assert.equal(rollback.nextWeighting, 'equal_surplus');
});

test('emergency approval rejects missing shadow evidence and invalid persisted approval times', () => {
  const { first, second, due, deadline } = unbalancedProbeRounds();
  assert.equal(authorizeProbeRecovery(null, 0, 0, deadline), null);
  assert.equal(authorizeProbeRecovery(first.fairness, deadline, 0, deadline), null);
  const cooldownUntil = deadline + 1 + PROBE_WEIGHT_ROLLBACK_COOLDOWN_MS;
  let fairness = second.fairness;
  for (let round = 0; round < 3; round++) fairness = allocateProbes(due, 6, deadline + 2 + round, fairness).fairness;
  const at = deadline + 4;
  for (const corruption of [{ emergencyApprovedAt: at - 1 }, { emergencyApprovedAt: cooldownUntil },
    { emergencyApprovedAt: 'approved' }, { emergencyApprovedAt: at, shadowRecoveryRounds: 1 },
    { emergencyApprovedAt: at, adaptiveShadowFairnessIndex: 0.5 }, { emergencyApprovedAt: at, rollbackRoundsRemaining: 1 }]) {
    const stale = structuredClone(fairness);
    Object.assign(stale.recent.at(-1)!.weightEffect!, corruption);
    const audit = probeFairnessAudit(stale, at + 1).weightRollback;
    assert.equal(audit.latest?.emergencyApprovedAt, undefined);
    assert.equal(audit.nextWeighting, 'equal_surplus');
    if (corruption.emergencyApprovedAt === at) assert.equal(authorizeProbeRecovery(stale, at, cooldownUntil, at + 1), null);
  }
});

test('regressing shadow allocations block re-enabling after cooldown until two nonempty healthy comparisons', () => {
  const { second, due, deadline } = unbalancedProbeRounds();
  const cooldownUntil = deadline + 1 + PROBE_WEIGHT_ROLLBACK_COOLDOWN_MS;
  let fairness = second.fairness;
  const step = (nodes: HealthProbeCandidate[], budget: number, time: number) => {
    const result = allocateProbes(nodes, budget, time, JSON.parse(JSON.stringify(fairness)));
    fairness = result.fairness;
    return probeFairnessAudit(fairness, time).weightRollback;
  };
  assert.equal(step(due, 6, deadline + 2).latest?.shadowRecoveryRounds, 1);
  assert.equal(step(due, 6, deadline + 3).latest?.shadowRecoveryRounds, 2);
  const waiting = due.filter(node => node.sourceId === 'zulu');
  for (let round = 0; round < 3; round++) {
    const idle = step(waiting, 0, deadline + 4 + round);
    assert.equal(idle.latest?.rollbackRoundsRemaining, 1);
    assert.equal(idle.latest?.shadowRecoveryRounds, 2);
    assert.equal(idle.latest?.adaptiveShadowFairnessIndex, null);
  }
  const bad = step(due, 5, cooldownUntil);
  assert.equal(bad.latest?.rollbackRoundsRemaining, 0);
  assert.equal(bad.latest?.appliedFairnessIndex, 0.9615);
  assert.equal(bad.latest?.adaptiveShadowFairnessIndex, 0.7353);
  assert.equal(bad.latest?.shadowRecoveryRounds, 0);
  assert.equal(bad.nextWeighting, 'equal_surplus');
  assert.equal(step(due, 6, cooldownUntil + 1).latest?.shadowRecoveryRounds, 1);
  assert.equal(step([], 6, cooldownUntil + 2).nextWeighting, 'equal_surplus');
  const eligible = step(due, 6, cooldownUntil + 3);
  assert.equal(eligible.latest?.shadowRecoveryRounds, 2);
  assert.equal(eligible.nextWeighting, 'adaptive_starvation');
  assert.equal(step(due, 6, cooldownUntil + 4).latest?.weighting, 'adaptive_starvation');
});

test('legacy rollback history and invalid shadow evidence cannot claim recovery', () => {
  const { second, due, deadline } = unbalancedProbeRounds();
  let fairness = second.fairness;
  for (let round = 0; round < 3; round++) fairness = allocateProbes(due, 6, deadline + 2 + round, fairness).fairness;
  const legacy = JSON.parse(JSON.stringify(fairness));
  const saved = legacy.recent.at(-1).weightEffect;
  delete saved.rollbackCooldownUntil;
  delete saved.shadowRecoveryRounds;
  delete saved.adaptiveShadowFairnessIndex;
  const migrated = probeFairnessAudit(legacy, deadline + 5).weightRollback;
  assert.equal(migrated.latest?.rollbackCooldownUntil, deadline + 4 + PROBE_WEIGHT_ROLLBACK_COOLDOWN_MS);
  assert.equal(migrated.latest?.shadowRecoveryRounds, 0);
  assert.equal(migrated.nextWeighting, 'equal_surplus');
  for (const corruption of [{ shadowRecoveryRounds: 200 }, { shadowRecoveryRounds: undefined }, { rollbackCooldownUntil: -1 },
    { rollbackCooldownUntil: 0 }, { adaptiveShadowFairnessIndex: 0.5 }, { adaptiveShadowFairnessIndex: -1 }]) {
    const stale = structuredClone(fairness);
    Object.assign(stale.recent.at(-1)!.weightEffect!, corruption);
    const audit = probeFairnessAudit(stale, deadline + 10 + PROBE_WEIGHT_ROLLBACK_COOLDOWN_MS).weightRollback;
    assert.equal(audit.latest?.shadowRecoveryRounds, 0);
    assert.equal(audit.nextWeighting, 'equal_surplus');
  }
});

test('a loss of exactly 0.10 clears the regression streak and corrupted persisted evidence cannot trigger fallback', () => {
  const { first, second, due, deadline } = unbalancedProbeRounds();
  const boundary = allocateProbes(due, 6, deadline + 1, first.fairness);
  assert.deepEqual(probeFairnessAudit(boundary.fairness, deadline + 1).weightRollback.latest, { weighting: 'adaptive_starvation',
    appliedFairnessIndex: 0.9, equalFairnessIndex: 1, regressionRounds: 0, rollbackRoundsRemaining: 0,
    adaptiveShadowFairnessIndex: null, rollbackCooldownUntil: 0, shadowRecoveryRounds: 0 });
  for (const corruption of [{ regressionRounds: 3 }, { equalFairnessIndex: 0.5 }, { appliedFairnessIndex: -1 },
    { rollbackRoundsRemaining: 100 }, { weighting: 'forged' }]) {
    const stale = structuredClone(second.fairness);
    Object.assign(stale.recent.at(-1)!.weightEffect!, corruption);
    assert.equal(probeFairnessAudit(stale).weightRollback.latest, null);
    assert.equal(allocateProbes(due, 6, deadline + 2, stale).fairness.recent.at(-1)?.weightEffect?.weighting, 'adaptive_starvation');
  }
});

test('rollback preserves the first opportunity for waiting sources, hard recovery quota and cooldown during idle rounds', () => {
  const { second, deadline } = unbalancedProbeRounds();
  const recovery = Array.from({ length: 20 }, (_, index) => candidate(`disabled-${index}`, {
    sourceId: 'zulu', disabled: true, autoIsolated: true, checkedAtMs: 0,
  }));
  const live = Array.from({ length: 30 }, (_, index) => candidate(`live-${index}`, { sourceId: 'alpha' }));
  let fairness = second.fairness;
  for (let round = 0; round < 6; round++) fairness = allocateProbes(recovery, 0, deadline + 2 + round, fairness).fairness;
  assert.equal(probeFairnessAudit(fairness, deadline + 8).weightRollback.latest?.rollbackRoundsRemaining, 3);
  const result = allocateProbes([...live, ...recovery], 20, deadline + 8, fairness);
  assert.equal(result.selected[0].sourceId, 'zulu');
  assert.deepEqual(result.fairness.sourceLedger.map(row => [row.targetWeight, row.weight]), [[4, 1], [1, 1]]);
  assert.equal(result.recoverySelected, 2);
  assert.equal(result.selected.length, 20);
  assert.equal(result.fairness.recent.at(-1)?.weightEffect?.rollbackRoundsRemaining, 2);
});
