import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import { FINGERPRINT_VERSION } from '../src/parser';
import type { Env } from '../src/types';

register('data:text/javascript,' + encodeURIComponent(`
  export function resolve(specifier, context, nextResolve) {
    if (specifier === 'cloudflare:workers') return {url:'data:text/javascript,export class DurableObject{constructor(ctx,env){this.ctx=ctx;this.env=env}}',shortCircuit:true};
    if (specifier === 'cloudflare:sockets') return {url:'data:text/javascript,export function connect(){throw new Error("UNEXPECTED_EGRESS")}',shortCircuit:true};
    return nextResolve(specifier, context);
  }
`), import.meta.url);
const { SubHubCoordinator } = await import('../src/coordinator');
const origin = 'https://block9.example.invalid';
const secret = 'synthetic-block9-session-secret-at-least-32-characters';
const paths = ['/subs/anomalies', '/nodes/history/replay', '/rate-limits', '/subs/conflicts/preview', '/health/report'];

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
  const current = Date.now(), first = new Date(current - 3600_000).toISOString(), later = new Date(current - 1800_000).toISOString();
  sqlite.prepare('INSERT INTO nodes(id,name,detail,type,server,port,fingerprint,country,created,history,source) VALUES(?,?,?,?,?,?,?,?,?,?,?)')
    .run('node-a', 'PRIVATE_NODE_NAME', JSON.stringify({ password: 'PRIVATE_PASSWORD' }), 'trojan', 'private.invalid', 443,
      'a'.repeat(64), 'US', '', JSON.stringify([{ t: first, ok: 1, ms: 25 }, { t: later, ok: 0, ms: null }]), 'sub:source-a');
  for (const sourceId of ['source-a', 'source-b']) sqlite.prepare('INSERT INTO subscriptions(id,name,url,created,node_ids) VALUES(?,?,?,?,?)')
    .run(sourceId, 'PRIVATE_SOURCE_NAME', 'https://private.invalid/PRIVATE_TOKEN/' + sourceId, '', '["node-a"]');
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
  return { queries, changes, first, restart() { coordinator = new SubHubCoordinator(state, env); },
    call(path: string, account?: string) {
      const headers = new Headers();
      if (account) {
        const payload = Buffer.from(JSON.stringify({ id: account, version: 'v1', exp: Date.now() + 60_000 })).toString('base64url');
        headers.set('Cookie', '__Host-subhub_panel=' + payload + '.' + createHmac('sha256', secret).update(payload).digest('hex'));
      }
      return coordinator.fetch(new Request(origin + path, { headers }));
    } };
}

test('block9 read APIs enforce both version aliases before inventory queries', async context => {
  const view = fixture(context), before = view.changes();
  for (const prefix of ['/api', '/api/v1']) for (const path of paths) for (const account of [undefined, 'reader']) {
    assert.equal((await view.call(prefix + path, account)).status, account ? 403 : 401, prefix + path);
  }
  assert.ok(view.queries.every(query => !/FROM (nodes|subscriptions)/.test(query)));
  assert.equal(view.changes(), before);
});

test('history, anomalies, conflicts and health reports remain bounded, private and read only', async context => {
  const view = fixture(context), before = view.changes();
  for (const path of paths) {
    const response = await view.call('/api/v1' + path, 'admin');
    assert.equal(response.status, 200, path);
    assert.equal(response.headers.get('X-Subhub-API-Version'), '1');
    assert.doesNotMatch(await response.text(), /PRIVATE|private\.invalid|password_sha|session_version|[a-f0-9]{64}/);
  }
  const replay = await (await view.call('/api/nodes/history/replay?days=7&ids=node-a&at=' + encodeURIComponent(view.first), 'admin')).json() as any;
  assert.equal(replay.nodes.length, 1);
  assert.equal(replay.nodes[0].samples.length, 1);
  assert.equal(replay.nodes[0].stateAt.ok, true);
  assert.equal(replay.nodes[0].stateAt.latencyMs, 25);
  const anomalies = await (await view.call('/api/subs/anomalies', 'admin')).json() as any;
  assert.equal(anomalies.summary.unknown, 2);
  const conflicts = await (await view.call('/api/subs/conflicts/preview', 'admin')).json() as any;
  assert.equal(conflicts.nodes[0].shared, true);
  assert.deepEqual(conflicts.nodes[0].sourceIds, ['source-a', 'source-b']);
  const report = await view.call('/api/health/report?format=text', 'admin');
  assert.equal(report.status, 200);
  assert.equal(report.headers.get('Content-Disposition'), 'attachment; filename="subhub-health-report.txt"');
  assert.match(report.headers.get('Content-Type')!, /text\/plain/);
  assert.match(report.headers.get('Cache-Control')!, /no-store/);
  assert.doesNotMatch(await report.text(), /PRIVATE|node-a|source-a|private\.invalid/);
  for (const path of ['/subs/anomalies?extra=x', '/nodes/history/replay?at=invalid', '/rate-limits?extra=x',
    '/subs/conflicts/preview?sourceId=..', '/health/report?format=html', '/health/report?format=json&format=text']) {
    assert.equal((await view.call('/api' + path, 'admin')).status, 400, path);
  }
  assert.equal(view.changes(), before);
});

test('rate status reflects shared heavy admission across restart without exposing owner identifiers', async context => {
  const view = fixture(context), before = view.changes();
  await view.call('/api/health/report', 'admin');
  const initial = await (await view.call('/api/rate-limits', 'admin')).json() as any;
  assert.equal(initial.classes.find((entry: any) => entry.category === 'heavy').count, 1);
  view.restart();
  await view.call('/api/v1/nodes/history/replay', 'admin');
  const restored = await (await view.call('/api/v1/rate-limits', 'admin')).json() as any;
  assert.equal(restored.classes.find((entry: any) => entry.category === 'heavy').count, 2);
  assert.doesNotMatch(JSON.stringify(restored), /[a-f0-9]{64}|ownerKey|PRIVATE/);
  assert.equal(view.changes(), before);
});
