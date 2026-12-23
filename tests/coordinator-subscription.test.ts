import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import { FINGERPRINT_VERSION } from '../src/parser';
import { normalizeSchedulerState } from '../src/scheduler';
import type { Env } from '../src/types';
import { sha256 } from '../src/util';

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

class MemoryD1 {
  readonly sqlite = new DatabaseSync(':memory:');
  readonly queries: string[] = [];

  constructor() {
    this.sqlite.exec('PRAGMA foreign_keys=ON');
    for (const name of ['0001_initial', '0002_free_indexes', '0003_subscription_access', '0013_subscription_access_ledger']) {
      this.sqlite.exec(readFileSync(new URL(`../migrations/${name}.sql`, import.meta.url), 'utf8'));
    }
  }
  prepare(sql: string) {
    const database = this;
    return {
      sql, args: [] as any[],
      bind(...args: any[]) { this.args = args; return this; },
      async all() { return database.execute(this); },
      async run() { return database.execute(this); },
    };
  }
  execute(statement: { sql: string; args: any[] }) {
    this.queries.push(statement.sql);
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
  exportReads() { return this.queries.filter(sql => sql === 'SELECT * FROM nodes ORDER BY pinned DESC, created, id').length; }
}

const password = 'synthetic-coordinator-password';
const origin = 'https://panel.example.invalid';
const baselineToken = 'uk-' + 'a'.repeat(48);
async function fixture(t: TestContext) {
  const db = new MemoryD1();
  t.after(() => db.sqlite.close());
  const hash = await sha256(password);
  for (const [id, role] of [['admin', 'admin'], ['existing-user', 'user']]) {
    db.sqlite.prepare('INSERT INTO users(id,username,password_sha,role,created,session_version) VALUES(?,?,?,?,?,?)')
      .run(id, id, hash, role, '2026-11-29', 'synthetic-' + id);
  }
  db.sqlite.prepare('INSERT INTO user_subscriptions(user_id,status,token,created,updated) VALUES(?,?,?,?,?)')
    .run('existing-user', 'approved', baselineToken, '2026-11-29', '2026-11-29');
  db.sqlite.prepare('INSERT INTO settings(key,value) VALUES(?,?)').run('fingerprint_version', String(FINGERPRINT_VERSION));
  const detail = { type: 'ss', server: 'synthetic.example.invalid', port: 443, cipher: 'aes-128-gcm', password: 'synthetic-node-password' };
  db.sqlite.prepare('INSERT INTO nodes(id,name,detail,type,server,port,fingerprint,country,source,created) VALUES(?,?,?,?,?,?,?,?,?,?)')
    .run('node-a', 'Original name', JSON.stringify(detail), detail.type, detail.server, detail.port, 'synthetic-fingerprint', 'US', 'text', '2026-11-29');
  const scheduler = normalizeSchedulerState(undefined);
  for (const phase of Object.keys(scheduler.due) as Array<keyof typeof scheduler.due>) scheduler.due[phase] = Date.now() + 600_000;
  const stored = new Map<string, any>([['scheduler', structuredClone(scheduler)]]);
  let alarm = scheduler.due.inventory;
  const originalAlarm = alarm;
  const state = {
    blockConcurrencyWhile: (work: () => Promise<void>) => work(),
    storage: {
      get: async (keys: string[]) => new Map(keys.filter(key => stored.has(key)).map(key => [key, structuredClone(stored.get(key))])),
      put: async (values: Record<string, unknown>) => {
        for (const [key, value] of Object.entries(values)) stored.set(key, structuredClone(value));
      },
      getAlarm: async () => alarm,
      setAlarm: async (value: number) => { alarm = value; },
    },
  } as unknown as DurableObjectState;
  const env = {
    DB: db, SESSION_SECRET: 'synthetic-coordinator-session-secret-at-least-32-characters',
    SETUP_TOKEN: 'synthetic-coordinator-setup-secret-at-least-32-characters',
  } as unknown as Env;
  const coordinator = new SubHubCoordinator(state, env);
  const request = (path: string, data?: Record<string, unknown>, cookie?: string) => {
    const headers = new Headers({ 'CF-Connecting-IP': '198.51.100.7' });
    if (cookie) headers.set('Cookie', cookie);
    if (data !== undefined) {
      headers.set('Content-Type', 'application/json');
      headers.set('Origin', origin);
    }
    return coordinator.fetch(new Request(new URL(path, origin), {
      method: data === undefined ? 'GET' : 'POST', headers, body: data === undefined ? undefined : JSON.stringify(data),
    }));
  };
  const checkUnchanged = async () => {
    assert.equal((await request('/sub/' + baselineToken)).status, 200);
    assert.equal(db.exportReads(), 1, 'account changes must retain the warm inventory export');
    assert.deepEqual(stored.get('scheduler'), scheduler, 'account changes must not advance inventory or maintenance scheduling');
    assert.equal(alarm, originalAlarm, 'account changes must not expedite the scheduler alarm');
  };
  assert.equal((await request('/sub/' + baselineToken)).status, 200);
  assert.equal(db.exportReads(), 1);
  return { db, request, stored, scheduler, checkUnchanged };
}

function sessionCookie(response: Response) {
  assert.equal(response.status, 200);
  const cookie = response.headers.get('Set-Cookie');
  assert.ok(cookie);
  return cookie.split(';')[0];
}

test('successful, invalid and duplicate registrations retain inventory caches and scheduling', async t => {
  const { db, request, checkUnchanged } = await fixture(t);
  assert.equal((await request('/api/register', { username: 'bad name', password })).status, 400);
  await checkUnchanged();
  assert.equal((await request('/api/register', { username: 'ADMIN', password })).status, 202);
  await checkUnchanged();
  const registration = await request('/api/register', { username: 'new-user', password });
  assert.equal(registration.status, 202);
  assert.equal(registration.headers.has('Set-Cookie'), false);
  await checkUnchanged();
  assert.equal(db.sqlite.prepare("SELECT failures FROM login_attempts WHERE username='register-attempt:198.51.100.7'").get()!.failures, 3);
});

test('subscription application and review retain caches while disabled tokens are immediately rejected', async t => {
  const { request, checkUnchanged } = await fixture(t);
  const adminCookie = sessionCookie(await request('/api/login', { username: 'admin', password }));
  assert.equal((await request('/api/register', { username: 'applicant', password })).status, 202);
  const userCookie = sessionCookie(await request('/api/login', { username: 'applicant', password }));
  const me = await (await request('/api/me', undefined, userCookie)).json() as any;
  assert.equal((await request('/api/my/subscription/request', { note: 'Synthetic request' }, userCookie)).status, 200);
  await checkUnchanged();
  const duplicate = await request('/api/my/subscription/request', { note: 'Discarded request' }, userCookie);
  assert.equal(duplicate.status, 409);
  assert.equal((await duplicate.json() as any).ok, false);
  await checkUnchanged();
  assert.equal((await request('/api/subscription-requests/review', { user_id: me.id, action: 'approve' }, adminCookie)).status, 200);
  await checkUnchanged();
  const subscription = await (await request('/api/my/subscription', undefined, userCookie)).json() as any;
  const token = subscription.subscription.token;
  assert.match(token, /^uk-[a-f0-9]{48}$/);
  assert.equal((await request('/sub/' + token)).status, 200);
  assert.equal((await request('/api/subscription-requests/review', { user_id: me.id, action: 'disable' }, adminCookie)).status, 200);
  assert.equal((await request('/sub/' + token)).status, 403);
  await checkUnchanged();
});

test('subscription portal actions are throttled per account before repeated D1 work', async t => {
  const { request } = await fixture(t);
  assert.equal((await request('/api/register', { username: 'rate-limited-user', password })).status, 202);
  const userCookie = sessionCookie(await request('/api/login', { username: 'rate-limited-user', password }));
  for (let index = 0; index < 60; index++) {
    assert.equal((await request('/api/my/subscription', undefined, userCookie)).status, 200);
  }
  const denied = await request('/api/my/subscription/request', { note: 'Too frequent' }, userCookie);
  assert.equal(denied.status, 429);
  assert.equal(denied.headers.get('Retry-After'), '60');
});

test('self password attempts, changes and session revocation retain inventory caches and scheduling', async t => {
  const { request, checkUnchanged } = await fixture(t);
  const cookie = sessionCookie(await request('/api/login', { username: 'existing-user', password }));
  const changedPassword = 'synthetic-updated-account-password';
  assert.equal((await request('/api/me/password', {
    old_password: 'synthetic-wrong-password', password: changedPassword,
  }, cookie)).status, 403);
  await checkUnchanged();
  assert.equal((await request('/api/me/password', {
    old_password: password, password: changedPassword,
  }, cookie)).status, 200);
  await checkUnchanged();
  const updatedCookie = sessionCookie(await request('/api/login', {
    username: 'existing-user', password: changedPassword,
  }));
  assert.equal((await request('/api/me/sessions/revoke-all', {}, updatedCookie)).status, 200);
  await checkUnchanged();
});

test('node mutations still invalidate inventory exports and advance maintenance scheduling', async t => {
  const { db, request, stored, scheduler } = await fixture(t);
  const adminCookie = sessionCookie(await request('/api/login', { username: 'admin', password }));
  assert.equal((await request('/api/nodes/rename', { id: 'node-a', name: 'Updated name' }, adminCookie)).status, 200);
  const response = await request('/sub/' + baselineToken);
  assert.equal(response.status, 200);
  assert.match(await response.text(), /Updated name/);
  assert.equal(db.exportReads(), 2);
  assert.ok(stored.get('scheduler').due.inventory < scheduler.due.inventory);
});
