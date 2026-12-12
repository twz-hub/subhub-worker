import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import { FINGERPRINT_VERSION } from '../src/parser.ts';
import { issueSignedSubscription } from '../src/signed-subscriptions.ts';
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
const { applicationFetch } = await import('../src/application.ts');

const origin = 'https://panel.example.invalid';
const secret = 'synthetic-signed-api-session-secret-at-least-32-characters';
const token = 'uk-' + 'a'.repeat(48);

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
  db.sqlite.prepare('INSERT INTO user_subscriptions(user_id,status,token,created,updated) VALUES(?,?,?,?,?)')
    .run('reader', 'approved', token, '2026-12-12', '2026-12-12');
  db.sqlite.prepare('INSERT INTO settings(key,value) VALUES(?,?)').run('fingerprint_version', String(FINGERPRINT_VERSION));
  const stored = new Map<string, unknown>();
  let alarm: number | null = null;
  const state = { blockConcurrencyWhile: (work: () => Promise<void>) => work(), storage: {
    get: async (keys: string[]) => new Map(keys.filter(key => stored.has(key)).map(key => [key, structuredClone(stored.get(key))])),
    put: async (values: Record<string, unknown>) => { for (const [key, value] of Object.entries(values)) stored.set(key, structuredClone(value)); },
    getAlarm: async () => alarm, setAlarm: async (value: number) => { alarm = value; },
  } } as unknown as DurableObjectState;
  const env = { DB: db, SESSION_SECRET: secret, REMOTE_HTTP_ENABLED: 'false' } as unknown as Env;
  const cookie = (account: string) => {
    const payload = Buffer.from(JSON.stringify({ id: account, version: 'v1', exp: Date.now() + 60_000 })).toString('base64url');
    return '__Host-subhub_panel=' + payload + '.' + createHmac('sha256', secret).update(payload).digest('hex');
  };
  const post = (path: string, body: unknown, account?: string) => new Request(origin + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin, ...(account ? { Cookie: cookie(account) } : {}) },
    body: JSON.stringify(body),
  });
  return { db, env, stored, post, restart: () => new SubHubCoordinator(state, env) };
}

test('signed-link administration rejects anonymous and ordinary accounts before registry mutation', async context => {
  const view = fixture(context);
  for (const account of [undefined, 'reader']) {
    for (const path of ['/api/subscriptions/signed-link', '/api/subscriptions/signed-link/revoke']) {
      const response = await applicationFetch(view.post(path, { token, target: 'clash', ttlSeconds: 60, nonce: 'a'.repeat(32) }, account), view.env);
      assert.equal(response.status, account ? 403 : 401);
    }
  }
  assert.equal(view.stored.has('signed-links'), false);
});

test('DO signed link issuance, 304, durable revocation and original token revocation add no D1 writes', async context => {
  const view = fixture(context), before = view.db.changes();
  let coordinator = view.restart();
  const issue = async () => {
    const response = await coordinator.fetch(view.post('/api/subscriptions/signed-link', { token, target: 'clash', ttlSeconds: 600 }, 'admin'));
    assert.equal(response.status, 200);
    return response.json() as Promise<{ urlPath: string; nonce: string; expiresAt: number }>;
  };
  const signed = await issue();
  assert.ok(view.stored.has('signed-links'));
  const first = await coordinator.fetch(new Request(origin + signed.urlPath));
  assert.equal(first.status, 200);
  const etag = first.headers.get('ETag')!;
  const conditional = (path = signed.urlPath) => new Request(origin + path, { headers: { 'If-None-Match': etag } });
  assert.equal((await coordinator.fetch(conditional())).status, 304);
  coordinator = view.restart();
  assert.equal((await coordinator.fetch(conditional())).status, 304);
  const revoked = await coordinator.fetch(view.post('/api/subscriptions/signed-link/revoke', { nonce: signed.nonce }, 'admin'));
  assert.equal(revoked.status, 200);
  coordinator = view.restart();
  assert.equal((await coordinator.fetch(conditional())).status, 403);
  assert.equal(view.db.changes(), before);
  const second = await issue();
  view.db.sqlite.exec("UPDATE user_subscriptions SET status='disabled',token=NULL WHERE user_id='reader'");
  const afterExternalRevocation = view.db.changes();
  assert.equal((await coordinator.fetch(conditional(second.urlPath))).status, 403);
  assert.equal(view.db.changes(), afterExternalRevocation);
});

test('expired, unregistered and format-tampered signed URLs cannot return a conditional 304', async context => {
  const view = fixture(context), coordinator = view.restart();
  const expired = await issueSignedSubscription(secret, token, 'clash', 60, Date.now() - 120_000);
  const unregistered = await issueSignedSubscription(secret, token, 'clash', 60);
  for (const path of [expired.urlPath, unregistered.urlPath, unregistered.urlPath.replace('target=clash', 'target=singbox')]) {
    const response = await coordinator.fetch(new Request(origin + path, { headers: { 'If-None-Match': '*' } }));
    assert.equal(response.status, 403);
    assert.doesNotMatch(await response.text(), new RegExp(token));
  }
  assert.equal(view.db.queries.some(sql => sql.includes('SELECT s.user_id')), false);
});
