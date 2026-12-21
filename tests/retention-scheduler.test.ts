import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import { FINGERPRINT_VERSION } from '../src/parser';
import { createSchedulerState } from '../src/scheduler';
import type { Env } from '../src/types';

register('data:text/javascript,' + encodeURIComponent(`
  export function resolve(specifier, context, nextResolve) {
    if (specifier === 'cloudflare:workers') return { url: 'data:text/javascript,export class DurableObject{constructor(ctx,env){this.ctx=ctx;this.env=env}}', shortCircuit: true };
    if (specifier === 'cloudflare:sockets') return { url: 'data:text/javascript,export function connect(){throw new Error("UNEXPECTED_SOCKET")}', shortCircuit: true };
    return nextResolve(specifier, context);
  }
`), import.meta.url);
const { SubHubCoordinator } = await import('../src/coordinator');
const secret = 'retention-test-secret-at-least-32-characters-long';

function fixture(context: TestContext, current: number) {
  const sqlite = new DatabaseSync(':memory:');
  context.after(() => sqlite.close());
  for (const migration of ['0001_initial', '0002_free_indexes', '0003_subscription_access', '0004_subscription_content_hash', '0005_backup_integrity']) {
    sqlite.exec(readFileSync(new URL(`../migrations/${migration}.sql`, import.meta.url), 'utf8'));
  }
  sqlite.prepare('INSERT INTO settings(key,value) VALUES(?,?)').run('fingerprint_version', JSON.stringify(FINGERPRINT_VERSION));
  sqlite.prepare('INSERT INTO users(id,username,password_sha,role,created,session_version) VALUES(?,?,?,?,?,?)')
    .run('admin', 'admin', 'unused', 'admin', '', 'v1');
  sqlite.prepare('INSERT INTO users(id,username,password_sha,role,created,session_version) VALUES(?,?,?,?,?,?)')
    .run('reader', 'reader', 'unused', 'user', '', 'v1');
  const oldHistory = JSON.stringify([{ t: new Date(current - 31 * 86_400_000).toISOString(), ok: 0 },
    { t: new Date(current - 1000).toISOString(), ok: 1 }]);
  sqlite.prepare('INSERT INTO nodes(id,name,detail,type,server,port,fingerprint,history,created) VALUES(?,?,?,?,?,?,?,?,?)')
    .run('node-a', 'node-a', '{}', 'trojan', 'node-a.invalid', 443, 'a'.repeat(64), oldHistory, '');
  const db = { prepare(sql: string) {
    let args: any[] = [];
    const statement = { bind(...values: any[]) { args = values; return statement; }, all: async () => {
      const before = Number(sqlite.prepare('SELECT total_changes() AS n').get()!.n);
      const results = /^\s*(?:UPDATE|INSERT|DELETE)/i.test(sql) ? (sqlite.prepare(sql).run(...args), []) : sqlite.prepare(sql).all(...args);
      const changes = Number(sqlite.prepare('SELECT total_changes() AS n').get()!.n) - before;
      return { results, success: true, meta: { changes, rows_written: changes, rows_read: results.length } };
    }, run: async () => statement.all(), first: async () => (await statement.all()).results[0] ?? null };
    return statement;
  }, batch: async (statements: Array<{ all(): Promise<unknown> }>) => {
    sqlite.exec('SAVEPOINT retention_batch');
    try { const values = await Promise.all(statements.map(statement => statement.all())); sqlite.exec('RELEASE retention_batch'); return values; }
    catch (error) { sqlite.exec('ROLLBACK TO retention_batch; RELEASE retention_batch'); throw error; }
  } };
  const stored = new Map<string, unknown>();
  const scheduler = createSchedulerState(current);
  for (const phase of Object.keys(scheduler.due) as Array<keyof typeof scheduler.due>) scheduler.due[phase] = current + 10 * 86_400_000;
  stored.set('scheduler', scheduler);
  let alarm: number | null = null, failRollbackSnapshotOnce = false;
  const state = { blockConcurrencyWhile: (work: () => Promise<void>) => work(), waitUntil: (_work: Promise<unknown>) => {}, storage: {
    get: async (keys: string[] | string) => typeof keys === 'string' ? structuredClone(stored.get(keys))
      : new Map(keys.filter(key => stored.has(key)).map(key => [key, structuredClone(stored.get(key))])),
    put: async (values: Record<string, unknown>) => {
      if (failRollbackSnapshotOnce && Object.hasOwn(values, 'retention-rollback-plan')) {
        failRollbackSnapshotOnce = false;
        throw new Error('injected snapshot persistence failure');
      }
      for (const [key, value] of Object.entries(values)) stored.set(key, structuredClone(value));
    },
    delete: async (keys: string[] | string) => { for (const key of typeof keys === 'string' ? [keys] : keys) stored.delete(key); },
    getAlarm: async () => alarm, setAlarm: async (value: number) => { alarm = value; },
  } } as unknown as DurableObjectState;
  const env = { DB: db, SESSION_SECRET: secret, REMOTE_HTTP_ENABLED: 'false' } as unknown as Env;
  let coordinator = new SubHubCoordinator(state, env);
  return { sqlite, stored, oldHistory, restart() { coordinator = new SubHubCoordinator(state, env); },
    async waitForAudit() { await (coordinator as unknown as { auditPersistence: Promise<void> }).auditPersistence; },
    failRollbackSnapshotOnce() { failRollbackSnapshotOnce = true; }, alarm: () => coordinator.alarm(),
    call(body: unknown, account = 'admin') {
      const payload = Buffer.from(JSON.stringify({ id: account, version: 'v1', exp: Date.now() + 60_000 })).toString('base64url');
      const headers = new Headers({ Origin: 'https://retention.example.invalid', Cookie: '__Host-subhub_panel=' + payload + '.' +
        createHmac('sha256', secret).update(payload).digest('hex'), 'Content-Type': 'application/json' });
      return coordinator.fetch(new Request('https://retention.example.invalid/api/retention', { method: 'POST', headers, body: JSON.stringify(body) }));
    } };
}

test('scheduled retention persists a dry-run, applies on the next alarm, audits and recovers after snapshot-write failure', async context => {
  let current = Date.parse('2026-12-12T12:00:00Z');
  context.mock.method(Date, 'now', () => current);
  const view = fixture(context, current);
  const original = view.sqlite.prepare('SELECT history FROM nodes WHERE id=?').get('node-a')!.history;
  await view.alarm();
  await view.waitForAudit();
  const pending = view.stored.get('retention-pending-plan') as any;
  assert.equal(pending.stage, 'scheduled-pending');
  assert.equal(view.sqlite.prepare('SELECT history FROM nodes WHERE id=?').get('node-a')!.history, original);
  assert.equal((view.stored.get('audit-log') as any).entries[0].action, 'ALARM /api/retention');

  view.failRollbackSnapshotOnce();
  current += 60_000;
  await view.waitForAudit();
  view.restart();
  await view.alarm();
  assert.equal(JSON.parse(String(view.sqlite.prepare('SELECT history FROM nodes WHERE id=?').get('node-a')!.history)).length, 1);
  assert.equal((view.stored.get('retention-pending-plan') as any).stage, 'applying');

  current += 60_000;
  await view.waitForAudit();
  view.restart();
  await view.alarm();
  await view.waitForAudit();
  assert.equal(view.stored.has('retention-pending-plan'), false);
  const rollback = view.stored.get('retention-rollback-plan') as any;
  assert.equal(rollback.stage, 'applied');
  assert.equal(rollback.expiresAt, current + 24 * 60 * 60_000);
  assert.equal((view.stored.get('audit-log') as any).entries.filter((entry: any) => entry.action === 'ALARM /api/retention').length, 3);
});

test('retention API requires administrator confirmation digest and exposes no row history', async context => {
  const current = Date.parse('2026-12-12T12:00:00Z');
  context.mock.method(Date, 'now', () => current);
  const view = fixture(context, current);
  const original = view.oldHistory;
  view.stored.set('backend-policies', { cleanup: { nextAt: current + 86_400_000, cursor: '', metadataAt: current + 86_400_000 } });
  view.restart();
  const denied = await view.call({ action: 'plan' }, 'reader');
  assert.equal(denied.status, 403);
  const planned = await view.call({ action: 'plan' });
  assert.equal(planned.status, 200);
  const plan = await planned.json() as any;
  assert.equal(plan.dryRun, true);
  assert.equal(plan.affectedNodes, 1);
  assert.doesNotMatch(JSON.stringify(plan), /node-a|2026-11/);
  assert.equal(view.stored.has('retention-pending-plan'), false);
  assert.equal((view.stored.get('retention-preview-plan') as any).stage, 'preview');
  await view.alarm();
  assert.equal(view.sqlite.prepare('SELECT history FROM nodes WHERE id=?').get('node-a')!.history, original);
  assert.equal((await view.call({ action: 'apply', confirmed: true, digest: '0'.repeat(64) })).status, 400);
  const applied = await view.call({ action: 'apply', confirmed: true, digest: plan.digest });
  assert.equal(applied.status, 200);
  assert.equal(JSON.parse(String(view.sqlite.prepare('SELECT history FROM nodes WHERE id=?').get('node-a')!.history)).length, 1);
  const rolledBack = await view.call({ action: 'rollback', confirmed: true, digest: plan.digest });
  assert.equal(rolledBack.status, 200);
  assert.equal(view.sqlite.prepare('SELECT history FROM nodes WHERE id=?').get('node-a')!.history, original);
});

test('retention policy changes invalidate old previews before they can apply', async context => {
  const current = Date.parse('2026-12-12T12:00:00Z');
  context.mock.method(Date, 'now', () => current);
  const view = fixture(context, current);
  const history = JSON.stringify([{ t: new Date(current - 14 * 86_400_000).toISOString(), ok: 0 }]);
  view.sqlite.prepare('UPDATE nodes SET history=? WHERE id=?').run(history, 'node-a');

  assert.equal((await view.call({ policy: { mode: 'compact' } })).status, 200);
  const planResponse = await view.call({ action: 'plan' });
  const plan = await planResponse.json() as { digest: string; affectedNodes: number };
  assert.equal(plan.affectedNodes, 1);
  assert.equal((await view.call({ policy: { mode: 'standard' } })).status, 200);
  assert.equal((await view.call({ action: 'apply', confirmed: true, digest: plan.digest })).status, 400);
  assert.equal(view.sqlite.prepare('SELECT history FROM nodes WHERE id=?').get('node-a')!.history, history);
});

test('high-density stale histories shrink retention batches and remain resumable', async context => {
  const current = Date.parse('2026-12-12T12:00:00Z');
  context.mock.method(Date, 'now', () => current);
  const view = fixture(context, current);
  const history = JSON.stringify(Array.from({ length: 40 }, (_, index) => ({
    t: new Date(current - (31 + index) * 86_400_000).toISOString(), ok: index % 2, ms: index + 1, reason: 'timeout',
  })));
  const insert = view.sqlite.prepare('INSERT INTO nodes(id,name,detail,type,server,port,fingerprint,history,created) VALUES(?,?,?,?,?,?,?,?,?)');
  for (let index = 0; index < 50; index++) {
    const id = `heavy-${String(index).padStart(2, '0')}`;
    insert.run(id, id, '{}', 'trojan', `${id}.invalid`, 443, String(index).padStart(64, 'a'), history, '');
  }

  let planResponse = await view.call({ action: 'plan' });
  assert.equal(planResponse.status, 200);
  let plan = await planResponse.json() as { digest: string; scanned: number; complete: boolean };
  assert.ok(plan.scanned > 0 && plan.scanned < 50);
  assert.equal(plan.complete, false);
  let pages = 0;
  for (;;) {
    const applied = await view.call({ action: 'apply', confirmed: true, digest: plan.digest });
    assert.equal(applied.status, 200);
    pages++;
    if (plan.complete) break;
    planResponse = await view.call({ action: 'plan' });
    assert.equal(planResponse.status, 200);
    plan = await planResponse.json() as typeof plan;
    assert.ok(plan.scanned > 0);
    assert.ok(pages <= 3, 'bounded batches must make forward progress');
  }
  assert.ok(pages > 1);
  assert.equal(view.sqlite.prepare('SELECT COUNT(*) AS count FROM nodes WHERE history!=?').get('[]')!.count, 1,
    'the original fixture node retains its separate fresh sample');
  assert.equal(view.sqlite.prepare("SELECT COUNT(*) AS count FROM nodes WHERE id LIKE 'heavy-%' AND history=?").get('[]')!.count, 50);
});

test('retention skips a single rollback snapshot too large to persist and advances its cursor', async context => {
  const current = Date.parse('2026-12-12T12:00:00Z');
  context.mock.method(Date, 'now', () => current);
  const view = fixture(context, current);
  const unpersistableHistory = JSON.stringify([{ t: new Date(current - 31 * 86_400_000).toISOString(), ok: 0,
    padding: '"'.repeat(30_000) }]);
  assert.ok(Buffer.byteLength(unpersistableHistory) <= 65_536);
  view.sqlite.prepare('UPDATE nodes SET history=? WHERE id=?').run(unpersistableHistory, 'node-a');
  const retainedHistory = JSON.stringify([{ t: new Date(current - 31 * 86_400_000).toISOString(), ok: 0 }]);
  view.sqlite.prepare('INSERT INTO nodes(id,name,detail,type,server,port,fingerprint,history,created) VALUES(?,?,?,?,?,?,?,?,?)')
    .run('node-z', 'node-z', '{}', 'trojan', 'node-z.invalid', 443, 'z'.repeat(64), retainedHistory, '');

  const skippedResponse = await view.call({ action: 'plan' });
  assert.equal(skippedResponse.status, 200);
  const skipped = await skippedResponse.json() as { digest: string; scanned: number; complete: boolean };
  assert.equal(skipped.scanned, 1);
  assert.equal(skipped.complete, false);
  assert.equal((await view.call({ action: 'apply', confirmed: true, digest: skipped.digest })).status, 200);
  assert.equal(view.sqlite.prepare('SELECT history FROM nodes WHERE id=?').get('node-a')!.history, unpersistableHistory);

  const nextResponse = await view.call({ action: 'plan' });
  assert.equal(nextResponse.status, 200);
  const next = await nextResponse.json() as { digest: string; scanned: number; complete: boolean };
  assert.equal(next.scanned, 1);
  assert.equal(next.complete, true);
  assert.equal((await view.call({ action: 'apply', confirmed: true, digest: next.digest })).status, 200);
  assert.equal(view.sqlite.prepare('SELECT history FROM nodes WHERE id=?').get('node-z')!.history, '[]');
});
