import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizePoolFairnessPolicy, simulatePoolFairness } from '../src/pool-fairness';

test('pool fairness compares equal, weighted and demand proportional allocations deterministically', () => {
  const input = { capacity: 8, subscriptions: [
    { id: 'sub-a', demand: 8, weight: 3 }, { id: 'sub-b', demand: 8 },
  ] };
  const result = simulatePoolFairness(input);
  assert.deepEqual(result, simulatePoolFairness(input));
  assert.deepEqual(result.strategies.map(row => row.strategy), ['equal_share', 'weighted_share', 'proportional_demand', 'priority_first']);
  assert.deepEqual(result.strategies.map(row => row.allocations.map(item => item.allocated)), [[4, 4], [6, 2], [4, 4], [8, 0]]);
  assert.deepEqual(result.strategies.map(row => row.fulfillmentJainIndex), [1, 0.8, 1, 0.5]);
  assert.deepEqual(result.strategies.map(row => row.unused), [0, 0, 0, 0]);
  assert.equal(result.schedulerChanged, false);
  assert.equal(result.dryRun, true);
  assert.doesNotMatch(JSON.stringify(result), /sub-a|sub-b/);
});

test('pool fairness reallocates unused capacity when a subscription demand is met', () => {
  const result = simulatePoolFairness({ capacity: 10, subscriptions: [
    { id: 'small', demand: 1 }, { id: 'large', demand: 20 }, { id: 'idle', demand: 0 },
  ] });
  assert.deepEqual(result.strategies.map(row => row.allocations.map(item => item.allocated)), [[1, 9, 0], [1, 9, 0], [0, 10, 0], [0, 10, 0]]);
  assert.ok(result.strategies.every(row => row.allocations.reduce((sum, item) => sum + item.allocated, 0) + row.unused === result.capacity));
  assert.ok(result.strategies.every(row => row.allocations.every(item => item.allocated + item.unmet === [1, 20, 0][item.index])));
  assert.ok(result.strategies.slice(0, 2).every(row => row.allocations[0].unmet === 0));
});

test('pool fairness assigns indivisible remainder by stable ASCII ID and reports starvation', () => {
  const result = simulatePoolFairness({ capacity: 1, subscriptions: [
    { id: 'z', demand: 1 }, { id: 'a', demand: 1 }, { id: 'm', demand: 1 },
  ] });
  assert.deepEqual(result.strategies.map(row => row.allocations.map(item => item.allocated)), [[0, 1, 0], [0, 1, 0], [0, 1, 0], [0, 1, 0]]);
  assert.ok(result.strategies.every(row => row.starvedSubscriptions === 2 && row.fulfillmentJainIndex === 0.333333));
});

test('pool fairness has safe empty capacity, no-demand and fully fulfilled boundaries', () => {
  assert.deepEqual(simulatePoolFairness({ capacity: 0, subscriptions: [{ id: 'a', demand: 2 }] }).strategies.map(row =>
    [row.allocations[0].allocated, row.starvedSubscriptions, row.fulfillmentJainIndex]), [[0, 1, 0], [0, 1, 0], [0, 1, 0], [0, 1, 0]]);
  assert.ok(simulatePoolFairness({ capacity: 7, subscriptions: [{ id: 'a', demand: 0 }] }).strategies.every(row =>
    row.unused === 7 && row.starvedSubscriptions === 0 && row.fulfillmentJainIndex === null));
  assert.deepEqual(simulatePoolFairness({ capacity: 10, subscriptions: [{ id: 'a', demand: 2 }] }).strategies.map(row => row.unused), [8, 8, 8, 8]);
});

test('pool fairness rejects unbounded, ambiguous and malformed inputs with a fixed message', () => {
  for (const input of [null, {}, { capacity: 1, subscriptions: [] },
    { capacity: 1, subscriptions: Array.from({ length: 101 }, (_, index) => ({ id: `s${index}`, demand: 1 })) },
    { capacity: 1, subscriptions: [{ id: 'x', demand: 1 }, { id: 'x', demand: 1 }] },
    { capacity: 1, extra: 'secret', subscriptions: [{ id: 'x', demand: 1 }] },
    { capacity: 1, subscriptions: [{ id: 'x', demand: -1 }] },
    { capacity: 1, subscriptions: [{ id: 'secret/id', demand: 1 }] },
    { capacity: 1, subscriptions: [{ id: 'x', demand: 1, weight: 0 }] }]) {
    assert.throws(() => simulatePoolFairness(input), error => error instanceof Error &&
      error.message === '节点池配额模拟参数无效' && !error.message.includes('secret'));
  }
});

test('pool fairness policy strictly validates strategy and subscription weights', () => {
  assert.deepEqual(normalizePoolFairnessPolicy(undefined), { strategy: 'equal_share', weights: {} });
  assert.deepEqual(normalizePoolFairnessPolicy({ strategy: 'weighted_share', weights: { source_a: 4 } }),
    { strategy: 'weighted_share', weights: { source_a: 4 } });
  assert.deepEqual(normalizePoolFairnessPolicy({ strategy: 'priority_first', weights: { source_a: 4 } }),
    { strategy: 'priority_first', weights: { source_a: 4 } });
  for (const input of [{ strategy: 'unknown' }, { strategy: 'equal_share', extra: true },
    { strategy: 'weighted_share', weights: { '../secret': 2 } }, { strategy: 'weighted_share', weights: { source_a: 101 } }]) {
    assert.throws(() => normalizePoolFairnessPolicy(input), /节点池配额模拟参数无效/);
  }
});
