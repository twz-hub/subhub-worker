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
