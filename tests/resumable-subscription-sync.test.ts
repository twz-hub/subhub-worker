import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { RESUMABLE_SYNC_LIMITS, ResumableSubscriptionSync, type ResumableSyncStorage } from '../src/resumable-subscription-sync';
import { MAX_BODY } from '../src/fetch';
import type { Env } from '../src/types';
import { sha256 } from '../src/util';

class Storage implements ResumableSyncStorage {
  values = new Map<string, unknown>();
  async get<Value>(key: string): Promise<Value | undefined> { return structuredClone(this.values.get(key)) as Value | undefined; }
  async put(values: Record<string, unknown>) { for (const [key, value] of Object.entries(values)) this.values.set(key, structuredClone(value)); }
  async delete(keys: string[]) { for (const key of keys) this.values.delete(key); }
}

function fixture(context: { after(work: () => void): void }, body: string) {
  const sqlite = new DatabaseSync(':memory:');
  context.after(() => sqlite.close());
  for (const migration of ['0001_initial', '0002_free_indexes', '0003_subscription_access', '0004_subscription_content_hash']) {
    sqlite.exec(readFileSync(new URL('../migrations/' + migration + '.sql', import.meta.url), 'utf8'));
  }
  sqlite.prepare('INSERT INTO subscriptions(id,name,url,node_ids,created) VALUES(?,?,?,?,?)')
    .run('source', 'Source', 'https://8.8.8.8/feed', '[]', '2026-12-12');
  let mutations = 0;
  const prepare = (sql: string) => {
    let values: any[] = [];
    const execute = () => {
      const statement = sqlite.prepare(sql), write = /^(\s*)(INSERT|UPDATE|DELETE|REPLACE)/i.test(sql);
      const result = write ? statement.run(...values) : statement.all(...values);
      if (write) mutations += Number((result as any).changes || 0);
      return { results: Array.isArray(result) ? result : [], success: true,
        meta: { changes: write ? Number((result as any).changes || 0) : 0, rows_read: write ? 0 : (result as any[]).length, rows_written: write ? Number((result as any).changes || 0) : 0 } };
    };
    const statement = { bind(...args: any[]) { values = args; return statement; }, all: async () => execute(), run: async () => execute(),
      first: async () => execute().results[0] ?? null, execute };
    return statement;
  };
  const encoded = new TextEncoder().encode(body), ranges: string[] = [];
  let respond = (start: number, end: number) => new Response(encoded.slice(start, end + 1), { status: 206, headers: {
    'Content-Range': `bytes ${start}-${end}/${encoded.length}`, ETag: '"v1"',
    'subscription-userinfo': 'upload=10; download=20; total=1000',
  } });
  const env = { DB: { prepare, async batch(statements: Array<{ execute(): any }>) { return statements.map(statement => statement.execute()); } },
    REMOTE_HTTP_ENABLED: 'true', REMOTE_HTTP_TRANSPORT: 'gateway', EGRESS: { async fetch(_input: RequestInfo | URL, init?: RequestInit) {
      const request = new Request(_input, init), range = request.headers.get('Range');
      const match = range && /^bytes=(\d+)-(\d+)$/.exec(range);
      const start = match ? Number(match[1]) : 0, end = match ? Math.min(Number(match[2]), encoded.length - 1) : encoded.length - 1;
      ranges.push(range || 'full');
      return respond(start, end);
    } } } as unknown as Env;
  return { sqlite, storage: new Storage(), env, ranges,
    setResponder(value: (start: number, end: number) => Response | Promise<Response>) { respond = value; }, mutations: () => mutations,
    source: () => sqlite.prepare('SELECT * FROM subscriptions WHERE id=?').get('source') as Record<string, any> };
}

const body = '# ' + '中'.repeat(100) + '\n' + Array.from({ length: 1800 }, (_, index) =>
  `trojan://secret-${index}@node-${index}.example.com:443#%E8%8A%82%E7%82%B9${index}`).join('\n');

test('remote body ranges persist across engine restart and atomically commit only after full validation', async context => {
  const view = fixture(context, body), before = view.mutations(), sub = view.source();
  const first = new ResumableSubscriptionSync(view.storage, () => Date.parse('2026-12-12T12:00:00Z'));
  await first.advance(view.env, sub);
  assert.equal(view.ranges.length, 1);
  assert.equal(view.mutations(), before);
  assert.equal(view.source().content_hash, null);
  const persisted = [...view.storage.values.keys()].filter(key => key.startsWith('remote-sync:part:'));
  assert.equal(persisted.length, 1);

  const afterRestart = new ResumableSubscriptionSync(view.storage, () => Date.parse('2026-12-12T12:01:00Z'));
  await afterRestart.advance(view.env, sub);
  assert.equal(view.mutations(), before);
  assert.equal(view.source().content_hash, null);
  assert.equal(view.ranges.length, 2);
  assert.equal((view.storage.values.get('remote-sync:job') as any).phase, 'committing');

  view.storage.values.set('remote-sync:circuit:source', { version: 99, failures: 3, openUntil: 0, probeUntil: 0 });
  const committed = await new ResumableSubscriptionSync(view.storage, () => Date.parse('2026-12-12T12:02:00Z')).advance(view.env, sub);
  assert.equal(committed.added, 1800);
  assert.equal(view.source().content_hash, await sha256(body));
  assert.deepEqual(JSON.parse(view.source().traffic), { upload: 10, download: 20, total: 1000 });
  assert.equal(view.sqlite.prepare('SELECT COUNT(*) AS count FROM nodes').get()!.count, 1800);
  assert.deepEqual([...view.storage.values.keys()], ['remote-sync:circuit:source']);
  assert.equal(view.ranges.length, 2, 'a committing job finishes without making another upstream request');
  assert.ok(view.ranges[1].startsWith('bytes=98304-'));
});

test('discarding a deleted source clears only its resumable job and chunks', async context => {
  const view = fixture(context, body);
  const sync = new ResumableSubscriptionSync(view.storage, () => Date.parse('2026-12-12T12:00:00Z'));
  await sync.advance(view.env, view.source());
  assert.ok(view.storage.values.has('remote-sync:job'));
  assert.equal(await sync.discardSource('other-source'), false);
  assert.equal(await sync.discardSource('source'), true);
  assert.equal([...view.storage.values.keys()].some(key => key === 'remote-sync:job' || key.startsWith('remote-sync:part:')), false);
});

test('servers that ignore Range fall back to a bounded full response before one atomic commit', async context => {
  const view = fixture(context, body), baseline = view.mutations(), full = new TextEncoder().encode(body);
  view.setResponder(() => new Response(full, { status: 200, headers: { 'Content-Length': String(full.byteLength), ETag: '"v1"' } }));
  const engine = new ResumableSubscriptionSync(view.storage);
  const fetched = await engine.advance(view.env, view.source());
  assert.deepEqual(fetched, { added: 0, removed: 0, skipped: 0 });
  assert.equal(view.source().content_hash, null);
  assert.equal(view.mutations(), baseline);
  assert.equal((view.storage.values.get('remote-sync:job') as any).phase, 'committing');
  assert.equal((await engine.advance(view.env, view.source())).added, 1800);
  assert.equal(view.source().content_hash, await sha256(body));
});

test('If-Range validator changes restart from the complete latest representation', async context => {
  const view = fixture(context, body), latest = 'trojan://new-secret@fresh.example.com:443#fresh';
  const oldBytes = new TextEncoder().encode(body), latestBytes = new TextEncoder().encode(latest);
  view.setResponder((start, end) => view.ranges.length === 1
    ? new Response(oldBytes.slice(start, end + 1), { status: 206,
      headers: { 'Content-Range': `bytes ${start}-${end}/${oldBytes.length}`, ETag: '"v1"' } })
    : new Response(latestBytes, { status: 200, headers: { 'Content-Length': String(latestBytes.length), ETag: '"v2"' } }));
  const engine = new ResumableSubscriptionSync(view.storage);
  await engine.advance(view.env, view.source());
  assert.equal(view.source().content_hash, null);
  await engine.advance(view.env, view.source());
  assert.equal((view.storage.values.get('remote-sync:job') as any).phase, 'committing');
  assert.equal((await engine.advance(view.env, view.source())).added, 1);
  assert.equal(view.source().content_hash, await sha256(latest));
  assert.equal(view.sqlite.prepare('SELECT COUNT(*) AS count FROM nodes').get()!.count, 1);
});

test('servers that ignore If-Range and change ETag cannot append mixed representations', async context => {
  const view = fixture(context, body), encoded = new TextEncoder().encode(body);
  view.setResponder((start, end) => new Response(encoded.slice(start, end + 1), { status: 206,
    headers: { 'Content-Range': `bytes ${start}-${end}/${encoded.length}`,
      ETag: view.ranges.length === 1 ? '"v1"' : '"v2"' } }));
  await new ResumableSubscriptionSync(view.storage).advance(view.env, view.source());
  const baseline = view.mutations();
  await assert.rejects(() => new ResumableSubscriptionSync(view.storage).advance(view.env, view.source()), /分片响应不一致/);
  assert.equal(view.source().content_hash, null);
  assert.equal(view.source().node_ids, '[]');
  assert.equal(view.mutations(), baseline);
  assert.equal(view.storage.values.has('remote-sync:job'), false);
});

test('a changed Content-Range total cannot append a continuation under a reused validator', async context => {
  const chunkBytes = 96 * 1024;
  const view = fixture(context, 'x'.repeat(chunkBytes * 3 + 100));
  const firstBytes = new Uint8Array(chunkBytes * 3 + 100).fill(0x61);
  const changedBytes = new Uint8Array(chunkBytes * 2 + 200).fill(0x62);
  const baseline = view.mutations(), priorSource = view.source();
  view.setResponder((start, end) => {
    const bytes = view.ranges.length === 1 ? firstBytes : changedBytes;
    const total = bytes.byteLength;
    const rangeEnd = Math.min(end, total - 1);
    return new Response(bytes.slice(start, rangeEnd + 1), { status: 206, headers: {
      'Content-Range': `bytes ${start}-${rangeEnd}/${total}`, ETag: '"reused-validator"',
    } });
  });

  const engine = new ResumableSubscriptionSync(view.storage);
  await engine.advance(view.env, priorSource);
  const checkpoint = structuredClone(view.storage.values.get('remote-sync:job'));
  assert.equal((checkpoint as any).total, firstBytes.byteLength);
  assert.equal((checkpoint as any).offset, chunkBytes);

  await assert.rejects(() => engine.advance(view.env, priorSource), /分片响应不一致/);
  assert.equal(view.ranges.length, 2);
  assert.equal(view.mutations(), baseline);
  assert.equal(view.source().content_hash, priorSource.content_hash);
  assert.equal(view.source().node_ids, priorSource.node_ids);
  assert.equal((view.storage.values.get('remote-sync:circuit:source') as any).failures, 1);
  assert.equal(view.storage.values.has('remote-sync:job'), false);
  assert.equal([...view.storage.values.keys()].some(key => key.startsWith('remote-sync:part:')), false);
});

test('same source id with a changed subscription URL restarts at byte zero without persisting the URL', async context => {
  const view = fixture(context, body), engine = new ResumableSubscriptionSync(view.storage);
  const source = view.source();
  await engine.advance(view.env, source);
  const oldHash = (view.storage.values.get('remote-sync:job') as any).urlHash;
  source.url = 'https://8.8.4.4/changed-feed';
  await engine.advance(view.env, source);
  const job = view.storage.values.get('remote-sync:job') as any;
  assert.ok(view.ranges[1].startsWith('bytes=0-'));
  assert.notEqual(job.urlHash, oldHash);
  assert.equal(job.offset, 98_304);
  assert.doesNotMatch(JSON.stringify([...view.storage.values]), /changed-feed|8\.8\.4\.4/);
});

test('corrupt checkpoints beyond the body limit restart without requesting an out-of-range offset', async context => {
  const view = fixture(context, body), now = Date.parse('2026-12-12T12:00:00Z');
  view.storage.values.set('remote-sync:job', { version: 1, sourceId: 'source', createdAt: now,
    expiresAt: now + RESUMABLE_SYNC_LIMITS.lifetimeMs, urlHash: await sha256(view.source().url), offset: 8 * 1024 * 1024 + 1,
    parts: 0, userinfo: null, phase: 'fetching' });

  await new ResumableSubscriptionSync(view.storage, () => now).advance(view.env, view.source());
  assert.ok(view.ranges[0].startsWith('bytes=0-'));
});

test('checkpoints with an offset but no persisted parts restart before fetching a later range', async context => {
  const view = fixture(context, body), now = Date.parse('2026-12-12T12:00:00Z'), source = view.source();
  view.storage.values.set('remote-sync:job', { version: 1, sourceId: 'source', createdAt: now,
    expiresAt: now + RESUMABLE_SYNC_LIMITS.lifetimeMs, urlHash: await sha256(source.url),
    baselineHash: await sha256(JSON.stringify([source.content_hash, source.node_ids])), offset: RESUMABLE_SYNC_LIMITS.chunkBytes,
    total: new TextEncoder().encode(body).byteLength, parts: 0, userinfo: null, phase: 'fetching' });

  await new ResumableSubscriptionSync(view.storage, () => now).advance(view.env, source);
  assert.ok(view.ranges[0].startsWith('bytes=0-'));
});

test('a checkpoint at the body limit restarts and records fetch failures for source governance', async context => {
  const view = fixture(context, body), now = Date.parse('2026-12-12T12:00:00Z');
  view.storage.values.set('remote-sync:job', { version: 1, sourceId: 'source', createdAt: now,
    expiresAt: now + RESUMABLE_SYNC_LIMITS.lifetimeMs, urlHash: await sha256(view.source().url), offset: MAX_BODY,
    parts: 0, userinfo: null, phase: 'fetching' });
  const outcomes: string[] = [];
  (view.env as any).CLOUD = { recordSourceSync: (_id: string, outcome: string) => outcomes.push(outcome) };
  view.setResponder(() => { throw new Error('synthetic fetch failure'); });
  await assert.rejects(new ResumableSubscriptionSync(view.storage, () => now).advance(view.env, view.source()), /无法连接远程服务/);
  assert.deepEqual(outcomes, ['fetch_failed']);
  assert.ok(view.ranges[0].startsWith('bytes=0-'));
});

test('discarding a source deletes the checkpoint and all chunks in one storage operation', async context => {
  const view = fixture(context, body);
  const sync = new ResumableSubscriptionSync(view.storage, () => Date.parse('2026-12-12T12:00:00Z'));
  await sync.advance(view.env, view.source());
  const deletes: string[][] = [];
  const originalDelete = view.storage.delete.bind(view.storage);
  view.storage.delete = async keys => { deletes.push([...keys]); return originalDelete(keys); };
  assert.equal(await sync.discardSource('source'), true);
  assert.equal(deletes.length, 1);
  assert.ok(deletes[0].includes('remote-sync:job'));
  assert.ok(deletes[0].includes('remote-sync:part:0'));
});

test('a continuation that drops its established ETag is discarded instead of mixed', async context => {
  const view = fixture(context, body), encoded = new TextEncoder().encode(body);
  view.setResponder((start, end) => new Response(encoded.slice(start, end + 1), { status: 206, headers: {
    'Content-Range': `bytes ${start}-${end}/${encoded.length}`,
    ...(view.ranges.length === 1 ? { ETag: '"v1"' } : {}),
  } }));
  const engine = new ResumableSubscriptionSync(view.storage);
  await engine.advance(view.env, view.source());
  const baseline = view.mutations();
  await assert.rejects(() => engine.advance(view.env, view.source()), /分片响应不一致/);
  assert.equal(view.source().content_hash, null);
  assert.equal(view.mutations(), baseline);
  assert.equal(view.storage.values.has('remote-sync:job'), false);
});

test('malformed content length on a partial response fails closed and clears its checkpoint', async context => {
  const view = fixture(context, body), encoded = new TextEncoder().encode(body), baseline = view.mutations();
  view.setResponder((start, end) => new Response(encoded.slice(start, end + 1), { status: 206, headers: {
    'Content-Range': `bytes ${start}-${end}/${encoded.length}`, ETag: '"v1"', 'Content-Length': 'not-a-length',
  } }));
  await assert.rejects(() => new ResumableSubscriptionSync(view.storage).advance(view.env, view.source()), /响应长度不一致/);
  assert.equal(view.source().content_hash, null);
  assert.equal(view.mutations(), baseline);
  assert.equal(view.storage.values.has('remote-sync:job'), false);
});

test('missing validators abandon ranged continuation and explicitly retry the whole representation', async context => {
  const view = fixture(context, body), encoded = new TextEncoder().encode(body);
  view.setResponder((start, end) => view.ranges.at(-1) === 'full'
    ? new Response(encoded, { status: 200, headers: { 'Content-Length': String(encoded.length) } })
    : new Response(encoded.slice(start, end + 1), { status: 206,
      headers: { 'Content-Range': `bytes ${start}-${end}/${encoded.length}` } }));
  const engine = new ResumableSubscriptionSync(view.storage), baseline = view.mutations();
  await engine.advance(view.env, view.source());
  await engine.advance(view.env, view.source());
  assert.equal((view.storage.values.get('remote-sync:job') as any).fullFetch, true);
  assert.equal(view.mutations(), baseline);
  await engine.advance(view.env, view.source());
  assert.equal(view.ranges.at(-1), 'full');
  assert.equal((view.storage.values.get('remote-sync:job') as any).phase, 'committing');
  assert.equal((await engine.advance(view.env, view.source())).added, 1800);
  assert.equal(view.source().content_hash, await sha256(body));
});

test('a late or weak ETag cannot establish byte identity for parts already fetched', async context => {
  for (const firstTag of [null, 'W/"v1"']) {
    const view = fixture(context, body), encoded = new TextEncoder().encode(body);
    const engine = new ResumableSubscriptionSync(view.storage);
    view.setResponder((start, end) => {
      const etag = firstTag ?? (start > 0 ? '"v2"' : null);
      return new Response(encoded.slice(start, end + 1), { status: 206, headers: {
        'Content-Range': `bytes ${start}-${end}/${encoded.length}`, ...(etag && { ETag: etag }),
      } });
    });
    await engine.advance(view.env, view.source());
    await engine.advance(view.env, view.source());
    const job = view.storage.values.get('remote-sync:job') as any;
    assert.equal(job.fullFetch, true);
    assert.equal(job.offset, 0);
    assert.equal(view.storage.values.has('remote-sync:part:0'), false);
    assert.equal(view.source().content_hash, null);
  }
});

test('a weak ETag still falls back to a valid Last-Modified validator', async context => {
  const view = fixture(context, body), encoded = new TextEncoder().encode(body);
  const modified = 'Wed, 21 Oct 2015 07:28:00 GMT';
  const engine = new ResumableSubscriptionSync(view.storage);
  view.setResponder((start, end) => new Response(encoded.slice(start, end + 1), { status: 206, headers: {
    'Content-Range': `bytes ${start}-${end}/${encoded.length}`, ETag: 'W/"v1"', 'Last-Modified': modified,
  } }));
  await engine.advance(view.env, view.source());
  await engine.advance(view.env, view.source());
  const job = view.storage.values.get('remote-sync:job') as any;
  assert.equal(job.fullFetch, undefined);
  assert.equal(job.lastModified, modified);
  assert.equal(job.phase, 'committing');
  assert.equal((await engine.advance(view.env, view.source())).added, 1800);
  assert.equal(view.source().content_hash, await sha256(body));
});

test('oversized optional traffic metadata cannot put resumable fetches into a restart loop', async context => {
  const single = 'trojan://synthetic@edge.example:443#one';
  for (const status of [200, 206]) {
    const view = fixture(context, single), engine = new ResumableSubscriptionSync(view.storage);
    view.setResponder(() => new Response(single, { status, headers: {
      'subscription-userinfo': 'total=1000;' + 'x'.repeat(4096),
      ...(status === 206 && { 'Content-Range': `bytes 0-${single.length - 1}/${single.length}` }),
    } }));
    await engine.advance(view.env, view.source());
    assert.equal((await engine.advance(view.env, view.source())).added, 1);
    assert.equal(view.ranges.length, 1);
    assert.equal(view.source().traffic, '{}');
  }
});

test('a pending remote commit cannot replace a newer local sync for the same URL', async context => {
  const view = fixture(context, 'trojan://synthetic@old.example:443#old');
  const engine = new ResumableSubscriptionSync(view.storage);
  await engine.advance(view.env, view.source());
  assert.equal((view.storage.values.get('remote-sync:job') as any).phase, 'committing');
  const updated = await sha256('newer-local-content');
  view.sqlite.prepare('UPDATE subscriptions SET content_hash=?').run(updated);
  const before = view.mutations();
  await engine.advance(view.env, view.source());
  assert.equal(view.mutations(), before);
  assert.equal(view.source().content_hash, updated);
  assert.equal(view.ranges.length, 2);
  assert.ok(view.ranges[1].startsWith('bytes=0-'));
});

test('truncated 206 responses discard the checkpoint and never mutate source data', async context => {
  const view = fixture(context, body), baseline = view.mutations(), prior = view.source(), encoded = new TextEncoder().encode(body);
  view.setResponder((start, end) => new Response(encoded.slice(start, end), { status: 206,
    headers: { 'Content-Range': `bytes ${start}-${end}/${encoded.length}`, ETag: '"v1"' } }));
  await assert.rejects(() => new ResumableSubscriptionSync(view.storage).advance(view.env, prior), /分片响应不一致/);
  assert.equal(view.source().content_hash, null);
  assert.equal(view.source().node_ids, '[]');
  assert.equal(view.mutations(), baseline);
  assert.equal(view.storage.values.has('remote-sync:job'), false);
});

test('same-source advances serialize and cannot overwrite each other checkpoint', async context => {
  const view = fixture(context, body), baseline = view.mutations(), engine = new ResumableSubscriptionSync(view.storage);
  const source = view.source();
  await Promise.all([engine.advance(view.env, source), engine.advance(view.env, source)]);
  assert.equal(view.ranges.length, 2);
  assert.ok(view.ranges[0].startsWith('bytes=0-'));
  assert.ok(view.ranges[1].startsWith('bytes=98304-'));
  assert.equal(view.source().content_hash, null);
  assert.equal(view.mutations(), baseline);
  assert.equal((view.storage.values.get('remote-sync:job') as any).phase, 'committing');
  await engine.advance(view.env, source);
  assert.equal(view.source().content_hash, await sha256(body));
  assert.equal(view.sqlite.prepare('SELECT COUNT(*) AS count FROM nodes').get()!.count, 1800);
});

test('three upstream failures open a source circuit and one half-open success closes it', async context => {
  const view = fixture(context, body);
  let nowMs = Date.parse('2026-12-12T12:00:00Z');
  view.setResponder(() => new Response('temporarily unavailable', { status: 503 }));
  const engine = new ResumableSubscriptionSync(view.storage, () => nowMs);
  for (let attempt = 0; attempt < 3; attempt++) {
    await assert.rejects(() => engine.advance(view.env, view.source()), /HTTP 503/);
  }
  const key = 'remote-sync:circuit:source';
  assert.equal((view.storage.values.get(key) as any).failures, 3);
  const requestCount = view.ranges.length;
  await assert.rejects(() => engine.advance(view.env, view.source()), /暂时熔断/);
  assert.equal(view.ranges.length, requestCount);

  nowMs += 5 * 60_000;
  const encoded = new TextEncoder().encode(body);
  view.setResponder(() => new Response(encoded, { status: 200, headers: { 'Content-Length': String(encoded.length), ETag: '"recovered"' } }));
  await engine.advance(view.env, view.source());
  assert.deepEqual(view.storage.values.get(key), { version: 1, failures: 0, openUntil: 0, probeUntil: 0,
    lastProbeAt: nowMs, lastProbeResult: 'success' });
  assert.equal((view.storage.values.get('remote-sync:job') as any).phase, 'committing');
  const committed = await engine.advance(view.env, view.source());
  assert.equal(committed.added, 1800);
});

test('half-open probe lease blocks concurrent probes but expires after worker interruption', async context => {
  const view = fixture(context, body);
  let nowMs = Date.parse('2026-12-12T12:00:00Z');
  const key = 'remote-sync:circuit:source';
  view.storage.values.set(key, { version: 1, failures: 3, openUntil: nowMs, probeUntil: 0 });
  let release: (() => void) | undefined;
  let entered: (() => void) | undefined;
  const responsePending = new Promise<void>(resolve => { entered = resolve; });
  const responseGate = new Promise<void>(resolve => { release = resolve; });
  const encoded = new TextEncoder().encode(body);
  view.setResponder(async () => {
    entered?.();
    await responseGate;
    return new Response(encoded, { status: 200, headers: { 'Content-Length': String(encoded.length) } });
  });
  const engine = new ResumableSubscriptionSync(view.storage, () => nowMs);
  const probe = engine.advance(view.env, view.source());
  await responsePending;
  await assert.rejects(() => new ResumableSubscriptionSync(view.storage, () => nowMs).advance(view.env, view.source()), /恢复探测/);
  release?.();
  await probe;
  assert.equal((view.storage.values.get(key) as any).lastProbeResult, 'success');

  for (const storageKey of [...view.storage.values.keys()]) {
    if (storageKey.startsWith('remote-sync:')) view.storage.values.delete(storageKey);
  }
  view.storage.values.set(key, { version: 1, failures: 3, openUntil: nowMs, probeUntil: nowMs + 30_000 });
  nowMs += 30_001;
  const resumed = new ResumableSubscriptionSync(view.storage, () => nowMs);
  await resumed.advance(view.env, view.source());
  assert.equal((view.storage.values.get(key) as any).lastProbeResult, 'success');
});

test('a failed half-open probe persists its result and reopens the source circuit', async context => {
  const view = fixture(context, body);
  let nowMs = Date.parse('2026-12-12T12:00:00Z');
  const key = 'remote-sync:circuit:source';
  view.storage.values.set(key, { version: 1, failures: 3, openUntil: nowMs, probeUntil: 0 });
  view.setResponder(() => new Response('temporarily unavailable', { status: 503 }));
  const engine = new ResumableSubscriptionSync(view.storage, () => nowMs);
  await assert.rejects(() => engine.advance(view.env, view.source()), /HTTP 503/);
  const result = view.storage.values.get(key) as any;
  assert.equal(result.failures, 3);
  assert.equal(result.openUntil, nowMs + 5 * 60_000);
  assert.equal(result.lastProbeAt, nowMs);
  assert.equal(result.lastProbeResult, 'failure');
});

test('malformed persisted circuit state fails closed before fetching or replacing resumable data', async context => {
  const invalidStates = [
    { version: 2, failures: 0, openUntil: 0, probeUntil: 0 },
    { version: 1, failures: 4, openUntil: 0, probeUntil: 0 },
    { version: 1, failures: 1, openUntil: Date.parse('2026-12-12T12:05:00Z'), probeUntil: 0 },
    { version: 1, failures: 3, openUntil: 0, probeUntil: 0 },
    { version: 1, failures: 0, openUntil: 0, probeUntil: 0, unexpected: 'private' },
    { version: 1, failures: 0, openUntil: 0, probeUntil: 0, lastProbeAt: Date.parse('2026-12-12T12:00:00Z') },
  ];
  for (const invalid of invalidStates) {
    const view = fixture(context, body);
    view.storage.values.set('remote-sync:circuit:source', invalid);
    view.storage.values.set('remote-sync:job', { version: 99, raw: 'must remain untouched' });
    const before = structuredClone([...view.storage.values]);
    const mutations = view.mutations();
    await assert.rejects(() => new ResumableSubscriptionSync(view.storage).advance(view.env, view.source()), /熔断状态损坏/);
    assert.equal(view.ranges.length, 0, 'a corrupt breaker must not reach the upstream');
    assert.equal(view.mutations(), mutations, 'a corrupt breaker must not reach D1');
    assert.deepEqual([...view.storage.values], before, 'the corrupt circuit and interrupted checkpoint remain available for review');
  }
});

test('circuit repair is a preview-bound explicit reset and refuses stale or healthy state', async context => {
  const view = fixture(context, body), engine = new ResumableSubscriptionSync(view.storage);
  const key = 'remote-sync:circuit:source';
  view.storage.values.set(key, { version: 4, failures: 3, openUntil: 0, probeUntil: 0 });
  view.storage.values.set('remote-sync:circuit:other', { version: 4, failures: 3, openUntil: 0, probeUntil: 0 });
  const preview = await engine.circuitRepairPreview('source');
  assert.equal(preview.state, 'corrupt');
  assert.equal(preview.canRepair, true);
  assert.match(preview.expectedStateSha256!, /^[a-f0-9]{64}$/);
  const before = structuredClone(view.storage.values.get(key));
  const otherBefore = structuredClone(view.storage.values.get('remote-sync:circuit:other'));
  await assert.rejects(() => engine.repairCircuit('other', preview.expectedStateSha256!), /预览已过期/);
  assert.deepEqual(view.storage.values.get('remote-sync:circuit:other'), otherBefore);
  await assert.rejects(() => engine.repairCircuit('source', '0'.repeat(64)), /预览已过期/);
  assert.deepEqual(view.storage.values.get(key), before);
  assert.deepEqual(await engine.repairCircuit('source', preview.expectedStateSha256!),
    { repaired: true, sourceId: 'source', state: 'closed' });
  assert.deepEqual(view.storage.values.get(key), { version: 1, failures: 0, openUntil: 0, probeUntil: 0 });
  await assert.rejects(() => engine.repairCircuit('source', preview.expectedStateSha256!), /已恢复或变化/);
  const healthyBefore = structuredClone(view.storage.values.get(key));
  await assert.rejects(() => engine.repairCircuit('source', '0'.repeat(64)), /已恢复或变化/);
  assert.deepEqual(view.storage.values.get(key), healthyBefore);
  assert.equal((await engine.circuitRepairPreview('source')).state, 'closed');
  assert.equal(view.ranges.length, 0);
});

test('stored chunk corruption is detected before any D1 mutation and clears the checkpoint', async context => {
  const view = fixture(context, body), before = view.mutations();
  const engine = new ResumableSubscriptionSync(view.storage);
  await engine.advance(view.env, view.source());
  const firstPart = view.storage.values.get('remote-sync:part:0') as Uint8Array;
  firstPart[0] ^= 0xff;
  view.storage.values.set('remote-sync:part:0', firstPart);
  await assert.rejects(() => engine.advance(view.env, view.source()), /分片状态损坏/);
  assert.equal(view.mutations(), before);
  assert.equal(view.source().node_ids, '[]');
  assert.equal(view.storage.values.has('remote-sync:job'), false);
});

test('invalid UTF-8 full response rolls back the checkpoint and preserves source inventory', async context => {
  const view = fixture(context, body), before = view.mutations();
  view.setResponder(() => new Response(new Uint8Array([0xff]), { status: 200, headers: { 'Content-Length': '1' } }));
  const engine = new ResumableSubscriptionSync(view.storage);
  await engine.advance(view.env, view.source());
  await assert.rejects(() => engine.advance(view.env, view.source()), /正文编码无效/);
  assert.equal(view.mutations(), before);
  assert.equal(view.source().node_ids, '[]');
  assert.equal(view.storage.values.has('remote-sync:job'), false);
});
