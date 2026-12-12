import assert from 'node:assert/strict';
import test from 'node:test';
import { buildHealthReport, healthReport, healthReportText } from '../src/health-report';
import { buildHealthTrends } from '../src/health-trends';
import type { Env } from '../src/types';

const now = Date.parse('2026-12-12T12:00:00Z');
const sample = (ok: number) => ({ t: '2026-12-12T10:00:00Z', ok, ms: 42 });

test('health report retains evidence scope and never claims healthy for missing samples or platform skips', () => {
  const report = buildHealthReport(buildHealthTrends([{ id: 'SECRET_ID', history: [{ ...sample(1), reason: 'udp_unsupported' }] }], 7, now));
  assert.equal(report.status, 'unknown');
  assert.equal(report.statistics.successRatePercent, null);
  assert.equal(report.coverage.skippedSamples, 1);
  assert.equal(report.coverage.completeInventory, false);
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
  assert.deepEqual(report.recommendations, ['REVIEW_FAILED_TCP_CHECKS', 'REVIEW_DECLINING_NODES']);
  assert.equal(report.buckets.length, 1);
  assert.doesNotMatch(JSON.stringify(report), /PRIVATE_NODE/);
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
