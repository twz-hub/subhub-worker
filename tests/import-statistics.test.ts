import assert from 'node:assert/strict';
import test from 'node:test';
import { appendImportStatistic, importStatisticsDownload, importStatisticsView, IMPORT_STATISTICS_LIMITS,
  manageImportStatistics, parseImportStatisticsQuery, readImportStatistics } from '../src/import-statistics';

const now = Date.parse('2026-12-16T12:00:00.000Z');
const event = (overrides: Record<string, unknown> = {}) => ({ kind: 'links' as const, sourceType: 'manual' as const,
  added: 2, skipped: 1, total: 3, errorCount: 0, ...overrides });

function legacyImportStatisticsCursor(cursor: string) {
  const encoded = cursor.split('.')[0];
  const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as Record<string, unknown>;
  delete payload.compare;
  const legacyEncoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
  let checksum = 0x811c9dc5;
  const checksumInput = `subhub-import-statistics-cursor-v1.${legacyEncoded}`;
  for (let index = 0; index < checksumInput.length; index++) {
    checksum = Math.imul(checksum ^ checksumInput.charCodeAt(index), 0x01000193);
  }
  return `${legacyEncoded}.${(checksum >>> 0).toString(16).padStart(8, '0')}`;
}

test('import statistics retain bounded, privacy-safe successful batch evidence', () => {
  let state: unknown;
  for (let index = 0; index < IMPORT_STATISTICS_LIMITS.entries + 1; index++) {
    const appended = appendImportStatistic(state, event(), now + index);
    assert.equal(appended.appended, true);
    state = appended.state;
  }
  const read = readImportStatistics(state, now + IMPORT_STATISTICS_LIMITS.entries);
  assert.equal(read.degraded, false);
  assert.equal(read.state.sequence, IMPORT_STATISTICS_LIMITS.entries + 1);
  assert.equal(read.state.entries.length, IMPORT_STATISTICS_LIMITS.entries);
  assert.equal(read.state.entries[0].id, 2);
  assert.doesNotMatch(JSON.stringify(read.state), /password|server|token|url|secret|nodeId/i);
});

test('import statistics reject malformed evidence and prune records older than the retained window', () => {
  const oldState = { version: 1, sequence: 1, entries: [{ ...event(), id: 1,
    at: now - IMPORT_STATISTICS_LIMITS.maxAgeMs - 1 }] };
  const appended = appendImportStatistic(oldState, event({ sourceType: 'subscription' }), now);
  assert.equal(appended.appended, true);
  assert.deepEqual(appended.state.entries.map(entry => entry.id), [2]);
  assert.equal(appendImportStatistic({ version: 1, sequence: 1, entries: [{ ...event(), url: 'https://private.invalid', id: 1, at: now }] },
    event(), now).appended, false);
  const mismatch = appendImportStatistic(undefined, event({ total: 4 }), now);
  assert.equal(mismatch.appended, false);
  const report = importStatisticsView({ version: 1, sequence: 1, entries: [{ ...event(), id: 1, at: now, address: 'private.invalid' }] },
    { days: 30, from: '2026-11-17', through: '2026-12-16', kind: null, sourceType: null, outcome: null,
      offset: 0, limit: 100, format: 'json', download: false }, now);
  assert.equal(report.degraded, true);
  assert.deepEqual(report.entries, []);
  assert.doesNotMatch(JSON.stringify(report), /private\.invalid/);
});

test('import statistics aggregate filters and provide stable JSON, NDJSON, CSV downloads', () => {
  let state: unknown;
  state = appendImportStatistic(state, event(), now - 86_400_000).state;
  state = appendImportStatistic(state, event({ kind: 'singbox', sourceType: 'subscription', added: 1, skipped: 0,
    total: 1, errorCount: 2 }), now - 1000).state;
  state = appendImportStatistic(state, event({ kind: 'clash', added: 0, skipped: 2, total: 2 }), now).state;
  const query = parseImportStatisticsQuery(new URLSearchParams('days=2&offset=0&limit=2'), now);
  const view = importStatisticsView(state, query, now);
  assert.deepEqual(view.summary, { batches: 3, added: 3, skipped: 3, total: 6, errors: 2,
    byKind: [{ kind: 'clash', batches: 1, added: 0, skipped: 2 }, { kind: 'links', batches: 1, added: 2, skipped: 1 },
      { kind: 'singbox', batches: 1, added: 1, skipped: 0 }],
    bySourceType: [{ sourceType: 'manual', batches: 2, added: 2, skipped: 3 },
      { sourceType: 'subscription', batches: 1, added: 1, skipped: 0 }],
    byOutcome: [{ outcome: 'clean', batches: 0, added: 0, skipped: 0, errors: 0 },
      { outcome: 'skipped', batches: 2, added: 2, skipped: 3, errors: 0 },
      { outcome: 'errors', batches: 1, added: 1, skipped: 0, errors: 2 }] });
  assert.equal(view.entries.length, 2);
  assert.equal(view.nextOffset, 2);
  const filtered = importStatisticsView(state, { ...query, kind: 'singbox', sourceType: 'subscription', outcome: 'errors' }, now);
  assert.equal(filtered.totalEntries, 1);
  assert.equal(filtered.entries[0].kind, 'singbox');
  assert.deepEqual(filtered.filters, { kind: 'singbox', sourceType: 'subscription', outcome: 'errors' });
  const json = importStatisticsDownload(state, { ...query, format: 'json' }, now);
  assert.equal(JSON.parse(json.text).entries.length, 3);
  const ndjson = importStatisticsDownload(state, { ...query, format: 'ndjson' }, now).text.trimEnd().split('\n');
  assert.equal(JSON.parse(ndjson[0]).type, 'metadata');
  assert.equal(ndjson.filter(line => JSON.parse(line).type === 'entry').length, 3);
  const csv = importStatisticsDownload(state, { ...query, format: 'csv' }, now).text;
  assert.ok(csv.startsWith('\uFEFF"id","at_utc","kind","source_type"'));
  assert.equal(csv.split('\r\n').length, 5);
});

test('import statistics UTC ranges and outcome filters combine with existing facets and stable pagination', () => {
  let state: unknown;
  state = appendImportStatistic(state, event(), now - 2 * 86_400_000).state;
  state = appendImportStatistic(state, event({ kind: 'clash', sourceType: 'subscription', added: 4, skipped: 0,
    total: 4 }), Date.parse('2026-12-15T23:59:59.999Z')).state;
  state = appendImportStatistic(state, event({ kind: 'clash', sourceType: 'subscription', added: 3, skipped: 2,
    total: 5 }), Date.parse('2026-12-16T00:00:00.000Z')).state;
  state = appendImportStatistic(state, event({ kind: 'clash', sourceType: 'subscription', added: 2, skipped: 0,
    total: 2, errorCount: 1 }), now).state;
  const query = parseImportStatisticsQuery(new URLSearchParams('from=2026-12-15&through=2026-12-16&kind=clash&sourceType=subscription'), now);
  assert.equal(query.days, 2);
  assert.equal(query.from, '2026-12-15');
  assert.equal(query.through, '2026-12-16');
  const firstPage = importStatisticsView(state, { ...query, limit: 1 }, now);
  const secondPage = importStatisticsView(state, { ...query, offset: 1, limit: 1 }, now);
  assert.equal(firstPage.totalEntries, 3);
  assert.equal(firstPage.entries[0].id, 2);
  assert.equal(firstPage.nextOffset, 1);
  assert.equal(secondPage.entries[0].id, 3);
  assert.equal(secondPage.nextOffset, 2);
  assert.equal(importStatisticsView(state, { ...query, outcome: 'clean' }, now).entries[0].id, 2);
  assert.deepEqual(importStatisticsView(state, { ...query, outcome: 'skipped' }, now).entries.map(entry => entry.id), [3]);
  assert.deepEqual(importStatisticsView(state, { ...query, outcome: 'errors' }, now).entries.map(entry => entry.id), [4]);
  const downloaded = JSON.parse(importStatisticsDownload(state, { ...query, outcome: 'skipped', format: 'json' }, now).text);
  assert.deepEqual(downloaded.entries.map((entry: { id: number }) => entry.id), [3]);
  assert.deepEqual(downloaded.window, { from: '2026-12-15', through: '2026-12-16', days: 2, timezone: 'UTC' });
  assert.deepEqual(downloaded.filters, { kind: 'clash', sourceType: 'subscription', outcome: 'skipped' });
});

test('import statistics compare adjacent UTC windows with shared filters and relative-day deltas', () => {
  let state: unknown;
  state = appendImportStatistic(state, event({ added: 1, skipped: 0, total: 1 }), Date.parse('2026-12-13T12:00:00.000Z')).state;
  state = appendImportStatistic(state, event({ added: 2, skipped: 1, total: 3, errorCount: 1 }),
    Date.parse('2026-12-14T12:00:00.000Z')).state;
  state = appendImportStatistic(state, event({ kind: 'clash', sourceType: 'subscription', added: 4, skipped: 0,
    total: 4 }), Date.parse('2026-12-15T12:00:00.000Z')).state;
  state = appendImportStatistic(state, event({ kind: 'clash', sourceType: 'subscription', added: 3, skipped: 1,
    total: 4, errorCount: 2 }), now).state;

  const query = parseImportStatisticsQuery(new URLSearchParams(
    'from=2026-12-15&through=2026-12-16&compare=previous'), now);
  const report = importStatisticsView(state, query, now);
  const comparison = report.comparison!;
  assert.deepEqual(report.filters, { kind: null, sourceType: null, outcome: null, compare: 'previous' });
  assert.deepEqual({ from: comparison.windows.current.from, through: comparison.windows.current.through,
    complete: comparison.windows.current.complete },
  { from: '2026-12-15', through: '2026-12-16', complete: true });
  assert.deepEqual({ from: comparison.windows.previous.from, through: comparison.windows.previous.through,
    complete: comparison.windows.previous.complete },
  { from: '2026-12-13', through: '2026-12-14', complete: true });
  assert.deepEqual(comparison.current, { batches: 2, added: 7, skipped: 1, total: 8, errors: 2 });
  assert.deepEqual(comparison.previous, { batches: 2, added: 3, skipped: 1, total: 4, errors: 1 });
  assert.deepEqual(comparison.delta, { batches: 0, added: 4, skipped: 0, total: 4, errors: 1 });
  assert.deepEqual(comparison.trend.map(row => [row.relativeDay, row.currentDay, row.previousDay,
    row.current?.batches, row.previous?.batches, row.delta?.added]), [
    [1, '2026-12-15', '2026-12-13', 1, 1, 3],
    [2, '2026-12-16', '2026-12-14', 1, 1, 1],
  ]);

  const filtered = parseImportStatisticsQuery(new URLSearchParams(
    'from=2026-12-15&through=2026-12-16&compare=previous&kind=clash&sourceType=subscription&outcome=errors'), now);
  const filteredReport = importStatisticsView(state, filtered, now);
  assert.deepEqual(filteredReport.comparison!.current, { batches: 1, added: 3, skipped: 1, total: 4, errors: 2 });
  assert.deepEqual(filteredReport.comparison!.previous, { batches: 0, added: 0, skipped: 0, total: 0, errors: 0 });
  assert.deepEqual(filteredReport.comparison!.delta, { batches: 1, added: 3, skipped: 1, total: 4, errors: 2 });

  const csv = importStatisticsDownload(state, { ...query, format: 'csv', download: true }, now).text;
  assert.match(csv, /"record_type","record_json","id","at_utc"/);
  assert.ok(csv.includes('"metadata","{""scope""'));
  assert.ok(csv.includes('""comparison"":{""mode"":""previous""'));
  assert.ok(csv.includes('"daily","{""day"":'));
  assert.ok(csv.includes('"batch","","4",'));
  const ndjson = importStatisticsDownload(state, { ...query, format: 'ndjson', download: true }, now).text
    .trimEnd().split('\n').map(line => JSON.parse(line));
  assert.equal(ndjson[0].type, 'metadata');
  assert.equal(ndjson[0].comparison.delta.added, 4);
});

test('import statistics compare marks incomplete windows without presenting zero or deltas', () => {
  const pruned = { version: 1, sequence: 4, entries: [{ ...event(), id: 4, at: now }] };
  const query = parseImportStatisticsQuery(new URLSearchParams(
    'from=2026-12-16&through=2026-12-16&compare=previous'), now);
  const report = importStatisticsView(pruned, query, now);
  const comparison = report.comparison!;
  assert.equal(comparison.complete, false);
  assert.equal(comparison.current, null);
  assert.equal(comparison.previous, null);
  assert.equal('delta' in comparison, false);
  assert.equal(comparison.windows.current.complete, false);
  assert.equal(comparison.windows.previous.complete, false);
  assert.equal(comparison.trend[0].current, null);
  assert.equal(comparison.trend[0].previous, null);
  assert.equal('delta' in comparison.trend[0], false);
});

test('import statistics comparison cursors bind the comparison and retain both windows on their snapshot', () => {
  let state: unknown;
  state = appendImportStatistic(state, event(), Date.parse('2026-12-15T12:00:00.000Z')).state;
  state = appendImportStatistic(state, event({ added: 3, skipped: 0, total: 3 }), now).state;
  const query = parseImportStatisticsQuery(new URLSearchParams(
    'from=2026-12-15&through=2026-12-16&compare=previous&limit=1'), now);
  const first = importStatisticsView(state, query, now);
  assert.equal(first.comparison!.current!.batches, 2);
  const cursor = first.nextCursor!;
  state = appendImportStatistic(state, event({ added: 5, skipped: 0, total: 5 }), now).state;

  const secondQuery = parseImportStatisticsQuery(new URLSearchParams({ from: '2026-12-15', through: '2026-12-16',
    compare: 'previous', limit: '1', cursor }), now);
  const second = importStatisticsView(state, secondQuery, now);
  assert.deepEqual(second.entries.map(entry => entry.id), [2]);
  assert.equal(second.comparison!.current!.batches, 2);
  assert.equal(second.comparison!.current!.added, 5);
  assert.throws(() => parseImportStatisticsQuery(new URLSearchParams({ from: '2026-12-15', through: '2026-12-16',
    limit: '1', cursor }), now));
});

test('import statistics continues legacy cursors without a comparison field', () => {
  let state: unknown;
  for (let index = 0; index < 2; index++) state = appendImportStatistic(state, event(), now).state;
  const query = parseImportStatisticsQuery(new URLSearchParams('days=1&limit=1'), now);
  const first = importStatisticsView(state, query, now);
  const legacyCursor = legacyImportStatisticsCursor(first.nextCursor!);
  const nextQuery = parseImportStatisticsQuery(new URLSearchParams({ days: '1', limit: '1', cursor: legacyCursor }), now);
  assert.equal(importStatisticsView(state, nextQuery, now).entries[0].id, 2);
});

test('import statistics cursor pages retain a bounded snapshot while new batches arrive', () => {
  let state: unknown;
  for (let index = 0; index < 3; index++) state = appendImportStatistic(state, event(), now).state;
  const query = parseImportStatisticsQuery(new URLSearchParams('days=1&limit=1'), now);
  const first = importStatisticsView(state, query, now);
  assert.equal(first.entries[0].id, 1);
  assert.equal(first.totalEntries, 3);
  assert.equal(first.nextOffset, 1);
  assert.equal(typeof first.nextCursor, 'string');

  state = appendImportStatistic(state, event({ sourceType: 'subscription' }), now).state;
  const secondQuery = parseImportStatisticsQuery(new URLSearchParams({ days: '1', limit: '1', cursor: first.nextCursor! }), now);
  const second = importStatisticsView(state, secondQuery, now);
  assert.equal(second.entries[0].id, 2);
  assert.equal(second.totalEntries, 3);
  assert.equal(second.summary.batches, 3);
  assert.equal(second.nextOffset, null);
  assert.equal(typeof second.nextCursor, 'string');

  const thirdQuery = parseImportStatisticsQuery(new URLSearchParams({ days: '1', limit: '1', cursor: second.nextCursor! }), now);
  const third = importStatisticsView(state, thirdQuery, now);
  assert.equal(third.entries[0].id, 3);
  assert.equal(third.totalEntries, 3);
  assert.equal(third.nextCursor, null);
});

test('import statistics cursors reject query drift, tampering, incompatible modes and changed retention', async () => {
  let state: unknown;
  for (let index = 0; index < 3; index++) state = appendImportStatistic(state, event(), now).state;
  const query = parseImportStatisticsQuery(new URLSearchParams('days=1&limit=1'), now);
  const first = importStatisticsView(state, query, now);
  const cursor = first.nextCursor!;

  for (const value of [
    `days=1&limit=2&cursor=${cursor}`,
    `days=1&limit=1&kind=clash&cursor=${cursor}`,
    `days=1&limit=1&offset=0&cursor=${cursor}`,
    `days=1&limit=1&format=json&cursor=${cursor}`,
    `days=1&limit=1&download=1&cursor=${cursor}`,
    `days=1&limit=1&cursor=${cursor}&cursor=${cursor}`,
    `days=1&limit=1&cursor=${'a'.repeat(513)}`,
  ]) assert.throws(() => parseImportStatisticsQuery(new URLSearchParams(value), now));
  const changedChecksum = `${cursor.slice(0, -1)}${cursor.endsWith('0') ? '1' : '0'}`;
  assert.throws(() => parseImportStatisticsQuery(new URLSearchParams({ days: '1', limit: '1', cursor: changedChecksum }), now));
  assert.throws(() => importStatisticsView(state, { ...query, cursor, offset: 1 }, now));
  assert.throws(() => importStatisticsView(state, { ...query, cursor, format: 'csv' }, now));

  const prunePreview = await manageImportStatistics(state, { action: 'preview', throughId: 1 }, now);
  const pruned = await manageImportStatistics(state, { action: 'apply', throughId: 1,
    expectedSequence: prunePreview.result.plan.expectedSequence, fingerprint: prunePreview.result.plan.fingerprint,
    confirmed: true }, now);
  assert.throws(() => importStatisticsView(pruned.state, { ...query, cursor }, now), /游标已过期/);

  let rotated = state;
  for (let index = 0; index < IMPORT_STATISTICS_LIMITS.entries; index++) {
    rotated = appendImportStatistic(rotated, event(), now + index + 1).state;
  }
  assert.throws(() => importStatisticsView(rotated, { ...query, cursor }, now + IMPORT_STATISTICS_LIMITS.entries), /游标已过期/);
});

test('import statistics query parameters reject duplicates, invalid filters, bounds and formats', () => {
  for (const value of ['days=0', 'days=91', 'days=1&days=2', 'kind=private', 'sourceType=url', 'offset=512',
    'limit=101', 'format=xml', 'download=true', 'outcome=unknown', 'compare=current', 'compare=previous&compare=previous',
    'from=2026-12-01', 'through=2026-12-01',
    'days=2&from=2026-12-01&through=2026-12-02', 'from=2026-02-29&through=2026-03-01',
    'from=2026-12-16T00:00:00.000Z&through=2026-12-16', 'from=2026-12-17&through=2026-12-17',
    'from=2026-12-16&through=2026-12-15', 'from=2026-09-17&through=2026-12-16',
    'from=2026-12-01&from=2026-12-02&through=2026-12-03', 'outcome=clean&outcome=errors', 'unknown=1']) {
    assert.throws(() => parseImportStatisticsQuery(new URLSearchParams(value), now), /参数无效|日期范围/);
  }
  const defaultQuery = parseImportStatisticsQuery(new URLSearchParams('kind=clash&sourceType=manual&format=csv&download=1'), now);
  assert.equal(defaultQuery.download, true);
  assert.deepEqual({ from: defaultQuery.from, through: defaultQuery.through, days: defaultQuery.days },
    { from: '2026-11-17', through: '2026-12-16', days: 30 });
});

test('import statistics reports when a requested window overlaps discarded or missing sequence evidence', () => {
  const pruned = { version: 1, sequence: 3, entries: [{ ...event(), id: 3, at: now }] };
  const query = parseImportStatisticsQuery(new URLSearchParams('from=2026-12-16&through=2026-12-16'), now);
  const partial = importStatisticsView(pruned, query, now);
  assert.equal(partial.partial, true);
  assert.equal(partial.coverage.complete, false);
  assert.equal(partial.coverage.retainedPrefixMissing, true);

  const full = { version: 1, sequence: 1, entries: [{ ...event(), id: 1, at: Date.parse('2026-12-16T00:00:00.000Z') }] };
  const complete = importStatisticsView(full, query, now);
  assert.equal(complete.partial, false);
  assert.equal(complete.coverage.complete, true);

  const gap = { version: 1, sequence: 3, entries: [
    { ...event(), id: 1, at: Date.parse('2026-12-16T01:00:00.000Z') },
    { ...event(), id: 3, at: Date.parse('2026-12-16T02:00:00.000Z') },
  ] };
  const gapReport = importStatisticsView(gap, query, now);
  assert.equal(gapReport.partial, true);
  assert.equal(gapReport.coverage.sequenceGapOverlapsWindow, true);
});

test('import statistics pruning previews an exact prefix and commits only with current sequence and fingerprint', async () => {
  let state: unknown;
  for (let index = 0; index < 4; index++) state = appendImportStatistic(state, event(), now + index).state;
  const preview = await manageImportStatistics(state, { action: 'preview', throughId: 2 }, now + 4);
  assert.equal(preview.changed, false);
  assert.deepEqual(preview.result.plan && { ...preview.result.plan, fingerprint: undefined }, {
    version: 1, scope: 'import_statistics_prune', throughId: 2, expectedSequence: 4, removeCount: 2,
    retainedCount: 2, fingerprint: undefined,
  });
  const command = { action: 'apply', throughId: 2, expectedSequence: preview.result.plan.expectedSequence,
    fingerprint: preview.result.plan.fingerprint, confirmed: true };
  const applied = await manageImportStatistics(state, command, now + 4);
  assert.equal(applied.changed, true);
  assert.equal(applied.result.removedCount, 2);
  assert.equal(applied.state.sequence, 4);
  assert.deepEqual(applied.state.entries.map(entry => entry.id), [3, 4]);
  assert.equal(appendImportStatistic(applied.state, event(), now + 5).state.sequence, 5);

  const appended = appendImportStatistic(state, event(), now + 5).state;
  await assert.rejects(manageImportStatistics(appended, command, now + 5), /版本冲突/);
  await assert.rejects(manageImportStatistics(state, { ...command, fingerprint: '0'.repeat(64) }, now + 4), /预览已变更/);
  await assert.rejects(manageImportStatistics(state, { ...command, throughId: 3 }, now + 4), /预览已变更/);
  await assert.rejects(manageImportStatistics(state, { action: 'preview', throughId: 5 }, now + 4), /边界/);
  await assert.rejects(manageImportStatistics({ version: 1, sequence: 4, entries: [], extra: true },
    { action: 'preview', throughId: 1 }, now + 4), /存储损坏/);
});
