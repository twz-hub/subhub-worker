import assert from 'node:assert/strict';
import test from 'node:test';
import { conflictTrendReport, parseConflictTrendQuery } from '../src/conflict-trends';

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
