import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { FINGERPRINT_VERSION } from '../src/parser.ts';
import { SubscriptionDownloads } from '../src/subscription-downloads.ts';
import type { Env } from '../src/types.ts';

register('data:text/javascript,' + encodeURIComponent(`
  export function resolve(specifier, context, nextResolve) {
    if (specifier === 'cloudflare:sockets') return { url: 'data:text/javascript,export function connect(){throw new Error("NETWORK_DISABLED")}', shortCircuit: true };
    return nextResolve(specifier, context);
  }
`), import.meta.url);
const { applicationFetch } = await import('../src/application.ts');

test('bounded isolated application load preserves auth on warm conditional subscriptions with sparse writes', async context => {
  const database = new DatabaseSync(':memory:');
  context.after(() => database.close());
  for (const migration of ['0001_initial', '0002_free_indexes', '0003_subscription_access']) {
    database.exec(readFileSync(new URL(`../migrations/${migration}.sql`, import.meta.url), 'utf8'));
  }
  database.prepare("INSERT INTO settings(key,value) VALUES('fingerprint_version',?)").run(String(FINGERPRINT_VERSION));
  const token = 'sk-' + 'a'.repeat(20);
  database.prepare("INSERT INTO tokens(id,token,created) VALUES('load-token',?,'2026-12-12')").run(token);
  for (let index = 0; index < 25; index++) {
    const detail = { type: 'ss', server: `node-${index}.example.invalid`, port: 443, cipher: 'aes-128-gcm', password: 'synthetic' };
    database.prepare('INSERT INTO nodes(id,name,detail,type,server,port,fingerprint,created) VALUES(?,?,?,?,?,?,?,?)')
      .run('node-' + index, 'Synthetic ' + index, JSON.stringify(detail), detail.type, detail.server, 443, 'fp-' + index, '2026-12-12');
  }
  const changes = () => Number(database.prepare('SELECT total_changes() AS n').get()!.n);
  const baseline = changes();
  const measured = { requests: 0, ok: 0, notModified: 0, denied: 0, sqlQueries: 0, returnedRows: 0, sqliteRowChanges: 0, responseBytes: 0, exportLoads: 0 };
  const cache = new Map<string, unknown>();
  let clock = Date.UTC(2026, 11, 12);
  const downloads = new SubscriptionDownloads(async (id, count, at) => {
    measured.sqlQueries++;
    database.prepare('UPDATE tokens SET hits=hits+?,last_hit=? WHERE id=?').run(count, at, id);
  }, () => true, undefined, () => clock);
  const env = { REMOTE_HTTP_ENABLED: 'false', DB: { prepare(sql: string) {
    const statement = database.prepare(sql);
    let values: any[] = [];
    const execute = () => {
      measured.sqlQueries++;
      const results = statement.all(...values);
      measured.returnedRows += results.length;
      return results;
    };
    const prepared = { bind(...bound: any[]) { values = bound; return prepared; }, async first() { return execute()[0] ?? null; }, async all() { return { results: execute() }; } };
    return prepared;
  } }, CLOUD: {
    async memo(key: string, ttl: number, load: () => Promise<unknown>) {
      if (!cache.has(key)) { if (key.startsWith('export-')) measured.exportLoads++; cache.set(key, await load()); }
      return cache.get(key);
    },
    subscriptionDownload: (id: string, statistics = true, global = true) => downloads.admit(id, statistics, global),
    recordSubscriptionDownload: (id: string) => downloads.recordDownload(id),
    recordDistributionOutcome: (outcome: 'served' | 'denied' | 'failed', format?: 'clash' | 'singbox' | 'links' | 'base64', transfer?: { bytes: number; notModified: boolean }) => downloads.recordOutcome(outcome, format, transfer),
  } } as unknown as Env;
  context.mock.method(globalThis, 'fetch', async () => { throw new Error('NETWORK_DISABLED'); });
  const validators = new Map<string, string>();
  for (let index = 0; index < 110; index++) {
    clock += 1000;
    const format = ['clash', 'singbox', 'links', 'base64'][index % 4];
    const denied = index >= 100;
    const request = new Request(`https://load.example.invalid/sub/${denied ? 'sk-' + 'b'.repeat(20) : token}?target=${format}`, {
      headers: validators.has(format) ? { 'If-None-Match': validators.get(format)! } : {},
    });
    const response = await applicationFetch(request, env);
    measured.requests++;
    if (response.status === 200) { measured.ok++; validators.set(format, response.headers.get('ETag')!); }
    else if (response.status === 304) { measured.notModified++; assert.equal(response.body, null); }
    else { assert.equal(response.status, 403); measured.denied++; }
    measured.responseBytes += Buffer.byteLength(await response.text());
  }
  measured.sqliteRowChanges = changes() - baseline;
  assert.equal(measured.requests, 110);
  assert.equal(measured.ok, 4);
  assert.equal(measured.notModified, 96);
  assert.equal(measured.denied, 10);
  assert.equal(measured.exportLoads, 4);
  assert.equal(measured.sqliteRowChanges, 1);
  assert.equal(downloads.view().notModified, 96);
  assert.ok(measured.sqlQueries >= 110);
  assert.ok(measured.responseBytes > 0);
  if (process.env.SUBHUB_LOAD_REPORT === '1') console.log('LOAD_BUDGET_REPORT ' + JSON.stringify(measured));
});
