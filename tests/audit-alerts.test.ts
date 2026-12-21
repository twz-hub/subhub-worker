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
    { ...defaults, failureThreshold: 201 }, { ...defaults, suppressMs: 8 * 86_400_000 },
    { ...defaults, trendWindowMs: 30_000 }, { ...defaults, trendWindowMs: 4 * 86_400_000 },
    { ...defaults, trendThresholdPercentagePoints: 101 }, { ...defaults, trendMinimumEntries: 1 },
    { ...defaults, trendMinimumEntries: 101 }]) {
    assert.throws(() => validateAuditAlertPolicy(input), /审计告警策略无效/);
  }
  assert.equal(validateAuditAlertPolicy({ ...defaults, trendMinimumEntries: 100 }).trendMinimumEntries, 100);
  const legacy = { version: 1, enabled: false, windowMs: 3_600_000, failureThreshold: 5,
    destructiveThreshold: 3, suppressMs: 3_600_000 };
  assert.deepEqual(validateAuditAlertPolicy(legacy), { ...legacy, trendWindowMs: 0,
    trendThresholdPercentagePoints: defaults.trendThresholdPercentagePoints, trendMinimumEntries: defaults.trendMinimumEntries,
    actionRules: [] });
});

test('action-specific alert rules validate fixed audit dimensions and stay bounded', () => {
  const defaults = auditAlertPolicyDefaults();
  const validRule = { id: 'restore-failures', action: 'POST /api/restore', outcome: 'failed', threshold: 1,
    windowMs: 60_000, severity: 'alert' };
  const policy = validateAuditAlertPolicy({ ...defaults, actionRules: [validRule] });
  assert.deepEqual(policy.actionRules, [validRule]);
  for (const actionRules of [
    [validRule, validRule],
    [{ ...validRule, id: 'bad id' }],
    [{ ...validRule, action: 'POST /api/private' }],
    [{ ...validRule, outcome: 'success' }],
    [{ ...validRule, threshold: 0 }],
    [{ ...validRule, windowMs: 30_000 }],
    [{ ...validRule, severity: 'critical' }],
    [{ ...validRule, extra: true }],
    Array.from({ length: 9 }, (_, index) => ({ ...validRule, id: `rule-${index}` })),
  ]) assert.throws(() => validateAuditAlertPolicy({ ...defaults, actionRules }), /审计告警策略无效/);
  assert.deepEqual(validateAuditAlertPolicy({ ...defaults, actionRules: [
    { ...validRule, id: 'z-rule' }, { ...validRule, id: 'a-rule' },
  ] }).actionRules.map(rule => rule.id), ['a-rule', 'z-rule']);
});

test('action alert rules count only their configured failures and suppress independently', () => {
  let log = undefined as unknown;
  log = event(log as any, 'POST /api/settings', 500, now - 20_000);
  log = event(log as any, 'POST /api/settings', 500, now - 10_000);
  log = event(log as any, 'POST /api/nodes/delete', 403, now - 9_000);
  log = event(log as any, 'POST /api/nodes/delete', 403, now - 8_000);
  log = event(log as any, 'POST /api/settings', 200, now - 1_000);
  const policy = { ...auditAlertPolicyDefaults(), enabled: true, suppressMs: 60_000,
    actionRules: [
      { id: 'settings-errors', action: 'POST /api/settings', outcome: 'failed' as const,
        threshold: 2, windowMs: 120_000, severity: 'alert' as const },
      { id: 'delete-rejections', action: 'POST /api/nodes/delete', outcome: 'rejected' as const,
        threshold: 2, windowMs: 120_000, severity: 'notice' as const },
    ] };
  const first = evaluateAuditAlerts(log, policy, undefined, now);
  assert.deepEqual(first.alerts, [
    { code: 'ACTION_FAILURE_THRESHOLD', severity: 'notice', ruleId: 'delete-rejections',
      action: 'POST /api/nodes/delete', outcome: 'rejected', count: 2, threshold: 2, windowMs: 120_000 },
    { code: 'ACTION_FAILURE_THRESHOLD', severity: 'alert', ruleId: 'settings-errors',
      action: 'POST /api/settings', outcome: 'failed', count: 2, threshold: 2, windowMs: 120_000 },
  ]);
  assert.deepEqual(first.suppression.actionRules, { 'delete-rejections': now + 60_000, 'settings-errors': now + 60_000 });
  const muted = evaluateAuditAlerts(log, policy, first.suppression, now + 1_000);
  assert.equal(muted.alerts.some(alert => alert.code === 'ACTION_FAILURE_THRESHOLD'), false);

  const oneRuleMuted = evaluateAuditAlerts(log, policy, { version: 1, suppressedUntil: {},
    actionRules: { 'delete-rejections': now + 20_000, retired: now + 20_000 } }, now);
  assert.deepEqual(oneRuleMuted.alerts, [first.alerts[1]]);
  assert.deepEqual(oneRuleMuted.suppression.actionRules, { 'delete-rejections': now + 20_000, 'settings-errors': now + 60_000 });
  assert.doesNotMatch(JSON.stringify(first), /PRIVATE|password_sha/);
});

test('prototype-shaped action rule IDs retain their suppression deadline', () => {
  const log = event(undefined as any, 'POST /api/restore', 500, now);
  const policy = { ...auditAlertPolicyDefaults(), enabled: true, suppressMs: 60_000,
    actionRules: [{ id: '__proto__', action: 'POST /api/restore', outcome: 'failed' as const,
      threshold: 1, windowMs: 60_000, severity: 'alert' as const }] };
  const first = evaluateAuditAlerts(log, policy, undefined, now);
  assert.equal(first.alerts.length, 1);
  assert.equal(Object.hasOwn(first.suppression.actionRules, '__proto__'), true);
  assert.equal(first.suppression.actionRules['__proto__'], now + 60_000);
  const second = evaluateAuditAlerts(log, policy, first.suppression, now + 1_000);
  assert.deepEqual(second.alerts, []);
});

test('failed-rate trend warning compares adjacent complete windows and suppresses duplicate reports', () => {
  let log = undefined as unknown;
  for (let index = 0; index < 4; index++) log = event(log as any, 'POST /api/settings', 200, now - 100 * 60_000 + index * 1000);
  for (let index = 0; index < 3; index++) log = event(log as any, 'POST /api/settings', 500, now - 50 * 60_000 + index * 1000);
  log = event(log as any, 'POST /api/restore', 200, now - 49 * 60_000);
  const policy = { ...auditAlertPolicyDefaults(), enabled: true, trendWindowMs: 60 * 60_000,
    trendThresholdPercentagePoints: 50, trendMinimumEntries: 2 };
  const report = evaluateAuditAlerts(log, policy, undefined, now);
  const alert = report.alerts.find(candidate => candidate.code === 'FAILED_RATE_SPIKE');
  assert.deepEqual(alert, { code: 'FAILED_RATE_SPIKE', severity: 'alert', windowMs: 60 * 60_000,
    previousEntries: 4, currentEntries: 4, previousFailed: 0, currentFailed: 3,
    previousRatePercentage: 0, currentRatePercentage: 75, increasePercentagePoints: 75, thresholdPercentagePoints: 50 });
  assert.deepEqual(report.trendAssessment, { state: 'alert', windowMs: 60 * 60_000,
    previousEntries: 4, currentEntries: 4, previousFailed: 0, currentFailed: 3,
    previousRatePercentage: 0, currentRatePercentage: 75, increasePercentagePoints: 75,
    thresholdPercentagePoints: 50, minimumEntries: 2 });
  const suppressed = evaluateAuditAlerts(log, policy, report.suppression, now + 1000);
  assert.equal(suppressed.alerts.some(candidate => candidate.code === 'FAILED_RATE_SPIKE'), false);
  assert.equal(suppressed.trendAssessment?.state, 'suppressed');
  assert.doesNotMatch(JSON.stringify(report), /settings|restore|PRIVATE/);
});

test('trend alerts fail closed on sequence gaps and explain insufficient samples', () => {
  let complete = undefined as unknown;
  for (let index = 0; index < 3; index++) complete = event(complete as any, 'POST /api/settings', 200,
    now - 100 * 60_000 + index * 1000);
  for (let index = 0; index < 3; index++) complete = event(complete as any, 'POST /api/settings', 500,
    now - 50 * 60_000 + index * 1000);
  const gapLog = { ...(complete as any), entries: (complete as any).entries.filter((entry: { id: number }) => entry.id !== 4) };
  const policy = { ...auditAlertPolicyDefaults(), enabled: true, trendWindowMs: 60 * 60_000,
    trendThresholdPercentagePoints: 10, trendMinimumEntries: 2 };
  const incomplete = evaluateAuditAlerts(gapLog, policy, undefined, now);
  assert.equal(incomplete.trendAssessment?.state, 'incomplete');
  assert.equal(incomplete.alerts.some(candidate => candidate.code === 'FAILED_RATE_SPIKE'), false);
  const insufficient = evaluateAuditAlerts(complete, { ...policy, trendMinimumEntries: 4 }, undefined, now);
  assert.equal(insufficient.trendAssessment?.state, 'insufficient');
  assert.equal(insufficient.alerts.some(candidate => candidate.code === 'FAILED_RATE_SPIKE'), false);
});

test('trend completeness distinguishes a complete full-capacity log from unknown tail entries', () => {
  let fullLog = undefined as unknown;
  for (let index = 0; index < 200; index++) {
    fullLog = event(fullLog as any, 'POST /api/settings', index % 2 === 0 ? 500 : 200, now - 90 * 60_000 + index);
  }
  const policy = { ...auditAlertPolicyDefaults(), enabled: true, trendWindowMs: 60 * 60_000,
    trendThresholdPercentagePoints: 10, trendMinimumEntries: 2 };
  const complete = evaluateAuditAlerts(fullLog, policy, undefined, now);
  assert.equal(complete.trendAssessment?.state, 'insufficient');

  let earlierLog = undefined as unknown;
  for (let index = 0; index < 3; index++) {
    earlierLog = event(earlierLog as any, 'POST /api/settings', 200, now - 150 * 60_000 + index);
  }
  const unknownTail = { ...(earlierLog as any), sequence: 4 };
  const incomplete = evaluateAuditAlerts(unknownTail, policy, undefined, now);
  assert.equal(incomplete.trendAssessment?.state, 'incomplete');
  assert.equal(incomplete.alerts.some(candidate => candidate.code === 'FAILED_RATE_SPIKE'), false);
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
