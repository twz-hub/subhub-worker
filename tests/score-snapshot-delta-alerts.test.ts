import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluateScoreSnapshotDeltaAlerts, normalizeScoreSnapshotDeltaAlertRules,
  normalizeScoreSnapshotDeltaAlertState } from '../src/score-snapshot-delta-alerts.ts';
import { PublicError } from '../src/util.ts';

const now = Date.parse('2026-12-17T12:00:00.000Z');

function rule(overrides: Record<string, unknown> = {}) {
  return { id: 'score_drop', metric: 'score-drop', windowDays: 7, threshold: 20, recoveryThreshold: 10,
    minSamples: 3, maxAgeHours: 24, maxGapHours: 72, suppressSeconds: 60, ...overrides };
}

function config(rules: unknown[] = [rule()]) {
  return { enabled: true, rules };
}

function measured(nodeId: string, observedThrough: number, successes: number, samples = 4, evidence = true) {
  return { nodeId, score: Math.round(Math.round(successes * 1000 / samples) / 10), samples,
    ...(evidence ? { successes, failures: samples - successes } : {}), coverage: 'measured',
    at: observedThrough, observedThrough, windowDays: 7 };
}

function pair(currentAt: number, baselineSuccesses: number, currentSuccesses: number, evidence = true, samples = 4,
  gapHours = 1) {
  return { version: 1, snapshots: [measured('node-a', currentAt, currentSuccesses, samples, evidence),
    measured('node-a', currentAt - gapHours * 3_600_000, baselineSuccesses, samples, evidence)] };
}

test('same-window evidence opens a drop incident once, suppresses duplicates and allows only fresh reminders', async () => {
  const initial = await evaluateScoreSnapshotDeltaAlerts(config(), pair(now - 3_600_000, 4, 3), undefined, now);
  assert.equal(initial.evaluations[0].status, 'opened');
  assert.equal(initial.evaluations[0].delta, -25);
  assert.equal(initial.notifications.length, 1);
  assert.equal(initial.notifications[0].kind, 'opened');
  assert.equal(initial.incidents[0].nodeId, 'node-a');
  assert.equal(initial.incidents[0].current, undefined);
  const repeated = await evaluateScoreSnapshotDeltaAlerts(config(), pair(now - 3_600_000, 4, 3), initial.state, now + 60_000);
  assert.equal(repeated.evaluations[0].status, 'ongoing');
  assert.equal(repeated.notifications.length, 0);
  const latest = await evaluateScoreSnapshotDeltaAlerts(config(), pair(now, 3, 2), initial.state, now + 3_600_000);
  assert.equal(latest.evaluations[0].status, 'ongoing');
  assert.equal(latest.notifications[0].kind, 'reminder');
  assert.equal(latest.notifications[0].delta, -25);
});

test('recovery threshold supplies hysteresis and emits one recovery transition', async () => {
  const opened = await evaluateScoreSnapshotDeltaAlerts(config(), pair(now - 3_600_000, 40, 30, true, 40), undefined, now);
  const pending = await evaluateScoreSnapshotDeltaAlerts(config(), pair(now, 30, 24, true, 40), opened.state, now + 3_600_000);
  assert.equal(pending.evaluations[0].status, 'recovery_pending');
  assert.equal(pending.notifications.length, 0);
  assert.equal(pending.state.incidents.length, 1);
  const recovered = await evaluateScoreSnapshotDeltaAlerts(config(), pair(now + 3_600_000, 24, 26, true, 40), pending.state,
    now + 7_200_000);
  assert.equal(recovered.evaluations[0].status, 'recovered');
  assert.equal(recovered.notifications[0].kind, 'recovered');
  assert.equal(recovered.notifications[0].code, 'SCORE_SNAPSHOT_SCORE_RECOVERED');
  assert.equal(recovered.state.incidents.length, 0);
  const repeated = await evaluateScoreSnapshotDeltaAlerts(config(), pair(now + 3_600_000, 24, 26, true, 40), recovered.state,
    now + 7_200_001);
  assert.equal(repeated.notifications.length, 0);
});

test('success-rate alerts require retained count evidence and never infer rates from legacy scores', async () => {
  const rules = config([rule({ id: 'rate_drop', metric: 'success-rate-drop', threshold: 20, recoveryThreshold: 10 })]);
  const legacy = await evaluateScoreSnapshotDeltaAlerts(rules, pair(now - 3_600_000, 4, 3, false), undefined, now);
  assert.equal(legacy.evaluations[0].status, 'unknown');
  assert.equal(legacy.evaluations[0].reason, 'legacy_evidence_unavailable');
  assert.equal(legacy.notifications.length, 0);
  const evidenced = await evaluateScoreSnapshotDeltaAlerts(rules, pair(now - 3_600_000, 4, 3), undefined, now);
  assert.equal(evidenced.evaluations[0].status, 'opened');
  assert.equal(evidenced.evaluations[0].delta, -25);
  assert.equal(evidenced.notifications[0].code, 'SCORE_SNAPSHOT_SUCCESS_RATE_DROP');
});

test('missing baselines, sparse evidence, stale snapshots and oversized gaps remain unknown', async () => {
  const twoSamples = { version: 1, snapshots: [
    { nodeId: 'node-a', score: null, samples: 2, coverage: 'insufficient', at: now - 3_600_000,
      observedThrough: now - 3_600_000, windowDays: 7 },
    { nodeId: 'node-a', score: null, samples: 2, coverage: 'insufficient', at: now - 7_200_000,
      observedThrough: now - 7_200_000, windowDays: 7 },
  ] };
  const sparse = await evaluateScoreSnapshotDeltaAlerts(config(), twoSamples, undefined, now);
  assert.equal(sparse.evaluations[0].reason, 'insufficient_samples');
  const noBaseline = await evaluateScoreSnapshotDeltaAlerts(config(), { version: 1,
    snapshots: [measured('node-a', now - 3_600_000, 1)] }, undefined, now);
  assert.equal(noBaseline.evaluations[0].reason, 'missing_baseline');
  const latestForRule = measured('node-a', now - 3_600_000, 1);
  const unrelatedBaseline = measured('node-a', now - 7_200_000, 4);
  const wrongWindow = await evaluateScoreSnapshotDeltaAlerts(config(), { version: 1,
    snapshots: [latestForRule, { ...unrelatedBaseline, windowDays: 1 }] }, undefined, now);
  assert.equal(wrongWindow.evaluations[0].reason, 'missing_baseline');
  const stale = await evaluateScoreSnapshotDeltaAlerts(config([rule({ maxAgeHours: 1 })]),
    pair(now - 2 * 3_600_000, 4, 3), undefined, now);
  assert.equal(stale.evaluations[0].reason, 'stale_snapshot');
  const wideGap = await evaluateScoreSnapshotDeltaAlerts(config([rule({ maxGapHours: 1 })]),
    pair(now - 3_600_000, 4, 3, true, 4, 2), undefined, now);
  assert.equal(wideGap.evaluations[0].reason, 'observation_gap_too_large');
});

test('rule and persisted state validators enforce closed, bounded structures', async () => {
  assert.throws(() => normalizeScoreSnapshotDeltaAlertRules({ enabled: true, rules: [rule(), rule()] }), PublicError);
  for (const invalid of [
    { ...rule(), unknown: true },
    rule({ threshold: 0 }),
    rule({ recoveryThreshold: 20 }),
    rule({ metric: 'success-rate-drop', threshold: 20.001 }),
    rule({ maxAgeHours: 721 }),
    rule({ minSamples: 2 }),
  ]) assert.throws(() => normalizeScoreSnapshotDeltaAlertRules(config([invalid])), PublicError);
  const active = await evaluateScoreSnapshotDeltaAlerts(config(), pair(now - 3_600_000, 4, 3), undefined, now);
  assert.doesNotMatch(JSON.stringify(active), /endpoint|password|server/);
  assert.throws(() => normalizeScoreSnapshotDeltaAlertState({ version: 1, incidents: [
    active.state.incidents[0], active.state.incidents[0],
  ] }, now), PublicError);
  assert.throws(() => normalizeScoreSnapshotDeltaAlertState({ version: 1, incidents: [{ ...active.state.incidents[0],
    secret: 'hidden' }] }, now), PublicError);
});
