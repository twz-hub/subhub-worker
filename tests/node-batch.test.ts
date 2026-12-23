import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { batchDisable, batchGroup } from '../src/node-batch.ts';
import { authorize } from '../src/auth.ts';
import { base64Encode } from '../src/util.ts';
import type { Context, Env } from '../src/types.ts';

class MemoryDB {
  readonly sqlite = new DatabaseSync(':memory:');
  readonly writes: string[] = [];
  constructor() { this.sqlite.exec(readFileSync(new URL('../migrations/0001_initial.sql', import.meta.url), 'utf8')); }
  prepare(sql: string) {
    const db = this;
    const statement = {
      args: [] as any[],
      bind(...args: any[]) { this.args = args; return this; },
      async first() { return db.sqlite.prepare(sql).get(...this.args) ?? null; },
      async run() {
        db.writes.push(sql);
        const result = db.sqlite.prepare(sql).run(...this.args);
        return { results: [], success: true, meta: { changes: Number(result.changes) } };
      },
    };
    return statement;
  }
  seed(id: string, group = '', disabled = 0, failures = 0) {
    this.sqlite.prepare(`INSERT INTO nodes(id,name,detail,type,server,port,fingerprint,created,node_group,disabled,fail_streak)
      VALUES(?,?,'{}','ss','192.0.2.1',443,?,'2026-11-20',?,?,?)`).run(id, id, id, group, disabled, failures);
  }
  rows() { return this.sqlite.prepare('SELECT id,node_group,disabled,fail_streak FROM nodes ORDER BY id').all(); }
}
function fixture(t: { after(callback: () => void): void }) {
  const db = new MemoryDB();
  t.after(() => db.sqlite.close());
  const env = { DB: db as unknown as D1Database, SESSION_SECRET: 'synthetic-batch-session-key-0123456789abcdef' } as Env;
  const context = (path: string, data: Record<string, unknown>): Context => {
    const url = new URL(path, 'https://batch.example.invalid');
    return { env, url, request: new Request(url, { method: 'POST' }), data,
      session: { id: 'synthetic-admin', username: 'admin', role: 'admin', version: '1' } };
  };
  return { db, env, context };
}

test('batch grouping updates exactly the deduplicated selection using one parameterized write', async t => {
  const { db, context } = fixture(t);
  db.seed('node-a', 'before'); db.seed('node-b', 'before'); db.seed('node-c', 'preserve');
  const group = "QA'); DELETE FROM nodes; --";
  const response = await batchGroup(context('/api/nodes/batch-group', { ids: ['node-a', 'node-b', 'node-a', 'missing-node'], group }));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true, requested: 3, updated: 2, group });
  assert.deepEqual(db.rows().map(row => [row.id, row.node_group]), [['node-a', group], ['node-b', group], ['node-c', 'preserve']]);
  assert.equal(db.writes.length, 1);
  assert.equal(db.writes[0], 'UPDATE nodes SET node_group=? WHERE id IN(SELECT value FROM json_each(?))');

  assert.equal((await batchGroup(context('/api/nodes/batch-group', { ids: ['node-a'], group: '   ' }))).status, 200);
  assert.equal(db.rows()[0].node_group, '');
});

test('batch enabling resets failure streaks only for selected nodes and disabling preserves history counters', async t => {
  const { db, context } = fixture(t);
  db.seed('node-a', 'keep-a', 1, 5); db.seed('node-b', 'keep-b', 1, 3); db.seed('node-c', 'keep-c', 1, 9);
  const enabled = await batchDisable(context('/api/nodes/batch-disable', { ids: ['node-a', 'node-b', 'node-b'], disabled: false }));
  assert.deepEqual(await enabled.json(), { ok: true, requested: 2, updated: 2, disabled: false });
  assert.deepEqual(db.rows().map(row => [row.id, row.disabled, row.fail_streak]), [['node-a', 0, 0], ['node-b', 0, 0], ['node-c', 1, 9]]);

  db.sqlite.prepare('UPDATE nodes SET fail_streak=7 WHERE id=?').run('node-a');
  const disabled = await batchDisable(context('/api/nodes/batch-disable', { ids: ['node-a'], disabled: true }));
  assert.equal(disabled.status, 200);
  assert.deepEqual(db.rows().map(row => [row.id, row.disabled, row.fail_streak]), [['node-a', 1, 7], ['node-b', 0, 0], ['node-c', 1, 9]]);
  assert.deepEqual(db.rows().map(row => row.node_group), ['keep-a', 'keep-b', 'keep-c']);
  assert.equal(db.writes.length, 2);
});

test('batch APIs reject malformed selections and values without partially updating nodes', async t => {
  const { db, context } = fixture(t);
  db.seed('node-a', 'untouched');
  const invalidSelections: unknown[] = [undefined, null, 'node-a', [], [1], [''], ['node-a', null], ['node-a', ' '],
    ['x'.repeat(129)], ["node-a') OR 1=1 --"], Array.from({ length: 5001 }, () => 'node-a')];
  for (const ids of invalidSelections) {
    assert.equal((await batchGroup(context('/api/nodes/batch-group', { ids, group: 'new' }))).status, 400);
    assert.equal((await batchDisable(context('/api/nodes/batch-disable', { ids, disabled: true }))).status, 400);
  }
  for (const group of [undefined, null, false, 1, {}, 'x'.repeat(41)]) {
    assert.equal((await batchGroup(context('/api/nodes/batch-group', { ids: ['node-a'], group }))).status, 400);
  }
  for (const disabled of [undefined, null, 'false', 0, 1, {}]) {
    assert.equal((await batchDisable(context('/api/nodes/batch-disable', { ids: ['node-a'], disabled }))).status, 400);
  }
  assert.equal(db.writes.length, 0);
  assert.equal(db.rows()[0].node_group, 'untouched');
  assert.equal(db.rows()[0].disabled, 0);
});

test('batch APIs accept the 5000-node boundary without per-node queries', async t => {
  const { db, context } = fixture(t);
  const ids = Array.from({ length: 5000 }, (_, index) => 'node-' + index);
  db.sqlite.exec('BEGIN');
  for (const id of ids) db.seed(id);
  db.sqlite.exec('COMMIT');
  const response = await batchGroup(context('/api/nodes/batch-group', { ids, group: 'max inventory' }));
  assert.equal((await response.json() as { updated: number }).updated, 5000);
  assert.equal(db.writes.length, 1);
  assert.equal(db.rows().every(row => row.node_group === 'max inventory'), true);
});

async function readerCookie(secret: string) {
  const payload = base64Encode(JSON.stringify({ id: 'reader-id', version: 'reader-version', exp: Date.now() + 3600_000 }))
    .replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const signature = [...new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(payload)))]
    .map(value => value.toString(16).padStart(2, '0')).join('');
  return '__Host-subhub_panel=' + payload + '.' + signature;
}

test('ordinary readers and unauthenticated requests cannot mutate either batch API', async t => {
  const { db, env, context } = fixture(t);
  db.seed('node-a', 'untouched');
  db.sqlite.prepare("INSERT INTO users(id,username,password_sha,role,created,session_version) VALUES('reader-id','reader','unused','user','2026-11-20','reader-version')").run();
  const cookie = await readerCookie(env.SESSION_SECRET!);
  for (const [path, action, data] of [
    ['/api/nodes/batch-group', batchGroup, { ids: ['node-a'], group: 'new' }],
    ['/api/nodes/batch-disable', batchDisable, { ids: ['node-a'], disabled: true }],
  ] as const) {
    const ctx = context(path, data);
    ctx.request = new Request(ctx.url, { method: 'POST', headers: { Cookie: cookie } });
    assert.equal((await authorize(ctx))?.status, 403);
    assert.equal((await action(ctx)).status, 403); // Defense in depth if called outside the route wrapper.
    ctx.request = new Request(ctx.url, { method: 'POST' });
    ctx.session = undefined;
    assert.equal((await authorize(ctx))?.status, 401);
    assert.equal((await action(ctx)).status, 403);
  }
  assert.equal(db.writes.length, 0);
  assert.equal(db.rows()[0].node_group, 'untouched');
  assert.equal(db.rows()[0].disabled, 0);
});

test('batch mutations remain registered under the common data lock', () => {
  const source = readFileSync(new URL('../src/api.ts', import.meta.url), 'utf8');
  assert.match(source, /'POST \/api\/nodes\/batch-group': batchGroup/);
  assert.match(source, /'POST \/api\/nodes\/batch-disable': batchDisable/);
  const unlocked = source.slice(source.indexOf('const unlockedPosts'), source.indexOf('export const apiRoutes'));
  assert.doesNotMatch(unlocked, /batch-group|batch-disable/);
  assert.match(source, /withDataLock\(ctx\.env, async leaseToken =>[\s\S]*handler\(ctx\)[\s\S]*key === 'POST \/api\/subs\/sync'[\s\S]*key === 'POST \/api\/subs\/sync\/preview'[\s\S]*key === 'POST \/api\/nodes\/import'\)/);
});
