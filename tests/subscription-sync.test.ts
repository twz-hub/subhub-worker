import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { fingerprint } from '../src/parser.ts';
import { syncSubscription, syncSubscriptionContent } from '../src/store.ts';
import type { Env } from '../src/types.ts';
import { sha256 } from '../src/util.ts';
import { syntheticEgress } from './helpers/synthetic-egress.ts';

type Row = Record<string, any>;

class MemoryStatement {
  values: any[] = [];
  constructor(readonly db: MemoryDB, readonly sql: string) {}
  bind(...values: any[]) { this.values = values; return this; }
  async all() { return { results: this.db.execute(this), success: true }; }
  async run() { this.db.execute(this); return { success: true, meta: { changes: 1 } }; }
}

// These tests execute the real sync/parser code without opening any database.
class MemoryDB {
  prepared: MemoryStatement[] = [];
  writes: MemoryStatement[] = [];
  constructor(readonly nodes: Row[], readonly subscriptions: Row[]) {}
  prepare(sql: string) {
    const statement = new MemoryStatement(this, sql);
    this.prepared.push(statement);
    return statement;
  }
  async batch(statements: MemoryStatement[]) {
    return statements.map(statement => ({ results: this.execute(statement), success: true }));
  }
  execute(statement: MemoryStatement): Row[] {
    const { sql, values } = statement;
    if (sql === 'SELECT key, value FROM settings') return [];
    if (sql.startsWith('SELECT id,fingerprint,source,name,country,type,pinned FROM nodes')) {
      return this.nodes.map(node => ({ country: '', type: 'trojan', pinned: 0, ...node }));
    }
    if (sql.startsWith('SELECT id FROM nodes WHERE id IN')) {
      const wanted = new Set(JSON.parse(values[0]));
      return this.nodes.filter(node => wanted.has(node.id)).map(node => ({ id: node.id }));
    }
    if (sql.startsWith('SELECT id,CASE WHEN length(CAST(node_ids AS BLOB))<=? THEN node_ids END AS node_ids')) {
      return this.subscriptions.filter(sub => sub.id !== values[1]).map(sub => ({ id: sub.id, node_ids: sub.node_ids }));
    }
    if (sql === 'SELECT id,fingerprint FROM nodes') {
      return this.nodes.map(node => ({ id: node.id, fingerprint: node.fingerprint }));
    }
    this.writes.push(statement);
    if (sql.startsWith('UPDATE subscriptions SET node_ids=')) {
      const sub = this.subscriptions.find(sub => sub.id === values[6]);
      assert.ok(sub, 'the referenced subscription must exist');
      Object.assign(sub, {
        node_ids: values[0], last_sync: values[1], last_attempt: values[2],
        traffic: values[3], traffic_updated: values[4], content_hash: values[5],
      });
      return [];
    }
    if (sql.startsWith('DELETE FROM nodes WHERE id IN')) {
      const ids = new Set(JSON.parse(values[0]));
      for (let i = this.nodes.length - 1; i >= 0; i--) {
        if (ids.has(this.nodes[i].id) && this.nodes[i].source.startsWith('sub:')) this.nodes.splice(i, 1);
      }
      return [];
    }
    if (sql.startsWith('UPDATE nodes SET\n    name=json_extract')) {
      for (const update of JSON.parse(values[0])) Object.assign(this.nodes.find(node => node.id === update.id)!, { name: update.name, country: update.country });
      return [];
    }
    if (sql.startsWith('INSERT INTO nodes')) {
      this.nodes.push(...JSON.parse(values[0]));
      return [];
    }
    throw new Error(`Unexpected in-memory query: ${sql}`);
  }
  snapshot() { return structuredClone({ nodes: this.nodes, subscriptions: this.subscriptions }); }
}

function detail(name: string) {
  return { type: 'trojan', server: `${name}.example.com`, port: 443, password: `demo-${name}` };
}

function uri(name: string) { return `trojan://demo-${name}@${name}.example.com:443#${name}`; }
function clash(proxies: Row[]) { return JSON.stringify({ proxies }); }
function proxy(name: string) { return { ...detail(name), name }; }

async function fixture(otherSubscriptions: Row[] = [], oldSource = 'sub:sub-a') {
  const nodes: Row[] = [];
  for (const name of ['a', 'b']) {
    nodes.push({ id: `node-${name}`, name, fingerprint: await fingerprint(detail(name)), source: oldSource });
  }
  const sub = {
    id: 'sub-a', url: 'https://subscriptions.example.com/feed', node_ids: JSON.stringify(['node-a', 'node-b']),
    last_sync: '2026-11-17 01:00:00', last_attempt: '2026-11-17 01:00:00',
    traffic: JSON.stringify({ total: 100 }), traffic_updated: '2026-11-17 01:00:00',
  };
  const db = new MemoryDB(nodes, [sub, ...otherSubscriptions]);
  return { db, sub, env: { DB: db, REMOTE_HTTP_ENABLED: 'true', EGRESS: syntheticEgress } as unknown as Env };
}

function mockFeed(t: TestContext, text: string) {
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.hostname === 'cloudflare-dns.com' && url.pathname === '/dns-query') {
      const answer = url.searchParams.get('type') === 'A'
        ? [{ type: 1, data: '93.184.216.34' }] : [];
      return Response.json({ Status: 0, Answer: answer });
    }
    assert.equal(url.href, 'https://subscriptions.example.com/feed', 'every fetch must remain in the mock');
    return new Response(text, { headers: { 'subscription-userinfo': 'upload=20;download=30;total=1000' } });
  });
}

async function assertRejectedWithoutWrites(t: TestContext, body: string) {
  const { db, env, sub } = await fixture();
  const before = db.snapshot();
  mockFeed(t, body);
  await assert.rejects(syncSubscription(env, sub), /解析|有效|无效|识别|格式/);
  assert.deepEqual(db.snapshot(), before, 'nodes, associations, traffic, and successful-sync timestamps must be preserved');
  assert.equal(db.writes.length, 0, 'an incomplete feed must not write anything');
  assert.equal(db.prepared.length, 0, 'reject the feed before planning database changes');
}

test('partial Clash parse rejects new nodes and removals without changing subscription references', async t => {
  await assertRejectedWithoutWrites(t, clash([proxy('a'), proxy('c'), { ...proxy('b'), port: 'temporarily-bad' }]));
});

test('partial URI parse rejects a malformed supported link without any writes', async t => {
  await assertRejectedWithoutWrites(t, `${uri('a')}\ntrojan://demo@b.example.com:invalid#b`);
});

test('an unknown non-comment line cannot silently remove a previous node', async t => {
  await assertRejectedWithoutWrites(t, `${uri('a')}\ntrojan:/broken`);
});

test('an unknown line in a Base64 feed cannot silently remove a previous node', async t => {
  await assertRejectedWithoutWrites(t, Buffer.from(`${uri('a')}\ntrojan:/broken`).toString('base64'));
});

test('unsupported XHTTP links abort source synchronization before planning removals', async t => {
  const xhttp = 'vless://11111111-1111-4111-8111-111111111111@edge.example.invalid:443?' +
    'security=tls&type=xhttp&path=%2Frequired&mode=unsupported-mode';
  await assertRejectedWithoutWrites(t, `${uri('a')}\n${xhttp}`);
});

test('pinned Hysteria2 links abort source synchronization without altering the previous inventory', async t => {
  const pinned = 'hy2://synthetic-password@pinned.example.invalid:443/?insecure=1&pinSHA256=invalid';
  const mixed = `${uri('a')}\n${pinned}`;
  await assertRejectedWithoutWrites(t, mixed);
  await assertRejectedWithoutWrites(t, Buffer.from(mixed).toString('base64'));
});

test('an entirely invalid Clash feed leaves all data untouched', async t => {
  await assertRejectedWithoutWrites(t, clash([{ ...proxy('a'), port: 0 }, { ...proxy('b'), server: '' }]));
});

test('an entirely invalid URI feed leaves all data untouched', async t => {
  await assertRejectedWithoutWrites(t, 'trojan://demo@b.example.com:invalid#b');
});

test('a completely valid feed still adds new nodes and removes genuinely withdrawn nodes', async t => {
  const { db, env, sub } = await fixture();
  mockFeed(t, clash([proxy('a'), proxy('c')]));
  const result = await syncSubscription(env, sub);
  assert.equal(result.added, 1);
  assert.equal(result.removed, 1);
  assert.equal(result.skipped, 1);
  assert.equal(result.kind, 'clash');
  assert.equal(db.nodes.some(node => node.id === 'node-b'), false);
  const created = db.nodes.find(node => node.fingerprint !== db.nodes.find(node => node.id === 'node-a')?.fingerprint);
  assert.ok(created);
  assert.equal(created.server, 'c.example.com');
  assert.equal(created.source, 'sub:sub-a');
  assert.deepEqual(JSON.parse(sub.node_ids), ['node-a', created.id]);
  assert.deepEqual(JSON.parse(sub.traffic), { upload: 20, download: 30, total: 1000 });
  assert.equal(db.writes.filter(statement => statement.sql.startsWith('DELETE FROM nodes')).length, 1);
});

test('withdrawn nodes referenced by another subscription are preserved', async t => {
  const other = { id: 'sub-other', node_ids: JSON.stringify(['node-b']) };
  const { db, env, sub } = await fixture([other]);
  mockFeed(t, clash([proxy('a')]));
  const result = await syncSubscription(env, sub);
  assert.equal(result.removed, 0);
  assert.deepEqual(result.change.delta.unlinked, { count: 1, ids: ['node-b'], truncated: 0 });
  assert.deepEqual(db.nodes.map(node => node.id), ['node-a', 'node-b']);
  assert.deepEqual(JSON.parse(sub.node_ids), ['node-a']);
  assert.deepEqual(JSON.parse(other.node_ids), ['node-b']);
  assert.equal(db.writes.some(statement => statement.sql.startsWith('DELETE FROM nodes')), false);
});

test('withdrawn nodes originally imported manually are preserved', async t => {
  const { db, env, sub } = await fixture([], 'text');
  mockFeed(t, clash([proxy('a')]));
  const result = await syncSubscription(env, sub);
  assert.equal(result.removed, 0);
  assert.deepEqual(db.nodes.map(node => node.id), ['node-a', 'node-b']);
  assert.deepEqual(JSON.parse(sub.node_ids), ['node-a']);
});

test('comments and blank lines remain valid in URI subscriptions', async t => {
  const { db, env, sub } = await fixture();
  mockFeed(t, `# provider comment\n\n${uri('a')}\n  # another comment\n${uri('b')}\n`);
  const result = await syncSubscription(env, sub);
  assert.equal(result.added, 0);
  assert.equal(result.removed, 0);
  assert.equal(result.skipped, 2);
  assert.equal(result.kind, 'links');
  assert.deepEqual(JSON.parse(sub.node_ids), ['node-a', 'node-b']);
  assert.equal(db.writes.length, 1, 'only subscription metadata should be refreshed');
});

test('missing or rejecting egress preserves saved subscription data before any write planning', async t => {
  let dnsCalls = 0, ordinaryTargetCalls = 0;
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.origin !== 'https://cloudflare-dns.com') {
      ordinaryTargetCalls++;
      throw new Error('UNEXPECTED_GLOBAL_TARGET_FETCH');
    }
    dnsCalls++;
    return Response.json({ Status: 0, Answer: url.searchParams.get('type') === 'A'
      ? [{ type: 1, data: '93.184.216.34' }] : [] });
  });
  for (const egress of [undefined, { async fetch() { throw new Error('synthetic-gateway-block'); } }]) {
    const { db, env, sub } = await fixture();
    env.EGRESS = egress;
    const before = db.snapshot();
    await assert.rejects(syncSubscription(env, sub), egress ? /无法连接远程服务或请求超时/ : /安全出站服务未配置/);
    assert.deepEqual(db.snapshot(), before);
    assert.equal(db.writes.length, 0);
    assert.equal(db.prepared.length, 0);
  }
  assert.equal(dnsCalls, 2);
  assert.equal(ordinaryTargetCalls, 0);
});

test('an unchanged body skips parsing and D1 writes even when traffic headers change', async () => {
  const { db, env, sub } = await fixture();
  const body = clash([proxy('a'), proxy('b')]);
  await syncSubscriptionContent(env, sub, body, 'upload=2;download=3;total=100');
  const before = db.snapshot();
  db.writes.length = 0;
  db.prepared.length = 0;
  const result = await syncSubscriptionContent(env, sub, body, 'upload=9;download=10;total=100');
  assert.equal(result.unchanged, true);
  assert.deepEqual(db.snapshot(), before);
  assert.equal(db.writes.length, 0);
  assert.equal(db.prepared.length, 1, 'unchanged content still validates saved node references');
});

test('duplicate or missing saved node references never report an unchanged sync', async () => {
  const body = clash([proxy('a'), proxy('b')]);
  for (const membership of ['["node-a","node-a"]', '["node-a","node-missing"]']) {
    const { db, env, sub } = await fixture();
    sub.content_hash = await sha256(body);
    sub.node_ids = membership;
    const before = db.snapshot();
    await assert.rejects(syncSubscriptionContent(env, sub, body), /订阅来源节点关联损坏/);
    assert.deepEqual(db.snapshot(), before);
    assert.equal(db.writes.length, 0);
  }
});

test('a source invalidated by a manual node deletion can still rebuild membership', async () => {
  const { db, env, sub } = await fixture();
  db.nodes.pop();
  const result = await syncSubscriptionContent(env, { ...sub, content_hash: null }, clash([proxy('a'), proxy('b')]));
  assert.equal(result.added, 1);
  assert.deepEqual(JSON.parse(sub.node_ids), db.nodes.map(node => node.id));
});

test('a changed body only writes provider node renames and source metadata', async () => {
  const { db, env, sub } = await fixture();
  const renamed = proxy('a'); renamed.name = 'renamed';
  const result = await syncSubscriptionContent(env, sub, clash([renamed, proxy('b')]));
  assert.equal(db.nodes.find(node => node.id === 'node-a')?.name, 'renamed');
  assert.equal(db.nodes.find(node => node.id === 'node-b')?.name, 'b');
  assert.equal(db.writes.length, 2);
  assert.equal(db.writes.some(statement => /INSERT INTO nodes|DELETE FROM nodes/.test(statement.sql)), false);
  assert.deepEqual(result.change.counts, { added: 0, removed: 0, renamed: 1, retained: 1, linked: 0, unlinked: 0, nameConflicts: 0 });
  assert.deepEqual(result.change.delta.renamed, { count: 1, ids: ['node-a'], truncated: 0 });
  assert.equal(result.change.type, 'source_content_changed');
});

test('duplicate subscription identities use first-name wins and report conflicting source labels', async () => {
  const { db, env, sub } = await fixture();
  const primary = proxy('a'); primary.name = 'primary';
  const duplicate = proxy('a'); duplicate.name = 'secondary';
  const result = await syncSubscriptionContent(env, sub, clash([primary, duplicate, proxy('b')]));
  const identity = await fingerprint(detail('a'));
  assert.equal(db.nodes.filter(node => node.fingerprint === identity).length, 1);
  assert.equal(db.nodes.find(node => node.id === 'node-a')?.name, 'primary');
  assert.deepEqual(result.conflicts, [{ selected: 1, ignored: 2, resolution: 'first_name' }]);
  assert.doesNotMatch(JSON.stringify(result), /primary|secondary|demo-|example\.com|[a-f0-9]{64}/);
  assert.equal(result.skipped, 3);
});

test('a duplicate identity with conflicting UDP flags aborts the entire feed before any D1 work', async () => {
  const { db, env, sub } = await fixture();
  const before = db.snapshot();
  await assert.rejects(syncSubscriptionContent(env, sub, clash([{ ...proxy('a'), udp: true }, { ...proxy('a'), udp: false }])), /配置冲突/);
  assert.deepEqual(db.snapshot(), before);
  assert.equal(db.prepared.length, 0);
});

test('change details are capped independently and distinguish existing inventory from new nodes', async () => {
  const { env, sub } = await fixture();
  sub.node_ids = '["node-a"]';
  const result = await syncSubscriptionContent(env, sub, clash([proxy('b'), ...Array.from({ length: 102 }, (_, index) => proxy(`new-${index}`))]));
  assert.deepEqual(result.change.counts, { added: 102, removed: 1, renamed: 0, retained: 0, linked: 1, unlinked: 0, nameConflicts: 0 });
  assert.deepEqual(result.change.delta.linked.ids, ['node-b']);
  assert.equal(result.change.delta.added.ids.length, 100);
  assert.equal(result.change.delta.added.truncated, 2);
});

test('manual body synchronization remains available with remote HTTP disabled and keeps traffic metadata', async t => {
  const { db, env, sub } = await fixture();
  env.REMOTE_HTTP_ENABLED = 'false';
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('UNEXPECTED_NETWORK'); });
  await syncSubscriptionContent(env, sub, clash([proxy('a'), proxy('b')]), 'upload=20;download=30;total=1000;expire=1790000000');
  assert.deepEqual(JSON.parse(sub.traffic), { upload: 20, download: 30, total: 1000, expire: 1790000000 });
  assert.ok(sub.traffic_updated);
  assert.match(sub.content_hash!, /^[a-f0-9]{64}$/);
  assert.equal(db.writes.length, 1);
});

test('bulk source renames use bounded JSON updates and preserve node identity and health', async () => {
  const nodes: Row[] = [];
  const proxies: Row[] = [];
  for (let index = 0; index < 1200; index++) {
    const oldName = 'bulk-' + index;
    nodes.push({ id: oldName, name: oldName, fingerprint: await fingerprint(detail(oldName)), source: 'sub:bulk', status: 'alive' });
    proxies.push({ ...proxy(oldName), name: 'renamed-' + index });
  }
  const sub: Row = { id: 'bulk', node_ids: JSON.stringify(nodes.map(node => node.id)) };
  const db = new MemoryDB(nodes, [sub]);
  await syncSubscriptionContent({ DB: db } as unknown as Env, sub, clash(proxies));
  assert.equal(db.writes.length, 3, 'one source update plus two bounded rename statements');
  assert.equal(nodes[0].name, 'renamed-0');
  assert.equal(nodes[1199].name, 'renamed-1199');
  assert.equal(nodes[1199].status, 'alive');
  assert.equal(nodes[1199].id, 'bulk-1199');
});
