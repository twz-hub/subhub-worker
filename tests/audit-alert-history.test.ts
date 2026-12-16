import assert from 'node:assert/strict';
import test from 'node:test';
import { appendAuditAlertHistory, AUDIT_ALERT_HISTORY_LIMITS, queryAuditAlertHistory, readAuditAlertHistory } from '../src/audit-alert-history';

const now = Date.parse('2026-12-17T12:00:00.000Z');
const repeated = { code: 'REPEATED_ADMIN_FAILURES', severity: 'alert', count: 5, threshold: 5, windowMs: 3_600_000 };
const actionRule = { code: 'ACTION_FAILURE_THRESHOLD', severity: 'notice', ruleId: 'restore-errors',
  action: 'POST /api/restore', outcome: 'failed', count: 3, threshold: 2, windowMs: 120_000 };

test('alert history starts empty and appends only fixed alert projections with monotonic ids', () => {
  const empty = readAuditAlertHistory(null, now);
  assert.deepEqual(empty, { state: { version: 1, sequence: 0, entries: [] }, degraded: false, partial: false });
  const first = appendAuditAlertHistory(empty.state, [repeated, actionRule], now);
  assert.equal(first.appended, true);
  assert.equal(first.state.sequence, 2);
  assert.deepEqual(first.state.entries, [
    { id: 1, at: now, alert: repeated },
    { id: 2, at: now, alert: actionRule },
  ]);
  const second = appendAuditAlertHistory(first.state, [repeated], now + 1);
  assert.equal(second.state.sequence, 3);
  assert.deepEqual(second.state.entries.map(entry => entry.id), [1, 2, 3]);
  assert.deepEqual(appendAuditAlertHistory(second.state, [], now + 2).state, second.state);
  assert.doesNotMatch(JSON.stringify(second), /private|password|cookie/i);
});

test('alert history rejects unknown, expanded and inconsistent alert payloads atomically', () => {
  const history = appendAuditAlertHistory(null, [repeated], now);
  for (const invalid of [
    { ...repeated, user: 'private-user' },
    { ...repeated, count: 4 },
    { ...repeated, severity: 'critical' },
    { code: 'UNKNOWN_ALERT', severity: 'alert', count: 1, threshold: 1, windowMs: 60_000 },
    { ...actionRule, action: 'POST /api/private' },
    { ...actionRule, outcome: 'success' },
  ]) {
    const result = appendAuditAlertHistory(history.state, [repeated, invalid], now + 1);
    assert.equal(result.appended, false);
    assert.deepEqual(result.state, history.state);
  }
});

test('failed-rate spike history validates sample math and preserves only its public evidence', () => {
  const spike = { code: 'FAILED_RATE_SPIKE', severity: 'alert', windowMs: 60 * 60_000,
    previousEntries: 10, currentEntries: 10, previousFailed: 1, currentFailed: 6,
    previousRatePercentage: 10, currentRatePercentage: 60, increasePercentagePoints: 50,
    thresholdPercentagePoints: 20 };
  const history = appendAuditAlertHistory(null, [spike], now);
  assert.equal(history.appended, true);
  assert.deepEqual(history.state.entries[0].alert, spike);
  const invalid = appendAuditAlertHistory(history.state, [{ ...spike, currentRatePercentage: 59 }], now + 1);
  assert.equal(invalid.appended, false);
  assert.equal(invalid.state.sequence, 1);
});

test('history is bounded, trims oldest events, and never wraps its sequence', () => {
  let state = null as unknown;
  for (let index = 0; index < AUDIT_ALERT_HISTORY_LIMITS.entries + 2; index++) {
    const result = appendAuditAlertHistory(state, [repeated], now + index);
    assert.equal(result.appended, true);
    state = result.state;
  }
  const bounded = readAuditAlertHistory(state, now + AUDIT_ALERT_HISTORY_LIMITS.entries + 2);
  assert.equal(bounded.state.sequence, AUDIT_ALERT_HISTORY_LIMITS.entries + 2);
  assert.equal(bounded.state.entries.length, AUDIT_ALERT_HISTORY_LIMITS.entries);
  assert.equal(bounded.state.entries[0].id, 3);
  assert.equal(bounded.partial, true);

  const exhausted = appendAuditAlertHistory({ version: 1, sequence: Number.MAX_SAFE_INTEGER, entries: [] },
    [repeated], now);
  assert.equal(exhausted.appended, false);
  assert.equal(exhausted.state.sequence, Number.MAX_SAFE_INTEGER);
});

test('history query filters by alert type and time, pages newest first, and binds an exclusive id cursor', () => {
  let state = null as unknown;
  const events = [repeated, actionRule, repeated, actionRule, repeated];
  for (let index = 0; index < events.length; index++) {
    state = appendAuditAlertHistory(state, [events[index]], now + index * 1000).state;
  }
  const first = queryAuditAlertHistory(state, { beforeId: null, code: 'ACTION_FAILURE_THRESHOLD',
    fromAt: now + 1000, throughAt: now + 4000, limit: 1 }, now + 5000);
  assert.deepEqual(first.entries.map(entry => entry.id), [4]);
  assert.equal(first.total, 2);
  assert.equal(first.nextBefore, 4);
  const next = queryAuditAlertHistory(state, { beforeId: first.nextBefore, code: 'ACTION_FAILURE_THRESHOLD',
    fromAt: now + 1000, throughAt: now + 4000, limit: 1 }, now + 5000);
  assert.deepEqual(next.entries.map(entry => entry.id), [2]);
  assert.equal(next.nextBefore, null);
  assert.throws(() => queryAuditAlertHistory(state, { beforeId: 0, code: null, fromAt: null,
    throughAt: null, limit: 1 }, now + 5000), /查询无效/);
});

test('history rejects corrupt state and expires old events without resetting stable ids', () => {
  const valid = appendAuditAlertHistory(null, [repeated], now).state;
  const corrupt = readAuditAlertHistory({ ...valid, extra: true }, now);
  assert.equal(corrupt.degraded, true);
  assert.deepEqual(corrupt.state.entries, []);
  const tampered = readAuditAlertHistory({ version: 1, sequence: 2, entries: [
    { ...valid.entries[0], id: 3 },
  ] }, now);
  assert.equal(tampered.degraded, true);
  const expired = readAuditAlertHistory(valid, now + AUDIT_ALERT_HISTORY_LIMITS.maxAgeMs + 1);
  assert.equal(expired.degraded, false);
  assert.equal(expired.partial, true);
  assert.equal(expired.state.sequence, 1);
  assert.deepEqual(expired.state.entries, []);
  const resumed = appendAuditAlertHistory(expired.state, [repeated], now + AUDIT_ALERT_HISTORY_LIMITS.maxAgeMs + 2);
  assert.equal(resumed.state.entries[0].id, 2);
});
