import assert from 'node:assert/strict';
import test from 'node:test';
import { detectExportClientProfile, exportClientProfiles, migrateExportClientProfile, parseExportNegotiation } from '../src/export-client-profiles';
import { exportPreflight, negotiateExport, parseExportPreflight } from '../src/export-preflight';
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

test('negotiated protocols intersect each immutable profile and strict mode refuses a partial export', () => {
  const capabilities = { protocols: ['anytls', 'trojan'], networks: ['tcp'] };
  const request = { client: 'singbox', version: '1.11', capabilities };
  const strict = negotiateExport([anytls, trojan], parseExportNegotiation(request), settings);
  assert.deepEqual(strict.report.accepted, { protocols: ['trojan'], networks: ['tcp'] });
  assert.deepEqual(strict.report.rejected, [{ protocol: 'anytls', reason: 'OUTSIDE_CLIENT_PROFILE' }]);
  assert.equal(strict.report.outcome, 'blocked');
  assert.deepEqual(strict.nodes, []);
  const degraded = negotiateExport([anytls, trojan], parseExportNegotiation({ ...request, strategy: 'omit_unsupported' }), settings);
  assert.equal(degraded.report.outcome, 'degraded');
  assert.deepEqual(degraded.nodes, [trojan]);
  assert.deepEqual(degraded.report.excluded, [{ id: anytls.id, codes: ['CLIENT_ANYTLS_REQUIRES_1_12'] }]);
  assert.doesNotMatch(JSON.stringify(degraded.report), /PRIVATE|private\.example/);
  const supported = negotiateExport([anytls, trojan], parseExportNegotiation({ ...request, version: '1.12' }), settings);
  assert.equal(supported.report.outcome, 'accepted');
  assert.deepEqual(supported.nodes, [anytls, trojan]);
});

test('capabilities fail closed on unsupported networks, lossy conversions and an empty intersection', () => {
  const request = parseExportNegotiation({ client: 'auto', capabilities: { protocols: ['trojan'], networks: ['tcp', 'xhttp'] },
    strategy: 'omit_unsupported' }, 'sing-box/1.13.0 PRIVATE_BUILD');
  const websocket = node('websocket', 'trojan', { password: 'PRIVATE_PASSWORD', network: 'ws', 'ws-opts': { path: '/' } });
  const missing = node('missing', 'trojan', { password: '' });
  const result = negotiateExport([websocket, missing, anytls, { ...trojan, disabled: true }], request, settings);
  assert.equal(result.report.source, 'user_agent_signature');
  assert.deepEqual(result.report.rejected, [{ network: 'xhttp', reason: 'TRANSPORT_UNSUPPORTED' }]);
  assert.equal(result.report.outcome, 'blocked');
  assert.deepEqual(result.report.excluded.map(item => item.codes[0]),
    ['NETWORK_NOT_NEGOTIATED', 'AUTHENTICATION_FIELD_EMPTY', 'PROTOCOL_NOT_NEGOTIATED']);
  assert.doesNotMatch(JSON.stringify(result.report), /PRIVATE|private\.example/);
  assert.throws(() => negotiateExport(Array(501).fill(trojan), request, settings), /500/);
});

test('negotiation rejects malformed declarations before inventory access', () => {
  const capabilities = { protocols: ['trojan'], networks: ['tcp'] };
  const request = { client: 'clash', version: '1.18', capabilities };
  for (const override of [{ client: 'auto' }, { version: null }, { strategy: 'strip_tls' }, { download: 1 }, { raw: true },
    { capabilities: { ...capabilities, protocols: [] } }, { capabilities: { ...capabilities, networks: ['tcp', 'tcp'] } },
    { capabilities: { ...capabilities, networks: ['unknown'] } }, { capabilities: { ...capabilities, credential: true } },
    { capabilities: { protocols: ['trojan'] } }, { capabilities: null }]) {
    assert.throws(() => parseExportNegotiation({ ...request, ...override }), /无效/);
  }
});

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

test('legacy profile archives migrate to a canonical versioned profile without changing capabilities', () => {
  const current = exportClientProfiles()[0];
  const old = { client: current.client, version: current.version, format: current.format, scope: current.scope,
    protocols: [...current.protocols], reviewNetworks: [...current.reviewNetworks] };
  const schemaV1 = { schemaVersion: 1, ...old };
  assert.deepEqual(migrateExportClientProfile(old), current);
  assert.deepEqual(migrateExportClientProfile(schemaV1), current);
  assert.deepEqual(migrateExportClientProfile(current), current);
  assert.notEqual(migrateExportClientProfile(old).protocols, old.protocols);

  for (const tampered of [
    { ...current, profileId: 'mihomo-1-18' },
    { ...current, revision: 2 },
    { ...current, protocols: [...current.protocols, 'unsupported'] },
    { ...current, reviewNetworks: [] },
    { ...current, undocumented: true },
    { ...current, schemaVersion: 3 },
    { ...old, client: 'clash', version: '1.19' },
  ]) {
    assert.throws(() => migrateExportClientProfile(tampered), /档案结构无效/);
  }
});

test('client version detection accepts one known signature and never echoes user-agent data', () => {
  assert.equal(detectExportClientProfile('Mihomo/1.19.2 (linux; amd64)')?.profileId, 'mihomo-1-19');
  assert.equal(detectExportClientProfile('clash.meta/v1.18.0')?.client, 'mihomo');
  assert.equal(detectExportClientProfile('sing-box/1.12.0')?.client, 'singbox');
  assert.equal(detectExportClientProfile('singbox/v1.13')?.profileId, 'singbox-1-13');
  assert.equal(detectExportClientProfile('clash/1.18.4')?.client, 'clash');
  assert.equal(detectExportClientProfile('mihomo/1.19.0 clash/1.18.0'), undefined);
  assert.equal(detectExportClientProfile('mihomo/1.19.0 mihomo/1.19.0'), undefined);
  assert.equal(detectExportClientProfile('mihomo/1.19.0;singbox/1.12.0'), undefined);
  assert.equal(detectExportClientProfile('mihomo/1.19.0 Clash/unknown'), undefined);
  assert.equal(detectExportClientProfile(`mihomo/1.19.0 ${'测'.repeat(170)}`), undefined);
  assert.equal(detectExportClientProfile(`mihomo/1.19.0 ${'x'.repeat(512)}`), undefined);
  assert.throws(() => detectExportClientProfile('mihomo/1.20.0'), /客户端或版本档案无效/);

  const userAgent = 'Mihomo/1.19.2 PRIVATE_BUILD_TOKEN';
  const report = exportPreflight([trojan], parseExportPreflight(new URLSearchParams('client=auto'), userAgent), settings);
  assert.deepEqual(report.clientDetection, { source: 'user_agent_signature', verified: false });
  assert.equal(report.clientProfile?.client, 'mihomo');
  assert.doesNotMatch(JSON.stringify(report), /PRIVATE_BUILD_TOKEN|Mihomo/);
  assert.throws(() => parseExportPreflight(new URLSearchParams('client=auto')),
    /无法从客户端版本签名识别/);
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
