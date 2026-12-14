import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { ResumableSubscriptionSync, type ResumableSyncStorage } from '../src/resumable-subscription-sync';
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
  const env = { DB: { prepare, async batch(statements: Array<{ execute(): any }>) { return statements.map(statement => statement.execute()); } },
    REMOTE_HTTP_ENABLED: 'true', REMOTE_HTTP_TRANSPORT: 'gateway', EGRESS: { async fetch(_input: RequestInfo | URL, init?: RequestInit) {
      const request = new Request(_input, init), range = request.headers.get('Range')!, match = /^bytes=(\d+)-(\d+)$/.exec(range)!;
      const start = Number(match[1]), end = Math.min(Number(match[2]), encoded.length - 1);
      ranges.push(range);
      return new Response(encoded.slice(start, end + 1), { status: 206, headers: {
        'Content-Range': `bytes ${start}-${end}/${encoded.length}`, ETag: '"v1"', 'subscription-userinfo': 'upload=10; download=20; total=1000',
      } });
    } } } as unknown as Env;
  return { sqlite, storage: new Storage(), env, ranges, mutations: () => mutations,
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

  const committed = await new ResumableSubscriptionSync(view.storage).advance(view.env, sub);
  assert.equal(committed.added, 1800);
  assert.equal(view.source().content_hash, await sha256(body));
  assert.deepEqual(JSON.parse(view.source().traffic), { upload: 10, download: 20, total: 1000 });
  assert.equal(view.sqlite.prepare('SELECT COUNT(*) AS count FROM nodes').get()!.count, 1800);
  assert.deepEqual([...view.storage.values.keys()], []);
  assert.ok(view.ranges[1].startsWith('bytes=98304-'));
});
