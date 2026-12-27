import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import { ApplicationCache, invalidateHealthViews } from '../src/cloud-runtime';
import { FINGERPRINT_VERSION } from '../src/parser';
import { userPortalRoutes } from '../src/user-portal';
import type { Context, Env } from '../src/types';

register('data:text/javascript,' + encodeURIComponent(`
  export function resolve(specifier, context, nextResolve) {
    if (specifier === 'cloudflare:sockets') return {
      url: 'data:text/javascript,export function connect(){throw new Error("UNEXPECTED_SOCKET_CALL")}', shortCircuit: true
    };
    return nextResolve(specifier, context);
  }
`), import.meta.url);
const { applicationFetch } = await import('../src/application.ts');
const { subscriptionResponse } = await import('../src/api.ts');

const origin = 'https://portal.example.invalid';
const secret = 'synthetic-portal-session-secret-at-least-32-characters';
const token = 'uk-' + 'a'.repeat(48);

class MemoryD1 {
  readonly sqlite = new DatabaseSync(':memory:');
  readonly queries: string[] = [];
  private batchTail: Promise<void> = Promise.resolve();
  beforeQuery?: (sql: string) => void;
  constructor() {
    this.sqlite.exec('PRAGMA foreign_keys=ON');
    for (const file of ['0001_initial.sql', '0002_free_indexes.sql', '0003_subscription_access.sql', '0013_subscription_access_ledger.sql']) {
      this.sqlite.exec(readFileSync(new URL('../migrations/' + file, import.meta.url), 'utf8'));
    }
    this.sqlite.prepare('INSERT INTO settings(key,value) VALUES(?,?)').run('fingerprint_version', String(FINGERPRINT_VERSION));
    for (const [id, role] of [['alice', 'user'], ['bob', 'user'], ['admin', 'admin']]) {
      this.sqlite.prepare('INSERT INTO users(id,username,password_sha,role,created,session_version) VALUES(?,?,?,?,?,?)')
        .run(id, id, 'PRIVATE_PASSWORD_HASH', role, '2026-12-10 12:00:00', id + '-session');
    }
  }
  prepare(sql: string) {
    const database = this;
    return {
      sql, values: [] as any[],
      bind(...values: any[]) { this.values = values; return this; },
      async all() {
        database.queries.push(sql); database.beforeQuery?.(sql);
        if (/^\s*(?:INSERT|UPDATE|DELETE)\b/i.test(sql) && !/\bRETURNING\b/i.test(sql)) {
          const result = database.sqlite.prepare(sql).run(...this.values);
          return { results: [], success: true, meta: { changes: Number(result.changes) } };
        }
        return { results: database.sqlite.prepare(sql).all(...this.values), success: true, meta: { changes: 0 } };
      },
      async first() {
        database.queries.push(sql); database.beforeQuery?.(sql);
        return database.sqlite.prepare(sql).get(...this.values) ?? null;
      },
      async run() {
        database.queries.push(sql); database.beforeQuery?.(sql);
        const result = database.sqlite.prepare(sql).run(...this.values);
        return { success: true, meta: { changes: Number(result.changes) } };
      },
    };
  }
  async batch(statements: Array<{ all: () => Promise<unknown> }>) {
    const previous = this.batchTail;
    let release!: () => void;
    this.batchTail = new Promise(resolve => { release = resolve; });
    await previous;
    try {
      this.sqlite.exec('BEGIN');
      try {
        const result = [];
        for (const statement of statements) result.push(await statement.all());
        this.sqlite.exec('COMMIT');
        return result;
      } catch (error) { this.sqlite.exec('ROLLBACK'); throw error; }
    } finally { release(); }
  }
  approve(user = 'alice', value = token) {
    this.sqlite.prepare(`INSERT INTO user_subscriptions(user_id,status,token,request_note,review_note,created,updated,reviewed_at)
      VALUES(?,'approved',?,'Request note','Review note','2026-12-10','2026-12-11','2026-12-11')
      ON CONFLICT(user_id) DO UPDATE SET status='approved',token=excluded.token`).run(user, value);
  }
  node(id: string, name: string, fields: Record<string, any> = {}) {
    const type = fields.type || 'ss';
    const detail = { type, server: 'PRIVATE_HOST.invalid', port: 443,
      cipher: 'aes-128-gcm', password: 'PRIVATE_NODE_PASSWORD', ...fields.detail };
    this.sqlite.prepare(`INSERT INTO nodes(id,name,detail,type,server,port,fingerprint,country,status,latency_ms,last_check,
      disabled,pinned,node_group,source,created) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(id, name, JSON.stringify(detail), type, detail.server, detail.port, 'PRIVATE_FINGERPRINT-' + id,
        fields.country || 'US', fields.status || 'unknown', fields.latency_ms ?? null, fields.last_check ?? null,
        fields.disabled || 0, fields.pinned || 0, 'PRIVATE_GROUP', 'https://PRIVATE_PROVIDER.invalid/', fields.created || '2026-12-10');
  }
  close() { this.sqlite.close(); }
}

function fixture(t: TestContext, cached = false) {
  const db = new MemoryD1(); t.after(() => db.close());
  const cache = new ApplicationCache(), memoLoads: string[] = [], admissions: unknown[][] = [];
  const env = { DB: db, SESSION_SECRET: secret, CLOUD: {
    memo: (key: string, ttl: number, load: () => Promise<unknown>) => cache.memo(key, ttl, () => {
      memoLoads.push(key); return load();
    }),
    invalidate: () => cache.clear(),
    subscriptionDownload: async (...args: unknown[]) => { admissions.push(args); return null; },
  } } as unknown as Env;
  if (!cached) delete env.CLOUD;
  const context = (path: string, user: string | null = 'alice', data: Record<string, any> = {}): Context => ({
    env, url: new URL(path, origin), request: new Request(new URL(path, origin)), data,
    ...(user ? { session: { id: user, username: user, role: user === 'admin' ? 'admin' : 'user', version: user + '-session' } as const } : {}),
  });
  const call = (route: string, user: string | null = 'alice', data: Record<string, any> = {}, query = '') =>
    userPortalRoutes[route](context(route.split(' ')[1] + query, user, data));
  const json = async (route: string, query = '', user = 'alice') => {
    const response = await call(route, user, {}, query); assert.equal(response.status, 200); return await response.json() as any;
  };
  const cookie = (id: string) => {
    const payload = Buffer.from(JSON.stringify({ id, version: id + '-session', exp: Date.now() + 86400_000 })).toString('base64url');
    return '__Host-subhub_panel=' + payload + '.' + createHmac('sha256', secret).update(payload).digest('hex');
  };
  return { db, env, cache, memoLoads, admissions, context, call, json, cookie };
}

test('portal handlers independently require a current ordinary account and never query inventory before approval', async t => {
  const { call, db } = fixture(t);
  for (const route of Object.keys(userPortalRoutes)) {
    for (const [user, status] of [[null, 401], ['admin', 403], ['missing', 403]] as const) {
      assert.equal((await call(route, user)).status, status, route + ':' + user);
    }
    if (route !== 'GET /api/my/overview') {
      const response = await call(route);
      assert.equal(response.status, 403);
      assert.equal((await response.json() as any).code, 'SUBSCRIPTION_REQUIRED');
    }
  }
  assert.equal(db.queries.some(sql => /FROM nodes/.test(sql)), false);
  db.sqlite.prepare("UPDATE users SET role='admin' WHERE id='alice'").run();
  assert.equal((await call('GET /api/my/overview')).status, 403);
});

test('overview shows only the caller profile and approval metadata, with no inventory before approval', async t => {
  const { db, json } = fixture(t);
  db.node('one', 'Visible line'); db.approve('bob', 'uk-' + 'b'.repeat(48));
  const pending = await json('GET /api/my/overview');
  assert.deepEqual(pending.profile, { id: 'alice', username: 'alice', role: 'user', created: '2026-12-10 12:00:00' });
  assert.equal(pending.subscription.status, 'none'); assert.equal(pending.inventory, null);
  assert.doesNotMatch(JSON.stringify(pending), /PRIVATE_|bob|uk-/);
  db.approve();
  const approved = await json('GET /api/my/overview', '?user_id=bob');
  assert.equal(approved.profile.id, 'alice'); assert.equal(approved.subscription.status, 'approved');
  assert.equal(approved.inventory.total, 1);
  assert.doesNotMatch(JSON.stringify(approved), /PRIVATE_|bob|uk-/);
});

test('catalog uses a strict metadata whitelist and follows the shared disabled and dead-exclusion policy', async t => {
  const { db, json, cache } = fixture(t, true); db.approve();
  db.node('one', 'One', { status: 'alive', latency_ms: 22, last_check: '2026-12-12 10:00:00' });
  db.node('two', 'Two', { status: 'dead', country: 'JP' });
  db.node('disabled', 'Disabled', { disabled: 1, status: 'alive' });
  const body = await json('GET /api/my/nodes');
  assert.equal(body.total, 2); assert.equal(body.filtered, 2); assert.equal(body.summary.total, 2);
  assert.deepEqual(Object.keys(body.nodes[0]).sort(), ['id', 'name', 'type', 'country', 'status', 'latency_ms', 'last_check'].sort());
  assert.doesNotMatch(JSON.stringify(body), /PRIVATE_|disabled|server|port|detail|history|source|fingerprint|node_group/);
  assert.equal(db.queries.filter(sql => /FROM nodes/.test(sql)).every(sql => !/SELECT \*/.test(sql)), true);
  db.sqlite.prepare("INSERT INTO settings(key,value) VALUES('exclude_dead_in_sub','true')").run(); cache.clear();
  const filtered = await json('GET /api/my/nodes');
  assert.equal(filtered.total, 1); assert.equal(filtered.nodes[0].id, 'one');
});

test('catalog search, facets, sorting and pagination act over the entire published inventory', async t => {
  const { db, json } = fixture(t); db.approve();
  db.node('z', 'Zulu', { country: 'JP', status: 'alive', latency_ms: 80, pinned: 1 });
  db.node('a', 'Alpha', { country: 'US', status: 'alive', latency_ms: 20 });
  db.node('b', 'Bravo', { country: 'US', status: 'unknown', latency_ms: null });
  db.node('c', 'Charlie', { country: 'US', status: 'alive', latency_ms: 20 });
  assert.deepEqual((await json('GET /api/my/nodes', '?limit=2')).nodes.map((n: any) => n.id), ['z', 'a']);
  const second = await json('GET /api/my/nodes', '?sort=name&offset=2&limit=2');
  assert.deepEqual(second.nodes.map((n: any) => n.id), ['c', 'z']); assert.equal(second.filtered, 4);
  assert.deepEqual((await json('GET /api/my/nodes', '?sort=latency')).nodes.map((n: any) => n.id), ['a', 'c', 'z', 'b']);
  const facets = await json('GET /api/my/nodes', '?country=US&status=alive&q=AL');
  assert.deepEqual(facets.nodes.map((n: any) => n.id), ['a']);
  assert.equal(facets.total, 4); assert.equal(facets.filtered, 1); assert.equal(facets.summary.total, 4);
  assert.deepEqual(facets.summary.countries, [{ country: 'US', count: 3 }, { country: 'JP', count: 1 }]);
  assert.deepEqual(facets.summary.types, [{ type: 'ss', count: 4 }]);
  assert.equal((await json('GET /api/my/nodes', '?q=PRIVATE_HOST')).filtered, 0);
});

test('catalog refuses oversized published inventories instead of returning partial results', async t => {
  const { db, json, call } = fixture(t); db.approve();
  const insert = db.sqlite.prepare(`INSERT INTO nodes(id,name,detail,type,server,port,fingerprint,country,status,created)
    VALUES(?,?, '{}','ss','synthetic.example.invalid',443,?,'US','alive','2026-12-10')`);
  for (let index = 0; index < 5_000; index++) insert.run('node-' + index, 'Node ' + index, 'fingerprint-' + index);
  const complete = await json('GET /api/my/nodes', '?limit=1');
  assert.equal(complete.total, 5_000);
  assert.equal(complete.summary.total, 5_000);
  insert.run('node-over-limit', 'Node over limit', 'fingerprint-over-limit');
  const response = await call('GET /api/my/nodes');
  assert.equal(response.status, 503);
  const body = await response.json();
  assert.deepEqual(body, { ok: false, error: '线路目录超过个人工作台处理上限，请联系管理员。' });
  assert.doesNotMatch(JSON.stringify(body), /node-over-limit|fingerprint|server/);
  assert.match(db.queries.find(sql => /FROM nodes/.test(sql)) || '', /LIMIT \?/);
});

test('favorite IDs filter before pagination while keeping the full catalog summary and empty IDs mean no matches', async t => {
  const { db, json } = fixture(t); db.approve();
  for (const id of ['a', 'b', 'c']) db.node(id, id.toUpperCase());
  const result = await json('GET /api/my/nodes', '?ids=c,a,c&sort=name&limit=1&offset=1');
  assert.deepEqual(result.nodes.map((n: any) => n.id), ['c']);
  assert.equal(result.filtered, 2); assert.equal(result.total, 3); assert.equal(result.summary.total, 3);
  assert.equal((await json('GET /api/my/nodes', '?ids=')).filtered, 0);
  assert.equal((await json('GET /api/my/nodes', '?ids=deleted-line')).filtered, 0);
});

test('catalog rejects unbounded, ambiguous and malformed filters before loading inventory', async t => {
  const { db, call } = fixture(t); db.approve();
  for (const query of ['?limit=0', '?limit=101', '?limit=1e2', '?limit=true', '?offset=-1', '?offset=1.5', '?offset=999999999999999999999',
    '?q=' + 'x'.repeat(101), '?country=' + 'x'.repeat(17), '?status=disabled', '?sort=random', '?limit=1&limit=2',
    '?ids=a,,b', '?ids=a/b', '?ids=' + 'x'.repeat(129), '?ids=' + Array.from({ length: 101 }, (_, i) => 'n' + i).join(',')]) {
    assert.equal((await call('GET /api/my/nodes', 'alice', {}, query)).status, 400, query);
  }
  assert.equal(db.queries.some(sql => /FROM nodes/.test(sql)), false);
});

test('shared portal cache never caches approval and is invalidated alongside health views', async t => {
  const { db, json, call, cache, memoLoads, admissions } = fixture(t, true); db.approve(); db.node('one', 'One');
  await json('GET /api/my/nodes'); await json('GET /api/my/overview');
  assert.equal(memoLoads.filter(key => key === 'my-inventory').length, 1);
  db.sqlite.prepare("UPDATE user_subscriptions SET status='disabled',token=NULL WHERE user_id='alice'").run();
  assert.equal((await call('GET /api/my/nodes')).status, 403);
  assert.equal((await json('GET /api/my/overview')).inventory, null);
  db.approve(); db.sqlite.prepare("UPDATE nodes SET status='alive',latency_ms=32 WHERE id='one'").run();
  invalidateHealthViews(cache);
  assert.equal((await json('GET /api/my/nodes')).summary.alive, 1);
  assert.ok(admissions.length >= 4); assert.ok(admissions.every(args => args[0] === 'user:alice' && args[1] === false));
});

test('portal summary chooses the latest observation across timezone formats and keeps the original timestamp', async t => {
  const { db, json } = fixture(t); db.approve();
  db.node('older', 'Older', { last_check: '2026-12-12 10:00:00' });
  db.node('latest', 'Latest', { last_check: '2026-12-12T03:00:00Z' });
  db.node('offset', 'Offset', { last_check: '2026-12-11T21:30:00-05:00' });
  assert.equal((await json('GET /api/my/overview')).inventory.last_check, '2026-12-12T03:00:00Z');
});

test('portal summaries reject nonexistent calendar dates without changing valid end-of-day timestamps', async t => {
  const { db, json } = fixture(t); db.approve();
  for (const [index, last_check] of ['2026-02-29T12:00:00Z', '2026-02-31 12:00:00', '2026-04-31T12:00:00-05:00'].entries()) {
    db.node('invalid-' + index, 'Invalid date', { last_check });
  }
  assert.equal((await json('GET /api/my/overview')).inventory.last_check, null);
  assert.equal((await json('GET /api/my/nodes')).summary.last_check, null);
  db.node('valid', 'Valid end of day', { last_check: '2026-02-28T24:00:00Z' });
  assert.equal((await json('GET /api/my/overview')).inventory.last_check, '2026-02-28T24:00:00Z');
  assert.equal((await json('GET /api/my/nodes')).summary.last_check, '2026-02-28T24:00:00Z');
});

test('all portal features share the account admission limit and a rejected admission never touches D1', async t => {
  const { env, call, db } = fixture(t, true);
  env.CLOUD!.subscriptionDownload = async () => new Response('{"ok":false,"error":"Synthetic throttle"}', {
    status: 429, headers: { 'Content-Type': 'application/json', 'Retry-After': '60' },
  });
  for (const route of Object.keys(userPortalRoutes)) {
    const response = await call(route);
    assert.equal(response.status, 429, route); assert.equal(response.headers.get('Retry-After'), '60');
  }
  assert.equal(db.queries.length, 0);
});

test('compatibility checks use the actual target converters and reveal counts without configuration', async t => {
  const { db, json } = fixture(t); db.approve();
  db.node('ss', 'Standard');
  db.node('snell', 'Clash only', { type: 'snell', detail: { psk: 'PRIVATE_PSK' } });
  db.node('disabled', 'Hidden', { disabled: 1 });
  const clash = (await json('GET /api/my/subscription/check', '?target=clash')).check;
  assert.equal(clash.eligible, 2); assert.equal(clash.exported, 2); assert.equal(clash.skipped, 0); assert.equal(clash.ready, true);
  const singbox = (await json('GET /api/my/subscription/check', '?target=singbox')).check;
  assert.equal(singbox.eligible, 2); assert.equal(singbox.exported, 1); assert.equal(singbox.skipped, 1); assert.equal(singbox.ready, true);
  assert.ok(singbox.issues.length); assert.ok(Number.isFinite(Date.parse(singbox.checked_at.replace(' ', 'T') + '+08:00')));
  const base64 = (await json('GET /api/my/subscription/check', '?target=base64')).check;
  assert.equal(base64.exported, 1); assert.equal(base64.groups, 0);
  assert.doesNotMatch(JSON.stringify([clash, singbox, base64]), /PRIVATE_|uk-|server|password|outbounds|proxies/);
});

test('personal checks match template-filtered downloads and smart groups without disclosing policies', async context => {
  const { db, env, json, context: request } = fixture(context, true);
  db.approve();
  db.node('first', 'First');
  db.node('second', 'Second');
  db.node('third', 'Third', { country: 'JP' });
  db.sqlite.exec("UPDATE nodes SET node_group=''");
  env.CLOUD!.exportTemplate = () => ({ version: 1, enabled: true, target: 'base64', includeCountries: ['DE'],
    includeProtocols: [], namePrefix: 'PRIVATE_PREFIX' });
  env.CLOUD!.smartGroups = () => ({ version: 1, enabled: true, dimension: 'country' });
  const base64 = (await json('GET /api/my/subscription/check', '?target=base64')).check;
  const download = await subscriptionResponse(request('/sub/' + token + '?target=base64'));
  assert.equal(download.status, 409);
  assert.deepEqual(await download.json(), { ok: false, error: '没有可导出的节点' });
  assert.equal(base64.eligible, 0);
  assert.equal(base64.exported, 0);
  assert.equal(base64.ready, false);
  const singbox = (await json('GET /api/my/subscription/check', '?target=singbox')).check;
  const config = await (await subscriptionResponse(request('/sub/' + token + '?target=singbox'))).json() as any;
  assert.equal(singbox.exported, 3);
  assert.equal(singbox.groups, config.outbounds.filter((item: any) => ['selector', 'urltest'].includes(item.type)).length);
  assert.doesNotMatch(JSON.stringify([base64, singbox]), /PRIVATE_|includeCountries|server|password/);
});

test('a malformed TLS flag does not block a usable personal Clash download', async context => {
  const { db, json, context: request } = fixture(context);
  db.approve();
  db.node('valid', 'Valid');
  db.node('invalid', 'Invalid', { detail: { tls: 'false' } });
  const check = (await json('GET /api/my/subscription/check', '?target=clash')).check;
  const download = await subscriptionResponse(request('/sub/' + token + '?target=clash'));
  assert.equal(download.status, 200);
  const text = await download.text();
  assert.match(text, /name: Valid/);
  assert.doesNotMatch(text, /name: Invalid/);
  assert.equal(check.ready, true);
  assert.equal(check.exported, 1);
  assert.equal(check.skipped, 1);
});

test('compatibility reports an explicit bounded result when inventory exceeds the workspace limit', async t => {
  const { db, call } = fixture(t); db.approve();
  const insert = db.sqlite.prepare(`INSERT INTO nodes(id,name,detail,type,server,port,fingerprint,country,status,created)
    VALUES(?,?, '{}','ss','synthetic.example.invalid',443,?,'US','alive','2026-12-10')`);
  for (let index = 0; index < 5_001; index++) insert.run('node-' + index, 'Node ' + index, 'fingerprint-' + index);
  const response = await call('GET /api/my/subscription/check');
  assert.equal(response.status, 200);
  const body = await response.json() as any;
  assert.equal(body.check.ready, false);
  assert.equal(body.check.exported, 0);
  assert.match(body.check.issues[0], /超过个人工作台处理上限/);
  assert.doesNotMatch(JSON.stringify(body), /node-5000|fingerprint|synthetic\.example/);
});

test('compatibility rejects oversized aggregate connection details without returning partial counts', async t => {
  const { db, call } = fixture(t); db.approve();
  db.node('large', 'Large', { detail: { password: 'PRIVATE_' + 'x'.repeat(2 * 1024 * 1024) } });
  const response = await call('GET /api/my/subscription/check');
  assert.equal(response.status, 200);
  const body = await response.json() as any;
  assert.equal(body.check.ready, false);
  assert.equal(body.check.exported, 0);
  assert.match(body.check.issues[0], /超过个人工作台处理上限/);
  assert.doesNotMatch(JSON.stringify(body), /PRIVATE_|password|Large/);
});

test('compatibility detail budget counts encoded UTF-8 bytes rather than characters', async t => {
  const { db, call } = fixture(t); db.approve();
  db.node('unicode-large', 'Unicode', { detail: { password: '界'.repeat(700_000) } });
  const response = await call('GET /api/my/subscription/check');
  assert.equal(response.status, 200);
  const body = await response.json() as any;
  assert.equal(body.check.ready, false);
  assert.equal(body.check.exported, 0);
  assert.match(body.check.issues[0], /超过个人工作台处理上限/);
  assert.doesNotMatch(JSON.stringify(body), /界|password/);
});

test('empty and malformed inventories produce an actionable check without claiming a usable configuration', async t => {
  const { db, json } = fixture(t); db.approve();
  const empty = (await json('GET /api/my/subscription/check')).check;
  assert.equal(empty.eligible, 0); assert.equal(empty.exported, 0); assert.equal(empty.ready, false); assert.ok(empty.issues.length);
  db.node('bad', 'Malformed', { detail: { tls: 'PRIVATE_INVALID_FLAG' } });
  const bad = (await json('GET /api/my/subscription/check')).check;
  assert.equal(bad.eligible, 1); assert.equal(bad.ready, false); assert.equal(bad.exported, 0); assert.equal(bad.skipped, 1);
  assert.doesNotMatch(JSON.stringify(bad), /PRIVATE_|password|server/);
});

test('compatibility checks reject unknown targets and recheck approval before using a warm format cache', async t => {
  const { db, json, call, memoLoads, cache } = fixture(t, true); db.approve(); db.node('one', 'One');
  for (const query of ['?target=links', '?target=', '?target=clash&target=base64', '?target=clash&unexpected=value']) {
    assert.equal((await call('GET /api/my/subscription/check', 'alice', {}, query)).status, 400);
  }
  await json('GET /api/my/subscription/check', '?target=singbox'); await json('GET /api/my/subscription/check', '?target=singbox');
  assert.equal(memoLoads.filter(key => key === 'my-check-singbox').length, 1);
  db.sqlite.prepare("UPDATE user_subscriptions SET status='rejected',token=NULL WHERE user_id='alice'").run();
  assert.equal((await call('GET /api/my/subscription/check', 'alice', {}, '?target=singbox')).status, 403);
  db.approve(); invalidateHealthViews(cache); await json('GET /api/my/subscription/check', '?target=singbox');
  assert.equal(memoLoads.filter(key => key === 'my-check-singbox').length, 2);
});

test('rotation affects only the caller and compare-and-set allows one concurrent replacement', async t => {
  const { db, call, context } = fixture(t); db.approve(); db.approve('bob', 'uk-' + 'b'.repeat(48)); db.node('one', 'One');
  const responses = await Promise.all([0, 1].map(() => call('POST /api/my/subscription/rotate', 'alice', { expected_token: token, user_id: 'bob' })));
  assert.deepEqual(responses.map(response => response.status).sort(), [200, 409]);
  const updated = await responses.find(response => response.status === 200)!.json() as any;
  assert.match(updated.token, /^uk-[a-f0-9]{48}$/); assert.notEqual(updated.token, token); assert.ok(updated.updated);
  assert.equal(db.sqlite.prepare("SELECT token FROM user_subscriptions WHERE user_id='bob'").get()!.token, 'uk-' + 'b'.repeat(48));
  assert.equal((await subscriptionResponse(context('/sub/' + token))).status, 403);
  assert.equal((await subscriptionResponse(context('/sub/' + updated.token))).status, 200);
  db.sqlite.prepare("UPDATE user_subscriptions SET status='disabled',token=NULL WHERE user_id='alice'").run();
  assert.equal((await call('POST /api/my/subscription/rotate', 'alice', { expected_token: updated.token })).status, 403);
});

test('rotation validates old personal tokens and cannot continue after role or approval changes', async t => {
  const { db, call } = fixture(t); db.approve();
  for (const expected_token of [undefined, null, {}, [], '', 'uk-' + 'z'.repeat(48), 'sk-' + 'a'.repeat(48)]) {
    assert.equal((await call('POST /api/my/subscription/rotate', 'alice', { expected_token })).status, 400);
  }
  assert.equal((await call('POST /api/my/subscription/rotate', 'alice', { expected_token: 'uk-' + 'b'.repeat(48) })).status, 409);
  db.beforeQuery = sql => {
    if (sql.startsWith('UPDATE user_subscriptions')) {
      db.beforeQuery = undefined;
      db.sqlite.prepare("UPDATE user_subscriptions SET status='disabled',token=NULL WHERE user_id='alice'").run();
    }
  };
  assert.equal((await call('POST /api/my/subscription/rotate', 'alice', { expected_token: token })).status, 409);
  db.approve();
  db.beforeQuery = sql => {
    if (sql.startsWith('UPDATE user_subscriptions')) {
      db.beforeQuery = undefined; db.sqlite.prepare("UPDATE users SET role='admin' WHERE id='alice'").run();
    }
  };
  assert.equal((await call('POST /api/my/subscription/rotate', 'alice', { expected_token: token })).status, 409);
  assert.equal(db.sqlite.prepare("SELECT token FROM user_subscriptions WHERE user_id='alice'").get()!.token, token);
});

test('a session revoked during a rotation cannot replace the personal token', async t => {
  const { db, call } = fixture(t); db.approve();
  db.beforeQuery = sql => {
    if (sql.startsWith('UPDATE user_subscriptions')) {
      db.beforeQuery = undefined;
      db.sqlite.prepare("UPDATE users SET session_version='new-session' WHERE id='alice'").run();
    }
  };
  assert.equal((await call('POST /api/my/subscription/rotate', 'alice', { expected_token: token })).status, 409);
  assert.equal(db.sqlite.prepare("SELECT token FROM user_subscriptions WHERE user_id='alice'").get()!.token, token);
});

test('portal application routing authorizes users and retains CSRF and small-body limits for rotation', async t => {
  const { db, env, cookie } = fixture(t); db.approve(); db.node('one', 'One');
  for (const path of ['/api/my/overview', '/api/my/nodes', '/api/my/subscription/check?target=clash']) {
    const response = await applicationFetch(new Request(origin + path, { headers: { Cookie: cookie('alice') } }), env);
    assert.equal(response.status, 200, path);
    assert.equal(response.headers.get('Cache-Control'), 'no-store, private');
    assert.equal((await applicationFetch(new Request(origin + path), env)).status, 401);
  }
  const rotate = (body: string, otherOrigin = origin) => applicationFetch(new Request(origin + '/api/my/subscription/rotate', {
    method: 'POST', headers: { Cookie: cookie('alice'), 'Content-Type': 'application/json', Origin: otherOrigin }, body,
  }), env);
  assert.equal((await rotate(JSON.stringify({ expected_token: token }), 'https://other.example.invalid')).status, 403);
  assert.equal((await rotate(JSON.stringify({ expected_token: token, unused: 'x'.repeat(8192) }))).status, 413);
  assert.equal((await rotate(JSON.stringify({ expected_token: token }))).status, 200);
});
