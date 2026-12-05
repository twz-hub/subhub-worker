import assert from 'node:assert/strict';
import test from 'node:test';
import { buildConfig, exportLinks, toSingboxConfig } from '../src/exporter.ts';
import { fingerprint, parsePayload, parseURI } from '../src/parser.ts';
import type { NodeRecord } from '../src/types.ts';

const pin = 'ab'.repeat(32);
const endpoint = 'synthetic-pin.example.invalid:443';
const link = (scheme = 'hy2', query = `pinSHA256=${pin}`) =>
  `${scheme}://synthetic-password@${endpoint}/?${query}#synthetic-pin`;

test('Hysteria2 share links cannot discard a certificate pin while retaining insecure TLS', () => {
  for (const scheme of ['hy2', 'hysteria2']) {
    for (const options of ['', 'insecure=0&', 'insecure=false&', 'insecure=1&', 'insecure=true&', 'allowInsecure=1&']) {
      const uri = link(scheme, `${options}pinSHA256=${pin}`);
      assert.equal(parseURI(uri), null, `${scheme} ${options}`);
      const result = parsePayload(uri);
      assert.equal(result.nodes.length, 0);
      assert.ok(result.errors.some(error => error.includes('pinSHA256')), `${scheme} ${options}`);
      assert.ok(result.errors.every(error => !error.includes(pin) && !error.includes('synthetic-password')));
    }
  }
});

test('empty, repeated and URL-encoded Hysteria2 pin parameters cannot bypass rejection', () => {
  for (const query of ['pinSHA256', 'pinSHA256=', `pinSHA256=&pinSHA256=${pin}`,
    `pinSHA256=${pin}&pinSHA256=`, `pin%53HA256=${pin}`, `pinSHA256=${encodeURIComponent('AB:'.repeat(31) + 'AB')}`]) {
    const result = parsePayload(link('hy2', query));
    assert.equal(result.nodes.length, 0, query);
    assert.ok(result.errors.some(error => error.includes('pinSHA256')), query);
  }
});

test('plain and Base64 mixed feeds keep valid nodes and report rejected pinned Hysteria2 links', () => {
  const valid = link('hy2', 'sni=tls.example.invalid');
  const input = `${valid}\n${link('hysteria2', `insecure=1&pinSHA256=${pin}`)}`;
  for (const payload of [input, Buffer.from(input).toString('base64')]) {
    const result = parsePayload(payload);
    assert.equal(result.nodes.length, 1);
    assert.equal(result.nodes[0].detail['skip-cert-verify'], undefined);
    assert.equal(result.errors.length, 1);
    assert.match(result.errors[0], /第 2 行.*pinSHA256/);
  }
  const encodedPinned = parsePayload(Buffer.from(link()).toString('base64'));
  assert.equal(encodedPinned.nodes.length, 0);
  assert.ok(encodedPinned.errors.some(error => error.includes('pinSHA256')));
});

test('unpinned Hysteria2 imports and existing structured certificate fields retain their behavior', async () => {
  for (const insecure of ['0', '1']) {
    const parsed = parsePayload(link('hy2', `insecure=${insecure}&sni=tls.example.invalid`));
    assert.deepEqual(parsed.errors, []);
    assert.equal(parsed.nodes.length, 1);
    assert.equal(parsed.nodes[0].detail['skip-cert-verify'], insecure === '1' ? true : undefined);
  }
  const original = { name: 'synthetic-pin', type: 'hysteria2', server: 'synthetic-pin.example.invalid',
    port: 443, password: 'synthetic-password', fingerprint: pin, 'skip-cert-verify': true };
  const parsed = parsePayload(JSON.stringify({ proxies: [original] }));
  assert.deepEqual(parsed.errors, []);
  assert.equal(parsed.nodes.length, 1);
  const detail = parsed.nodes[0].detail;
  const node = { id: 'synthetic-pin', name: parsed.nodes[0].name, type: detail.type, server: detail.server,
    port: detail.port, detail, disabled: false, pinned: false, status: 'unknown', country: 'OTHER',
    node_group: '' } as NodeRecord;
  assert.equal(buildConfig([node]).config.proxies[0].fingerprint, pin);
  assert.equal(toSingboxConfig([node]).info.skipped, 1);
  assert.equal(exportLinks([node]).skipped, 1);
  assert.notEqual(await fingerprint(detail), await fingerprint({ ...detail, fingerprint: 'cd'.repeat(32) }));
});
