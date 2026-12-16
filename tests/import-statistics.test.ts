import assert from 'node:assert/strict';
import test from 'node:test';
import { appendImportStatistic, importStatisticsDownload, importStatisticsView, IMPORT_STATISTICS_LIMITS,
  manageImportStatistics, parseImportStatisticsQuery, readImportStatistics } from '../src/import-statistics';

const now = Date.parse('2026-12-16T12:00:00.000Z');
const event = (overrides: Record<string, unknown> = {}) => ({ kind: 'links' as const, sourceType: 'manual' as const,
  added: 2, skipped: 1, total: 3, errorCount: 0, ...overrides });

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
    { days: 30, kind: null, sourceType: null, offset: 0, limit: 100, format: 'json', download: false }, now);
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
  const query = parseImportStatisticsQuery(new URLSearchParams('days=2&offset=0&limit=2'));
  const view = importStatisticsView(state, query, now);
  assert.deepEqual(view.summary, { batches: 3, added: 3, skipped: 3, total: 6, errors: 2,
    byKind: [{ kind: 'clash', batches: 1, added: 0, skipped: 2 }, { kind: 'links', batches: 1, added: 2, skipped: 1 },
      { kind: 'singbox', batches: 1, added: 1, skipped: 0 }],
    bySourceType: [{ sourceType: 'manual', batches: 2, added: 2, skipped: 3 },
      { sourceType: 'subscription', batches: 1, added: 1, skipped: 0 }] });
  assert.equal(view.entries.length, 2);
  assert.equal(view.nextOffset, 2);
  const filtered = importStatisticsView(state, { ...query, kind: 'singbox', sourceType: 'subscription' }, now);
  assert.equal(filtered.totalEntries, 1);
  const json = importStatisticsDownload(state, { ...query, format: 'json' }, now);
  assert.equal(JSON.parse(json.text).entries.length, 3);
  const ndjson = importStatisticsDownload(state, { ...query, format: 'ndjson' }, now).text.trimEnd().split('\n');
  assert.equal(JSON.parse(ndjson[0]).type, 'metadata');
  assert.equal(ndjson.filter(line => JSON.parse(line).type === 'entry').length, 3);
  const csv = importStatisticsDownload(state, { ...query, format: 'csv' }, now).text;
  assert.ok(csv.startsWith('\uFEFF"id","at_utc","kind","source_type"'));
  assert.equal(csv.split('\r\n').length, 5);
});

test('import statistics query parameters reject duplicates, invalid filters, bounds and formats', () => {
  for (const value of ['days=0', 'days=91', 'days=1&days=2', 'kind=private', 'sourceType=url', 'offset=512',
    'limit=101', 'format=xml', 'download=true', 'unknown=1']) {
    assert.throws(() => parseImportStatisticsQuery(new URLSearchParams(value)), /参数无效/);
  }
  assert.equal(parseImportStatisticsQuery(new URLSearchParams('kind=clash&sourceType=manual&format=csv&download=1')).download, true);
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
