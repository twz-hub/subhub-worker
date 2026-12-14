import assert from 'node:assert/strict';
import test from 'node:test';
import { planHealthProbeBatch, type HealthProbeCandidate } from '../src/health-probe-scheduler.ts';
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
