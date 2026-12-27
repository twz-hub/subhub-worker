import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import { utcDay } from '../src/free-policy';
import { FINGERPRINT_VERSION } from '../src/parser';
import type { Env } from '../src/types';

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
  readonly statements: string[] = [];
  constructor() {
    for (const migration of ['0001_initial', '0002_free_indexes', '0003_subscription_access', '0013_subscription_access_ledger']) {
      this.sqlite.exec(readFileSync(new URL(`../migrations/${migration}.sql`, import.meta.url), 'utf8'));
    }
    const detail = { type: 'ss', server: 'synthetic.example.invalid', port: 443,
      cipher: 'aes-128-gcm', password: 'synthetic-password' };
    this.sqlite.prepare('INSERT INTO nodes(id,name,detail,type,server,port,fingerprint,country,source,created) VALUES(?,?,?,?,?,?,?,?,?,?)')
      .run('synthetic-node', 'Synthetic node', JSON.stringify(detail), detail.type, detail.server, detail.port,
        'synthetic-fingerprint', 'US', 'synthetic', '2026-12-05');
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
    this.statements.push(statement.sql);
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
  counterWrites() { return this.statements.filter(sql => sql.startsWith('UPDATE tokens SET hits=hits+?')).length; }
}

const origin = 'https://panel.example.invalid';
const token = 'sk-' + 'a'.repeat(48);
function fixture(t: TestContext, written = 0, counterUpdates = 0) {
  const db = new MemoryD1();
  t.after(() => db.sqlite.close());
  for (const [user, role] of [['admin', 'admin'], ['reader', 'user']]) {
    db.sqlite.prepare('INSERT INTO users(id,username,password_sha,role,created,session_version) VALUES(?,?,?,?,?,?)')
      .run(user, user, 'synthetic-unused-hash', role, '2026-12-05', 'synthetic-' + user);
  }
  db.sqlite.prepare('INSERT INTO tokens(id,token,created) VALUES(?,?,?)').run('shared-token', token, '2026-12-05');
  db.sqlite.prepare('INSERT INTO settings(key,value) VALUES(?,?)').run('fingerprint_version', String(FINGERPRINT_VERSION));
  const day = utcDay(Date.now());
  const stored = new Map<string, unknown>([
    ['usage', { day, rows_read: 0, rows_written: written }],
    ['download-budget', { day, updates: counterUpdates }],
  ]);
  let alarm: number | null = null;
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
  const env = { DB: db, SESSION_SECRET: 'synthetic-download-session-secret-at-least-32-characters' } as unknown as Env;
  const restart = () => new SubHubCoordinator(state, env);
  const cookie = (user: string) => {
    const payload = Buffer.from(JSON.stringify({ id: user, version: 'synthetic-' + user, exp: Date.now() + 60_000 })).toString('base64url');
    return '__Host-subhub_panel=' + payload + '.' + createHmac('sha256', env.SESSION_SECRET!).update(payload).digest('hex');
  };
  return { db, stored, cookie, restart, coordinator: restart() };
}
function download(coordinator: InstanceType<typeof SubHubCoordinator>, key = token) {
  return coordinator.fetch(new Request(origin + '/sub/' + key + '?target=links'));
}
function removeToken(coordinator: InstanceType<typeof SubHubCoordinator>, cookie: string) {
  return coordinator.fetch(new Request(origin + '/api/tokens/delete', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin, Cookie: cookie },
    body: JSON.stringify({ id: 'shared-token' }),
  }));
}

test('exhausted normal write allowance keeps downloads and administrator revocation available', async t => {
  const { db, coordinator, cookie } = fixture(t, 45_000);
  assert.equal((await download(coordinator)).status, 200);
  assert.equal(db.counterWrites(), 0);
  assert.equal((await removeToken(coordinator, cookie('reader'))).status, 403);
  assert.equal((await download(coordinator)).status, 200);
  assert.equal((await removeToken(coordinator, cookie('admin'))).status, 200);
  assert.equal((await download(coordinator)).status, 403);
  assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS n FROM tokens').get()!.n, 0);
});

test('real downloads aggregate counter writes and apply the token admission limit', async t => {
  const { db, coordinator } = fixture(t);
  for (let index = 0; index < 60; index++) assert.equal((await download(coordinator)).status, 200);
  const denied = await download(coordinator);
  assert.equal(denied.status, 429);
  assert.equal(denied.headers.get('Retry-After'), '60');
  assert.equal(db.counterWrites(), 1);
  assert.equal(db.sqlite.prepare('SELECT hits FROM tokens WHERE id=?').get('shared-token')!.hits, 1);
  assert.equal((await download(coordinator, 'sk-' + 'b'.repeat(48))).status, 403);
  assert.equal(db.counterWrites(), 1);
});

test('download counters keep unrelated caches warm while token membership refreshes only the summary', async t => {
  const { db, coordinator, cookie } = fixture(t);
  const runtime = coordinator as unknown as {
    cache: { memo<T>(key: string, ttl: number, load: () => Promise<T>): Promise<T> };
  };
  let summaryLoads = 0, inventoryLoads = 0;
  const summary = () => runtime.cache.memo('summary', 60_000, async () => ++summaryLoads);
  const inventory = () => runtime.cache.memo('nodes-list', 60_000, async () => ++inventoryLoads);
  assert.equal(await summary(), 1);
  assert.equal(await inventory(), 1);

  assert.equal((await download(coordinator)).status, 200);
  assert.equal(db.counterWrites(), 1);
  assert.equal(await summary(), 1, 'hit statistics do not change the cached token count');
  assert.equal(await inventory(), 1, 'hit statistics do not invalidate node inventory');

  assert.equal((await removeToken(coordinator, cookie('admin'))).status, 200);
  assert.equal(await summary(), 2, 'adding or removing a token refreshes the summary token count');
  assert.equal(await inventory(), 1, 'token membership does not invalidate node inventory');
});

test('well-formed unknown subscription tokens are throttled before repeated D1 lookups', async t => {
  const { db, coordinator } = fixture(t);
  const missing = 'sk-' + 'd'.repeat(48);
  for (let index = 0; index < 60; index++) assert.equal((await download(coordinator, missing)).status, 403);
  const lookups = () => db.statements.filter(sql => sql === 'SELECT id FROM tokens WHERE token=?').length;
  assert.equal(lookups(), 60);
  assert.equal((await download(coordinator, missing)).status, 429);
  assert.equal(lookups(), 60);
});

test('personal subscription downloads share admission limits without writing admin-key statistics', async t => {
  const { db, coordinator } = fixture(t);
  const personalToken = 'uk-' + 'c'.repeat(48);
  db.sqlite.prepare(`INSERT INTO user_subscriptions(user_id,status,token,request_note,review_note,created,updated)
    VALUES('reader','approved',?,'','','2026-12-05','2026-12-05')`).run(personalToken);
  for (let index = 0; index < 60; index++) assert.equal((await download(coordinator, personalToken)).status, 200);
  const denied = await download(coordinator, personalToken);
  assert.equal(denied.status, 429);
  assert.equal(denied.headers.get('Retry-After'), '60');
  const rotatedToken = 'uk-' + 'e'.repeat(48);
  db.sqlite.prepare("UPDATE user_subscriptions SET token=? WHERE user_id='reader'").run(rotatedToken);
  assert.equal((await download(coordinator, rotatedToken)).status, 429, 'a new key cannot bypass the user window');
  assert.equal(db.counterWrites(), 0);
  assert.equal(db.sqlite.prepare('SELECT hits FROM tokens WHERE id=?').get('shared-token')!.hits, 0);
});

test('mixed shared and personal downloads admit 600 requests and reject request 601 before D1', async t => {
  t.mock.method(Date, 'now', () => Date.UTC(2026, 11, 5, 12));
  const { db, coordinator } = fixture(t);
  const personal: string[] = [], shared: string[] = [];
  for (let index = 0; index < 10; index++) {
    const user = 'reader-' + index;
    const personalToken = 'uk-' + (index + 1).toString(16).padStart(48, '0');
    const sharedToken = 'sk-' + (index + 1).toString(16).padStart(48, '0');
    db.sqlite.prepare('INSERT INTO users(id,username,password_sha,role,created,session_version) VALUES(?,?,?,\'user\',?,?)')
      .run(user, user, 'synthetic-unused-hash', '2026-12-05', 'synthetic-' + user);
    db.sqlite.prepare('INSERT INTO user_subscriptions(user_id,status,token,created,updated) VALUES(?,\'approved\',?,?,?)')
      .run(user, personalToken, '2026-12-05', '2026-12-05');
    db.sqlite.prepare('INSERT INTO tokens(id,token,created) VALUES(?,?,?)')
      .run('shared-' + index, sharedToken, '2026-12-05');
    personal.push(personalToken); shared.push(sharedToken);
  }
  const lookups = () => db.statements.filter(sql => sql === 'SELECT id FROM tokens WHERE token=?' ||
    sql.startsWith('SELECT s.user_id FROM user_subscriptions')).length;
  for (let index = 0; index < 600; index++) {
    const key = index % 2 ? shared[Math.floor(index / 2) % 10] : personal[Math.floor(index / 2) % 10];
    assert.equal((await download(coordinator, key)).status, 200, 'request ' + (index + 1));
  }
  assert.equal(lookups(), 600);
  assert.equal((await download(coordinator, personal[0])).status, 429);
  assert.equal(lookups(), 600);
});

test('unknown personal keys consume the global window and repeated invalid keys retain their own limit', async t => {
  t.mock.method(Date, 'now', () => Date.UTC(2026, 11, 5, 12));
  const { db, coordinator } = fixture(t);
  const missing = 'uk-' + 'f'.repeat(48);
  const lookups = () => db.statements.filter(sql => sql.startsWith('SELECT s.user_id FROM user_subscriptions')).length;
  for (let index = 0; index < 60; index++) assert.equal((await download(coordinator, missing)).status, 403);
  assert.equal((await download(coordinator, missing)).status, 429);
  assert.equal(lookups(), 60);
  for (let index = 0; index < 540; index++) {
    const key = 'uk-' + (index + 1).toString(16).padStart(48, '0');
    assert.equal((await download(coordinator, key)).status, 403);
  }
  assert.equal(lookups(), 600);
  assert.equal((await download(coordinator, 'uk-' + 'd'.repeat(48))).status, 429);
  assert.equal(lookups(), 600);
});

test('unknown-key churn across windows cannot evict an active account admission limit', async t => {
  let time = Date.UTC(2026, 11, 5, 12);
  t.mock.method(Date, 'now', () => time);
  const { db, coordinator, cookie } = fixture(t);
  const personalToken = 'uk-' + 'c'.repeat(48);
  db.sqlite.prepare('INSERT INTO user_subscriptions(user_id,status,token,created,updated) VALUES(\'reader\',\'approved\',?,?,?)')
    .run(personalToken, '2026-12-05', '2026-12-05');
  const portal = () => coordinator.fetch(new Request(origin + '/api/my/subscription', { headers: { Cookie: cookie('reader') } }));
  assert.equal((await portal()).status, 200);
  let missing = 0;
  const unknown = () => 'uk-' + (++missing).toString(16).padStart(48, '0');
  for (let window = 0; window < 3; window++) {
    time += 60_000;
    for (let count = 0; count < 600; count++) assert.equal((await download(coordinator, unknown())).status, 403);
  }
  time += 60_000;
  for (let count = 0; count < 60; count++) assert.equal((await download(coordinator, personalToken)).status, 200);
  for (let count = 0; count < 250; count++) assert.equal((await download(coordinator, unknown())).status, 403);
  assert.equal((await portal()).status, 429, 'a recently exhausted account window survives table capacity pressure');
  const rotated = 'uk-' + 'e'.repeat(48);
  db.sqlite.prepare("UPDATE user_subscriptions SET token=? WHERE user_id='reader'").run(rotated);
  assert.equal((await download(coordinator, rotated)).status, 429, 'key rotation still cannot bypass the retained account window');
  time += 60_000;
  assert.equal((await download(coordinator, rotated)).status, 200, 'the account is admitted again after its window expires');
});

test('the daily statistics write budget survives coordinator recreation', async t => {
  const now = Date.UTC(2026, 11, 21, 12);
  t.mock.method(Date, 'now', () => now);
  const { db, coordinator, stored, restart } = fixture(t, 0, 499);
  assert.equal((await download(coordinator)).status, 200);
  assert.equal(db.counterWrites(), 1);
  assert.equal(stored.get('download-budget')?.day, utcDay(now));
  assert.equal(stored.get('download-budget')?.updates, 500);
  const restarted = restart();
  assert.equal((await download(restarted)).status, 200);
  assert.equal(db.counterWrites(), 1);
  assert.equal(stored.get('download-budget')?.day, utcDay(now));
  assert.equal(stored.get('download-budget')?.updates, 500);
  assert.equal(stored.get('download-budget')?.activity?.served, 2);
});
