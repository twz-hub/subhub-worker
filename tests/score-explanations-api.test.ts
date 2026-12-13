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
const secret = 'synthetic-score-api-secret-at-least-32-characters';

function fixture(context: TestContext) {
  const sqlite = new DatabaseSync(':memory:');
  context.after(() => sqlite.close());
  for (const migration of ['0001_initial', '0002_free_indexes', '0003_subscription_access']) {
    sqlite.exec(readFileSync(new URL(`../migrations/${migration}.sql`, import.meta.url), 'utf8'));
  }
  for (const [account, role] of [['admin', 'admin'], ['reader', 'user']]) sqlite.prepare(
    'INSERT INTO users(id,username,password_sha,role,created,session_version) VALUES(?,?,?,?,?,?)')
    .run(account, account, 'synthetic-unused', role, '2026-12-12', 'v1');
  sqlite.prepare('INSERT INTO settings(key,value) VALUES(?,?)').run('fingerprint_version', String(FINGERPRINT_VERSION));
  const history = Array.from({ length: 3 }, (_, index) => ({ t: new Date(Date.now() - 1000).toISOString(), ok: index ? 1 : 0, ms: 20 }));
  sqlite.prepare('INSERT INTO nodes(id,name,detail,type,server,port,fingerprint,history,created) VALUES(?,?,?,?,?,?,?,?,?)')
    .run('node-a', 'PRIVATE_NAME', '{"password":"PRIVATE_PASSWORD"}', 'trojan', 'PRIVATE_ENDPOINT', 443, 'fp', JSON.stringify(history), '2026-12-12');
  const queries: string[] = [];
  const changes = () => Number(sqlite.prepare('SELECT total_changes() AS n').get()!.n);
  const execute = (sql: string, values: any[]) => {
    queries.push(sql);
    const before = changes(), results = sqlite.prepare(sql).all(...values);
    return { results, success: true, meta: { changes: changes() - before, rows_read: results.length, rows_written: changes() - before } };
  };
  const db = { prepare(sql: string) {
    let values: any[] = [];
    const statement = { bind(...bindings: any[]) { values = bindings; return statement; },
      all: async () => execute(sql, values), run: async () => execute(sql, values), first: async () => execute(sql, values).results[0] ?? null };
    return statement;
  } };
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
  return { sqlite, queries, changes, stored, request, restart: () => new SubHubCoordinator(state, env) };
}

test('score APIs reject anonymous and ordinary accounts before reading or sampling health history', async context => {
  const view = fixture(context), coordinator = view.restart(), before = view.changes();
  for (const account of [undefined, 'reader']) {
    assert.equal((await coordinator.fetch(view.request('/api/health/scores', undefined, account))).status, account ? 403 : 401);
    assert.equal((await coordinator.fetch(view.request('/api/health/scores/snapshot', {}, account))).status, account ? 403 : 401);
  }
  assert.ok(view.queries.every(query => !query.includes('length(history)')));
  assert.equal(view.changes(), before);
});

test('score GET is read-only and explicit snapshots survive DO restart with hourly suppression and no D1 writes', async context => {
  const view = fixture(context), before = view.changes();
  let coordinator = view.restart();
  const get = () => coordinator.fetch(view.request('/api/health/scores?ids=node-a', undefined, 'admin'));
  const first = await get();
  assert.equal(first.status, 200);
  const result = await first.json() as any;
  assert.equal(result.nodes[0].score, 67);
  assert.equal(result.nodes[0].snapshotComparison, null);
  assert.equal(result.snapshotSummary.noBaseline, 1);
  assert.equal(result.nextCursor, null);
  assert.deepEqual(result.history.nodes[0].snapshots, []);
  const afterRead = JSON.stringify(view.stored.get('score-snapshots'));
  assert.equal((await get()).status, 200);
  assert.equal(JSON.stringify(view.stored.get('score-snapshots')), afterRead);
  const capture = () => coordinator.fetch(view.request('/api/health/scores/snapshot?ids=node-a', {}, 'admin'));
  const recorded = await capture();
  assert.equal(recorded.status, 200);
  assert.equal((await recorded.json() as any).captured, 1);
  coordinator = view.restart();
  const restored = await (await get()).json() as any;
  assert.equal(restored.history.nodes[0].snapshots.length, 1);
  assert.equal(restored.history.nodes[0].snapshots[0].score, 67);
  assert.equal((await (await capture()).json() as any).captured, 0);
  assert.equal((await coordinator.fetch(view.request('/api/health/scores/snapshot', { unknown: true }, 'admin'))).status, 400);
  assert.doesNotMatch(JSON.stringify(restored), /PRIVATE|password|server/);
  assert.equal(view.changes(), before);
});

test('administrator score pages compare only selected nodes across restart and reuse cached observations', async context => {
  context.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-13T12:00:00Z') });
  const view = fixture(context);
  view.sqlite.prepare('INSERT INTO nodes(id,name,detail,type,server,port,fingerprint,history,created) VALUES(?,?,?,?,?,?,?,?,?)')
    .run('node-b', 'PRIVATE_NAME', '{}', 'trojan', 'PRIVATE_ENDPOINT', 443, 'fp-b', '[]', '2026-12-12');
  const earlier = Date.now() - 3_600_000;
  const snapshots = ['deleted-node', 'node-a', 'node-b'].map(nodeId => ({ nodeId, score: 100, samples: 3,
    coverage: 'measured', at: earlier, observedThrough: earlier, windowDays: 7 }));
  view.stored.set('score-snapshots', { version: 1, snapshots });
  const before = view.changes();
  let coordinator = view.restart();
  const page = async (path: string) => {
    const response = await coordinator.fetch(view.request(path, undefined, 'admin'));
    assert.equal(response.status, 200);
    return await response.json() as any;
  };
  const first = await page('/api/v1/health/scores?limit=1');
  assert.equal(first.nextCursor, 'node-a');
  assert.equal(first.snapshotSummary.lower, 1);
  assert.equal(first.nodes[0].snapshotComparison.scoreDelta, -33);
  assert.doesNotMatch(JSON.stringify(first), /node-b|deleted-node|PRIVATE/);
  const cached = await page('/api/health/scores?limit=1');
  assert.deepEqual(cached.nodes, first.nodes);
  assert.equal(view.queries.filter(query => query.includes('length(history)')).length, 1);
  coordinator = view.restart();
  const second = await page(`/api/health/scores?limit=1&after=${first.nextCursor}`);
  assert.equal(second.nextCursor, null);
  assert.equal(second.snapshotSummary.noLongerScored, 1);
  assert.equal(second.nodes[0].snapshotComparison.scoreDelta, null);
  assert.doesNotMatch(JSON.stringify(second), /node-a|deleted-node|PRIVATE/);
  const different = await page('/api/health/scores?ids=node-b&days=14');
  assert.equal(different.snapshotSummary.noBaseline, 1);
  assert.equal(different.nodes[0].snapshotComparison, null);
  assert.deepEqual(view.stored.get('score-snapshots'), { version: 1, snapshots });
  assert.equal(view.changes(), before);
});
