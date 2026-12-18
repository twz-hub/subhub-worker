import assert from 'node:assert/strict';
import test from 'node:test';
import {
  applyBackupComparisonEvidence,
  exportBackupComparisonEvidence,
  parseBackupComparisonEvidenceQuery,
  previewBackupComparisonEvidence,
  queryBackupComparisonEvidence,
  queryVerifiedBackupComparisonEvidence,
  readBackupComparisonEvidence,
  summarizeBackupComparisonReport,
  verifyBackupComparisonEvidenceIntegrity,
} from '../src/backup-comparison-evidence.ts';

const digest = (letter: string) => letter.repeat(64);
const applyCommand = (plan: any) => ({ action: 'apply' as const, confirmed: true as const,
  expectedRevision: plan.expectedRevision, expectedChainRevision: plan.expectedChainRevision,
  expectedChainHead: plan.expectedChainHead, fingerprint: plan.fingerprint, entry: plan.entry });
const sealOf = (result: any) => ({ chain: result.chain, head: result.head, marker: result.marker });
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
  assert.equal(first.plan.expectedChainRevision, 0);
  assert.equal(first.plan.expectedChainHead, '0'.repeat(64));
  assert.equal(first.state.revision, 1);
  assert.equal(readBackupComparisonEvidence({ ...first.state, revision: 99 }, 1_700_000_000_000).degraded, true);
  await assert.rejects(applyBackupComparisonEvidence(undefined, { ...first.plan, action: 'apply', confirmed: true }, 1_700_000_000_000), /应用参数无效|版本冲突/);
  const command = applyCommand(first.plan);
  const applied = await applyBackupComparisonEvidence(undefined, command, 1_700_000_000_000);
  assert.equal(applied.state.revision, 1);
  const integrity = await verifyBackupComparisonEvidenceIntegrity(applied.state, sealOf(applied), 1_700_000_000_000);
  assert.equal(integrity.integrity, 'verified');
  assert.equal(integrity.verifiedEntries, 1);
  await assert.rejects(applyBackupComparisonEvidence(applied.state, command, 1_700_000_000_001, sealOf(applied)), /版本冲突/);
  await assert.rejects(applyBackupComparisonEvidence(undefined, { ...command, fingerprint: digest('f') }, 1_700_000_000_000), /预览已变更/);
});

test('trend query and projections expose only aggregate evidence', async () => {
  const first = await previewBackupComparisonEvidence(undefined, report(), 1_700_000_000_000);
  const applied = await applyBackupComparisonEvidence(undefined, applyCommand(first.plan), 1_700_000_000_000);
  const noisy = report(100, 1_000, digest('c'), digest('d'));
  noisy.changes.nodes = diff({ leftCount: 10, rightCount: 15, added: 8, removed: 0, changed: 2, unchanged: 0 });
  const second = await previewBackupComparisonEvidence(applied.state, noisy, 1_700_000_000_100, sealOf(applied));
  const state = second.state;
  const view = queryBackupComparisonEvidence(state, { limit: 2 }, 1_700_000_000_200);
  assert.equal(view.rows.length, 2);
  assert.equal(view.integrity, 'unverified');
  assert.equal(view.rows[0]?.trend.priorSequence, 1);
  assert.ok(view.rows[0]?.anomalies.includes('change_spike'));
  const verifiedView = await queryVerifiedBackupComparisonEvidence(state, sealOf(second), { limit: 2 }, 1_700_000_000_200);
  assert.equal(verifiedView.integrity, 'verified');
  assert.equal(verifiedView.partial, false);
  const pruned = { ...state, entries: state.entries.slice(1) };
  assert.equal(readBackupComparisonEvidence(pruned, 1_700_000_000_200).degraded, false);
  const compared = queryBackupComparisonEvidence(state, { limit: 2, compareSequence: 2 }, 1_700_000_000_200);
  assert.equal(compared.comparison?.sequence, 2);
  for (const format of ['json', 'ndjson', 'csv'] as const) {
    const output = await exportBackupComparisonEvidence(state, { limit: 2, compareSequence: 2 }, format,
      1_700_000_000_200, sealOf(second));
    assert.ok(output.bytes > 0);
    assert.doesNotMatch(output.text, /subhub-private|created|private/);
    if (format === 'json') {
      assert.equal(JSON.parse(output.text).comparison.sequence, 2);
      assert.equal(JSON.parse(output.text).integrity, 'verified');
    }
    if (format === 'ndjson') {
      const records = output.text.split('\n').filter(Boolean).map(line => JSON.parse(line));
      assert.equal(records[0].integrity, 'verified');
      assert.ok(records.some(record => record.type === 'comparison'));
    }
    if (format === 'csv') {
      assert.match(output.text, /comparison_sequence,comparison/);
      assert.match(output.text, /integrity,integrity_reasons/);
      assert.match(output.text, /,verified,/);
      assert.match(output.text, /changeRatio/);
      assert.match(output.text, /comparison/);
      assert.ok(output.text.split('\r\n').filter(Boolean).every(line => line.split(',').length >= 20));
    }
  }
});

test('comparison evidence chain detects payload changes and independently damaged heads', async () => {
  const first = await previewBackupComparisonEvidence(undefined, report(), 1_700_000_000_000);
  const applied = await applyBackupComparisonEvidence(undefined, applyCommand(first.plan), 1_700_000_000_000);
  const seal = sealOf(applied);
  const tamperedState = structuredClone(applied.state);
  tamperedState.entries[0]!.at++;
  const tampered = await verifyBackupComparisonEvidenceIntegrity(tamperedState, seal, 1_700_000_000_001);
  assert.equal(tampered.integrity, 'invalid');
  assert.equal(tampered.firstInvalidSequence, 1);
  assert.deepEqual(tampered.reasons, ['entry_digest_mismatch']);
  await assert.rejects(previewBackupComparisonEvidence(tamperedState, report(), 1_700_000_000_001, seal), /状态损坏/);

  const changedHead = { ...seal, head: { ...seal.head, digest: digest('f') } };
  const mismatch = await verifyBackupComparisonEvidenceIntegrity(applied.state, changedHead, 1_700_000_000_001);
  assert.equal(mismatch.integrity, 'invalid');
  assert.ok(mismatch.reasons.includes('head_mismatch'));
  await assert.rejects(previewBackupComparisonEvidence(applied.state, report(), 1_700_000_000_001, changedHead), /链状态损坏/);
});

test('missing retained evidence is reported as a chain gap with its first sequence', async () => {
  const first = await previewBackupComparisonEvidence(undefined, report(), 1_700_000_000_000);
  const appliedFirst = await applyBackupComparisonEvidence(undefined, applyCommand(first.plan), 1_700_000_000_000);
  const second = await previewBackupComparisonEvidence(appliedFirst.state, report(110, 140),
    1_700_000_000_001, sealOf(appliedFirst));
  const appliedSecond = await applyBackupComparisonEvidence(appliedFirst.state, applyCommand(second.plan),
    1_700_000_000_001, sealOf(appliedFirst));
  const truncatedState = { ...appliedSecond.state, entries: appliedSecond.state.entries.slice(1) };
  const reportValue = await verifyBackupComparisonEvidenceIntegrity(truncatedState, sealOf(appliedSecond), 1_700_000_000_002);
  assert.equal(reportValue.integrity, 'invalid');
  assert.equal(reportValue.firstInvalidSequence, 1);
  assert.deepEqual(reportValue.reasons, ['chain_entry_missing']);
});

test('legacy entries stay explicitly partial while new entries gain a verifiable suffix', async () => {
  const legacyPreview = await previewBackupComparisonEvidence(undefined, report(), 1_700_000_000_000);
  const legacy = { ...legacyPreview.state };
  delete legacy.chainVersion;
  const unsealed = await verifyBackupComparisonEvidenceIntegrity(legacy, undefined, 1_700_000_000_001);
  assert.equal(unsealed.integrity, 'partial');
  assert.deepEqual(unsealed.reasons, ['legacy_unsealed']);
  const legacyView = await queryVerifiedBackupComparisonEvidence(legacy, undefined, { limit: 10 }, 1_700_000_000_001);
  assert.equal(legacyView.integrity, 'partial');
  assert.equal(legacyView.partial, true);
  assert.deepEqual(legacyView.integrityReasons, ['legacy_unsealed']);
  for (const format of ['json', 'ndjson', 'csv'] as const) {
    const output = await exportBackupComparisonEvidence(legacy, { limit: 10 }, format, 1_700_000_000_001);
    assert.match(output.text, /partial/);
    if (format === 'json') assert.equal(JSON.parse(output.text).integrity, 'partial');
    if (format === 'ndjson') assert.equal(JSON.parse(output.text.split('\n')[0]!).integrity, 'partial');
    if (format === 'csv') assert.match(output.text, /,partial,/);
  }

  const next = await previewBackupComparisonEvidence(legacy, report(110, 140), 1_700_000_000_002);
  const applied = await applyBackupComparisonEvidence(legacy, applyCommand(next.plan), 1_700_000_000_002);
  const verified = await verifyBackupComparisonEvidenceIntegrity(applied.state, sealOf(applied), 1_700_000_000_003);
  assert.equal(verified.integrity, 'partial');
  assert.equal(verified.legacyThrough, 1);
  assert.equal(verified.verifiedEntries, 1);
  assert.equal(verified.proof[0]?.sequence, 2);

  const droppedHead = await verifyBackupComparisonEvidenceIntegrity(applied.state,
    { chain: applied.chain, marker: applied.marker }, 1_700_000_000_003);
  assert.equal(droppedHead.integrity, 'invalid');
  assert.deepEqual(droppedHead.reasons, ['head_missing']);
});

test('sealed state cannot be downgraded when every external chain key is missing', async () => {
  const first = await previewBackupComparisonEvidence(undefined, report(), 1_700_000_000_000);
  const applied = await applyBackupComparisonEvidence(undefined, applyCommand(first.plan), 1_700_000_000_000);
  assert.equal(applied.state.chainVersion, 1);
  const missingSeal = await verifyBackupComparisonEvidenceIntegrity(applied.state, undefined, 1_700_000_000_001);
  assert.equal(missingSeal.integrity, 'invalid');
  assert.deepEqual(missingSeal.reasons, ['chain_missing']);
  await assert.rejects(queryVerifiedBackupComparisonEvidence(applied.state, undefined, { limit: 10 }, 1_700_000_000_001),
    /链状态损坏/);
  await assert.rejects(previewBackupComparisonEvidence(applied.state, report(), 1_700_000_000_001), /链状态损坏/);
  const strippedMarker = { ...applied.state };
  delete strippedMarker.chainVersion;
  const markerLoss = await verifyBackupComparisonEvidenceIntegrity(strippedMarker, sealOf(applied), 1_700_000_000_001);
  assert.equal(markerLoss.integrity, 'invalid');
  assert.deepEqual(markerLoss.reasons, ['state_chain_marker_missing']);
});

test('bounded evidence chain advances its anchor as retained entries roll off', async () => {
  let storedState: any;
  let seal: any;
  for (let sequence = 1; sequence <= 95; sequence++) {
    const preview = await previewBackupComparisonEvidence(storedState, report(100 + sequence, 130 + sequence),
      1_700_000_000_000 + sequence, seal);
    const applied = await applyBackupComparisonEvidence(storedState, applyCommand(preview.plan),
      1_700_000_000_000 + sequence, seal);
    storedState = applied.state;
    seal = sealOf(applied);
  }
  assert.ok(storedState.entries.length <= 128);
  assert.ok(storedState.entries.length < 95);
  assert.equal(seal.chain.records.length, storedState.entries.length);
  assert.equal(seal.chain.anchorSequence, storedState.entries[0].sequence - 1);
  const reportValue = await verifyBackupComparisonEvidenceIntegrity(storedState, seal, 1_700_000_001_000);
  assert.equal(reportValue.integrity, 'partial');
  assert.ok(reportValue.reasons.includes('history_pruned'));
  assert.equal(reportValue.verifiedEntries, storedState.entries.length);
  assert.equal(reportValue.proof[0]?.sequence, storedState.entries[0].sequence);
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
