import assert from 'node:assert/strict';
import test from 'node:test';
import { planAlertDedup } from '../src/alert-dedup.ts';
import { ALERT_CHANNEL_CODES } from '../src/alert-channels-v2.ts';

const now = Date.parse('2026-12-14T12:00:00.000Z');
const code = ALERT_CHANNEL_CODES[0];
const policy = { dedupeSeconds: 30, cooldownSeconds: 120, escalationThreshold: 3, escalationWindowSeconds: 300 };
const event = (sourceId: string, secondsAgo: number, patch: Record<string, unknown> = {}) => ({
  sourceId, code, occurredAt: now - secondsAgo * 1000, severity: 'alert', ...patch,
});

test('merges same-source repeats, suppresses during cooldown, then escalates after the threshold', () => {
  const report = planAlertDedup({ version: 1, nowMs: now, policy, events: [
    event('source-a', 240), event('source-a', 220), event('source-a', 180), event('source-a', 110),
  ] });
  assert.deepEqual(report.byCode, [{ code, sourceGroups: 1, events: 4, deduplicated: 1, suppressed: 1,
    notifications: 1, escalations: 1, highestSeverity: 'critical' }]);
  assert.deepEqual(report.totals, { sourceGroups: 1, events: 4, deduplicated: 1, suppressed: 1,
    notifications: 1, escalations: 1 });
  assert.equal(report.events, 4);
  assert.equal(report.dryRun, true);
  assert.deepEqual(report.decisions, [
    { index: 0, action: 'notify', mergedIntoIndex: null, cooldownRemainingMs: 0, windowEvents: 1, severity: 'alert' },
    { index: 1, action: 'deduplicated', mergedIntoIndex: 0, cooldownRemainingMs: 100000, windowEvents: 2, severity: null },
    { index: 2, action: 'suppressed', mergedIntoIndex: null, cooldownRemainingMs: 60000, windowEvents: 3, severity: null },
    { index: 3, action: 'escalate', mergedIntoIndex: null, cooldownRemainingMs: 0, windowEvents: 4, severity: 'critical' },
  ]);
});

test('isolates source, code and fingerprint streams and redacts decisions', () => {
  const report = planAlertDedup({ version: 1, nowMs: now, policy, events: [
    event('source-a', 60, { fingerprint: 'a'.repeat(64) }),
    event('source-a', 50, { fingerprint: 'b'.repeat(64) }),
    event('source-b', 40, { fingerprint: 'a'.repeat(64) }),
    event('source-a', 30, { code: ALERT_CHANNEL_CODES[1], fingerprint: 'a'.repeat(64) }),
  ] });
  assert.equal(report.totals.sourceGroups, 4);
  assert.equal(report.totals.notifications, 4);
  assert.equal(report.groups.length, 4);
  assert.ok(report.groups.every(group => group.eventCount === 1 && group.highestNotificationSeverity === 'alert'));
  assert.doesNotMatch(JSON.stringify(report), /source-a|source-b|a{64}|b{64}/);
});

test('dedup preview emits actionable privacy-safe event bundles with input-index mappings', () => {
  const report = planAlertDedup({ version: 1, nowMs: now, policy, events: [
    event('private-origin', 60, { severity: 'notice' }),
    event('private-origin', 50, { severity: 'critical' }),
    event('private-origin', 19, { severity: 'alert' }),
    event('other-origin', 10, { fingerprint: 'c'.repeat(64) }),
  ] });
  assert.deepEqual(report.groups, [
    { code, firstIndex: 0, lastIndex: 1, eventIndices: [0, 1], firstOccurredAt: now - 60_000,
      lastOccurredAt: now - 50_000, eventCount: 2, deduplicatedEvents: 1, suppressedEvents: 0, escalations: 1,
      highestInputSeverity: 'critical', highestNotificationSeverity: 'critical' },
    { code, firstIndex: 2, lastIndex: 2, eventIndices: [2], firstOccurredAt: now - 19_000,
      lastOccurredAt: now - 19_000, eventCount: 1, deduplicatedEvents: 0, suppressedEvents: 1, escalations: 0,
      highestInputSeverity: 'alert', highestNotificationSeverity: null },
    { code, firstIndex: 3, lastIndex: 3, eventIndices: [3], firstOccurredAt: now - 10_000,
      lastOccurredAt: now - 10_000, eventCount: 1, deduplicatedEvents: 0, suppressedEvents: 0, escalations: 0,
      highestInputSeverity: 'alert', highestNotificationSeverity: 'alert' },
  ]);
  assert.doesNotMatch(JSON.stringify(report.groups), /private-origin|other-origin|c{64}/);
});

test('a more severe repeat bypasses cooldown and upgrades the merged notification', () => {
  const report = planAlertDedup({ version: 1, nowMs: now, policy, events: [
    event('source-a', 20, { severity: 'notice' }), event('source-a', 10, { severity: 'critical' }),
  ] });
  assert.deepEqual(report.decisions.map(decision => [decision.action, decision.mergedIntoIndex, decision.severity]), [
    ['notify', null, 'notice'], ['escalate', 0, 'critical'],
  ]);
  assert.deepEqual(report.totals, { sourceGroups: 1, events: 2, deduplicated: 0, suppressed: 0, notifications: 1, escalations: 1 });
  assert.deepEqual(report.byCode, [{ code, sourceGroups: 1, events: 2, deduplicated: 0, suppressed: 0,
    notifications: 1, escalations: 1, highestSeverity: 'critical' }]);
  assert.equal(report.groups[0].deduplicatedEvents, 1);
  assert.equal(report.groups[0].highestNotificationSeverity, 'critical');
});

test('sorts event time deterministically and uses explicit escalation window boundaries', () => {
  const events = [event('source-a', 0), event('source-a', 300), event('source-a', 600)];
  const forward = planAlertDedup({ version: 1, nowMs: now, policy: { ...policy, dedupeSeconds: 0,
    cooldownSeconds: 0, escalationWindowSeconds: 300 }, events });
  const reverse = planAlertDedup({ version: 1, nowMs: now, policy: { ...policy, dedupeSeconds: 0,
    cooldownSeconds: 0, escalationWindowSeconds: 300 }, events: [...events].reverse() });
  assert.deepEqual(reverse.totals, forward.totals);
  assert.deepEqual(reverse.byCode, forward.byCode);
  assert.deepEqual(forward.decisions.map(row => row.windowEvents), [2, 2, 1]);
  assert.deepEqual(reverse.decisions.map(row => row.windowEvents), [1, 2, 2]);
  assert.equal(forward.totals.escalations, 0);
  assert.equal(forward.totals.notifications, 3);
});

test('returns input indices for chained merges, including ties, and observes exact cooldown expiry', () => {
  const report = planAlertDedup({ version: 1, nowMs: now, policy, events: [
    event('source-a', 0), event('source-a', 90), event('source-a', 120), event('source-a', 60),
    event('source-a', 120), event('source-b', 0, { fingerprint: 'B'.repeat(64) }),
    event('source-b', 0, { fingerprint: 'b'.repeat(64) }),
  ] });
  assert.deepEqual(report.decisions.map(row => row.mergedIntoIndex), [null, 2, null, 2, 2, null, 5]);
  assert.equal(report.decisions[0].action, 'escalate');
  assert.equal(report.decisions[0].cooldownRemainingMs, 0);
  assert.equal(report.decisions[0].windowEvents, 5);
});

test('expires earlier severity with its event and escalates only from the current window', () => {
  const report = planAlertDedup({ version: 1, nowMs: now, policy: { ...policy, escalationThreshold: 2 }, events: [
    event('source-a', 420, { severity: 'critical' }), event('source-a', 120, { severity: 'notice' }),
    event('source-a', 0, { severity: 'notice' }), event('source-b', 300.001, { severity: 'critical' }),
    event('source-b', 0, { severity: 'notice' }),
  ] });
  assert.deepEqual(report.decisions.map(row => row.severity), ['critical', 'critical', 'alert', 'critical', 'notice']);
  assert.deepEqual(report.decisions.map(row => row.windowEvents), [1, 2, 2, 1, 1]);
  assert.equal(report.byCode[0].highestSeverity, 'critical');
});

test('validates exact bounded input and rejects future, stale, malformed or unknown events', () => {
  assert.deepEqual(planAlertDedup({ version: 1, nowMs: now, policy, events: [] }).totals,
    { sourceGroups: 0, events: 0, deduplicated: 0, suppressed: 0, notifications: 0, escalations: 0 });
  for (const input of [null, {}, { version: 1, nowMs: now, policy, events: Array(201).fill(event('source-a', 1)) },
    { version: 1, nowMs: now, policy: { ...policy, escalationThreshold: 1 }, events: [] },
    { version: 1, nowMs: now, policy: { ...policy, extra: 1 }, events: [] },
    Object.assign(Object.create({ nowMs: now, events: [] }), { version: 1, 'events,nowMs': 0, policy }),
    { version: 1, nowMs: now, policy, events: [event('source-a', 604800.001)] },
    { version: 1, nowMs: now, policy, events: [{ ...event('source-a', 1), code: 'PRIVATE' }] },
    { version: 1, nowMs: now, policy, events: [event('source-a', -1)] },
    { version: 1, nowMs: now, policy, events: [event('source-a', 1, { occurredAt: now + 1 })] },
    { version: 1, nowMs: now, policy, events: [event('source-a', 1, { sourceId: 'PRIVATE SOURCE' })] },
    { version: 1, nowMs: now, policy, events: [event('source-a', 1, { severity: 'urgent' })] },
    { version: 1, nowMs: now, policy, events: [event('source-a', 1, { fingerprint: 'secret' })] }]) {
    assert.throws(() => planAlertDedup(input));
  }
});
