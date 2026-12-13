import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import { FINGERPRINT_VERSION } from '../src/parser';
import { createSchedulerState } from '../src/scheduler';
import type { Env } from '../src/types';
import { sha256 } from '../src/util';

register('data:text/javascript,' + encodeURIComponent(`
  export function resolve(specifier, context, nextResolve) {
    if (specifier === 'cloudflare:workers') return {url:'data:text/javascript,export class DurableObject{constructor(ctx,env){this.ctx=ctx;this.env=env}}',shortCircuit:true};
    if (specifier === 'cloudflare:sockets') return {url:'data:text/javascript,export function connect(){throw new Error("UNEXPECTED_EGRESS")}',shortCircuit:true};
    return nextResolve(specifier, context);
  }
`), import.meta.url);
const { SubHubCoordinator } = await import('../src/coordinator');
const origin = 'https://staged-api.example.invalid';
const secret = 'synthetic-stage-api-secret-at-least-32-characters';
const links = (count: number) => Array.from({ length: count }, (_, index) =>
  `trojan://PRIVATE_PASSWORD@node-${index}.example.invalid:443#PRIVATE_NAME_${index}`).join('\n');

function fixture(context: TestContext) {
  let time = Date.parse('2026-12-12T12:00:00Z');
  context.mock.method(Date, 'now', () => time);
  const sqlite = new DatabaseSync(':memory:');
  context.after(() => sqlite.close());
  for (const migration of ['0001_initial', '0002_free_indexes', '0003_subscription_access', '0004_subscription_content_hash', '0005_backup_integrity']) {
    sqlite.exec(readFileSync(new URL(`../migrations/${migration}.sql`, import.meta.url), 'utf8'));
  }
  for (const [account, role] of [['admin', 'admin'], ['reader', 'user']]) sqlite.prepare(
    'INSERT INTO users(id,username,password_sha,role,created,session_version) VALUES(?,?,?,?,?,?)')
    .run(account, account, 'unused', role, '', 'v1');
  sqlite.prepare('INSERT INTO settings(key,value) VALUES(?,?)').run('fingerprint_version', JSON.stringify(FINGERPRINT_VERSION));
  sqlite.prepare('INSERT INTO settings(key,value) VALUES(?,?)').run('auto_backup', 'false');
  sqlite.prepare('INSERT INTO subscriptions(id,name,url,node_ids,created) VALUES(?,?,?,?,?)')
    .run('source', 'PRIVATE_SOURCE', 'https://PRIVATE_URL.invalid/TOKEN', '[]', '');
  const changes = () => Number(sqlite.prepare('SELECT total_changes() AS n').get()!.n);
  const queries: string[] = [];
  const prepare = (sql: string) => {
    let values: any[] = [];
    const execute = () => {
      queries.push(sql);
      const before = changes(), results = sqlite.prepare(sql).all(...values);
      return { results, success: true, meta: { changes: changes() - before, rows_read: results.length, rows_written: changes() - before } };
    };
    const statement = { bind(...args: any[]) { values = args; return statement; },
      all: async () => execute(), run: async () => execute(), first: async () => execute().results[0] ?? null, execute };
    return statement;
  };
  const db = { prepare, async batch(statements: Array<{ execute(): unknown }>) {
    sqlite.exec('BEGIN');
    try { const results = statements.map(statement => statement.execute()); sqlite.exec('COMMIT'); return results; }
    catch (error) { sqlite.exec('ROLLBACK'); throw error; }
  } };
  const scheduler = createSchedulerState(time);
  for (const phase of Object.keys(scheduler.due) as Array<keyof typeof scheduler.due>) scheduler.due[phase] = time + 12 * 3600_000;
  const stored = new Map<string, unknown>([['scheduler', scheduler]]);
  let alarm: number | null = null;
  const state = { blockConcurrencyWhile: (work: () => Promise<void>) => work(), storage: {
    get: async (keys: string[] | string) => typeof keys === 'string' ? structuredClone(stored.get(keys))
      : new Map(keys.filter(key => stored.has(key)).map(key => [key, structuredClone(stored.get(key))])),
    put: async (values: Record<string, unknown>) => { for (const [key, value] of Object.entries(values)) stored.set(key, structuredClone(value)); },
    delete: async (keys: string[]) => { for (const key of keys) stored.delete(key); },
    getAlarm: async () => alarm, setAlarm: async (value: number) => { alarm = value; },
  } } as unknown as DurableObjectState;
  const env = { DB: db, SESSION_SECRET: secret, REMOTE_HTTP_ENABLED: 'false' } as unknown as Env;
  let coordinator = new SubHubCoordinator(state, env);
  const call = (path: string, body?: unknown, account: string | null = 'admin') => {
    const headers = new Headers({ Origin: origin });
    if (account) {
      const payload = Buffer.from(JSON.stringify({ id: account, version: 'v1', exp: time + 60_000 })).toString('base64url');
      headers.set('Cookie', '__Host-subhub_panel=' + payload + '.' + createHmac('sha256', secret).update(payload).digest('hex'));
    }
    if (body !== undefined) headers.set('Content-Type', 'application/json');
    return coordinator.fetch(new Request(origin + path, { method: body === undefined ? 'GET' : 'POST', headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }) }));
  };
  return { sqlite, stored, queries, changes, call,
    source: () => sqlite.prepare('SELECT * FROM subscriptions WHERE id=?').get('source')!,
    status: async () => (await call('/api/subs/sync/staged')).json() as Promise<any>,
    restart() { coordinator = new SubHubCoordinator(state, env); },
    dropAlarm() { alarm = null; }, alarm: () => alarm, time: () => time,
    async step() { assert.notEqual(alarm, null); time = Math.max(time + 1000, alarm!); await coordinator.alarm(); },
  };
}

test('staged sync API rejects anonymous and ordinary users before reading source or staging body', async context => {
  const view = fixture(context), before = view.changes();
  for (const account of [null, 'reader']) {
    for (const [path, body] of [['/api/subs/sync/staged', undefined], ['/api/subs/sync/staged', { id: 'source', value: links(1) }],
      ['/api/subs/sync/staged/cancel', {}]] as const) {
      assert.equal((await view.call(path, body, account)).status, account ? 403 : 401);
    }
  }
  assert.equal(view.changes(), before);
  assert.ok(view.queries.every(sql => !sql.includes('FROM subscriptions')));
  assert.ok([...view.stored.keys()].every(key => !key.startsWith('staged-sync:')));
});

test('manual staged API resumes multi-alarm work after coordinator restart and publishes only complete membership', async context => {
  const view = fixture(context), body = links(251), before = view.changes();
  const enqueue = await view.call('/api/subs/sync/staged', { id: 'source', value: body, subscription_userinfo: 'upload=10; download=20; total=1000' });
  assert.equal(enqueue.status, 200);
  assert.equal((await enqueue.json() as any).job.phase, 'parsing');
  assert.equal(view.changes(), before);
  assert.ok(view.alarm()! <= view.time() + 1000);
  view.dropAlarm(); view.restart();
  assert.equal((await view.status()).job.phase, 'parsing');
  assert.ok(view.alarm()! <= view.time() + 1000, 'startup repairs missing alarm at stage deadline');
  await view.step();
  assert.equal((await view.status()).job.phase, 'processing');
  for (const processed of [100, 200, 251]) {
    view.restart(); await view.step();
    const status = await view.status();
    assert.equal(status.job.processed, processed);
    assert.equal(view.changes(), before);
    assert.equal(view.source().node_ids, '[]');
    assert.doesNotMatch(JSON.stringify(status), /PRIVATE|TOKEN|example\.invalid|fingerprint|upload=10/);
  }
  assert.equal((await view.status()).job.phase, 'committing');
  view.restart(); await view.step();
  const final = await view.status();
  assert.equal(final.active, false);
  assert.equal(final.job.phase, 'complete');
  assert.equal(final.job.result.added, 251);
  assert.equal(JSON.parse(view.source().node_ids as string).length, 251);
  assert.equal(view.source().content_hash, await sha256(body));
  assert.deepEqual(JSON.parse(view.source().traffic as string), { upload: 10, download: 20, total: 1000 });
  assert.deepEqual([...view.stored.keys()].filter(key => key.startsWith('staged-sync:')), ['staged-sync:job']);
  const committedChanges = view.changes();
  assert.ok(committedChanges > before);
  assert.equal((await view.call('/api/subs/sync/staged', { id: 'source', value: body })).status, 200);
  const duplicateSource = view.source();
  const duplicateNodeCount = view.sqlite.prepare('SELECT COUNT(*) AS n FROM nodes').get().n;
  await view.step();
  assert.equal((await view.status()).job.result.unchanged, true);
  assert.deepEqual(view.source(), duplicateSource);
  assert.equal(view.sqlite.prepare('SELECT COUNT(*) AS n FROM nodes').get().n, duplicateNodeCount);
});

test('staged API validates input, rejects concurrent submissions and cancellation survives restart without publication', async context => {
  const view = fixture(context), before = view.changes();
  for (const body of [{ id: 'source', value: 12 }, { id: 'source', value: '' }, { id: 'source', value: links(1), extra: true },
    { id: 'source', value: links(1), subscription_userinfo: 'x'.repeat(4097) }]) {
    assert.equal((await view.call('/api/subs/sync/staged', body)).status, 400);
  }
  assert.equal((await view.call('/api/subs/sync/staged', { id: 'missing', value: links(1) })).status, 404);
  assert.equal((await view.call('/api/subs/sync/staged', { id: 'source', value: links(101) })).status, 200);
  assert.equal((await view.call('/api/subs/sync/staged', { id: 'source', value: links(1) })).status, 400);
  await view.step(); await view.step();
  assert.equal((await view.status()).job.processed, 100);
  assert.equal((await view.call('/api/subs/sync/staged/cancel', { id: 'bad' })).status, 400);
  assert.equal((await view.call('/api/subs/sync/staged/cancel', {})).status, 200);
  view.restart();
  assert.equal((await view.status()).job.phase, 'cancelled');
  assert.equal(view.source().node_ids, '[]');
  assert.equal(view.changes(), before);
  assert.deepEqual([...view.stored.keys()].filter(key => key.startsWith('staged-sync:')), ['staged-sync:job']);
});
