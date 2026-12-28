import assert from 'node:assert/strict';
import test from 'node:test';
import { diagnoseExportCompatibility, EXPORT_COMPATIBILITY_FORMATS } from '../src/export-compatibility-v2.ts';
import { checkExportPage } from '../src/export-preflight.ts';
import { buildConfig, configYAML, exportLinks, toLink, toSingboxConfig, validTlsAndTransportFields } from '../src/exporter.ts';
import { normalizeNodeName, parsePayload } from '../src/parser.ts';
import type { NodeRecord } from '../src/types.ts';

const baseDetail = {
  type: 'vless', server: 'edge.example.invalid', port: 443, uuid: 'test-uuid-xxx', tls: true,
  sni: 'tls.example.invalid', network: 'ws',
  'ws-opts': { path: '/ws', headers: { Host: 'cdn.example.invalid:8443' } },
};

function asNode(detail: Record<string, any>): NodeRecord {
  return { id: 'export-test', name: 'Export test', detail, type: detail.type, server: detail.server, port: detail.port,
    disabled: false, pinned: false, status: 'unknown', country: 'OTHER', node_group: '' } as NodeRecord;
}

test('TLS server names with ports are rejected and counted as skipped in every export format', () => {
  for (const field of ['sni', 'servername']) {
    const detail = { ...baseDetail, [field]: 'tls.example.invalid:443' };
    const node = asNode(detail);
    assert.equal(validTlsAndTransportFields(detail), false, field);
    assert.equal(buildConfig([node]).info.proxy_count, 0, field);
    assert.equal(toSingboxConfig([node]).info.proxy_count, 0, field);
    assert.equal(toSingboxConfig([node]).info.skipped, 1, field);
    assert.equal(toLink(detail, node.name), null, field);

    for (const base64 of [false, true]) {
      const links = exportLinks([node], false, base64);
      assert.equal(links.proxy_count, 0, `${field}/base64=${base64}`);
      assert.equal(links.skipped, 1, `${field}/base64=${base64}`);
    }
    for (const format of EXPORT_COMPATIBILITY_FORMATS) {
      assert.equal(diagnoseExportCompatibility({ id: node.id, detail }, format).status, 'unsupported', `${field}/${format}`);
      assert.equal(checkExportPage([node], format, { exclude_dead_in_sub: false, clash_dns: false })[0].status,
        'blocked', `${field}/${format}`);
    }
  }
  assert.equal(validTlsAndTransportFields({ type: 'anytls',
    'ech-opts': { 'query-server-name': 'resolver.example.invalid:443' } }), false);
});

test('TLS server names reject encoded ports, whitespace and IP literals without rejecting optional names', () => {
  const invalidNames = [
    'tls.example.invalid:443',
    'tls.example.invalid.:443',
    '2001:db8::1',
    '[2001:db8::1]',
    'tls.example.invalid ',
    ' tls.example.invalid',
    'tls.example.invalid\n',
    'tls.example.invalid%3A443',
    'tls.example.invalid%3a443',
    'tls.example.invalid%253A443',
    'tls.example.invalid%2e',
    'tls.exa%6Dple.invalid',
  ];
  for (const field of ['sni', 'servername']) {
    for (const name of invalidNames) {
      assert.equal(validTlsAndTransportFields({ ...baseDetail, [field]: name }), false, `${field}/${JSON.stringify(name)}`);
      const node = asNode({ ...baseDetail, [field]: name });
      assert.equal(buildConfig([node]).info.proxy_count, 0, `${field}/clash/${JSON.stringify(name)}`);
      const singbox = toSingboxConfig([node]);
      assert.equal(singbox.info.proxy_count, 0, `${field}/singbox/${JSON.stringify(name)}`);
      assert.equal(singbox.info.skipped, 1, `${field}/singbox skipped/${JSON.stringify(name)}`);
      assert.equal(toLink(node.detail, node.name), null, `${field}/link/${JSON.stringify(name)}`);
      for (const base64 of [false, true]) {
        const links = exportLinks([node], false, base64);
        assert.equal(links.proxy_count, 0, `${field}/base64=${base64}/${JSON.stringify(name)}`);
        assert.equal(links.skipped, 1, `${field}/skipped=${base64}/${JSON.stringify(name)}`);
      }
    }
    assert.equal(validTlsAndTransportFields({ ...baseDetail, [field]: 'TLS.Example.Invalid' }), true, `${field}/uppercase`);
    assert.equal(validTlsAndTransportFields({ ...baseDetail, [field]: 'tls.example.invalid.' }), true, `${field}/trailing-dot`);
    assert.equal(validTlsAndTransportFields({ ...baseDetail, [field]: '' }), true, `${field}/empty`);
  }
  for (const queryServerName of invalidNames) {
    const detail = { type: 'anytls', server: 'edge.example.invalid', port: 443, password: 'test-password-xxx', tls: true,
      'ech-opts': { 'query-server-name': queryServerName } };
    assert.equal(validTlsAndTransportFields(detail), false, `ech/${JSON.stringify(queryServerName)}`);
    const node = asNode(detail);
    assert.equal(buildConfig([node]).info.proxy_count, 0, `ech/clash/${JSON.stringify(queryServerName)}`);
    const singbox = toSingboxConfig([node]);
    assert.equal(singbox.info.proxy_count, 0, `ech/singbox/${JSON.stringify(queryServerName)}`);
    assert.equal(singbox.info.skipped, 1, `ech/singbox skipped/${JSON.stringify(queryServerName)}`);
    assert.equal(toLink(node.detail, node.name), null, `ech/link/${JSON.stringify(queryServerName)}`);
    assert.equal(exportLinks([node]).skipped, 1, `ech/links skipped/${JSON.stringify(queryServerName)}`);
  }
  assert.equal(validTlsAndTransportFields({ type: 'anytls',
    'ech-opts': { 'query-server-name': 'TLS.Example.Invalid.' } }), true);
  assert.equal(validTlsAndTransportFields({ type: 'anytls', 'ech-opts': { 'query-server-name': '' } }), true);
});

test('transport Host ports remain intact across structured and share-link exports', () => {
  const node = asNode(baseDetail);
  const host = 'cdn.example.invalid:8443';
  assert.equal(buildConfig([node]).config.proxies[0]['ws-opts'].headers.Host, host);
  const singbox = toSingboxConfig([node]);
  const outbound = singbox.config.outbounds.find(item => item.type === 'vless');
  assert.equal(outbound?.transport?.headers?.Host, host);

  const clashRoundTrip = parsePayload(configYAML(buildConfig([node]).config));
  assert.equal(clashRoundTrip.nodes[0].detail['ws-opts'].headers.Host, host);
  for (const base64 of [false, true]) {
    const output = exportLinks([node], false, base64);
    const roundTrip = parsePayload(output.text);
    assert.deepEqual(roundTrip.errors, []);
    assert.equal(roundTrip.nodes[0].detail['ws-opts'].headers.Host, host, `base64=${base64}`);
  }
  for (const format of EXPORT_COMPATIBILITY_FORMATS) {
    assert.equal(diagnoseExportCompatibility({ id: node.id, detail: node.detail }, format).status, 'lossless', format);
  }
});

test('node name normalization keeps imported Unicode exportable across formats', () => {
  const inputName = 'a'.repeat(255) + '😀';
  assert.equal(normalizeNodeName(inputName), 'a'.repeat(255));
  assert.equal(normalizeNodeName(`a${String.fromCharCode(0xd800)}x`), 'ax');

  const payload = JSON.stringify({ proxies: [{ ...baseDetail, name: `a${String.fromCharCode(0xd800)}x` }] });
  const parsed = parsePayload(payload);
  assert.deepEqual(parsed.errors, []);
  assert.equal(parsed.nodes[0].name, 'ax');
  assert.equal(buildConfig(parsed.nodes).info.proxy_count, 1);
  const singbox = toSingboxConfig(parsed.nodes);
  assert.equal(singbox.info.proxy_count, 1);
  assert.equal(singbox.info.skipped, 0);
  for (const base64 of [false, true]) {
    const links = exportLinks(parsed.nodes, false, base64);
    assert.equal(links.proxy_count, 1);
    assert.equal(links.skipped, 0);
    const roundTrip = parsePayload(links.text);
    assert.deepEqual(roundTrip.errors, []);
    assert.equal(roundTrip.nodes[0].name, 'ax');
  }
});
