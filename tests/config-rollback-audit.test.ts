import assert from 'node:assert/strict';
import test from 'node:test';
import { appendConfigRollbackAudit, configRollbackAuditExport, configRollbackAuditQuery,
  configRollbackAuditView, normalizeConfigRollbackAudit } from '../src/config-rollback-audit';

const now = Date.parse('2026-12-15T12:00:00.000Z');
const success = { targetRevision: 1, expectedRevision: 2, resultingRevision: 3, status: 'success' as const };
const rejected = { targetRevision: 0, expectedRevision: 3, resultingRevision: null, status: 'rejected' as const, reason: 'stale_revision' as const };

test('rollback audit is bounded, restart safe and records success/rejection distinctly', () => {
  let state = appendConfigRollbackAudit(undefined, success, now);
  state = appendConfigRollbackAudit(state, rejected, now + 1);
  assert.deepEqual(state.entries.map(entry => [entry.id, entry.status]), [[1, 'success'], [2, 'rejected']]);
  assert.deepEqual(normalizeConfigRollbackAudit(JSON.parse(JSON.stringify(state)), now + 2), state);
  const view = configRollbackAuditView(state, configRollbackAuditQuery(new URLSearchParams(), now + 2), now + 2);
  assert.equal(view.entries[0].reason, 'stale_revision');
  assert.equal(view.entries[1].resultingRevision, 3);
});

test('rollback audit filters, exclusive cursor and ndjson export are deterministic', () => {
  let state = appendConfigRollbackAudit(undefined, success, now);
  state = appendConfigRollbackAudit(state, rejected, now + 1);
  const query = configRollbackAuditQuery(new URLSearchParams('status=rejected&limit=1'), now + 2);
  const view = configRollbackAuditView(state, query, now + 2);
  assert.equal(view.entries.length, 1);
  assert.equal(view.entries[0].status, 'rejected');
  const exportQuery = configRollbackAuditQuery(new URLSearchParams('format=jsonl'), now + 2);
  const file = configRollbackAuditExport(state, exportQuery, now + 2);
  assert.equal(file.contentType, 'application/x-ndjson');
  assert.equal(file.text.trim().split('\n').length, 2);
  for (const limit of [60, 61, 62, 63, 64]) {
    assert.equal(configRollbackAuditQuery(new URLSearchParams(`limit=${limit}`), now).limit, limit);
  }
  for (const value of ['status=bad', 'limit=0', 'format=csv', 'before=0', 'since=2026-12-16T00:00:00.000Z']) {
    assert.throws(() => configRollbackAuditQuery(new URLSearchParams(value), now));
  }
  assert.throws(() => configRollbackAuditQuery(new URLSearchParams('before=9007199254740992'), now));
});

test('rollback audit filters exact revisions and distinguishes successful entries without a reason', () => {
  let state = appendConfigRollbackAudit(undefined, success, now);
  state = appendConfigRollbackAudit(state, rejected, now + 1);
  state = appendConfigRollbackAudit(state, { ...success, targetRevision: 4, expectedRevision: 5, resultingRevision: 6 }, now + 2);

  const byTarget = configRollbackAuditView(state, configRollbackAuditQuery(
    new URLSearchParams('targetRevision=1&expectedRevision=2&resultingRevision=3&reason=none'), now + 3), now + 3);
  assert.deepEqual(byTarget.entries.map(entry => entry.id), [1]);
  assert.deepEqual(byTarget.filters, { status: null, since: null, until: null, targetRevision: 1, expectedRevision: 2,
    resultingRevision: 3, reason: 'none' });

  const rejectedOnly = configRollbackAuditView(state, configRollbackAuditQuery(
    new URLSearchParams('resultingRevision=none&reason=stale_revision'), now + 3), now + 3);
  assert.deepEqual(rejectedOnly.entries.map(entry => entry.id), [2]);
  assert.equal(rejectedOnly.filters.resultingRevision, 'none');
  const noMatches = configRollbackAuditView(state, configRollbackAuditQuery(
    new URLSearchParams('targetRevision=0&resultingRevision=3'), now + 3), now + 3);
  assert.deepEqual(noMatches.entries, []);

  for (const value of ['targetRevision=-1', 'targetRevision=01', 'expectedRevision=9007199254740992',
    'resultingRevision=NaN', 'reason=unknown', 'reason=none&reason=none']) {
    assert.throws(() => configRollbackAuditQuery(new URLSearchParams(value), now + 3));
  }
});
