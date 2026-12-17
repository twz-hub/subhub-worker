import assert from 'node:assert/strict';
import test from 'node:test';
import { appendAuditLog } from '../src/audit-log.ts';
import { auditExportEvidenceSummary, verifyAuditExportEvidence } from '../src/audit-export-evidence.ts';

const now = Date.parse('2026-12-17T12:00:00.000Z');

test('verifies a complete retained log and returns a download-safe summary', () => {
  let state = appendAuditLog(null, { action: 'POST /api/settings', status: 200 }, now - 1000);
  state = appendAuditLog(state, { action: 'POST /api/restore', status: 403 }, now);
  const report = verifyAuditExportEvidence(state, now);
  assert.equal(report.integrity, 'verified');
  assert.equal(report.observedSequence, 2);
  assert.deepEqual(report.retainedRange, { from: 1, through: 2 });
  assert.deepEqual(report.missingRanges, []);
  assert.deepEqual(auditExportEvidenceSummary(report), { integrity: 'verified', expectedSequence: 2, observedSequence: 2,
    retainedEntries: 2, retainedRange: { from: 1, through: 2 }, missingRanges: [], invalidRetainedEntries: 0, expiredEntries: 0 });
  assert.equal(verifyAuditExportEvidence(null, now).integrity, 'verified');
});

test('reports missing sequence ranges as partial without inventing retained rows', () => {
  const state = { version: 1, sequence: 5, entries: [
    { id: 1, at: new Date(now - 1000).toISOString(), action: 'POST /api/settings', status: 200 },
    { id: 3, at: new Date(now).toISOString(), action: 'POST /api/restore', status: 403 },
  ] };
  const report = verifyAuditExportEvidence(state, now);
  assert.equal(report.integrity, 'partial');
  assert.deepEqual(report.retainedRange, { from: 1, through: 3 });
  assert.deepEqual(report.missingRanges, [{ from: 2, through: 2 }, { from: 4, through: 5 }]);
  assert.equal(report.retainedEntries, 2);
});

test('reports malformed retained rows and does not trust normalized output', () => {
  const state = { version: 1, sequence: 3, entries: [
    { id: 1, at: new Date(now - 1000).toISOString(), action: 'POST /api/settings', status: 200 },
    { id: 2, at: new Date(now - 500).toISOString(), action: 'POST /api/private', status: 500, token: 'SECRET' },
    { id: 3, at: new Date(now).toISOString(), action: 'POST /api/restore', status: 403 },
  ] };
  const report = verifyAuditExportEvidence(state, now);
  assert.equal(report.integrity, 'invalid');
  assert.equal(report.invalidRetainedEntries, 1);
  assert.deepEqual(report.invalidEntryIds, [2]);
  assert.equal(report.retainedEntries, 2);
  assert.doesNotMatch(JSON.stringify(report), /SECRET|private/);
});

test('marks a sequence lower than retained identifiers invalid', () => {
  const state = { version: 1, sequence: 0, entries: [
    { id: 1, at: new Date(now).toISOString(), action: 'POST /api/settings', status: 200 },
  ] };
  const report = verifyAuditExportEvidence(state, now);
  assert.equal(report.integrity, 'invalid');
  assert.equal(report.observedSequence, 1);
  assert.equal(report.expectedSequence, 0);
});

test('retention cutoff is exclusive and expired entries do not count as malformed', () => {
  const retentionMs = 10_000;
  const state = { version: 1, sequence: 3, entries: [
    { id: 1, at: new Date(now - retentionMs - 1).toISOString(), action: 'POST /api/private', status: 200, token: 'expired-secret' },
    { id: 2, at: new Date(now - retentionMs).toISOString(), action: 'POST /api/settings', status: 200 },
    { id: 3, at: new Date(now - retentionMs + 1).toISOString(), action: 'POST /api/restore', status: 403 },
  ] };
  const report = verifyAuditExportEvidence(state, now, retentionMs);
  assert.equal(report.integrity, 'partial');
  assert.equal(report.expiredEntries, 2);
  assert.equal(report.invalidRetainedEntries, 0);
  assert.deepEqual(report.retainedRange, { from: 3, through: 3 });
  assert.deepEqual(report.missingRanges, [{ from: 1, through: 2 }]);
});

test('invalid envelope and impossible verification bounds fail closed', () => {
  assert.equal(verifyAuditExportEvidence({ version: 2, sequence: 0, entries: [] }, now).integrity, 'invalid');
  assert.throws(() => verifyAuditExportEvidence(null, -1), /invalid audit evidence verification bounds/);
  assert.throws(() => verifyAuditExportEvidence(null, now, 0), /invalid audit evidence verification bounds/);
});
