import assert from 'node:assert/strict';
import test from 'node:test';
import { duplicateSourcePairs, normalizeSourceGovernance, readDuplicateSourcePlan, recordSourceGovernance,
  sealDuplicateSourcePlan, sourceGovernanceProfile } from '../src/source-governance';

const secret = 'synthetic-source-governance-secret-at-least-32-characters';

test('source quality tiers change scheduling weight and sustained failure pauses then probes recovery', () => {
  let state = normalizeSourceGovernance(undefined);
  for (let index = 0; index < 10; index++) state = recordSourceGovernance(state, 'source-a', 'unchanged', 1_800_000_000_000 + index);
  const trusted = sourceGovernanceProfile(state, 'source-a', 1_800_000_000_020);
  assert.equal(trusted.tier, 'trusted');
  assert.equal(trusted.qualityWeight, 1.25);
  for (let index = 0; index < 5; index++) state = recordSourceGovernance(state, 'source-a', 'fetch_failed', 1_800_000_001_000 + index);
  const suspended = sourceGovernanceProfile(state, 'source-a', 1_800_000_001_005);
  assert.equal(suspended.tier, 'suspended');
  assert.equal(suspended.suspended, true);
  assert.equal(suspended.qualityWeight, 0.2);
  state = recordSourceGovernance(state, 'source-a', 'unchanged', suspended.suspendedUntil! + 1);
  const probation = sourceGovernanceProfile(state, 'source-a', suspended.suspendedUntil! + 1);
  assert.equal(probation.tier, 'probation');
  assert.equal(probation.consecutiveSuccesses, 1);
  for (let index = 2; index <= 3; index++) state = recordSourceGovernance(state, 'source-a', 'changed', suspended.suspendedUntil! + index);
  assert.equal(sourceGovernanceProfile(state, 'source-a', suspended.suspendedUntil! + 3).tier, 'normal');
  assert.equal(sourceGovernanceProfile(state, 'source-a', suspended.suspendedUntil! + 3).suspendedUntil, null);
});

test('quota-limited syncs do not affect source quality evidence', () => {
  const state = normalizeSourceGovernance(undefined);
  assert.equal(recordSourceGovernance(state, 'source-a', 'quota_limited', 1_800_000_000_000), state);
  assert.equal(sourceGovernanceProfile(state, 'source-a', 1_800_000_000_001).attempts, 0);
});

test('duplicate source suggestions are bounded, canonicalized and require a signed snapshot plan', async () => {
  const rows = [
    { id: 'source-a', name: 'Primary', url: 'https://FEED.example.invalid:443/sub#one', node_ids: '["node-a"]' },
    { id: 'source-b', name: 'Duplicate', url: 'https://feed.example.invalid/sub#two', node_ids: '["node-b","node-a"]' },
    { id: 'source-c', name: 'Other', url: 'https://feed.example.invalid/other', node_ids: '[]' },
  ];
  const suggestions = duplicateSourcePairs(rows);
  assert.equal(suggestions.length, 1);
  assert.deepEqual(suggestions[0].sources.map(source => source.id), ['source-a', 'source-b']);
  const token = await sealDuplicateSourcePlan(rows[0], rows[1], secret, 1_800_000_000_000);
  const plan = await readDuplicateSourcePlan(token, secret, 1_800_000_000_001);
  assert.equal(plan.keepId, 'source-a');
  assert.equal(plan.removeId, 'source-b');
  assert.equal(plan.afterKeep, '["node-a","node-b"]');
  await assert.rejects(readDuplicateSourcePlan(token, 'wrong-secret-that-is-long-enough-to-pass-validation', 1_800_000_000_001),
    /重复来源计划签名无效/);
  await assert.rejects(readDuplicateSourcePlan(token, secret, plan.expiresAt), /重复来源计划过期或无效/);
  await assert.rejects(readDuplicateSourcePlan(token.split('.')[0] + '.%', secret, 1_800_000_000_001), /签名无效/);
});

test('source governance ignores outcomes that arrive after the clock moved backwards', () => {
  let state = normalizeSourceGovernance(undefined);
  state = recordSourceGovernance(state, 'source-a', 'changed', 2_000);
  assert.deepEqual(recordSourceGovernance(state, 'source-a', 'fetch_failed', 1_000), state);
});
