import assert from 'node:assert/strict';
import test from 'node:test';
import { buildConfig, configYAML, exportLinks, toLink, toSingboxConfig } from '../src/exporter.ts';
import { renderExport } from '../src/export-preflight.ts';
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
    { plugin: 'v2ray-plugin', 'plugin-opts': { 'host=x': 'a' } }]) {
    const detail = { ...endpoint, type: 'ss', cipher: 'aes-128-gcm', password: 'pw', ...patch };
    assert.equal(toLink(detail, 'bad'), null);
    assert.equal(toSingboxConfig([asNode(detail)]).info.skipped, 1);
    assert.equal(buildConfig([asNode(detail)]).info.proxy_count, 1);
  }
});

test('Shadowsocks exports reject orphan plugin options instead of treating them as a usable configuration', () => {
  const orphanOptions = { ...endpoint, type: 'ss', cipher: 'aes-128-gcm', password: 'pw', 'plugin-opts': { tls: true } };
  assert.equal(toLink(orphanOptions, 'bad'), null);
  assert.equal(toSingboxConfig([asNode(orphanOptions)]).info.proxy_count, 0);
  assert.equal(buildConfig([asNode(orphanOptions)]).info.proxy_count, 0);
});

test('link exports skip nodes with UDP disabled rather than silently restoring UDP', () => {
  const disabledUdp = { ...endpoint, type: 'vless', uuid, udp: false };
  assert.equal(toLink(disabledUdp, 'disabled UDP'), null);
  assert.deepEqual(exportLinks([asNode(disabledUdp)]), { text: '', proxy_count: 0, skipped: 1 });
});

test('rendered links formats preserve skipped metadata for unsupported nodes', () => {
  const disabledUdp = asNode({ ...endpoint, type: 'vless', uuid, udp: false });
  for (const format of ['links', 'base64'] as const) {
    const rendered = renderExport([disabledUdp], format, { exclude_dead_in_sub: false, clash_dns: false });
    assert.equal(rendered.info.proxy_count, 0, format);
    assert.equal(rendered.info.skipped, 1, format);
  }
});

for (const format of ['clash', 'mihomo', 'singbox', 'links', 'base64'] as const) {
  test(`${format} counts malformed candidates once without counting disabled or excluded dead nodes`, () => {
    const detail = { ...endpoint, type: 'trojan', password: 'test-password' };
    const nodes = [asNode(detail), asNode({ ...detail, server: '' }),
      { ...asNode(detail), disabled: true }, { ...asNode(detail), status: 'dead' as const }];
    for (const excludeDead of [true, false]) {
      const { info } = renderExport(nodes, format, { exclude_dead_in_sub: excludeDead, clash_dns: false });
      assert.equal(info.proxy_count, excludeDead ? 1 : 2);
      assert.equal(info.skipped, 1);
    }
  });
}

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

test('exports omit nodes with missing or non-string protocol credentials', () => {
  const invalid = [
    { ...endpoint, type: 'ss', password: 'pw' },
    { ...endpoint, type: 'ss', cipher: 'aes-128-gcm' },
    { ...endpoint, type: 'ss', cipher: 'aes-128-gcm', password: 123 },
    { ...endpoint, type: 'ssr', cipher: 'aes-128-cfb', password: 'pw', protocol: 123 },
    { ...endpoint, type: 'vmess', uuid: '' },
    { ...endpoint, type: 'vless', uuid: 123 },
    { ...endpoint, type: 'trojan', password: null },
    { ...endpoint, type: 'http', username: {}, password: 'pw' },
    { ...endpoint, type: 'hysteria', 'auth-str': 123 },
    { ...endpoint, type: 'hysteria2', password: '' },
    { ...endpoint, type: 'tuic', uuid, password: undefined },
    { ...endpoint, type: 'anytls', password: {} },
    { ...endpoint, type: 'snell', version: 3 },
  ];
  for (const detail of invalid) {
    const node = asNode(detail);
    assert.equal(buildConfig([node]).info.proxy_count, 0, detail.type);
    assert.equal(toSingboxConfig([node]).info.proxy_count, 0, detail.type);
    assert.equal(exportLinks([node]).proxy_count, 0, detail.type);
  }
});

test('Hysteria v1 exports without optional auth-str and does not invent auth', () => {
  const detail = { ...endpoint, type: 'hysteria' };
  const node = asNode(detail);

  const clash = buildConfig([node]);
  assert.equal(clash.info.proxy_count, 1);
  assert.equal(clash.config.proxies[0]['auth-str'], undefined);

  const singbox = toSingboxConfig([node]);
  assert.equal(singbox.info.proxy_count, 1);
  assert.equal(singbox.config.outbounds.find(value => value.type === 'hysteria')?.auth_str, '');

  const link = toLink(detail, 'optional-auth');
  assert.equal(link, `hysteria://${endpoint.server}:${endpoint.port}#optional-auth`);
  assert.equal(new URL(link!).searchParams.has('auth'), false);
  assert.equal(parseURI(link!)?.detail['auth-str'], '');
  assert.equal(exportLinks([node]).proxy_count, 1);
});

test('exports omit malformed TLS and transport values instead of emitting bad configs', () => {
  const invalid = [
    { ...endpoint, type: 'vless', uuid, tls: true, 'reality-opts': { 'public-key': 123 } },
    { ...endpoint, type: 'vless', uuid, tls: true, 'reality-opts': { 'public-key': 'key', 'short-id': 'abc' } },
    { ...endpoint, type: 'vless', uuid, tls: true, 'reality-opts': { 'public-key': 'key', 'short-id': '00'.repeat(9) } },
    { ...endpoint, type: 'vless', uuid, tls: true, sni: ['tls.example.invalid'] },
    { ...endpoint, type: 'vless', uuid, network: 'ws', 'ws-opts': { headers: { Host: 123 } } },
    { ...endpoint, type: 'vless', uuid, network: 123 },
  ];
  for (const detail of invalid) {
    const node = asNode(detail);
    assert.equal(buildConfig([node]).info.proxy_count, 0, detail.type);
    assert.equal(toSingboxConfig([node]).info.proxy_count, 0, detail.type);
    assert.equal(exportLinks([node]).proxy_count, 0, detail.type);
  }
});

test('exports retain empty SS passwords, literal password spaces and optional protocol defaults', () => {
  for (const password of ['', '   ']) {
    const detail = { ...endpoint, type: 'ss', cipher: 'none', password };
    const node = asNode(detail);
    assert.equal(buildConfig([node]).config.proxies[0].password, password);
    assert.equal(toSingboxConfig([node]).config.outbounds.find(value => value.type === 'shadowsocks')?.password, password);
    assert.ok(toLink(detail, 'password'));
  }
  const ssr = { ...endpoint, type: 'ssr', cipher: 'aes-128-cfb', password: 'pw' };
  assert.equal(buildConfig([asNode(ssr)]).info.proxy_count, 1);
  const parsed = parseURI(toLink(ssr, 'defaults')!)!;
  assert.equal(parsed.detail.protocol, 'origin');
  assert.equal(parsed.detail.obfs, 'plain');
  assert.equal(buildConfig([asNode({ ...endpoint, type: 'snell', psk: 'pw' })]).info.proxy_count, 1);
});

test('HTTP path arrays and WebSocket header arrays retain existing supported conversions', () => {
  const http = { ...endpoint, type: 'vless', uuid, network: 'http',
    'http-opts': { path: ['/required'], headers: { Host: ['front.example.invalid'] } } };
  assert.deepEqual(buildConfig([asNode(http)]).config.proxies[0]['http-opts'], http['http-opts']);
  assert.equal(parseURI(toLink(http, 'http')!)?.detail['http-opts'].path[0], '/required');
  assert.equal(toSingboxConfig([asNode(http)]).config.outbounds.find(value => value.type === 'vless')?.transport.path, '/required');
  const websocket = { ...endpoint, type: 'vless', uuid, network: 'ws',
    'ws-opts': { path: '/', headers: { Host: ['front.example.invalid'], 'X-Required': ['one', 'two'] } } };
  assert.deepEqual(buildConfig([asNode(websocket)]).config.proxies[0]['ws-opts'], websocket['ws-opts']);
  assert.deepEqual(toSingboxConfig([asNode(websocket)]).config.outbounds.find(value => value.type === 'vless')?.transport.headers,
    websocket['ws-opts'].headers);
});

test('Clash retains unknown transport strings while every format rejects explicitly disabled required TLS', () => {
  const extended = { ...endpoint, type: 'vless', uuid, network: 'httpupgrade',
    'http-upgrade-opts': { path: '/required' } };
  assert.deepEqual(buildConfig([asNode(extended)]).config.proxies[0], { ...extended, name: '审计 + #' });
  assert.equal(toSingboxConfig([asNode(extended)]).info.skipped, 1);
  assert.equal(toLink(extended, 'future'), null);
  for (const type of ['trojan', 'hysteria', 'hysteria2', 'tuic', 'anytls']) {
    const detail = { ...endpoint, type, uuid, password: 'pw', 'auth-str': 'pw', tls: false };
    assert.equal(buildConfig([asNode(detail)]).info.proxy_count, 0, type);
    assert.equal(toSingboxConfig([asNode(detail)]).info.proxy_count, 0, type);
    assert.equal(exportLinks([asNode(detail)]).proxy_count, 0, type);
  }
});

test('legacy stored hosts cannot inject URI authority or configuration delimiters', () => {
  for (const server of ['', ' ', 123, null, 'a'.repeat(254), 'good@evil.example', 'edge.example/path',
    'edge.example?query', 'edge.example#fragment', 'edge.example other', 'edge.example\r\nX-Injected: yes',
    'edge.example[', 'edge.example]', '[edge.example', 'edge.example\\path', 'edge.\u0000example',
    'edge.example%ZZ', 'edge.example:8443']) {
    const detail = { ...endpoint, type: 'vless', uuid, server };
    const node = asNode(detail);
    assert.equal(toLink(detail, 'host'), null, String(server));
    assert.equal(buildConfig([node]).info.proxy_count, 0, String(server));
    assert.equal(toSingboxConfig([node]).info.proxy_count, 0, String(server));
    assert.equal(exportLinks([node]).proxy_count, 0, String(server));
  }
  for (const [server, normalizedServer, linkServer] of [
    ['2001:db8::1', '2001:db8::1', '[2001:db8::1]'],
    ['[2001:db8::1]', '2001:db8::1', '[2001:db8::1]'],
    ['edge.example.invalid', 'edge.example.invalid', 'edge.example.invalid'],
  ] as const) {
    const detail = { ...endpoint, type: 'vless', uuid, server };
    const node = asNode(detail);
    assert.equal(buildConfig([node]).info.proxy_count, 1, server);
    assert.equal(toSingboxConfig([node]).info.proxy_count, 1, server);
    assert.equal(buildConfig([node]).config.proxies[0].server, normalizedServer, server);
    assert.equal(toSingboxConfig([node]).config.outbounds.find(outbound => outbound.type === 'vless')?.server,
      normalizedServer, server);
    assert.ok(toLink(detail, 'host')?.includes(`@${linkServer}:443`), server);
  }
});

test('legacy VMess exports reject invalid alterId values without inventing a default', () => {
  for (const alterId of [null, '', ' ', 'invalid', '-1', '-0', '1.5', '1e2', 'Infinity', '9007199254740992',
    -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, true, [], {}]) {
    const detail = { ...endpoint, type: 'vmess', uuid, alterId };
    const node = asNode(detail);
    assert.equal(toLink(detail, 'alterId'), null, String(alterId));
    assert.equal(buildConfig([node]).info.proxy_count, 0, String(alterId));
    assert.equal(toSingboxConfig([node]).info.proxy_count, 0, String(alterId));
    assert.equal(exportLinks([node]).proxy_count, 0, String(alterId));
  }
  for (const alterId of [undefined, 0, '0', 64, '64', Number.MAX_SAFE_INTEGER]) {
    const detail = { ...endpoint, type: 'vmess', uuid, alterId };
    const node = asNode(detail);
    const expected = Number(alterId ?? 0);
    assert.equal(buildConfig([node]).info.proxy_count, 1, String(alterId));
    assert.equal(toSingboxConfig([node]).config.outbounds.find(value => value.type === 'vmess')?.alter_id, expected);
    assert.equal(parseURI(toLink(detail, 'alterId')!)?.detail.alterId, expected);
  }
});
