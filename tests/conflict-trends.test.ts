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
  for (const value of ['format=json', 'format=csv&format=jsonl', 'format=', 'format=CSV']) {
    assert.throws(() => parseConflictTrendQuery(new URLSearchParams(value), now));
  }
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
