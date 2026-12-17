import assert from 'node:assert/strict';
import test from 'node:test';
import { appendAuditRetentionHistory, exportAuditRetentionHistory, parseAuditRetentionHistoryExportQuery,
  parseAuditRetentionHistoryQuery, queryAuditRetentionHistory,
  readAuditRetentionHistory } from '../src/audit-retention-history';

const now = Date.parse('2026-12-17T12:00:00.000Z');

function change(policyRevision: number, previousMaxAgeDays: 1 | 3 | 7, maxAgeDays: 1 | 3 | 7) {
  return { policyRevision, previousMaxAgeDays, maxAgeDays, expectedSequence: policyRevision + 10,
    entriesBeforeApply: 12, prunedEntries: 5, retainedEntries: 7 };
}

test('retention policy changes persist bounded, redacted before-and-after audit evidence', () => {
  const first = appendAuditRetentionHistory(null, change(4, 7, 1), now);
  assert.deepEqual(first.appended, { id: 1, at: now, policyRevision: 4, previousMaxAgeDays: 7, maxAgeDays: 1,
    expectedSequence: 14, entriesBeforeApply: 12, prunedEntries: 5, retainedEntries: 7 });
  assert.equal(readAuditRetentionHistory(JSON.parse(JSON.stringify(first.state)), now).degraded, false);
  assert.doesNotMatch(JSON.stringify(first.state), /password|token|actor|requestBody/i);
  assert.throws(() => appendAuditRetentionHistory(first.state, change(4, 1, 3), now + 1), /变更记录无效/);
  assert.throws(() => appendAuditRetentionHistory(first.state, { ...change(5, 1, 3), entriesBeforeApply: 12,
    prunedEntries: 11, retainedEntries: 0 }, now + 1), /变更记录无效/);
});

test('retention history pagination and TTL transition filters preserve stable reverse chronology', async () => {
  let state: unknown = null;
  for (let index = 1; index <= 130; index++) {
    const previous = index % 2 ? 7 : 1;
    const next = index % 2 ? 1 : 7;
    state = appendAuditRetentionHistory(state, change(index, previous, next), now + index).state;
  }
  const parsed = parseAuditRetentionHistoryQuery(new URLSearchParams('limit=2&maxAgeDays=1'));
  const first = queryAuditRetentionHistory(state, parsed, now + 200);
  assert.equal(first.partial, true);
  assert.equal(first.sequence, 130);
  assert.deepEqual(first.entries.map(entry => entry.id), [129, 127]);
  assert.equal(first.total, 64);
  const next = queryAuditRetentionHistory(state, { ...parsed, beforeId: first.nextBefore }, now + 200);
  assert.deepEqual(next.entries.map(entry => entry.id), [125, 123]);
  assert.equal(next.entries[0].maxAgeDays, 1);
  assert.equal(queryAuditRetentionHistory(state, { ...parsed, maxAgeDays: 3 }, now + 200).total, 0);
  assert.throws(() => queryAuditRetentionHistory(state, { ...parsed, limit: 51 }, now + 200), /查询无效/);
  const exported = await exportAuditRetentionHistory(state, parsed, 'ndjson', now + 200);
  assert.equal(exported.partial, true);
  assert.equal(exported.nextBefore, null);
  assert.deepEqual(exported.entries.map(entry => entry.id), Array.from({ length: 64 }, (_, index) => 3 + 2 * index));
});

test('corrupt retention history degrades reads and refuses any append or unsafe query', () => {
  const state = appendAuditRetentionHistory(null, change(1, 7, 3), now).state;
  const corrupt = { ...state, entries: [{ ...state.entries[0], prunedEntries: 99 }] };
  assert.equal(readAuditRetentionHistory(corrupt, now).degraded, true);
  const view = queryAuditRetentionHistory(corrupt, { beforeId: null, fromAt: null, throughAt: null,
    maxAgeDays: null, limit: 25 }, now);
  assert.equal(view.degraded, true);
  assert.deepEqual(view.entries, []);
  assert.throws(() => appendAuditRetentionHistory(corrupt, change(2, 3, 1), now + 1), /存储损坏/);
  for (const query of ['limit=51', 'beforeId=0', 'maxAgeDays=2', 'from=bad', 'limit=1&limit=2']) {
    assert.throws(() => parseAuditRetentionHistoryQuery(new URLSearchParams(query)), /查询无效/);
  }
});

test('retention ledger exports all filtered evidence as JSON, NDJSON and escaped CSV', async () => {
  const first = appendAuditRetentionHistory(null, change(1, 7, 3), now);
  const second = appendAuditRetentionHistory(first.state, change(2, 3, 1), now + 1);
  const parsed = parseAuditRetentionHistoryExportQuery(new URLSearchParams('format=csv&maxAgeDays=1'));
  const csv = await exportAuditRetentionHistory(second.state, parsed.query, parsed.format, now + 10);
  assert.equal(csv.format, 'csv');
  assert.equal(csv.total, 1);
  assert.equal(csv.entries[0].id, 2);
  assert.equal(csv.bytes, new TextEncoder().encode(csv.text).byteLength);
  assert.match(csv.sha256, /^[a-f0-9]{64}$/);
  assert.match(csv.text, /change,1,audit_retention_policy_changes,2/);
  const ndjson = await exportAuditRetentionHistory(second.state, { ...parsed.query, maxAgeDays: null }, 'ndjson', now + 10);
  const records = ndjson.text.trim().split('\n').map(line => JSON.parse(line));
  assert.equal(records[0].type, 'manifest');
  assert.deepEqual(records.slice(1).map(record => record.id), [1, 2]);
  const json = await exportAuditRetentionHistory(second.state, { ...parsed.query, maxAgeDays: null }, 'json', now + 10);
  assert.deepEqual(JSON.parse(json.text).entries.map((entry: { id: number }) => entry.id), [1, 2]);
  assert.equal(parseAuditRetentionHistoryExportQuery(new URLSearchParams()).format, 'json');
  for (const query of ['format=xml', 'format=json&format=csv', 'beforeId=2', 'from=bad', 'maxAgeDays=2',
    'from=2026-12-17T13:00:00.000Z&through=2026-12-17T12:00:00.000Z']) {
    assert.throws(() => parseAuditRetentionHistoryExportQuery(new URLSearchParams(query)), /导出参数无效/);
  }
});

test('retention ledger export fails closed on a corrupt history chain without leaking entries', async () => {
  const valid = appendAuditRetentionHistory(null, change(1, 7, 3), now).state;
  const corrupt = { ...valid, entries: [{ ...valid.entries[0], retainedEntries: 99 }] };
  const parsed = parseAuditRetentionHistoryExportQuery(new URLSearchParams('format=ndjson'));
  const result = await exportAuditRetentionHistory(corrupt, parsed.query, parsed.format, now + 1);
  assert.equal(result.degraded, true);
  assert.deepEqual(result.entries, []);
  assert.equal(result.total, 0);
  assert.equal(result.text.trim().split('\n').length, 1);
});
