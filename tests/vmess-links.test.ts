import assert from 'node:assert/strict';
import test from 'node:test';
import { buildConfig, exportLinks, toLink } from '../src/exporter.ts';
import { fingerprint, parseURI } from '../src/parser.ts';
import type { NodeRecord } from '../src/types.ts';

const base = { type: 'vmess', server: 'node.example.invalid', port: 443,
  uuid: '11111111-1111-4111-8111-111111111111' };
function node(detail: Record<string, any>): NodeRecord {
  return { id: 'synthetic', name: 'synthetic VMess', type: detail.type, detail,
    server: detail.server, port: detail.port, source: 'text', country: 'OTHER',
    status: 'unknown', disabled: false, pinned: false, node_group: '', fingerprint: '',
    created: '', history: [], fail_streak: 0, latency_ms: null, fail_reason: null,
    last_check: null, clash_delay_ms: null, clash_delay_at: null };
}

for (const alias of ['sni', 'servername']) {
  test(`VMess TLS ${alias} survives share-link export and import`, async () => {
    const detail = { ...base, tls: true, [alias]: 'tls.example.invalid' };
    const link = toLink(detail, 'synthetic');
    assert.ok(link);
    const parsed = parseURI(link);
    assert.ok(parsed);
    assert.equal(parsed.detail.servername, 'tls.example.invalid');
    assert.equal(await fingerprint(parsed.detail), await fingerprint(detail));
  });
}

test('basic VMess and WebSocket Host/path links keep their identity', async () => {
  for (const detail of [base, { ...base, tls: true, sni: 'tls.example.invalid', network: 'ws',
    'ws-opts': { path: '/synthetic', headers: { Host: 'front.example.invalid' } } }]) {
    const link = toLink(detail, 'synthetic');
    assert.ok(link);
    const parsed = parseURI(link);
    assert.ok(parsed);
    assert.equal(await fingerprint(parsed.detail), await fingerprint(detail));
  }
});

test('VMess link exports skip connection options that the standard encoder cannot preserve', () => {
  const patches = [
    { 'skip-cert-verify': true },
    { 'client-fingerprint': 'chrome' },
    { sni: 'sni.example.invalid', servername: 'different.example.invalid' },
    { network: 'ws', 'ws-opts': { path: '/synthetic', headers: { Host: 'front.example.invalid', 'X-Synthetic': 'needed' } } },
    { network: 'ws', 'ws-opts': { path: '/synthetic', 'max-early-data': 1024 } },
  ];
  for (const patch of patches) {
    const detail = { ...base, tls: true, ...patch };
    assert.equal(toLink(detail, 'synthetic'), null);
    assert.deepEqual(exportLinks([node(detail)]), { text: '', proxy_count: 0, skipped: 1 });
    assert.equal(buildConfig([node(detail)]).info.proxy_count, 1);
    for (const [key, value] of Object.entries(patch)) {
      assert.deepEqual(buildConfig([node(detail)]).config.proxies[0][key], value);
    }
  }
});
