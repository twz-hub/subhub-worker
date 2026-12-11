import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { authRoutes } from '../src/auth';
import { D1UsageGuard, meteredDatabase } from '../src/cloud-runtime';
import type { Context, Env } from '../src/types';
import { sha256 } from '../src/util';
import { FINGERPRINT_VERSION } from '../src/parser';

register('data:text/javascript,' + encodeURIComponent(`
  export function resolve(specifier, context, nextResolve) {
    if (specifier === 'cloudflare:sockets') return {
      url: 'data:text/javascript,export function connect(){throw new Error("UNEXPECTED_SOCKET_CALL")}', shortCircuit: true
    };
    return nextResolve(specifier);
  }
`), import.meta.url);
const { applicationFetch } = await import('../src/application.ts');

class MemoryD1 {
  readonly sqlite = new DatabaseSync(':memory:');
  sessionReadFailure?: string;
  constructor() {
    for (const file of ['0001_initial.sql', '0003_subscription_access.sql']) {
      this.sqlite.exec(readFileSync(new URL('../migrations/' + file, import.meta.url), 'utf8'));
    }
  }
  prepare(sql: string) {
    const database = this;
    const statement = {
      sql, values: [] as unknown[],
      bind(...values: unknown[]) { this.values = values; return this; },
      async all<T>() {
        if (database.sessionReadFailure && sql === 'SELECT id,username,role,session_version FROM users WHERE id=?') {
          throw new Error(database.sessionReadFailure);
        }
        const results = database.sqlite.prepare(sql).all(...this.values) as T[];
        const rowsWritten = Number((database.sqlite.prepare('SELECT changes() AS n').get() as { n: number }).n) || 0;
        return { results, success: true, meta: { rows_read: results.length, rows_written: rowsWritten, changes: rowsWritten } };
      },
      async first<T>() { return (database.sqlite.prepare(sql).get(...this.values) as T | undefined) ?? null; },
      async run() {
        const result = database.sqlite.prepare(sql).run(...this.values);
        return { results: [], success: true, meta: { changes: Number(result.changes), rows_written: Number(result.changes) } };
      },
    };
    return statement;
  }
  async batch(statements: Array<{ sql: string; values: unknown[] }>) {
    this.sqlite.exec('BEGIN');
    try {
      const results = statements.map(statement => {
        const rows = this.sqlite.prepare(statement.sql).all(...statement.values);
        const changes = Number((this.sqlite.prepare('SELECT changes() AS n').get() as { n: number }).n) || 0;
        return { results: rows, success: true, meta: { rows_read: rows.length, rows_written: changes, changes } };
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

function context(db: MemoryD1, method: string, path: string, body?: unknown): Context {
  const url = new URL(path, 'https://panel.example.invalid');
  const headers = new Headers();
  if (body !== undefined) headers.set('Content-Type', 'application/json');
  return { env: { DB: db as unknown as D1Database, SESSION_SECRET: 'synthetic-session-secret-at-least-32-characters' } as Env,
    url, request: new Request(url, { method, headers }), data: body as Record<string, unknown> || {} };
}

test('new administrator features are wired through the authenticated application routes', async t => {
  const db = new MemoryD1();
  t.after(() => db.close());
  const password = 'synthetic-admin-password';
  db.sqlite.prepare('INSERT INTO users(id,username,password_sha,role,created,session_version) VALUES(?,?,?,?,?,?)')
    .run('admin-id', 'admin-user', await sha256(password), 'admin', '2026-12-05 00:00:00', 'admin-version');
  const login = await authRoutes['POST /api/login'](context(db, 'POST', '/api/login', { username: 'admin-user', password }));
  assert.equal(login.status, 200);
  const cookie = login.headers.get('Set-Cookie')!.split(';')[0];

  const request = (path: string) => new Request('https://panel.example.invalid' + path, { headers: { Cookie: cookie } });
  const health = await applicationFetch(request('/api/analytics/health?days=7'), { DB: db as unknown as D1Database,
    SESSION_SECRET: 'synthetic-session-secret-at-least-32-characters' } as Env);
  assert.equal(health.status, 200);
  const analytics = await health.json() as any;
  assert.equal(analytics.analytics.days, 7);
  assert.equal(analytics.analytics.total, 0);

  const security = await applicationFetch(request('/api/security/summary'), { DB: db as unknown as D1Database,
    SESSION_SECRET: 'synthetic-session-secret-at-least-32-characters' } as Env);
  assert.equal(security.status, 200);
  assert.equal((await security.json() as any).accounts.administrators, 1);

  const sources = await applicationFetch(request('/api/subs/tools'), { DB: db as unknown as D1Database,
    SESSION_SECRET: 'synthetic-session-secret-at-least-32-characters' } as Env);
  assert.deepEqual(await sources.json(), { ok: true, sources: [] });

  const invalidPeriod = await applicationFetch(request('/api/analytics/health?days=365'), { DB: db as unknown as D1Database,
    SESSION_SECRET: 'synthetic-session-secret-at-least-32-characters' } as Env);
  assert.equal(invalidPeriod.status, 400);
  const anonymous = await applicationFetch(new Request('https://panel.example.invalid/api/subs/tools'), { DB: db as unknown as D1Database,
    SESSION_SECRET: 'synthetic-session-secret-at-least-32-characters' } as Env);
  assert.equal(anonymous.status, 401);
});

test('session service failures preserve signed sessions and recover without another login', async t => {
  const db = new MemoryD1();
  t.after(() => db.close());
  const password = 'synthetic-session-recovery-password';
  db.sqlite.prepare('INSERT INTO users(id,username,password_sha,role,created,session_version) VALUES(?,?,?,?,?,?)')
    .run('recovery-admin', 'recovery-admin', await sha256(password), 'admin', '2026-12-12', 'recovery-version');
  db.sqlite.prepare('INSERT INTO settings(key,value) VALUES(?,?)').run('fingerprint_version', String(FINGERPRINT_VERSION));
  const login = await authRoutes['POST /api/login'](context(db, 'POST', '/api/login', {
    username: 'recovery-admin', password,
  }));
  assert.equal(login.status, 200);
  const cookie = login.headers.get('Set-Cookie')!.split(';')[0];
  const env = { ...context(db, 'GET', '/api/me').env,
    DB: meteredDatabase(db as unknown as D1Database, new D1UsageGuard()) };
  const request = (path: string) => new Request('https://panel.example.invalid' + path, {
    headers: { Cookie: cookie },
  });

  db.sessionReadFailure = 'SYNTHETIC_PRIVATE_DATABASE_DETAIL';
  for (const path of ['/api/me', '/api/security/summary']) {
    const response = await applicationFetch(request(path), env);
    assert.equal(response.status, 503, path);
    const body = await response.json() as any;
    assert.equal(body.auth, undefined, 'temporary failures must not signal an expired login');
    assert.equal(body.authenticated, undefined);
    assert.doesNotMatch(JSON.stringify(body), /SYNTHETIC_PRIVATE_DATABASE_DETAIL/);
    assert.equal(response.headers.get('Set-Cookie'), null);
  }

  db.sessionReadFailure = undefined;
  const originalSecret = env.SESSION_SECRET;
  for (const invalidSecret of [undefined, 'SYNTHETIC_TOO_SHORT', 'replace-SYNTHETIC_PRIVATE_SESSION_CONFIG']) {
    env.SESSION_SECRET = invalidSecret;
    for (const path of ['/api/me', '/api/security/summary']) {
      const response = await applicationFetch(request(path), env);
      assert.equal(response.status, 503, path);
      const body = await response.json() as any;
      assert.equal(body.auth, undefined);
      assert.equal(body.authenticated, undefined);
      assert.doesNotMatch(JSON.stringify(body), /SYNTHETIC|replace-/);
      assert.equal(response.headers.get('Set-Cookie'), null);
    }
  }
  env.SESSION_SECRET = originalSecret;
  for (const path of ['/api/me', '/api/security/summary']) {
    assert.equal((await applicationFetch(request(path), env)).status, 200, path);
  }
});

test('restore resource checks run after authorization and before any restore handler mutation', async t => {
  const db = new MemoryD1();
  t.after(() => db.close());
  const password = 'synthetic-restore-password';
  const env = { DB: db as unknown as D1Database,
    SESSION_SECRET: 'synthetic-session-secret-at-least-32-characters' } as Env;
  for (const [id, role] of [['restore-admin', 'admin'], ['restore-reader', 'user']]) {
    db.sqlite.prepare('INSERT INTO users(id,username,password_sha,role,created,session_version) VALUES(?,?,?,?,?,?)')
      .run(id, id, await sha256(password), role, '2026-12-05', id + '-version');
  }
  db.sqlite.prepare('INSERT INTO settings(key,value) VALUES(?,?)').run('fingerprint_version', String(FINGERPRINT_VERSION));
  const login = async (username: string) => {
    const response = await authRoutes['POST /api/login'](context(db, 'POST', '/api/login', { username, password }));
    assert.equal(response.status, 200);
    return response.headers.get('Set-Cookie')!.split(';')[0];
  };
  const admin = await login('restore-admin'), reader = await login('restore-reader');
  const request = (path: string, body: string, cookie = '') => new Request('https://panel.example.invalid' + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie }, body,
  });
  const before = Number(db.sqlite.prepare('SELECT total_changes() AS n').get()!.n);
  const bad = '{"nodes":[],"unused":[{}]}';
  assert.equal((await applicationFetch(request('/api/restore', bad), env)).status, 401);
  assert.equal((await applicationFetch(request('/api/restore', bad, reader), env)).status, 403);
  const unknown = await applicationFetch(request('/api/restore', bad, admin), env);
  assert.equal(unknown.status, 400);
  assert.match((await unknown.json() as any).error, /顶层字段/);
  const nested = '{"nodes":[],"settings":' + '['.repeat(40) + '0' + ']'.repeat(40) + '}';
  const depth = await applicationFetch(request('/api/restore', nested, admin), env);
  assert.equal(depth.status, 400);
  assert.match((await depth.json() as any).error, /结构过于复杂/);
  const complexApi = '{"unused":[' + '{},'.repeat(20_000) + '{}]}';
  const api = await applicationFetch(request('/api/nodes/import', complexApi, admin), env);
  assert.equal(api.status, 400);
  assert.match((await api.json() as any).error, /结构过于复杂/);
  assert.equal(Number(db.sqlite.prepare('SELECT total_changes() AS n').get()!.n), before);
});
