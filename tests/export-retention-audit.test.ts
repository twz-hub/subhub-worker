import assert from 'node:assert/strict';
import test from 'node:test';
import { applyExportRetentionAlertAction, previewExportRetentionAlertAction } from '../src/export-retention-alert-actions';
import { exportExportRetentionAudit, parseExportRetentionAuditExportQuery, parseExportRetentionAuditQuery,
  queryExportRetentionAudit } from '../src/export-retention-audit';
import { recordExportRetentionEvaluationFailure } from '../src/export-retention-alerts';

const now = Date.parse('2026-12-18T12:00:00.000Z');
const alert = { schema: 'subhub.export-retention-alert-state.v1', version: 1, consecutiveFailures: 3,
  incidents: [{ code: 'EXPORT_RETENTION_EVALUATION_FAILED', profileId: null, consecutiveFailures: 3 }] } as const;

function actionState() {
  const preview = previewExportRetentionAlertAction(alert, null, { action: 'preview', confirmed: true,
    expectedRevision: 0, operation: 'resolve', selection: [{ code: 'EXPORT_RETENTION_EVALUATION_FAILED', profileId: null, issue: null }] }, now);
  return preview.then(plan => applyExportRetentionAlertAction(alert, null, { action: 'apply', confirmed: true, expectedRevision: 0,
    operation: 'resolve', selection: [{ code: 'EXPORT_RETENTION_EVALUATION_FAILED', profileId: null, issue: null }],
    fingerprint: plan.fingerprint }, now));
}

test('retention audit projects action history to bounded redacted rows', async () => {
  const applied = await actionState();
  const queried = queryExportRetentionAudit(applied.actionState, { beforeId: null, fromAt: null, throughAt: null, operation: null, limit: 25 }, null, now);
  assert.equal(queried.degraded, false);
  assert.equal(queried.rows.length, 1);
  assert.deepEqual(queried.rows[0], { id: 1, at: now, operation: 'resolve', selectionCount: 1,
    beforeIncidentCount: 1, afterIncidentCount: 0, beforeFailures: 3, afterFailures: 0 });
  assert.doesNotMatch(JSON.stringify(queried), /profileName|password|token|remove_spike/);
});

test('retention audit filters paginate and exports deterministic JSON, NDJSON and CSV', async () => {
  const applied = await actionState();
  const query = parseExportRetentionAuditQuery(new URLSearchParams('operation=resolve&limit=1'));
  const view = queryExportRetentionAudit(applied.actionState, query, { schema: 'subhub.export-retention-profile-bundle.v1', version: 1,
    scope: 'export_retention_profiles', integrity: 'verified', sha256: 'a'.repeat(64), bytes: 123, profileCount: 1, issues: [] }, now);
  assert.equal(view.integritySnapshot?.integrity, 'verified');
  const csv = await exportExportRetentionAudit(applied.actionState, query, 'csv', view.integritySnapshot, now);
  assert.equal(csv.bytes, new TextEncoder().encode(csv.text).byteLength);
  assert.match(csv.sha256, /^[a-f0-9]{64}$/);
  assert.match(csv.text, /action/);
  const ndjson = await exportExportRetentionAudit(applied.actionState, { ...query, operation: null }, 'ndjson', null, now);
  const records = ndjson.text.trim().split('\n').map(line => JSON.parse(line));
  assert.equal(records[0].type, 'manifest');
  assert.equal(records[1].type, 'action');
  const json = await exportExportRetentionAudit(applied.actionState, query, 'json', null, now);
  assert.equal(JSON.parse(json.text).rows[0].id, 1);
  assert.equal(parseExportRetentionAuditExportQuery(new URLSearchParams('format=csv&operation=resolve')).format, 'csv');
});

test('retention audit integrity metadata and query input fail closed', async () => {
  const applied = await actionState();
  assert.throws(() => queryExportRetentionAudit(applied.actions, { beforeId: null, fromAt: null, throughAt: null,
    operation: null, limit: 25 }, { schema: 'x', version: 1, scope: 'x', integrity: 'verified', sha256: null,
    bytes: null, profileCount: null, issues: ['attacker_field'] }, now), /完整性快照无效/);
  const corrupt = { ...applied.actionState, history: [{ ...(applied.actionState as any).history[0], after: { consecutiveFailures: 0, incidents: [{}] } }] };
  const view = queryExportRetentionAudit(corrupt, { beforeId: null, fromAt: null, throughAt: null, operation: null, limit: 25 }, null, now);
  assert.equal(view.degraded, true);
  assert.deepEqual(view.rows, []);
  for (const value of ['limit=0', 'limit=51', 'operation=bad', 'format=xml', 'format=json&format=csv']) {
    assert.throws(() => value.startsWith('format=') || value.includes('format=')
      ? parseExportRetentionAuditExportQuery(new URLSearchParams(value))
      : parseExportRetentionAuditQuery(new URLSearchParams(value)), /无效/);
  }
  assert.throws(() => parseExportRetentionAuditExportQuery(new URLSearchParams('beforeId=1')), /无效/);
});

test('retention failure state remains compatible with audit action input', () => {
  const failure = recordExportRetentionEvaluationFailure(undefined);
  assert.equal(failure.state.consecutiveFailures, 1);
  assert.equal(queryExportRetentionAudit(null, { beforeId: null, fromAt: null, throughAt: null, operation: null, limit: 25 }, null, now).total, 0);
});
