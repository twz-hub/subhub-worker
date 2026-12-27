import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { parseStagedSyncHistoryExportQuery, parseStagedSyncHistoryQuery, StagedSync, STAGED_SYNC_LIMITS,
  StagedSyncStorageCorruptionError, type StagedSyncStorage } from '../src/staged-sync';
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
  putCalls = 0;
  failPutCall: number | null = null;
  async get<Value>(key: string): Promise<Value | undefined> {
    return structuredClone(this.values.get(key)) as Value | undefined;
  }
  async put(values: Record<string, unknown>) {
    this.putCalls++;
    if (this.failPutCall === this.putCalls) {
      this.failPutCall = null;
      throw new Error('SYNTHETIC_STORAGE_FAILURE');
    }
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
  let remaining = 45000, limit = 45000, time = Date.parse('2026-12-12T12:00:00Z');
  const observed: string[] = [];
  const env = { DB: { prepare, async batch(statements: Array<{ execute(): any }>) {
    sqlite.exec('BEGIN');
    try { const result = statements.map(statement => statement.execute()); sqlite.exec('COMMIT'); return result; }
    catch (error) { sqlite.exec('ROLLBACK'); throw error; }
  } }, REMOTE_HTTP_ENABLED: 'false', CLOUD: { dataWriteSerialized: true,
    memo: async (_key: string, _ttl: number, work: () => Promise<unknown>) => work(),
    syncWriteBudget: () => ({ remaining, limit }), recordSourceSync: (_id: string, outcome: string) => observed.push(outcome),
  } } as unknown as Env;
  const storage = new StageStorage(), clock = () => time;
  const engine = () => new StagedSync(storage, clock);
  const sub = () => sqlite.prepare('SELECT * FROM subscriptions WHERE id=?').get('source')!;
  const advance = async () => { time += 1000; return engine().advance(env); };
  return { sqlite, mutations, env, storage, engine, sub, advance, observed,
    setBudget: (value: number, maximum = 45000) => { remaining = value; limit = maximum; }, setTime: (value: number) => { time = value; }, clock };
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
  assert.deepEqual([...view.storage.values.keys()].sort(), ['staged-sync:history', 'staged-sync:job']);
  assert.doesNotMatch(JSON.stringify(await view.engine().status()), /private-password|private.invalid|SECRET_TOKEN|node-0.example/);
  const written = view.mutations();
  assert.equal((await view.advance()).changed, false);
  assert.equal(view.mutations(), written);
});

test('new job pins a bounded UTF-8 body digest without exposing the digest or body in status', async context => {
  const view = fixture(context), body = links(1) + '\n#中文续抓';
  await view.engine().enqueue(view.sub(), body);
  const job = view.storage.values.get('staged-sync:job') as any;
  assert.equal(job.version, 2);
  assert.equal(job.bodyLength, body.length);
  assert.equal(job.contentHash, await sha256(body));
  assert.doesNotMatch(JSON.stringify(await view.engine().status()), /#中文续抓|[a-f0-9]{64}/);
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
  assert.deepEqual([...view.storage.values.keys()].sort(), ['staged-sync:history', 'staged-sync:job']);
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
  assert.deepEqual([...view.storage.values.keys()].sort(), ['staged-sync:history', 'staged-sync:job']);
  await view.engine().enqueue(view.sub(), links(1));
  const header = view.storage.values.get('staged-sync:job') as any;
  header.phase = 'receiving';
  view.storage.values.set('staged-sync:job', header);
  await view.advance();
  assert.equal((await view.engine().status()).job?.error, 'STAGED_SYNC_FAILED');
  assert.equal(view.mutations(), baseline);
});

test('a transient enqueue storage failure cleans the partial receipt and allows immediate retry', async context => {
  const view = fixture(context), engine = view.engine();
  view.storage.failPutCall = view.storage.putCalls + 2;

  await assert.rejects(engine.enqueue(view.sub(), links(1)), /SYNTHETIC_STORAGE_FAILURE/);
  const interrupted = await engine.status();
  assert.equal(interrupted.job?.phase, 'failed');
  assert.equal(interrupted.job?.error, 'STAGED_SYNC_FAILED');
  assert.deepEqual([...view.storage.values.keys()].sort(), ['staged-sync:history', 'staged-sync:job']);
  assert.deepEqual((await engine.history({ beforeId: null, limit: 10 })).entries.map(entry => entry.phase), ['failed']);

  await engine.enqueue(view.sub(), links(2));
  assert.equal((await engine.status()).job?.phase, 'parsing');
  assert.deepEqual((await engine.history({ beforeId: null, limit: 10 })).entries.map(entry => entry.phase), ['failed']);
  const current = view.storage.values.get('staged-sync:job') as any;
  assert.equal([...view.storage.values.keys()].filter(key => key.includes(':raw:') && key.startsWith(`staged-sync:${current.id}:`)).length,
    current.rawCount);
});

test('a transient enqueue storage failure after raw writes removes the stored blocks', async context => {
  const view = fixture(context), engine = view.engine();
  const put = view.storage.put.bind(view.storage);
  let storedBlocks = 0;
  view.storage.put = async values => {
    if ((values['staged-sync:job'] as { phase: string } | undefined)?.phase === 'parsing') {
      storedBlocks = [...view.storage.values.keys()].filter(key => key.includes(':raw:')).length;
      throw new Error('SYNTHETIC_PARSING_HEADER_FAILURE');
    }
    await put(values);
  };
  const body = links(1) + '\n#' + 'a'.repeat(STAGED_SYNC_LIMITS.chunkCharacters);
  await assert.rejects(engine.enqueue(view.sub(), body), /SYNTHETIC_PARSING_HEADER_FAILURE/);
  assert.equal(storedBlocks, 2);
  assert.deepEqual([...view.storage.values.keys()].sort(), ['staged-sync:history', 'staged-sync:job']);
  assert.equal((await engine.status()).job?.phase, 'failed');
});

test('clock rollback never writes a completion before job creation', async context => {
  const view = fixture(context), engine = view.engine();
  await engine.enqueue(view.sub(), links(1));
  const createdAt = view.clock();
  view.setTime(createdAt - 1_000);
  await engine.cancel();
  const history = await engine.history({ beforeId: null, limit: 32 });
  assert.equal(history.entries[0].createdAt, createdAt);
  assert.equal(history.entries[0].finishedAt, createdAt);
});

test('corrupted persisted job is visible as an error and cannot be overwritten or cancelled', async context => {
  const view = fixture(context), engine = view.engine();
  await engine.enqueue(view.sub(), links(1));
  const job = view.storage.values.get('staged-sync:job') as any;
  job.phase = 'unknown';
  view.storage.values.set('staged-sync:job', job);
  const before = structuredClone([...view.storage.values.entries()]);
  const baseline = view.mutations();

  await assert.rejects(engine.status(), StagedSyncStorageCorruptionError);
  await assert.rejects(engine.enqueue(view.sub(), links(2)), StagedSyncStorageCorruptionError);
  await assert.rejects(engine.cancel(), StagedSyncStorageCorruptionError);
  await assert.rejects(engine.advance(view.env), StagedSyncStorageCorruptionError);
  assert.deepEqual([...view.storage.values.entries()], before);
  assert.equal(view.mutations(), baseline);
  assert.equal(view.sub().node_ids, '[]');
});

test('persisted job invariants reject invalid cursors, lengths, hashes and unknown fields without writes', async context => {
  const corruptions: Array<(job: Record<string, any>) => void> = [
    job => { job.pageCursor = 1; },
    job => { job.bodyLength = STAGED_SYNC_LIMITS.chunkCharacters + 1; },
    job => { job.contentHash = 'not-a-hash'; },
    job => { job.version = 3; },
    job => { job.unrecognized = 'SECRET'; },
    job => { job.result = { added: 0, removed: 0, skipped: 0, sourceUrl: 'https://private.invalid/token' }; },
    job => { job.cleanupPending = true; },
  ];
  for (const corrupt of corruptions) {
    const view = fixture(context), engine = view.engine();
    await engine.enqueue(view.sub(), links(1));
    const job = view.storage.values.get('staged-sync:job') as Record<string, any>;
    corrupt(job);
    view.storage.values.set('staged-sync:job', job);
    const before = structuredClone([...view.storage.values.entries()]);
    const baseline = view.mutations();
    await assert.rejects(engine.status(), StagedSyncStorageCorruptionError);
    await assert.rejects(engine.enqueue(view.sub(), links(2)), StagedSyncStorageCorruptionError);
    assert.deepEqual([...view.storage.values.entries()], before);
    assert.equal(view.mutations(), baseline);
  }
});

test('a persisted null job value is corruption rather than an empty queue', async context => {
  const view = fixture(context), engine = view.engine();
  view.storage.values.set('staged-sync:job', null);
  const before = structuredClone([...view.storage.values.entries()]);
  const baseline = view.mutations();
  await assert.rejects(engine.status(), StagedSyncStorageCorruptionError);
  await assert.rejects(engine.enqueue(view.sub(), links(1)), StagedSyncStorageCorruptionError);
  await assert.rejects(engine.cancel(), StagedSyncStorageCorruptionError);
  await assert.rejects(engine.advance(view.env), StagedSyncStorageCorruptionError);
  assert.deepEqual([...view.storage.values.entries()], before);
  assert.equal(view.mutations(), baseline);
});

test('modified staged body is rejected before parsing and preserves every checkpoint', async context => {
  const view = fixture(context), engine = view.engine(), body = links(2);
  await engine.enqueue(view.sub(), body);
  const rawKey = [...view.storage.values.keys()].find(key => key.endsWith(':raw:0'))!;
  view.storage.values.set(rawKey, body.replace('node-0.example.com', 'other.example.com'));
  const before = structuredClone([...view.storage.values.entries()]);
  const baseline = view.mutations();

  await assert.rejects(view.advance(), StagedSyncStorageCorruptionError);
  assert.deepEqual([...view.storage.values.entries()], before);
  assert.equal(view.mutations(), baseline);
  assert.equal(view.sub().node_ids, '[]');
});

test('modified node or fingerprint page is rejected before final D1 publication', async context => {
  for (const field of ['node', 'fingerprint', 'fingerprint-hash', 'missing-fingerprints', 'missing-page', 'oversized-page'] as const) {
    const view = fixture(context), body = links(1);
    await view.engine().enqueue(view.sub(), body);
    await view.advance(); await view.advance();
    const key = [...view.storage.values.keys()].find(item => item.endsWith(':page:0'))!;
    const page = view.storage.values.get(key) as any;
    if (field === 'node') { page.nodes[0].detail.port = 444; view.storage.values.set(key, page); }
    else if (field === 'fingerprint') { page.fingerprints[0] = 'f'.repeat(64); view.storage.values.set(key, page); }
    else if (field === 'fingerprint-hash') { delete page.fingerprintsHash; view.storage.values.set(key, page); }
    else if (field === 'missing-fingerprints') { delete page.fingerprints; view.storage.values.set(key, page); }
    else if (field === 'oversized-page') { page.nodes[0].detail.extension = 'x'.repeat(STAGED_SYNC_LIMITS.pageBytes); view.storage.values.set(key, page); }
    else view.storage.values.delete(key);
    const before = structuredClone([...view.storage.values.entries()]);
    const baseline = view.mutations();

    await assert.rejects(view.advance(), StagedSyncStorageCorruptionError);
    assert.deepEqual([...view.storage.values.entries()], before);
    assert.equal(view.mutations(), baseline);
    assert.equal(view.sub().node_ids, '[]');
  }
});

test('UTF-8 content spanning a durable chunk boundary keeps its original fingerprint', async context => {
  const view = fixture(context), body = '\n'.repeat(STAGED_SYNC_LIMITS.chunkCharacters - 1) + '#中\n' + links(1);
  await view.engine().enqueue(view.sub(), body);
  await view.advance(); await view.advance();
  assert.equal((await view.engine().status()).job?.phase, 'committing');
  assert.equal((await view.advance()).changed, true);
  assert.equal(view.sub().content_hash, await sha256(body));
  assert.equal(JSON.parse(view.sub().node_ids as string).length, 1);
});

test('legacy v1 staged jobs resume and gain checksummed checkpoints', async context => {
  const view = fixture(context), engine = view.engine(), body = links(1);
  await engine.enqueue(view.sub(), body);
  const job = view.storage.values.get('staged-sync:job') as any;
  job.version = 1;
  delete job.bodyLength;
  delete job.contentHash;
  view.storage.values.set('staged-sync:job', job);
  await view.advance();
  await view.advance();
  const page = [...view.storage.values.entries()].find(([key]) => key.endsWith(':page:0'))![1] as any;
  assert.match(page.nodesHash, /^[a-f0-9]{64}$/);
  assert.match(page.fingerprintsHash, /^[a-f0-9]{64}$/);
  assert.equal((await engine.status()).job?.phase, 'committing');
});

test('legacy page cardinality drift is preserved as corruption instead of being cleaned as a failed sync', async context => {
  const view = fixture(context), body = links(2);
  await view.engine().enqueue(view.sub(), body);
  const job = view.storage.values.get('staged-sync:job') as any;
  job.version = 1;
  delete job.bodyLength;
  delete job.contentHash;
  view.storage.values.set('staged-sync:job', job);
  await view.advance(); await view.advance();
  const key = [...view.storage.values.keys()].find(item => item.endsWith(':page:0'))!;
  const page = view.storage.values.get(key) as any;
  page.nodes.pop(); page.fingerprints.pop();
  delete page.nodesHash; delete page.fingerprintsHash;
  view.storage.values.set(key, page);
  const before = structuredClone([...view.storage.values.entries()]);
  const baseline = view.mutations();

  await assert.rejects(view.advance(), StagedSyncStorageCorruptionError);
  assert.deepEqual([...view.storage.values.entries()], before);
  assert.equal(view.mutations(), baseline);
  assert.equal(view.sub().node_ids, '[]');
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

test('matching staged content does not report success for invalid stored membership', async context => {
  const body = links(1);
  for (const membership of ['null', '[null]', 'malformed', '["node","node"]', '["node-missing"]', JSON.stringify(Array(5001).fill('node'))]) {
    const view = fixture(context), engine = view.engine();
    view.sqlite.prepare('UPDATE subscriptions SET content_hash=?,node_ids=?').run(await sha256(body), membership);
    const before = view.mutations();
    await engine.enqueue(view.sub(), body);
    await view.advance();
    assert.equal((await engine.status()).job?.phase, 'failed');
    assert.deepEqual(view.observed, ['sync_failed']);
    assert.equal(view.mutations(), before);
    assert.equal(view.sub().node_ids, membership);
  }
});

test('unchanged staged jobs retry interrupted cleanup without contradicting completed history', async context => {
  const view = fixture(context), engine = view.engine(), body = links(1);
  view.sqlite.prepare('UPDATE subscriptions SET content_hash=?,last_sync=?,last_attempt=?,traffic=?,traffic_updated=?')
    .run(await sha256(body), '2026-11-17 01:00:00', '2026-11-17 01:00:00', '{"total":1000}', '2026-11-17 01:00:00');
  const baseline = view.mutations();
  await engine.enqueue(view.sub(), body, 'upload=30;download=40;total=1000');
  const remove = view.storage.delete.bind(view.storage);
  view.storage.delete = async () => { throw new Error('SYNTHETIC_CLEANUP_FAILURE'); };
  await assert.rejects(view.advance(), /SYNTHETIC_CLEANUP_FAILURE/);
  assert.equal(view.mutations(), baseline);
  view.storage.delete = remove;
  await view.advance();
  const job = (await engine.status()).job!;
  assert.equal(job.phase, 'complete');
  assert.equal(job.result?.unchanged, true);
  assert.equal(view.sub().last_sync, '2026-11-17 01:00:00');
  assert.equal(view.sub().last_attempt, '2026-11-17 01:00:00');
  assert.deepEqual(JSON.parse(view.sub().traffic as string), { total: 1000 });
  assert.equal(view.sub().traffic_updated, '2026-11-17 01:00:00');
  assert.equal(view.mutations(), baseline, 'unchanged staged sync preserves the zero-D1-write contract');
  const history = await engine.history({ beforeId: null, limit: 10 });
  assert.deepEqual(history.entries.map(entry => entry.phase), [job.phase]);
  assert.deepEqual(view.observed, ['unchanged']);
  assert.deepEqual([...view.storage.values.keys()].sort(), ['staged-sync:history', 'staged-sync:job']);
});

test('staged unchanged detection rechecks the source while holding the data lock', async context => {
  const view = fixture(context), body = links(1);
  view.sqlite.prepare('UPDATE subscriptions SET content_hash=?').run(await sha256(body));
  await view.engine().enqueue(view.sub(), body);
  const database = view.env.DB as any;
  const prepare = database.prepare.bind(database);
  let changedBetweenReads = false;
  database.prepare = (sql: string) => {
    const statement = prepare(sql);
    if (sql === 'SELECT * FROM subscriptions WHERE id=?' && !changedBetweenReads) {
      const first = statement.first.bind(statement);
      statement.first = async () => {
        const row = await first();
        changedBetweenReads = true;
        view.sqlite.prepare('UPDATE subscriptions SET content_hash=?').run('concurrent-change');
        return row;
      };
    }
    return statement;
  };

  const outcome = await view.advance();
  assert.equal(outcome.active, true, 'a stale pre-lock hash hit must not finish the job');
  assert.equal((await view.engine().status()).job?.phase, 'processing');
  assert.equal(view.sub().content_hash, 'concurrent-change');
  assert.deepEqual(view.observed, []);
});

test('UTF-8 bodies are chunked below the DO value limit and oversize node pages never publish', async context => {
  const view = fixture(context), baseline = view.mutations();
  const body = links(1) + '\n' + Array.from({ length: 110 }, () => '#' + '中'.repeat(20_000)).join('\n');
  await view.engine().enqueue(view.sub(), body);
  assert.ok(view.storage.values.size > 128);
  assert.ok(view.storage.maxValueBytes < 128 * 1024);
  await view.engine().cancel();
  assert.deepEqual([...view.storage.values.keys()].sort(), ['staged-sync:history', 'staged-sync:job']);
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

test('staged missing-source and oversized failures enter sync attempt history as fixed failures', async context => {
  const missing = fixture(context);
  await missing.engine().enqueue(missing.sub(), links(1));
  missing.sqlite.prepare('DELETE FROM subscriptions WHERE id=?').run('source');
  await missing.advance();
  assert.deepEqual(missing.observed, ['sync_failed']);
  assert.equal((await missing.engine().status()).job?.error, 'STAGED_SYNC_SOURCE_MISSING');

  const oversized = fixture(context);
  await oversized.engine().enqueue(oversized.sub(), links(1));
  await oversized.advance();
  await oversized.advance();
  oversized.setBudget(0, 1000);
  await oversized.advance();
  assert.deepEqual(oversized.observed, ['sync_failed']);
  assert.equal((await oversized.engine().status()).job?.error, 'STAGED_SYNC_OVERSIZED');
});

test('terminal history is redacted, durable across replacement, and cursor pages remain stable', async context => {
  const view = fixture(context), engine = view.engine();
  await engine.enqueue(view.sub(), links(1), 'upload=10; download=20; total=1000');
  for (let step = 0; step < 3; step++) {
    view.setTime(view.clock() + 1000);
    const progress = await engine.advance(view.env);
    if (!progress.active) break;
  }
  const completed = await engine.status();
  assert.equal(completed.job?.phase, 'complete');

  await engine.enqueue(view.sub(), links(2));
  await engine.cancel();
  await engine.enqueue(view.sub(), links(1) + '\ntrojan://bad@invalid.example:bad#bad');
  view.setTime(view.clock() + 1000);
  await engine.advance(view.env);

  const first = await engine.history({ beforeId: null, limit: 2 });
  assert.deepEqual(first.entries.map(entry => entry.phase), ['failed', 'cancelled']);
  assert.ok(first.nextBeforeId);
  assert.equal(first.partial, false);
  const second = await engine.history({ beforeId: first.nextBeforeId, limit: 2 });
  assert.deepEqual(second.entries.map(entry => entry.phase), ['complete']);
  assert.equal(second.nextBeforeId, null);
  assert.equal(second.entries[0].result?.added, 1);
  assert.doesNotMatch(JSON.stringify([first, second]), /PRIVATE_PASSWORD|PRIVATE_SOURCE|PRIVATE_URL|TOKEN|upload=10|node-0\.example/);

  const restarted = new StagedSync(view.storage, view.clock);
  assert.deepEqual(await restarted.history({ beforeId: null, limit: 32 }), await engine.history({ beforeId: null, limit: 32 }));
});

test('concurrent enqueue calls serialize and preserve a single staged job', async context => {
  const view = fixture(context), engine = view.engine();
  const outcomes = await Promise.allSettled([
    engine.enqueue(view.sub(), links(2)),
    engine.enqueue(view.sub(), links(3)),
  ]);
  assert.equal(outcomes.filter(outcome => outcome.status === 'fulfilled').length, 1);
  assert.equal(outcomes.filter(outcome => outcome.status === 'rejected').length, 1);
  const job = view.storage.values.get('staged-sync:job') as any;
  assert.equal(job.phase, 'parsing');
  const rawParts = [...view.storage.values.keys()].filter(key => key.startsWith(`staged-sync:${job.id}:raw:`));
  assert.equal(rawParts.length, job.rawCount);
  assert.equal([...view.storage.values.keys()].filter(key => key.startsWith('staged-sync:') && key.includes(':raw:') &&
    !key.startsWith(`staged-sync:${job.id}:`)).length, 0);
  await engine.cancel();
  const history = await engine.history({ beforeId: null, limit: 32 });
  assert.equal(history.entries.length, 1);
  assert.equal(history.entries[0].phase, 'cancelled');
});

test('history evicts only the oldest terminal jobs and rejects an evicted cursor', async context => {
  const view = fixture(context), engine = view.engine();
  let firstId = '';
  for (let index = 0; index < STAGED_SYNC_LIMITS.historyEntries + 1; index++) {
    await engine.enqueue(view.sub(), links(1));
    await engine.cancel();
    if (index === 0) firstId = (view.storage.values.get('staged-sync:job') as any).id;
  }
  const history = await engine.history({ beforeId: null, limit: STAGED_SYNC_LIMITS.historyEntries });
  assert.equal(history.entries.length, STAGED_SYNC_LIMITS.historyEntries);
  assert.equal(history.partial, true);
  assert.equal(history.nextBeforeId, null);
  await assert.rejects(() => engine.history({ beforeId: firstId, limit: 1 }), /游标已失效/);
});

test('history filters by source before applying cursors and exports equivalent redacted formats', async context => {
  const view = fixture(context), engine = view.engine();
  view.sqlite.prepare('INSERT INTO subscriptions(id,name,url,node_ids,created) VALUES(?,?,?,?,?)')
    .run('source-b', 'PRIVATE_OTHER_SOURCE', 'https://private.invalid/OTHER_TOKEN', '[]', '2026-12-12');
  const sourceB = () => view.sqlite.prepare('SELECT * FROM subscriptions WHERE id=?').get('source-b')!;
  await engine.enqueue(view.sub(), links(1)); await engine.cancel();
  await engine.enqueue(sourceB(), links(2)); await engine.cancel();
  await engine.enqueue(view.sub(), links(3)); await engine.cancel();

  const all = await engine.history({ beforeId: null, limit: 32 });
  assert.deepEqual(all.entries.map(entry => entry.sourceId), ['source', 'source-b', 'source']);
  const filtered = await engine.history({ beforeId: null, sourceId: 'source-b', limit: 32 });
  assert.deepEqual(filtered.entries.map(entry => entry.sourceId), ['source-b']);
  await assert.rejects(() => engine.history({ beforeId: all.entries[0].id, sourceId: 'source-b', limit: 32 }), /游标已失效/);

  const json = await engine.historyExport({ beforeId: null, sourceId: 'source-b', limit: 32, format: 'json' });
  const ndjson = await engine.historyExport({ beforeId: null, sourceId: 'source-b', limit: 32, format: 'ndjson' });
  const csv = await engine.historyExport({ beforeId: null, sourceId: 'source-b', limit: 32, format: 'csv' });
  const jsonReport = JSON.parse(json.text);
  assert.equal(jsonReport.entries.length, 1);
  assert.equal(jsonReport.filters.sourceId, 'source-b');
  assert.equal(JSON.parse(ndjson.text.split('\n')[0]).type, 'summary');
  assert.equal(ndjson.text.split('\n').filter(Boolean).length, 2);
  assert.match(csv.text, /"recordType","version","scope"/);
  assert.match(csv.text, /source-b/);
  assert.doesNotMatch([json.text, ndjson.text, csv.text].join('\n'), /OTHER_TOKEN|private\.invalid|private-password/);
  assert.equal(json.contentType, 'application/json');
  assert.equal(ndjson.contentType, 'application/x-ndjson');
  assert.equal(csv.contentType, 'text/csv');
  assert.equal(json.filename, 'staged-sync-history.json');
  assert.equal(ndjson.filename, 'staged-sync-history.ndjson');
  assert.equal(csv.filename, 'staged-sync-history.csv');
  assert.equal(json.partial, false);
  assert.equal(json.total, 1);
  assert.ok(new TextEncoder().encode(json.text).byteLength <= STAGED_SYNC_LIMITS.historyOutputBytes);
});

test('staged history parsers reject malformed filters and preserve legacy query shape', () => {
  assert.deepEqual(parseStagedSyncHistoryQuery(new URLSearchParams('limit=2')), { beforeId: null, sourceId: null, limit: 2 });
  assert.deepEqual(parseStagedSyncHistoryQuery(new URLSearchParams('sourceId=source&limit=2')), { beforeId: null, sourceId: 'source', limit: 2 });
  assert.deepEqual(parseStagedSyncHistoryExportQuery(new URLSearchParams('format=csv&sourceId=source')), {
    beforeId: null, sourceId: 'source', limit: 20, format: 'csv' });
  for (const query of ['sourceId=', 'sourceId=bad%2Fid', 'sourceId=source&sourceId=other', 'format=xml', 'format=csv&format=json', 'limit=33']) {
    assert.throws(() => parseStagedSyncHistoryExportQuery(new URLSearchParams(query)), /参数无效/);
  }
});

test('damaged history fails closed and prevents a new staged job from replacing existing state', async context => {
  const view = fixture(context), engine = view.engine();
  await engine.enqueue(view.sub(), links(1));
  const job = view.storage.values.get('staged-sync:job');
  view.storage.values.set('staged-sync:history', { version: 1, truncated: false, entries: [{ id: 'private' }] });
  const before = structuredClone([...view.storage.values.entries()]);
  await assert.rejects(() => engine.history({ beforeId: null, limit: 20 }), StagedSyncStorageCorruptionError);
  await assert.rejects(() => engine.enqueue(view.sub(), links(2)), StagedSyncStorageCorruptionError);
  assert.deepEqual([...view.storage.values.entries()], before);
  assert.deepEqual(view.storage.values.get('staged-sync:job'), job);
});
