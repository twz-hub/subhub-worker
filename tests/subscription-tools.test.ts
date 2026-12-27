import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { parsePayload } from '../src/parser.ts';
import { subscriptionToolRoutes } from '../src/subscription-tools.ts';
import type { Context, Env } from '../src/types.ts';
import { PublicError } from '../src/util.ts';

class MemoryDB {
  readonly sqlite = new DatabaseSync(':memory:');
  constructor() { this.sqlite.exec(readFileSync(new URL('../migrations/0001_initial.sql', import.meta.url), 'utf8')); }
  prepare(sql: string) {
    const db = this;
    const statement = {
      values: [] as unknown[],
      bind(...values: unknown[]) { this.values = values; return this; },
      async first<T>() { return (db.sqlite.prepare(sql).get(...this.values) as T | undefined) ?? null; },
      async all<T>() { return { results: db.sqlite.prepare(sql).all(...this.values) as T[] }; },
    };
    return statement;
  }
  close() { this.sqlite.close(); }
  addNode(id: string, name: string, server: string, source = 'text', patch: Record<string, unknown> = {}) {
    const detail = { type: 'trojan', server, port: 443, password: 'synthetic-secret', tls: true, ...patch };
    this.sqlite.prepare(`INSERT INTO nodes(id,name,detail,type,server,port,fingerprint,country,status,created,source)
      VALUES(?,?,?,?,?,443,?,'JP','alive','2026-12-05',?)`)
      .run(id, name, JSON.stringify(detail), detail.type, server, id, source);
  }
  addSubscription(id: string, nodeIds: string[], url: string) {
    this.sqlite.prepare('INSERT INTO subscriptions(id,name,url,node_ids,created) VALUES(?,?,?,?,?)')
      .run(id, 'Source ' + id, url, JSON.stringify(nodeIds), '2026-12-05');
  }
}

function fixture(t: { after(callback: () => void): void }) {
  const db = new MemoryDB();
  t.after(() => db.close());
  const env = { DB: db as unknown as D1Database } as Env;
  const context = (path: string, role: 'admin' | 'user' | null = 'admin'): Context => {
    const url = new URL(path, 'https://subhub.example.invalid');
    return { env, url, request: new Request(url), data: {}, session: role ? {
      id: 'synthetic-user', username: 'synthetic', role, version: 'synthetic-version',
    } : undefined };
  };
  return { db, context };
}

test('source tools require an administrator and expose only the minimum source picker data', async t => {
  const { db, context } = fixture(t);
  db.addNode('node-a', 'Node A', 'a.example.net');
  db.addSubscription('source-a', ['node-a', 'node-a', 'missing-node'], 'https://provider.example.net/sub?secret=hidden');

  assert.equal((await subscriptionToolRoutes['GET /api/subs/tools'](context('/api/subs/tools', null))).status, 401);
  assert.equal((await subscriptionToolRoutes['GET /api/subs/tools'](context('/api/subs/tools', 'user'))).status, 403);
  const response = await subscriptionToolRoutes['GET /api/subs/tools'](context('/api/subs/tools'));
  assert.deepEqual(await response.json(), { ok: true, sources: [{ id: 'source-a', name: 'Source source-a', node_count: 1 }] });
});

test('source exports include only nodes referenced by the selected source in each supported format', async t => {
  const { db, context } = fixture(t);
  db.addNode('node-a', 'Node A', 'a.example.net', 'sub:source-a');
  db.addNode('node-b', 'Node B', 'b.example.net', 'sub:source-b');
  db.addNode('node-c', 'Manual Node', 'c.example.net');
  db.addSubscription('source-a', ['node-a', 'node-c', 'node-bogus'], 'https://provider-a.example.net/sub?secret=hidden');
  db.addSubscription('source-b', ['node-b'], 'https://provider-b.example.net/sub?secret=hidden');

  const clash = await subscriptionToolRoutes['GET /api/subs/export'](context('/api/subs/export?id=source-a&target=clash'));
  const yaml = await clash.text();
  assert.equal(clash.headers.get('X-Subhub-Proxy-Count'), '2');
  assert.equal(clash.headers.get('cache-control'), 'no-store, private');
  assert.equal(clash.headers.get('content-disposition'), 'attachment; filename="subhub-source-clash.yaml"');
  assert.match(yaml, /a\.example\.net/);
  assert.match(yaml, /c\.example\.net/);
  assert.doesNotMatch(yaml, /b\.example\.net/);
  assert.doesNotMatch(yaml, /provider-a\.example\.net|secret=hidden/);

  const singbox = await subscriptionToolRoutes['GET /api/subs/export'](context('/api/subs/export?id=source-a&target=singbox'));
  const singboxConfig = await singbox.json() as any;
  assert.equal(singbox.headers.get('X-Subhub-Proxy-Count'), '2');
  assert.ok(singboxConfig.outbounds.some((item: any) => item.server === 'a.example.net'));
  assert.ok(singboxConfig.outbounds.some((item: any) => item.server === 'c.example.net'));
  assert.ok(!singboxConfig.outbounds.some((item: any) => item.server === 'b.example.net'));

  const base64 = await subscriptionToolRoutes['GET /api/subs/export'](context('/api/subs/export?id=source-a&target=base64'));
  const decoded = atob(await base64.text());
  assert.equal(base64.headers.get('X-Subhub-Proxy-Count'), '2');
  assert.match(decoded, /a\.example\.net/);
  assert.match(decoded, /c\.example\.net/);
  assert.doesNotMatch(decoded, /b\.example\.net/);
});

test('source Clash download skips invalid TLS nodes and remains an attached YAML response', async t => {
  const { db, context } = fixture(t);
  db.addNode('node-good', 'Good Node', 'good.example.net', 'sub:source-a');
  db.addNode('node-invalid', 'Invalid Node', 'invalid.example.net', 'sub:source-a', { 'skip-cert-verify': 'false' });
  db.addSubscription('source-a', ['node-good', 'node-invalid'], 'https://provider-a.example.net/sub?secret=hidden');

  const response = await subscriptionToolRoutes['GET /api/subs/export'](context('/api/subs/export?id=source-a&target=clash'));
  const text = await response.text();
  const parsed = parsePayload(text);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'text/yaml; charset=utf-8');
  assert.equal(response.headers.get('content-disposition'), 'attachment; filename="subhub-source-clash.yaml"');
  assert.deepEqual(parsed.errors, []);
  assert.equal(parsed.kind, 'clash');
  assert.deepEqual(parsed.nodes.map(node => node.detail.server), ['good.example.net']);
  assert.equal(response.headers.get('X-Subhub-Proxy-Count'), '1');
});

test('source export counts exclude disabled nodes even for nonempty config wrappers', async t => {
  const { db, context } = fixture(t);
  db.addNode('node-a', 'Node A', 'a.example.net');
  db.addSubscription('source-a', ['node-a'], 'https://test.invalid/');
  db.sqlite.exec('UPDATE nodes SET disabled=1');
  for (const target of ['clash', 'singbox', 'base64']) {
    const response = await subscriptionToolRoutes['GET /api/subs/export'](context('/api/subs/export?id=source-a&target=' + target));
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('X-Subhub-Proxy-Count'), '0');
    assert.equal((await response.text()).length === 0, target === 'base64');
  }
});

test('source export rejects unknown sources, invalid IDs and unsupported formats', async t => {
  const { context } = fixture(t);
  assert.equal((await subscriptionToolRoutes['GET /api/subs/export'](context('/api/subs/export?id=missing'))).status, 404);
  assert.equal((await subscriptionToolRoutes['GET /api/subs/export'](context('/api/subs/export?id=%27%20OR%201%3D1--'))).status, 400);
  assert.equal((await subscriptionToolRoutes['GET /api/subs/export'](context('/api/subs/export?id=source-a&target=unexpected'))).status, 400);
  assert.equal((await subscriptionToolRoutes['GET /api/subs/export'](context('/api/subs/export?id=source-a', 'user'))).status, 403);
});

test('source export rejects repeated source and target selectors', async t => {
  const { db, context } = fixture(t);
  db.addNode('node-a', 'Node A', 'a.example.net');
  db.addSubscription('source-a', ['node-a'], 'https://test.invalid/');
  for (const path of [
    '/api/subs/export?id=source-a&id=source-a',
    '/api/subs/export?id=source-a&target=clash&target=base64',
  ]) {
    await assert.rejects(subscriptionToolRoutes['GET /api/subs/export'](context(path)), PublicError);
  }
});
