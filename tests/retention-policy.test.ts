import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { applyRetentionHistoryPlan, cleanupNodeHistoryBatch, createRetentionHistoryPlan, normalizeRetentionPolicy,
  pruneRetainedMetadata, retainedNodeHistory, retentionLimits, rollbackRetentionHistoryPlan, retentionPlanView } from '../src/retention-policy';
import type { Env } from '../src/types';

const current = Date.parse('2026-12-12T12:00:00Z');
const day = 86_400_000;
const iso = (days: number) => new Date(current - days * day).toISOString();

test('retention modes are bounded and cannot shorten security or audit expiry', () => {
  assert.deepEqual(normalizeRetentionPolicy(), { mode: 'standard' });
  assert.equal(retentionLimits().historyDays, 30);
  assert.equal(retentionLimits({ mode: 'compact' }).historyDays, 7);
  assert.equal(retentionLimits({ mode: 'compact' }).auditDays, 7);
  assert.equal(retentionLimits({ mode: 'compact' }).securityExpiry, 'unchanged');
  for (const invalid of [null, [], {}, { mode: 'all' }, { mode: 'compact', auditDays: 1 }]) {
    assert.throws(() => normalizeRetentionPolicy(invalid), /保留策略/);
  }
});

test('history TTL respects timezone conventions, keeps boundary and unparseable evidence, and avoids needless rewrites', () => {
  const fresh = JSON.stringify([{ t: iso(1), ok: 1 }], null, 2);
  assert.equal(retainedNodeHistory(fresh, undefined, current), fresh);
  const rows = [{ t: iso(31), ok: 0 }, { t: iso(30), ok: 1 }, { t: iso(8), ok: 0 }, { t: 'unknown', ok: 1 }, null];
  assert.deepEqual(JSON.parse(retainedNodeHistory(JSON.stringify(rows), undefined, current)), rows.slice(1));
  assert.deepEqual(JSON.parse(retainedNodeHistory(JSON.stringify(rows), { mode: 'compact' }, current)), rows.slice(3));
  const shanghaiCutoff = new Date(current - 30 * day + 8 * 3_600_000).toISOString().slice(0, 19).replace('T', ' ');
  assert.equal(JSON.parse(retainedNodeHistory(JSON.stringify([{ t: shanghaiCutoff }]), undefined, current)).length, 1);
  for (const malformed of ['{', '{}', 'x'.repeat(65_537)]) assert.equal(retainedNodeHistory(malformed, undefined, current), malformed);
});

test('history TTL preserves nonexistent calendar dates as unparseable evidence and still expires valid dates', () => {
  const invalid = ['2026-02-29T12:00:00Z', '2026-02-31 12:00:00', '2026-04-31T12:00:00-05:00', '2025-02-29T12:00:00+08:00']
    .map(t => ({ t, ok: 1 }));
  const original = JSON.stringify(invalid, null, 2);
  assert.equal(retainedNodeHistory(original, undefined, current), original);
  const expired = [{ t: '2024-02-29T12:00:00Z' }, { t: '2026-10-31T24:00:00Z' }];
  assert.deepEqual(JSON.parse(retainedNodeHistory(JSON.stringify([...expired, ...invalid]), undefined, current)), invalid);
});

test('metadata tier cleanup removes expired observations while retaining audits and live authorization state', () => {
  const audit = { version: 1, sequence: 2, entries: [
    { id: 1, at: iso(6), action: 'POST /api/settings', status: 200 },
    { id: 2, at: iso(8), action: 'POST /api/settings', status: 200 },
  ] };
  const regional = { version: 1, observations: [0, 2, 8].map(age => ({ nodeId: 'node', region: 'asia', observedAt: current - age * day,
    status: 'alive', latencyMs: 20 })) };
  const snapshots = { version: 1, snapshots: [0, 8, 31].map(age => ({ nodeId: 'node', score: 100, samples: 3, coverage: 'measured',
    at: current - age * day, observedThrough: current - age * day, windowDays: 7 })) };
  const liveNonce = 'a'.repeat(32), deadNonce = 'b'.repeat(32);
  const session = { sid: 'c'.repeat(32), userId: 'owner', version: 'v1', device: 'desktop', createdAt: current - day,
    lastSeenAt: current - day, expiresAt: current + day, ip: 'PRIVATE' };
  const input = { auditLog: audit, regionalProbes: regional, scoreSnapshots: snapshots,
    signedLinks: { version: 1, active: { [liveNonce]: current + 1000, [deadNonce]: current - 1000 } },
    deviceSessions: [session, { ...session, sid: 'd'.repeat(32), expiresAt: current - 1 }] };
  const original = JSON.stringify(input);
  const standard = pruneRetainedMetadata(input, undefined, current);
  assert.deepEqual(standard.retained, { auditEntries: 1, regionalObservations: 2, scoreSnapshots: 2, signedLinks: 1, deviceSessions: 1 });
  const compact = pruneRetainedMetadata(input, { mode: 'compact' }, current);
  assert.deepEqual(compact.retained, { auditEntries: 1, regionalObservations: 1, scoreSnapshots: 1, signedLinks: 1, deviceSessions: 1 });
  assert.equal(compact.auditLog.sequence, 2);
  assert.doesNotMatch(JSON.stringify(compact), /PRIVATE/);
  assert.equal(JSON.stringify(input), original);
  assert.deepEqual(pruneRetainedMetadata(compact, { mode: 'compact' }, current), compact);
});

function databaseFixture() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('CREATE TABLE nodes(id TEXT PRIMARY KEY,history TEXT)');
  const writes: string[] = [];
  let beforeBatch: (() => void) | undefined;
  const db = { prepare(sql: string) {
    let args: any[] = [];
    const statement = { bind(...input: any[]) { args = input; return statement; },
      all: async () => ({ results: sqlite.prepare(sql).all(...args) }),
      run: async () => { writes.push(sql); return { meta: { changes: Number(sqlite.prepare(sql).run(...args).changes) } }; } };
    return statement;
  }, batch: async (statements: Array<{ run(): Promise<any> }>) => {
    beforeBatch?.();
    sqlite.exec('SAVEPOINT test_batch');
    try { const results = await Promise.all(statements.map(statement => statement.run())); sqlite.exec('RELEASE test_batch'); return results; }
    catch (error) { sqlite.exec('ROLLBACK TO test_batch; RELEASE test_batch'); throw error; }
  } };
  return { sqlite, writes, env: { DB: db } as unknown as Env, beforeBatch: (work: () => void) => { beforeBatch = work; } };
}

test('incremental SQLite cleanup writes expired histories only and continues a bounded ID cursor across restarts', async context => {
  const fixture = databaseFixture();
  context.after(() => fixture.sqlite.close());
  const old = JSON.stringify([{ t: iso(31), ok: 0 }, { t: iso(1), ok: 1 }]);
  const fresh = JSON.stringify([{ t: iso(1), ok: 1 }]);
  const insert = fixture.sqlite.prepare('INSERT INTO nodes VALUES(?,?)');
  for (let index = 0; index < 63; index++) insert.run(String(index).padStart(3, '0'), index % 2 ? fresh : old);
  const first = await cleanupNodeHistoryBatch(fixture.env, '', undefined, current);
  assert.equal(first.scanned, 50);
  assert.equal(first.changed, 25);
  assert.equal(first.complete, false);
  const second = await cleanupNodeHistoryBatch(fixture.env, JSON.parse(JSON.stringify(first.nextCursor)), undefined, current);
  assert.equal(second.scanned, 13);
  assert.equal(second.changed, 7);
  assert.equal(second.complete, true);
  assert.equal(fixture.writes.length, 32);
  const rerun = await cleanupNodeHistoryBatch(fixture.env, '', undefined, current);
  assert.equal(rerun.changed, 0);
  assert.equal(fixture.writes.length, 32);
});

test('optimistic history guard preserves concurrent probe evidence and skips malformed or oversized data', async context => {
  const fixture = databaseFixture();
  context.after(() => fixture.sqlite.close());
  const old = JSON.stringify([{ t: iso(31) }]), replacement = JSON.stringify([{ t: iso(0), ok: 1 }]);
  fixture.sqlite.prepare('INSERT INTO nodes VALUES(?,?)').run('a', old);
  fixture.sqlite.prepare('INSERT INTO nodes VALUES(?,?)').run('b', '{');
  fixture.sqlite.prepare('INSERT INTO nodes VALUES(?,?)').run('c', 'x'.repeat(70_000));
  fixture.beforeBatch(() => fixture.sqlite.prepare('UPDATE nodes SET history=? WHERE id=?').run(replacement, 'a'));
  const result = await cleanupNodeHistoryBatch(fixture.env, '', undefined, current);
  assert.equal(result.changed, 0);
  assert.equal(result.plannedExpiredSamples, 1);
  assert.equal(fixture.sqlite.prepare('SELECT history FROM nodes WHERE id=?').get('a')!.history, replacement);
  await assert.rejects(() => cleanupNodeHistoryBatch(fixture.env, '\n', undefined, current), /游标/);
});

test('retention history plans are bounded, auditable without payloads, and rollback exact changes', async context => {
  const fixture = databaseFixture();
  context.after(() => fixture.sqlite.close());
  const before = JSON.stringify([{ t: iso(31), ok: 0 }, { t: iso(1), ok: 1 }]);
  fixture.sqlite.prepare('INSERT INTO nodes VALUES(?,?)').run('node-a', before);
  const plan = await createRetentionHistoryPlan([{ id: 'node-a', history: before }], undefined, current);
  assert.equal(plan.changes.length, 1);
  const view = retentionPlanView(plan);
  assert.equal(view.affectedNodes, 1);
  assert.equal(view.removedSamples, 1);
  assert.doesNotMatch(JSON.stringify(view), /node-a|"before"|"after"/);
  assert.equal((await applyRetentionHistoryPlan(fixture.env.DB, plan)).changed, 1);
  const after = fixture.sqlite.prepare('SELECT history FROM nodes WHERE id=?').get('node-a')!.history;
  assert.equal(after, plan.changes[0].after);
  assert.equal((await applyRetentionHistoryPlan(fixture.env.DB, plan)).changed, 0);
  assert.equal((await rollbackRetentionHistoryPlan(fixture.env.DB, plan)).rolledBack, 1);
  assert.equal(fixture.sqlite.prepare('SELECT history FROM nodes WHERE id=?').get('node-a')!.history, before);
  assert.equal((await rollbackRetentionHistoryPlan(fixture.env.DB, plan)).rolledBack, 0);
});

test('retention history plan guard rolls back all writes on concurrent edits and rejects oversized snapshots', async context => {
  const fixture = databaseFixture();
  context.after(() => fixture.sqlite.close());
  const beforeA = JSON.stringify([{ t: iso(31) }]), beforeB = JSON.stringify([{ t: iso(32) }]);
  fixture.sqlite.prepare('INSERT INTO nodes VALUES(?,?)').run('a', beforeA);
  fixture.sqlite.prepare('INSERT INTO nodes VALUES(?,?)').run('b', beforeB);
  const plan = await createRetentionHistoryPlan([{ id: 'a', history: beforeA }, { id: 'b', history: beforeB }], undefined, current);
  fixture.beforeBatch(() => fixture.sqlite.prepare('UPDATE nodes SET history=? WHERE id=?').run('concurrent', 'b'));
  await assert.rejects(() => applyRetentionHistoryPlan(fixture.env.DB, plan), /malformed JSON/);
  assert.equal(fixture.sqlite.prepare('SELECT history FROM nodes WHERE id=?').get('a')!.history, beforeA);
  assert.equal(fixture.sqlite.prepare('SELECT history FROM nodes WHERE id=?').get('b')!.history, 'concurrent');
  const large = JSON.stringify([{ t: iso(31) }, { t: iso(0), value: 'x'.repeat(35_000) }]);
  await assert.rejects(() => createRetentionHistoryPlan(['a', 'b', 'c'].map(id => ({ id, history: large })), undefined, current), /96 KiB/);
});
