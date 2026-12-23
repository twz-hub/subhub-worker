import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { buildHealthTrends, healthTrends, predictNodeHealth } from '../src/health-trends.ts';
import type { Env } from '../src/types.ts';

const now = Date.parse('2026-12-12T12:00:00Z');
const observation = (ok: number, hour = 10, reason = '') => ({ t: `2026-12-12T${String(hour).padStart(2, '0')}:00:00Z`, ok, ms: 100, reason });

test('trend scores measured evidence, exposes insufficient samples and never scores platform skips', () => {
  const report = buildHealthTrends([
    { id: 'measured', history: [0, 0, 0, 1, 1, 1].map((ok, index) => observation(ok, index + 1)) },
    { id: 'skipped', history: [observation(1, 10, 'udp_unsupported'), observation(0, 11, 'platform_restricted')] },
    { id: 'small', history: [observation(1)] },
  ], 7, now);
  assert.equal(report.nodes[0].score, 50);
  assert.deepEqual(report.nodes[0].trend, { direction: 'improving', deltaPercentagePoints: 100 });
  assert.equal(report.nodes[1].score, null);
  assert.equal(report.nodes[1].coverage.skippedSamples, 2);
  assert.equal(report.nodes[2].coverage.state, 'insufficient');
  assert.equal(report.summary.samples, 7);
  assert.equal(report.buckets.length, 7);
  assert.equal(report.buckets[6].samples, 7);
});

test('health prediction is bounded, damped and conservative', () => {
  const samples = [0, 0, 0, 1, 1, 1].map((ok, index) => ({ at: now - (5 - index) * 60 * 60_000, ok: Boolean(ok), latency: 100 }));
  const prediction = predictNodeHealth(samples, 100, now);
  assert.deepEqual(prediction, { state: 'improving', confidence: 'low', horizonHours: 24,
    evidenceSpanHours: 5, largestEvidenceGapHours: 1, latestEvidenceAgeHours: 0,
    projectedSuccessRatePercent: 100, basis: 'damped_recent_trend' });
  const conservative = predictNodeHealth(samples, -1000, now);
  assert.equal(conservative.projectedSuccessRatePercent, 85);
  assert.equal(predictNodeHealth(samples.slice(0, 5), 100).state, 'unknown');
  const staleSamples = samples.map(sample => ({ ...sample, at: now - 25 * 60 * 60 * 1000 }));
  assert.deepEqual(predictNodeHealth(staleSamples, 100, now), { state: 'unknown', confidence: 'none', horizonHours: 24,
    evidenceSpanHours: 0, largestEvidenceGapHours: 0, latestEvidenceAgeHours: 25,
    projectedSuccessRatePercent: null, basis: 'stale_evidence' });
  const freshBoundary = samples.map(sample => ({ ...sample, at: sample.at - 24 * 60 * 60 * 1000 }));
  assert.equal(predictNodeHealth(freshBoundary, 100, now).basis, 'damped_recent_trend');
  const clustered = samples.map((sample, index) => ({ ...sample, at: now - index * 60_000 }));
  assert.deepEqual(predictNodeHealth(clustered, 100, now), { state: 'unknown', confidence: 'none', horizonHours: 24,
    evidenceSpanHours: 0.1, largestEvidenceGapHours: 0, latestEvidenceAgeHours: 0,
    projectedSuccessRatePercent: null, basis: 'insufficient_time_span' });
  const oneHourBoundary = samples.map((sample, index) => ({ ...sample, at: now - (5 - index) * 12 * 60_000 }));
  assert.equal(predictNodeHealth(oneHourBoundary, 100, now).basis, 'damped_recent_trend');
  assert.equal(predictNodeHealth(samples.slice(0, 1), 100, now).evidenceSpanHours, 0);
  assert.equal(predictNodeHealth(samples.slice(0, 1), 100, now).largestEvidenceGapHours, null);
  assert.equal(predictNodeHealth(samples.slice(0, 1), 100, now).latestEvidenceAgeHours, 5);
  assert.equal(predictNodeHealth([], null, now).latestEvidenceAgeHours, null);
  assert.equal(predictNodeHealth([], null, now).largestEvidenceGapHours, null);
  assert.equal(predictNodeHealth([{ ...samples[5], at: now - 90_000 }], null, now).latestEvidenceAgeHours, 0);
  const uneven = [0, 1, 20].map(hours => ({ at: now - hours * 3_600_000, ok: true, latency: 100 }));
  assert.equal(predictNodeHealth(uneven, null, now).largestEvidenceGapHours, 19);
  const report = buildHealthTrends([{ id: 'forecast', history: [0, 0, 0, 1, 1, 1].map((ok, index) => observation(ok, index + 1)) }], 7, now);
  assert.equal(report.nodes[0].prediction.state, 'improving');
  assert.equal(report.scoring.prediction.reportOnly, true);
  assert.doesNotMatch(JSON.stringify(report.nodes[0].prediction), /server|password|url/);
});

test('bounded history ignores stale/future/malformed evidence and handles Shanghai legacy timestamps', () => {
  const samples = Array.from({ length: 50 }, () => observation(1));
  assert.equal(buildHealthTrends([{ id: 'a', history: samples }], 1, now).summary.samples, 40);
  const report = buildHealthTrends([{ id: 'a', history: JSON.stringify([
    { t: '2026-12-12 08:01:00', ok: 1, ms: 12 },
    { t: '2026-12-01T01:00:00Z', ok: 1 }, { t: '2026-12-13T00:00:00Z', ok: 1 },
    { t: '2026-02-30T12:00:00Z', ok: 1 }, { t: 'bad', ok: 1 }, { ...observation(1), ok: '1' },
  ]) }, { id: 'b', history: '{bad' }], 1, now);
  assert.equal(report.summary.samples, 1);
  assert.equal(report.summary.invalidSamples, 4);
  assert.equal(report.nodes[0].coverage.firstMeasuredAt, '2026-12-12T00:01:00.000Z');
});

test('custom UTC date windows include both selected days and exclude surrounding observations', () => {
  const rows = [{ id: 'bounded', history: [
    { t: '2026-12-09T23:59:59.999Z', ok: 1 },
    { t: '2026-12-10T00:00:00.000Z', ok: 1 },
    { t: '2026-12-11T12:00:00.000Z', ok: 0 },
    { t: '2026-12-12T00:00:00.000Z', ok: 1 },
  ] }];
  const report = buildHealthTrends(rows, 2, now, {
    fromAt: Date.parse('2026-12-10T00:00:00.000Z'), throughAt: Date.parse('2026-12-11T00:00:00.000Z'),
  });
  assert.deepEqual(report.buckets.map(bucket => [bucket.day, bucket.samples]), [['2026-12-10', 1], ['2026-12-11', 1]]);
  assert.equal(report.summary.samples, 2);
  assert.equal(report.window.days, 2);
  assert.equal(report.window.from, '2026-12-10T00:00:00.000Z');
  assert.equal(report.window.through, '2026-12-11T23:59:59.999Z');
});

test('real SQLite trend selection is bounded, paginated, credential-free and read-only', async t => {
  const database = new DatabaseSync(':memory:');
  t.after(() => database.close());
  database.exec(readFileSync(new URL('../migrations/0001_initial.sql', import.meta.url), 'utf8'));
  for (const id of ['a', 'b', 'c']) database.prepare(`INSERT INTO nodes(id,name,detail,type,server,port,fingerprint,history,created)
    VALUES(?,?,?,?,?,?,?,?,?)`).run(id, 'PRIVATE_NAME', '{"password":"PRIVATE_SECRET"}', 'trojan', 'PRIVATE_HOST', 443, id,
    id === 'c' ? 'x'.repeat(65_537) : JSON.stringify([observation(1)]), '2026-12-12');
  const sql: string[] = [];
  const env = { DB: { prepare(query: string) {
    sql.push(query);
    let bindings: any[] = [];
    const statement = { bind(...values: any[]) { bindings = values; return statement; },
      all: async () => ({ results: database.prepare(query).all(...bindings) }) };
    return statement;
  } } } as unknown as Env;
  const before = database.prepare('SELECT total_changes() AS n').get()!.n;
  const first = await healthTrends(env, new URL('https://panel.invalid/api/health/trends?limit=2'), now);
  assert.deepEqual(first.nodes.map(node => node.id), ['a', 'b']);
  assert.equal(first.nextCursor, 'b');
  const second = await healthTrends(env, new URL('https://panel.invalid/api/health/trends?limit=2&after=b'), now);
  assert.deepEqual(second.nodes.map(node => node.id), ['c']);
  assert.equal(second.nodes[0].coverage.historyOversized, true);
  const selected = await healthTrends(env, new URL('https://panel.invalid/api/health/trends?ids=c,a'), now);
  assert.deepEqual(selected.nodes.map(node => node.id), ['a', 'c']);
  database.prepare("UPDATE nodes SET country='JP',node_group='edge-east',disabled=1 WHERE id='c'").run();
  const changesAfterFixtureUpdate = database.prepare('SELECT total_changes() AS n').get()!.n;
  const dimensions = await healthTrends(env, new URL('https://panel.invalid/api/health/trends?country=JP&group=edge-east&disabled=true'), now);
  assert.deepEqual(dimensions.nodes.map(node => node.id), ['c']);
  assert.equal(dimensions.summary.nodeCount, 1);
  const intersected = await healthTrends(env, new URL('https://panel.invalid/api/health/trends?ids=a,c&country=JP'), now);
  assert.deepEqual(intersected.nodes.map(node => node.id), ['c']);
  const ranged = await healthTrends(env, new URL('https://panel.invalid/api/health/trends?from=2026-12-12&through=2026-12-12'), now);
  assert.equal(ranged.window.days, 1);
  assert.equal(ranged.window.through, '2026-12-12T23:59:59.999Z');
  assert.equal(database.prepare('SELECT total_changes() AS n').get()!.n, changesAfterFixtureUpdate);
  assert.doesNotMatch(JSON.stringify([first, second, selected, dimensions, intersected]), /PRIVATE|password|server/);
  assert.ok(sql.every(query => !/detail|name|server|SELECT \*/.test(query)));
});

test('invalid or unbounded selection is rejected before D1', async () => {
  const env = { DB: { prepare() { throw new Error('unexpected DB'); } } } as unknown as Env;
  for (const query of ['limit=101', 'limit=0', 'days=365', 'ids=', 'ids=a,a', 'ids=a&limit=1', 'after=',
    'days=7&days=1', 'from=2026-12-12', 'from=2026-12-12&through=2026-12-10',
    'from=2026-11-01&through=2026-12-12', 'from=2026-12-13&through=2026-12-14',
    'days=7&from=2026-12-10&through=2026-12-11', 'from=2026-12-10&through=2026-12-11&from=2026-12-10',
    'country=jp', 'group=%20edge', 'disabled=1',
    'unknown=x', 'ids=' + Array.from({ length: 101 }, (_, index) => 'id-' + index).join(',')]) {
    await assert.rejects(healthTrends(env, new URL('https://panel.invalid/api/health/trends?' + query), now), /健康趋势/);
  }
});
