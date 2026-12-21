import assert from 'node:assert/strict';
import test from 'node:test';
import { advanceExportRetentionEvaluationAlerts, EXPORT_RETENTION_ALERT_CODES,
  recordExportRetentionEvaluationFailure } from '../src/export-retention-alerts';
import { applyExportRetentionAlertAction, previewExportRetentionAlertAction,
  readExportRetentionAlertActionState } from '../src/export-retention-alert-actions';

const now = Date.parse('2026-12-18T03:00:00.000Z');
const profile = (overrides: Record<string, unknown> = {}) => ({ profileId: 'retention-1', profileName: 'Recent',
  profileRevision: 1, policy: { maxEntries: 10 }, historySequence: 4, partial: false, currentCount: 4,
  removeCount: 2, retainedCount: 2, throughId: 2, byFormat: [], trend: null, ...overrides });

function anomalyState() {
  return advanceExportRetentionEvaluationAlerts(undefined, {
    day: '2026-12-18', asOf: now, profiles: [profile({ historySequence: 0, currentCount: 0, removeCount: 0, retainedCount: 0 })],
  } as any).state;
}

test('batch alert resolve preview is deterministic and rollback restores the exact incident snapshot', async () => {
  const alertState = anomalyState();
  const selection = [{ code: EXPORT_RETENTION_ALERT_CODES.anomaly, profileId: 'retention-1', issue: 'empty_history' }] as const;
  const previewCommand = { action: 'preview', confirmed: true, expectedRevision: 0, operation: 'resolve', selection } as const;
  const preview = await previewExportRetentionAlertAction(alertState, undefined, previewCommand, now);
  assert.equal(preview.canApply, true);
  assert.equal(preview.currentIncidentCount, 1);
  assert.equal(preview.selectedCount, 1);
  assert.equal(preview.remainingIncidentCount, 0);
  const applied = await applyExportRetentionAlertAction(alertState, undefined,
    { ...previewCommand, action: 'apply', fingerprint: preview.fingerprint }, now);
  assert.equal(applied.result.resolvedCount, 1);
  assert.equal(applied.alertState.incidents.length, 0);
  assert.equal(applied.actionState.revision, 1);
  const rollbackPreview = await previewExportRetentionAlertAction(applied.alertState, applied.actionState,
    { action: 'rollback-preview', confirmed: true, expectedRevision: 1, operationId: applied.result.operationId }, now);
  assert.equal(rollbackPreview.action, 'rollback');
  assert.equal(rollbackPreview.canApply, true);
  assert.equal(rollbackPreview.selectedCount, 1);
  const rolledBack = await applyExportRetentionAlertAction(applied.alertState, applied.actionState,
    { action: 'rollback', confirmed: true, expectedRevision: 1, operationId: applied.result.operationId,
      fingerprint: rollbackPreview.fingerprint }, now + 1);
  assert.deepEqual(rolledBack.alertState, alertState);
  assert.equal(rolledBack.actionState.revision, 2);
  assert.equal(readExportRetentionAlertActionState(rolledBack.actionState).degraded, false);
});

test('batch alert resolve supports the global failure incident and never partially applies missing selections', async () => {
  let state: unknown;
  state = recordExportRetentionEvaluationFailure(state).state;
  state = recordExportRetentionEvaluationFailure(state).state;
  state = recordExportRetentionEvaluationFailure(state).state;
  const selection = [{ code: EXPORT_RETENTION_ALERT_CODES.evaluationFailed, profileId: null, issue: null }] as const;
  const command = { action: 'preview', confirmed: true, expectedRevision: 0, operation: 'resolve', selection } as const;
  const preview = await previewExportRetentionAlertAction(state, undefined, command, now);
  assert.equal(preview.beforeFailures, 3);
  assert.equal(preview.afterFailures, 0);
  const applied = await applyExportRetentionAlertAction(state, undefined,
    { ...command, action: 'apply', fingerprint: preview.fingerprint }, now);
  assert.equal(applied.alertState.consecutiveFailures, 0);
  assert.equal(applied.alertState.incidents.length, 0);

  const missing = await previewExportRetentionAlertAction(applied.alertState, applied.actionState,
    { action: 'preview', confirmed: true, expectedRevision: 1, operation: 'resolve',
      selection: [{ code: EXPORT_RETENTION_ALERT_CODES.anomaly, profileId: 'retention-2', issue: 'remove_spike' }] }, now);
  assert.equal(missing.canApply, false);
  assert.deepEqual(missing.issues, ['incident_not_found']);
  await assert.rejects(applyExportRetentionAlertAction(applied.alertState, applied.actionState,
    { action: 'apply', confirmed: true, expectedRevision: 1, operation: 'resolve',
      selection: [{ code: EXPORT_RETENTION_ALERT_CODES.anomaly, profileId: 'retention-2', issue: 'remove_spike' }],
      fingerprint: missing.fingerprint }, now), /不可应用/);
  assert.equal(applied.actionState.revision, 1);
});

test('batch alert actions reject stale fingerprints, duplicate selectors, and corrupt action history', async () => {
  const state = anomalyState();
  await assert.rejects(previewExportRetentionAlertAction(state, undefined,
    { action: 'preview', confirmed: true, expectedRevision: 0, operation: 'resolve', selection: [
      { code: EXPORT_RETENTION_ALERT_CODES.anomaly, profileId: 'retention-1', issue: 'empty_history' },
      { code: EXPORT_RETENTION_ALERT_CODES.anomaly, profileId: 'retention-1', issue: 'empty_history' },
    ] }, now), /重复/);
  const command = { action: 'preview', confirmed: true, expectedRevision: 0, operation: 'resolve',
    selection: [{ code: EXPORT_RETENTION_ALERT_CODES.anomaly, profileId: 'retention-1', issue: 'empty_history' }] } as const;
  const preview = await previewExportRetentionAlertAction(state, undefined, command, now);
  await assert.rejects(applyExportRetentionAlertAction(state, undefined,
    { ...command, action: 'apply', fingerprint: '0'.repeat(64) }, now), /预览已变更/);
  await assert.rejects(previewExportRetentionAlertAction(state, { schema: 'bad' }, command, now), /记录损坏/);
  assert.equal(readExportRetentionAlertActionState({ schema: 'bad' }).degraded, true);
});

test('action history rejects records from the future of the read clock', () => {
  const record = { id: 1, at: now + 1, operation: 'resolve', selection: [],
    before: { consecutiveFailures: 0, incidents: [] }, after: { consecutiveFailures: 0, incidents: [] } };
  const input = { schema: 'subhub.export-retention-alert-actions.v1', version: 1, revision: 1, nextId: 2, history: [record] };
  assert.equal(readExportRetentionAlertActionState(input, now).degraded, true);
});
