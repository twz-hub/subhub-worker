import test from 'node:test';
import assert from 'node:assert/strict';
import { detectImportFormat, validateImport, createValidationReport, resolveQueueConflict, OfflineQueueRecovery } from '../static/import-recovery-core.mjs';

test('detects supported import signatures', () => {
  assert.equal(detectImportFormat('proxies:\n  - name: edge').format, 'clash-yaml');
  assert.equal(detectImportFormat('{"outbounds":[]}').format, 'sing-box-json');
  assert.equal(detectImportFormat('vmess://abc').format, 'share-links');
  assert.equal(detectImportFormat('QWJjZGVmZ2hpamtsbW5vcA==').format, 'base64-links');
});

test('validation returns actionable JSON and YAML issues', () => {
  const json = validateImport('{"outbounds":[{}]}');
  assert.equal(json.valid, false);
  assert.ok(json.issues.some(issue => issue.code === 'outbound-type'));
  const yaml = validateImport('proxies:\n\t- name: bad');
  assert.equal(yaml.valid, false);
  assert.ok(yaml.issues.some(issue => issue.code === 'yaml-tab'));
  const report = createValidationReport('unknown content');
  assert.equal(report.valid, false);
  assert.equal(report.requiresReview, true);
});

test('queue conflict strategies preserve explicit outcomes', () => {
  const local = { id: 'a', revision: 2, payload: { name: 'local' } };
  const remote = { id: 'a', revision: 3, payload: { host: 'remote' } };
  assert.equal(resolveQueueConflict(local, remote, 'keep-local').status, 'resolved-local');
  assert.equal(resolveQueueConflict(local, remote, 'keep-remote').record.payload.host, 'remote');
  assert.equal(resolveQueueConflict(local, remote, 'merge').record.payload.name, 'local');
  assert.equal(resolveQueueConflict(local, remote, 'manual').status, 'manual-required');
});

test('offline queue marks conflicts and recovers after review', () => {
  const queue = new OfflineQueueRecovery();
  queue.enqueue({ id: 'job-1', type: 'import', revision: 1, payload: { a: 1 } });
  const conflict = queue.reconcile('job-1', { id: 'job-1', revision: 2, payload: { b: 2 } });
  assert.equal(conflict.status, 'manual-required');
  assert.equal(queue.snapshot()[0].status, 'conflict');
  const recovered = queue.recover('job-1', 'merge');
  assert.equal(recovered.status, 'merged');
  assert.equal(queue.snapshot()[0].status, 'pending');
  assert.equal(queue.markAttempt('job-1', true).status, 'completed');
  assert.equal(queue.events().filter(event => event.type === 'recovered').length, 1);
});
