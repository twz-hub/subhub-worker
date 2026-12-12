import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import { parse } from 'yaml';
import { FINGERPRINT_VERSION } from '../src/parser';
import type { Env } from '../src/types';

register('data:text/javascript,' + encodeURIComponent(`
  export function resolve(specifier, context, nextResolve) {
    if (specifier === 'cloudflare:workers') return { url: 'data:text/javascript,export class DurableObject{constructor(ctx,env){this.ctx=ctx;this.env=env}}', shortCircuit: true };
    if (specifier === 'cloudflare:sockets') return { url: 'data:text/javascript,export function connect(){throw new Error("UNEXPECTED_EGRESS")}', shortCircuit: true };
    return nextResolve(specifier, context);
  }
`), import.meta.url);
const { SubHubCoordinator } = await import('../src/coordinator');
const origin = 'https://expansion.example.invalid';
const secret = 'synthetic-expansion-secret-at-least-32-characters';
const token = 'sk-' + 'a'.repeat(32);

function fixture(context: TestContext) {
  const sqlite = new DatabaseSync(':memory:');
  context.after(() => sqlite.close());
  for (const migration of ['0001_initial', '0002_free_indexes', '0003_subscription_access', '0004_subscription_content_hash', '0005_backup_integrity']) {
    sqlite.exec(readFileSync(new URL(`../migrations/${migration}.sql`, import.meta.url), 'utf8'));
  }
  for (const [account, role] of [['admin', 'admin'], ['reader', 'user']]) sqlite.prepare(
    'INSERT INTO users(id,username,password_sha,role,created,session_version) VALUES(?,?,?,?,?,?)')
    .run(account, account, 'unused', role, '', 'v1');
  sqlite.prepare('INSERT INTO settings(key,value) VALUES(?,?)').run('fingerprint_version', JSON.stringify(FINGERPRINT_VERSION));
  for (const [nodeId, country, group] of [['node-us', 'US', ''], ['node-jp', 'JP', 'manual']]) {
    const detail = { type: 'trojan', server: nodeId + '.private.invalid', port: 443, password: 'PRIVATE_PASSWORD', tls: true };
    sqlite.prepare('INSERT INTO nodes(id,name,detail,type,server,port,fingerprint,country,node_group,created) VALUES(?,?,?,?,?,?,?,?,?,?)')
      .run(nodeId, nodeId, JSON.stringify(detail), 'trojan', detail.server, 443, nodeId, country, group, '');
  }
  sqlite.prepare('INSERT INTO tokens(id,token,created) VALUES(?,?,?)').run('export-token', token, '');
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
  return { queries, changes, stored, restart() { coordinator = new SubHubCoordinator(state, env); },
    call(path: string, account?: string, body?: unknown, requestOrigin = origin) {
      const headers = new Headers({ Origin: requestOrigin });
      if (account) {
        const payload = Buffer.from(JSON.stringify({ id: account, version: 'v1', exp: Date.now() + 60_000 })).toString('base64url');
        headers.set('Cookie', '__Host-subhub_panel=' + payload + '.' + createHmac('sha256', secret).update(payload).digest('hex'));
      }
      if (body !== undefined) headers.set('Content-Type', 'application/json');
      return coordinator.fetch(new Request(origin + path, { method: body === undefined ? 'GET' : 'POST', headers,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }) }));
    } };
}

test('expansion APIs preserve administrator authorization on legacy and v1 aliases before inventory reads', async context => {
  const view = fixture(context), before = view.changes();
  for (const prefix of ['/api', '/api/v1']) for (const path of ['/protocols/matrix', '/health/budget', '/version', '/distribution/groups']) {
    for (const account of [undefined, 'reader']) assert.equal((await view.call(prefix + path, account)).status, account ? 403 : 401);
  }
  assert.equal(view.changes(), before);
  assert.ok(view.queries.every(query => !query.includes('FROM nodes')));
});

test('versioned matrix and budget are bounded read-only reports without connection fields', async context => {
  const view = fixture(context), before = view.changes();
  const matrixResponse = await view.call('/api/v1/protocols/matrix', 'admin');
  assert.equal(matrixResponse.status, 200);
  assert.equal(matrixResponse.headers.get('X-Subhub-API-Version'), '1');
  const matrix = await matrixResponse.json() as any;
  assert.equal(matrix.version, 1);
  assert.equal(matrix.clientRuntimeVerified, false);
  assert.equal(matrix.protocols.length, 12);
  const budget = await (await view.call('/api/v1/health/budget', 'admin')).json() as any;
  assert.equal(budget.policy.node_count, 2);
  assert.equal(budget.projection.nodeCount, 2);
  assert.ok(budget.projection.dailyAllowance <= 20_000);
  const version = await (await view.call('/api/v1/version', 'admin')).json() as any;
  assert.deepEqual(version.supported, [1]);
  assert.doesNotMatch(JSON.stringify({ matrix, budget, version }), /PRIVATE_PASSWORD|private\.invalid|session_version/);
  assert.equal((await view.call('/api/v1/health/budget?nodes=5000', 'admin')).status, 400);
  assert.equal((await view.call('/api/v2/health/budget', 'admin')).status, 404);
  assert.equal(view.changes(), before);
});

test('smart grouping policy survives restart, preserves manual groups and never mutates D1', async context => {
  const view = fixture(context), before = view.changes();
  const initial = await (await view.call('/api/distribution/groups', 'admin')).json() as any;
  assert.equal(initial.policy.enabled, false);
  const policy = { version: 1, enabled: true, dimension: 'country' };
  assert.equal((await view.call('/api/v1/distribution/groups', 'admin', { policy }, 'https://foreign.invalid')).status, 403);
  assert.equal((await view.call('/api/v1/distribution/groups', 'admin', { policy })).status, 200);
  view.restart();
  assert.deepEqual((await (await view.call('/api/distribution/groups', 'admin')).json() as any).policy, policy);
  const response = await view.call('/api/v1/export/yaml', 'admin');
  assert.equal(response.status, 200);
  const config = parse(await response.text());
  const groups = config['proxy-groups'].map((group: any) => group.name);
  assert.ok(groups.includes('智能 · US'));
  assert.ok(groups.includes('🏷️ manual'));
  assert.ok(!groups.includes('智能 · JP'));
  assert.equal((await view.call('/api/distribution/groups', 'admin', { policy: { ...policy, dimension: 'secret' } })).status, 400);
  assert.equal((await view.call('/api/distribution/groups', 'admin', { policy, extra: true })).status, 400);
  assert.equal(view.changes(), before);
});
