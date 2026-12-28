import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import { fetchSubscription } from '../src/fetch.ts';
import { clashStatus, syncClash } from '../src/clash.ts';
import { backupPayload, syncSubscription } from '../src/store.ts';
import { restoreBackup } from '../src/backups.ts';
import type { Env } from '../src/types.ts';

register('data:text/javascript,' + encodeURIComponent(`
  export function resolve(specifier, context, nextResolve) {
    if (specifier === 'cloudflare:sockets') return {
      url: 'data:text/javascript,export function connect(){throw new Error("UNEXPECTED_SOCKET_CALL")}', shortCircuit: true
    };
    return nextResolve(specifier, context);
  }
`), import.meta.url);
const { applicationFetch } = await import('../src/application.ts');

class MemoryD1 {
  readonly db = new DatabaseSync(':memory:');
  constructor() { this.db.exec(readFileSync(new URL('../migrations/0001_initial.sql', import.meta.url), 'utf8')); }
  prepare(sql: string) {
    const execute = (values: any[]) => {
      const statement = this.db.prepare(sql);
      const results = statement.columns().length ? statement.all(...values) : [];
      const changes = statement.columns().length ? 0 : Number(statement.run(...values).changes);
      return { results, success: true, meta: { changes } };
    };
    let values: any[] = [];
    const prepared = {
      bind(...args: any[]) { values = args; return this; },
      all: async () => execute(values),
      first: async () => execute(values).results[0] ?? null,
      run: async () => execute(values),
    };
    return prepared;
  }
  async batch(statements: Array<{ all: () => Promise<unknown> }>) {
    this.db.exec('BEGIN');
    try {
      const result = [];
      for (const statement of statements) result.push(await statement.all());
      this.db.exec('COMMIT');
      return result;
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
}

function noNetwork(t: TestContext) {
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => { calls++; throw new Error('UNEXPECTED_NETWORK_CALL'); });
  return () => calls;
}

function fixture(t: TestContext) {
  const database = new MemoryD1();
  t.after(() => database.db.close());
  const env = { DB: database, SESSION_SECRET: 'synthetic-session-only-20261121-abcdefghijklmnopqrstuvwxyz' } as unknown as Env;
  return { database, env };
}

async function adminCookie(db: MemoryD1, env: Env) {
  db.db.prepare('INSERT INTO users(id,username,password_sha,role,created,session_version) VALUES(?,?,?,?,?,?)')
    .run('admin', 'qa_admin', 'unused', 'admin', '2026-11-21', 'synthetic-version');
  const payload = Buffer.from(JSON.stringify({ id: 'admin', version: 'synthetic-version', exp: Date.now() + 600_000 })).toString('base64url');
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(env.SESSION_SECRET!), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const signature = [...new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(payload)))].map(v => v.toString(16).padStart(2, '0')).join('');
  return 'subhub_panel=' + payload + '.' + signature;
}

function request(path: string, cookie: string, body?: unknown) {
  return new Request('http://127.0.0.1:8798' + path, { method: body === undefined ? 'GET' : 'POST',
    headers: { Cookie: cookie, ...(body === undefined ? {} : { 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:8798' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
}

test('manual node rename truncates Unicode without breaking structured or link exports', async t => {
  const { database, env } = fixture(t);
  const cookie = await adminCookie(database, env);
  const source = JSON.stringify({ proxies: [{ name: 'seed', type: 'vless', server: 'edge.example.invalid', port: 443,
    uuid: 'test-uuid-xxx', tls: true, sni: 'tls.example.invalid' }] });
  const imported = await applicationFetch(request('/api/nodes/import', cookie, { mode: 'text', value: source }), env);
  assert.equal(imported.status, 200);
  const row = database.db.prepare('SELECT id FROM nodes LIMIT 1').get() as { id: string };
  const requestedName = 'a'.repeat(255) + '😀';
  const renamed = await applicationFetch(request('/api/nodes/rename', cookie, { id: row.id, name: requestedName }), env);
  assert.equal(renamed.status, 200);
  assert.equal(database.db.prepare('SELECT name FROM nodes WHERE id=?').get(row.id)!.name, 'a'.repeat(255));

  for (const path of ['/api/export/yaml', '/api/export/singbox', '/api/export/links']) {
    const response = await applicationFetch(request(path, cookie), env);
    assert.equal(response.status, 200, path);
    assert.ok((await response.text()).length > 0, path);
  }
});

test('remote HTTP is default-denied before URL handling, DNS or upstream fetch', async t => {
  const calls = noNetwork(t);
  for (const value of [undefined, 'false', 'TRUE', '1', '', true, 1, null, {}, ['true']]) {
    for (const url of ['https://subscription.example.invalid/feed', 'https://93.184.216.34/feed', 'invalid']) {
      const env = { REMOTE_HTTP_ENABLED: value } as unknown as Env;
      await assert.rejects(fetchSubscription(env, url), { code: 'REMOTE_HTTP_DISABLED' });
    }
  }
  assert.equal(calls(), 0);
});

test('manual mode blocks direct subscription and Clash operations without touching their services', async t => {
  const calls = noNetwork(t);
  const { database, env } = fixture(t);
  database.db.prepare('INSERT INTO settings(key,value) VALUES(?,?)').run('clash_api_url', JSON.stringify('https://controller.example.invalid'));
  const before = database.db.prepare('SELECT * FROM settings').all();
  await assert.rejects(syncSubscription(env, { url: 'https://subscription.example.invalid/feed' }), { code: 'REMOTE_HTTP_DISABLED' });
  await assert.rejects(syncClash(env), { code: 'REMOTE_HTTP_DISABLED' });
  assert.deepEqual(await clashStatus(env), { configured: false, reachable: null, disabled: true });
  assert.deepEqual(database.db.prepare('SELECT * FROM settings').all(), before);
  assert.equal(calls(), 0);
});

test('HTTP routes deny forged remote requests while paste, duplicate detection and exports still work', async t => {
  const calls = noNetwork(t);
  const { database, env } = fixture(t);
  const cookie = await adminCookie(database, env);
  const source = 'trojan://synthetic-password@node.example.invalid:443#synthetic';
  for (const path of ['/api/nodes/preview-import', '/api/nodes/import']) {
    const response = await applicationFetch(request(path, cookie, { mode: 'sub', value: 'https://subscription.example.invalid/feed',
      REMOTE_HTTP_ENABLED: 'true', remote_http_enabled: true }), env);
    assert.equal(response.status, 403);
    assert.equal((await response.json() as any).remote_http_enabled, false);
  }
  const preview = await applicationFetch(request('/api/nodes/preview-import', cookie, { mode: 'text', value: source }), env);
  assert.equal((await preview.json() as any).new_count, 1);
  const imported = await applicationFetch(request('/api/nodes/import', cookie, { mode: 'text', value: source }), env);
  assert.equal((await imported.json() as any).added, 1);
  const repeated = await applicationFetch(request('/api/nodes/preview-import', cookie, { mode: 'text', value: source }), env);
  assert.equal((await repeated.json() as any).dup_count, 1);
  for (const path of ['/api/export/yaml', '/api/export/singbox', '/api/export/links', '/api/backup']) {
    const response = await applicationFetch(request(path, cookie), env);
    assert.equal(response.status, 200);
    assert.ok((await response.text()).length > 0);
  }
  assert.equal(database.db.prepare('SELECT COUNT(*) AS n FROM subscriptions').get()!.n, 0);
  assert.equal(calls(), 0);
});

test('saved sources stay intact while manual sync and Clash HTTP routes are denied', async t => {
  const calls = noNetwork(t);
  const { database, env } = fixture(t);
  const cookie = await adminCookie(database, env);
  database.db.prepare('INSERT INTO subscriptions(id,name,url,node_ids,created,last_sync,last_attempt,traffic) VALUES(?,?,?,?,?,?,?,?)')
    .run('saved-source', 'synthetic saved source', 'https://subscription.example.invalid/feed', '[]', '2026-11-21',
      '2026-11-20 01:00:00', '2026-11-20 01:00:00', '{"total":100}');
  const before = database.db.prepare('SELECT * FROM subscriptions').all();
  for (const path of ['/api/subs/sync', '/api/clash/sync']) {
    const response = await applicationFetch(request(path, cookie, { id: 'saved-source', REMOTE_HTTP_ENABLED: 'true' }), env);
    assert.equal(response.status, 403);
    assert.equal((await response.json() as any).remote_http_enabled, false);
  }
  const clash = await applicationFetch(request('/api/clash/status', cookie), env);
  assert.equal(clash.status, 200);
  assert.equal((await clash.json() as any).disabled, true);
  assert.deepEqual(database.db.prepare('SELECT * FROM subscriptions').all(), before);
  assert.equal(calls(), 0);
});

test('settings and restored backup content cannot grant the deployment HTTP capability', async t => {
  const calls = noNetwork(t);
  const { database, env } = fixture(t);
  const cookie = await adminCookie(database, env);
  const response = await applicationFetch(request('/api/settings', cookie, { check_interval_min: 0,
    REMOTE_HTTP_ENABLED: 'true', remote_http_enabled: true, auto_sync_min: 1 }), env);
  assert.equal(response.status, 200);
  assert.equal((await response.json() as any).runtime.remote_http_enabled, false);
  const payload = await backupPayload(env);
  payload.settings.REMOTE_HTTP_ENABLED = 'true';
  payload.settings.remote_http_enabled = true;
  await restoreBackup(env, payload);
  await assert.rejects(fetchSubscription(env, 'https://subscription.example.invalid/feed'), { code: 'REMOTE_HTTP_DISABLED' });
  const runtime = await applicationFetch(request('/api/runtime', cookie), env);
  assert.equal((await runtime.json() as any).runtime.remote_http_enabled, false);
  assert.equal(calls(), 0);
});
