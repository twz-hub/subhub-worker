import assert from 'node:assert/strict';
import test from 'node:test';
import { matchesSubscriptionETag, subscriptionTarget } from '../src/subscription-distribution.ts';
import { SubscriptionDownloads } from '../src/subscription-downloads.ts';

test('subscription format detection honors explicit formats ahead of bounded UA recognition', () => {
  const url = new URL('https://panel.example.invalid/sub/synthetic');
  for (const agent of ['Clash/1.0', 'clash-verge/v2', 'Mihomo/1.0', 'Stash/3']) assert.equal(subscriptionTarget(url, agent), 'clash');
  for (const agent of ['sing-box/1.12', 'singbox/1.12']) assert.equal(subscriptionTarget(url, agent), 'singbox');
  for (const agent of ['Shadowrocket/1', 'v2rayN/7', 'v2rayNG/1', 'curl/8', 'Mozilla/5.0']) assert.equal(subscriptionTarget(url, agent), 'base64');
  assert.equal(subscriptionTarget(url, null), 'clash');
  assert.equal(subscriptionTarget(url, ''), 'clash');
  for (const target of ['clash', 'singbox', 'base64', 'links']) {
    url.search = '?target=' + target;
    assert.equal(subscriptionTarget(url, 'Clash/1'), target);
  }
  url.search = '?format=singbox';
  assert.equal(subscriptionTarget(url, 'Clash/1'), 'singbox');
  url.search = '?target=links&format=singbox';
  assert.equal(subscriptionTarget(url, 'Clash/1'), 'links');
  url.search = '?target=unexpected';
  assert.equal(subscriptionTarget(url, 'sing-box/1'), 'clash');
  url.search = '?target=auto';
  assert.equal(subscriptionTarget(url, 'sing-box/1'), 'singbox');
  assert.equal(subscriptionTarget(url, 'a'.repeat(512) + ' sing-box'), 'base64');
});

test('distribution telemetry persists only anonymous aggregates without extra D1 writes', async () => {
  let now = Date.UTC(2026, 11, 12);
  let writes = 0;
  const downloads = new SubscriptionDownloads(async () => { writes++; }, () => true, undefined, () => now);
  const privateKey = 'request:sk-synthetic-private-key';
  for (let index = 0; index < 20; index++) {
    assert.equal(await downloads.admit(privateKey, false), null);
    downloads.recordOutcome('denied');
  }
  downloads.recordOutcome('served', 'singbox');
  assert.equal(writes, 0);
  const view = downloads.view();
  assert.equal(view.requests, 20);
  assert.equal(view.served, 1);
  assert.equal(view.denied, 20);
  assert.equal(view.formats.singbox, 1);
  assert.deepEqual(view.alerts, ['DISTRIBUTION_INVALID_ACCESS_BURST']);
  assert.doesNotMatch(JSON.stringify(downloads.budget), /private|request:|sk-/);
  const restarted = new SubscriptionDownloads(async () => { writes++; }, () => true, JSON.parse(JSON.stringify(downloads.budget)), () => now);
  assert.deepEqual(restarted.view(), view);
  now += 60_000;
  assert.deepEqual(restarted.view().alerts, []);
  assert.equal(restarted.view().denied, 20);
  now += 86400_000;
  assert.equal(restarted.view().requests, 0);
  assert.equal(restarted.view().denied, 0);
});

test('rate-limit bursts are reported while account admission does not double count requests', async () => {
  const downloads = new SubscriptionDownloads(async () => { throw new Error('unexpected D1 write'); }, () => true,
    undefined, () => Date.UTC(2026, 11, 12));
  for (let index = 0; index < 60; index++) {
    assert.equal(await downloads.admit('request:synthetic', false), null);
    assert.equal(await downloads.admit('user:synthetic', false, false), null);
  }
  for (let index = 0; index < 30; index++) assert.equal((await downloads.admit('request:synthetic', false))?.status, 429);
  const view = downloads.view();
  assert.equal(view.requests, 90);
  assert.equal(view.throttled, 30);
  assert.deepEqual(view.alerts, ['DISTRIBUTION_RATE_LIMIT_BURST']);
});

test('persisted distribution observations normalize invalid counters and future windows', () => {
  const now = Date.UTC(2026, 11, 12);
  const downloads = new SubscriptionDownloads(async () => {}, () => false, {
    day: '2026-12-12', updates: 2, activity: {
      requests: -1, served: Number.MAX_SAFE_INTEGER, denied: NaN, failed: 2.5, throttled: Infinity,
      formats: { clash: 0, singbox: -1, base64: 0, links: 0 },
      windowAt: now + 1, windowRequests: 999, windowDenied: 999, windowThrottled: 999,
    },
  }, () => now);
  downloads.recordOutcome('served', 'clash');
  const view = downloads.view();
  assert.equal(view.requests, 0);
  assert.equal(view.served, Number.MAX_SAFE_INTEGER);
  assert.equal(view.failed, 0);
  assert.equal(view.formats.singbox, 0);
  assert.equal(view.window.requests, 0);
  assert.deepEqual(view.alerts, []);
});

test('conditional body transfer aggregates survive restart without adding D1 writes', async () => {
  const now = Date.UTC(2026, 11, 12);
  let writes = 0;
  const downloads = new SubscriptionDownloads(async () => { writes++; }, () => true, undefined, () => now);
  downloads.recordOutcome('served', 'clash', { bytes: 1024, notModified: false });
  downloads.recordOutcome('served', 'clash', { bytes: 0, notModified: true });
  downloads.recordOutcome('failed', 'clash', { bytes: 1024, notModified: false });
  const restarted = new SubscriptionDownloads(async () => { writes++; }, () => true,
    JSON.parse(JSON.stringify(downloads.budget)), () => now);
  assert.equal(restarted.view().bodyBytes, 1024);
  assert.equal(restarted.view().notModified, 1);
  assert.equal(writes, 0);
});

test('If-None-Match handles weak/list/star validators and ignores malformed or excessive values', () => {
  const etag = '"abc"';
  for (const value of ['"abc"', 'W/"abc"', '"other", W/"abc"', '*']) assert.equal(matchesSubscriptionETag(value, etag), true);
  for (const value of [null, '', 'abc', 'w/"abc"', '"abc" junk', '"other"', '"bad, ' + etag,
    '*, ' + etag, '\u00a0*', 'x'.repeat(8193)]) assert.equal(matchesSubscriptionETag(value, etag), false);
});
