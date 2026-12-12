import assert from 'node:assert/strict';
import test from 'node:test';
import { buildHealthReport, healthReport, healthReportText } from '../src/health-report';
import { buildHealthTrends } from '../src/health-trends';
import type { Env } from '../src/types';

const now = Date.parse('2026-12-12T12:00:00Z');
const sample = (ok: number, index = 0) => ({ t: new Date(Date.parse('2026-12-12T10:00:00Z') + index * 20 * 60_000).toISOString(), ok, ms: 42 });

test('health report retains evidence scope and never claims healthy for missing samples or platform skips', () => {
  const report = buildHealthReport(buildHealthTrends([{ id: 'SECRET_ID', history: [{ ...sample(1), reason: 'udp_unsupported' }] }], 7, now));
  assert.equal(report.status, 'unknown');
  assert.equal(report.statistics.successRatePercent, null);
  assert.equal(report.coverage.skippedSamples, 1);
  assert.equal(report.coverage.completeInventory, false);
  assert.equal(report.forecast.projectedNodes, 0);
  assert.equal(report.forecast.states.unknown, 1);
  assert.deepEqual(report.recommendations, ['COLLECT_MORE_OBSERVATIONS', 'REVIEW_UNSUPPORTED_PROBES']);
  assert.doesNotMatch(JSON.stringify(report) + healthReportText(report), /SECRET_ID|password|server/);
  assert.match(healthReportText(report), /Success rate: unknown/);
});

test('health report summarizes retained failures, trends and daily observations without node identity', () => {
  const trends = buildHealthTrends([{ id: 'PRIVATE_NODE', history: [1, 1, 1, 0, 0, 0, 0].map(sample) }], 1, now);
  const report = buildHealthReport(trends);
  assert.equal(report.status, 'degraded');
  assert.equal(report.coverage.measuredNodes, 1);
  assert.equal(report.statistics.samples, 7);
  assert.equal(report.statistics.decliningNodes, 1);
  assert.equal(report.forecast.projectedNodes, 1);
  assert.equal(report.forecast.states.declining, 1);
  assert.equal(report.forecast.meanProjectedSuccessRatePercent, 0);
  assert.deepEqual(report.recommendations, ['REVIEW_FAILED_TCP_CHECKS', 'REVIEW_DECLINING_NODES']);
  assert.equal(report.buckets.length, 1);
  assert.doesNotMatch(JSON.stringify(report), /PRIVATE_NODE/);
});

test('health report forecast aggregates only usable per-node projections and stays bounded', () => {
  const trends = buildHealthTrends([
    { id: 'private-a', history: [1, 1, 1, 0, 0, 0].map(sample) },
    { id: 'private-b', history: [sample(1)] },
  ], 1, now);
  const report = buildHealthReport(trends);
  assert.deepEqual(report.forecast, { scope: 'measured_nodes_in_selected_page', horizonHours: 24,
    method: 'damped_recent_trend', confidenceBasis: 'per_node_sample_count', projectedNodes: 1,
    staleEvidenceNodes: 0, states: { unknown: 1, stable: 0, improving: 0, declining: 1 }, meanProjectedSuccessRatePercent: 0, reportOnly: true });
  assert.doesNotMatch(JSON.stringify(report) + healthReportText(report), /private-[ab]/);
});

test('health report identifies stale prediction evidence separately from insufficient samples', () => {
  const trends = buildHealthTrends([{ id: 'old-evidence', history: Array.from({ length: 6 }, (_, index) => ({
    t: new Date(now - (index + 2) * 86_400_000).toISOString(), ok: 1, ms: 42,
  })) }], 7, now);
  const report = buildHealthReport(trends);
  assert.equal(report.forecast.states.unknown, 1);
  assert.equal(report.forecast.staleEvidenceNodes, 1);
  assert.equal(report.forecast.projectedNodes, 0);
});

test('health report compares adjacent sampled UTC days without inventing missing-day changes', () => {
  const history = [
    ...[1, 1, 0].map((ok, index) => ({ t: new Date(Date.parse('2026-12-10T12:00:00Z') + index * 60_000).toISOString(), ok, ms: 42 })),
    ...[1, 1, 1].map((ok, index) => ({ t: new Date(Date.parse('2026-12-11T12:00:00Z') + index * 60_000).toISOString(), ok, ms: 42 })),
  ];
  const trends = buildHealthTrends([{ id: 'private-daily-node', history }], 7, now);
  const report = buildHealthReport(trends);
  assert.deepEqual(report.dailyChange, { previousDay: '2026-12-10', latestDay: '2026-12-11',
    successRateDeltaPercentagePoints: 33.3, sampleDelta: 0, reportOnly: true });
  assert.match(healthReportText(report), /Daily change: 2026-12-10 to 2026-12-11/);
  assert.doesNotMatch(JSON.stringify(report) + healthReportText(report), /private-daily-node/);

  const withGap = buildHealthTrends([{ id: 'private-gap-node', history: [
    ...history.slice(0, 3), ...[1, 1, 1].map((ok, index) => ({ t: new Date(Date.parse('2026-12-12T12:00:00Z') + index * 60_000).toISOString(), ok, ms: 42 })),
  ] }], 7, now);
  assert.equal(buildHealthReport(withGap).dailyChange, null);
});

test('health report delegates bounded trend selection, shares cached read and validates format before D1', async () => {
  let reads = 0;
  const env = { DB: { prepare(query: string) {
    assert.doesNotMatch(query, /SELECT \*|detail|server|password/);
    const statement = { bind: (..._values: unknown[]) => statement, all: async () => {
      reads++;
      return { results: [{ id: 'node-a', history: JSON.stringify([sample(1), sample(1), sample(1)]) },
        { id: 'node-b', history: '[]' }] };
    } };
    return statement;
  } } } as unknown as Env;
  const report = await healthReport(env, new URL('https://panel.invalid/api/health/report?format=text&limit=1'), now);
  assert.equal(report.format, 'text');
  assert.equal(report.report.nextCursor, 'node-a');
  assert.equal(report.report.coverage.selectedNodes, 1);
  assert.equal(report.report.status, 'healthy');
  assert.equal(reads, 1);
  for (const query of ['format=html', 'format=', 'format=json&format=text', 'format=json&unknown=x', 'days=90', 'ids=a&limit=1']) {
    await assert.rejects(healthReport(env, new URL('https://panel.invalid/api/health/report?' + query), now));
  }
  assert.equal(reads, 1);
});
