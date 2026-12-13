import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { normalizeNodeMergePolicy, readNodeMergePolicy } from '../src/node-merge-policy.ts';
import { prepareNodeInsert, setSettings, syncSubscriptionContent } from '../src/store.ts';
import type { Env } from '../src/types.ts';

class MemoryD1 {
  readonly sqlite = new DatabaseSync(':memory:');
  constructor() {
    this.sqlite.exec('PRAGMA foreign_keys=ON');
    for (const migration of ['0001_initial.sql', '0004_subscription_content_hash.sql']) {
      this.sqlite.exec(readFileSync(new URL('../migrations/' + migration, import.meta.url), 'utf8'));
    }
  }
  prepare(sql: string) {
    const database = this;
    return {
      sql, values: [] as any[],
      bind(...values: any[]) { this.values = values; return this; },
      async all() { return database.execute(this); },
      async run() { return database.execute(this); },
      async first() { return database.execute(this).results[0] ?? null; },
    };
  }
  execute(statement: { sql: string; values: any[] }) {
    const before = this.changes();
    const results = this.sqlite.prepare(statement.sql).all(...statement.values);
    return { success: true, results, meta: { changes: this.changes() - before } };
  }
  changes() { return Number(this.sqlite.prepare('SELECT total_changes() AS n').get()!.n); }
  async batch(statements: Array<{ sql: string; values: any[] }>) {
    this.sqlite.exec('BEGIN');
    try {
      const results = statements.map(statement => this.execute(statement));
      this.sqlite.exec('COMMIT');
      return results;
    } catch (error) {
      this.sqlite.exec('ROLLBACK');
      throw error;
    }
  }
}

const connection = { type: 'trojan', server: 'shared.example.invalid', port: 443, password: 'synthetic-password' };
const body = (name: string, detail = connection) => JSON.stringify({ proxies: [{ ...detail, name }] });
function source(database: MemoryD1, id: string) {
  database.sqlite.prepare('INSERT INTO subscriptions(id,name,url,created) VALUES(?,?,?,?)')
    .run(id, id, `https://${id}.example.invalid/feed`, '2026-12-12');
  return () => database.sqlite.prepare('SELECT * FROM subscriptions WHERE id=?').get(id)!;
}

test('merge policy rejects ambiguous input and safely defaults persisted invalid values', () => {
  for (const nameConflict of ['source-owned', 'preserve-existing', 'unshared-source-owned', 'preserve-pinned']) {
    assert.deepEqual(normalizeNodeMergePolicy({ nameConflict }), { nameConflict, countryConflict: 'follow-name' });
  }
  for (const value of [null, [], {}, { nameConflict: 'endpoint' }, { nameConflict: 'source-owned', credentials: 'incoming' }]) {
    assert.throws(() => normalizeNodeMergePolicy(value), /node_merge_policy/);
    assert.deepEqual(readNodeMergePolicy(value), { nameConflict: 'source-owned', countryConflict: 'follow-name' });
  }
  assert.throws(() => normalizeNodeMergePolicy({ nameConflict: 'source-owned', countryConflict: 'incoming' }), /node_merge_policy/);
  assert.throws(() => normalizeNodeMergePolicy({ nameConflict: 'source-owned', countryConflict: undefined }), /node_merge_policy/);
});

for (const countryConflict of ['follow-name', 'preserve-existing'] as const) {
  test(`${countryConflict}: owner renames independently preserve or derive country without touching connection or user fields`, async t => {
    const database = new MemoryD1();
    t.after(() => database.sqlite.close());
    const env = { DB: database } as unknown as Env;
    const first = source(database, 'first'), second = source(database, 'second');
    await syncSubscriptionContent(env, first(), body('US first'));
    await syncSubscriptionContent(env, second(), body('other-source'));
    database.sqlite.exec("UPDATE nodes SET country='DE',node_group='manual',pinned=1,disabled=1,status='alive'");
    const original = database.sqlite.prepare('SELECT * FROM nodes').get()!;
    await setSettings(env, { node_merge_policy: { nameConflict: 'source-owned', countryConflict } });
    await syncSubscriptionContent(env, second(), body('JP non-owner'));
    assert.equal(database.sqlite.prepare('SELECT country FROM nodes').get()!.country, 'DE');
    await syncSubscriptionContent(env, first(), body('JP owner'));
    const updated = database.sqlite.prepare('SELECT * FROM nodes').get()!;
    assert.equal(updated.country, countryConflict === 'follow-name' ? 'JP' : 'DE');
    assert.equal(updated.name, 'JP owner');
    for (const field of ['id', 'detail', 'fingerprint', 'source', 'node_group', 'pinned', 'disabled', 'status', 'history']) {
      assert.equal(updated[field], original[field], field);
    }
    const before = database.changes();
    await syncSubscriptionContent(env, first(), body('JP owner'));
    assert.equal(database.changes(), before);
  });
}

for (const nameConflict of ['source-owned', 'preserve-existing', 'unshared-source-owned']) {
  test(`${nameConflict}: exact duplicates share membership while name conflicts follow configured policy`, async t => {
    const database = new MemoryD1();
    t.after(() => database.sqlite.close());
    const env = { DB: database } as unknown as Env;
    const first = source(database, 'first'), second = source(database, 'second');
    await setSettings(env, { node_merge_policy: { nameConflict } });
    await syncSubscriptionContent(env, first(), body('first-label'));
    const node = database.sqlite.prepare('SELECT * FROM nodes').get()!;
    database.sqlite.prepare("UPDATE nodes SET pinned=1,disabled=1,node_group='custom',status='alive',history='[]' WHERE id=?").run(node.id);
    await syncSubscriptionContent(env, second(), body('second-label'));
    assert.equal(database.sqlite.prepare('SELECT COUNT(*) AS n FROM nodes').get()!.n, 1);
    assert.equal(first().node_ids, second().node_ids);
    assert.equal(database.sqlite.prepare('SELECT name FROM nodes').get()!.name, 'first-label');
    await syncSubscriptionContent(env, first(), body('owner-new-label'));
    const updated = database.sqlite.prepare('SELECT * FROM nodes').get()!;
    assert.equal(updated.name, nameConflict === 'source-owned' ? 'owner-new-label' : 'first-label');
    assert.equal(updated.id, node.id);
    assert.equal(updated.source, 'sub:first');
    assert.equal(updated.pinned, 1);
    assert.equal(updated.disabled, 1);
    assert.equal(updated.node_group, 'custom');
    assert.equal(updated.status, 'alive');
    const before = database.changes();
    const unchanged = await syncSubscriptionContent(env, first(), body('owner-new-label'));
    assert.equal(unchanged.unchanged, true);
    assert.equal(database.changes(), before);
  });
}

test('unshared source owner may rename, but endpoint collisions retain separate credentials and TLS policy', async t => {
  const database = new MemoryD1();
  t.after(() => database.sqlite.close());
  const env = { DB: database } as unknown as Env;
  const first = source(database, 'first');
  await setSettings(env, { node_merge_policy: { nameConflict: 'unshared-source-owned' } });
  await syncSubscriptionContent(env, first(), body('before'));
  await syncSubscriptionContent(env, first(), body('after'));
  assert.equal(database.sqlite.prepare('SELECT name FROM nodes').get()!.name, 'after');
  const variants = [connection, { ...connection, password: 'other-password' }, { ...connection, sni: 'tls.example.invalid' },
    { ...connection, 'skip-cert-verify': true }, { ...connection, network: 'ws', 'ws-opts': { path: '/different' } }];
  const plan = await prepareNodeInsert(env, variants.map((detail, index) => ({ detail, name: 'variant-' + index })), 'manual');
  assert.equal(plan.added, 4);
  assert.equal(new Set(plan.matchedIds).size, 5);
});

test('removing a shared member preserves its node until the final source removes it', async t => {
  const database = new MemoryD1();
  t.after(() => database.sqlite.close());
  const env = { DB: database } as unknown as Env;
  const first = source(database, 'first'), second = source(database, 'second');
  await syncSubscriptionContent(env, first(), body('shared'));
  await syncSubscriptionContent(env, second(), body('shared'));
  const oldId = JSON.parse(first().node_ids as string)[0];
  await syncSubscriptionContent(env, first(), body('replacement', { ...connection, password: 'new-first' }));
  assert.ok(database.sqlite.prepare('SELECT id FROM nodes WHERE id=?').get(oldId));
  await syncSubscriptionContent(env, second(), body('replacement', { ...connection, password: 'new-second' }));
  assert.equal(database.sqlite.prepare('SELECT id FROM nodes WHERE id=?').get(oldId), undefined);
  assert.equal(database.sqlite.prepare('SELECT COUNT(*) AS n FROM nodes').get()!.n, 2);
});

test('preserve-pinned protects source-owned pinned labels and countries but allows unpinned owner changes', async t => {
  const database = new MemoryD1();
  t.after(() => database.sqlite.close());
  const env = { DB: database } as unknown as Env;
  const first = source(database, 'first');
  await setSettings(env, { node_merge_policy: { nameConflict: 'preserve-pinned', countryConflict: 'follow-name' } });
  await syncSubscriptionContent(env, first(), body('US original'));
  database.sqlite.exec("UPDATE nodes SET pinned=1,country='DE'");
  const original = database.sqlite.prepare('SELECT * FROM nodes').get()!;
  await syncSubscriptionContent(env, first(), body('JP incoming'));
  const preserved = database.sqlite.prepare('SELECT * FROM nodes').get()!;
  assert.deepEqual(preserved, original);
  database.sqlite.exec('UPDATE nodes SET pinned=0');
  await syncSubscriptionContent(env, first(), body('JP next'));
  const renamed = database.sqlite.prepare('SELECT * FROM nodes').get()!;
  assert.equal(renamed.name, 'JP next');
  assert.equal(renamed.country, 'JP');
  assert.equal(renamed.detail, original.detail);
  assert.equal(renamed.fingerprint, original.fingerprint);
});

test('preserve-pinned cannot replace manual ownership even with an unpinned node', async t => {
  const database = new MemoryD1();
  t.after(() => database.sqlite.close());
  const env = { DB: database } as unknown as Env;
  const first = source(database, 'first');
  const plan = await prepareNodeInsert(env, [{ detail: connection, name: 'manual-label' }], 'manual');
  await database.batch(plan.statements());
  await setSettings(env, { node_merge_policy: { nameConflict: 'preserve-pinned' } });
  await syncSubscriptionContent(env, first(), body('incoming'));
  const node = database.sqlite.prepare('SELECT * FROM nodes').get()!;
  assert.equal(node.name, 'manual-label');
  assert.equal(node.source, 'manual');
});
