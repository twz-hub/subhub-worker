import assert from 'node:assert/strict';
import test from 'node:test';
import { appendAuditLog } from '../src/audit-log';
import { auditAlertPolicyDefaults, evaluateAuditAlerts, validateAuditAlertPolicy } from '../src/audit-alerts';

const now = Date.parse('2026-12-12T12:00:00Z');
const event = (state: ReturnType<typeof appendAuditLog>, action: string, status: number, at: number) => appendAuditLog(state,
  { action, status }, at);

test('audit alerts remain disabled by default and emit only fixed aggregate notices when enabled', () => {
  let log = undefined as unknown;
  for (let index = 0; index < 5; index++) log = event(log as any, 'POST /api/settings', 500, now - 4000 + index * 1000);
  const disabled = evaluateAuditAlerts(log, auditAlertPolicyDefaults(), undefined, now);
  assert.equal(disabled.enabled, false);
  assert.deepEqual(disabled.alerts, []);
  const policy = { ...auditAlertPolicyDefaults(), enabled: true };
  const report = evaluateAuditAlerts(log, policy, undefined, now);
  assert.deepEqual(report.alerts, [{ code: 'REPEATED_ADMIN_FAILURES', severity: 'alert', count: 5, threshold: 5, windowMs: 3_600_000 }]);
  assert.doesNotMatch(JSON.stringify(report), /settings|POST|node-a|PRIVATE|password_sha/);
});

test('destructive operations use aggregate threshold and suppression is bounded per rule', () => {
  let log = undefined as unknown;
  for (let index = 0; index < 3; index++) log = event(log as any, 'POST /api/nodes/delete', 200, now - 2000 + index * 1000);
  const policy = { ...auditAlertPolicyDefaults(), enabled: true };
  const first = evaluateAuditAlerts(log, policy, undefined, now);
  assert.deepEqual(first.alerts.map(alert => alert.code), ['REPEATED_DESTRUCTIVE_OPERATIONS']);
  const second = evaluateAuditAlerts(log, policy, first.suppression, now + 10_000);
  assert.deepEqual(second.alerts, []);
  let recent = undefined as unknown;
  for (let index = 0; index < 3; index++) recent = event(recent as any, 'POST /api/nodes/delete', 200, now + 3_600_000 + index);
  const third = evaluateAuditAlerts(recent, policy, first.suppression, now + 3_600_000 + 3);
  assert.equal(third.alerts.length, 1);
});

test('audit alert policies reject unbounded, unknown and coerced values', () => {
  const defaults = auditAlertPolicyDefaults();
  for (const input of [null, [], { ...defaults, unknown: true }, { ...defaults, enabled: 'true' },
    { ...defaults, windowMs: 0 }, { ...defaults, windowMs: 8 * 86_400_000 },
    { ...defaults, failureThreshold: 201 }, { ...defaults, suppressMs: 8 * 86_400_000 }]) {
    assert.throws(() => validateAuditAlertPolicy(input), /审计告警策略无效/);
  }
});

test('normalization ignores forged audit payload, stale, future and unknown actions', () => {
  const log = { version: 1, sequence: 9, entries: [
    { id: 1, at: new Date(now).toISOString(), action: 'POST /api/settings', status: 500, outcome: 'success', user: 'PRIVATE' },
    { id: 2, at: new Date(now + 1000).toISOString(), action: 'POST /api/settings', status: 500 },
    { id: 3, at: new Date(now).toISOString(), action: 'PRIVATE_ACTION', status: 500 },
    { id: 4, at: new Date(now - 2 * 86_400_000).toISOString(), action: 'POST /api/settings', status: 500 },
  ] };
  const report = evaluateAuditAlerts(log, { ...auditAlertPolicyDefaults(), enabled: true, failureThreshold: 2 }, undefined, now);
  assert.deepEqual(report.alerts, []);
  assert.doesNotMatch(JSON.stringify(report), /PRIVATE/);
});
