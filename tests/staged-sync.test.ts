import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { StagedSync, STAGED_SYNC_LIMITS, type StagedSyncStorage } from '../src/staged-sync';
import type { Env } from '../src/types';
import { sha256 } from '../src/util';

register('data:text/javascript,' + encodeURIComponent(`
  export function resolve(specifier, context, nextResolve) {
    if (specifier === 'cloudflare:sockets') return {url:'data:text/javascript,export function connect(){throw new Error("UNEXPECTED_EGRESS")}',shortCircuit:true};
    return nextResolve(specifier, context);
  }
`), import.meta.url);

class StageStorage implements StagedSyncStorage {
  values = new Map<string, unknown>();
  maxValueBytes = 0;
  failComplete = false;
  async get<Value>(key: string): Promise<Value | undefined> { return structuredClone(this.values.get(key)) as Value | undefined; }
  async put(values: Record<string, unknown>) {
    assert.ok(Object.keys(values).length <= 128);
    if (this.failComplete && (values['staged-sync:job'] as any)?.phase === 'complete') {
      this.failComplete = false;
      throw new Error('SYNTHETIC_STORAGE_FAILURE');
    }
    for (const [key, value] of Object.entries(values)) {
      const bytes = Buffer.byteLength(JSON.stringify(value));
      this.maxValueBytes = Math.max(this.maxValueBytes, bytes);
      assert.ok(bytes <= 128 * 1024, 'each staged value respects SQLite DO per-value cap');
      this.values.set(key, structuredClone(value));
    }
  }
  async delete(keys: string[]) { for (const key of keys) this.values.delete(key); }
}

function fixture(context: { after(work: () => void): void }) {
  const sqlite = new DatabaseSync(':memory:');
  context.after(() => sqlite.close());
  for (const migration of ['0001_initial', '0002_free_indexes', '0003_subscription_access', '0004_subscription_content_hash']) {
    sqlite.exec(readFileSync(new URL('../migrations/' + migration + '.sql', import.meta.url), 'utf8'));
  }
  sqlite.prepare('INSERT INTO subscriptions(id,name,url,node_ids,created) VALUES(?,?,?,?,?)')
    .run('source', 'PRIVATE_SOURCE', 'https://private.invalid/SECRET_TOKEN', '[]', '2026-12-12');
  const mutations = () => Number(sqlite.prepare('SELECT total_changes() AS count').get()!.count);
  const prepare = (sql: string) => {
    let values: any[] = [];
    const execute = () => {
      const before = mutations();
      const results = sqlite.prepare(sql).all(...values);
      return { results, success: true, meta: { changes: mutations() - before, rows_read: results.length, rows_written: mutations() - before } };
    };
    const statement = { bind(...args: any[]) { values = args; return statement; },
      all: async () => execute(), run: async () => execute(), first: async () => execute().results[0] ?? null,
      execute };
    return statement;
  };
  let remaining = 45000, time = Date.parse('2026-12-12T12:00:00Z');
  const observed: string[] = [];
  const env = { DB: { prepare, async batch(statements: Array<{ execute(): any }>) {
    sqlite.exec('BEGIN');
    try { const result = statements.map(statement => statement.execute()); sqlite.exec('COMMIT'); return result; }
    catch (error) { sqlite.exec('ROLLBACK'); throw error; }
  } }, REMOTE_HTTP_ENABLED: 'false', CLOUD: { dataWriteSerialized: true,
    memo: async (_key: string, _ttl: number, work: () => Promise<unknown>) => work(),
    syncWriteBudget: () => ({ remaining, limit: 45000 }), recordSourceSync: (_id: string, outcome: string) => observed.push(outcome),
  } } as unknown as Env;
  const storage = new StageStorage(), clock = () => time;
  const engine = () => new StagedSync(storage, clock);
  const sub = () => sqlite.prepare('SELECT * FROM subscriptions WHERE id=?').get('source')!;
  const advance = async () => { time += 1000; return engine().advance(env); };
  return { sqlite, mutations, env, storage, engine, sub, advance, observed,
    setBudget: (value: number) => { remaining = value; }, setTime: (value: number) => { time = value; }, clock };
}
const links = (count: number) => Array.from({ length: count }, (_, index) => `trojan://private-password@node-${index}.example.com:443#node-${index}`).join('\n');

test('staged sync resolves duplicate labels across pages and notifies only after commit', async context => {
  const view = fixture(context), events: unknown[] = [];
  view.env.CLOUD!.recordSourceSync = (sourceId, outcome, counts) => events.push({ sourceId, outcome, counts });
  await view.engine().enqueue(view.sub(), links(100) + '\n' + links(1).replace('#node-0', '#changed'));
  for (let step = 0; step < 3; step++) await view.advance();
  assert.equal(events.length, 0);
  assert.equal((await view.advance()).changed, true);
  assert.equal(JSON.parse(String(view.sub().node_ids)).length, 100);
  assert.deepEqual(events, [{ sourceId: 'source', outcome: 'changed', counts: { added: 100, removed: 0,
    retained: 0, linked: 0, unlinked: 0, renamed: 0, nameConflicts: 1 } }]);
});

test('single source fingerprints across alarms/restarts and publishes membership only once after every page', async context => {
  const view = fixture(context), body = links(251), baseline = view.mutations();
  await view.engine().enqueue(view.sub(), body, 'upload=10; download=20; total=1000');
  assert.equal(view.mutations(), baseline);
  assert.equal((await view.engine().status()).job?.phase, 'parsing');
  assert.equal((await view.advance()).changed, false);
  assert.equal((await view.engine().status()).job?.phase, 'processing');
  for (const processed of [100, 200, 251]) {
    const outcome = await view.advance();
    assert.equal(outcome.active, true);
    assert.equal((await view.engine().status()).job?.processed, processed);
    assert.equal(view.mutations(), baseline);
    assert.equal(view.sub().node_ids, '[]');
  }
  assert.equal((await view.engine().status()).job?.phase, 'committing');
  const final = await view.advance();
  assert.equal(final.active, false);
  assert.equal(final.changed, true);
  assert.equal(JSON.parse(view.sub().node_ids as string).length, 251);
  assert.equal(view.sub().content_hash, await sha256(body));
  assert.deepEqual(JSON.parse(view.sub().traffic as string), { upload: 10, download: 20, total: 1000 });
  assert.deepEqual([...view.storage.values.keys()], ['staged-sync:job']);
  assert.doesNotMatch(JSON.stringify(await view.engine().status()), /private-password|private.invalid|SECRET_TOKEN|node-0.example/);
  const written = view.mutations();
  assert.equal((await view.advance()).changed, false);
  assert.equal(view.mutations(), written);
});

test('invalid partial content, concurrent source updates and expired jobs retain authoritative membership', async context => {
  const view = fixture(context), baseline = view.mutations();
  await view.engine().enqueue(view.sub(), links(1) + '\ntrojan://demo@b.example.com:invalid#b');
  await view.advance();
  assert.equal((await view.engine().status()).job?.error, 'STAGED_SYNC_INVALID_CONTENT');
  assert.equal(view.mutations(), baseline);
  await view.engine().enqueue(view.sub(), links(101));
  await view.advance(); await view.advance(); await view.advance();
  view.sqlite.prepare('UPDATE subscriptions SET url=? WHERE id=?').run('https://changed.invalid/feed', 'source');
  const beforeCommit = view.mutations();
  await view.advance();
  assert.equal((await view.engine().status()).job?.error, 'STAGED_SYNC_SOURCE_CHANGED');
  assert.equal(view.mutations(), beforeCommit);
  assert.equal(view.sub().node_ids, '[]');
  await view.engine().enqueue(view.sub(), links(1));
  view.setTime(view.clock() + STAGED_SYNC_LIMITS.lifetimeMs);
  await view.advance();
  assert.equal((await view.engine().status()).job?.error, 'STAGED_SYNC_EXPIRED');
  assert.deepEqual([...view.storage.values.keys()], ['staged-sync:job']);
});

test('staged commit defers at budget boundary, resumes after reset and cannot overwrite a newer version', async context => {
  const view = fixture(context);
  await view.engine().enqueue(view.sub(), links(1));
  await view.advance(); await view.advance();
  const baseline = view.mutations();
  view.setBudget(0);
  const paused = await view.advance();
  assert.equal(paused.active, true);
  assert.ok(paused.nextAt! > view.clock());
  assert.equal(view.mutations(), baseline);
  view.setTime(paused.nextAt!); view.setBudget(45000);
  assert.equal((await view.advance()).changed, true);
});

test('duplicate enqueue, cancel, oversized input and interrupted receiving fail safely without D1 writes', async context => {
  const view = fixture(context), baseline = view.mutations();
  await assert.rejects(() => view.engine().enqueue(view.sub(), 'x'.repeat(STAGED_SYNC_LIMITS.bodyBytes + 1)), /分片同步输入/);
  await view.engine().enqueue(view.sub(), links(1));
  await assert.rejects(() => view.engine().enqueue(view.sub(), links(2)), /已有分片同步/);
  assert.equal((await view.engine().cancel()).job?.phase, 'cancelled');
  assert.deepEqual([...view.storage.values.keys()], ['staged-sync:job']);
  await view.engine().enqueue(view.sub(), links(1));
  const header = view.storage.values.get('staged-sync:job') as any;
  header.phase = 'receiving';
  view.storage.values.set('staged-sync:job', header);
  await view.advance();
  assert.equal((await view.engine().status()).job?.error, 'STAGED_SYNC_FAILED');
  assert.equal(view.mutations(), baseline);
});

test('a lost DO completion write retries the committed hash without a second business write', async context => {
  const view = fixture(context), body = links(1);
  await view.engine().enqueue(view.sub(), body);
  await view.advance(); await view.advance();
  view.storage.failComplete = true;
  await assert.rejects(view.advance(), /SYNTHETIC_STORAGE_FAILURE/);
  const written = view.mutations();
  assert.equal(view.sub().content_hash, await sha256(body));
  assert.equal((await view.advance()).changed, false);
  assert.equal((await view.engine().status()).job?.phase, 'complete');
  assert.equal(view.mutations(), written);
});

test('UTF-8 bodies are chunked below the DO value limit and oversize node pages never publish', async context => {
  const view = fixture(context), baseline = view.mutations();
  const body = links(1) + '\n' + Array.from({ length: 110 }, () => '#' + '中'.repeat(20_000)).join('\n');
  await view.engine().enqueue(view.sub(), body);
  assert.ok(view.storage.values.size > 128);
  assert.ok(view.storage.maxValueBytes < 128 * 1024);
  await view.engine().cancel();
  assert.deepEqual([...view.storage.values.keys()], ['staged-sync:job']);
  await view.engine().enqueue(view.sub(), JSON.stringify({ proxies: [{ type: 'trojan', name: 'oversized',
    server: 'oversized.example.com', port: 443, password: 'private-password', extension: '中'.repeat(40_000) }] }));
  await view.advance();
  assert.equal((await view.engine().status()).job?.error, 'STAGED_SYNC_INVALID_CONTENT');
  assert.equal(view.mutations(), baseline);
});

test('failed final D1 batch rolls back source hash, membership and nodes together', async context => {
  const view = fixture(context);
  view.sqlite.exec("CREATE TRIGGER fail_node_insert BEFORE INSERT ON nodes BEGIN SELECT RAISE(ABORT, 'PRIVATE_DATABASE_ERROR'); END");
  await view.engine().enqueue(view.sub(), links(1));
  await view.advance(); await view.advance(); await view.advance();
  assert.equal((await view.engine().status()).job?.error, 'STAGED_SYNC_FAILED');
  assert.equal(view.sub().node_ids, '[]');
  assert.equal(view.sub().content_hash, null);
  assert.equal(view.sqlite.prepare('SELECT COUNT(*) AS count FROM nodes').get()!.count, 0);
  assert.doesNotMatch(JSON.stringify(await view.engine().status()), /PRIVATE_DATABASE_ERROR/);
});
