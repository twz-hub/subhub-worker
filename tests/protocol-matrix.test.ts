import assert from 'node:assert/strict';
import test from 'node:test';
import { protocolCompatibilityMatrix } from '../src/protocol-matrix';
import { buildExportCompatibilityPlan } from '../src/export-compatibility-v2';
import { checkExportPage } from '../src/export-preflight';
import { buildConfig, configYAML, exportLinks, toSingboxConfig } from '../src/exporter';
import { fingerprint, parsePayload } from '../src/parser';
import type { NodeRecord } from '../src/types';

const uuid = '11111111-1111-4111-8111-111111111111';
const credentials: Record<string, Record<string, unknown>> = {
  ss: { cipher: 'aes-128-gcm', password: 'pw' },
  ssr: { cipher: 'aes-128-cfb', password: 'pw', protocol: 'origin', obfs: 'plain' },
  vmess: { uuid }, vless: { uuid }, trojan: { password: 'pw' },
  hysteria: { 'auth-str': 'pw', up: 100, down: 100 }, hysteria2: { password: 'pw' },
  tuic: { uuid, password: 'pw' }, anytls: { password: 'pw', tls: true },
  http: { username: 'reader', password: 'pw' }, socks5: { username: 'reader', password: 'pw' },
  snell: { psk: 'pw', version: 3 },
};

test('machine matrix agrees with actual basic converters and structured import for every advertised protocol', async () => {
  const matrix = protocolCompatibilityMatrix();
  assert.deepEqual(matrix.protocols.map(row => row.type).sort(), Object.keys(credentials).sort());
  for (const row of matrix.protocols) {
    const detail = { type: row.type, server: 'matrix.example.invalid', port: 443, ...credentials[row.type] };
    const node = { id: 'matrix', name: '矩阵 + #', detail, type: row.type, server: detail.server,
      port: 443, status: 'unknown', disabled: false, pinned: false, country: 'OTHER', node_group: '' } as NodeRecord;
    const structured = parsePayload(configYAML(buildConfig([node]).config));
    assert.deepEqual(structured.errors, [], row.type);
    assert.equal(await fingerprint(structured.nodes[0].detail), await fingerprint(detail), row.type);
    const preview = buildExportCompatibilityPlan([node]);
    for (const item of preview.byFormat) {
      const format = item.format === 'mihomo' ? 'clash' : item.format;
      assert.equal(item.unsupported === 0, row[format], `${row.type} in ${item.format}`);
      const [check] = checkExportPage([node], item.format, { exclude_dead_in_sub: false, clash_dns: false });
      assert.equal(check.status, row[item.format] ? 'verified' : 'blocked', `${row.type} in ${item.format}: ${check.fields}`);
    }
    assert.equal(toSingboxConfig([node]).info.proxy_count === 1, row.singbox, row.type);
    for (const encoded of [false, true]) {
      const output = exportLinks([node], false, encoded);
      assert.equal(output.skipped === 0, row.links, row.type);
      if (row.links) {
        const parsed = parsePayload(output.text);
        assert.deepEqual(parsed.errors, [], row.type);
        assert.equal(await fingerprint(parsed.nodes[0].detail), await fingerprint(detail), row.type);
      }
    }
  }
});

test('matrix projection is independent per call and promises no client runtime validation', () => {
  const first = protocolCompatibilityMatrix();
  first.protocols[0].notes.push('mutated');
  assert.equal(protocolCompatibilityMatrix().protocols[0].notes.includes('mutated'), false);
  assert.equal(first.clientRuntimeVerified, false);
});
