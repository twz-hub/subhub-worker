import assert from 'node:assert/strict';
import { pbkdf2Sync } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import { authRoutes } from '../src/auth';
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
      async run() {
        const result = database.sqlite.prepare(sql).run(...this.args);
        return { success: true, meta: { changes: Number(result.changes) } };
      },
    };
  }
  async batch(statements: Array<{ sql: string; args: any[] }>) {
    return statements.map(statement => {
      const result = this.sqlite.prepare(statement.sql).run(...statement.args);
      return { success: true, meta: { changes: Number(result.changes) } };
    });
  }
  user() { return this.sqlite.prepare('SELECT * FROM users WHERE id=?').get('user-id'); }
}

const newPassword = 'synthetic-new-password';
function modernHash(password: string, salt = '0123456789abcdef0123456789abcdef') {
  return `pbkdf2$${salt}$${pbkdf2Sync(password, salt, 100000, 32, 'sha256').toString('hex')}`;
}
function fixture(t: TestContext, passwordHash: string, role: 'user' | 'admin' = 'user') {
  const db = new MemoryD1();
  t.after(() => db.sqlite.close());
  db.sqlite.prepare('INSERT INTO users(id,username,password_sha,role,created,session_version) VALUES(?,?,?,?,?,?)')
    .run('user-id', 'synthetic-user', passwordHash, role, '2026-12-04', 'original-session-version');
  const path = role === 'admin' ? '/api/users/password' : '/api/me/password';
  const url = new URL(path, 'https://panel.example.invalid');
  const change = (oldPassword: unknown) => authRoutes['POST ' + path]({
    env: { DB: db as unknown as D1Database } as Env,
    url, request: new Request(url, { method: 'POST' }),
    data: { id: 'user-id', password: newPassword, old_password: oldPassword },
    session: { id: 'user-id', username: 'synthetic-user', role, version: 'original-session-version' },
  } as Context);
  return { db, change };
}

test('invalid old password types and oversized strings are rejected before cryptographic verification', async t => {
  const password = 'synthetic-existing-password';
  const modern = fixture(t, modernHash(password));
  const legacy = fixture(t, await sha256(password));
  const invalid = [undefined, null, false, 123456789012, [password], { toString: () => password },
    'a'.repeat(257), 'a'.repeat(1024 * 1024)];
  let cryptographicCalls = 0;
  for (const method of ['importKey', 'digest'] as const) {
    t.mock.method(crypto.subtle, method, () => {
      cryptographicCalls++;
      throw new Error('Invalid credentials must be rejected before password verification');
    });
  }
  for (const { db, change } of [modern, legacy]) {
    const before = db.user();
    for (const oldPassword of invalid) {
      const response = await change(oldPassword);
      assert.equal(response.status, 403);
      assert.equal((await response.json() as any).error, '旧密码不正确');
      assert.deepEqual(db.user(), before, 'failed validation must preserve the password and session version');
    }
  }
  assert.equal(cryptographicCalls, 0);
});

test('a short valid legacy password can still be changed', async t => {
  const { db, change } = fixture(t, await sha256('old'));
  assert.equal((await change('old')).status, 200);
  const updated = db.user()!;
  assert.equal(updated.password_sha, modernHash(newPassword, String(updated.password_sha).split('$')[1]));
  assert.notEqual(updated.session_version, 'original-session-version');
});

test('a valid 256-character old password is accepted and a wrong valid-length password preserves the account', async t => {
  const password = 'a'.repeat(256);
  const { db, change } = fixture(t, modernHash(password));
  const before = db.user();
  assert.equal((await change('b'.repeat(256))).status, 403);
  assert.deepEqual(db.user(), before);
  assert.equal((await change(password)).status, 200);
  assert.match(String(db.user()!.password_sha), /^pbkdf2\$/);
  assert.notEqual(db.user()!.session_version, 'original-session-version');
});

test('administrators can continue resetting a password without supplying the old password', async t => {
  const { db, change } = fixture(t, modernHash('synthetic-existing-password'), 'admin');
  assert.equal((await change(undefined)).status, 200);
  assert.notEqual(db.user()!.session_version, 'original-session-version');
});
