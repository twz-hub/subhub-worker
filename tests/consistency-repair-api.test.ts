import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import type { Env } from '../src/types';
import { AppSignal } from '../src/util';

register('data:text/javascript,' + encodeURIComponent(`
  export function resolve(specifier, context, nextResolve) {
    if (specifier === 'cloudflare:workers') return {url:'data:text/javascript,export class DurableObject{constructor(ctx,env){this.ctx=ctx;this.env=env}}',shortCircuit:true};
    if (specifier === 'cloudflare:sockets') return {url:'data:text/javascript,export function connect(){throw new Error("UNEXPECTED_EGRESS")}',shortCircuit:true};
    return nextResolve(specifier, context);
  }
`), import.meta.url);
const { SubHubCoordinator } = await import('../src/coordinator');
const origin = 'https://consistency-repair.example.invalid';
const secret = 'synthetic-consistency-repair-api-secret-at-least-32-characters';

function fixture(context: TestContext) {
  const sqlite = new DatabaseSync(':memory:');
  const queries: string[] = [];
  const background: Promise<unknown>[] = [];
  context.after(() => sqlite.close());
  for (const migration of ['0001_initial', '0002_free_indexes', '0003_subscription_access', '0004_subscription_content_hash', '0005_backup_integrity']) {
    sqlite.exec(readFileSync(new URL(`../migrations/${migration}.sql`, import.meta.url), 'utf8'));
  }
  for (const [id, role] of [['admin', 'admin'], ['reader', 'user']]) sqlite.prepare(
    'INSERT INTO users(id,username,password_sha,role,created,session_version) VALUES(?,?,?,?,?,?)')
    .run(id, id, 'PRIVATE_PASSWORD_SHA', role, '', 'v1');
  sqlite.prepare('INSERT INTO nodes(id,name,detail,type,server,port,fingerprint,country,created) VALUES(?,?,?,?,?,?,?,?,?)')
    .run('node-live', 'live', JSON.stringify({ type: 'trojan', server: 'endpoint.invalid', port: 443, password: 'synthetic-password' }),
      'trojan', 'endpoint.invalid', 443, 'a'.repeat(64), 'US', '2026-12-01');
  sqlite.prepare('INSERT INTO subscriptions(id,name,url,node_ids,created) VALUES(?,?,?,?,?)')
    .run('source-a', 'source', 'https://source.invalid/token', JSON.stringify(['node-live', 'missing-node', 'node-live']), '2026-12-01');
  const db = { prepare(sql: string) {
    queries.push(sql);
    let values: any[] = [];
    const statement = { bind(...args: any[]) { values = args; return statement; },
      all: async () => ({ results: sqlite.prepare(sql).all(...values), success: true }),
      run: async () => ({ success: true, meta: sqlite.prepare(sql).run(...values) }),
      first: async () => sqlite.prepare(sql).get(...values) ?? null };
    return statement;
  }, async batch(statements: Array<{ all(): Promise<unknown> }>) {
    sqlite.exec('BEGIN');
    try {
      const results = [];
      for (const statement of statements) results.push(await statement.all());
      sqlite.exec('COMMIT');
      return results;
    } catch (error) {
      sqlite.exec('ROLLBACK');
      throw error;
    }
  } };
  const stored = new Map<string, unknown>();
  const state = { waitUntil(work: Promise<unknown>) { background.push(work); },
    blockConcurrencyWhile: (work: () => Promise<void>) => work(), storage: {
    get: async (keys: string[] | string) => typeof keys === 'string' ? stored.get(keys) :
      new Map(keys.filter(key => stored.has(key)).map(key => [key, stored.get(key)])),
    put: async (values: Record<string, unknown>) => { for (const [key, value] of Object.entries(values)) stored.set(key, structuredClone(value)); },
    delete: async (keys: string[]) => { for (const key of keys) stored.delete(key); },
    getAlarm: async () => null, setAlarm: async () => undefined,
  } } as unknown as DurableObjectState;
  const env = { DB: db, SESSION_SECRET: secret, REMOTE_HTTP_ENABLED: 'false' } as unknown as Env;
  const coordinator = new SubHubCoordinator(state, env);
  return { sqlite, stored, db, queries, flush: () => Promise.all(background.splice(0)), call(account: string | undefined, body: unknown, query = '') {
    const headers = new Headers({ Origin: origin, 'Content-Type': 'application/json' });
    if (account) {
      const payload = Buffer.from(JSON.stringify({ id: account, version: 'v1', exp: Date.now() + 60_000 })).toString('base64url');
      headers.set('Cookie', '__Host-subhub_panel=' + payload + '.' + createHmac('sha256', secret).update(payload).digest('hex'));
    }
    return coordinator.fetch(new Request(origin + '/api/ops/consistency-repair' + query, {
      method: 'POST', headers, body: JSON.stringify(body),
    }));
  } };
}

test('consistency repair API requires admin, explicit confirmation and fresh snapshots for rollback', async context => {
  const view = fixture(context);
  assert.equal((await view.call(undefined, { action: 'plan' })).status, 401);
  assert.equal((await view.call('reader', { action: 'plan' })).status, 403);
  const previewResponse = await view.call('admin', { action: 'plan' });
  assert.equal(previewResponse.status, 200, await previewResponse.clone().text());
  const preview = await previewResponse.json() as any;
  assert.equal(preview.dryRun, true);
  assert.equal(preview.affectedSubscriptions, 1);
  assert.equal(preview.removedMissingReferences, 1);
  assert.equal(preview.removedDuplicateReferences, 1);
  await view.flush();
  const planAudit = view.stored.get('audit-log') as any;
  assert.equal(planAudit.entries.filter((entry: any) => entry.action === 'POST /api/ops/consistency-repair' && entry.status === 200).length, 1);
  assert.equal((await view.call('admin', { action: 'apply', planToken: preview.planToken })).status, 400);
  assert.equal(view.sqlite.prepare('SELECT node_ids FROM subscriptions WHERE id=?').get('source-a')!.node_ids,
    JSON.stringify(['node-live', 'missing-node', 'node-live']));

  const appliedResponse = await view.call('admin', { action: 'apply', confirmed: true, planToken: preview.planToken });
  assert.equal(appliedResponse.status, 200);
  const applied = await appliedResponse.json() as any;
  assert.equal(applied.applied, true);
  assert.equal(applied.auditRecorded, true);
  await view.flush();
  const applyAudit = view.stored.get('audit-log') as any;
  assert.equal(applyAudit.entries.filter((entry: any) => entry.action === 'POST /api/ops/consistency-repair' && entry.status === 200).length, 2);
  assert.equal(view.sqlite.prepare('SELECT node_ids FROM subscriptions WHERE id=?').get('source-a')!.node_ids, '["node-live"]');
  const replay = await view.call('admin', { action: 'apply', confirmed: true, planToken: preview.planToken });
  assert.equal(replay.status, 400, await replay.clone().text());

  const rollback = await view.call('admin', { action: 'rollback', confirmed: true, planToken: applied.rollbackToken });
  assert.equal(rollback.status, 200);
  assert.equal((await rollback.json() as any).rolledBack, true);
  await view.flush();
  const rollbackAudit = view.stored.get('audit-log') as any;
  assert.equal(rollbackAudit.entries.filter((entry: any) => entry.action === 'POST /api/ops/consistency-repair' && entry.status === 200).length, 3);
  assert.equal(view.sqlite.prepare('SELECT node_ids FROM subscriptions WHERE id=?').get('source-a')!.node_ids,
    JSON.stringify(['node-live', 'missing-node', 'node-live']));
  assert.equal((await view.call('admin', { action: 'rollback', confirmed: true, planToken: applied.rollbackToken })).status, 400);
  assert.equal((await view.call('admin', { action: 'plan' }, '?unexpected=1')).status, 400);
});

test('consistency repair API rejects a stale plan without partially applying it', async context => {
  const view = fixture(context);
  view.sqlite.prepare('INSERT INTO subscriptions(id,name,url,node_ids,created) VALUES(?,?,?,?,?)')
    .run('source-b', 'other', 'other', '["missing"]', '2026-12-01');
  const plan = await (await view.call('admin', { action: 'plan' })).json() as any;
  assert.equal(plan.affectedSubscriptions, 2);
  view.sqlite.prepare('UPDATE subscriptions SET node_ids=? WHERE id=?').run('["node-live"]', 'source-b');
  const stale = await view.call('admin', { action: 'apply', confirmed: true, planToken: plan.planToken });
  assert.equal(stale.status, 400, await stale.clone().text());
  const rows = view.sqlite.prepare('SELECT node_ids FROM subscriptions ORDER BY id').all();
  assert.deepEqual(rows.map(row => row.node_ids), ['["node-live","missing-node","node-live"]', '["node-live"]']);
});

test('consistency repair preserves the quota response rather than reporting a stale plan', async context => {
  const view = fixture(context);
  const plan = await (await view.call('admin', { action: 'plan' })).json() as { planToken: string };
  context.mock.method(view.db, 'batch', async () => { throw new AppSignal('FREE_D1_QUOTA'); });
  const response = await view.call('admin', { action: 'apply', confirmed: true, planToken: plan.planToken });
  assert.equal(response.status, 503);
  assert.equal((await response.json() as { quota?: boolean }).quota, true);
  assert.equal(view.sqlite.prepare('SELECT node_ids FROM subscriptions').get()!.node_ids, '["node-live","missing-node","node-live"]');
});

test('the full repair inventory fits a fixed number of database statements', async context => {
  const view = fixture(context);
  const add = view.sqlite.prepare('INSERT INTO subscriptions(id,name,url,node_ids,created) VALUES(?,?,?,?,?)');
  for (let index = 1; index < 100; index++) {
    add.run(`feed-${index}`, 'feed', `feed-${index}`, '["node-live","missing"]', '2026-12-01');
  }
  const plan = await (await view.call('admin', { action: 'plan' })).json() as { planToken: string; affectedSubscriptions: number };
  assert.equal(plan.affectedSubscriptions, 100);
  view.queries.length = 0;
  const response = await view.call('admin', { action: 'apply', confirmed: true, planToken: plan.planToken });
  assert.equal(response.status, 200);
  assert.equal(view.sqlite.prepare('SELECT COUNT(*) AS total FROM subscriptions WHERE node_ids=?').get('["node-live"]')!.total, 100);
  assert.ok(view.queries.length < 50);
});

test('consistency repair and rollback tokens are only accepted for their own action', async context => {
  const view = fixture(context);
  const references = () => view.sqlite.prepare('SELECT node_ids FROM subscriptions WHERE id=?').get('source-a')!.node_ids;
  const before = references();
  const { planToken } = await (await view.call('admin', { action: 'plan' })).json() as { planToken: string };
  assert.equal((await view.call('admin', { action: 'rollback', confirmed: true, planToken })).status, 400);
  assert.equal(references(), before);
  const applied = await view.call('admin', { action: 'apply', confirmed: true, planToken });
  assert.equal(applied.status, 200);
  const { rollbackToken } = await applied.json() as { rollbackToken: string };
  assert.equal((await view.call('admin', { action: 'apply', confirmed: true, planToken: rollbackToken })).status, 400);
  assert.equal(references(), '["node-live"]');
  assert.equal((await view.call('admin', { action: 'rollback', confirmed: true, planToken: rollbackToken })).status, 200);
  assert.equal(references(), before);
});

test('consistency repair preserves a reference that became valid after preview', async context => {
  const view = fixture(context);
  const { planToken } = await (await view.call('admin', { action: 'plan' })).json() as { planToken: string };
  view.sqlite.prepare('UPDATE nodes SET id=? WHERE id=?').run('missing-node', 'node-live');
  const stale = await view.call('admin', { action: 'apply', confirmed: true, planToken });
  assert.equal(stale.status, 400);
  assert.match(await stale.text(), /重新生成/);
  const references = () => view.sqlite.prepare('SELECT node_ids FROM subscriptions WHERE id=?').get('source-a')!.node_ids;
  assert.equal(references(), '["node-live","missing-node","node-live"]');
  const fresh = await (await view.call('admin', { action: 'plan' })).json() as { planToken: string };
  const applied = await view.call('admin', { action: 'apply', confirmed: true, planToken: fresh.planToken });
  assert.equal(applied.status, 200);
  assert.equal(references(), '["missing-node"]');
  const { rollbackToken } = await applied.json() as { rollbackToken: string };
  view.sqlite.exec('DELETE FROM nodes');
  assert.equal((await view.call('admin', { action: 'rollback', confirmed: true, planToken: rollbackToken })).status, 400);
  assert.equal(references(), '["missing-node"]');
});
