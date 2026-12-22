import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { DEFAULT_SOURCE_PREFLIGHT_POLICY, evaluateSourcePreflight, normalizeSourcePreflightPolicy, readSourcePreflightPolicy } from '../src/source-preflight.ts';
import { setSettings, syncSubscriptionContent } from '../src/store.ts';
import type { Env } from '../src/types.ts';

test('preflight policy is strict, bounded, and disabled conservatively by default', () => {
  assert.deepEqual(DEFAULT_SOURCE_PREFLIGHT_POLICY, { enabled: false, minExistingNodes: 10, maxDropPercent: 80, onAnomaly: 'retain-last-good' });
  assert.deepEqual(normalizeSourcePreflightPolicy({ enabled: true, minExistingNodes: 20, maxDropPercent: 50, onAnomaly: 'reject' }),
    { enabled: true, minExistingNodes: 20, maxDropPercent: 50, onAnomaly: 'reject' });
  for (const value of [null, [], {}, { ...DEFAULT_SOURCE_PREFLIGHT_POLICY, enabled: 1 },
    { ...DEFAULT_SOURCE_PREFLIGHT_POLICY, minExistingNodes: 0 }, { ...DEFAULT_SOURCE_PREFLIGHT_POLICY, maxDropPercent: 101 },
    { ...DEFAULT_SOURCE_PREFLIGHT_POLICY, onAnomaly: 'delete-all' }, { ...DEFAULT_SOURCE_PREFLIGHT_POLICY, secret: 'leak' }]) {
    assert.throws(() => normalizeSourcePreflightPolicy(value), /source_preflight_policy/);
    assert.deepEqual(readSourcePreflightPolicy(value), DEFAULT_SOURCE_PREFLIGHT_POLICY);
  }
});

test('large sudden partial drop is retained or rejected per configured action', () => {
  const input = { errors: [], nodeCount: 2, previousCount: 20, kind: 'links' };
  const retain = evaluateSourcePreflight(input, { enabled: true, minExistingNodes: 10, maxDropPercent: 50, onAnomaly: 'retain-last-good' });
  assert.deepEqual(retain, { healthy: false, decision: 'retain-last-good', codes: ['node_count_drop'], kind: 'links', nodeCount: 2, previousCount: 20, dropPercent: 90 });
  const reject = evaluateSourcePreflight(input, { enabled: true, minExistingNodes: 10, maxDropPercent: 50, onAnomaly: 'reject' });
  assert.equal(reject.decision, 'reject');
});

test('normal-sized updates, below-minimum samples and a legal full replacement are not dropped', () => {
  const policy = { enabled: true, minExistingNodes: 10, maxDropPercent: 80, onAnomaly: 'retain-last-good' as const };
  assert.equal(evaluateSourcePreflight({ errors: [], nodeCount: 4, previousCount: 5, kind: 'yaml' }, policy).decision, 'accept');
  assert.equal(evaluateSourcePreflight({ errors: [], nodeCount: 1, previousCount: 9, kind: 'yaml' }, policy).decision, 'accept');
  assert.equal(evaluateSourcePreflight({ errors: [], nodeCount: 4, previousCount: 20, kind: 'yaml' }, policy).decision, 'accept');
  assert.equal(evaluateSourcePreflight({ errors: [], nodeCount: 0, previousCount: 20, kind: 'yaml' }, policy).decision, 'reject');
});

test('partial parses and invalid empty input never become successful preflight', () => {
  for (const action of ['retain-last-good', 'reject'] as const) {
    const result = evaluateSourcePreflight({ errors: ['invalid line'], nodeCount: 2, previousCount: 20, kind: 'links' },
      { enabled: true, minExistingNodes: 10, maxDropPercent: 50, onAnomaly: action });
    assert.equal(result.decision, 'reject');
    assert.deepEqual(result.codes, ['parse_incomplete', 'node_count_drop']);
    assert.doesNotMatch(JSON.stringify(result), /invalid line/);
  }
});

class MemoryD1 {
  readonly db = new DatabaseSync(':memory:');
  reads = 0;
  constructor() {
    for (const name of ['0001_initial.sql', '0004_subscription_content_hash.sql']) this.db.exec(readFileSync(new URL('../migrations/' + name, import.meta.url), 'utf8'));
  }
  prepare(sql: string) {
    const database = this;
    return { sql, values: [] as any[],
      bind(...values: any[]) { this.values = values; return this; },
      async all() { return database.execute(this); },
      async run() { return database.execute(this); },
      async first() { return database.execute(this).results[0] ?? null; },
    };
  }
  execute(statement: { sql: string; values: any[] }) {
    if (statement.sql.startsWith('SELECT')) this.reads++;
    return { results: this.db.prepare(statement.sql).all(...statement.values), success: true, meta: { changes: 0 } };
  }
  changes() { return this.db.prepare('SELECT total_changes() AS n').get()!.n; }
  async batch(statements: Array<{ sql: string; values: any[] }>) {
    this.db.exec('BEGIN');
    try { const rows = statements.map(statement => this.execute(statement)); this.db.exec('COMMIT'); return rows; }
    catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
}

test('real sync keeps last-good nodes, hash and traffic on automatic downgrade without writes', async t => {
  const database = new MemoryD1();
  t.after(() => database.db.close());
  const outcomes: string[] = [];
  const env = { DB: database, CLOUD: { recordSourceSync: (_id: string, result: string) => outcomes.push(result),
    memo: (_key: string, _ttl: number, load: () => Promise<unknown>) => load(), invalidate: () => {} } } as unknown as Env;
  database.db.exec("INSERT INTO subscriptions(id,name,url,created) VALUES('source','Source','https://example.invalid/feed','2026-12-12')");
  const source = () => database.db.prepare("SELECT * FROM subscriptions WHERE id='source'").get()!;
  const feed = (count: number) => JSON.stringify({ proxies: Array.from({ length: count }, (_, index) => ({ name: `Node ${index}`,
    type: 'trojan', server: `edge${index}.example.invalid`, port: 443, password: 'private-synthetic' })) });
  await syncSubscriptionContent(env, source(), feed(20), 'upload=1; download=2; total=100');
  const saved = source();
  await setSettings(env, { source_preflight_policy: { enabled: true, minExistingNodes: 10, maxDropPercent: 80, onAnomaly: 'retain-last-good' } });
  const changes = database.changes();
  const result = await syncSubscriptionContent(env, source(), feed(1), 'upload=90; download=2; total=100');
  assert.equal('retained' in result && result.retained, true);
  assert.equal(database.changes(), changes);
  assert.deepEqual(source(), saved);
  assert.equal(database.db.prepare('SELECT COUNT(*) AS n FROM nodes').get()!.n, 20);
  assert.equal(outcomes.at(-1), 'parse_failed');
  const reads = database.reads;
  await syncSubscriptionContent(env, source(), feed(20));
  assert.equal(database.reads, reads + 1, 'unchanged content validates saved node references');
  assert.equal(database.changes(), changes);
  await setSettings(env, { source_preflight_policy: { enabled: true, minExistingNodes: 10, maxDropPercent: 80, onAnomaly: 'reject' } });
  const afterSetting = database.changes();
  await assert.rejects(syncSubscriptionContent(env, source(), feed(1)), /健康预检失败/);
  assert.equal(database.changes(), afterSetting);
  assert.deepEqual(source(), saved);
  await assert.rejects(syncSubscriptionContent(env, source(), '<html>private</html>'), /HTML/);
  assert.equal(database.changes(), afterSetting);
});

test('retain-last-good does not report success when saved membership references a missing node', async t => {
  const database = new MemoryD1();
  t.after(() => database.db.close());
  const env = { DB: database, CLOUD: { memo: (_key: string, _ttl: number, load: () => Promise<unknown>) => load(), invalidate: () => {} } } as unknown as Env;
  const missingMembership = JSON.stringify(Array.from({ length: 20 }, (_, index) => `missing-node-${index}`));
  database.db.prepare('INSERT INTO subscriptions(id,name,url,node_ids,created) VALUES(?,?,?,?,?)')
    .run('source', 'Source', 'https://example.invalid/feed', missingMembership, '2026-12-12');
  await setSettings(env, { source_preflight_policy: { enabled: true, minExistingNodes: 1, maxDropPercent: 80, onAnomaly: 'retain-last-good' } });
  const feed = JSON.stringify({ proxies: [{ name: 'Node 0', type: 'trojan', server: 'edge0.example.invalid', port: 443, password: 'private-synthetic' }] });
  const source = database.db.prepare("SELECT * FROM subscriptions WHERE id='source'").get()!;
  await assert.rejects(syncSubscriptionContent(env, source, feed), /订阅来源节点关联损坏/);
  assert.equal(database.db.prepare('SELECT COUNT(*) AS n FROM nodes').get()!.n, 0);
});
