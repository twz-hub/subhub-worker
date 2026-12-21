import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { applyConsistencyRepairPlan, createConsistencyRepairPlan, createConsistencyRollbackToken,
  readConfirmedConsistencyRepair } from '../src/consistency-repair';

const secret = 'synthetic-consistency-repair-secret-at-least-32-characters';

function fixture() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('CREATE TABLE nodes(id TEXT PRIMARY KEY); CREATE TABLE subscriptions(id TEXT PRIMARY KEY, node_ids TEXT NOT NULL);');
  sqlite.prepare('INSERT INTO nodes(id) VALUES(?)').run('node-live');
  const prepare = (sql: string) => {
    let values: unknown[] = [];
    const statement = { bind(...args: unknown[]) { values = args; return statement; },
      async all() { const prepared = sqlite.prepare(sql); return /^\s*SELECT\b/i.test(sql)
        ? { results: prepared.all(...values) } : { results: [], meta: { changes: Number(prepared.run(...values).changes) } }; },
      async first() { return sqlite.prepare(sql).get(...values) ?? null; },
      async run() { return { meta: { changes: Number(sqlite.prepare(sql).run(...values).changes) } }; } };
    return statement;
  };
  const db = { prepare, async batch(statements: Array<{ all(): Promise<unknown> }>) {
    sqlite.exec('BEGIN');
    try { const results = []; for (const statement of statements) results.push(await statement.all()); sqlite.exec('COMMIT'); return results; }
    catch (error) { sqlite.exec('ROLLBACK'); throw error; }
  } };
  return { sqlite, db: db as never };
}

test('cross-domain repair deduplicates live references, removes missing links and provides bounded rollback', async t => {
  const { sqlite, db } = fixture();
  t.after(() => sqlite.close());
  const before = '["node-live","node-live","node-missing"]';
  sqlite.prepare('INSERT INTO subscriptions(id,node_ids) VALUES(?,?)').run('source-a', before);
  const preview = await createConsistencyRepairPlan(db, secret);
  assert.equal(preview.dryRun, true);
  assert.equal(preview.affectedSubscriptions, 1);
  assert.equal(preview.removedMissingReferences, 1);
  assert.equal(preview.removedDuplicateReferences, 1);
  assert.doesNotMatch(JSON.stringify(preview), /source-a|node-live|node-missing/);

  const plan = await readConfirmedConsistencyRepair(preview.planToken, secret);
  await applyConsistencyRepairPlan(db, plan.updates);
  assert.equal(sqlite.prepare('SELECT node_ids FROM subscriptions WHERE id=?').get('source-a')!.node_ids, '["node-live"]');
  const rollbackToken = await createConsistencyRollbackToken(plan, secret);
  const rollback = await readConfirmedConsistencyRepair(rollbackToken, secret);
  await applyConsistencyRepairPlan(db, rollback.updates);
  assert.equal(sqlite.prepare('SELECT node_ids FROM subscriptions WHERE id=?').get('source-a')!.node_ids, before);
  await assert.rejects(() => readConfirmedConsistencyRepair(rollbackToken, 'different-secret-at-least-32-characters'), /一致性修复计划签名无效/);
});

test('repair batch optimistic guard rolls back all earlier updates after a later snapshot conflict', async t => {
  const { sqlite, db } = fixture();
  t.after(() => sqlite.close());
  sqlite.prepare('INSERT INTO subscriptions(id,node_ids) VALUES(?,?)').run('source-a', '["node-missing-a"]');
  sqlite.prepare('INSERT INTO subscriptions(id,node_ids) VALUES(?,?)').run('source-b', '["node-missing-b"]');
  const plan = await readConfirmedConsistencyRepair((await createConsistencyRepairPlan(db, secret)).planToken, secret);
  sqlite.prepare('UPDATE subscriptions SET node_ids=? WHERE id=?').run('["concurrent"]', 'source-b');
  await assert.rejects(() => applyConsistencyRepairPlan(db, plan.updates), /malformed JSON/);
  assert.equal(sqlite.prepare('SELECT node_ids FROM subscriptions WHERE id=?').get('source-a')!.node_ids, '["node-missing-a"]');
  assert.equal(sqlite.prepare('SELECT node_ids FROM subscriptions WHERE id=?').get('source-b')!.node_ids, '["concurrent"]');
});
