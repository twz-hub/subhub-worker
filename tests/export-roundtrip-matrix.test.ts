import assert from 'node:assert/strict';
import test from 'node:test';
import { diagnoseExportCompatibility, EXPORT_COMPATIBILITY_FORMATS } from '../src/export-compatibility-v2.ts';
import { buildConfig, configYAML, exportLinks, toSingboxConfig } from '../src/exporter.ts';
import { fingerprint, parsePayload } from '../src/parser.ts';
import { checkExportPage } from '../src/export-preflight.ts';
import type { NodeRecord } from '../src/types.ts';

const detail = { type: 'vless', server: 'edge.example.invalid', port: 443,
  uuid: '11111111-1111-4111-8111-111111111111', tls: true, network: 'ws', sni: 'tls.example.invalid',
  'ws-opts': { path: '/client?source=matrix', headers: { Host: 'cdn.example.invalid' } } };
const node = { id: 'matrix', name: 'Matrix node', detail, type: detail.type, server: detail.server, port: detail.port,
  disabled: false, pinned: false, status: 'unknown', country: 'OTHER', node_group: '' } as NodeRecord;

function assertLossless(format: typeof EXPORT_COMPATIBILITY_FORMATS[number]) {
  const report = diagnoseExportCompatibility({ id: node.id, detail }, format);
  assert.equal(report.status, 'lossless', format);
  assert.deepEqual(report.droppedFields, [], format);
  assert.equal(report.missingCredentialCount, 0, format);
}

function singboxClientRoundTrip(value: unknown) {
  const config = JSON.parse(JSON.stringify(value)) as { outbounds?: Array<Record<string, any>> };
  const outbound = config.outbounds?.find(item => item.type === 'vless');
  assert.ok(outbound);
  return { detail: { type: outbound.type, server: outbound.server, port: outbound.server_port,
    uuid: outbound.uuid, tls: outbound.tls?.enabled, sni: outbound.tls?.server_name,
    network: outbound.transport?.type,
    'ws-opts': { path: outbound.transport?.path, headers: outbound.transport?.headers } } };
}

test('Clash format round-trips through the subscription parser', async () => {
  assertLossless('clash');
  const output = configYAML(buildConfig([node]).config);
  const parsed = parsePayload(output);
  assert.equal(parsed.kind, 'clash');
  assert.deepEqual(parsed.errors, []);
  assert.equal(await fingerprint(parsed.nodes[0].detail), await fingerprint(detail));
});

test('Mihomo format round-trips through its Clash-compatible subscription parser', async () => {
  assertLossless('mihomo');
  const output = configYAML(buildConfig([node]).config);
  const parsed = parsePayload(output);
  assert.equal(parsed.kind, 'clash');
  assert.deepEqual(parsed.errors, []);
  assert.equal(await fingerprint(parsed.nodes[0].detail), await fingerprint(detail));
});

test('links format round-trips through the link importer', async () => {
  assertLossless('links');
  const output = exportLinks([node], false, false);
  const parsed = parsePayload(output.text);
  assert.equal(output.proxy_count, 1);
  assert.equal(output.skipped, 0);
  assert.equal(parsed.kind, 'links');
  assert.deepEqual(parsed.errors, []);
  assert.equal(await fingerprint(parsed.nodes[0].detail), await fingerprint(detail));
});

test('base64 format round-trips through the base64 importer', async () => {
  assertLossless('base64');
  const output = exportLinks([node], false, true);
  const parsed = parsePayload(output.text);
  assert.equal(output.proxy_count, 1);
  assert.equal(output.skipped, 0);
  assert.equal(parsed.kind, 'base64');
  assert.deepEqual(parsed.errors, []);
  assert.equal(await fingerprint(parsed.nodes[0].detail), await fingerprint(detail));
});

test('sing-box format round-trips through the sing-box client JSON model', async () => {
  assertLossless('singbox');
  assert.deepEqual([...EXPORT_COMPATIBILITY_FORMATS].sort(), ['base64', 'clash', 'links', 'mihomo', 'singbox']);
  const singbox = toSingboxConfig([node]);
  assert.equal(singbox.info.skipped, 0);
  assert.deepEqual(await fingerprint(singboxClientRoundTrip(singbox.config).detail), await fingerprint(detail));
});

test('preflight reimports mixed transport pages with pinned ordering and reports explicit UDP loss', () => {
  const settings = { exclude_dead_in_sub: false, clash_dns: true };
  const grpc = { ...node, id: 'grpc', pinned: true, detail: { type: 'trojan', password: 'encoded + #',
    server: 'test.invalid', port: 443, network: 'grpc', 'grpc-opts': { 'grpc-service-name': 'service' } } };
  const udp = { ...node, id: 'udp', detail: { ...detail, udp: false } };
  for (const format of EXPORT_COMPATIBILITY_FORMATS) {
    const checks = checkExportPage([node, grpc, udp], format, settings);
    assert.deepEqual(checks.slice(0, 2).map(check => check.status), ['verified', 'verified'], format);
    if (format === 'clash' || format === 'mihomo') assert.equal(checks[2].status, 'verified');
    else assert.deepEqual(checks[2], { id: 'udp', status: 'lossy', codes: ['FIELDS_NOT_ENCODABLE'], fields: ['udp'] });
  }
});

test('preflight rejects missing credentials and sanitizes user-defined field names without masking neighboring checks', () => {
  const invalid = { ...node, id: 'invalid', detail: { ...detail, uuid: '' } };
  const unsupported = { ...node, id: 'unsupported', detail: { ...detail, PRIVATE_MARKER: 'PRIVATE_VALUE' } };
  const checks = checkExportPage([invalid, unsupported, node], 'links', { exclude_dead_in_sub: false, clash_dns: false });
  assert.deepEqual(checks.map(check => check.status), ['blocked', 'blocked', 'verified']);
  assert.ok(checks[0].codes.includes('AUTHENTICATION_FIELD_EMPTY'));
  assert.doesNotMatch(JSON.stringify(checks), /PRIVATE|example\.invalid|11111111/);
});
