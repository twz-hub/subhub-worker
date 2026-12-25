import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import type { Context, Env } from '../src/types';

register('data:text/javascript,' + encodeURIComponent(`
  export function resolve(specifier, context, nextResolve) {
    if (specifier === 'cloudflare:sockets') return {url:'data:text/javascript,export function connect(){throw new Error("UNEXPECTED_EGRESS")}',shortCircuit:true};
    return nextResolve(specifier, context);
  }
`), import.meta.url);
const { apiRoutes } = await import('../src/api.ts');

class MemoryDB {
  readonly sqlite = new DatabaseSync(':memory:');

  constructor() {
    for (const migration of ['0001_initial', '0004_subscription_content_hash']) {
      this.sqlite.exec(readFileSync(new URL(`../migrations/${migration}.sql`, import.meta.url), 'utf8'));
    }
  }

  prepare(sql: string) {
    const db = this;
    let values: unknown[] = [];
    const statement = {
      bind(...bound: unknown[]) { values = bound; return statement; },
      async all() {
        const query = db.sqlite.prepare(sql);
        const results = query.all(...values);
        return { results, success: true, meta: { changes: Number(query.changes) } };
      },
      async run() {
        const result = db.sqlite.prepare(sql).run(...values);
        return { results: [], success: true, meta: { changes: Number(result.changes) } };
      },
    };
    return statement;
  }

  async batch(statements: Array<{ run(): Promise<unknown> }>) {
    this.sqlite.exec('BEGIN');
    try {
      const results = [];
      for (const statement of statements) results.push(await statement.run());
      this.sqlite.exec('COMMIT');
      return results;
    } catch (error) {
      this.sqlite.exec('ROLLBACK');
      throw error;
    }
  }
}

function fixture(context: TestContext) {
  const db = new MemoryDB();
  context.after(() => db.sqlite.close());
  const env = { DB: db as unknown as D1Database } as Env;
  const request = (ids: unknown): Context => {
    const url = new URL('https://synthetic.invalid/api/nodes/delete');
    return { env, url, request: new Request(url, { method: 'POST' }), data: { ids },
      session: { id: 'synthetic-admin', username: 'admin', role: 'admin', version: '1' } };
  };
  return { db, request };
}

test('node deletion removes source memberships and invalidates affected content hashes atomically', async context => {
  const { db, request } = fixture(context);
  for (const nodeId of ['node-a', 'node-b', 'node-c']) {
    db.sqlite.prepare(`INSERT INTO nodes(id,name,detail,type,server,port,fingerprint,created)
      VALUES(?,?,'{}','ss','192.0.2.1',443,?,'2026-12-01')`).run(nodeId, nodeId, nodeId.padEnd(64, 'a'));
  }
  const insertSource = db.sqlite.prepare(`INSERT INTO subscriptions(id,name,url,node_ids,created,content_hash)
    VALUES(?,?,?,?,'2026-12-01',?)`);
  insertSource.run('source-a', 'source a', 'https://source-a.invalid/feed', JSON.stringify(['node-a', 'node-b']), 'hash-a');
  insertSource.run('source-b', 'source b', 'https://source-b.invalid/feed', JSON.stringify(['node-a', 'node-c']), 'hash-b');
  insertSource.run('source-c', 'source c', 'https://source-c.invalid/feed', JSON.stringify(['node-b']), 'hash-c');

  const response = await apiRoutes['POST /api/nodes/delete'](request(['node-a']));

  assert.deepEqual(await response.json(), { ok: true, deleted: 1 });
  assert.deepEqual(db.sqlite.prepare('SELECT id FROM nodes ORDER BY id').all().map(row => row.id), ['node-b', 'node-c']);
  const sources = db.sqlite.prepare('SELECT id,node_ids,content_hash FROM subscriptions ORDER BY id').all();
  assert.deepEqual(sources.map(source => [source.id, JSON.parse(String(source.node_ids)), source.content_hash]), [
    ['source-a', ['node-b'], null],
    ['source-b', ['node-c'], null],
    ['source-c', ['node-b'], 'hash-c'],
  ]);
});

test('node deletion rejects malformed or oversized selections instead of deleting a valid subset', async context => {
  const { db, request } = fixture(context);
  db.sqlite.prepare(`INSERT INTO nodes(id,name,detail,type,server,port,fingerprint,created)
    VALUES('node-a','node a','{}','ss','192.0.2.1',443,?,'2026-12-01')`).run('a'.repeat(64));

  for (const ids of [['node-a', null], ['node-a', 'x'.repeat(129)], Array.from({ length: 5001 }, () => 'node-a')]) {
    const response = await apiRoutes['POST /api/nodes/delete'](request(ids));
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), { ok: false, error: '未选择节点' });
    assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS count FROM nodes').get()?.count, 1);
  }
});
