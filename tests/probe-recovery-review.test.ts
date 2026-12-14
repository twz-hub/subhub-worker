import assert from 'node:assert/strict';
import test from 'node:test';
import { AUDIT_RETENTION_MS } from '../src/audit-log';
import { allocateProbes, authorizeProbeRecovery, PROBE_STARVATION_AGE_MS } from '../src/probe-fairness';
import { normalizeProbeRecoveryReviews, observeProbeRecovery, probeRecoveryReviewView, recordProbeRecoveryReview } from '../src/probe-recovery-review';

const start = Date.parse('2026-12-15T09:00:00.000Z');
const now = start + 10;
const backlog = (sourceId: string) => Array.from({ length: 8 }, (_, index) => ({ id: `private-node-${sourceId}-${index}`,
  sourceId, status: 'alive', checkedAtMs: 0, failStreak: 0, disabled: false, pinned: false }));
const waiting = backlog('private-zulu');
const due = [...backlog('private-alpha'), ...waiting];

function fixture() {
  let fairness = allocateProbes(waiting, 0, start - PROBE_STARVATION_AGE_MS).fairness;
  for (const [index, budget] of [5, 5, 6, 6, 6].entries()) fairness = allocateProbes(due, budget, start + index, fairness).fairness;
  const latest = fairness.recent.at(-1)!;
  const deadline = latest.weightEffect!.rollbackCooldownUntil;
  const approved = authorizeProbeRecovery(fairness, latest.at, deadline, now);
  assert.ok(approved);
  const empty = normalizeProbeRecoveryReviews(undefined, now);
  const review = recordProbeRecoveryReview(empty, fairness, latest.at, deadline, true, 20, now);
  return { empty, fairness, latest, deadline, approved, review };
}

test('review preserves requested and actual decision evidence, redacts the ledger and explains each conflict', () => {
  const { empty, fairness, latest, deadline, approved, review } = fixture();
  const [entry] = probeRecoveryReviewView(review, now).entries;
  assert.equal(entry.status, 200);
  assert.equal(entry.auditId, 20);
  assert.equal(entry.expectedDecisionAt, latest.at);
  assert.equal(entry.expectedCooldownUntil, deadline);
  assert.equal(entry.decision?.budget, 6);
  assert.equal(entry.decision?.recoveryLimit, 1);
  assert.equal(entry.decision?.selected, 6);
  assert.equal(entry.decision?.sources, 2);
  assert.deepEqual(entry.decision?.weightEffect, latest.weightEffect);
  assert.equal(entry.waivedMs, deadline - now);
  assert.equal(entry.outcome, 'pending');
  assert.equal(entry.reason, 'approved');
  assert.doesNotMatch(JSON.stringify(review), /private-|quotas|picks|sourceId|nodeId/);
  const insufficient = { ...fairness, recent: fairness.recent.slice(0, -1) };
  const shadowMissing = structuredClone(fairness);
  shadowMissing.recent.at(-1)!.weightEffect!.shadowRecoveryRounds = 1;
  for (const [prior, decisionAt, until, timestamp, reason] of [
    [undefined, latest.at, deadline, now, 'no_decision'],
    [fairness, latest.at - 1, deadline, now, 'decision_changed'],
    [fairness, latest.at, deadline + 1, now, 'cooldown_changed'],
    [approved, latest.at, deadline, now, 'already_approved'],
    [fairness, latest.at, deadline, deadline, 'cooldown_elapsed'],
    [insufficient, latest.at - 1, deadline, now, 'rounds_incomplete'],
    [shadowMissing, latest.at, deadline, now, 'shadow_incomplete'],
  ] as const) {
    const rejected = recordProbeRecoveryReview(empty, prior, decisionAt, until, false, 23, timestamp);
    const result = probeRecoveryReviewView(rejected, timestamp).entries[0];
    assert.equal(result.reason, reason);
    assert.equal(result.status, 409);
    assert.equal(result.outcome, 'rejected');
    assert.equal(result.waivedMs, 0);
    assert.equal(result.decision?.at, prior?.recent.at(-1)?.at);
    assert.equal(observeProbeRecovery(rejected, approved, timestamp), rejected);
  }
});

test('review follows two nonempty adaptive rounds across restart and intervening rejected approvals', () => {
  const { latest, approved, deadline, review } = fixture();
  const state = recordProbeRecoveryReview(review, approved, latest.at, deadline, false, 21, now);
  assert.equal(recordProbeRecoveryReview(state, approved, latest.at, deadline, false, 21, now), state);
  const empty = allocateProbes(due, 0, now + 1, approved).fairness;
  assert.equal(observeProbeRecovery(state, empty, now + 1), state);
  const first = allocateProbes(due, 6, now + 2, empty).fairness;
  const observed = observeProbeRecovery(state, first, now + 2);
  assert.equal(probeRecoveryReviewView(observed, now + 2).entries[1].outcome, 'pending');
  assert.equal(observeProbeRecovery(observed, first, now + 2), observed);
  const restarted = normalizeProbeRecoveryReviews(JSON.parse(JSON.stringify(observed)), now + 3);
  assert.deepEqual(restarted, observed);
  const second = allocateProbes(due, 6, now + 4, first).fairness;
  assert.equal(observeProbeRecovery(restarted, second, now + 3), restarted);
  const complete = observeProbeRecovery(restarted, second, now + 4);
  const entries = probeRecoveryReviewView(complete, now + 4).entries;
  assert.deepEqual(entries.map(entry => entry.outcome), ['rejected', 'stable']);
  assert.deepEqual(entries[1].rounds.map(round => round.at), [now + 2, now + 4]);
  assert.doesNotMatch(JSON.stringify(entries), /private-|quotas|picks|sourceId|nodeId/);
  const third = allocateProbes(due, 5, now + 5, second).fairness;
  assert.equal(observeProbeRecovery(complete, third, now + 5), complete);
});

test('review distinguishes a temporary regression from a real second rollback without generating probes', () => {
  const { fairness, deadline, empty } = fixture();
  let prior = allocateProbes(due, 6, start + 5, fairness).fairness;
  for (let round = 0; round < 3; round++) prior = allocateProbes(waiting, 0, start + 6 + round, prior).fairness;
  const decisionAt = prior.recent.at(-1)!.at;
  const approved = authorizeProbeRecovery(prior, decisionAt, deadline, now);
  assert.ok(approved);
  const review = recordProbeRecoveryReview(empty, prior, decisionAt, deadline, true, 23, now);
  const regressed = allocateProbes(due, 5, now + 1, approved).fairness;
  for (const [budget, expected] of [[6, 'regressed'], [5, 'rolled_back']] as const) {
    const second = allocateProbes(due, budget, now + 2, regressed).fairness;
    const original = structuredClone(second);
    const observed = observeProbeRecovery(review, second, now + 2);
    const [entry] = probeRecoveryReviewView(observed, now + 2).entries;
    assert.equal(entry.outcome, expected);
    assert.equal(entry.rounds[0].weightEffect.regressionRounds, 1);
    assert.equal(entry.rounds[1].weightEffect.rollbackRoundsRemaining, budget === 5 ? 3 : 0);
    assert.deepEqual(second, original);
  }
});

test('normalization removes injected fields, rejects forged approvals and rounds, expires and caps reviews', () => {
  const { review, approved, latest, deadline } = fixture();
  const original = review.entries[0];
  const corrupted = { version: 1, entries: [null, { ...original, auditId: 1, expectedDecisionAt: latest.at + 1 },
    { ...original, auditId: 2, status: 409 }, { ...original, auditId: 3, at: now + 1 },
    { ...original, auditId: 4, decision: { ...original.decision, selected: 5001 } },
    { ...original, outcome: 'stable', reason: 'private-text', token: 'secret', decision: { ...original.decision,
      sourceId: 'private-source', weightEffect: { ...original.decision!.weightEffect, credential: 'secret' } },
      rounds: [{ ...original.decision, at: now }, { ...original.decision, weightEffect: { weighting: 'unknown' } }] }, original] };
  assert.deepEqual(normalizeProbeRecoveryReviews(corrupted, now), review);
  let full = review;
  for (let auditId = 21; auditId <= 80; auditId++) {
    full = recordProbeRecoveryReview(full, approved, latest.at, deadline, false, auditId, now);
  }
  const result = probeRecoveryReviewView(full, now);
  assert.equal(result.entries.length, result.limit);
  assert.equal(result.entries[0].auditId, 80);
  assert.equal(result.entries.at(-1)?.auditId, 81 - result.limit);
  assert.ok(Buffer.byteLength(JSON.stringify(full)) < 96 * 1024);
  assert.equal(observeProbeRecovery(full, undefined, now + AUDIT_RETENTION_MS - 1), full);
  assert.deepEqual(observeProbeRecovery(full, undefined, now + AUDIT_RETENTION_MS).entries, []);
  assert.deepEqual(probeRecoveryReviewView(full, now + AUDIT_RETENTION_MS).entries, []);
});
