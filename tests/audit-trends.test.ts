import assert from 'node:assert/strict';
import test from 'node:test';
import { auditTrendDelta, auditTrendDownload, auditTrendReport, parseAuditTrendQuery } from '../src/audit-trends';

const day = 86_400_000;
const now = Date.parse('2026-12-16T12:00:00.000Z');
const entry = (id: number, at: number, action = 'POST /api/settings', status = 200) => ({ id, at: new Date(at).toISOString(), action,
  status, actor: 'admin' as const, outcome: status < 400 ? 'success' as const : status < 500 ? 'rejected' as const : 'failed' as const });
const state = (entries: ReturnType<typeof entry>[], sequence = entries.at(-1)?.id ?? 0) => ({ version: 1, sequence, entries });

function parseCsvRow(value: string): string[] {
  const fields: string[] = [];
  let field = '', quoted = false;
  for (let index = 0; index < value.length; index++) {
    const character = value[index];
    if (quoted && character === '"' && value[index + 1] === '"') {
      field += '"';
      index++;
    } else if (character === '"') quoted = !quoted;
    else if (character === ',' && !quoted) {
      fields.push(field);
      field = '';
    } else field += character;
  }
  fields.push(field);
  assert.equal(quoted, false);
  return fields;
}

test('audit trend query strictly validates dimensions and aligns UTC day windows', () => {
  const query = parseAuditTrendQuery(new URLSearchParams('periods=2&compare=previous&action=POST%20/api/settings&status=200'), now);
  assert.equal(query.bucket, 'day');
  assert.equal(query.from, Date.parse('2026-12-15T00:00:00.000Z'));
  assert.equal(query.through, Date.parse('2026-12-16T23:59:59.999Z'));
  assert.equal(query.status, 200);
  for (const value of ['periods=0', 'periods=8', 'bucket=month', 'status=99', 'outcome=ok', 'compare=current',
    'action=PRIVATE', 'periods=1&periods=2', 'unknown=1']) assert.throws(() => parseAuditTrendQuery(new URLSearchParams(value), now));
});

test('hourly trend windows align to UTC hours, zero-fill gaps, and enforce a 24-hour bound', () => {
  const query = parseAuditTrendQuery(new URLSearchParams('bucket=hour&periods=3'), now);
  assert.equal(query.periodMs, 3_600_000);
  assert.equal(query.from, Date.parse('2026-12-16T10:00:00.000Z'));
  assert.equal(query.through, Date.parse('2026-12-16T12:59:59.999Z'));
  const report = auditTrendReport(state([
    entry(1, Date.parse('2026-12-16T11:10:00.000Z'), 'POST /api/settings', 200),
    entry(2, Date.parse('2026-12-16T12:00:00.000Z'), 'POST /api/restore', 503),
  ]), query, now);
  assert.deepEqual(report.series.map(row => [row.period, row.total]), [
    ['2026-12-16T10:00:00.000Z', 0], ['2026-12-16T11:00:00.000Z', 1], ['2026-12-16T12:00:00.000Z', 1],
  ]);
  assert.equal(report.limits.maxHourlyPeriods, 24);
  const csv = auditTrendDownload(state([entry(1, Date.parse('2026-12-16T11:10:00.000Z'))]), query, 'csv', now);
  assert.match(csv.text, /"period","","2026-12-16T10:00:00\.000Z"/);
  for (const invalid of ['bucket=hour&periods=25', 'bucket=hour&bucket=day', 'bucket=minute']) {
    assert.throws(() => parseAuditTrendQuery(new URLSearchParams(invalid), now), /无效/);
  }
});

test('audit trend emits real daily outcome, status and action dimensions', () => {
  const query = parseAuditTrendQuery(new URLSearchParams('periods=2'), now);
  const report = auditTrendReport([
    entry(1, Date.parse('2026-12-15T01:00:00.000Z'), 'POST /api/settings', 200),
    entry(2, Date.parse('2026-12-15T02:00:00.000Z'), 'POST /api/restore', 503),
    entry(3, Date.parse('2026-12-16T02:00:00.000Z'), 'POST /api/settings', 403),
  ], query, now);
  assert.deepEqual(report.series.map(row => [row.period, row.total]), [['2026-12-15', 2], ['2026-12-16', 1]]);
  assert.deepEqual(report.series[0].byOutcome, { success: 1, rejected: 0, failed: 1 });
  assert.deepEqual(report.series[0].byStatus, [{ key: '200', count: 1 }, { key: '503', count: 1 }]);
  assert.deepEqual(report.series[1].byAction, [{ key: 'POST /api/settings', count: 1 }]);
  assert.equal(report.totals.total, 3);
  assert.equal(report.partial, false);
});

test('dimension trends rank both windows, zero-fill periods and align previous-only dimensions', () => {
  const input = state([
    entry(1, now - day, 'POST /api/settings', 200),
    entry(2, now - day + 1, 'POST /api/restore', 503),
    entry(3, now - 1000, 'POST /api/settings', 403),
  ]);
  const query = parseAuditTrendQuery(new URLSearchParams('periods=1&compare=previous&seriesBy=action&seriesLimit=1'), now);
  const report = auditTrendReport(input, query, now);
  assert.equal(report.breakdown!.omittedKeys, 1);
  assert.equal(report.breakdown!.series[0].key, 'POST /api/settings');
  assert.deepEqual(report.breakdown!.series[0].periods, [{ period: '2026-12-16', previousPeriod: '2026-12-15',
    count: 1, previousCount: 1, delta: 0 }]);
  const statusQuery = parseAuditTrendQuery(new URLSearchParams('periods=1&compare=previous&seriesBy=status'), now);
  const statuses = auditTrendReport(input, statusQuery, now).breakdown!;
  assert.deepEqual(statuses.series.map(series => series.key), ['200', '403', '503']);
  assert.deepEqual(statuses.series[2].periods.map(period => [period.count, period.previousCount, period.delta]), [[0, 1, -1]]);
  const hourly = parseAuditTrendQuery(new URLSearchParams('bucket=hour&periods=3&seriesBy=outcome'), now);
  const outcome = auditTrendReport(input, hourly, now).breakdown!;
  assert.deepEqual(outcome.series[0].periods.map(period => period.count), [0, 1, 0]);
  assert.equal(outcome.series[0].periods.every(period => period.previousCount === null && period.delta === null), true);
  assert.deepEqual(auditTrendReport(state([]), query, now).breakdown!.series, []);
  const filtered = auditTrendReport(input, { ...statusQuery, outcome: 'rejected' }, now);
  assert.deepEqual(filtered.breakdown!.series.map(series => series.key), ['403']);
});

test('dimension trends preserve three-format projections and suppress incomplete comparison deltas', () => {
  const input = state([entry(2, now - day, 'POST /api/settings', 200), entry(3, now - 1, 'POST /api/restore', 503)], 4);
  const query = parseAuditTrendQuery(new URLSearchParams('periods=1&compare=previous&seriesBy=status'), now);
  const report = auditTrendReport(input, query, now);
  assert.equal(report.comparison!.partial.either, true);
  assert.equal(report.breakdown!.series.every(series => series.periods.every(period => period.delta === null)), true);
  const json = JSON.parse(auditTrendDownload(input, query, 'json', now).text);
  assert.deepEqual(json.breakdown, report.breakdown);
  const ndjson = auditTrendDownload(input, query, 'ndjson', now).text.trimEnd().split('\n').map(line => JSON.parse(line));
  assert.equal(ndjson[0].breakdown.dimension, 'status');
  assert.equal(ndjson[0].breakdown.series, undefined);
  assert.deepEqual(ndjson.filter(row => row.type === 'dimension_period').map(row => [row.key, row.count, row.delta]),
    [['200', 0, null], ['503', 1, null]]);
  const rows = auditTrendDownload(input, query, 'csv', now).text.slice(1).trimEnd().split('\r\n').map(parseCsvRow);
  assert.equal(rows.every(row => row.length === rows[0].length), true);
  const objects = rows.slice(1).map(row => Object.fromEntries(rows[0].map((key, index) => [key, row[index]])));
  assert.equal(JSON.parse(objects[0].breakdown).dimension, 'status');
  assert.deepEqual(objects.filter(row => row.record_type === 'dimension_period').map(row => [row.dimension_key, row.total]),
    [['200', '0'], ['503', '1']]);
  for (const invalid of ['seriesBy=actor', 'seriesBy=', 'seriesLimit=2', 'seriesBy=status&seriesLimit=0',
    'seriesBy=status&seriesLimit=13', 'seriesBy=status&seriesLimit=1&seriesLimit=2']) {
    assert.throws(() => parseAuditTrendQuery(new URLSearchParams(invalid), now), /无效/);
  }
  assert.throws(() => auditTrendReport(input, { ...query, seriesLimit: 99 }, now), /无效/);
});

test('weekly trend starts on Monday and filters entries before bucketing', () => {
  const query = parseAuditTrendQuery(new URLSearchParams('bucket=week&periods=1&outcome=failed'), now);
  const report = auditTrendReport([
    entry(1, Date.parse('2026-12-14T00:01:00.000Z'), 'POST /api/settings', 500),
    entry(2, Date.parse('2026-12-15T00:01:00.000Z'), 'POST /api/settings', 200),
  ], query, now);
  assert.deepEqual(report.window, { bucket: 'week', periods: 1, from: '2026-12-14T00:00:00.000Z', through: '2026-12-20T23:59:59.999Z', timezone: 'UTC' });
  assert.equal(report.totals.total, 1);
  assert.equal(report.series[0].byOutcome.failed, 1);
});

test('previous comparison aligns periods and suppresses deltas for incomplete history', () => {
  const query = parseAuditTrendQuery(new URLSearchParams('periods=2&compare=previous'), now);
  const retained = [
    entry(199, Date.parse('2026-12-13T01:00:00.000Z'), 'POST /api/settings', 500),
    entry(200, Date.parse('2026-12-15T01:00:00.000Z'), 'POST /api/settings', 200),
    entry(201, Date.parse('2026-12-16T01:00:00.000Z'), 'POST /api/settings', 403),
  ];
  const report = auditTrendReport([...Array.from({ length: 198 }, (_, index) => entry(index + 1,
    Date.parse('2026-12-13T00:30:00.000Z') + index * 60_000)), ...retained], query, now);
  assert.equal(report.comparison!.partial.previous, true);
  assert.equal(report.comparison!.delta, null);
  assert.deepEqual(report.comparison!.series.map(row => [row.period, row.previousPeriod]), [
    ['2026-12-15', '2026-12-13'], ['2026-12-16', '2026-12-14']]);
  const completeQuery = parseAuditTrendQuery(new URLSearchParams('periods=1&compare=previous'), now);
  const complete = auditTrendReport(state([
    entry(1, Date.parse('2026-12-15T01:00:00.000Z'), 'POST /api/settings', 200),
    entry(2, Date.parse('2026-12-16T01:00:00.000Z'), 'POST /api/settings', 500),
  ]), completeQuery, now);
  assert.equal(complete.comparison!.delta!.total, 0);
  assert.deepEqual(complete.comparison!.delta!.byOutcome, { success: -1, rejected: 0, failed: 1 });
});

test('comparison filters select complete periods by total delta without changing aggregates', () => {
  const input = state([
    entry(1, Date.parse('2026-12-13T01:00:00.000Z'), 'POST /api/settings', 200),
    entry(2, Date.parse('2026-12-14T01:00:00.000Z'), 'POST /api/settings', 200),
    entry(3, Date.parse('2026-12-14T02:00:00.000Z'), 'POST /api/restore', 503),
    entry(4, Date.parse('2026-12-15T01:00:00.000Z'), 'POST /api/settings', 200),
    entry(5, Date.parse('2026-12-15T02:00:00.000Z'), 'POST /api/restore', 200),
    entry(6, Date.parse('2026-12-15T03:00:00.000Z'), 'POST /api/restore', 200),
    entry(7, Date.parse('2026-12-16T01:00:00.000Z'), 'POST /api/settings', 500),
  ]);
  const increase = parseAuditTrendQuery(new URLSearchParams(
    'periods=2&compare=previous&deltaDirection=increase&minDelta=2&seriesBy=action'), now);
  const report = auditTrendReport(input, increase, now);
  assert.equal(report.totals.total, 4);
  assert.equal(report.comparison!.current.total, 4);
  assert.equal(report.comparison!.previous.total, 3);
  assert.equal(report.comparison!.delta!.total, 1);
  assert.deepEqual(report.comparison!.series.map(row => [row.period, row.delta!.total]), [['2026-12-15', 2]]);
  assert.deepEqual(report.comparison!.seriesFilter, {
    deltaDirection: 'increase', minDelta: 2, applied: true, matchedPeriods: 1, availablePeriods: 2,
  });
  assert.deepEqual(report.breakdown!.series.map(series => series.key), ['POST /api/restore', 'POST /api/settings']);
  assert.deepEqual(report.breakdown!.series[0].periods.map(period => [period.period, period.count, period.previousCount]),
    [['2026-12-15', 2, 0]]);

  const decrease = parseAuditTrendQuery(new URLSearchParams('periods=2&compare=previous&deltaDirection=decrease'), now);
  const decreaseReport = auditTrendReport(input, decrease, now);
  assert.deepEqual(decreaseReport.comparison!.series.map(row => [row.period, row.delta!.total]), [['2026-12-16', -1]]);
  assert.deepEqual(decreaseReport.comparison!.seriesFilter, {
    deltaDirection: 'decrease', minDelta: null, applied: true, matchedPeriods: 1, availablePeriods: 2,
  });

  const unchangedInput = state([
    entry(1, Date.parse('2026-12-13T01:00:00.000Z')),
    entry(2, Date.parse('2026-12-14T01:00:00.000Z')),
    entry(3, Date.parse('2026-12-15T01:00:00.000Z')),
    entry(4, Date.parse('2026-12-16T01:00:00.000Z')),
  ]);
  const unchanged = parseAuditTrendQuery(new URLSearchParams('periods=2&compare=previous&deltaDirection=unchanged'), now);
  assert.deepEqual(auditTrendReport(unchangedInput, unchanged, now).comparison!.series.map(row => row.period),
    ['2026-12-15', '2026-12-16']);
  for (const value of [
    'deltaDirection=increase', 'compare=previous&deltaDirection=decrease&minDelta=0',
    'compare=previous&deltaDirection=unchanged&minDelta=1', 'compare=previous&minDelta=1',
    'compare=previous&deltaDirection=sideways', 'deltaDirection=decrease&minDelta=1',
  ]) assert.throws(() => parseAuditTrendQuery(new URLSearchParams(value), now), /无效/);
});

test('comparison filters preserve all periods while incomplete and project filtered rows to downloads', () => {
  const input = state([
    entry(1, Date.parse('2026-12-13T01:00:00.000Z')),
    entry(2, Date.parse('2026-12-14T01:00:00.000Z')),
    entry(3, Date.parse('2026-12-15T01:00:00.000Z')),
    entry(4, Date.parse('2026-12-16T01:00:00.000Z')),
  ], 5);
  const query = parseAuditTrendQuery(new URLSearchParams(
    'periods=2&compare=previous&deltaDirection=increase&minDelta=1'), now);
  const report = auditTrendReport(input, query, now);
  assert.equal(report.comparison!.partial.either, true);
  assert.equal(report.comparison!.series.length, 2);
  assert.deepEqual(report.comparison!.seriesFilter, {
    deltaDirection: 'increase', minDelta: 1, applied: false, matchedPeriods: 2, availablePeriods: 2,
  });
  assert.equal(report.comparison!.delta, null);

  const completeInput = state([
    entry(1, Date.parse('2026-12-14T01:00:00.000Z')),
    entry(2, Date.parse('2026-12-16T01:00:00.000Z')),
    entry(3, Date.parse('2026-12-16T02:00:00.000Z')),
  ]);
  const json = JSON.parse(auditTrendDownload(completeInput, query, 'json', now).text);
  assert.deepEqual(json.comparison.series.map((row: { period: string }) => row.period), ['2026-12-16']);
  assert.equal(json.comparison.seriesFilter.applied, true);
  const ndjson = auditTrendDownload(completeInput, query, 'ndjson', now).text.trimEnd().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(ndjson.filter(row => row.type === 'period').map(row => row.period), ['2026-12-16']);
  const csv = auditTrendDownload(completeInput, query, 'csv', now).text.slice(1).trimEnd().split('\r\n').map(parseCsvRow);
  const header = csv[0];
  const metadata = Object.fromEntries(header.map((name, index) => [name, csv[1][index]]));
  assert.equal(JSON.parse(metadata.comparison_series_filter).applied, true);
  assert.deepEqual(csv.slice(2).filter(row => row[0] === 'period').map(row => row[2]), ['2026-12-16']);
});

test('period-count filters select current buckets without changing complete-window totals or aligned evidence', () => {
  const input = state([
    entry(1, Date.parse('2026-12-11T01:00:00.000Z'), 'POST /api/settings', 200),
    entry(2, Date.parse('2026-12-13T01:00:00.000Z'), 'POST /api/restore', 503),
    entry(3, Date.parse('2026-12-13T02:00:00.000Z'), 'POST /api/restore', 403),
    entry(4, Date.parse('2026-12-14T01:00:00.000Z'), 'POST /api/settings', 200),
    entry(5, Date.parse('2026-12-15T01:00:00.000Z'), 'POST /api/restore', 503),
    entry(6, Date.parse('2026-12-15T02:00:00.000Z'), 'POST /api/restore', 403),
    entry(7, Date.parse('2026-12-15T03:00:00.000Z'), 'POST /api/settings', 200),
  ]);
  const query = parseAuditTrendQuery(new URLSearchParams(
    'periods=3&compare=previous&seriesBy=status&minPeriodTotal=1&maxPeriodTotal=2'), now);
  const report = auditTrendReport(input, query, now);
  assert.deepEqual(report.periodFilter, { minTotal: 1, maxTotal: 2, matchedPeriods: 1, availablePeriods: 3 });
  assert.deepEqual(report.series.map(row => [row.period, row.total]), [['2026-12-14', 1]]);
  assert.equal(report.totals.total, 4);
  assert.equal(report.comparison!.current.total, 4);
  assert.equal(report.comparison!.previous.total, 3);
  assert.equal(report.comparison!.delta!.total, 1);
  assert.deepEqual(report.comparison!.series.map(row => [row.period, row.current.total, row.previous.total]), [
    ['2026-12-14', 1, 1],
  ]);
  assert.deepEqual(report.breakdown!.series.map(series => series.key), ['200']);
  const zeroBuckets = parseAuditTrendQuery(new URLSearchParams('periods=3&minPeriodTotal=0&maxPeriodTotal=0'), now);
  assert.deepEqual(auditTrendReport(input, zeroBuckets, now).series.map(row => [row.period, row.total]), [['2026-12-16', 0]]);

  const json = JSON.parse(auditTrendDownload(input, query, 'json', now).text);
  assert.deepEqual(json.periodFilter, report.periodFilter);
  const ndjson = auditTrendDownload(input, query, 'ndjson', now).text.trimEnd().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(ndjson[0].periodFilter, report.periodFilter);
  assert.deepEqual(ndjson.filter(row => row.type === 'period').map(row => row.period), ['2026-12-14']);
  const csv = auditTrendDownload(input, query, 'csv', now).text.slice(1).trimEnd().split('\r\n').map(parseCsvRow);
  assert.equal(csv[0].length, csv[1].length);
  assert.equal(JSON.parse(csv[1][csv[0].indexOf('breakdown')]).series, undefined);
  assert.deepEqual(JSON.parse(csv[1][csv[0].indexOf('period_filter')]), report.periodFilter);
  for (const invalid of ['minPeriodTotal=201', 'maxPeriodTotal=-1', 'minPeriodTotal=3&maxPeriodTotal=2',
    'minPeriodTotal=01', 'minPeriodTotal=2&minPeriodTotal=3']) {
    assert.throws(() => parseAuditTrendQuery(new URLSearchParams(invalid), now), /无效/);
  }
});

test('failure-rate period filters use inclusive exact ratios and preserve window aggregates across downloads', () => {
  const input = state([
    entry(1, Date.parse('2026-12-15T01:00:00.000Z'), 'POST /api/settings', 500),
    entry(2, Date.parse('2026-12-15T02:00:00.000Z'), 'POST /api/settings', 503),
    entry(3, Date.parse('2026-12-15T03:00:00.000Z'), 'POST /api/settings', 200),
    entry(4, Date.parse('2026-12-15T04:00:00.000Z'), 'POST /api/settings', 200),
    entry(5, Date.parse('2026-12-16T01:00:00.000Z'), 'POST /api/settings', 500),
    entry(6, Date.parse('2026-12-16T02:00:00.000Z'), 'POST /api/settings', 200),
    entry(7, Date.parse('2026-12-16T03:00:00.000Z'), 'POST /api/settings', 200),
    entry(8, Date.parse('2026-12-16T04:00:00.000Z'), 'POST /api/settings', 200),
  ]);
  const query = parseAuditTrendQuery(new URLSearchParams('periods=2&minFailureRatePercentage=40&maxFailureRatePercentage=60'), now);
  const report = auditTrendReport(input, query, now);
  assert.equal(report.totals.total, 8);
  assert.equal(report.coverage.matchedEntries, 8);
  assert.deepEqual(report.series.map(row => [row.period, row.total, row.byOutcome.failed]), [['2026-12-15', 4, 2]]);
  assert.deepEqual(report.periodFilter, { minTotal: null, maxTotal: null, minFailureRatePercentage: 40,
    maxFailureRatePercentage: 60, matchedPeriods: 1, availablePeriods: 2 });
  assert.deepEqual(report.filters, { action: null, actionPrefix: null, outcome: null, status: null, statusClass: null,
    minFailureRatePercentage: 40, maxFailureRatePercentage: 60 });

  const json = JSON.parse(auditTrendDownload(input, query, 'json', now).text);
  assert.deepEqual(json.series, report.series);
  const ndjson = auditTrendDownload(input, query, 'ndjson', now).text.trimEnd().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(ndjson[0].periodFilter, report.periodFilter);
  assert.deepEqual(ndjson.filter(row => row.type === 'period').map(row => row.period), ['2026-12-15']);
  const csv = auditTrendDownload(input, query, 'csv', now).text.slice(1).trimEnd().split('\r\n').map(parseCsvRow);
  assert.deepEqual(JSON.parse(csv[1][csv[0].indexOf('period_filter')]), report.periodFilter);
  assert.deepEqual(JSON.parse(csv[1][csv[0].indexOf('filters')]), report.filters);

  const zeroSample = parseAuditTrendQuery(new URLSearchParams('periods=2&maxFailureRatePercentage=100'), now);
  assert.deepEqual(auditTrendReport(state([]), zeroSample, now).series, []);
  for (const invalid of ['minFailureRatePercentage=-1', 'minFailureRatePercentage=101', 'maxFailureRatePercentage=01',
    'minFailureRatePercentage=60&maxFailureRatePercentage=40', 'minFailureRatePercentage=50&minFailureRatePercentage=60']) {
    assert.throws(() => parseAuditTrendQuery(new URLSearchParams(invalid), now), /无效/);
  }
  assert.throws(() => auditTrendReport(input, { ...query, minFailureRatePercentage: 101 }, now), /无效/);
});

test('malformed, duplicate, oversized and retention-expired samples are marked partial', () => {
  const query = parseAuditTrendQuery(new URLSearchParams('periods=1'), now);
  assert.equal(auditTrendReport([null], query, now).coverage.malformed, true);
  assert.equal(auditTrendReport(Array.from({ length: 201 }, (_, index) => entry(index + 1, now - index)), query, now).coverage.truncated, true);
  assert.equal(auditTrendReport([entry(1, now - 8 * day)], query, now).partial, true);
  assert.equal(auditTrendReport(state([]), query, now).partial, false);
  const expiredQuery = parseAuditTrendQuery(new URLSearchParams('periods=7&compare=previous'), now);
  const expired = auditTrendReport(state([]), expiredQuery, now);
  assert.equal(expired.partial, false);
  assert.equal(expired.comparison!.partial.previous, true);
  assert.equal(expired.comparison!.delta, null);
});

test('short audit retention fails closed for trend comparisons at one- and three-day TTLs', () => {
  const query = parseAuditTrendQuery(new URLSearchParams('periods=2&compare=previous'), now);
  const oneDay = auditTrendReport(state([]), query, now, day);
  assert.equal(oneDay.coverage.retentionDays, 1);
  assert.equal(oneDay.comparison!.partial.current, true);
  assert.equal(oneDay.comparison!.partial.previous, true);
  assert.equal(oneDay.comparison!.delta, null);

  const threeDay = auditTrendReport(state([]), query, now, 3 * day);
  assert.equal(threeDay.coverage.retentionDays, 3);
  assert.equal(threeDay.comparison!.partial.current, false);
  assert.equal(threeDay.comparison!.partial.previous, true);
  assert.equal(threeDay.comparison!.delta, null);
});

test('sequence gaps and state tails mark only affected windows incomplete', () => {
  const query = parseAuditTrendQuery(new URLSearchParams('periods=2&compare=previous'), now);
  const current = Date.parse('2026-12-15T01:00:00.000Z');
  const latest = Date.parse('2026-12-16T02:00:00.000Z');
  const gap = auditTrendReport(state([entry(1, Date.parse('2026-12-13T01:00:00.000Z')),
    entry(3, current), entry(4, latest)], 4), query, now);
  assert.equal(gap.coverage.sequenceGapCount, 1);
  assert.equal(gap.comparison!.partial.previous, true);
  assert.equal(gap.comparison!.delta, null);

  const tail = auditTrendReport(state([entry(1, current), entry(2, latest)], 3), query, now);
  assert.equal(tail.coverage.truncated, true);
  assert.equal(tail.partial, true);
  assert.equal(tail.comparison!.delta, null);
});

test('dimension delta preserves negative and newly introduced counts', () => {
  const current = { total: 2, byOutcome: { success: 1, rejected: 0, failed: 1 }, byStatus: [{ key: '500', count: 1 }], byAction: [{ key: 'POST /api/restore', count: 2 }] };
  const previous = { total: 3, byOutcome: { success: 2, rejected: 1, failed: 0 }, byStatus: [{ key: '200', count: 2 }], byAction: [{ key: 'POST /api/settings', count: 3 }] };
  assert.deepEqual(auditTrendDelta(current, previous), { total: -1, byOutcome: { success: -1, rejected: -1, failed: 1 },
    byStatus: [{ key: '200', count: -2 }, { key: '500', count: 1 }], byAction: [{ key: 'POST /api/restore', count: 2 }, { key: 'POST /api/settings', count: -3 }] });
});

test('trend exports preserve aggregate, aligned comparison, and checksum-ready attachment formats', () => {
  const query = parseAuditTrendQuery(new URLSearchParams('periods=1&compare=previous'), now);
  const input = state([
    entry(1, Date.parse('2026-12-15T10:00:00.000Z'), 'POST /api/settings', 200),
    entry(2, Date.parse('2026-12-16T10:00:00.000Z'), 'POST /api/restore', 503),
  ]);
  const json = auditTrendDownload(input, query, 'json', now);
  const ndjson = auditTrendDownload(input, query, 'ndjson', now);
  const csv = auditTrendDownload(input, query, 'csv', now);
  const report = JSON.parse(json.text);
  const records = ndjson.text.trimEnd().split('\n').map(line => JSON.parse(line));
  assert.equal(report.comparison.delta.total, 0);
  assert.equal(records[0].type, 'metadata');
  assert.equal(records[1].type, 'period');
  assert.equal(records[1].previous.total, 1);
  assert.match(csv.text, /^\uFEFF"record_type","generated_at","period"/);
  assert.match(csv.text, /"metadata"/);
  assert.match(csv.text, /"previous_by_action"/);
  assert.match(csv.text, /"period","","2026-12-16","2026-12-15"/);
  const [header, metadata] = csv.text.slice(1).trimEnd().split('\r\n').slice(0, 2).map(parseCsvRow);
  const metadataByName = Object.fromEntries(header.map((name, index) => [name, metadata[index]]));
  assert.equal(metadataByName.bucket, 'day');
  assert.equal(metadataByName.periods, '1');
  assert.equal(metadataByName.timezone, 'UTC');
  assert.equal(metadataByName.previous_from, '2026-12-15T00:00:00.000Z');
  assert.equal(metadataByName.previous_through, '2026-12-15T23:59:59.999Z');
  assert.equal(metadataByName.scope, 'retained_admin_audit_trend');
  assert.equal(metadataByName.version, '1');
  assert.equal(metadataByName.limits.length > 0, true);
  assert.equal(metadataByName.previous_period, '');
});

test('trend supports audited action prefixes and status classes as an intersection', () => {
  const query = parseAuditTrendQuery(new URLSearchParams('periods=1&actionPrefix=POST%20/api/nodes&statusClass=4xx'), now);
  const report = auditTrendReport([
    entry(1, now - 1000, 'POST /api/nodes/import', 422),
    entry(2, now - 900, 'POST /api/nodes/delete', 503),
    entry(3, now - 800, 'POST /api/settings', 422),
    entry(4, now - 700, 'GET /api/nodes', 404),
  ], query, now);
  assert.equal(report.totals.total, 1);
  assert.deepEqual(report.totals.byAction, [{ key: 'POST /api/nodes/import', count: 1 }]);
  assert.deepEqual(report.filters, { action: null, actionPrefix: 'POST /api/nodes', outcome: null, status: null, statusClass: '4xx' });
  for (const value of ['actionPrefix=POST%20/api/private', 'statusClass=6xx', 'actionPrefix=POST%20/api/nodes&actionPrefix=POST%20/api/nodes']) {
    assert.throws(() => parseAuditTrendQuery(new URLSearchParams(value)), /无效/);
  }
});

test('trend filter sets normalize action, numeric status and fixed outcome order', () => {
  const query = parseAuditTrendQuery(new URLSearchParams({
    actions: 'POST /api/settings,GET /api/backup,POST /api/nodes/import',
    statuses: '503,100,403,200', outcomes: 'failed,rejected,success',
  }), now);
  assert.deepEqual(query.actions, ['GET /api/backup', 'POST /api/nodes/import', 'POST /api/settings']);
  assert.deepEqual(query.statuses, [100, 200, 403, 503]);
  assert.deepEqual(query.outcomes, ['success', 'rejected', 'failed']);
  const report = auditTrendReport(state([]), query, now);
  assert.deepEqual(report.filters, { action: null, actionPrefix: null, outcome: null, status: null, statusClass: null,
    actions: query.actions, statuses: query.statuses, outcomes: query.outcomes });
  query.actions![0] = 'POST /api/restore';
  query.statuses![0] = 599;
  query.outcomes!.pop();
  assert.deepEqual(report.filters.actions, ['GET /api/backup', 'POST /api/nodes/import', 'POST /api/settings']);
  assert.deepEqual(report.filters.statuses, [100, 200, 403, 503]);
  assert.deepEqual(report.filters.outcomes, ['success', 'rejected', 'failed']);
});

test('trend filter sets strictly reject invalid, duplicate, empty and oversized declarations', () => {
  const allowedActions = ['POST /api/settings', 'GET /api/backup', 'POST /api/nodes/import', 'POST /api/nodes/delete',
    'POST /api/nodes/clear', 'POST /api/nodes/test', 'POST /api/nodes/rename', 'POST /api/nodes/set-group'];
  const boundary = parseAuditTrendQuery(new URLSearchParams({ actions: allowedActions.join(','),
    statuses: '100,199,200,299,300,399,400,499,500,599', outcomes: 'success,rejected,failed' }), now);
  assert.equal(boundary.actions!.length, 8);
  assert.equal(boundary.statuses!.length, 10);
  assert.equal(boundary.outcomes!.length, 3);
  const invalidCases = [
    ['actions', ''], ['actions', 'POST /api/settings,'], ['actions', ',POST /api/settings'],
    ['actions', 'POST /api/settings, POST /api/restore'], ['actions', 'POST /api/settings,PRIVATE'],
    ['actions', 'POST /api/settings,POST /api/settings'], ['actions', [...allowedActions, 'POST /api/restore'].join(',')],
    ['actions', [...allowedActions, 'POST /api/restore', ''].join(',')],
    ['statuses', ''], ['statuses', '200,'], ['statuses', '200,,503'], ['statuses', '200, 503'],
    ['statuses', '200,200'], ['statuses', '099,200'], ['statuses', '200,600'], ['statuses', '200,0200'],
    ['statuses', '200,+201'], ['statuses', '200,2e2'], ['statuses', '200,201.0'],
    ['statuses', '100,101,102,103,104,105,106,107,108,109,110'],
    ['outcomes', ''], ['outcomes', 'success,'], ['outcomes', 'success,Success'], ['outcomes', 'success,failed,success'],
    ['outcomes', 'success,rejected,failed,unknown'], ['outcomes', 'failed, rejected'],
  ];
  for (const [key, value] of invalidCases) {
    assert.throws(() => parseAuditTrendQuery(new URLSearchParams({ [key]: value }), now), /无效/, `${key}=${value}`);
  }
  for (const [key, value] of [['actions', 'POST /api/settings'], ['statuses', '200'], ['outcomes', 'success']]) {
    const params = new URLSearchParams({ [key]: value });
    params.append(key, value);
    assert.throws(() => parseAuditTrendQuery(params, now), /无效/);
  }
});

test('trend rejects simultaneous single and set values even when they agree', () => {
  for (const values of [{ action: 'POST /api/settings', actions: 'POST /api/settings' },
    { status: '200', statuses: '200,503' }, { outcome: 'success', outcomes: 'success' }]) {
    assert.throws(() => parseAuditTrendQuery(new URLSearchParams(values as Record<string, string>), now), /不能并用/);
  }
});

test('trend set values use OR internally and intersect prefixes, classes and comparison windows', () => {
  const query = parseAuditTrendQuery(new URLSearchParams({ periods: '1', compare: 'previous',
    actions: 'POST /api/nodes/import,POST /api/nodes/delete,POST /api/settings', actionPrefix: 'POST /api/nodes',
    statuses: '200,403,422,503', statusClass: '4xx', outcomes: 'success,rejected' }), now);
  const input = state([
    entry(1, Date.parse('2026-12-15T01:00:00.000Z'), 'POST /api/nodes/import', 422),
    entry(2, Date.parse('2026-12-15T02:00:00.000Z'), 'POST /api/nodes/delete', 403),
    entry(3, Date.parse('2026-12-15T03:00:00.000Z'), 'POST /api/settings', 403),
    entry(4, Date.parse('2026-12-16T01:00:00.000Z'), 'POST /api/nodes/import', 422),
    entry(5, Date.parse('2026-12-16T02:00:00.000Z'), 'POST /api/nodes/import', 503),
    entry(6, Date.parse('2026-12-16T03:00:00.000Z'), 'POST /api/nodes/delete', 200),
    entry(7, Date.parse('2026-12-16T04:00:00.000Z'), 'POST /api/settings', 422),
    entry(8, Date.parse('2026-12-16T05:00:00.000Z'), 'POST /api/nodes/rename', 403),
  ]);
  const report = auditTrendReport(input, query, now);
  assert.equal(report.partial, false);
  assert.equal(report.coverage.retainedEntries, 8);
  assert.equal(report.coverage.matchedEntries, 1);
  assert.equal(report.totals.total, 1);
  assert.deepEqual(report.totals.byStatus, [{ key: '422', count: 1 }]);
  assert.equal(report.comparison!.previous.total, 2);
  assert.equal(report.comparison!.delta!.total, -1);
  assert.deepEqual(report.comparison!.previous.byAction,
    [{ key: 'POST /api/nodes/delete', count: 1 }, { key: 'POST /api/nodes/import', count: 1 }]);
  assert.deepEqual(report.comparison!.delta!.byOutcome, { success: 0, rejected: -1, failed: 0 });
  assert.equal(report.series[0].total, 1);

  const json = JSON.parse(auditTrendDownload(input, query, 'json', now).text);
  const records = auditTrendDownload(input, query, 'ndjson', now).text.trimEnd().split('\n').map(line => JSON.parse(line));
  const csvRows = auditTrendDownload(input, query, 'csv', now).text.slice(1).trimEnd().split('\r\n').map(parseCsvRow);
  assert.deepEqual(json.filters, report.filters);
  assert.deepEqual(records[0].filters, report.filters);
  assert.equal(records[1].current.total, 1);
  assert.equal(records[1].previous.total, 2);
  assert.ok(csvRows.every(row => row.length === csvRows[0].length));
  const metadata = Object.fromEntries(csvRows[0].map((name, index) => [name, csvRows[1][index]]));
  assert.deepEqual(JSON.parse(metadata.filters), report.filters);
  assert.equal(metadata.total, '1');
  assert.equal(metadata.previous_total, '2');
  const period = Object.fromEntries(csvRows[0].map((name, index) => [name, csvRows[2][index]]));
  assert.equal(period.total, '1');
  assert.equal(period.previous_total, '2');
});

test('contradictory trend filter sets return zero without hiding incomplete evidence', () => {
  const query = parseAuditTrendQuery(new URLSearchParams({ periods: '1', compare: 'previous',
    actions: 'POST /api/nodes/import', statuses: '200', outcomes: 'failed', statusClass: '4xx' }), now);
  const input = state([entry(1, now - 1000, 'POST /api/nodes/import', 200)]);
  const complete = auditTrendReport(input, query, now);
  assert.equal(complete.totals.total, 0);
  assert.equal(complete.comparison!.previous.total, 0);
  assert.equal(complete.comparison!.delta!.total, 0);
  assert.equal(complete.partial, false);
  const malformed = auditTrendReport({ ...input, entries: [...input.entries, { unrelated: 'invalid' }] }, query, now);
  assert.equal(malformed.totals.total, 0);
  assert.equal(malformed.partial, true);
  assert.equal(malformed.comparison!.delta, null);
  const missingTail = auditTrendReport({ ...input, sequence: 2 }, query, now);
  assert.equal(missingTail.totals.total, 0);
  assert.equal(missingTail.partial, true);
  assert.equal(missingTail.comparison!.delta, null);
});
