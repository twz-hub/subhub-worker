import { FREE_HEALTH_DAILY_WRITES, HEALTH_BATCH_OVERHEAD_WRITES, HEALTH_BATCH_WRITES_PER_NODE,
  HEALTH_QUEUE_OVERHEAD_WRITES, HEALTH_QUEUE_WRITES_PER_NODE } from './free-policy';

export interface HealthBudgetReport {
  nodeCount: number;
  intervalMinutes: number;
  batchesPerRound: number;
  roundsPerDay: number;
  estimatedRowsPerRound: number;
  estimatedRowsPerDay: number;
  dailyAllowance: number;
  headroomRows: number;
  withinAllowance: boolean;
}

export function healthBudgetReport(nodeCount: number, intervalMinutes: number, batchSize = 3): HealthBudgetReport {
  const nodes = Math.max(0, Math.min(5000, Math.trunc(Number(nodeCount) || 0)));
  const interval = Number.isFinite(intervalMinutes) ? Math.max(0, Math.min(525600, Math.trunc(intervalMinutes))) : 0;
  const batch = Math.max(1, Math.min(3, Math.trunc(Number(batchSize) || 3)));
  const batches = nodes ? Math.ceil(nodes / batch) : 0;
  const rounds = nodes && interval ? Math.min(1440, Math.ceil(1440 / interval)) : 0;
  const perRound = batches ? batches * (HEALTH_BATCH_WRITES_PER_NODE * batch + HEALTH_BATCH_OVERHEAD_WRITES)
    + nodes * HEALTH_QUEUE_WRITES_PER_NODE + HEALTH_QUEUE_OVERHEAD_WRITES : 0;
  const daily = perRound * rounds;
  return { nodeCount: nodes, intervalMinutes: interval, batchesPerRound: batches, roundsPerDay: rounds,
    estimatedRowsPerRound: perRound, estimatedRowsPerDay: daily, dailyAllowance: FREE_HEALTH_DAILY_WRITES,
    headroomRows: Math.max(0, FREE_HEALTH_DAILY_WRITES - daily), withinAllowance: daily <= FREE_HEALTH_DAILY_WRITES };
}
