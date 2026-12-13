import assert from 'node:assert/strict';
import test from 'node:test';
import { SubscriptionDownloads } from '../src/subscription-downloads';

test('subscription statistics aggregate requests and enforce per-token admission', async () => {
  let time = Date.UTC(2026, 11, 5);
  const writes: Array<{ id: string; count: number }> = [];
  const downloads = new SubscriptionDownloads(async (id, count) => { writes.push({ id, count }); }, () => true, undefined, () => time);
  for (let count = 0; count < 60; count++) assert.equal(await downloads.admit('a'), null);
  const limited = await downloads.admit('a');
  assert.equal(limited?.status, 429);
  assert.equal(limited?.headers.get('Retry-After'), '60');
  assert.deepEqual(writes, [{ id: 'a', count: 1 }]);
  time += 60_000;
  assert.equal(await downloads.admit('a'), null);
  assert.equal(writes.length, 1);
  time += 9 * 60_000;
  assert.equal(await downloads.admit('a'), null);
  assert.deepEqual(writes[1], { id: 'a', count: 61 });
});

test('exhausted write budget and failed telemetry do not reject authorized downloads', async () => {
  let writes = 0;
  const paused = new SubscriptionDownloads(async () => { writes++; }, () => false);
  assert.equal(await paused.admit('a'), null);
  assert.equal(writes, 0);
  const failing = new SubscriptionDownloads(async () => { throw new Error('synthetic write failure'); }, () => true);
  assert.equal(await failing.admit('a'), null);
});

test('counter budget persists across object restarts and renews on UTC day change', async () => {
  let time = Date.UTC(2026, 11, 5);
  let writes = 0;
  const downloads = new SubscriptionDownloads(async () => { writes++; }, () => true,
    { day: '2026-12-05', updates: 500 }, () => time);
  assert.equal(await downloads.admit('a'), null);
  assert.equal(writes, 0);
  time += 86400_000;
  assert.equal(await downloads.admit('a'), null);
  assert.equal(writes, 1);
  assert.equal(downloads.budget.day, '2026-12-06');
  assert.equal(downloads.budget.updates, 1);
});

test('shared admission bounds many valid subscription keys', async () => {
  const downloads = new SubscriptionDownloads(async () => {}, () => false);
  for (let count = 0; count < 600; count++) assert.equal(await downloads.admit('token-' + count), null);
  assert.equal((await downloads.admit('another-token'))?.status, 429);
});

test('account checks retain their own window without charging the global request limit twice', async () => {
  const downloads = new SubscriptionDownloads(async () => {}, () => false,
    undefined, () => Date.UTC(2026, 11, 5));
  for (let count = 0; count < 600; count++) {
    assert.equal(await downloads.admit('request:' + count, false), null);
    assert.equal(await downloads.admit('user:' + count % 10, false, false), null);
  }
  assert.equal((await downloads.admit('request:next', false))?.status, 429);
  assert.equal((await downloads.admit('user:0', false, false))?.status, 429);
  assert.equal(await downloads.admit('user:new', false, false), null);
});

test('a full table preserves active limits and pending statistics until entries expire', async () => {
  let time = Date.UTC(2026, 11, 5), canPersist = false;
  const writes: Array<{ id: string; count: number }> = [];
  const downloads = new SubscriptionDownloads(async (id, count) => { writes.push({ id, count }); },
    () => canPersist, undefined, () => time);
  for (let count = 0; count < 60; count++) assert.equal(await downloads.admit('user:reader', false, false), null);
  for (let count = 0; count < 2047; count++) await downloads.recordDownload('stats:' + count);
  await downloads.recordDownload('stats:overflow');
  assert.equal((await downloads.admit('user:reader', false, false))?.status, 429);
  assert.equal((await downloads.admit('new-request', false, false))?.status, 429);
  canPersist = true;
  await downloads.recordDownload('stats:0');
  assert.deepEqual(writes, [{ id: 'stats:0', count: 2 }], 'pending hits on retained entries remain aggregated');
  time += 60_000;
  assert.equal(await downloads.admit('new-request', false, false), null);
});
