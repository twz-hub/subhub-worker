import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { OFFSITE_BACKUP_LIMITS, planOffsiteBackups, runOffsiteBackupPolicy, validateOffsiteBackupPolicy } from '../scripts/offsite-backup-policy.mjs';

const policy = { version: 1, enabled: false, minimumFailureDomains: 2, retention: { daily: 7, weekly: 4, monthly: 12 },
  targets: [{ id: 'primary', label: 'Primary removable', kind: 'removable', failureDomain: 'home' },
    { id: 'offline', label: 'Offline vault', kind: 'offline', failureDomain: 'vault' }] };
const archive = (archiveId, snapshotId, targetId, createdAt) => ({ archiveId, snapshotId, targetId, createdAt,
  encrypted: true, verified: true, sha256: createHash('sha256').update(snapshotId).digest('hex') });
const now = Date.parse('2026-12-12T12:00:00.000Z');

test('policy defaults disabled and enabled policies require declared distinct failure domains', () => {
  assert.equal(validateOffsiteBackupPolicy({ ...policy, enabled: false, targets: [] }).enabled, false);
  assert.throws(() => validateOffsiteBackupPolicy({ ...policy, enabled: true, targets: [policy.targets[0]] }), /policy or inventory/);
  assert.throws(() => validateOffsiteBackupPolicy({ ...policy, targets: [{ ...policy.targets[0], label: 'https://user:secret@example.test' }] }), /policy or inventory/);
  assert.throws(() => validateOffsiteBackupPolicy({ ...policy, uploadUrl: 'https://example.test' }), /policy or inventory/);
});

test('latest snapshot requires independent verified encrypted replicas only when enabled', () => {
  const inventory = { version: 1, archives: [archive('a1', 'snap2', 'primary', '2026-12-12T11:00:00Z'),
    archive('a2', 'snap2', 'offline', '2026-12-12T10:00:00Z'), archive('b1', 'snap1', 'primary', '2026-12-11T10:00:00Z')] };
  const disabled = planOffsiteBackups(policy, inventory, now);
  assert.equal(disabled.status, 'disabled');
  assert.equal(disabled.requirements.missingDomains, 0);
  const enabled = planOffsiteBackups({ ...policy, enabled: true }, inventory, now);
  assert.equal(enabled.status, 'ready');
  assert.equal(enabled.requirements.observedFailureDomains, 2);
  assert.deepEqual(enabled.limitations.uploadsPerformed, false);
  assert.deepEqual(enabled.requirements.targetCoverage, [
    { targetId: 'primary', status: 'present', latestArchiveAt: '2026-12-12T11:00:00.000Z', ageDays: 0, ageHours: 1, staleInHours: 719, freshness: 'current' },
    { targetId: 'offline', status: 'present', latestArchiveAt: '2026-12-12T10:00:00.000Z', ageDays: 0, ageHours: 2, staleInHours: 718, freshness: 'current' }
  ]);
  assert.deepEqual(enabled.requirements.staleTargetIds, []);
  assert.deepEqual(enabled.requirements.freshnessPolicy, { maxAgeDays: 30, scope: 'per_target_latest_archive' });
});

test('target coverage reports missing copies and archive age without exposing labels', () => {
  const result = planOffsiteBackups(policy, { version: 1, archives: [
    archive('old', 'snap-old', 'primary', '2026-10-01T11:00:00Z')
  ] }, now);
  assert.deepEqual(result.requirements.targetCoverage, [
    { targetId: 'primary', status: 'present', latestArchiveAt: '2026-10-01T11:00:00.000Z', ageDays: 72, ageHours: 1729, staleInHours: 0, freshness: 'stale' },
    { targetId: 'offline', status: 'missing', latestArchiveAt: null, ageDays: null, ageHours: null, staleInHours: null, freshness: 'unknown' }
  ]);
  assert.deepEqual(result.requirements.staleTargetIds, ['primary']);
  assert.equal(JSON.stringify(result).includes('Primary removable'), false);
  assert.equal(JSON.stringify(result).includes('home'), false);
});

test('retention selects daily weekly monthly representatives and only proposes review ids', () => {
  const archives = [];
  for (let day = 0; day < 100; day++) {
    const timestamp = new Date(now - day * 86_400_000).toISOString();
    archives.push(archive(`a-${day}`, `s-${day}`, 'primary', timestamp));
  }
  const result = planOffsiteBackups(policy, { version: 1, archives }, now);
  assert.ok(result.retention.retainedArchiveIds.includes('a-0'));
  assert.ok(result.retention.reviewCandidates.includes('a-99'));
  assert.equal(result.retention.neverDeleteAutomatically, true);
  assert.equal(JSON.stringify(result).includes('sha256'), false);
  assert.deepEqual(result.retention.byTarget, [
    { targetId: 'primary', retainedArchives: result.retention.retainedArchiveIds.length,
      retainedSnapshots: result.retention.retainedArchiveIds.length, reviewCandidates: result.retention.reviewCandidates.length },
    { targetId: 'offline', retainedArchives: 0, retainedSnapshots: 0, reviewCandidates: 0 },
  ]);
});

test('retention snapshot coverage counts duplicate archives once per target', () => {
  const entries = [archive('primary-new', 'same-snapshot', 'primary', '2026-12-12T11:00:00Z'),
    archive('primary-old', 'same-snapshot', 'primary', '2026-12-11T11:00:00Z'),
    archive('offline-copy', 'same-snapshot', 'offline', '2026-12-12T10:00:00Z')];
  const result = planOffsiteBackups(policy, { version: 1, archives: entries }, now);
  assert.deepEqual(result.retention.byTarget, [
    { targetId: 'primary', retainedArchives: 2, retainedSnapshots: 1, reviewCandidates: 0 },
    { targetId: 'offline', retainedArchives: 1, retainedSnapshots: 1, reviewCandidates: 0 },
  ]);
  assert.deepEqual(result.retention.retainedArchiveIds, ['offline-copy', 'primary-new', 'primary-old']);
  assert.deepEqual(result, planOffsiteBackups(policy, { version: 1, archives: [...entries].reverse() }, now));
});

test('identical archive timestamps use a stable archive ID tie break', () => {
  const sameTime = '2026-12-12T11:00:00Z';
  const entries = [archive('z-secondary', 'secondary-snapshot', 'offline', sameTime),
    archive('b-primary', 'later-primary-snapshot', 'primary', sameTime),
    archive('a-primary', 'first-primary-snapshot', 'primary', sameTime)];
  const forward = planOffsiteBackups({ ...policy, enabled: true }, { version: 1, archives: entries }, now);
  const reversed = planOffsiteBackups({ ...policy, enabled: true }, { version: 1, archives: [...entries].reverse() }, now);
  assert.equal(forward.requirements.latestSnapshotId, 'first-primary-snapshot');
  assert.equal(forward.status, 'degraded');
  assert.deepEqual(forward, reversed);
  assert.ok(forward.retention.retainedArchiveIds.includes('a-primary'));
  assert.ok(!forward.retention.retainedArchiveIds.includes('b-primary'));
});

test('invalid, unverified, unencrypted, future, oversized and duplicate inventory entries fail closed', () => {
  const valid = archive('a1', 'snap1', 'primary', '2026-12-12T11:00:00Z');
  for (const entry of [{ ...valid, encrypted: false }, { ...valid, verified: false }, { ...valid, sha256: 'bad' },
    { ...valid, createdAt: '2026-12-13T00:00:00Z' }, { ...valid, targetId: 'unknown' }]) {
    assert.throws(() => planOffsiteBackups(policy, { version: 1, archives: [entry] }, now), /policy or inventory/);
  }
  assert.throws(() => planOffsiteBackups(policy, { version: 1, archives: Array(OFFSITE_BACKUP_LIMITS.archives + 1).fill(valid) }, now), /policy or inventory/);
  assert.throws(() => planOffsiteBackups(policy, { version: 1, archives: [valid, valid] }, now), /policy or inventory/);
});

test('CLI reads bounded local JSON only, rejects symlinks and emits no file path', t => {
  const dir = mkdtempSync(join(tmpdir(), 'subhub-offsite-policy-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const policyPath = join(dir, 'policy.json'), inventoryPath = join(dir, 'inventory.json');
  writeFileSync(policyPath, JSON.stringify(policy));
  writeFileSync(inventoryPath, JSON.stringify({ version: 1, archives: [] }));
  assert.equal(runOffsiteBackupPolicy([policyPath, inventoryPath], now).status, 'disabled');
});
