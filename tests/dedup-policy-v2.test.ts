import assert from 'node:assert/strict';
import test from 'node:test';
import { buildDedupPolicyV2, DEDUP_POLICY_V2_LIMITS } from '../src/dedup-policy-v2.ts';

const fingerprint = 'a'.repeat(64), endpointFingerprint = 'b'.repeat(64);

test('dedup v2 is deterministic, manual-first by default, and reports field conflicts', () => {
  const nodes = [
    { id: 'remote', fingerprint, source: 'sub:feed', pinned: true, name: 'remote-name', server: 'edge.example' },
    { id: 'manual', fingerprint, source: 'manual', name: 'manual-name', server: 'edge.example' },
    { id: 'plain', fingerprint, created: '2024', name: 'manual-name', server: 'other.example' },
  ];
  const snapshot = structuredClone(nodes);
  const result = buildDedupPolicyV2(nodes);
  assert.equal(result.groups[0].keeperId, 'manual');
  assert.deepEqual(result.groups[0].duplicateIds, ['plain', 'remote']);
  assert.deepEqual(result.groups[0].sourceIds, ['feed', 'manual']);
  assert.deepEqual(result.groups[0].fieldConflicts.map(item => item.field), ['name', 'server']);
  assert.deepEqual(result, buildDedupPolicyV2([...nodes].reverse()));
  assert.deepEqual(nodes, snapshot);
});

test('pinned-first and configured source priority are explicit and cross-source conflicts stay non-destructive', () => {
  const result = buildDedupPolicyV2([
    { id: 'a', fingerprint, source: 'sub:feed-a', endpointFingerprint },
    { id: 'b', fingerprint, source: 'sub:feed-b', endpointFingerprint },
    { id: 'c', fingerprint: 'c'.repeat(64), source: 'sub:feed-a', endpointFingerprint },
  ], { version: 1, keeperPriority: 'pinned-first', sourcePriority: ['feed-b', 'feed-a'] });
  assert.equal(result.groups[0].keeperId, 'b');
  assert.deepEqual(result.conflicts, [{ ids: ['a', 'b', 'c'], reason: 'same-endpoint-different-identity' }]);
  const output = JSON.stringify(result);
  for (const secret of ['edge.example', endpointFingerprint, fingerprint]) assert.ok(!output.includes(secret));
});

test('dedup v2 rejects hostile, oversized, and ambiguous inputs', () => {
  for (const value of [null, {}, [{ id: '../bad', fingerprint }], [{ id: 'a', fingerprint: 'bad' }],
    [{ id: 'a', fingerprint, sourceIds: ['bad/id'] }], [{ id: 'a', fingerprint, name: { secret: true } }],
    [{ id: 'a', fingerprint }, { id: 'a', fingerprint }],
    Array(DEDUP_POLICY_V2_LIMITS.nodes + 1).fill({ id: 'a', fingerprint }),
    Array.from({ length: DEDUP_POLICY_V2_LIMITS.members + 1 }, (_, index) => ({ id: 'n-' + index, fingerprint })),
  ]) assert.throws(() => buildDedupPolicyV2(value), /去重/);
  assert.throws(() => buildDedupPolicyV2([], { keeperPriority: 'unsafe' }), /去重/);
});
