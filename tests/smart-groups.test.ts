import assert from 'node:assert/strict';
import test from 'node:test';
import { applySmartGroups, normalizeSmartGroupsPolicy, validateSmartGroupsPolicy } from '../src/smart-groups';

const node = (id: string, country: string, type: string, status: 'alive'|'dead'|'unknown', node_group = '') =>
  ({ id, name: id, detail: {}, type, fingerprint: id, country, status, latency_ms: null, fail_reason: null, last_check: null,
    history: [], fail_streak: 0, disabled: false, pinned: false, node_group, clash_delay_ms: null, clash_delay_at: null, source: 'manual', created: '' } as any);

test('smart groups default off, preserve manual groups and derive only real bounded fields', () => {
  const nodes = [node('a', 'US', 'VLESS', 'alive'), node('b', 'JP', 'trojan', 'dead'), node('c', '??', 'bad type!', 'unknown', 'manual')];
  assert.deepEqual(applySmartGroups(nodes, normalizeSmartGroupsPolicy(null)), nodes);
  const grouped = applySmartGroups(nodes, validateSmartGroupsPolicy({ version: 1, enabled: true, dimension: 'health' }));
  assert.equal(grouped[0].export_groups[0].key, 'S|health:alive');
  assert.equal(grouped[1].export_groups[0].label, '智能 · dead');
  assert.equal(grouped[2].node_group, 'manual');
  assert.equal(grouped[2].export_groups[0].key, 'G|manual');
  assert.deepEqual(nodes[0].export_groups, undefined);
});

test('policy validation rejects unknown fields and dimensions', () => {
  for (const value of [null, { version: 1, enabled: true, dimension: 'carrier' },
    { version: 1, enabled: true, dimension: 'country', extra: 'x' }]) assert.throws(() => validateSmartGroupsPolicy(value), /智能分组策略无效/);
  assert.throws(() => applySmartGroups(Array(5001).fill(node('a', 'US', 'ss', 'alive')),
    normalizeSmartGroupsPolicy(null)), /智能分组节点数量超过限制/);
});
