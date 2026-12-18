import assert from 'node:assert/strict';
import test from 'node:test';
import {
  applyBackupComparisonEvidence,
  exportBackupComparisonEvidence,
  parseBackupComparisonEvidenceQuery,
  previewBackupComparisonEvidence,
  queryBackupComparisonEvidence,
  readBackupComparisonEvidence,
  summarizeBackupComparisonReport,
} from '../src/backup-comparison-evidence.ts';

const digest = (letter: string) => letter.repeat(64);
const diff = (overrides: Record<string, unknown> = {}) => ({
  leftCount: 2, rightCount: 3, leftUnique: 2, rightUnique: 3, added: 1, removed: 0, changed: 0, unchanged: 2,
  duplicates: { left: 0, right: 0 }, ...overrides,
});
function report(leftSize = 100, rightSize = 130, leftDigest = digest('a'), rightDigest = digest('b')) {
  return {
    version: 1, dryRun: true, mutationsPerformed: false, scope: 'backup_recovery_point_comparison',
    left: { name: 'subhub-private-left.json', created: 'private', size: leftSize, integrity: 'sha256', chunkIntegrity: 'sha256', contentSha256: leftDigest, validation: {} },
    right: { name: 'subhub-private-right.json', created: 'private', size: rightSize, integrity: 'sha256', chunkIntegrity: 'sha256', contentSha256: rightDigest, validation: {} },
    identicalContent: leftDigest === rightDigest,
    changes: {
      nodes: diff(), subscriptions: diff({ added: 0, removed: 1, changed: 1, unchanged: 1 }),
      tokens: diff({ leftCount: 1, rightCount: 1, added: 0, removed: 0, changed: 1, unchanged: 0 }),
      settings: diff({ leftCount: 1, rightCount: 2, added: 1, removed: 0, changed: 1, unchanged: 0 }),
      metadata: { leftPresent: true, rightPresent: true, versionChanged: false,
        sourceLabels: diff({ leftCount: 1, rightCount: 1, added: 0, removed: 0, changed: 1, unchanged: 0 }),
        regionalProbes: diff({ leftCount: 1, rightCount: 2, added: 1, removed: 0, changed: 0, unchanged: 1 }) },
    },
  };
}

test('summarizes comparisons without retaining names or payload values', () => {
  const summary = summarizeBackupComparisonReport(report());
  assert.equal(summary.left.bytes, 100);
  assert.equal(summary.right.bytes, 130);
  assert.equal(summary.sections.metadata.added, 1);
  assert.equal(summary.totals.added, 3);
  assert.doesNotMatch(JSON.stringify(summary), /private|subhub|created/);
});

test('preview and apply are revision/fingerprint guarded and bounded', async () => {
  const first = await previewBackupComparisonEvidence(undefined, report(), 1_700_000_000_000);
  assert.equal(first.plan.expectedRevision, 0);
  assert.equal(first.state.revision, 1);
  assert.equal(readBackupComparisonEvidence({ ...first.state, revision: 99 }, 1_700_000_000_000).degraded, true);
  await assert.rejects(applyBackupComparisonEvidence(undefined, { ...first.plan, action: 'apply', confirmed: true }, 1_700_000_000_000), /应用参数无效|版本冲突/);
  const command = { action: 'apply' as const, confirmed: true as const, expectedRevision: first.plan.expectedRevision,
    fingerprint: first.plan.fingerprint, entry: first.plan.entry };
  const applied = await applyBackupComparisonEvidence(undefined, command, 1_700_000_000_000);
  assert.equal(applied.state.revision, 1);
  await assert.rejects(applyBackupComparisonEvidence(applied.state, command, 1_700_000_000_001), /版本冲突/);
  await assert.rejects(applyBackupComparisonEvidence(undefined, { ...command, fingerprint: digest('f') }, 1_700_000_000_000), /预览已变更/);
});

test('trend query and projections expose only aggregate evidence', async () => {
  const first = await previewBackupComparisonEvidence(undefined, report(), 1_700_000_000_000);
  const applied = await applyBackupComparisonEvidence(undefined, { action: 'apply', confirmed: true,
    expectedRevision: 0, fingerprint: first.plan.fingerprint, entry: first.plan.entry }, 1_700_000_000_000);
  const noisy = report(100, 1_000, digest('c'), digest('d'));
  noisy.changes.nodes = diff({ leftCount: 10, rightCount: 15, added: 8, removed: 0, changed: 2, unchanged: 0 });
  const second = await previewBackupComparisonEvidence(applied.state, noisy, 1_700_000_000_100);
  const state = second.state;
  const view = queryBackupComparisonEvidence(state, { limit: 2 }, 1_700_000_000_200);
  assert.equal(view.rows.length, 2);
  assert.equal(view.rows[0]?.trend.priorSequence, 1);
  assert.ok(view.rows[0]?.anomalies.includes('change_spike'));
  const pruned = { ...state, entries: state.entries.slice(1) };
  assert.equal(readBackupComparisonEvidence(pruned, 1_700_000_000_200).degraded, false);
  const compared = queryBackupComparisonEvidence(state, { limit: 2, compareSequence: 2 }, 1_700_000_000_200);
  assert.equal(compared.comparison?.sequence, 2);
  for (const format of ['json', 'ndjson', 'csv'] as const) {
    const output = await exportBackupComparisonEvidence(state, { limit: 2, compareSequence: 2 }, format, 1_700_000_000_200);
    assert.ok(output.bytes > 0);
    assert.doesNotMatch(output.text, /subhub-private|created|private/);
    if (format === 'json') assert.equal(JSON.parse(output.text).comparison.sequence, 2);
    if (format === 'ndjson') assert.ok(output.text.split('\n').some(line => line.includes('"type":"comparison"')));
    if (format === 'csv') {
      assert.match(output.text, /comparison_sequence,comparison/);
      assert.match(output.text, /changeRatio/);
      assert.match(output.text, /comparison/);
      assert.ok(output.text.split('\r\n').filter(Boolean).every(line => line.split(',').length >= 20));
    }
  }
});

test('query parser and corrupt/pruned state fail closed safely', () => {
  assert.deepEqual(parseBackupComparisonEvidenceQuery(new URLSearchParams('limit=10&before=4&compareSequence=2')),
    { limit: 10, before: 4, compareSequence: 2 });
  assert.throws(() => parseBackupComparisonEvidenceQuery(new URLSearchParams('limit=0')), /查询参数无效/);
  const corrupt = readBackupComparisonEvidence({ schema: 'subhub.backup-comparison-evidence.v1', version: 1, revision: 1, entries: [] }, 1);
  assert.equal(corrupt.degraded, true);
  assert.equal(readBackupComparisonEvidence(undefined, 1).degraded, false);
});

test('persisted summaries and anomaly transitions must remain internally consistent', async () => {
  const legacy = report();
  legacy.left.integrity = 'legacy-size';
  const preview = await previewBackupComparisonEvidence(undefined, legacy, 1_700_000_000_000);
  const missingIntegrityAnomaly = structuredClone(preview.state);
  missingIntegrityAnomaly.entries[0]!.anomalies = [];
  assert.equal(readBackupComparisonEvidence(missingIntegrityAnomaly, 1_700_000_000_001).degraded, true);
  const falseIntegrityCount = structuredClone(preview.state);
  falseIntegrityCount.entries[0]!.summary.integrityFailures = 0;
  assert.equal(readBackupComparisonEvidence(falseIntegrityCount, 1_700_000_000_001).degraded, true);
});
