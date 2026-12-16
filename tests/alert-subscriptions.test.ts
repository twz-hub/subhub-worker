import assert from 'node:assert/strict';
import test from 'node:test';
import { ALERT_CHANNEL_CODES } from '../src/alert-channels-v2.ts';
import { ALERT_SUBSCRIPTION_LIMITS, matchAlertSubscriptions, readAlertSubscriptions, updateAlertSubscriptions } from '../src/alert-subscriptions.ts';

const now = Date.parse('2026-12-17T12:00:00.000Z');
const lowCode = ALERT_CHANNEL_CODES.find(code => code === 'HEALTH_SUCCESS_RATE_LOW')!;
const highCode = ALERT_CHANNEL_CODES.find(code => code === 'BACKUP_LAST_ATTEMPT_FAILED')!;
const create = (overrides: Record<string, unknown> = {}) => ({ action: 'create', expectedStateRevision: 0,
  id: 'operations', name: 'Operations alerts', enabled: true, codes: [lowCode, highCode], minimumSeverity: 'alert', ...overrides });

test('alert subscriptions start empty and create/update/delete with optimistic revisions', () => {
  assert.deepEqual(readAlertSubscriptions(null, now), {
    state: { version: 1, revision: 0, subscriptions: [] }, degraded: false,
  });
  const created = updateAlertSubscriptions(undefined, create(), now)!;
  assert.equal(created.state.revision, 1);
  assert.equal(created.result.subscription.revision, 1);
  const updated = updateAlertSubscriptions(created.state, { action: 'update', expectedStateRevision: 1,
    expectedRevision: 1, id: 'operations', minimumSeverity: 'critical' }, now + 1)!;
  assert.equal(updated.state.revision, 2);
  assert.equal(updated.result.subscription.minimumSeverity, 'critical');
  const deleted = updateAlertSubscriptions(updated.state, { action: 'delete', expectedStateRevision: 2,
    expectedRevision: 2, id: 'operations' }, now + 2)!;
  assert.equal(deleted.state.revision, 3);
  assert.deepEqual(deleted.state.subscriptions, []);
  assert.throws(() => updateAlertSubscriptions(created.state, { action: 'update', expectedStateRevision: 0,
    expectedRevision: 1, id: 'operations', name: 'Stale' }, now + 3), /状态版本冲突/);
  assert.throws(() => updateAlertSubscriptions(created.state, { action: 'update', expectedStateRevision: 1,
    expectedRevision: 2, id: 'operations', name: 'Stale' }, now + 3), /版本冲突/);
});

test('matching applies enabled, code and minimum-severity filters deterministically', () => {
  const first = updateAlertSubscriptions(null, create(), now)!;
  const second = updateAlertSubscriptions(first.state, { action: 'create', expectedStateRevision: 1,
    id: 'critical-only', name: 'Critical only', enabled: true, codes: [lowCode], minimumSeverity: 'critical' }, now + 1)!;
  const third = updateAlertSubscriptions(second.state, { action: 'create', expectedStateRevision: 2,
    id: 'disabled', name: 'Disabled', enabled: false, codes: [highCode], minimumSeverity: 'notice' }, now + 2)!;
  const report = matchAlertSubscriptions(third.state, [
    { code: lowCode, severity: 'notice' },
    { code: highCode, severity: 'alert' },
    { code: lowCode, severity: 'critical' },
  ], now + 3);
  assert.equal(report.degraded, false);
  assert.equal(report.matched, 3);
  assert.deepEqual(report.routes, [
    { subscriptionId: 'critical-only', eventIndex: 2, code: lowCode, severity: 'critical' },
    { subscriptionId: 'operations', eventIndex: 1, code: highCode, severity: 'alert' },
    { subscriptionId: 'operations', eventIndex: 2, code: lowCode, severity: 'critical' },
  ]);
  assert.doesNotMatch(JSON.stringify(report), /endpoint|email|webhook|secret|fingerprint/);
});

test('returned states and command results are detached from stored input', () => {
  const created = updateAlertSubscriptions(null, create(), now)!;
  const response = created.result.subscription;
  response.codes.length = 0;
  assert.deepEqual(created.state.subscriptions[0].codes, [highCode, lowCode]);
  const original = structuredClone(created.state);
  const read = readAlertSubscriptions(original, now);
  read.state.subscriptions[0].codes.length = 0;
  assert.deepEqual(original.subscriptions[0].codes, [highCode, lowCode]);
});

test('malformed persisted state fails closed and cannot be overwritten', () => {
  const valid = updateAlertSubscriptions(null, create(), now)!.state;
  const corrupt = { ...valid, subscriptions: [{ ...valid.subscriptions[0], codes: ['PRIVATE_CODE'] }] };
  assert.equal(readAlertSubscriptions(corrupt, now).degraded, true);
  assert.deepEqual(matchAlertSubscriptions(corrupt, [{ code: lowCode, severity: 'critical' }], now).routes, []);
  assert.equal(matchAlertSubscriptions(corrupt, [{ code: lowCode, severity: 'critical' }], now).degraded, true);
  assert.throws(() => updateAlertSubscriptions(corrupt, create({ expectedStateRevision: 1, id: 'another' }), now), /存储损坏/);
  assert.equal(readAlertSubscriptions({ version: 1, revision: 1, subscriptions: [valid.subscriptions[0], valid.subscriptions[0]] }, now).degraded, true);
});

test('commands reject unknown properties, duplicate codes, invalid severities and no-op writes', () => {
  assert.throws(() => updateAlertSubscriptions(null, create({ webhook: 'https://private.example/' }), now), /参数无效/);
  assert.throws(() => updateAlertSubscriptions(null, create({ codes: [lowCode, lowCode] }), now), /参数无效/);
  assert.throws(() => updateAlertSubscriptions(null, create({ minimumSeverity: 'debug' }), now), /参数无效/);
  const created = updateAlertSubscriptions(null, create(), now)!;
  assert.throws(() => updateAlertSubscriptions(created.state, { action: 'update', expectedStateRevision: 1,
    expectedRevision: 1, id: 'operations', enabled: true }, now + 1), /没有任何变更/);
  assert.throws(() => updateAlertSubscriptions(created.state, { action: 'delete', expectedStateRevision: 1,
    expectedRevision: 2, id: 'operations' }, now + 1), /版本冲突/);
  assert.equal(updateAlertSubscriptions(created.state, { action: 'delete', expectedStateRevision: 1,
    expectedRevision: 1, id: 'missing' }, now + 1), null);
});

test('subscription and event bounds reject excessive input', () => {
  let state: unknown = null;
  for (let index = 0; index < ALERT_SUBSCRIPTION_LIMITS.subscriptions; index++) {
    state = updateAlertSubscriptions(state, { action: 'create', expectedStateRevision: index,
      id: `sub-${index}`, name: `Subscription ${index}`, enabled: true, codes: [lowCode], minimumSeverity: 'notice' }, now + index)?.state;
  }
  assert.throws(() => updateAlertSubscriptions(state, { action: 'create', expectedStateRevision: ALERT_SUBSCRIPTION_LIMITS.subscriptions,
    id: 'over-limit', name: 'Over limit', enabled: true, codes: [lowCode], minimumSeverity: 'notice' }, now + 40), /数量已达上限/);
  assert.throws(() => matchAlertSubscriptions(state, Array(ALERT_SUBSCRIPTION_LIMITS.events + 1).fill({ code: lowCode, severity: 'alert' }), now + 50), /事件数量无效/);
  assert.throws(() => matchAlertSubscriptions(state, [{ code: lowCode, severity: 'alert', fingerprint: 'private' }], now + 50), /事件无效/);
});
