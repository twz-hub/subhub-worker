import assert from 'node:assert/strict';
import { pbkdf2Sync } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import { authRoutes, authorize, getSession } from '../src/auth';
import type { Context, Env } from '../src/types';
import { sha256 } from '../src/util';

class MemoryD1 {
  readonly sqlite = new DatabaseSync(':memory:');

  constructor() {
    this.sqlite.exec(readFileSync(new URL('../migrations/0001_initial.sql', import.meta.url), 'utf8'));
  }
  prepare(sql: string) {
    const database = this;
    return {
      sql, args: [] as any[],
      bind(...args: any[]) { this.args = args; return this; },
      async first() { return database.sqlite.prepare(sql).get(...this.args) ?? null; },
      async all() {
        return { results: database.sqlite.prepare(sql).all(...this.args), success: true, meta: { changes: 0 } };
      },
      async run() { return database.execute(this); },
    };
  }
  execute(statement: { sql: string; args: any[] }) {
    const result = this.sqlite.prepare(statement.sql).run(...statement.args);
    return { results: [], success: true, meta: { changes: Number(result.changes) } };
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
  close() { this.sqlite.close(); }
}

interface UserRow {
  id: string;
  username: string;
  password_sha: string;
  role: 'admin' | 'user';
  session_version: string;
}

const password = 'synthetic-register-password';
const defaultIp = '198.51.100.42';
function context(db: MemoryD1, method: string, path: string, data: Record<string, unknown> = {}, options: { ip?: string; cookie?: string } = {}): Context {
  const url = new URL(path, 'https://panel.example.invalid');
  const headers = new Headers({ 'CF-Connecting-IP': options.ip ?? defaultIp });
  if (options.cookie) headers.set('Cookie', options.cookie);
  return {
    env: {
      DB: db as unknown as D1Database,
      SESSION_SECRET: 'synthetic-session-secret-at-least-32-characters',
      SETUP_TOKEN: 'synthetic-setup-token-at-least-32-characters',
    } as Env,
    url, data, request: new Request(url, { method, headers }),
  };
}
async function database(t: TestContext, initialized = true) {
  const db = new MemoryD1();
  t.after(() => db.close());
  if (initialized) {
    db.sqlite.prepare('INSERT INTO users(id,username,password_sha,role,created,session_version) VALUES(?,?,?,?,?,?)')
      .run('admin-id', 'Admin', await sha256(password), 'admin', '2026-11-29T00:00:00.000Z', 'admin-session-version');
  }
  return db;
}
function register(db: MemoryD1, username: string, data: Record<string, unknown> = {}, ip = defaultIp) {
  return authRoutes['POST /api/register'](context(db, 'POST', '/api/register', { username, password, ...data }, { ip }));
}
function user(db: MemoryD1, username: string) {
  return db.sqlite.prepare('SELECT * FROM users WHERE username=?').get(username) as unknown as UserRow;
}
function countUsers(db: MemoryD1) {
  return Number(db.sqlite.prepare('SELECT COUNT(*) AS n FROM users').get()!.n);
}
function sessionCookie(response: Response) {
  const header = response.headers.get('Set-Cookie');
  assert.ok(header, 'successful authentication must set a session cookie');
  return header.split(';')[0];
}

test('public registration requires administrator initialization', async t => {
  const db = await database(t, false);
  const response = await register(db, 'first-user', { role: 'admin' });
  assert.equal(response.status, 409);
  assert.equal((await response.json() as any).setup_required, true);
  assert.equal(countUsers(db), 0);
  assert.equal(response.headers.get('Set-Cookie'), null);
});

test('registration ignores supplied privileges and creates a salted password and authenticated user session', async t => {
  const db = await database(t);
  const response = await register(db, 'New_User-1', {
    id: 'admin-id', role: 'admin', session_version: 'attacker-version', approved: true,
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true, username: 'New_User-1', role: 'user' });
  const created = user(db, 'new_user-1');
  assert.equal(created.role, 'user');
  assert.notEqual(created.id, 'admin-id');
  assert.notEqual(created.session_version, 'attacker-version');
  assert.equal(user(db, 'Admin').role, 'admin');
  assert.match(created.password_sha, /^pbkdf2\$[a-f0-9]{32}\$[a-f0-9]{64}$/);
  const [, salt, encoded] = created.password_sha.split('$');
  assert.equal(encoded, pbkdf2Sync(password, salt, 100000, 32, 'sha256').toString('hex'));
  const header = response.headers.get('Set-Cookie')!;
  for (const flag of ['Path=/', 'HttpOnly', 'SameSite=Strict', 'Secure']) assert.ok(header.includes(flag), flag);
  assert.match(header, /^__Host-subhub_panel=/);
  const cookie = sessionCookie(response);
  const me = context(db, 'GET', '/api/me', {}, { cookie });
  assert.deepEqual(await getSession(me), {
    id: created.id, username: created.username, role: 'user', version: created.session_version,
  });
  const meResponse = await authRoutes['GET /api/me'](me);
  assert.equal(meResponse.status, 200);
  assert.deepEqual(await meResponse.json(), {
    ok: true, id: created.id, authenticated: true, username: created.username, role: 'user', protected: true,
  });
  const second = await register(db, 'second-user', {}, '198.51.100.43');
  assert.equal(second.status, 200);
  assert.notEqual(user(db, 'second-user').password_sha.split('$')[1], salt);
});

test('registration rejects invalid usernames and passwords without creating accounts', async t => {
  const db = await database(t);
  const invalid: Record<string, unknown>[] = [
    { username: '' }, { username: 'a' }, { username: 'a'.repeat(33) },
    { username: 'bad name' }, { username: '../owner' }, { username: 'bad@example' },
    { password: 'a'.repeat(11) }, { password: 'a'.repeat(257) }, { password: null }, { password: 123456789012 },
  ];
  for (const [index, data] of invalid.entries()) {
    const response = await register(db, 'valid-user', data, `198.51.100.${index + 1}`);
    assert.equal(response.status, 400, JSON.stringify(data));
    assert.equal(response.headers.get('Set-Cookie'), null);
    assert.equal(countUsers(db), 1);
  }
});

test('registration accepts trimmed usernames and the documented credential length boundaries', async t => {
  const db = await database(t);
  const minimum = await register(db, '  ab  ', { password: 'a'.repeat(12) });
  assert.equal(minimum.status, 200);
  assert.equal((await minimum.json() as any).username, 'ab');
  const maximum = await register(db, 'a'.repeat(32), { password: 'b'.repeat(256) }, '198.51.100.43');
  assert.equal(maximum.status, 200);
  assert.equal(countUsers(db), 3);
});

test('case-insensitive duplicate registration cannot overwrite an existing account', async t => {
  const db = await database(t);
  const before = user(db, 'Admin');
  const response = await register(db, '  aDmIn  ', { password: 'another-test-password', role: 'user' });
  assert.equal(response.status, 409);
  assert.equal(response.headers.get('Set-Cookie'), null);
  assert.deepEqual(user(db, 'Admin'), before);
  assert.equal(countUsers(db), 1);
});

test('concurrent case-insensitive registrations create one account and one session', async t => {
  const db = await database(t);
  const responses = await Promise.all([
    register(db, 'same-user', {}, '198.51.100.1'),
    register(db, 'SAME-USER', {}, '198.51.100.2'),
  ]);
  assert.deepEqual(responses.map(response => response.status).sort(), [200, 409]);
  assert.equal(responses.filter(response => response.headers.has('Set-Cookie')).length, 1);
  assert.equal(countUsers(db), 2);
  assert.equal(user(db, 'same-user').role, 'user');
});

test('one registration per IP is allowed per 24-hour window', async t => {
  const db = await database(t);
  const originalNow = Date.now;
  const start = Math.floor(originalNow() / 1000) * 1000;
  Date.now = () => start;
  try {
    assert.equal((await register(db, 'quota-user')).status, 200);
    const blocked = await register(db, 'quota-blocked');
    assert.equal(blocked.status, 429);
    assert.equal(blocked.headers.get('Set-Cookie'), null);
    assert.equal(countUsers(db), 2);
    assert.equal((await register(db, 'another-ip', {}, '198.51.100.43')).status, 200);
    Date.now = () => start + 86_399_000;
    assert.equal((await register(db, 'still-blocked')).status, 429);
    Date.now = () => start + 86_400_000;
    assert.equal((await register(db, 'after-window')).status, 200);
    assert.equal(countUsers(db), 4);
  } finally {
    Date.now = originalNow;
  }
});

test('same-IP concurrent registrations reserve only one daily slot', async t => {
  const db = await database(t);
  const responses = await Promise.all([
    register(db, 'same-ip-a'),
    register(db, 'same-ip-b'),
  ]);
  assert.deepEqual(responses.map(response => response.status).sort(), [200, 429]);
  assert.equal(countUsers(db), 2);
});

test('invalid and duplicate registration attempts consume short-window attempts, not the daily slot', async t => {
  const db = await database(t);
  for (let index = 0; index < 3; index++) {
    assert.equal((await register(db, 'admin')).status, 409);
    assert.equal((await register(db, 'bad name')).status, 400);
  }
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM login_attempts WHERE username LIKE 'register:%'").get()!.n, 0);
  assert.equal((await register(db, 'valid-after-failures')).status, 200);
  assert.equal((await register(db, 'blocked-after-success')).status, 429);
  assert.equal(countUsers(db), 2);
});

test('concurrent registrations cannot exceed the 500-account ceiling', async t => {
  const db = await database(t);
  const insert = db.sqlite.prepare('INSERT INTO users(id,username,password_sha,role,created,session_version) VALUES(?,?,?,?,?,?)');
  for (let index = 0; index < 498; index++) {
    insert.run(`seed-${index}`, `seed-${index}`, 'synthetic-unused-hash', 'user', '2026-11-29T00:00:00.000Z', `seed-version-${index}`);
  }
  const responses = await Promise.all([
    register(db, 'last-account-a', {}, '198.51.100.1'),
    register(db, 'last-account-b', {}, '198.51.100.2'),
  ]);
  assert.deepEqual(responses.map(response => response.status).sort(), [200, 409]);
  assert.equal(countUsers(db), 500);
  assert.equal((await register(db, 'over-capacity')).status, 409);
  assert.equal(countUsers(db), 500);
});

test('ordinary users can only access their subscription portal and account actions', async t => {
  const db = await database(t);
  const cookie = sessionCookie(await register(db, 'portal-user'));
  for (const [method, path] of [
    ['GET', '/api/my/subscription'], ['POST', '/api/my/subscription/request'],
    ['POST', '/api/logout'], ['POST', '/api/users/password'],
  ]) {
    const ctx = context(db, method, path, {}, { cookie });
    assert.equal(await authorize(ctx), null, `${method} ${path}`);
    assert.equal(ctx.session?.role, 'user');
  }
  for (const [method, path] of [
    ['GET', '/api/summary'], ['GET', '/api/nodes'], ['GET', '/api/countries'],
    ['GET', '/api/runtime'], ['GET', '/api/preview'], ['GET', '/api/clash/status'],
    ['POST', '/api/nodes/test'], ['POST', '/api/health/advance'],
    ['GET', '/api/export/clash'], ['GET', '/api/export/base64'],
    ['GET', '/api/tokens'], ['POST', '/api/tokens/create'],
    ['GET', '/api/users'], ['POST', '/api/users/create'], ['POST', '/api/users/delete'],
    ['GET', '/api/settings'], ['POST', '/api/settings'], ['POST', '/api/import'],
    ['GET', '/api/subscription-requests'], ['POST', '/api/subscription-requests/review'],
    ['POST', '/api/my/subscription'], ['GET', '/api/my/subscription/request'],
    ['DELETE', '/api/my/subscription'], ['GET', '/api/logout'],
  ]) {
    const response = await authorize(context(db, method, path, {}, { cookie }));
    assert.equal(response?.status, 403, `${method} ${path}`);
    assert.equal((await response!.json() as any).need_admin, true);
  }
});

test('anonymous users retain public authentication routes but cannot access the subscription portal', async t => {
  const db = await database(t);
  for (const [method, path] of [
    ['GET', '/api/panel/status'], ['GET', '/api/me'], ['POST', '/api/login'],
    ['POST', '/api/register'], ['POST', '/api/setup'],
  ]) assert.equal(await authorize(context(db, method, path)), null, path);
  for (const [method, path] of [
    ['GET', '/api/my/subscription'], ['POST', '/api/my/subscription/request'], ['GET', '/api/nodes'],
  ]) assert.equal((await authorize(context(db, method, path)))?.status, 401, path);
  const response = await authRoutes['GET /api/me'](context(db, 'GET', '/api/me'));
  assert.equal(response.status, 401);
  assert.equal((await response.json() as any).authenticated, false);
});

test('ordinary users must verify their old password and cannot change another account password', async t => {
  const db = await database(t);
  const cookie = sessionCookie(await register(db, 'password-user'));
  const ownBefore = user(db, 'password-user');
  const adminBefore = user(db, 'Admin');
  const newPassword = 'changed-synthetic-password';
  async function change(data: Record<string, unknown>) {
    const ctx = context(db, 'POST', '/api/users/password', data, { cookie });
    assert.equal(await authorize(ctx), null);
    return authRoutes['POST /api/users/password'](ctx);
  }
  for (const old_password of [undefined, 'wrong-old-password']) {
    assert.equal((await change({ id: ownBefore.id, password: newPassword, old_password })).status, 403);
    assert.deepEqual(user(db, 'password-user'), ownBefore);
  }
  assert.equal((await change({ id: adminBefore.id, password: newPassword, old_password: password })).status, 403);
  assert.deepEqual(user(db, 'Admin'), adminBefore);
  assert.equal((await change({ id: ownBefore.id, password: newPassword, old_password: password })).status, 200);
  assert.notEqual(user(db, 'password-user').session_version, ownBefore.session_version);
  assert.equal(await getSession(context(db, 'GET', '/api/me', {}, { cookie })), null);
  assert.equal((await authRoutes['POST /api/login'](context(db, 'POST', '/api/login', {
    username: 'password-user', password,
  }))).status, 401);
  const login = await authRoutes['POST /api/login'](context(db, 'POST', '/api/login', {
    username: 'password-user', password: newPassword,
  }));
  assert.equal(login.status, 200);
  assert.equal((await getSession(context(db, 'GET', '/api/me', {}, { cookie: sessionCookie(login) })))?.id, ownBefore.id);
});

test('HTTPS sessions reject duplicate host-cookie values', async t => {
  const db = await database(t);
  const cookie = sessionCookie(await register(db, 'single-cookie-user'));
  const ctx = context(db, 'GET', '/api/me', {}, { cookie: cookie + '; ' + cookie });
  assert.equal(await getSession(ctx), null);
});

test('administrator sessions retain access to management and approval endpoints', async t => {
  const db = await database(t);
  const login = await authRoutes['POST /api/login'](context(db, 'POST', '/api/login', { username: 'Admin', password }));
  assert.equal(login.status, 200);
  const cookie = sessionCookie(login);
  for (const [method, path] of [
    ['GET', '/api/summary'], ['GET', '/api/nodes'], ['POST', '/api/nodes/test'],
    ['GET', '/api/export/clash'], ['GET', '/api/users'], ['POST', '/api/users/password'],
    ['GET', '/api/subscription-requests'], ['POST', '/api/subscription-requests/review'],
  ]) {
    const ctx = context(db, method, path, {}, { cookie });
    assert.equal(await authorize(ctx), null, `${method} ${path}`);
    assert.equal(ctx.session?.role, 'admin');
  }
});
