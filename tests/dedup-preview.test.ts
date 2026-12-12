import assert from 'node:assert/strict';
import test from 'node:test';
import { buildDedupPreview, DEDUP_PREVIEW_LIMITS } from '../src/dedup-preview.ts';

const fingerprint = 'a'.repeat(64);
const endpointFingerprint = 'b'.repeat(64);

test('dedup preview preserves manual ownership, then pinned keeper, then stable age and id', () => {
  const nodes = [
    { id: 'remote', fingerprint, source: 'sub:one', pinned: 1, created: '2020' },
    { id: 'manual', fingerprint, source: 'manual', created: '2021' },
    { id: 'pinned-new', fingerprint, pinned: true, created: '2023' },
    { id: 'pinned-old', fingerprint, pinned: 1, created: '2022' },
  ];
  const snapshot = structuredClone(nodes);
  const result = buildDedupPreview(nodes);
  assert.equal(result.candidates[0].keeperId, 'pinned-old');
  assert.deepEqual(result.candidates[0].duplicateIds, ['manual', 'pinned-new', 'remote']);
  assert.deepEqual(result, buildDedupPreview([...nodes].reverse()));
  assert.deepEqual(nodes, snapshot);
  assert.equal(result.counts.redundantNodes, 3);
});

test('endpoint collisions with differing identities never become merge recommendations', () => {
  const result = buildDedupPreview([
    { id: 'one', fingerprint, endpointFingerprint, server: 'private.example', password: 'secret' },
    { id: 'two', fingerprint: 'c'.repeat(64), endpointFingerprint },
    { id: 'three', fingerprint: 'C'.repeat(64), endpointFingerprint },
  ]);
  assert.deepEqual(result.conflicts, [{ ids: ['one', 'three', 'two'], reason: 'same-endpoint-different-identity' }]);
  assert.equal(result.candidates.length, 1);
  assert.equal(result.candidates[0].keeperId, 'three');
  const output = JSON.stringify(result);
  for (const secret of ['private.example', 'secret', fingerprint, endpointFingerprint]) assert.ok(!output.includes(secret));
});

test('same endpoint and identity only produces one exact identity group', () => {
  const result = buildDedupPreview([{ id: 'one', fingerprint, endpointFingerprint }, { id: 'two', fingerprint, endpointFingerprint }]);
  assert.equal(result.candidates.length, 1);
  assert.deepEqual(result.conflicts, []);
  assert.deepEqual(buildDedupPreview([]).counts, { nodes: 0, candidateGroups: 0, redundantNodes: 0, conflictGroups: 0 });
});

test('dedup preview rejects invalid metadata, duplicate ids and oversized inputs', () => {
  for (const input of [null, {}, [null], [{ id: '../one', fingerprint }], [{ id: 'one', fingerprint: 'invalid' }],
    [{ id: 'one', fingerprint, endpointFingerprint: 'invalid' }], [{ id: 'one', fingerprint, pinned: 2 }],
    [{ id: 'one', fingerprint, source: {} }], [{ id: 'one', fingerprint }, { id: 'one', fingerprint }],
    Array(DEDUP_PREVIEW_LIMITS.nodes + 1).fill({ id: 'one', fingerprint }),
    Array.from({ length: DEDUP_PREVIEW_LIMITS.members + 1 }, (_, index) => ({ id: 'node-' + index, fingerprint })),
    Array.from({ length: 202 }, (_, index) => ({ id: 'node-' + index, fingerprint: Math.floor(index / 2).toString(16).padStart(64, '0') })),
  ]) assert.throws(() => buildDedupPreview(input), /去重/);
});
