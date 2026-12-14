import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import type { Env } from '../src/types';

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
    let values: any[] = [];
    const statement = { bind(...args: any[]) { values = args; return statement; },
      all: async () => ({ results: sqlite.prepare(sql).all(...values), success: true }),
      run: async () => ({ success: true, meta: sqlite.prepare(sql).run(...values) }),
      first: async () => sqlite.prepare(sql).get(...values) ?? null };
    return statement;
  }, batch: async (statements: Array<{ all(): Promise<unknown> }>) => Promise.all(statements.map(statement => statement.all())) };
  const stored = new Map<string, unknown>();
  const state = { blockConcurrencyWhile: (work: () => Promise<void>) => work(), storage: {
    get: async (keys: string[] | string) => typeof keys === 'string' ? stored.get(keys) :
      new Map(keys.filter(key => stored.has(key)).map(key => [key, stored.get(key)])),
    put: async (values: Record<string, unknown>) => { for (const [key, value] of Object.entries(values)) stored.set(key, structuredClone(value)); },
    delete: async (keys: string[]) => { for (const key of keys) stored.delete(key); },
    getAlarm: async () => null, setAlarm: async () => undefined,
  } } as unknown as DurableObjectState;
  const env = { DB: db, SESSION_SECRET: secret, REMOTE_HTTP_ENABLED: 'false' } as unknown as Env;
  const coordinator = new SubHubCoordinator(state, env);
  return { sqlite, stored, call(account: string | undefined, body: unknown, query = '') {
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
  assert.equal((await view.call('admin', { action: 'apply', planToken: preview.planToken })).status, 400);
  assert.equal(view.sqlite.prepare('SELECT node_ids FROM subscriptions WHERE id=?').get('source-a')!.node_ids,
    JSON.stringify(['node-live', 'missing-node', 'node-live']));

  const appliedResponse = await view.call('admin', { action: 'apply', confirmed: true, planToken: preview.planToken });
  assert.equal(appliedResponse.status, 200);
  const applied = await appliedResponse.json() as any;
  assert.equal(applied.applied, true);
  assert.equal(applied.auditRecorded, true);
  await new Promise(resolve => setImmediate(resolve));
  const applyAudit = view.stored.get('audit-log') as any;
  assert.ok(applyAudit.entries.some((entry: any) => entry.action === 'POST /api/ops/consistency-repair' && entry.status === 200));
  assert.equal(view.sqlite.prepare('SELECT node_ids FROM subscriptions WHERE id=?').get('source-a')!.node_ids, '["node-live"]');
  assert.equal((await view.call('admin', { action: 'apply', confirmed: true, planToken: preview.planToken })).status, 400);

  const rollback = await view.call('admin', { action: 'rollback', confirmed: true, planToken: applied.rollbackToken });
  assert.equal(rollback.status, 200);
  assert.equal((await rollback.json() as any).rolledBack, true);
  await new Promise(resolve => setImmediate(resolve));
  const rollbackAudit = view.stored.get('audit-log') as any;
  assert.ok(rollbackAudit.entries.filter((entry: any) => entry.action === 'POST /api/ops/consistency-repair' && entry.status === 200).length >= 2);
  assert.equal(view.sqlite.prepare('SELECT node_ids FROM subscriptions WHERE id=?').get('source-a')!.node_ids,
    JSON.stringify(['node-live', 'missing-node', 'node-live']));
  assert.equal((await view.call('admin', { action: 'rollback', confirmed: true, planToken: applied.rollbackToken })).status, 400);
  assert.equal((await view.call('admin', { action: 'plan' }, '?unexpected=1')).status, 400);
});

test('consistency repair API rejects a stale plan without partially applying it', async context => {
  const view = fixture(context);
  const plan = await (await view.call('admin', { action: 'plan' })).json() as any;
  view.sqlite.prepare('UPDATE subscriptions SET node_ids=? WHERE id=?').run('["node-live"]', 'source-a');
  const stale = await view.call('admin', { action: 'apply', confirmed: true, planToken: plan.planToken });
  assert.equal(stale.status, 400);
  assert.equal(view.sqlite.prepare('SELECT node_ids FROM subscriptions WHERE id=?').get('source-a')!.node_ids, '["node-live"]');
});
