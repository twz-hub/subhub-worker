import assert from 'node:assert/strict';
import test from 'node:test';
import { AUDIT_RETENTION_MS } from '../src/audit-log';
import { DAY_MS } from '../src/free-policy';
import { allocateProbes, authorizeProbeRecovery, PROBE_STARVATION_AGE_MS } from '../src/probe-fairness';
import { calibrateReviewSensitivity, calibrationRollbackHistory, normalizeProbeRecoveryReviews, observeProbeRecovery, probeRecoveryReviewView, recordProbeRecoveryReview,
  runReviewCalibration, updateProbeRecoveryTags, updateReviewSensitivity, type ProbeRecoveryReviews } from '../src/probe-recovery-review';
import { PublicError } from '../src/util';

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

test('review tags use optimistic revisions, preserve evidence and make reordered retries and clearing idempotent', () => {
  const { review } = fixture();
  const input = { auditId: 20, expectedRevision: 0, tags: ['policy_tuning', 'confirmed'] };
  const tagged = updateProbeRecoveryTags(review, input, now + 1);
  assert.ok(tagged);
  assert.deepEqual(review.entries[0].tags, []);
  assert.deepEqual(tagged.entries[0], { ...review.entries[0], tags: ['confirmed', 'policy_tuning'], revision: 1, taggedAt: now + 1 });
  input.tags.reverse();
  assert.equal(updateProbeRecoveryTags(tagged, input, now + 2), tagged);
  assert.equal(updateProbeRecoveryTags(tagged, { ...input, expectedRevision: 1 }, now + 2), tagged);
  assert.equal(updateProbeRecoveryTags(tagged, { ...input, expectedRevision: 2 }, now + 2), null);
  assert.equal(updateProbeRecoveryTags(tagged, { ...input, tags: ['resolved'] }, now + 2), null);
  assert.equal(updateProbeRecoveryTags(tagged, { ...input, auditId: 21 }, now + 2), null);
  const clear = { ...input, expectedRevision: 1, tags: [] };
  const cleared = updateProbeRecoveryTags(tagged, clear, now + 3);
  assert.ok(cleared);
  assert.deepEqual(cleared.entries[0], { ...review.entries[0], revision: 2, taggedAt: now + 3 });
  assert.deepEqual(normalizeProbeRecoveryReviews(cleared, now + 4), cleared);
  assert.equal(updateProbeRecoveryTags(cleared, clear, now + 4), cleared);
  assert.equal(updateProbeRecoveryTags(cleared, { ...clear, expectedRevision: 0 }, now + 4), null);
  assert.equal(updateProbeRecoveryTags(cleared, { ...input, expectedRevision: 2 }, now + AUDIT_RETENTION_MS), null);
});

test('tag statistics count each review once per label and follow outcomes across observations and restarts', () => {
  const { review, approved, latest, deadline } = fixture();
  const second = recordProbeRecoveryReview(review, approved, latest.at, deadline, false, 21, now);
  const state = recordProbeRecoveryReview(second, undefined, latest.at, deadline, false, 22, now);
  const firstTags = updateProbeRecoveryTags(state, { auditId: 20, expectedRevision: 0, tags: ['confirmed', 'needs_follow_up'] }, now);
  assert.ok(firstTags);
  const tagged = updateProbeRecoveryTags(firstTags, { auditId: 21, expectedRevision: 0, tags: ['needs_follow_up'] }, now);
  assert.ok(tagged);
  const initial = probeRecoveryReviewView(tagged, now);
  assert.equal(initial.statistics.total, 3);
  assert.equal(initial.statistics.untagged, 1);
  assert.deepEqual(initial.statistics.byOutcome, { rejected: 2, pending: 1, stable: 0, regressed: 0, rolled_back: 0 });
  assert.equal(initial.statistics.byTag.confirmed.total, 1);
  assert.equal(initial.statistics.byTag.resolved.total, 0);
  assert.deepEqual(initial.statistics.byTag.needs_follow_up, { total: 2,
    byOutcome: { rejected: 1, pending: 1, stable: 0, regressed: 0, rolled_back: 0 } });
  const first = allocateProbes(due, 6, now + 1, approved).fairness;
  const next = allocateProbes(due, 6, now + 2, first).fairness;
  const observed = observeProbeRecovery(normalizeProbeRecoveryReviews(structuredClone(tagged), now + 2), next, now + 2);
  const query = (params: string) => probeRecoveryReviewView(observed, now + 2, new URLSearchParams(params));
  assert.deepEqual(query('tag=untagged').entries.map(entry => entry.auditId), [22]);
  assert.deepEqual(query('tag=needs_follow_up').entries.map(entry => entry.auditId), [21, 20]);
  assert.deepEqual(query('outcome=rejected').entries.map(entry => entry.auditId), [22, 21]);
  const result = query('tag=needs_follow_up&outcome=stable');
  assert.deepEqual(result.filters, { tag: 'needs_follow_up', outcome: 'stable' });
  assert.equal(result.statistics.total, 1);
  assert.equal(result.statistics.byTag.needs_follow_up.byOutcome.stable, 1);
  assert.equal(result.statistics.byTag.confirmed.byOutcome.stable, 1);
  assert.equal(result.entries[0].revision, 1);
  assert.equal(result.entries[0].taggedAt, now);
  assert.equal(query('tag=confirmed&outcome=rejected').statistics.total, 0);
  const expired = probeRecoveryReviewView(observed, now + AUDIT_RETENTION_MS);
  assert.equal(expired.statistics.total, 0);
  assert.equal(expired.statistics.byTag.confirmed.total, 0);
});

test('tag writes and queries reject unknown, duplicated or malformed fields without accepting free text', () => {
  const { review } = fixture();
  const request = { auditId: 20, expectedRevision: 0, tags: ['confirmed'] };
  for (const fields of [{ auditId: '20' }, { auditId: 0 }, { expectedRevision: -1 }, { expectedRevision: '0' },
    { expectedRevision: 1.1 }, { expectedRevision: Number.MAX_SAFE_INTEGER + 1 }, { tags: null }, { tags: 'confirmed' },
    { tags: ['confirmed', 'confirmed'] }, { tags: ['confirmed', 'private-value'] }, { tags: ['untagged'] },
    { tags: [{ tag: 'resolved' }] }, { tags: ['__proto__'] }, { outcome: 'stable' }]) {
    assert.throws(() => updateProbeRecoveryTags(review, { ...request, ...fields }, now), PublicError);
  }
  for (const query of ['tag=', 'tag=PRIVATE', 'tag=confirmed&tag=confirmed', 'outcome=stable&outcome=rejected',
    'outcome=__proto__', 'outcome=constructor', 'tag=confirmed&extra=1']) {
    assert.throws(() => probeRecoveryReviewView(review, now, new URLSearchParams(query)), PublicError);
  }
});

test('tag normalization keeps legacy or malformed reviews intact without disclosing untrusted annotations', () => {
  const { review } = fixture();
  const { tags, revision, taggedAt, ...legacy } = review.entries[0];
  const tagged = { ...legacy, tags: ['confirmed'], revision: 1, taggedAt: now };
  for (const item of [legacy, { ...tagged, tags: ['PRIVATE'] }, { ...tagged, tags: ['confirmed', 'confirmed'] },
    { ...tagged, revision: -1 }, { ...tagged, taggedAt: now - 1 }, { ...tagged, taggedAt: now + 1 }]) {
    const restored = normalizeProbeRecoveryReviews({ version: 1, entries: [item] }, now);
    assert.deepEqual(restored, review);
  }
  assert.deepEqual(normalizeProbeRecoveryReviews({ version: 1, entries: [{ ...tagged, text: 'PRIVATE' }] }, now).entries, [tagged]);
});

test('trend follows actual UTC-day edits, replacements, clears and retries through recovery rounds and restarts', () => {
  const { review, approved } = fixture();
  const midnight = Date.parse('2026-12-16T00:00:00Z');
  const first = updateProbeRecoveryTags(review, { auditId: 20, tags: ['confirmed', 'policy_tuning'], expectedRevision: 0 }, midnight - 1)!;
  const next = { auditId: 20, tags: ['resolved', 'policy_tuning'], expectedRevision: 1 };
  const second = updateProbeRecoveryTags(first, next, midnight)!;
  assert.equal(updateProbeRecoveryTags(second, next, midnight + 1), second);
  assert.equal(updateProbeRecoveryTags(second, { ...next, tags: ['confirmed'] }, midnight + 1), null);
  const cleared = updateProbeRecoveryTags(second, { auditId: 20, tags: [], expectedRevision: 2 }, midnight)!;
  const round = allocateProbes(due, 6, midnight + 1, approved).fairness;
  const observed = observeProbeRecovery(cleared, round, midnight + 1);
  const restarted = normalizeProbeRecoveryReviews(JSON.parse(JSON.stringify(observed)), midnight + DAY_MS);
  assert.deepEqual(restarted, observed);
  const query = (params: string) => probeRecoveryReviewView(restarted, midnight + DAY_MS, new URLSearchParams(params));
  assert.equal(Object.hasOwn(query(''), 'tagTrend'), false);
  const result = query('trendDays=3&tag=untagged&outcome=pending');
  assert.deepEqual(result.entries, query('tag=untagged').entries);
  assert.doesNotMatch(JSON.stringify(result), /private-|tagEdits|sourceId|nodeId/);
  const trend = result.tagTrend!;
  assert.equal(trend.partial, false);
  assert.equal(trend.days, 3);
  assert.deepEqual(trend.series.map(day => [day.day, day.edits, day.cleared]),
    [['2026-12-15', 1, 0], ['2026-12-16', 2, 1], ['2026-12-17', 0, 0]]);
  assert.deepEqual(trend.series[0].byTag.confirmed, { added: 1, removed: 0, net: 1 });
  assert.deepEqual(trend.series[1].byTag.confirmed, { added: 0, removed: 1, net: -1 });
  assert.deepEqual(trend.series[1].byTag.resolved, { added: 1, removed: 1, net: 0 });
  assert.deepEqual(trend.series[1].byTag.policy_tuning, { added: 0, removed: 1, net: -1 });
  assert.deepEqual(query('trendDays=1').tagTrend!.series, trend.series.slice(-1));
  for (const filter of ['tag=confirmed', 'outcome=stable']) {
    assert.deepEqual(query(`trendDays=3&${filter}`).tagTrend!.series.map(day => day.edits), [0, 0, 0]);
  }
  for (const invalid of ['trendDays=', 'trendDays=8', 'trendDays=01', 'trendDays=2&trendDays=2', 'trendDays=-1', 'trendDays=1.5']) {
    assert.throws(() => query(invalid), PublicError);
  }
});

test('legacy, corrupt and incomplete tag history is marked partial without inferring edits from current tags', () => {
  const { review } = fixture();
  const first = updateProbeRecoveryTags(review, { auditId: 20, expectedRevision: 0, tags: ['confirmed'] }, now)!;
  const second = updateProbeRecoveryTags(first, { auditId: 20, expectedRevision: 1, tags: ['false_positive'] }, now + 1)!;
  const current = second.tagEdits[1];
  const trend = (history: unknown, time = now + 1, days = 1) => {
    const restored = normalizeProbeRecoveryReviews({ ...second, tagEdits: history }, time);
    return probeRecoveryReviewView(restored, time, new URLSearchParams(`trendDays=${days}`)).tagTrend!;
  };
  for (const damaged of [undefined, null, [first.tagEdits[0]], [[20, 2, now + 2, 1, 2]], [[20, 2, now + 1, 1, 4]],
    [[20, 2, now + 1, 32, 2]], [[20, 2, now + 1, 2, 2]], [[20, 2, now + 1, 'PRIVATE_TEXT', 2]]]) {
    const result = trend(damaged);
    assert.equal(result.partial, true);
    assert.equal(result.series[0].edits, 0);
  }
  const suffix = trend([null, [20, 1, , 0, 1], current, current]);
  assert.equal(suffix.partial, true);
  assert.equal(suffix.series[0].edits, 1);
  assert.deepEqual(suffix.series[0].byTag.false_positive, { added: 1, removed: 0, net: 1 });
  assert.equal(trend(undefined, now + DAY_MS).partial, false);
  const plusDay = updateProbeRecoveryTags({ ...second, tagEdits: [current] },
    { auditId: 20, expectedRevision: 2, tags: [] }, now + DAY_MS)!;
  const query = (days: number) => probeRecoveryReviewView(plusDay, now + DAY_MS, new URLSearchParams(`trendDays=${days}`)).tagTrend!;
  assert.equal(query(1).partial, false);
  assert.equal(query(2).partial, true);
  assert.equal(query(1).series[0].cleared, 1);
});

test('tag history is bounded and disappears with the associated review on expiry or eviction', () => {
  const { review, latest, deadline, approved } = fixture();
  const params = new URLSearchParams('trendDays=7');
  const { limit } = probeRecoveryReviewView(review, now, params).tagTrend!;
  let state = review;
  for (let revision = 0; revision < limit + 4; revision++) {
    state = updateProbeRecoveryTags(state, { auditId: 20, expectedRevision: revision,
      tags: revision % 2 ? [] : ['policy_tuning'] }, now + revision)!;
  }
  const restored = normalizeProbeRecoveryReviews(state, now + 1000);
  assert.deepEqual(restored, state);
  const trend = probeRecoveryReviewView(restored, now + 1000, params).tagTrend!;
  assert.equal(trend.partial, true);
  assert.equal(trend.series.at(-1)!.edits, limit);
  assert.deepEqual(observeProbeRecovery(restored, undefined, now + AUDIT_RETENTION_MS).tagEdits, []);
  const latestRound = allocateProbes(due, 6, now + 500, approved).fairness;
  const completed = observeProbeRecovery(restored, allocateProbes(due, 6, now + 600, latestRound).fairness, now + 1000);
  const full = { ...completed, entries: Array.from({ length: 48 }, (_, index) => ({ ...completed.entries[0], auditId: index + 20 })) };
  assert.ok(Buffer.byteLength(JSON.stringify(full)) < 96 * 1024);
  const evicted = recordProbeRecoveryReview(full, undefined, latest.at, deadline, false, 68, now + 1000);
  assert.deepEqual(evicted.tagEdits, []);
  assert.equal(evicted.entries.length, 48);
});

test('tag spikes use three prior UTC days and distinct reviews, and recompute the baseline after filtering', () => {
  const { review, latest, deadline } = fixture();
  let state = review;
  for (let auditId = 21; auditId <= 29; auditId++) {
    state = recordProbeRecoveryReview(state, undefined, latest.at, deadline, false, auditId, now);
  }
  const edit = (auditId: number, expectedRevision: number, tags: string[], at: number) => {
    state = updateProbeRecoveryTags(state, { auditId, expectedRevision, tags }, at)!;
  };
  for (const [index, offset] of [0, 1, 1, 2, 2].entries()) {
    edit(20 + index, 0, ['confirmed', 'needs_follow_up'], now + offset * DAY_MS);
  }
  const today = now + 3 * DAY_MS;
  const read = (params = 'trendDays=4') => probeRecoveryReviewView(state, today, new URLSearchParams(params)).tagTrend!;
  for (let auditId = 20; auditId <= 23; auditId++) edit(auditId, 1, ['confirmed'], today);
  for (let auditId = 25; auditId <= 28; auditId++) edit(auditId, 0, ['confirmed'], today);
  edit(28, 1, [], today);
  edit(28, 2, ['confirmed'], today);
  const removed = { day: '2026-12-18', tag: 'needs_follow_up', kind: 'removed_spike', observed: 4,
    threshold: 4, baseline: [0, 0, 0] };
  assert.equal(read().series.at(-1)!.byTag.confirmed.added, 5);
  assert.deepEqual(read().anomalies, [removed]);
  edit(29, 0, ['confirmed'], today);
  const snapshot = structuredClone(state);
  const result = read();
  assert.deepEqual(result.spikeDays, ['2026-12-18']);
  assert.deepEqual(result.anomalies, [{ day: '2026-12-18', tag: 'confirmed', kind: 'added_spike', observed: 5,
    threshold: 5, baseline: [1, 2, 2] }, removed]);
  assert.deepEqual(read('trendDays=3').anomalies, []);
  assert.deepEqual(read('trendDays=4&outcome=rejected').anomalies, [{ ...result.anomalies[0], threshold: 4, baseline: [0, 2, 2] }]);
  assert.deepEqual(read('trendDays=4&tag=needs_follow_up').spikeDays, []);
  assert.deepEqual(read('trendDays=4&tag=needs_follow_up').anomalies, []);
  assert.doesNotMatch(JSON.stringify(result), /auditId|private-|sourceId|nodeId|tagEdits/);
  assert.deepEqual(state, snapshot);
  state = normalizeProbeRecoveryReviews(JSON.parse(JSON.stringify(state)), today);
  assert.deepEqual(read(), result);
  state.tagEdits.shift();
  assert.equal(read().partial, true);
  assert.deepEqual(read().spikeDays, []);
  assert.deepEqual(read().anomalies, []);
  assert.equal(read('trendDays=4&outcome=rejected').partial, false);
  assert.equal(read('trendDays=4&outcome=rejected').anomalies.length, 1);
});

test('spikes require an active baseline and at least two more reviews than the prior peak', () => {
  const { empty, latest, deadline } = fixture();
  let state = empty;
  const today = now + 3 * DAY_MS;
  const read = () => probeRecoveryReviewView(state, today, new URLSearchParams('trendDays=4')).tagTrend!;
  const add = (auditId: number, day: number, tag: string) => {
    const at = now + day * DAY_MS;
    state = recordProbeRecoveryReview(state, undefined, latest.at, deadline, false, auditId, at);
    state = updateProbeRecoveryTags(state, { auditId, expectedRevision: 0, tags: [tag] }, at)!;
  };
  for (let auditId = 1; auditId <= 4; auditId++) add(auditId, 0, 'resolved');
  const sparse = state;
  for (let auditId = 6; auditId <= 11; auditId++) add(auditId, 3, 'resolved');
  assert.deepEqual(read().spikeDays, []);
  assert.deepEqual(read().anomalies, []);
  state = sparse;
  add(5, 1, 'policy_tuning');
  for (let auditId = 6; auditId <= 10; auditId++) add(auditId, 3, 'resolved');
  assert.deepEqual(read().anomalies, []);
  add(11, 3, 'resolved');
  assert.deepEqual(read().anomalies, [{ kind: 'added_spike', tag: 'resolved', day: '2026-12-18', observed: 6,
    threshold: 6, baseline: [4, 0, 0] }]);
});

test('rapid flips share one review and label in a rolling ten-minute window, bounded by the selected date range', () => {
  const { review, latest, deadline } = fixture();
  let state = recordProbeRecoveryReview(review, undefined, latest.at, deadline, false, 21, now);
  const midnight = Date.parse('2026-12-16T00:00:00Z');
  const query = (params = 'trendDays=2') => probeRecoveryReviewView(state, midnight + 60_000, new URLSearchParams(params)).tagTrend!;
  const edit = (auditId: number, expectedRevision: number, tags: string[], at: number) => {
    state = updateProbeRecoveryTags(state, { auditId, expectedRevision, tags }, at)!;
  };
  for (const auditId of [20, 21]) {
    edit(auditId, 0, ['resolved'], midnight - 600_000);
    edit(auditId, 1, ['policy_tuning'], midnight - 300_000);
    edit(auditId, 2, ['resolved', 'policy_tuning'], midnight - 60_000);
  }
  assert.deepEqual(query().anomalies, []);
  edit(20, 3, [], midnight);
  edit(21, 3, [], midnight + 1);
  const flip = { day: '2026-12-16', tag: 'resolved', kind: 'rapid_flip', observed: 4, threshold: 4, windowMs: 600_000 };
  assert.deepEqual(query().anomalies, [flip]);
  assert.deepEqual(query('trendDays=1').anomalies, []);
  assert.deepEqual(query('trendDays=2&outcome=rejected').anomalies, []);
  edit(20, 4, ['resolved'], midnight);
  assert.deepEqual(query().anomalies, [{ ...flip, observed: 5 }]);
  assert.deepEqual(query('trendDays=2&tag=untagged').anomalies, []);
  assert.deepEqual(query('trendDays=2&tag=resolved').anomalies, [{ ...flip, observed: 5 }]);
  state.tagEdits.shift();
  assert.equal(query().partial, true);
  assert.deepEqual(query().anomalies, []);
});

const sensitive = { action: 'set_sensitivity', expectedRevision: 0, rapidFlipThreshold: 2, spikeMinimum: 2, spikePeakMargin: 1 };

test('sensitivity updates are revision guarded and survive tagging, new reviews, restarts and ledger expiry', () => {
  const { review, latest, deadline } = fixture();
  const initial = { revision: 0, rapidFlipThreshold: 4, spikeMinimum: 4, spikePeakMargin: 2 };
  assert.deepEqual(probeRecoveryReviewView(review, now).sensitivity, initial);
  const configured = updateReviewSensitivity(review, sensitive)!;
  assert.deepEqual(review.sensitivity, initial);
  assert.deepEqual(configured.sensitivity, { revision: 1, rapidFlipThreshold: 2, spikeMinimum: 2, spikePeakMargin: 1 });
  assert.equal(updateReviewSensitivity(configured, sensitive), configured);
  assert.equal(updateReviewSensitivity(configured, { ...sensitive, expectedRevision: 1 }), configured);
  assert.equal(updateReviewSensitivity(configured, { ...sensitive, expectedRevision: 2 }), null);
  assert.equal(updateReviewSensitivity(configured, { ...sensitive, spikeMinimum: 5 }), null);
  const tagged = updateProbeRecoveryTags(configured, { auditId: 20, expectedRevision: 0, tags: ['resolved'] }, now)!;
  const next = recordProbeRecoveryReview(tagged, undefined, latest.at, deadline, false, 21, now);
  const restarted = normalizeProbeRecoveryReviews(JSON.parse(JSON.stringify(next)), now);
  assert.deepEqual(restarted.sensitivity, configured.sensitivity);
  const pruned = observeProbeRecovery(restarted, undefined, now + AUDIT_RETENTION_MS);
  assert.deepEqual(pruned.entries, []);
  assert.deepEqual(pruned.sensitivity, configured.sensitivity);
  const maximum = { ...sensitive, expectedRevision: 1, rapidFlipThreshold: 10, spikeMinimum: 16, spikePeakMargin: 8 };
  const updated = updateReviewSensitivity(pruned, maximum)!;
  assert.deepEqual(updated.sensitivity, { revision: 2, rapidFlipThreshold: 10, spikeMinimum: 16, spikePeakMargin: 8 });
  assert.equal(updateReviewSensitivity(updated, { ...maximum, expectedRevision: 0 }), null);
});

test('invalid sensitivity writes are rejected and stored corruption falls back without disclosing extra fields', () => {
  const { review } = fixture();
  for (const fields of [{ action: 'save' }, { private: 'PRIVATE' }, { expectedRevision: '0' }, { expectedRevision: -1 },
    { expectedRevision: 0.1 }, { expectedRevision: Number.MAX_SAFE_INTEGER + 1 }, { rapidFlipThreshold: 1 },
    { rapidFlipThreshold: 11 }, { rapidFlipThreshold: '2' }, { spikeMinimum: 1 }, { spikeMinimum: 17 },
    { spikeMinimum: false }, { spikePeakMargin: 0 }, { spikePeakMargin: 9 }, { spikePeakMargin: 1.1 }]) {
    assert.throws(() => updateReviewSensitivity(review, { ...sensitive, ...fields }), PublicError);
  }
  const configured = updateReviewSensitivity(review, sensitive)!;
  const stored = configured.sensitivity;
  for (const sensitivity of [undefined, null, [], { revision: 1 }, { ...stored, revision: -1 },
    { ...stored, spikeMinimum: '4' }, { ...stored, rapidFlipThreshold: 20 }]) {
    assert.deepEqual(normalizeProbeRecoveryReviews({ ...configured, sensitivity }, now), review);
  }
  assert.deepEqual(normalizeProbeRecoveryReviews({ ...configured, sensitivity: { ...stored, text: 'PRIVATE' } }, now), configured);
});

test('sensitivity changes recompute flips and spikes over existing edits while respecting filters and incomplete history', () => {
  const { review, latest, deadline } = fixture();
  const today = now + 3 * DAY_MS;
  let state = review;
  for (const [index, day] of [0, 1, 3, 3].entries()) {
    const auditId = index + 21;
    const at = now + day * DAY_MS;
    state = recordProbeRecoveryReview(state, undefined, latest.at, deadline, false, auditId, at);
    state = updateProbeRecoveryTags(state, { auditId, expectedRevision: 0, tags: ['confirmed'] }, at)!;
  }
  state = updateProbeRecoveryTags(state, { auditId: 20, expectedRevision: 0, tags: ['resolved'] }, today)!;
  state = updateProbeRecoveryTags(state, { auditId: 20, expectedRevision: 1, tags: [] }, today)!;
  const read = (query = 'trendDays=4') => probeRecoveryReviewView(state, today, new URLSearchParams(query)).tagTrend!;
  const initial = read();
  assert.deepEqual(initial.anomalies, []);
  state = updateReviewSensitivity(state, sensitive)!;
  const spike = { kind: 'added_spike', day: '2026-12-18', tag: 'confirmed', threshold: 2, observed: 2, baseline: [1, 1, 0] };
  const flip = { kind: 'rapid_flip', day: '2026-12-18', tag: 'resolved', threshold: 2, observed: 2, windowMs: 600_000 };
  assert.deepEqual(read().series, initial.series);
  assert.deepEqual(read().anomalies, [spike, flip]);
  assert.deepEqual(read('trendDays=4&outcome=rejected').anomalies, [spike]);
  assert.deepEqual(read('trendDays=4&tag=untagged').anomalies, [flip]);
  const configured = state;
  for (const field of [{ spikeMinimum: 3 }, { spikePeakMargin: 2 }]) {
    state = updateReviewSensitivity(configured, { ...sensitive, ...field, expectedRevision: 1 })!;
    assert.deepEqual(read().anomalies, [flip]);
  }
  state = { ...configured, tagEdits: configured.tagEdits.slice(1) };
  assert.equal(read().partial, true);
  assert.deepEqual(read().anomalies, []);
});

const calibrationStart = Date.parse('2026-12-15T00:00:00Z');
const calibrationEnd = calibrationStart + 6 * DAY_MS;

function calibrationFixture(volumes: number[], flips = 1) {
  let state = normalizeProbeRecoveryReviews(undefined, calibrationStart);
  let auditId = 100;
  for (const [day, volume] of volumes.entries()) {
    const at = calibrationStart + day * DAY_MS;
    for (let index = 0; index < volume; index++) {
      state = recordProbeRecoveryReview(state, undefined, 1, 2, false, ++auditId, at);
      for (let revision = 0; revision < (index ? 1 : flips); revision++) {
        const tags = revision % 2 ? [] : ['confirmed'];
        state = updateProbeRecoveryTags(state, { auditId, expectedRevision: revision, tags }, at + revision)!;
      }
    }
  }
  return state;
}

test('calibration replays both thresholds on the last six complete days and offers a versioned, read-only proposal', () => {
  let state = calibrationFixture([1, 0, 1, 1, 0, 3]);
  state = updateProbeRecoveryTags(state, { auditId: 106, expectedRevision: 1, tags: [] }, calibrationEnd - 1)!;
  const snapshot = structuredClone(state);
  const result = calibrateReviewSensitivity(state, calibrationEnd);
  assert.equal(result.status, 'ready');
  assert.equal(result.from, calibrationStart);
  assert.equal(result.through, calibrationEnd - 1);
  assert.equal(result.activeDays, 4);
  assert.equal(result.edits, 7);
  assert.equal(result.reviews, 6);
  assert.deepEqual(result.baseline, { flipPeak: 1, tagVolume: 1, volumeDeviation: 0 });
  assert.deepEqual(result.proposal, sensitive);
  assert.deepEqual(result.replay, {
    current: { rapid_flip: 0, added_spike: 0, removed_spike: 0 },
    proposed: { rapid_flip: 0, added_spike: 1, removed_spike: 0 },
  });
  assert.doesNotMatch(JSON.stringify(result), /auditId|sourceId|nodeId|tagEdits|confirmed|entries|private-/);
  assert.deepEqual(state, snapshot);
  const today = updateProbeRecoveryTags(state, { auditId: 106, expectedRevision: 2, tags: ['confirmed'] }, calibrationEnd)!;
  assert.deepEqual(calibrateReviewSensitivity(today, calibrationEnd), result);
  const restarted = normalizeProbeRecoveryReviews(JSON.parse(JSON.stringify(today)), calibrationEnd + 10_000);
  assert.deepEqual(calibrateReviewSensitivity(restarted, calibrationEnd + 10_000), result);
  const applied = updateReviewSensitivity(restarted, result.proposal!)!;
  const replayed = calibrateReviewSensitivity(applied, calibrationEnd);
  assert.deepEqual(replayed.replay?.current, result.replay?.proposed);
  assert.equal(replayed.proposal?.expectedRevision, 1);
  assert.equal(updateReviewSensitivity(applied, result.proposal!), applied);
  const manual = updateReviewSensitivity(restarted, { ...sensitive, rapidFlipThreshold: 7 })!;
  assert.equal(updateReviewSensitivity(manual, result.proposal!), null);
  assert.equal(calibrateReviewSensitivity(restarted, calibrationEnd + AUDIT_RETENTION_MS).status, 'insufficient_history');
});

test('calibration excludes incomplete days, sparse samples, missing tag edits and potentially evicted reviews', () => {
  const sparse = calibrationFixture([1, 1, 1]);
  const atLimit = calibrationFixture([16, 16, 16]);
  const enough = calibrationFixture([2, 2, 2]);
  const single = calibrationFixture([1], 2);
  let repeated = single;
  for (let revision = 2; revision < 6; revision++) {
    repeated = updateProbeRecoveryTags(repeated, { auditId: 101, expectedRevision: revision,
      tags: revision % 2 ? [] : ['confirmed'] }, calibrationStart + Math.floor(revision / 2) * DAY_MS)!;
  }
  for (const sample of [sparse, repeated, calibrationFixture([3, 3]), calibrationFixture([0, 0, 0, 0, 0, 0, 8])]) {
    const report = calibrateReviewSensitivity(sample, calibrationEnd);
    assert.equal(report.status, 'insufficient_history');
    assert.equal(report.baseline, null);
    assert.equal(report.proposal, null);
    assert.equal(report.replay, null);
  }
  assert.equal(calibrateReviewSensitivity(enough, calibrationEnd).status, 'ready');
  for (const sample of [atLimit, { ...enough, tagEdits: enough.tagEdits.slice(1) }, calibrationFixture([1, 1, 1], 44)]) {
    const report = calibrateReviewSensitivity(sample, calibrationEnd);
    assert.equal(report.status, 'partial_history');
    assert.equal(report.proposal, null);
    assert.equal(report.replay, null);
  }
});

test('calibration counts distinct reviews per direction, clips thresholds and resists a day of repeated toggles', () => {
  const state = calibrationFixture([1, 10, 20], 11);
  const result = calibrateReviewSensitivity(state, calibrationEnd);
  assert.equal(result.status, 'ready');
  assert.deepEqual(result.baseline, { flipPeak: 11, tagVolume: 10, volumeDeviation: 9 });
  assert.deepEqual(result.proposal, { ...sensitive, rapidFlipThreshold: 10, spikeMinimum: 11, spikePeakMargin: 8 });
  assert.equal(result.replay?.proposed.rapid_flip, 3);
  let high = calibrationFixture([20]);
  for (let revision = 1; revision < 3; revision++) {
    for (const entry of high.entries) {
      high = updateProbeRecoveryTags(high, { auditId: entry.auditId, expectedRevision: revision,
        tags: revision === 1 ? [] : ['confirmed'] }, calibrationStart + DAY_MS * revision)!;
    }
  }
  assert.equal(calibrateReviewSensitivity(high, calibrationEnd).proposal?.spikeMinimum, 16);
  let burst = calibrationFixture([2, 2, 2]);
  for (let revision = 1; revision <= 25; revision++) {
    burst = updateProbeRecoveryTags(burst, { auditId: 106, expectedRevision: revision,
      tags: revision % 2 ? [] : ['confirmed'] }, calibrationStart + 2 * DAY_MS + revision)!;
  }
  const robust = calibrateReviewSensitivity(burst, calibrationEnd);
  assert.deepEqual(robust.proposal, { ...sensitive, spikeMinimum: 3 });
  assert.equal(robust.replay?.proposed.rapid_flip, 1);
});

function scheduledCalibration(flips = 1) {
  const initial = calibrationFixture([0, 0, 0, 2, 2, 2], flips);
  return updateReviewSensitivity(initial, { action: 'set_auto_calibration', expectedRevision: 0, enabled: true }, calibrationEnd - 1)!;
}

function recordFlips(state: ProbeRecoveryReviews, auditId: number, at: number, tag: string, flips = 1) {
  let next = recordProbeRecoveryReview(state, undefined, 1, 2, false, auditId, at);
  for (let revision = 0; revision < flips; revision++) {
    next = updateProbeRecoveryTags(next, { auditId, expectedRevision: revision, tags: revision % 2 ? [] : [tag] }, at + revision)!;
  }
  return next;
}

function readEffect(state: ProbeRecoveryReviews, at: number, query = 'calibrationDays=4') {
  return probeRecoveryReviewView(state, at, new URLSearchParams(query)).calibrationEffect!;
}

test('calibration effect compares the same post-application edits and pairs anomaly identities across thresholds', () => {
  const appliedAt = calibrationEnd + 60_000;
  let state = recordFlips(scheduledCalibration(), 200, appliedAt - 1, 'needs_follow_up');
  assert.equal(readEffect(state, appliedAt).status, 'no_application');
  state = runReviewCalibration(state, appliedAt);
  assert.equal(readEffect(state, appliedAt).status, 'insufficient_history');
  state = updateProbeRecoveryTags(state, { auditId: 200, expectedRevision: 1, tags: [] }, appliedAt)!;
  state = recordFlips(state, 201, appliedAt + 1, 'false_positive', 2);
  state = recordFlips(state, 202, appliedAt + 3, 'policy_tuning', 4);
  for (const auditId of [203, 204, 205]) state = recordFlips(state, auditId, appliedAt + 7, 'resolved');
  const through = appliedAt + 7;
  const snapshot = structuredClone(state);
  const result = readEffect(state, through);
  assert.equal(result.status, 'ready');
  assert.equal(result.from, appliedAt);
  assert.equal(result.baselineFrom, calibrationEnd - 3 * DAY_MS);
  assert.equal(result.edits, 10);
  assert.equal(result.reviews, 6);
  assert.equal(result.spikeDays, 1);
  assert.deepEqual(result.comparison, {
    total: { previous: 1, current: 3, introduced: 2, cleared: 0, retained: 1 },
    rapid_flip: { previous: 1, current: 2, introduced: 1, cleared: 0, retained: 1 },
    added_spike: { previous: 0, current: 1, introduced: 1, cleared: 0, retained: 0 },
    removed_spike: { previous: 0, current: 0, introduced: 0, cleared: 0, retained: 0 },
  });
  assert.doesNotMatch(JSON.stringify(result), /auditId|tagEdits|sourceId|resolved|policy_tuning|confirmed/);
  const filtered = readEffect(state, through, 'calibrationDays=1&tag=untagged&outcome=rejected&trendDays=7');
  assert.equal(filtered.status, 'ready');
  assert.equal(filtered.edits, 7);
  assert.equal(filtered.spikeDays, 0);
  assert.equal(filtered.comparison.added_spike, null);
  assert.deepEqual(filtered.comparison.total, result.comparison.rapid_flip);
  assert.equal(readEffect(state, through, 'calibrationDays=2&outcome=stable').status, 'insufficient_history');
  const plain = probeRecoveryReviewView(state, through);
  assert.equal(Object.hasOwn(plain, 'calibrationEffect'), false);
  assert.deepEqual(Object.keys(plain.autoCalibration!).sort(), ['lastRun', 'nextAt']);
  assert.deepEqual(state, snapshot);
});

test('calibration effect persists across unchanged and sparse runs, clips at UTC rollover and stops on manual configuration', () => {
  const initial = runReviewCalibration(scheduledCalibration(4), calibrationEnd);
  const applied = recordFlips(initial, 201, calibrationEnd, 'resolved', 4);
  const expected = { previous: 1, current: 0, introduced: 0, cleared: 1, retained: 0 };
  assert.deepEqual(readEffect(applied, calibrationEnd + 3).comparison?.total, expected);
  const legacy = structuredClone(applied);
  delete legacy.autoCalibration!.applied;
  const tomorrow = calibrationEnd + DAY_MS;
  const unchanged = runReviewCalibration(normalizeProbeRecoveryReviews(legacy, tomorrow), tomorrow);
  assert.equal(unchanged.autoCalibration?.lastRun?.outcome, 'unchanged');
  const restarted = normalizeProbeRecoveryReviews(JSON.parse(JSON.stringify(unchanged)), tomorrow);
  assert.deepEqual(readEffect(restarted, tomorrow).comparison?.total, expected);
  assert.equal(readEffect(restarted, tomorrow, 'calibrationDays=1').status, 'insufficient_history');
  const later = calibrationEnd + 5 * DAY_MS;
  const sparse = runReviewCalibration(restarted, later);
  assert.equal(sparse.autoCalibration?.lastRun?.outcome, 'insufficient_history');
  const fresh = recordFlips(sparse, 202, later, 'confirmed', 4);
  const report = readEffect(fresh, later + 3);
  assert.equal(report.appliedAt, calibrationEnd);
  assert.equal(report.from, later - 3 * DAY_MS);
  assert.deepEqual(report.comparison?.total, expected);
  for (const input of [{ ...sensitive, expectedRevision: 2 }, { action: 'set_auto_calibration', expectedRevision: 2, enabled: false }]) {
    const manual = updateReviewSensitivity(fresh, input, later + 3)!;
    assert.equal(readEffect(manual, later + 3).status, 'no_application');
    const enabled = updateReviewSensitivity(manual, { action: 'set_auto_calibration', expectedRevision: 3, enabled: true }, later + 3)!;
    assert.equal(readEffect(enabled, later + 3).status, 'no_application');
  }
});

test('a later automatic adjustment starts a new comparison at its actual commit time', () => {
  const initial = calibrationFixture([0, 0, 2, 2, 3, 3]);
  const enabled = updateReviewSensitivity(initial, { action: 'set_auto_calibration', expectedRevision: 0, enabled: true }, calibrationEnd - 1)!;
  let first = runReviewCalibration(enabled, calibrationEnd);
  assert.equal(first.sensitivity.spikeMinimum, 3);
  for (const auditId of [201, 202, 203]) first = recordFlips(first, auditId, calibrationEnd, 'resolved');
  assert.equal(readEffect(first, calibrationEnd).comparison?.total.introduced, 1);
  const appliedAt = calibrationEnd + DAY_MS + 100;
  const second = runReviewCalibration(first, appliedAt);
  assert.equal(second.sensitivity.spikeMinimum, 4);
  const result = readEffect(second, appliedAt);
  assert.equal(result.status, 'insufficient_history');
  assert.equal(result.appliedAt, appliedAt);
  assert.deepEqual(result.previous, first.sensitivity);
  assert.deepEqual(result.current, second.sensitivity);
  assert.equal(result.edits, 0);
  assert.equal(result.comparison, null);
  const rollback = { action: 'rollback_calibration', expectedRevision: first.sensitivity.revision, confirmed: true };
  assert.equal(updateReviewSensitivity(second, rollback, appliedAt), null);
  const restored = updateReviewSensitivity(second, { ...rollback, expectedRevision: second.sensitivity.revision }, appliedAt)!;
  assert.deepEqual(restored.sensitivity, { ...first.sensitivity, revision: second.sensitivity.revision + 1 });
});

test('calibration effect rejects invalid windows and withholds comparisons for truncated history and mismatched revisions', () => {
  const state = recordFlips(runReviewCalibration(scheduledCalibration(), calibrationEnd), 201, calibrationEnd, 'resolved', 2);
  const through = calibrationEnd + 1;
  for (const invalid of ['', '0', '5', '01', '1.0', '1&calibrationDays=2', '2&unknown=1']) {
    assert.throws(() => readEffect(state, through, `calibrationDays=${invalid}`), PublicError);
  }
  for (const sample of [{ ...state, calibrationIncompleteThrough: calibrationEnd - 1 },
    { ...state, tagEdits: state.tagEdits.slice(1) }, { ...state, tagEdits: state.tagEdits.slice(0, -1) }]) {
    const report = readEffect(sample, through);
    assert.equal(report.status, 'partial_history');
    assert.equal(report.comparison, null);
  }
  const tomorrow = calibrationEnd + DAY_MS;
  const unchanged = runReviewCalibration(state, tomorrow);
  assert.equal(unchanged.autoCalibration?.lastRun?.outcome, 'unchanged');
  for (const change of [{ at: tomorrow }, { at: -1 }, { current: { ...state.sensitivity, revision: 3 } },
    { current: { ...state.sensitivity, spikeMinimum: 6 } }, { previous: state.sensitivity }]) {
    const altered = structuredClone(unchanged);
    Object.assign(altered.autoCalibration!.applied!, change);
    const report = readEffect(altered, tomorrow);
    assert.equal(report.status, 'no_application');
    assert.equal(report.comparison, null);
  }
});

const rollbackCalibration = { action: 'rollback_calibration', expectedRevision: 2, confirmed: true };

test('confirmed rollback restores previous anomaly detection, preserves edits and pauses automatic reapplication', () => {
  const enabled = scheduledCalibration();
  const applied = runReviewCalibration(enabled, calibrationEnd);
  const edited = recordFlips(applied, 201, calibrationEnd, 'resolved', 2);
  const at = calibrationEnd + 1;
  const trend = new URLSearchParams('trendDays=1');
  const snapshot = structuredClone(edited);
  const view = probeRecoveryReviewView(edited, at, trend);
  assert.deepEqual(view.calibrationRollback, { appliedAt: calibrationEnd, expectedRevision: 2,
    restore: { ...enabled.sensitivity, revision: 3 } });
  assert.equal(view.tagTrend?.anomalies[0]?.kind, 'rapid_flip');
  const restored = updateReviewSensitivity(edited, rollbackCalibration, at)!;
  assert.deepEqual(edited, snapshot);
  assert.deepEqual(restored.sensitivity, view.calibrationRollback.restore);
  assert.deepEqual(restored.entries, edited.entries);
  assert.deepEqual(restored.tagEdits, edited.tagEdits);
  const restarted = normalizeProbeRecoveryReviews(JSON.parse(JSON.stringify(restored)), at);
  const after = probeRecoveryReviewView(restarted, at, trend);
  assert.deepEqual(after.tagTrend?.series, view.tagTrend?.series);
  assert.deepEqual(after.tagTrend?.anomalies, []);
  assert.equal(after.calibrationRollback, null);
  assert.equal(after.autoCalibration, null);
  assert.equal(readEffect(restarted, at).status, 'no_application');
  assert.equal(runReviewCalibration(restarted, at + DAY_MS), restarted);
  assert.equal(updateReviewSensitivity(restarted, rollbackCalibration, at), null);
  assert.equal(updateReviewSensitivity(restarted, { ...rollbackCalibration, expectedRevision: 3 }, at), null);
});

test('rollback follows the last application across legacy reads and scheduled runs without threshold changes', () => {
  const enabled = scheduledCalibration();
  const legacy = runReviewCalibration(enabled, calibrationEnd);
  delete legacy.autoCalibration!.applied;
  const preview = { appliedAt: calibrationEnd, expectedRevision: 2, restore: { ...enabled.sensitivity, revision: 3 } };
  assert.deepEqual(probeRecoveryReviewView(legacy, calibrationEnd).calibrationRollback, preview);
  const tomorrow = calibrationEnd + DAY_MS;
  const unchanged = runReviewCalibration(normalizeProbeRecoveryReviews(legacy, tomorrow), tomorrow);
  assert.equal(unchanged.autoCalibration?.lastRun?.outcome, 'unchanged');
  const later = calibrationEnd + 5 * DAY_MS;
  const sparse = runReviewCalibration(unchanged, later);
  assert.equal(sparse.autoCalibration?.lastRun?.outcome, 'insufficient_history');
  const restarted = normalizeProbeRecoveryReviews(JSON.parse(JSON.stringify(sparse)), later);
  assert.deepEqual(probeRecoveryReviewView(restarted, later).calibrationRollback, preview);
  assert.deepEqual(updateReviewSensitivity(restarted, rollbackCalibration, later)?.sensitivity, preview.restore);
});

test('rollback requires explicit confirmation and rejects stale, manual, unapplied and exhausted revisions', () => {
  const enabled = scheduledCalibration();
  const applied = runReviewCalibration(enabled, calibrationEnd);
  for (const change of [{ confirmed: false }, { confirmed: 1 }, { confirmed: 'true' }, { confirmed: undefined },
    { expectedRevision: '2' }, { expectedRevision: 1.5 }, { expectedRevision: -1 }, { expectedRevision: Number.MAX_SAFE_INTEGER + 1 },
    { restore: enabled.sensitivity }]) {
    assert.throws(() => updateReviewSensitivity(applied, { ...rollbackCalibration, ...change }, calibrationEnd), PublicError);
  }
  assert.equal(updateReviewSensitivity(applied, { ...rollbackCalibration, expectedRevision: 1 }, calibrationEnd), null);
  const manual = updateReviewSensitivity(applied, { ...sensitive, expectedRevision: 2 }, calibrationEnd)!;
  const reenabled = updateReviewSensitivity(manual, { action: 'set_auto_calibration', expectedRevision: 3, enabled: true }, calibrationEnd)!;
  const lastRevision = runReviewCalibration({ ...enabled,
    sensitivity: { ...enabled.sensitivity, revision: Number.MAX_SAFE_INTEGER - 1 } }, calibrationEnd);
  assert.equal(lastRevision.sensitivity.revision, Number.MAX_SAFE_INTEGER);
  for (const state of [enabled, manual, reenabled, lastRevision]) {
    assert.equal(probeRecoveryReviewView(state, calibrationEnd).calibrationRollback, null);
    const request = { ...rollbackCalibration, expectedRevision: state.sensitivity.revision };
    assert.equal(updateReviewSensitivity(state, request, calibrationEnd), null);
  }
});

test('invalid applied snapshots cannot become legacy rollback candidates on a second normalization', () => {
  const applied = runReviewCalibration(scheduledCalibration(), calibrationEnd);
  const snapshot = applied.autoCalibration!.applied!;
  for (const invalid of [null, { ...snapshot, at: calibrationEnd - 1 }, { ...snapshot, current: snapshot.previous },
    { ...snapshot, previous: { ...snapshot.previous, rapidFlipThreshold: 7 } },
    { ...snapshot, previous: { ...snapshot.previous, revision: 0 } }]) {
    const corrupted = { ...applied, autoCalibration: { ...applied.autoCalibration!, applied: invalid } };
    assert.equal(updateReviewSensitivity(corrupted, rollbackCalibration, calibrationEnd), null);
    const normalized = normalizeProbeRecoveryReviews(corrupted, calibrationEnd);
    const restarted = normalizeProbeRecoveryReviews(JSON.parse(JSON.stringify(normalized)), calibrationEnd);
    assert.equal(probeRecoveryReviewView(restarted, calibrationEnd).calibrationRollback, null);
    assert.equal(updateReviewSensitivity(restarted, rollbackCalibration, calibrationEnd), null);
    assert.equal(readEffect(restarted, calibrationEnd).status, 'no_application');
  }
});

function rollbackPage(state: ProbeRecoveryReviews, at: number, query = '') {
  return calibrationRollbackHistory(state, new URLSearchParams(`history=rollbacks${query}`), at);
}

test('only committed calibration rollbacks enter history and paginate by restored revision across reloads', () => {
  const first = runReviewCalibration(scheduledCalibration(), calibrationEnd);
  const at = calibrationEnd + 100;
  assert.equal(updateReviewSensitivity(first, { ...rollbackCalibration, expectedRevision: 1 }, at), null);
  const restored = updateReviewSensitivity(first, rollbackCalibration, at)!;
  assert.deepEqual(rollbackPage(first, at).entries, []);
  const firstEntry = { at, appliedAt: calibrationEnd, before: first.sensitivity, after: restored.sensitivity };
  assert.equal(updateReviewSensitivity(restored, rollbackCalibration, at), null);
  assert.deepEqual(rollbackPage(restored, at).entries, [firstEntry]);
  const edited = recordFlips(restored, 201, at + 1, 'resolved');
  const manual = updateReviewSensitivity(edited, { ...sensitive, rapidFlipThreshold: 10, expectedRevision: 3 }, at + 2)!;
  const enabled = updateReviewSensitivity(manual, { action: 'set_auto_calibration', enabled: true, expectedRevision: 4 }, at + 3)!;
  const tomorrow = calibrationEnd + DAY_MS;
  const second = runReviewCalibration(enabled, tomorrow);
  assert.equal(second.sensitivity.revision, 6);
  const updated = updateReviewSensitivity(second, { ...rollbackCalibration, expectedRevision: 6 }, tomorrow + 5)!;
  const restarted = normalizeProbeRecoveryReviews(JSON.parse(JSON.stringify(updated)), tomorrow + 5);
  const page = rollbackPage(restarted, tomorrow + 5, '&limit=1');
  const latest = { at: tomorrow + 5, appliedAt: tomorrow, before: second.sensitivity, after: updated.sensitivity };
  assert.deepEqual(page, { history: 'rollbacks', retentionMs: AUDIT_RETENTION_MS, limit: 16, entries: [latest], nextBefore: 7 });
  const older = rollbackPage(restarted, tomorrow + 5, `&before=${page.nextBefore}&limit=1`);
  assert.deepEqual(older.entries, [firstEntry]);
  assert.equal(older.nextBefore, null);
  assert.deepEqual(rollbackPage(restarted, tomorrow + 5, '&before=3').entries, []);
  page.entries[0].after.revision = 0;
  assert.deepEqual(rollbackPage(restarted, tomorrow + 5).entries, [latest, firstEntry]);
  assert.equal(Object.hasOwn(probeRecoveryReviewView(restarted, tomorrow + 5), 'calibrationRollbacks'), false);
});

test('rollback retention starts at the confirmed change and expires independently of review evidence', () => {
  const applied = runReviewCalibration(scheduledCalibration(), calibrationEnd);
  const at = calibrationEnd + AUDIT_RETENTION_MS;
  const sparse = runReviewCalibration(applied, at);
  assert.equal(sparse.autoCalibration?.lastRun?.outcome, 'insufficient_history');
  const restored = updateReviewSensitivity(sparse, rollbackCalibration, at)!;
  const expiresAt = at + AUDIT_RETENTION_MS;
  const restarted = normalizeProbeRecoveryReviews(restored, expiresAt - 1);
  assert.deepEqual(restarted.entries, []);
  assert.deepEqual(rollbackPage(restarted, expiresAt - 1).entries, [
    { at, appliedAt: calibrationEnd, before: applied.sensitivity, after: restored.sensitivity },
  ]);
  assert.deepEqual(rollbackPage(restarted, expiresAt).entries, []);
  assert.equal(normalizeProbeRecoveryReviews(restarted, expiresAt).calibrationRollbacks, undefined);
  const pruned = observeProbeRecovery(restarted, undefined, expiresAt);
  assert.equal(pruned.calibrationRollbacks, undefined);
  assert.equal(observeProbeRecovery(pruned, undefined, expiresAt), pruned);
});

test('rollback normalization bounds the ledger and discards malformed records and unrecognized fields', () => {
  const base = normalizeProbeRecoveryReviews(undefined, now);
  const rows = Array.from({ length: 20 }, (_, index) => ({
    at: now + index * 2 + 1, appliedAt: now + index * 2,
    before: { ...base.sensitivity, revision: 3 * index + 2, rapidFlipThreshold: 2 },
    after: { ...base.sensitivity, revision: 3 * index + 3 },
  }));
  const through = now + 40;
  const last = rows.at(-1)!;
  const state = { ...base, sensitivity: last.after, calibrationRollbacks: rows };
  const bounded = normalizeProbeRecoveryReviews(state, through);
  assert.deepEqual(bounded.calibrationRollbacks, rows.slice(-16));
  assert.deepEqual(rollbackPage(bounded, through).entries, rows.slice(-16).reverse());
  const extra = { ...last, token: 'private', before: { ...last.before, tagEdits: 'private' }, after: { ...last.after, key: 'private' } };
  const duplicate = normalizeProbeRecoveryReviews({ ...state, calibrationRollbacks: [last, extra] }, through);
  assert.deepEqual(duplicate.calibrationRollbacks, [last]);
  for (const invalid of [null, {}, { ...last, at: through + 1 }, { ...last, appliedAt: through }, { ...last, appliedAt: -1 },
    { ...last, before: { ...last.before, revision: 58 } }, { ...last, before: { ...last.before, spikeMinimum: 17 } },
    { ...last, before: { ...last.after, revision: 59 } }, { ...last, after: { ...last.after, spikeMinimum: 8 } },
    { ...last, before: { ...last.before, revision: 60 }, after: { ...last.after, revision: 61 } }]) {
    const result = normalizeProbeRecoveryReviews({ ...state, calibrationRollbacks: [rows[0], invalid] }, through);
    assert.deepEqual(result.calibrationRollbacks, [rows[0]]);
  }
});

test('rollback history rejects invalid, duplicate and mixed review parameters', () => {
  const state = normalizeProbeRecoveryReviews(undefined, now);
  for (const query of ['', 'history=other', 'history=rollbacks&history=rollbacks', 'history=rollbacks&tag=resolved',
    ...['before=', 'before=0', 'before=1.5', 'before=9007199254740992', 'before=3&before=3', 'limit=01', 'limit=0',
      'limit=17', 'limit=1&limit=2'].map(value => `history=rollbacks&${value}`)]) {
    assert.throws(() => calibrationRollbackHistory(state, new URLSearchParams(query), now), PublicError);
  }
});
