import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import { FINGERPRINT_VERSION } from '../src/parser';
import type { Env } from '../src/types';
import { SECURITY_CSP, sha256 } from '../src/util';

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
const { SubHubCoordinator } = await import('../src/coordinator');
const { applicationFetch } = await import('../src/application');

class MemoryD1 {
  readonly sqlite = new DatabaseSync(':memory:');
  constructor() {
    this.sqlite.exec('PRAGMA foreign_keys=ON');
    for (const migration of ['0001_initial', '0002_free_indexes', '0003_subscription_access']) {
      this.sqlite.exec(readFileSync(new URL(`../migrations/${migration}.sql`, import.meta.url), 'utf8'));
    }
  }
  prepare(sql: string) {
    const database = this;
    return {
      sql, args: [] as any[],
      bind(...args: any[]) { this.args = args; return this; },
      async all() { return database.execute(this); },
      async run() { return database.execute(this); },
      async first() { return database.execute(this).results[0] ?? null; },
    };
  }
  execute(statement: { sql: string; args: any[] }) {
    const before = Number(this.sqlite.prepare('SELECT total_changes() AS n').get()!.n);
    const results = this.sqlite.prepare(statement.sql).all(...statement.args);
    const written = Number(this.sqlite.prepare('SELECT total_changes() AS n').get()!.n) - before;
    return { results, success: true, meta: { changes: written, rows_read: results.length, rows_written: written } };
  }
  async batch(statements: Array<{ sql: string; args: any[] }>) {
    this.sqlite.exec('BEGIN');
    try {
      const results = statements.map(statement => this.execute(statement));
      this.sqlite.exec('COMMIT');
      return results;
    } catch (error) {
      this.sqlite.exec('ROLLBACK');
      throw error;
    }
  }
}

const origin = 'https://panel.example.invalid';
const password = 'synthetic-ingress-password';
const setupToken = 'synthetic-ingress-setup-token-at-least-32-characters';
const userToken = 'uk-' + 'a'.repeat(48);
async function fixture(t: TestContext, initialized = true) {
  const db = new MemoryD1();
  t.after(() => db.sqlite.close());
  if (initialized) {
    for (const [user, role] of [['admin', 'admin'], ['reader', 'user']]) {
      db.sqlite.prepare('INSERT INTO users(id,username,password_sha,role,created,session_version) VALUES(?,?,?,?,?,?)')
        .run(user, user, await sha256(password), role, '2026-12-05', 'synthetic-' + user);
    }
    db.sqlite.prepare('INSERT INTO user_subscriptions(user_id,status,token,created,updated) VALUES(?,?,?,?,?)')
      .run('reader', 'approved', userToken, '2026-12-05', '2026-12-05');
  }
  db.sqlite.prepare('INSERT INTO settings(key,value) VALUES(?,?)').run('fingerprint_version', String(FINGERPRINT_VERSION));
  const stored = new Map<string, unknown>();
  let alarm: number | null = null;
  const state = {
    blockConcurrencyWhile: (work: () => Promise<void>) => work(),
    storage: {
      get: async (keys: string[]) => new Map(keys.filter(key => stored.has(key)).map(key => [key, stored.get(key)])),
      put: async (values: Record<string, unknown>) => { for (const [key, value] of Object.entries(values)) stored.set(key, value); },
      getAlarm: async () => alarm,
      setAlarm: async (value: number) => { alarm = value; },
    },
  } as unknown as DurableObjectState;
  const env = { DB: db, SESSION_SECRET: 'synthetic-ingress-session-secret-at-least-32-characters', SETUP_TOKEN: setupToken } as unknown as Env;
  return { db, env, coordinator: new SubHubCoordinator(state, env) };
}

function post(path: string, data: Record<string, unknown>, cookie?: string) {
  return new Request(origin + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: origin, 'CF-Connecting-IP': '198.51.100.21', ...(cookie ? { Cookie: cookie } : {}) },
    body: JSON.stringify(data),
  });
}
async function promptResponse(promise: Promise<Response>): Promise<Response> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([promise, new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error('A public body blocked the coordinator queue')), 1_000);
    })]);
  } finally { if (timer) clearTimeout(timer); }
}

function signedCookie(env: Env, user: string) {
  const payload = Buffer.from(JSON.stringify({ id: user, version: 'synthetic-' + user, exp: Date.now() + 60_000 })).toString('base64url');
  return '__Host-subhub_panel=' + payload + '.' + createHmac('sha256', env.SESSION_SECRET!).update(payload).digest('hex');
}

test('unfinished login, registration and setup bodies do not block status or subscription downloads', async t => {
  const { db, coordinator } = await fixture(t);
  const controllers: ReadableStreamDefaultController<Uint8Array>[] = [];
  let settled = 0;
  const pending = ['/api/login', '/api/register', '/api/setup'].map(path => {
    const body = new ReadableStream<Uint8Array>({ start(controller) {
      controllers.push(controller);
      controller.enqueue(new TextEncoder().encode('{'));
    } });
    return coordinator.fetch(new Request(origin + path, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.22' },
      body, duplex: 'half',
    } as RequestInit)).then(response => { settled++; return response; });
  });
  try {
    assert.equal((await promptResponse(coordinator.fetch(new Request(origin + '/api/panel/status')))).status, 200);
    assert.equal((await promptResponse(coordinator.fetch(new Request(origin + '/sub/' + userToken + '?target=links')))).status, 200);
    assert.equal(settled, 0);
    assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS n FROM login_attempts').get()!.n, 0);
  } finally {
    for (const controller of controllers) {
      controller.enqueue(new TextEncoder().encode('}'));
      controller.close();
    }
    const responses = await Promise.all(pending);
    assert.deepEqual(responses.map(response => response.status), [401, 400, 409]);
  }
});

test('protected slow bodies still receive authentication errors before being read', async t => {
  const { coordinator } = await fixture(t);
  const incoming = new Request(origin + '/api/restore', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Subhub-Prepared': 'true' },
    body: new ReadableStream<Uint8Array>(), duplex: 'half',
  } as RequestInit);
  try {
    assert.equal((await promptResponse(coordinator.fetch(incoming))).status, 401);
    assert.equal(incoming.bodyUsed, false);
  } finally { await incoming.body?.cancel(); }
});

test('ordinary-user slow bodies cannot block the queue and buffering grants no anonymous access', async t => {
  const { env, db, coordinator } = await fixture(t);
  const paths = ['/api/my/subscription/request', '/api/users/password', '/api/logout'];
  for (const path of paths) assert.equal((await coordinator.fetch(post(path, {}))).status, 401);
  assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS n FROM user_subscriptions').get()!.n, 1);
  const controllers: ReadableStreamDefaultController<Uint8Array>[] = [];
  let settled = 0;
  const pending = paths.map(path => {
    const body = new ReadableStream<Uint8Array>({ start(controller) {
      controllers.push(controller);
      controller.enqueue(new TextEncoder().encode('{'));
    } });
    return coordinator.fetch(new Request(origin + path, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: signedCookie(env, 'reader') },
      body, duplex: 'half',
    } as RequestInit)).then(response => { settled++; return response; });
  });
  try {
    assert.equal((await promptResponse(coordinator.fetch(new Request(origin + '/api/panel/status')))).status, 200);
    assert.equal((await promptResponse(coordinator.fetch(new Request(origin + '/sub/' + userToken + '?target=links')))).status, 200);
    assert.equal(settled, 0);
  } finally {
    for (const controller of controllers) {
      controller.enqueue(new TextEncoder().encode('}'));
      controller.close();
    }
    assert.deepEqual((await Promise.all(pending)).map(response => response.status), [200, 400, 200]);
  }
});

test('direct application calls recheck public limits without trusting HTTP preparation markers', async t => {
  const { env } = await fixture(t);
  const incoming = new Request(origin + '/api/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Subhub-Prepared': 'true' },
    body: JSON.stringify({ note: 'a'.repeat(8 * 1024) }),
  });
  const response = await applicationFetch(incoming, env);
  assert.equal(response.status, 413);
  assert.equal(response.headers.get('Content-Security-Policy'), SECURITY_CSP);
  assert.equal(response.headers.get('Cache-Control'), 'no-store, private');
});

test('buffered public authentication preserves setup, login, registration and signed sessions', async t => {
  const { coordinator } = await fixture(t, false);
  const setup = await coordinator.fetch(post('/api/setup', { setup_token: setupToken, username: 'admin', password }));
  assert.equal(setup.status, 200);
  const setupCookie = setup.headers.get('Set-Cookie')!.split(';')[0];
  const me = await coordinator.fetch(new Request(origin + '/api/me', { headers: { Cookie: setupCookie } }));
  assert.equal(me.status, 200);
  assert.equal((await me.json() as any).role, 'admin');
  assert.equal((await coordinator.fetch(post('/api/login', { username: 'admin', password }))).status, 200);
  const registered = await coordinator.fetch(post('/api/register', { username: 'new-user', password, role: 'admin' }));
  assert.equal(registered.status, 200);
  assert.equal((await registered.json() as any).role, 'user');
  assert.match(registered.headers.get('Set-Cookie')!, /HttpOnly; SameSite=Strict;.*Secure/);
});
