import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import { BACKUP_MAX_BODY, serializeBackup } from '../src/backup-format.ts';
import { restoreBackup, saveAutoBackup } from '../src/backups.ts';
import { MAX_BODY } from '../src/fetch.ts';
import { FINGERPRINT_VERSION, fingerprint } from '../src/parser.ts';
import { backupPayload, nodeInsertStatements } from '../src/store.ts';
import type { Env, NodeRecord } from '../src/types.ts';

type Row = Record<string, any>;
const schema = readFileSync(new URL('../migrations/0001_initial.sql', import.meta.url), 'utf8');

class MemoryStatement {
  values: any[] = [];
  constructor(readonly db: MemoryD1, readonly sql: string) {}
  bind(...values: any[]) { this.values = values; return this; }
  execute() {
    const statement = this.db.connection.prepare(this.sql);
    if (/^\s*SELECT\b/i.test(this.sql)) {
      this.db.reads++;
      return { results: statement.all(...this.values).map(row => ({ ...row })), success: true, meta: { changes: 0 } };
    }
    this.db.writes++;
    const result = statement.run(...this.values);
    return { results: [], success: true, meta: { changes: Number(result.changes) } };
  }
  async all() { return this.execute(); }
  async first() { return this.execute().results[0] || null; }
  async run() { return this.execute(); }
}

// A fresh SQLite :memory: database runs the actual migration and transactional SQL.
// No Wrangler state, original app data, secrets or external services are opened.
class MemoryD1 {
  readonly connection = new DatabaseSync(':memory:');
  reads = 0;
  writes = 0;
  constructor() { this.connection.exec(schema); }
  prepare(sql: string) { return new MemoryStatement(this, sql); }
  async batch(statements: MemoryStatement[]) {
    this.connection.exec('BEGIN');
    try {
      const result = statements.map(statement => statement.execute());
      this.connection.exec('COMMIT');
      return result;
    } catch (error) {
      this.connection.exec('ROLLBACK');
      throw error;
    }
  }
  rows(sql: string, ...values: any[]): Row[] {
    return this.connection.prepare(sql).all(...values).map(row => ({ ...row }));
  }
}

function fixture(t: TestContext) {
  const db = new MemoryD1();
  t.after(() => db.connection.close());
  return { db, env: { DB: db } as unknown as Env };
}

function node(index: number, source = 'text', extraDetail: Row = {}): NodeRecord {
  const detail = { type: 'ss', server: `node-${index}.example.com`, port: 443,
    cipher: 'aes-128-gcm', password: 'synthetic-password', ...extraDetail };
  return {
    id: `node-${index}`, name: `节点 ${index} 🌏`, detail, type: detail.type,
    server: detail.server, port: detail.port, fingerprint: `old-fingerprint-${index}`,
    country: 'OTHER', status: 'dead', latency_ms: null, fail_reason: 'timeout',
    last_check: '2026-11-18T01:01:01.000Z',
    history: Array.from({ length: 40 }, () => ({ t: '2026-11-18T01:01:01.000Z', ok: 0, ms: null, reason: 'timeout' })),
    fail_streak: 40, disabled: false, pinned: false, node_group: '', clash_delay_ms: null,
    clash_delay_at: null, source, created: '2026-11-18 01:01:01',
  };
}

function payload(nodes: NodeRecord[], subs: Row[] = []) {
  return { version: 3, nodes, tokens: [], subs, settings: {} };
}

test('all backup entry points support 5,000 normal nodes with 40 history results', async t => {
  const original = fixture(t);
  const restored = fixture(t);
  const nodes = Array.from({ length: 5000 }, (_, i) => node(i));
  await original.env.DB.batch(nodeInsertStatements(original.env, nodes));

  const download = serializeBackup(await backupPayload(original.env));
  const bytes = Buffer.byteLength(download);
  t.diagnostic(`5,000 nodes × 40 history: ${bytes} UTF-8 bytes; backup limit ${BACKUP_MAX_BODY}`);
  assert.ok(bytes > MAX_BODY, 'the regression fixture must exceed the ordinary 8 MiB request cap');
  assert.ok(bytes < BACKUP_MAX_BODY);
  assert.equal(download, JSON.stringify(JSON.parse(download)), 'downloads must already use compact JSON');

  // This is the same parse/reserialize round trip used by the restore UI.
  const posted = JSON.stringify(JSON.parse(download));
  const result = await restoreBackup(restored.env, JSON.parse(posted));
  assert.equal(result.restored_nodes, 5000);
  assert.equal(result.skipped_bad, 0);
  assert.equal(restored.db.rows('SELECT COUNT(*) AS count FROM nodes')[0].count, 5000);
  assert.equal(JSON.parse(restored.db.rows("SELECT history FROM nodes WHERE id='node-4999'")[0].history).length, 40);
  assert.equal(restored.db.rows("SELECT value FROM settings WHERE key='fingerprint_version'")[0].value, String(FINGERPRINT_VERSION));

  await saveAutoBackup(original.env);
  const metadata = original.db.rows('SELECT name,size FROM backups')[0];
  const chunks = original.db.rows('SELECT body FROM backup_chunks WHERE name=? ORDER BY part', metadata.name);
  const automatic = chunks.map(chunk => chunk.body).join('');
  assert.ok(chunks.length > 1);
  assert.ok(chunks.every(chunk => chunk.body.length <= 100000 && !/[\uD800-\uDBFF]$/.test(chunk.body)));
  assert.equal(metadata.size, Buffer.byteLength(automatic));
  assert.ok(metadata.size > MAX_BODY && metadata.size < BACKUP_MAX_BODY);
  assert.equal(JSON.parse(automatic).nodes.length, 5000);
  assert.equal(serializeBackup(JSON.parse(automatic)), automatic);

  const secondRestore = fixture(t);
  assert.equal((await restoreBackup(secondRestore.env, JSON.parse(automatic))).restored_nodes, 5000);
  const writes = original.db.writes;
  await saveAutoBackup(original.env);
  assert.equal(original.db.writes, writes, 'the daily backup must remain idempotent');
});

test('over-32 MiB backup export, restore and automatic backup fail before any mutation', async t => {
  const source = fixture(t);
  const destination = fixture(t);
  // Each individual node remains below the parser's 64 KiB detail limit.
  const nodes = Array.from({ length: 1100 }, (_, i) => node(i, 'text', { extension: 'x'.repeat(30000) }));
  await source.env.DB.batch(nodeInsertStatements(source.env, nodes));
  const oversized = await backupPayload(source.env);
  assert.ok(Buffer.byteLength(JSON.stringify(oversized)) > BACKUP_MAX_BODY);
  assert.throws(() => serializeBackup(oversized), /32 MiB/);
  await assert.rejects(restoreBackup(destination.env, oversized), /32 MiB/);
  assert.equal(destination.db.reads, 0);
  assert.equal(destination.db.writes, 0);

  const writes = source.db.writes;
  await assert.rejects(saveAutoBackup(source.env), /32 MiB/);
  assert.equal(source.db.writes, writes);
  assert.equal(source.db.rows('SELECT COUNT(*) AS count FROM backups')[0].count, 0);
  assert.equal(source.db.rows('SELECT COUNT(*) AS count FROM backup_chunks')[0].count, 0);
});

test('backup limits count UTF-8 bytes rather than JavaScript characters', () => {
  const oversized = { nodes: [], padding: '界'.repeat(Math.floor(BACKUP_MAX_BODY / 3) + 1) };
  assert.ok(JSON.stringify(oversized).length < BACKUP_MAX_BODY);
  assert.throws(() => serializeBackup(oversized), /32 MiB/);
});

test('legacy sources are mapped to internal subscription IDs and never retain URL credentials', async t => {
  const { db, env } = fixture(t);
  const fullURL = 'https://provider.example/sub?token=DEMO_FULL_TOKEN';
  const longURL = 'https://provider.example/long?token=' + 'DEMO_LONG_TOKEN_'.repeat(15);
  const unknownURL = 'https://unknown.example/sub?token=DEMO_UNKNOWN_TOKEN';
  const nodes = [
    node(0, 'sub:' + fullURL), node(1, 'sub:' + longURL.slice(0, 120)),
    node(2, 'sub:' + unknownURL), node(3, 'sub:' + unknownURL),
    node(4, 'text'), node(5, 'sub:known-sub'), node(6, unknownURL), node(7, 'sub:unknown-id'),
  ];
  const subs = [
    { id: 'known-sub', name: 'full', url: fullURL, node_ids: ['node-0', 'node-2', 'node-4'] },
    { id: 'long-sub', name: 'long', url: longURL, node_ids: [] },
  ];
  await restoreBackup(env, payload(nodes, subs));
  const sources = Object.fromEntries(db.rows('SELECT id,source FROM nodes').map(row => [row.id, row.source]));
  assert.deepEqual(sources, {
    'node-0': 'sub:known-sub', 'node-1': 'sub:long-sub', 'node-2': 'sub:known-sub',
    'node-3': 'restore', 'node-4': 'text', 'node-5': 'sub:known-sub',
    'node-6': 'restore', 'node-7': 'restore',
  });
  assert.ok(Object.values(sources).every(source => !/DEMO_|https?:/.test(source)));
  assert.equal(db.rows("SELECT url FROM subscriptions WHERE id='known-sub'")[0].url, fullURL);
  assert.equal(db.rows("SELECT url FROM subscriptions WHERE id='long-sub'")[0].url, longURL);
});

test('known safe source labels survive restore', async t => {
  const { db, env } = fixture(t);
  const labels = ['text', 'url', 'manual', 'sample', 'restore', 'demo', 'subscription'];
  await restoreBackup(env, payload(labels.map((source, i) => node(i, source))));
  assert.deepEqual(db.rows('SELECT source FROM nodes ORDER BY id').map(row => row.source), labels);
});

test('legacy source and node references follow regenerated subscription IDs', async t => {
  const { db, env } = fixture(t);
  const url = 'https://provider.example/sub?token=DEMO_REGENERATED_TOKEN';
  await restoreBackup(env, payload([node(0, 'sub:legacy subscription')], [
    { id: 'legacy subscription', name: 'old', url, node_ids: ['node-0'] },
  ]));
  const sub = db.rows('SELECT id,node_ids FROM subscriptions')[0];
  assert.match(sub.id, /^[\w-]{1,128}$/);
  assert.equal(db.rows('SELECT source FROM nodes')[0].source, 'sub:' + sub.id);
  assert.deepEqual(JSON.parse(sub.node_ids), ['node-0']);
});

test('ambiguous truncated URL sources are cleared unless node ownership resolves them', async t => {
  const { db, env } = fixture(t);
  const prefix = 'https://provider.example/sub?shared=' + 'a'.repeat(130);
  const urlA = prefix + '&token=DEMO_A';
  const urlB = prefix + '&token=DEMO_B';
  const oldSource = 'sub:' + urlA.slice(0, 120);
  await restoreBackup(env, payload([node(0, oldSource), node(1, oldSource)], [
    { id: 'sub-a', url: urlA, node_ids: [] },
    { id: 'sub-b', url: urlB, node_ids: ['node-1'] },
  ]));
  assert.deepEqual(db.rows('SELECT id,source FROM nodes ORDER BY id'), [
    { id: 'node-0', source: 'restore' }, { id: 'node-1', source: 'sub:sub-b' },
  ]);
});

test('restore recomputes fingerprint v2, remaps duplicate IDs, and writes the current marker', async t => {
  const { db, env } = fixture(t);
  const a = node(0, 'text', { type: 'vless', uuid: 'synthetic-uuid', tls: false });
  const duplicate = { ...a, id: 'old-duplicate' };
  const secure = { ...a, id: 'secure-node', detail: { ...a.detail, tls: true } };
  const input = { ...payload([a, duplicate, secure], [
    { id: 'sub-a', url: 'https://provider.example/sub', node_ids: ['old-duplicate', 'secure-node'] },
  ]), settings: { fingerprint_version: 999 } };
  const result = await restoreBackup(env, input);
  assert.equal(result.restored_nodes, 2);
  assert.equal(result.skipped_bad, 1);
  assert.deepEqual(JSON.parse(db.rows('SELECT node_ids FROM subscriptions')[0].node_ids), ['node-0', 'secure-node']);
  const rows = db.rows('SELECT id,fingerprint FROM nodes ORDER BY id');
  assert.equal(rows[0].fingerprint, await fingerprint(a.detail));
  assert.equal(rows[1].fingerprint, await fingerprint(secure.detail));
  assert.notEqual(rows[0].fingerprint, rows[1].fingerprint);
  assert.equal(db.rows("SELECT value FROM settings WHERE key='fingerprint_version'")[0].value, String(FINGERPRINT_VERSION));
});

test('a malformed restore leaves existing data unchanged', async t => {
  const { db, env } = fixture(t);
  await env.DB.batch(nodeInsertStatements(env, [node(99)]));
  const before = db.rows('SELECT * FROM nodes');
  const writes = db.writes;
  await assert.rejects(restoreBackup(env, payload([node(0)], [
    { id: 'sub-a', url: 'https://provider.example/a', node_ids: [] },
    { id: 'sub-a', url: 'https://provider.example/b', node_ids: [] },
  ])), /重复/);
  assert.equal(db.writes, writes);
  assert.deepEqual(db.rows('SELECT * FROM nodes'), before);
});
