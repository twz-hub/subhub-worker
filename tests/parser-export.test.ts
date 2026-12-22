import test from 'node:test';
import assert from 'node:assert/strict';
import { FINGERPRINT_VERSION, fingerprint, MAX_IMPORT_LINE_LENGTH, MAX_IMPORT_LINES, normalizeNode, parsePayload, parseURI } from '../src/parser.ts';
import { buildConfig, collect, configYAML, exportLinks, normalizeExportPort, toLink, toSingboxConfig } from '../src/exporter.ts';
import { diagnoseExportCompatibility } from '../src/export-compatibility-v2.ts';
import type { NodeRecord } from '../src/types.ts';

const endpoint = { server: 'example.com', port: 443 };
const uuid = '11111111-1111-1111-1111-111111111111';
const protocols = [
  { type: 'ss', cipher: 'aes-128-gcm', password: 'synthetic-password' },
  { type: 'ssr', cipher: 'aes-128-cfb', protocol: 'origin', obfs: 'plain', password: 'synthetic-password' },
  { type: 'vmess', uuid },
  { type: 'vless', uuid },
  { type: 'trojan', password: 'synthetic-password' },
  { type: 'hysteria', 'auth-str': 'synthetic-password' },
  { type: 'hysteria2', password: 'synthetic-password' },
  { type: 'anytls', password: 'synthetic-password' },
  { type: 'tuic', uuid, password: 'synthetic-password' },
  { type: 'http', username: 'test', password: 'synthetic-password' },
  { type: 'socks5', username: 'test', password: 'synthetic-password' },
  { type: 'snell', psk: 'synthetic-password', version: 3 },
];
const asNode = (detail: Record<string, any>): NodeRecord => ({
  id: 'synthetic-id', name: 'synthetic-node', detail, type: detail.type, ...endpoint,
  fingerprint: '', country: 'OTHER', status: 'unknown', latency_ms: null, fail_reason: null,
  last_check: null, history: [], fail_streak: 0, disabled: false, pinned: false,
  node_group: '', clash_delay_ms: null, clash_delay_at: null, source: 'test', created: '',
});

test('large export grouping preserves order, unique names and node exclusions', () => {
  const nodes = Array.from({ length: 5000 }, (_, index) => ({
    ...asNode({ ...endpoint, type: 'trojan', password: 'synthetic-password' }),
    id: `node-${index}`, name: `node-${index}`, node_group: 'synthetic-group',
    pinned: index === 4999, disabled: index === 100, status: index === 200 ? 'dead' : 'alive',
  } as NodeRecord));
  const result = collect(nodes, true);
  const members = result.groups.get('G|synthetic-group')!;
  assert.equal(result.entries.length, 4998);
  assert.equal(members.length, 4998);
  assert.equal(members[0], 'node-4999');
  assert.equal(members[1], 'node-0');
  assert.equal(members.at(-1), 'node-4998');
  assert.equal(members.includes('node-100'), false);
  assert.equal(members.includes('node-200'), false);
  assert.equal(new Set(members).size, members.length);
});

test('export port validation rejects malformed and out-of-range endpoints consistently', () => {
  assert.equal(normalizeExportPort('443'), 443);
  assert.equal(normalizeExportPort(65535), 65535);
  for (const value of [0, -1, 65536, 1.5, '000000', '443x', null, true]) assert.equal(normalizeExportPort(value), null);
  const detail = { type: 'vless', server: 'edge.example', port: 70000, uuid: 'secret', network: 'tcp' };
  assert.equal(toLink(detail, 'bad-port'), null);
  assert.equal(exportLinks([asNode(detail)]).proxy_count, 0);
  assert.equal(buildConfig([asNode(detail)]).info.proxy_count, 0);
  assert.equal(toSingboxConfig([asNode(detail)]).info.proxy_count, 0);
});

test('shared host validation rejects malformed imported authorities', () => {
  const invalidServers = [
    'edge.example[', 'edge.example]', '[edge.example', 'edge.example\\path',
    'edge.\u0000example', 'edge.example%ZZ', 'edge.example:8443',
  ];
  for (const server of invalidServers) {
    const proxy = { type: 'vless', server, port: 443, uuid };
    const clash = parsePayload(JSON.stringify({ proxies: [proxy] }));
    assert.deepEqual(clash.nodes, [], server);
    assert.equal(clash.errors.length, 1, server);
    const singbox = parsePayload(JSON.stringify({ outbounds: [{ ...proxy, server_port: proxy.port }] }));
    assert.deepEqual(singbox.nodes, [], server);
    assert.equal(singbox.errors.length, 1, server);
  }
});

test('imports reject non-string server values without coercion', () => {
  for (const server of [123, true, []]) {
    const proxy = { type: 'vless', server, port: 443, uuid };
    const clash = parsePayload(JSON.stringify({ proxies: [proxy] }));
    assert.deepEqual(clash.nodes, [], JSON.stringify(server));
    assert.equal(clash.errors.length, 1, JSON.stringify(server));
    const singbox = parsePayload(JSON.stringify({ outbounds: [{ ...proxy, server_port: proxy.port }] }));
    assert.deepEqual(singbox.nodes, [], JSON.stringify(server));
    assert.equal(singbox.errors.length, 1, JSON.stringify(server));
  }
});

test('imports reject non-decimal port strings without coercion', () => {
  const invalidPorts = ['4.43e2', '0x1bb', ' 443 ', '1e0', '0x1'];
  for (const port of invalidPorts) {
    const proxy = { type: 'vless', server: endpoint.server, port, uuid };
    const clash = parsePayload(JSON.stringify({ proxies: [proxy] }));
    assert.deepEqual(clash.nodes, [], port);
    assert.equal(clash.errors.length, 1, port);
    const singbox = parsePayload(JSON.stringify({ outbounds: [{ type: proxy.type, server: proxy.server,
      server_port: port, uuid: proxy.uuid }] }));
    assert.deepEqual(singbox.nodes, [], port);
    assert.equal(singbox.errors.length, 1, port);
  }
  for (const port of [1, 443, 65535, '1', '443', '65535', '0443']) {
    const proxy = { type: 'vless', server: endpoint.server, port, uuid };
    const clash = parsePayload(JSON.stringify({ proxies: [proxy] }));
    assert.deepEqual(clash.errors, [], String(port));
    assert.equal(clash.nodes[0].detail.port, Number(port), String(port));
    const singbox = parsePayload(JSON.stringify({ outbounds: [{ type: proxy.type, server: proxy.server,
      server_port: port, uuid: proxy.uuid }] }));
    assert.deepEqual(singbox.errors, [], String(port));
    assert.equal(singbox.nodes[0].detail.port, Number(port), String(port));
  }
});

test('VMess and SSR URI ports reject non-decimal strings and retain valid boundaries', () => {
  const linksForPort = (port: number | string) => [
    'vmess://' + Buffer.from(JSON.stringify({ add: endpoint.server, port, id: uuid })).toString('base64'),
    'ssr://' + Buffer.from(`${endpoint.server}:${port}:origin:aes-128-cfb:plain:${Buffer.from('synthetic-password').toString('base64')}`).toString('base64'),
  ];
  for (const port of ['4.43e2', '0x1bb', ' 443 ', '1e0', '0x1', '', 0, 65536, 443.5]) {
    for (const uri of linksForPort(port)) {
      assert.equal(parseURI(uri), null, String(port));
      const parsed = parsePayload(uri);
      assert.deepEqual(parsed.nodes, [], String(port));
      assert.equal(parsed.errors.length, 1, String(port));
    }
  }
  for (const port of [1, 443, 65535, '1', '443', '65535', '0443']) {
    for (const uri of linksForPort(port)) {
      assert.equal(parseURI(uri)?.detail.port, Number(port), String(port));
      const parsed = parsePayload(uri);
      assert.deepEqual(parsed.errors, [], String(port));
      assert.equal(parsed.nodes[0].detail.port, Number(port), String(port));
    }
  }
});

test('VMess links reject unsupported header types instead of importing them as TCP', () => {
  const encode = (fields: Record<string, unknown>) => `vmess://${Buffer.from(JSON.stringify({
    add: endpoint.server, port: 443, id: uuid, net: 'tcp', ...fields,
  })).toString('base64')}`;
  for (const type of ['http', 'future', 1, {}]) {
    const uri = encode({ type });
    assert.equal(parseURI(uri), null, String(type));
    const parsed = parsePayload(uri);
    assert.deepEqual(parsed.nodes, [], String(type));
    assert.equal(parsed.errors.length, 1, String(type));
  }
  for (const type of [undefined, '', 'none', 'NONE']) {
    const uri = encode(type === undefined ? {} : { type });
    assert.equal(parseURI(uri)?.detail.network, undefined, String(type));
    assert.deepEqual(parsePayload(uri).errors, [], String(type));
  }
  const websocketHeader = encode({ net: 'ws', type: 'http', path: '/ws', host: 'cdn.example' });
  assert.equal(parseURI(websocketHeader), null);
});

test('VLESS links reject unknown security values instead of downgrading to plain transport', () => {
  for (const security of ['xtls', 'future']) {
    const uri = `vless://${uuid}@${endpoint.server}:443?security=${security}`;
    assert.equal(parseURI(uri), null, security);
    const parsed = parsePayload(uri);
    assert.deepEqual(parsed.nodes, [], security);
    assert.equal(parsed.errors.length, 1, security);
  }
  assert.equal(parseURI(`vless://${uuid}@${endpoint.server}:443?security=none`)?.detail.tls, undefined);
  assert.equal(parseURI(`vless://${uuid}@${endpoint.server}:443?security=tls`)?.detail.tls, true);
  assert.equal(parseURI(`vless://${uuid}@${endpoint.server}:443?security=REALITY&pbk=synthetic-key`)?.detail.tls, true);
});

test('large exports disambiguate repeated names and existing suffixes consistently', () => {
  const sample = asNode({ ...endpoint, type: 'trojan', password: 'synthetic-password' });
  const nodes = Array.from({ length: 5000 }, (_, index) => ({
    ...sample, id: `node-${index}`, name: index === 0 ? 'duplicate #2' : 'duplicate',
  }));
  const names = collect(nodes).entries.map(entry => entry.proxy.name);
  assert.deepEqual(names.slice(0, 4), ['duplicate #2', 'duplicate', 'duplicate #3', 'duplicate #4']);
  assert.equal(names.at(-1), 'duplicate #5000');
  assert.equal(new Set(names).size, 5000);
});

test('fingerprint schema version supports a one-time persisted-data migration', () => {
  assert.equal(FINGERPRINT_VERSION, 2);
});

test('AnyTLS Clash entries are imported and retained in Clash export', () => {
  const result = parsePayload(`proxies:\n  - name: anytls-demo\n    type: anytls\n    server: anytls.example.com\n    port: 443\n    password: synthetic-password\n    sni: example.com\n    ech-opts:\n      enable: true\n      config: c3ludGhldGljLWVjaC1jb25maWc=\n      query-server-name: resolver.example.com`);
  assert.equal(result.errors.length, 0);
  assert.equal(result.nodes.length, 1);
  assert.equal(result.nodes[0].detail.type, 'anytls');
  assert.equal(result.nodes[0].detail['ech-opts'].enable, true);
  const node = asNode(result.nodes[0].detail);
  node.name = result.nodes[0].name;
  const clash = buildConfig([node]).config;
  assert.equal(clash.proxies[0].type, 'anytls');
  assert.deepEqual(clash.proxies[0]['ech-opts'], { enable: true, config: 'c3ludGhldGljLWVjaC1jb25maWc=', 'query-server-name': 'resolver.example.com' });
});

test('AnyTLS share links round-trip supported URI fields and refuse ECH loss', async () => {
  const detail = { ...endpoint, type: 'anytls', password: 'synthetic-password', sni: 'tls.example.com',
    'skip-cert-verify': true, tls: true };
  const link = toLink(detail, 'AnyTLS demo');
  assert.match(link!, /^anytls:\/\//);
  const parsed = parseURI(link!);
  assert.ok(parsed);
  assert.equal(await fingerprint(detail), await fingerprint(parsed.detail));
  assert.equal(toLink({ ...detail, 'ech-opts': { enable: true, config: 'synthetic-ech-config' } }, 'ECH'), null);
});

test('AnyTLS sing-box export retains TLS and converts base64 ECH config to PEM', () => {
  const detail = { ...endpoint, type: 'anytls', password: 'synthetic-password', sni: 'tls.example.com', alpn: ['h2'],
    'skip-cert-verify': true, 'ech-opts': { enable: true, config: 'c3ludGhldGljLWVjaC1jb25maWc=', 'query-server-name': 'resolver.example.com' } };
  const { config, info } = toSingboxConfig([asNode(detail)]);
  const outbound = config.outbounds.find(value => value.type === 'anytls');
  assert.ok(outbound);
  assert.equal(outbound.password, 'synthetic-password');
  assert.equal(outbound.tls.server_name, 'tls.example.com');
  assert.equal(outbound.tls.insecure, true);
  assert.deepEqual(outbound.tls.alpn, ['h2']);
  assert.equal(outbound.tls.ech.enabled, true);
  assert.equal(outbound.tls.ech.query_server_name, 'resolver.example.com');
  assert.match(outbound.tls.ech.config[0], /^-----BEGIN ECH CONFIGS-----\n/);
  assert.match(outbound.tls.ech.config[0], /\n-----END ECH CONFIGS-----$/);
  assert.equal(info.skipped, 0);
  const parsed = parsePayload(JSON.stringify({ outbounds: [outbound] }));
  assert.equal(parsed.errors.length, 0);
  assert.deepEqual(parsed.nodes[0].detail['ech-opts'], { enable: true, config: outbound.tls.ech.config[0],
    'query-server-name': 'resolver.example.com' });
});

test('sing-box subscription JSON imports exported proxy outbounds and rejects malformed supported outbounds', async () => {
  const details = [
    { type: 'ss', cipher: 'aes-128-gcm', password: 'synthetic-password' },
    { type: 'vmess', uuid, cipher: 'auto', tls: true, servername: 'tls.example.com' },
    { type: 'vless', uuid, tls: true, servername: 'tls.example.com', network: 'ws', 'ws-opts': { path: '/ws', headers: { Host: 'cdn.example.com' } } },
    { type: 'trojan', password: 'synthetic-password', tls: true, servername: 'tls.example.com' },
    { type: 'hysteria', 'auth-str': 'synthetic-password', up: 20, down: 50 },
    { type: 'hysteria2', password: 'synthetic-password', tls: true, servername: 'tls.example.com', obfs: 'salamander', 'obfs-password': 'obfs-secret' },
    { type: 'anytls', password: 'synthetic-password', tls: true, servername: 'tls.example.com' },
    { type: 'tuic', uuid, password: 'synthetic-password', tls: true, 'congestion-controller': 'bbr', 'udp-relay-mode': 'native' },
    { type: 'http', username: 'reader', password: 'synthetic-password' },
    { type: 'socks5', username: 'reader', password: 'synthetic-password' },
  ].map((detail, index) => ({ ...endpoint, ...detail, name: `roundtrip-${index}` }));
  const exported = toSingboxConfig(details.map(detail => ({ ...asNode(detail), name: detail.name }))).config;
  const parsed = parsePayload(JSON.stringify(exported));
  assert.equal(parsed.kind, 'singbox');
  assert.deepEqual(parsed.errors, []);
  assert.equal(parsed.nodes.length, details.length);
  for (const detail of details) {
    const imported = parsed.nodes.find(node => node.name === detail.name);
    assert.ok(imported, `missing ${detail.name}`);
    assert.equal(await fingerprint(imported.detail), await fingerprint(detail));
  }

  const mixed = parsePayload(JSON.stringify({ outbounds: [
    { type: 'vless', tag: 'broken', server: 'edge.example', server_port: 'invalid', uuid },
    { type: 'direct', tag: 'DIRECT' },
    { type: 'trojan', tag: 'valid', server: 'edge.example', server_port: 443, password: 'synthetic-password' },
  ] }));
  assert.equal(mixed.nodes.length, 1);
  assert.equal(mixed.nodes[0].name, 'valid');
  assert.deepEqual(mixed.errors, ['第 1 项 sing-box 出站配置无效']);
  assert.equal(parsePayload('{"outbounds":[{"type":"vless","tag":"bad","server":"","server_port":443,"uuid":"x"}]}').nodes.length, 0);
});

test('sing-box rejects Hysteria2 obfs passwords without an obfs type', () => {
  const detail = { ...endpoint, type: 'hysteria2', password: 'synthetic-password', 'obfs-password': 'orphan-secret' };
  const node = asNode(detail);
  assert.equal(toSingboxConfig([node]).info.proxy_count, 0);
  assert.equal(toSingboxConfig([node]).info.skipped, 1);
  assert.equal(buildConfig([node]).info.proxy_count, 1);
  assert.equal(exportLinks([node]).proxy_count, 1);
  const parsed = parseURI(toLink(detail, 'orphan-obfs')!);
  assert.deepEqual(parsed?.detail, { ...detail, udp: true });
});

test('malformed sing-box TLS fingerprints and ECH fields are rejected instead of dropped', () => {
  const invalid = [
    { type: 'vless', server: endpoint.server, server_port: 443, uuid, tls: { enabled: true, utls: { enabled: true, fingerprint: { name: 'chrome' } } } },
    { type: 'anytls', server: endpoint.server, server_port: 443, password: 'synthetic-password',
      tls: { enabled: true, ech: { enabled: true, config: ['AQ=='], query_server_name: {} } } },
    { type: 'vless', server: endpoint.server, server_port: 443, uuid, tls: { ech: { enabled: true, config: ['AQ=='] } } },
    { type: 'vless', server: endpoint.server, server_port: 443, uuid, tls: { reality: { enabled: true, public_key: 'key' } } },
    { type: 'vless', server: endpoint.server, server_port: 443, uuid, multiplex: { enabled: true } },
    { type: 'vless', server: endpoint.server, server_port: 443, uuid, packet_encoding: 'xudp' },
    { type: 'vless', server: endpoint.server, server_port: 443, uuid, udp_over_tcp: { enabled: true } },
  ];
  for (const outbound of invalid) {
    const parsed = parsePayload(JSON.stringify({ outbounds: [outbound] }));
    assert.deepEqual(parsed.nodes, [], JSON.stringify(outbound));
    assert.equal(parsed.errors.length, 1, JSON.stringify(outbound));
  }
  const extendedUtls = parsePayload(JSON.stringify({ outbounds: [{ type: 'vless', server: endpoint.server, server_port: 443, uuid,
    tls: { enabled: true, utls: { enabled: true, fingerprint: 'chrome', extra: true } } }] }));
  assert.deepEqual(extendedUtls.errors, []);
  assert.deepEqual(extendedUtls.nodes[0].detail['utls-opts'], { extra: true });
  assert.equal(toSingboxConfig([asNode(extendedUtls.nodes[0].detail)]).info.skipped, 1);
});

test('sing-box imports reject explicitly disabled mandatory TLS without changing neighboring nodes', () => {
  const neighbor = { type: 'http', tag: 'keep', server: endpoint.server, server_port: 443 };
  const credentials: Record<string, Record<string, string>> = {
    trojan: { password: 'synthetic-password' }, hysteria: { auth_str: 'synthetic-auth' },
    hysteria2: { password: 'synthetic-password' }, tuic: { uuid, password: 'synthetic-password' },
    anytls: { password: 'synthetic-password' },
  };
  for (const [type, fields] of Object.entries(credentials)) {
    const outbound = { type, server: endpoint.server, server_port: 443, ...fields,
      tls: { enabled: false } };
    const parsed = parsePayload(JSON.stringify({ outbounds: [outbound, neighbor] }));
    assert.equal(parsed.kind, 'singbox');
    assert.deepEqual(parsed.nodes.map(node => node.name), ['keep'], type);
    assert.deepEqual(parsed.errors, ['第 1 项 sing-box 出站配置无效'], type);
  }
  for (const outbound of [
    { type: 'trojan', password: 'synthetic-password' },
    { type: 'hysteria', auth_str: 'synthetic-auth' },
    { type: 'hysteria2', password: 'synthetic-password' },
    { type: 'tuic', uuid, password: 'synthetic-password' },
    { type: 'anytls', password: 'synthetic-password' },
  ]) {
    const parsed = parsePayload(JSON.stringify({ outbounds: [{ ...outbound,
      server: endpoint.server, server_port: 443, tls: { enabled: true } }] }));
    assert.deepEqual(parsed.errors, [], outbound.type);
    assert.equal(parsed.nodes[0].detail.tls, true, outbound.type);
  }
  const optional = parsePayload(JSON.stringify({ outbounds: [{ type: 'vless', server: endpoint.server,
    server_port: 443, uuid, tls: { enabled: false } }] }));
  assert.deepEqual(optional.errors, []);
  assert.notEqual(optional.nodes[0].detail.tls, true);
});

test('sing-box imports do not replace malformed falsy protocol and transport fields with defaults', () => {
  const base = { type: 'vless', server: endpoint.server, server_port: 443, uuid };
  for (const value of [false, 0]) {
    const outbounds = [
      { ...base, type: 'vmess', security: value },
      { ...base, flow: value },
      { ...base, type: 'tuic', password: 'synthetic-password', congestion_control: value },
      { ...base, type: 'tuic', password: 'synthetic-password', udp_relay_mode: value },
      { ...base, tls: { enabled: true, server_name: value } },
      { ...base, transport: { type: 'ws', path: value } },
      { ...base, transport: { type: 'ws', headers: value } },
      { ...base, transport: { type: 'grpc', service_name: value } },
      { ...base, transport: { type: 'http', path: value } },
      { ...base, transport: { type: 'http', host: value } },
      { type: 'hysteria', server: endpoint.server, server_port: 443, obfs: value },
    ];
    for (const outbound of outbounds) {
      const parsed = parsePayload(JSON.stringify({ outbounds: [outbound] }));
      assert.deepEqual(parsed.nodes, [], JSON.stringify(outbound));
      assert.deepEqual(parsed.errors, ['第 1 项 sing-box 出站配置无效'], JSON.stringify(outbound));
    }
  }
  const valid = parsePayload(JSON.stringify({ outbounds: [{ ...base, flow: '', tls: { enabled: true, server_name: '' },
    transport: { type: 'ws', path: '', headers: {} } }] }));
  assert.deepEqual(valid.errors, []);
  assert.equal(valid.nodes[0].detail['ws-opts'].path, '');
});

test('sing-box imports reject connection protections and extensions that cannot be retained', () => {
  const base = { type: 'vless', server: endpoint.server, server_port: 443, uuid };
  const outbounds = [
    ...['certificate_public_key_sha256', 'certificate', 'certificate_path', 'client_certificate',
      'client_certificate_path', 'client_key', 'client_key_path', 'min_version'].map(field =>
      ({ ...base, tls: { enabled: true, [field]: 'synthetic-protection' } })),
    { ...base, detour: 'required-upstream' },
    { ...base, transport: { type: 'ws', max_early_data: 1024, early_data_header_name: 'Sec-WebSocket-Protocol' } },
    { ...base, transport: { type: 'http', method: 'PUT' } },
    { ...base, transport: { type: 'grpc', permit_without_stream: true } },
    { type: 'hysteria', server: endpoint.server, server_port: 443, auth: 'c3ludGhldGlj' },
    { type: 'hysteria2', server: endpoint.server, server_port: 443, password: 'synthetic-password',
      obfs: { type: 'salamander', password: 'synthetic-obfs', 'future-protection': true } },
  ];
  const neighbor = { type: 'http', tag: 'keep', server: endpoint.server, server_port: 443 };
  for (const outbound of outbounds) {
    const parsed = parsePayload(JSON.stringify({ outbounds: [outbound, neighbor] }));
    assert.deepEqual(parsed.nodes.map(node => node.name), ['keep'], JSON.stringify(outbound));
    assert.deepEqual(parsed.errors, ['第 1 项 sing-box 出站配置无效'], JSON.stringify(outbound));
    assert.doesNotMatch(parsed.errors.join(' '), /synthetic|upstream|WebSocket/);
  }
  const nullOptions = parsePayload(JSON.stringify({ outbounds: [{ ...base, unused: null,
    tls: { enabled: true, certificate: null }, transport: { type: 'ws', max_early_data: null } }] }));
  assert.deepEqual(nullOptions.errors, []);
});

test('sing-box SOCKS imports never reinterpret SOCKS4 as SOCKS5', () => {
  const base = { type: 'socks', server: endpoint.server, server_port: 1080, username: 'reader', password: 'synthetic-password' };
  for (const version of ['4', '4a', 'invalid', 4, 5, false]) {
    const parsed = parsePayload(JSON.stringify({ outbounds: [{ ...base, version }] }));
    assert.deepEqual(parsed.nodes, [], String(version));
    assert.deepEqual(parsed.errors, ['第 1 项 sing-box 出站配置无效'], String(version));
  }
  for (const version of [undefined, '5']) {
    const parsed = parsePayload(JSON.stringify({ outbounds: [{ ...base, version }] }));
    assert.deepEqual(parsed.errors, []);
    assert.equal(parsed.nodes[0].detail.type, 'socks5');
    assert.equal(parsed.nodes[0].detail.password, base.password);
  }
});

test('sing-box ECH config arrays round-trip and unsupported protocol ECH remains visible', () => {
  const anytls = { type: 'anytls', server: endpoint.server, server_port: 443, password: 'synthetic-password',
    tls: { enabled: true, ech: { enabled: true, config: ['AQ==', 'Ag=='], query_server_name: 'resolver.example' } } };
  const parsedAnyTls = parsePayload(JSON.stringify({ outbounds: [anytls] }));
  assert.deepEqual(parsedAnyTls.errors, []);
  assert.deepEqual(parsedAnyTls.nodes[0].detail['ech-opts'], { enable: true, config: ['AQ==', 'Ag=='],
    'query-server-name': 'resolver.example' });
  const exported = toSingboxConfig([asNode(parsedAnyTls.nodes[0].detail)]);
  assert.equal(exported.info.proxy_count, 1);
  assert.equal(exported.config.outbounds.find(value => value.type === 'anytls')?.tls.ech.config.length, 2);

  const vless = { type: 'vless', server: endpoint.server, server_port: 443, uuid,
    tls: { enabled: true, ech: { enabled: true, config: ['AQ=='] } } };
  const parsedVless = parsePayload(JSON.stringify({ outbounds: [vless] }));
  assert.deepEqual(parsedVless.errors, []);
  assert.deepEqual(parsedVless.nodes[0].detail['ech-opts'], { enable: true, config: 'AQ==' });
  assert.equal(buildConfig([asNode(parsedVless.nodes[0].detail)]).info.proxy_count, 1);
  assert.equal(toSingboxConfig([asNode(parsedVless.nodes[0].detail)]).info.skipped, 1);
});

test('malformed TLS fingerprints are rejected by parsing and every converter', () => {
  const detail = { ...endpoint, type: 'vless', uuid, tls: true, 'client-fingerprint': { name: 'chrome' } };
  const parsed = parsePayload(JSON.stringify({ proxies: [{ ...detail, name: 'invalid-fingerprint' }] }));
  assert.deepEqual(parsed.nodes, []);
  assert.equal(parsed.errors.length, 1);
  assert.equal(buildConfig([asNode(detail)]).info.proxy_count, 0);
  assert.equal(toSingboxConfig([asNode(detail)]).info.proxy_count, 0);
  assert.equal(toLink(detail, 'invalid-fingerprint'), null);
});

test('AnyTLS exports refuse to drop unconverted certificate or transport protection', () => {
  const detail = { ...endpoint, type: 'anytls', password: 'synthetic-password' };
  for (const patch of [{ 'name-cert-verify': 'pinned.example.test' }, { fingerprint: 'synthetic-sha256' },
    { certificate: 'synthetic-client-cert' }, { 'shadow-tls-opts': { password: 'synthetic-layer-password' } },
    { network: 'ws', 'ws-opts': { path: '/synthetic-path' } }]) {
    const node = { ...detail, ...patch };
    assert.equal(toSingboxConfig([asNode(node)]).info.skipped, 1);
    assert.equal(toLink(node, 'synthetic'), null);
  }
});

test('AnyTLS invalid ECH PEM is skipped while complete PEM is normalized', () => {
  const detail = { ...endpoint, type: 'anytls', password: 'synthetic-password' };
  for (const config of ['-----BEGIN ECH CONFIGS-----\nbm9uZW1wdHk=',
    '-----BEGIN ECH CONFIGS-----\nnot#base64\n-----END ECH CONFIGS-----',
    '-----BEGIN ECH CONFIGS-----\n\n-----END ECH CONFIGS-----']) {
    assert.equal(toSingboxConfig([asNode({ ...detail, 'ech-opts': { enable: true, config } })]).info.skipped, 1);
  }
  const pem = '-----BEGIN ECH CONFIGS-----\nc3ludGhldGljLWVjaC1jb25maWc=\n-----END ECH CONFIGS-----';
  const { config, info } = toSingboxConfig([asNode({ ...detail, 'ech-opts': { enable: true, config: pem } })]);
  assert.equal(info.skipped, 0);
  assert.equal(config.outbounds.find(value => value.type === 'anytls')?.tls.ech.config[0], pem);
});

test('xhttp share links preserve connection-specific options', () => {
  const detail = { ...endpoint, type: 'vless', uuid, network: 'xhttp',
    'xhttp-opts': { path: '/synthetic-path', host: 'tls.example.test', mode: 'packet-up', extra: { xPaddingBytes: '100-200' } } };
  const link = toLink(detail, 'xhttp sample');
  assert.ok(link);
  assert.deepEqual(parseURI(link)?.detail['xhttp-opts'], detail['xhttp-opts']);
  assert.equal(exportLinks([asNode(detail)]).proxy_count, 1);
  assert.equal(toSingboxConfig([asNode(detail)]).info.skipped, 1);
  assert.deepEqual(buildConfig([asNode(detail)]).config.proxies[0]['xhttp-opts'], detail['xhttp-opts']);
});

test('unsupported URI transports are rejected instead of importing incomplete nodes', () => {
  for (const network of ['httpupgrade', 'synthetic-future-transport']) {
    const link = `vless://${uuid}@example.com:443?security=tls&type=${network}&path=%2Frequired&host=front.example.invalid&mode=packet-up`;
    assert.equal(parseURI(link), null, network);
    for (const value of [link, Buffer.from(link).toString('base64')]) {
      const result = parsePayload(value);
      assert.equal(result.nodes.length, 0, network);
      assert.equal(result.errors.length, 1, network);
      assert.match(result.errors[0], /第 1 行链接无法解析.*Clash YAML/, network);
      assert.doesNotMatch(result.errors[0], new RegExp(uuid), 'diagnostics must not expose credentials');
    }
  }
  const vmess = 'vmess://' + Buffer.from(JSON.stringify({ add: endpoint.server, port: 443, id: uuid,
    net: 'xhttp', path: '/required', host: 'front.example.invalid' })).toString('base64');
  assert.equal(parseURI(vmess), null);
  assert.match(parsePayload(vmess).errors[0], /Clash YAML/);
});

test('plain and Base64 mixed feeds import XHTTP while retaining supported nodes', () => {
  const valid = 'trojan://synthetic@example.com:443#supported';
  const unsupported = (path: string) => `vless://${uuid}@example.com:443?type=xhttp&path=${path}&mode=packet-up`;
  const input = [valid, unsupported('/first'), unsupported('/second')].join('\n');
  for (const value of [input, Buffer.from(input).toString('base64')]) {
    const result = parsePayload(value);
    assert.equal(result.nodes.length, 3);
    assert.equal(result.nodes[0].detail.type, 'trojan');
    assert.deepEqual(result.errors, []);
    assert.equal(result.nodes[1].detail['xhttp-opts'].path, '/first');
    assert.equal(result.nodes[2].detail['xhttp-opts'].path, '/second');
  }
});

test('complete XHTTP Clash imports retain their options and distinct identities', async () => {
  const proxies = ['/first', '/second'].map(path => ({ ...endpoint, type: 'vless', uuid, name: 'synthetic-xhttp',
    tls: true, network: 'xhttp', 'xhttp-opts': { path, host: 'front.example.invalid', mode: 'packet-up',
      extra: { xPaddingBytes: '100-200' } } }));
  const parsed = parsePayload(JSON.stringify({ proxies }));
  assert.deepEqual(parsed.errors, []);
  assert.equal(parsed.nodes.length, 2);
  assert.notEqual(await fingerprint(parsed.nodes[0].detail), await fingerprint(parsed.nodes[1].detail));
  assert.deepEqual(buildConfig(parsed.nodes.map(node => asNode(node.detail))).config.proxies
    .map(proxy => proxy['xhttp-opts']), proxies.map(proxy => proxy['xhttp-opts']));
});

test('XHTTP URI defaults, encoded extra and uppercase transport round-trip', async () => {
  const extra = { xPaddingBytes: '100-200', headers: { 'X-Synthetic': '中文 + % /' }, nested: { value: true } };
  for (const mode of ['auto', 'packet-up', 'stream-up', 'stream-one']) {
    const query = new URLSearchParams({ type: 'XHTTP', path: '/路径 + %', host: 'front.example.invalid', mode,
      extra: JSON.stringify(extra), security: 'tls' });
    const parsed = parseURI(`vless://${uuid}@example.com:443?${query}#测试`)!;
    assert.ok(parsed);
    assert.deepEqual(parsed.detail['xhttp-opts'].extra, extra);
    const exported = toLink(parsed.detail, parsed.name);
    assert.ok(exported);
    assert.equal(await fingerprint(parseURI(exported)!.detail), await fingerprint(parsed.detail));
  }
  assert.deepEqual(parseURI(`vless://${uuid}@example.com?type=xhttp`)?.detail['xhttp-opts'], { path: '/', mode: 'auto' });
  for (const query of ['mode=invalid', 'extra=', 'extra=%5B%5D', 'extra=null', 'extra=%7Bbroken',
    'mode=auto&mode=packet-up', 'path=%2Fa&path=%2Fb']) {
    const parsed = parsePayload(`vless://${uuid}@example.com?type=xhttp&${query}`);
    assert.equal(parsed.nodes.length, 0, query);
    assert.match(parsed.errors[0], /XHTTP/);
    assert.doesNotMatch(parsed.errors[0], new RegExp(uuid));
  }
  assert.equal(parseURI('vless://example.com?type=xhttp'), null);
  const extended = { ...endpoint, type: 'vless', uuid, network: 'xhttp', 'xhttp-opts': { 'future-option': true } };
  assert.equal(toLink(extended, 'synthetic'), null);
});

for (const protocol of protocols) {
  test(`${protocol.type}: display, field order and parser defaults keep the same identity`, async () => {
    const detail = { ...endpoint, ...protocol };
    const reordered = Object.fromEntries(Object.entries(detail).reverse());
    assert.equal(await fingerprint(detail), await fingerprint({
      ...reordered, name: 'different display name', udp: true, network: 'tcp', 'skip-cert-verify': false,
    }));
  });
}

for (const protocol of protocols.slice(0, 9)) {
  test(`${protocol.type}: equivalent share-link imports retain the same fingerprint`, async () => {
    const detail = { ...endpoint, ...protocol };
    const link = toLink(detail, 'synthetic round trip');
    assert.ok(link);
    const parsed = parseURI(link);
    assert.ok(parsed);
    assert.equal(await fingerprint(detail), await fingerprint(parsed.detail));
  });
}

for (const type of ['vless', 'vmess', 'http', 'socks5']) {
  test(`${type}: TLS on/off produces a distinct identity`, async () => {
    const detail = { ...endpoint, type, uuid, username: 'test' };
    assert.notEqual(await fingerprint({ ...detail, tls: false }), await fingerprint({ ...detail, tls: true }));
    assert.equal(await fingerprint(detail), await fingerprint({ ...detail, tls: false }));
  });
}

for (const type of ['trojan', 'hysteria', 'hysteria2', 'tuic', 'anytls']) {
  test(`${type}: implicit TLS is equivalent to explicit TLS`, async () => {
    const detail = { ...endpoint, type, uuid, password: 'synthetic-password' };
    assert.equal(await fingerprint(detail), await fingerprint({ ...detail, tls: true }));
  });
}

test('TLS certificate policy and client fingerprint remain part of the identity', async () => {
  const detail = { ...endpoint, type: 'vless', uuid, tls: true };
  assert.notEqual(await fingerprint(detail), await fingerprint({ ...detail, 'skip-cert-verify': true }));
  assert.notEqual(await fingerprint(detail), await fingerprint({ ...detail, 'client-fingerprint': 'chrome' }));
  assert.equal(await fingerprint({ ...detail, sni: 'tls.example.com' }), await fingerprint({ ...detail, servername: 'tls.example.com' }));
});

test('VMess alterId default is normalized but different values stay distinct', async () => {
  const detail = { ...endpoint, type: 'vmess', uuid };
  assert.equal(await fingerprint(detail), await fingerprint({ ...detail, alterId: 0, cipher: 'auto' }));
  assert.equal(await fingerprint({ ...detail, alterId: '64' }), await fingerprint({ ...detail, alterId: 64 }));
  assert.notEqual(await fingerprint({ ...detail, alterId: 0 }), await fingerprint({ ...detail, alterId: 64 }));
});

test('Snell version, TUIC options and future connection fields are not dropped', async () => {
  const snell = { ...endpoint, type: 'snell', psk: 'synthetic-password' };
  assert.notEqual(await fingerprint({ ...snell, version: 2 }), await fingerprint({ ...snell, version: 3 }));
  const tuic = { ...endpoint, type: 'tuic', uuid, password: 'synthetic-password' };
  assert.notEqual(await fingerprint({ ...tuic, 'udp-relay-mode': 'native' }), await fingerprint({ ...tuic, 'udp-relay-mode': 'quic' }));
  assert.notEqual(await fingerprint({ ...tuic, 'congestion-controller': 'bbr' }), await fingerprint({ ...tuic, 'congestion-controller': 'cubic' }));
  assert.notEqual(await fingerprint(tuic), await fingerprint({ ...tuic, 'dialer-proxy': 'other-node' }));
});

test('all WebSocket headers and Reality connection fields participate in identity', async () => {
  const detail = { ...endpoint, type: 'vless', uuid, tls: true, network: 'ws' };
  assert.equal(await fingerprint(detail), await fingerprint({ ...detail, 'ws-opts': { path: '/', headers: {} } }));
  assert.notEqual(await fingerprint(detail), await fingerprint({ ...detail, 'ws-opts': { headers: { 'X-Custom': 'value' } } }));
  assert.notEqual(await fingerprint(detail), await fingerprint({ ...detail, 'reality-opts': { 'public-key': 'synthetic-key' } }));
});

test('SS obfs URI exports SIP003 plugin names and option keys for sing-box', () => {
  const parsed = parseURI('ss://YWVzLTEyOC1nY206cGFzcw==@example.com:443?plugin=obfs-local%3Bobfs%3Dhttp%3Bobfs-host%3Dcdn.example.com#obfs');
  assert.ok(parsed);
  const { config } = toSingboxConfig([asNode(parsed.detail)]);
  const outbound = config.outbounds.find(value => value.type === 'shadowsocks');
  assert.ok(outbound);
  assert.equal(outbound.plugin, 'obfs-local');
  assert.equal(outbound.plugin_opts, 'obfs=http;obfs-host=cdn.example.com');
  assert.deepEqual(parseURI(toLink(parsed.detail, 'round trip')!)?.detail, parsed.detail);
});

test('plugin boolean flags stay bare and explicit false values stay explicit', () => {
  const detail = { ...endpoint, type: 'ss', cipher: 'aes-128-gcm', password: 'synthetic-password',
    plugin: 'v2ray-plugin', 'plugin-opts': { tls: true, mux: false, host: 'cdn.example.com' } };
  const outbound = toSingboxConfig([asNode(detail)]).config.outbounds.find(value => value.type === 'shadowsocks');
  assert.equal(outbound?.plugin, 'v2ray-plugin');
  assert.equal(outbound?.plugin_opts, 'tls;mux=false;host=cdn.example.com');
  const plugin = new URL(toLink(detail, 'test')!).searchParams.get('plugin');
  assert.equal(plugin, 'v2ray-plugin;tls;mux=false;host=cdn.example.com');
});

test('Clash obfs plugin options retain boolean values in SIP003 exports', () => {
  const detail = { ...endpoint, type: 'ss', cipher: 'aes-128-gcm', password: 'synthetic-password',
    plugin: 'obfs', 'plugin-opts': { mode: 'http', host: 'cdn.example.com', flag: true, other: false } };
  const outbound = toSingboxConfig([asNode(detail)]).config.outbounds.find(value => value.type === 'shadowsocks');
  assert.equal(outbound?.plugin, 'obfs-local');
  assert.equal(outbound?.plugin_opts, 'obfs=http;obfs-host=cdn.example.com;obfs-flag;obfs-other=false');
});

test('obfs-local options with an obfs key survive URI export and import', () => {
  const detail = { ...endpoint, type: 'ss', cipher: 'aes-128-gcm', password: 'synthetic-password', plugin: 'obfs',
    'plugin-opts': { mode: 'http', obfs: 'tls' } };
  const parsed = parseURI(toLink(detail, 'round trip')!);
  assert.deepEqual(parsed?.detail['plugin-opts'], detail['plugin-opts']);
  const output = toSingboxConfig([asNode(detail)]);
  assert.equal(output.info.proxy_count, 1);
  const imported = parsePayload(JSON.stringify(output.config));
  assert.deepEqual(imported.errors, []);
  assert.deepEqual(imported.nodes[0].detail['plugin-opts'], detail['plugin-opts']);
});

test('Shadowsocks plugin options must be a valid map attached to a plugin', () => {
  const base = { ...endpoint, type: 'ss', cipher: 'aes-128-gcm', password: 'synthetic-password' };
  const invalid = [
    { 'plugin-opts': 'tls' },
    { 'plugin-opts': 1 },
    { 'plugin-opts': ['tls'] },
    { 'plugin-opts': { tls: true } },
    { plugin: 'v2ray-plugin', 'plugin-opts': 'tls' },
    { plugin: 'v2ray-plugin', 'plugin-opts': 1 },
    { plugin: 'v2ray-plugin', 'plugin-opts': ['tls'] },
    { plugin: '', 'plugin-opts': { tls: true } },
  ];
  for (const fields of invalid) {
    const detail = { ...base, ...fields };
    assert.throws(() => normalizeNode(detail), /插件选项无效/);
    const parsed = parsePayload(JSON.stringify({ proxies: [{ ...detail, name: 'invalid-plugin-options' }] }));
    assert.deepEqual(parsed.nodes, []);
    assert.equal(parsed.errors.length, 1);
    const node = asNode(detail);
    assert.equal(buildConfig([node]).info.proxy_count, 0);
    assert.equal(toSingboxConfig([node]).info.proxy_count, 0);
    assert.equal(toLink(detail, node.name), null);
    for (const format of ['clash', 'mihomo', 'singbox', 'links', 'base64'] as const) {
      assert.equal(diagnoseExportCompatibility({ id: node.id, detail }, format).status, 'unsupported', format);
    }
  }
  assert.doesNotThrow(() => normalizeNode({ ...base, plugin: 'v2ray-plugin', 'plugin-opts': { tls: true, mux: false, retries: 2 } }));
});

test('Clash round trips plugin values that cannot be encoded as SIP003', async () => {
  const base = { ...endpoint, type: 'ss', cipher: 'aes-128-gcm', password: 'synthetic-password' };
  for (const fields of [
    { plugin: 'bad;tls' },
    { plugin: 'v2ray-plugin', 'plugin-opts': { host: 'cdn.example;tls' } },
    { plugin: 'v2ray-plugin', 'plugin-opts': { 'host=tls': 'cdn.example' } },
    { plugin: 'v2ray-plugin', 'plugin-opts': { host: { value: 'cdn.example' } } },
    { plugin: 'v2ray-plugin', 'plugin-opts': { host: ['cdn.example'] } },
  ]) {
    const detail = { ...base, ...fields };
    const node = asNode(detail);
    assert.deepEqual(normalizeNode(detail).detail, detail);
    const clash = buildConfig([node]);
    assert.equal(clash.info.proxy_count, 1);
    assert.deepEqual(clash.config.proxies[0], { ...detail, name: node.name });
    const parsed = parsePayload(configYAML(clash.config));
    assert.deepEqual(parsed.errors, []);
    assert.equal(parsed.nodes.length, 1);
    assert.deepEqual(parsed.nodes[0].detail, detail);
    assert.equal(await fingerprint(parsed.nodes[0].detail), await fingerprint(detail));
    assert.equal(toLink(detail, node.name), null);
    assert.equal(toSingboxConfig([node]).info.skipped, 1);
    for (const format of ['clash', 'mihomo'] as const) {
      assert.equal(diagnoseExportCompatibility({ id: node.id, detail }, format).status, 'lossless', format);
    }
    for (const format of ['singbox', 'links', 'base64'] as const) {
      assert.equal(diagnoseExportCompatibility({ id: node.id, detail }, format).status, 'unsupported', format);
    }
  }
});

test('non-obfs plugins keep their own option names when parsed', () => {
  const parsed = parseURI('ss://YWVzLTEyOC1nY206cGFzcw==@example.com:443?plugin=v2ray-plugin%3Bobfs%3Dhttp%3Btls#test');
  assert.equal(parsed?.detail.plugin, 'v2ray-plugin');
  assert.deepEqual(parsed?.detail['plugin-opts'], { obfs: 'http', tls: true });
});

test('sing-box Shadowsocks plugin options import as Clash SIP003 maps', async () => {
  const output = { type: 'shadowsocks', tag: 'obfs', server: endpoint.server, server_port: endpoint.port,
    method: 'aes-128-gcm', password: 'synthetic-password', plugin: 'obfs-local',
    plugin_opts: 'obfs=http;obfs-host=cdn.example.com;obfs-flag;obfs-other=false' };
  const parsed = parsePayload(JSON.stringify({ outbounds: [output] }));
  assert.deepEqual(parsed.errors, []);
  assert.deepEqual(parsed.nodes[0].detail, { type: 'ss', server: endpoint.server, port: endpoint.port,
    cipher: output.method, password: output.password, plugin: 'obfs',
    'plugin-opts': { mode: 'http', host: 'cdn.example.com', flag: true, other: 'false' } });
  assert.equal(await fingerprint(parsed.nodes[0].detail), await fingerprint({ type: 'ss', server: endpoint.server, port: endpoint.port,
    cipher: output.method, password: output.password, plugin: 'obfs',
    'plugin-opts': { mode: 'http', host: 'cdn.example.com', flag: true, other: false } }));
  const exported = toSingboxConfig([asNode(parsed.nodes[0].detail)]).config.outbounds.find(value => value.type === 'shadowsocks');
  assert.equal(exported?.plugin, 'obfs-local');
  assert.equal(exported?.plugin_opts, output.plugin_opts);
});

test('URI round trips normalize scalar/list transport options and SIP003 value types', async () => {
  const details = [
    { ...endpoint, type: 'vless', uuid, network: 'http', 'http-opts': { path: '/path', headers: { Host: 'front.example.com' } } },
    { ...endpoint, type: 'trojan', password: 'synthetic-password', network: 'h2', 'h2-opts': { path: '/path', host: 'front.example.com' } },
    { ...endpoint, type: 'vless', uuid, network: 'http' },
    { ...endpoint, type: 'trojan', password: 'synthetic-password', network: 'h2' },
    { ...endpoint, type: 'vless', uuid, network: 'http', 'http-opts': { path: '', headers: { Host: [] } } },
    { ...endpoint, type: 'ss', cipher: 'aes-128-gcm', password: 'synthetic-password', plugin: 'v2ray-plugin',
      'plugin-opts': { tls: true, mux: false, retries: 2 } },
  ];
  for (const detail of details) {
    const link = toLink(detail, 'round-trip');
    assert.ok(link, detail.type);
    const parsed = parseURI(link);
    assert.ok(parsed, detail.type);
    assert.equal(await fingerprint(detail), await fingerprint(parsed.detail), detail.type);
  }
});

for (const encoded of [false, true]) {
  test(`malformed nonempty subscription lines are reported (${encoded ? 'Base64' : 'plain'})`, () => {
    const content = '# comment\n\nss://YWVzLTEyOC1nY206cGFzcw==@example.com:443#valid\ntrojan:/broken\ngarbage';
    const result = parsePayload(encoded ? Buffer.from(content).toString('base64') : content);
    assert.equal(result.nodes.length, 1);
    assert.equal(result.errors.length, 2);
    assert.match(result.errors[0], /第 4 行/);
    assert.match(result.errors[1], /第 5 行/);
  });
}

test('VLESS security and transport parameter values are case-insensitive', () => {
  const parsed = parseURI('vless://synthetic-uuid@example.com:443?security=REALITY&type=WS&pbk=synthetic-key&sid=ab12#case');
  assert.ok(parsed);
  assert.equal(parsed.detail.tls, true);
  assert.equal(parsed.detail.network, 'ws');
  assert.deepEqual(parsed.detail['reality-opts'], { 'public-key': 'synthetic-key', 'short-id': 'ab12' });
});

test('line input rejects excessive line counts before URI parsing', () => {
  const input = 'proxies:\n' + ('#\n'.repeat(MAX_IMPORT_LINES)) + 'trojan://pw@example.com:443';
  assert.throws(() => parsePayload(input), new RegExp(`超过 ${MAX_IMPORT_LINES} 行限制`));
});

test('single oversized lines are rejected before URI parsing', () => {
  const input = 'proxies: ' + 'x'.repeat(MAX_IMPORT_LINE_LENGTH);
  assert.throws(() => parsePayload(input), new RegExp(`超过 ${MAX_IMPORT_LINE_LENGTH} 字符限制`));
});

test('single line length limit accepts exactly 256 KiB and rejects the next character', () => {
  const prefix = 'trojan://pw@example.com:443#';
  const atLimit = prefix + 'n'.repeat(MAX_IMPORT_LINE_LENGTH - prefix.length);
  assert.equal(atLimit.length, MAX_IMPORT_LINE_LENGTH);
  assert.equal(parsePayload(atLimit).nodes.length, 1);

  const overLimit = atLimit + 'n';
  assert.throws(() => parsePayload(overLimit), new RegExp(`超过 ${MAX_IMPORT_LINE_LENGTH} 字符限制`));
});

test('sing-box and VMess JSON reject duplicate keys at every nesting level', () => {
  const singbox = JSON.stringify({ outbounds: [{ type: 'trojan', server: 'edge.example.invalid', server_port: 443, password: 'pw', tls: { enabled: true } }] })
    .replace('"server":"edge.example.invalid"', '"server":"edge.example.invalid","server":"shadow.example.invalid"');
  assert.equal(parsePayload(singbox).nodes.length, 0);

  const vmess = Buffer.from('{"add":"edge.example.invalid","port":443,"id":"synthetic-uuid","add":"shadow.example.invalid"}').toString('base64');
  assert.equal(parseURI(`vmess://${vmess}`), null);
  assert.equal(parsePayload(`vmess://${vmess}`).nodes.length, 0);
});

test('structured JSON rejects pathological nesting before parser expansion', () => {
  const nested = '{"outbounds":[' + '[\n'.repeat(65) + ']\n'.repeat(65) + ']}';
  assert.equal(parsePayload(nested).nodes.length, 0);
});

test('sing-box imports enforce the shared 5000-node limit', () => {
  const outbound = { type: 'http', server: 'x', server_port: 1 };
  assert.throws(() => parsePayload(JSON.stringify({ outbounds: Array.from({ length: 5001 }, () => outbound) })), /最多导入 5000 个节点/);
});

test('Clash YAML rejects the 5001st proxy before expanding aliases', () => {
  const proxies = ['  - &p {name: n0, type: trojan, server: example.com, port: 443, password: pw}',
    ...Array.from({ length: 5000 }, () => '  - *p')];
  assert.throws(() => parsePayload(`proxies:\n${proxies.join('\n')}`), /最多导入 5000 个节点/);
});

test('5000 URI lines remain within the import limit', () => {
  const link = 'trojan://pw@example.com:443';
  assert.equal(parsePayload(Array.from({ length: 5000 }, () => link).join('\n')).nodes.length, 5000);
});

test('Base64 subscriptions with 5000 nodes remain within the import limit', () => {
  const link = 'trojan://pw@example.com:443';
  const encoded = Buffer.from(Array.from({ length: 5000 }, () => link).join('\n')).toString('base64');
  assert.equal(parsePayload(encoded).nodes.length, 5000);
});

test('URI lists stop on the 5001st valid node', () => {
  const link = 'trojan://pw@example.com:443';
  assert.throws(() => parsePayload(Array.from({ length: 5001 }, () => link).join('\n')), /最多导入 5000 个节点/);
});
