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
  assert.equal(quoted, false);
  fields.push(field);
  return fields;
}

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
    { days: 7, limit: 10, before: null, exportFormat: 'clash', status: 'rejected', outcome: null, reason: null,
      minDurationMs: null, maxDurationMs: null, format: 'json' });
  assert.deepEqual(parseExportExecutionHistoryQuery(new URLSearchParams()),
    { days: 30, limit: 50, before: null, exportFormat: null, status: null, outcome: null, reason: null,
      minDurationMs: null, maxDurationMs: null, format: 'json' });
  assert.deepEqual(parseExportExecutionHistoryQuery(new URLSearchParams(
    'outcome=blocked&reason=blocked_plan&minDurationMs=5&maxDurationMs=25')),
  { days: 30, limit: 50, before: null, exportFormat: null, status: null, outcome: 'blocked', reason: 'blocked_plan',
    minDurationMs: 5, maxDurationMs: 25, format: 'json' });
  for (const input of [
    'days=0', 'days=91', 'limit=101', 'before=0', 'exportFormat=raw', 'status=success', 'format=xml', 'unknown=1',
    'exportFormats=', 'exportFormats=raw', 'exportFormats=clash,clash', 'exportFormats=clash, singbox',
    'exportFormats=clash,mihomo,singbox,links,base64,clash', 'exportFormat=clash&exportFormats=singbox',
    'exportFormats=clash&exportFormats=singbox',
    'days=7&days=8', 'outcome=unknown', 'reason=unknown', 'minDurationMs=-1', 'minDurationMs=3600001',
    'maxDurationMs=3600001', 'minDurationMs=20&maxDurationMs=10', 'reason=stale_plan&reason=blocked_plan',
    'groupBy=reason', 'scope=full&groupBy=format', 'scope=statistics&groupBy=unknown',
    'scope=statistics&groupBy=durationBand,byteBand,durationBand',
    'scope=statistics&groupBy=status,status', 'scope=statistics&groupBy=status,unknown',
    'scope=statistics&groupBy=status,outcome,format,reason', 'scope=statistics&groupBy=',
    'idFrom=1', 'idThrough=2', 'idFrom=0&idThrough=2', 'idFrom=2&idThrough=1',
    'idFrom=01&idThrough=2', 'idFrom=1&idThrough=9007199254740992', 'idFrom=1&idFrom=2&idThrough=3',
    'from=2026-06-19T10:00:00.000Z', 'through=2026-06-19T10:00:00.000Z',
    'from=2026-02-30T10:00:00.000Z&through=2026-06-19T10:00:00.000Z',
    'from=2026-06-20T10:00:00.000Z&through=2026-06-19T10:00:00.000Z',
    'days=1&from=2026-06-19T10:00:00.000Z&through=2026-06-19T11:00:00.000Z',
    'from=2025-01-01T00:00:00.000Z&through=2026-06-19T10:00:00.000Z',
    'from=2026-06-19T10:00:00.000Z&from=2026-06-19T11:00:00.000Z&through=2026-06-19T12:00:00.000Z',
  ]) assert.throws(() => parseExportExecutionHistoryQuery(new URLSearchParams(input)), /查询无效/);
});

test('export format sets normalize to canonical order and filter comparisons and aggregates', () => {
  assert.deepEqual(parseExportExecutionHistoryQuery(new URLSearchParams('exportFormats=singbox,clash')).exportFormats,
    ['clash', 'singbox']);

  const previousFrom = Date.UTC(2026, 5, 19, 0, 0, 0);
  let state: unknown = null;
  state = append(state, completed, previousFrom);
  state = append(state, { ...rejected, format: 'singbox' }, previousFrom + 1_000);
  state = append(state, { ...completed, format: 'mihomo' }, previousFrom + 2_000);
  state = append(state, rejected, Date.UTC(2026, 5, 20, 10, 0, 0));
  state = append(state, { ...completed, format: 'singbox' }, now - 1_000);
  state = append(state, { ...completed, format: 'mihomo' }, now);

  const query = parseExportExecutionHistoryQuery(new URLSearchParams(
    'days=1&exportFormats=singbox,clash&compare=previous&scope=statistics&groupBy=format'));
  const report = exportExecutionHistoryView(state, query, now);
  assert.deepEqual(report.filters, { exportFormat: null, exportFormats: ['clash', 'singbox'], status: null, outcome: null,
    reason: null, minDurationMs: null, maxDurationMs: null });
  assert.equal(report.matchingEntries, 2);
  assert.deepEqual(report.summary, { attempts: 2, completed: 1, rejected: 1, selectedCount: 6, bytes: 2048,
    averageDurationMs: 22 });
  assert.deepEqual(report.comparison?.current, report.summary);
  assert.deepEqual(report.comparison?.previous, { attempts: 2, completed: 1, rejected: 1, selectedCount: 6,
    bytes: 2048, averageDurationMs: 22 });
  assert.deepEqual(report.comparison?.byFormat.map(row => [row.format, row.current.attempts, row.previous.attempts,
    row.delta?.attempts]), [['clash', 1, 0, 1], ['singbox', 1, 2, -1]]);
  assert.deepEqual(report.comparison?.daily.map(row => [row.period, row.current.summary.attempts,
    row.previous.summary.attempts, row.delta?.attempts]), [[1, 2, 2, 0]]);
  assert.deepEqual(report.statistics.groups?.map(row => [row.key, row.attempts]), [['clash', 1], ['singbox', 1]]);
  assert.deepEqual(report.entries, []);
  assert.deepEqual(report.daily, []);

  const downloadQuery = parseExportExecutionHistoryQuery(new URLSearchParams('days=1&exportFormats=singbox,clash'));
  const view = exportExecutionHistoryView(state, downloadQuery, now);
  const json = JSON.parse(exportExecutionHistoryDownload(state, downloadQuery, now).text);
  const ndjsonRows = exportExecutionHistoryDownload(state, { ...downloadQuery, format: 'ndjson' }, now).text.trim()
    .split('\n').map(line => JSON.parse(line));
  const csvLines = exportExecutionHistoryDownload(state, { ...downloadQuery, format: 'csv' }, now).text.slice(1)
    .trimEnd().split('\r\n').map(parseCsvRow);
  const csvHeaders = csvLines[0];
  const csvEntries = csvLines.slice(1).filter(row => row[csvHeaders.indexOf('record_type')] === 'entry');
  const expectedEntries = [[5, 'singbox'], [4, 'clash']];
  assert.deepEqual(view.entries.map(entry => [entry.id, entry.format]), expectedEntries);
  assert.deepEqual(json.entries.map((entry: { id: number; format: string }) => [entry.id, entry.format]), expectedEntries);
  assert.deepEqual(ndjsonRows.filter(row => row.type === 'entry').map(row => [row.id, row.format]), expectedEntries);
  assert.deepEqual(csvEntries.map(row => [Number(row[csvHeaders.indexOf('id')]), row[csvHeaders.indexOf('export_format')]]),
    expectedEntries);
  const expectedFormats = [['clash', 1], ['singbox', 1]];
  assert.deepEqual(view.daily.map(row => [row.format, row.attempts]), expectedFormats);
  assert.deepEqual(view.byFormat.map(row => [row.format, row.attempts]), expectedFormats);
  assert.deepEqual(json.daily.map((row: { format: string; attempts: number }) => [row.format, row.attempts]), expectedFormats);
  assert.deepEqual(json.byFormat.map((row: { format: string; attempts: number }) => [row.format, row.attempts]),
    expectedFormats);
  assert.deepEqual(ndjsonRows.filter(row => row.type === 'daily').map(row => [row.format, row.attempts]), expectedFormats);
  assert.deepEqual(ndjsonRows.filter(row => row.type === 'format').map(row => [row.format, row.attempts]), expectedFormats);
  const csvFormats = (type: string) => csvLines.slice(1).filter(row => row[csvHeaders.indexOf('record_type')] === type)
    .map(row => [row[csvHeaders.indexOf('export_format')], Number(row[csvHeaders.indexOf('attempts')])]);
  assert.deepEqual(csvFormats('daily'), expectedFormats);
  assert.deepEqual(csvFormats('format'), expectedFormats);
  assert.deepEqual(json.filters.exportFormats, ['clash', 'singbox']);
  assert.deepEqual(ndjsonRows[0].filters.exportFormats, ['clash', 'singbox']);
});

test('exact UTC report windows filter inclusively and compare the preceding equal-duration interval', () => {
  const from = Date.parse('2026-06-19T11:00:00.000Z');
  const through = Date.parse('2026-06-20T10:00:00.000Z');
  const duration = through - from + 1;
  const previousFrom = from - duration;
  let state: unknown = null;
  state = append(state, completed, previousFrom - 1);
  state = append(state, rejected, previousFrom + 10);
  state = append(state, completed, from - 1);
  state = append(state, completed, from);
  state = append(state, rejected, through);
  state = append(state, completed, through + 1);
  const query = parseExportExecutionHistoryQuery(new URLSearchParams(
    `from=${new Date(from).toISOString()}&through=${new Date(through).toISOString()}&compare=previous`));
  assert.equal(query.days, 2);
  assert.equal(query.fromAt, from);
  assert.equal(query.throughAt, through);
  const report = exportExecutionHistoryView(state, query, now);
  assert.equal(report.matchingEntries, 2);
  assert.equal(report.summary.attempts, 2);
  assert.equal(report.comparison?.complete, true);
  assert.equal(report.comparison?.current.attempts, 2);
  assert.equal(report.comparison?.previous.attempts, 2);
  assert.deepEqual(report.window, { from: '2026-06-19', through: '2026-06-20', days: 2,
    fromAt: '2026-06-19T11:00:00.000Z', throughAt: '2026-06-20T10:00:00.000Z' });
  assert.equal(report.daily.reduce((total, row) => total + row.attempts, 0), 2);
  assert.equal(report.comparison?.daily.length, 2);
  assert.ok(report.comparison?.daily.every(row =>
    Date.parse(row.current.through) - Date.parse(row.current.from) ===
      Date.parse(row.previous.through) - Date.parse(row.previous.from)));
  assert.throws(() => exportExecutionHistoryView(state, query, through - 1), /查询无效/);
});

test('summary scopes and previous-window comparison export complete real aggregates', () => {
  let state: unknown = null;
  const previousFrom = Date.UTC(2026, 5, 19, 0, 0, 0);
  state = append(state, completed, previousFrom + 1000);
  state = append(state, rejected, Date.UTC(2026, 5, 20, 0, 0, 0) + 1000);
  const compared = parseExportExecutionHistoryQuery(new URLSearchParams('days=1&compare=previous&scope=summary'));
  const report = exportExecutionHistoryView(state, compared, now);
  assert.equal(report.reportScope, 'summary');
  assert.equal(report.summary.attempts, 1);
  assert.equal(report.comparison?.complete, true);
  assert.deepEqual(report.comparison?.delta, { attempts: 0, completed: -1, rejected: 1,
    selectedCount: -2, bytes: -2048, averageDurationMs: -26 });
  assert.deepEqual(report.entries, []);
  assert.deepEqual(report.daily, []);
  const full = exportExecutionHistoryView(state, { ...compared, scope: 'full' }, now);
  assert.equal(full.entries.length, 1);
  assert.ok(full.daily.length > 0);
  const tooOld = exportExecutionHistoryView(state,
    parseExportExecutionHistoryQuery(new URLSearchParams('days=90&compare=previous&scope=statistics')), now);
  assert.equal(tooOld.comparison?.complete, false);
  assert.equal(tooOld.comparison?.delta, null);
  for (const query of ['compare=last', 'scope=xml', 'compare=previous&before=2', 'scope=full&scope=summary']) {
    assert.throws(() => parseExportExecutionHistoryQuery(new URLSearchParams(query)), /查询无效/);
  }
});

test('comparison daily and per-format slices agree across formats and suppress incomplete deltas', () => {
  const previousDay = Date.UTC(2026, 5, 19);
  let state: unknown = null;
  state = append(state, completed, previousDay + 60 * 60_000);
  state = append(state, rejected, previousDay + 2 * 60 * 60_000);
  state = append(state, { ...completed, format: 'clash', selectedCount: 3 }, Date.UTC(2026, 5, 20) + 60 * 60_000);
  state = append(state, { ...rejected, format: 'singbox', selectedCount: 1 }, Date.UTC(2026, 5, 20) + 2 * 60 * 60_000);
  const query = parseExportExecutionHistoryQuery(new URLSearchParams(
    'days=1&compare=previous&scope=summary&exportFormats=clash,singbox'));
  const json = JSON.parse(exportExecutionHistoryDownload(state, query, now).text);
  const ndjson = exportExecutionHistoryDownload(state, { ...query, format: 'ndjson' }, now).text.trimEnd()
    .split('\n').map(line => JSON.parse(line));
  const csv = exportExecutionHistoryDownload(state, { ...query, format: 'csv' }, now).text.slice(1)
    .trimEnd().split('\r\n').map(parseCsvRow);
  const csvHeaders = csv[0];
  const csvMetadata = csv[1];
  assert.deepEqual(ndjson[0].comparison, json.comparison);
  assert.deepEqual(JSON.parse(csvMetadata[csvHeaders.indexOf('comparison')]), json.comparison);
  assert.deepEqual(json.comparison.byFormat.map((row: any) => [row.format, row.current.attempts, row.previous.attempts,
    row.delta.attempts]), [['clash', 1, 1, 0], ['singbox', 1, 1, 0]]);
  assert.equal(json.comparison.daily.length, 1);
  assert.equal(json.comparison.daily[0].current.summary.attempts, 2);
  assert.equal(json.comparison.daily[0].previous.summary.attempts, 2);

  const incomplete = { version: 1, sequence: 2, entries: [{ ...completed, id: 2, at: now - 1000 }] };
  const incompleteJson = JSON.parse(exportExecutionHistoryDownload(incomplete, query, now).text);
  assert.equal(incompleteJson.comparison.complete, false);
  assert.equal(incompleteJson.comparison.delta, null);
  assert.ok(incompleteJson.comparison.byFormat.every((row: any) => row.delta === null));
  assert.ok(incompleteJson.comparison.daily.every((row: any) => row.delta === null));
  const incompleteNdjson = exportExecutionHistoryDownload(incomplete, { ...query, format: 'ndjson' }, now).text
    .trimEnd().split('\n').map(line => JSON.parse(line));
  const incompleteCsv = exportExecutionHistoryDownload(incomplete, { ...query, format: 'csv' }, now).text.slice(1)
    .trimEnd().split('\r\n').map(parseCsvRow);
  assert.deepEqual(incompleteNdjson[0].comparison, incompleteJson.comparison);
  assert.deepEqual(JSON.parse(incompleteCsv[1][incompleteCsv[0].indexOf('comparison')]), incompleteJson.comparison);
});

test('comparison accepts a complete log whose first event is in the current window', () => {
  const state = { version: 1, sequence: 1, entries: [{ ...completed, id: 1, at: now - 1000 }] };
  const query = parseExportExecutionHistoryQuery(new URLSearchParams('days=1&compare=previous&scope=summary'));
  const report = exportExecutionHistoryView(state, query, now);
  assert.equal(report.partial, false);
  assert.equal(report.comparison?.complete, true);
  assert.deepEqual(report.comparison?.previous, { attempts: 0, completed: 0, rejected: 0,
    selectedCount: 0, bytes: 0, averageDurationMs: 0 });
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

test('inclusive sequence ranges constrain pages, comparisons, aggregates, and all export formats', () => {
  const previous = Date.UTC(2026, 5, 19, 12);
  const current = Date.UTC(2026, 5, 20, 12);
  let state: unknown = null;
  state = append(state, completed, previous - 1_000);
  state = append(state, rejected, previous);
  state = append(state, completed, current - 3_000);
  state = append(state, { ...rejected, format: 'singbox', selectedCount: 1 }, current - 2_000);
  state = append(state, completed, current - 1_000);

  const firstQuery = parseExportExecutionHistoryQuery(new URLSearchParams(
    'days=2&limit=1&idFrom=2&idThrough=4'));
  const first = exportExecutionHistoryView(state, firstQuery, now);
  assert.deepEqual(first.entries.map(entry => entry.id), [4]);
  assert.equal(first.nextBefore, '4');
  assert.equal(first.matchingEntries, 3);
  assert.equal(first.summary.attempts, 3);
  assert.deepEqual(first.filters, { exportFormat: null, idFrom: 2, idThrough: 4, status: null, outcome: null,
    reason: null, minDurationMs: null, maxDurationMs: null });

  const next = exportExecutionHistoryView(state, parseExportExecutionHistoryQuery(new URLSearchParams(
    'days=2&limit=2&idFrom=2&idThrough=4&before=4')), now);
  assert.deepEqual(next.entries.map(entry => entry.id), [3, 2]);
  assert.equal(next.nextBefore, null);
  assert.equal(next.summary.attempts, 3);

  const comparisonQuery = parseExportExecutionHistoryQuery(new URLSearchParams(
    'days=1&scope=summary&compare=previous&idFrom=1&idThrough=4'));
  const compared = exportExecutionHistoryView(state, comparisonQuery, now);
  assert.equal(compared.comparison?.complete, true);
  assert.equal(compared.comparison?.current.attempts, 2);
  assert.equal(compared.comparison?.previous.attempts, 2);

  const attachmentQuery = parseExportExecutionHistoryQuery(new URLSearchParams(
    'days=2&scope=statistics&groupBy=format&idFrom=2&idThrough=4&format=json'));
  const json = JSON.parse(exportExecutionHistoryDownload(state, attachmentQuery, now).text);
  const ndjson = exportExecutionHistoryDownload(state, { ...attachmentQuery, format: 'ndjson' }, now).text.trimEnd()
    .split('\n').map(line => JSON.parse(line));
  const csvRows = exportExecutionHistoryDownload(state, { ...attachmentQuery, format: 'csv' }, now).text.slice(1)
    .trimEnd().split('\r\n').map(parseCsvRow);
  assert.deepEqual(json.filters, { exportFormat: null, idFrom: 2, idThrough: 4, status: null, outcome: null,
    reason: null, minDurationMs: null, maxDurationMs: null });
  assert.equal(json.summary.attempts, 3);
  assert.deepEqual(ndjson[0].filters, json.filters);
  assert.deepEqual(ndjson.filter(row => row.type === 'statistic').map(row => [row.key, row.attempts]),
    json.statistics.groups.map((row: { key: string; attempts: number }) => [row.key, row.attempts]));
  const csvHeaders = csvRows[0];
  assert.deepEqual(JSON.parse(csvRows[1][csvHeaders.indexOf('filters')]), json.filters);
  assert.deepEqual(csvRows.slice(1).filter(row => row[csvHeaders.indexOf('record_type')] === 'statistic')
    .map(row => [row[csvHeaders.indexOf('statistic_key')], Number(row[csvHeaders.indexOf('attempts')])]),
    json.statistics.groups.map((row: { key: string; attempts: number }) => [row.key, row.attempts]));
});

test('outcome, rejection reason and duration filters consistently constrain entries and trend aggregates', () => {
  let state: unknown = null;
  state = append(state, completed, now - 3000);
  state = append(state, rejected, now - 2000);
  state = append(state, { ...completed, durationMs: 120, selectedCount: 3 }, now - 1000);
  state = append(state, { format: 'singbox', status: 'rejected', outcome: 'review_required', selectedCount: 1,
    bytes: null, durationMs: 22, reason: 'review_required' }, now);
  const query = parseExportExecutionHistoryQuery(new URLSearchParams(
    'days=1&limit=1&outcome=blocked&reason=blocked_plan&minDurationMs=9&maxDurationMs=9'));
  const view = exportExecutionHistoryView(state, query, now);
  assert.deepEqual(view.entries.map(entry => entry.id), [2]);
  assert.equal(view.matchingEntries, 1);
  assert.deepEqual(view.summary, { completed: 0, rejected: 1, attempts: 1, selectedCount: 2, bytes: 0, averageDurationMs: 9 });
  assert.deepEqual(view.filters, { exportFormat: null, status: null, outcome: 'blocked', reason: 'blocked_plan',
    minDurationMs: 9, maxDurationMs: 9 });
  assert.equal(view.byFormat.find(row => row.format === 'clash')?.attempts, 1);
  assert.equal(view.byFormat.find(row => row.format === 'singbox')?.attempts, 0);
  assert.equal(view.daily.find(row => row.day === '2026-06-20' && row.format === 'clash')?.attempts, 1);

  const json = JSON.parse(exportExecutionHistoryDownload(state, query, now).text);
  assert.deepEqual(json.filters, view.filters);
  const ndjson = exportExecutionHistoryDownload(state, { ...query, format: 'ndjson' }, now).text;
  assert.deepEqual(JSON.parse(ndjson.split('\n')[0]).filters, view.filters);
  const csv = exportExecutionHistoryDownload(state, { ...query, format: 'csv' }, now).text;
  assert.match(csv, /"entry","2"/);
  assert.match(csv, /""reason"":""blocked_plan""/);
  assert.doesNotMatch(csv, /"entry","1"|"entry","3"|"entry","4"/);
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

test('selected-count and byte range filters constrain entries and all aggregate views', () => {
  let state: unknown = null;
  state = append(state, { ...completed, selectedCount: 1, bytes: 100 }, now - 3_000);
  state = append(state, { ...completed, selectedCount: 8, bytes: 8_000 }, now - 2_000);
  state = append(state, { ...rejected, selectedCount: 12, bytes: null }, now - 1_000);
  const query = parseExportExecutionHistoryQuery(new URLSearchParams(
    'days=1&minSelectedCount=2&maxSelectedCount=10&minBytes=1000&maxBytes=9000'));
  const view = exportExecutionHistoryView(state, query, now);
  assert.deepEqual(view.entries.map(entry => entry.id), [2]);
  assert.equal(view.matchingEntries, 1);
  assert.deepEqual(view.summary, { attempts: 1, completed: 1, rejected: 0, selectedCount: 8,
    bytes: 8000, averageDurationMs: 35 });
  assert.deepEqual(view.filters, { exportFormat: null, status: null, outcome: null, reason: null,
    minDurationMs: null, maxDurationMs: null, minSelectedCount: 2, maxSelectedCount: 10,
    minBytes: 1000, maxBytes: 9000 });
  assert.deepEqual(view.statistics.byStatus, [{ key: 'completed', attempts: 1, completed: 1, rejected: 0,
    selectedCount: 8, bytes: 8000, averageDurationMs: 35 }]);
  assert.deepEqual(view.statistics.byOutcome, [{ key: 'ready', attempts: 1, completed: 1, rejected: 0,
    selectedCount: 8, bytes: 8000, averageDurationMs: 35 }]);
  assert.equal(view.statistics.byDay.length, 1);
  for (const invalid of [
    'minSelectedCount=-1', 'maxSelectedCount=5001', 'minSelectedCount=9&maxSelectedCount=8',
    'minBytes=-1', 'maxBytes=67108865', 'minBytes=99&maxBytes=10',
  ]) assert.throws(() => parseExportExecutionHistoryQuery(new URLSearchParams(invalid)), /查询无效/);
});

test('statistics scope is a stable aggregate-only projection in JSON, NDJSON and CSV', () => {
  let state: unknown = null;
  state = append(state, completed, now - 2_000);
  state = append(state, rejected, now - 1_000);
  const query = parseExportExecutionHistoryQuery(new URLSearchParams('days=1&scope=statistics'));
  const view = exportExecutionHistoryView(state, query, now);
  assert.equal(view.reportScope, 'statistics');
  assert.deepEqual(view.entries, []);
  assert.deepEqual(view.daily, []);
  assert.deepEqual(view.byFormat, []);
  assert.deepEqual(view.statistics.byStatus.map(row => row.key), ['completed', 'rejected']);
  assert.deepEqual(view.statistics.byOutcome.map(row => row.key), ['blocked', 'ready']);
  assert.equal(view.statistics.byDay[0].attempts, 2);
  const ndjson = exportExecutionHistoryDownload(state, { ...query, format: 'ndjson' }, now).text;
  const ndjsonRows = ndjson.trim().split('\n').map(line => JSON.parse(line));
  assert.equal(ndjsonRows[0].type, 'metadata');
  assert.equal(ndjsonRows.filter(row => row.type === 'entry').length, 0);
  assert.equal(ndjsonRows.filter(row => row.type === 'statistic').length, 5);
  const csv = exportExecutionHistoryDownload(state, { ...query, format: 'csv' }, now).text;
  assert.match(csv, /"record_type","id"/);
  assert.match(csv, /"statistic",""/);
  assert.doesNotMatch(csv, /"entry","/);
  const csvRows = csv.trimEnd().split('\r\n');
  const fieldCount = (line: string) => {
    let quoted = false;
    let fields = 1;
    for (let index = 0; index < line.length; index++) {
      if (line[index] === '"') {
        if (quoted && line[index + 1] === '"') index++;
        else quoted = !quoted;
      } else if (line[index] === ',' && !quoted) fields++;
    }
    assert.equal(quoted, false);
    return fields;
  };
  assert.ok(csvRows.every(row => fieldCount(row) === fieldCount(csvRows[0])));
});

test('statistics scope can isolate a reason or format breakdown across JSON and attachments', () => {
  let state: unknown = null;
  state = append(state, completed, now - 2_000);
  state = append(state, rejected, now - 1_000);
  const query = parseExportExecutionHistoryQuery(new URLSearchParams('days=1&scope=statistics&groupBy=reason'));
  const report = exportExecutionHistoryView(state, query, now);
  assert.deepEqual(report.statistics, { byStatus: [], byOutcome: [], byDay: [], groupBy: 'reason', groups: [
    { key: 'blocked_plan', attempts: 1, completed: 0, rejected: 1, selectedCount: 2, bytes: 0, averageDurationMs: 9 },
    { key: 'completed', attempts: 1, completed: 1, rejected: 0, selectedCount: 4, bytes: 2048, averageDurationMs: 35 },
  ] });
  const json = JSON.parse(exportExecutionHistoryDownload(state, query, now).text);
  assert.equal(json.statistics.groupBy, 'reason');
  const ndjson = exportExecutionHistoryDownload(state, { ...query, format: 'ndjson' }, now).text.trimEnd().split('\n')
    .map(line => JSON.parse(line));
  assert.deepEqual(ndjson.filter(row => row.type === 'statistic').map(row => [row.dimension, row.key]), [
    ['reason', 'blocked_plan'], ['reason', 'completed'],
  ]);
  const csv = exportExecutionHistoryDownload(state, { ...query, format: 'csv' }, now).text;
  assert.match(csv, /"statistic".*"reason","blocked_plan"/);
  assert.doesNotMatch(csv, /"entry","/);
});

test('statistics supports canonical bounded composite groups consistently across JSON, NDJSON, and CSV', () => {
  let state: unknown = null;
  state = append(state, completed, now - 3_000);
  state = append(state, rejected, now - 2_000);
  state = append(state, { ...rejected, format: 'singbox', outcome: 'review_required', reason: 'review_required',
    selectedCount: 1, durationMs: 22 }, now - 1_000);
  const query = parseExportExecutionHistoryQuery(new URLSearchParams(
    'days=1&scope=statistics&groupBy=reason,outcome'));
  assert.equal(query.groupBy, 'outcome,reason');
  const report = exportExecutionHistoryView(state, query, now);
  const expected = [
    { key: '{"outcome":"blocked","reason":"blocked_plan"}', dimensions: { outcome: 'blocked', reason: 'blocked_plan' },
      attempts: 1, completed: 0, rejected: 1, selectedCount: 2, bytes: 0, averageDurationMs: 9 },
    { key: '{"outcome":"ready","reason":"completed"}', dimensions: { outcome: 'ready', reason: 'completed' },
      attempts: 1, completed: 1, rejected: 0, selectedCount: 4, bytes: 2048, averageDurationMs: 35 },
    { key: '{"outcome":"review_required","reason":"review_required"}',
      dimensions: { outcome: 'review_required', reason: 'review_required' }, attempts: 1, completed: 0, rejected: 1,
      selectedCount: 1, bytes: 0, averageDurationMs: 22 },
  ];
  assert.deepEqual(report.statistics, { byStatus: [], byOutcome: [], byDay: [], groupBy: 'outcome,reason', groups: expected });

  const json = JSON.parse(exportExecutionHistoryDownload(state, query, now).text);
  assert.deepEqual(json.statistics.groups, expected);
  const ndjson = exportExecutionHistoryDownload(state, { ...query, format: 'ndjson' }, now).text.trimEnd()
    .split('\n').map(line => JSON.parse(line)).filter(row => row.type === 'statistic');
  assert.deepEqual(ndjson.map(({ dimension, key, dimensions, attempts }) => ({ dimension, key, dimensions, attempts })),
    expected.map(({ key, dimensions, attempts }) => ({ dimension: 'outcome,reason', key, dimensions, attempts })));

  const csv = exportExecutionHistoryDownload(state, { ...query, format: 'csv' }, now).text;
  const rows = csv.slice(1).trimEnd().split('\r\n').map(parseCsvRow);
  const headers = rows[0];
  const statistics = rows.slice(1).filter(row => row[headers.indexOf('record_type')] === 'statistic');
  assert.equal(statistics.length, expected.length);
  assert.ok(statistics.every(row => row[headers.indexOf('statistic_dimension')] === 'outcome,reason'));
  assert.deepEqual(statistics.map(row => ({ key: row[headers.indexOf('statistic_key')],
    dimensions: JSON.parse(row[headers.indexOf('statistic_dimensions')]),
    attempts: Number(row[headers.indexOf('attempts')]) })), expected.map(({ key, dimensions, attempts }) => ({ key, dimensions, attempts })));

  const filtered = exportExecutionHistoryView(state, { ...query, outcome: 'blocked' }, now);
  assert.equal(filtered.summary.attempts, 1);
  assert.equal(filtered.statistics.groups?.length, 1);
  assert.equal(filtered.statistics.groups?.[0].key, expected[0].key);
});

test('statistics groups execution duration and output bytes into deterministic bands in every format', () => {
  let state: unknown = null;
  state = append(state, { ...completed, durationMs: 9, bytes: 0 }, now - 5_000);
  state = append(state, { ...completed, durationMs: 10, bytes: 1_024 }, now - 4_000);
  state = append(state, { ...completed, durationMs: 1_000, bytes: 65_536 }, now - 3_000);
  state = append(state, { ...completed, durationMs: 60_000, bytes: 16_777_216 }, now - 2_000);
  state = append(state, { ...rejected, durationMs: 9 }, now - 1_000);
  const query = parseExportExecutionHistoryQuery(new URLSearchParams(
    'days=1&scope=statistics&groupBy=byteBand,durationBand'));
  assert.equal(query.groupBy, 'durationBand,byteBand');
  const report = exportExecutionHistoryView(state, query, now);
  const groups = report.statistics.groups!;
  assert.deepEqual(groups.map(({ dimensions, attempts }) => ({ dimensions, attempts })), [
    { dimensions: { durationBand: '0-9ms', byteBand: '0-1023B' }, attempts: 1 },
    { dimensions: { durationBand: '0-9ms', byteBand: 'unavailable' }, attempts: 1 },
    { dimensions: { durationBand: '1-4s', byteBand: '64-255KiB' }, attempts: 1 },
    { dimensions: { durationBand: '10-49ms', byteBand: '1-15KiB' }, attempts: 1 },
    { dimensions: { durationBand: '60s+', byteBand: '16MiB+' }, attempts: 1 },
  ]);

  const json = JSON.parse(exportExecutionHistoryDownload(state, query, now).text);
  assert.deepEqual(json.statistics.groups, groups);
  const ndjson = exportExecutionHistoryDownload(state, { ...query, format: 'ndjson' }, now).text.trimEnd()
    .split('\n').map(line => JSON.parse(line)).filter(row => row.type === 'statistic');
  assert.deepEqual(ndjson.map(row => [row.dimension, row.dimensions, row.attempts]), groups.map(row =>
    ['durationBand,byteBand', row.dimensions, row.attempts]));
  const csv = exportExecutionHistoryDownload(state, { ...query, format: 'csv' }, now).text;
  const rows = csv.slice(1).trimEnd().split('\r\n').map(parseCsvRow);
  const headers = rows[0];
  const statistics = rows.slice(1).filter(row => row[headers.indexOf('record_type')] === 'statistic');
  assert.equal(statistics.length, groups.length);
  assert.ok(statistics.every(row => row[headers.indexOf('statistic_dimension')] === 'durationBand,byteBand'));
  assert.deepEqual(statistics.map(row => JSON.parse(row[headers.indexOf('statistic_dimensions')])), groups.map(row => row.dimensions));
});

test('statistics group selection load by bounded bands and retain outcome context in exports', () => {
  const selectedCounts = [0, 1, 9, 10, 49, 50, 99, 100, 499, 500, 999, 1_000, 5_000];
  let state: unknown = null;
  selectedCounts.forEach((selectedCount, index) => {
    const event = selectedCount === 0
      ? { ...rejected, outcome: 'empty' as const, reason: 'empty_selection' as const, selectedCount }
      : { ...completed, selectedCount };
    state = append(state, event, now - (selectedCounts.length - index) * 100);
  });
  const query = parseExportExecutionHistoryQuery(new URLSearchParams(
    'days=1&scope=statistics&groupBy=selectedCountBand,outcome'));
  assert.equal(query.groupBy, 'outcome,selectedCountBand');
  const report = exportExecutionHistoryView(state, query, now);
  const groups = report.statistics.groups!;
  assert.deepEqual(groups.map(({ dimensions, attempts, selectedCount }) => ({ dimensions, attempts, selectedCount })), [
    { dimensions: { outcome: 'empty', selectedCountBand: '0' }, attempts: 1, selectedCount: 0 },
    { dimensions: { outcome: 'ready', selectedCountBand: '1-9' }, attempts: 2, selectedCount: 10 },
    { dimensions: { outcome: 'ready', selectedCountBand: '10-49' }, attempts: 2, selectedCount: 59 },
    { dimensions: { outcome: 'ready', selectedCountBand: '100-499' }, attempts: 2, selectedCount: 599 },
    { dimensions: { outcome: 'ready', selectedCountBand: '1000-5000' }, attempts: 2, selectedCount: 6_000 },
    { dimensions: { outcome: 'ready', selectedCountBand: '50-99' }, attempts: 2, selectedCount: 149 },
    { dimensions: { outcome: 'ready', selectedCountBand: '500-999' }, attempts: 2, selectedCount: 1_499 },
  ]);

  const ndjson = exportExecutionHistoryDownload(state, { ...query, format: 'ndjson' }, now).text.trimEnd()
    .split('\n').map(line => JSON.parse(line)).filter(row => row.type === 'statistic');
  assert.deepEqual(ndjson.map(row => [row.dimension, row.dimensions]), groups.map(row => ['outcome,selectedCountBand', row.dimensions]));
  const csv = exportExecutionHistoryDownload(state, { ...query, format: 'csv' }, now).text;
  const rows = csv.slice(1).trimEnd().split('\r\n').map(parseCsvRow);
  const headers = rows[0];
  const csvGroups = rows.slice(1).filter(row => row[headers.indexOf('record_type')] === 'statistic');
  assert.deepEqual(csvGroups.map(row => JSON.parse(row[headers.indexOf('statistic_dimensions')])), groups.map(row => row.dimensions));
  assert.equal(parseExportExecutionHistoryQuery(new URLSearchParams(
    'days=1&scope=statistics&groupBy=selectedCountBand')).groupBy, 'selectedCountBand');
});
