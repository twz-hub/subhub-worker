import assert from 'node:assert/strict';
import test from 'node:test';
import { buildDedupPolicyV2, DEDUP_POLICY_V2_LIMITS } from '../src/dedup-policy-v2.ts';

const fingerprint = 'a'.repeat(64), endpointFingerprint = 'b'.repeat(64);

test('dedup v2 is deterministic, manual-first by default, and reports field conflicts', () => {
  const nodes = [
    { id: 'remote', fingerprint, source: 'sub:feed', pinned: true, name: 'remote-name', server: 'edge.example' },
    { id: 'manual', fingerprint, source: 'manual', name: 'manual-name', server: 'edge.example', node_group: 'preferred' },
    { id: 'plain', fingerprint, created: '2024', name: 'manual-name', server: 'other.example' },
  ];
  const snapshot = structuredClone(nodes);
  const result = buildDedupPolicyV2(nodes);
  assert.equal(result.groups[0].keeperId, 'manual');
  assert.deepEqual(result.groups[0].duplicateIds, ['plain', 'remote']);
  assert.deepEqual(result.groups[0].sourceIds, ['feed', 'manual']);
  assert.deepEqual(result.groups[0].sourceCoverage, { distinctSources: 2, sourceLinks: 2, singleSourceMembers: 2,
    duplicateOnlySources: 1, singleDuplicateSources: 1,
    multiSourceMembers: 0, multiSourceMemberPercent: 0, unattributedMembers: 1 });
  assert.equal(result.groups[0].keeperSourceCount, 1);
  assert.equal(result.groups[0].keeperMissingFieldCount, 3);
  assert.equal(result.groups[0].keeperConflictingFieldCount, 2);
  assert.deepEqual(result.groups[0].fieldConflicts, [
    { field: 'name', nodeIds: ['manual', 'plain', 'remote'], distinctValueCount: 2,
      keeperValuePresent: true, keeperValueMembers: 2, otherValueMembers: 1, keeperAgreementPercent: 66.7 },
    { field: 'server', nodeIds: ['manual', 'plain', 'remote'], distinctValueCount: 2,
      keeperValuePresent: true, keeperValueMembers: 2, otherValueMembers: 1, keeperAgreementPercent: 66.7 },
  ]);
  assert.deepEqual(result.groups[0].fieldGaps, [{ field: 'node_group', presentNodeIds: ['manual'], missingNodeIds: ['plain', 'remote'] }]);
  assert.deepEqual(result.groups[0].fieldCoverage, [
    { field: 'name', presentNodes: 3, missingNodes: 0, state: 'complete' },
    { field: 'country', presentNodes: 0, missingNodes: 3, state: 'absent' },
    { field: 'node_group', presentNodes: 1, missingNodes: 2, state: 'partial' },
    { field: 'server', presentNodes: 3, missingNodes: 0, state: 'complete' },
    { field: 'port', presentNodes: 0, missingNodes: 3, state: 'absent' },
    { field: 'type', presentNodes: 0, missingNodes: 3, state: 'absent' },
  ]);
  assert.deepEqual(result.groups[0].fieldAvailability, [
    { field: 'name', keeperPresent: true, duplicatePresent: 2, keeperOnly: false, duplicateOnly: false, shared: true },
    { field: 'country', keeperPresent: false, duplicatePresent: 0, keeperOnly: false, duplicateOnly: false, shared: false },
    { field: 'node_group', keeperPresent: true, duplicatePresent: 0, keeperOnly: true, duplicateOnly: false, shared: false },
    { field: 'server', keeperPresent: true, duplicatePresent: 2, keeperOnly: false, duplicateOnly: false, shared: true },
    { field: 'port', keeperPresent: false, duplicatePresent: 0, keeperOnly: false, duplicateOnly: false, shared: false },
    { field: 'type', keeperPresent: false, duplicatePresent: 0, keeperOnly: false, duplicateOnly: false, shared: false },
  ]);
  assert.equal(result.counts.groupsWithKeeperOnlyFields, 1);
  assert.equal(result.counts.groupsWithDuplicateOnlyFields, 0);
  assert.equal(result.counts.groupsWithComplementaryFields, 0);
  assert.deepEqual(result, buildDedupPolicyV2([...nodes].reverse()));
  assert.deepEqual(nodes, snapshot);
});

test('dedup reports keeper field gaps as a bounded summary without changing ranking', () => {
  const nodes = [
    { id: 'keeper', fingerprint, source: 'manual', name: 'preferred' },
    { id: 'duplicate', fingerprint, source: 'sub:feed', name: 'other', country: 'private-country', server: 'private-host', port: 443 },
  ];
  const result = buildDedupPolicyV2(nodes);
  assert.equal(result.groups[0].keeperId, 'keeper');
  assert.equal(result.groups[0].keeperMissingFieldCount, 5);
  assert.equal(result.groups[0].keeperConflictingFieldCount, 1);
  assert.equal(result.groups[0].fieldCoverage.length, 6);
  const output = JSON.stringify(result);
  assert.ok(!output.includes('private-country'));
  assert.ok(!output.includes('private-host'));
});

test('dedup counts only populated keeper fields that conflict with another member', () => {
  const result = buildDedupPolicyV2([
    { id: 'keeper', fingerprint, source: 'manual', name: null, country: 'same' },
    { id: 'duplicate-a', fingerprint, sourceId: 'feed-a', name: null, country: 'same' },
    { id: 'duplicate-b', fingerprint, sourceId: 'feed-b', name: 'different', country: 'same' },
  ]);
  assert.equal(result.groups[0].keeperConflictingFieldCount, 1);
  assert.equal(result.groups[0].fieldConflicts[0].field, 'name');
  assert.doesNotMatch(JSON.stringify(result), /different/);
});

test('pinned-first and configured source priority are explicit and cross-source conflicts stay non-destructive', () => {
  const result = buildDedupPolicyV2([
    { id: 'a', fingerprint, source: 'sub:feed-a', endpointFingerprint },
    { id: 'b', fingerprint, source: 'sub:feed-b', endpointFingerprint },
    { id: 'c', fingerprint: 'c'.repeat(64), source: 'sub:feed-a', endpointFingerprint },
  ], { version: 1, keeperPriority: 'pinned-first', sourcePriority: ['feed-b', 'feed-a'] });
  assert.equal(result.groups[0].keeperId, 'b');
  assert.equal(result.groups[0].membersWithConfiguredSourcePriority, 2);
  assert.deepEqual(result.conflicts, [{ ids: ['a', 'b', 'c'], identityCount: 2, distinctSources: 2, sharedSourceCount: 1,
    commonSourceCount: 1, maxIdentitiesPerSource: 2,
    identityPairSourceOverlap: { possiblePairs: 1, overlappingPairs: 1, disjointPairs: 0, overlappingPairPercent: 100 },
    identitiesWithoutSource: 0, identitiesWithExactlyOneSource: 1, identitiesWithMultipleSources: 1,
    sharedNameCount: 0, identitiesWithSharedNames: 0, sameSourceNameCount: 0, sourcesWithNameCollisions: 0,
    reason: 'same-endpoint-different-identity' }]);
  const output = JSON.stringify(result);
  for (const secret of ['edge.example', endpointFingerprint, fingerprint]) assert.ok(!output.includes(secret));
});

test('dedup keeper reason identifies the first stable tie-break without exposing field values', () => {
  const scenarios = [
    { nodes: [{ id: 'feed', fingerprint, source: 'sub:feed' }, { id: 'manual', fingerprint, source: 'manual' }],
      policy: undefined, keeper: 'manual', reason: 'manual_priority' },
    { nodes: [{ id: 'unpinned', fingerprint, source: 'sub:feed' }, { id: 'pinned', fingerprint, source: 'sub:feed', pinned: true }],
      policy: undefined, keeper: 'pinned', reason: 'pinned_priority' },
    { nodes: [{ id: 'first', fingerprint, source: 'sub:feed-a' }, { id: 'priority', fingerprint, source: 'sub:feed-b' }],
      policy: { sourcePriority: ['feed-b'] }, keeper: 'priority', reason: 'configured_source_priority' },
    { nodes: [{ id: 'later', fingerprint, source: 'sub:feed', created: '2024-02-01' }, { id: 'earlier', fingerprint, source: 'sub:feed', created: '2024-01-01' }],
      policy: undefined, keeper: 'earlier', reason: 'created_order' },
    { nodes: [{ id: 'b', fingerprint, source: 'sub:feed', created: '2024-01-01' }, { id: 'a', fingerprint, source: 'sub:feed', created: '2024-01-01' }],
      policy: undefined, keeper: 'a', reason: 'stable_id' },
  ] as const;
  for (const scenario of scenarios) {
    const result = buildDedupPolicyV2(scenario.nodes, scenario.policy);
    assert.equal(result.groups[0].keeperId, scenario.keeper);
    assert.equal(result.groups[0].keeperReason, scenario.reason);
    assert.ok(result.groups[0].duplicateIds.includes(result.groups[0].keeperDecision.runnerUpId!));
    assert.equal(result.groups[0].keeperDecision.comparedMembers, 2);
    assert.equal(result.groups[0].keeperDecision.decisiveCriterion, scenario.reason);
    assert.equal(Object.values(result.counts.keeperReasons).reduce((total, count) => total + count, 0), 1);
  }
  const pinnedPolicy = buildDedupPolicyV2([
    { id: 'manual', fingerprint, source: 'manual' }, { id: 'pinned-feed', fingerprint, source: 'sub:feed', pinned: true },
  ], { keeperPriority: 'pinned-first' });
  assert.equal(pinnedPolicy.groups[0].keeperReason, 'pinned_priority');
  assert.deepEqual(pinnedPolicy.groups[0].keeperDecision.precedingTieBreaks, []);
  const json = JSON.stringify(scenarios.map(scenario => buildDedupPolicyV2(scenario.nodes, scenario.policy)));
  assert.ok(!json.includes(fingerprint));
});

test('keeper decision quantifies only the adjacent runner-up and exact preceding ties', () => {
  const nodes = [
    { id: 'keeper', fingerprint, sourceId: 'preferred', created: '2024-01-01' },
    { id: 'runner-up', fingerprint, sourceId: 'preferred', created: '2024-01-01' },
    { id: 'last', fingerprint, sourceId: 'other', created: '2025-01-01' },
  ];
  const plan = buildDedupPolicyV2(nodes, { sourcePriority: ['preferred'] });
  assert.deepEqual(plan.groups[0].keeperDecision, { runnerUpId: 'runner-up', comparedMembers: 2,
    decisiveCriterion: 'stable_id', precedingTieBreaks: ['manual_priority', 'pinned_priority', 'configured_source_priority', 'created_order'] });
  const shuffled = buildDedupPolicyV2([...nodes].reverse(), { sourcePriority: ['preferred'] });
  assert.deepEqual(shuffled, plan);
  assert.deepEqual(shuffled.groups[0].keeperDecision, plan.groups[0].keeperDecision);
  assert.equal(plan.counts.keeperReasons.stable_id, 1);
  assert.equal(Object.values(plan.counts.keeperReasons).reduce((total, count) => total + count, 0), plan.counts.candidateGroups);
  assert.deepEqual(buildDedupPolicyV2([]).counts.keeperReasons,
    { field_completeness: 0, manual_priority: 0, pinned_priority: 0, configured_source_priority: 0, created_order: 0, stable_id: 0 });
  assert.doesNotMatch(JSON.stringify(plan), /[a-f]{64}/);
});

test('endpoint conflict review counts shared ownership once per affected endpoint across distinct identities', () => {
  const disjoint = [
    { id: 'a', fingerprint, endpointFingerprint, sourceId: 'one' },
    { id: 'b', fingerprint: 'c'.repeat(64), endpointFingerprint, sourceId: 'two' },
  ];
  assert.equal(buildDedupPolicyV2(disjoint).counts.conflictGroupsWithSharedSources, 0);
  const nodes = [...disjoint,
    { id: 'c', fingerprint: 'd'.repeat(64), endpointFingerprint: 'e'.repeat(64), sourceIds: ['one', 'two'] },
    { id: 'd', fingerprint: 'f'.repeat(64), endpointFingerprint: 'e'.repeat(64), sourceIds: ['two', 'one'] },
  ];
  const plan = buildDedupPolicyV2(nodes);
  assert.equal(plan.counts.candidateGroups, 0);
  assert.equal(plan.counts.conflictGroups, 2);
  assert.equal(plan.counts.conflictGroupsWithSharedSources, 1);
  assert.equal(plan.conflicts[1].sharedSourceCount, 2);
  assert.equal(plan.counts.conflictGroupsWithCommonSources, 1);
  assert.deepEqual(plan.conflicts.map(group => [group.commonSourceCount, group.maxIdentitiesPerSource]), [[0, 1], [2, 2]]);
  assert.deepEqual(plan, buildDedupPolicyV2([...nodes].reverse()));
  assert.doesNotMatch(JSON.stringify(plan), /"one"|"two"|[a-f]{64}/);
});

test('pairwise source overlap cannot imply a common source across every endpoint identity', () => {
  const nodes = [
    { id: 'first', fingerprint, endpointFingerprint, sourceIds: ['PRIVATE_A', 'PRIVATE_B'] },
    { id: 'second', fingerprint: 'c'.repeat(64), endpointFingerprint, sourceIds: ['PRIVATE_B', 'PRIVATE_C'] },
    { id: 'third', fingerprint: 'd'.repeat(64), endpointFingerprint, sourceIds: ['PRIVATE_C', 'PRIVATE_A'] },
  ];
  const plan = buildDedupPolicyV2(nodes);
  assert.equal(plan.counts.candidateGroups, 0);
  assert.equal(plan.counts.conflictGroupsWithCommonSources, 0);
  assert.equal(plan.conflicts[0].sharedSourceCount, 3);
  assert.equal(plan.conflicts[0].commonSourceCount, 0);
  assert.equal(plan.conflicts[0].maxIdentitiesPerSource, 2);
  assert.deepEqual(plan, buildDedupPolicyV2([...nodes].reverse()));
  assert.doesNotMatch(JSON.stringify(plan), /PRIVATE|[a-f0-9]{64}/);
  const combined = buildDedupPolicyV2([...nodes,
    { ...nodes[0], id: 'duplicate', sourceIds: ['PRIVATE_A', 'PRIVATE_C', 'PRIVATE_C'] },
  ]);
  assert.equal(combined.conflicts[0].commonSourceCount, 1);
  assert.equal(combined.conflicts[0].maxIdentitiesPerSource, 3);
  assert.doesNotMatch(JSON.stringify(combined.conflicts), /PRIVATE|[a-f0-9]{64}/);
  const incomplete = buildDedupPolicyV2([...nodes, { id: 'unattributed', fingerprint: 'e'.repeat(64), endpointFingerprint }]);
  assert.equal(incomplete.conflicts[0].identityCount, 4);
  assert.equal(incomplete.conflicts[0].identitiesWithoutSource, 1);
  assert.equal(incomplete.conflicts[0].commonSourceCount, 0);
  assert.equal(incomplete.conflicts[0].maxIdentitiesPerSource, 2);
  const unattributed = buildDedupPolicyV2(nodes.map(node => ({ ...node, sourceIds: [] })));
  assert.equal(unattributed.conflicts[0].commonSourceCount, 0);
  assert.equal(unattributed.conflicts[0].maxIdentitiesPerSource, 0);
  assert.deepEqual([unattributed.conflicts[0].identitiesWithoutSource, unattributed.conflicts[0].identitiesWithExactlyOneSource,
    unattributed.conflicts[0].identitiesWithMultipleSources], [3, 0, 0]);
});

test('endpoint conflict summarizes identity-pair source overlap without exposing source links', () => {
  const nodes = [
    { id: 'identity-a', fingerprint, endpointFingerprint, sourceIds: ['PRIVATE_SHARED'] },
    { id: 'identity-b-one', fingerprint: 'c'.repeat(64), endpointFingerprint, sourceIds: ['PRIVATE_SHARED'] },
    { id: 'identity-b-two', fingerprint: 'c'.repeat(64), endpointFingerprint, sourceIds: ['PRIVATE_SECOND'] },
    { id: 'identity-c', fingerprint: 'd'.repeat(64), endpointFingerprint, sourceIds: ['PRIVATE_THIRD'] },
    { id: 'identity-d', fingerprint: 'e'.repeat(64), endpointFingerprint },
  ];
  const plan = buildDedupPolicyV2(nodes), overlap = plan.conflicts[0].identityPairSourceOverlap;
  assert.deepEqual(overlap, { possiblePairs: 6, overlappingPairs: 1, disjointPairs: 5, overlappingPairPercent: 16.7 });
  assert.equal(overlap.overlappingPairs + overlap.disjointPairs, overlap.possiblePairs);
  assert.deepEqual(plan, buildDedupPolicyV2([...nodes].reverse()));
  assert.doesNotMatch(JSON.stringify(overlap), /PRIVATE|[a-f0-9]{64}/);
  assert.deepEqual(buildDedupPolicyV2([
    { id: 'first', fingerprint, endpointFingerprint },
    { id: 'second', fingerprint: 'c'.repeat(64), endpointFingerprint },
  ]).conflicts[0].identityPairSourceOverlap,
  { possiblePairs: 1, overlappingPairs: 0, disjointPairs: 1, overlappingPairPercent: 0 });
});

test('endpoint conflict source coverage partitions identities after combining all member links', () => {
  const nodes = [
    { id: 'unmapped', fingerprint, endpointFingerprint },
    { id: 'single', fingerprint: 'c'.repeat(64), endpointFingerprint, sourceId: 'PRIVATE_FIRST' },
    { id: 'repeat', fingerprint: 'c'.repeat(64), endpointFingerprint, source: 'sub:PRIVATE_FIRST' },
    { id: 'unknown', fingerprint: 'c'.repeat(64), endpointFingerprint, sourceIds: [] },
    { id: 'multi', fingerprint: 'd'.repeat(64), endpointFingerprint, sourceId: 'PRIVATE_FIRST' },
    { id: 'second', fingerprint: 'd'.repeat(64), endpointFingerprint, sourceId: 'PRIVATE_SECOND' },
  ];
  const [group] = buildDedupPolicyV2(nodes).conflicts;
  assert.equal(group.identitiesWithoutSource, 1);
  assert.equal(group.identitiesWithExactlyOneSource, 1);
  assert.equal(group.identitiesWithMultipleSources, 1);
  assert.equal(group.identitiesWithoutSource + group.identitiesWithExactlyOneSource + group.identitiesWithMultipleSources,
    group.identityCount);
  assert.deepEqual(buildDedupPolicyV2([...nodes].reverse()).conflicts, [group]);
  assert.doesNotMatch(JSON.stringify(group), /PRIVATE|[a-f0-9]{64}/);
});

test('endpoint conflicts count equal names across identities without revealing names or counting an identity twice', () => {
  const nodes = [
    { id: 'a1', fingerprint, endpointFingerprint, name: 'PRIVATE_FIRST', sourceId: 'one' },
    { id: 'a2', fingerprint, endpointFingerprint, name: 'PRIVATE_SECOND', sourceId: 'one' },
    { id: 'b1', fingerprint: 'c'.repeat(64), endpointFingerprint, name: 'PRIVATE_FIRST', sourceId: 'two' },
    { id: 'b2', fingerprint: 'c'.repeat(64), endpointFingerprint, name: 'PRIVATE_FIRST', sourceId: 'two' },
    { id: 'c1', fingerprint: 'd'.repeat(64), endpointFingerprint, name: 'PRIVATE_SECOND', sourceId: 'three' },
    { id: 'd1', fingerprint: 'e'.repeat(64), endpointFingerprint, name: 'private_first' },
    { id: 'e1', fingerprint: 'f'.repeat(64), endpointFingerprint: '1'.repeat(64), name: 'PRIVATE_FIRST' },
    { id: 'e2', fingerprint: 'f'.repeat(64), endpointFingerprint: '1'.repeat(64), name: 'PRIVATE_FIRST' },
    { id: 'e3', fingerprint: '2'.repeat(64), endpointFingerprint: '1'.repeat(64), name: '  ' },
    { id: 'e4', fingerprint: '3'.repeat(64), endpointFingerprint: '1'.repeat(64), name: '  ' },
  ];
  const plan = buildDedupPolicyV2(nodes);
  assert.equal(plan.counts.conflictGroupsWithSharedNames, 1);
  assert.equal(plan.counts.conflictGroupsWithSharedSources, 0);
  assert.deepEqual(plan.conflicts.map(group => [group.sharedNameCount, group.identitiesWithSharedNames]), [[2, 3], [0, 0]]);
  assert.deepEqual(plan, buildDedupPolicyV2([...nodes].reverse()));
  assert.doesNotMatch(JSON.stringify(plan), /private_|[a-f0-9]{64}/i);
});

test('endpoint conflicts count same-source name collisions without exposing names or sources', () => {
  const nodes = [
    { id: 'one-a', fingerprint, endpointFingerprint, name: 'PRIVATE_NAME', sourceIds: ['shared', 'one'] },
    { id: 'one-b', fingerprint: 'c'.repeat(64), endpointFingerprint, name: 'PRIVATE_NAME', sourceId: 'shared' },
    { id: 'two', fingerprint: 'd'.repeat(64), endpointFingerprint, name: 'PRIVATE_NAME', sourceId: 'other' },
    { id: 'different-name', fingerprint: 'e'.repeat(64), endpointFingerprint, name: 'PRIVATE_OTHER', sourceId: 'shared' },
  ];
  const plan = buildDedupPolicyV2(nodes);
  assert.deepEqual(plan.conflicts[0], { ids: ['different-name', 'one-a', 'one-b', 'two'], identityCount: 4,
    commonSourceCount: 0, maxIdentitiesPerSource: 3,
    identityPairSourceOverlap: { possiblePairs: 6, overlappingPairs: 3, disjointPairs: 3, overlappingPairPercent: 50 },
    distinctSources: 3, sharedSourceCount: 1, identitiesWithoutSource: 0, identitiesWithExactlyOneSource: 3,
    identitiesWithMultipleSources: 1, sharedNameCount: 1,
    identitiesWithSharedNames: 3, sameSourceNameCount: 1, sourcesWithNameCollisions: 1,
    reason: 'same-endpoint-different-identity' });
  assert.equal(plan.counts.conflictGroupsWithSameSourceNameCollisions, 1);
  assert.deepEqual(plan, buildDedupPolicyV2([...nodes].reverse()));
  assert.doesNotMatch(JSON.stringify(plan), /PRIVATE_|"(?:one|shared|other)"|[a-f0-9]{64}/i);
});

test('same-source collisions require names and sources on the same members and count each affected name and source once', () => {
  const nodes = [
    { id: 'a', fingerprint, endpointFingerprint, name: 'first', sourceId: 'one' },
    { id: 'b', fingerprint, endpointFingerprint, name: 'second', sourceId: 'two' },
    { id: 'c', fingerprint: 'c'.repeat(64), endpointFingerprint, name: 'first', sourceId: 'two' },
    { id: 'd', fingerprint: 'c'.repeat(64), endpointFingerprint, name: 'first', sourceId: 'two' },
  ];
  const disjoint = buildDedupPolicyV2(nodes);
  assert.equal(disjoint.counts.conflictGroupsWithSharedNames, 1);
  assert.equal(disjoint.counts.conflictGroupsWithSharedSources, 1);
  assert.equal(disjoint.counts.conflictGroupsWithSameSourceNameCollisions, 0);
  assert.equal(disjoint.conflicts[0].sameSourceNameCount, 0);
  assert.equal(disjoint.conflicts[0].sourcesWithNameCollisions, 0);
  const multiple = buildDedupPolicyV2([...nodes,
    { id: 'e', fingerprint: 'd'.repeat(64), endpointFingerprint, name: 'first', sourceIds: ['one', 'two'] },
    { id: 'f', fingerprint: 'e'.repeat(64), endpointFingerprint, name: 'second', sourceId: 'two' },
  ]);
  assert.equal(multiple.counts.conflictGroupsWithSameSourceNameCollisions, 1);
  assert.equal(multiple.conflicts[0].sameSourceNameCount, 2);
  assert.equal(multiple.conflicts[0].sourcesWithNameCollisions, 2);
});

test('configured source priority coverage is aggregate-only and does not change keeper selection', () => {
  const nodes = [
    { id: 'remote-priority', fingerprint, sourceId: 'preferred' },
    { id: 'manual', fingerprint, source: 'manual' },
    { id: 'other', fingerprint, sourceId: 'other' },
  ];
  const baseline = buildDedupPolicyV2(nodes);
  const prioritized = buildDedupPolicyV2(nodes, { sourcePriority: ['preferred'] });
  assert.equal(baseline.groups[0].keeperId, 'manual');
  assert.equal(prioritized.groups[0].keeperId, baseline.groups[0].keeperId);
  assert.equal(baseline.groups[0].membersWithConfiguredSourcePriority, 0);
  assert.equal(prioritized.groups[0].membersWithConfiguredSourcePriority, 1);
});

test('field conflict summaries count distinct values without exposing their contents', () => {
  const result = buildDedupPolicyV2([
    { id: 'one', fingerprint, name: 'redacted-one' },
    { id: 'two', fingerprint, name: 'redacted-two' },
    { id: 'three', fingerprint, name: 'redacted-three' },
  ]);
  assert.deepEqual(result.groups[0].fieldConflicts, [{ field: 'name', nodeIds: ['one', 'three', 'two'], distinctValueCount: 3,
    keeperValuePresent: true, keeperValueMembers: 1, otherValueMembers: 2, keeperAgreementPercent: 33.3 }]);
  const output = JSON.stringify(result);
  for (const secret of ['redacted-one', 'redacted-two', 'redacted-three']) assert.ok(!output.includes(secret));
});

test('keeper field agreement counts stable typed values without exposing value contents', () => {
  const nodes = [
    { id: 'keeper', fingerprint, source: 'manual', name: null, country: true, port: 443, type: '443' },
    { id: 'same', fingerprint, sourceId: 'feed', name: null, country: true, port: 443, type: 443 },
    { id: 'different', fingerprint, sourceId: 'feed', name: 'PRIVATE_FIELD_VALUE', country: 'true', port: '443', type: 'PRIVATE_FIELD_VALUE' },
    { id: 'missing', fingerprint, sourceId: 'feed' },
  ];
  const plan = buildDedupPolicyV2(nodes), conflicts = plan.groups[0].fieldConflicts;
  assert.equal(plan.groups[0].keeperId, 'keeper');
  assert.deepEqual(conflicts, [
    { field: 'name', nodeIds: ['different', 'keeper', 'same'], distinctValueCount: 2,
      keeperValuePresent: true, keeperValueMembers: 2, otherValueMembers: 1, keeperAgreementPercent: 66.7 },
    { field: 'country', nodeIds: ['different', 'keeper', 'same'], distinctValueCount: 2,
      keeperValuePresent: true, keeperValueMembers: 2, otherValueMembers: 1, keeperAgreementPercent: 66.7 },
    { field: 'port', nodeIds: ['different', 'keeper', 'same'], distinctValueCount: 2,
      keeperValuePresent: true, keeperValueMembers: 2, otherValueMembers: 1, keeperAgreementPercent: 66.7 },
    { field: 'type', nodeIds: ['different', 'keeper', 'same'], distinctValueCount: 3,
      keeperValuePresent: true, keeperValueMembers: 1, otherValueMembers: 2, keeperAgreementPercent: 33.3 },
  ]);
  assert.equal(plan.groups[0].keeperConflictingFieldCount, 4);
  assert.deepEqual(plan, buildDedupPolicyV2([...nodes].reverse()));
  assert.doesNotMatch(JSON.stringify(plan), /PRIVATE_FIELD_VALUE|"true"|"443"/);
});

test('missing keeper fields leave agreement unknown even when other members disagree', () => {
  const nodes = [
    { id: 'manual', fingerprint, source: 'manual', port: undefined },
    { id: 'first', fingerprint, sourceId: 'feed', pinned: true, port: 443 },
    { id: 'second', fingerprint, sourceId: 'feed', port: null },
  ];
  const group = buildDedupPolicyV2(nodes).groups[0];
  assert.equal(group.keeperId, 'manual');
  assert.equal(group.keeperConflictingFieldCount, 0);
  assert.deepEqual(group.fieldConflicts, [{ field: 'port', nodeIds: ['first', 'second'], distinctValueCount: 2,
    keeperValuePresent: false, keeperValueMembers: null, otherValueMembers: null, keeperAgreementPercent: null }]);
  const pinned = buildDedupPolicyV2(nodes, { keeperPriority: 'pinned-first' }).groups[0];
  assert.equal(pinned.keeperId, 'first');
  assert.equal(pinned.keeperConflictingFieldCount, 1);
  assert.equal(pinned.fieldConflicts[0].keeperAgreementPercent, 50);
});

test('most-complete keeper policy avoids discarding fields available on another duplicate', () => {
  const nodes = [
    { id: 'manual-sparse', fingerprint, source: 'manual', name: 'PRIVATE_MANUAL' },
    { id: 'remote-complete', fingerprint, sourceId: 'feed', pinned: true, name: 'PRIVATE_REMOTE', country: 'US', server: 'private.invalid', port: 443 },
    { id: 'remote-partial', fingerprint, sourceId: 'feed2', type: 'trojan' },
  ];
  const defaultPlan = buildDedupPolicyV2(nodes).groups[0];
  assert.equal(defaultPlan.keeperId, 'manual-sparse');
  const completePlan = buildDedupPolicyV2(nodes, { keeperPriority: 'most-complete-first' }).groups[0];
  assert.equal(completePlan.keeperId, 'remote-complete');
  assert.equal(completePlan.keeperReason, 'field_completeness');
  assert.deepEqual(completePlan.keeperDecision, { runnerUpId: 'manual-sparse', comparedMembers: 2,
    decisiveCriterion: 'field_completeness', precedingTieBreaks: [] });
  assert.deepEqual(completePlan.duplicateIds, ['manual-sparse', 'remote-partial']);
  assert.doesNotMatch(JSON.stringify(completePlan), /PRIVATE_MANUAL|PRIVATE_REMOTE|private\.invalid/);
  assert.deepEqual(buildDedupPolicyV2([...nodes].reverse(), { keeperPriority: 'most-complete-first'}),
    buildDedupPolicyV2(nodes, { keeperPriority: 'most-complete-first' }));
});

test('most-complete keeper falls back deterministically when completeness ties', () => {
  const nodes = [
    { id: 'remote-complete', fingerprint, sourceId: 'feed', pinned: true, name: 'remote', country: 'US' },
    { id: 'manual-complete', fingerprint, source: 'manual', name: 'manual', country: 'US' },
  ];
  const group = buildDedupPolicyV2(nodes, { keeperPriority: 'most-complete-first' }).groups[0];
  assert.equal(group.keeperId, 'manual-complete');
  assert.equal(group.keeperReason, 'manual_priority');
});

test('dedup summarizes only conflicts with complete field coverage', () => {
  const result = buildDedupPolicyV2([
    { id: 'one', fingerprint, name: 'first', country: 'A' },
    { id: 'two', fingerprint, name: 'second', country: 'A' },
    { id: 'three', fingerprint, country: 'A' },
  ]);
  assert.equal(result.groups[0].fullyPopulatedConflictFields, 0);
  const complete = buildDedupPolicyV2([
    { id: 'one', fingerprint, name: 'first' },
    { id: 'two', fingerprint, name: 'second' },
  ]);
  assert.equal(complete.groups[0].fullyPopulatedConflictFields, 1);
});

test('field availability identifies complementary information without exposing values or changing the keeper', () => {
  const nodes = [
    { id: 'manual', fingerprint, source: 'manual', name: 'PRIVATE_KEEPER', country: 'US' },
    { id: 'feed-a', fingerprint, sourceId: 'feed-a', name: 'PRIVATE_DUPLICATE', server: 'PRIVATE_HOST' },
    { id: 'feed-b', fingerprint, sourceId: 'feed-b', port: 443, type: 'trojan' },
  ];
  const plan = buildDedupPolicyV2(nodes);
  const group = plan.groups[0];
  assert.equal(group.keeperId, 'manual');
  assert.deepEqual(group.fieldAvailability, [
    { field: 'name', keeperPresent: true, duplicatePresent: 1, keeperOnly: false, duplicateOnly: false, shared: true },
    { field: 'country', keeperPresent: true, duplicatePresent: 0, keeperOnly: true, duplicateOnly: false, shared: false },
    { field: 'node_group', keeperPresent: false, duplicatePresent: 0, keeperOnly: false, duplicateOnly: false, shared: false },
    { field: 'server', keeperPresent: false, duplicatePresent: 1, keeperOnly: false, duplicateOnly: true, shared: false },
    { field: 'port', keeperPresent: false, duplicatePresent: 1, keeperOnly: false, duplicateOnly: true, shared: false },
    { field: 'type', keeperPresent: false, duplicatePresent: 1, keeperOnly: false, duplicateOnly: true, shared: false },
  ]);
  assert.equal(plan.counts.groupsWithKeeperOnlyFields, 1);
  assert.equal(plan.counts.groupsWithDuplicateOnlyFields, 1);
  assert.equal(plan.counts.groupsWithComplementaryFields, 1);
  assert.doesNotMatch(JSON.stringify(plan), /PRIVATE_KEEPER|PRIVATE_DUPLICATE|PRIVATE_HOST/);
  assert.deepEqual(plan, buildDedupPolicyV2([...nodes].reverse()));
  assert.equal(buildDedupPolicyV2(nodes, { keeperPriority: 'pinned-first' }).groups[0].keeperId, 'manual');
});

test('field complementarity summarizes fixed keeper gaps fillable from duplicates and treats null as present', () => {
  const plan = buildDedupPolicyV2([
    { id: 'manual-a', fingerprint, source: 'manual' },
    { id: 'feed-a', fingerprint, sourceId: 'feed-a', country: 'PRIVATE_COUNTRY' },
    { id: 'manual-b', fingerprint: 'c'.repeat(64), source: 'manual', country: null },
    { id: 'feed-b', fingerprint: 'c'.repeat(64), sourceId: 'feed-b', country: 'PRIVATE_OTHER_COUNTRY' },
    { id: 'manual-c', fingerprint: 'd'.repeat(64), source: 'manual' },
    { id: 'feed-c', fingerprint: 'd'.repeat(64), sourceId: 'feed-c' },
  ]);
  assert.deepEqual(plan.counts.fieldComplementarity, [
    { field: 'name', keeperMissingGroups: 3, duplicateAvailableGroups: 0, fillableKeeperGaps: 0 },
    { field: 'country', keeperMissingGroups: 2, duplicateAvailableGroups: 2, fillableKeeperGaps: 1 },
    { field: 'node_group', keeperMissingGroups: 3, duplicateAvailableGroups: 0, fillableKeeperGaps: 0 },
    { field: 'server', keeperMissingGroups: 3, duplicateAvailableGroups: 0, fillableKeeperGaps: 0 },
    { field: 'port', keeperMissingGroups: 3, duplicateAvailableGroups: 0, fillableKeeperGaps: 0 },
    { field: 'type', keeperMissingGroups: 3, duplicateAvailableGroups: 0, fillableKeeperGaps: 0 },
  ]);
  assert.equal(plan.groups[1].fieldAvailability.find(item => item.field === 'country')?.keeperPresent, true);
  assert.doesNotMatch(JSON.stringify(plan.counts.fieldComplementarity), /PRIVATE/);
});

test('dedup source coverage counts cross-source links without exposing source payloads', () => {
  const result = buildDedupPolicyV2([
    { id: 'multi', fingerprint, sourceIds: ['feed-a', 'feed-b'] },
    { id: 'one', fingerprint, sourceId: 'feed-a' },
    { id: 'none', fingerprint },
  ]);
  assert.deepEqual(result.groups[0].sourceCoverage, {
    distinctSources: 2, sourceLinks: 3, singleSourceMembers: 1, multiSourceMembers: 1,
    duplicateOnlySources: 2, singleDuplicateSources: 1,
    multiSourceMemberPercent: 33.3, unattributedMembers: 1,
  });
  assert.equal(result.groups[0].keeperSourceCount, 0);
  const attributed = buildDedupPolicyV2([
    { id: 'multi', fingerprint: 'd'.repeat(64), sourceIds: ['feed-a', 'feed-b'], pinned: true },
    { id: 'single', fingerprint: 'd'.repeat(64), sourceId: 'feed-a' },
  ]);
  assert.equal(attributed.groups[0].keeperSourceCount, 2);
  assert.equal(attributed.groups[0].sourceCoverage.duplicateOnlySources, 0);
  assert.equal(attributed.groups[0].sourceCoverage.singleDuplicateSources, 0);
  assert.equal(attributed.counts.groupsWithDuplicateOnlySources, 0);
  assert.doesNotMatch(JSON.stringify(result), /url|password|secret|endpointFingerprint/);
  assert.deepEqual(result, buildDedupPolicyV2([
    { id: 'none', fingerprint },
    { id: 'one', fingerprint, sourceId: 'feed-a' },
    { id: 'multi', fingerprint, sourceIds: ['feed-a', 'feed-b'] },
  ]));
});

test('duplicate-only source coverage counts distinct normalized memberships relative to the selected keeper', () => {
  const nodes = [
    { id: 'manual', fingerprint, source: 'manual', sourceIds: ['shared', 'manual'] },
    { id: 'remote', fingerprint, pinned: true, source: 'sub:one', sourceId: 'one', sourceIds: ['shared', 'both', 'one', 'one'] },
    { id: 'second', fingerprint, sourceIds: ['both', 'legacy'] },
  ];
  const plan = buildDedupPolicyV2(nodes);
  const group = plan.groups[0];
  assert.equal(group.keeperId, 'manual');
  assert.equal(group.sourceCoverage.duplicateOnlySources, 3);
  assert.equal(group.sourceCoverage.singleDuplicateSources, 2);
  assert.equal(group.sourceCoverage.sourceLinks, 7);
  assert.doesNotMatch(JSON.stringify(group.sourceCoverage), /shared|legacy|both|manual|one/);
  assert.deepEqual(plan, buildDedupPolicyV2([...nodes].reverse()));
  const pinned = buildDedupPolicyV2(nodes, { keeperPriority: 'pinned-first' }).groups[0];
  assert.equal(pinned.keeperId, 'remote');
  assert.equal(pinned.sourceCoverage.duplicateOnlySources, 2);
  assert.equal(pinned.sourceCoverage.singleDuplicateSources, 2);
});

test('review counts include each affected group once and ignore unattributed members and singletons', () => {
  assert.equal(buildDedupPolicyV2([]).counts.groupsWithDuplicateOnlySources, 0);
  const result = buildDedupPolicyV2([
    { id: 'empty-a', fingerprint }, { id: 'empty-b', fingerprint, sourceIds: [] },
    { id: 'keep', fingerprint: 'b'.repeat(64), source: 'manual' },
    { id: 'other', fingerprint: 'b'.repeat(64), sourceIds: ['first', 'second'] },
    { id: 'single', fingerprint: 'c'.repeat(64), sourceId: 'first' },
  ]);
  assert.equal(result.counts.candidateGroups, 2);
  assert.equal(result.counts.groupsWithDuplicateOnlySources, 1);
  assert.equal(result.groups[0].sourceCoverage.duplicateOnlySources, 0);
  assert.equal(result.groups[0].sourceCoverage.singleDuplicateSources, 0);
});

test('duplicate-only source counts cover the maximum members and source links per group', () => {
  const { members, sourcesPerNode } = DEDUP_POLICY_V2_LIMITS;
  const nodes = Array.from({ length: members }, (_, index) => ({ id: `node-${index}`, fingerprint,
    sourceIds: Array.from({ length: sourcesPerNode }, (_, sourceIndex) => `feed-${index}-${sourceIndex}`) }));
  const coverage = buildDedupPolicyV2(nodes).groups[0].sourceCoverage;
  assert.equal(coverage.duplicateOnlySources, (members - 1) * sourcesPerNode);
  assert.equal(coverage.singleDuplicateSources, coverage.duplicateOnlySources);
  assert.equal(coverage.distinctSources, members * sourcesPerNode);
});

test('keeper agreement fanout remains bounded at the full member and field limits', () => {
  const nodes = Array.from({ length: DEDUP_POLICY_V2_LIMITS.members }, (_, index) => ({
    id: `member-${index}`,
    fingerprint,
    source: index === 0 ? 'manual' : undefined,
    name: index === 0 ? 'keeper' : `value-${index}`,
    country: index === 0 ? 'keeper' : `country-${index}`,
    node_group: index === 0 ? 'keeper' : `group-${index}`,
    server: index === 0 ? 'keeper' : `server-${index}`,
    port: index + 1,
    type: index === 0 ? 'keeper' : `type-${index}`,
  }));
  const first = buildDedupPolicyV2(nodes).groups[0];
  assert.equal(first.fieldConflicts.length, 6);
  assert.ok(first.fieldConflicts.every(conflict => conflict.distinctValueCount === 100 &&
    conflict.keeperValueMembers === 1 && conflict.otherValueMembers === 99 && conflict.keeperAgreementPercent === 1));
  assert.deepEqual(first, buildDedupPolicyV2([...nodes].reverse()).groups[0]);
});

test('global keeper conflict balance classifies the selected value against defined members only', () => {
  const nodes = [
    { id: 'keeper', fingerprint, source: 'manual', name: 'PRIVATE_MAJORITY', country: 'PRIVATE_TIE', server: 'PRIVATE_MINORITY' },
    { id: 'same-country', fingerprint, name: 'PRIVATE_MAJORITY', country: 'PRIVATE_TIE', node_group: 'PRIVATE_GROUP_A', server: 'PRIVATE_OTHER' },
    { id: 'other-country', fingerprint, name: 'PRIVATE_MAJORITY', country: 'PRIVATE_OTHER', node_group: 'PRIVATE_GROUP_B', server: 'PRIVATE_OTHER' },
    { id: 'last', fingerprint, name: 'PRIVATE_OTHER', country: 'PRIVATE_OTHER', node_group: 'PRIVATE_GROUP_C', server: 'PRIVATE_OTHER' },
  ];
  const plan = buildDedupPolicyV2(nodes);
  assert.equal(plan.groups[0].keeperId, 'keeper');
  assert.deepEqual(plan.counts.keeperConflictBalance, { missing: 1, minority: 1, tied: 1, majority: 1 });
  assert.equal(Object.values(plan.counts.keeperConflictBalance).reduce((sum, count) => sum + count, 0),
    plan.groups.reduce((sum, group) => sum + group.fieldConflicts.length, 0));
  assert.deepEqual(plan.counts.keeperConflictBalance, buildDedupPolicyV2([...nodes].reverse()).counts.keeperConflictBalance);
  assert.doesNotMatch(JSON.stringify(plan.counts.keeperConflictBalance), /PRIVATE/);
});

test('dedup v2 rejects hostile, oversized, and ambiguous inputs', () => {
  for (const name of [NaN, Infinity, 100n, Symbol('PRIVATE_FIELD_VALUE'), () => 'PRIVATE_FIELD_VALUE']) {
    assert.throws(() => buildDedupPolicyV2([{ id: 'invalid', fingerprint, name }]), { message: '去重节点字段无效' });
  }
  for (const value of [null, {}, [{ id: '../bad', fingerprint }], [{ id: 'a', fingerprint: 'bad' }],
    [{ id: 'a', fingerprint, sourceIds: ['bad/id'] }], [{ id: 'a', fingerprint, name: { secret: true } }],
    [{ id: 'a', fingerprint }, { id: 'a', fingerprint }],
    Array(DEDUP_POLICY_V2_LIMITS.nodes + 1).fill({ id: 'a', fingerprint }),
    Array.from({ length: DEDUP_POLICY_V2_LIMITS.members + 1 }, (_, index) => ({ id: 'n-' + index, fingerprint })),
  ]) assert.throws(() => buildDedupPolicyV2(value), /去重/);
  assert.throws(() => buildDedupPolicyV2([], { keeperPriority: 'unsafe' }), /去重/);
});
