import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import { FINGERPRINT_VERSION } from '../src/parser.ts';
import type { Env } from '../src/types.ts';

register('data:text/javascript,' + encodeURIComponent(`
  export function resolve(specifier, context, nextResolve) {
    if (specifier === 'cloudflare:workers') return {
      url: 'data:text/javascript,export class DurableObject{constructor(ctx,env){this.ctx=ctx;this.env=env}}', shortCircuit: true
    };
    if (specifier === 'cloudflare:sockets') return {
      url: 'data:text/javascript,export function connect(){throw new Error("UNEXPECTED_SOCKET_CALL")}', shortCircuit: true
    };
    return nextResolve(specifier, context);
  }
`), import.meta.url);
const { SubHubCoordinator } = await import('../src/coordinator.ts');

const origin = 'https://panel.example.invalid';
const secret = 'synthetic-source-label-session-secret-at-least-32-characters';

class MemoryD1 {
  readonly sqlite = new DatabaseSync(':memory:');
  readonly queries: string[] = [];
  constructor() {
    for (const migration of ['0001_initial', '0002_free_indexes', '0003_subscription_access']) {
      this.sqlite.exec(readFileSync(new URL(`../migrations/${migration}.sql`, import.meta.url), 'utf8'));
    }
  }
  prepare(sql: string) {
    const database = this;
    const statement = { sql, values: [] as any[],
      bind(...values: any[]) { statement.values = values; return statement; },
      async all() { return database.execute(statement); },
      async run() { return database.execute(statement); },
      async first() { return database.execute(statement).results[0] ?? null; },
    };
    return statement;
  }
  changes() { return Number(this.sqlite.prepare('SELECT total_changes() AS n').get()!.n); }
  execute(statement: { sql: string; values: any[] }) {
    this.queries.push(statement.sql);
    const before = this.changes(), results = this.sqlite.prepare(statement.sql).all(...statement.values);
    const changes = this.changes() - before;
    return { results, success: true, meta: { changes, rows_read: results.length, rows_written: changes } };
  }
  async batch(statements: Array<{ sql: string; values: any[] }>) {
    this.sqlite.exec('BEGIN');
    try { const results = statements.map(statement => this.execute(statement)); this.sqlite.exec('COMMIT'); return results; }
    catch (error) { this.sqlite.exec('ROLLBACK'); throw error; }
  }
}

function fixture(context: TestContext) {
  const db = new MemoryD1();
  context.after(() => db.sqlite.close());
  for (const [account, role] of [['admin', 'admin'], ['reader', 'user']]) db.sqlite.prepare(
    'INSERT INTO users(id,username,password_sha,role,created,session_version) VALUES(?,?,?,?,?,?)')
    .run(account, account, 'synthetic-unused', role, '2026-12-12', 'v1');
  for (const sourceId of ['source-a', 'source-b']) db.sqlite.prepare('INSERT INTO subscriptions(id,name,url,created) VALUES(?,?,?,?)')
    .run(sourceId, 'PRIVATE_SOURCE_NAME', `https://provider.example.invalid/${sourceId}?token=PRIVATE_PROVIDER_TOKEN`, '2026-12-12');
  db.sqlite.prepare('INSERT INTO settings(key,value) VALUES(?,?)').run('fingerprint_version', String(FINGERPRINT_VERSION));
  const stored = new Map<string, unknown>();
  let alarm: number | null = null;
  const state = { blockConcurrencyWhile: (work: () => Promise<void>) => work(), storage: {
    get: async (keys: string[]) => new Map(keys.filter(key => stored.has(key)).map(key => [key, structuredClone(stored.get(key))])),
    put: async (values: Record<string, unknown>) => { for (const [key, value] of Object.entries(values)) stored.set(key, structuredClone(value)); },
    getAlarm: async () => alarm, setAlarm: async (value: number) => { alarm = value; },
  } } as unknown as DurableObjectState;
  const env = { DB: db, SESSION_SECRET: secret, REMOTE_HTTP_ENABLED: 'false' } as unknown as Env;
  const request = (path: string, body?: unknown, account?: string) => {
    const headers = new Headers();
    if (account) {
      const payload = Buffer.from(JSON.stringify({ id: account, version: 'v1', exp: Date.now() + 60_000 })).toString('base64url');
      headers.set('Cookie', '__Host-subhub_panel=' + payload + '.' + createHmac('sha256', secret).update(payload).digest('hex'));
    }
    if (body !== undefined) { headers.set('Content-Type', 'application/json'); headers.set('Origin', origin); }
    return new Request(origin + path, { method: body === undefined ? 'GET' : 'POST', headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  };
  let current = new SubHubCoordinator(state, env);
  return { db, stored, request, restart: () => current = new SubHubCoordinator(state, env),
    async waitForAudit() { await (current as unknown as { auditPersistence: Promise<void> }).auditPersistence; } };
}

test('source-label API rejects anonymous and ordinary callers before source inventory reads', async context => {
  const view = fixture(context), coordinator = view.restart(), before = view.db.changes();
  for (const account of [undefined, 'reader']) for (const body of [undefined, { id: 'source-a', group: 'G', tags: [] }]) {
    assert.equal((await coordinator.fetch(view.request('/api/subs/labels', body, account))).status, account ? 403 : 401);
  }
  assert.equal(view.db.queries.some(sql => sql.includes('FROM subscriptions')), false);
  assert.equal(view.db.changes(), before);
});

test('source-label API persists normalized metadata across DO restarts without D1 mutations', async context => {
  const view = fixture(context), before = view.db.changes();
  let coordinator = view.restart();
  assert.equal((await coordinator.fetch(view.request('/api/subs/labels', { id: 'source-a', group: ' 港区 ', tags: [' cafe\u0301 ', 'café'] }, 'admin'))).status, 200);
  assert.ok(view.stored.has('source-labels'));
  coordinator = view.restart();
  const response = await coordinator.fetch(view.request('/api/subs/labels', undefined, 'admin'));
  assert.equal(response.status, 200);
  assert.match(response.headers.get('Cache-Control') || '', /no-store/);
  const data = await response.json() as { labels: Array<{ id: string; group: string; tags: string[]; updatedAt: number | null }> };
  assert.deepEqual(data.labels.map(entry => ({ ...entry, updatedAt: entry.updatedAt === null ? null : 'time' })), [
    { id: 'source-a', group: '港区', tags: ['café'], updatedAt: 'time' },
    { id: 'source-b', group: '', tags: [], updatedAt: null },
  ]);
  assert.doesNotMatch(JSON.stringify(data), /PRIVATE|https:|token=/);
  assert.equal(view.db.changes(), before);
  const timestamp = data.labels[0].updatedAt;
  assert.equal((await coordinator.fetch(view.request('/api/subs/labels', { id: 'source-a', group: '港区', tags: ['café'] }, 'admin'))).status, 200);
  const repeated = await coordinator.fetch(view.request('/api/subs/labels', undefined, 'admin'));
  assert.equal((await repeated.json() as typeof data).labels[0].updatedAt, timestamp);
  assert.equal(view.db.changes(), before);
});

test('source-label API validates fields and IDs and filters labels of deleted sources', async context => {
  const view = fixture(context), coordinator = view.restart(), before = view.db.changes();
  for (const [body, status] of [
    [{ id: 'missing', group: 'G', tags: [] }, 404],
    [{ id: 'source-a', group: 'G', tags: [], unknown: true }, 400],
    [{ id: 'source-a', group: 'G', tags: [''] }, 400],
  ] as const) assert.equal((await coordinator.fetch(view.request('/api/subs/labels', body, 'admin'))).status, status);
  assert.equal((await coordinator.fetch(view.request('/api/subs/labels?unknown=1', undefined, 'admin'))).status, 400);
  assert.equal(view.db.changes(), before);
  assert.equal((await coordinator.fetch(view.request('/api/subs/labels', { id: 'source-a', group: 'G', tags: [] }, 'admin'))).status, 200);
  view.db.sqlite.prepare('DELETE FROM subscriptions WHERE id=?').run('source-a');
  const afterDelete = view.db.changes();
  const response = await view.restart().fetch(view.request('/api/subs/labels', undefined, 'admin'));
  assert.deepEqual((await response.json() as { labels: Array<{ id: string }> }).labels.map(entry => entry.id), ['source-b']);
  assert.equal(view.db.changes(), afterDelete);
});

test('regional metadata persists across DO restart with bounded admin-only ingestion and no D1 writes', async context => {
  const view = fixture(context);
  view.db.sqlite.prepare('INSERT INTO nodes(id,name,detail,type,server,port,fingerprint,created) VALUES(?,?,?,?,?,?,?,?)')
    .run('node-a', 'PRIVATE_NODE_NAME', '{"password":"PRIVATE_PASSWORD"}', 'trojan', 'PRIVATE_SERVER', 443, 'synthetic-node-fingerprint', '2026-12-12');
  const observations = [{ nodeId: 'node-a', region: 'ap-east', observedAt: Date.now() - 1000, status: 'alive', latencyMs: 120 }];
  const before = view.db.changes();
  let coordinator = view.restart();
  for (const account of [undefined, 'reader']) {
    for (const body of [undefined, { observations }]) assert.equal(
      (await coordinator.fetch(view.request('/api/health/regional', body, account))).status, account ? 403 : 401);
  }
  assert.equal((await coordinator.fetch(view.request('/api/health/regional', { observations }, 'admin'))).status, 200);
  assert.ok(view.stored.has('regional-probes'));
  coordinator = view.restart();
  const response = await coordinator.fetch(view.request('/api/health/regional?ids=node-a', undefined, 'admin'));
  assert.equal(response.status, 200);
  const report = await response.json() as { nodes: Array<{ nodeId: string; coverage: string; regions: Array<{ region: string; latestStatus: string; latestLatencyMs: number }> }> };
  assert.equal(report.nodes.length, 1);
  assert.equal(report.nodes[0].nodeId, 'node-a');
  assert.equal(report.nodes[0].coverage, 'reported');
  assert.equal(report.nodes[0].regions[0].region, 'ap-east');
  assert.equal(report.nodes[0].regions[0].latestStatus, 'alive');
  assert.equal(report.nodes[0].regions[0].latestLatencyMs, 120);
  assert.doesNotMatch(JSON.stringify(report), /PRIVATE|password|server|name/);
  assert.equal((await coordinator.fetch(view.request('/api/health/regional', { observations: [{ ...observations[0], nodeId: 'missing' }] }, 'admin'))).status, 404);
  assert.equal((await coordinator.fetch(view.request('/api/health/regional', { observations, private: 'PRIVATE_VALUE' }, 'admin'))).status, 400);
  assert.equal(view.db.changes(), before);
});

test('audit metadata records source label and regional operations without their sensitive bodies', async context => {
  const view = fixture(context), coordinator = view.restart(), before = view.db.changes();
  assert.equal((await coordinator.fetch(view.request('/api/subs/labels', {
    id: 'source-a', group: 'PRIVATE_GROUP', tags: ['PRIVATE_TAG'],
  }, 'admin'))).status, 200);
  assert.equal((await coordinator.fetch(view.request('/api/health/regional', {
    observations: [{ nodeId: 'missing', region: 'ap-east', observedAt: Date.now() - 1000, status: 'dead', latencyMs: null }],
  }, 'admin'))).status, 404);
  await view.waitForAudit();
  for (const account of [undefined, 'reader']) assert.equal(
    (await coordinator.fetch(view.request('/api/audit', undefined, account))).status, account ? 403 : 401);
  const response = await view.restart().fetch(view.request('/api/audit', undefined, 'admin'));
  assert.equal(response.status, 200);
  const audit = await response.json() as { entries: Array<{ action: string; status: number; actor: string }> };
  assert.ok(audit.entries.some(entry => entry.action === 'POST /api/subs/labels' && entry.status === 200));
  assert.ok(audit.entries.some(entry => entry.action === 'POST /api/health/regional' && entry.status === 404));
  assert.ok(audit.entries.every(entry => entry.actor === 'admin'));
  assert.doesNotMatch(JSON.stringify(audit), /PRIVATE|source-a|missing|ap-east|https:|token=|reader/);
  assert.equal(view.db.changes(), before);
});
