import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeNode, parsePayload } from '../src/parser.ts';
import { buildConfig, exportLinks, toLink, toSingboxConfig } from '../src/exporter.ts';
import { restoreBackup } from '../src/backups.ts';
import type { Env, NodeRecord } from '../src/types.ts';

const base = { type: 'vless', server: 'tls.example.invalid', port: 443,
  uuid: '11111111-1111-4111-8111-111111111111' };
const asNode = (detail: Record<string, unknown>) => ({ id: 'synthetic', name: 'Synthetic TLS', detail,
  type: detail.type, server: detail.server, port: detail.port, status: 'unknown', country: 'OTHER',
  disabled: false, pinned: false, node_group: '' } as NodeRecord);

test('quoted boolean and other invalid TLS flags are rejected before import', () => {
  for (const key of ['tls', 'skip-cert-verify']) {
    for (const value of ['false', 'true', '', 0, 1, [], {}]) {
      const detail = { ...base, [key]: value };
      assert.throws(() => normalizeNode(detail), /TLS.*布尔/);
      const parsed = parsePayload(JSON.stringify({ proxies: [{ ...detail, name: 'Synthetic invalid TLS' }] }));
      assert.equal(parsed.nodes.length, 0);
      assert.equal(parsed.errors.length, 1);
    }
  }
});

test('valid boolean TLS flags keep verification enabled unless explicitly disabled', () => {
  for (const insecure of [false, true]) {
    const detail = { ...base, tls: true, 'skip-cert-verify': insecure };
    assert.equal(normalizeNode(detail).detail['skip-cert-verify'], insecure);
    const config = toSingboxConfig([asNode(detail)]).config;
    const proxy = config.outbounds.find(outbound => outbound.type === 'vless');
    assert.equal(proxy?.tls.enabled, true);
    assert.equal(Boolean(proxy?.tls.insecure), insecure);
  }
  const plain = toSingboxConfig([asNode({ ...base, tls: false, 'skip-cert-verify': false })]).config;
  assert.equal(plain.outbounds.find(outbound => outbound.type === 'vless')?.tls, undefined);
});

test('ECH enable follows the same strict boolean rule without disabling ECH implicitly', () => {
  for (const enable of ['false', 'true', 0, 1]) {
    assert.throws(() => normalizeNode({ ...base, type: 'anytls', password: 'synthetic', 'ech-opts': { enable } }), /TLS.*布尔/);
  }
  assert.equal(normalizeNode({ ...base, type: 'anytls', password: 'synthetic', 'ech-opts': { enable: false } }).detail['ech-opts'].enable, false);
});

test('legacy stored invalid TLS flags cannot become insecure exports', () => {
  for (const detail of [{ ...base, tls: 'false' }, { ...base, tls: true, 'skip-cert-verify': 'false' },
    { ...base, type: 'anytls', password: 'synthetic', 'ech-opts': { enable: 'false' } }]) {
    const node = asNode(detail);
    assert.throws(() => buildConfig([node]), /TLS.*布尔/);
    assert.throws(() => toSingboxConfig([node]), /TLS.*布尔/);
    assert.equal(toLink(detail, 'synthetic'), null);
    assert.deepEqual(exportLinks([node]), { text: '', proxy_count: 0, skipped: 1 });
    assert.equal(node.detail, detail);
  }
});

test('a backup containing only invalid TLS flags is rejected before database access', async () => {
  let databaseCalls = 0;
  const env = { DB: { prepare() { databaseCalls++; throw new Error('UNEXPECTED_DATABASE_ACCESS'); },
    batch() { databaseCalls++; throw new Error('UNEXPECTED_DATABASE_ACCESS'); } } } as unknown as Env;
  await assert.rejects(restoreBackup(env, { version: 3,
    nodes: [{ ...asNode({ ...base, tls: true, 'skip-cert-verify': 'false' }), name: 'Invalid TLS only' }],
    subs: [], tokens: [], settings: {} }), /没有有效节点/);
  assert.equal(databaseCalls, 0);
});
