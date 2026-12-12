import { constants, openSync, closeSync, fstatSync, readSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const OFFSITE_BACKUP_LIMITS = Object.freeze({ targets: 20, archives: 2000, inputBytes: 1024 * 1024, idLength: 64, labelLength: 64 });
const ARCHIVE_FRESHNESS_WARNING_DAYS = 30;
const targetKinds = new Set(['local', 'removable', 'offline', 'remote']);
const integer = value => Number.isSafeInteger(value) && value >= 1;
const id = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(value);
const invalid = () => new Error('Invalid offsite backup policy or inventory.');

export function validateOffsiteBackupPolicy(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      Object.keys(input).sort().join(',') !== 'enabled,minimumFailureDomains,retention,targets,version' ||
      input.version !== 1 || typeof input.enabled !== 'boolean' || !integer(input.minimumFailureDomains) ||
      input.minimumFailureDomains > 5 || !Array.isArray(input.targets) || input.targets.length > OFFSITE_BACKUP_LIMITS.targets ||
      !input.retention || typeof input.retention !== 'object' || Array.isArray(input.retention) ||
      Object.keys(input.retention).sort().join(',') !== 'daily,monthly,weekly' ||
      !integer(input.retention.daily) || input.retention.daily > 90 || !integer(input.retention.weekly) || input.retention.weekly > 52 ||
      !integer(input.retention.monthly) || input.retention.monthly > 60) throw invalid();
  const targets = [], ids = new Set();
  for (const item of input.targets) {
    if (!item || typeof item !== 'object' || Array.isArray(item) ||
        Object.keys(item).sort().join(',') !== 'failureDomain,id,kind,label' || !id(item.id) || ids.has(item.id) ||
        !id(item.failureDomain) || !targetKinds.has(item.kind) || typeof item.label !== 'string' ||
        !/^[A-Za-z0-9][A-Za-z0-9 ._-]{0,63}$/.test(item.label)) throw invalid();
    ids.add(item.id);
    targets.push({ id: item.id, failureDomain: item.failureDomain, kind: item.kind, label: item.label });
  }
  if (input.enabled && (!targets.length || new Set(targets.map(target => target.failureDomain)).size < input.minimumFailureDomains)) throw invalid();
  return { version: 1, enabled: input.enabled, minimumFailureDomains: input.minimumFailureDomains,
    retention: { daily: input.retention.daily, weekly: input.retention.weekly, monthly: input.retention.monthly }, targets };
}

function parseArchive(value, targetIds, nowMs) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).sort().join(',') !== 'archiveId,createdAt,encrypted,sha256,snapshotId,targetId,verified' ||
      !id(value.archiveId) || !id(value.snapshotId) || !targetIds.has(value.targetId) ||
      value.encrypted !== true || value.verified !== true || !/^[a-f0-9]{64}$/.test(value.sha256)) throw invalid();
  if (typeof value.createdAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value.createdAt)) throw invalid();
  const created = Date.parse(value.createdAt);
  if (!Number.isFinite(created) || new Date(created).toISOString() !== (value.createdAt.includes('.') ? value.createdAt : value.createdAt.replace('Z', '.000Z')) || created > nowMs) throw invalid();
  return { archiveId: value.archiveId, snapshotId: value.snapshotId, targetId: value.targetId, createdAt: new Date(created).toISOString(), created, sha256: value.sha256 };
}

function isoWeek(date) {
  const value = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  value.setUTCDate(value.getUTCDate() + 4 - (value.getUTCDay() || 7));
  const yearStart = new Date(Date.UTC(value.getUTCFullYear(), 0, 1));
  return `${value.getUTCFullYear()}-${String(Math.ceil((((value - yearStart) / 86400000) + 1) / 7)).padStart(2, '0')}`;
}

function compareNewest(left, right) {
  return right.created - left.created || (left.archiveId < right.archiveId ? -1 : left.archiveId > right.archiveId ? 1 : 0);
}

function selectBuckets(archives, bucket, count) {
  const byTarget = new Map();
  for (const archive of archives) {
    const key = archive.targetId + ':' + bucket(new Date(archive.created));
    const current = byTarget.get(key);
    if (!current || compareNewest(archive, current) < 0) byTarget.set(key, archive);
  }
  const datesByTarget = new Map();
  for (const [key, archive] of byTarget) {
    const split = key.indexOf(':');
    const targetId = key.slice(0, split), bucketId = key.slice(split + 1);
    const rows = datesByTarget.get(targetId) || new Map();
    rows.set(bucketId, archive);
    datesByTarget.set(targetId, rows);
  }
  const selected = new Set();
  for (const rows of datesByTarget.values()) {
    [...rows.entries()].sort((left, right) => right[1].created - left[1].created).slice(0, count)
      .forEach(([, archive]) => selected.add(archive.archiveId));
  }
  return selected;
}

export function planOffsiteBackups(policyInput, inventoryInput, nowMs = Date.now()) {
  const policy = validateOffsiteBackupPolicy(policyInput);
  if (!Number.isSafeInteger(nowMs) || nowMs < 0 || nowMs > 8_640_000_000_000_000 ||
      !inventoryInput || typeof inventoryInput !== 'object' || Array.isArray(inventoryInput) ||
      Object.keys(inventoryInput).sort().join(',') !== 'archives,version' || inventoryInput.version !== 1 ||
      !Array.isArray(inventoryInput.archives) || inventoryInput.archives.length > OFFSITE_BACKUP_LIMITS.archives) throw invalid();
  const targets = new Map(policy.targets.map(target => [target.id, target]));
  const archives = inventoryInput.archives.map(value => parseArchive(value, new Set(targets.keys()), nowMs));
  const snapshotDigests = new Map();
  for (const archive of archives) {
    const previous = snapshotDigests.get(archive.snapshotId);
    if (previous && previous !== archive.sha256) throw invalid();
    snapshotDigests.set(archive.snapshotId, archive.sha256);
  }
  if (new Set(archives.map(item => item.archiveId)).size !== archives.length) throw invalid();
  const retention = policy.retention;
  const selected = selectBuckets(archives, date => date.toISOString().slice(0, 10), retention.daily);
  for (const archiveId of selectBuckets(archives, isoWeek, retention.weekly)) selected.add(archiveId);
  for (const archiveId of selectBuckets(archives, date => date.toISOString().slice(0, 7), retention.monthly)) selected.add(archiveId);
  const latest = [...archives].sort(compareNewest)[0] || null;
  const latestReplicas = latest ? archives.filter(item => item.snapshotId === latest.snapshotId) : [];
  const targetCoverage = policy.targets.map(target => {
    const newest = archives.filter(item => item.targetId === target.id).reduce((current, item) =>
      !current || item.created > current.created ? item : current, null);
    const ageDays = newest ? Math.floor((nowMs - newest.created) / 86_400_000) : null;
    const ageHours = newest ? Math.floor((nowMs - newest.created) / 3_600_000) : null;
    const staleInHours = ageHours === null ? null : Math.max(0, ARCHIVE_FRESHNESS_WARNING_DAYS * 24 - ageHours);
    return { targetId: target.id, status: newest ? 'present' : 'missing', latestArchiveAt: newest?.createdAt ?? null,
      ageDays, ageHours, staleInHours, freshness: !newest ? 'unknown' : ageDays > ARCHIVE_FRESHNESS_WARNING_DAYS ? 'stale' : 'current' };
  });
  const domains = new Set(latestReplicas.map(item => targets.get(item.targetId).failureDomain));
  const missingDomains = policy.enabled ? Math.max(0, policy.minimumFailureDomains - domains.size) : 0;
  const missingTargetIds = policy.enabled ? policy.targets.filter(target => !latestReplicas.some(item => item.targetId === target.id)).map(target => target.id) : [];
  const retainedArchiveIds = [...selected].sort();
  const reviewCandidates = archives.filter(item => !selected.has(item.archiveId)).map(item => item.archiveId).sort();
  const retentionByTarget = policy.targets.map(target => {
    const targetArchives = archives.filter(item => item.targetId === target.id);
    const retainedArchives = targetArchives.filter(item => selected.has(item.archiveId));
    return { targetId: target.id,
      retainedArchives: retainedArchives.length,
      retainedSnapshots: new Set(retainedArchives.map(item => item.snapshotId)).size,
      reviewCandidates: targetArchives.filter(item => !selected.has(item.archiveId)).length };
  });
  return { version: 1, enabled: policy.enabled, scope: 'local_offsite_backup_retention_advisory', generatedAt: new Date(nowMs).toISOString(),
    status: !policy.enabled ? 'disabled' : !latest ? 'missing_inventory' : missingDomains ? 'degraded' : 'ready',
    requirements: { minimumFailureDomains: policy.minimumFailureDomains, configuredTargets: policy.targets.length,
      latestSnapshotId: latest?.snapshotId ?? null, observedFailureDomains: domains.size, missingDomains, missingTargetIds,
      freshnessPolicy: { maxAgeDays: ARCHIVE_FRESHNESS_WARNING_DAYS, scope: 'per_target_latest_archive' },
      staleTargetIds: targetCoverage.filter(target => target.freshness === 'stale').map(target => target.targetId), targetCoverage },
    retention: { ...retention, retainedArchiveIds, reviewCandidates, byTarget: retentionByTarget, neverDeleteAutomatically: true },
    limitations: { archiveIntegrityMustBeVerifiedBeforeInventoryEntry: true, encryptedCopiesOnly: true,
      uploadsPerformed: false, networkAccess: false, targetCredentialsIncluded: false } };
}

function readJson(path) {
  let descriptor;
  try {
    if (!Number.isSafeInteger(constants.O_NOFOLLOW) || constants.O_NOFOLLOW <= 0) throw invalid();
    descriptor = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    const stat = fstatSync(descriptor);
    if (!stat.isFile() || stat.size > OFFSITE_BACKUP_LIMITS.inputBytes) throw invalid();
    const chunks = [];
    let size = 0;
    while (true) {
      const chunk = Buffer.alloc(Math.min(16 * 1024, OFFSITE_BACKUP_LIMITS.inputBytes + 1 - size));
      const count = readSync(descriptor, chunk, 0, chunk.length);
      if (!count) break;
      size += count;
      if (size > OFFSITE_BACKUP_LIMITS.inputBytes) throw invalid();
      chunks.push(chunk.subarray(0, count));
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw invalid();
  } finally {
    if (descriptor !== undefined) closeSync(descriptor);
  }
}

export function runOffsiteBackupPolicy(args = process.argv.slice(2), nowMs = Date.now()) {
  if (args.length !== 2 || args.some(value => typeof value !== 'string' || value.startsWith('--'))) throw invalid();
  return planOffsiteBackups(readJson(resolve(args[0])), readJson(resolve(args[1])), nowMs);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try { console.log(JSON.stringify(runOffsiteBackupPolicy())); }
  catch { console.error('Offsite backup policy evaluation failed.'); process.exitCode = 1; }
}
