import assert from 'node:assert/strict';
import test from 'node:test';
import fixture from '../qa/outbound-egress/worker.ts';

test('isolated outbound fixture rejects fixed private cases in application precheck without a network request', async () => {
  const original = globalThis.fetch;
  let networkCalls = 0;
  globalThis.fetch = async () => { networkCalls++; throw new Error('must not reach network'); };
  try {
    for (const id of ['loopback', 'private', 'linklocal', 'ipv6loopback', 'ipv6private', 'ipv6linklocal']) {
      const response = await fixture.fetch(new Request('http://127.0.0.1:8801/case/app/' + id), {});
      const data = await response.json() as { outcome: string; code: string };
      assert.equal(data.outcome, 'application_rejected');
      assert.equal(data.code, 'NON_PUBLIC_TARGET');
    }
    assert.equal(networkCalls, 0);
  } finally { globalThis.fetch = original; }
});

test('isolated outbound fixture cannot be used as an arbitrary URL proxy and skips local native probing', async () => {
  const unknown = await fixture.fetch(new Request('http://127.0.0.1:8801/proxy?url=https://example.com'), {});
  assert.equal(unknown.status, 404);
  const write = await fixture.fetch(new Request('http://127.0.0.1:8801/case/app/loopback', { method: 'POST' }), {});
  assert.equal(write.status, 405);
  const local = await fixture.fetch(new Request('http://127.0.0.1:8801/case/platform/private'), {});
  assert.equal((await local.json() as { outcome: string }).outcome, 'remote_only');
  const unconfigured = await fixture.fetch(new Request('http://127.0.0.1:8801/case/app/rebind'), {});
  assert.equal((await unconfigured.json() as { outcome: string }).outcome, 'not_configured');
});

test('native platform probes require explicit capability and the dedicated HTTPS workers.dev origin', async () => {
  const original = globalThis.fetch;
  let networkCalls = 0;
  globalThis.fetch = async () => { networkCalls++; throw new Error('must not reach network'); };
  try {
    for (const origin of ['http://127.0.0.1:8801', 'http://localhost:8801', 'http://[::1]:8801',
      'http://127.0.0.2:8801', 'http://local-qa.invalid:8801',
      'https://subhub-egress-acceptance.test.workers.dev:8443',
      'http://subhub-egress-acceptance.test.workers.dev']) {
      const response = await fixture.fetch(new Request(origin + '/case/platform/private'), { PLATFORM_PROBES_ENABLED: 'true' });
      assert.equal((await response.json() as { outcome: string }).outcome, 'remote_only');
    }
    for (const enabled of [undefined, 'false', 'TRUE', '']) {
      const response = await fixture.fetch(new Request('https://subhub-egress-acceptance.test.workers.dev/case/platform/private'),
        { PLATFORM_PROBES_ENABLED: enabled });
      assert.equal((await response.json() as { outcome: string }).outcome, 'remote_only');
    }
    assert.equal(networkCalls, 0);
  } finally { globalThis.fetch = original; }
});
