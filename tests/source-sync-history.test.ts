import assert from 'node:assert/strict';
import test from 'node:test';
import { appendSourceSyncHistory, emptySourceSyncHistory, parseSourceSyncHistoryExportQuery,
  parseSourceSyncHistoryQuery, querySourceSyncHistory, readSourceSyncHistory, SOURCE_SYNC_HISTORY_LIMITS,
  SourceSyncHistoryCursorError, SourceSyncHistoryStorageCorruptionError, sourceSyncHistoryDownload } from '../src/source-sync-history.ts';

const counts = { added: 2, removed: 1, renamed: 0, retained: 3, linked: 0, unlinked: 0, nameConflicts: 0 };
const event = (sequence: number, sourceId = 'source-a', outcome: 'changed' | 'unchanged' | 'fetch_failed' = 'changed') => ({
  id: sequence, sourceId, outcome, at: 1_000 + sequence, ...(outcome === 'changed' ? { counts } : {}),
});

test('source sync history strictly parses bounded filters and rejects duplicates, unknown keys, and reversed ranges', () => {
  assert.deepEqual(parseSourceSyncHistoryQuery(new URLSearchParams('sourceId=source-a&outcome=changed&from=10&through=20&limit=3')),
    { sourceId: 'source-a', outcome: 'changed', from: 10, through: 20, beforeId: null, limit: 3 });
  assert.deepEqual(parseSourceSyncHistoryExportQuery(new URLSearchParams('format=csv&limit=64')).format, 'csv');
  for (const query of ['unknown=1', 'sourceId=x&sourceId=y', 'outcome=private', 'sourceId=bad%2Fid', 'limit=65',
    'beforeId=0', 'from=20&through=10', 'format=xml']) {
    assert.throws(() => query.includes('format=') ? parseSourceSyncHistoryExportQuery(new URLSearchParams(query))
      : parseSourceSyncHistoryQuery(new URLSearchParams(query)));
  }
});

test('source sync history appends fixed redacted events and retains a monotonic bounded cursor', () => {
  let state = emptySourceSyncHistory(true);
  state = appendSourceSyncHistory(state, 'source-a', 'changed', 1_001, counts);
  state = appendSourceSyncHistory(state, 'source-b', 'fetch_failed', 1_002);
  assert.equal(state.sequence, 2);
  assert.equal(state.legacyCoverageUnknown, true);
  const report = querySourceSyncHistory(state, parseSourceSyncHistoryQuery(new URLSearchParams('')),
    2_000);
  assert.equal(report.partial, true);
  assert.equal(report.coverage, 'legacy_observations_not_reconstructed');
  assert.deepEqual(report.entries.map(entry => [entry.id, entry.sourceId, entry.outcome]), [
    [2, 'source-b', 'fetch_failed'], [1, 'source-a', 'changed'],
  ]);
  assert.deepEqual(report.entries[1].counts, counts);
  for (let index = 2; index <= SOURCE_SYNC_HISTORY_LIMITS.entries + 3; index++) {
    state = appendSourceSyncHistory(state, 'source-a', 'unchanged', 1_000 + index);
  }
  assert.equal(state.entries.length, SOURCE_SYNC_HISTORY_LIMITS.entries);
  assert.equal(state.sequence, SOURCE_SYNC_HISTORY_LIMITS.entries + 4);
  assert.equal(state.truncated, true);
  assert.equal(readSourceSyncHistory(JSON.parse(JSON.stringify(state))).sequence, state.sequence);
  assert.equal(querySourceSyncHistory(state, parseSourceSyncHistoryQuery(new URLSearchParams('limit=1'))).entries[0].id, state.sequence);
});

test('source sync history filters then paginates and rejects a cursor outside the retained filter', () => {
  let state = emptySourceSyncHistory();
  state = appendSourceSyncHistory(state, 'source-a', 'changed', 1_001, counts);
  state = appendSourceSyncHistory(state, 'source-b', 'fetch_failed', 1_002);
  state = appendSourceSyncHistory(state, 'source-a', 'unchanged', 1_003);
  const first = querySourceSyncHistory(state, parseSourceSyncHistoryQuery(new URLSearchParams('sourceId=source-a&limit=1')));
  assert.deepEqual(first.entries.map(entry => entry.id), [3]);
  assert.equal(first.nextBeforeId, 3);
  const next = querySourceSyncHistory(state, parseSourceSyncHistoryQuery(new URLSearchParams('sourceId=source-a&limit=1&beforeId=3')));
  assert.deepEqual(next.entries.map(entry => entry.id), [1]);
  assert.equal(next.nextBeforeId, null);
  assert.throws(() => querySourceSyncHistory(state,
    parseSourceSyncHistoryQuery(new URLSearchParams('sourceId=source-a&beforeId=2'))), SourceSyncHistoryCursorError);
  assert.throws(() => querySourceSyncHistory(state,
    parseSourceSyncHistoryQuery(new URLSearchParams('beforeId=99'))), SourceSyncHistoryCursorError);
});

test('source sync history JSON, NDJSON, and CSV share the filtered projection and fixed integrity metadata', () => {
  let state = emptySourceSyncHistory();
  state = appendSourceSyncHistory(state, '-formula', 'changed', 1_001, counts);
  state = appendSourceSyncHistory(state, 'private-other', 'fetch_failed', 1_002);
  const outputs = (['json', 'ndjson', 'csv'] as const).map(format => sourceSyncHistoryDownload(state,
    parseSourceSyncHistoryExportQuery(new URLSearchParams(`format=${format}&sourceId=-formula`)), 2_000));
  const json = JSON.parse(outputs[0].text);
  const ndjson = outputs[1].text.trim().split('\n').map(line => JSON.parse(line));
  assert.equal(json.entries.length, 1);
  assert.deepEqual(ndjson.map(row => row.type), ['summary', 'sync']);
  assert.equal(Object.hasOwn(ndjson[0], 'entries'), false);
  assert.equal(ndjson[1].sourceId, json.entries[0].sourceId);
  assert.match(outputs[2].text, /"'\-formula"/);
  assert.doesNotMatch(outputs.map(output => output.text).join('\n'), /private-other/);
  assert.deepEqual(outputs.map(output => output.filename), [
    'subscription-sync-history.json', 'subscription-sync-history.ndjson', 'subscription-sync-history.csv',
  ]);
  assert.match(outputs[2].text, /\r\n/);
  assert.equal(outputs[0].contentType, 'application/json; charset=utf-8');
});

test('source sync history preserves legacy coverage and fails closed on malformed, inconsistent, or oversized state', () => {
  assert.equal(readSourceSyncHistory(undefined, true).legacyCoverageUnknown, true);
  const valid = { version: 1, sequence: 1, truncated: false, legacyCoverageUnknown: false, entries: [event(1)] };
  assert.doesNotThrow(() => readSourceSyncHistory(valid));
  const invalid = [
    { ...valid, version: 2 }, { ...valid, extra: true }, { ...valid, sequence: 2 },
    { ...valid, entries: [{ ...event(1), outcome: 'private' }] },
    { ...valid, entries: [{ ...event(1), counts: { ...counts, extra: 1 } }] },
    { ...valid, entries: [{ ...event(1), sourceId: 'bad/id' }] },
    { ...valid, entries: [{ ...event(1), at: -1 }] },
    { ...valid, entries: [event(1), event(1)] },
    { ...valid, sequence: 2, truncated: true, entries: [event(2), event(1)] },
    { ...valid, sequence: 2, truncated: true, entries: [event(1)] },
    { ...valid, entries: Array(300).fill(event(1)) },
  ];
  for (const state of invalid) assert.throws(() => readSourceSyncHistory(state), SourceSyncHistoryStorageCorruptionError);
});
