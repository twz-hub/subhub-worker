import assert from 'node:assert/strict';
import test from 'node:test';
import { MAX_IMPORT_LINE_LENGTH, normalizeNode, parsePayload, parseSubscriptionResponse, parseURI } from '../src/parser.ts';
import { PublicError } from '../src/util.ts';

const link = 'trojan://synthetic-password@edge.example.invalid:443#synthetic';
const encoded = (value: string) => Buffer.from(value).toString('base64');

test('HTML documents never salvage links from error pages, directly or Base64 wrapped', () => {
  for (const prefix of ['<!DOCTYPE HTML>', '<html lang="en">', '<head>', '<BODY>', '<div class="error">', '<pre>']) {
    const page = `${prefix}\n${link}\n</body></html>`;
    for (const input of [page, encoded(page)]) {
      const result = parsePayload(input);
      assert.equal(result.nodes.length, 0);
      assert.equal(result.kind, 'html');
      assert.deepEqual(result.errors, ['内容为 HTML 页面，请粘贴订阅正文']);
      assert.throws(() => parseSubscriptionResponse(input), PublicError);
    }
  }
});

test('mixed encodings and control characters cannot silently change imported credentials', () => {
  const invalidUtf8 = Buffer.concat([Buffer.from(link + '\n#'), Buffer.from([0xff, 0xfe])]).toString('base64');
  assert.equal(parsePayload(invalidUtf8).nodes.length, 0);
  assert.match(parsePayload(invalidUtf8).errors[0], /UTF-8/);
  for (const control of ['\0', '\u0001', '\u000b', '\u001f', '\u007f']) {
    for (const input of [`${link}\n#${control}`, encoded(`${link}\n#${control}`)]) {
      const result = parsePayload(input);
      assert.equal(result.nodes.length, 0);
      assert.match(result.errors[0], /控制字符/);
      assert.doesNotMatch(result.errors.join(' '), /synthetic-password/);
    }
  }
  assert.equal(parsePayload('\ufeff\t' + link + '\r\n').nodes.length, 1);
  assert.equal(parsePayload(encoded(link + '\ufffd')).nodes.length, 1);
});

test('only one Base64 envelope is supported and semantic line bounds apply after decoding', () => {
  assert.equal(parsePayload(encoded(link)).nodes.length, 1);
  for (let depth = 2; depth <= 8; depth++) {
    let input = link;
    for (let index = 0; index < depth; index++) input = encoded(input);
    assert.equal(parsePayload(input).nodes.length, 0);
  }
  const longLine = link + 'n'.repeat(MAX_IMPORT_LINE_LENGTH);
  for (const input of [longLine, encoded(longLine)]) {
    assert.throws(() => parsePayload(input), /单行导入内容超过/);
  }
});

test('seeded malformed subscriptions remain bounded and never fabricate valid nodes', () => {
  let seed = 0x5a7e2026;
  const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed; };
  const fragments = ['%%%%', '\u0000', '<html>', 'trojan:/broken', 'vmess://%%%=', 'vless://%GG@invalid:443', '{proxies: [', '\ufffd', '////=', '💥'];
  for (let sample = 0; sample < 320; sample++) {
    let body = '';
    const count = 1 + random() % 12;
    for (let index = 0; index < count; index++) body += fragments[random() % fragments.length] + '\n';
    const input = sample % 2 ? encoded(body) : body;
    const result = parsePayload(input);
    assert.equal(result.nodes.length, 0, `seeded sample ${sample}`);
    assert.ok(result.errors.length > 0 && result.errors.length <= 50);
    assert.ok(result.errors.every(error => error.length < 256));
  }
});

test('URI percent escapes and Base64 credential bytes must be valid', () => {
  for (const uri of [
    'trojan://synthetic-password@edge.example.invalid:443?sni=front%ZZ.example',
    'trojan://synthetic-password@edge.example.invalid:443#bad%',
    'trojan://synthetic-password@edge.example.invalid:443?sni=front%FF.example',
  ]) {
    assert.equal(parseURI(uri), null);
    assert.equal(parsePayload(uri).nodes.length, 0);
  }

  const invalidSsCredentials = Buffer.concat([Buffer.from('aes-128-gcm:'), Buffer.from([0xff])]).toString('base64');
  assert.equal(parseURI(`ss://${invalidSsCredentials}@edge.example.invalid:443`), null);
  assert.equal(parseURI('trojan://synthetic-password@edge.example.invalid:443?sni=%E4%B8%AD.example')?.detail.sni, '中.example');

  const invalidVmess = Buffer.concat([
    Buffer.from('{"add":"edge.example.invalid","port":443,"id":"'),
    Buffer.from([0xff]),
    Buffer.from('"}'),
  ]).toString('base64');
  assert.equal(parseURI(`vmess://${invalidVmess}`), null);
});

test('subscription nodes with missing credentials or malformed transport security are rejected', () => {
  const invalid = [
    { type: 'vless', server: 'edge.example.invalid', port: 443 },
    { type: 'vmess', server: 'edge.example.invalid', port: 443, uuid: 123 },
    { type: 'trojan', server: 'edge.example.invalid', port: 443, password: '' },
    { type: 'ss', server: 'edge.example.invalid', port: 443, cipher: 'aes-128-gcm' },
    { type: 'ssr', server: 'edge.example.invalid', port: 443, cipher: 'aes-128-cfb', password: 'synthetic', protocol: 123 },
    { type: 'vmess', server: 'edge.example.invalid', port: 443, uuid: 'synthetic-uuid', cipher: [] },
    { type: 'http', server: 'edge.example.invalid', port: 443, username: {}, password: 'synthetic' },
    { type: 'hysteria', server: 'edge.example.invalid', port: 443, up: 'not-a-bandwidth' },
    { type: 'vless', server: 'edge.example.invalid', port: 443, uuid: 'synthetic-uuid', tls: true,
      'reality-opts': { 'public-key': '', 'short-id': 'ab12' } },
    { type: 'vless', server: 'edge.example.invalid', port: 443, uuid: 'synthetic-uuid', tls: true,
      'reality-opts': { 'public-key': '   ', 'short-id': 'ab12' } },
    { type: 'vless', server: 'edge.example.invalid', port: 443, uuid: 'synthetic-uuid',
      'reality-opts': { 'public-key': 'synthetic', 'short-id': 'ab12' } },
    { type: 'vless', server: 'edge.example.invalid', port: 443, uuid: 'synthetic-uuid', tls: true,
      'reality-opts': { 'public-key': 'synthetic', 'short-id': 'abc' } },
    { type: 'vless', server: 'edge.example.invalid', port: 443, uuid: 'synthetic-uuid', sni: ['front.example.invalid'] },
    { type: 'vless', server: 'edge.example.invalid', port: 443, uuid: 'synthetic-uuid', alpn: ['h2', 1] },
    { type: 'vless', server: 'edge.example.invalid', port: 443, uuid: 'synthetic-uuid', network: 'ws',
      'ws-opts': { headers: ['not-a-header-map'] } },
    { type: 'vless', server: 'edge.example.invalid', port: 443, uuid: 'synthetic-uuid', network: 123 },
    { type: 'trojan', server: 'edge.example.invalid', port: 443, password: 'synthetic', tls: false },
  ];
  for (const proxy of invalid) {
    const result = parsePayload(JSON.stringify({ proxies: [proxy] }));
    assert.deepEqual(result.nodes, [], JSON.stringify(proxy));
    assert.equal(result.errors.length, 1, JSON.stringify(proxy));
  }

  assert.equal(parseURI('vless://synthetic-uuid@edge.example.invalid:443?security=reality'), null);
  assert.equal(parseURI('hysteria://synthetic@edge.example.invalid:443?upmbps=Infinity'), null);
});

test('UDP flags accept only booleans in structured subscriptions', () => {
  const base = { type: 'vless', server: 'edge.example.invalid', port: 443, uuid: 'synthetic-uuid' };
  for (const udp of ['false', 'true', '', 0, 1, {}, []]) {
    assert.throws(() => normalizeNode({ ...base, udp }), /UDP/);
    const parsed = parsePayload(JSON.stringify({ proxies: [{ ...base, udp }] }));
    assert.deepEqual(parsed.nodes, [], JSON.stringify(udp));
    assert.equal(parsed.errors.length, 1, JSON.stringify(udp));
  }
  for (const udp of [true, false, null]) {
    assert.doesNotThrow(() => normalizeNode({ ...base, udp }));
    assert.equal(parsePayload(JSON.stringify({ proxies: [{ ...base, udp }] })).nodes.length, 1);
  }
});

test('node name bounds never split a Unicode surrogate pair', () => {
  const base = { type: 'vless', server: 'edge.example.invalid', port: 443, uuid: 'synthetic-uuid' };
  assert.equal(normalizeNode(base, `${'a'.repeat(254)}🧭`).name, `${'a'.repeat(254)}🧭`);
  assert.equal(normalizeNode(base, `${'a'.repeat(255)}🧭`).name, 'a'.repeat(255));
});

test('structured imports preserve valid secret values and protocol defaults', () => {
  const proxies = [
    { type: 'ss', server: 'edge.example.invalid', port: 443, cipher: 'aes-128-gcm', password: '' },
    { type: 'ssr', server: 'edge.example.invalid', port: 443, cipher: 'aes-128-cfb', password: ' ' },
    { type: 'trojan', server: 'edge.example.invalid', port: 443, password: ' ' },
    { type: 'snell', server: 'edge.example.invalid', port: 443, psk: ' ', version: 3 },
  ];
  const parsed = parsePayload(JSON.stringify({ proxies }));
  assert.deepEqual(parsed.errors, []);
  assert.deepEqual(parsed.nodes.map(node => node.detail), proxies);
  assert.equal(parseURI(`ss://${encoded('aes-128-gcm:')}@edge.example.invalid:443`)?.detail.password, '');
  assert.equal(parseURI('trojan://%20@edge.example.invalid:443')?.detail.password, ' ');
});

test('structured imports retain forward-compatible transports and existing list-shaped options', () => {
  const proxies = [
    { type: 'vless', server: 'edge.example.invalid', port: 443, uuid: 'synthetic-uuid', network: 'future-network',
      'future-opts': { path: '/synthetic' } },
    { type: 'vless', server: 'edge.example.invalid', port: 443, uuid: 'synthetic-uuid', network: 'http',
      'http-opts': { path: ['/one', '/two'], headers: { Host: ['front.example.invalid'] } } },
    { type: 'vless', server: 'edge.example.invalid', port: 443, uuid: 'synthetic-uuid', network: 'ws',
      'ws-opts': { headers: { Host: ['one.example.invalid', 'two.example.invalid'] } } },
    { type: 'vmess', server: 'edge.example.invalid', port: 443, uuid: 'synthetic-uuid', tls: true,
      'reality-opts': { 'public-key': 'synthetic', 'short-id': 'ab12' } },
    { type: 'trojan', server: 'edge.example.invalid', port: 443, password: 'synthetic', tls: true,
      'reality-opts': { 'public-key': 'synthetic', 'short-id': 'ab12' } },
  ];
  const parsed = parsePayload(JSON.stringify({ proxies }));
  assert.deepEqual(parsed.errors, []);
  assert.deepEqual(parsed.nodes.map(node => node.detail), proxies);
  assert.equal(parseURI('vless://synthetic-uuid@edge.example.invalid:443?type=future-network'), null);
});

test('VMess URI IDs must remain nonempty strings instead of coercing arbitrary values', () => {
  for (const id of [undefined, null, '', 123, true, [], ['synthetic-uuid'], { value: 'synthetic-uuid' }]) {
    const uri = 'vmess://' + encoded(JSON.stringify({ add: 'edge.example.invalid', port: 443, id }));
    assert.equal(parseURI(uri), null, JSON.stringify(id));
    assert.equal(parsePayload(uri).nodes.length, 0, JSON.stringify(id));
  }
  const uri = 'vmess://' + encoded(JSON.stringify({ add: 'edge.example.invalid', port: 443, id: 'synthetic-uuid' }));
  assert.equal(parseURI(uri)?.detail.uuid, 'synthetic-uuid');
  assert.equal(parseURI(uri)?.detail.alterId, 0);
});

test('VMess URI rejects malformed optional connection fields before coercion', () => {
  const base = { add: 'edge.example.invalid', port: 443, id: 'synthetic-uuid', net: 'ws', tls: 'tls',
    host: 'front.example.invalid', path: '/required', sni: 'tls.example.invalid', alpn: 'h2', scy: 'auto' };
  const uriFor = (fields: Record<string, unknown>) => 'vmess://' + encoded(JSON.stringify({ ...base, ...fields }));
  for (const field of ['net', 'path', 'host', 'alpn', 'sni', 'scy']) {
    for (const value of [false, true, 0, 1, [], ['synthetic'], { value: 'synthetic' }]) {
      const uri = uriFor({ [field]: value });
      assert.equal(parseURI(uri), null, `${field}: ${JSON.stringify(value)}`);
      const parsed = parsePayload(uri);
      assert.deepEqual(parsed.nodes, []);
      assert.equal(parsed.errors.length, 1);
    }
    for (const value of [undefined, null, '']) assert.ok(parseURI(uriFor({ [field]: value })), field);
  }
  for (const tls of [[], ['tls'], {}, 2, -1, 'xtls', 'future', '2']) {
    const uri = uriFor({ tls });
    assert.ok(!parseURI(uri), JSON.stringify(tls));
    const mixed = parsePayload(`${uri}\n${uriFor({ tls: 'tls' })}`);
    assert.equal(mixed.errors.length, 1);
    assert.equal(mixed.nodes.length, 1);
    assert.equal(mixed.nodes[0].detail.tls, true);
  }
  for (const tls of ['tls', 'TLS', 'true', 'TRUE', true, 1, '1']) {
    assert.equal(parseURI(uriFor({ tls }))?.detail.tls, true, String(tls));
  }
  for (const tls of [undefined, null, '', 'none', 'NONE', 'false', 'FALSE', false, 0, '0']) {
    const parsed = parseURI(uriFor({ tls }));
    assert.ok(parsed, String(tls));
    assert.notEqual(parsed.detail.tls, true, String(tls));
  }
  const parsed = parseURI(uriFor({ path: '/路径 + %', host: 'front.example.invalid', alpn: 'h2,http/1.1' }));
  assert.ok(parsed);
  assert.equal(parsed.detail['ws-opts'].path, '/路径 + %');
  assert.equal(parsed.detail['ws-opts'].headers.Host, 'front.example.invalid');
  assert.deepEqual(parsed.detail.alpn, ['h2', 'http/1.1']);
});

test('VMess URI and structured alter IDs accept only nonnegative safe integer values', () => {
  const base = { type: 'vmess', server: 'edge.example.invalid', port: 443, uuid: 'synthetic-uuid' };
  for (const alterId of [null, '', ' ', '-1', '1.5', '1e2', 'NaN', 'Infinity', true, false, [], [1], {},
    -1, 1.5, NaN, Infinity, -Infinity, Number.MAX_SAFE_INTEGER + 1, '9007199254740992']) {
    assert.throws(() => normalizeNode({ ...base, alterId }), /alterId/, String(alterId));
    const uri = 'vmess://' + encoded(JSON.stringify({ add: base.server, port: 443, id: base.uuid, aid: alterId }));
    assert.equal(parseURI(uri), null, String(alterId));
    const clash = parsePayload(JSON.stringify({ proxies: [{ ...base, alterId }] }));
    assert.deepEqual(clash.nodes, [], String(alterId));
    assert.equal(clash.errors.length, 1, String(alterId));
    const singbox = parsePayload(JSON.stringify({ outbounds: [{ type: 'vmess', server: base.server,
      server_port: base.port, uuid: base.uuid, alter_id: alterId }] }));
    assert.deepEqual(singbox.nodes, [], String(alterId));
    assert.equal(singbox.errors.length, 1, String(alterId));
  }
  const infiniteJson = `{"add":"${base.server}","port":443,"id":"${base.uuid}","aid":1e400}`;
  assert.equal(parseURI('vmess://' + encoded(infiniteJson)), null);
  for (const alterId of [undefined, 0, '0', 64, '64', '00064', Number.MAX_SAFE_INTEGER, String(Number.MAX_SAFE_INTEGER)]) {
    const uri = 'vmess://' + encoded(JSON.stringify({ add: base.server, port: 443, id: base.uuid, aid: alterId }));
    assert.equal(parseURI(uri)?.detail.alterId, Number(alterId ?? 0), String(alterId));
    assert.equal(normalizeNode({ ...base, alterId }).detail.alterId ?? 0, Number(alterId ?? 0), String(alterId));
  }
});
