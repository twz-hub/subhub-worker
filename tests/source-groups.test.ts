import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { parse as parseYAML } from 'yaml';
import { restoreBackup } from '../src/backups.ts';
import { buildConfig, configYAML, toSingboxConfig } from '../src/exporter.ts';
import { nodeView } from '../src/node-view.ts';
import { createImportSource, groupNodesBySource, isImportSource } from '../src/source-groups.ts';
import { backupPayload, exportNodes } from '../src/store.ts';
import type { Env, NodeRecord } from '../src/types.ts';

const BATCH_A = 'batch:2026-11-28T18:15:30.123Z:0123456789abcdef';
const BATCH_B = 'batch:2026-11-28T18:15:30.123Z:fedcba9876543210';
const BATCH_COLLISION = 'batch:2026-11-28T18:15:30.123Z:fedcba987654cdef';

function node(id: string, patch: Partial<NodeRecord> = {}): NodeRecord {
  const detail = { type: 'ss', server: `${id}.example.invalid`, port: 443,
    cipher: 'aes-128-gcm', password: 'synthetic-source-test' };
  return { id, name: id, detail, type: detail.type, server: detail.server, port: detail.port,
    fingerprint: id, country: 'HK', status: 'alive', latency_ms: 10, fail_reason: null,
    last_check: null, history: [], fail_streak: 0, disabled: false, pinned: false,
    node_group: '', clash_delay_ms: null, clash_delay_at: null, source: 'text',
    created: '2026-11-28T18:15:30.123Z', ...patch };
}
const groups = (item: NodeRecord): Array<{ key: string; label: string }> => item.export_groups || [];
const keys = (item: NodeRecord) => groups(item).map(group => group.key).sort();

test('new manual imports get unique strict batch identities with current timestamps', () => {
  const before = Date.now();
  const sources = Array.from({ length: 32 }, () => createImportSource());
  const after = Date.now();
  assert.equal(new Set(sources).size, sources.length);
  for (const source of sources) {
    assert.equal(isImportSource(source), true);
    const created = Date.parse(source.slice(6, 30));
    assert.ok(created >= before && created <= after);
  }
});

test('batch identities reject impossible dates and malformed or credential-bearing sources', () => {
  for (const source of [BATCH_A, 'batch:2024-02-29T23:59:59.999Z:0123456789abcdef']) {
    assert.equal(isImportSource(source), true);
  }
  for (const source of [undefined, null, false, 1, {}, [], 'text', 'batch:',
    'batch:2026-02-29T18:15:30.123Z:0123456789abcdef',
    'batch:2026-11-31T18:15:30.123Z:0123456789abcdef',
    'batch:2026-13-01T18:15:30.123Z:0123456789abcdef',
    'batch:2026-11-28T24:15:30.123Z:0123456789abcdef',
    'batch:2026-11-28T18:15:60.123Z:0123456789abcdef',
    'batch:2026-11-28T18:15:30Z:0123456789abcdef',
    'batch:2026-11-28T18:15:30.123+00:00:0123456789abcdef',
    'batch:2026-11-28T18:15:30.123Z:0123456789abcdeF',
    BATCH_A.slice(0, -1), BATCH_A + '0', ' ' + BATCH_A, BATCH_A + '\n',
    BATCH_A + '?token=private', 'batch:https://provider.example.invalid/?token=private',
    'sub:https://provider.example.invalid/?token=private']) {
    assert.equal(isImportSource(source), false, String(source));
  }
});

test('same-country imports remain separate batches and one batch spans countries', () => {
  const result = groupNodesBySource([
    node('first-hk', { source: BATCH_A }), node('first-jp', { source: BATCH_A, country: 'JP' }),
    node('second-hk', { source: BATCH_B }),
  ], []);
  assert.deepEqual(keys(result[0]), keys(result[1]));
  assert.notDeepEqual(keys(result[0]), keys(result[2]));
  assert.match(groups(result[0])[0].label, /2026-11-29 02:15:30/);
  assert.match(groups(result[0])[0].label, /cdef/);
  assert.match(groups(result[2])[0].label, /3210/);
});

test('subscription membership preserves a shared node in every source and its original import batch', () => {
  const result = groupNodesBySource([
    node('shared', { source: BATCH_A }), node('alpha-hk'), node('alpha-jp', { country: 'JP' }),
    node('beta-hk'), node('custom', { source: BATCH_A, node_group: 'My chosen group' }),
  ], [
    { id: 'alpha', name: 'Provider Alpha', node_ids: JSON.stringify(['shared', 'alpha-hk', 'alpha-jp', 'custom', 'shared', 'missing']) },
    { id: 'beta', name: 'Provider Beta', node_ids: ['shared', 'beta-hk', 'custom'] },
  ]);
  assert.deepEqual(keys(result[0]), ['B|' + BATCH_A, 'S|alpha', 'S|beta']);
  assert.deepEqual(keys(result[1]), ['S|alpha']);
  assert.deepEqual(keys(result[2]), ['S|alpha']);
  assert.deepEqual(keys(result[3]), ['S|beta']);
  assert.deepEqual(keys(result[4]), ['G|My chosen group']);
  assert.match(groups(result[1])[0].label, /Provider Alpha/);
});

test('legacy and orphan sources get deterministic safe labels without fabricating import batches', () => {
  const secret = 'PRIVATE_SOURCE_TOKEN';
  const sources = ['text', 'manual', 'url', '', 'subscription',
    'https://provider.example.invalid/?token=' + secret,
    'sub:removed-id', 'sub:https://provider.example.invalid/?token=' + secret,
    'restore', 'sample', 'demo', BATCH_A + '?token=' + secret];
  const nodes = sources.map((source, index) => node('legacy-' + index, { source,
    created: `2026-11-${String(index + 1).padStart(2, '0')}T01:00:00.000Z` }));
  const first = groupNodesBySource(nodes, []);
  const second = groupNodesBySource(nodes, []);
  assert.deepEqual(first.map(groups), second.map(groups));
  for (const index of [0, 1, 2, 3, 4, 5, 11]) assert.deepEqual(keys(first[index]), ['L|manual']);
  assert.deepEqual(keys(first[6]), ['L|subscription']);
  assert.deepEqual(keys(first[7]), ['L|subscription']);
  assert.deepEqual(keys(first[8]), ['L|restore']);
  assert.deepEqual(keys(first[9]), ['L|sample']);
  assert.deepEqual(keys(first[10]), ['L|sample']);
  const labels = JSON.stringify(first.map(groups));
  assert.doesNotMatch(labels, /PRIVATE_SOURCE_TOKEN|https:|removed-id|2026-11|B\|/);
});

test('invalid membership records cannot leak sources or invent memberships', () => {
  const nodes = [node('existing', { source: 'sub:orphan' })];
  const result = groupNodesBySource(nodes, [
    { id: 'bad-json', name: 'bad', node_ids: 'not json' },
    { id: 'object-json', name: 'bad', node_ids: '{"existing":true}' },
    { id: 'https://provider.invalid/?token=private', name: 'bad', node_ids: ['existing'] },
    { id: 'missing-only', name: 'bad', node_ids: ['missing', null, 3, {}] },
  ]);
  assert.deepEqual(keys(result[0]), ['L|subscription']);
  assert.doesNotMatch(JSON.stringify(result.map(groups)), /private|provider.invalid/);
});

test('source grouping preserves original records and subscription arrays', () => {
  const nodes = [node('shared', { source: BATCH_A }), node('custom', { node_group: 'Keep' })];
  const subscriptions = [{ id: 'source', name: 'Source', node_ids: ['shared', 'custom', 'shared'] }];
  const beforeNodes = structuredClone(nodes), beforeSubs = structuredClone(subscriptions);
  const result = groupNodesBySource(nodes, subscriptions);
  assert.deepEqual(nodes, beforeNodes);
  assert.deepEqual(subscriptions, beforeSubs);
  assert.notEqual(result, nodes);
  for (let i = 0; i < nodes.length; i++) {
    assert.notEqual(result[i], nodes[i]);
    const { export_groups: _exportGroups, ...rest } = result[i];
    assert.deepEqual(rest, nodes[i]);
  }
});

test('Clash and sing-box export one shared proxy into separate source groups across countries', () => {
  const nodes = groupNodesBySource([
    node('shared', { source: BATCH_A }), node('alpha-jp', { country: 'JP' }),
    node('beta-hk'), node('custom', { node_group: 'Custom' }),
  ], [
    { id: 'alpha', name: 'Alpha', node_ids: ['shared', 'alpha-jp', 'custom'] },
    { id: 'beta', name: 'Beta', node_ids: ['shared', 'beta-hk', 'custom'] },
  ]);
  const clash = buildConfig(nodes);
  const yaml = parseYAML(configYAML(clash.config));
  const singbox = toSingboxConfig(nodes, false, clash);
  const expected = new Map([
    ['S|alpha', ['alpha-jp', 'shared']], ['S|beta', ['beta-hk', 'shared']],
    ['B|' + BATCH_A, ['shared']], ['G|Custom', ['custom']],
  ]);
  assert.equal(yaml.proxies.length, 4);
  assert.equal(singbox.info.proxy_count, 4);
  for (const [key, members] of expected) {
    const meta = clash.info.countries.find(group => group.key === key)!;
    assert.ok(meta, key);
    const clashGroup = yaml['proxy-groups'].find((group: any) => group.name === meta.label);
    const clashMembers = clashGroup.proxies.filter((name: string) => yaml.proxies.some((proxy: any) => proxy.name === name)).sort();
    assert.deepEqual(clashMembers, members);
    const singGroup = singbox.config.outbounds.find((group: any) => group.tag === meta.label)!;
    const singMembers = singGroup.outbounds.filter((name: string) => ['shared', 'alpha-jp', 'beta-hk', 'custom'].includes(name)).sort();
    assert.deepEqual(singMembers, members);
    assert.equal(meta.count, members.length);
  }
});

test('equal display labels never merge distinct subscriptions or import batches', () => {
  const nodes = groupNodesBySource([
    node('batch-a', { source: BATCH_A }), node('batch-b', { source: BATCH_COLLISION }),
    node('sub-a'), node('sub-b'),
  ], [
    { id: 'source-a', name: 'Same name', node_ids: ['sub-a'] },
    { id: 'source-b', name: 'Same name', node_ids: ['sub-b'] },
  ]);
  assert.equal(groups(nodes[0])[0].label, groups(nodes[1])[0].label);
  assert.equal(groups(nodes[2])[0].label, groups(nodes[3])[0].label);
  assert.equal(new Set(nodes.flatMap(keys)).size, 4);
  const clash = buildConfig(nodes), singbox = toSingboxConfig(nodes, false, clash);
  assert.equal(clash.info.countries.length, 4);
  assert.equal(new Set(clash.info.countries.map(group => group.label)).size, 4);
  assert.equal(new Set(singbox.config.outbounds.map(outbound => outbound.tag)).size, singbox.config.outbounds.length);
  for (const meta of clash.info.countries) assert.equal(meta.count, 1);
});

test('public node views hide internal batch identities while administrator views retain them', () => {
  const batchNode = node('batch', { source: BATCH_A });
  assert.equal(nodeView(batchNode).source, 'text');
  assert.equal(nodeView(batchNode, true).source, BATCH_A);
  assert.equal(nodeView(node('invalid', { source: BATCH_A + '?token=private' })).source, 'restore');
  assert.doesNotMatch(JSON.stringify(nodeView(batchNode)), /batch:|synthetic-source-test/);
});

class MemoryD1 {
  readonly sqlite = new DatabaseSync(':memory:');
  constructor() { this.sqlite.exec(readFileSync(new URL('../migrations/0001_initial.sql', import.meta.url), 'utf8')); }
  prepare(sql: string) {
    const db = this;
    let values: any[] = [];
    const bound = {
      bind(...args: any[]) { values = args; return bound; },
      execute() {
        const statement = db.sqlite.prepare(sql);
        if (/^\s*SELECT\b/i.test(sql)) return { results: statement.all(...values), success: true, meta: { changes: 0 } };
        const result = statement.run(...values);
        return { results: [], success: true, meta: { changes: Number(result.changes) } };
      },
      async all() { return bound.execute(); },
      async run() { return bound.execute(); },
      async first() { return bound.execute().results[0] || null; },
    };
    return bound;
  }
  async batch(statements: Array<{ execute(): unknown }>) {
    this.sqlite.exec('BEGIN');
    try { const results = statements.map(statement => statement.execute()); this.sqlite.exec('COMMIT'); return results; }
    catch (error) { this.sqlite.exec('ROLLBACK'); throw error; }
  }
}

test('backup roundtrip preserves valid batch and source memberships and sanitizes malformed markers', async t => {
  const db = new MemoryD1();
  t.after(() => db.sqlite.close());
  const env = { DB: db } as unknown as Env;
  const payload = {
    nodes: [node('shared', { source: BATCH_A }), node('second', { source: BATCH_B }),
      node('invalid-date', { source: 'batch:2026-02-30T18:15:30.123Z:0123456789abcdef' }),
      node('secret-url', { source: BATCH_A + '?token=PRIVATE_BACKUP_TOKEN' }),
      node('custom', { source: BATCH_A, node_group: 'Custom override' })],
    subs: [
      { id: 'alpha', name: 'Alpha', url: 'https://alpha.example.invalid/sub', node_ids: ['shared', 'custom'] },
      { id: 'beta', name: 'Beta', url: 'https://beta.example.invalid/sub', node_ids: ['shared', 'second'] },
    ], tokens: [], settings: {},
  };
  const restored = await restoreBackup(env, payload);
  assert.equal(restored.restored_nodes, payload.nodes.length);
  const snapshot = await backupPayload(env);
  const byId = new Map(snapshot.nodes.map(item => [item.id, item]));
  assert.equal(byId.get('shared')!.source, BATCH_A);
  assert.equal(byId.get('second')!.source, BATCH_B);
  assert.equal(byId.get('invalid-date')!.source, 'restore');
  assert.equal(byId.get('secret-url')!.source, 'restore');
  assert.doesNotMatch(JSON.stringify(snapshot), /PRIVATE_BACKUP_TOKEN|2026-02-30/);
  const before = await exportNodes(env);
  assert.deepEqual(keys(before.find(item => item.id === 'shared')!), ['B|' + BATCH_A, 'S|alpha', 'S|beta']);
  assert.deepEqual(keys(before.find(item => item.id === 'custom')!), ['G|Custom override']);
  await restoreBackup(env, snapshot);
  const after = await exportNodes(env);
  assert.deepEqual(after.map(item => [item.id, keys(item)]), before.map(item => [item.id, keys(item)]));
});
