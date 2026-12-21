import assert from 'node:assert/strict';
import test from 'node:test';
import { aggregateSubscriptionUserinfo, profileTitleHeader, protocolDistribution } from '../src/subscription-distribution';

test('profile title is raw, sanitized and capped', () => {
  assert.equal(new TextDecoder().decode(Uint8Array.from(profileTitleHeader('WZ PROXY 订阅管家'), c => c.charCodeAt(0))), 'WZ PROXY 订阅管家');
  assert.equal(profileTitleHeader('a\r\nb'), 'a b');
  assert.equal(profileTitleHeader('  '), 'WZ PROXY');
  assert.equal(profileTitleHeader('x'.repeat(200)).length, 128);
});

test('userinfo aggregates only sources with a positive total', () => {
  assert.equal(aggregateSubscriptionUserinfo([]), null);
  assert.equal(aggregateSubscriptionUserinfo([{ upload: 1, download: 2, total: 0 }, null]), null);
  assert.equal(
    aggregateSubscriptionUserinfo([
      { upload: 10, download: 20, total: 100, expire: 2000 },
      { upload: 1, download: 2, total: 50, expire: 1000 },
      { upload: 999, download: 999, total: -1 },
    ]),
    'upload=11; download=22; total=150; expire=1000');
});

test('protocol distribution counts, shares and sorts', () => {
  const result = protocolDistribution(['vless', 'hysteria2', 'vless', '', null]);
  assert.equal(result.total, 5);
  assert.deepEqual(result.protocols, [
    { type: 'unknown', count: 2, share: 0.4 },
    { type: 'vless', count: 2, share: 0.4 },
    { type: 'hysteria2', count: 1, share: 0.2 },
  ]);
});
