import assert from 'node:assert/strict';
import test from 'node:test';
import { exportExportRetentionIntegrityReport, parseExportRetentionIntegrityReportExportQuery,
  parseExportRetentionIntegrityReportQuery, queryExportRetentionIntegrityReport,
  type ExportRetentionIntegrityReportQuery } from '../src/export-retention-integrity-report';

const now = Date.parse('2026-12-18T06:00:00.000Z');

function result(at: number, status: 'verified' | 'invalid' | 'failed', id: number) {
  if (status === 'failed') return { id, at, status, digest: null, bytes: null, profileCount: null, issueCount: 2 };
  return { id, at, status, digest: String.fromCharCode(96 + id).repeat(64), bytes: id * 100,
    profileCount: status === 'verified' ? id : null, issueCount: status === 'verified' ? 0 : 1 };
}

function stateWithHistory() {
  const history = [result(now - 3_000, 'verified', 1), result(now - 2_000, 'invalid', 2),
    result(now - 1_000, 'failed', 3)];
  const { id: _latestId, ...last } = history[2]!;
  return { schema: 'subhub.export-retention-integrity-scheduler.v1', version: 1, revision: 3,
    enabled: false, intervalMs: 900_000, nextAt: null, nextId: 4, failureStreak: 1, active: null,
    last, history } as any;
}

function query(overrides: Partial<ExportRetentionIntegrityReportQuery> = {}): ExportRetentionIntegrityReportQuery {
  return { beforeId: null, fromAt: null, throughAt: null, status: null, limit: 32, ...overrides };
}

test('integrity report projects a newest-first bounded page and deterministic summary', () => {
  const view = queryExportRetentionIntegrityReport(stateWithHistory(), query({ limit: 2 }), now);
  assert.equal(view.schema, 'subhub.export-retention-integrity-report.v1');
  assert.equal(view.scope, 'export_retention_integrity_scheduler');
  assert.equal(view.sequence, 3);
  assert.equal(view.partial, false);
  assert.equal(view.total, 3);
  assert.deepEqual(view.counts, { verified: 1, invalid: 1, failed: 1 });
  assert.equal(view.latest?.id, 3);
  assert.equal(view.latest?.status, 'failed');
  assert.deepEqual(view.rows.map(row => row.id), [3, 2]);
  assert.equal(view.nextBefore, 2);
  assert.equal(view.generatedAt, now);
  assert.equal(view.rows[0]?.digest, null);
});

test('integrity report filters status and inclusive UTC time windows', () => {
  const invalid = queryExportRetentionIntegrityReport(stateWithHistory(), query({ status: 'invalid' }), now);
  assert.deepEqual(invalid.rows.map(row => row.id), [2]);
  assert.equal(invalid.total, 1);
  const window = queryExportRetentionIntegrityReport(stateWithHistory(), query({
    fromAt: now - 2_000, throughAt: now - 1_000, limit: 32,
  }), now);
  assert.deepEqual(window.rows.map(row => row.id), [3, 2]);
  assert.deepEqual(window.filters, { status: null, from: new Date(now - 2_000).toISOString(),
    through: new Date(now - 1_000).toISOString() });
});

test('integrity report cursor excludes the cursor and exposes the next cursor', () => {
  const first = queryExportRetentionIntegrityReport(stateWithHistory(), query({ limit: 1 }), now);
  const second = queryExportRetentionIntegrityReport(stateWithHistory(), query({ beforeId: first.nextBefore, limit: 1 }), now);
  assert.deepEqual(first.rows.map(row => row.id), [3]);
  assert.equal(first.nextBefore, 3);
  assert.deepEqual(second.rows.map(row => row.id), [2]);
  assert.equal(second.nextBefore, 2);
  const last = queryExportRetentionIntegrityReport(stateWithHistory(), query({ beforeId: 2, limit: 5 }), now);
  assert.deepEqual(last.rows.map(row => row.id), [1]);
  assert.equal(last.nextBefore, null);
});

test('partial is true when bounded history has an evicted prefix or an in-flight sequence', () => {
  const evicted = stateWithHistory();
  evicted.history = [evicted.history[1], evicted.history[2]];
  evicted.nextId = 4;
  const { id: _latestId, ...latest } = evicted.history[1];
  evicted.last = latest;
  const evictedView = queryExportRetentionIntegrityReport(evicted, query(), now);
  assert.equal(evictedView.partial, true);
  const inFlight = stateWithHistory();
  inFlight.nextId = 5;
  inFlight.active = { id: 4, startedAt: now - 100, leaseUntil: now + 100 };
  const inFlightView = queryExportRetentionIntegrityReport(inFlight, query(), now);
  assert.equal(inFlightView.partial, true);
});

test('partial remains true for middle gaps and empty histories with consumed sequence ids', () => {
  const middleGap = stateWithHistory();
  middleGap.history = [middleGap.history[0], middleGap.history[2]];
  const { id: _latestId, ...latest } = middleGap.history[1];
  middleGap.last = latest;
  const gapView = queryExportRetentionIntegrityReport(middleGap, query({ limit: 30 }), now);
  assert.equal(gapView.partial, true);
  assert.deepEqual(gapView.rows.map(row => row.id), [3, 1]);
  const filteredGap = queryExportRetentionIntegrityReport(middleGap, query({ status: 'verified', limit: 30 }), now);
  assert.equal(filteredGap.partial, true);
  assert.deepEqual(filteredGap.rows.map(row => row.id), [1]);
  const consumed = stateWithHistory();
  consumed.history = [];
  consumed.last = null;
  consumed.nextId = 5;
  consumed.failureStreak = 0;
  const consumedView = queryExportRetentionIntegrityReport(consumed, query({ limit: 30 }), now);
  assert.equal(consumedView.partial, true);
  assert.equal(consumedView.sequence, 4);
  assert.equal(consumedView.total, 0);
});

test('query parsers reject unknown, duplicate, malformed and export-pagination parameters', () => {
  const parsed = parseExportRetentionIntegrityReportQuery(new URLSearchParams({
    status: 'invalid', from: '2026-12-18T05:59:58.000Z', through: '2026-12-18T06:00:00.000Z', limit: '2',
  }));
  assert.deepEqual(parsed, { beforeId: null, fromAt: now - 2_000, throughAt: now, status: 'invalid', limit: 2 });
  assert.equal(parseExportRetentionIntegrityReportQuery(new URLSearchParams('limit=30')).limit, 30);
  assert.throws(() => parseExportRetentionIntegrityReportQuery(new URLSearchParams('status=invalid&status=failed')),
    /查询无效/);
  assert.throws(() => parseExportRetentionIntegrityReportQuery(new URLSearchParams('unknown=x')), /查询无效/);
  assert.throws(() => parseExportRetentionIntegrityReportQuery(new URLSearchParams('from=2026-12-18')), /查询无效/);
  assert.throws(() => parseExportRetentionIntegrityReportQuery(new URLSearchParams('from=2026-12-18T06:00:00.000Z&through=2026-12-18T05:00:00.000Z')),
    /查询无效/);
  assert.throws(() => parseExportRetentionIntegrityReportExportQuery(new URLSearchParams('format=json&limit=1')),
    /导出参数无效/);
  assert.throws(() => parseExportRetentionIntegrityReportExportQuery(new URLSearchParams('format=xml')),
    /导出参数无效/);
});

test('JSON, NDJSON and CSV downloads are deterministic, bounded and hash their exact bytes', async () => {
  const input = stateWithHistory();
  const formats = ['json', 'ndjson', 'csv'] as const;
  for (const format of formats) {
    const first = await exportExportRetentionIntegrityReport(input, query(), format, now);
    const second = await exportExportRetentionIntegrityReport(input, query(), format, now);
    assert.equal(first.text, second.text);
    assert.equal(first.sha256, second.sha256);
    assert.equal(first.bytes, new TextEncoder().encode(first.text).byteLength);
    assert.equal(first.filename, `subhub-export-retention-integrity-report.${format}`);
    assert.ok(first.bytes < 256 * 1024);
    if (format === 'json') {
      const body = JSON.parse(first.text) as any;
      assert.deepEqual(body.rows.map((row: any) => row.id), [1, 2, 3]);
      assert.equal(first.contentType, 'application/json; charset=utf-8');
    } else if (format === 'ndjson') {
      const lines = first.text.trimEnd().split('\n').map(line => JSON.parse(line) as any);
      assert.equal(lines[0].type, 'manifest');
      assert.deepEqual(lines.slice(1).map(line => line.id), [1, 2, 3]);
      assert.equal(first.contentType, 'application/x-ndjson; charset=utf-8');
    } else {
      assert.match(first.text, /^"record_type","version","schema"/u);
      assert.match(first.text, /"manifest"/u);
      assert.match(first.text, /"inspection"/u);
      assert.equal(first.contentType, 'text/csv; charset=utf-8');
    }
  }
});

test('corrupt scheduler state fails closed for query and all download formats', async () => {
  const corrupt = { schema: 'bad', version: 1 };
  assert.throws(() => queryExportRetentionIntegrityReport(corrupt, query(), now), /状态损坏/);
  await assert.rejects(() => exportExportRetentionIntegrityReport(corrupt, query(), 'json', now), /状态损坏/);
  await assert.rejects(() => exportExportRetentionIntegrityReport(corrupt, query(), 'ndjson', now), /状态损坏/);
  await assert.rejects(() => exportExportRetentionIntegrityReport(corrupt, query(), 'csv', now), /状态损坏/);
});
