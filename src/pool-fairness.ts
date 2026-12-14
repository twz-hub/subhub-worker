import { NODE_POOL_LIMITS } from './node-pool-optimizer';
import { PublicError } from './util';

const strategies = ['equal_share', 'weighted_share', 'proportional_demand', 'priority_first'] as const;
type Strategy = typeof strategies[number];
export type PoolFairnessPolicy = { strategy: Strategy; weights: Record<string, number> };
type Subscription = { id: string; index: number; demand: number; weight: number };

const invalid = () => new PublicError('节点池配额模拟参数无效');
const record = (input: unknown): input is Record<string, unknown> =>
  input !== null && typeof input === 'object' && !Array.isArray(input);
const inRange = (input: unknown, min: number, max: number): input is number =>
  typeof input === 'number' && Number.isInteger(input) && input >= min && input <= max;

export const DEFAULT_POOL_FAIRNESS_POLICY: PoolFairnessPolicy = { strategy: 'equal_share', weights: {} };

export function normalizePoolFairnessPolicy(input: unknown = undefined): PoolFairnessPolicy {
  if (input === undefined || input === null) return { strategy: 'equal_share', weights: {} };
  if (!record(input) || Object.keys(input).some(key => !['strategy', 'weights'].includes(key))) throw invalid();
  const strategy = input.strategy === undefined ? 'equal_share' : input.strategy;
  if (!strategies.includes(strategy as Strategy)) throw invalid();
  const rawWeights = input.weights === undefined ? {} : input.weights;
  if (!record(rawWeights) || Object.keys(rawWeights).length > 100) throw invalid();
  const weights: Record<string, number> = {};
  for (const [id, weight] of Object.entries(rawWeights)) {
    if (!/^[\w-]{1,64}$/.test(id) || !inRange(weight, 1, 100)) throw invalid();
    Object.defineProperty(weights, id, { value: weight, enumerable: true, writable: true, configurable: true });
  }
  return { strategy: strategy as Strategy, weights };
}

function allocate(strategy: Strategy, capacity: number, subscriptions: Subscription[]) {
  const allocations = subscriptions.map(({ index, demand }) => ({ index, allocated: 0, unmet: demand }));
  if (strategy === 'priority_first') {
    let unused = capacity;
    for (const row of [...subscriptions].sort((left, right) => right.weight - left.weight || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0))) {
      const granted = Math.min(unused, row.demand);
      allocations[row.index].allocated = granted;
      allocations[row.index].unmet -= granted;
      unused -= granted;
    }
    const ratios = subscriptions.filter(row => row.demand > 0)
      .map(row => allocations[row.index].allocated / row.demand);
    const ratioSum = ratios.reduce((sum, ratio) => sum + ratio, 0);
    const ratioSquares = ratios.reduce((sum, ratio) => sum + ratio * ratio, 0);
    return { strategy, allocations, unused, starvedSubscriptions: allocations.filter(row => row.allocated === 0 && row.unmet > 0).length,
      fulfillmentJainIndex: ratios.length ? ratioSquares ? Math.round(ratioSum * ratioSum / (ratios.length * ratioSquares) * 1_000_000) / 1_000_000 : 0 : null };
  }
  let pending = subscriptions.filter(row => row.demand > 0).map(row => ({ ...row,
    share: strategy === 'equal_share' ? 1 : strategy === 'weighted_share' ? row.weight : row.demand,
  }));
  let unused = capacity;
  function grant(index: number, amount: number) {
    allocations[index].allocated += amount;
    allocations[index].unmet -= amount;
    unused -= amount;
  }
  while (unused > 0 && pending.length) {
    const budget = unused;
    const totalShares = pending.reduce((sum, row) => sum + row.share, 0);
    const remaining = pending.filter(row => {
      if (budget * row.share < row.demand * totalShares) return true;
      grant(row.index, row.demand);
      return false;
    });
    if (remaining.length < pending.length) {
      pending = remaining;
      continue;
    }
    for (const row of pending) grant(row.index, Math.floor(budget * row.share / totalShares));
    const remainder = (share: number) => budget * share % totalShares;
    pending.sort((left, right) => remainder(right.share) - remainder(left.share) || (left.id < right.id ? -1 : 1));
    for (const row of pending) {
      if (!unused) break;
      grant(row.index, 1);
    }
    break;
  }
  const ratios = subscriptions.filter(row => row.demand > 0)
    .map(row => allocations[row.index].allocated / row.demand);
  const ratioSum = ratios.reduce((sum, ratio) => sum + ratio, 0);
  const ratioSquares = ratios.reduce((sum, ratio) => sum + ratio * ratio, 0);
  return { strategy, allocations, unused, starvedSubscriptions: allocations.filter(row => row.allocated === 0 && row.unmet > 0).length,
    fulfillmentJainIndex: ratios.length ? ratioSquares ?
      Math.round(ratioSum * ratioSum / (ratios.length * ratioSquares) * 1_000_000) / 1_000_000 : 0 : null };
}

export function simulatePoolFairness(input: unknown) {
  if (!record(input) || Object.keys(input).some(key => !['capacity', 'subscriptions'].includes(key)) ||
      !inRange(input.capacity, 0, NODE_POOL_LIMITS.nodes) || !Array.isArray(input.subscriptions) ||
      input.subscriptions.length < 1 || input.subscriptions.length > 100) throw invalid();
  const ids = new Set<string>();
  const subscriptions = input.subscriptions.map((value, index): Subscription => {
    if (!record(value) || Object.keys(value).some(key => !['id', 'demand', 'weight'].includes(key)) ||
        typeof value.id !== 'string' || !/^[\w-]{1,64}$/.test(value.id) || ids.has(value.id) ||
        !inRange(value.demand, 0, NODE_POOL_LIMITS.nodes) || value.weight !== undefined && !inRange(value.weight, 1, 100)) throw invalid();
    ids.add(value.id);
    return { id: value.id, index, demand: value.demand, weight: value.weight === undefined ? 1 : value.weight };
  });
  const totalDemand = subscriptions.reduce((sum, row) => sum + row.demand, 0);
  return { version: 1, dryRun: true, schedulerChanged: false, capacity: input.capacity, totalDemand,
    strategies: strategies.map(strategy => allocate(strategy, input.capacity as number, subscriptions)) };
}
