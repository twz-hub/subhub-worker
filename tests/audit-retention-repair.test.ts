import assert from 'node:assert/strict';
import test from 'node:test';
import { appendAuditRetentionHistory } from '../src/audit-retention-history.ts';
import { sealAuditRetentionLedger } from '../src/audit-retention-integrity.ts';
import { applyAuditRetentionLedgerRepair, createAuditRetentionLedgerCheckpoint,
  previewAuditRetentionLedgerRepair } from '../src/audit-retention-repair.ts';

const now = Date.parse('2026-12-17T12:00:00Z');
const firstPolicy = { version: 1, revision: 1, maxAgeDays: 3 } as const;
const activePolicy = { version: 1, revision: 2, maxAgeDays: 1 } as const;

function historyThrough(revision: number) {
  let state = null;
  for (let policyRevision = 1; policyRevision <= revision; policyRevision++) {
    const previousMaxAgeDays = policyRevision === 1 ? 7 : policyRevision % 2 ? 1 : 3;
    const maxAgeDays = policyRevision % 2 ? 3 : 1;
    state = appendAuditRetentionHistory(state, { policyRevision, previousMaxAgeDays, maxAgeDays,
      expectedSequence: 10 + policyRevision, entriesBeforeApply: 10, prunedEntries: 2, retainedEntries: 8 }, now + policyRevision).state;
  }
  return state!;
}

async function checkpointFor(policy = activePolicy) {
  const state = historyThrough(policy.revision);
  const sealed = await sealAuditRetentionLedger(state, policy);
  return createAuditRetentionLedgerCheckpoint(sealed.ledger, sealed.checksum, policy, now + policy.revision);
}

test('repair restores only from a separately verified checkpoint and binds preview state', async () => {
  const checkpoint = await checkpointFor();
  const corrupted = structuredClone(checkpoint.ledger);
  corrupted.entries[1].retainedEntries++;
  const preview = await previewAuditRetentionLedgerRepair(corrupted, checkpoint.checksum, activePolicy, checkpoint, now + 3);
  assert.deepEqual({ dryRun: preview.dryRun, repairable: preview.repairable, reason: preview.reason,
    expectedPolicyRevision: preview.expectedPolicyRevision, restoredEntries: preview.restoredEntries }, {
    dryRun: true, repairable: true, reason: 'VERIFIED_CHECKPOINT_AVAILABLE', expectedPolicyRevision: 2, restoredEntries: 2 });
  assert.match(preview.fingerprint, /^[0-9a-f]{64}$/);

  const applied = await applyAuditRetentionLedgerRepair(corrupted, checkpoint.checksum, activePolicy, checkpoint,
    { expectedPolicyRevision: 2, fingerprint: preview.fingerprint, confirmed: true }, now + 4);
  assert.equal(applied.dryRun, false);
  assert.equal(applied.repaired, true);
  assert.deepEqual(applied.ledger, checkpoint.ledger);
  assert.equal(applied.checksum, checkpoint.checksum);

  const changedPrimary = structuredClone(corrupted);
  changedPrimary.entries[0].at++;
  await assert.rejects(applyAuditRetentionLedgerRepair(changedPrimary, checkpoint.checksum, activePolicy, checkpoint,
    { expectedPolicyRevision: 2, fingerprint: preview.fingerprint, confirmed: true }, now + 4), /审计留存修复预览已变更/);
  await assert.rejects(applyAuditRetentionLedgerRepair(corrupted, checkpoint.checksum, activePolicy,
    { ...checkpoint, maxAgeDays: 3 }, { expectedPolicyRevision: 2, fingerprint: preview.fingerprint, confirmed: true }, now + 4),
    /审计留存修复预览已变更/);
});

test('repair refuses absent, corrupt, stale, or non-authoritative recovery evidence', async () => {
  const checkpoint = await checkpointFor();
  const corrupted = structuredClone(checkpoint.ledger);
  corrupted.entries[0].at++;
  const cases = [
    { checkpoint: undefined, policy: activePolicy, reason: 'CHECKPOINT_MISSING' },
    { checkpoint: { ...checkpoint, checksum: '0'.repeat(64) }, policy: activePolicy, reason: 'CHECKPOINT_INVALID' },
    { checkpoint, policy: { ...activePolicy, revision: 3 }, reason: 'CHECKPOINT_POLICY_MISMATCH' },
    { checkpoint: { ...checkpoint, unexpected: true }, policy: activePolicy, reason: 'CHECKPOINT_INVALID' },
    { checkpoint, policy: { version: 0 }, reason: 'ACTIVE_POLICY_INVALID' },
  ] as const;
  for (const item of cases) {
    const preview = await previewAuditRetentionLedgerRepair(corrupted, checkpoint.checksum, item.policy, item.checkpoint, now + 4);
    assert.equal(preview.repairable, false);
    assert.equal(preview.reason, item.reason);
    await assert.rejects(applyAuditRetentionLedgerRepair(corrupted, checkpoint.checksum, item.policy, item.checkpoint,
      { expectedPolicyRevision: preview.expectedPolicyRevision ?? 0, fingerprint: preview.fingerprint, confirmed: true }, now + 4),
      item.reason === 'ACTIVE_POLICY_INVALID'
        ? /审计留存修复预览已变更/
        : /当前审计留存账本没有可验证的修复来源/);
  }

  const original = await checkpointFor(firstPolicy);
  const oldHistory = historyThrough(firstPolicy.revision);
  const oldSealed = await sealAuditRetentionLedger(oldHistory, firstPolicy);
  const newerPolicy = { version: 1, revision: 2, maxAgeDays: 1 } as const;
  const stale = await previewAuditRetentionLedgerRepair(oldSealed.ledger, oldSealed.checksum, newerPolicy, original, now + 3);
  assert.equal(stale.repairable, false);
  assert.equal(stale.reason, 'CHECKPOINT_POLICY_MISMATCH');
});

test('repair never rewrites an already verified primary or reconstructs missing history', async () => {
  const checkpoint = await checkpointFor();
  const valid = await previewAuditRetentionLedgerRepair(checkpoint.ledger, checkpoint.checksum, activePolicy, checkpoint, now + 3);
  assert.equal(valid.repairable, false);
  assert.equal(valid.reason, 'PRIMARY_ALREADY_VERIFIED');

  const missing = await previewAuditRetentionLedgerRepair(undefined, undefined, activePolicy, undefined, now + 3);
  assert.equal(missing.repairable, false);
  assert.equal(missing.reason, 'CHECKPOINT_MISSING');
  assert.equal(missing.restoredEntries, 0);
});

test('checkpoint creation accepts only a verified sealed ledger and exact policy', async () => {
  const sealed = await sealAuditRetentionLedger(historyThrough(activePolicy.revision), activePolicy);
  const checkpoint = await createAuditRetentionLedgerCheckpoint(sealed.ledger, sealed.checksum, activePolicy, now + 3);
  assert.equal(checkpoint.policyRevision, activePolicy.revision);
  assert.equal(checkpoint.maxAgeDays, activePolicy.maxAgeDays);
  await assert.rejects(createAuditRetentionLedgerCheckpoint(sealed.ledger, '0'.repeat(64), activePolicy, now + 3),
    /审计留存检查点来源未通过完整性校验/);
  await assert.rejects(createAuditRetentionLedgerCheckpoint(sealed.ledger, sealed.checksum,
    { ...activePolicy, revision: activePolicy.revision + 1 }, now + 3), /审计留存检查点来源未通过完整性校验/);
});
