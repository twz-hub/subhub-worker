import assert from 'node:assert/strict';
import test from 'node:test';
import { exportPreflight, parseExportPreflight } from '../src/export-preflight';
import { protocolCompatibilityMatrix } from '../src/protocol-matrix';
import type { NodeRecord } from '../src/types';

const settings = { exclude_dead_in_sub: false, clash_dns: false };
function node(id: string, type: string, fields: Record<string, unknown>): NodeRecord {
  const detail = { type, server: 'private.example.invalid', port: 443, ...fields };
  return { id, name: 'PRIVATE_LABEL', type, server: detail.server, port: detail.port, detail, country: 'JP',
    disabled: false, pinned: false, status: 'unknown', node_group: '' } as NodeRecord;
}
const anytls = node('endpoint', 'anytls', { tls: true, password: 'PRIVATE_PASSWORD' });
const trojan = node('basic', 'trojan', { password: 'PRIVATE_PASSWORD' });
const preflight = (query: string, nodes: NodeRecord[] = [anytls, trojan]) =>
  exportPreflight(nodes, parseExportPreflight(new URLSearchParams(query)), settings);

test('each client profile selects its own format and keeps the matrix independent of prior calls', () => {
  const { clientProfiles } = protocolCompatibilityMatrix();
  assert.equal(clientProfiles.length, 6);
  for (const profile of clientProfiles) {
    const report = preflight(`client=${profile.client}&version=${profile.version}.3`, [trojan]);
    assert.deepEqual(report.clientProfile, profile);
    assert.equal(report.clientRuntimeVerified, false);
    assert.deepEqual(report.reports.map(page => page.format), [profile.format]);
    assert.equal(report.reports[0].pageVerified, true);
    assert.deepEqual(report.reports[0].issues, []);
  }
  clientProfiles[0].protocols.push('invalid');
  assert.equal(protocolCompatibilityMatrix().clientProfiles[0].protocols.includes('invalid'), false);
});

test('profile selection rejects incomplete, ambiguous, malformed and unknown requests before preflight', () => {
  for (const query of ['client=clash', 'version=1.18', 'client=clash&version=', 'client=&version=1.18',
    'client=singbox&version=1.15', 'client=clash&version=1.18&format=mihomo', 'client=mihomo&version=1.18&format=links',
    'client=singbox&version=1.11&client=singbox', 'client=mihomo&version=1.19&version=1.19.3', 'client=unknown&version=1.18',
    'client=singbox&version=1.12.01', 'client=singbox&version=1.12.1-rc.1', 'client=singbox&version=1.12.1.2']) {
    assert.throws(() => parseExportPreflight(new URLSearchParams(query)), /档案无效|参数无效/, query);
  }
  assert.equal(preflight('').reports.length, 5);
  assert.equal(preflight('format=singbox').reports[0].pageVerified, true);
});

test('the sing-box 1.12 AnyTLS boundary affects one node without marking its neighbors incompatible', () => {
  const first = preflight('client=singbox&version=1.11&format=singbox&limit=1').reports[0];
  assert.equal(first.pageVerified, false);
  assert.equal(first.nextOffset, 1);
  assert.equal(first.checks[0].status, 'blocked');
  assert.equal(first.issues[0].severity, 'error');
  assert.equal(first.issues[0].code, 'CLIENT_ANYTLS_REQUIRES_1_12');
  assert.match(first.issues[0].remediation, /1\.12/);
  assert.doesNotMatch(JSON.stringify(first), /PRIVATE|private\.example/);
  assert.equal(preflight('client=singbox&version=1.11&offset=1').reports[0].pageVerified, true);
  assert.equal(preflight('client=singbox&version=1.12.0').reports[0].pageVerified, true);
});

test('YAML profile reviews distinguish uncertain protocol and transport support from a converter failure', () => {
  const xhttp = node('transport', 'vless', { network: 'xhttp', uuid: '11111111-1111-4111-8111-111111111111',
    'xhttp-opts': { path: '/PRIVATE_PATH' } });
  const legacy = preflight('client=clash&version=1.18', [xhttp]).reports[0];
  assert.equal(legacy.checks[0].status, 'unverified');
  assert.equal(legacy.issues[0].code, 'CLIENT_PROTOCOL_REVIEW');
  const modern = preflight('client=mihomo&version=1.19', [xhttp, trojan]).reports[0];
  assert.deepEqual(modern.checks.map(check => check.status), ['unverified', 'verified']);
  assert.equal(modern.issues[0].code, 'CLIENT_TRANSPORT_REVIEW');
  assert.equal(modern.issues[0].severity, 'warning');
  assert.equal(modern.pageVerified, false);
  assert.doesNotMatch(JSON.stringify(modern), /PRIVATE|11111111/);
});

test('generic preflight keeps individual issue fields separate and limits guidance to known field names', () => {
  const malformed = node('broken', 'trojan', { password: '', PRIVATE_OPTION: 'SECRET' });
  const lossy = node('lossy', 'trojan', { password: 'PRIVATE_PASSWORD', udp: false });
  const { issues } = preflight('format=links', [malformed, lossy]).reports[0];
  assert.deepEqual(issues.find(item => item.code === 'AUTHENTICATION_FIELD_EMPTY')?.fields, ['password']);
  assert.ok(issues.some(item => item.severity === 'warning' && item.fields.includes('udp')));
  assert.ok(issues.some(item => item.severity === 'error' && item.fields.includes('other')));
  assert.ok(issues.every(item => item.remediation.length > 0));
  assert.doesNotMatch(JSON.stringify(issues), /PRIVATE|SECRET|private\.example/);
});
