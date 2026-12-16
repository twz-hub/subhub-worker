import assert from 'node:assert/strict';
import test from 'node:test';
import { appendAuditRetentionHistory, parseAuditRetentionHistoryQuery, queryAuditRetentionHistory,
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

test('retention history pagination and TTL transition filters preserve stable reverse chronology', () => {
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
