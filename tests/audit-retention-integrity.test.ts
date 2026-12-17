import assert from 'node:assert/strict';
import test from 'node:test';
import { appendAuditRetentionHistory } from '../src/audit-retention-history.ts';
import { sealAuditRetentionLedger, verifyAuditRetentionLedger } from '../src/audit-retention-integrity.ts';

const now = Date.parse('2026-12-17T00:00:00Z');
const policy = { version: 1, revision: 2, maxAgeDays: 1 } as const;
const first = appendAuditRetentionHistory(null, { policyRevision: 1, previousMaxAgeDays: 7, maxAgeDays: 3,
  expectedSequence: 20, entriesBeforeApply: 20, retainedEntries: 16, prunedEntries: 4 }, now - 1).state;
const history = appendAuditRetentionHistory(first, { policyRevision: 2, previousMaxAgeDays: 3, maxAgeDays: 1,
  expectedSequence: 21, entriesBeforeApply: 17, retainedEntries: 13, prunedEntries: 4 }, now).state;

test('an empty ledger and structurally valid legacy records are distinguished from checksum-verified history', async () => {
  const empty = await verifyAuditRetentionLedger(undefined, undefined, undefined, now);
  assert.equal(empty.report.integrity, 'empty');
  const legacy = await verifyAuditRetentionLedger(history, policy, undefined, now);
  assert.equal(legacy.report.integrity, 'unsealed');
  assert.equal(legacy.report.sha256, null);
  assert.deepEqual(legacy.state, history);
  const { ledger, checksum } = await sealAuditRetentionLedger(history, policy);
  const reordered = { ...ledger, entries: ledger.entries.map(entry => Object.fromEntries(Object.entries(entry).reverse())) };
  const checked = await verifyAuditRetentionLedger(reordered, policy, checksum, now);
  assert.equal(checked.report.integrity, 'verified');
  assert.equal(checked.report.sha256, checksum);
  assert.deepEqual(checked.state, history);
});

test('ledger verification detects balanced edits, truncation, broken transitions, downgrade and policy drift', async () => {
  const { ledger, checksum } = await sealAuditRetentionLedger(history, policy);
  const [older, latest] = ledger.entries;
  for (const [changed, currentPolicy, digest, expected] of [
    [{ ...ledger, entries: [{ ...older, retainedEntries: 15, prunedEntries: 5 }, latest] }, policy, checksum, 'CHECKSUM_MISMATCH'],
    [{ ...ledger, entries: [latest] }, policy, checksum, 'TRUNCATED_HISTORY'],
    [{ ...ledger, entries: [older, { ...latest, previousMaxAgeDays: 7 }] }, policy, checksum, 'BROKEN_TRANSITION'],
    [{ ...ledger, entries: [older, { ...latest, expectedSequence: 19 }] }, policy, checksum, 'BROKEN_TRANSITION'],
    [{ ...ledger, entries: [older, { ...latest, policyRevision: 3 }] }, policy, checksum, 'BROKEN_TRANSITION'],
    [ledger, { ...policy, revision: 3 }, checksum, 'POLICY_MISMATCH'],
    [ledger, { ...policy, maxAgeDays: 7 }, checksum, 'POLICY_MISMATCH'],
    [ledger, policy, undefined, 'MISSING_CHECKSUM'],
    [undefined, policy, checksum, 'MISSING_HISTORY'],
    [history, policy, checksum, 'CHECKSUM_MISMATCH'],
    [ledger, policy, 'a'.repeat(64), 'CHECKSUM_MISMATCH'],
    [ledger, { version: 0 }, checksum, 'INVALID_POLICY'],
    [{ ...ledger, entries: [older, { ...latest, extra: 'PRIVATE' }] }, policy, checksum, 'INVALID_LEDGER'],
  ] as const) {
    const result = await verifyAuditRetentionLedger(changed, currentPolicy, digest, now);
    assert.equal(result.report.integrity, 'invalid');
    assert.equal(result.report.issue, expected);
    assert.equal(result.state, null);
    assert.doesNotMatch(JSON.stringify(result), /PRIVATE/);
  }
});

test('a full rolling window remains verifiable after older policy transitions expire', async () => {
  let state = history;
  for (let revision = 3; revision <= 130; revision++) {
    state = appendAuditRetentionHistory(state, { policyRevision: revision, previousMaxAgeDays: revision % 2 ? 1 : 7,
      maxAgeDays: revision % 2 ? 7 : 1, expectedSequence: revision + 20, entriesBeforeApply: 0,
      prunedEntries: 0, retainedEntries: 0 }, now + revision).state;
  }
  const current = { ...policy, revision: 130 };
  const sealed = await sealAuditRetentionLedger(state, current);
  const checked = await verifyAuditRetentionLedger(sealed.ledger, current, sealed.checksum, now + 130);
  assert.equal(checked.report.integrity, 'verified');
  assert.equal(checked.report.partial, true);
  assert.equal(checked.report.retainedEntries, 128);
  assert.equal(checked.state!.entries[0].id, 3);
});
