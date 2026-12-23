import assert from 'node:assert/strict';
import test from 'node:test';
import { buildAuditExportIntegrityReport, exportAuditExportIntegrityReport } from '../src/audit-export-integrity-report.ts';

const now = Date.parse('2026-12-17T12:00:00.000Z');
const evidence = {
  version: 1 as const,
  scope: 'admin_audit_export_evidence' as const,
  generatedAt: now,
  integrity: 'verified' as const,
  expectedSequence: 2,
  observedSequence: 2,
  retainedEntries: 2,
  retainedRange: { from: 1, through: 2 },
  missingRanges: [],
  invalidRetainedEntries: 0,
  invalidEntryIds: [],
  expiredEntries: 0,
  retentionPolicy: { revision: 3, maxAgeDays: 7, retentionMs: 7 * 86_400_000, degraded: false },
};
const chain = { integrity: 'verified' as const, chainEntries: 2, retainedEntries: 2, head: 'a'.repeat(64),
  globalHeadChecked: true, globalHeadMatches: true, retainedMatches: true };
const ledger = { integrity: 'verified' as const, issue: null, sequence: 3, retainedEntries: 3,
  partial: false, policyRevision: 3, sha256: 'b'.repeat(64) };

test('integrity report combines raw coverage, full chain, and retention ledger evidence', () => {
  const report = buildAuditExportIntegrityReport(evidence, chain, ledger, now);
  assert.equal(report.integrity, 'verified');
  assert.equal(report.checks.rawAuditEvidence.retentionPolicy.revision, 3);
  assert.equal(report.checks.auditChain.head, chain.head);
  assert.equal(report.checks.retentionLedger.sha256, ledger.sha256);
  assert.deepEqual(report.checks.rawAuditEvidence.missingRanges, []);
});

test('overall integrity fails closed for any invalid subsystem and partial for unsealed history', () => {
  assert.equal(buildAuditExportIntegrityReport({ ...evidence, integrity: 'partial' }, chain, ledger, now).integrity, 'partial');
  assert.equal(buildAuditExportIntegrityReport(evidence, { ...chain, integrity: 'invalid' }, ledger, now).integrity, 'invalid');
  assert.equal(buildAuditExportIntegrityReport(evidence, chain, { ...ledger, integrity: 'unsealed' }, now).integrity, 'partial');
  assert.throws(() => buildAuditExportIntegrityReport(evidence, chain, ledger, -1), /输入无效/);
  assert.throws(() => buildAuditExportIntegrityReport(evidence, chain, ledger, 9_000_000_000_000_000), /输入无效/);
});

test('signed-report payload formats retain detailed evidence and exact UTF-8 digest metadata', async () => {
  const report = buildAuditExportIntegrityReport(evidence, chain, ledger, now);
  const json = await exportAuditExportIntegrityReport(report, 'json');
  assert.equal(json.filename, 'subhub-audit-integrity-report.json');
  assert.equal(json.bytes, Buffer.byteLength(json.text, 'utf8'));
  assert.match(json.sha256, /^[a-f0-9]{64}$/);
  assert.equal(JSON.parse(json.text).checks.auditChain.head, chain.head);

  const ndjson = await exportAuditExportIntegrityReport(report, 'ndjson');
  const lines = ndjson.text.trim().split('\n').map(line => JSON.parse(line));
  assert.equal(lines[0].recordType, 'manifest');
  assert.deepEqual(lines.slice(1).map(line => line.check), ['rawAuditEvidence', 'auditChain', 'retentionLedger']);
  assert.equal(lines[1].result.expectedSequence, evidence.expectedSequence);

  const csv = await exportAuditExportIntegrityReport(report, 'csv');
  assert.match(csv.text, /"retentionLedger","verified"/);
  assert.match(csv.text, /"details_json"/);
  assert.equal(csv.contentType, 'text/csv; charset=utf-8');
  await assert.rejects(() => exportAuditExportIntegrityReport(report, 'xml' as never), /参数无效/);
  await assert.rejects(() => exportAuditExportIntegrityReport({ ...report, generatedAt: 9_000_000_000_000_000 }, 'csv'), /参数无效/);
});
