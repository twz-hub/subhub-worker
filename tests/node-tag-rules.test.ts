import assert from 'node:assert/strict';
import test from 'node:test';
import { applyNodeTagRules, normalizeNodeTagPolicy, validateNodeTagPolicy, NODE_TAG_RULE_LIMITS } from '../src/node-tag-rules';

const node = (value: Record<string, unknown> = {}) => ({
  id: 'node-a', name: 'A', detail: { password: 'secret' }, type: 'vless', server: 'private.invalid', port: 443,
  fingerprint: 'a'.repeat(64), country: 'US', status: 'alive', latency_ms: 40, fail_reason: null, last_check: null,
  history: [], fail_streak: 0, disabled: 0, pinned: 0, node_group: 'manual-group', source: 'sub:source-a', created: '', ...value,
}) as any;

test('rules are deterministic, bounded, and only set rule_tags without mutating nodes or manual groups', () => {
  const input = [node(), node({ id: 'node-b', country: 'JP', latency_ms: null })];
  const snapshot = structuredClone(input);
  const policy = validateNodeTagPolicy({ version: 1, enabled: true, rules: [
    { id: 'fast-us', tag: 'fast', match: { country: 'us', minLatencyMs: 10, maxLatencyMs: 80 } },
    { id: 'all-vless', tag: 'protocol-vless', match: { protocol: 'VLESS' } },
    { id: 'fast-us-again', tag: 'fast', match: { country: 'US', pinned: false } },
  ] });
  const result = applyNodeTagRules(input, policy);
  assert.deepEqual(result.map(value => value.rule_tags), [['fast', 'protocol-vless'], ['protocol-vless']]);
  assert.equal(result[0].node_group, 'manual-group');
  assert.equal(result[0].export_groups, undefined);
  assert.notEqual(result[0], input[0]);
  assert.deepEqual(input, snapshot);
});

test('disabled and invalid persisted policies fail closed without adding rule labels', () => {
  const input = [node()];
  assert.deepEqual(applyNodeTagRules(input, normalizeNodeTagPolicy(null)), input);
  assert.deepEqual(normalizeNodeTagPolicy({ version: 1, enabled: true, rules: [{ id: '__proto__', tag: 'x', match: { source: 'bad' } }] }),
    { version: 1, enabled: false, rules: [] });
});

test('validation rejects unsupported values, duplicate IDs and resource expansion', () => {
  const rules = Array.from({ length: 33 }, (_, index) => ({ id: 'r' + index, tag: 't' + index, match: { country: 'US' } }));
  for (const input of [null, {}, { version: 2, enabled: true, rules: [] }, { version: 1, enabled: 1, rules: [] },
    { version: 1, enabled: true, rules: rules.slice(0, 2).map(rule => ({ ...rule, id: 'same' })) },
    { version: 1, enabled: true, rules },
    { version: 1, enabled: true, rules: [{ id: 'x', tag: 'x', match: { country: 'USA' } }] },
    { version: 1, enabled: true, rules: [{ id: 'x', tag: 'x', match: { minLatencyMs: 90, maxLatencyMs: 2 } }] },
    { version: 1, enabled: true, rules: [{ id: 'x', tag: 'x', match: { latency: 20 } }] }]) {
    assert.throws(() => validateNodeTagPolicy(input));
  }
  const manyTags = validateNodeTagPolicy({ version: 1, enabled: true, rules:
    Array.from({ length: NODE_TAG_RULE_LIMITS.tagsPerNode + 1 }, (_, index) => ({ id: 'r' + index, tag: 't' + index, match: { pinned: false } })) });
  assert.throws(() => applyNodeTagRules([node()], manyTags), /标签数量/);
  assert.throws(() => applyNodeTagRules(Array(5001).fill(node()), normalizeNodeTagPolicy(null)), /库存/);
});
