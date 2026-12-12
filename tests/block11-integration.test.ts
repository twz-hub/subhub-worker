import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import type { Env } from '../src/types';
import { FINGERPRINT_VERSION } from '../src/parser';

register('data:text/javascript,' + encodeURIComponent(`
  export function resolve(specifier, context, nextResolve) {
    if (specifier === 'cloudflare:workers') return {url:'data:text/javascript,export class DurableObject{constructor(ctx,env){this.ctx=ctx;this.env=env}}',shortCircuit:true};
    if (specifier === 'cloudflare:sockets') return {url:'data:text/javascript,export function connect(){throw new Error("UNEXPECTED_EGRESS")}',shortCircuit:true};
    return nextResolve(specifier, context);
  }
`), import.meta.url);
const { SubHubCoordinator } = await import('../src/coordinator');
const origin = 'https://phase11.example.invalid';
const secret = 'synthetic-phase11-session-secret-at-least-32-characters';

function fixture(context: TestContext) {
  const sqlite = new DatabaseSync(':memory:');
  context.after(() => sqlite.close());
  for (const migration of ['0001_initial', '0002_free_indexes', '0003_subscription_access', '0004_subscription_content_hash', '0005_backup_integrity']) {
    sqlite.exec(readFileSync(new URL(`../migrations/${migration}.sql`, import.meta.url), 'utf8'));
  }
  for (const [account, role] of [['admin', 'admin'], ['reader', 'user']]) sqlite.prepare(
    'INSERT INTO users(id,username,password_sha,role,created,session_version) VALUES(?,?,?,?,?,?)')
    .run(account, account, 'PRIVATE_PASSWORD_SHA', role, '', 'v1');
  sqlite.prepare('INSERT INTO settings(key,value) VALUES(?,?)').run('fingerprint_version', JSON.stringify(FINGERPRINT_VERSION));
  sqlite.prepare('INSERT INTO subscriptions(id,name,url,created,node_ids) VALUES(?,?,?,?,?)')
    .run('source-a', 'PRIVATE_SOURCE_NAME', 'https://provider.private/PRIVATE_TOKEN', '', '[]');
  for (const [nodeId, pinned, lastCheck] of [['never-pin', 1, null], ['never', 0, null], ['checked', 1, '2026-12-01T00:00:00Z']] as const) {
    sqlite.prepare('INSERT INTO nodes(id,name,detail,type,server,port,fingerprint,country,created,last_check,pinned) VALUES(?,?,?,?,?,?,?,?,?,?,?)')
      .run(nodeId, 'PRIVATE_NAME', JSON.stringify({ type: 'trojan', server: 'pool.private', port: 443, password: 'PRIVATE_PASSWORD' }),
        'trojan', 'pool.private', 443, nodeId.padEnd(64, 'a'), 'US', '', lastCheck, pinned);
  }
  const changes = () => Number(sqlite.prepare('SELECT total_changes() AS n').get()!.n);
  const queries: string[] = [];
  const db = { prepare(sql: string) {
    let values: any[] = [];
    const execute = () => {
      queries.push(sql);
      const before = changes(), results = sqlite.prepare(sql).all(...values);
      return { results, success: true, meta: { changes: changes() - before, rows_written: changes() - before, rows_read: results.length } };
    };
    const statement = { bind(...args: any[]) { values = args; return statement; }, all: async () => execute(),
      run: async () => execute(), first: async () => execute().results[0] ?? null };
    return statement;
  }, batch: async (statements: Array<{ all(): Promise<unknown> }>) => Promise.all(statements.map(statement => statement.all())) };
  const stored = new Map<string, unknown>();
  let alarm: number | null = null;
  const state = { blockConcurrencyWhile: (work: () => Promise<void>) => work(), storage: {
    get: async (keys: string[] | string) => typeof keys === 'string' ? structuredClone(stored.get(keys)) :
      new Map(keys.filter(key => stored.has(key)).map(key => [key, structuredClone(stored.get(key))])),
    put: async (values: Record<string, unknown>) => { for (const [key, value] of Object.entries(values)) stored.set(key, structuredClone(value)); },
    delete: async (keys: string[]) => { for (const key of keys) stored.delete(key); },
    getAlarm: async () => alarm, setAlarm: async (value: number) => { alarm = value; },
  } } as unknown as DurableObjectState;
  const env = { DB: db, SESSION_SECRET: secret, REMOTE_HTTP_ENABLED: 'false' } as unknown as Env;
  let coordinator = new SubHubCoordinator(state, env);
  return { queries, changes, call(path: string, account?: string) {
    const headers = new Headers();
    if (account) {
      const payload = Buffer.from(JSON.stringify({ id: account, version: 'v1', exp: Date.now() + 60_000 })).toString('base64url');
      headers.set('Cookie', '__Host-subhub_panel=' + payload + '.' + createHmac('sha256', secret).update(payload).digest('hex'));
    }
    return coordinator.fetch(new Request(origin + path, { headers }));
  } };
}

test('source forecast authorizes before source reads and shares the versioned route contract', async context => {
  const view = fixture(context), before = view.changes();
  for (const prefix of ['/api', '/api/v1']) {
    assert.equal((await view.call(prefix + '/subs/forecast')).status, 401);
    assert.equal((await view.call(prefix + '/subs/forecast', 'reader')).status, 403);
  }
  assert.ok(view.queries.every(query => !/FROM subscriptions/i.test(query)));
  assert.equal(view.changes(), before);
  const response = await view.call('/api/v1/subs/forecast', 'admin');
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('X-Subhub-API-Version'), '1');
  const report = await response.json() as any;
  assert.equal(report.summary.sourceCount, 1);
  assert.equal(report.summary.unknown, 1);
  assert.equal(report.methodology.reportOnly, true);
  assert.doesNotMatch(JSON.stringify(report), /PRIVATE|provider\.private|TOKEN|password|url/i);
  assert.equal(view.changes(), before);
  assert.equal((await view.call('/api/subs/forecast?unexpected=1', 'admin')).status, 400);
});

test('node pool plans are bounded read-only selections with strict queries and no connection fields', async context => {
  const view = fixture(context), before = view.changes();
  for (const prefix of ['/api', '/api/v1']) {
    assert.equal((await view.call(prefix + '/nodes/pool-plan')).status, 401);
    assert.equal((await view.call(prefix + '/nodes/pool-plan', 'reader')).status, 403);
  }
  assert.ok(view.queries.every(query => !/FROM nodes/i.test(query)));
  const response = await view.call('/api/v1/nodes/pool-plan?limit=2', 'admin');
  assert.equal(response.status, 200);
  const plan = await response.json() as any;
  assert.deepEqual(plan.candidates.map((node: any) => node.id), ['never-pin', 'never']);
  assert.equal(plan.metrics.inventorySize, 3);
  assert.equal(plan.metrics.retained, 2);
  assert.equal(plan.nextCursorId, 'never');
  assert.equal(plan.schedulerChanged, false);
  assert.doesNotMatch(JSON.stringify(plan), /PRIVATE|pool\.private|password|detail|server/i);
  const nextPage = await view.call('/api/nodes/pool-plan?limit=2&after=never', 'admin');
  assert.deepEqual((await nextPage.json() as any).candidates.map((node: any) => node.id), ['checked', 'never-pin']);
  for (const query of ['limit=0', 'limit=101', 'limit=2&limit=3', 'limit=', 'after=bad%2Fid', 'after=a&after=b', 'unknown=x']) {
    assert.equal((await view.call('/api/nodes/pool-plan?' + query, 'admin')).status, 400, query);
  }
  assert.equal(view.changes(), before);
  assert.ok(view.queries.filter(query => /FROM nodes/i.test(query)).every(query => query === 'SELECT id,last_check,pinned FROM nodes ORDER BY id LIMIT 5001'));
});
