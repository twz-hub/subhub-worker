import assert from 'node:assert/strict';
import test from 'node:test';
import { fetchSubscription } from '../src/fetch.ts';
import { remoteHttpEnabled, requireRemoteHttpEgress, type RemoteHttpPolicy } from '../src/outbound-policy.ts';

const FEED = 'https://provider.example.invalid/feed';
const environment: RemoteHttpPolicy = { REMOTE_HTTP_ENABLED: 'true', REMOTE_HTTP_TRANSPORT: 'public-fetch' };

test('unverified public-fetch transport stays disabled despite its runtime compatibility flag', async t => {
  let calls = 0;
  const original = Object.getOwnPropertyDescriptor(globalThis, 'Cloudflare');
  Object.defineProperty(globalThis, 'Cloudflare', {
    value: { compatibilityFlags: { global_fetch_strictly_public: true } }, configurable: true,
  });
  t.mock.method(globalThis, 'fetch', async () => { calls++; throw new Error('unexpected network access'); });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'Cloudflare', original);
    else Reflect.deleteProperty(globalThis, 'Cloudflare');
  });

  assert.equal(remoteHttpEnabled(environment), false);
  for (const input of [FEED, 'https://93.184.216.34/feed', 'invalid']) {
    await assert.rejects(fetchSubscription(environment, input), error => (error as Error).message === 'REMOTE_HTTP_DISABLED');
  }
  assert.throws(() => requireRemoteHttpEgress(environment), error => (error as Error).message === 'REMOTE_HTTP_DISABLED');
  assert.equal(calls, 0);
});
