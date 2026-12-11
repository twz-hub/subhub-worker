import assert from 'node:assert/strict';
import test from 'node:test';
import { buildConfig, exportLinks, toLink, toSingboxConfig } from '../src/exporter.ts';
import { fingerprint, normalizeNode, parsePayload, parseURI } from '../src/parser.ts';
import type { NodeRecord } from '../src/types.ts';

const base = { server: 'synthetic.example.invalid', port: 443 };
const uuid = '11111111-1111-4111-8111-111111111111';
const asNode = (detail: Record<string, any>) => ({ id: 'synthetic-node', name: 'synthetic', type: detail.type,
  server: detail.server, port: detail.port, detail, disabled: false, pinned: false, status: 'unknown', country: 'OTHER',
  node_group: '' } as NodeRecord);
const connection = (type: string) => ({ ...base, type, ...(type === 'vmess' || type === 'vless' ? { uuid }
  : type === 'tuic' ? { uuid, password: 'synthetic' }
  : type === 'hysteria' ? { 'auth-str': 'synthetic' }
  : type === 'ss' || type === 'ssr' ? { cipher: 'aes-128-gcm', password: 'synthetic' }
  : type === 'http' || type === 'socks5' ? { username: 'synthetic', password: 'synthetic' }
  : { password: 'synthetic' }) });

test('VMess URI rejects an explicit invalid port instead of selecting a different endpoint', () => {
  for (const port of ['not-a-port', '443.5', '', -1, 0, 65536, true, false, [], [443], {}]) {
    const link = 'vmess://' + Buffer.from(JSON.stringify({ add: base.server, id: uuid, port })).toString('base64');
    assert.equal(parseURI(link), null, String(port));
  }
  for (const port of [443, '443', undefined]) {
    const link = 'vmess://' + Buffer.from(JSON.stringify({ add: base.server, id: uuid, port })).toString('base64');
    assert.equal(parseURI(link)?.detail.port, 443);
  }
});

test('structured imports reject boolean and composite ports instead of coercing their endpoint', () => {
  for (const port of [true, false, [], [443], [[443]], {}]) {
    const detail = { ...connection('trojan'), port };
    assert.throws(() => normalizeNode(detail), /端口无效/, JSON.stringify(port));
    for (const payload of [JSON.stringify({ proxies: [{ ...detail, name: 'synthetic' }] }),
      `proxies:\n  - {name: synthetic, type: trojan, server: synthetic.example.invalid, password: synthetic, port: ${JSON.stringify(port)}}`]) {
      const result = parsePayload(payload);
      assert.equal(result.nodes.length, 0, JSON.stringify(port));
      assert.equal(result.errors.length, 1, JSON.stringify(port));
    }
  }
});

test('structured imports continue to accept numeric and numeric-string ports at valid boundaries', () => {
  for (const port of [1, '1', 443, '443', 65535, '65535']) {
    const detail = { ...connection('trojan'), port };
    assert.equal(normalizeNode(detail).detail.port, Number(port));
    const result = parsePayload(JSON.stringify({ proxies: [{ ...detail, name: 'synthetic' }] }));
    assert.deepEqual(result.errors, []);
    assert.equal(result.nodes[0].detail.port, Number(port));
  }
});

test('SS and SSR keep their baseline conversions with an explicitly disabled TLS verification override', () => {
  for (const type of ['ss', 'ssr']) {
    const detail = connection(type);
    const baselineLink = toLink(detail, 'synthetic');
    assert.ok(baselineLink, `${type} baseline link`);
    const disabledOverride = { ...detail, 'skip-cert-verify': false };
    assert.equal(toLink(disabledOverride, 'synthetic'), baselineLink, `${type} link`);
    assert.deepEqual(toSingboxConfig([asNode(disabledOverride)]), toSingboxConfig([asNode(detail)]), `${type} sing-box`);
    assert.equal(toLink({ ...detail, 'skip-cert-verify': true }, 'synthetic'), null, `${type} enabled override`);
    assert.equal(toSingboxConfig([asNode({ ...detail, 'skip-cert-verify': true })]).info.skipped, 1, `${type} enabled override`);
    assert.equal(toLink({ ...detail, 'skip-cert-verify': 'false' }, 'synthetic'), null, `${type} invalid override`);
  }
});

test('sing-box skips imported TLS-enabled SOCKS5 while Clash keeps every connection field', () => {
  for (const patch of [{}, { sni: 'tls.example.invalid' }, { servername: 'tls.example.invalid' },
    { 'skip-cert-verify': true }, { alpn: ['h2'] },
    { sni: 'tls.example.invalid', 'skip-cert-verify': false, alpn: ['h2'] }]) {
    const detail = { ...connection('socks5'), tls: true, ...patch };
    const parsed = parsePayload(JSON.stringify({ proxies: [{ ...detail, name: 'synthetic' }] }));
    assert.deepEqual(parsed.errors, []);
    assert.equal(parsed.nodes.length, 1);
    const node = asNode(parsed.nodes[0].detail), clash = buildConfig([node]);
    assert.deepEqual(clash.config.proxies[0], { ...detail, name: 'synthetic' });
    const result = toSingboxConfig([node], false, clash);
    assert.equal(result.info.proxy_count, 0, JSON.stringify(patch));
    assert.equal(result.info.skipped, 1, JSON.stringify(patch));
    assert.deepEqual(result.info.countries, []);
    assert.equal(result.config.outbounds.some(value => value.type === 'socks'), false);
    assert.equal(result.config.outbounds.some(value => value.type === 'urltest'), false);
  }
});

test('plain SOCKS5 retains authentication and disabled TLS defaults without an outbound TLS field', () => {
  for (const patch of [{}, { tls: false }, { 'skip-cert-verify': false },
    { tls: false, 'skip-cert-verify': false }]) {
    const result = toSingboxConfig([asNode({ ...connection('socks5'), ...patch })]);
    assert.equal(result.info.proxy_count, 1);
    assert.equal(result.info.skipped, 0);
    assert.deepEqual(result.config.outbounds.find(value => value.type === 'socks'), {
      tag: 'synthetic', server: base.server, server_port: base.port, type: 'socks', version: '5',
      username: 'synthetic', password: 'synthetic',
    });
  }
});

test('SOCKS5 conversion does not discard unrepresentable TLS options when TLS is absent or disabled', () => {
  for (const tls of [undefined, false]) {
    for (const patch of [{ sni: 'tls.example.invalid' }, { servername: 'tls.example.invalid' },
      { 'skip-cert-verify': true }, { alpn: ['h2'] }]) {
      const detail = { ...connection('socks5'), ...(tls === undefined ? {} : { tls }), ...patch };
      const result = toSingboxConfig([asNode(detail)]);
      assert.equal(result.info.skipped, 1, JSON.stringify({ tls, ...patch }));
      assert.equal(result.config.outbounds.some(value => value.type === 'socks'), false);
      assert.deepEqual(buildConfig([asNode(detail)]).config.proxies[0], { ...detail, name: 'synthetic' });
    }
  }
});

test('sing-box keeps HTTP TLS and prunes SOCKS TLS nodes from mixed source groups', () => {
  const mixed = { key: 'S|mixed', label: 'Mixed source' }, tlsOnly = { key: 'S|tls-only', label: 'TLS SOCKS only' };
  const http = { ...connection('http'), tls: true, sni: 'tls.example.invalid',
    'skip-cert-verify': true, alpn: ['h2'] };
  const nodes = [
    { ...asNode(connection('socks5')), id: 'plain', name: 'plain', export_groups: [mixed] },
    { ...asNode({ ...connection('socks5'), tls: true }), id: 'tls', name: 'tls', export_groups: [mixed, tlsOnly] },
    { ...asNode(http), id: 'https', name: 'https', export_groups: [{ key: 'S|http', label: 'HTTPS source' }] },
  ];
  const clash = buildConfig(nodes), result = toSingboxConfig(nodes, false, clash);
  assert.equal(result.info.proxy_count, 2);
  assert.equal(result.info.skipped, 1);
  assert.deepEqual(result.info.countries.map(group => [group.key, group.count]), [['S|http', 1], ['S|mixed', 1]]);
  const outbounds = result.config.outbounds;
  assert.deepEqual(outbounds.find(value => value.tag === mixed.label)?.outbounds, ['plain', 'DIRECT']);
  assert.equal(outbounds.some(value => value.tag === mixed.label + ' \u00b7 Auto'), false);
  assert.equal(outbounds.some(value => value.tag === tlsOnly.label || value.tag === 'tls'), false);
  assert.deepEqual(outbounds.find(value => value.type === 'http')?.tls,
    { enabled: true, server_name: http.sni, insecure: true, alpn: http.alpn });
  const tags = new Set(outbounds.map(value => value.tag));
  for (const group of outbounds.filter(value => ['selector', 'urltest'].includes(value.type))) {
    assert.ok(group.outbounds.length > 0);
    for (const member of group.outbounds) assert.ok(tags.has(member), 'group reference exists: ' + member);
  }
  assert.equal(clash.info.proxy_count, 3);
  assert.equal(clash.config.proxies.find((value: any) => value.name === 'tls').tls, true);
});

test('known disabled TCP optimizations preserve conversion while enabled and unknown flags stay rejected', () => {
  for (const type of ['ss', 'ssr', 'vmess', 'vless', 'trojan', 'hysteria', 'hysteria2', 'tuic', 'http', 'socks5', 'anytls']) {
    const detail = connection(type);
    const baselineLink = toLink(detail, 'synthetic');
    const baselineConfig = toSingboxConfig([asNode(detail)]);
    if (!['http', 'socks5'].includes(type)) assert.ok(baselineLink, `${type} baseline link`);
    if (type !== 'ssr') assert.equal(baselineConfig.info.skipped, 0, `${type} baseline sing-box`);
    for (const key of ['tfo', 'mptcp']) {
      const disabled = { ...detail, [key]: false };
      assert.equal(toLink(disabled, 'synthetic'), baselineLink, `${type} ${key} link`);
      assert.deepEqual(toSingboxConfig([asNode(disabled)]), baselineConfig, `${type} ${key} sing-box`);
      for (const value of [true, 'false', 0]) {
        assert.equal(toLink({ ...detail, [key]: value }, 'synthetic'), null, `${type} ${key} ${value} link`);
        assert.equal(toSingboxConfig([asNode({ ...detail, [key]: value })]).info.skipped, 1, `${type} ${key} ${value} sing-box`);
      }
    }
    const unknown = { ...detail, 'future-protection': false };
    assert.equal(toLink(unknown, 'synthetic'), null, `${type} unknown false link`);
    assert.equal(toSingboxConfig([asNode(unknown)]).info.skipped, 1, `${type} unknown false sing-box`);
    assert.equal(buildConfig([asNode(unknown)]).config.proxies[0]['future-protection'], false);
  }
});

test('structured and URI conversions never drop unknown connection or certificate protections', () => {
  for (const type of ['vmess', 'vless', 'trojan', 'hysteria', 'hysteria2', 'tuic', 'http', 'socks5', 'ss']) {
    const detail = connection(type);
    assert.equal(toSingboxConfig([asNode(detail)]).info.skipped, 0, `${type} baseline`);
    if (!['http', 'socks5'].includes(type)) assert.ok(toLink(detail, 'baseline'), `${type} baseline link`);
    for (const patch of [{ fingerprint: 'synthetic-pin' }, { certificate: 'synthetic-client-certificate' },
      { 'private-key': 'synthetic-private-key' }, { 'name-cert-verify': 'pinned.example.invalid' },
      { 'future-protection': { enabled: true } }]) {
      const value = { ...detail, ...patch };
      assert.equal(toSingboxConfig([asNode(value)]).info.skipped, 1, `${type} sing-box ${Object.keys(patch)[0]}`);
      assert.equal(toLink(value, 'synthetic'), null, `${type} link ${Object.keys(patch)[0]}`);
      assert.deepEqual(buildConfig([asNode(value)]).config.proxies[0][Object.keys(patch)[0]], Object.values(patch)[0]);
    }
  }
});

test('non-AnyTLS converters skip ECH rather than silently disabling it', () => {
  for (const type of ['vmess', 'vless', 'trojan']) {
    const detail = { ...connection(type), tls: true,
      'ech-opts': { enable: true, config: 'c3ludGhldGlj' } };
    assert.equal(toSingboxConfig([asNode(detail)]).info.skipped, 1);
    assert.deepEqual(exportLinks([asNode(detail)]), { text: '', proxy_count: 0, skipped: 1 });
  }
});

test('conversion skips transport options it cannot represent and conflicting SNI aliases', () => {
  for (const type of ['vmess', 'vless', 'trojan']) {
    for (const patch of [
      { network: 'ws', 'ws-opts': { path: '/', 'max-early-data': 1024 } },
      { network: 'grpc', 'grpc-opts': { 'grpc-service-name': 'synthetic', 'grpc-mode': 'multi' } },
      { network: 'http', 'http-opts': { path: ['/one', '/two'], headers: { Host: ['front.example.invalid'] } } },
      { network: 'http', 'http-opts': { path: ['/'], headers: { Host: ['front.example.invalid'], 'X-Required': ['synthetic'] } } },
      { servername: 'one.example.invalid', sni: 'two.example.invalid' },
      { 'reality-opts': { 'public-key': 'synthetic', 'short-id': '', 'future-protection': true } },
    ]) {
      const detail = { ...connection(type), tls: true, ...patch };
      assert.equal(toSingboxConfig([asNode(detail)]).info.skipped, 1, `${type} sing-box ${JSON.stringify(patch)}`);
      assert.equal(toLink(detail, 'synthetic'), null, `${type} link ${JSON.stringify(patch)}`);
    }
  }
});

test('VLESS and Trojan link exports skip WebSocket extension headers while sing-box keeps them', () => {
  for (const type of ['vless', 'trojan']) {
    const detail = { ...base, type, ...(type === 'vless' ? { uuid } : { password: 'synthetic' }), tls: true,
      network: 'ws', 'ws-opts': { path: '/', headers: { Host: 'front.example.invalid', 'X-Required': 'synthetic' } } };
    assert.equal(toLink(detail, 'synthetic'), null);
    const result = toSingboxConfig([asNode(detail)]);
    assert.equal(result.info.skipped, 0);
    assert.deepEqual(result.config.outbounds.find(outbound => outbound.type === type)?.transport.headers, detail['ws-opts'].headers);
  }
});

test('supported transport and TLS fields still round-trip without changing fingerprints', async () => {
  for (const type of ['vmess', 'vless', 'trojan']) {
    for (const transport of [{}, { network: 'ws', 'ws-opts': { path: '/synthetic', headers: { Host: 'front.example.invalid' } } },
      { network: 'grpc', 'grpc-opts': { 'grpc-service-name': 'synthetic' } },
      { network: 'h2', 'h2-opts': { path: '/synthetic', host: ['one.example.invalid', 'two.example.invalid'] } }]) {
      const detail = { ...base, type, ...(type === 'trojan' ? { password: 'synthetic' } : { uuid }),
        tls: true, servername: 'tls.example.invalid', alpn: ['h2'], ...transport };
      const link = toLink(detail, 'synthetic');
      assert.ok(link);
      const parsed = parseURI(link);
      assert.ok(parsed);
      assert.equal(await fingerprint(parsed.detail), await fingerprint(detail));
      assert.equal(toSingboxConfig([asNode(detail)]).info.skipped, 0);
    }
  }
});

test('VLESS Reality retains public key, short ID, fingerprint and SNI in both conversion formats', async () => {
  const detail = { ...connection('vless'), tls: true, servername: 'tls.example.invalid',
    flow: 'xtls-rprx-vision', 'client-fingerprint': 'chrome',
    'reality-opts': { 'public-key': 'synthetic-public-key', 'short-id': '1234abcd' } };
  const link = toLink(detail, 'synthetic');
  assert.ok(link);
  const parsed = parseURI(link);
  assert.ok(parsed);
  assert.equal(await fingerprint(parsed.detail), await fingerprint(detail));
  const result = toSingboxConfig([asNode(detail)]);
  assert.equal(result.info.skipped, 0);
  const outbound = result.config.outbounds.find(value => value.type === 'vless');
  assert.equal(outbound?.flow, detail.flow);
  assert.deepEqual(outbound?.tls, { enabled: true, server_name: detail.servername,
    utls: { enabled: true, fingerprint: 'chrome' },
    reality: { enabled: true, public_key: 'synthetic-public-key', short_id: '1234abcd' } });
});
