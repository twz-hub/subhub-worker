import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ApplicationCache, D1UsageGuard, freshUsage, invalidateHealthViews, meteredDatabase, READ_SOFT_LIMIT, WRITE_SOFT_LIMIT,
} from '../src/cloud-runtime.ts';
import type { CloudRuntime } from '../src/cloud-runtime.ts';
import { nextUtcDay } from '../src/free-policy.ts';
import { AppSignal } from '../src/util.ts';

const START = Date.parse('2026-11-19T01:00:00Z');
type QueryResult = { results: Record<string, unknown>[]; success: boolean; meta: { rows_read: number; rows_written: number } };

class NativeStatement {
  constructor(readonly database: NativeDatabase, readonly sql: string, readonly values: unknown[] = []) {}
  bind(...values: unknown[]) { return new NativeStatement(this.database, this.sql, values); }
  async all() { this.database.allCalls++; return this.database.result(this.sql); }
  async run() { this.database.runCalls++; return this.database.result(this.sql); }
  async first() { this.database.firstCalls++; return this.database.result(this.sql).results[0] || null; }
  async raw() { this.database.rawCalls++; return this.database.result(this.sql).results.map(row => Object.values(row)); }
}

class NativeDatabase {
  allCalls = 0;
  runCalls = 0;
  firstCalls = 0;
  rawCalls = 0;
  dumpCalls = 0;
  batchCalls = 0;
  execCalls = 0;
  sessionCalls = 0;
  results = new Map<string, QueryResult>();
  failures = new Set<string>();
  failureMessages = new Map<string, string>();
  batchArguments: NativeStatement[] = [];
  marker = 'native-property';
  prepare(sql: string) { return new NativeStatement(this, sql); }
  result(sql: string) {
    if (this.failures.has(sql)) throw new Error(this.failureMessages.get(sql) || 'synthetic query failure');
    return this.results.get(sql) || { results: [], success: true, meta: { rows_read: 0, rows_written: 0 } };
  }
  async batch(statements: NativeStatement[]) {
    this.batchCalls++;
    // Real D1 likewise requires its own prepared statement instances.
    for (const statement of statements) assert.ok(statement instanceof NativeStatement);
    this.batchArguments = statements;
    return statements.map(statement => this.result(statement.sql));
  }
  async exec() { this.execCalls++; }
  async dump() { this.dumpCalls++; return new ArrayBuffer(0); }
  withSession() { this.sessionCalls++; return {}; }
  getMarker() { assert.ok(this instanceof NativeDatabase); return this.marker; }
  set(sql: string, rows: Record<string, unknown>[], read: number, written = 0) {
    const result = { results: rows, success: true, meta: { rows_read: read, rows_written: written } };
    this.results.set(sql, result); return result;
  }
}

function fixture() {
  let clock = START;
  const native = new NativeDatabase();
  const guard = new D1UsageGuard(undefined, () => clock);
  const database = meteredDatabase(native as unknown as D1Database, guard);
  return { native, guard, database, clock: (value: number) => { clock = value; } };
}

test('usage snapshots are copied, enforce separate limits, and reset on a UTC day change', () => {
  let clock = START;
  const original = { day: '2026-11-19', rows_read: 42, rows_written: WRITE_SOFT_LIMIT };
  const guard = new D1UsageGuard(original, () => clock);
  assert.doesNotThrow(() => guard.check(false));
  assert.throws(() => guard.check(true), /FREE_D1_BUDGET/);
  guard.record({ meta: { rows_read: 3 } });
  assert.equal(guard.usage.rows_read, 45);
  assert.equal(original.rows_read, 42);
  const view = guard.view();
  assert.equal(view.scope, 'this_application_observed_d1');
  assert.equal(view.resets_at, nextUtcDay(START));
  view.rows_read = 999;
  assert.equal(guard.usage.rows_read, 45);
  clock = Date.parse('2026-11-20T00:00:00Z');
  assert.doesNotThrow(() => guard.check(true));
  assert.deepEqual(guard.usage, freshUsage(clock));
});

test('a stale persisted usage day is discarded at construction', () => {
  const guard = new D1UsageGuard({ day: '2026-11-18', rows_read: READ_SOFT_LIMIT, rows_written: WRITE_SOFT_LIMIT }, () => START);
  assert.deepEqual(guard.usage, freshUsage(START));
});

test('malformed same-day persisted usage fails closed at hard limits', () => {
  const badValues = [undefined, NaN, Infinity, -1, 1.5, '7', Number.MAX_SAFE_INTEGER + 1];
  for (const value of badValues) {
    const readGuard = new D1UsageGuard({ day: '2026-11-19', rows_read: value as any, rows_written: 0 }, () => START);
    assert.equal(readGuard.usage.rows_read, 4_800_000);
    assert.throws(() => readGuard.check(false), /FREE_D1_BUDGET/);
    readGuard.record({ meta: { rows_read: 3, rows_written: 2 } });
    assert.equal(Number.isFinite(readGuard.usage.rows_read), true);

    const writeGuard = new D1UsageGuard({ day: '2026-11-19', rows_read: 0, rows_written: value as any }, () => START);
    assert.equal(writeGuard.usage.rows_written, 90_000);
    assert.throws(() => writeGuard.check(true), /FREE_D1_BUDGET/);
    writeGuard.essential = true;
    assert.throws(() => writeGuard.check(true), /FREE_D1_BUDGET/);
  }
});

test('retention policy runtime contract remains awaitable', async () => {
  const runtime: Pick<CloudRuntime, 'setRetentionPolicy'> = {
    setRetentionPolicy: async () => undefined,
  };
  const result: Promise<void> = runtime.setRetentionPolicy!({ mode: 'compact' });
  await result;
});

test('read limit blocks reads and writes before native operations run', async () => {
  const { native, guard, database } = fixture();
  guard.usage.rows_read = READ_SOFT_LIMIT;
  await assert.rejects(database.prepare('SELECT id FROM users').all(), /FREE_D1_BUDGET/);
  await assert.rejects(database.prepare('UPDATE tokens SET hits=hits+1').run(), /FREE_D1_BUDGET/);
  assert.equal(native.allCalls, 0);
  assert.equal(native.runCalls, 0);
});

test('write limit still permits normal reads, including auth first(), while blocking writes', async () => {
  const { native, guard, database } = fixture();
  native.set('SELECT * FROM users WHERE id=?', [{ id: 'synthetic-user', session_version: 'v1' }], 1);
  guard.usage.rows_written = WRITE_SOFT_LIMIT;
  const user = await database.prepare('SELECT * FROM users WHERE id=?').bind('synthetic-user').first<{ id: string }>();
  assert.equal(user?.id, 'synthetic-user');
  assert.equal(guard.usage.rows_read, 1);
  await assert.rejects(database.prepare('DELETE FROM tokens WHERE id=?').bind('synthetic-token').run(), /FREE_D1_BUDGET/);
  assert.equal(native.firstCalls, 0);
  assert.equal(native.runCalls, 0);
});

test('lease release remains available at the normal write limit without relaxing business writes', async () => {
  const { native, guard, database } = fixture();
  guard.usage.rows_written = WRITE_SOFT_LIMIT;
  const release = 'DELETE FROM leases WHERE name=? AND token=?';
  native.set(release, [], 1, 1);

  await assert.rejects(database.prepare('DELETE FROM leases').run(), /FREE_D1_BUDGET/);
  await assert.rejects(database.batch([
    database.prepare(release).bind('data-write', 'lease-token'),
    database.prepare('DELETE FROM nodes WHERE id=?').bind('node-id'),
  ]), /FREE_D1_BUDGET/);
  assert.equal(native.runCalls, 0);
  assert.equal(native.batchCalls, 0);

  guard.usage.rows_read = READ_SOFT_LIMIT;
  guard.usage.rows_written = WRITE_SOFT_LIMIT;
  native.set(release, [], 1, 1);
  await database.prepare(release).bind('data-write', 'lease-token').run();
  assert.equal(guard.usage.rows_written, WRITE_SOFT_LIMIT + 1);
  assert.equal(guard.usage.rows_read, READ_SOFT_LIMIT + 1);
  assert.equal(native.runCalls, 1);

  const scan = 'SELECT id FROM nodes';
  native.set(scan, [{ id: 'synthetic-node' }], 1);
  guard.usage.rows_read = READ_SOFT_LIMIT;
  guard.usage.rows_written = WRITE_SOFT_LIMIT;
  await assert.rejects(database.batch([
    database.prepare(release).bind('data-write', 'lease-token'),
    database.prepare(scan),
  ]), /FREE_D1_BUDGET/);
  assert.equal(native.batchCalls, 0, 'a read query must not inherit the lease release read allowance');

  native.set(release, [], 1, 1);
  await database.batch([database.prepare(release).bind('data-write', 'lease-token')]);
  assert.equal(native.batchCalls, 1, 'a lease-only batch retains its bounded cleanup allowance');

  await assert.rejects(database.prepare('DELETE FROM nodes WHERE id=?').bind('node-id').run(), /FREE_D1_BUDGET/);
  assert.equal(native.runCalls, 1);

  guard.usage.rows_read = 4_800_000;
  guard.usage.rows_written = 0;
  await assert.rejects(database.prepare(release).bind('data-write', 'lease-token').run(), /FREE_D1_BUDGET/);
  guard.usage.rows_read = 0;
  guard.usage.rows_written = 90_000;
  await assert.rejects(database.prepare(release).bind('data-write', 'lease-token').run(), /FREE_D1_BUDGET/);
  assert.equal(native.runCalls, 1);
});

test('all and run retain native result identity and count D1 scan/write metadata', async () => {
  const { native, guard, database } = fixture();
  const selected = native.set('SELECT id FROM nodes', [{ id: 'a' }], 5000);
  const updated = native.set('UPDATE nodes SET disabled=1', [], 5000, 5000);
  assert.equal(await database.prepare('SELECT id FROM nodes').all(), selected);
  assert.equal(await database.prepare('UPDATE nodes SET disabled=1').run(), updated);
  assert.equal(guard.usage.rows_read, 10_000);
  assert.equal(guard.usage.rows_written, 5000);
  assert.equal(native.allCalls, 1);
  assert.equal(native.runCalls, 1);
});

test('mutation generations distinguish cached summary counts from inventory views and scheduler effects', async () => {
  const { native, guard, database } = fixture();
  native.set('INSERT INTO leases(name,token,expires) VALUES(?,?,?)', [], 0, 1);
  await database.prepare('INSERT INTO leases(name,token,expires) VALUES(?,?,?)').bind('data-write', 'lease', 123).run();
  assert.equal(guard.writeGeneration, 1);
  assert.equal(guard.viewGeneration, 0);
  assert.equal(guard.summaryGeneration, 0);
  assert.equal(guard.schedulerGeneration, 0);

  native.set('UPDATE tokens SET hits=hits+1 WHERE id=?', [], 0, 1);
  await database.prepare('UPDATE tokens SET hits=hits+1 WHERE id=?').bind('token-id').run();
  assert.equal(guard.viewGeneration, 0);
  assert.equal(guard.summaryGeneration, 0);
  assert.equal(guard.schedulerGeneration, 0);

  native.set('INSERT INTO tokens(id,token,remark,created) VALUES(?,?,?,?)', [], 0, 1);
  await database.prepare('INSERT INTO tokens(id,token,remark,created) VALUES(?,?,?,?)')
    .bind('token-id', 'sk-synthetic', '', '2026-11-19').run();
  assert.equal(guard.viewGeneration, 0);
  assert.equal(guard.summaryGeneration, 1);
  assert.equal(guard.schedulerGeneration, 0);

  native.set('UPDATE nodes SET pinned=1 WHERE id=?', [], 0, 1);
  await database.prepare('UPDATE nodes SET pinned=1 WHERE id=?').bind('node-id').run();
  assert.equal(guard.viewGeneration, 1);
  assert.equal(guard.summaryGeneration, 2);
  assert.equal(guard.schedulerGeneration, 1);

  native.set('UPDATE health_jobs SET done=done+1 WHERE id=?', [], 0, 1);
  await database.prepare('UPDATE health_jobs SET done=done+1 WHERE id=?').bind('job-id').run();
  assert.equal(guard.viewGeneration, 1);
  assert.equal(guard.summaryGeneration, 2);
  assert.equal(guard.schedulerGeneration, 2);

  native.set('DELETE FROM login_attempts WHERE username=?', [], 0, 1);
  native.set("UPDATE subscriptions SET node_ids='[]'", [], 0, 1);
  await database.batch([
    database.prepare('DELETE FROM login_attempts WHERE username=?').bind('expired'),
    database.prepare("UPDATE subscriptions SET node_ids='[]'"),
  ]);
  assert.equal(guard.viewGeneration, 2);
  assert.equal(guard.summaryGeneration, 3);
  assert.equal(guard.schedulerGeneration, 3);
});

test('first() executes UPDATE RETURNING exactly once through all() and meters token writes', async () => {
  const { native, guard, database } = fixture();
  const sql = 'UPDATE tokens SET hits=hits+1 WHERE token=? RETURNING id,hits';
  native.set(sql, [{ id: 'synthetic-token', hits: 1 }], 1, 1);
  const result = await database.prepare(sql).bind('synthetic-secret').first<{ id: string; hits: number }>();
  assert.deepEqual(result, { id: 'synthetic-token', hits: 1 });
  assert.equal(native.allCalls, 1);
  assert.equal(native.firstCalls, 0);
  assert.equal(guard.usage.rows_read, 1);
  assert.equal(guard.usage.rows_written, 1);
});

test('first(column) preserves null/no-row behavior and rejects missing columns after counting the query', async () => {
  const { native, guard, database } = fixture();
  native.set('SELECT n FROM totals', [{ n: 0, nullable: null }], 10);
  native.set('SELECT id FROM empty', [], 1);
  assert.equal(await database.prepare('SELECT n FROM totals').first('n'), 0);
  assert.equal(await database.prepare('SELECT n FROM totals').first('nullable'), null);
  assert.equal(await database.prepare('SELECT id FROM empty').first(), null);
  await assert.rejects(database.prepare('SELECT n FROM totals').first('missing'), /D1_COLUMN_NOTFOUND/);
  assert.equal(guard.usage.rows_read, 31);
});

test('batch unwraps bound native statements and preserves one native atomic batch call', async () => {
  const { native, guard, database } = fixture();
  const first = native.set('UPDATE nodes SET pinned=? WHERE id=?', [], 1, 1);
  const second = native.set('SELECT * FROM tokens WHERE id=?', [{ id: 'synthetic-token' }], 2);
  const batch = await database.batch([
    database.prepare('UPDATE nodes SET pinned=? WHERE id=?').bind(1, 'a'),
    database.prepare('SELECT * FROM tokens WHERE id=?').bind('synthetic-token'),
  ]);
  assert.equal(native.batchCalls, 1);
  assert.equal(native.allCalls, 0);
  assert.equal(native.runCalls, 0);
  assert.equal(batch[0], first);
  assert.equal(batch[1], second);
  assert.deepEqual(native.batchArguments.map(item => item.values), [[1, 'a'], ['synthetic-token']]);
  assert.equal(guard.usage.rows_read, 3);
  assert.equal(guard.usage.rows_written, 1);
});

test('read-only native batches remain available when the write allowance is exhausted', async () => {
  const { native, guard, database } = fixture();
  guard.usage.rows_written = WRITE_SOFT_LIMIT;
  native.set('SELECT id FROM users', [{ id: 'synthetic-user' }], 1);
  await database.batch([database.prepare('SELECT id FROM users')]);
  assert.equal(native.batchCalls, 1);
  assert.equal(guard.usage.rows_read, 1);
  await assert.rejects(database.batch([database.prepare('UPDATE users SET role=?').bind('user')]), /FREE_D1_BUDGET/);
  assert.equal(native.batchCalls, 1);
});

test('failed native operations do not invent successful D1 usage', async () => {
  const { native, guard, database } = fixture();
  native.failures.add('SELECT failing');
  await assert.rejects(database.prepare('SELECT failing').all(), /DATABASE_OPERATION_FAILED/);
  native.failures.add('SELECT failing first');
  await assert.rejects(database.prepare('SELECT failing first').first(), /DATABASE_OPERATION_FAILED/);
  native.failures.add('SELECT quota');
  native.failureMessages.set('SELECT quota', 'D1_ERROR: Your account has exceeded its daily D1 read limit');
  await assert.rejects(database.prepare('SELECT quota').all(), (error: unknown) =>
    error instanceof AppSignal && error.code === 'FREE_D1_QUOTA');
  assert.deepEqual(guard.usage, freshUsage(START));
});

test('metadata uses scanned rows rather than returned row count and safely ignores absent counters', () => {
  const guard = new D1UsageGuard(undefined, () => START);
  guard.record({ meta: { rows_read: 5000, rows_written: 4 } });
  guard.record({});
  guard.record({ meta: { rows_read: -1, rows_written: Number.NaN } });
  assert.equal(guard.usage.rows_read, 5000);
  assert.equal(guard.usage.rows_written, 4);
});

test('unmetered raw, exec, dump, and sessions are blocked and other native methods retain this', async () => {
  const { native, database } = fixture();
  await assert.rejects(database.prepare('UPDATE tokens SET hits=hits+1 RETURNING id').raw(), /UNMETERED_D1_OPERATION/);
  assert.throws(() => database.exec('DELETE FROM nodes'), /UNMETERED_D1_OPERATION/);
  assert.throws(() => database.dump(), /UNMETERED_D1_OPERATION/);
  assert.throws(() => database.withSession(), /UNMETERED_D1_OPERATION/);
  assert.equal(native.rawCalls, 0);
  assert.equal(native.execCalls, 0);
  assert.equal(native.dumpCalls, 0);
  assert.equal(native.sessionCalls, 0);
  assert.equal((database as unknown as NativeDatabase).getMarker(), 'native-property');
});

test('cache memoizes values until expiration and then caches the refreshed value', async t => {
  let now = START, loads = 0;
  t.mock.method(Date, 'now', () => now);
  const cache = new ApplicationCache();
  const load = async () => ++loads;
  assert.equal(await cache.memo('summary', 100, load), 1);
  assert.equal(await cache.memo('summary', 100, load), 1);
  now += 100;
  assert.equal(await cache.memo('summary', 100, load), 2);
  assert.equal(await cache.memo('summary', 100, load), 2);
});

test('cache remains bounded and refreshes normally after all twelve keys expire', async t => {
  let now = START, loads = 0;
  t.mock.method(Date, 'now', () => now);
  const cache = new ApplicationCache();
  for (let i = 0; i < 12; i++) await cache.memo('key-' + i, 100, async () => ++loads);
  now += 100;
  assert.equal(await cache.memo('key-0', 100, async () => ++loads), 13);
  assert.equal(await cache.memo('key-0', 100, async () => ++loads), 13);
  // New allowlisted entries replace old ones rather than stopping caching.
  for (let i = 0; i < 20; i++) await cache.memo('next-' + i, 1000, async () => ++loads);
  const before = loads;
  assert.equal(await cache.memo('next-19', 1000, async () => ++loads), before);
  assert.equal(loads, before);
  const entries = (cache as unknown as { entries: Map<string, unknown> }).entries;
  assert.ok(entries.size <= 12);
});

test('failed cache loads are not retained and can recover on the next request', async () => {
  const cache = new ApplicationCache();
  let loads = 0;
  await assert.rejects(cache.memo('summary', 1000, async () => { loads++; throw new Error('synthetic failure'); }), /synthetic failure/);
  assert.equal(await cache.memo('summary', 1000, async () => { loads++; return 'recovered'; }), 'recovered');
  assert.equal(loads, 2);
});

test('large strings and zero TTL are not retained in the bounded cache', async () => {
  const cache = new ApplicationCache();
  let loads = 0;
  const large = 'x'.repeat(2_000_001);
  const loadLarge = async () => { loads++; return large; };
  await cache.memo('export', 1000, loadLarge);
  await cache.memo('export', 1000, loadLarge);
  assert.equal(loads, 2);
  await cache.memo('summary', 0, async () => ++loads);
  await cache.memo('summary', 0, async () => ++loads);
  assert.equal(loads, 4);
  const loadRepresentation = async () => { loads++; return { text: large, etag: 'synthetic' }; };
  await cache.memo('export-clash', 1000, loadRepresentation);
  await cache.memo('export-clash', 1000, loadRepresentation);
  assert.equal(loads, 6);
});

test('clear fences a pending loader so it cannot restore stale data', async () => {
  const cache = new ApplicationCache();
  let resolve!: (value: string) => void;
  const pending = cache.memo('summary', 1000, () => new Promise<string>(done => { resolve = done; }));
  cache.clear(); resolve('stale');
  assert.equal(await pending, 'stale');
  assert.equal(await cache.memo('summary', 1000, async () => 'fresh'), 'fresh');
});

test('delete invalidates selected keys and fences an older pending loader', async () => {
  const cache = new ApplicationCache();
  await cache.memo('settings', 1000, async () => 'keep');
  await cache.memo('nodes-list', 1000, async () => 'old-nodes');
  await cache.memo('countries', 1000, async () => 'keep-countries');
  let resolve!: (value: string) => void;
  const pending = cache.memo('summary', 1000, () => new Promise<string>(done => { resolve = done; }));
  cache.delete('settings', 'nodes-list', 'summary'); resolve('stale');
  await pending;
  assert.equal(await cache.memo('summary', 1000, async () => 'fresh'), 'fresh');
  assert.equal(await cache.memo('settings', 1000, async () => 'fresh-settings'), 'fresh-settings');
  assert.equal(await cache.memo('nodes-list', 1000, async () => 'fresh-nodes'), 'fresh-nodes');
  assert.equal(await cache.memo('countries', 1000, async () => 'unexpected reload'), 'keep-countries');
});

test('health updates invalidate dependent views and retain unrelated cached data', async () => {
  const cache = new ApplicationCache();
  const invalidated = ['settings', 'nodes-list', 'summary', 'preview', 'export-clash', 'export-singbox', 'export-links', 'export-base64', 'health-trends:synthetic', 'probe-analytics-7-day'];
  const retained = ['countries'];
  for (const key of [...invalidated, ...retained]) await cache.memo(key, 1000, async () => `old-${key}`);

  invalidateHealthViews(cache);

  for (const key of invalidated) {
    assert.equal(await cache.memo(key, 1000, async () => `fresh-${key}`), `fresh-${key}`);
  }
  for (const key of retained) {
    assert.equal(await cache.memo(key, 1000, async () => `unexpected-${key}`), `old-${key}`);
  }

  // Variant keys share the health-dependent selection and must not stay stale:
  // ready-only exports, per-window analytics and personal compatibility checks.
  const variants = new ApplicationCache();
  const variantKeys = ['export-clash:ready-only', 'export-singbox:ready-only', 'export-links:ready-only',
    'export-base64:ready-only', 'health-analytics-14', 'my-inventory', 'my-check-clash'];
  for (const key of [...variantKeys, 'countries']) await variants.memo(key, 1000, async () => `old-${key}`);
  invalidateHealthViews(variants);
  for (const key of variantKeys) {
    assert.equal(await variants.memo(key, 1000, async () => `fresh-${key}`), `fresh-${key}`);
  }
  assert.equal(await variants.memo('countries', 1000, async () => 'unexpected-countries'), 'old-countries');
});
