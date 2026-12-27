import assert from 'node:assert/strict';
import test from 'node:test';
import { aggregateSubscriptionUserinfo, profileTitleHeader, protocolDistribution, subscriptionTarget,
  summarizeSubscriptionTraffic } from '../src/subscription-distribution';

test('profile title is raw, sanitized and capped', () => {
  assert.equal(new TextDecoder().decode(Uint8Array.from(profileTitleHeader('WZ PROXY 订阅管家'), c => c.charCodeAt(0))), 'WZ PROXY 订阅管家');
  assert.equal(profileTitleHeader('a\r\nb'), 'a b');
  assert.equal(profileTitleHeader('a\0\tb'), 'a b');
  assert.equal(profileTitleHeader('  '), 'WZ PROXY');
  assert.equal(profileTitleHeader('x'.repeat(200)).length, 128);
  assert.equal(profileTitleHeader('x'.repeat(127) + '😀').length, 127);
  assert.equal(new TextDecoder().decode(Uint8Array.from(profileTitleHeader('😀'), c => c.charCodeAt(0))), '😀');
});

test('subscription target rejects repeated selectors and preserves target precedence', () => {
  for (const query of [
    'target=clash&target=base64',
    'format=singbox&format=links',
  ]) {
    assert.throws(() => subscriptionTarget(new URL(`https://panel.example.invalid/sub/test-token-xxx?${query}`), null));
  }
  assert.equal(subscriptionTarget(new URL('https://panel.example.invalid/sub/test-token-xxx?target=singbox'), null), 'singbox');
  assert.equal(subscriptionTarget(new URL('https://panel.example.invalid/sub/test-token-xxx?format=base64'), null), 'base64');
  assert.equal(subscriptionTarget(new URL('https://panel.example.invalid/sub/test-token-xxx?format=singbox&target=links'), null), 'links');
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

test('userinfo skips incomplete or illegal counters and never serializes overflow', () => {
  assert.equal(aggregateSubscriptionUserinfo([
    { upload: 10, download: 20, total: 100 },
    { upload: 1, total: 30 },
    { upload: Infinity, download: 1, total: 40 },
    { upload: 1.5, download: 1, total: 50 },
    { upload: Number.MAX_SAFE_INTEGER + 1, download: 0, total: 60 },
    { upload: 1, download: 1, total: 0 },
    { upload: 1, download: 1, total: -1 },
    { upload: 1, download: 1, total: NaN },
  ]), 'upload=10; download=20; total=100');
  assert.equal(aggregateSubscriptionUserinfo([
    { upload: 0, download: 0, total: Number.MAX_SAFE_INTEGER },
    { upload: 0, download: 0, total: Number.MAX_SAFE_INTEGER },
  ]), null);
  assert.equal(aggregateSubscriptionUserinfo([
    { upload: Number.MAX_SAFE_INTEGER, download: 1, total: 100 },
  ]), `upload=${Number.MAX_SAFE_INTEGER}; download=1; total=100`);
});

test('summary traffic ignores incomplete counters and marks aggregate overflow unknown', () => {
  assert.deepEqual(summarizeSubscriptionTraffic([
    { id: 'valid', name: 'Valid', traffic: { upload: 60, download: 40, total: 200, expire: 500 } },
    { id: 'missing', name: 'Missing', traffic: { upload: 5, total: 100 } },
    { id: 'fractional', name: 'Fractional', traffic: { upload: 2.5, download: 1, total: 100 } },
    { id: 'negative', name: 'Negative', traffic: { upload: 5, download: -1, total: 100 } },
    { id: 'unknown-total', name: 'Unknown', traffic: { upload: 5, download: 1, total: Infinity } },
    { id: 'unlimited', name: 'Unlimited', traffic: { upload: 5, download: 1, total: 0 } },
  ]), { items: [{ id: 'valid', name: 'Valid', used: 100, total: 200, expire: 500 }],
    used: 100, total: 200, pct: 50, expire: 500 });
  const overflow = summarizeSubscriptionTraffic([
    { id: 'a', traffic: { upload: 1, download: 0, total: Number.MAX_SAFE_INTEGER } },
    { id: 'b', traffic: { upload: 1, download: 0, total: Number.MAX_SAFE_INTEGER } },
  ]);
  assert.equal(overflow.items.length, 2);
  assert.equal(overflow.total, null);
  assert.equal(overflow.used, 2);
  assert.equal(overflow.pct, null);
  const usedOverflow = summarizeSubscriptionTraffic([
    { id: 'a', traffic: { upload: Number.MAX_SAFE_INTEGER, download: 1, total: 100 } },
    { id: 'b', traffic: { upload: 1, download: 2, total: 100 } },
  ]);
  assert.equal(usedOverflow.items.length, 2);
  assert.equal(usedOverflow.items[0].used, null);
  assert.equal(usedOverflow.items[1].used, 3);
  assert.equal(usedOverflow.total, 200);
  assert.equal(usedOverflow.used, null);
  assert.equal(usedOverflow.pct, null);
});

test('summary traffic leaves counters unknown when no complete positive-total snapshot exists', () => {
  const empty = { items: [], used: null, total: null, pct: null, expire: null };
  assert.deepEqual(summarizeSubscriptionTraffic([]), empty);
  assert.deepEqual(summarizeSubscriptionTraffic([
    { traffic: { upload: 1, download: 2, total: 0 } },
    { traffic: { upload: 1, download: 2 } },
    { traffic: { total: 100 } },
  ]), empty);
});

test('summary traffic caps percentage at 100 when usage exceeds quota', () => {
  assert.deepEqual(summarizeSubscriptionTraffic([
    { id: 'over', name: 'Over quota', traffic: { upload: 80, download: 40, total: 100 } },
  ]), { items: [{ id: 'over', name: 'Over quota', used: 120, total: 100, expire: 0 }],
    used: 120, total: 100, pct: 100, expire: 0 });
  assert.equal(summarizeSubscriptionTraffic([
    { traffic: { upload: Number.MAX_SAFE_INTEGER - 1, download: 1, total: 1 } },
  ]).pct, 100);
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
