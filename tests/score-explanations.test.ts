import assert from 'node:assert/strict';
import test from 'node:test';
import { buildHealthTrends } from '../src/health-trends.ts';
import { applyScoreSnapshotRetention, captureScoreSnapshots, explainHealthScores, normalizeScoreSnapshots,
  previewScoreSnapshotRetention, scoreSnapshotReport, SCORE_SNAPSHOT_LIMITS } from '../src/score-explanations.ts';

const now = Date.parse('2026-12-12T12:00:00Z');
const report = (at = now) => buildHealthTrends([
  { id: 'measured', history: [1, 0, 1].map(ok => ({ t: new Date(at - 1000).toISOString(), ok, ms: 10 })) },
  { id: 'skipped', history: [{ t: new Date(at - 1000).toISOString(), ok: 1, reason: 'udp_unsupported' }] },
], 7, at);

test('explanations exactly describe current score evidence without treating latency or regional data as score inputs', () => {
  const trends = report();
  const output = explainHealthScores(trends);
  assert.equal(output.nodes[0].score, 67);
  assert.equal(output.nodes[0].samplesUntilScored, 0);
  assert.equal(output.nodes[0].samplesUntilTrend, 3);
  assert.equal(output.nodes[0].evidence.successes, 2);
  assert.deepEqual(output.nodes[0].scoreDerivation, { numerator: 2, denominator: 3,
    unroundedSuccessRatePercent: 200 / 3, roundedSuccessRatePercent: 66.7, integerScore: 67,
    integerRoundingDelta: 0.3, roundingRule: 'Math.round_non_negative_half_up' });
  assert.equal(output.nodes[0].explanation, 'RETAINED_TCP_SUCCESS_PERCENTAGE');
  assert.equal(output.nodes[1].score, null);
  assert.equal(output.nodes[1].samplesUntilScored, 3);
  assert.equal(output.nodes[1].samplesUntilTrend, 6);
  assert.equal(output.nodes[1].explanation, 'INSUFFICIENT_MEASURED_SAMPLES');
  assert.equal(output.nodes[0].trend.explanation, 'INSUFFICIENT_TREND_SAMPLES');
  assert.equal(output.method.regionalObservationsAffectScore, false);
  assert.equal(output.method.latencyAffectsScore, false);
  assert.doesNotMatch(JSON.stringify(output), /password|server|endpoint/);
});

test('trend sample guidance reaches zero at the existing comparison minimum', () => {
  const history = Array.from({ length: 6 }, (_, index) => ({
    t: new Date(now - (5 - index) * 60_000).toISOString(), ok: index < 3 ? 0 : 1, ms: 10,
  }));
  const output = explainHealthScores(buildHealthTrends([{ id: 'six-samples', history }], 7, now));
  assert.equal(output.nodes[0].samplesUntilTrend, 0);
  assert.notEqual(output.nodes[0].trend.deltaPercentagePoints, null);
});

test('measured sample share excludes skipped and invalid retained entries and is unknown for oversized history', () => {
  const mixed = buildHealthTrends([{ id: 'mixed', history: [
    { t: new Date(now - 3000).toISOString(), ok: 1, ms: 10 },
    { t: new Date(now - 2000).toISOString(), ok: 1, reason: 'udp_unsupported' },
    { t: new Date(now - 1000).toISOString(), ok: 'invalid', ms: 10 },
  ] }], 7, now);
  assert.equal(explainHealthScores(mixed).nodes[0].measuredSampleSharePercent, 33.3);
  assert.equal(explainHealthScores(mixed).nodes[0].invalidSampleSharePercent, 33.3);
  assert.equal(explainHealthScores(mixed).nodes[0].skippedSampleSharePercent, 33.3);
  const oversized = buildHealthTrends([{ id: 'large', history: [], history_oversized: 1 }], 7, now);
  assert.equal(explainHealthScores(oversized).nodes[0].measuredSampleSharePercent, null);
  assert.equal(explainHealthScores(oversized).nodes[0].invalidSampleSharePercent, null);
  assert.equal(explainHealthScores(oversized).nodes[0].skippedSampleSharePercent, null);
});

test('skipped sample share distinguishes measured, skipped and empty histories', () => {
  const [measured, skipped] = explainHealthScores(report()).nodes;
  assert.equal(measured.skippedSampleSharePercent, 0);
  assert.equal(skipped.skippedSampleSharePercent, 100);
  const empty = buildHealthTrends([{ id: 'empty', history: [] }], 7, now);
  assert.equal(explainHealthScores(empty).nodes[0].skippedSampleSharePercent, null);
});

test('score explanation uses the same rounded success percentage as health trends', () => {
  const history = Array.from({ length: 11 }, (_, index) => ({ t: new Date(now).toISOString(), ok: index < 5 }));
  const result = explainHealthScores(buildHealthTrends([{ id: 'rounded', history }], 7, now));
  assert.equal(result.nodes[0].evidence.successRatePercent, 45.5);
  assert.equal(result.nodes[0].score, 46);
  assert.equal(result.nodes[0].scoreDerivation.unroundedSuccessRatePercent, 500 / 11 * 1);
  assert.equal(result.nodes[0].scoreDerivation.integerRoundingDelta, 0.5);
  assert.equal(result.method.expression, 'round(round(successes / samples * 1000) / 10)');
  assert.equal(result.snapshotSummary, null);
  assert.equal(result.nodes[0].snapshotComparison, null);
  assert.equal(result.nodes[0].snapshotHistory, null);
});

test('snapshot comparisons use only the most recent strictly earlier report with matching node and window', () => {
  const hour = SCORE_SNAPSHOT_LIMITS.minimumIntervalMs;
  const baseline = now - 2 * hour;
  const snapshot = (at: number, score: number, windowDays = 7) => ({ nodeId: 'measured', samples: 4,
    coverage: 'measured', score, at, observedThrough: at - 1000, windowDays });
  const state = { version: 1, snapshots: [snapshot(now - 3 * hour, 100), snapshot(baseline, 0),
    snapshot(now - hour, 75, 1), { ...snapshot(now, 50), observedThrough: now }, snapshot(now + hour, 25)] };
  const history = scoreSnapshotReport(state, ['skipped', 'measured'], now + hour);
  const original = structuredClone(history);
  const output = explainHealthScores(report(), history);
  assert.deepEqual(output.nodes[0].snapshotComparison, { state: 'higher', previousObservedThrough: baseline - 1000,
    observationIntervalMs: now - (baseline - 1000),
    previousScore: 0, previousSamples: 4, sampleDelta: -1, scoreDelta: 67, evidenceDelta: null });
  assert.deepEqual(output.nodes[0].snapshotHistory, { priorSnapshots: 2, scoredSnapshots: 2,
    minimumScore: 0, maximumScore: 100, consecutiveDrops: 0, consecutiveGains: 1 });
  assert.equal(output.nodes[1].snapshotComparison, null);
  assert.deepEqual(output.nodes[1].snapshotHistory, { priorSnapshots: 0, scoredSnapshots: 0,
    minimumScore: null, maximumScore: null, consecutiveDrops: 0, consecutiveGains: 0 });
  assert.equal(output.snapshotSummary?.noBaseline, 1);
  assert.deepEqual(history, original);
  const oneDay = explainHealthScores(buildHealthTrends([{ id: 'measured', history: [] }], 1, now), history);
  assert.equal(oneDay.nodes[0].snapshotComparison?.previousScore, 75);
  assert.equal(oneDay.nodes[0].snapshotComparison?.observationIntervalMs, now - (now - hour - 1000));
  assert.equal(oneDay.nodes[0].snapshotComparison?.scoreDelta, null);
  assert.deepEqual(oneDay.nodes[0].snapshotHistory, { priorSnapshots: 1, scoredSnapshots: 1,
    minimumScore: 75, maximumScore: 75, consecutiveDrops: 0, consecutiveGains: 0 });
});

test('snapshot streaks end at ties, reversals or missing scores while ranges use all prior scores', () => {
  const summarize = (...scores: Array<number | null>) => {
    const snapshots = scores.map((score, index) => {
      const at = now - (index + 1) * SCORE_SNAPSHOT_LIMITS.minimumIntervalMs;
      return { nodeId: 'measured', at, observedThrough: at, windowDays: 7, score,
        samples: score === null ? 1 : 12, coverage: score === null ? 'insufficient' : 'measured' };
    });
    const history = scoreSnapshotReport({ version: 1, snapshots: snapshots.reverse() }, ['measured'], now);
    return explainHealthScores(report(), history).nodes[0].snapshotHistory;
  };
  assert.deepEqual(summarize(75, 83, 83, 100), { priorSnapshots: 4, scoredSnapshots: 4,
    minimumScore: 75, maximumScore: 100, consecutiveDrops: 2, consecutiveGains: 0 });
  assert.deepEqual(summarize(50, 25, 33, 0), { priorSnapshots: 4, scoredSnapshots: 4,
    minimumScore: 0, maximumScore: 50, consecutiveDrops: 0, consecutiveGains: 2 });
  assert.deepEqual(summarize(75, null, 100), { priorSnapshots: 3, scoredSnapshots: 2,
    minimumScore: 75, maximumScore: 100, consecutiveDrops: 1, consecutiveGains: 0 });
  assert.deepEqual(summarize(null, null), { priorSnapshots: 2, scoredSnapshots: 0,
    minimumScore: null, maximumScore: null, consecutiveDrops: 0, consecutiveGains: 0 });
  assert.equal(summarize(null, 100)?.consecutiveDrops, 0);
  assert.equal(summarize(67, 100)?.consecutiveDrops, 0);
});

test('ten retained prior snapshots can contribute ten steps and exclude the current cached observation', () => {
  const snapshots = Array.from({ length: 11 }, (_, index) => {
    const at = now - (index + 1) * SCORE_SNAPSHOT_LIMITS.minimumIntervalMs;
    return { nodeId: 'measured', at, observedThrough: at, windowDays: 7, samples: 10,
      coverage: 'measured', score: index === 10 ? 100 : 90 - index * 10 };
  });
  const trends = buildHealthTrends([{ id: 'measured', history: [1, 1, 1].map(ok => ({ t: new Date(now).toISOString(), ok })) }], 7, now);
  const history = scoreSnapshotReport({ version: 1, snapshots }, ['measured'], now);
  assert.deepEqual(explainHealthScores(trends, history).nodes[0].snapshotHistory, { priorSnapshots: 10, scoredSnapshots: 10,
    minimumScore: 0, maximumScore: 90, consecutiveDrops: 0, consecutiveGains: 10 });
  const captured = captureScoreSnapshots({ version: 1, snapshots }, trends, now);
  const refreshed = scoreSnapshotReport(captured.state, ['measured'], now);
  assert.equal(captured.captured, 1);
  assert.deepEqual(explainHealthScores(trends, refreshed).nodes[0].snapshotHistory, { priorSnapshots: 9, scoredSnapshots: 9,
    minimumScore: 10, maximumScore: 90, consecutiveDrops: 0, consecutiveGains: 9 });
});

test('snapshot summary separates integer score changes from changes in evidence and missing baselines', () => {
  const earlier = now - SCORE_SNAPSHOT_LIMITS.minimumIntervalMs;
  const rows = (at: number, samples: number[][]) => samples.map((values, index) => ({ id: `node-${index}`,
    history: values.map(ok => ({ t: new Date(at).toISOString(), ok })) }));
  const previous = buildHealthTrends(rows(earlier, [[0, 0, 0], [1, 1, 1], [0, 0, 0], [1], [0, 0, 0], []]), 7, earlier);
  const current = buildHealthTrends(rows(now, [[0, 0, 1], [0, 0, 0], [0, 0, 0, 0], [0, 0, 0], [1], [], [1, 1, 1]]), 7, now);
  const { state } = captureScoreSnapshots(null, previous, earlier);
  const history = scoreSnapshotReport(state, current.nodes.map(node => node.id), now);
  const output = explainHealthScores(current, history);
  assert.deepEqual(output.snapshotSummary, { higher: 1, lower: 1, unchanged: 1, newlyScored: 1,
    noLongerScored: 1, bothUnscored: 1, noBaseline: 1 });
  assert.deepEqual(output.nodes.map(node => node.snapshotComparison?.scoreDelta), [33, -100, 0, null, null, null, undefined]);
  assert.equal(output.nodes[2].snapshotComparison?.sampleDelta, 1);
  assert.deepEqual(output.nodes.map(node => node.score), current.nodes.map(node => node.score));
  const empty = explainHealthScores(buildHealthTrends([], 7, now), scoreSnapshotReport(state, [], now));
  assert.equal(Object.values(empty.snapshotSummary!).reduce((total, count) => total + count, 0), 0);
});

test('explicit snapshots persist across JSON restart and enforce hourly capture without read mutation', () => {
  const first = captureScoreSnapshots(undefined, report(), now);
  assert.equal(first.captured, 2);
  assert.deepEqual(first.state.snapshots.find(item => item.nodeId === 'measured') && {
    successes: first.state.snapshots.find(item => item.nodeId === 'measured')!.successes,
    failures: first.state.snapshots.find(item => item.nodeId === 'measured')!.failures,
  }, { successes: 2, failures: 1 });
  const state = JSON.parse(JSON.stringify(first.state));
  const original = JSON.stringify(state);
  const read = scoreSnapshotReport(state, ['measured'], now);
  assert.equal(read.nodes[0].snapshots[0].score, 67);
  assert.equal(JSON.stringify(state), original);
  assert.equal(captureScoreSnapshots(state, report(now + 1000), now + 1000).captured, 0);
  const later = now + SCORE_SNAPSHOT_LIMITS.minimumIntervalMs;
  const next = captureScoreSnapshots(state, report(later), later);
  assert.equal(next.captured, 2);
  assert.equal(scoreSnapshotReport(next.state, ['measured'], later).nodes[0].snapshots.length, 2);
  assert.throws(() => captureScoreSnapshots(state, report(now - 300001), now), /最新/);
  assert.throws(() => captureScoreSnapshots(state, report(now + 1), now), /最新/);
});

test('score snapshot evidence is validated and reports count and rate deltas', () => {
  const baseline = captureScoreSnapshots(undefined, report(), now).state;
  const later = now + SCORE_SNAPSHOT_LIMITS.minimumIntervalMs;
  const current = buildHealthTrends([{ id: 'measured', history: [0, 0, 0].map(ok => ({
    t: new Date(later - 1000).toISOString(), ok,
  })) }], 7, later);
  const history = scoreSnapshotReport(baseline, ['measured'], later);
  const comparison = explainHealthScores(current, history).nodes[0].snapshotComparison;
  assert.deepEqual(comparison?.evidenceDelta, { successes: -2, failures: 2, successRatePercentagePoints: -66.67 });

  const saved = baseline.snapshots.find(item => item.nodeId === 'measured')!;
  const malformed = [
    { ...saved, successes: 1 },
    { ...saved, successes: 1, failures: 1 },
    { ...saved, successes: 3, failures: 0 },
    { ...saved, successes: 2, failures: 1, score: 66 },
  ];
  for (const value of malformed) {
    assert.equal(normalizeScoreSnapshots({ version: 1, snapshots: [value] }, now).snapshots.length, 0);
  }
});

test('legacy v1 snapshots remain usable but never claim evidence deltas', () => {
  const at = now - SCORE_SNAPSHOT_LIMITS.minimumIntervalMs;
  const legacy = { version: 1, snapshots: [{ nodeId: 'measured', score: 67, samples: 3,
    coverage: 'measured', at, observedThrough: at, windowDays: 7 }] };
  const read = normalizeScoreSnapshots(legacy, now);
  assert.equal(read.snapshots.length, 1);
  assert.equal(Object.hasOwn(read.snapshots[0], 'successes'), false);
  const comparison = explainHealthScores(report(), scoreSnapshotReport(read, ['measured'], now)).nodes[0].snapshotComparison;
  assert.equal(comparison?.previousScore, 67);
  assert.equal(comparison?.evidenceDelta, null);
});

test('normalization bounds retention, nodes, samples, versions and per-node history while stripping unknown fields', () => {
  const value = captureScoreSnapshots(undefined, report(), now).state.snapshots[0];
  const entries = Array.from({ length: 11 }, (_, index) => ({ ...value, at: now - index * 3600000,
    observedThrough: now - index * 3600000, password: 'PRIVATE' }));
  const normalized = normalizeScoreSnapshots({ version: 1, snapshots: entries }, now);
  assert.equal(normalized.snapshots.length, 10);
  assert.doesNotMatch(JSON.stringify(normalized), /PRIVATE|password/);
  assert.equal(normalizeScoreSnapshots({ version: 2, snapshots: entries }, now).snapshots.length, 0);
  assert.equal(normalizeScoreSnapshots({ version: 1, snapshots: Array(501).fill(value) }, now).snapshots.length, 0);
  assert.equal(normalizeScoreSnapshots({ version: 1, snapshots: [{ ...value, score: 101 }, { ...value, at: now + 1 }] }, now).snapshots.length, 0);
  const nodes = Array.from({ length: 101 }, (_, index) => ({ ...value, nodeId: 'node-' + index }));
  assert.equal(normalizeScoreSnapshots({ version: 1, snapshots: nodes }, now).snapshots.length, 100);
  assert.equal(normalizeScoreSnapshots({ version: 1, snapshots: [value] }, now + SCORE_SNAPSHOT_LIMITS.retentionMs).snapshots.length, 0);
  assert.throws(() => scoreSnapshotReport(normalized, ['measured', 'measured'], now), /节点选择/);
});

const retentionSnapshot = (nodeId: string, at: number) => ({ nodeId, score: 67, samples: 3,
  coverage: 'measured', at, observedThrough: at, windowDays: 7 });

test('snapshot retention preview applies the exact age boundary and returns confirmation-ready removals', async () => {
  const cutoff = now - 7 * 86_400_000;
  const input = { version: 1, snapshots: [retentionSnapshot('older', cutoff - 1), retentionSnapshot('boundary', cutoff),
    retentionSnapshot('newer', cutoff + 1)] };
  const original = structuredClone(input);
  const preview = await previewScoreSnapshotRetention(input, { maxAgeDays: 7, keepPerNode: 10 }, now);
  assert.equal(preview.sourceSnapshots, 3);
  assert.equal(preview.retainedSnapshots, 1);
  assert.equal(preview.removedSnapshots, 2);
  assert.deepEqual(preview.removedBy, { age: 2, perNodeLimit: 0 });
  assert.deepEqual(preview.removals, [
    { nodeId: 'boundary', at: cutoff, reason: 'age' },
    { nodeId: 'older', at: cutoff - 1, reason: 'age' },
  ]);
  assert.deepEqual(input, original);
  assert.match(preview.fingerprint, /^[a-f0-9]{64}$/);
});

test('snapshot retention keeps newest rows per node deterministically and distinguishes removal reasons', async () => {
  const input = { version: 1, snapshots: [
    retentionSnapshot('node-a', now - 3 * 3_600_000),
    retentionSnapshot('node-a', now - 2 * 3_600_000),
    retentionSnapshot('node-a', now - 3_600_000),
    retentionSnapshot('node-b', now - 9 * 86_400_000),
  ] };
  const preview = await previewScoreSnapshotRetention(input, { maxAgeDays: 7, keepPerNode: 2 }, now);
  assert.equal(preview.retainedSnapshots, 2);
  assert.deepEqual(preview.removedBy, { age: 1, perNodeLimit: 1 });
  assert.deepEqual(preview.removals, [
    { nodeId: 'node-a', at: now - 3 * 3_600_000, reason: 'perNodeLimit' },
    { nodeId: 'node-b', at: now - 9 * 86_400_000, reason: 'age' },
  ]);
  const applied = await applyScoreSnapshotRetention(input, { maxAgeDays: 7, keepPerNode: 2,
    fingerprint: preview.fingerprint, confirmed: true }, now);
  assert.equal(applied.removedSnapshots, 2);
  assert.deepEqual(applied.state.snapshots.map(item => [item.nodeId, item.at]), [
    ['node-a', now - 3_600_000], ['node-a', now - 2 * 3_600_000],
  ]);
});

test('snapshot retention refuses malformed state and policy values instead of silently pruning', async () => {
  const valid = { version: 1, snapshots: [retentionSnapshot('node-a', now)] };
  await assert.rejects(previewScoreSnapshotRetention({ ...valid, snapshots: [{ ...valid.snapshots[0], score: 101 }] },
    { maxAgeDays: 7, keepPerNode: 2 }, now), /存储损坏/);
  for (const policy of [
    { maxAgeDays: 1, keepPerNode: 2 },
    { maxAgeDays: '7', keepPerNode: 2 },
    { maxAgeDays: [7], keepPerNode: 2 },
    { maxAgeDays: 7, keepPerNode: 0 },
    { maxAgeDays: 7, keepPerNode: 11 },
    { maxAgeDays: 7, keepPerNode: 2, extra: true },
  ]) {
    await assert.rejects(previewScoreSnapshotRetention(valid, policy, now), /保留策略无效/);
  }
});

test('snapshot retention apply requires a matching fresh fingerprint and explicit confirmation', async () => {
  const input = { version: 1, snapshots: [retentionSnapshot('node-a', now)] };
  const policy = { maxAgeDays: 14, keepPerNode: 5 };
  const preview = await previewScoreSnapshotRetention(input, policy, now);
  await assert.rejects(applyScoreSnapshotRetention(input, { ...policy, fingerprint: preview.fingerprint,
    confirmed: false }, now), /确认无效/);
  const changed = { version: 1, snapshots: [...input.snapshots, retentionSnapshot('node-b', now - 1000)] };
  await assert.rejects(applyScoreSnapshotRetention(changed, { ...policy, fingerprint: preview.fingerprint,
    confirmed: true }, now), /预览已变更/);
  await assert.rejects(applyScoreSnapshotRetention(input, { ...policy, fingerprint: '0'.repeat(64),
    confirmed: true }, now), /预览已变更/);
  await assert.rejects(applyScoreSnapshotRetention(input, { ...policy, fingerprint: preview.fingerprint,
    confirmed: true }, now + 14 * 86_400_000), /预览已变更/);
});

test('snapshot retention confirmed no-op returns a detached unchanged state', async () => {
  const input = { version: 1, snapshots: [retentionSnapshot('node-a', now)] };
  const policy = { maxAgeDays: 30, keepPerNode: 10 };
  const preview = await previewScoreSnapshotRetention(input, policy, now);
  const original = structuredClone(input);
  const result = await applyScoreSnapshotRetention(input, { ...policy, fingerprint: preview.fingerprint,
    confirmed: true }, now);
  assert.equal(result.applied, true);
  assert.equal(result.changed, false);
  assert.equal(result.removedSnapshots, 0);
  assert.deepEqual(result.state, original);
  result.state.snapshots[0].score = 0;
  assert.deepEqual(input, original);
});
