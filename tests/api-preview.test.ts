import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import type { Context, Env } from '../src/types.ts';
import { ApplicationCache, invalidateHealthViews } from '../src/cloud-runtime.ts';

// This test exercises a read-only route. Any accidental socket use must fail.
register('data:text/javascript,' + encodeURIComponent(`
  export function resolve(specifier, context, nextResolve) {
    if (specifier === 'cloudflare:sockets') return {
      url: 'data:text/javascript,export function connect(){throw new Error("UNEXPECTED_SOCKET_CALL")}', shortCircuit: true
    };
    return nextResolve(specifier, context);
  }
`), import.meta.url);
const { apiRoutes } = await import('../src/api.ts');

class MemoryD1 {
  private db = new DatabaseSync(':memory:');

  constructor() {
    this.db.exec(readFileSync(new URL('../migrations/0001_initial.sql', import.meta.url), 'utf8'));
  }

  addNode(id: string, detail: Record<string, unknown>, patch: Record<string, unknown> = {}) {
    const values = { id, name: id, detail: JSON.stringify(detail), type: detail.type, server: detail.server, port: detail.port,
      fingerprint: id, country: 'OTHER', status: 'unknown', source: 'text', created: '2026-11-21', ...patch };
    const columns = Object.keys(values);
    this.db.prepare(`INSERT INTO nodes(${columns.join(',')}) VALUES(${columns.map(() => '?').join(',')})`).run(...Object.values(values));
  }

  setHealth(id: string, status: string, disabled = 0) {
    this.db.prepare('UPDATE nodes SET status=?,disabled=? WHERE id=?').run(status, disabled, id);
  }

  excludeDead() { this.db.prepare("INSERT INTO settings(key,value) VALUES('exclude_dead_in_sub','true')").run(); }
  close() { this.db.close(); }

  prepare(sql: string) {
    const statement = this.db.prepare(sql);
    let values: unknown[] = [];
    const bound = {
      bind: (...args: unknown[]) => { values = args; return bound; },
      all: async () => ({ results: statement.all(...values) }),
      first: async () => statement.get(...values) ?? null,
    };
    return bound;
  }
}

test('package preview reports format-specific losses for the same enabled inventory', async () => {
  const db = new MemoryD1();
  db.addNode('ech-anytls', { type: 'anytls', server: 'anytls.example.test', port: 443, password: 'synthetic-password',
    sni: 'tls.example.test', 'ech-opts': { enable: true, config: 'c3ludGhldGljLWVjaC1jb25maWc=' } });
  db.addNode('xhttp-vless', { type: 'vless', server: 'vless.example.test', port: 443, uuid: 'synthetic-uuid', network: 'xhttp' });
  db.addNode('disabled-anytls', { type: 'anytls', server: 'disabled.example.test', port: 443, password: 'synthetic-password' }, { disabled: 1 });
  const ctx = { env: { DB: db } as unknown as Env, url: new URL('http://local/api/preview'),
    request: new Request('http://local/api/preview'), data: {} } as Context;

  const response = await apiRoutes['GET /api/preview'](ctx);
  const data = await response.json() as { info: Record<string, number | string[]> };

  assert.equal(data.info.proxy_count, 2);
  assert.equal(data.info.singbox_skipped, 1);
  assert.equal(data.info.links_skipped, 2);
});

for (const change of ['dead', 'disabled'] as const) {
  test(`health ${change} changes refresh package preview along with exported nodes`, async t => {
    const db = new MemoryD1();
    t.after(() => db.close());
    db.excludeDead();
    db.addNode('ech-anytls', { type: 'anytls', server: 'anytls.example.test', port: 443, password: 'synthetic-password',
      sni: 'tls.example.test', 'ech-opts': { enable: true, config: 'c3ludGhldGljLWVjaC1jb25maWc=' } });
    db.addNode('keep-trojan', { type: 'trojan', server: 'keep.example.test', port: 443, password: 'synthetic-password' });
    const cache = new ApplicationCache();
    const env = { DB: db, CLOUD: { memo: cache.memo.bind(cache) } } as unknown as Env;
    const context = (path: string) => ({ env, url: new URL(path, 'https://preview.example.test'),
      request: new Request(new URL(path, 'https://preview.example.test')), data: {} } as Context);
    const preview = async () => (await (await apiRoutes['GET /api/preview'](context('/api/preview'))).json()) as {
      info: { proxy_count: number; singbox_skipped: number; links_skipped: number } };
    const before = await preview();
    assert.equal(before.info.proxy_count, 2);
    assert.equal(before.info.links_skipped, 1);

    // Match an in-progress scheduler health batch: invalidate only health views.
    db.setHealth('ech-anytls', change === 'dead' ? 'dead' : 'alive', change === 'disabled' ? 1 : 0);
    invalidateHealthViews(cache);
    const after = await preview();
    assert.equal(after.info.proxy_count, 1);
    assert.equal(after.info.links_skipped, 0);
    const links = await (await apiRoutes['GET /api/export/links'](context('/api/export/links'))).text();
    assert.equal(links.trim().split('\n').length, after.info.proxy_count);
    assert.match(links, /^trojan:\/\//);
  });
}
