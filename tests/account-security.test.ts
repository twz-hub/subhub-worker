import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import { accountSecurityRoutes } from '../src/account-security';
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
      async all() { return { results: database.sqlite.prepare(sql).all(...this.args), success: true, meta: { changes: 0 } }; },
      async run() {
        const result = database.sqlite.prepare(sql).run(...this.args);
        return { results: [], success: true, meta: { changes: Number(result.changes) } };
      },
    };
  }
  async batch(statements: Array<{ sql: string; args: any[] }>) {
    this.sqlite.exec('BEGIN');
    try {
      const results = statements.map(statement => {
        const result = this.sqlite.prepare(statement.sql).all(...statement.args);
        return { results: Array.isArray(result) ? result : [], success: true, meta: { changes: 0 } };
      });
      this.sqlite.exec('COMMIT');
      return results;
    } catch (error) {
      this.sqlite.exec('ROLLBACK');
      throw error;
    }
  }
  close() { this.sqlite.close(); }
}

const adminPassword = 'synthetic-admin-password';
function context(db: MemoryD1, method: string, path: string, data: Record<string, unknown> = {}, cookie = ''): Context {
  const url = new URL(path, 'https://panel.example.invalid');
  const headers = new Headers();
  if (cookie) headers.set('Cookie', cookie);
  return { env: { DB: db as unknown as D1Database, SESSION_SECRET: 'synthetic-session-secret-at-least-32-characters' } as Env,
    url, data, request: new Request(url, { method, headers }) };
}
function cookie(response: Response) {
  assert.ok(response.headers.has('Set-Cookie'));
  return response.headers.get('Set-Cookie')!.split(';')[0];
}
async function database(t: TestContext) {
  const db = new MemoryD1();
  t.after(() => db.close());
  db.sqlite.prepare('INSERT INTO users(id,username,password_sha,role,created,session_version) VALUES(?,?,?,?,?,?)')
    .run('admin-id', 'Admin', await sha256(adminPassword), 'admin', '2026-12-01 00:00:00', 'admin-session-version');
  const login = await authRoutes['POST /api/login'](context(db, 'POST', '/api/login', { username: 'Admin', password: adminPassword }));
  assert.equal(login.status, 200);
  return { db, adminCookie: cookie(login) };
}

test('security summary reports aggregate protections without account or credential identifiers', async t => {
  const { db, adminCookie } = await database(t);
  db.sqlite.prepare('INSERT INTO users(id,username,password_sha,role,created,session_version) VALUES(?,?,?,?,?,?)')
    .run('reader-id', 'private-reader-name', 'pbkdf2$synthetic-salt$synthetic-digest', 'user', '2026-12-01 00:00:00', 'reader-session-version');
  db.sqlite.prepare('INSERT INTO users(id,username,password_sha,role,created,session_version) VALUES(?,?,?,?,?,?)')
    .run('legacy-id', 'private-legacy-name', 'a'.repeat(64), 'user', '2026-12-01 00:00:00', 'legacy-session-version');
  const expiry = Math.floor(Date.now() / 1000) + 120;
  const attempts = db.sqlite.prepare('INSERT INTO login_attempts(username,failures,locked_until,updated_at) VALUES(?,?,?,?)');
  attempts.run('ip:198.51.100.10', 100, expiry, expiry - 100);
  attempts.run('ip:198.51.100.11', 9, expiry, expiry - 100);
  attempts.run('login:198.51.100.10:reader', 10, expiry, expiry - 100);
  attempts.run('register-attempt:198.51.100.12', 30, expiry, expiry - 100);
  attempts.run('register:198.51.100.13', 1, expiry + 86000, expiry - 100);

  const anonymous = context(db, 'GET', '/api/security/summary');
  assert.equal((await authorize(anonymous))?.status, 401);
  assert.equal((await accountSecurityRoutes['GET /api/security/summary'](anonymous)).status, 401);
  const admin = context(db, 'GET', '/api/security/summary', {}, adminCookie);
  assert.equal(await authorize(admin), null);
  const response = await accountSecurityRoutes['GET /api/security/summary'](admin);
  assert.equal(response.status, 200);
  const body = await response.json() as any;
  assert.deepEqual(body.accounts, { total: 3, administrators: 1, pbkdf2_passwords: 2, legacy_sha256_passwords: 1 });
  assert.deepEqual(body.protections, {
    password_min_length: 12, password_max_length: 256, pbkdf2_iterations: 100000, session_lifetime_days: 7,
    login_lockout_minutes: 5, login_ip_attempt_limit: 100, login_pair_attempt_limit: 10,
    locked_login_ips: 1, locked_login_pairs: 1, registration_window_minutes: 5,
    registration_attempt_limit: 30, registration_throttles: 1,
  });
  assert.equal(body.session_model, 'signed-cookie-versioned');
  assert.doesNotMatch(JSON.stringify(body), /private-(?:reader|legacy)-name|198\.51\.100|synthetic-digest|password_sha|session-version/);
});

test('administrator can revoke another account sessions, but cannot revoke their own by mistake', async t => {
  const { db, adminCookie } = await database(t);
  const registration = await authRoutes['POST /api/register'](context(db, 'POST', '/api/register', {
    username: 'reader', password: 'synthetic-reader-password',
  }));
  assert.equal(registration.status, 202);
  const login = await authRoutes['POST /api/login'](context(db, 'POST', '/api/login', {
    username: 'reader', password: 'synthetic-reader-password',
  }));
  assert.equal(login.status, 200);
  const readerCookie = cookie(login);
  const readerId = (db.sqlite.prepare('SELECT id FROM users WHERE username=?').get('reader') as { id: string }).id;
  const previous = db.sqlite.prepare('SELECT session_version FROM users WHERE id=?').get(readerId) as { session_version: string };
  const request = context(db, 'POST', '/api/security/revoke-sessions', { user_id: readerId }, adminCookie);
  assert.equal(await authorize(request), null);
  const response = await accountSecurityRoutes['POST /api/security/revoke-sessions'](request);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { revoked: true, ok: true });
  const next = db.sqlite.prepare('SELECT session_version FROM users WHERE id=?').get(readerId) as { session_version: string };
  assert.notEqual(next.session_version, previous.session_version);
  assert.equal(await getSession(context(db, 'GET', '/api/me', {}, readerCookie)), null);

  const self = context(db, 'POST', '/api/security/revoke-sessions', { user_id: 'admin-id' }, adminCookie);
  assert.equal(await authorize(self), null);
  const selfResponse = await accountSecurityRoutes['POST /api/security/revoke-sessions'](self);
  assert.equal(selfResponse.status, 400);
  assert.equal((db.sqlite.prepare('SELECT session_version FROM users WHERE id=?').get('admin-id') as any).session_version,
    'admin-session-version');
  const absentContext = context(db, 'POST', '/api/security/revoke-sessions', { user_id: 'missing-id' }, adminCookie);
  assert.equal(await authorize(absentContext), null);
  const absent = await accountSecurityRoutes['POST /api/security/revoke-sessions'](absentContext);
  assert.equal(absent.status, 404);
  for (const user_id of ['', '../admin', 'x'.repeat(129), 12, null]) {
    const invalidContext = context(db, 'POST', '/api/security/revoke-sessions', { user_id }, adminCookie);
    assert.equal(await authorize(invalidContext), null);
    const invalid = await accountSecurityRoutes['POST /api/security/revoke-sessions'](invalidContext);
    assert.equal(invalid.status, 400, String(user_id));
  }
});

test('ordinary users cannot read the security summary or revoke sessions', async t => {
  const { db, adminCookie } = await database(t);
  const registration = await authRoutes['POST /api/register'](context(db, 'POST', '/api/register', {
    username: 'ordinary-user', password: 'synthetic-ordinary-password',
  }));
  assert.equal(registration.status, 202);
  const login = await authRoutes['POST /api/login'](context(db, 'POST', '/api/login', {
    username: 'ordinary-user', password: 'synthetic-ordinary-password',
  }));
  const userCookie = cookie(login);
  for (const [method, path, body] of [
    ['GET', '/api/security/summary', {}], ['POST', '/api/security/revoke-sessions', { user_id: 'admin-id' }],
  ] as const) {
    const request = context(db, method, path, body, userCookie);
    const denied = await authorize(request);
    assert.equal(denied?.status, 403);
    assert.equal((await accountSecurityRoutes[`${method} ${path}`](request)).status, 403);
  }
  const before = db.sqlite.prepare('SELECT session_version FROM users WHERE id=?').get('admin-id') as { session_version: string };
  assert.equal(before.session_version, 'admin-session-version');
  assert.ok(adminCookie);
});
