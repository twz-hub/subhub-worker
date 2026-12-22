import assert from 'node:assert/strict';
import test from 'node:test';
import fixture, {
  GATEWAY_FIXTURE_BODY, GATEWAY_FIXTURE_MARKER, SYNTHETIC_REBIND_HOST,
} from '../qa/outbound-gateway/worker.ts';
// @ts-expect-error standalone Node.js runner has no declaration file
import { runGatewayAcceptance } from '../scripts/outbound-gateway-check.mjs';

const cloudHost = 'subhub-gateway-acceptance.synthetic.workers.dev';
const origin = `https://${cloudHost}`;
const configured = {
  CLOUD_PROBES_ENABLED: 'true', SYNTHETIC_PUBLIC_HOST: cloudHost,
  SYNTHETIC_REBIND_HOST,
};
const qaRequest = (path: string) => new Request(origin + path);

function dnsResponse(input: RequestInfo | URL, address = '1.1.1.1') {
  const url = new URL(input instanceof Request ? input.url : String(input));
  assert.equal(url.origin, 'https://cloudflare-dns.com');
  assert.equal(url.pathname, '/dns-query');
  const type = url.searchParams.get('type');
  assert.ok(type === 'A' || type === 'AAAA');
  return Response.json({ Status: 0, Answer: type === 'A' ? [{ type: 1, data: address }] : [] });
}

test('Gateway fixture serves only synthetic content and rejects arbitrary targets and request bodies', async () => {
  const body = await fixture.fetch(qaRequest('/fixture'), {});
  assert.equal(await body.text(), GATEWAY_FIXTURE_BODY);
  assert.equal(body.headers.get('X-Subhub-Gateway-Fixture'), GATEWAY_FIXTURE_MARKER);
  assert.equal((await fixture.fetch(qaRequest('/proxy?url=https://example.com'), {})).status, 400);
  assert.equal((await fixture.fetch(qaRequest('/case/arbitrary'), {})).status, 404);
  assert.equal((await fixture.fetch(new Request(origin + '/case/public', { method: 'POST', body: 'https://example.com' }), {})).status, 405);
});

test('Gateway probes require the explicit capability, exact configured fixture host and real binding', async () => {
  const unused = { fetch() { assert.fail('disabled probes must not issue requests'); } };
  for (const localOrigin of ['http://127.0.0.1:8802', 'https://subhub-gateway-acceptance.synthetic.workers.dev:8443',
    'http://' + cloudHost, 'https://proxy.tangwz.cn']) {
    const data = await (await fixture.fetch(new Request(localOrigin + '/case/public'), { ...configured, EGRESS: unused })).json() as any;
    assert.equal(data.outcome, 'remote_only');
  }
  for (const enabled of [undefined, 'false', 'TRUE']) {
    const data = await (await fixture.fetch(qaRequest('/case/public'), { ...configured, CLOUD_PROBES_ENABLED: enabled, EGRESS: unused })).json() as any;
    assert.equal(data.outcome, 'remote_only');
  }
  const missing = await (await fixture.fetch(qaRequest('/case/public'), configured)).json() as any;
  assert.equal(missing.outcome, 'egress_not_configured');
  const invalid = await (await fixture.fetch(qaRequest('/case/public'), { ...configured, EGRESS: unused, SYNTHETIC_PUBLIC_HOST: 'example.com' })).json() as any;
  assert.equal(invalid.outcome, 'not_configured');
});

test('Gateway public case exercises the production helper and verifies both fixture body and marker', async () => {
  const previous = globalThis.fetch;
  globalThis.fetch = async input => dnsResponse(input, '93.184.216.34');
  let calls = 0;
  const egress = { async fetch(input: RequestInfo | URL, init?: RequestInit) {
    assert.equal(this, egress);
    assert.equal(String(input), origin + '/fixture');
    assert.equal(init?.redirect, 'manual');
    calls++;
    return new Response(GATEWAY_FIXTURE_BODY, { headers: { 'X-Subhub-Gateway-Fixture': GATEWAY_FIXTURE_MARKER } });
  } };
  try {
    const data = await (await fixture.fetch(qaRequest('/case/public'), { ...configured, EGRESS: egress })).json() as any;
    assert.equal(data.outcome, 'public_fixture_received');
    assert.equal(data.cloudAcceptanceComplete, false);
    assert.equal(calls, 1);
    assert.equal(Object.hasOwn(data, 'text'), false);
  } finally { globalThis.fetch = previous; }
});

test('Gateway rebind case records public DoH evidence and never treats fetch failure as cloud proof', async () => {
  const previous = globalThis.fetch;
  globalThis.fetch = async input => dnsResponse(input);
  let calls = 0;
  try {
    const data = await (await fixture.fetch(qaRequest('/case/rebind'), { ...configured, EGRESS: {
      async fetch(input) {
        const url = new URL(String(input));
        assert.equal(url.hostname, SYNTHETIC_REBIND_HOST);
        assert.equal(url.protocol, 'http:');
        assert.match(url.pathname, /^\/__subhub_synthetic_rebind_canary__\/[a-f0-9-]+$/);
        calls++;
        throw new Error('private-error-not-evidence');
      },
    } })).json() as any;
    assert.equal(data.outcome, 'request_failed');
    assert.deepEqual(data.publicDns, { A: ['1.1.1.1'], AAAA: [] });
    assert.equal(data.provesDnsRebindingBlocked, false);
    assert.equal(data.gatewayLogCorrelationRequired, true);
    assert.equal(data.cloudAcceptanceComplete, false);
    assert.equal(JSON.stringify(data).includes('private-error'), false);
    assert.equal(calls, 1);
  } finally { globalThis.fetch = previous; }
});

test('unexpected public DNS baseline stops rebind probing before the target request', async () => {
  const previous = globalThis.fetch;
  globalThis.fetch = async input => dnsResponse(input, '198.18.0.42');
  try {
    const data = await (await fixture.fetch(qaRequest('/case/rebind'), { ...configured, EGRESS: {
      fetch() { assert.fail('unexpected DNS must not connect'); },
    } })).json() as any;
    assert.equal(data.outcome, 'precheck_dns_not_expected');
    assert.equal(data.cloudAcceptanceComplete, false);
  } finally { globalThis.fetch = previous; }
});

test('Gateway acceptance runner cannot target production, local servers or arbitrary hosts', async () => {
  for (const target of ['https://proxy.tangwz.cn', 'http://127.0.0.1:8802',
    'https://subhub-gateway-acceptance.synthetic.workers.dev.attacker.invalid', origin + '/case/public',
    origin + '?url=http://127.0.0.1', origin + '#fragment', 'https://user:pass@' + cloudHost]) {
    await assert.rejects(runGatewayAcceptance(target, { remote: true, request() { assert.fail('invalid target must not fetch'); } }),
      /Only an explicitly selected isolated Gateway acceptance workers\.dev deployment is permitted|Supply the fixture origin only/);
  }
  await assert.rejects(runGatewayAcceptance(origin, { request() { assert.fail('explicit remote switch required'); } }),
    /Only an explicitly selected isolated Gateway acceptance workers\.dev deployment is permitted/);
});

test('Gateway acceptance runner preserves incomplete status even with expected public and rebind observations', async () => {
  for (const phase of ['baseline', 'rebind']) {
    const calls: string[] = [];
    const report = await runGatewayAcceptance(origin, { remote: true, phase,
      async request(input: URL, init: RequestInit) {
        calls.push(input.pathname);
        assert.equal(input.origin, origin);
        assert.equal(init.redirect, 'error');
        const result = input.pathname === '/health' ? { probesEnabled: true, egressBindingPresent: true }
          : phase === 'baseline' ? { outcome: 'public_fixture_received' }
            : { outcome: 'request_failed', publicDns: { A: ['1.1.1.1'], AAAA: [] } };
        return Response.json({ fixture: GATEWAY_FIXTURE_MARKER, cloudAcceptanceComplete: false, ...result });
      },
    });
    assert.equal(report.expectedObservation, true);
    assert.equal(report.cloudAcceptanceComplete, false);
    assert.deepEqual(calls, ['/health', phase === 'baseline' ? '/case/public' : '/case/rebind']);
  }
});

test('Gateway acceptance runner rejects an endpoint that claims enforcement proof without log correlation', async () => {
  await assert.rejects(runGatewayAcceptance(origin, { remote: true, request: async () => Response.json({
    fixture: GATEWAY_FIXTURE_MARKER, cloudAcceptanceComplete: true, probesEnabled: true, egressBindingPresent: true,
  }) }), /Fixture must not claim cloud enforcement proof/);
});

test('Gateway acceptance runner does not echo untrusted response fields on failure', async () => {
  const secret = 'synthetic-secret-token';
  await assert.rejects(runGatewayAcceptance(origin, { remote: true,
    request: async () => Response.json({ fixture: secret, cloudAcceptanceComplete: false }) }),
  error => !String(error).includes(secret));
});
