import assert from 'node:assert/strict';
import test from 'node:test';
import { exportScoreSnapshotComparison, parseScoreSnapshotComparisonExportQuery } from '../src/score-snapshot-export.ts';
import { PublicError, sha256 } from '../src/util.ts';

const now = Date.parse('2026-12-12T12:00:00Z');
const measured = (nodeId: string, at: number, windowDays: 1 | 7, successes: number, samples = 4) => ({ nodeId,
  score: Math.round(Math.round(successes * 1000 / samples) / 10), samples, successes, failures: samples - successes,
  coverage: 'measured', at, observedThrough: at - 1000, windowDays });

test('snapshot comparison query applies defaults and validates bounded filters and UTC cutoffs', () => {
  assert.deepEqual(parseScoreSnapshotComparisonExportQuery(new URLSearchParams()), {
    ids: null, days: null, currentBefore: null, previousBefore: null, format: 'json' });
  assert.deepEqual(parseScoreSnapshotComparisonExportQuery(new URLSearchParams({ ids: 'node-a,node_b', days: '7',
    currentBefore: '2026-12-12T12:00:00Z', previousBefore: '2026-12-11T12:00:00.125Z', format: 'csv' })), {
    ids: ['node-a', 'node_b'], days: 7, currentBefore: now, previousBefore: now - 86_399_875, format: 'csv' });
  for (const params of [
    new URLSearchParams('format=json&format=csv'),
    new URLSearchParams('ids=node-a,node-a'),
    new URLSearchParams('ids=node-a,,node-b'),
    new URLSearchParams('days=3'),
    new URLSearchParams('currentBefore=2026-02-30T00:00:00Z'),
    new URLSearchParams('previousBefore=2026-12-11T00:00:00Z'),
    new URLSearchParams('unknown=value'),
  ]) assert.throws(() => parseScoreSnapshotComparisonExportQuery(params), PublicError);
});

test('UTC cutoff parser accepts supported fractional-second widths and rejects impossible dates', () => {
  for (const fraction of ['.0', '.00', '.000']) {
    assert.equal(parseScoreSnapshotComparisonExportQuery(new URLSearchParams({
      currentBefore: `2026-12-12T12:00:00${fraction}Z`, previousBefore: '2026-12-11T12:00:00Z',
    })).currentBefore, now);
  }
  assert.throws(() => parseScoreSnapshotComparisonExportQuery(new URLSearchParams({
    currentBefore: '2026-02-30T12:00:00.0Z', previousBefore: '2026-02-28T12:00:00Z',
  })), PublicError);
});

test('comparison pairs the latest same-window snapshots and reports evidence-based rate and score changes', async () => {
  const baselineAt = now - 86_400_000;
  const state = { version: 1, snapshots: [measured('node-a', baselineAt, 7, 2), measured('node-a', now, 7, 4),
    measured('node-a', now - 7_200_000, 1, 1)] };
  const query = parseScoreSnapshotComparisonExportQuery(new URLSearchParams());
  const output = await exportScoreSnapshotComparison(state, query, now);
  const report = JSON.parse(output.text);
  const week = report.nodes.find((node: { windowDays: number }) => node.windowDays === 7);
  const day = report.nodes.find((node: { windowDays: number }) => node.windowDays === 1);
  assert.equal(week.current.score, 100);
  assert.equal(week.baseline.score, 50);
  assert.equal(week.comparison.scoreState, 'higher');
  assert.equal(week.comparison.scoreDelta, 50);
  assert.equal(week.comparison.successRateEvidenceStatus, 'available');
  assert.equal(week.comparison.successRateDeltaPercentagePoints, 50);
  assert.equal(day.baseline, null);
  assert.equal(day.baselineStatus, 'missing_comparable_baseline');
  assert.equal(day.comparison.scoreState, 'noBaseline');
  assert.equal(output.bytes, new TextEncoder().encode(output.text).byteLength);
  assert.equal(output.sha256, await sha256(output.text));
  assert.equal(output.contentType, 'application/json; charset=utf-8');
  assert.equal(output.filename, 'subhub-score-snapshot-comparison.json');
  assert.doesNotMatch(output.text, /password|server|endpoint/);
});

test('explicit UTC cutoffs choose historical snapshots and legacy evidence is never inferred from scores', async () => {
  const baselineAt = now - 86_400_000;
  const state = { version: 1, snapshots: [
    measured('node-a', baselineAt, 7, 1),
    { nodeId: 'node-a', score: 75, samples: 4, coverage: 'measured', at: now, observedThrough: now - 1000, windowDays: 7 },
  ] };
  const query = parseScoreSnapshotComparisonExportQuery(new URLSearchParams({ days: '7',
    currentBefore: '2026-12-12T12:00:00Z', previousBefore: '2026-12-11T12:00:00Z' }));
  const result = JSON.parse((await exportScoreSnapshotComparison(state, query, now)).text).nodes[0];
  assert.equal(result.current.score, 75);
  assert.equal(result.current.evidence.status, 'unavailable_legacy_record');
  assert.equal(result.current.evidence.successRatePercent, null);
  assert.equal(result.comparison.successRateEvidenceStatus, 'legacy_evidence_unavailable');
  assert.equal(result.comparison.successRateDeltaPercentagePoints, null);
});

test('CSV neutralizes formula-like node identifiers and exports explicit missing-baseline state', async () => {
  const state = { version: 1, snapshots: [measured('-SUM', now, 7, 3)] };
  const query = parseScoreSnapshotComparisonExportQuery(new URLSearchParams('format=csv'));
  const output = await exportScoreSnapshotComparison(state, query, now);
  assert.match(output.text, /"'-SUM"/);
  assert.match(output.text, /missing_comparable_baseline/);
  assert.match(output.text, /unavailable|available/);
  assert.equal(output.contentType, 'text/csv; charset=utf-8');
});
