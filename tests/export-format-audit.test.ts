import assert from 'node:assert/strict';
import test from 'node:test';
import { buildConfig, configYAML, exportLinks, toLink, toSingboxConfig } from '../src/exporter.ts';
import { fingerprint, parsePayload, parseURI } from '../src/parser.ts';
import type { NodeRecord } from '../src/types.ts';

const uuid = '11111111-1111-4111-8111-111111111111';
const endpoint = { server: 'edge.example.invalid', port: 443 };
const asNode = (detail: Record<string, any>) => ({ id: 'audit', name: '审计 + #', detail,
  type: detail.type, ...endpoint, disabled: false, pinned: false, status: 'unknown', country: 'OTHER', node_group: '' } as NodeRecord);
const fixtures = [
  { type: 'ss', cipher: 'aes-128-gcm', password: 'pw:@中', plugin: 'v2ray-plugin', 'plugin-opts': { tls: true, host: 'cdn.example.invalid' } },
  { type: 'ssr', cipher: 'aes-128-cfb', password: 'pw', protocol: 'auth_sha1_v4', obfs: 'http_simple', 'protocol-param': 'a:b', 'obfs-param': 'cdn.example.invalid' },
  { type: 'vmess', uuid, tls: true, network: 'ws', 'ws-opts': { path: '/a?b=c', headers: { Host: 'cdn.example.invalid' } } },
  { type: 'vless', uuid, tls: true, network: 'xhttp', 'xhttp-opts': { path: '/x', host: 'cdn.example.invalid', mode: 'packet-up', extra: { headers: { 'X-Test': 'a' } } } },
  { type: 'trojan', password: 'pw', sni: 'tls.example.invalid', alpn: ['h2'], 'skip-cert-verify': true },
  { type: 'hysteria', 'auth-str': 'pw', up: 100, down: 200, obfs: 'obfs', sni: 'tls.example.invalid' },
  { type: 'hysteria2', password: 'pw', fingerprint: 'ab'.repeat(32), obfs: 'salamander', 'obfs-password': 'obfs' },
  { type: 'tuic', uuid, password: 'pw', 'congestion-controller': 'bbr', 'udp-relay-mode': 'native' },
  { type: 'anytls', password: 'pw', sni: 'tls.example.invalid' },
].map(detail => ({ ...endpoint, ...detail }));

for (const detail of fixtures) {
  test(`${detail.type}: Clash/Mihomo YAML and plain/base64 links retain connection identity`, async () => {
    const node = asNode(detail);
    const clash = parsePayload(configYAML(buildConfig([node]).config));
    assert.deepEqual(clash.errors, []);
    assert.equal(await fingerprint(clash.nodes[0].detail), await fingerprint(detail));
    for (const encoded of [false, true]) {
      const output = exportLinks([node], false, encoded);
      assert.equal(output.skipped, 0);
      const parsed = parsePayload(output.text);
      assert.deepEqual(parsed.errors, []);
      assert.equal(parsed.nodes[0].name, node.name);
      assert.equal(await fingerprint(parsed.nodes[0].detail), await fingerprint(detail));
    }
  });
}

test('VMess explicit empty SNI survives export without becoming the transport Host', () => {
  const detail = fixtures.find(value => value.type === 'vmess')!;
  const parsed = parseURI(toLink(detail, 'vmess')!)!;
  assert.equal(parsed.detail.servername, undefined);
  const legacy = { add: endpoint.server, id: uuid, port: 443, tls: 'tls', net: 'ws', host: 'legacy.example.invalid' };
  assert.equal(parseURI('vmess://' + Buffer.from(JSON.stringify(legacy)).toString('base64'))?.detail.servername, legacy.host);
  assert.equal(parseURI('vmess://' + Buffer.from(JSON.stringify({ ...legacy, tls: 'false' })).toString('base64'))?.detail.servername, undefined);
});

test('sing-box HTTP transport uses a host list for both Clash transport spellings', () => {
  for (const [network, options] of [['h2', { host: 'cdn.example.invalid', path: ['/a'] }],
    ['http', { headers: { Host: 'cdn.example.invalid' }, path: '/a' }]] as const) {
    const output = toSingboxConfig([asNode({ ...endpoint, type: 'vless', uuid, tls: true, network, [`${network}-opts`]: options })]);
    assert.equal(output.info.skipped, 0);
    const outbound = output.config.outbounds.find(value => value.type === 'vless')!;
    assert.deepEqual(outbound.transport, { type: 'http', path: '/a', host: ['cdn.example.invalid'] });
  }
});

test('sing-box keeps password-only HTTP and SOCKS credentials', () => {
  for (const type of ['http', 'socks5']) {
    const output = toSingboxConfig([asNode({ ...endpoint, type, password: 'pw' })]);
    const outbound = output.config.outbounds.find(value => value.type === (type === 'http' ? 'http' : 'socks'))!;
    assert.equal(outbound.username, '');
    assert.equal(outbound.password, 'pw');
  }
});

test('sing-box reports orphan TLS settings instead of discarding them', () => {
  for (const type of ['http', 'vmess', 'vless']) {
    for (const patch of [{ sni: 'tls.example.invalid' }, { alpn: ['h2'] }, { 'client-fingerprint': 'chrome' }, { 'skip-cert-verify': true }]) {
      const detail = { ...endpoint, type, uuid, ...patch };
      assert.equal(toSingboxConfig([asNode(detail)]).info.skipped, 1);
      assert.deepEqual(buildConfig([asNode(detail)]).config.proxies[0], { ...detail, name: '审计 + #' });
    }
  }
});

test('SIP003 exports reject options that would split or stringify a different configuration', () => {
  for (const patch of [{ plugin: 'bad;tls' }, { plugin: 'v2ray-plugin', 'plugin-opts': { host: 'a;tls' } },
    { plugin: 'v2ray-plugin', 'plugin-opts': { host: { value: 'a' } } },
    { plugin: 'v2ray-plugin', 'plugin-opts': { 'host=x': 'a' } }, { 'plugin-opts': { tls: true } }]) {
    const detail = { ...endpoint, type: 'ss', cipher: 'aes-128-gcm', password: 'pw', ...patch };
    assert.equal(toLink(detail, 'bad'), null);
    assert.equal(toSingboxConfig([asNode(detail)]).info.skipped, 1);
    assert.equal(buildConfig([asNode(detail)]).info.proxy_count, 1);
  }
});

test('sing-box mappings preserve TLS, Reality, transport, credentials and supported protocol parameters', () => {
  const detail = { ...endpoint, type: 'vless', uuid, tls: true, flow: 'xtls-rprx-vision', servername: 'tls.example.invalid',
    alpn: ['h2'], 'client-fingerprint': 'chrome', 'skip-cert-verify': true,
    'reality-opts': { 'public-key': 'key', 'short-id': 'abcd' }, network: 'grpc', 'grpc-opts': { 'grpc-service-name': 'svc' } };
  const outbound = toSingboxConfig([asNode(detail)]).config.outbounds.find(value => value.type === 'vless')!;
  assert.equal(outbound.flow, detail.flow);
  assert.equal(outbound.uuid, uuid);
  assert.deepEqual(outbound.tls, { enabled: true, server_name: detail.servername, insecure: true, alpn: ['h2'],
    utls: { enabled: true, fingerprint: 'chrome' }, reality: { enabled: true, public_key: 'key', short_id: 'abcd' } });
  assert.deepEqual(outbound.transport, { type: 'grpc', service_name: 'svc' });
  for (const source of fixtures) {
    const output = toSingboxConfig([asNode(source)]);
    assert.equal(output.info.skipped, ['ssr', 'vless', 'hysteria2'].includes(source.type) ? 1 : 0, source.type);
  }
});
