import assert from 'node:assert/strict';
import test from 'node:test';
import { buildHealthTrends } from '../src/health-trends.ts';
import { captureScoreSnapshots, explainHealthScores, normalizeScoreSnapshots, scoreSnapshotReport, SCORE_SNAPSHOT_LIMITS } from '../src/score-explanations.ts';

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
  assert.equal(result.method.expression, 'round(round(successes / samples * 1000) / 10)');
  assert.equal(result.snapshotSummary, null);
  assert.equal(result.nodes[0].snapshotComparison, null);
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
    previousScore: 0, previousSamples: 4, sampleDelta: -1, scoreDelta: 67 });
  assert.equal(output.nodes[1].snapshotComparison, null);
  assert.equal(output.snapshotSummary?.noBaseline, 1);
  assert.deepEqual(history, original);
  const oneDay = explainHealthScores(buildHealthTrends([{ id: 'measured', history: [] }], 1, now), history);
  assert.equal(oneDay.nodes[0].snapshotComparison?.previousScore, 75);
  assert.equal(oneDay.nodes[0].snapshotComparison?.scoreDelta, null);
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
