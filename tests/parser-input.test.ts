import assert from 'node:assert/strict';
import test from 'node:test';
import { MAX_IMPORT_LINES, MAX_IMPORT_LINE_LENGTH, parsePayload } from '../src/parser.ts';
import { checkImportTextBounds, invalidBase64Utf8, invalidImportDocument } from '../src/parser-input.ts';

test('extracted parser bounds preserve public constants and exact semantic limits', () => {
  assert.equal(MAX_IMPORT_LINES, 200_000);
  assert.equal(MAX_IMPORT_LINE_LENGTH, 256 * 1024);
  assert.doesNotThrow(() => checkImportTextBounds('x'.repeat(MAX_IMPORT_LINE_LENGTH)));
  assert.throws(() => checkImportTextBounds('x'.repeat(MAX_IMPORT_LINE_LENGTH + 1)), /单行导入内容/);
  assert.doesNotThrow(() => checkImportTextBounds('x'.repeat(MAX_IMPORT_LINE_LENGTH + 1), true));
  assert.doesNotThrow(() => checkImportTextBounds('\n'.repeat(MAX_IMPORT_LINES - 1)));
  assert.throws(() => checkImportTextBounds('\n'.repeat(MAX_IMPORT_LINES)), /行限制/);
});

test('document guards retain exact rejection categories without echoing content', () => {
  const html = '<html>PRIVATE</html>';
  assert.deepEqual(invalidImportDocument(html), parsePayload(html));
  const control = '\u0001PRIVATE';
  assert.deepEqual(invalidImportDocument(control), parsePayload(control));
  assert.equal(invalidImportDocument('plain\ttext\r\n'), null);
  assert.doesNotMatch(JSON.stringify(invalidImportDocument(html)), /PRIVATE/);
});

test('UTF8 validation distinguishes malformed bytes from a valid replacement character', () => {
  assert.equal(invalidBase64Utf8('/w==', '\ufffd'), true);
  assert.equal(invalidBase64Utf8(Buffer.from('\ufffd').toString('base64'), '\ufffd'), false);
  assert.equal(invalidBase64Utf8('plain', 'plain'), false);
});

test('sing-box allows helper outbounds in addition to 5000 nodes, not a 5001st proxy', () => {
  const proxy = { type: 'http', server: 'edge.example', server_port: 443 };
  const outbounds = Array(5000).fill(proxy);
  outbounds.push({ type: 'direct' });
  assert.equal(parsePayload(JSON.stringify({ outbounds }, null, 2)).nodes.length, 5000);
  outbounds.push(proxy);
  assert.throws(() => parsePayload(JSON.stringify({ outbounds }, null, 2)), /最多导入 5000 个节点/);
});

test('malformed sing-box rows are reported rather than silently accepting partial feeds', () => {
  const outbounds = [null, 12, [], {}, { type: 1 }, { type: 'selector' }, { type: 'direct' },
    { type: 'http', server: 'edge.example', server_port: 443 }];
  const parsed = parsePayload(JSON.stringify({ outbounds }));
  assert.equal(parsed.nodes.length, 1);
  assert.deepEqual(parsed.errors, Array.from({ length: 5 }, (_, index) => `第 ${index + 1} 项 sing-box 出站配置无效`));
});

test('sing-box byte bandwidth and plugin options retain their representation', () => {
  const parsed = parsePayload(JSON.stringify({ outbounds: [
    { type: 'hysteria', server: 'edge.example', server_port: 443, auth_str: 'secret', up: '640 KBps', down_mbps: 30 },
    { type: 'shadowsocks', server: 'edge.example', server_port: 443, method: 'aes-128-gcm', password: 'secret',
      plugin: 'obfs-local', plugin_opts: 'obfs=http;obfs-host=edge.example' },
  ] }));
  assert.deepEqual(parsed.errors, []);
  assert.equal(parsed.nodes[0].detail.up, '640 KBps');
  assert.deepEqual(parsed.nodes[1].detail['plugin-opts'], { mode: 'http', host: 'edge.example' });
});

test('sing-box proxy options without a supported conversion reject the feed row', () => {
  for (const field of ['multiplex', 'packet_encoding', 'udp_over_tcp']) {
    const parsed = parsePayload(JSON.stringify({ outbounds: [{ type: 'http', server: 'edge.example', server_port: 443, [field]: {} }] }));
    assert.equal(parsed.nodes.length, 0, field);
    assert.deepEqual(parsed.errors, ['第 1 项 sing-box 出站配置无效'], field);
  }
});

test('VMess and sing-box JSON reject duplicate keys before native parsing', () => {
  const vmess = Buffer.from('{"v":"2","add":"edge.example","add":"other.example","id":"id"}').toString('base64');
  assert.equal(parsePayload(`vmess://${vmess}`).nodes.length, 0);
  assert.equal(parsePayload('{"outbounds":[{"type":"http","server":"edge.example","server":"other.example","server_port":443}]}').nodes.length, 0);
});

test('VMess rejects non-scalar identity, cipher and alterId fields', () => {
  const cases = [
    JSON.stringify({ add: 'edge.example', port: 443, id: { nested: true } }),
    JSON.stringify({ add: 'edge.example', port: 443, id: 'synthetic-id', scy: { nested: true } }),
    JSON.stringify({ add: 'edge.example', port: 443, id: 'synthetic-id', aid: { nested: true } }),
    JSON.stringify({ add: 'edge.example', port: 443, id: 'synthetic-id', aid: null }),
    '{"add":"edge.example","port":443,"id":"synthetic-id","aid":1e309}',
  ];
  for (const body of cases) {
    const encoded = Buffer.from(body).toString('base64');
    assert.equal(parsePayload(`vmess://${encoded}`).nodes.length, 0, body);
  }
});

test('VMess rejects malformed UTF-8 hidden inside JSON strings', () => {
  const prefix = Buffer.from('{"add":"edge.example","port":443,"id":"synthetic-');
  const suffix = Buffer.from('id"}');
  const encoded = Buffer.concat([prefix, Buffer.from([0xff]), suffix]).toString('base64');
  assert.equal(parsePayload(`vmess://${encoded}`).nodes.length, 0);
});

test('VMess and sing-box reject deeply nested JSON before native parsing', () => {
  const nested = '['.repeat(65) + '0' + ']'.repeat(65);
  const vmess = Buffer.from(`{"add":"edge.example","port":443,"id":"synthetic-id","extra":${nested}}`).toString('base64');
  assert.equal(parsePayload(`vmess://${vmess}`).nodes.length, 0);
  assert.equal(parsePayload(`{"outbounds":[],"extra":${nested}}`).nodes.length, 0);
});

test('sing-box helper outbounds do not consume the node cap, but total input stays bounded', () => {
  const proxy = { type: 'http', server: 'edge.example', server_port: 443 };
  const accepted = Array.from({ length: 5000 }, () => proxy).concat(Array.from({ length: 5100 }, () => ({ type: 'direct' })));
  assert.equal(parsePayload(JSON.stringify({ outbounds: accepted }, null, 2)).nodes.length, 5000);
  const rejected = accepted.concat({ type: 'direct' });
  assert.throws(() => parsePayload(JSON.stringify({ outbounds: rejected }, null, 2)), /最多导入 5000 个节点/);
});

test('import bounds and URI feeds accept mixed CR, CRLF and LF separators', () => {
  const first = 'trojan://first@example.com:443#first';
  const second = 'vless://second@example.com:443#second';
  const content = `\ufeff${first}  \r${second}\t\n${first}\r\n${second}`;
  assert.doesNotThrow(() => checkImportTextBounds(content));
  assert.throws(() => checkImportTextBounds('\r'.repeat(MAX_IMPORT_LINES)), /行限制/);
  const parsed = parsePayload(content);
  assert.deepEqual(parsed.errors, []);
  assert.deepEqual(parsed.nodes.map(node => node.name), ['first', 'second', 'first', 'second']);
});

test('Clash YAML accepts CR-only and mixed line separators', () => {
  const yaml = 'proxies:\r  - {name: first, type: trojan, server: first.example, port: 443, password: pw}\r\n' +
    '  - {name: second, type: vless, server: second.example, port: 65535, uuid: id}\n';
  const parsed = parsePayload(yaml);
  assert.deepEqual(parsed.errors, []);
  assert.deepEqual(parsed.nodes.map(node => node.name), ['first', 'second']);
});
