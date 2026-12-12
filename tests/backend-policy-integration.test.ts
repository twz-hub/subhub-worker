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
    if (specifier === 'cloudflare:workers') return {url:'data:text/javascript,export class DurableObject{constructor(ctx,env){this.ctx=ctx;this.env=env}}',shortCircuit:true};
    if (specifier === 'cloudflare:sockets') return {url:'data:text/javascript,export function connect(){throw new Error("UNEXPECTED_EGRESS")}',shortCircuit:true};
    return nextResolve(specifier, context);
  }
`), import.meta.url);
const { SubHubCoordinator } = await import('../src/coordinator');
const origin = 'https://backend-policy.example.invalid';
const secret = 'synthetic-backend-policy-secret-at-least-32-characters';
const paths = ['/subs/quality', '/nodes/dedup-preview', '/nodes/dedup-plan-v2', '/export/compatibility',
  '/distribution/template', '/config/history', '/usage'];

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
  for (const [nodeId, country, marker] of [['node-us', 'US', 'a'], ['node-jp', 'JP', 'b']]) {
    const detail = { type: 'trojan', server: 'endpoint.private.invalid', port: 443, password: 'PRIVATE_PASSWORD_' + marker, tls: true };
    sqlite.prepare('INSERT INTO nodes(id,name,detail,type,server,port,fingerprint,country,created) VALUES(?,?,?,?,?,?,?,?,?)')
      .run(nodeId, nodeId, JSON.stringify(detail), 'trojan', detail.server, 443, marker.repeat(64), country, '2026-12-01');
  }
  sqlite.prepare('INSERT INTO subscriptions(id,name,url,created) VALUES(?,?,?,?)')
    .run('source-a', 'PRIVATE_SOURCE_NAME', 'https://source.private.invalid/PRIVATE_TOKEN', '2026-12-01');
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

test('backend policy APIs authorize legacy and v1 aliases before reading inventory or storing policy', async context => {
  const view = fixture(context), before = view.changes();
  for (const prefix of ['/api', '/api/v1']) for (const path of paths) {
    for (const account of [undefined, 'reader']) assert.equal((await view.call(prefix + path, account)).status, account ? 403 : 401);
  }
  for (const path of ['/api/distribution/template', '/api/config/rollback', '/api/alerts/channels/preview']) {
    for (const account of [undefined, 'reader']) assert.equal((await view.call(path, account, {})).status, account ? 403 : 401);
  }
  for (const account of [undefined, 'reader']) assert.equal((await view.call('/api/subs/failover/preview', account, { policy: {} })).status, account ? 403 : 401);
  assert.ok(view.queries.every(query => !/FROM (nodes|subscriptions)/.test(query)));
  assert.equal(view.changes(), before);
});

test('new second-phase preview routes remain administrator-only, bounded and non-mutating', async context => {
  const view = fixture(context), before = view.changes();
  for (const path of ['/api/subs/failover/preview', '/api/alerts/channels/preview']) {
    assert.equal((await view.call(path, undefined, path.endsWith('failover/preview') ? { policy: {
      version: 1, enabled: false, groups: [], minAttempts: 3, maxFailureRate: 0.5, maxStaleSeconds: 3600, cooldownSeconds: 600,
    } } : { policy: { version: 1, enabled: false, channels: [] }, events: [] })).status, 401);
    assert.equal((await view.call(path, 'reader', path.endsWith('failover/preview') ? { policy: {
      version: 1, enabled: false, groups: [], minAttempts: 3, maxFailureRate: 0.5, maxStaleSeconds: 3600, cooldownSeconds: 600,
    } } : { policy: { version: 1, enabled: false, channels: [] }, events: [] })).status, 403);
  }
  const failover = await view.call('/api/v1/subs/failover/preview', 'admin', { policy: {
    version: 1, enabled: true, groups: [{ id: 'main', primarySourceId: 'source-a', backupSourceIds: ['source-b'] }],
    minAttempts: 3, maxFailureRate: 0.5, maxStaleSeconds: 3600, cooldownSeconds: 600,
  } });
  assert.equal(failover.status, 200);
  assert.equal((await failover.json() as any).automaticSwitching, false);
  const alert = await view.call('/api/alerts/channels/preview', 'admin', { policy: { version: 1, enabled: true, channels: [{
    id: 'ops', kind: 'webhook', enabled: true, priority: 1, codes: ['WORKER_UNAVAILABLE'], dedupeSeconds: 60,
    suppressSeconds: 300, endpoint: 'https://hooks.invalid/private-token',
  }] }, events: [{ code: 'WORKER_UNAVAILABLE', fingerprint: 'a'.repeat(64) }] });
  const alertBody = await alert.json() as any;
  assert.equal(alert.status, 200);
  assert.equal(alertBody.notifications, 1);
  assert.doesNotMatch(JSON.stringify(alertBody), /hooks\.invalid|private-token|a{64}/);
  assert.equal(view.changes(), before);
});

test('export template changes invalidate format cache and rollback survives restart without D1 writes', async context => {
  const view = fixture(context), before = view.changes();
  const original = await view.call('/api/export/yaml', 'admin');
  const originalConfig = parse(await original.text());
  assert.equal(originalConfig.proxies.length, 2);
  const initial = await (await view.call('/api/config/history', 'admin')).json() as any;
  assert.equal(initial.revision, 0);
  const policy = { version: 1, enabled: true, target: 'clash', includeCountries: ['US'], includeProtocols: ['trojan'], namePrefix: 'Template · ' };
  assert.equal((await view.call('/api/distribution/template', 'admin', { policy }, 'https://foreign.invalid')).status, 403);
  assert.equal((await view.call('/api/v1/distribution/template', 'admin', { policy })).status, 200);
  const rendered = await view.call('/api/export/yaml', 'admin');
  const config = parse(await rendered.text());
  assert.equal(config.proxies.length, 1);
  assert.equal(config.proxies[0].name, 'Template · node-us');
  assert.notEqual(rendered.headers.get('ETag'), original.headers.get('ETag'));
  const history = await (await view.call('/api/config/history', 'admin')).json() as any;
  assert.equal(history.revision, 1);
  assert.doesNotMatch(JSON.stringify(history), /namePrefix|PRIVATE|password|private\.invalid/);
  assert.equal((await view.call('/api/distribution/template', 'admin', { policy })).status, 200);
  assert.equal((await (await view.call('/api/config/history', 'admin')).json() as any).revision, 1);
  view.restart();
  assert.deepEqual((await (await view.call('/api/distribution/template', 'admin')).json() as any).policy, policy);
  assert.equal((await view.call('/api/config/rollback', 'admin', { targetRevision: 0, expectedRevision: 0 })).status, 400);
  assert.equal((await view.call('/api/config/rollback', 'admin', { targetRevision: 0, expectedRevision: 1 })).status, 200);
  view.restart();
  const restored = await view.call('/api/export/yaml', 'admin');
  assert.deepEqual(parse(await restored.text()), originalConfig);
  assert.equal(restored.headers.get('ETag'), original.headers.get('ETag'));
  assert.equal((await (await view.call('/api/config/history', 'admin')).json() as any).revision, 2);
  assert.equal((await view.call('/api/distribution/template', 'admin', { policy: { ...policy, namePrefix: '\u0000' } })).status, 400);
  assert.equal((await view.call('/api/config/rollback', 'admin', { targetRevision: 0, expectedRevision: 2, secret: 'PRIVATE' })).status, 400);
  assert.equal(view.changes(), before);
});

test('source prediction, dedup plans, export diagnostics and usage reports expose bounded data without credentials', async context => {
  const view = fixture(context), before = view.changes();
  for (const path of ['/api/v1/subs/quality', '/api/v1/nodes/dedup-preview', '/api/v1/nodes/dedup-plan-v2', '/api/v1/export/compatibility', '/api/v1/usage']) {
    const response = await view.call(path, 'admin');
    assert.equal(response.status, 200, path);
    assert.equal(response.headers.get('X-Subhub-API-Version'), '1');
    const payload = await response.json() as any;
    assert.equal(payload.ok, true);
    assert.doesNotMatch(JSON.stringify(payload), /PRIVATE|private\.invalid|session_version|fingerprint|endpointFingerprint/);
  }
  const preview = await (await view.call('/api/nodes/dedup-preview', 'admin')).json() as any;
  assert.equal(preview.counts.nodes, 2);
  assert.equal(preview.conflicts.length, 1);
  assert.deepEqual(preview.conflicts[0].ids, ['node-jp', 'node-us']);
  const dedupPlan = await (await view.call('/api/nodes/dedup-plan-v2', 'admin')).json() as any;
  assert.equal(dedupPlan.metrics.inventoryNodeCount, 2);
  assert.equal(dedupPlan.scope, 'complete_bounded_inventory_dedup_plan');
  const compatibility = await (await view.call('/api/export/compatibility', 'admin')).json() as any;
  assert.equal(compatibility.nodes.length, 2);
  assert.deepEqual(compatibility.formats, ['clash', 'mihomo', 'singbox', 'links', 'base64']);
  const quality = await (await view.call('/api/subs/quality', 'admin')).json() as any;
  assert.deepEqual(quality.sources.map((source: any) => source.sourceId), ['source-a']);
  assert.equal(quality.sources[0].status, 'unknown');
  assert.equal(quality.sources[0].score, null);
  const usage = await (await view.call('/api/usage?days=30', 'admin')).json() as any;
  assert.equal(usage.scope, 'this_application_observed');
  assert.equal(usage.coverage.requests, 'coordinator_dispatched_only');
  assert.equal(usage.coverage.d1, 'metered_database_only');
  assert.equal(usage.coverage.requestedDays, 30);
  assert.ok(usage.days.length <= 30);
  assert.equal(usage.totals.rows_written, 0);
  for (const query of ['days=0', 'days=31', 'days=1&days=2', 'token=PRIVATE']) {
    assert.equal((await view.call('/api/usage?' + query, 'admin')).status, 400);
  }
  assert.equal(view.changes(), before);
});


test('phase 12 advisory APIs are authenticated, bounded and read-only', async context => {
  const view = fixture(context), before = view.changes();
  for (const path of ['/api/nodes/dedup-plan-v2', '/api/export/compatibility']) {
    const response = await view.call(path, 'admin');
    assert.equal(response.status, 200, path);
    const payload = await response.json() as any;
    assert.equal(payload.ok, true);
    assert.doesNotMatch(JSON.stringify(payload), /PRIVATE|private\.invalid|PRIVATE_PASSWORD|endpointFingerprint|fingerprint/);
  }
  const policy = { version: 1, enabled: true, groups: [{ id: 'primary', primarySourceId: 'source-a', backupSourceIds: [] }],
    minAttempts: 3, maxFailureRate: 0.5, maxStaleSeconds: 3600, cooldownSeconds: 300 };
  const failover = await view.call('/api/subs/failover/preview', 'admin', { policy });
  assert.equal(failover.status, 200);
  const report = await failover.json() as any;
  assert.equal(report.automaticSwitching, false);
  assert.equal(report.decisions[0].status, 'held');
  assert.doesNotMatch(JSON.stringify(report), /PRIVATE|private\.invalid|https?:\/\//);
  assert.equal((await view.call('/api/nodes/dedup-plan-v2?limit=501', 'admin')).status, 400);
  assert.equal((await view.call('/api/export/compatibility?format=surge', 'admin')).status, 400);
  assert.equal((await view.call('/api/subs/failover/preview', 'admin', { policy: { ...policy, secret: 'PRIVATE' } })).status, 400);
  assert.equal(view.changes(), before);
});
