import assert from 'node:assert/strict';
import test from 'node:test';
import { appendAuditLog } from '../src/audit-log';
import { auditRetentionStatus, previewAuditRetention, readAuditRetentionPolicy, updateAuditRetentionPolicy } from '../src/audit-retention';

const now = Date.parse('2026-12-17T12:00:00.000Z');
const hour = 3_600_000;

test('audit retention previews exact irreversible pruning and commits with optimistic revision and sequence guards', () => {
  let log: unknown = null;
  for (const days of [6, 4, 2, 0]) {
    log = appendAuditLog(log, { action: 'POST /api/settings', status: 200 }, now - days * 24 * hour);
  }
  const read = readAuditRetentionPolicy(undefined);
  assert.equal(read.degraded, false);
  assert.equal(read.policy.maxAgeDays, 7);
  const preview = previewAuditRetention(read.policy, log, 3, now);
  assert.equal(preview.entriesToPrune, 2);
  assert.equal(preview.entriesRetainedAfterApply, 2);
  assert.equal(preview.irreversible, true);
  const command = { expectedRevision: read.policy.revision, maxAgeDays: 3, expectedSequence: preview.expectedSequence,
    expectedPrunedEntries: preview.entriesToPrune, confirmed: true };
  const change = updateAuditRetentionPolicy(read.policy, log, command, now);
  assert.deepEqual(change.auditLog.entries.map(entry => entry.id), [3, 4]);
  assert.equal(change.policy.revision, 1);
  assert.equal(change.policy.maxAgeDays, 3);
  assert.equal(change.result.prunedEntries, 2);
  assert.equal(auditRetentionStatus(change.policy, change.auditLog, now).status.maxAgeDays, 3);
  assert.throws(() => updateAuditRetentionPolicy(change.policy, change.auditLog, command, now), /版本冲突/);
});

test('increasing retention never resurrects pruned records and stale previews fail closed', () => {
  let log: unknown = null;
  log = appendAuditLog(log, { action: 'POST /api/settings', status: 200 }, now - 6 * 24 * hour);
  log = appendAuditLog(log, { action: 'POST /api/settings', status: 200 }, now - hour);
  const initial = { version: 1, revision: 0, maxAgeDays: 7 };
  const preview = previewAuditRetention(initial, log, 1, now);
  const shortened = updateAuditRetentionPolicy(initial, log, { expectedRevision: 0, maxAgeDays: 1,
    expectedSequence: preview.expectedSequence, expectedPrunedEntries: preview.entriesToPrune, confirmed: true }, now);
  assert.equal(shortened.auditLog.entries.length, 1);
  const longer = previewAuditRetention(shortened.policy, shortened.auditLog, 7, now);
  const extended = updateAuditRetentionPolicy(shortened.policy, shortened.auditLog, { expectedRevision: 1, maxAgeDays: 7,
    expectedSequence: longer.expectedSequence, expectedPrunedEntries: longer.entriesToPrune, confirmed: true }, now);
  assert.deepEqual(extended.auditLog.entries.map(entry => entry.id), [2]);
  const changedLog = appendAuditLog(extended.auditLog, { action: 'POST /api/settings', status: 200 }, now);
  assert.throws(() => updateAuditRetentionPolicy(extended.policy, changedLog, { expectedRevision: 2,
    maxAgeDays: 3, expectedSequence: longer.expectedSequence, expectedPrunedEntries: longer.entriesToPrune,
    confirmed: true }, now), /预览已过期/);
  assert.equal(readAuditRetentionPolicy({ version: 1, revision: 1, maxAgeDays: 2 }).degraded, true);
});
