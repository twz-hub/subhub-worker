import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { isAuditedAction } from '../src/audit-log.ts';
import { apiRateLimitClass } from '../src/api-rate-limits.ts';
import { createImportSource } from '../src/source-groups.ts';
import type { Context, Env } from '../src/types.ts';

register('data:text/javascript,' + encodeURIComponent(`
  export function resolve(specifier, context, nextResolve) {
    if (specifier === 'cloudflare:sockets') return {url:'data:text/javascript,export function connect(){throw new Error("UNEXPECTED_EGRESS")}',shortCircuit:true};
    return nextResolve(specifier, context);
  }
`), import.meta.url);
const { apiRoutes } = await import('../src/api.ts');

class MemoryDB {
  readonly sqlite = new DatabaseSync(':memory:');
  constructor() { this.sqlite.exec(readFileSync(new URL('../migrations/0001_initial.sql', import.meta.url), 'utf8')); }
  prepare(sql: string) {
    const db = this;
    const statement = {
      values: [] as unknown[],
      bind(...values: unknown[]) { this.values = values; return this; },
      async all<T>() { return { results: db.sqlite.prepare(sql).all(...this.values) as T[], success: true, meta: { changes: 0 } }; },
      async first<T>() { return (db.sqlite.prepare(sql).get(...this.values) as T | undefined) ?? null; },
      async run() {
        const result = db.sqlite.prepare(sql).run(...this.values);
        return { results: [], success: true, meta: { changes: Number(result.changes) } };
      },
    };
    return statement;
  }
  seed(id: string, options: { fingerprint?: string; source?: string; referenced?: boolean } = {}) {
    const at = new Date(Date.now() - 100 * 86_400_000).toISOString();
    this.sqlite.prepare(`INSERT INTO nodes(id,name,detail,type,server,port,fingerprint,created,source,status,last_check,fail_streak,pinned)
      VALUES(?,?,'{}','ss','192.0.2.1',443,?,'2026-01-01',?,'dead',?,6,0)`)
      .run(id, id, options.fingerprint || (id === 'stale-b' ? 'b'.repeat(64) : 'a'.repeat(64)), options.source || 'sub:feed', at);
    if (options.referenced) this.sqlite.prepare(`INSERT INTO subscriptions(id,name,url,node_ids,created) VALUES('sub-a','feed','','[]','2026-01-01')`).run();
    if (options.referenced) this.sqlite.prepare("UPDATE subscriptions SET node_ids=? WHERE id='sub-a'").run(JSON.stringify([id]));
  }
}

function fixture(t: { after(callback: () => void): void }) {
  const db = new MemoryDB();
  t.after(() => db.sqlite.close());
  const env = { DB: db as unknown as D1Database, SESSION_SECRET: 'synthetic-cleanup-session-key-0123456789abcdef',
    CLOUD: { dataWriteSerialized: true, invalidate() {} } } as unknown as Env;
  const context = (data: Record<string, unknown>): Context => {
    const url = new URL('https://panel.example.invalid/api/nodes/failed-cleanup');
    return { env, url, request: new Request(url, { method: 'POST' }), data,
      session: { id: 'admin-session', username: 'admin', role: 'admin', version: '1' } };
  };
  return { db, context };
}

test('failed-node cleanup previews bounded candidates and applies only confirmed unchanged unreferenced nodes', async t => {
  const { db, context } = fixture(t);
  db.seed('stale-a'); db.seed('stale-b', { referenced: true });
  const route = apiRoutes['POST /api/nodes/failed-cleanup'];
  const preview = await route(context({ action: 'plan', policy: { minFailStreak: 3, minDeadHours: 72, maxDeletes: 25 } }));
  assert.equal(preview.status, 200);
  const plan = await preview.json() as { dryRun: boolean; candidates: Array<{ id: string }>; planToken: string };
  assert.equal(plan.dryRun, true);
  assert.deepEqual(plan.candidates.map(candidate => candidate.id), ['stale-a']);
  assert.equal(isAuditedAction('POST /api/nodes/failed-cleanup'), true);
  assert.equal(apiRateLimitClass('POST', '/api/nodes/failed-cleanup'), 'recovery');

  db.sqlite.prepare("UPDATE nodes SET fail_streak=8 WHERE id='stale-a'").run();
  await assert.rejects(route(context({ action: 'apply', confirmed: true, planToken: plan.planToken })), /节点状态已变化/);
  assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS n FROM nodes').get()?.n, 2);

  const freshPreview = await route(context({ action: 'plan' }));
  const freshPlan = await freshPreview.json() as { planToken: string };
  const applied = await route(context({ action: 'apply', confirmed: true, planToken: freshPlan.planToken }));
  assert.deepEqual(await applied.json(), { ok: true, applied: true, deleted: 1 });
  assert.deepEqual(db.sqlite.prepare('SELECT id FROM nodes ORDER BY id').all().map((row: { id: string }) => row.id), ['stale-b']);
});

test('failed-node cleanup rejects subscription drift, non-admin calls and malformed destructive confirmations', async t => {
  const { db, context } = fixture(t);
  db.seed('stale-a');
  const route = apiRoutes['POST /api/nodes/failed-cleanup'];
  const preview = await route(context({ action: 'plan' }));
  const plan = await preview.json() as { planToken: string };
  db.sqlite.prepare("INSERT INTO subscriptions(id,name,url,node_ids,created) VALUES('sub-a','feed','','[\"stale-a\"]','2026-01-01')").run();
  await assert.rejects(route(context({ action: 'apply', confirmed: true, planToken: plan.planToken })), /订阅引用已变化/);
  assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS n FROM nodes').get()?.n, 1);
  const unauthorized = context({ action: 'plan' });
  unauthorized.session = { id: 'user-session', username: 'user', role: 'user', version: '1' };
  assert.equal((await route(unauthorized)).status, 403);
  await assert.rejects(route(context({ action: 'apply', confirmed: false, planToken: plan.planToken })), /必须提交有效计划/);
});

test('cleanup rechecks expiry after reacquiring the inventory under the write lock', async context => {
  const { db, context: request } = fixture(context);
  db.seed('stale-a');
  const route = apiRoutes['POST /api/nodes/failed-cleanup'];
  const preview = await route(request({ action: 'plan' }));
  const plan = await preview.json() as { expiresAt: string; planToken: string };
  let clock = Date.parse(plan.expiresAt) - 1;
  context.mock.method(Date, 'now', () => clock);
  const prepare = db.prepare.bind(db);
  context.mock.method(db, 'prepare', (sql: string) => {
    if (sql.includes('FROM nodes ORDER BY id')) clock++;
    return prepare(sql);
  });
  await assert.rejects(route(request({ action: 'apply', confirmed: true, planToken: plan.planToken })), /已过期/);
  assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS count FROM nodes').get()?.count, 1);
});

test('confirmed cleanup preserves real import ownership by default and deletes it only when explicitly included', async t => {
  const { db, context } = fixture(t);
  const source = createImportSource();
  db.seed('imported', { source });
  db.seed('stale-b');
  const route = apiRoutes['POST /api/nodes/failed-cleanup'];
  const preview = await route(context({ action: 'plan' }));
  const plan = await preview.json() as { candidates: Array<{ id: string }>; retained: Array<{ id: string; reason: string }>; planToken: string };
  assert.deepEqual(plan.candidates.map(candidate => candidate.id), ['stale-b']);
  assert.deepEqual(plan.retained, [{ id: 'imported', reason: 'manual_source' }]);
  const applied = await route(context({ action: 'apply', confirmed: true, planToken: plan.planToken }));
  assert.deepEqual(await applied.json(), { ok: true, applied: true, deleted: 1 });
  assert.equal(db.sqlite.prepare("SELECT source FROM nodes WHERE id='imported'").get()?.source, source);

  const explicitPreview = await route(context({ action: 'plan', policy: { includeManual: true } }));
  const explicitPlan = await explicitPreview.json() as { candidates: Array<{ id: string }>; planToken: string };
  assert.deepEqual(explicitPlan.candidates.map(candidate => candidate.id), ['imported']);
  const explicitlyApplied = await route(context({ action: 'apply', confirmed: true, planToken: explicitPlan.planToken }));
  assert.deepEqual(await explicitlyApplied.json(), { ok: true, applied: true, deleted: 1 });
  assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS count FROM nodes').get()?.count, 0);
});

test('failed-node cleanup applies the maximum 500-node batch using its original preview token', async t => {
  const { db, context } = fixture(t);
  for (let index = 0; index < 500; index++) {
    db.seed(`node-${index}`.padEnd(128, 'x'), { fingerprint: index.toString(16).padStart(64, '0') });
  }
  const route = apiRoutes['POST /api/nodes/failed-cleanup'];
  const preview = await route(context({ action: 'plan', policy: { maxDeletes: 500 } }));
  const plan = await preview.json() as { candidates: Array<{ id: string }>; planToken: string };
  assert.equal(plan.candidates.length, 500);
  assert.ok(plan.planToken.length <= 200_000);
  const applied = await route(context({ action: 'apply', confirmed: true, planToken: plan.planToken }));
  assert.deepEqual(await applied.json(), { ok: true, applied: true, deleted: 500 });
  assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS count FROM nodes').get()?.count, 0);
});
