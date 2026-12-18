import assert from 'node:assert/strict';
import test from 'node:test';
import { ALERT_CHANNEL_CODES, ALERT_CHANNEL_LIMITS, normalizeAlertChannelState, readAlertChannelState, readConfiguredAlertChannelPolicy,
  routeAlertChannels, validateAlertChannelPolicy } from '../src/alert-channels-v2';

const code = ALERT_CHANNEL_CODES[0];
const webhook = { id: 'ops', kind: 'webhook', enabled: true, priority: 10, codes: [code], dedupeSeconds: 60, suppressSeconds: 300,
  endpoint: 'https://hooks.example.invalid/path?token=PRIVATE' };

test('alert channel policy is disabled by default and validates bounded targets', () => {
  assert.deepEqual(validateAlertChannelPolicy(), { version: 1, enabled: false, channels: [] });
  assert.throws(() => validateAlertChannelPolicy({ version: 1, enabled: true, channels: [{ ...webhook, endpoint: 'http://insecure.invalid' }] }), /告警渠道|Webhook/);
  assert.throws(() => validateAlertChannelPolicy({ version: 1, enabled: true, channels: [{ ...webhook, endpoint: 'https://user:pass@example.invalid' }] }), /Webhook/);
  assert.throws(() => validateAlertChannelPolicy({ version: 1, enabled: true, channels: [{ ...webhook, id: 'Ops' }] }), /配置无效/);
});

test('routing is deterministic, priority ordered and does not send network requests', () => {
  const policy = { version: 1, enabled: true, channels: [webhook,
    { ...webhook, id: 'log', kind: 'log', priority: 20, endpoint: null, dedupeSeconds: 0, suppressSeconds: 0 }] };
  const report = routeAlertChannels(policy, [{ code, fingerprint: 'a'.repeat(64) }], undefined, 1_000);
  assert.deepEqual(report.routes.map(route => [route.channelId, route.action]), [['log', 'send'], ['ops', 'send']]);
  assert.equal(report.notifications, 2);
  assert.doesNotMatch(JSON.stringify(report), /PRIVATE|a{64}|hooks\.example/);
});

test('deduplication and suppression state survive repeated evaluations without leaking keys', () => {
  const policy = { version: 1, enabled: true, channels: [webhook] };
  const first = routeAlertChannels(policy, [{ code, fingerprint: 'b'.repeat(64) }], undefined, 10_000);
  assert.equal(first.routes[0].action, 'send');
  const second = routeAlertChannels(policy, [{ code, fingerprint: 'b'.repeat(64) }], first.state, 10_010);
  assert.equal(second.routes[0].action, 'deduplicated');
  assert.equal(second.state.entries[0].lastDeliveredAt, 10_000);
  const third = routeAlertChannels(policy, [{ code, fingerprint: 'b'.repeat(64) }], first.state, 70_000);
  assert.equal(third.routes[0].action, 'suppressed');
  assert.equal(third.state.entries[0].lastDeliveredAt, 10_000);
  assert.match(first.state.entries[0].key, /^[a-f0-9]{16}$/);
});

test('deduplication keys isolate channel, fixed code and event fingerprint', () => {
  const otherCode = ALERT_CHANNEL_CODES.find(candidate => candidate !== code)!;
  const policy = { version: 1, enabled: true, channels: [{ ...webhook, codes: [code, otherCode] }] };
  const original = routeAlertChannels(policy, [{ code, fingerprint: 'e'.repeat(64) }], undefined, 10_000);
  const changedChannel = routeAlertChannels({ ...policy, channels: [{ ...webhook, id: 'backup', codes: [code, otherCode] }] },
    [{ code, fingerprint: 'e'.repeat(64) }], original.state, 10_001);
  const changedCode = routeAlertChannels(policy, [{ code: otherCode, fingerprint: 'e'.repeat(64) }], original.state, 10_001);
  const changedFingerprint = routeAlertChannels(policy, [{ code, fingerprint: 'f'.repeat(64) }], original.state, 10_001);
  assert.deepEqual([changedChannel.routes[0].action, changedCode.routes[0].action, changedFingerprint.routes[0].action],
    ['send', 'send', 'send']);
});

test('disabled policies and read-only planning preserve prior routing state', () => {
  const activePolicy = { version: 1, enabled: true, channels: [webhook] };
  const event = { code, fingerprint: 'a'.repeat(64) };
  const active = routeAlertChannels(activePolicy, [event], undefined, 12_000);
  const disabled = routeAlertChannels({ ...activePolicy, enabled: false }, [event], active.state, 12_001);
  const preview = routeAlertChannels(activePolicy, [event], active.state, 12_001);
  assert.equal(disabled.enabled, false);
  assert.equal(disabled.notifications, 0);
  assert.deepEqual(disabled.state, active.state);
  assert.equal(preview.routes[0].action, 'deduplicated');
  assert.deepEqual(preview.state, active.state);
});

test('malformed state and events fail closed or normalize to empty bounded state', () => {
  assert.deepEqual(normalizeAlertChannelState({ version: 1, entries: [{ key: 'bad', lastDeliveredAt: 0, suppressedUntil: 0 }] }, 1), { version: 1, entries: [] });
  assert.deepEqual(normalizeAlertChannelState({ version: 1, entries: [{ key: 'a'.repeat(16), lastDeliveredAt: 0,
    suppressedUntil: ALERT_CHANNEL_LIMITS.maxWindowSeconds * 1000 + 1 }] }, ALERT_CHANNEL_LIMITS.maxWindowSeconds * 1000 + 2),
  { version: 1, entries: [] });
  assert.throws(() => routeAlertChannels({ version: 1, enabled: false, channels: [] }, [{ code: 'PRIVATE_CODE' }], undefined, 1), /告警事件无效/);
  assert.throws(() => routeAlertChannels({ version: 1, enabled: false, channels: [] }, [{ code, fingerprint: 'not-a-digest' }], undefined, 1), /告警事件无效/);
  assert.throws(() => routeAlertChannels({ version: 1, enabled: false, channels: [] }, [{ code, private: true } as any], undefined, 1), /告警事件无效/);
});

test('configured policy parsing defaults off and hides malformed secret content', () => {
  assert.deepEqual(readConfiguredAlertChannelPolicy(undefined), { version: 1, enabled: false, channels: [] });
  assert.deepEqual(readConfiguredAlertChannelPolicy(JSON.stringify({ version: 1, enabled: true, channels: [webhook] })),
    { version: 1, enabled: true, channels: [{ ...webhook, codes: [code] }] });
  for (const input of ['not-json-private-token', JSON.stringify({ version: 2, private: 'never expose' }), 'x'.repeat(32_769)]) {
    assert.throws(() => readConfiguredAlertChannelPolicy(input), error => {
      assert.match(String(error), /告警渠道策略配置无效/);
      assert.doesNotMatch(String(error), /private|token|not-json/);
      return true;
    });
  }
  const duplicated = { version: 1, enabled: true, channels: [webhook, { ...webhook, priority: 20 }] };
  const excessive = { version: 1, enabled: true, channels: Array.from({ length: ALERT_CHANNEL_LIMITS.channels + 1 }, (_, index) => ({
    ...webhook, id: `ops-${index}`,
  })) };
  assert.throws(() => readConfiguredAlertChannelPolicy(JSON.stringify(duplicated)), /告警渠道策略配置无效/);
  assert.throws(() => readConfiguredAlertChannelPolicy(JSON.stringify(excessive)), /告警渠道策略配置无效/);
});

test('durable state reader rejects corrupt, ambiguous, oversized and future entries without repair', () => {
  const initial = routeAlertChannels({ version: 1, enabled: true, channels: [webhook] },
    [{ code, fingerprint: 'c'.repeat(64) }], undefined, 10_000).state;
  const unordered = routeAlertChannels({ version: 1, enabled: true, channels: [webhook] },
    [{ code, fingerprint: 'c'.repeat(64) }, { code, fingerprint: 'd'.repeat(64) }], undefined, 10_000).state;
  assert.deepEqual(readAlertChannelState(undefined, 10_000), { state: { version: 1, entries: [] }, degraded: false });
  assert.deepEqual(readAlertChannelState(structuredClone(initial), 10_001), { state: initial, degraded: false });
  const corruptions = [null, { version: 2, entries: initial.entries }, { ...initial, extra: true },
    { ...initial, entries: [{ ...initial.entries[0], extra: 'secret' }] },
    { ...initial, entries: [{ ...initial.entries[0], lastDeliveredAt: 10_002 }] },
    { ...initial, entries: [{ ...initial.entries[0], suppressedUntil: initial.entries[0].lastDeliveredAt +
      ALERT_CHANNEL_LIMITS.maxWindowSeconds * 1000 + 1 }] },
    { ...initial, entries: [initial.entries[0], initial.entries[0]] },
    { ...unordered, entries: [...unordered.entries].reverse() },
    { version: 1, entries: Array(ALERT_CHANNEL_LIMITS.stateEntries + 1).fill(initial.entries[0]) }];
  for (const corrupt of corruptions) assert.equal(readAlertChannelState(corrupt, 10_001).degraded, true);
  assert.deepEqual(initial.entries.length, 1);
  assert.doesNotMatch(JSON.stringify(initial), /c{64}|PRIVATE|token/);
});

test('duplicate events share one route and stable window boundaries permit only expired retries', () => {
  const policy = { version: 1, enabled: true, channels: [webhook] };
  const event = { code, fingerprint: 'd'.repeat(64) };
  const first = routeAlertChannels(policy, [event, event], undefined, 20_000);
  assert.deepEqual(first.routes.map(route => route.action), ['send', 'deduplicated']);
  const beforeDedupeBoundary = routeAlertChannels(policy, [event], first.state, 79_999);
  assert.equal(beforeDedupeBoundary.routes[0].action, 'deduplicated');
  const dedupeBoundary = routeAlertChannels(policy, [event], first.state, 80_000);
  assert.equal(dedupeBoundary.routes[0].action, 'suppressed');
  const suppressBoundary = routeAlertChannels(policy, [event], first.state, 320_000);
  assert.equal(suppressBoundary.routes[0].action, 'send');
});

test('state capacity preserves the most recently accepted events instead of lexical key tails', () => {
  const policy = { version: 1, enabled: true, channels: [{ ...webhook, dedupeSeconds: 0, suppressSeconds: 0 }] };
  const makeEvents = (start: number) => Array.from({ length: 100 }, (_, index) => ({ code,
    fingerprint: (start + index).toString(16).padStart(64, '0') }));
  const first = routeAlertChannels(policy, makeEvents(0), undefined, 1_000);
  const second = routeAlertChannels(policy, makeEvents(100), first.state, 2_000);
  const third = routeAlertChannels(policy, makeEvents(200), second.state, 3_000);
  const fourth = routeAlertChannels(policy, makeEvents(300), third.state, 4_000);
  const latest = routeAlertChannels(policy, makeEvents(400), fourth.state, 5_000);
  assert.equal(latest.state.entries.length, ALERT_CHANNEL_LIMITS.stateEntries);
  assert.equal(latest.state.entries.filter(entry => first.state.entries.some(old => old.key === entry.key)).length,
    ALERT_CHANNEL_LIMITS.stateEntries - 400);
  const newestKey = routeAlertChannels(policy, [makeEvents(400).at(-1)!], undefined, 5_000).state.entries[0].key;
  assert.equal(latest.state.entries.some(entry => entry.key === newestKey), true);
  assert.deepEqual(readAlertChannelState(latest.state, 5_001).degraded, false);
});

test('durable state covers every configured channel and fixed alert-code pair', () => {
  const policy = { version: 1, enabled: true, channels: Array.from({ length: ALERT_CHANNEL_LIMITS.channels }, (_, index) => ({
    ...webhook, id: `channel-${index}`, codes: [...ALERT_CHANNEL_CODES],
  })) };
  const report = routeAlertChannels(policy, ALERT_CHANNEL_CODES.map(alertCode => ({ code: alertCode })), undefined, 4_000);
  assert.equal(report.routes.length, ALERT_CHANNEL_LIMITS.channels * ALERT_CHANNEL_CODES.length);
  assert.equal(report.state.entries.length, ALERT_CHANNEL_LIMITS.stateEntries);
  assert.equal(readAlertChannelState(report.state, 4_001).degraded, false);
});

test('expired state is pruned at the maximum supported window boundary', () => {
  const policy = { version: 1, enabled: true, channels: [webhook] };
  const expired = routeAlertChannels(policy, [{ code, fingerprint: '1'.repeat(64) }], undefined, 5_000);
  const current = routeAlertChannels(policy, [{ code, fingerprint: '2'.repeat(64) }], expired.state,
    5_000 + ALERT_CHANNEL_LIMITS.maxWindowSeconds * 1000);
  assert.equal(current.routes[0].action, 'send');
  assert.equal(current.state.entries.length, 1);
  assert.notEqual(current.state.entries[0].key, expired.state.entries[0].key);
});

test('retention alert codes route with bounded diagnostic payloads and isolate profile fingerprints', () => {
  const anomaly = 'EXPORT_RETENTION_ANOMALY';
  const policy = { version: 1, enabled: true, channels: [{ ...webhook, codes: [anomaly] }] };
  const first = routeAlertChannels(policy, [{ code: anomaly, fingerprint: 'a'.repeat(64), details: {
    profileId: 'retention-2', issue: 'remove_spike', currentCount: 20, removeCount: 12,
    retainedCount: 8, trendDelta: 7,
  } }], undefined, 10_000);
  assert.equal(first.routes[0]?.code, anomaly);
  assert.deepEqual(first.routes[0]?.details, { profileId: 'retention-2', issue: 'remove_spike', currentCount: 20,
    removeCount: 12, retainedCount: 8, trendDelta: 7 });
  const otherProfile = routeAlertChannels(policy, [{ code: anomaly, fingerprint: 'b'.repeat(64), details: {
    profileId: 'retention-3', issue: 'remove_spike', currentCount: 20, removeCount: 12,
    retainedCount: 8, trendDelta: 7,
  } }], first.state, 10_001);
  assert.equal(otherProfile.routes[0]?.action, 'send');
  assert.throws(() => routeAlertChannels(policy, [{ code: anomaly, details: { profileId: 'retention-2', password: 'secret' } } as any],
    undefined, 10_000), /载荷无效/);
  assert.doesNotMatch(JSON.stringify(first), /hooks\.example|PRIVATE|secret|a{64}/);
});
