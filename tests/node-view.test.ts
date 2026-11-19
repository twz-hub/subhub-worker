import assert from 'node:assert/strict';
import test from 'node:test';
import { nodeView } from '../src/node-view.ts';
import { fingerprint } from '../src/parser.ts';
import { normalizeSettings } from '../src/backups.ts';
import type { NodeRecord } from '../src/types.ts';

const node = { id: 'synthetic-node', name: 'Example', fingerprint: 'internal-fingerprint',
  detail: { password: 'DEMO_NON_SECRET' }, source: 'sub:https://provider.example/sub?token=DEMO_NON_SECRET',
  node_group: 'test', history: Array.from({ length: 40 }, (_, i) => ({ t: String(i), ok: 0, ms: null })) } as NodeRecord;

test('reader view hides legacy subscription URLs, credentials and internal fingerprint', () => {
  const view = nodeView(node);
  assert.equal(view.source, 'subscription');
  assert.equal(view.group, 'test');
  assert.equal(view.history.length, 14);
  assert.equal('detail' in view, false);
  assert.equal('fingerprint' in view, false);
  assert.equal(JSON.stringify(view).includes('DEMO_NON_SECRET'), false);
});

test('reader view does not expose arbitrary legacy source strings', () => {
  for (const source of ['https://provider.example/sub?token=DEMO_NON_SECRET', 'unknown-secret-source']) {
    assert.equal(nodeView({ ...node, source }).source, 'restore');
  }
  assert.equal(nodeView({ ...node, source: 'sub:synthetic-id' }).source, 'subscription');
  assert.equal(nodeView({ ...node, source: 'text' }).source, 'text');
});

test('administrator full view retains its authorized detail and complete history', () => {
  const view = nodeView(node, true);
  assert.deepEqual(view.detail, node.detail);
  assert.equal(view.history.length, 40);
  assert.equal('fingerprint' in view, false);
});

test('conflicting SNI aliases remain distinct because export targets can observe both', async () => {
  const base = { type: 'trojan', server: 'example.com', port: 443, password: 'DEMO_NON_SECRET', servername: 'tls.example.com' };
  assert.notEqual(await fingerprint({ ...base, sni: 'a.example.com' }), await fingerprint({ ...base, sni: 'b.example.com' }));
  assert.equal(await fingerprint(base), await fingerprint({ ...base, sni: base.servername }));
});

test('controller settings preserve a trailing slash inside a query value', () => {
  const url = 'https://controller.example/api?target=https://upstream.example/';
  assert.equal(normalizeSettings({ clash_api_url: url }).clash_api_url, url);
});
