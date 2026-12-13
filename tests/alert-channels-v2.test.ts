import assert from 'node:assert/strict';
import test from 'node:test';
import { ALERT_CHANNEL_CODES, normalizeAlertChannelState, routeAlertChannels, validateAlertChannelPolicy } from '../src/alert-channels-v2';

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
  const third = routeAlertChannels(policy, [{ code, fingerprint: 'b'.repeat(64) }], first.state, 70_000);
  assert.equal(third.routes[0].action, 'suppressed');
  assert.match(first.state.entries[0].key, /^[a-f0-9]{16}$/);
});

test('malformed state and events fail closed or normalize to empty bounded state', () => {
  assert.deepEqual(normalizeAlertChannelState({ version: 1, entries: [{ key: 'bad', lastDeliveredAt: 0, suppressedUntil: 0 }] }, 1), { version: 1, entries: [] });
  assert.throws(() => routeAlertChannels({ version: 1, enabled: false, channels: [] }, [{ code: 'PRIVATE_CODE' }], undefined, 1), /告警事件无效/);
  assert.throws(() => routeAlertChannels({ version: 1, enabled: false, channels: [] }, [{ code, fingerprint: 'not-a-digest' }], undefined, 1), /告警事件无效/);
});
