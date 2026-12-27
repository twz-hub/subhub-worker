import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import { FINGERPRINT_VERSION } from '../src/parser';
import { WRITE_SOFT_LIMIT } from '../src/cloud-runtime';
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
    for (const migration of ['0001_initial', '0002_free_indexes', '0003_subscription_access', '0008_health_probe_order', '0013_subscription_access_ledger']) {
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
  const detail = { type: 'ss', server: 'synthetic.example.invalid', port: 443,
    cipher: 'aes-128-gcm', password: 'synthetic-password' };
  db.sqlite.prepare('INSERT INTO nodes(id,name,detail,type,server,port,fingerprint,country,source,created) VALUES(?,?,?,?,?,?,?,?,?,?)')
    .run('synthetic-node', 'Synthetic node', JSON.stringify(detail), detail.type, detail.server, detail.port,
      'synthetic-fingerprint', 'US', 'synthetic', '2026-12-05');
  db.sqlite.prepare('INSERT INTO settings(key,value) VALUES(?,?)').run('fingerprint_version', String(FINGERPRINT_VERSION));
  const stored = new Map<string, unknown>();
  let alarm: number | null = null;
  const state = {
    blockConcurrencyWhile: (work: () => Promise<void>) => work(),
    waitUntil: (promise: Promise<unknown>) => { void promise; },
    storage: {
      get: async (keys: string[] | string) => typeof keys === 'string' ? stored.get(keys)
        : new Map(keys.filter(key => stored.has(key)).map(key => [key, stored.get(key)])),
      put: async (values: Record<string, unknown>) => { for (const [key, value] of Object.entries(values)) stored.set(key, value); },
      getAlarm: async () => alarm,
      setAlarm: async (value: number) => { alarm = value; },
    },
  } as unknown as DurableObjectState;
  const env = { DB: db, SESSION_SECRET: 'synthetic-ingress-session-secret-at-least-32-characters', SETUP_TOKEN: setupToken } as unknown as Env;
  const coordinator = new SubHubCoordinator(state, env);
  await (coordinator as unknown as { ready: Promise<void> }).ready;
  return { db, env, state, coordinator };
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

async function waitForBufferedBody(coordinator: SubHubCoordinator) {
  const runtime = coordinator as unknown as { bufferedBodyPending: number };
  await promptResponse((async () => {
    while (!runtime.bufferedBodyPending) await new Promise<void>(resolve => setImmediate(resolve));
  })());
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

test('lease-only POST failures keep warm caches and do not expedite scheduler inventory', async t => {
  const { db, env, coordinator } = await fixture(t);
  const runtime = coordinator as unknown as {
    cache: { memo<T>(key: string, ttl: number, load: () => Promise<T>): Promise<T> };
    scheduler: { due: Record<string, number> };
  };
  let cacheLoads = 0;
  const readCachedNodes = () => runtime.cache.memo('nodes-list', 60_000, async () => ++cacheLoads);
  const future = Date.now() + 60 * 60_000;
  for (const phase of Object.keys(runtime.scheduler.due)) runtime.scheduler.due[phase] = future;
  assert.equal(await readCachedNodes(), 1);

  const rejected = await coordinator.fetch(post('/api/nodes/rename', { id: 'missing-node', name: 'Renamed' },
    signedCookie(env, 'admin')));
  assert.equal(rejected.status, 400);
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM leases WHERE name='data-write'").get()!.n, 0);
  assert.equal(await readCachedNodes(), 1);
  assert.equal(runtime.scheduler.due.inventory, future);

  db.sqlite.prepare(`INSERT INTO nodes(id,name,detail,type,server,port,fingerprint,country,status,latency_ms,fail_reason,last_check,
    history,fail_streak,disabled,pinned,node_group,clash_delay_ms,clash_delay_at,source,created)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    'node-a', 'Original name', JSON.stringify({ type: 'vless', server: 'node.example.invalid', port: 443 }),
    'vless', 'node.example.invalid', 443, 'synthetic-node-fingerprint', 'US', 'unknown', null, null, null,
    '[]', 0, 0, 0, '', null, null, 'text', '2026-12-05');
  const renamed = await coordinator.fetch(post('/api/nodes/rename', { id: 'node-a', name: 'Updated name' },
    signedCookie(env, 'admin')));
  assert.equal(renamed.status, 200);
  assert.equal(await readCachedNodes(), 2);
  assert.ok(runtime.scheduler.due.inventory <= Date.now());
});

test('identity migration triggered by a read invalidates views and expedites inventory', async t => {
  const { db, env, coordinator } = await fixture(t);
  db.sqlite.prepare("DELETE FROM settings WHERE key='fingerprint_version'").run();
  const runtime = coordinator as unknown as {
    cache: { memo<T>(key: string, ttl: number, load: () => Promise<T>): Promise<T> };
    scheduler: { due: Record<string, number> };
  };
  let settingsLoads = 0;
  const readCachedSettings = () => runtime.cache.memo('settings', 60_000, async () => ++settingsLoads);
  const future = Date.now() + 60 * 60_000;
  for (const phase of Object.keys(runtime.scheduler.due)) runtime.scheduler.due[phase] = future;
  assert.equal(await readCachedSettings(), 1);

  const response = await coordinator.fetch(new Request(origin + '/api/nodes', {
    headers: { Cookie: signedCookie(env, 'admin') },
  }));
  assert.equal(response.status, 200);
  assert.equal(db.sqlite.prepare("SELECT value FROM settings WHERE key='fingerprint_version'").get()!.value,
    String(FINGERPRINT_VERSION));
  assert.equal(await readCachedSettings(), 2);
  assert.ok(runtime.scheduler.due.inventory <= Date.now());
});

test('identity migration triggered by the inventory alarm invalidates cached views', async t => {
  const { db, coordinator } = await fixture(t);
  db.sqlite.prepare("DELETE FROM settings WHERE key='fingerprint_version'").run();
  const runtime = coordinator as unknown as {
    cache: { memo<T>(key: string, ttl: number, load: () => Promise<T>): Promise<T> };
    scheduler: { due: Record<string, number> };
  };
  let settingsLoads = 0;
  const readCachedSettings = () => runtime.cache.memo('settings', 60_000, async () => ++settingsLoads);
  const future = Date.now() + 60 * 60_000;
  for (const phase of Object.keys(runtime.scheduler.due)) runtime.scheduler.due[phase] = future;
  runtime.scheduler.due.inventory = Date.now() - 1;
  assert.equal(await readCachedSettings(), 1);

  await coordinator.alarm();

  assert.equal(db.sqlite.prepare("SELECT value FROM settings WHERE key='fingerprint_version'").get()!.value,
    String(FINGERPRINT_VERSION));
  assert.equal(await readCachedSettings(), 2);
});

test('manual health queue commits its job, items, and last_check together at the write-budget boundary', async t => {
  const { db, env, state, coordinator } = await fixture(t);
  await coordinator.fetch(new Request(origin + '/api/panel/status'));
  const ids = Array.from({ length: 100 }, (_, index) => `health-node-${index}`);
  const insertNode = db.sqlite.prepare(`INSERT INTO nodes(id,name,detail,type,server,port,fingerprint,created)
    VALUES(?,?,?,?,?,?,?,?)`);
  for (const nodeId of ids) insertNode.run(
    nodeId, `Synthetic health node ${nodeId}`, JSON.stringify({ type: 'trojan', server: 'health.example.invalid', port: 443 }),
    'trojan', 'health.example.invalid', 443, `synthetic-${nodeId}`, '2026-12-05');

  const runtime = coordinator as unknown as {
    guard: { usage: { rows_written: number } };
    scheduler: { due: Record<string, number> };
  };
  const future = Date.now() + 60 * 60_000;
  for (const phase of Object.keys(runtime.scheduler.due)) runtime.scheduler.due[phase] = future;
  await state.storage.setAlarm(future);
  runtime.guard.usage.rows_written = WRITE_SOFT_LIMIT - 100;

  const response = await coordinator.fetch(post('/api/nodes/test', { ids }, signedCookie(env, 'admin')));

  assert.equal(response.status, 200, JSON.stringify(await response.clone().json()));
  const body = await response.json() as { job_id: string; total: number };
  assert.equal(body.total, ids.length);
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM health_jobs WHERE id=? AND state='running'").get(body.job_id)!.n, 1);
  assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS n FROM health_items WHERE job_id=?').get(body.job_id)!.n, ids.length);
  const lastCheck = db.sqlite.prepare("SELECT value FROM settings WHERE key='last_check'").get() as { value: string };
  assert.equal(typeof JSON.parse(lastCheck.value), 'string');
  assert.ok(runtime.guard.usage.rows_written > WRITE_SOFT_LIMIT, 'the atomic batch may cross the soft limit as a whole');
  assert.ok(runtime.scheduler.due.health <= Date.now());
  assert.ok((await state.storage.getAlarm())! < future, 'successful enqueue expedites the durable alarm');
});

test('manual health queue rolls back job, items, and last_check when any batch write fails', async t => {
  const { db, env, coordinator } = await fixture(t);
  db.sqlite.prepare(`INSERT INTO nodes(id,name,detail,type,server,port,fingerprint,created)
    VALUES(?,?,?,?,?,?,?,?)`).run(
    'health-node', 'Synthetic health node', JSON.stringify({ type: 'trojan', server: 'health.example.invalid', port: 443 }),
    'trojan', 'health.example.invalid', 443, 'synthetic-health-fingerprint', '2026-12-05');
  db.sqlite.exec(`CREATE TRIGGER fail_last_check BEFORE INSERT ON settings
    WHEN NEW.key='last_check' BEGIN SELECT RAISE(ABORT, 'synthetic last_check failure'); END`);

  const response = await coordinator.fetch(post('/api/nodes/test', { ids: ['health-node'] }, signedCookie(env, 'admin')));

  assert.equal(response.status, 503);
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM health_jobs WHERE state='running'").get()!.n, 0);
  assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS n FROM health_items').get()!.n, 0);
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM settings WHERE key='last_check'").get()!.n, 0);
});

test('unfinished small JSON bodies are capped without blocking status or subscription downloads', async t => {
  const { db, env, coordinator } = await fixture(t);
  const controllers: ReadableStreamDefaultController<Uint8Array>[] = [];
  let settled = 0;
  const pending = ['/api/login', '/api/register', '/api/setup', '/api/me/sessions/revoke-all'].map(path => {
    const body = new ReadableStream<Uint8Array>({ start(controller) {
      controllers.push(controller);
      controller.enqueue(new TextEncoder().encode('{'));
    } });
    return coordinator.fetch(new Request(origin + path, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.22',
        ...(path === '/api/me/sessions/revoke-all' ? { Cookie: signedCookie(env, 'reader') } : {}) },
      body, duplex: 'half',
    } as RequestInit)).then(response => { settled++; return response; });
  });
  let overflowCancelled = false;
  const overflow = new Request(origin + '/api/my/subscription/request', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: new ReadableStream<Uint8Array>({ cancel() { overflowCancelled = true; } }),
    duplex: 'half',
  } as RequestInit);
  try {
    const runtime = coordinator as unknown as { smallBodyPending: number };
    await promptResponse((async () => {
      while (runtime.smallBodyPending !== 4) await new Promise<void>(resolve => setImmediate(resolve));
    })());
    const rejected = await promptResponse(coordinator.fetch(overflow));
    assert.equal(rejected.status, 429);
    assert.equal(rejected.headers.get('Retry-After'), '1');
    assert.equal(overflowCancelled, true);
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
    assert.deepEqual(responses.map(response => response.status), [400, 400, 409, 200]);
    assert.equal((coordinator as unknown as { smallBodyPending: number }).smallBodyPending, 0);
  }
});

test('protected slow bodies still receive authentication errors before being read', async t => {
  const { coordinator } = await fixture(t);
  let incomingCancelled = false;
  const incoming = new Request(origin + '/api/restore', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Subhub-Prepared': 'true' },
    body: new ReadableStream<Uint8Array>({ cancel() { incomingCancelled = true; } }), duplex: 'half',
  } as RequestInit);
  assert.equal((await promptResponse(coordinator.fetch(incoming))).status, 401);
  assert.equal(incomingCancelled, true);
});

test('authorized slow POST bodies do not block reads and only one buffered request is admitted', async t => {
  const { env, coordinator } = await fixture(t);
  const payload = JSON.stringify({ mode: 'text', value: 'trojan://synthetic-only@slow.example.invalid:443#slow' });
  let source!: ReadableStreamDefaultController<Uint8Array>;
  let released = false;
  const incoming = new Request(origin + '/api/nodes/preview-import', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: origin, Cookie: signedCookie(env, 'admin') },
    body: new ReadableStream<Uint8Array>({ start(controller) {
      source = controller;
      controller.enqueue(new TextEncoder().encode(payload.slice(0, payload.length >> 1)));
    } }),
    duplex: 'half',
  } as RequestInit);
  const pending = coordinator.fetch(incoming);
  try {
    await waitForBufferedBody(coordinator);
    let rejectedBodyCancelled = false;
    const rejectedBody = new Request(origin + '/api/nodes/preview-import', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin,
        'Content-Length': '9000', Cookie: signedCookie(env, 'admin') },
      body: new ReadableStream<Uint8Array>({ cancel() { rejectedBodyCancelled = true; } }),
      duplex: 'half',
    } as RequestInit);
    const busy = await coordinator.fetch(rejectedBody);
    assert.equal(busy.status, 429);
    assert.equal(busy.headers.get('Retry-After'), '1');
    assert.equal(rejectedBodyCancelled, true);
    assert.equal((await promptResponse(coordinator.fetch(new Request(origin + '/api/panel/status')))).status, 200);
    assert.equal((await promptResponse(coordinator.fetch(new Request(origin + '/sub/' + userToken + '?target=links')))).status, 200);
    source.enqueue(new TextEncoder().encode(payload.slice(payload.length >> 1)));
    source.close();
    released = true;
    const preview = await promptResponse(pending);
    assert.equal(preview.status, 200);
    assert.equal((await preview.json() as any).count, 1);
  } finally {
    if (!released) {
      source.enqueue(new TextEncoder().encode(payload.slice(payload.length >> 1)));
      source.close();
    }
    await pending.catch(() => {});
  }
});

test('aborted buffered POSTs waiting for the serialized queue do not write and release their body slot', async t => {
  const { env, db, coordinator } = await fixture(t);
  const payload = JSON.stringify({
    mode: 'text',
    value: 'trojan://synthetic-only@cancel.example.invalid:443#cancel',
    padding: 'x'.repeat(9_000),
  });
  const controller = new AbortController();
  let source!: ReadableStreamDefaultController<Uint8Array>;
  let bodyClosed = false;
  let continueQuery!: () => void;
  const queryGate = new Promise<void>(resolve => { continueQuery = resolve; });
  const queryEntered = deferred();
  const incoming = new Request(origin + '/api/nodes/import', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: origin, Cookie: signedCookie(env, 'admin') },
    body: new ReadableStream<Uint8Array>({ start(value) {
      source = value;
      value.enqueue(new TextEncoder().encode(payload.slice(0, payload.length >> 1)));
    } }),
    signal: controller.signal,
    duplex: 'half',
  } as RequestInit);
  const pending = coordinator.fetch(incoming);
  const runtime = coordinator as unknown as { tail: Promise<unknown>; bufferedBodyPending: number };
  let blocker: Promise<Response> | undefined;
  try {
    await waitForBufferedBody(coordinator);
    db.beforeQuery = async sql => {
      if (sql === 'SELECT id,username,role,session_version FROM users WHERE id=?') {
        queryEntered.resolve();
        await queryGate;
      }
    };
    blocker = coordinator.fetch(new Request(origin + '/api/nodes', {
      headers: { Cookie: signedCookie(env, 'admin') },
    }));
    await promptResponse(queryEntered.promise);

    const blockerTail = runtime.tail;
    source.enqueue(new TextEncoder().encode(payload.slice(payload.length >> 1)));
    source.close();
    bodyClosed = true;
    await promptResponse((async () => {
      while (runtime.tail === blockerTail) await new Promise<void>(resolve => setImmediate(resolve));
    })());
    controller.abort();
    continueQuery();

    assert.equal((await promptResponse(blocker)).status, 200);
    assert.equal((await promptResponse(pending)).status, 408);
    assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS n FROM nodes').get()!.n, 1);
    assert.equal(runtime.bufferedBodyPending, 0);
    db.beforeQuery = undefined;

    const next = await coordinator.fetch(post('/api/settings', { unused: 'x'.repeat(9_000) }, signedCookie(env, 'admin')));
    assert.equal(next.status, 400, 'the next large request should reserve the released slot and reach validation');
    assert.equal(runtime.bufferedBodyPending, 0);
  } finally {
    controller.abort();
    continueQuery();
    if (!bodyClosed) {
      source.close();
    }
    db.beforeQuery = undefined;
    await Promise.all([pending.catch(() => {}), blocker?.catch(() => {})]);
  }
});

test('authorized body buffering rechecks the session before running the handler', async t => {
  const { env, db, coordinator } = await fixture(t);
  const payload = JSON.stringify({ mode: 'text', value: 'trojan://synthetic-only@revoked.example.invalid:443#revoked' });
  let source!: ReadableStreamDefaultController<Uint8Array>;
  const incoming = new Request(origin + '/api/nodes/import', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: origin, Cookie: signedCookie(env, 'admin') },
    body: new ReadableStream<Uint8Array>({ start(controller) {
      source = controller;
      controller.enqueue(new TextEncoder().encode(payload.slice(0, payload.length >> 1)));
    } }),
    duplex: 'half',
  } as RequestInit);
  const pending = coordinator.fetch(incoming);
  try {
    await waitForBufferedBody(coordinator);
    db.sqlite.prepare('UPDATE users SET session_version=? WHERE id=?').run('rotated-version', 'admin');
    source.enqueue(new TextEncoder().encode(payload.slice(payload.length >> 1)));
    source.close();
    const response = await promptResponse(pending);
    assert.equal(response.status, 401);
    assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS n FROM nodes').get()!.n, 1);
  } finally {
    await incoming.body?.cancel().catch(() => {});
    await pending.catch(() => {});
  }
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

test('direct application calls stop after authorization when the client disconnects', async t => {
  const { env, db } = await fixture(t);
  const entered = deferred();
  let continueQuery!: () => void;
  const queryGate = new Promise<void>(resolve => { continueQuery = resolve; });
  db.beforeQuery = async sql => {
    if (sql === 'SELECT id,username,role,session_version FROM users WHERE id=?') {
      entered.resolve();
      await queryGate;
    }
  };
  const controller = new AbortController();
  const incoming = new Request(origin + '/api/nodes/import', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: origin, Cookie: signedCookie(env, 'admin') },
    body: JSON.stringify({ mode: 'text', value: 'trojan://synthetic-only@cancel.example.invalid:443#cancel' }),
    signal: controller.signal,
  });
  const pending = applicationFetch(incoming, env);
  try {
    await promptResponse(entered.promise);
    controller.abort();
    continueQuery();
    const response = await promptResponse(pending);
    assert.equal(response.status, 408);
    assert.equal(incoming.bodyUsed, false);
    assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS n FROM nodes').get()!.n, 1);
  } finally {
    controller.abort();
    continueQuery();
    db.beforeQuery = undefined;
    await pending.catch(() => {});
  }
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

test('admin audit writes do not block requests and ordered snapshots retain concurrent events', async t => {
  const { coordinator, state, env } = await fixture(t);
  const entered = deferred(), release = deferred();
  const originalPut = state.storage.put.bind(state.storage);
  const put = t.mock.method(state.storage, 'put', async (values: Record<string, unknown>) => {
    if (Object.hasOwn(values, 'audit-log')) {
      entered.resolve();
      await release.promise;
    }
    return originalPut(values);
  });
  const first = await coordinator.fetch(post('/api/nodes/rename', { id: 'missing-a', name: 'A' }, signedCookie(env, 'admin')));
  assert.equal(first.status, 400);
  await promptResponse(entered.promise);
  const second = await coordinator.fetch(post('/api/nodes/rename', { id: 'missing-b', name: 'B' }, signedCookie(env, 'admin')));
  assert.equal(second.status, 400);
  release.resolve();
  await promptResponse((coordinator as unknown as { auditPersistence: Promise<void> }).auditPersistence);
  const saved = (await state.storage.get(['audit-log'])).get('audit-log') as { entries: Array<{ action: string }> };
  assert.equal(saved.entries.length, 2);
  assert.equal(saved.entries[0].action, 'POST /api/nodes/rename');
  assert.equal(saved.entries[1].action, 'POST /api/nodes/rename');
  put.mock.restore();
});

test('failed audit persistence retries and a later audit retries the latest snapshot', async t => {
  const { coordinator, state, env } = await fixture(t);
  const messages: unknown[][] = [];
  t.mock.method(console, 'error', (...args: unknown[]) => { messages.push(args); });
  const attempts = new Map<number, number>();
  let failuresRemaining = 1000;
  const originalPut = state.storage.put.bind(state.storage);
  t.mock.method(state.storage, 'put', async (values: Record<string, unknown>) => {
    if (Object.hasOwn(values, 'audit-log')) {
      const count = (values['audit-log'] as { entries: unknown[] }).entries.length;
      attempts.set(count, (attempts.get(count) ?? 0) + 1);
    }
    if (Object.hasOwn(values, 'audit-log') && failuresRemaining-- > 0) throw new Error('synthetic-audit-storage-failure');
    return originalPut(values);
  });
  const first = await coordinator.fetch(post('/api/nodes/rename', { id: 'missing-a', name: 'A' }, signedCookie(env, 'admin')));
  assert.equal(first.status, 400);
  await promptResponse((coordinator as unknown as { auditPersistence: Promise<void> }).auditPersistence);
  assert.equal((await state.storage.get(['audit-log'])).has('audit-log'), false);
  assert.equal(attempts.get(1), 3);
  assert.equal(messages.length, attempts.size, 'one diagnostic per exhausted snapshot, not per caller');
  assert.ok(messages.every(args => args.length === 1 && args[0] === 'audit_persistence_failed'),
    'never log raw storage errors');
  failuresRemaining = 0;
  const second = await coordinator.fetch(post('/api/nodes/rename', { id: 'missing-b', name: 'B' }, signedCookie(env, 'admin')));
  assert.equal(second.status, 400);
  await promptResponse((coordinator as unknown as { auditPersistence: Promise<void> }).auditPersistence);
  const saved = (await state.storage.get(['audit-log'])).get('audit-log') as { entries: unknown[] };
  assert.equal(saved.entries.length, 2);
});
