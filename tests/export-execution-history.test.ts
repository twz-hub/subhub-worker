import assert from 'node:assert/strict';
import test from 'node:test';
import { EXPORT_COMPATIBILITY_FORMATS } from '../src/export-compatibility-v2';
import {
  appendExportExecutionHistory,
  EXPORT_EXECUTION_HISTORY_LIMITS,
  exportExecutionHistoryDownload,
  exportExecutionHistoryView,
  parseExportExecutionHistoryQuery,
  readExportExecutionHistory,
  type ExportExecutionHistoryEvent,
} from '../src/export-execution-history';

const day = 86_400_000;
const now = Date.UTC(2026, 5, 20, 12, 0, 0);
const completed: ExportExecutionHistoryEvent = { format: 'singbox', status: 'completed', outcome: 'ready',
  selectedCount: 4, bytes: 2048, durationMs: 35 };
const rejected: ExportExecutionHistoryEvent = { format: 'clash', status: 'rejected', outcome: 'blocked',
  selectedCount: 2, bytes: null, durationMs: 9, reason: 'blocked_plan' };

function append(state: unknown, event: ExportExecutionHistoryEvent, at: number) {
  const result = appendExportExecutionHistory(state, event, at);
  assert.equal(result.appended, true);
  return result.state;
}

test('execution history appends only bounded, private-safe export metadata', () => {
  const first = append(null, completed, now - 1000);
  const second = append(first, rejected, now);
  const read = readExportExecutionHistory(second, now);
  assert.equal(read.degraded, false);
  assert.equal(read.partial, false);
  assert.deepEqual(read.state.entries.map(entry => [entry.id, entry.format, entry.status]), [
    [1, 'singbox', 'completed'], [2, 'clash', 'rejected'],
  ]);
  assert.doesNotMatch(JSON.stringify(read.state), /nodeId|node-id|server|password|secret|credential|content|fingerprint/);
  assert.equal(read.state.entries[0].bytes, 2048);
  assert.equal(read.state.entries[1].reason, 'blocked_plan');
  assert.equal(appendExportExecutionHistory(second, completed, now - 1).appended, false);

  const injected = appendExportExecutionHistory(null, { ...completed, server: 'private.example.invalid' } as
    ExportExecutionHistoryEvent, now);
  assert.equal(injected.appended, false);
  assert.equal(injected.state.sequence, 0);
  const invalidCompletion = appendExportExecutionHistory(null,
    { ...completed, outcome: 'blocked', bytes: null } as ExportExecutionHistoryEvent, now);
  assert.equal(invalidCompletion.appended, false);
});
test('read rejects corrupt envelopes and entries without leaking or partially trusting them', () => {
  const secretEntry = { id: 1, at: now, format: 'singbox', status: 'completed', outcome: 'ready', selectedCount: 1,
    bytes: 10, durationMs: 2, password: 'not-for-storage' };
  for (const corrupt of [
    { version: 2, sequence: 1, entries: [secretEntry] },
    { version: 1, sequence: 1, entries: [secretEntry] },
    { version: 1, sequence: 3, entries: [{ ...completed, id: 1, at: now }, { ...completed, id: 3, at: now }] },
    { version: 1, sequence: 1, entries: [{ ...completed, id: 1, at: now + 1 }] },
    { version: 1, sequence: 1, entries: [{ ...completed, id: 1, at: now, bytes: EXPORT_EXECUTION_HISTORY_LIMITS.outputBytes + 1 }] },
  ]) {
    const read = readExportExecutionHistory(corrupt, now);
    assert.equal(read.degraded, true);
    assert.deepEqual(read.state, { version: 1, sequence: 0, entries: [] });
  }
  const corrupt = { version: 1, sequence: 1, entries: [secretEntry] };
  const download = exportExecutionHistoryDownload(corrupt, parseExportExecutionHistoryQuery(new URLSearchParams()), now);
  assert.equal(JSON.parse(download.text).degraded, true);
  assert.doesNotMatch(download.text, /not-for-storage/);
  assert.equal(appendExportExecutionHistory(corrupt, completed, now).appended, false);
});

test('retention expires old data and records when bounded capacity trims the oldest sequence', () => {
  const oldTime = now - EXPORT_EXECUTION_HISTORY_LIMITS.maxAgeMs - 1;
  const expiredState = { version: 1, sequence: 1, entries: [{ ...completed, id: 1, at: oldTime }] };
  const expired = readExportExecutionHistory(expiredState, now);
  assert.equal(expired.degraded, false);
  assert.equal(expired.partial, true);
  assert.deepEqual(expired.state.entries, []);

  let state: unknown = null;
  for (let index = 0; index <= EXPORT_EXECUTION_HISTORY_LIMITS.entries; index++) {
    state = append(state, completed, now - EXPORT_EXECUTION_HISTORY_LIMITS.entries + index);
  }
  const retained = readExportExecutionHistory(state, now);
  assert.equal(retained.degraded, false);
  assert.equal(retained.partial, true);
  assert.equal(retained.state.sequence, EXPORT_EXECUTION_HISTORY_LIMITS.entries + 1);
  assert.equal(retained.state.entries.length, EXPORT_EXECUTION_HISTORY_LIMITS.entries);
  assert.equal(retained.state.entries[0].id, 2);
  assert.equal(retained.state.entries.at(-1)?.id, EXPORT_EXECUTION_HISTORY_LIMITS.entries + 1);
});

test('history query rejects duplicate, unknown, and unbounded filters', () => {
  assert.deepEqual(parseExportExecutionHistoryQuery(new URLSearchParams('days=7&limit=10&exportFormat=clash&status=rejected')),
    { days: 7, limit: 10, before: null, exportFormat: 'clash', status: 'rejected', format: 'json' });
  assert.deepEqual(parseExportExecutionHistoryQuery(new URLSearchParams()),
    { days: 30, limit: 50, before: null, exportFormat: null, status: null, format: 'json' });
  for (const input of [
    'days=0', 'days=91', 'limit=101', 'before=0', 'exportFormat=raw', 'status=success', 'format=xml', 'unknown=1',
    'days=7&days=8',
  ]) assert.throws(() => parseExportExecutionHistoryQuery(new URLSearchParams(input)), /查询无效/);
});

test('history pages are stable by sequence while trend buckets use UTC days and format filters', () => {
  let state: unknown = null;
  state = append(state, completed, Date.UTC(2026, 5, 19, 23, 50));
  state = append(state, rejected, Date.UTC(2026, 5, 20, 0, 10));
  state = append(state, { ...completed, format: 'singbox', selectedCount: 1, bytes: 88, durationMs: 17 }, now - 1000);
  const query = parseExportExecutionHistoryQuery(new URLSearchParams('days=2&limit=2&exportFormat=singbox'));
  const view = exportExecutionHistoryView(state, query, now);
  assert.deepEqual(view.entries.map(entry => entry.id), [3, 1]);
  assert.equal(view.nextBefore, null);
  assert.equal(view.matchingEntries, 2);
  assert.equal(view.summary.completed, 2);
  assert.equal(view.summary.selectedCount, 5);
  assert.equal(view.summary.bytes, 2136);
  assert.deepEqual(view.daily.map(row => [row.day, row.attempts]), [['2026-06-19', 1], ['2026-06-20', 1]]);
  assert.deepEqual(view.byFormat.map(row => row.format), ['singbox']);
  assert.equal(view.partial, false);
});

test('history pagination exposes an exclusive cursor and keeps trend totals independent of page size', () => {
  let state: unknown = null;
  state = append(state, completed, now - 3000);
  state = append(state, rejected, now - 2000);
  state = append(state, completed, now - 1000);
  const firstQuery = parseExportExecutionHistoryQuery(new URLSearchParams('days=1&limit=2'));
  const first = exportExecutionHistoryView(state, firstQuery, now);
  assert.deepEqual(first.entries.map(entry => entry.id), [3, 2]);
  assert.equal(first.nextBefore, '2');
  assert.equal(first.matchingEntries, 3);
  assert.equal(first.summary.attempts, 3);
  const nextQuery = parseExportExecutionHistoryQuery(new URLSearchParams('days=1&limit=2&before=2'));
  const next = exportExecutionHistoryView(state, nextQuery, now);
  assert.deepEqual(next.entries.map(entry => entry.id), [1]);
  assert.equal(next.nextBefore, null);
  assert.equal(next.summary.attempts, 3);
});

test('JSON, NDJSON, and CSV exports carry the same safe rows and trend data', () => {
  let state: unknown = null;
  state = append(state, completed, now - 1000);
  state = append(state, rejected, now);
  const jsonQuery = parseExportExecutionHistoryQuery(new URLSearchParams('days=1&format=json'));
  const ndjsonQuery = parseExportExecutionHistoryQuery(new URLSearchParams('days=1&format=ndjson'));
  const csvQuery = parseExportExecutionHistoryQuery(new URLSearchParams('days=1&format=csv'));
  const json = exportExecutionHistoryDownload(state, jsonQuery, now);
  const ndjson = exportExecutionHistoryDownload(state, ndjsonQuery, now);
  const csv = exportExecutionHistoryDownload(state, csvQuery, now);
  const jsonView = JSON.parse(json.text);
  const records = ndjson.text.trim().split('\n').map(line => JSON.parse(line));
  assert.equal(json.filename, 'subhub-export-execution-history.json');
  assert.equal(jsonView.entries.length, 2);
  assert.equal(jsonView.daily.length, EXPORT_COMPATIBILITY_FORMATS.length);
  assert.equal(records[0].type, 'metadata');
  assert.equal(records.filter(record => record.type === 'entry').length, 2);
  assert.equal(records.filter(record => record.type === 'daily').length, EXPORT_COMPATIBILITY_FORMATS.length);
  assert.match(csv.text, /^\uFEFF"record_type"/);
  assert.match(csv.text, /"entry","2"/);
  assert.match(csv.text, /"daily","","2026-06-20"/);
  for (const output of [json.text, ndjson.text, csv.text]) {
    assert.doesNotMatch(output, /password|server|nodeId|private\.example/);
  }
});
