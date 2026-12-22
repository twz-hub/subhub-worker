import assert from 'node:assert/strict';
import test from 'node:test';
import { diagnoseExportCompatibility, EXPORT_COMPATIBILITY_FORMATS } from '../src/export-compatibility-v2.ts';
import { buildConfig, configYAML, exportLinks, toSingboxConfig } from '../src/exporter.ts';
import { fingerprint, parsePayload } from '../src/parser.ts';
import { checkExportPage } from '../src/export-preflight.ts';
import type { NodeRecord } from '../src/types.ts';

const detail = { type: 'vless', server: 'edge.example.invalid', port: 443,
  uuid: '11111111-1111-4111-8111-111111111111', tls: true, network: 'ws', sni: 'tls.example.invalid',
  'ws-opts': { path: '/client?source=matrix', headers: { Host: 'cdn.example.invalid' } } };
const node = { id: 'matrix', name: 'Matrix node', detail, type: detail.type, server: detail.server, port: detail.port,
  disabled: false, pinned: false, status: 'unknown', country: 'OTHER', node_group: '' } as NodeRecord;

function assertLossless(format: typeof EXPORT_COMPATIBILITY_FORMATS[number]) {
  const report = diagnoseExportCompatibility({ id: node.id, detail }, format);
  assert.equal(report.status, 'lossless', format);
  assert.deepEqual(report.droppedFields, [], format);
  assert.equal(report.missingCredentialCount, 0, format);
}

function singboxClientRoundTrip(value: unknown) {
  const config = JSON.parse(JSON.stringify(value)) as { outbounds?: Array<Record<string, any>> };
  const outbound = config.outbounds?.find(item => item.type === 'vless');
  assert.ok(outbound);
  return { detail: { type: outbound.type, server: outbound.server, port: outbound.server_port,
    uuid: outbound.uuid, tls: outbound.tls?.enabled, sni: outbound.tls?.server_name,
    network: outbound.transport?.type,
    'ws-opts': { path: outbound.transport?.path, headers: outbound.transport?.headers } } };
}

test('Clash format round-trips through the subscription parser', async () => {
  assertLossless('clash');
  const output = configYAML(buildConfig([node]).config);
  const parsed = parsePayload(output);
  assert.equal(parsed.kind, 'clash');
  assert.deepEqual(parsed.errors, []);
  assert.equal(await fingerprint(parsed.nodes[0].detail), await fingerprint(detail));
});

test('Mihomo format round-trips through its Clash-compatible subscription parser', async () => {
  assertLossless('mihomo');
  const output = configYAML(buildConfig([node]).config);
  const parsed = parsePayload(output);
  assert.equal(parsed.kind, 'clash');
  assert.deepEqual(parsed.errors, []);
  assert.equal(await fingerprint(parsed.nodes[0].detail), await fingerprint(detail));
});

test('links format round-trips through the link importer', async () => {
  assertLossless('links');
  const output = exportLinks([node], false, false);
  const parsed = parsePayload(output.text);
  assert.equal(output.proxy_count, 1);
  assert.equal(output.skipped, 0);
  assert.equal(parsed.kind, 'links');
  assert.deepEqual(parsed.errors, []);
  assert.equal(await fingerprint(parsed.nodes[0].detail), await fingerprint(detail));
});

test('base64 format round-trips through the base64 importer', async () => {
  assertLossless('base64');
  const output = exportLinks([node], false, true);
  const parsed = parsePayload(output.text);
  assert.equal(output.proxy_count, 1);
  assert.equal(output.skipped, 0);
  assert.equal(parsed.kind, 'base64');
  assert.deepEqual(parsed.errors, []);
  assert.equal(await fingerprint(parsed.nodes[0].detail), await fingerprint(detail));
});

test('sing-box format round-trips through the sing-box client JSON model', async () => {
  assertLossless('singbox');
  assert.deepEqual([...EXPORT_COMPATIBILITY_FORMATS].sort(), ['base64', 'clash', 'links', 'mihomo', 'singbox']);
  const singbox = toSingboxConfig([node]);
  assert.equal(singbox.info.skipped, 0);
  assert.deepEqual(await fingerprint(singboxClientRoundTrip(singbox.config).detail), await fingerprint(detail));
});

test('preflight reimports mixed transport pages with pinned ordering and reports explicit UDP loss', () => {
  const settings = { exclude_dead_in_sub: false, clash_dns: true };
  const grpc = { ...node, id: 'grpc', pinned: true, detail: { type: 'trojan', password: 'encoded + #',
    server: 'test.invalid', port: 443, network: 'grpc', 'grpc-opts': { 'grpc-service-name': 'service' } } };
  const udp = { ...node, id: 'udp', detail: { ...detail, udp: false } };
  for (const format of EXPORT_COMPATIBILITY_FORMATS) {
    const checks = checkExportPage([node, grpc, udp], format, settings);
    assert.deepEqual(checks.slice(0, 2).map(check => check.status), ['verified', 'verified'], format);
    if (format === 'clash' || format === 'mihomo') assert.equal(checks[2].status, 'verified');
    else assert.deepEqual(checks[2], { id: 'udp', status: 'lossy', codes: ['FIELDS_NOT_ENCODABLE'], fields: ['udp'] });
  }
});

test('preflight rejects missing credentials and sanitizes user-defined field names without masking neighboring checks', () => {
  const invalid = { ...node, id: 'invalid', detail: { ...detail, uuid: '' } };
  const unsupported = { ...node, id: 'unsupported', detail: { ...detail, PRIVATE_MARKER: 'PRIVATE_VALUE' } };
  const checks = checkExportPage([invalid, unsupported, node], 'links', { exclude_dead_in_sub: false, clash_dns: false });
  assert.deepEqual(checks.map(check => check.status), ['blocked', 'blocked', 'verified']);
  assert.ok(checks[0].codes.includes('AUTHENTICATION_FIELD_EMPTY'));
  assert.doesNotMatch(JSON.stringify(checks), /PRIVATE|example\.invalid|11111111/);
});

const settings = { exclude_dead_in_sub: false, clash_dns: false };
const convertedFormats = ['singbox', 'links', 'base64'] as const;

function matrixNode(id: string, fields: Record<string, any>): NodeRecord {
  const nextDetail = { server: detail.server, port: detail.port, ...fields };
  return { ...node, id, name: `Matrix ${id}`, detail: nextDetail, type: fields.type };
}

function assertVerified(nodes: NodeRecord[], format: typeof EXPORT_COMPATIBILITY_FORMATS[number]) {
  const snapshot = structuredClone(nodes);
  for (const item of nodes) assert.equal(diagnoseExportCompatibility(item, format).status, 'lossless', `${format}/${item.id}`);
  const checks = checkExportPage(nodes, format, settings);
  assert.deepEqual(checks, nodes.map(item => ({ id: item.id, status: 'verified', codes: [], fields: [] })), format);
  assert.deepEqual(nodes, snapshot, format);
}

for (const type of ['vmess', 'vless', 'trojan']) {
  test(`${type}: sing-box preflight recognizes H2 and HTTP transport representations without changing global identity`, async () => {
    const nodes = [undefined, { path: '/client', host: 'cdn.example.invalid' },
      { path: ['/client'], host: ['first.example.invalid', 'second.example.invalid'] }, { path: '', host: [] }]
      .map((options, index) => matrixNode(`h2-${index}`, { type, tls: true, network: 'h2',
        ...(type === 'trojan' ? { password: 'synthetic-password' } : { uuid: detail.uuid }),
        ...(options === undefined ? {} : { 'h2-opts': options }) }));
    assertVerified(nodes, 'singbox');
    const parsed = parsePayload(JSON.stringify(toSingboxConfig(nodes).config));
    assert.deepEqual(parsed.errors, []);
    for (const [index, item] of nodes.entries()) {
      assert.equal(parsed.nodes[index].detail.network, 'http');
      assert.notEqual(await fingerprint(item.detail), await fingerprint(parsed.nodes[index].detail));
    }
  });
}

test('link exports reject H2 and HTTP hosts containing the list delimiter', () => {
  const nodes = [
    matrixNode('h2-host-string', { type: 'vless', uuid: detail.uuid, network: 'h2', 'h2-opts': { host: 'edge.example,other.example' } }),
    matrixNode('h2-host-list', { type: 'vless', uuid: detail.uuid, network: 'h2', 'h2-opts': { host: ['edge.example,other.example'] } }),
    matrixNode('http-host-string', { type: 'vless', uuid: detail.uuid, network: 'http', 'http-opts': { headers: { Host: 'edge.example,other.example' } } }),
    matrixNode('http-host-list', { type: 'vless', uuid: detail.uuid, network: 'http', 'http-opts': { headers: { Host: ['edge.example,other.example'] } } }),
  ];
  for (const format of ['links', 'base64'] as const) {
    for (const item of nodes) {
      assert.equal(diagnoseExportCompatibility(item, format).status, 'unsupported', `${format}/${item.id}`);
      assert.equal(exportLinks([item], false, format === 'base64').proxy_count, 0, `${format}/${item.id}`);
      const check = checkExportPage([item], format, settings)[0];
      assert.equal(check.status, 'blocked', `${format}/${item.id}`);
      assert.ok(check.codes.includes('FIELDS_NOT_ENCODABLE'), `${format}/${item.id}`);
    }
  }

  const supported = matrixNode('h2-host-list', { type: 'vless', uuid: detail.uuid, network: 'h2',
    'h2-opts': { host: ['edge.example', 'other.example'] } });
  assert.equal(diagnoseExportCompatibility(supported, 'links').status, 'lossless');
  assert.equal(exportLinks([supported]).proxy_count, 1);
});

test('Hysteria preflight compares exact byte bandwidths and limits omitted defaults to sing-box', async () => {
  const nodes = [
    matrixNode('omitted', { type: 'hysteria' }),
    matrixNode('units', { type: 'hysteria', up: '640 KBps', down: '30 Mbps' }),
    matrixNode('integral', { type: 'hysteria', up: '125 KBps', down: '2 Gbps' }),
    matrixNode('large', { type: 'hysteria', up: '18446744073709551615 Bps', down: '131072 bps' }),
  ];
  assertVerified(nodes, 'singbox');
  for (const format of ['links', 'base64'] as const) {
    assertVerified([nodes[0], nodes[2]], format);
    assert.equal(checkExportPage([nodes[1]], format, settings)[0].status, 'blocked');
  }
  const parsed = parsePayload(JSON.stringify(toSingboxConfig([nodes[0]]).config));
  assert.equal(parsed.nodes[0].detail.up, 100);
  assert.equal(parsed.nodes[0].detail.down, 100);
  assert.notEqual(await fingerprint(nodes[0].detail), await fingerprint(parsed.nodes[0].detail));
  assert.notEqual(await fingerprint(nodes[0].detail), await fingerprint({ ...nodes[0].detail, up: 101, down: 100 }));
  assertVerified(nodes, 'clash');
  assertVerified(nodes, 'mihomo');
});

test('sing-box preflight reports bit rates that cannot be represented as whole bytes', () => {
  const node = matrixNode('fractional-bit-rate', { type: 'hysteria', up: '131073 bps', down: '30 Mbps' });
  assert.deepEqual(checkExportPage([node], 'singbox', settings)[0],
    { id: node.id, status: 'lossy', codes: ['FIELDS_NOT_ENCODABLE'], fields: ['up'] });
  const exported = toSingboxConfig([node]).config.outbounds.find(item => item.type === 'hysteria');
  assert.ok(exported);
  assert.equal(exported.up, undefined);
  assert.equal(exported.up_mbps, undefined);
  assert.equal(exported.down_mbps, 30);
});

test('sing-box preflight treats enabled UDP as the target default without accepting an explicit disabled policy', () => {
  const parsed = parsePayload(`vless://${detail.uuid}@${detail.server}:443?security=tls`);
  assert.equal(parsed.nodes[0].detail.udp, true);
  const imported = matrixNode('udp-default', parsed.nodes[0].detail);
  assertVerified([imported], 'singbox');
  const disabled = { ...imported, id: 'udp-disabled', detail: { ...imported.detail, udp: false } };
  assert.deepEqual(checkExportPage([disabled], 'singbox', settings)[0],
    { id: 'udp-disabled', status: 'lossy', codes: ['FIELDS_NOT_ENCODABLE'], fields: ['udp'] });
});

test('AnyTLS sing-box preflight recognizes equivalent ECH encodings and retains distinct config contents', async () => {
  const pem = '-----BEGIN ECH CONFIGS-----\nAQ==\n-----END ECH CONFIGS-----';
  const configs = ['AQ==', ['AQ=='], pem, [pem], ['AQ==', 'Ag=='], ['Ag==', 'AQ=='], '-_8'] as const;
  const nodes = configs.map((config, index) => matrixNode(`ech-${index}`, { type: 'anytls', tls: true,
    password: 'synthetic-password', 'ech-opts': { enable: true, config, 'query-server-name': 'resolver.example.invalid' } }));
  assertVerified(nodes, 'singbox');
  const outbounds = toSingboxConfig(nodes).config.outbounds.filter(item => item.type === 'anytls');
  assert.equal(outbounds[0].tls.ech.config[0], outbounds[1].tls.ech.config[0]);
  assert.equal(outbounds[0].tls.ech.config[0], outbounds[2].tls.ech.config[0]);
  assert.notDeepEqual(outbounds[4].tls.ech.config, outbounds[5].tls.ech.config);
  assert.notEqual(outbounds[4].tls.ech.config[0], outbounds[4].tls.ech.config[1]);
  assert.equal(outbounds[4].tls.ech.query_server_name, 'resolver.example.invalid');
  assert.notEqual(await fingerprint(nodes[0].detail), await fingerprint(nodes[2].detail));
  assert.notEqual(await fingerprint(nodes[4].detail), await fingerprint(nodes[5].detail));
});

for (const format of convertedFormats) {
  test(`${format}: preflight ignores only disabled TCP optimizations and inactive AnyTLS ECH`, async () => {
    const nodes = [matrixNode('disabled-tcp', { type: 'vless', uuid: detail.uuid, tfo: false, mptcp: false }),
      matrixNode('disabled-ech', { type: 'anytls', password: 'synthetic-password', 'ech-opts': { enable: false,
        config: 'AQ==', 'query-server-name': 'resolver.example.invalid' } }),
      matrixNode('default-ech', { type: 'anytls', password: 'synthetic-password', 'ech-opts': { config: 'AQ==' } })];
    assertVerified(nodes, format);
    const { tfo: _tfo, mptcp: _mptcp, ...withoutDisabledTcp } = nodes[0].detail;
    assert.notEqual(await fingerprint(nodes[0].detail), await fingerprint(withoutDisabledTcp));
    for (const fields of [{ tfo: true }, { mptcp: true }, { tfo: false, 'future-tcp-option': false }]) {
      const unsupported = matrixNode('enabled-tcp', { type: 'vless', uuid: detail.uuid, ...fields });
      assert.equal(checkExportPage([unsupported], format, settings)[0].status, 'blocked');
    }
    const unknownEch = matrixNode('unknown-ech', { type: 'anytls', password: 'synthetic-password',
      'ech-opts': { enable: false, 'future-ech-option': true } });
    assert.equal(checkExportPage([unknownEch], format, settings)[0].status, 'blocked');
  });
}

for (const format of ['links', 'base64'] as const) {
  test(`${format}: preflight recognizes XHTTP and SSR defaults without merging actual option values`, async () => {
    const xhttp = [undefined, {}, { path: '/client' }, { path: '', host: '' },
      { path: '/client', mode: 'packet-up', host: 'cdn.example.invalid', extra: { headers: { 'X-Required': 'one' } } }]
      .map((options, index) => matrixNode(`xhttp-${index}`, { type: 'vless', uuid: detail.uuid, network: 'xhttp',
        ...(options === undefined ? {} : { 'xhttp-opts': options }) }));
    const ssr = matrixNode('ssr', { type: 'ssr', cipher: 'aes-128-cfb', password: 'synthetic-password' });
    assertVerified([...xhttp, ssr], format);
    const parsed = parsePayload(exportLinks([xhttp[0], ssr], false, format === 'base64').text);
    assert.notEqual(await fingerprint(xhttp[0].detail), await fingerprint(parsed.nodes[0].detail));
    assert.notEqual(await fingerprint(ssr.detail), await fingerprint(parsed.nodes[1].detail));
    assert.notEqual(await fingerprint(xhttp[0].detail), await fingerprint(xhttp[4].detail));
    assert.notEqual(await fingerprint(ssr.detail), await fingerprint({ ...ssr.detail, protocol: 'auth_sha1_v4', obfs: 'http_simple' }));
    const disabledUdp = { ...xhttp[0], id: 'udp-disabled', detail: { ...xhttp[0].detail, udp: false } };
    assert.deepEqual(checkExportPage([disabledUdp], format, settings)[0],
      { id: 'udp-disabled', status: 'lossy', codes: ['FIELDS_NOT_ENCODABLE'], fields: ['udp'] });
    const certificatePin = 'AB'.repeat(32).match(/../g)!.join(':');
    const pinned = matrixNode('pinned', { type: 'hysteria2', password: 'synthetic-password', fingerprint: certificatePin });
    assertVerified([pinned], format);
    assert.equal(parsePayload(exportLinks([pinned], false, format === 'base64').text).nodes[0].detail.fingerprint, 'ab'.repeat(32));
    const activeEch = matrixNode('active-ech', { type: 'anytls', password: 'synthetic-password',
      'ech-opts': { enable: true, config: 'AQ==' } });
    assert.equal(checkExportPage([activeEch], format, settings)[0].status, 'blocked');
  });
}
