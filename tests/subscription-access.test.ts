import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { parse as parseYAML } from 'yaml';
import { ApplicationCache } from '../src/cloud-runtime.ts';
import { FINGERPRINT_VERSION } from '../src/parser.ts';
import { subscriptionAccessRoutes } from '../src/subscription-access.ts';
import { readSubscriptionAccessLedger, SUBSCRIPTION_ACCESS_LEDGER_LIMITS } from '../src/subscription-access-ledger.ts';
import { sha256 } from '../src/util.ts';
import type { Context, Env, Session } from '../src/types.ts';

register('data:text/javascript,' + encodeURIComponent(`
  export function resolve(specifier, context, nextResolve) {
    if (specifier === 'cloudflare:sockets') return {
      url: 'data:text/javascript,export function connect(){throw new Error("UNEXPECTED_SOCKET_CALL")}', shortCircuit: true
    };
    return nextResolve(specifier, context);
  }
`), import.meta.url);
const { subscriptionResponse } = await import('../src/api.ts');
const { backupPayload } = await import('../src/store.ts');
const { restoreBackup } = await import('../src/backups.ts');

class MemoryD1 {
  db = new DatabaseSync(':memory:');
  queries: string[] = [];
  batchTail: Promise<void> = Promise.resolve();

  constructor(withLedger = true) {
    this.db.exec('PRAGMA foreign_keys=ON');
    const migrations = ['0001_initial', '0002_free_indexes', '0003_subscription_access', ...(withLedger ? ['0013_subscription_access_ledger'] : [])];
    for (const name of migrations) {
      this.db.exec(readFileSync(new URL(`../migrations/${name}.sql`, import.meta.url), 'utf8'));
    }
    this.db.prepare("INSERT INTO settings(key,value) VALUES('fingerprint_version',?)").run(String(FINGERPRINT_VERSION));
    for (const [id, role] of [['alice', 'user'], ['bob', 'user'], ['admin', 'admin']]) {
      this.db.prepare('INSERT INTO users(id,username,password_sha,role,created) VALUES(?,?,?,?,?)')
        .run(id, id, 'synthetic-password-hash', role, '2026-11-29');
    }
  }

  prepare(sql: string) {
    const statement = this.db.prepare(sql);
    let values: any[] = [];
    const bound = {
      bind: (...args: any[]) => { values = args; return bound; },
      all: async () => { this.queries.push(sql);
        if (/^\s*(?:INSERT|UPDATE|DELETE)\b/i.test(sql) && !/\bRETURNING\b/i.test(sql)) {
          const result = statement.run(...values);
          return { results: [], meta: { changes: Number(result.changes) } };
        }
        return { results: statement.all(...values) };
      },
      first: async () => { this.queries.push(sql); return statement.get(...values) ?? null; },
      run: async () => { this.queries.push(sql); return { meta: { changes: statement.run(...values).changes } }; },
    };
    return bound;
  }

  async batch(statements: Array<{ all: () => Promise<unknown> }>) {
    const previous = this.batchTail;
    let release!: () => void;
    this.batchTail = new Promise(resolve => { release = resolve; });
    await previous;
    try {
      this.db.exec('BEGIN');
      try {
        const result = [];
        for (const statement of statements) result.push(await statement.all());
        this.db.exec('COMMIT');
        return result;
      } catch (error) {
        this.db.exec('ROLLBACK');
        throw error;
      }
    } finally { release(); }
  }

  addNode() {
    const detail = { type: 'ss', server: 'synthetic.example.invalid', port: 443, cipher: 'aes-128-gcm', password: 'synthetic-password' };
    this.db.prepare('INSERT INTO nodes(id,name,detail,type,server,port,fingerprint,country,source,created) VALUES(?,?,?,?,?,?,?,?,?,?)')
      .run('test-node', 'Synthetic node', JSON.stringify(detail), detail.type, detail.server, detail.port, 'test-fingerprint', 'US', 'text', '2026-11-29');
  }

  close() { this.db.close(); }
}

function fixture(t: { after: (fn: () => void) => void }, cached = false, withLedger = true) {
  const db = new MemoryD1(withLedger);
  t.after(() => db.close());
  const cache = new ApplicationCache();
  const memoCalls: string[] = [];
  const env = { DB: db, ...(cached ? { CLOUD: { memo: (key: string, ttl: number, load: () => Promise<unknown>) => {
    memoCalls.push(key);
    return cache.memo(key, ttl, load);
  } } } : {}) } as unknown as Env;
  const context = (path: string, user: string | null, data: Record<string, unknown> = {}): Context => ({
    env, data, url: new URL(path, 'https://subscription.example.invalid'),
    request: new Request(new URL(path, 'https://subscription.example.invalid')),
    ...(user ? { session: { id: user, username: user, role: user === 'admin' ? 'admin' : 'user', version: '' } as Session } : {}),
  });
  const call = (route: string, user: string | null, data: Record<string, unknown> = {}, query = '') =>
    subscriptionAccessRoutes[route](context(route.split(' ')[1] + query, user, data));
  const view = async (user = 'alice') => (await (await call('GET /api/my/subscription', user)).json() as any).subscription;
  const request = (user = 'alice', note = '') => call('POST /api/my/subscription/request', user, { note });
  const review = (action: string, userId = 'alice', note = '') =>
    call('POST /api/subscription-requests/review', 'admin', { user_id: userId, action, note });
  const approve = async (user = 'alice') => {
    assert.equal((await request(user)).status, 200);
    assert.equal((await review('approve', user)).status, 200);
    return (await view(user)).token as string;
  };
  const download = (token: string, target = 'clash') => subscriptionResponse(context('/sub/' + token + '?target=' + target, null));
  return { db, env, memoCalls, context, call, view, request, review, approve, download };
}

test('subscription handlers independently enforce login and role boundaries', async t => {
  const { call } = fixture(t);
  for (const route of Object.keys(subscriptionAccessRoutes)) {
    assert.equal((await call(route, null)).status, 401, route);
    assert.equal((await call(route, route.includes('/my/') ? 'admin' : 'alice')).status, 403, route);
  }
  for (const route of ['GET /api/my/subscription', 'POST /api/my/subscription/request']) {
    assert.equal((await call(route, 'deleted-user')).status, 403, route);
  }
});

test('legacy subscription mutations remain usable before ledger migration 0013', async t => {
  const { db, call, request, review, view } = fixture(t, false, false);
  assert.equal((await request()).status, 200);
  assert.equal((await review('approve')).status, 200);
  const approved = await view();
  assert.equal(approved.status, 'approved');
  const rotateContext = (path: string, data: Record<string, unknown>) => ({
    env: { DB: db } as unknown as Env, data, url: new URL(path, 'https://subscription.example.invalid'),
    request: new Request('https://subscription.example.invalid' + path),
    session: { id: 'alice', username: 'alice', role: 'user', version: '' } as Session,
  });
  const { userPortalRoutes } = await import('../src/user-portal.ts');
  const rotated = await userPortalRoutes['POST /api/my/subscription/rotate'](rotateContext('/api/my/subscription/rotate', {
    expected_token: approved.token,
  }));
  assert.equal(rotated.status, 200);
  assert.equal((await call('GET /api/subscription-requests/history', 'admin')).status, 503);
});

test('personal requests are isolated and body user identifiers cannot impersonate another user', async t => {
  const { call, view, db } = fixture(t);
  assert.deepEqual(await view(), { status: 'none', request_note: '', review_note: '', created: null, updated: null, reviewed_at: null });
  const response = await call('POST /api/my/subscription/request', 'alice', { user_id: 'bob', note: '  Personal request  ' });
  assert.equal(response.status, 200);
  assert.equal((await view()).status, 'pending');
  assert.equal((await view()).request_note, 'Personal request');
  assert.equal((await view('bob')).status, 'none');
  assert.equal(db.db.prepare('SELECT COUNT(*) AS count FROM user_subscriptions').get()!.count, 1);
});

test('duplicate requests report conflicts and preserve pending notes and approved tokens', async t => {
  const { request, review, view, db } = fixture(t);
  await request('alice', 'Original request');
  const original = await view();
  const duplicates = await Promise.all([request('alice', 'Second request'), request('alice', 'Third request')]);
  for (const response of duplicates) {
    assert.equal(response.status, 409);
    const body = await response.json() as any;
    assert.equal(body.ok, false);
    assert.match(body.error, /审核/);
  }
  assert.deepEqual(await view(), original);
  const decisions = await Promise.all([review('approve'), review('approve')]);
  for (const response of decisions) {
    assert.equal(response.status, 200);
    assert.equal('token' in (await response.json() as any).subscription, false);
  }
  const approved = await view();
  assert.match(approved.token, /^uk-[a-f0-9]{48}$/);
  await review('approve');
  const conflict = await request('alice', 'Attempt to replace token');
  assert.equal(conflict.status, 409);
  assert.equal((await conflict.json() as any).ok, false);
  assert.deepEqual(await view(), approved);
  assert.equal(db.db.prepare('SELECT COUNT(*) AS count FROM user_subscriptions').get()!.count, 1);
});

test('concurrent first applications report only the request that actually persisted as successful', async t => {
  const { request, view, db } = fixture(t);
  const responses = await Promise.all([request('alice', 'First application'), request('alice', 'Racing application')]);
  assert.deepEqual(responses.map(response => response.status).sort(), [200, 409]);
  const success = responses.find(response => response.status === 200)!;
  const saved = await view();
  assert.deepEqual((await success.json() as any).subscription, saved);
  assert.equal(db.db.prepare('SELECT COUNT(*) AS count FROM user_subscriptions').get()!.count, 1);
});

test('pending application conflicts retain the 500-character note and validate 501 characters first', async t => {
  const { request, view } = fixture(t);
  assert.equal((await request('alice', 'x'.repeat(500))).status, 200);
  const saved = await view();
  assert.equal((await request('alice', 'y'.repeat(500))).status, 409);
  assert.equal((await request('alice', 'y'.repeat(501))).status, 400);
  assert.deepEqual(await view(), saved);
});

test('only owners receive tokens, and administrators receive token-free request and review views', async t => {
  const { approve, view, call } = fixture(t);
  const token = await approve();
  const bobToken = await approve('bob');
  assert.notEqual(token, bobToken);
  assert.equal((await view('bob')).token, bobToken);
  const response = await call('GET /api/subscription-requests', 'admin');
  assert.match(response.headers.get('Cache-Control')!, /no-store/);
  const body = await response.text();
  assert.equal(body.includes(token), false);
  assert.equal(body.includes(bobToken), false);
  assert.deepEqual(JSON.parse(body).requests.map((row: any) => row.username).sort(), ['alice', 'bob']);
  assert.equal(JSON.parse(body).requests.some((row: any) => 'token' in row), false);
});

test('request and review validate notes, identifiers, actions, targets and transition states', async t => {
  const { call, request, review, view, db } = fixture(t);
  for (const note of [null, 1, {}, [], 'x'.repeat(501)]) {
    assert.equal((await call('POST /api/my/subscription/request', 'alice', { note })).status, 400);
  }
  assert.equal((await view()).status, 'none');
  for (const user_id of [null, 1, {}, '', 'x'.repeat(129)]) {
    assert.equal((await call('POST /api/subscription-requests/review', 'admin', { user_id, action: 'approve' })).status, 400);
  }
  for (const action of [null, {}, [], 'grant']) assert.equal((await call('POST /api/subscription-requests/review', 'admin', { user_id: 'alice', action })).status, 400);
  await request('alice', 'x'.repeat(500));
  for (const note of [null, 1, {}, [], 'x'.repeat(501)]) {
    assert.equal((await call('POST /api/subscription-requests/review', 'admin', { user_id: 'alice', action: 'approve', note })).status, 400);
  }
  assert.equal((await review('approve', 'missing')).status, 404);
  db.db.prepare("INSERT INTO user_subscriptions(user_id,status,created,updated) VALUES('admin','pending','now','now')").run();
  assert.equal((await review('approve', 'admin')).status, 404);
  assert.equal((await review('disable')).status, 409);
  assert.equal((await review('approve', 'alice', 'x'.repeat(500))).status, 200);
  assert.equal((await review('reject')).status, 409);
});

test('rejected users can reapply with a cleared decision while pending users cannot download', async t => {
  const { request, review, view, download } = fixture(t);
  await request('alice', 'First request');
  await review('reject', 'alice', 'More information needed');
  const rejected = await view();
  assert.equal(rejected.status, 'rejected');
  assert.equal(rejected.review_note, 'More information needed');
  assert.equal('token' in rejected, false);
  assert.equal((await review('approve')).status, 409);
  await request('alice', 'Updated request');
  const pending = await view();
  assert.equal(pending.status, 'pending');
  assert.equal(pending.request_note, 'Updated request');
  assert.equal(pending.review_note, '');
  assert.equal(pending.reviewed_at, null);
  assert.equal(pending.created, rejected.created);
  assert.equal('token' in pending, false);
  assert.equal((await download('uk-' + 'a'.repeat(48))).status, 403);
});

test('lifecycle ledger captures only successful transitions with no notes or tokens', async t => {
  const { request, review, call, approve, db } = fixture(t);
  await request('alice', 'PRIVATE_REQUEST_NOTE');
  await review('reject', 'alice', 'PRIVATE_REVIEW_NOTE');
  await request('alice', 'PRIVATE_REAPPLICATION_NOTE');
  await review('approve');
  const token = await approve('bob');
  const userContext = (path: string, user: string, data: Record<string, unknown> = {}) => ({
    env: { DB: db } as unknown as Env, data, url: new URL(path, 'https://subscription.example.invalid'),
    request: new Request('https://subscription.example.invalid' + path),
    session: { id: user, username: user, role: 'user', version: '' } as Session,
  });
  const { userPortalRoutes } = await import('../src/user-portal.ts');
  const rotate = await userPortalRoutes['POST /api/my/subscription/rotate'](userContext('/api/my/subscription/rotate', 'bob', { expected_token: token }));
  assert.equal(rotate.status, 200);
  const history = await call('GET /api/subscription-requests/history', 'admin');
  assert.equal(history.status, 200);
  const body = await history.text();
  assert.doesNotMatch(body, /PRIVATE_|uk-[a-f0-9]{48}/);
  const events = JSON.parse(body).entries;
  assert.deepEqual(events.map((event: any) => [event.userId, event.event, event.previousStatus, event.status]), [
    ['bob', 'rotated', 'approved', 'approved'], ['bob', 'approved', 'pending', 'approved'], ['bob', 'requested', null, 'pending'],
    ['alice', 'approved', 'pending', 'approved'], ['alice', 'reapplied', 'rejected', 'pending'], ['alice', 'rejected', 'pending', 'rejected'],
    ['alice', 'requested', null, 'pending'],
  ]);
  assert.equal(db.db.prepare('SELECT COUNT(*) AS count FROM user_subscription_access_events').get()!.count, 7);
});

test('lifecycle history pagination, filters, fixed CSV/NDJSON, and cursor conflicts are bounded', async t => {
  const { request, review, call } = fixture(t);
  await request('alice'); await review('reject'); await request('alice'); await review('approve');
  const first = await call('GET /api/subscription-requests/history', 'admin', {}, '?userId=alice&limit=2');
  assert.equal(first.status, 200);
  const firstBody = await first.json() as any;
  assert.equal(firstBody.total, 4);
  assert.equal(firstBody.entries.length, 2);
  assert.ok(firstBody.nextBeforeRevision);
  const second = await call('GET /api/subscription-requests/history', 'admin', {}, `?userId=alice&limit=2&beforeRevision=${firstBody.nextBeforeRevision}`);
  assert.equal((await second.json() as any).entries.length, 2);
  assert.equal((await call('GET /api/subscription-requests/history', 'admin', {}, `?userId=bob&beforeRevision=${firstBody.nextBeforeRevision}`)).status, 409);
  const ndjson = await call('GET /api/subscription-requests/history', 'admin', {}, '?event=approved&format=ndjson');
  assert.equal(ndjson.headers.get('Content-Type'), 'application/x-ndjson; charset=utf-8');
  assert.equal((await ndjson.text()).trim().split('\n').length, 2);
  const csv = await call('GET /api/subscription-requests/history', 'admin', {}, '?format=csv&limit=1');
  const csvText = await csv.text();
  assert.match(csvText, /record_type,version,scope/);
  assert.match(csvText, /\r\n/);
  assert.equal(csv.headers.get('Content-Disposition'), 'attachment; filename="subscription-access-history.csv"');
  for (const query of ['?unknown=1', '?event=requested&event=approved', '?limit=101', '?beforeRevision=0', '?format=xml']) {
    assert.equal((await call('GET /api/subscription-requests/history', 'admin', {}, query)).status, 400, query);
  }
});

test('lifecycle event rows roll back with failed transitions, idempotent review, and damaged state fails closed', async t => {
  const { request, review, call, db } = fixture(t);
  await request();
  await review('approve');
  await review('approve');
  assert.equal(db.db.prepare('SELECT COUNT(*) AS count FROM user_subscription_access_events').get()!.count, 2);
  db.db.prepare("UPDATE user_subscription_access_events SET actor_id='bad actor' WHERE revision=1").run();
  assert.equal((await call('GET /api/subscription-requests/history', 'admin')).status, 503);
  const before = db.db.prepare("SELECT status FROM user_subscriptions WHERE user_id='alice'").get()!.status;
  assert.equal((await review('disable')).status, 503);
  assert.equal(db.db.prepare("SELECT status FROM user_subscriptions WHERE user_id='alice'").get()!.status, before);
  assert.equal(db.db.prepare('SELECT COUNT(*) AS count FROM user_subscription_access_events').get()!.count, 2);
});

for (const [damage, assignment] of [
  ['missing previous approval status', 'previous_status=NULL'],
  ['noncanonical time', "occurred_at='2026-12-21 24:00:00'"],
  ['embedded NUL in an identifier', "actor_id='admin'||char(0)||'suffix'"],
  ['embedded NUL in a user ID', "user_id='alice'||char(0)||'suffix'"],
  ['binary identifier', "actor_id=CAST('admin' AS BLOB)"],
  ['zero revision with a contiguous sequence', 'revision=0'],
  ['unsupported schema version', 'schema_version=2'],
]) {
  test(`subscription history and mutations both reject ${damage}`, async t => {
    const { db, approve, call, review, request, view } = fixture(t);
    const token = await approve();
    if (assignment === 'schema_version=2') db.db.exec('PRAGMA ignore_check_constraints=ON');
    db.db.exec(`UPDATE user_subscription_access_events SET ${assignment} WHERE revision=2`);
    db.db.exec('PRAGMA ignore_check_constraints=OFF');
    if (assignment === 'revision=0') db.db.exec("UPDATE sqlite_sequence SET seq=1 WHERE name='user_subscription_access_events'");
    assert.equal((await call('GET /api/subscription-requests/history', 'admin')).status, 503);
    assert.equal((await review('disable')).status, 503);
    assert.equal((await request('bob')).status, 503);
    assert.equal((await view()).token, token);
    assert.equal((await view('bob')).status, 'none');
    assert.equal(db.db.prepare('SELECT COUNT(*) AS count FROM user_subscription_access_events').get()!.count, 2);
  });
}

test('ledger reader enforces exact versioned contiguous state and byte/count bounds', () => {
  const rows = Array.from({ length: SUBSCRIPTION_ACCESS_LEDGER_LIMITS.entries }, (_, index) => ({ revision: index + 1, schema_version: 1,
    user_id: 'u'.repeat(128), event_code: 'rotated', previous_status: 'approved', status: 'approved',
    actor_id: 'a'.repeat(128), actor_role: 'user', occurred_at: '2026-12-21 12:34:56' }));
  const read = readSubscriptionAccessLedger({ sequence: rows.length, retainedCount: rows.length }, rows);
  assert.equal(read.degraded, false);
  assert.equal(read.events.length, 256);
  assert.equal(read.partial, false);
  const tooMany = readSubscriptionAccessLedger({ sequence: rows.length + 1, retainedCount: rows.length + 1 }, [...rows,
    { ...rows[0], revision: rows.length + 1 }]);
  assert.equal(tooMany.degraded, true);
  const invalidSequence = readSubscriptionAccessLedger({ sequence: rows.length + 1, retainedCount: rows.length }, rows);
  assert.equal(invalidSequence.degraded, true);
  for (const schema_version of [undefined, '1', 2]) {
    assert.equal(readSubscriptionAccessLedger({ sequence: 1, retainedCount: 1 }, [{ ...rows[0], schema_version }]).degraded, true);
  }
  for (const [event_code, previous_status] of [['requested', undefined], ['reapplied', ['disabled']]]) {
    const event = { ...rows[0], event_code, previous_status, status: 'pending' };
    assert.equal(readSubscriptionAccessLedger({ sequence: 1, retainedCount: 1 }, [event]).degraded, true);
  }
  assert.equal(readSubscriptionAccessLedger({ sequence: 1, retainedCount: 1 }, [{ ...rows[0], user_id: 'user\n' }]).degraded, true);
});

test('approved personal subscriptions export Clash, sing-box and URI formats from the same inventory', async t => {
  const { approve, download, db } = fixture(t);
  db.addNode();
  const token = await approve();
  const clash = await download(token);
  assert.equal(clash.status, 200);
  assert.equal(clash.headers.get('profile-update-interval'), '6');
  assert.equal(parseYAML(await clash.text()).proxies[0].server, 'synthetic.example.invalid');
  const singbox = await download(token, 'singbox');
  assert.equal(singbox.status, 200);
  assert.ok((await singbox.json() as any).outbounds.some((row: any) => row.server === 'synthetic.example.invalid'));
  const links = await (await download(token, 'links')).text();
  assert.match(links, /^ss:\/\//);
  assert.equal(Buffer.from(await (await download(token, 'base64')).text(), 'base64').toString('utf8'), links);
});

test('public URI subscriptions reject empty output when every node is skipped', async t => {
  const { approve, download, db, context } = fixture(t);
  db.addNode();
  db.db.prepare('UPDATE nodes SET detail=? WHERE id=?').run(JSON.stringify({
    type: 'ss', server: 'synthetic.example.invalid', port: 443,
    cipher: 'aes-128-gcm', password: 'synthetic-password', udp: false,
  }), 'test-node');
  const token = await approve();
  for (const target of ['links', 'base64']) {
    const response = await download(token, target);
    assert.equal(response.status, 409, target);
    assert.deepEqual(await response.json(), { ok: false, error: '没有可导出的节点' });
    const etag = '"' + await sha256(`${target}\n\n`) + '"';
    const conditional = context('/sub/' + token + '?target=' + target, null);
    conditional.request = new Request(conditional.request, { headers: { 'If-None-Match': etag } });
    const conditionalResponse = await subscriptionResponse(conditional);
    assert.equal(conditionalResponse.status, 409, target);
    assert.deepEqual(await conditionalResponse.json(), { ok: false, error: '没有可导出的节点' });
  }
});

test('disabling access invalidates a warm export immediately and reapproval issues a new token', async t => {
  const { approve, download, review, request, view, memoCalls } = fixture(t, true);
  const token = await approve();
  assert.equal((await download(token)).status, 200);
  assert.equal((await download(token)).status, 200);
  assert.equal(memoCalls.filter(key => key === 'export-clash').length, 2);
  const disabledResponse = await review('disable', 'alice', 'Access closed');
  assert.equal(disabledResponse.status, 200);
  assert.equal('token' in (await disabledResponse.json() as any).subscription, false);
  const disabled = await view();
  assert.equal(disabled.status, 'disabled');
  assert.equal('token' in disabled, false);
  assert.equal((await download(token)).status, 403);
  assert.equal(memoCalls.filter(key => key === 'export-clash').length, 2);
  assert.equal((await review('disable')).status, 409);
  await request();
  assert.equal((await view()).status, 'pending');
  assert.equal((await download(token)).status, 403);
  await review('approve');
  const renewed = (await view()).token;
  assert.notEqual(renewed, token);
  assert.equal((await download(renewed)).status, 200);
  assert.equal((await download(token)).status, 403);
});

test('deleting the user cascades the authorization and revokes a warm personal subscription', async t => {
  const { approve, download, db, memoCalls } = fixture(t, true);
  const token = await approve();
  assert.equal((await download(token)).status, 200);
  db.db.prepare("DELETE FROM users WHERE id='alice'").run();
  assert.equal(db.db.prepare('SELECT COUNT(*) AS count FROM user_subscriptions').get()!.count, 0);
  assert.equal((await download(token)).status, 403);
  assert.equal(memoCalls.filter(key => key === 'export-clash').length, 1);
});

test('download joins the current user role and existence on every request even with a warm export', async t => {
  const { approve, download, db, memoCalls } = fixture(t, true);
  const token = await approve();
  assert.equal((await download(token)).status, 200);
  db.db.prepare("UPDATE users SET role='admin' WHERE id='alice'").run();
  assert.equal((await download(token)).status, 403);
  assert.equal(memoCalls.filter(key => key === 'export-clash').length, 1);
  db.db.exec('PRAGMA foreign_keys=OFF');
  db.db.prepare("DELETE FROM users WHERE id='alice'").run();
  assert.equal(db.db.prepare('SELECT COUNT(*) AS count FROM user_subscriptions').get()!.count, 1);
  assert.equal((await download(token)).status, 403);
});

test('invalid personal token formats are rejected without reaching the export cache', async t => {
  const { download, memoCalls, db } = fixture(t, true);
  for (const token of ['', 'uk-', 'uk-' + 'a'.repeat(47), 'uk-' + 'a'.repeat(49), 'uk-' + 'A'.repeat(48), 'uk-' + '-'.repeat(48)]) {
    assert.equal((await download(token)).status, 403);
  }
  assert.deepEqual(memoCalls, []);
  assert.deepEqual(db.queries, []);
});

test('existing shared sk tokens authenticate each download without per-request database writes', async t => {
  const { download, db } = fixture(t);
  const token = 'sk-' + 'b'.repeat(48);
  db.db.prepare('INSERT INTO tokens(id,token,remark,created) VALUES(?,?,?,?)').run('shared', token, 'Synthetic shared token', '2026-11-29');
  assert.equal((await download(token)).status, 200);
  assert.equal((await download(token, 'singbox')).status, 200);
  const row = db.db.prepare("SELECT hits,last_hit FROM tokens WHERE id='shared'").get()!;
  assert.equal(row.hits, 0, 'the coordinator aggregates optional statistics separately');
  assert.equal(row.last_hit, null);
  assert.equal(db.queries.some(sql => /UPDATE tokens/.test(sql)), false);
  db.db.prepare("DELETE FROM tokens WHERE id='shared'").run();
  assert.equal((await download(token)).status, 403);
});

test('inventory backup excludes personal authorizations and restore preserves current account grants', async t => {
  const { approve, env, view, download } = fixture(t);
  const token = await approve();
  const snapshot = await backupPayload(env);
  assert.equal(JSON.stringify(snapshot).includes(token), false);
  assert.equal('user_subscriptions' in snapshot, false);
  await restoreBackup(env, snapshot);
  assert.equal((await view()).token, token);
  assert.equal((await download(token)).status, 200);
});
