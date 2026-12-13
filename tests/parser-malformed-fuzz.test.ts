import assert from 'node:assert/strict';
import test from 'node:test';
import { MAX_IMPORT_LINE_LENGTH, parsePayload, parseSubscriptionResponse } from '../src/parser.ts';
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
