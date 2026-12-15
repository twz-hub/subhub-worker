import assert from 'node:assert/strict';
import test from 'node:test';
import { conflictTrendCsvCell, conflictTrendExport, conflictTrendReport, parseConflictTrendQuery } from '../src/conflict-trends';

const now = Date.parse('2026-12-15T12:00:00.000Z');
const day = 86_400_000;
const notice = (sourceId: string, at: number, nameConflicts = 0) => ({ type: 'source_content_changed' as const, sourceId, at,
  counts: { added: 2, removed: 1, renamed: 0, retained: 4, linked: 1, unlinked: 0, nameConflicts } });

test('conflict trend groups daily and by source without leaking content', () => {
  const query = parseConflictTrendQuery(new URLSearchParams('days=3'), now);
  const report = conflictTrendReport([notice('alpha', now - day, 2), notice('beta', now, 1), notice('alpha', now - 4 * day)], query, now);
  assert.equal(report.series.length, 3);
  assert.equal(report.totals.changes, 2);
  assert.equal(report.totals.conflicts, 3);
  assert.equal(report.totals.conflictRate, 150);
  assert.deepEqual(report.bySource.map(row => row.sourceId), ['alpha', 'beta']);
  assert.equal(Object.hasOwn(report, 'detail'), false);
  assert.equal(Object.hasOwn(report.bySource[0], 'nodeIds'), false);
});

test('conflict trend marks truncated retained history and validates bounded query', () => {
  const query = parseConflictTrendQuery(new URLSearchParams('days=1&sourceId=alpha'), now);
  const rows = Array.from({ length: 101 }, (_, index) => notice('alpha', now - 1_000 - index));
  const report = conflictTrendReport(rows, query, now);
  assert.equal(report.partial, true);
  assert.equal(report.totals.changes, 100);
  for (const value of ['days=0', 'days=31', 'sourceId=../bad', 'days=1&days=2', 'other=1']) {
    assert.throws(() => parseConflictTrendQuery(new URLSearchParams(value), now));
  }
});

test('conflict trend is complete when truncation is entirely before the requested window', () => {
  const query = parseConflictTrendQuery(new URLSearchParams('days=1'), now);
  const oldRows = Array.from({ length: 101 }, (_, index) => notice('alpha', now - 5 * day - index));
  assert.equal(conflictTrendReport(oldRows, query, now).partial, false);
  assert.equal(conflictTrendReport([null, ...oldRows], query, now).partial, true);
});

test('conflict trend query validates optional export formats and UTC day boundaries', () => {
  const midnight = Date.parse('2026-12-15T00:00:00.000Z');
  const oneDay = parseConflictTrendQuery(new URLSearchParams('days=1&format=csv'), midnight);
  assert.equal(oneDay.format, 'csv');
  assert.equal(oneDay.from, midnight);
  assert.equal(oneDay.through, midnight + day - 1);
  const maximum = parseConflictTrendQuery(new URLSearchParams('days=30&format=jsonl'), now);
  assert.equal(maximum.days, 30);
  assert.equal(maximum.format, 'jsonl');
  assert.equal(maximum.through - maximum.from + 1, 30 * day);
  assert.equal(parseConflictTrendQuery(new URLSearchParams('days=1'), now).format, null);
  assert.equal(parseConflictTrendQuery(new URLSearchParams('compare=previous'), now).compare, 'previous');
  for (const value of ['format=json', 'format=csv&format=jsonl', 'format=', 'format=CSV', 'compare=current',
    'compare=previous&compare=previous']) {
    assert.throws(() => parseConflictTrendQuery(new URLSearchParams(value), now));
  }
});

test('previous comparison uses isolated adjacent UTC windows and reports sample-aware deltas', () => {
  const query = parseConflictTrendQuery(new URLSearchParams('days=2&compare=previous'), now);
  const previousDay = Date.parse('2026-12-13T12:00:00.000Z');
  const currentDay = Date.parse('2026-12-14T12:00:00.000Z');
  const currentLastDay = Date.parse('2026-12-15T11:00:00.000Z');
  const report = conflictTrendReport([
    notice('alpha', previousDay, 1),
    notice('alpha', currentDay, 2),
    notice('beta', currentLastDay, 1),
    notice('alpha', now - 8 * day, 20),
  ], query, now);
  assert.deepEqual(report.window, { days: 2, from: '2026-12-14T00:00:00.000Z', through: '2026-12-15T23:59:59.999Z' });
  assert.equal(report.partial, false);
  assert.equal(report.totals.changes, 2);
  assert.equal(report.totals.conflicts, 3);
  assert.equal(report.comparison.direction, 'current_minus_previous');
  assert.deepEqual(report.comparison.window,
    { days: 2, from: '2026-12-12T00:00:00.000Z', through: '2026-12-13T23:59:59.999Z' });
  assert.deepEqual(report.comparison.partial, { current: false, previous: false, either: false });
  assert.deepEqual(report.comparison.sampleChanges, { current: 2, previous: 1 });
  assert.equal(report.comparison.previous.conflicts, 1);
  assert.equal(report.comparison.delta.changes, 1);
  assert.equal(report.comparison.delta.conflicts, 2);
  assert.equal(report.comparison.delta.added, 2);
  assert.equal(report.comparison.delta.conflictRate, 50);
});

test('truncation in either comparison period preserves observed counts but suppresses deltas', () => {
  const query = parseConflictTrendQuery(new URLSearchParams('days=2&compare=previous'), now);
  const start = Date.parse('2026-12-12T01:00:00.000Z');
  const rows = Array.from({ length: 101 }, (_, index) => notice('alpha', start + index * 60_000, index % 3));
  const report = conflictTrendReport(rows, query, now);
  assert.equal(report.partial, false);
  assert.deepEqual(report.comparison.partial, { current: false, previous: true, either: true });
  assert.equal(report.comparison.sampleChanges.current, 0);
  assert.ok(report.comparison.sampleChanges.previous <= 100);
  assert.equal(report.comparison.delta, null);

  const malformed = conflictTrendReport([null], query, now);
  assert.deepEqual(malformed.comparison.partial, { current: true, previous: true, either: true });
  assert.equal(malformed.comparison.delta, null);
});

test('conflict trend CSV export has stable metadata, totals, daily and source rows', () => {
  const query = parseConflictTrendQuery(new URLSearchParams('days=2&sourceId=alpha&format=csv'), now);
  const exported = conflictTrendExport([notice('alpha', now - day, 2), notice('beta', now, 5)], query, now);
  assert.equal(exported.contentType, 'text/csv; charset=utf-8');
  assert.equal(exported.filename, 'subhub-source-conflict-trends.csv');
  assert.ok(exported.text.startsWith('\uFEFF"record_type","version","scope"'));
  assert.ok(exported.text.includes('"metadata","1","source_subscription_conflict_trend"'));
  assert.ok(exported.text.includes('"totals"'));
  assert.ok(exported.text.includes('"day"'));
  assert.ok(exported.text.includes('"source","","","","","","","","false","alpha"'));
  assert.doesNotMatch(exported.text, /beta|nodeIds|detail|password/i);
  assert.ok(exported.text.endsWith('\r\n'));
});

test('comparison exports preserve previous window, completeness and delta records', () => {
  const query = parseConflictTrendQuery(new URLSearchParams('days=1&compare=previous&format=csv'), now);
  const currentAt = Date.parse('2026-12-15T11:00:00.000Z');
  const previousAt = Date.parse('2026-12-14T11:00:00.000Z');
  const data = [notice('alpha', currentAt, 2), notice('alpha', previousAt, 1)];
  const csv = conflictTrendExport(data, query, now);
  const csvRows = csv.text.slice(1).trimEnd().split('\r\n').map(line => line.split(',').map(cell => cell.slice(1, -1)));
  const columns = csvRows[0];
  assert.ok(columns.includes('comparison_from'));
  assert.ok(columns.includes('comparison_partial'));
  assert.ok(csvRows.some(row => row[0] === 'comparison-previous' && row[columns.indexOf('period')] === 'previous'));
  assert.ok(csvRows.some(row => row[0] === 'comparison-delta' && row[columns.indexOf('period')] === 'delta'));
  const csvMetadata = csvRows[1];
  assert.equal(csvMetadata[columns.indexOf('comparison_from')], '2026-12-14T00:00:00.000Z');
  assert.equal(csvMetadata[columns.indexOf('comparison_partial')], 'false');

  const jsonlQuery = { ...query, format: 'jsonl' as const };
  const records = conflictTrendExport(data, jsonlQuery, now).text.trimEnd().split('\n').map(line => JSON.parse(line));
  const comparison = records.find(record => record.type === 'comparison');
  assert.equal(comparison.partial.either, false);
  assert.equal(comparison.sampleChanges.previous, 1);
  assert.equal(comparison.delta.conflicts, 1);
});

test('conflict trend CSV escaping preserves Unicode and quoted delimiters', () => {
  assert.equal(conflictTrendCsvCell('节点,"华东"'), '"节点,""华东"""');
  assert.equal(conflictTrendCsvCell(null), '""');
  assert.equal(conflictTrendCsvCell(false), '"false"');
});

test('conflict trend JSONL exports empty windows and marks incomplete retained history', () => {
  const emptyQuery = parseConflictTrendQuery(new URLSearchParams('days=1&format=jsonl'), now);
  const empty = conflictTrendExport([], emptyQuery, now);
  assert.equal(empty.contentType, 'application/x-ndjson; charset=utf-8');
  assert.equal(empty.filename, 'subhub-source-conflict-trends.ndjson');
  const emptyRecords = empty.text.trimEnd().split('\n').map(line => JSON.parse(line));
  assert.equal(emptyRecords[0].type, 'metadata');
  assert.equal(emptyRecords[1].type, 'totals');
  assert.equal(emptyRecords[1].changes, 0);
  assert.equal(emptyRecords[2].type, 'day');
  assert.equal(emptyRecords.length, 3);

  const rows = Array.from({ length: 101 }, (_, index) => notice('alpha', now - index));
  rows[0] = { ...notice('alpha', now), detail: 'PRIVATE-BODY', nodeIds: ['PRIVATE-NODE'] } as typeof rows[number];
  const partial = conflictTrendExport(rows, parseConflictTrendQuery(new URLSearchParams('days=1&format=jsonl'), now), now);
  const records = partial.text.trimEnd().split('\n').map(line => JSON.parse(line));
  assert.equal(records[0].partial, true);
  assert.equal(records[1].changes, 100);
  assert.equal(records.at(-1).type, 'source');
  assert.doesNotMatch(partial.text, /PRIVATE-BODY|PRIVATE-NODE|detail|nodeIds/);
});

test('conflict trend export requires a validated format', () => {
  const query = parseConflictTrendQuery(new URLSearchParams('days=1'), now);
  assert.throws(() => conflictTrendExport([], query, now));
});
