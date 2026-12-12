import assert from 'node:assert/strict';
import { createHmac, pbkdf2Sync } from 'node:crypto';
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
async function registeredSession(db: MemoryD1, username: string) {
  assert.equal((await register(db, username)).status, 202);
  const response = await authRoutes['POST /api/login'](context(db, 'POST', '/api/login', { username, password }));
  assert.equal(response.status, 200);
  return sessionCookie(response);
}

test('public registration requires administrator initialization', async t => {
  const db = await database(t, false);
  const response = await register(db, 'first-user', { role: 'admin' });
  assert.equal(response.status, 409);
  assert.equal((await response.json() as any).setup_required, true);
  assert.equal(countUsers(db), 0);
  assert.equal(response.headers.get('Set-Cookie'), null);
});

test('registration ignores supplied privileges, salts the password, and requires explicit login', async t => {
  const db = await database(t);
  const response = await register(db, 'New_User-1', {
    id: 'admin-id', role: 'admin', session_version: 'attacker-version', approved: true,
  });
  assert.equal(response.status, 202);
  assert.deepEqual(await response.json(), { ok: true, message: '注册请求已处理，请尝试登录；如无法登录，请更换用户名或联系管理员。' });
  assert.equal(response.headers.get('Set-Cookie'), null);
  const created = user(db, 'new_user-1');
  assert.equal(created.role, 'user');
  assert.notEqual(created.id, 'admin-id');
  assert.notEqual(created.session_version, 'attacker-version');
  assert.equal(user(db, 'Admin').role, 'admin');
  assert.match(created.password_sha, /^pbkdf2\$[a-f0-9]{32}\$[a-f0-9]{64}$/);
  const [, salt, encoded] = created.password_sha.split('$');
  assert.equal(encoded, pbkdf2Sync(password, salt, 100000, 32, 'sha256').toString('hex'));
  const login = await authRoutes['POST /api/login'](context(db, 'POST', '/api/login', { username: created.username, password }));
  const header = login.headers.get('Set-Cookie')!;
  for (const flag of ['Path=/', 'HttpOnly', 'SameSite=Strict', 'Secure']) assert.ok(header.includes(flag), flag);
  assert.match(header, /^__Host-subhub_panel=/);
  const cookie = sessionCookie(login);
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
  assert.equal(second.status, 202);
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
  assert.equal(minimum.status, 202);
  assert.equal(user(db, 'ab').username, 'ab');
  const maximum = await register(db, 'a'.repeat(32), { password: 'b'.repeat(256) }, '198.51.100.43');
  assert.equal(maximum.status, 202);
  assert.equal(countUsers(db), 3);
});

test('case-insensitive duplicate registration cannot overwrite an existing account', async t => {
  const db = await database(t);
  const before = user(db, 'Admin');
  const response = await register(db, '  aDmIn  ', { password: 'another-test-password', role: 'user' });
  assert.equal(response.status, 202);
  assert.equal(response.headers.get('Set-Cookie'), null);
  assert.deepEqual(user(db, 'Admin'), before);
  assert.equal(countUsers(db), 1);
});

test('concurrent case-insensitive registrations create one account with identical non-authenticating responses', async t => {
  const db = await database(t);
  const responses = await Promise.all([
    register(db, 'same-user', {}, '198.51.100.1'),
    register(db, 'SAME-USER', {}, '198.51.100.2'),
  ]);
  assert.deepEqual(responses.map(response => response.status), [202, 202]);
  assert.deepEqual(await responses[0].json(), await responses[1].json());
  assert.equal(responses.filter(response => response.headers.has('Set-Cookie')).length, 0);
  assert.equal(countUsers(db), 2);
  assert.equal(user(db, 'same-user').role, 'user');
});

test('shared IPs can register multiple accounts and only a fixed short request quota applies', async t => {
  const db = await database(t);
  const originalNow = Date.now;
  const start = Math.floor(originalNow() / 1000) * 1000;
  Date.now = () => start;
  try {
    for (let index = 0; index < 30; index++) assert.equal((await register(db, 'quota-user-' + index)).status, 202);
    const blocked = await register(db, 'quota-blocked');
    assert.equal(blocked.status, 429);
    assert.equal(blocked.headers.get('Set-Cookie'), null);
    assert.equal(blocked.headers.get('Retry-After'), '300');
    assert.equal(countUsers(db), 31);
    assert.equal((await register(db, 'another-ip', {}, '198.51.100.43')).status, 202);
    Date.now = () => start + 299_000;
    const stillBlocked = await register(db, 'still-blocked');
    assert.equal(stillBlocked.status, 429);
    assert.equal(stillBlocked.headers.get('Retry-After'), '1');
    Date.now = () => start + 300_000;
    assert.equal((await register(db, 'after-window')).status, 202);
    assert.equal(countUsers(db), 33);
  } finally {
    Date.now = originalNow;
  }
});

test('registration short-window holds return the same response for existing and unused usernames', async t => {
  const db = await database(t);
  assert.equal((await register(db, 'quota-owner')).status, 202);
  for (let index = 0; index < 29; index++) assert.equal((await register(db, 'ADMIN')).status, 202);
  const before = user(db, 'Admin');
  const existing = await register(db, 'ADMIN');
  const unused = await register(db, 'unused-username');
  assert.equal(existing.status, 429);
  assert.equal(unused.status, 429);
  assert.deepEqual(await existing.json(), await unused.json());
  assert.equal(existing.headers.get('Set-Cookie'), null);
  assert.equal(unused.headers.get('Set-Cookie'), null);
  assert.deepEqual(user(db, 'Admin'), before);
  assert.equal(countUsers(db), 2);
  assert.equal(db.sqlite.prepare('SELECT failures FROM login_attempts WHERE username=?')
    .get('register-attempt:' + defaultIp)!.failures, 30);
});

test('duplicate attempts exhaust the same short window without creating daily registration holds', async t => {
  const db = await database(t);
  for (let index = 0; index < 30; index++) {
    const duplicate = await register(db, 'Admin');
    assert.equal(duplicate.status, 202);
    assert.equal(duplicate.headers.get('Set-Cookie'), null);
  }
  const existing = await register(db, 'ADMIN');
  const unused = await register(db, 'unused-username');
  assert.equal(existing.status, 429);
  assert.equal(unused.status, 429);
  assert.deepEqual(await existing.json(), await unused.json());
  assert.equal(db.sqlite.prepare('SELECT failures FROM login_attempts WHERE username=?')
    .get('register-attempt:' + defaultIp)!.failures, 30);
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM login_attempts WHERE username LIKE 'register:%'").get()!.n, 0);
  assert.equal(countUsers(db), 1);
});

test('duplicate and account-capacity failures use one generic response without authenticating', async t => {
  const db = await database(t);
  const duplicate = await register(db, 'ADMIN');
  const duplicateBody = await duplicate.json();
  const insert = db.sqlite.prepare('INSERT INTO users(id,username,password_sha,role,created,session_version) VALUES(?,?,?,?,?,?)');
  for (let index = 0; index < 499; index++) {
    insert.run(`seed-${index}`, `seed-${index}`, 'synthetic-unused-hash', 'user', '2026-11-29T00:00:00.000Z', `seed-version-${index}`);
  }
  const capacity = await register(db, 'over-capacity');
  assert.equal(duplicate.status, 202);
  assert.equal(capacity.status, 202);
  assert.deepEqual(await capacity.json(), duplicateBody);
  assert.doesNotMatch(JSON.stringify(duplicateBody), /用户名已存在|账号数量已达上限/);
  assert.equal(duplicate.headers.get('Set-Cookie'), null);
  assert.equal(capacity.headers.get('Set-Cookie'), null);
  assert.equal(countUsers(db), 500);
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM login_attempts WHERE username LIKE 'register:%'").get()!.n, 0);
});

test('same-IP concurrent registrations allow multiple legitimate NAT users', async t => {
  const db = await database(t);
  const responses = await Promise.all([
    register(db, 'same-ip-a'),
    register(db, 'same-ip-b'),
  ]);
  assert.deepEqual(responses.map(response => response.status), [202, 202]);
  assert.equal(countUsers(db), 3);
});

test('invalid and duplicate registration attempts consume only the same short window', async t => {
  const db = await database(t);
  for (let index = 0; index < 3; index++) {
    assert.equal((await register(db, 'admin')).status, 202);
    assert.equal((await register(db, 'bad name')).status, 400);
  }
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM login_attempts WHERE username LIKE 'register:%'").get()!.n, 0);
  assert.equal((await register(db, 'valid-after-failures')).status, 202);
  assert.equal((await register(db, 'another-after-success')).status, 202);
  assert.equal(countUsers(db), 3);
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
  assert.deepEqual(responses.map(response => response.status), [202, 202]);
  assert.equal(countUsers(db), 500);
  assert.equal((await register(db, 'over-capacity')).status, 202);
  assert.equal(countUsers(db), 500);
});

test('administrator account creation honors the 500-account boundary and reuses deleted capacity', async t => {
  const db = await database(t);
  const insert = db.sqlite.prepare('INSERT INTO users(id,username,password_sha,role,created,session_version) VALUES(?,?,?,?,?,?)');
  for (let index = 0; index < 498; index++) {
    insert.run(`seed-${index}`, `seed-${index}`, 'synthetic-unused-hash', 'user', '2026-12-12', `seed-version-${index}`);
  }
  const admin = user(db, 'Admin');
  const create = (username: string, role = 'user') => authRoutes['POST /api/users/create'](context(db, 'POST', '/api/users/create', {
    username, password, role,
  }));
  const duplicate = await create('ADMIN');
  assert.equal(duplicate.status, 409);
  assert.match((await duplicate.json() as any).error, /用户名已存在/);
  assert.equal(countUsers(db), 499);
  assert.equal((await create('last-account')).status, 200);
  assert.equal(countUsers(db), 500);
  for (const role of ['user', 'admin']) {
    const rejected = await create('over-capacity-' + role, role);
    assert.equal(rejected.status, 409);
    assert.match((await rejected.json() as any).error, /账号数量已达上限.*500/);
    assert.equal(rejected.headers.get('Set-Cookie'), null);
    assert.equal(countUsers(db), 500);
  }
  const remove = context(db, 'POST', '/api/users/delete', { id: user(db, 'last-account').id });
  remove.session = { id: admin.id, username: admin.username, role: 'admin', version: admin.session_version };
  assert.equal((await authRoutes['POST /api/users/delete'](remove)).status, 200);
  assert.equal(countUsers(db), 499);
  assert.equal((await create('replacement-admin', 'admin')).status, 200);
  assert.equal(user(db, 'replacement-admin').role, 'admin');
  assert.equal(countUsers(db), 500);
  assert.deepEqual(user(db, 'Admin'), admin);
});

for (const publicRegistration of [false, true]) {
  test(`concurrent administrator creation and ${publicRegistration ? 'public registration' : 'another administrator creation'} cannot exceed 500 accounts`, async t => {
    const db = await database(t);
    const insert = db.sqlite.prepare('INSERT INTO users(id,username,password_sha,role,created,session_version) VALUES(?,?,?,?,?,?)');
    for (let index = 0; index < 498; index++) {
      insert.run(`seed-${index}`, `seed-${index}`, 'synthetic-unused-hash', 'user', '2026-12-12', `seed-version-${index}`);
    }
    const create = (username: string) => authRoutes['POST /api/users/create'](context(db, 'POST', '/api/users/create', {
      username, password, role: 'admin',
    }));
    const responses = await Promise.all([
      create('last-admin-a'),
      publicRegistration ? register(db, 'last-account-b') : create('last-account-b'),
    ]);
    assert.equal(countUsers(db), 500);
    assert.equal(Number(Boolean(user(db, 'last-admin-a'))) + Number(Boolean(user(db, 'last-account-b'))), 1);
    if (publicRegistration) {
      assert.ok([200, 409].includes(responses[0].status));
      assert.equal(responses[1].status, 202);
    } else {
      assert.deepEqual(responses.map(response => response.status).sort(), [200, 409]);
    }
  });
}

test('ordinary users can only access their subscription portal and account actions', async t => {
  const db = await database(t);
  const cookie = await registeredSession(db, 'portal-user');
  for (const [method, path] of [
    ['GET', '/api/my/subscription'], ['POST', '/api/my/subscription/request'],
    ['GET', '/api/my/overview'], ['GET', '/api/my/nodes'], ['GET', '/api/my/subscription/check'],
    ['POST', '/api/my/subscription/rotate'],
    ['GET', '/api/me/sessions'], ['POST', '/api/me/sessions/revoke'],
    ['POST', '/api/logout'], ['POST', '/api/me/password'], ['POST', '/api/me/sessions/revoke-all'],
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
    ['POST', '/api/users/password'],
    ['GET', '/api/settings'], ['POST', '/api/settings'], ['POST', '/api/import'],
    ['GET', '/api/subscription-requests'], ['POST', '/api/subscription-requests/review'],
    ['POST', '/api/my/subscription'], ['GET', '/api/my/subscription/request'],
    ['POST', '/api/my/overview'], ['POST', '/api/my/nodes'], ['POST', '/api/my/subscription/check'],
    ['GET', '/api/my/subscription/rotate'], ['DELETE', '/api/my/subscription/rotate'],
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
    ['GET', '/api/my/overview'], ['GET', '/api/my/nodes'], ['GET', '/api/my/subscription/check'],
    ['POST', '/api/my/subscription/rotate'],
  ]) assert.equal((await authorize(context(db, method, path)))?.status, 401, path);
  const response = await authRoutes['GET /api/me'](context(db, 'GET', '/api/me'));
  assert.equal(response.status, 401);
  assert.equal((await response.json() as any).authenticated, false);
});

test('ordinary users must verify their old password and cannot change another account password', async t => {
  const db = await database(t);
  const cookie = await registeredSession(db, 'password-user');
  const ownBefore = user(db, 'password-user');
  const adminBefore = user(db, 'Admin');
  const newPassword = 'changed-synthetic-password';
  async function change(data: Record<string, unknown>) {
    const ctx = context(db, 'POST', '/api/me/password', data, { cookie });
    assert.equal(await authorize(ctx), null);
    return authRoutes['POST /api/me/password'](ctx);
  }
  for (const old_password of [undefined, 'wrong-old-password']) {
    assert.equal((await change({ id: ownBefore.id, password: newPassword, old_password })).status, 403);
    assert.deepEqual(user(db, 'password-user'), ownBefore);
  }
  // A supplied cross-account id is ignored: this endpoint always changes the authenticated subject.
  const changed = await change({ id: adminBefore.id, password: newPassword, old_password: password });
  assert.equal(changed.status, 200);
  assert.match(changed.headers.get('Set-Cookie')!, /Max-Age=0/);
  assert.deepEqual(user(db, 'Admin'), adminBefore);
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
  const cookie = await registeredSession(db, 'single-cookie-user');
  const ctx = context(db, 'GET', '/api/me', {}, { cookie: cookie + '; ' + cookie });
  assert.equal(await getSession(ctx), null);
});

test('session token parser rejects trailing segments and malformed encodings', async t => {
  const db = await database(t);
  const cookie = await registeredSession(db, 'strict-cookie-user');
  const token = cookie.slice(cookie.indexOf('=') + 1);
  const [payload, sig] = token.split('.');
  for (const variant of [token + '.x', token + '.anything.else', token + '.?a=b', token + '.',
    '.' + sig, payload + '.', payload + '.' + sig.toUpperCase(), payload + '=.' + sig,
    payload + '.' + sig.slice(1), payload + ' .' + sig]) {
    const response = await authRoutes['GET /api/me'](context(db, 'GET', '/api/me', {}, {
      cookie: '__Host-subhub_panel=' + variant,
    }));
    assert.equal(response.status, 401, variant);
  }
  assert.ok(await getSession(context(db, 'GET', '/api/me', {}, { cookie })));
});

test('even correctly signed payloads require canonical base64url and scalar session claims', async t => {
  const db = await database(t);
  const base = { id: 'admin-id', version: 'admin-session-version', exp: Date.now() + 60000 };
  const secret = context(db, 'GET', '/api/me').env.SESSION_SECRET!;
  const variants: unknown[] = [null, [], { ...base, id: ['admin-id'] }, { ...base, id: 123 },
    { ...base, version: ['admin-session-version'] }, { ...base, exp: String(base.exp) },
    { ...base, exp: base.exp + 0.5 }, { ...base, exp: Date.now() - 1 }];
  for (const variant of variants) {
    const payload = Buffer.from(JSON.stringify(variant)).toString('base64url');
    const signature = createHmac('sha256', secret).update(payload).digest('hex');
    assert.equal(await getSession(context(db, 'GET', '/api/me', {}, {
      cookie: '__Host-subhub_panel=' + payload + '.' + signature,
    })), null);
  }
  const padded = Buffer.from(JSON.stringify(base)).toString('base64') + '=';
  const signature = createHmac('sha256', secret).update(padded).digest('hex');
  assert.equal(await getSession(context(db, 'GET', '/api/me', {}, {
    cookie: '__Host-subhub_panel=' + padded + '.' + signature,
  })), null);
});

test('registration quota hides username existence even at its boundary and ignores old daily holds', async t => {
  const db = await database(t);
  const current = Math.floor(Date.now() / 1000);
  db.sqlite.prepare('INSERT INTO login_attempts(username,failures,locked_until,updated_at) VALUES(?,1,?,?)')
    .run('register:' + defaultIp, current + 86400, current);
  const first = await register(db, 'created-after-old-hold');
  assert.equal(first.status, 202);
  const body = await first.text();
  for (let index = 1; index < 30; index++) {
    const response = await register(db, index % 2 ? 'admin' : 'created-' + index);
    assert.equal(response.status, 202);
    assert.equal(await response.text(), body);
    assert.equal(response.headers.get('Set-Cookie'), null);
  }
  const known = await register(db, 'admin'), unknown = await register(db, 'not-created');
  assert.equal(known.status, 429);
  assert.equal(unknown.status, 429);
  assert.deepEqual(await known.json(), await unknown.json());
  assert.equal(known.headers.get('Retry-After'), unknown.headers.get('Retry-After'));
  assert.equal(db.sqlite.prepare('SELECT failures FROM login_attempts WHERE username=?')
    .get('register-attempt:' + defaultIp)!.failures, 30);
});

test('ordinary callers receive one admin-password response before all validation and account lookups', async t => {
  const db = await database(t);
  const session = { id: 'ordinary-id', username: 'ordinary', role: 'user' as const, version: 'ordinary-version' };
  t.mock.method(db, 'prepare', () => { throw new Error('Unauthorized password reset must never query target state'); });
  for (const id of ['admin-id', 'missing-id', '', [], null]) {
    for (const password of ['short', 'valid-new-password', null]) {
      const ctx = context(db, 'POST', '/api/users/password', { id, password });
      ctx.session = session;
      const response = await authRoutes['POST /api/users/password'](ctx);
      assert.equal(response.status, 403);
      assert.deepEqual(await response.json(), { ok: false, error: '需要管理员权限', need_admin: true });
    }
  }
});

test('users can revoke all their own sessions without modifying another account', async t => {
  const db = await database(t);
  const first = await registeredSession(db, 'revoke-user');
  const second = sessionCookie(await authRoutes['POST /api/login'](context(db, 'POST', '/api/login', {
    username: 'revoke-user', password,
  })));
  const adminBefore = user(db, 'Admin');
  const ctx = context(db, 'POST', '/api/me/sessions/revoke-all', { id: 'admin-id' }, { cookie: first });
  assert.equal(await authorize(ctx), null);
  const response = await authRoutes['POST /api/me/sessions/revoke-all'](ctx);
  assert.equal(response.status, 200);
  assert.match(response.headers.get('Set-Cookie')!, /Max-Age=0/);
  for (const cookie of [first, second]) assert.equal(await getSession(context(db, 'GET', '/api/me', {}, { cookie })), null);
  assert.deepEqual(user(db, 'Admin'), adminBefore);
});

test('self-service password verification is rate limited and cannot prolong the fixed window', async t => {
  const db = await database(t);
  const cookie = await registeredSession(db, 'password-quota-user');
  const before = user(db, 'password-quota-user');
  const originalNow = Date.now;
  let clock = Math.floor(originalNow() / 1000) * 1000;
  Date.now = () => clock;
  try {
    const change = async (old_password = 'wrong-old-password') => {
      const ctx = context(db, 'POST', '/api/me/password', { password: 'valid-new-password', old_password }, { cookie });
      assert.equal(await authorize(ctx), null);
      return authRoutes['POST /api/me/password'](ctx);
    };
    for (let index = 0; index < 10; index++) assert.equal((await change()).status, 403);
    clock += 299000;
    const limited = await change(password);
    assert.equal(limited.status, 429);
    assert.equal(limited.headers.get('Retry-After'), '1');
    assert.deepEqual(user(db, 'password-quota-user'), before);
    clock += 1000;
    assert.equal((await change(password)).status, 200);
    assert.notEqual(user(db, 'password-quota-user').session_version, before.session_version);
  } finally { Date.now = originalNow; }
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
