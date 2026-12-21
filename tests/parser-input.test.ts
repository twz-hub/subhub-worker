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
