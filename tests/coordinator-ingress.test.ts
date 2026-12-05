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
  beforeQuery?: (sql: string) => Promise<void>;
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
      async all() { await database.beforeQuery?.(sql); return database.execute(this); },
      async run() { return database.execute(this); },
      async first() { await database.beforeQuery?.(sql); return database.execute(this).results[0] ?? null; },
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
  return { db, env, state, coordinator: new SubHubCoordinator(state, env) };
}

function post(path: string, data: Record<string, unknown>, cookie?: string, options: { ip?: string; signal?: AbortSignal } = {}) {
  return new Request(origin + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: origin, 'CF-Connecting-IP': options.ip ?? '198.51.100.21', ...(cookie ? { Cookie: cookie } : {}) },
    signal: options.signal,
    body: JSON.stringify(data),
  });
}
async function promptResponse<T>(promise: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([promise, new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error('A public body blocked the coordinator queue')), 1_000);
    })]);
  } finally { if (timer) clearTimeout(timer); }
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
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
    assert.deepEqual(responses.map(response => response.status), [400, 400, 409]);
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
  const paths = ['/api/my/subscription/request', '/api/users/password', '/api/me/password', '/api/logout'];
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
    assert.deepEqual((await Promise.all(pending)).map(response => response.status), [409, 403, 400, 200]);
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
  assert.equal(registered.status, 202);
  assert.equal(registered.headers.has('Set-Cookie'), false);
  const loggedIn = await coordinator.fetch(post('/api/login', { username: 'new-user', password }));
  assert.equal(loggedIn.status, 200);
  assert.equal((await loggedIn.json() as any).role, 'user');
  assert.match(loggedIn.headers.get('Set-Cookie')!, /HttpOnly; SameSite=Strict;.*Secure/);
});

test('self-session revocation bodies are buffered outside the queue and invalidate the caller cookie', async t => {
  const { env, coordinator } = await fixture(t);
  const cookie = signedCookie(env, 'reader');
  assert.equal((await coordinator.fetch(post('/api/me/sessions/revoke-all', {}))).status, 401);
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({ start(value) { controller = value; controller.enqueue(new TextEncoder().encode('{')); } });
  const pending = coordinator.fetch(new Request(origin + '/api/me/sessions/revoke-all', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie }, body, duplex: 'half',
  } as RequestInit));
  try {
    assert.equal((await promptResponse(coordinator.fetch(new Request(origin + '/api/panel/status')))).status, 200);
  } finally { controller.enqueue(new TextEncoder().encode('}')); controller.close(); }
  const revoked = await pending;
  assert.equal(revoked.status, 200);
  assert.match(revoked.headers.get('Set-Cookie')!, /Max-Age=0/);
  const expired = await coordinator.fetch(new Request(origin + '/api/me', { headers: { Cookie: cookie } }));
  assert.equal(expired.status, 401);
});

test('complete authentication floods have at most four admissions across IPs and preserve other queue work', async t => {
  const { db, coordinator } = await fixture(t);
  const entered = deferred(), continueLogin = deferred(), refused = deferred();
  let first = true, rejections = 0;
  db.beforeQuery = async sql => {
    if (sql === 'SELECT * FROM users WHERE username=?' && first) {
      first = false; entered.resolve(); await continueLogin.promise;
    }
  };
  const attempts = Array.from({ length: 40 }, (_, index) => coordinator.fetch(post('/api/login', {
    username: 'reader', password,
  }, undefined, { ip: `198.51.100.${index + 1}` })).then(response => {
    if (response.status === 429 && ++rejections === 36) refused.resolve();
    return response;
  }));
  let status!: Promise<Response>, subscription!: Promise<Response>;
  try {
    await promptResponse(entered.promise);
    await promptResponse(refused.promise);
    for (const path of ['/api/login', '/api/register', '/api/setup', '/api/me/password', '/api/users/create', '/api/users/password']) {
      const denied = await promptResponse(coordinator.fetch(post(path, { username: 'reader', password })));
      assert.equal(denied.status, 429, path);
      assert.equal(denied.headers.get('Retry-After'), '1');
      assert.equal((await denied.json() as any).retry_after, 1);
      assert.equal(denied.headers.get('Content-Security-Policy'), SECURITY_CSP);
      assert.equal(denied.headers.get('Cache-Control'), 'no-store, private');
      assert.equal(denied.headers.get('Strict-Transport-Security'), 'max-age=31536000');
      assert.equal(denied.headers.get('Set-Cookie'), null);
    }
    status = coordinator.fetch(new Request(origin + '/api/panel/status'));
    subscription = coordinator.fetch(new Request(origin + '/sub/' + userToken + '?target=links'));
  } finally {
    continueLogin.resolve();
    const responses = await Promise.all(attempts);
    assert.equal(responses.filter(response => response.status === 200).length, 4);
    assert.equal(responses.filter(response => response.status === 429).length, 36);
  }
  assert.equal((await promptResponse(status)).status, 200);
  assert.equal((await promptResponse(subscription)).status, 200);
  assert.equal(db.sqlite.prepare("SELECT failures FROM login_attempts WHERE username='auth-work:login'").get()!.failures, 4);
  assert.equal((await coordinator.fetch(post('/api/login', { username: 'reader', password }))).status, 200);
});

test('the direct application path applies the same persisted work budget and keeps signed sessions readable', async t => {
  const { db, env } = await fixture(t);
  const current = Math.floor(Date.now() / 1000);
  db.sqlite.prepare('INSERT INTO login_attempts(username,failures,locked_until,updated_at) VALUES(?,?,?,?)')
    .run('auth-work:login', 59, current + 60, current);
  const accepted = await applicationFetch(post('/api/login', { username: 'reader', password }), env);
  assert.equal(accepted.status, 200);
  const cookie = accepted.headers.get('Set-Cookie')!.split(';')[0];
  const denied = await applicationFetch(post('/api/login', { username: 'admin', password }, undefined, { ip: '203.0.113.50' }), env);
  assert.equal(denied.status, 429);
  assert.equal(denied.headers.get('Content-Security-Policy'), SECURITY_CSP);
  assert.equal(denied.headers.get('Set-Cookie'), null);
  assert.equal((await applicationFetch(new Request(origin + '/api/me', { headers: { Cookie: cookie } }), env)).status, 200);
  assert.equal(db.sqlite.prepare("SELECT failures FROM login_attempts WHERE username='auth-work:login'").get()!.failures, 60);
});

test('cancelled authentication waits do not hash passwords and release admissions when the queue drains', async t => {
  const { db, coordinator } = await fixture(t);
  const entered = deferred(), continueLogin = deferred(), refused = deferred();
  let first = true, rejections = 0;
  db.beforeQuery = async sql => {
    if (sql === 'SELECT * FROM users WHERE username=?' && first) {
      first = false; entered.resolve(); await continueLogin.promise;
    }
  };
  const controllers = Array.from({ length: 12 }, () => new AbortController());
  const attempts = controllers.map((controller, index) => coordinator.fetch(post('/api/login', {
    username: 'reader', password,
  }, undefined, { ip: `203.0.113.${index + 1}`, signal: controller.signal })).then(response => {
    if (response.status === 429 && ++rejections === 8) refused.resolve();
    return response;
  }));
  try {
    await promptResponse(entered.promise);
    await promptResponse(refused.promise);
    for (const controller of controllers) controller.abort();
  } finally {
    continueLogin.resolve();
    const responses = await Promise.all(attempts);
    assert.equal(responses.filter(response => response.status === 200).length, 1, 'already running work may complete');
    assert.equal(responses.filter(response => response.status === 408).length, 3);
    assert.equal(responses.filter(response => response.status === 429).length, 8);
  }
  assert.equal(db.sqlite.prepare("SELECT failures FROM login_attempts WHERE username='auth-work:login'").get()!.failures, 1);
  assert.equal((await coordinator.fetch(post('/api/login', { username: 'reader', password }))).status, 200);
});

test('coordinator persistence exceptions release authentication admissions and allow recovery', async t => {
  const { coordinator, state } = await fixture(t);
  const failure = t.mock.method(state.storage, 'put', async () => { throw new Error('synthetic-save-failure'); });
  for (let index = 0; index < 4; index++) {
    await assert.rejects(coordinator.fetch(post('/api/login', { username: 'reader', password })), /synthetic-save-failure/);
  }
  failure.mock.restore();
  assert.equal((await coordinator.fetch(post('/api/login', { username: 'reader', password }))).status, 200);
});
