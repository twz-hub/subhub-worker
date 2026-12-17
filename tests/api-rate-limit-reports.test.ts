import assert from 'node:assert/strict';
import test from 'node:test';
import { admitApiRequest } from '../src/api-rate-limits.ts';
import { apiRateLimitReportTrends, captureApiRateLimitReport, exportApiRateLimitReports,
  parseApiRateLimitReportQuery, parseApiRateLimitReportTrendQuery, queryApiRateLimitReports,
  readApiRateLimitReports } from '../src/api-rate-limit-reports.ts';
import { PublicError, sha256 } from '../src/util.ts';

const now = Date.parse('2026-12-17T12:00:00.000Z');

function capture(input: unknown, at: number, path = '/api/health/alerts') {
  const admitted = admitApiRequest(undefined, 'GET', path, 'a'.repeat(64), at);
  return captureApiRateLimitReport(input, input && typeof input === 'object' ? (input as any).sequence : 0,
    admitted.state, at);
}

test('report capture retains explicit redacted limiter windows with optimistic ordering', () => {
  const first = capture(undefined, now);
  assert.equal(first.result.id, 1);
  const alert = first.state.entries[0].classes.find(item => item.category === 'alert_match');
  assert.equal(alert?.count, 1);
  assert.equal(alert?.activeOwners, 1);
  assert.equal(first.state.entries[0].ownerSlotsRemaining, 127);
  assert.doesNotMatch(JSON.stringify(first), /a{64}|ownerKey|accountId/);
  assert.throws(() => captureApiRateLimitReport(first.state, 0, undefined, now + 1), /版本冲突/);
  const second = capture(first.state, now + 60_000);
  assert.equal(second.result.id, 2);
  assert.equal(second.result.classes, first.state.entries[0].classes.length);
});

test('report retention is bounded and corrupt persisted evidence cannot be overwritten', () => {
  let state: unknown;
  for (let index = 0; index < 130; index++) state = capture(state, now + index).state;
  const read = readApiRateLimitReports(state, now + 130);
  assert.equal(read.degraded, false);
  assert.equal(read.partial, true);
  assert.equal(read.state.entries.length, 128);
  assert.equal(read.state.entries[0].id, 3);
  assert.equal(read.state.sequence, 130);
  const corrupted = structuredClone(read.state) as any;
  corrupted.entries[0].classes[0].count++;
  const damaged = readApiRateLimitReports(corrupted, now + 130);
  assert.equal(damaged.degraded, true);
  assert.deepEqual(damaged.state.entries, []);
  assert.throws(() => captureApiRateLimitReport(corrupted, 130, undefined, now + 131), /存储损坏/);
});

test('report queries validate strict filters and paginate complete captured points', () => {
  let state: unknown;
  for (let index = 0; index < 4; index++) state = capture(state, now + index * 1000).state;
  const query = parseApiRateLimitReportQuery(new URLSearchParams('category=alert_match&limit=2'));
  const first = queryApiRateLimitReports(state, query.query, now + 4000);
  assert.equal(first.total, 4);
  assert.deepEqual(first.entries.map(entry => entry.id), [4, 3]);
  assert.deepEqual(first.entries[0].classes.map(item => item.category), ['alert_match']);
  assert.equal(first.nextBefore, 3);
  const next = queryApiRateLimitReports(state, { ...query.query, beforeId: first.nextBefore }, now + 4000);
  assert.deepEqual(next.entries.map(entry => entry.id), [2, 1]);
  for (const params of ['category=unknown', 'limit=51', 'beforeId=0', 'from=2026-02-30T00:00:00.000Z',
    'category=read&category=write', 'unexpected=x']) {
    assert.throws(() => parseApiRateLimitReportQuery(new URLSearchParams(params)), PublicError);
  }
});

test('report exports include full filtered history, stable formats and attachment integrity', async () => {
  let state: unknown;
  for (let index = 0; index < 3; index++) state = capture(state, now + index * 1000).state;
  const { format, query } = parseApiRateLimitReportQuery(new URLSearchParams('category=alert_match&format=ndjson'), true);
  const output = await exportApiRateLimitReports(state, query, format!, now + 5000);
  assert.equal(output.total, 3);
  assert.equal(output.entries.length, 3);
  assert.equal(output.format, 'ndjson');
  assert.equal(output.bytes, new TextEncoder().encode(output.text).byteLength);
  assert.equal(output.sha256, await sha256(output.text));
  assert.equal(output.contentType, 'application/x-ndjson; charset=utf-8');
  assert.match(output.text, /"category":"alert_match"/);
  assert.doesNotMatch(output.text, /[a-f0-9]{64}|ownerKey/);
  assert.throws(() => parseApiRateLimitReportQuery(new URLSearchParams('beforeId=1&format=csv'), true), PublicError);
  const csv = await exportApiRateLimitReports(state, query, 'csv', now + 5000);
  assert.equal(csv.contentType, 'text/csv; charset=utf-8');
  assert.match(csv.text, /report_id/);
  const json = await exportApiRateLimitReports(state, query, 'json', now + 5000);
  assert.deepEqual(JSON.parse(json.text).entries.map((entry: any) => entry.id), [1, 2, 3]);
});

test('rate-limit trends compare bounded snapshots without leaking owners or crossing counter windows', () => {
  let limiter: unknown;
  let reports: unknown;
  for (let index = 0; index < 3; index++) {
    limiter = admitApiRequest(limiter, 'GET', '/api/health/alerts', 'a'.repeat(64), now + index * 1000).state;
    reports = captureApiRateLimitReport(reports, reports && typeof reports === 'object' ? (reports as any).sequence : 0,
      limiter, now + index * 1000).state;
  }
  const query = parseApiRateLimitReportTrendQuery(new URLSearchParams(
    `category=alert_match&from=${new Date(now).toISOString()}&through=${new Date(now + 2000).toISOString()}&bucketMinutes=15`));
  const trend = apiRateLimitReportTrends(reports, query, now + 3000);
  assert.equal(trend.scope, 'api_rate_limit_capture_trends');
  assert.equal(trend.sampleCount, 3);
  assert.deepEqual(trend.categories.map(item => item.category), ['alert_match']);
  assert.equal(trend.categories[0].buckets.length, 1);
  assert.equal(trend.categories[0].buckets[0].sampleCount, 3);
  assert.equal(trend.categories[0].buckets[0].requestCountDelta, 2);
  assert.equal(trend.categories[0].buckets[0].counterWindowReset, false);
  assert.equal(trend.categories[0].buckets[0].globalPressure.first, 'normal');
  assert.doesNotMatch(JSON.stringify(trend), /a{64}|ownerKey|accountId/);

  const resetAt = now + 16 * 60_000;
  const resetLimiter = admitApiRequest(limiter, 'GET', '/api/health/alerts', 'a'.repeat(64), resetAt).state;
  const resetReports = captureApiRateLimitReport(reports, 3, resetLimiter, resetAt).state;
  const withReset = apiRateLimitReportTrends(resetReports, { ...query, throughAt: resetAt }, resetAt + 1000);
  assert.equal(withReset.categories[0].buckets.length, 2);
  assert.equal(withReset.categories[0].buckets[1].counterWindowReset, true);
  assert.equal(withReset.categories[0].buckets[1].requestCountDelta, null);

  for (const input of ['category=unknown', 'bucketMinutes=5', 'from=2026-02-30T00:00:00.000Z',
    'from=2026-12-17T12:00:00.000Z&through=2026-12-17T11:00:00.000Z', 'category=read&category=write', 'private=1']) {
    assert.throws(() => parseApiRateLimitReportTrendQuery(new URLSearchParams(input)), PublicError);
  }
  assert.throws(() => apiRateLimitReportTrends(reports, query, now - 1), /查询参数无效/);
});
