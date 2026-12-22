import assert from 'node:assert/strict';
import test from 'node:test';
import { buildConfig, exportLinks, toLink, toSingboxConfig } from '../src/exporter';
import { parsePayload, parseURI } from '../src/parser';
import type { NodeRecord } from '../src/types';

const base = { type: 'hysteria', server: 'synthetic.example.invalid', port: 443, 'auth-str': 'synthetic' };
function node(detail: Record<string, any>): NodeRecord {
  return { id: 'synthetic', name: 'synthetic', type: detail.type, detail, server: detail.server, port: detail.port,
    disabled: false, pinned: false, status: 'unknown', country: 'OTHER', node_group: '' } as NodeRecord;
}
function converted(detail: Record<string, any>) {
  const result = toSingboxConfig([node(detail)]);
  return { ...result, outbound: result.config.outbounds.find(value => value.type === 'hysteria') };
}

test('Hysteria imports with the documented Mbps strings retain their bandwidth in both converted formats', () => {
  const parsed = parsePayload('proxies:\n  - {name: synthetic, type: hysteria, server: synthetic.example.invalid, port: 443, auth-str: synthetic, up: "30 Mbps", down: "200 Mbps"}');
  assert.equal(parsed.errors.length, 0);
  const detail = parsed.nodes[0].detail;
  const { outbound, info } = converted(detail);
  assert.equal(info.skipped, 0);
  assert.equal(outbound?.up_mbps, 30);
  assert.equal(outbound?.down_mbps, 200);
  const link = toLink(detail, 'synthetic');
  assert.ok(link);
  assert.equal(parseURI(link)?.detail.up, 30);
  assert.equal(parseURI(link)?.detail.down, 200);
  const original = buildConfig([node(detail)]).config.proxies[0];
  assert.equal(original.up, '30 Mbps');
  assert.equal(original.down, '200 Mbps');
});

test('Hysteria decimal unit conversions preserve integral Mbps and distinguish bits from bytes', () => {
  for (const [value, mbps] of [
    [30, 30], ['30', 30], ['30Mbps', 30], ['000030 Mbps', 30],
    ['1000 Kbps', 1], ['125 KBps', 1], ['1 MBps', 8], ['2 Gbps', 2000],
    ['1 GBps', 8000], ['1 Tbps', 1000000], ['1 TBps', 8000000],
    ['1000000 bps', 1], ['125000 Bps', 1], [18446744073709, 18446744073709],
  ] as const) {
    const detail = { ...base, up: value, down: value };
    const result = converted(detail);
    assert.equal(result.info.skipped, 0, String(value));
    assert.equal(result.outbound?.up_mbps, mbps, String(value));
    assert.equal(result.outbound?.down_mbps, mbps, String(value));
    const link = toLink(detail, 'synthetic');
    assert.ok(link, String(value));
    const reparsed = parseURI(link);
    assert.equal(reparsed?.detail.up, mbps, String(value));
    assert.equal(reparsed?.detail.down, mbps, String(value));
    assert.equal(buildConfig([node(detail)]).config.proxies[0].up, value);
  }
});

test('nonintegral Mbps uses exact bytes in sing-box and is counted as skipped for URI export', () => {
  for (const [up, bytes] of [
    ['640 KBps', '640000'], ['500 Kbps', '62500'], ['16384 Bps', '16384'],
    ['131072 bps', '16384'], ['18446744073709551615 Bps', '18446744073709551615'],
  ]) {
    const detail = { ...base, up, down: '30 Mbps' };
    const { outbound, info } = converted(detail);
    assert.equal(info.skipped, 0, up);
    assert.equal(outbound?.up, bytes + ' Bps', up);
    assert.equal(outbound?.up_mbps, undefined, up);
    assert.equal(outbound?.down_mbps, 30, up);
    assert.deepEqual(exportLinks([node(detail)]), { text: '', proxy_count: 0, skipped: 1 });
    assert.equal(buildConfig([node(detail)]).config.proxies[0].up, up);
  }
});

test('explicit invalid Hysteria bandwidth is skipped without inventing defaults or invalid numeric output', () => {
  for (const value of [0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER, false, true, [], {},
    '0', '-1', '1.5', '1.5 Mbps', 'invalid', '30 mbps', '30 MBPS', '1 MiBps', ' ',
    '16383 Bps', '131071 bps', '18446744073710', '18446744073709551616 Bps', '9'.repeat(10000)]) {
    for (const field of ['up', 'down']) {
      const detail = { ...base, up: 30, down: 200, [field]: value };
      const result = converted(detail);
      assert.equal(result.info.proxy_count, 1, `${field}: ${String(value).slice(0, 40)}`);
      assert.equal(result.info.skipped, 0, `${field}: ${String(value).slice(0, 40)}`);
      assert.ok(result.outbound, `${field}: ${String(value).slice(0, 40)}`);
      assert.equal(result.outbound?.[field], undefined);
      assert.equal(result.outbound?.[`${field}_mbps`], undefined);
      const link = toLink(detail, 'synthetic');
      assert.ok(link, `${field}: ${String(value).slice(0, 40)}`);
      assert.equal(new URL(link).searchParams.has(field === 'up' ? 'upmbps' : 'downmbps'), false);
      assert.deepEqual(exportLinks([node(detail)]), { text: link, proxy_count: 1, skipped: 0 });
      const proxy = buildConfig([node(detail)]).config.proxies[0];
      assert.equal(proxy[field], undefined);
      assert.equal(proxy[field === 'up' ? 'down' : 'up'], field === 'up' ? 200 : 30);
    }
  }
});

test('sing-box Hysteria byte bandwidth is imported with its unit intact', () => {
  const detail = { ...base, up: '640 KBps', down: '30 Mbps' };
  const output = toSingboxConfig([node(detail)]).config;
  const parsed = parsePayload(JSON.stringify(output));
  assert.deepEqual(parsed.errors, []);
  const imported = parsed.nodes.find(item => item.detail.type === 'hysteria')?.detail;
  assert.equal(imported?.up, '640000 Bps');
  assert.equal(imported?.down, 30);
});

test('omitted Hysteria bandwidth keeps existing sing-box defaults and omitted URI parameters', () => {
  for (const value of [undefined, null, '']) {
    const detail = { ...base, up: value, down: value };
    const { outbound, info } = converted(detail);
    assert.equal(info.skipped, 0);
    assert.equal(outbound?.up_mbps, 100);
    assert.equal(outbound?.down_mbps, 100);
    const link = toLink(detail, 'synthetic');
    assert.ok(link);
    const url = new URL(link);
    assert.equal(url.searchParams.has('upmbps'), false);
    assert.equal(url.searchParams.has('downmbps'), false);
    const reparsed = parseURI(link);
    assert.equal(reparsed?.detail.up, undefined);
    assert.equal(reparsed?.detail.down, undefined);
  }
});

test('Hysteria URI bandwidth queries require strict decimal integers', () => {
  for (const value of ['4.43e2', '0x1bb', ' 443 ', '1e0', '0x1', '+30']) {
    const encoded = encodeURIComponent(value);
    assert.equal(parseURI(`hysteria://synthetic@synthetic.example.invalid:443?upmbps=${encoded}&downmbps=${encoded}`), null, value);
  }
  for (const value of ['1', '30', '000030', '65535']) {
    const parsed = parseURI(`hysteria://synthetic@synthetic.example.invalid:443?upmbps=${value}&downmbps=${value}`);
    assert.ok(parsed, value);
    assert.equal(parsed.detail.up, Number(value), value);
    assert.equal(parsed.detail.down, Number(value), value);
  }
  const omitted = parseURI('hysteria://synthetic@synthetic.example.invalid:443?upmbps=&downmbps=');
  assert.ok(omitted);
  assert.equal(omitted.detail.up, undefined);
  assert.equal(omitted.detail.down, undefined);
});
