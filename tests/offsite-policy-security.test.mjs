import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { OFFSITE_BACKUP_LIMITS, planOffsiteBackups, runOffsiteBackupPolicy } from '../scripts/offsite-backup-policy.mjs';

const now = Date.parse('2026-12-12T12:00:00Z');
const policy = { version: 1, enabled: true, minimumFailureDomains: 2, retention: { daily: 2, weekly: 2, monthly: 2 },
  targets: [{ id: 'first', label: 'Private primary label', kind: 'removable', failureDomain: 'home' },
    { id: 'second', label: 'Private vault label', kind: 'offline', failureDomain: 'vault' }] };
const archive = (archiveId, targetId, digest = 'a'.repeat(64)) => ({ archiveId, targetId, snapshotId: 'snapshot',
  createdAt: '2026-12-12T10:00:00Z', encrypted: true, verified: true, sha256: digest });

test('offsite replica readiness requires matching snapshot digests', () => {
  assert.throws(() => planOffsiteBackups(policy, { version: 1, archives: [archive('one', 'first'), archive('two', 'second', 'b'.repeat(64))] }, now), /policy or inventory/);
  const report = planOffsiteBackups(policy, { version: 1, archives: [archive('one', 'first'), archive('two', 'second')] }, now);
  assert.equal(report.status, 'ready');
  assert.doesNotMatch(JSON.stringify(report), /Private|sha256|https:|password/);
  assert.equal(report.limitations.networkAccess, false);
});

test('offsite policy rejects secret extensions and malformed calendar evidence even when disabled', () => {
  const disabled = { ...policy, enabled: false };
  assert.throws(() => planOffsiteBackups({ ...disabled, credentials: 'PRIVATE_SECRET' }, { version: 1, archives: [] }, now), /policy or inventory/);
  for (const createdAt of ['2026-12-11T24:00:00Z', '2026-02-30T10:00:00Z', '2026-12-12T10:00:00+00:00']) {
    assert.throws(() => planOffsiteBackups(disabled, { version: 1, archives: [{ ...archive('one', 'first'), createdAt }] }, now), /policy or inventory/);
  }
});

test('offsite CLI rejects symlink and oversized input without modifying local evidence', context => {
  const directory = mkdtempSync(join(tmpdir(), 'subhub-offsite-security-'));
  context.after(() => rmSync(directory, { recursive: true, force: true }));
  const policyPath = join(directory, 'policy.json'), inventoryPath = join(directory, 'inventory.json');
  writeFileSync(policyPath, JSON.stringify(policy));
  writeFileSync(inventoryPath, JSON.stringify({ version: 1, archives: [] }));
  const linkPath = join(directory, 'linked.json');
  symlinkSync(policyPath, linkPath);
  assert.throws(() => runOffsiteBackupPolicy([linkPath, inventoryPath], now), /policy or inventory/);
  const largePath = join(directory, 'large.json');
  writeFileSync(largePath, ' '.repeat(OFFSITE_BACKUP_LIMITS.inputBytes + 1));
  const before = readdirSync(directory).sort();
  assert.throws(() => runOffsiteBackupPolicy([policyPath, largePath], now), /policy or inventory/);
  assert.deepEqual(readdirSync(directory).sort(), before);
});
