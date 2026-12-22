import assert from 'node:assert/strict';
import test from 'node:test';
import { previewSyncConflicts } from '../src/sync-conflicts';
import type { Env } from '../src/types';

function fixture(overrides: { nodes?: unknown[]; sources?: unknown[] } = {}) {
  const nodes = overrides.nodes || [{ id: 'node-a', source: 'sub:first', pinned: 1 }, { id: 'node-b', source: 'manual', pinned: 0 }, { id: 'node-c', source: 'sub:missing', pinned: 0 }];
  const sources = overrides.sources || [{ id: 'first', node_ids: '["node-a","node-b"]' }, { id: 'second', node_ids: '["node-a"]' }];
  const queries: string[] = [];
  const env = { DB: { prepare(sql: string) { queries.push(sql); return { all: async () => ({ results: sql.includes('FROM subscriptions') ? sources : sql.includes('FROM nodes') ? nodes :
    [{ key: 'node_merge_policy', value: JSON.stringify({ nameConflict: 'preserve-pinned', countryConflict: 'follow-name' }) }] }) }; } } } as unknown as Env;
  return { env, queries };
}

test('conflict preview reports current shared ownership and field decisions without original field values', async () => {
  const { env, queries } = fixture();
  const report = await previewSyncConflicts(env, new URL('https://example.invalid/api/subs/conflicts/preview'));
  assert.equal(report.summary.sharedNodes, 1);
  assert.equal(report.summary.manualNodes, 1);
  assert.equal(report.summary.orphanedNodes, 1);
  assert.equal(report.nodes[0].nameResolution, 'preserve-existing');
  assert.deepEqual(report.nodes[0].sourceIds, ['first', 'second']);
  assert.ok(queries.every(query => /^SELECT /.test(query)));
  assert.ok(queries.every(query => !/password|detail|fingerprint|url|server/.test(query)));
  const selected = await previewSyncConflicts(env, new URL('https://example.invalid/?sourceId=second'));
  assert.deepEqual(selected.nodes.map(node => node.id), ['node-a']);
  const paged = await previewSyncConflicts(env, new URL('https://example.invalid/?limit=1'));
  assert.equal(paged.nextCursor, 'node-a');
  const next = await previewSyncConflicts(env, new URL('https://example.invalid/?limit=1&after=node-a'));
  assert.deepEqual(next.nodes.map(node => node.id), ['node-b']);
});

test('preview refuses malformed query, corrupt memberships and oversized inventories', async () => {
  for (const suffix of ['?sourceId=', '?sourceId=../bad', '?sourceId=first&sourceId=second', '?password=secret', '?sourceId=unknown', '?limit=101', '?limit=', '?after=', '?limit=1&limit=2']) {
    await assert.rejects(previewSyncConflicts(fixture().env, new URL('https://example.invalid/' + suffix)),
      /同步冲突查询参数无效|订阅源不存在/);
  }
  for (const sources of [[{ id: 'first', node_ids: null }], [{ id: 'first', node_ids: '{}' }], [{ id: 'first', node_ids: '["../bad"]' }],
    Array.from({ length: 101 }, (_, index) => ({ id: String(index), node_ids: '[]' }))]) {
    await assert.rejects(previewSyncConflicts(fixture({ sources }).env, new URL('https://example.invalid/')),
      /订阅源节点列表无效|同步冲突成员关系超过预览上限|同步冲突库存超过预览上限/);
  }
  await assert.rejects(previewSyncConflicts(fixture({ nodes: Array(5001).fill({ id: 'a' }) }).env, new URL('https://example.invalid/')),
    /同步冲突库存超过预览上限/);
});
