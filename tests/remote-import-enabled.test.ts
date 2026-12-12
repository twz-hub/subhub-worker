import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import type { Env } from '../src/types.ts';
import { ApplicationCache } from '../src/cloud-runtime.ts';
import { createSchedulerState, runScheduledStep } from '../src/scheduler.ts';
import { syntheticEgress } from './helpers/synthetic-egress.ts';

register('data:text/javascript,' + encodeURIComponent(`
  export function resolve(specifier, context, nextResolve) {
    if (specifier === 'cloudflare:sockets') return {
      url: 'data:text/javascript,export function connect(){throw new Error("UNEXPECTED_SOCKET_CALL")}', shortCircuit: true
    };
    return nextResolve(specifier, context);
  }
`), import.meta.url);
const { applicationFetch } = await import('../src/application.ts');

const ORIGIN = 'http://127.0.0.1:8798';
const FEED = 'https://provider.example.invalid/feed?token=synthetic-only';
const CONTENT = 'trojan://synthetic-a@alpha.example.invalid:443#alpha\n' +
  'trojan://synthetic-b@beta.example.invalid:443#beta';
const TRAFFIC = { upload: 20, download: 30, total: 1000 };

function serializedRuntime(env: Env) {
  const cache = new ApplicationCache();
  env.CLOUD = {
    dataWriteSerialized: true,
    memo: (key, ttl, load) => cache.memo(key, ttl, load),
    invalidate: key => key ? cache.delete(key) : cache.clear(),
    status: () => ({}), reserveHealthQueue: async () => {},
  };
}

test('manual source imports save traffic and identical body syncs perform zero D1 writes in the coordinator', async t => {
  const view = await fixture(t);
  view.env.REMOTE_HTTP_ENABLED = 'false';
  serializedRuntime(view.env);
  const imported = await view.request('/api/nodes/import', { mode: 'text', value: CONTENT, source_url: FEED,
    subscription_userinfo: 'upload=20;download=30;total=1000' });
  assert.equal(imported.status, 200);
  const subId = imported.data.sub_id;
  assert.ok(subId);
  const source = view.database.db.prepare('SELECT * FROM subscriptions WHERE id=?').get(subId)!;
  assert.deepEqual(JSON.parse(String(source.traffic)), TRAFFIC);
  const before = view.database.db.prepare('SELECT total_changes() AS n').get()!.n;
  const synced = await view.request('/api/subs/sync', { id: subId, value: CONTENT, subscription_userinfo: 'upload=30;download=40;total=1000' });
  assert.equal(synced.status, 200);
  assert.equal(synced.data.unchanged, true);
  assert.equal(view.database.db.prepare('SELECT total_changes() AS n').get()!.n, before);
  assert.deepEqual(view.calls(), { dns: 0, upstream: 0 });
  const renamed = await view.request('/api/subs/sync', { id: subId, value: CONTENT.replace('#alpha', '#renamed-alpha') });
  assert.equal(renamed.status, 200);
  assert.equal(renamed.data.added, 0);
  assert.equal(view.database.db.prepare("SELECT COUNT(*) AS n FROM nodes WHERE name='renamed-alpha'").get()!.n, 1);
  await view.request('/api/nodes/clear', {});
  const reimported = await view.request('/api/subs/sync', { id: subId, value: CONTENT });
  assert.equal(reimported.data.added, 2, 'clear must invalidate the old content digest');
});

test('scheduler persists source cooldowns without D1 writes and rotates after unchanged and failed fetches', async t => {
  const view = await fixture(t);
  serializedRuntime(view.env);
  const imported = await view.request('/api/nodes/import', { mode: 'text', value: CONTENT, source_url: FEED });
  const firstId = imported.data.sub_id;
  const second = await view.request('/api/nodes/import', { mode: 'text', value: CONTENT, source_url: 'https://other.example.invalid/feed' });
  const secondId = '__proto__';
  view.database.db.prepare('UPDATE subscriptions SET id=? WHERE id=?').run(secondId, second.data.sub_id);
  view.database.db.prepare("UPDATE subscriptions SET last_sync='2020-01-01'").run();
  view.database.db.prepare("INSERT INTO settings(key,value) VALUES('auto_sync_min','60')").run();
  view.env.CLOUD!.invalidate();
  const start = Date.now();
  let state = createSchedulerState(start);
  for (const phase of Object.keys(state.due) as Array<keyof typeof state.due>) state.due[phase] = start + 86_400_000;
  state.due.sync = start;
  const before = view.database.db.prepare('SELECT total_changes() AS n').get()!.n;
  const first = await runScheduledStep(view.env, state, { nowMs: start });
  const attemptedId = Object.keys(first.state.syncAttempts!)[0];
  assert.ok([firstId, secondId].includes(attemptedId));
  state = JSON.parse(JSON.stringify(first.state));
  state.due.sync = start + 60_000;
  const next = await runScheduledStep(view.env, state, { nowMs: start + 60_000 });
  assert.deepEqual(new Set(Object.keys(next.state.syncAttempts!)), new Set([firstId, secondId]));
  assert.equal(next.state.syncAttempts![attemptedId], start);
  assert.equal(view.database.db.prepare('SELECT total_changes() AS n').get()!.n, before);
});

class MemoryD1 {
  readonly db = new DatabaseSync(':memory:');

  constructor() {
    for (const migration of ['0001_initial', '0002_free_indexes', '0003_subscription_access', '0004_subscription_content_hash']) {
      this.db.exec(readFileSync(new URL('../migrations/' + migration + '.sql', import.meta.url), 'utf8'));
    }
    this.db.prepare('INSERT INTO settings(key,value) VALUES(?,?)').run('fingerprint_version', '2');
  }

  prepare(sql: string) {
    const execute = (values: any[]) => {
      const statement = this.db.prepare(sql);
      if (statement.columns().length) return { results: statement.all(...values), success: true, meta: { changes: 0 } };
      return { results: [], success: true, meta: { changes: Number(statement.run(...values).changes) } };
    };
    let values: any[] = [];
    return {
      bind(...args: any[]) { values = args; return this; },
      all: async () => execute(values),
      first: async () => execute(values).results[0] ?? null,
      run: async () => execute(values),
    };
  }

  async batch(statements: Array<{ all: () => Promise<unknown> }>) {
    this.db.exec('BEGIN');
    try {
      const results = [];
      for (const statement of statements) results.push(await statement.all());
      this.db.exec('COMMIT');
      return results;
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }

  inventory() {
    return {
      nodes: this.db.prepare('SELECT * FROM nodes ORDER BY id').all(),
      subscriptions: this.db.prepare('SELECT * FROM subscriptions ORDER BY id').all(),
    };
  }
}

async function fixture(t: TestContext, content = CONTENT) {
  const database = new MemoryD1();
  t.after(() => database.db.close());
  const env = { DB: database, REMOTE_HTTP_ENABLED: 'true', EGRESS: syntheticEgress,
    SESSION_SECRET: 'synthetic-remote-import-session-only-abcdefghijklmnopqrstuvwxyz' } as unknown as Env;
  const cookies = new Map<string, string>();
  for (const role of ['admin', 'user']) {
    database.db.prepare('INSERT INTO users(id,username,password_sha,role,created,session_version) VALUES(?,?,?,?,?,?)')
      .run(role, 'qa_' + role, 'unused', role, '2026-12-01', 'synthetic-version');
    const payload = Buffer.from(JSON.stringify({ id: role, version: 'synthetic-version', exp: Date.now() + 600_000 })).toString('base64url');
    const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(env.SESSION_SECRET!), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const signature = [...new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(payload)))]
      .map(value => value.toString(16).padStart(2, '0')).join('');
    cookies.set(role, 'subhub_panel=' + payload + '.' + signature);
  }
  let dnsCalls = 0, upstreamCalls = 0;
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, options?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    assert.equal(options?.redirect, 'manual');
    if (url.origin === 'https://cloudflare-dns.com' && url.pathname === '/dns-query') {
      assert.equal(url.searchParams.get('name'), 'provider.example.invalid');
      assert.ok(['A', 'AAAA'].includes(url.searchParams.get('type') || ''));
      dnsCalls++;
      return Response.json({ Status: 0, Answer: url.searchParams.get('type') === 'A'
        ? [{ type: 1, data: '93.184.216.34' }] : [] });
    }
    assert.equal(url.href, FEED, 'all upstream requests must remain inside the synthetic transport');
    upstreamCalls++;
    return new Response(content, { headers: { 'subscription-userinfo': 'upload=20;download=30;total=1000' } });
  });
  const request = async (path: string, body?: unknown, role = 'admin') => {
    const headers = new Headers();
    if (cookies.has(role)) headers.set('Cookie', cookies.get(role)!);
    if (body !== undefined) { headers.set('Content-Type', 'application/json'); headers.set('Origin', ORIGIN); }
    const response = await applicationFetch(new Request(ORIGIN + path, { method: body === undefined ? 'GET' : 'POST', headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }) }), env);
    return { status: response.status, data: await response.json() as Record<string, any> };
  };
  return { database, env, request, calls: () => ({ dns: dnsCalls, upstream: upstreamCalls }) };
}

test('enabled URL preview and import retain source grouping, traffic and duplicate protection', async t => {
  const view = await fixture(t);
  const payload = { mode: 'sub', value: FEED, name: 'Synthetic URL feed' };
  const before = view.database.inventory();
  const runtime = await view.request('/api/runtime');
  assert.equal(runtime.status, 200);
  assert.equal(runtime.data.runtime.remote_http_enabled, true);

  const preview = await view.request('/api/nodes/preview-import', payload);
  assert.equal(preview.status, 200);
  assert.equal(preview.data.count, 2);
  assert.equal(preview.data.new_count, 2);
  assert.equal(preview.data.dup_count, 0);
  assert.deepEqual(preview.data.traffic, TRAFFIC);
  assert.deepEqual(view.database.inventory(), before, 'preview must not create nodes or a saved source');

  const imported = await view.request('/api/nodes/import', payload);
  assert.equal(imported.status, 200);
  assert.equal(imported.data.added, 2);
  assert.equal(imported.data.skipped, 0);
  assert.equal(imported.data.sub_name, payload.name);
  const inventory = view.database.inventory();
  assert.equal(inventory.nodes.length, 2);
  assert.equal(inventory.subscriptions.length, 1);
  const subscription = inventory.subscriptions[0];
  assert.equal(subscription.id, imported.data.sub_id);
  assert.equal(subscription.url, FEED);
  assert.equal(subscription.name, payload.name);
  assert.deepEqual(JSON.parse(String(subscription.traffic)), TRAFFIC);
  assert.deepEqual(JSON.parse(String(subscription.node_ids)).sort(), inventory.nodes.map(node => node.id).sort());
  assert.ok(inventory.nodes.every(node => node.source === 'sub:' + subscription.id));
  const generated = await view.request('/api/preview');
  assert.equal(generated.status, 200);
  assert.ok(generated.data.groups.some((group: { name: string }) => group.name === imported.data.group));

  const repeatedPreview = await view.request('/api/nodes/preview-import', payload);
  assert.equal(repeatedPreview.status, 200);
  assert.equal(repeatedPreview.data.new_count, 0);
  assert.equal(repeatedPreview.data.dup_count, 2);
  assert.equal((await view.request('/api/nodes/import', payload)).status, 409);
  assert.deepEqual(view.database.inventory(), inventory);
  assert.deepEqual(view.calls(), { dns: 8, upstream: 4 });
});

test('enabled URL preview reports an invalid feed and confirmation preserves inventory', async t => {
  const view = await fixture(t, 'trojan://synthetic@invalid.example.invalid:invalid#invalid');
  const payload = { mode: 'sub', value: FEED, name: 'Invalid synthetic source' };
  const before = view.database.inventory();
  const preview = await view.request('/api/nodes/preview-import', payload);
  assert.equal(preview.status, 200);
  assert.equal(preview.data.count, 0);
  assert.ok(preview.data.errors.length > 0);
  const imported = await view.request('/api/nodes/import', payload);
  assert.equal(imported.status, 400);
  assert.equal(imported.data.ok, false);
  assert.deepEqual(view.database.inventory(), before);
  assert.deepEqual(view.calls(), { dns: 4, upstream: 2 });
});

for (const remote of [false, true]) test(`partial source import is rejected before saving a body hash (${remote ? 'remote URL' : 'manual body with remote HTTP disabled'})`, async t => {
  const content = CONTENT + '\ntrojan://synthetic@invalid.example.invalid:invalid#invalid';
  const view = await fixture(t, content);
  serializedRuntime(view.env);
  view.env.REMOTE_HTTP_ENABLED = remote ? 'true' : 'false';
  const payload = remote ? { mode: 'sub', value: FEED }
    : { mode: 'text', value: content, source_url: FEED, subscription_userinfo: 'upload=20;download=30;total=1000' };
  const before = view.database.inventory();
  const writes = view.database.db.prepare('SELECT total_changes() AS n').get()!.n;
  const preview = await view.request('/api/nodes/preview-import', payload);
  assert.equal(preview.status, 200);
  assert.equal(preview.data.count, 2);
  assert.equal(preview.data.errors.length, 1);
  const imported = await view.request('/api/nodes/import', payload);
  assert.equal(imported.status, 400);
  assert.match(imported.data.error, /未能完整解析.*取消导入/);
  assert.deepEqual(view.database.inventory(), before);
  assert.equal(view.database.db.prepare('SELECT total_changes() AS n').get()!.n, writes);
  assert.deepEqual(view.calls(), remote ? { dns: 4, upstream: 2 } : { dns: 0, upstream: 0 });
  if (!remote) {
    const batch = await view.request('/api/nodes/import', { mode: 'text', value: content });
    assert.equal(batch.status, 200);
    assert.equal(batch.data.added, 2);
    assert.equal(batch.data.errors.length, 1);
    assert.equal(view.database.db.prepare('SELECT COUNT(*) AS n FROM subscriptions').get()!.n, 0);
  }
});

test('enabled remote HTTP remains administrator-only before DNS or upstream requests', async t => {
  const view = await fixture(t);
  const before = view.database.inventory();
  const routes = [
    ['/api/nodes/preview-import', { mode: 'sub', value: FEED }],
    ['/api/nodes/import', { mode: 'sub', value: FEED }],
    ['/api/subs/sync', { id: 'synthetic-source' }],
    ['/api/clash/sync', {}],
  ] as const;
  for (const [role, status] of [['user', 403], ['anonymous', 401]] as const) {
    for (const [path, payload] of routes) {
      const response = await view.request(path, payload, role);
      assert.equal(response.status, status, role + ' ' + path);
      assert.equal(response.data.ok, false);
      if (role === 'user') assert.equal(response.data.need_admin, true);
    }
  }
  assert.deepEqual(view.calls(), { dns: 0, upstream: 0 });
  assert.deepEqual(view.database.inventory(), before);
});

test('missing egress rejects remote preview and import before DNS without changing inventory', async t => {
  const view = await fixture(t);
  delete view.env.EGRESS;
  const before = view.database.inventory();
  for (const path of ['/api/nodes/preview-import', '/api/nodes/import']) {
    const response = await view.request(path, { mode: 'sub', value: FEED });
    assert.equal(response.status, 400);
    assert.match(response.data.error, /安全出站服务未配置/);
  }
  assert.deepEqual(view.calls(), { dns: 0, upstream: 0 });
  assert.deepEqual(view.database.inventory(), before);
});

test('egress rejection preserves remote import inventory and never falls back to global target fetch', async t => {
  const view = await fixture(t);
  let egressCalls = 0;
  view.env.EGRESS = { async fetch() { egressCalls++; throw new Error('synthetic-gateway-block-private-target'); } };
  const before = view.database.inventory();
  for (const path of ['/api/nodes/preview-import', '/api/nodes/import']) {
    const response = await view.request(path, { mode: 'sub', value: FEED });
    assert.equal(response.status, 400);
    assert.match(response.data.error, /无法连接远程服务或请求超时/);
    assert.doesNotMatch(response.data.error, /synthetic-gateway/);
  }
  assert.equal(egressCalls, 2);
  assert.deepEqual(view.calls(), { dns: 4, upstream: 0 });
  assert.deepEqual(view.database.inventory(), before);
});
