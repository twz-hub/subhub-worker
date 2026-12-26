import assert from 'node:assert/strict';
import test from 'node:test';
import { appendAuditLog } from '../src/audit-log.ts';
import { auditExportEvidenceSummary, verifyAuditExportEvidence, verifyAuditExportEvidenceBatch } from '../src/audit-export-evidence.ts';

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

test('invalid calendar dates cannot verify or hide as expired audit evidence', () => {
  for (const checkedAt of [Date.parse('2026-03-03T12:00:00.000Z'), now]) {
    const log = { version: 1, sequence: 1, entries: [
      { id: 1, at: '2026-02-30T12:00:00.000Z', action: 'POST /api/settings', status: 200 },
    ] };
    const report = verifyAuditExportEvidence(log, checkedAt);
    assert.equal(report.integrity, 'invalid');
    assert.equal(report.retainedEntries, 0);
    assert.equal(report.invalidRetainedEntries, 1);
    assert.deepEqual(report.invalidEntryIds, [1]);
    assert.equal(report.expiredEntries, 0);
    const batch = verifyAuditExportEvidenceBatch({ items: [{ id: 'test-rolled-date', log }] }, checkedAt);
    assert.equal(batch.invalid, 1);
    assert.equal(batch.verified, 0);
    assert.deepEqual(batch.entries[0].report, report);
  }
});

test('audit evidence preserves valid leap dates and offsets across UTC date boundaries', () => {
  for (const [at, checkedAt] of [
    ['2024-02-29T20:00:00.123+08:00', '2024-03-02T12:00:00.000Z'],
    ['2026-02-28T23:30:00.000-02:00', '2026-03-03T12:00:00.000Z'],
  ]) {
    const report = verifyAuditExportEvidence({ version: 1, sequence: 1, entries: [
      { id: 1, at, action: 'POST /api/settings', status: 200 },
    ] }, Date.parse(checkedAt));
    assert.equal(report.integrity, 'verified', at);
    assert.equal(report.retainedEntries, 1);
    assert.equal(report.invalidRetainedEntries, 0);
  }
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

test('batch verification returns bounded per-item results using the live retention window', () => {
  const verifiedLog = appendAuditLog(null, { action: 'POST /api/settings', status: 200 }, now);
  const partialLog = { version: 1, sequence: 3, entries: [
    { id: 1, at: new Date(now).toISOString(), action: 'POST /api/settings', status: 200 },
  ] };
  const invalidLog = { version: 1, sequence: 1, entries: [
    { id: 1, at: new Date(now).toISOString(), action: 'POST /api/private', status: 500, token: 'private-secret' },
  ] };
  const report = verifyAuditExportEvidenceBatch({ items: [
    { id: 'current-log', log: verifiedLog }, { id: 'gap-log', log: partialLog }, { id: 'damaged-log', log: invalidLog },
  ] }, now, 60_000);
  assert.equal(report.scope, 'admin_audit_export_evidence_batch');
  assert.equal(report.retentionWindowMs, 60_000);
  assert.equal(report.total, 3);
  assert.equal(report.verified, 1);
  assert.equal(report.partial, 1);
  assert.equal(report.invalid, 1);
  assert.deepEqual(report.entries.map(item => [item.id, item.report.integrity]), [
    ['current-log', 'verified'], ['gap-log', 'partial'], ['damaged-log', 'invalid'],
  ]);
  assert.doesNotMatch(JSON.stringify(report), /private-secret|POST \/api\/private/);
});

test('batch verification rejects malformed envelopes, identifiers, duplicate identifiers and excessive counts', () => {
  assert.throws(() => verifyAuditExportEvidenceBatch({ items: [] }, now), /1–20 项/);
  assert.throws(() => verifyAuditExportEvidenceBatch({ items: Array.from({ length: 21 }, (_, index) => ({ id: `log-${index}`, log: null })) }, now), /1–20 项/);
  assert.throws(() => verifyAuditExportEvidenceBatch({ items: [{ id: 'same', log: null }, { id: 'same', log: null }] }, now), /编号或字段无效/);
  assert.throws(() => verifyAuditExportEvidenceBatch({ items: [{ id: 'bad id', log: null }] }, now), /编号或字段无效/);
  assert.throws(() => verifyAuditExportEvidenceBatch({ items: [{ id: 'good', log: null, extra: true }] }, now), /编号或字段无效/);
  assert.throws(() => verifyAuditExportEvidenceBatch({ items: [{ id: 'good' }] }, now), /编号或字段无效/);
  assert.throws(() => verifyAuditExportEvidenceBatch({ items: [{ id: 'good', log: null }], extra: true }, now), /1–20 项/);
});

test('batch verification rejects UTF-8 serialized payloads above 128 KiB', () => {
  const oversized = { items: [{ id: 'oversized', log: { version: 1, sequence: 0, entries: [], note: '😀'.repeat(40_000) } }] };
  assert.throws(() => verifyAuditExportEvidenceBatch(oversized, now), /超过 128 KiB/);
});

test('batch results count retained evidence against the supplied retention policy', () => {
  const expiredLog = { version: 1, sequence: 1, entries: [
    { id: 1, at: new Date(now - 1001).toISOString(), action: 'POST /api/private', status: 200, token: 'expired-secret' },
  ] };
  const report = verifyAuditExportEvidenceBatch({ items: [{ id: 'policy-window', log: expiredLog }] }, now, 1000);
  assert.equal(report.entries[0].report.integrity, 'partial');
  assert.equal(report.entries[0].report.expiredEntries, 1);
  assert.equal(report.retentionWindowMs, 1000);
  assert.doesNotMatch(JSON.stringify(report), /expired-secret|POST \/api\/private/);
});
