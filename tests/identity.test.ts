import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { ensureIdentity, migrateIdentity } from '../src/identity.ts';
import { fingerprint } from '../src/parser.ts';
import type { Env } from '../src/types.ts';

type Row = Record<string, any>;
class Statement {
  values: any[] = [];
  constructor(readonly db: MemoryDB, readonly sql: string) {}
  bind(...values: any[]) { this.values = values; return this; }
  async all() { this.db.calls++; return { results: this.db.execute(this), success: true }; }
  async first() { this.db.calls++; return this.db.execute(this)[0] || null; }
  async run() { this.db.calls++; const results = this.db.execute(this); return { results, success: true, meta: { changes: this.db.changes } }; }
}
class MemoryDB {
  connection = new DatabaseSync(':memory:');
  changes = 0;
  batches = 0;
  calls = 0;
  prepared: Statement[] = [];
  beforeBatch?: () => void;
  failOn?: string;
  constructor() { this.connection.exec(readFileSync(new URL('../migrations/0001_initial.sql', import.meta.url), 'utf8')); }
  prepare(sql: string) { const statement = new Statement(this, sql); this.prepared.push(statement); return statement; }
  execute(statement: Statement): Row[] {
    if (this.failOn && statement.sql.includes(this.failOn)) throw new Error('injected batch failure');
    const prepared = this.connection.prepare(statement.sql);
    if (prepared.columns().length) return prepared.all(...statement.values) as Row[];
    this.changes = Number(prepared.run(...statement.values).changes);
    return [];
  }
  async batch(statements: Statement[]) {
    this.beforeBatch?.();
    this.batches++;
    this.calls++;
    this.connection.exec('BEGIN');
    try {
      const results = statements.map(statement => ({ results: this.execute(statement), success: true, meta: { changes: this.changes } }));
      this.connection.exec('COMMIT');
      return results;
    } catch (error) { this.connection.exec('ROLLBACK'); throw error; }
  }
  rows(table: string) { return this.connection.prepare(`SELECT * FROM ${table} ORDER BY 1`).all() as Row[]; }
  snapshot() { return Object.fromEntries(['nodes', 'subscriptions', 'health_jobs', 'health_items', 'settings'].map(table => [table, this.rows(table)])); }
}
function fixture() {
  const db = new MemoryDB();
  const env = { DB: db } as unknown as Env;
  return { db, env };
}
const endpoint = { type: 'trojan', server: 'example.com', port: 443, password: 'synthetic-password' };
function node(db: MemoryDB, id: string, patch: Row = {}) {
  const row = { id, name: id, detail: JSON.stringify(endpoint), type: endpoint.type, server: endpoint.server, port: 443,
    fingerprint: `legacy-${id}`, created: '2026-11-01 00:00:00', ...patch };
  const columns = Object.keys(row);
  db.connection.prepare(`INSERT INTO nodes(${columns.join(',')}) VALUES(${columns.map(() => '?').join(',')})`).run(...Object.values(row));
}
function lease(db: MemoryDB, token = 'synthetic-lease', expires = Math.floor(Date.now() / 1000) + 180) {
  db.connection.prepare("INSERT INTO leases(name,token,expires) VALUES('data-write',?,?)").run(token, expires);
}
function job(db: MemoryDB, id = 'old-job') {
  db.connection.prepare("INSERT INTO health_jobs(id,state,reason,created,updated_at,total) VALUES(?,'running','test','2026-11-01',0,2)").run(id);
}

test('empty database migration writes a version marker atomically and is idempotent', async () => {
  const { db, env } = fixture();
  assert.deepEqual(await ensureIdentity(env), { migrated: true, version: 2, updated: 0, merged: 0 });
  assert.equal(db.rows('settings').find(row => row.key === 'fingerprint_version')?.value, '2');
  assert.equal(db.rows('leases').length, 0);
  assert.equal(db.rows('settings').some(row => row.key === '_fingerprint_migration_guard'), false);
  assert.deepEqual(await ensureIdentity(env), { migrated: false, version: 2, updated: 0, merged: 0 });
  assert.equal(db.batches, 1);
  db.connection.close();
});

test('rehashes persisted details while preserving original connection JSON and distinct TLS nodes', async () => {
  const { db, env } = fixture();
  const plain = { type: 'vless', server: 'example.com', port: 443, uuid: 'synthetic-uuid', tls: false, udp: false };
  const tls = { ...plain, tls: true, udp: true };
  node(db, 'plain', { detail: JSON.stringify(plain), type: 'vless' });
  node(db, 'tls', { detail: JSON.stringify(tls), type: 'vless' });
  const result = await ensureIdentity(env);
  assert.equal(result.merged, 0);
  const rows = db.rows('nodes');
  assert.equal(rows[0].detail, JSON.stringify(plain));
  assert.equal(rows[1].detail, JSON.stringify(tls));
  assert.equal(rows[0].fingerprint, await fingerprint(plain));
  assert.equal(rows[1].fingerprint, await fingerprint(tls));
  db.connection.close();
});

test('two-phase temporary identities avoid collisions with another node old fingerprint', async () => {
  const { db, env } = fixture();
  const other = { ...endpoint, server: 'other.example.com' };
  node(db, 'a', { fingerprint: await fingerprint(other) });
  node(db, 'b', { detail: JSON.stringify(other), fingerprint: await fingerprint(endpoint) });
  await ensureIdentity(env);
  assert.equal(db.rows('nodes')[0].fingerprint, await fingerprint(endpoint));
  assert.equal(db.rows('nodes')[1].fingerprint, await fingerprint(other));
  db.connection.close();
});

test('equivalent nodes merge conservatively and remap subscriptions and health references', async () => {
  const { db, env } = fixture();
  node(db, 'older-sub', { source: 'sub:provider', name: 'provider name', node_group: 'provider group',
    pinned: 1, disabled: 1, detail: JSON.stringify({ ...endpoint, tls: true }),
    history: JSON.stringify([{ t: '2026-11-01', ok: 1, ms: 10 }]), last_check: '2026-11-01', status: 'alive' });
  node(db, 'manual', { source: 'text', name: 'manual name', node_group: 'manual group', created: '2026-11-02',
    history: JSON.stringify([{ t: '2026-11-02', ok: 0, ms: null }]), last_check: '2026-11-02', status: 'dead', fail_streak: 4 });
  db.connection.prepare("INSERT INTO subscriptions(id,name,url,node_ids,created) VALUES('provider','test','https://example.com/feed',?,'2026-11-01')")
    .run(JSON.stringify(['older-sub', 'manual', 'unknown-reference']));
  job(db);
  db.connection.exec("INSERT INTO health_items(job_id,node_id,done) VALUES('old-job','older-sub',1),('old-job','manual',0)");
  const result = await ensureIdentity(env);
  assert.deepEqual(result, { migrated: true, version: 2, updated: 2, merged: 1 });
  const [keeper] = db.rows('nodes');
  assert.equal(keeper.id, 'manual');
  assert.equal(keeper.name, 'manual name');
  assert.equal(keeper.node_group, 'manual group');
  assert.equal(keeper.source, 'text');
  assert.equal(keeper.pinned, 1);
  assert.equal(keeper.disabled, 1);
  assert.equal(keeper.status, 'dead');
  assert.equal(keeper.fail_streak, 4);
  assert.equal(JSON.parse(keeper.history).length, 2);
  assert.deepEqual(JSON.parse(db.rows('subscriptions')[0].node_ids), ['manual', 'unknown-reference']);
  assert.deepEqual(db.rows('health_items').map(row => ({ node: row.node_id, done: row.done })), [{ node: 'manual', done: 1 }]);
  assert.equal(db.rows('health_jobs')[0].state, 'cancelled');
  const log = JSON.parse(db.rows('settings').find(row => row.key === 'fingerprint_migration_v2_merges:0')!.value);
  assert.equal(log[0].from, 'older-sub');
  assert.equal(log[0].to, 'manual');
  assert.equal(log[0].node_group, 'provider group');
  assert.equal(log[0].detail, undefined);
  db.connection.close();
});

test('history merges latest live SQL values, removes duplicates and keeps only the latest 40', async () => {
  const { db, env } = fixture();
  const history = Array.from({ length: 40 }, (_, index) => ({ t: `2026-11-${String(index + 1).padStart(2, '0')}`, ok: 1, ms: index }));
  node(db, 'a', { history: JSON.stringify(history) });
  node(db, 'b', { history: JSON.stringify(history) });
  db.beforeBatch = () => db.connection.prepare('UPDATE nodes SET history=?,last_check=?,status=? WHERE id=?')
    .run(JSON.stringify([...history, { t: '2026-12-31', ok: 0, ms: null }]), '2026-12-31', 'dead', 'b');
  await ensureIdentity(env);
  const merged = JSON.parse(db.rows('nodes')[0].history);
  assert.equal(merged.length, 40);
  assert.equal(merged[0].t, '2026-11-02');
  assert.equal(merged[39].t, '2026-12-31');
  assert.equal(db.rows('nodes')[0].status, 'dead');
  db.connection.close();
});

for (const times of [
  { label: 'Shanghai legacy and UTC', older: '2026-11-20T00:00:00Z', newer: '2026-11-20 12:00:00' },
  { label: 'different ISO offsets', older: '2026-11-20T10:00:00+08:00', newer: '2026-11-20T03:00:00Z' },
  { label: 'zone-less ISO and UTC', older: '2026-11-20T09:00:00', newer: '2026-11-20T02:00:00Z' },
  { label: 'lowercase ISO and Shanghai', older: '2026-11-20t01:00:00z', newer: '2026-11-20 12:00:00' },
]) {
  test(`identity merge preserves the latest health, Clash and history across ${times.label} timestamps`, async t => {
    const { db, env } = fixture();
    t.after(() => db.connection.close());
    const oldHistory = Array.from({ length: 39 }, (_, index) => ({
      t: `2026-11-19T00:00:${String(index).padStart(2, '0')}Z`, ok: 0, ms: null,
    }));
    node(db, 'earlier', { last_check: times.older, status: 'dead', latency_ms: null, fail_reason: 'timeout', fail_streak: 9,
      clash_delay_ms: 21, clash_delay_at: times.newer,
      history: JSON.stringify([...oldHistory, { t: times.older, ok: 0, ms: null }]) });
    node(db, 'later', { detail: JSON.stringify({ ...endpoint, network: 'tcp' }), last_check: times.newer,
      status: 'alive', latency_ms: 13, fail_reason: null, fail_streak: 0,
      clash_delay_ms: 99, clash_delay_at: times.older, history: JSON.stringify([{ t: times.newer, ok: 1, ms: 13 }]) });
    await ensureIdentity(env);
    const [merged] = db.rows('nodes');
    assert.equal(merged.status, 'alive');
    assert.equal(merged.latency_ms, 13);
    assert.equal(merged.fail_reason, null);
    assert.equal(merged.fail_streak, 0);
    assert.equal(merged.last_check, times.newer);
    assert.equal(merged.clash_delay_ms, 21);
    assert.equal(merged.clash_delay_at, times.newer);
    const history = JSON.parse(merged.history);
    assert.equal(history.length, 40);
    assert.equal(history[0].t, oldHistory[1].t);
    assert.equal(history.at(-2).t, times.older);
    assert.equal(history.at(-1).t, times.newer);
  });
}

test('equivalent end-of-day ISO observations use the same ID tie-break as UTC midnight', async t => {
  const { db, env } = fixture();
  t.after(() => db.connection.close());
  const midnight = '2026-11-20T24:00:00Z', nextDay = '2026-11-21T00:00:00Z';
  node(db, 'a-end-day', { last_check: midnight, status: 'alive', latency_ms: 13, fail_reason: null,
    fail_streak: 0, clash_delay_at: midnight, clash_delay_ms: 21,
    history: JSON.stringify([{ t: midnight, ok: 1, ms: 13 }]) });
  node(db, 'z-next-day', { detail: JSON.stringify({ ...endpoint, network: 'tcp' }), last_check: nextDay,
    status: 'dead', clash_delay_at: nextDay, clash_delay_ms: 99,
    history: JSON.stringify([{ t: nextDay, ok: 0, ms: null }]) });
  await ensureIdentity(env);
  const [merged] = db.rows('nodes');
  assert.equal(merged.status, 'alive');
  assert.equal(merged.last_check, midnight);
  assert.equal(merged.clash_delay_ms, 21);
  assert.equal(merged.clash_delay_at, midnight);
  assert.deepEqual(JSON.parse(merged.history).map((entry: Row) => entry.t), [midnight, nextDay]);
});

test('a failed batch rolls back nodes, references, job state, logs and the version marker', async () => {
  const { db, env } = fixture();
  node(db, 'a'); node(db, 'b'); job(db);
  const before = db.snapshot();
  db.failOn = 'WITH identities AS';
  await assert.rejects(ensureIdentity(env), /injected batch failure/);
  assert.deepEqual(db.snapshot(), before);
  assert.equal(db.rows('leases').length, 0);
  db.connection.close();
});

test('another writer prevents migration and an expired lease fences the final transaction', async () => {
  const { db, env } = fixture();
  node(db, 'a'); lease(db);
  await assert.rejects(ensureIdentity(env), /BUSY_DATA_WRITE/);
  assert.equal(db.batches, 0);
  const before = db.snapshot();
  db.beforeBatch = () => db.connection.exec("UPDATE leases SET expires=0 WHERE name='data-write'");
  await assert.rejects(migrateIdentity(env), /NOT NULL/);
  assert.deepEqual(db.snapshot(), before);
  db.connection.close();
});

test('migrateIdentity supports an existing caller lock without releasing it', async () => {
  const { db, env } = fixture();
  node(db, 'a'); lease(db);
  await migrateIdentity(env);
  assert.equal(db.rows('leases')[0].token, 'synthetic-lease');
  assert.equal(db.rows('nodes')[0].fingerprint, await fingerprint(endpoint));
  db.connection.close();
});

test('invalid persisted details fail before any migration data is written', async () => {
  const { db, env } = fixture();
  node(db, 'a', { detail: 'broken-json' });
  const before = db.snapshot();
  await assert.rejects(ensureIdentity(env), /配置损坏/);
  assert.deepEqual(db.snapshot(), before);
  assert.equal(db.batches, 0);
  db.connection.close();
});

test('migration reads and hashes a large inventory in bounded pages', async () => {
  const { db, env } = fixture();
  for (let index = 0; index < 5000; index++) node(db, `node-${String(index).padStart(4, '0')}`, {
    detail: JSON.stringify({ ...endpoint, server: `node-${index}.example.com` }),
  });
  await ensureIdentity(env);
  const reads = db.prepared.filter(statement => statement.sql.startsWith('SELECT id,detail,source,created,'));
  assert.equal(reads.length, 21);
  assert.ok(reads.every(statement => statement.values[1] === 250));
  // D1 counts one batch call as one query, including its individual statements.
  // Reserve more than ten queries for the enclosing authenticated request.
  assert.ok(db.calls <= 40, `migration exceeded its D1 call budget: ${db.calls}`);
  assert.equal(db.batches, 1);
  assert.equal(db.rows('nodes').length, 5000);
  db.connection.close();
});

test('an empty legacy node ID cannot be silently skipped by cursor pagination', async () => {
  const { db, env } = fixture();
  node(db, '');
  const before = db.snapshot();
  await assert.rejects(ensureIdentity(env), /节点标识无效/);
  assert.deepEqual(db.snapshot(), before);
  assert.equal(db.batches, 0);
  db.connection.close();
});

test('5000 nodes in duplicate pairs merge with only paged metadata reads', async () => {
  const { db, env } = fixture();
  for (let index = 0; index < 2500; index++) {
    const detail = JSON.stringify({ ...endpoint, server: `node-${index}.example.com` });
    node(db, `first-${index}`, { detail, pinned: 1, history: JSON.stringify([{ t: '2026-11-01', ok: 1, ms: index }]) });
    node(db, `second-${index}`, { detail, disabled: 1, history: JSON.stringify([{ t: '2026-11-02', ok: 0, ms: null }]) });
  }
  const result = await ensureIdentity(env);
  assert.equal(result.updated, 5000);
  assert.equal(result.merged, 2500);
  assert.equal(db.rows('nodes').length, 2500);
  assert.ok(db.rows('nodes').every(row => row.pinned === 1 && row.disabled === 1 && JSON.parse(row.history).length === 2));
  assert.ok(db.calls <= 40, `migration exceeded its D1 call budget: ${db.calls}`);
  db.connection.close();
});
