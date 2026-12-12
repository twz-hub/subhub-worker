import assert from 'node:assert/strict';
import test from 'node:test';
import { buildConfig, exportLinks, toLink, toSingboxConfig } from '../src/exporter.ts';
import { fingerprint, parsePayload, parseURI } from '../src/parser.ts';
import type { NodeRecord } from '../src/types.ts';

const pin = 'ab'.repeat(32);
const endpoint = 'synthetic-pin.example.invalid:443';
const link = (scheme = 'hy2', query = `pinSHA256=${pin}`) =>
  `${scheme}://synthetic-password@${endpoint}/?${query}#synthetic-pin`;

test('Hysteria2 share links retain certificate pins alongside explicit TLS flags', async () => {
  for (const scheme of ['hy2', 'hysteria2']) {
    for (const options of ['', 'insecure=0&', 'insecure=false&', 'insecure=1&', 'insecure=true&', 'allowInsecure=1&']) {
      const uri = link(scheme, `${options}pinSHA256=${pin}`);
      const result = parsePayload(uri);
      assert.deepEqual(result.errors, []);
      assert.equal(result.nodes.length, 1);
      const detail = result.nodes[0].detail;
      assert.equal(detail.fingerprint, pin);
      const exported = toLink(detail, 'synthetic-pin');
      assert.ok(exported);
      assert.equal(parseURI(exported)?.detail.fingerprint, pin);
      assert.equal(await fingerprint(parseURI(exported)!.detail), await fingerprint(detail));
    }
  }
});

test('empty, repeated and malformed Hysteria2 pins are rejected', () => {
  for (const query of ['pinSHA256', 'pinSHA256=', `pinSHA256=&pinSHA256=${pin}`,
    `pinSHA256=${pin}&pinSHA256=`, `pinSHA256=${pin}&pinSHA256=${pin}`, 'pinSHA256=xyz', `pinSHA256=${'ab'.repeat(31)}`]) {
    const result = parsePayload(link('hy2', query));
    assert.equal(result.nodes.length, 0, query);
    assert.ok(result.errors.some(error => error.includes('pinSHA256')), query);
  }
  assert.equal(parseURI(`hy2://pinned.example.invalid?pinSHA256=${pin}`), null);
  assert.equal(parseURI(`hy2://synthetic-password@:443?pinSHA256=${pin}`), null);
  assert.equal(parseURI(`hy2://synthetic-password@pinned.example.invalid:65536?pinSHA256=${pin}`), null);
});

test('plain and Base64 mixed feeds keep valid pins and report malformed pins', () => {
  const valid = link('hy2', 'sni=tls.example.invalid');
  const input = `${valid}\n${link('hysteria2', 'insecure=1&pinSHA256=invalid')}`;
  for (const payload of [input, Buffer.from(input).toString('base64')]) {
    const result = parsePayload(payload);
    assert.equal(result.nodes.length, 1);
    assert.equal(result.nodes[0].detail['skip-cert-verify'], undefined);
    assert.equal(result.errors.length, 1);
    assert.match(result.errors[0], /第 2 行.*pinSHA256/);
  }
  const encodedPinned = parsePayload(Buffer.from(link()).toString('base64'));
  assert.equal(encodedPinned.nodes.length, 1);
  assert.deepEqual(encodedPinned.errors, []);
  for (const query of [`pin%53HA256=${pin}`, `pinSHA256=${encodeURIComponent('AB:'.repeat(31) + 'AB')}`]) {
    assert.equal(parseURI(link('hy2', query))?.detail.fingerprint, pin);
  }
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
  assert.equal(exportLinks([node]).skipped, 0);
  assert.equal(parseURI(exportLinks([node]).text)?.detail.fingerprint, pin);
  assert.notEqual(await fingerprint(detail), await fingerprint({ ...detail, fingerprint: 'cd'.repeat(32) }));
});
