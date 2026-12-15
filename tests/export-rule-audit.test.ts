import assert from 'node:assert/strict';
import test from 'node:test';
import { appendExportRuleAudit, exportRuleAuditDownload, exportRuleAuditQuery, exportRuleAuditView,
  normalizeExportRuleAudit, readExportRuleAudit } from '../src/export-rule-audit';

const now = Date.parse('2026-12-15T12:00:00.000Z');
const successful = (action: 'create' | 'update' | 'enable' | 'disable' | 'delete', id = 'rule-a') => ({
  action, status: 'success' as const, ruleId: id, stateRevisionBefore: 1, stateRevisionAfter: 2,
  ruleRevisionBefore: 1, ruleRevisionAfter: action === 'delete' ? null : 2,
});
const rejected = (reason: 'revision_conflict' | 'not_found' | 'invalid_request' = 'revision_conflict') => ({
  action: 'update' as const, status: 'rejected' as const, ruleId: 'rule-a', stateRevisionBefore: 2,
  stateRevisionAfter: null, ruleRevisionBefore: 2, ruleRevisionAfter: null, reason,
});

test('rule audit records bounded fixed action evidence without request payloads', () => {
  let state = appendExportRuleAudit(null, successful('create'), now);
  state = appendExportRuleAudit(state, rejected(), now + 1);
  state = appendExportRuleAudit(state, successful('delete'), now + 2);
  assert.deepEqual(state.entries.map(entry => entry.id), [1, 2, 3]);
  assert.equal(state.entries[0].stateRevisionAfter, 2);
  assert.equal(state.entries[1].reason, 'revision_conflict');
  assert.equal(state.entries[2].ruleRevisionAfter, null);
  assert.doesNotMatch(JSON.stringify(state), /password|secret|body|token/i);
  assert.deepEqual(normalizeExportRuleAudit(state, now + 3), state);
});

test('rule audit view filters, orders, summarizes and paginates matching records', () => {
  let state = null;
  for (let index = 0; index < 4; index++) {
    state = appendExportRuleAudit(state, index === 1 ? rejected('not_found') : successful(index === 3 ? 'disable' : 'update', index === 2 ? 'rule-b' : 'rule-a'), now + index);
  }
  const query = exportRuleAuditQuery(new URLSearchParams('limit=1&status=success&ruleId=rule-a'), now + 10);
  const first = exportRuleAuditView(state, query, now + 10);
  assert.equal(first.matchingEntries, 2);
  assert.deepEqual(first.entries.map(entry => entry.id), [4]);
  assert.equal(first.nextBefore, '4');
  const second = exportRuleAuditView(state, { ...query, before: 4 }, now + 10);
  assert.deepEqual(second.entries.map(entry => entry.id), [1]);
  assert.equal(second.nextBefore, null);
  const rejectedOnly = exportRuleAuditView(state, { ...query, status: 'rejected', before: null }, now + 10);
  assert.equal(rejectedOnly.summary.rejected, 1);
  assert.deepEqual(rejectedOnly.summary.byReason, [{ reason: 'not_found', count: 1 }]);
});

test('JSON and NDJSON downloads expose stable metadata and keep cursor-bound pages', () => {
  let state = appendExportRuleAudit(null, successful('create'), now);
  state = appendExportRuleAudit(state, rejected('revision_conflict'), now + 1);
  const jsonQuery = exportRuleAuditQuery(new URLSearchParams('format=json&status=success'), now + 2);
  const json = exportRuleAuditDownload(state, jsonQuery, now + 2);
  assert.equal(json.contentType, 'application/json');
  assert.equal(JSON.parse(json.text).entries.length, 1);
  const ndjsonQuery = exportRuleAuditQuery(new URLSearchParams('format=ndjson'), now + 2);
  const ndjson = exportRuleAuditDownload(state, ndjsonQuery, now + 2);
  assert.ok(ndjson.text.endsWith('\n'));
  const records = ndjson.text.trimEnd().split('\n').map(line => JSON.parse(line));
  assert.equal(records[0].type, 'metadata');
  assert.equal(records[0].matchingEntries, 2);
  assert.deepEqual(records.slice(1).map(record => record.type), ['entry', 'entry']);
  assert.equal(ndjson.nextBefore, null);
});

test('rule audit query rejects duplicate, unknown, malformed, reversed and future bounds', () => {
  for (const query of ['limit=0', 'limit=5&limit=6', 'status=failed', 'action=secret', 'ruleId=bad/id',
    'since=2026-12-15T13%3A00%3A00.000Z', 'since=2026-12-15T11%3A00%3A00.000Z&until=2026-12-15T10%3A00%3A00.000Z',
    'format=csv', 'secret=value']) {
    assert.throws(() => exportRuleAuditQuery(new URLSearchParams(query), now), /导出规则审计查询无效/);
  }
});

test('rule audit normalization expires old rows and rejects malformed state instead of overwriting it', () => {
  const old = successful('create');
  const state = normalizeExportRuleAudit({ version: 1, sequence: 20, entries: [
    { ...old, id: 1, at: now - 90 * 86_400_000 },
    { ...old, id: 2, at: now }, { ...old, id: 2, at: now },
    { ...old, id: 3, at: now, secret: 'private' },
  ] }, now);
  assert.equal(state.sequence, 20);
  assert.deepEqual(state.entries.map(entry => entry.id), [2]);
  assert.deepEqual(normalizeExportRuleAudit({ version: 2, sequence: 1, entries: [] }, now),
    { version: 1, sequence: 0, entries: [] });
  assert.equal(readExportRuleAudit({ version: 1, sequence: 2, entries: [{ ...old, id: 1, at: now, requestBody: 'private' }] }, now).degraded, true);
  assert.equal(readExportRuleAudit({ version: 1, sequence: 1, entries: [{ ...old, id: 1, at: now + 1 }] }, now).degraded, true);
});
