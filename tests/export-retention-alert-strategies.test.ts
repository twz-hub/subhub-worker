import assert from 'node:assert/strict';
import test from 'node:test';
import { advanceExportRetentionEvaluationAlerts, EXPORT_RETENTION_ALERT_CODES } from '../src/export-retention-alerts';
import { previewExportRetentionAlertStrategy, readExportRetentionAlertStrategies,
  strategySelections, updateExportRetentionAlertStrategies, type ExportRetentionAlertStrategyMatch } from '../src/export-retention-alert-strategies';
import { applyExportRetentionIntegrityLeaseRecovery, claimExportRetentionIntegrityInspection,
  nextExportRetentionIntegrityInspectionAt, previewExportRetentionIntegrityLeaseRecovery,
  readExportRetentionIntegrityScheduler, updateExportRetentionIntegrityScheduler,
  EXPORT_RETENTION_INTEGRITY_SCHEDULER_LIMITS } from '../src/export-retention-integrity-scheduler';

const now = Date.parse('2026-12-18T04:00:00.000Z');
const match: ExportRetentionAlertStrategyMatch = { codes: [EXPORT_RETENTION_ALERT_CODES.anomaly], issues: ['remove_spike'],
  minConsecutiveFailures: 0, maxRemoveCount: 20 };

function alertState() {
  return advanceExportRetentionEvaluationAlerts(undefined, { day: '2026-12-18', asOf: now, profiles: [{
    profileId: 'retention-1', profileName: 'Recent', profileRevision: 1, policy: { maxEntries: 5 }, historySequence: 3,
    partial: false, currentCount: 12, removeCount: 8, retainedCount: 4, throughId: 8, byFormat: [],
    trend: { previousDay: '2026-12-17', previousProfileRevision: 1, removeCountDelta: 5, retainedCountDelta: 1 },
  }, {
    profileId: 'retention-2', profileName: 'Empty', profileRevision: 1, policy: { maxEntries: 5 }, historySequence: 0,
    partial: false, currentCount: 0, removeCount: 0, retainedCount: 0, throughId: 0, byFormat: [], trend: null,
  }] } as any).state;
}

test('strategy CRUD is bounded, optimistic and normalizes names and match ordering', () => {
  const created = updateExportRetentionAlertStrategies(undefined, { action: 'create', expectedStateRevision: 0,
    name: '  Ｒemove spikes  ', enabled: true, disposition: 'resolve', rollbackOperationId: null, match }, now);
  assert.equal(created.result.strategy.name, 'Remove spikes');
  assert.equal(created.result.strategy.id, 'retention-alert-1');
  assert.deepEqual(created.result.strategy.match.codes, [EXPORT_RETENTION_ALERT_CODES.anomaly]);
  assert.equal(readExportRetentionAlertStrategies(created.state, now).degraded, false);
  assert.throws(() => updateExportRetentionAlertStrategies(created.state, { action: 'create', expectedStateRevision: 1,
    name: 'remove spikes', enabled: true, disposition: 'resolve', rollbackOperationId: null, match }, now), /名称重复/);
  const updated = updateExportRetentionAlertStrategies(created.state, { action: 'update', expectedStateRevision: 1,
    expectedRevision: 1, id: 'retention-alert-1', enabled: false }, now + 1);
  assert.equal(updated.result.strategy.enabled, false);
  assert.equal(updated.result.strategy.revision, 2);
  assert.throws(() => updateExportRetentionAlertStrategies(updated.state, { action: 'delete', expectedStateRevision: 1,
    expectedRevision: 2, id: 'retention-alert-1', confirmed: true }, now + 1), /版本冲突/);
  const deleted = updateExportRetentionAlertStrategies(updated.state, { action: 'delete', expectedStateRevision: 2,
    expectedRevision: 2, id: 'retention-alert-1', confirmed: true }, now + 2);
  assert.equal(deleted.state.strategies.length, 0);
});

test('strategy preview selects only matching incidents and returns a stable action projection', async () => {
  const created = updateExportRetentionAlertStrategies(undefined, { action: 'create', expectedStateRevision: 0,
    name: 'Spike resolver', enabled: true, disposition: 'resolve', rollbackOperationId: null, match }, now);
  const first = await previewExportRetentionAlertStrategy(alertState(), created.state, created.result.strategy.id, now);
  const second = await previewExportRetentionAlertStrategy(alertState(), created.state, created.result.strategy.id, now);
  assert.equal(first.canApply, true);
  assert.deepEqual(first.selected.map(item => [item.profileId, item.issue]), [['retention-1', 'remove_spike']]);
  assert.equal(first.skipped.length, 1);
  assert.equal(first.skipped[0]?.reason, 'issue');
  assert.equal(first.fingerprint, second.fingerprint);
  assert.deepEqual(strategySelections(first), [{ code: EXPORT_RETENTION_ALERT_CODES.anomaly,
    profileId: 'retention-1', issue: 'remove_spike' }]);
  const disabled = updateExportRetentionAlertStrategies(created.state, { action: 'update', expectedStateRevision: 1,
    expectedRevision: 1, id: created.result.strategy.id, enabled: false }, now + 1);
  const noApply = await previewExportRetentionAlertStrategy(alertState(), disabled.state, created.result.strategy.id, now + 1);
  assert.equal(noApply.canApply, false);
  assert.ok(noApply.issues.includes('strategy_disabled'));
  assert.ok(noApply.issues.includes('no_matches'));
});

test('strategy state and preview fail closed on corruption or rollback without an operation id', async () => {
  assert.equal(readExportRetentionAlertStrategies({ schema: 'bad' }, now).degraded, true);
  assert.throws(() => updateExportRetentionAlertStrategies(undefined, { action: 'create', expectedStateRevision: 0,
    name: 'Rollback', enabled: true, disposition: 'rollback', rollbackOperationId: null, match }, now), /回滚策略/);
  const created = updateExportRetentionAlertStrategies(undefined, { action: 'create', expectedStateRevision: 0,
    name: 'Rollback', enabled: true, disposition: 'rollback', rollbackOperationId: 4, match }, now);
  const plan = await previewExportRetentionAlertStrategy(alertState(), created.state, created.result.strategy.id, now);
  assert.equal(plan.disposition, 'rollback');
  assert.equal(plan.rollbackOperationId, 4);
});

test('integrity scheduler configures, claims a lease and applies exponential failure backoff', () => {
  const configured = updateExportRetentionIntegrityScheduler(undefined, { action: 'configure', expectedRevision: 0,
    enabled: true, intervalMs: EXPORT_RETENTION_INTEGRITY_SCHEDULER_LIMITS.minIntervalMs }, now);
  assert.equal(configured.state.enabled, true);
  assert.equal(nextExportRetentionIntegrityInspectionAt(configured.state, now), configured.state.nextAt);
  const due = { ...configured.state, nextAt: now - 1 };
  const claimed = claimExportRetentionIntegrityInspection(due, now);
  assert.equal(claimed.claimed, true);
  assert.ok(claimed.lease);
  assert.equal(claimed.state.active?.id, claimed.lease?.id);
  const failed = updateExportRetentionIntegrityScheduler(claimed.state, { action: 'complete',
    expectedRevision: claimed.state.revision, inspectionId: claimed.lease!.id,
    result: { at: now + 1, status: 'failed', digest: null, bytes: null, profileCount: null, issueCount: 1 } }, now + 1);
  assert.equal(failed.state.failureStreak, 1);
  assert.equal(failed.state.nextAt, now + 1 + EXPORT_RETENTION_INTEGRITY_SCHEDULER_LIMITS.minIntervalMs);
  const dueAgain = { ...failed.state, nextAt: now + 1 };
  const claimedAgain = claimExportRetentionIntegrityInspection(dueAgain, now + 2);
  const failedAgain = updateExportRetentionIntegrityScheduler(claimedAgain.state, { action: 'complete',
    expectedRevision: claimedAgain.state.revision, inspectionId: claimedAgain.lease!.id,
    result: { at: now + 3, status: 'failed', digest: null, bytes: null, profileCount: null, issueCount: 2 } }, now + 3);
  assert.equal(failedAgain.state.failureStreak, 2);
  assert.equal(failedAgain.state.nextAt, now + 3 + EXPORT_RETENTION_INTEGRITY_SCHEDULER_LIMITS.minIntervalMs * 2);
});

test('integrity scheduler records valid and invalid inspections, expires leases and rejects stale completion', () => {
  const state = { schema: 'subhub.export-retention-integrity-scheduler.v1', version: 1, revision: 0, enabled: true,
    intervalMs: EXPORT_RETENTION_INTEGRITY_SCHEDULER_LIMITS.minIntervalMs, nextAt: now - 1, nextId: 1,
    failureStreak: 0, active: null, last: null, history: [] } as const;
  const claimed = claimExportRetentionIntegrityInspection(state, now);
  const completed = updateExportRetentionIntegrityScheduler(claimed.state, { action: 'complete',
    expectedRevision: claimed.state.revision, inspectionId: claimed.lease!.id,
    result: { at: now, status: 'verified', digest: 'a'.repeat(64), bytes: 120, profileCount: 2, issueCount: 0 } }, now);
  assert.equal(completed.state.failureStreak, 0);
  assert.equal(completed.state.history.length, 1);
  assert.equal(completed.state.last?.status, 'verified');
  assert.throws(() => updateExportRetentionIntegrityScheduler(completed.state, { action: 'complete', expectedRevision: completed.state.revision,
    inspectionId: claimed.lease!.id, result: { at: now, status: 'invalid', digest: 'b'.repeat(64), bytes: 2,
      profileCount: null, issueCount: 1 } }, now), /租约/);
  const reset = updateExportRetentionIntegrityScheduler(completed.state, { action: 'reset', expectedRevision: completed.state.revision, confirmed: true }, now + 1);
  assert.equal(reset.state.enabled, false);
  assert.equal(reset.state.history.length, 0);
  assert.equal(readExportRetentionIntegrityScheduler({ schema: 'bad' }, now).degraded, true);
});

test('completion after the lease deadline is rejected without consuming the active inspection', () => {
  const state = { schema: 'subhub.export-retention-integrity-scheduler.v1', version: 1, revision: 0, enabled: true,
    intervalMs: EXPORT_RETENTION_INTEGRITY_SCHEDULER_LIMITS.minIntervalMs, nextAt: now - 1, nextId: 1,
    failureStreak: 0, active: null, last: null, history: [] } as const;
  const claimed = claimExportRetentionIntegrityInspection(state, now);
  assert.throws(() => updateExportRetentionIntegrityScheduler(claimed.state, { action: 'complete',
    expectedRevision: claimed.state.revision, inspectionId: claimed.lease!.id,
    result: { at: claimed.lease!.leaseUntil, status: 'verified', digest: 'a'.repeat(64), bytes: 1,
      profileCount: 0, issueCount: 0 } }, claimed.lease!.leaseUntil + 1), /租约已过期/);
  assert.equal(claimed.state.active?.id, claimed.lease?.id);
});

test('manual integrity inspection can claim once while the recurring schedule is disabled', () => {
  const disabled = readExportRetentionIntegrityScheduler(undefined, now).state;
  assert.equal(claimExportRetentionIntegrityInspection(disabled, now).claimed, false);
  const manual = claimExportRetentionIntegrityInspection(disabled, now, true);
  assert.equal(manual.claimed, true);
  assert.ok(manual.lease);
});

test('expired leases are recorded as failed before a disabled manual run can claim again', () => {
  const disabled = readExportRetentionIntegrityScheduler(undefined, now).state;
  const claimed = claimExportRetentionIntegrityInspection(disabled, now, true);
  const expired = { ...claimed.state, active: { ...claimed.lease!, startedAt: now - 100, leaseUntil: now - 1 } };
  const recoveredAndClaimed = claimExportRetentionIntegrityInspection(expired, now, true);
  assert.equal(recoveredAndClaimed.claimed, true);
  assert.equal(recoveredAndClaimed.lease?.id, 2);
  assert.equal(recoveredAndClaimed.state.history.length, 1);
  assert.deepEqual(recoveredAndClaimed.state.history[0], {
    id: 1, at: now, status: 'failed', digest: null, bytes: null, profileCount: null, issueCount: 1,
  });
  assert.equal(recoveredAndClaimed.state.failureStreak, 1);
  assert.equal(recoveredAndClaimed.state.active?.id, 2);
});

test('expired scheduled leases back off without immediately claiming a second lease', () => {
  const configured = updateExportRetentionIntegrityScheduler(undefined, { action: 'configure', expectedRevision: 0,
    enabled: true, intervalMs: EXPORT_RETENTION_INTEGRITY_SCHEDULER_LIMITS.minIntervalMs }, now);
  const claimed = claimExportRetentionIntegrityInspection({ ...configured.state, nextAt: now - 1 }, now);
  const expired = { ...claimed.state, active: { ...claimed.lease!, startedAt: now - 100, leaseUntil: now - 1 } };
  const recovered = claimExportRetentionIntegrityInspection(expired, now, false);
  assert.equal(recovered.claimed, false);
  assert.equal(recovered.state.active, null);
  assert.equal(recovered.state.history[0]?.status, 'failed');
  assert.equal(recovered.state.nextAt, now + EXPORT_RETENTION_INTEGRITY_SCHEDULER_LIMITS.minIntervalMs);
});

test('expired lease recovery preview and apply are fingerprinted and revision guarded', async () => {
  const configured = updateExportRetentionIntegrityScheduler(undefined, { action: 'configure', expectedRevision: 0,
    enabled: false, intervalMs: EXPORT_RETENTION_INTEGRITY_SCHEDULER_LIMITS.minIntervalMs }, now);
  const claimed = claimExportRetentionIntegrityInspection(configured.state, now, true);
  const expired = { ...claimed.state, active: { ...claimed.lease!, startedAt: now - 100, leaseUntil: now - 1 } };
  const preview = await previewExportRetentionIntegrityLeaseRecovery(expired,
    { action: 'preview', expectedRevision: expired.revision }, now);
  assert.equal(preview.inspectionId, claimed.lease?.id);
  assert.equal(preview.result.status, 'failed');
  assert.equal(preview.nextAt, null);
  assert.equal(preview.historyLengthAfter, 1);
  const applied = await applyExportRetentionIntegrityLeaseRecovery(expired, {
    action: 'apply', expectedRevision: preview.expectedRevision, asOf: preview.asOf,
    inspectionId: preview.inspectionId, fingerprint: preview.fingerprint, confirmed: true,
  }, now + 10);
  assert.equal(applied.result.action, 'apply');
  assert.equal(applied.state.active, null);
  assert.equal(applied.state.history[0]?.id, claimed.lease?.id);
  await assert.rejects(() => applyExportRetentionIntegrityLeaseRecovery(expired, {
    action: 'apply', expectedRevision: preview.expectedRevision, asOf: preview.asOf,
    inspectionId: preview.inspectionId, fingerprint: '0'.repeat(64), confirmed: true,
  }, now + 10), /预览已变更/);
});

test('scheduler state rejects future, oversized and overlapping leases and empty failed counters', () => {
  const base = readExportRetentionIntegrityScheduler(undefined, now).state;
  const future = { ...base, nextId: 2, active: { id: 1, startedAt: now + 1, leaseUntil: now + 2 } };
  assert.equal(readExportRetentionIntegrityScheduler(future, now).degraded, true);
  const oversized = { ...base, nextId: 2, active: { id: 1, startedAt: now - 20 * 60_000, leaseUntil: now + 1 } };
  assert.equal(readExportRetentionIntegrityScheduler(oversized, now).degraded, true);
  const overlap = { ...base, nextId: 2, active: { id: 1, startedAt: now - 100, leaseUntil: now + 100 },
    history: [{ id: 1, at: now - 200, status: 'verified', digest: 'a'.repeat(64), bytes: 1, profileCount: 0, issueCount: 0 }],
    last: { at: now - 200, status: 'verified', digest: 'a'.repeat(64), bytes: 1, profileCount: 0, issueCount: 0 } };
  assert.equal(readExportRetentionIntegrityScheduler(overlap, now).degraded, true);
  const emptyFailure = { ...base, failureStreak: 1 };
  assert.equal(readExportRetentionIntegrityScheduler(emptyFailure, now).degraded, true);
  const reorderedLast = { ...readExportRetentionIntegrityScheduler(undefined, now).state, nextId: 2,
    history: [{ id: 1, at: now - 100, status: 'verified', digest: 'a'.repeat(64), bytes: 1, profileCount: 0, issueCount: 0 }],
    last: { issueCount: 0, profileCount: 0, bytes: 1, digest: 'a'.repeat(64), status: 'verified', at: now - 100 } };
  assert.equal(readExportRetentionIntegrityScheduler(reorderedLast, now).degraded, false);
});

test('strategy and scheduler revisions never overflow their stored safe-integer versions', () => {
  const created = updateExportRetentionAlertStrategies(undefined, { action: 'create', expectedStateRevision: 0,
    name: 'Versioned', enabled: true, disposition: 'resolve', rollbackOperationId: null, match }, now);
  const exhaustedStrategy = { ...created.state, revision: Number.MAX_SAFE_INTEGER,
    strategies: [{ ...created.result.strategy, revision: Number.MAX_SAFE_INTEGER }] };
  assert.throws(() => updateExportRetentionAlertStrategies(exhaustedStrategy, { action: 'update',
    expectedStateRevision: Number.MAX_SAFE_INTEGER, expectedRevision: Number.MAX_SAFE_INTEGER,
    id: created.result.strategy.id, enabled: false }, now + 1), /版本已达上限/);

  const exhaustedScheduler = { ...readExportRetentionIntegrityScheduler(undefined, now).state,
    revision: Number.MAX_SAFE_INTEGER };
  assert.throws(() => updateExportRetentionIntegrityScheduler(exhaustedScheduler, { action: 'configure',
    expectedRevision: Number.MAX_SAFE_INTEGER, enabled: true,
    intervalMs: EXPORT_RETENTION_INTEGRITY_SCHEDULER_LIMITS.minIntervalMs }, now), /版本已达上限/);
});

test('integrity scheduler bounds due times and rejects inconsistent snapshots', () => {
  const maximumTimestamp = 8_640_000_000_000_000;
  const configured = updateExportRetentionIntegrityScheduler(undefined, { action: 'configure', expectedRevision: 0,
    enabled: true, intervalMs: EXPORT_RETENTION_INTEGRITY_SCHEDULER_LIMITS.minIntervalMs },
  maximumTimestamp - 1);
  assert.equal(configured.state.nextAt, maximumTimestamp);
  assert.equal(readExportRetentionIntegrityScheduler({ ...configured.state,
    last: { at: now, status: 'verified', digest: 'a'.repeat(64), bytes: 8, profileCount: 0, issueCount: 0 } },
  maximumTimestamp - 1).degraded, true);
});
