import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { authRoutes, getSession } from '../src/auth';
import { clashStatus, syncClash } from '../src/clash';
import { publicURL } from '../src/fetch';
import type { Context, Env } from '../src/types';
import { isPrivateHost, sha256 } from '../src/util';
import { syntheticEgress } from './helpers/synthetic-egress.ts';

// Execute the real SQL against a new in-memory SQLite database for each test.
class MemoryD1 {
  readonly sqlite = new DatabaseSync(':memory:');
  userReads = 0;
  failPasswordUpgrade = false;
  failSessionRead = false;
  beforeUserRead?: () => Promise<void>;

  constructor() {
    this.sqlite.exec(readFileSync(new URL('../migrations/0001_initial.sql', import.meta.url), 'utf8'));
  }
  prepare(sql: string) {
    const database = this;
    const prepared = {
      sql, args: [] as any[],
      bind(...args: any[]) { this.args = args; return this; },
      async first() {
        if (database.failSessionRead && sql === 'SELECT id,username,role,session_version FROM users WHERE id=?') {
          throw new Error('synthetic session lookup failure');
        }
        if (sql === 'SELECT * FROM users WHERE username=?') {
          database.userReads++;
          await database.beforeUserRead?.();
        }
        return database.sqlite.prepare(sql).get(...this.args) ?? null;
      },
      async all() {
        return { results: database.sqlite.prepare(sql).all(...this.args), success: true, meta: { changes: 0 } };
      },
      async run() {
        if (database.failPasswordUpgrade && sql === 'UPDATE users SET password_sha=? WHERE id=? AND password_sha=?') {
          database.failPasswordUpgrade = false;
          throw new Error('synthetic password upgrade failure');
        }
        return database.execute(this);
      },
    };
    return prepared;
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
  attempts(key: string) {
    return this.sqlite.prepare('SELECT * FROM login_attempts WHERE username=?').get(key) as {
      username: string; failures: number; locked_until: number; updated_at: number;
    } | undefined;
  }
  close() { this.sqlite.close(); }
}

const password = 'a-valid-test-password';
const sessionSecret = 'test-session-secret-used-only-in-memory-123456789';
const setupToken = 'test-setup-token-used-only-in-memory-123456789';
function environment(db: MemoryD1): Env {
  return { DB: db as unknown as D1Database, REMOTE_HTTP_ENABLED: 'true', EGRESS: syntheticEgress,
    SESSION_SECRET: sessionSecret, SETUP_TOKEN: setupToken } as Env;
}
function context(db: MemoryD1, path: string, data: Record<string, unknown>, ip = '198.51.100.10'): Context {
  const url = new URL(path, 'https://panel.example.invalid');
  return { env: environment(db), url, data,
    request: new Request(url, { method: 'POST', headers: { 'CF-Connecting-IP': ip } }) };
}
async function seedUser(db: MemoryD1, username = 'admin', hash?: string) {
  db.sqlite.prepare('INSERT INTO users(id,username,password_sha,role,created,session_version) VALUES(?,?,?,?,?,?)')
    .run(username + '-id', username, hash ?? await sha256(password), 'admin', '2026-11-18T00:00:00.000Z', 'test-session-version');
}
function login(db: MemoryD1, supplied = 'wrong-password', username = 'admin', ip?: string) {
  return authRoutes['POST /api/login'](context(db, '/api/login', { username, password: supplied }, ip));
}
function signedCookie(payload: Record<string, unknown>) {
  const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signature = createHmac('sha256', sessionSecret).update(encoded).digest('hex');
  return `__Host-subhub_panel=${encoded}.${signature}`;
}
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

test('IPv6 screening rejects special-use and reserved ranges while allowing public unicast', () => {
  for (const hostname of ['localhost.', 'service.local.']) {
    assert.equal(isPrivateHost(hostname), true, hostname);
    assert.throws(() => publicURL(`http://${hostname}/feed`));
  }
  for (const address of [
    '2001:2::1',
    '2001:0002:0000:0000:0000:0000:0000:0001',
    '2001:2:0:ffff::1',
    '2001:2:1::1',
    '2001:100::1',
    '2001:20::1',
    '2001:db8::1',
    '2001:4:113::1',
    '3fff::1',
    '3fff:0fff::1',
    '5f00::1',
    '::ffff:8.8.8.8',
    '192.0.2.1',
    '192.0.2.255',
  ]) assert.equal(isPrivateHost(address), true, address);

  for (const address of ['2606:4700:4700::1111', '2001:3::1', '2001:4:112::1', '2001:30::1', '2001:0200::1', '3fff:1000::1']) {
    assert.equal(isPrivateHost(address), false, address);
  }
});
async function pbkdf2(value: string) {
  const salt = '0123456789abcdef0123456789abcdef';
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', encoder.encode(value), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt: encoder.encode(salt), iterations: 100000, hash: 'SHA-256' }, key, 256);
  return `pbkdf2$${salt}$${Buffer.from(bits).toString('hex')}`;
}

test('parallel password guesses reserve only ten IP-account attempts before password verification', async () => {
  const db = new MemoryD1();
  try {
    await seedUser(db, 'admin', await pbkdf2(password));
    const responses = await Promise.all(Array.from({ length: 24 }, () => login(db)));
    assert.equal(responses.filter(response => response.status === 401).length, 10);
    assert.equal(responses.filter(response => response.status === 429).length, 14);
    assert.equal(db.userReads, 10);
    assert.equal(db.attempts('ip:198.51.100.10')?.failures, 10);
    assert.equal(db.attempts('login:198.51.100.10:admin')?.failures, 10);
  } finally { db.close(); }
});

test('serial guesses stop at ten and denied requests do not extend the five-minute window', async () => {
  const db = new MemoryD1(), realNow = Date.now;
  let clock = 1_800_000_000_000;
  Date.now = () => clock;
  try {
    await seedUser(db);
    for (let count = 0; count < 10; count++) assert.equal((await login(db)).status, 401);
    const expiry = db.attempts('ip:198.51.100.10')!.locked_until;
    clock += 299_000;
    const denied = await login(db);
    assert.equal(denied.status, 429);
    assert.equal(denied.headers.get('Retry-After'), '1');
    assert.equal((await denied.json() as any).retry_after, 1);
    assert.equal(db.attempts('ip:198.51.100.10')!.locked_until, expiry);
    clock += 1_000;
    assert.equal((await login(db)).status, 401);
    assert.equal(db.attempts('ip:198.51.100.10')!.failures, 1);
    assert.equal(db.attempts('ip:198.51.100.10')!.locked_until, expiry + 300);
  } finally { Date.now = realNow; db.close(); }
});

test('failed guesses from different IPs do not lock a valid account', async () => {
  const db = new MemoryD1();
  try {
    await seedUser(db);
    for (let count = 0; count < 10; count++) {
      assert.equal((await login(db, 'wrong-password', count % 2 ? 'ADMIN' : 'admin', `198.51.100.${count + 1}`)).status, 401);
    }
    assert.equal((await login(db, password, 'admin', '203.0.113.99')).status, 200);
    assert.equal(db.userReads, 11);
    assert.equal(db.attempts('admin'), undefined);
  } finally { db.close(); }
});

test('higher aggregate IP quota still limits password spraying across account names', async () => {
  const db = new MemoryD1(), realNow = Date.now;
  let clock = 1_800_000_000_000;
  Date.now = () => clock;
  try {
    await seedUser(db);
    for (let index = 0; index < 60; index++) assert.equal((await login(db, 'wrong', `user-${index}`)).status, 401);
    const workLimited = await login(db, 'wrong', 'limited-before-next-minute');
    assert.equal(workLimited.status, 429);
    assert.equal(workLimited.headers.get('Retry-After'), '60');
    assert.equal(db.attempts('ip:198.51.100.10')?.failures, 60);
    clock += 60_000;
    const responses = await Promise.all(Array.from({ length: 64 }, (_, index) => login(db, 'wrong', `user-${index + 60}`)));
    assert.equal(responses.filter(response => response.status === 401).length, 40);
    assert.equal(responses.filter(response => response.status === 429).length, 24);
    assert.equal(db.userReads, 100);
    assert.equal(db.attempts('ip:198.51.100.10')?.failures, 100);
    assert.equal(db.attempts('auth-work:login')?.failures, 40);
    assert.equal((await login(db, 'wrong', 'aggregate-limit')).headers.get('Retry-After'), '240');
  } finally { Date.now = realNow; db.close(); }
});

test('one account pair lock does not deny other valid accounts sharing the same NAT', async () => {
  const db = new MemoryD1();
  try {
    await seedUser(db, 'admin', await pbkdf2(password));
    await seedUser(db, 'another-user', await pbkdf2(password));
    for (let count = 0; count < 10; count++) assert.equal((await login(db, 'incorrect', 'probe-user')).status, 401);
    for (let count = 0; count < 20; count++) assert.equal((await login(db, 'incorrect', 'probe-user')).status, 429);
    assert.equal((await login(db, password, 'admin')).status, 200);
    assert.equal((await login(db, password, 'another-user')).status, 200);
    assert.equal(db.attempts('ip:198.51.100.10')?.failures, 10);
  } finally { db.close(); }
});

test('login rejects coerced credential types and overlong usernames without authenticating', async () => {
  const db = new MemoryD1();
  try {
    await seedUser(db, 'a'.repeat(32));
    const invalid = [undefined, null, false, 123456789012, ['a'.repeat(32)], { value: 'a'.repeat(32) }];
    for (const value of invalid) {
      for (const data of [{ username: value, password }, { username: 'a'.repeat(32), password: value }]) {
        const response = await authRoutes['POST /api/login'](context(db, '/api/login', data));
        assert.equal(response.status, 400);
        assert.equal(response.headers.get('Set-Cookie'), null);
      }
    }
    const overlong = await login(db, password, 'a'.repeat(33));
    assert.equal(overlong.status, 401);
    assert.equal(overlong.headers.get('Set-Cookie'), null);
    assert.equal(db.userReads, 0);
  } finally { db.close(); }
});

test('malformed usernames cannot consume another IP or setup limiter key', async () => {
  const db = new MemoryD1();
  try {
    await seedUser(db);
    for (const username of ['ip:203.0.113.99', 'setup:203.0.113.99']) {
      assert.equal((await login(db, 'wrong', username)).status, 401);
      assert.equal(db.attempts(username), undefined);
    }
    assert.equal(db.attempts('ip:198.51.100.10')?.failures, 2);
    assert.equal(db.userReads, 0);
  } finally { db.close(); }
});

test('successful PBKDF2 and legacy logins retain signed sessions; legacy hashes upgrade to PBKDF2', async () => {
  const db = new MemoryD1();
  try {
    await seedUser(db, 'modern', await pbkdf2(password));
    await seedUser(db, 'legacy');
    for (const username of ['modern', 'legacy']) {
      for (let count = 0; count < 12; count++) {
        const response = await login(db, password, username);
        assert.equal(response.status, 200);
        if (username === 'legacy' && count === 0) {
          const stored = db.sqlite.prepare('SELECT password_sha FROM users WHERE id=?').get('legacy-id') as { password_sha: string };
          assert.match(stored.password_sha, /^pbkdf2\$/);
          assert.notEqual(stored.password_sha, await sha256(password));
        }
        const cookie = response.headers.get('Set-Cookie')!;
        assert.match(cookie, /; HttpOnly; SameSite=Strict; Max-Age=604800; Secure$/);
        const ctx = context(db, '/api/me', {});
        ctx.request = new Request(ctx.url, { headers: { Cookie: cookie.split(';')[0] } });
        assert.deepEqual(await getSession(ctx), { id: username + '-id', username, role: 'admin', version: 'test-session-version' });
      }
    }
    const upgraded = db.sqlite.prepare('SELECT password_sha FROM users WHERE id=?').get('legacy-id') as { password_sha: string };
    assert.match(upgraded.password_sha, /^pbkdf2\$/);
    assert.equal(db.attempts('ip:198.51.100.10')?.failures, 0);
  } finally { db.close(); }
});

test('session lookup infrastructure failures propagate instead of becoming anonymous sessions', async () => {
  const db = new MemoryD1();
  try {
    await seedUser(db);
    const ctx = context(db, '/api/me', {});
    ctx.request = new Request(ctx.url, { headers: { Cookie: signedCookie({ id: 'admin-id', version: 'test-session-version', exp: Date.now() + 60_000 }) } });
    db.failSessionRead = true;
    await assert.rejects(getSession(ctx), /synthetic session lookup failure/);

    db.failSessionRead = false;
    ctx.env.CLOUD = { checkDeviceSession: async () => { throw new Error('synthetic device-session lookup failure'); } } as unknown as Env['CLOUD'];
    ctx.request = new Request(ctx.url, { headers: { Cookie: signedCookie({ id: 'admin-id', version: 'test-session-version',
      exp: Date.now() + 60_000, sid: 'a'.repeat(32) }) } });
    await assert.rejects(getSession(ctx), /synthetic device-session lookup failure/);
  } finally { db.close(); }
});

test('successful login work is bounded by one persistent budget across account names and IPs', async t => {
  const db = new MemoryD1();
  try {
    const hash = await pbkdf2(password);
    await seedUser(db, 'first-user', hash);
    await seedUser(db, 'second-user', hash);
    const deriveBits = crypto.subtle.deriveBits.bind(crypto.subtle);
    let derivations = 0;
    t.mock.method(crypto.subtle, 'deriveBits', (...args: Parameters<SubtleCrypto['deriveBits']>) => {
      derivations++;
      return deriveBits(...args);
    });
    for (let index = 0; index < 60; index++) {
      assert.equal((await login(db, password, index % 2 ? 'first-user' : 'second-user', `198.51.100.${index + 1}`)).status, 200);
    }
    const denied = await login(db, password, 'first-user', '203.0.113.50');
    assert.equal(denied.status, 429);
    assert.equal(denied.headers.get('Set-Cookie'), null);
    assert.ok(Number(denied.headers.get('Retry-After')) > 0);
    assert.equal(derivations, 60, 'rejected correct passwords must not start PBKDF2 work');
    assert.equal(db.attempts('auth-work:login')?.failures, 60);
    assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM login_attempts WHERE username LIKE 'auth-work:%'").get()!.n, 1);
    assert.equal(db.attempts('ip:203.0.113.50')?.failures, 0);
    assert.equal(db.attempts('login:203.0.113.50:first-user')?.failures, 0);
  } finally { db.close(); }
});

test('unknown and non-PBKDF2 accounts perform password-hash work before returning the same login failure', async t => {
  const db = new MemoryD1();
  try {
    await seedUser(db, 'legacy-user');
    const deriveBits = crypto.subtle.deriveBits.bind(crypto.subtle);
    let derivations = 0;
    t.mock.method(crypto.subtle, 'deriveBits', (...args: Parameters<SubtleCrypto['deriveBits']>) => {
      derivations++;
      return deriveBits(...args);
    });
    const unknown = await login(db, 'wrong-password', 'unknown-user');
    assert.equal(unknown.status, 401);
    assert.equal(derivations, 1);
    derivations = 0;
    const legacy = await login(db, 'wrong-password', 'legacy-user');
    assert.equal(legacy.status, 401);
    assert.equal(derivations, 1);
  } finally { db.close(); }
});

test('parallel login work reservations admit only the remaining budget and refund overload failure counters', async t => {
  const db = new MemoryD1();
  try {
    await seedUser(db, 'admin', await pbkdf2(password));
    const current = Math.floor(Date.now() / 1000);
    db.sqlite.prepare('INSERT INTO login_attempts(username,failures,locked_until,updated_at) VALUES(?,?,?,?)')
      .run('auth-work:login', 59, current + 60, current);
    const deriveBits = crypto.subtle.deriveBits.bind(crypto.subtle);
    let derivations = 0;
    t.mock.method(crypto.subtle, 'deriveBits', (...args: Parameters<SubtleCrypto['deriveBits']>) => {
      derivations++;
      return deriveBits(...args);
    });
    const responses = await Promise.all(Array.from({ length: 16 }, (_, index) =>
      login(db, password, 'admin', `203.0.113.${index + 1}`)));
    assert.equal(responses.filter(response => response.status === 200).length, 1);
    assert.equal(responses.filter(response => response.status === 429).length, 15);
    assert.equal(derivations, 1);
    assert.equal(db.userReads, 1, 'work admission must occur before any candidate account lookup');
    assert.equal(db.attempts('auth-work:login')?.failures, 60);
    for (let index = 0; index < responses.length; index++) {
      assert.equal(db.attempts(`ip:203.0.113.${index + 1}`)?.failures, 0);
      assert.equal(db.attempts(`login:203.0.113.${index + 1}:admin`)?.failures, 0);
    }
  } finally { db.close(); }
});

test('work budget refusals preserve existing failure counts and expire without extending the short window', async () => {
  const db = new MemoryD1(), realNow = Date.now;
  let clock = 1_800_000_000_000;
  Date.now = () => clock;
  try {
    await seedUser(db, 'admin', await pbkdf2(password));
    const current = clock / 1000;
    const insert = db.sqlite.prepare('INSERT INTO login_attempts(username,failures,locked_until,updated_at) VALUES(?,?,?,?)');
    insert.run('auth-work:login', 60, current + 60, current);
    insert.run('ip:198.51.100.10', 3, current + 300, current);
    insert.run('login:198.51.100.10:admin', 2, current + 300, current);
    for (let index = 0; index < 12; index++) assert.equal((await login(db, password)).status, 429);
    assert.equal(db.attempts('ip:198.51.100.10')?.failures, 3);
    assert.equal(db.attempts('login:198.51.100.10:admin')?.failures, 2);
    clock += 59_000;
    const denied = await login(db, password);
    assert.equal(denied.status, 429);
    assert.equal(denied.headers.get('Retry-After'), '1');
    assert.equal((await denied.json() as any).retry_after, 1);
    assert.equal(db.attempts('auth-work:login')?.locked_until, current + 60);
    clock += 1_000;
    assert.equal((await login(db, password)).status, 200);
    assert.equal(db.attempts('auth-work:login')?.failures, 1);
    assert.equal(db.attempts('auth-work:login')?.locked_until, current + 120);
    assert.equal(db.attempts('ip:198.51.100.10')?.failures, 3);
    assert.equal(db.attempts('login:198.51.100.10:admin')?.failures, 2);
  } finally { Date.now = realNow; db.close(); }
});

test('valid-shaped login requests consume the shared budget before lookup and both success and failure retain it', async () => {
  const db = new MemoryD1();
  try {
    await seedUser(db, 'admin', await pbkdf2(password));
    assert.equal((await login(db, password, 'missing-user')).status, 401);
    assert.equal(db.attempts('auth-work:login')?.failures, 1);
    assert.equal((await login(db, 'a'.repeat(257))).status, 401);
    assert.equal(db.attempts('auth-work:login')?.failures, 1);
    assert.equal((await login(db)).status, 401);
    assert.equal(db.attempts('auth-work:login')?.failures, 2);
    assert.equal((await login(db, password)).status, 200);
    assert.equal(db.attempts('auth-work:login')?.failures, 3);
    assert.equal(db.attempts('ip:198.51.100.10')?.failures, 3);
    assert.equal(db.userReads, 3);
  } finally { db.close(); }
});

test('a full work budget gives existing and unused usernames identical responses before any account lookup', async () => {
  const db = new MemoryD1(), realNow = Date.now;
  const clock = 1_800_000_000_000;
  Date.now = () => clock;
  try {
    await seedUser(db, 'admin', await pbkdf2(password));
    db.sqlite.prepare('INSERT INTO login_attempts(username,failures,locked_until,updated_at) VALUES(?,?,?,?)')
      .run('auth-work:login', 60, clock / 1000 + 60, clock / 1000);
    const known = await login(db, 'incorrect-password', 'admin');
    const unknown = await login(db, 'incorrect-password', 'unused-user');
    assert.equal(known.status, 429);
    assert.equal(unknown.status, 429);
    assert.deepEqual(await known.json(), await unknown.json());
    assert.equal(known.headers.get('Retry-After'), '60');
    assert.equal(unknown.headers.get('Retry-After'), '60');
    assert.equal(known.headers.get('Set-Cookie'), null);
    assert.equal(unknown.headers.get('Set-Cookie'), null);
    assert.equal(db.userReads, 0);
    assert.equal(db.attempts('auth-work:login')?.failures, 60);
    assert.equal(db.attempts('auth-work:login')?.locked_until, clock / 1000 + 60);
    assert.equal(db.attempts('ip:198.51.100.10')?.failures, 0);
    assert.equal(db.attempts('login:198.51.100.10:admin')?.failures, 0);
    assert.equal(db.attempts('login:198.51.100.10:unused-user')?.failures, 0);
  } finally { Date.now = realNow; db.close(); }
});

test('candidate username existence cannot be inferred by consuming the last slot and probing the next budget response', async () => {
  const realNow = Date.now, clock = 1_800_000_000_000;
  Date.now = () => clock;
  const observations: unknown[] = [];
  try {
    for (const candidate of ['admin', 'unused-user']) {
      const db = new MemoryD1();
      try {
        await seedUser(db, 'admin', await pbkdf2(password));
        db.sqlite.prepare('INSERT INTO login_attempts(username,failures,locked_until,updated_at) VALUES(?,?,?,?)')
          .run('auth-work:login', 59, clock / 1000 + 60, clock / 1000);
        const candidateResponse = await login(db, 'incorrect-password', candidate);
        const next = await login(db, password, 'admin', '203.0.113.90');
        assert.equal(candidateResponse.status, 401);
        assert.equal(next.status, 429);
        assert.equal(db.attempts('auth-work:login')?.failures, 60);
        assert.equal(db.attempts('ip:203.0.113.90')?.failures, 0);
        observations.push({ candidate: await candidateResponse.json(), next: await next.json(),
          retryAfter: next.headers.get('Retry-After'), cookie: next.headers.get('Set-Cookie'),
          reads: db.userReads, failures: db.attempts('ip:198.51.100.10')?.failures });
      } finally { db.close(); }
    }
    assert.deepEqual(observations[0], observations[1]);
  } finally { Date.now = realNow; }
});

test('legacy hash upgrade failure does not reject a valid login', async () => {
  const db = new MemoryD1();
  try {
    const legacyHash = await sha256(password);
    await seedUser(db, 'legacy', legacyHash);
    db.failPasswordUpgrade = true;
    const response = await login(db, password, 'legacy');
    assert.equal(response.status, 200);
    assert.equal((db.sqlite.prepare('SELECT password_sha FROM users WHERE id=?').get('legacy-id') as { password_sha: string }).password_sha, legacyHash);
    const ctx = context(db, '/api/me', {});
    ctx.request = new Request(ctx.url, { headers: { Cookie: response.headers.get('Set-Cookie')!.split(';')[0] } });
    assert.deepEqual(await getSession(ctx), { id: 'legacy-id', username: 'legacy', role: 'admin', version: 'test-session-version' });
  } finally { db.close(); }
});

test('schema-default empty session versions initialize only after valid modern and legacy passwords', async () => {
  const db = new MemoryD1();
  try {
    for (const [username, hash] of [['modern-default', await pbkdf2(password)], ['legacy-default', await sha256(password)]]) {
      db.sqlite.prepare('INSERT INTO users(id,username,password_sha,role,created) VALUES(?,?,?,?,?)')
        .run(username + '-id', username, hash, 'user', '2026-12-05T00:00:00Z');
      assert.equal((await login(db, 'incorrect-password', username)).status, 401);
      assert.equal((db.sqlite.prepare('SELECT session_version FROM users WHERE id=?').get(username + '-id') as any).session_version, '');
      const response = await login(db, password, username);
      assert.equal(response.status, 200);
      const version = (db.sqlite.prepare('SELECT session_version FROM users WHERE id=?').get(username + '-id') as any).session_version;
      assert.match(version, /^[a-f0-9]{32}$/);
      const ctx = context(db, '/api/me', {});
      ctx.request = new Request(ctx.url, { headers: { Cookie: response.headers.get('Set-Cookie')!.split(';')[0] } });
      assert.deepEqual(await getSession(ctx), { id: username + '-id', username, role: 'user', version });
    }
  } finally { db.close(); }
});

test('concurrent initial logins retain one session version and all issued cookies work', async () => {
  const db = new MemoryD1();
  try {
    for (const [username, hash] of [['modern-concurrent', await pbkdf2(password)], ['legacy-concurrent', await sha256(password)]]) {
      db.sqlite.prepare('INSERT INTO users(id,username,password_sha,role,created) VALUES(?,?,?,?,?)')
        .run(username + '-id', username, hash, 'user', '2026-12-05T00:00:00Z');
      const responses = await Promise.all([login(db, password, username), login(db, password, username)]);
      const version = (db.sqlite.prepare('SELECT session_version FROM users WHERE id=?').get(username + '-id') as any).session_version;
      assert.match(version, /^[a-f0-9]{32}$/);
      for (const response of responses) {
        assert.equal(response.status, 200);
        const ctx = context(db, '/api/me', {});
        ctx.request = new Request(ctx.url, { headers: { Cookie: response.headers.get('Set-Cookie')!.split(';')[0] } });
        assert.equal((await getSession(ctx))?.version, version);
      }
    }
  } finally { db.close(); }
});

test('successful login does not clear concurrent failed guesses', async () => {
  const db = new MemoryD1(), reached = deferred(), continueLogin = deferred();
  try {
    await seedUser(db);
    let first = true;
    db.beforeUserRead = async () => {
      if (!first) return;
      first = false; reached.resolve(); await continueLogin.promise;
    };
    const successful = login(db, password);
    await reached.promise;
    for (let count = 0; count < 9; count++) assert.equal((await login(db)).status, 401);
    assert.equal((await login(db)).status, 429);
    continueLogin.resolve();
    assert.equal((await successful).status, 200);
    assert.equal(db.attempts('ip:198.51.100.10')?.failures, 9);
    assert.equal((await login(db)).status, 401);
    assert.equal((await login(db)).status, 429);
  } finally { continueLogin.resolve(); db.close(); }
});

test('a successful request from an expired window cannot refund attempts in the new window', async () => {
  const db = new MemoryD1(), reached = deferred(), continueLogin = deferred(), realNow = Date.now;
  let clock = 1_800_000_000_000;
  Date.now = () => clock;
  try {
    await seedUser(db);
    let first = true;
    db.beforeUserRead = async () => {
      if (!first) return;
      first = false; reached.resolve(); await continueLogin.promise;
    };
    const successful = login(db, password);
    await reached.promise;
    clock += 300_000;
    assert.equal((await login(db)).status, 401);
    continueLogin.resolve();
    assert.equal((await successful).status, 200);
    assert.equal(db.attempts('ip:198.51.100.10')?.failures, 1);
  } finally { continueLogin.resolve(); Date.now = realNow; db.close(); }
});

test('parallel setup token guesses are limited before token verification', async () => {
  const db = new MemoryD1();
  try {
    const responses = await Promise.all(Array.from({ length: 24 }, () => authRoutes['POST /api/setup'](
      context(db, '/api/setup', { setup_token: 'wrong-token', username: 'admin', password }))));
    assert.equal(responses.filter(response => response.status === 403).length, 10);
    assert.equal(responses.filter(response => response.status === 429).length, 14);
    assert.equal(db.attempts('setup:198.51.100.10')?.failures, 10);
    assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS count FROM users').get()!.count, 0);
  } finally { db.close(); }
});

test('valid setup creates one admin and refunds its reservation', async () => {
  const db = new MemoryD1();
  try {
    const response = await authRoutes['POST /api/setup'](context(db, '/api/setup', { setup_token: setupToken, username: 'admin', password }));
    assert.equal(response.status, 200);
    assert.equal(db.attempts('setup:198.51.100.10')?.failures, 0);
    assert.equal((await login(db, password)).status, 200);
    assert.equal((await authRoutes['POST /api/setup'](context(db, '/api/setup', { setup_token: setupToken, username: 'admin', password }))).status, 409);
  } finally { db.close(); }
});

type RequestLog = { url: URL; headers: Headers; redirect: RequestRedirect | undefined };
async function withController(body: string, action: (db: MemoryD1, requests: RequestLog[]) => Promise<void>, options: { base?: string; status?: number; location?: string } = {}) {
  const db = new MemoryD1(), originalFetch = globalThis.fetch, requests: RequestLog[] = [];
  db.sqlite.prepare('INSERT INTO settings(key,value) VALUES(?,?)').run('clash_api_url', JSON.stringify(options.base ?? 'https://controller.example.invalid'));
  db.sqlite.prepare('INSERT INTO settings(key,value) VALUES(?,?)').run('clash_api_secret', JSON.stringify('test-secret-no-real-credentials'));
  globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.origin === 'https://cloudflare-dns.com') {
      const answer = url.searchParams.get('type') === 'A' ? [{ type: 1, data: '93.184.216.34' }] : [];
      return Response.json({ Status: 0, Answer: answer });
    }
    // Never make an actual network request from a regression test.
    assert.equal(url.hostname, 'controller.example.invalid');
    requests.push({ url, headers: new Headers(init?.headers), redirect: init?.redirect });
    return new Response(body, { status: options.status ?? 200, headers: options.location ? { Location: options.location } : {} });
  };
  try { await action(db, requests); } finally { globalThis.fetch = originalFetch; db.close(); }
}

test('Clash status rejects HTML and JSON without a nonempty version string', async t => {
  for (const body of ['<html>sign in</html>', '{}', 'null', '[]', '{"version":1}', '{"version":""}', '{"version":"  "}']) {
    await t.test(body, async () => withController(body, async db => {
      assert.deepEqual(await clashStatus(environment(db)), { configured: true, reachable: false });
    }));
  }
});

test('Clash status validates version and constructs pathname before preserving query', async () => {
  await withController('{"meta":true,"version":"v1.19.0"}', async (db, requests) => {
    assert.deepEqual(await clashStatus(environment(db)), { configured: true, reachable: true });
    assert.equal(requests.length, 1);
    assert.equal(requests[0].url.href, 'https://controller.example.invalid/controller/version?access=demo%2Fkey');
    assert.equal(requests[0].headers.get('Authorization'), 'Bearer test-secret-no-real-credentials');
    assert.equal(requests[0].redirect, 'manual');
  }, { base: 'https://controller.example.invalid/controller///?access=demo%2Fkey#fragment' });
});

test('Clash sync uses the same endpoint construction and validates proxies JSON', async () => {
  await withController('{"proxies":{}}', async (db, requests) => {
    assert.deepEqual(await syncClash(environment(db)), { matched: 0, failed: 0, unmatched: 0 });
    assert.equal(requests[0].url.href, 'https://controller.example.invalid/controller/proxies?access=demo');
    assert.equal(requests[0].headers.get('Authorization'), 'Bearer test-secret-no-real-credentials');
    assert.ok(db.sqlite.prepare('SELECT value FROM settings WHERE key=?').get('last_clash_sync'));
  }, { base: 'https://controller.example.invalid/controller/?access=demo#fragment' });
  await withController('{"proxies":[]}', async db => {
    await assert.rejects(syncClash(environment(db)), /Clash API 缺少 proxies/);
  });
});

function seedClashNode(db: MemoryD1) {
  db.sqlite.prepare(`INSERT INTO nodes(id,name,detail,type,server,port,fingerprint,country,status,created)
    VALUES(?,?,?,?,?,?,?,?,?,?)`).run('clash-node-id', 'Synthetic Clash Node', JSON.stringify({
    type: 'ss', server: 'node.example.invalid', port: 443, cipher: 'aes-128-gcm', password: 'synthetic-only',
  }), 'ss', 'node.example.invalid', 443, 'synthetic-clash-node-fingerprint', 'OTHER', 'unknown', '2026-11-18T00:00:00Z');
}

test('Clash sync skips malformed history entries and accepts positive safe integer delays', async () => {
  await withController(JSON.stringify({ proxies: { 'Synthetic Clash Node': { history: [{ delay: 42 }, null] } } }), async db => {
    seedClashNode(db);
    assert.deepEqual(await syncClash(environment(db)), { matched: 1, failed: 0, unmatched: 0 });
    assert.equal((db.sqlite.prepare('SELECT clash_delay_ms FROM nodes WHERE id=?').get('clash-node-id') as any).clash_delay_ms, 42);
  });

  await withController(JSON.stringify({ proxies: { 'Synthetic Clash Node': { history: [{ delay: 42 }, { delay: '17' }] } } }), async db => {
    seedClashNode(db);
    assert.deepEqual(await syncClash(environment(db)), { matched: 1, failed: 0, unmatched: 0 });
    assert.equal((db.sqlite.prepare('SELECT clash_delay_ms FROM nodes WHERE id=?').get('clash-node-id') as any).clash_delay_ms, 17);
  });
});

test('Clash sync ignores invalid delay values and falls back to the latest valid history entry', async () => {
  await withController('{"proxies":{"Synthetic Clash Node":{"history":[{"delay":42},{"delay":"Infinity"}]}}}', async db => {
    seedClashNode(db);
    assert.deepEqual(await syncClash(environment(db)), { matched: 1, failed: 0, unmatched: 0 });
    assert.equal((db.sqlite.prepare('SELECT clash_delay_ms FROM nodes WHERE id=?').get('clash-node-id') as any).clash_delay_ms, 42);
  });

  for (const history of [
    [null], [42], [{}], [{ delay: null }], [{ delay: '' }], [{ delay: '  ' }],
    [{ delay: 'Infinity' }], [{ delay: -1 }], [{ delay: 1.5 }], [{ delay: false }],
  ]) {
    await withController(JSON.stringify({ proxies: { 'Synthetic Clash Node': { history } } }), async db => {
      seedClashNode(db);
      assert.deepEqual(await syncClash(environment(db)), { matched: 0, failed: 1, unmatched: 0 });
      assert.equal((db.sqlite.prepare('SELECT clash_delay_ms FROM nodes WHERE id=?').get('clash-node-id') as any).clash_delay_ms, null);
    });
  }

  await withController('{"proxies":{"Synthetic Clash Node":{"history":[{"delay":1e999}]}}}', async db => {
    seedClashNode(db);
    assert.deepEqual(await syncClash(environment(db)), { matched: 0, failed: 1, unmatched: 0 });
    assert.equal((db.sqlite.prepare('SELECT clash_delay_ms FROM nodes WHERE id=?').get('clash-node-id') as any).clash_delay_ms, null);
  });
});

test('Clash status retains HTTPS and no-redirect protections', async () => {
  await withController('{"version":"v1"}', async (db, requests) => {
    assert.deepEqual(await clashStatus(environment(db)), { configured: true, reachable: false });
    assert.equal(requests.length, 0);
  }, { base: 'http://controller.example.invalid' });
  await withController('', async (db, requests) => {
    assert.deepEqual(await clashStatus(environment(db)), { configured: true, reachable: false });
    assert.equal(requests.length, 1);
  }, { status: 302, location: 'https://controller.example.invalid/login' });
});

test('Clash status reports an unconfigured controller without fetching', async () => {
  const db = new MemoryD1();
  try { assert.deepEqual(await clashStatus(environment(db)), { configured: false, reachable: null }); }
  finally { db.close(); }
});

test('missing or rejecting egress prevents Clash updates and never uses the ordinary target fetch', async () => {
  await withController('{"proxies":{}}', async (db, requests) => {
    seedClashNode(db);
    const before = {
      nodes: db.sqlite.prepare('SELECT * FROM nodes').all(),
      settings: db.sqlite.prepare('SELECT * FROM settings').all(),
    };
    for (const egress of [undefined, { async fetch() { throw new Error('synthetic-gateway-block'); } }]) {
      const env = environment(db);
      env.EGRESS = egress;
      assert.deepEqual(await clashStatus(env), { configured: true, reachable: false });
      await assert.rejects(syncClash(env), egress ? /无法连接远程服务或请求超时/ : /安全出站服务未配置/);
      assert.deepEqual({
        nodes: db.sqlite.prepare('SELECT * FROM nodes').all(),
        settings: db.sqlite.prepare('SELECT * FROM settings').all(),
      }, before);
    }
    assert.equal(requests.length, 0);
  });
});
