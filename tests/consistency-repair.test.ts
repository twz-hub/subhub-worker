import assert from 'node:assert/strict';
import test from 'node:test';
import { createConsistencyRepairPlan, readConfirmedConsistencyRepair } from '../src/consistency-repair';

test('consistency repair dry run signs a bounded plan and confirmation verifies exact snapshot', async () => {
  const subscriptions = [{ id: 'source-a', node_ids: '["node-a","missing","missing"]' }];
  const database = { prepare(sql: string) {
    return { all: async () => ({ results: sql.includes('subscriptions') ? subscriptions : [{ id: 'node-a' }] }) };
  } } as unknown as D1Database;
  const nowMs = 1_800_000_000_000;
  const result = await createConsistencyRepairPlan(database, 'a-secret-with-more-than-thirty-two-characters', nowMs);
  assert.equal(result.dryRun, true);
  assert.equal(result.affectedSubscriptions, 1);
  assert.equal(result.removedMissingReferences, 2);
  const plan = await readConfirmedConsistencyRepair(result.planToken, 'a-secret-with-more-than-thirty-two-characters', nowMs);
  assert.deepEqual(plan.updates, [{ id: 'source-a', before: '["node-a","missing","missing"]', after: '["node-a"]' }]);
  await assert.rejects(readConfirmedConsistencyRepair(result.planToken, 'another-secret-with-more-than-thirty-two-characters', nowMs), /签名无效/);
  await assert.rejects(readConfirmedConsistencyRepair(result.planToken, 'a-secret-with-more-than-thirty-two-characters', plan.expiresAt), /过期/);
});

test('consistency repair refuses malformed references, excessive inventory and tampered tokens', async () => {
  const database = (subscriptions: unknown[], nodes: unknown[]) => ({ prepare(sql: string) {
    return { all: async () => ({ results: sql.includes('subscriptions') ? subscriptions : nodes }) };
  } }) as unknown as D1Database;
  const secret = 'a-secret-with-more-than-thirty-two-characters';
  await assert.rejects(createConsistencyRepairPlan(database([{ id: 'bad', node_ids: '{' }], []), secret), /损坏/);
  await assert.rejects(createConsistencyRepairPlan(database([], Array.from({ length: 5001 }, (_, index) => ({ id: String(index) }))), secret), /上限/);
  await assert.rejects(readConfirmedConsistencyRepair('bad.token', secret), /签名无效/);
  await assert.rejects(createConsistencyRepairPlan(database([], []), 'short'), /会话密钥/);
});
